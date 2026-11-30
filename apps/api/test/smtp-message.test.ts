import { describe, expect, it } from "vitest";
import { authMechanisms, authPlain, buildMessage, dotStuff, encodeHeader, foldBase64, formatAddress, headerSafe, supportsStartTls, takeReply, validAddress } from "../src/smtp-message";

// RFC 2047: whitespace between two adjacent encoded-words is ignored; other spaces stay.
const decodeWord = (s: string) =>
  s.replace(/(\?=)\s+(=\?UTF-8\?B\?)/g, "$1$2").replace(/=\?UTF-8\?B\?([^?]*)\?=/g, (_, b) => Buffer.from(b, "base64").toString("utf8"));

describe("validAddress", () => {
  it("accepts ordinary addresses", () => {
    for (const a of ["jane@netcomlearning.com", "jane.doe+tag@sub.netcomlearning.com", "a_b-c@x.co"]) expect(validAddress(a)).toBe(true);
  });
  it("refuses anything that could carry a command or header", () => {
    for (const a of ["a@b.com>\r\nRCPT TO:<evil@x.io", "a b@c.com", "<a@b.com>", "a@b", "a@@b.com", 'a"b@c.com', "a@b.com\n", "", "x".repeat(250) + "@b.com"]) expect(validAddress(a)).toBe(false);
  });
});

describe("headers", () => {
  it("headerSafe removes line breaks so a header cannot be forged", () => {
    expect(headerSafe("Hi\r\nBcc: evil@x.io")).toBe("Hi Bcc: evil@x.io");
    expect(headerSafe("a\u0000b\tc")).toBe("a b c");
  });
  it("encodeHeader leaves ASCII alone and encodes the rest", () => {
    expect(encodeHeader("Plain subject")).toBe("Plain subject");
    const e = encodeHeader("Café ☕ plan");
    expect(e).toMatch(/^=\?UTF-8\?B\?/);
    expect(decodeWord(e)).toBe("Café ☕ plan");
  });
  it("encodeHeader never splits a character across words", () => {
    const long = "☕".repeat(40) + " ééé";
    expect(decodeWord(encodeHeader(long))).toBe(long);
    for (const w of encodeHeader(long).split(" ")) expect(w.length).toBeLessThanOrEqual(75);
  });
  it("formatAddress quotes or encodes the display name", () => {
    expect(formatAddress("Team PM", "n@x.com")).toBe('"Team PM" <n@x.com>');
    expect(formatAddress('Ev"il\\', "n@x.com")).toBe('"Ev\\"il\\\\" <n@x.com>');
    expect(formatAddress(undefined, "n@x.com")).toBe("n@x.com");
    expect(decodeWord(formatAddress("José", "n@x.com"))).toBe("José <n@x.com>");
    expect(() => formatAddress("x", "bad address")).toThrow();
  });
});

describe("buildMessage", () => {
  const base = {
    from: { name: "Team PM", email: "noreply@netcomlearning.com" }, to: { name: "Jane", email: "jane@netcomlearning.com" },
    subject: "Olive assigned you to “Write PRD”", text: "Hello\n.leading dot line\nbye", html: "<p>Hello</p>",
    messageId: "abc@netcomlearning.com", date: new Date("2026-11-30T10:00:00Z"), boundary: "=_testboundary",
  };
  const msg = buildMessage(base);
  it("has the required headers and a clean structure", () => {
    expect(msg).toContain("From: \"Team PM\" <noreply@netcomlearning.com>\r\n");
    expect(msg).toContain("To: \"Jane\" <jane@netcomlearning.com>\r\n");
    expect(msg).toContain("Date: Mon, 30 Nov 2026 10:00:00 +0000\r\n");
    expect(msg).toContain("Message-ID: <abc@netcomlearning.com>\r\n");
    expect(msg).toContain("Auto-Submitted: auto-generated\r\n");
    expect(msg).toContain('Content-Type: multipart/alternative; boundary="=_testboundary"');
    expect(msg.endsWith("--=_testboundary--\r\n")).toBe(true);
  });
  it("uses only CRLF line endings", () => {
    expect(/(^|[^\r])\n/.test(msg)).toBe(false);
  });
  it("encodes bodies as base64 that round-trips", () => {
    const parts = msg.split("--=_testboundary").filter((p) => p.includes("Content-Transfer-Encoding: base64"));
    expect(parts).toHaveLength(2);
    const body = (p: string) => Buffer.from(p.split("\r\n\r\n")[1].replace(/\r\n/g, ""), "base64").toString("utf8");
    expect(body(parts[0])).toBe(base.text);
    expect(body(parts[1])).toBe(base.html);
  });
  it("keeps base64 lines within 76 columns", () => {
    const big = buildMessage({ ...base, text: "word ".repeat(2000) });
    for (const line of big.split("\r\n")) expect(line.length).toBeLessThanOrEqual(998);
    expect(foldBase64("A".repeat(200)).split("\r\n").every((l) => l.length <= 76)).toBe(true);
  });
  it("cannot be tricked into adding headers through the subject or name", () => {
    const evil = buildMessage({ ...base, subject: "Hi\r\nBcc: attacker@evil.io", to: { name: "Jane\r\nBcc: x@y.io", email: "jane@netcomlearning.com" } });
    const headerLines = evil.split("\r\n\r\n")[0].split("\r\n");
    expect(headerLines.some((l) => /^bcc:/i.test(l))).toBe(false); // no forged header line
    expect(headerLines.filter((l) => /^subject:/i.test(l))).toHaveLength(1); // the text stays on the one Subject line
  });
});

describe("dotStuff", () => {
  it("doubles leading dots and normalises line endings", () => {
    expect(dotStuff("a\n.b\r\n..c\n.")).toBe("a\r\n..b\r\n...c\r\n..");
  });
  it("leaves ordinary text alone", () => expect(dotStuff("hello\nworld")).toBe("hello\r\nworld"));
});

describe("reply parsing", () => {
  it("returns nothing until a full reply has arrived", () => {
    expect(takeReply("250-first\r\n250-sec").reply).toBeNull();
    expect(takeReply("250-first\r\n").reply).toBeNull();
  });
  it("reads single and multi-line replies and keeps the remainder", () => {
    const one = takeReply("220 ready\r\nextra");
    expect(one.reply).toEqual({ code: 220, lines: ["ready"] });
    expect(one.rest).toBe("extra");
    const many = takeReply("250-mail.example\r\n250-STARTTLS\r\n250 AUTH PLAIN LOGIN\r\n");
    expect(many.reply).toEqual({ code: 250, lines: ["mail.example", "STARTTLS", "AUTH PLAIN LOGIN"] });
  });
  it("detects AUTH mechanisms and STARTTLS", () => {
    expect(authMechanisms(["mail", "STARTTLS", "AUTH PLAIN LOGIN XOAUTH2"])).toEqual(["PLAIN", "LOGIN", "XOAUTH2"]);
    expect(authMechanisms(["mail", "8BITMIME"])).toEqual([]);
    expect(supportsStartTls(["mail", "STARTTLS"])).toBe(true);
    expect(supportsStartTls(["mail"])).toBe(false);
  });
  it("encodes AUTH PLAIN", () => {
    expect(Buffer.from(authPlain("user", "pw"), "base64").toString("binary")).toBe("\u0000user\u0000pw");
  });
});
