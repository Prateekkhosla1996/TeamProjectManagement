// Web Push: our WebCrypto encryption is decrypted here by an independent implementation of RFC 8291 built on node:crypto,
// playing the browser; and the VAPID token is verified with node:crypto as a push service would.
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { b64url, buildPushRequest, encryptPayload, fromB64url, loadVapid, pushEndpointAllowed, vapidHeader } from "../src/push";

/** A browser: its key pair and auth secret, and how it decrypts a push (RFC 8291 / RFC 8188, one record). */
function browser() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  const p256dh = ecdh.getPublicKey();
  return {
    sub: { endpoint: "https://fcm.googleapis.com/fcm/send/abc", p256dh: b64url(p256dh), auth: b64url(auth) },
    decrypt(body: Uint8Array) {
      const buf = Buffer.from(body);
      const salt = buf.subarray(0, 16);
      const rs = buf.readUInt32BE(16);
      const idlen = buf[20];
      const asPublic = buf.subarray(21, 21 + idlen);
      const ciphertext = buf.subarray(21 + idlen);
      const secret = ecdh.computeSecret(asPublic);
      const info = Buffer.concat([Buffer.from("WebPush: info\0"), p256dh, asPublic]);
      const ikm = Buffer.from(hkdfSync("sha256", secret, auth, info, 32));
      const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
      const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
      const d = createDecipheriv("aes-128-gcm", cek, nonce);
      d.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
      const plain = Buffer.concat([d.update(ciphertext.subarray(0, ciphertext.length - 16)), d.final()]);
      expect(rs).toBe(4096);
      expect(idlen).toBe(65);
      expect(plain[plain.length - 1]).toBe(2); // last-record delimiter
      return plain.subarray(0, plain.length - 1).toString("utf8");
    },
  };
}

async function newVapid() {
  const kp = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
  return { jwk: JSON.stringify(jwk), vapid: (await loadVapid(JSON.stringify(jwk), "https://team-pm.example"))! };
}

describe("web push encryption", () => {
  it("is decrypted by an independent implementation", async () => {
    const b = browser();
    const msg = JSON.stringify({ title: "Assigned to you", body: "Maya assigned you \"Ship it\" — ünïcode ✓", url: "/w/1/l/2?task=3" });
    const body = await encryptPayload(new TextEncoder().encode(msg), b.sub.p256dh, b.sub.auth);
    expect(b.decrypt(body)).toBe(msg);
  });

  it("uses a fresh key and salt for every message", async () => {
    const b = browser();
    const one = await encryptPayload(new TextEncoder().encode("x"), b.sub.p256dh, b.sub.auth);
    const two = await encryptPayload(new TextEncoder().encode("x"), b.sub.p256dh, b.sub.auth);
    expect(Buffer.from(one.subarray(0, 86)).equals(Buffer.from(two.subarray(0, 86)))).toBe(false);
  });

  it("cannot be read with another browser's keys", async () => {
    const a = browser(), other = browser();
    const body = await encryptPayload(new TextEncoder().encode("secret"), a.sub.p256dh, a.sub.auth);
    expect(() => other.decrypt(body)).toThrow();
  });

  it("refuses malformed browser keys", async () => {
    const b = browser();
    await expect(encryptPayload(new Uint8Array([1]), b64url(new Uint8Array(10)), b.sub.auth)).rejects.toThrow(/p256dh/);
    await expect(encryptPayload(new Uint8Array([1]), b.sub.p256dh, b64url(new Uint8Array(5)))).rejects.toThrow(/auth/);
  });
});

describe("VAPID", () => {
  it("signs a token the push service can verify with the advertised public key", async () => {
    const { vapid } = await newVapid();
    const header = await vapidHeader(vapid, "https://fcm.googleapis.com/fcm/send/abc", 1_700_000_000);
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header)!;
    expect(m).not.toBeNull();
    const claims = JSON.parse(Buffer.from(fromB64url(m[2])).toString());
    expect(claims).toEqual({ aud: "https://fcm.googleapis.com", exp: 1_700_000_000 + 12 * 3600, sub: "https://team-pm.example" });
    const raw = fromB64url(m[4]);
    expect(raw.length).toBe(65);
    const pub = createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64url(raw.subarray(1, 33)), y: b64url(raw.subarray(33)) }, format: "jwk" });
    expect(verify("sha256", Buffer.from(`${m[1]}.${m[2]}`), { key: pub, dsaEncoding: "ieee-p1363" }, Buffer.from(fromB64url(m[3])))).toBe(true);
  });

  it("rejects keys that are not P-256 private keys", async () => {
    await expect(loadVapid("not json", "x")).rejects.toThrow();
    await expect(loadVapid(JSON.stringify({ kty: "EC", crv: "P-384", d: "a", x: "b", y: "c" }), "x")).rejects.toThrow(/P-256/);
    expect(await loadVapid(undefined, "x")).toBeNull();
  });

  it("builds the full request: headers and a body the browser can open", async () => {
    const { vapid } = await newVapid();
    const b = browser();
    const req = await buildPushRequest(vapid, b.sub, { title: "Due today", body: "\"Report\"", url: "/x", tag: "due-0f9c-11" });
    expect(req.method).toBe("POST");
    expect(req.headers.get("Content-Encoding")).toBe("aes128gcm");
    expect(req.headers.get("TTL")).toBe("86400");
    expect(req.headers.get("Topic")).toBe("due-0f9c-11");
    expect(req.headers.get("Authorization")).toMatch(/^vapid t=/);
    const body = new Uint8Array(await req.arrayBuffer());
    expect(JSON.parse(b.decrypt(body))).toEqual({ title: "Due today", body: "\"Report\"", url: "/x", tag: "due-0f9c-11" });
  });
});

describe("push endpoints", () => {
  it("only allows the browsers' push services", () => {
    for (const ok of ["https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/abc", "https://wns2-par02p.notify.windows.com/w/?token=x"]) {
      expect(pushEndpointAllowed(ok), ok).toBe(true);
    }
    for (const bad of ["http://fcm.googleapis.com/x", "https://evil.example/x", "https://fcm.googleapis.com.evil.example/x", "https://localhost/x", "https://169.254.169.254/x",
      "https://user:pw@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "javascript:alert(1)", "https://push.example.test/x"]) {
      expect(pushEndpointAllowed(bad), bad).toBe(false);
    }
    expect(pushEndpointAllowed("https://push.example.test/x", true)).toBe(true);
  });
});
