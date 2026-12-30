// One-time email codes: generation, hashing, comparison and the email text. Pure functions, so they can be unit tested.
import { sha256Hex } from "./reset";
import { clean, escapeHtml } from "./email";

export const OTP_MAX_ATTEMPTS = 5;
export const OTP_MAX_RESENDS = 3;
export const OTP_RESEND_GAP_SEC = 30;

/** A uniformly random 6-digit code (rejection sampling, so no digit is more likely than another). */
export function newCode(): string {
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / 1_000_000) * 1_000_000;
  do crypto.getRandomValues(buf); while (buf[0] >= limit);
  return String(buf[0] % 1_000_000).padStart(6, "0");
}

/** The secret handle the browser holds between the two steps: 192 random bits. */
export function newChallengeId(): string {
  const b = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** Bound to the challenge id, so a code is useless for any other challenge. */
export const hashCode = (challenge: string, code: string) => sha256Hex(`otp:${challenge}:${code}`);

export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** "ab***@example.com": enough for someone to recognise their own address, not enough to learn it. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  const local = email.slice(0, at);
  return `${local.slice(0, Math.min(2, local.length))}***${email.slice(at)}`;
}

/** Sent instead of a code when someone signs up with an address that already has an account. The sign-up page looks the
 *  same either way, so only the owner of the inbox learns that the account exists. */
export function buildAlreadyMemberEmail(o: { recipientName: string; appUrl: string }): { subject: string; text: string; html: string } {
  const name = clean(o.recipientName, 60), link = `${o.appUrl.replace(/\/$/, "")}/login`;
  const why = "Someone, probably you, tried to create a Team PM account with this email address. You already have an account, so there is no code to enter.";
  const how = "Sign in with your usual password, or choose \"Forgot password\" if you do not remember it. If you were opening an invite, open it again once you are signed in.";
  const not = "If this was not you, ignore this email: nothing has been changed.";
  const text = [`Hi ${name},`, "", why, "", how, "", link, "", not].join("\n");
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#1e293b;max-width:560px;margin:0 auto;padding:16px">
<p>Hi ${escapeHtml(name)},</p>
<p>${escapeHtml(why)}</p>
<p>${escapeHtml(how)}</p>
<p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>
<p style="color:#64748b;font-size:13px">${escapeHtml(not)}</p>
</body></html>`;
  return { subject: "You already have a Team PM account", text, html };
}

/** The sign-in / sign-up code message. Transactional: always sent, whatever the notification settings. */
export function buildCodeEmail(o: { recipientName: string; code: string; minutes: number; purpose: "login" | "register" }): { subject: string; text: string; html: string } {
  const name = clean(o.recipientName, 60);
  const what = o.purpose === "register" ? "finish creating your Team PM account" : "sign in to Team PM";
  const text = [
    `Hi ${name},`, "",
    `Your code to ${what} is:`, "", o.code, "",
    `It works once and expires in ${o.minutes} minutes. Never share it with anyone: Team PM will never ask you for it.`, "",
    "If you did not try to do this, ignore this email and nothing will happen. If it keeps happening, change your password.",
  ].join("\n");
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#1e293b;max-width:560px;margin:0 auto;padding:16px">
<p>Hi ${escapeHtml(name)},</p>
<p>Your code to ${what} is:</p>
<p style="font-size:32px;letter-spacing:8px;font-weight:700;font-family:ui-monospace,Menlo,Consolas,monospace;margin:16px 0">${escapeHtml(o.code)}</p>
<p style="color:#64748b;font-size:13px">It works once and expires in ${o.minutes} minutes. Never share it with anyone: Team PM will never ask you for it.</p>
<p style="color:#64748b;font-size:13px">If you did not try to do this, ignore this email and nothing will happen. If it keeps happening, change your password.</p>
</body></html>`;
  return { subject: `${o.code} is your Team PM code`, text, html };
}
