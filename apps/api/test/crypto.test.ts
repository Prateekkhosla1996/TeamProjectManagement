import { describe, expect, it } from "vitest";
import { hashPassword, signJwt, verifyJwt, verifyPassword } from "../src/crypto";

const SECRET = "test-secret-that-is-at-least-32-chars-long!!";

describe("passwords", () => {
  it("verifies the right password and rejects the wrong one", async () => {
    const h = await hashPassword("correct horse battery staple");
    expect(await verifyPassword("correct horse battery staple", h)).toBe(true);
    expect(await verifyPassword("wrong", h)).toBe(false);
  });
  it("salts each hash", async () => {
    expect(await hashPassword("same")).not.toBe(await hashPassword("same"));
  });
  it("rejects malformed stored hashes", async () => {
    expect(await verifyPassword("x", "garbage")).toBe(false);
    expect(await verifyPassword("x", "pbkdf2$1$$")).toBe(false);
  });
});

describe("jwt", () => {
  it("round-trips a payload", async () => {
    const t = await signJwt({ sub: "u1" }, SECRET);
    expect((await verifyJwt(t, SECRET))?.sub).toBe("u1");
  });
  it("rejects a wrong secret", async () => {
    expect(await verifyJwt(await signJwt({ sub: "u1" }, SECRET), "another-secret-another-secret-another")).toBeNull();
  });
  it("rejects a tampered payload", async () => {
    const [h, , s] = (await signJwt({ sub: "u1" }, SECRET)).split(".");
    const forged = btoa(JSON.stringify({ sub: "admin", exp: 9999999999 })).replace(/=+$/, "");
    expect(await verifyJwt(`${h}.${forged}.${s}`, SECRET)).toBeNull();
  });
  it("rejects expired tokens", async () => {
    expect(await verifyJwt(await signJwt({ sub: "u1" }, SECRET, -10), SECRET)).toBeNull();
  });
  it("rejects garbage", async () => {
    expect(await verifyJwt("not-a-token", SECRET)).toBeNull();
    expect(await verifyJwt("a.b.c", SECRET)).toBeNull();
  });
});
