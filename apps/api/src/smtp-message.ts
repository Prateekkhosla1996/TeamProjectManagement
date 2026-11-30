// Pure helpers for composing an email message and speaking SMTP. No network here, so everything is unit-tested.

export const CRLF = "\r\n";

/** A deliberately strict address check. Anything that could carry a command or a header (spaces, quotes, angle brackets, CR/LF) is refused. */
export function validAddress(a: string): boolean {
  return a.length <= 254 && /^[^\s<>@"'();,\\\u0000-\u001f]+@[^\s<>@"'();,\\\u0000-\u001f]+\.[^\s<>@"'();,\\\u0000-\u001f]+$/.test(a);
}

/** Header values may never contain line breaks or control characters (that is how header injection works). */
export function headerSafe(v: string): string {
  return v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

const enc = new TextEncoder();
function b64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x2000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x2000));
  return btoa(bin);
}
export const base64Utf8 = (s: string) => b64(enc.encode(s));

/** RFC 2047 encoded-word for non-ASCII header text, split on character boundaries so no character is cut in half. */
export function encodeHeader(value: string): string {
  const v = headerSafe(value);
  if (/^[\x20-\x7e]*$/.test(v)) return v;
  const words: string[] = [];
  let cur = "";
  for (const ch of v) {
    if (enc.encode(cur + ch).length > 36) { words.push(cur); cur = ""; }
    cur += ch;
  }
  if (cur) words.push(cur);
  return words.map((w) => `=?UTF-8?B?${base64Utf8(w)}?=`).join(" ");
}

/** "Name" <email>, with the name encoded or quoted as needed. */
export function formatAddress(name: string | undefined, email: string): string {
  if (!validAddress(email)) throw new Error("Invalid email address");
  const n = name ? headerSafe(name) : "";
  if (!n) return email;
  // Plain ASCII names are quoted; non-ASCII names become bare encoded-words (they must not sit inside quotes).
  return /^[\x20-\x7e]*$/.test(n) ? `"${n.replace(/(["\\])/g, "\\$1")}" <${email}>` : `${encodeHeader(n)} <${email}>`;
}

/** Wrap base64 at 76 columns as MIME requires. */
export function foldBase64(s: string): string {
  return (s.match(/.{1,76}/g) ?? [""]).join(CRLF);
}

export interface MessageInput {
  from: { name?: string; email: string };
  to: { name?: string; email: string };
  subject: string;
  text: string;
  html: string;
  messageId: string;   // without angle brackets
  date: Date;
  boundary: string;
}

export function buildMessage(m: MessageInput): string {
  const part = (type: string, body: string) =>
    [`Content-Type: ${type}; charset=utf-8`, "Content-Transfer-Encoding: base64", "", foldBase64(base64Utf8(body))].join(CRLF);
  const headers = [
    `From: ${formatAddress(m.from.name, m.from.email)}`,
    `To: ${formatAddress(m.to.name, m.to.email)}`,
    `Subject: ${encodeHeader(m.subject)}`,
    `Date: ${m.date.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${headerSafe(m.messageId).replace(/[<>\s]/g, "")}>`,
    "MIME-Version: 1.0",
    // Tells out-of-office and auto-reply systems not to answer an automated notification.
    "Auto-Submitted: auto-generated",
    "X-Auto-Response-Suppress: All",
    `Content-Type: multipart/alternative; boundary="${m.boundary}"`,
  ];
  return [
    headers.join(CRLF), "",
    `--${m.boundary}`, part("text/plain", m.text),
    `--${m.boundary}`, part("text/html", m.html),
    `--${m.boundary}--`, "",
  ].join(CRLF);
}

/** Normalise to CRLF and double any leading dot so the message body cannot end the DATA phase early. */
export function dotStuff(data: string): string {
  return data.replace(/\r?\n/g, CRLF).split(CRLF).map((l) => (l.startsWith(".") ? "." + l : l)).join(CRLF);
}

export interface Reply { code: number; lines: string[] }

/** Read complete SMTP replies out of a text buffer. Multi-line replies use "250-" until a final "250 ". */
export function takeReply(buffer: string): { reply: Reply | null; rest: string } {
  const lines = buffer.split("\r\n");
  const collected: string[] = [];
  for (let i = 0; i < lines.length - 1; i++) {
    const m = /^(\d{3})([ -])(.*)$/.exec(lines[i]);
    if (!m) { collected.push(lines[i]); continue; }
    collected.push(m[3]);
    if (m[2] === " ") return { reply: { code: Number(m[1]), lines: collected }, rest: lines.slice(i + 1).join("\r\n") };
  }
  return { reply: null, rest: buffer };
}

/** Which AUTH mechanisms the server offered in its EHLO reply. */
export function authMechanisms(ehloLines: string[]): string[] {
  const line = ehloLines.find((l) => /^AUTH[ =]/i.test(l));
  return line ? line.slice(5).trim().toUpperCase().split(/\s+/) : [];
}
export const supportsStartTls = (ehloLines: string[]) => ehloLines.some((l) => /^STARTTLS$/i.test(l.trim()));

export function authPlain(user: string, pass: string): string {
  return base64Utf8(`\u0000${user}\u0000${pass}`);
}
