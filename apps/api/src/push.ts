// Web Push, done with WebCrypto only (no libraries, so it runs on the free Workers runtime and in plain Node tests).
//
//  - Message encryption: RFC 8291 ("aes128gcm" content coding, RFC 8188), so only the person's browser can read a push.
//  - Sender identification: VAPID (RFC 8292), an ES256-signed token that proves pushes come from this server.
//
// The VAPID key pair is one P-256 key, stored as the VAPID_PRIVATE_JWK secret (a JSON Web Key with d, x and y).
// The public half is derived from it and given to browsers when they subscribe.

const enc = new TextEncoder();

export const b64url = (bytes: Uint8Array) => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
export const fromB64url = (s: string) => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (ch) => ch.charCodeAt(0));
};
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};

export interface Vapid { publicKey: string; privateKey: CryptoKey; subject: string }

/** Load the VAPID key from the secret. Returns null when push is not set up. */
export async function loadVapid(jwkText: string | undefined, subject: string): Promise<Vapid | null> {
  if (!jwkText) return null;
  let jwk: JsonWebKey;
  try { jwk = JSON.parse(jwkText); } catch { throw new Error("VAPID_PRIVATE_JWK is not valid JSON"); }
  if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.d || !jwk.x || !jwk.y) throw new Error("VAPID_PRIVATE_JWK must be a P-256 private key (kty EC, crv P-256, with d, x and y)");
  const privateKey = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", d: jwk.d, x: jwk.x, y: jwk.y, ext: false }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const publicKey = b64url(concat(new Uint8Array([4]), fromB64url(jwk.x), fromB64url(jwk.y)));
  return { publicKey, privateKey, subject };
}

/** The VAPID Authorization header for one push service (its origin is the token's audience). */
export async function vapidHeader(v: Vapid, endpoint: string, nowSec = Math.floor(Date.now() / 1000)) {
  const header = b64url(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64url(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: nowSec + 12 * 3600, sub: v.subject })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, v.privateKey, enc.encode(`${header}.${claims}`)));
  return `vapid t=${header}.${claims}.${b64url(sig)}, k=${v.publicKey}`;
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8));
}

/**
 * Encrypt one message for one browser (RFC 8291). p256dh and auth come from the browser's subscription.
 * `local` and `salt` are only passed by tests; normally a fresh key pair and salt are made for every message.
 */
export async function encryptPayload(plaintext: Uint8Array, p256dh: string, auth: string, local?: CryptoKeyPair, salt = crypto.getRandomValues(new Uint8Array(16))) {
  const uaPublic = fromB64url(p256dh);
  const authSecret = fromB64url(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error("bad p256dh key");
  if (authSecret.length !== 16) throw new Error("bad auth secret");
  const asKeys = local ?? (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const asPublic = new Uint8Array((await crypto.subtle.exportKey("raw", asKeys.publicKey)) as ArrayBuffer);
  const uaKey = await crypto.subtle.importKey("raw", uaPublic as BufferSource, { name: "ECDH", namedCurve: "P-256" } as any, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey } as any, asKeys.privateKey, 256));
  const ikm = await hkdf(authSecret, ecdhSecret, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // One record: the message, then the 0x02 delimiter that marks the last record.
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(plaintext, new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]); // record size 4096, big-endian
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, sealed);
}

export interface PushSubscriptionRow { endpoint: string; p256dh: string; auth: string }
export interface PushMessage { title: string; body: string; url: string; tag: string }

/** Push services browsers use. Subscriptions pointing anywhere else are refused, so this server only ever posts to them. */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*push\.apple\.com$/, /^([a-z0-9-]+\.)*notify\.windows\.com$/];
export function pushEndpointAllowed(endpoint: string, allowTestHost = false) {
  let u: URL;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
  return PUSH_HOSTS.some((re) => re.test(u.hostname)) || (allowTestHost && u.hostname === "push.example.test");
}

/** Build the HTTP request that delivers one message to one subscription. */
export async function buildPushRequest(v: Vapid, sub: PushSubscriptionRow, msg: PushMessage, ttlSec = 24 * 3600, urgency: "normal" | "high" = "normal") {
  const body = await encryptPayload(enc.encode(JSON.stringify(msg)), sub.p256dh, sub.auth);
  return new Request(sub.endpoint, {
    method: "POST",
    headers: {
      Authorization: await vapidHeader(v, sub.endpoint),
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(ttlSec),
      Urgency: urgency,
      // Later pushes about the same task replace earlier ones that have not been delivered yet.
      Topic: msg.tag.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32),
    },
    body,
  });
}
