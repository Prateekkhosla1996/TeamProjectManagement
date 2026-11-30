// A small SMTP client that runs on Cloudflare Workers using outbound TCP sockets. It lets the app send notification
// emails through the company's own mail server, with no third-party email service involved.
// Kept apart from smtp-message.ts (pure, unit-tested) because it imports the Workers-only "cloudflare:sockets" module.
import { connect } from "cloudflare:sockets";
import { CRLF, authMechanisms, authPlain, base64Utf8, buildMessage, dotStuff, supportsStartTls, takeReply, validAddress, type Reply } from "./smtp-message";

export interface SmtpConfig {
  host: string;
  port: number;
  /** "tls": encrypted from the first byte (port 465). "starttls": upgrade after hello (port 587). "none": local testing only. */
  security: "tls" | "starttls" | "none";
  user?: string;
  pass?: string;
  from: { name?: string; email: string };
  /** Plain-text SMTP is refused unless this is true (only ever set for local test servers). */
  allowInsecure: boolean;
}
export interface SmtpMail { to: string; toName?: string; subject: string; text: string; html: string }

export class SmtpError extends Error {}
const STEP_TIMEOUT_MS = 12_000;

function withTimeout<T>(p: Promise<T>, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new SmtpError(message)), STEP_TIMEOUT_MS); })]).finally(() => clearTimeout(timer));
}

class Session {
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private writer: WritableStreamDefaultWriter<Uint8Array>;
  private buf = "";
  private dec = new TextDecoder();
  private enc = new TextEncoder();
  constructor(socket: Socket) { this.reader = socket.readable.getReader(); this.writer = socket.writable.getWriter(); }

  async reply(): Promise<Reply> {
    for (;;) {
      const { reply, rest } = takeReply(this.buf);
      if (reply) { this.buf = rest; return reply; }
      const { value, done } = await withTimeout(this.reader.read(), "Timed out waiting for the mail server");
      if (done || !value) throw new SmtpError("The mail server closed the connection");
      this.buf += this.dec.decode(value, { stream: true });
      if (this.buf.length > 64_000) throw new SmtpError("Unexpected data from the mail server");
    }
  }
  write(s: string) { return withTimeout(this.writer.write(this.enc.encode(s)), "Timed out sending to the mail server"); }
  async expect(ok: number[]): Promise<Reply> {
    const r = await this.reply();
    // Only the server's status line is reported, never what we sent, so credentials cannot leak into logs.
    if (!ok.includes(r.code)) throw new SmtpError(`SMTP ${r.code}: ${(r.lines[0] ?? "").slice(0, 160)}`);
    return r;
  }
  async command(cmd: string, ok: number[]): Promise<Reply> { await this.write(cmd + CRLF); return this.expect(ok); }
  release() { try { this.reader.releaseLock(); } catch { /* already released */ } try { this.writer.releaseLock(); } catch { /* already released */ } }
}

async function authenticate(s: Session, user: string, pass: string, ehloLines: string[]) {
  const mechs = authMechanisms(ehloLines);
  if (mechs.includes("PLAIN")) { await s.command(`AUTH PLAIN ${authPlain(user, pass)}`, [235]); return; }
  if (mechs.includes("LOGIN")) {
    await s.command("AUTH LOGIN", [334]);
    await s.command(base64Utf8(user), [334]);
    await s.command(base64Utf8(pass), [235]);
    return;
  }
  throw new SmtpError("The mail server offers no supported sign-in method (needs PLAIN or LOGIN)");
}

export async function sendViaSmtp(cfg: SmtpConfig, mail: SmtpMail): Promise<void> {
  if (!validAddress(mail.to) || !validAddress(cfg.from.email)) throw new SmtpError("Invalid email address");
  if (cfg.security === "none" && !cfg.allowInsecure) throw new SmtpError("Unencrypted SMTP is not allowed; use STARTTLS (587) or TLS (465)");

  const domain = cfg.from.email.slice(cfg.from.email.indexOf("@") + 1);
  const message = buildMessage({
    from: cfg.from, to: { name: mail.toName, email: mail.to }, subject: mail.subject, text: mail.text, html: mail.html,
    messageId: `${crypto.randomUUID()}@${domain}`, date: new Date(), boundary: `=_${crypto.randomUUID().replace(/-/g, "")}`,
  });

  const socket = connect({ hostname: cfg.host, port: cfg.port }, { secureTransport: cfg.security === "tls" ? "on" : cfg.security === "starttls" ? "starttls" : "off", allowHalfOpen: false });
  let session = new Session(socket);
  let active: Socket = socket;
  try {
    await session.expect([220]);
    let ehlo = await session.command(`EHLO ${domain}`, [250]);
    if (cfg.security === "starttls") {
      // Never send credentials in the clear: if the server cannot upgrade, stop here.
      if (!supportsStartTls(ehlo.lines)) throw new SmtpError("The mail server does not offer STARTTLS, so nothing was sent");
      await session.command("STARTTLS", [220]);
      session.release();
      active = socket.startTls();
      session = new Session(active);
      ehlo = await session.command(`EHLO ${domain}`, [250]);
    }
    if (cfg.user && cfg.pass) await authenticate(session, cfg.user, cfg.pass, ehlo.lines);
    await session.command(`MAIL FROM:<${cfg.from.email}>`, [250]);
    await session.command(`RCPT TO:<${mail.to}>`, [250, 251]);
    await session.command("DATA", [354]);
    await session.write(dotStuff(message) + "." + CRLF);
    await session.expect([250]);
    await session.write("QUIT" + CRLF).catch(() => undefined);
  } finally {
    session.release();
    try { await active.close(); } catch { /* already closed */ }
  }
}
