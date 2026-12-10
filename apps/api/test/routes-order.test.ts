import { describe, expect, it } from "vitest";
import { honoApp } from "../src/index";

// Requests are matched in registration order, and the routes now live in separate modules (see src/index.ts).
// These checks catch a module being registered in the wrong place, which would otherwise fail silently.
describe("route order", () => {
  const routes = (honoApp as unknown as { routes: { method: string; path: string }[] }).routes;
  const guards = routes.map((r, i) => (r.method === "ALL" && r.path === "/api/*" ? i : -1)).filter((i) => i >= 0);

  it("runs the hardening middleware before anything else", () => {
    expect(guards[0]).toBe(0);
  });
  it("has exactly one sign-in check after it", () => {
    expect(guards).toHaveLength(2);
  });
  it("registers only health and sign-in routes before the sign-in check", () => {
    const before = routes.slice(1, guards[1]);
    expect(before.length).toBeGreaterThan(0);
    for (const r of before) expect(r.path === "/api/health" || r.path.startsWith("/api/auth/"), `${r.method} ${r.path} is before the sign-in check`).toBe(true);
  });
  it("keeps the workspace, task and account routes after the sign-in check", () => {
    const after = new Set(routes.slice(guards[1] + 1).map((r) => `${r.method} ${r.path}`));
    for (const r of ["GET /api/me", "PATCH /api/workspaces/:wid", "GET /api/tasks/:id", "GET /api/workspaces/:wid/dashboard", "POST /api/tasks/:id/attachments"]) {
      expect(after.has(r), r).toBe(true);
    }
  });
  it("has no route registered twice", () => {
    const keys = routes.filter((r) => r.method !== "ALL").map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
