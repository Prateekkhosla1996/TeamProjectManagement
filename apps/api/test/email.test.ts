import { describe, expect, it } from "vitest";
import { buildEmail, clean, emailConfigured, escapeHtml, parseFrom, smtpSettings } from "../src/email";

const item = (over = {}) => ({ type: "assigned" as const, actorName: "Olive", taskTitle: "Write PRD", url: "https://app.test/w/1/l/2?task=3", ...over });
const opts = { appUrl: "https://app.test", mode: "instant" as const, recipientName: "Max" };

describe("buildEmail", () => {
  it("uses a specific subject for a single notification", () => {
    const e = buildEmail([item()], opts);
    expect(e.subject).toContain("Olive assigned you to");
    expect(e.subject).toContain("Write PRD");
    expect(e.text).toContain("https://app.test/w/1/l/2?task=3");
    expect(e.html).toContain('href="https://app.test/w/1/l/2?task=3"');
  });
  it("summarises several notifications", () => {
    expect(buildEmail([item(), item({ type: "overdue" })], opts).subject).toBe("2 new updates in Team PM");
    expect(buildEmail([item(), item()], { ...opts, mode: "digest" }).subject).toBe("Your Team PM digest: 2 updates");
  });
  it("escapes markup in titles and names (no HTML injection)", () => {
    const e = buildEmail([item({ taskTitle: '<img src=x onerror=alert(1)>"', actorName: "<b>Eve</b>" })], opts);
    expect(e.html).not.toContain("<img");
    expect(e.html).not.toContain("<b>Eve");
    expect(e.html).toContain("&lt;img");
  });
  it("keeps newlines out of the subject (header injection)", () => {
    const e = buildEmail([item({ taskTitle: "Hi\r\nBcc: attacker@example.com" })], opts);
    expect(e.subject).not.toMatch(/[\r\n]/);
  });
  it("truncates very long titles", () => {
    expect(buildEmail([item({ taskTitle: "x".repeat(500) })], opts).subject.length).toBeLessThan(200);
  });
  it("includes how to turn emails off", () => {
    expect(buildEmail([item()], opts).text).toContain("Account");
  });
});

describe("helpers", () => {
  it("escapeHtml", () => expect(escapeHtml(`<a href="x">&'`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&#39;"));
  it("clean strips control characters", () => expect(clean("a\nb\tc\u0000d")).toBe("a b c d"));
  it("parseFrom reads name and address", () => {
    expect(parseFrom("Team PM <noreply@example.com>")).toEqual({ name: "Team PM", email: "noreply@example.com" });
    expect(parseFrom('"Acme, Inc" <a@b.co>')).toEqual({ name: "Acme, Inc", email: "a@b.co" });
    expect(parseFrom("plain@example.com")).toEqual({ name: "Team PM", email: "plain@example.com" });
  });
  it("smtpSettings fills in sensible defaults and rejects nonsense", () => {
    expect(smtpSettings({ SMTP_HOST: "smtp.example.com" })).toEqual({ host: "smtp.example.com", port: 587, security: "starttls" });
    expect(smtpSettings({ SMTP_HOST: "smtp.example.com", SMTP_PORT: "465" })).toEqual({ host: "smtp.example.com", port: 465, security: "tls" });
    expect(smtpSettings({ SMTP_HOST: "h", SMTP_SECURITY: "TLS" })?.security).toBe("tls");
    expect(smtpSettings({ SMTP_HOST: "" })).toBeNull();
    expect(smtpSettings({})).toBeNull();
    expect(smtpSettings({ SMTP_HOST: "h", SMTP_SECURITY: "ssl3" })).toBeNull();
    expect(smtpSettings({ SMTP_HOST: "h", SMTP_PORT: "99999" })).toBeNull();
  });
  it("emailConfigured for smtp needs a host and a valid sender, but no API key", () => {
    expect(emailConfigured({ EMAIL_PROVIDER: "smtp", SMTP_HOST: "smtp.example.com", EMAIL_FROM: "Team PM <noreply@example.com>" })).toBe(true);
    expect(emailConfigured({ EMAIL_PROVIDER: "smtp", SMTP_HOST: "smtp.example.com" })).toBe(false);
    expect(emailConfigured({ EMAIL_PROVIDER: "smtp", EMAIL_FROM: "noreply@example.com" })).toBe(false);
    expect(emailConfigured({ EMAIL_PROVIDER: "smtp", SMTP_HOST: "h", EMAIL_FROM: "not an address" })).toBe(false);
  });
  it("emailConfigured needs a provider, key and sender", () => {
    expect(emailConfigured({})).toBe(false);
    expect(emailConfigured({ EMAIL_PROVIDER: "brevo" })).toBe(false);
    expect(emailConfigured({ EMAIL_PROVIDER: "brevo", EMAIL_API_KEY: "k", EMAIL_FROM: "a@b.co" })).toBe(true);
    expect(emailConfigured({ EMAIL_PROVIDER: "log" })).toBe(true);
    expect(emailConfigured({ EMAIL_PROVIDER: "smtp", EMAIL_API_KEY: "k", EMAIL_FROM: "a@b.co" })).toBe(false);
  });
});
