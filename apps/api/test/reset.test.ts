import { describe, expect, it } from "vitest";
import { RESET_TTL_MINUTES, newResetToken, plausibleToken, resetExpiry, sha256Hex } from "../src/reset";
import { buildResetEmail } from "../src/email";

describe("reset tokens", () => {
  it("are long, URL-safe and never repeat", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const t = newResetToken();
      expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 bytes -> 43 base64url characters
      expect(plausibleToken(t)).toBe(true);
      seen.add(t);
    }
    expect(seen.size).toBe(200);
  });
  it("are stored as a stable one-way hash", async () => {
    const t = newResetToken();
    expect(await sha256Hex(t)).toBe(await sha256Hex(t));
    expect(await sha256Hex(t)).toMatch(/^[0-9a-f]{64}$/);
    expect(await sha256Hex(t)).not.toContain(t);
    expect(await sha256Hex("a")).toBe("ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb");
  });
  it("expire after the configured time", () => {
    const base = Date.UTC(2026, 11, 1, 10, 0, 0);
    expect(resetExpiry(base)).toBe("2026-12-01T11:00:00.000Z");
    expect(RESET_TTL_MINUTES).toBe(60);
  });
  it("rejects implausible tokens before any lookup", () => {
    for (const bad of ["", "short", "x".repeat(200), "a b c".repeat(20), "../../etc/passwd" + "a".repeat(30), null, 42, undefined]) expect(plausibleToken(bad)).toBe(false);
  });
});

describe("buildResetEmail", () => {
  const mail = buildResetEmail({ recipientName: 'Jane <b>"Doe"</b>', link: "https://app.test/reset-password?token=abc_DEF-123", minutes: 60, appUrl: "https://app.test" });
  it("states the purpose, the link and the expiry", () => {
    expect(mail.subject).toBe("Reset your Team PM password");
    expect(mail.text).toContain("https://app.test/reset-password?token=abc_DEF-123");
    expect(mail.text).toContain("60 minutes");
    expect(mail.html).toContain('href="https://app.test/reset-password?token=abc_DEF-123"');
  });
  it("tells people what to do if they did not ask", () => {
    expect(mail.text).toMatch(/did not (ask|request)/i);
    expect(mail.html).toMatch(/did not (ask|request)/i);
  });
  it("escapes the name so it cannot inject markup", () => {
    expect(mail.html).not.toContain("<b>");
    expect(mail.html).toContain("&lt;b&gt;");
  });
});
