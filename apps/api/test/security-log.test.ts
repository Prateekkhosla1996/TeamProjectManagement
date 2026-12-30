import { describe, expect, it } from "vitest";
import { logPath, shouldLog } from "../src/core";

describe("security log", () => {
  it("records sign-ins, refusals, blocks and errors, and leaves ordinary use out", () => {
    expect(shouldLog("POST", "/api/auth/login", 401)).toBe(true);
    expect(shouldLog("POST", "/api/auth/verify", 200)).toBe(true);
    expect(shouldLog("POST", "/api/me/password", 200)).toBe(true);
    expect(shouldLog("POST", "/api/workspaces/w/members/u/reset-link", 201)).toBe(true);
    for (const status of [403, 429, 500, 503]) expect(shouldLog("GET", "/api/lists/1", status)).toBe(true);
    expect(shouldLog("GET", "/api/lists/1", 200)).toBe(false);
    expect(shouldLog("GET", "/api/me", 401)).toBe(false);
    expect(shouldLog("PATCH", "/api/tasks/1", 200)).toBe(false);
  });
  it("keeps ids but never an invite token", () => {
    expect(logPath("/api/workspaces/f05a2c00-c92d-418e-8302-4738dc950cc5/members")).toBe("/api/workspaces/f05a2c00-c92d-418e-8302-4738dc950cc5/members");
    expect(logPath(`/api/auth/invite/${"a1".repeat(20)}`)).toBe("/api/auth/invite/:hidden");
    expect(logPath(`/api/invites/${"0f".repeat(20)}/accept`)).toBe("/api/invites/:hidden/accept");
  });
});
