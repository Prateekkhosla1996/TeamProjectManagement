// Push notifications in the browser: the service worker, the permission prompt and the subscription.
import { api } from "./api";

export type PushState = "unsupported" | "needs-install" | "off-server" | "denied" | "off" | "on";

const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as any).standalone === true;
export const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/** A short label for this device, so the person can tell their devices apart. */
function deviceLabel() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = isIos() ? "iPhone or iPad" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} on ${os}` : browser;
}

const keyBytes = (b64: string) => {
  const s = atob(b64.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

export async function registration() {
  if (!supported()) return null;
  return navigator.serviceWorker.register("/sw.js", { scope: "/" });
}

export async function pushState(): Promise<PushState> {
  if (!supported()) return isIos() && !isStandalone() ? "needs-install" : "unsupported";
  const { publicKey } = await api.pushConfig();
  if (!publicKey) return "off-server";
  if (Notification.permission === "denied") return "denied";
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  return sub && Notification.permission === "granted" ? "on" : "off";
}

/** Ask for permission (must run from a click) and save this device's subscription on the server. */
export async function turnOn() {
  const { publicKey } = await api.pushConfig();
  if (!publicKey) throw new Error("Push notifications are not set up on this server.");
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked for this site. Allow them in your browser's site settings, then try again.");
  const reg = (await registration())!;
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with another key (the server's key changed) cannot be used: replace it.
  const current = sub?.options.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey as ArrayBuffer) : null;
  const want = keyBytes(publicKey);
  if (sub && (!current || current.length !== want.length || current.some((b, i) => b !== want[i]))) { await sub.unsubscribe(); sub = null; }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
  const json = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  await api.pushSubscribe({ endpoint: json.endpoint, keys: json.keys, device: deviceLabel() });
}

export async function turnOff() {
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  try { await api.pushUnsubscribe({ endpoint: sub.endpoint }); } finally { await sub.unsubscribe(); }
}

/** After sign-in: if this browser already has push on, make sure the server has it for the person now signed in. */
export async function refreshSubscription() {
  try {
    if (!supported() || Notification.permission !== "granted") return;
    const reg = await navigator.serviceWorker.getRegistration("/");
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return;
    const json = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
    await api.pushSubscribe({ endpoint: json.endpoint, keys: json.keys, device: deviceLabel() });
  } catch { /* best effort */ }
}

/**
 * Signing out on this device: drop the browser's subscription. The push service then answers "gone" to the next push,
 * and the server deletes it. (No request to the server here: the session is ending.)
 */
export async function stopOnThisDevice() {
  try {
    const reg = await navigator.serviceWorker?.getRegistration("/");
    const sub = await reg?.pushManager.getSubscription();
    await sub?.unsubscribe();
  } catch { /* best effort */ }
}
