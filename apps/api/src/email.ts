// Email building and delivery, all of which runs on free Cloudflare Workers.
// Providers: "smtp" (the company's own mail server, no third party), "resend" and "brevo" (HTTPS APIs with free tiers),
// and "log" (local development only: records to the email_log table).
import { validAddress } from "./smtp-message";

export interface EmailEnv {
  DB: D1Database;
  /** "smtp" (your own mail server), "resend", "brevo", or "log" (local development only). */
  EMAIL_PROVIDER?: string;
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  /** "starttls" (default for port 587), "tls" (default for port 465), or "none" (loopback test servers only). */
  SMTP_SECURITY?: string;
  SMTP_USER?: string;
  /** Secret. */
  SMTP_PASS?: string;
  EMAIL_API_KEY?: string;
  /** e.g. "Team PM <notifications@example.com>"; must be a sender the provider has verified. */
  EMAIL_FROM?: string;
}

export interface OutgoingEmail { to: string; toName?: string; subject: string; text: string; html: string }

export type NotificationKind = "assigned" | "mentioned" | "comment" | "due_soon" | "overdue" | "check_again";
export interface EmailItem { type: NotificationKind; actorName: string | null; taskTitle: string; url: string }

export function smtpSettings(env: Pick<EmailEnv, "SMTP_HOST" | "SMTP_PORT" | "SMTP_SECURITY">): { host: string; port: number; security: "tls" | "starttls" | "none" } | null {
  const host = (env.SMTP_HOST ?? "").trim();
  const port = Number(env.SMTP_PORT) || (env.SMTP_SECURITY === "tls" ? 465 : 587);
  const security = (env.SMTP_SECURITY ?? (port === 465 ? "tls" : "starttls")).toLowerCase();
  if (!host || !(port > 0 && port < 65536) || !["tls", "starttls", "none"].includes(security)) return null;
  return { host, port, security: security as "tls" | "starttls" | "none" };
}

export function emailConfigured(env: Pick<EmailEnv, "EMAIL_PROVIDER" | "EMAIL_API_KEY" | "EMAIL_FROM" | "SMTP_HOST" | "SMTP_PORT" | "SMTP_SECURITY">): boolean {
  const p = env.EMAIL_PROVIDER;
  if (p === "log") return true;
  if (p === "smtp") return !!smtpSettings(env) && !!env.EMAIL_FROM && validAddress(parseFrom(env.EMAIL_FROM).email);
  return (p === "resend" || p === "brevo") && !!env.EMAIL_API_KEY && !!env.EMAIL_FROM;
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Strip control characters and cap the length so a task title can never break a header or a layout. */
export function clean(s: string, max = 120): string {
  const t = s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

export function parseFrom(from: string): { name: string; email: string } {
  const m = /^\s*(?:"?([^"<]*?)"?\s*)?<([^>]+)>\s*$/.exec(from);
  return m ? { name: (m[1] ?? "").trim() || "Team PM", email: m[2].trim() } : { name: "Team PM", email: from.trim() };
}

const LINE: Record<NotificationKind, (i: EmailItem) => string> = {
  assigned: (i) => `${i.actorName ?? "Someone"} assigned you to “${i.taskTitle}”`,
  mentioned: (i) => `${i.actorName ?? "Someone"} mentioned you on “${i.taskTitle}”`,
  comment: (i) => `${i.actorName ?? "Someone"} commented on “${i.taskTitle}”`,
  due_soon: (i) => `“${i.taskTitle}” is due soon`,
  overdue: (i) => `“${i.taskTitle}” is overdue`,
  check_again: (i) => `Time to check again: “${i.taskTitle}” is on hold`,
};

export function buildEmail(items: EmailItem[], opts: { appUrl: string; mode: "instant" | "digest"; recipientName: string }): { subject: string; text: string; html: string } {
  const safe = items.map((i) => ({ ...i, taskTitle: clean(i.taskTitle), actorName: i.actorName ? clean(i.actorName, 60) : null }));
  const one = safe.length === 1;
  const subject = one
    ? clean(LINE[safe[0].type](safe[0]), 150)
    : opts.mode === "digest" ? `Your Team PM digest: ${safe.length} updates` : `${safe.length} new updates in Team PM`;
  const account = `${opts.appUrl.replace(/\/$/, "")}/`;
  const intro = opts.mode === "digest" ? "Here is what happened since your last digest:" : "Here is what is new:";

  const text = [
    `Hi ${clean(opts.recipientName, 60)},`, "",
    one ? "" : intro, one ? "" : "",
    ...safe.map((i) => `- ${LINE[i.type](i)}\n  ${i.url}`),
    "", "You are receiving this because you turned on email notifications in Team PM.",
    `Change this any time under Account: ${account}`,
  ].filter((l, idx, a) => !(l === "" && a[idx - 1] === "")).join("\n");

  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#1e293b;max-width:560px;margin:0 auto;padding:16px">
<p>Hi ${escapeHtml(clean(opts.recipientName, 60))},</p>
${one ? "" : `<p>${escapeHtml(intro)}</p>`}
<ul style="padding-left:18px">${safe.map((i) => `<li style="margin:8px 0">${escapeHtml(LINE[i.type](i))}<br><a href="${escapeHtml(i.url)}" style="color:#4f46e5">Open task</a></li>`).join("")}</ul>
<p style="color:#64748b;font-size:12px">You are receiving this because you turned on email notifications in Team PM. <a href="${escapeHtml(account)}" style="color:#64748b">Change this under Account</a>.</p>
</body></html>`;
  return { subject, text, html };
}

/** The password-reset message. It is transactional, so it is sent whether or not the person opted in to notifications. */
export function buildResetEmail(o: { recipientName: string; link: string; minutes: number; appUrl: string }): { subject: string; text: string; html: string } {
  const name = clean(o.recipientName, 60);
  const text = [
    `Hi ${name},`, "",
    "Someone asked to reset the password for your Team PM account. To choose a new password, open this link:", "",
    o.link, "",
    `The link works once and expires in ${o.minutes} minutes.`, "",
    "If you did not ask for this, ignore this email: your password stays the same and nothing has been changed.",
  ].join("\n");
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#1e293b;max-width:560px;margin:0 auto;padding:16px">
<p>Hi ${escapeHtml(name)},</p>
<p>Someone asked to reset the password for your Team PM account.</p>
<p><a href="${escapeHtml(o.link)}" style="display:inline-block;background:#4f46e5;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Choose a new password</a></p>
<p style="color:#64748b;font-size:13px">The link works once and expires in ${o.minutes} minutes. If the button does not work, copy this address into your browser:<br>${escapeHtml(o.link)}</p>
<p style="color:#64748b;font-size:13px">If you did not ask for this, ignore this email: your password stays the same and nothing has been changed.</p>
</body></html>`;
  return { subject: "Reset your Team PM password", text, html };
}

/** The "you've been added" message. It is transactional, so it is sent whether or not the person opted in to notifications.
 *  `hasAccount` people are already in and just need to sign in; everyone else creates their account from the link. */
export function buildInviteEmail(o: { recipientName: string | null; inviterName: string; workspaceName: string; role: string; link: string; hasAccount: boolean; days: number }): { subject: string; text: string; html: string } {
  const hi = o.recipientName ? `Hi ${clean(o.recipientName, 60)},` : "Hi,";
  const inviter = clean(o.inviterName, 60), ws = clean(o.workspaceName, 80);
  const role = o.role === "admin" ? "an admin" : o.role === "guest" ? "a guest" : "a member";
  const lead = `${inviter} has added you to ${ws} on Team PM as ${role}.`;
  const what = o.role === "guest"
    ? "You can see and comment on the work shared with you."
    : "You can now see your tasks, update them, and work with the team.";
  const action = o.hasAccount ? `Open ${ws}` : "Join and set up your account";
  const after = o.hasAccount
    ? "Sign in with your usual email and password."
    : `Open the link to create your account with this email address. The link expires in ${o.days} days and works only for this address.`;
  const text = [hi, "", lead, what, "", `${action}:`, o.link, "", after, "", "If you were not expecting this, you can ignore this email."].join("\n");
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#1e293b;max-width:560px;margin:0 auto;padding:16px">
<p>${escapeHtml(hi)}</p>
<p><strong>${escapeHtml(inviter)}</strong> has added you to <strong>${escapeHtml(ws)}</strong> on Team PM as ${role}. ${escapeHtml(what)}</p>
<p><a href="${escapeHtml(o.link)}" style="display:inline-block;background:#973319;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">${escapeHtml(action)}</a></p>
<p style="color:#64748b;font-size:13px">${escapeHtml(after)} If the button does not work, copy this address into your browser:<br>${escapeHtml(o.link)}</p>
<p style="color:#64748b;font-size:13px">If you were not expecting this, you can ignore this email.</p>
</body></html>`;
  return { subject: `${inviter} added you to ${ws} on Team PM`, text, html };
}

/** Send one email. Throws on failure so the caller can retry later. */
export async function sendEmail(env: EmailEnv, msg: OutgoingEmail): Promise<void> {
  const provider = env.EMAIL_PROVIDER;
  if (provider === "log") {
    await env.DB.prepare("INSERT INTO email_log (id, to_email, subject, body_text) VALUES (?,?,?,?)").bind(crypto.randomUUID(), msg.to, msg.subject, msg.text).run();
    return;
  }
  if (provider === "smtp") {
    const s = smtpSettings(env);
    if (!s) throw new Error("SMTP is not configured");
    const from = parseFrom(env.EMAIL_FROM ?? "");
    // Loaded on demand: it needs Workers-only sockets, which keeps this file importable by plain-Node unit tests.
    const { sendViaSmtp } = await import("./smtp");
    await sendViaSmtp(
      { ...s, user: env.SMTP_USER, pass: env.SMTP_PASS, from, allowInsecure: ["127.0.0.1", "localhost", "::1"].includes(s.host) },
      { to: msg.to, toName: msg.toName, subject: msg.subject, text: msg.text, html: msg.html },
    );
    return;
  }
  const from = parseFrom(env.EMAIL_FROM ?? "");
  let res: Response;
  if (provider === "resend") {
    res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.EMAIL_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: `${from.name} <${from.email}>`, to: [msg.to], subject: msg.subject, text: msg.text, html: msg.html }),
      signal: AbortSignal.timeout(10_000),
    });
  } else if (provider === "brevo") {
    res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": env.EMAIL_API_KEY ?? "", "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ sender: from, to: [{ email: msg.to, name: msg.toName }], subject: msg.subject, textContent: msg.text, htmlContent: msg.html }),
      signal: AbortSignal.timeout(10_000),
    });
  } else {
    throw new Error("Email provider is not configured");
  }
  if (!res.ok) throw new Error(`Email provider returned ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
}
