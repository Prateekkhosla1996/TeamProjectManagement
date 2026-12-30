// Push notification devices, connector connections and test pushes.
// Split out of index.ts; see index.ts for the order the parts are registered in.
import { rateLimit, parse, uid, param, need, one, RANK, logActivity } from "../core";
import type { AppCtx, App } from "../core";
import { vapidFor, pushConfigured, pushToUser, runPushReminders } from "../pushJobs";
import { HTTPException } from "hono/http-exception";
import { pushSubscriptionSchema, pushRemoveSchema } from "@team-pm/shared";
import type { Role } from "@team-pm/shared";
import { pushEndpointAllowed } from "../push";
import { connectorHelpers } from "./connector";
import { issueResetToken, resetLink } from "./auth";
import { RESET_TTL_MINUTES } from "../reset";
import { buildResetEmail, emailConfigured, sendEmail } from "../email";
import { maskEmail } from "../otp";

// ---------- push notifications ----------
export const MAX_DEVICES = 10;

export function registerPush(app: App) {

  // The public key browsers need to subscribe, or null when push is not set up on this server.
  app.get("/api/push/config", async (c: AppCtx) => {
    const v = await vapidFor(c.env);
    return c.json({ publicKey: v?.publicKey ?? null });
  });

  // This person's devices (no endpoints or keys: those stay on the server).
  app.get("/api/push/subscriptions", async (c: AppCtx) => {
    const { results } = await c.env.DB.prepare("SELECT id, device, created_at, last_sent_at FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC").bind(c.get("userId")).all<any>();
    return c.json({ devices: results.map((r) => ({ id: r.id, device: r.device, createdAt: r.created_at, lastSentAt: r.last_sent_at })) });
  });

  app.post("/api/push/subscriptions", async (c: AppCtx) => {
    if (!pushConfigured(c.env)) throw new HTTPException(503, { message: "Push notifications are not set up on this server." });
    await rateLimit(c, `pushsub:${c.get("userId")}`, 30, 3600);
    const b = await parse(c, pushSubscriptionSchema);
    if (!pushEndpointAllowed(b.endpoint, c.env.PUSH_PROVIDER === "log")) throw new HTTPException(400, { message: "This browser's push service is not supported." });
    const me = c.get("userId");
    // A device belongs to whoever turned push on last: signing in as someone else on the same browser moves it to them.
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, device) VALUES (?,?,?,?,?,?)
       ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, device = excluded.device, failures = 0, created_at = datetime('now')`,
      ).bind(uid(), me, b.endpoint, b.keys.p256dh, b.keys.auth, (b.device ?? "").slice(0, 80)),
      // Keep the newest devices only.
      c.env.DB.prepare(`DELETE FROM push_subscriptions WHERE user_id = ?1 AND id NOT IN (SELECT id FROM push_subscriptions WHERE user_id = ?1 ORDER BY created_at DESC LIMIT ${MAX_DEVICES})`).bind(me),
    ]);
    return c.json({ ok: true }, 201);
  });

  // Turn push off for one device: by its endpoint (from that browser) or by id (from the device list).
  app.post("/api/push/subscriptions/remove", async (c: AppCtx) => {
    const b = await parse(c, pushRemoveSchema);
    await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE user_id = ? AND (endpoint = ? OR id = ?)").bind(c.get("userId"), b.endpoint ?? "", b.id ?? "").run();
    return c.json({ ok: true });
  });

  // "Send a test notification" on the Account page.
  app.post("/api/push/test", async (c: AppCtx) => {
    if (!pushConfigured(c.env)) throw new HTTPException(503, { message: "Push notifications are not set up on this server." });
    await rateLimit(c, `pushtest:${c.get("userId")}`, 10, 3600);
    const r = await pushToUser(c.env, c.get("userId"), { title: "Team PM", body: "Push notifications work on this device.", url: "/", tag: "test" }, MAX_DEVICES, "high");
    return c.json({ sent: r.sent, failed: r.failed });
  });

  // Local development only: what the "log" push provider recorded for the signed-in person.
  app.get("/api/dev/pushes", async (c: AppCtx) => {
    if (c.env.DEV_ALLOW_IP_HEADER !== "1" || c.env.PUSH_PROVIDER !== "log") throw new HTTPException(404, { message: "Not found" });
    const { results } = await c.env.DB.prepare("SELECT title, body, url, bytes, created_at FROM push_log WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 50").bind(c.get("userId")).all();
    return c.json({ pushes: results });
  });
  app.post("/api/dev/push-reminders", async (c: AppCtx) => {
    if (c.env.DEV_ALLOW_IP_HEADER !== "1" || c.env.PUSH_PROVIDER !== "log") throw new HTTPException(404, { message: "Not found" });
    const at = c.req.query("at");
    return c.json({ requests: await runPushReminders(c.env, at ? new Date(at) : new Date()) });
  });

  // The apps this person has connected, so they can see and end them from the Account page.
  app.get("/api/me/connections", async (c: AppCtx) => {
    const oauth = connectorHelpers(c);
    const { items } = await oauth.listUserGrants(c.get("userId"), { limit: 100 });
    return c.json({
      connections: items.map((g) => ({
        id: g.id, name: String(g.metadata?.label ?? "An app").slice(0, 100), canChange: g.scope.includes("write"),
        connectedAt: new Date(g.createdAt * 1000).toISOString(), expiresAt: g.expiresAt ? new Date(g.expiresAt * 1000).toISOString() : null,
      })),
    });
  });

  app.delete("/api/me/connections/:id", async (c: AppCtx) => {
    const oauth = connectorHelpers(c);
    const id = param(c, "id");
    const { items } = await oauth.listUserGrants(c.get("userId"), { limit: 100 });
    if (!items.some((g) => g.id === id)) throw new HTTPException(404, { message: "No such connection" });
    await oauth.revokeGrant(id, c.get("userId"));
    return c.json({ ok: true });
  });

  // An admin starts a password reset for someone. Whoever holds the link can sign in as that person, so it is emailed to them
  // and never shown to the admin. Only owners may do this for admins, and it is logged.
  // Without email the link has to be handed over, so then it is only given out for people who belong to this workspace alone:
  // an account reaches everything its person can see, in other workspaces too.
  app.post("/api/workspaces/:wid/members/:userId/reset-link", async (c: AppCtx) => {
    const wid = param(c, "wid"), target = param(c, "userId");
    const role = await need(c, wid, "admin");
    await rateLimit(c, `resetlink:${c.get("userId")}`, 20, 3600);
    if (target === c.get("userId")) throw new HTTPException(400, { message: "Use Account, Change password for your own password." });
    const m = await one<{ role: Role; placeholder: number; email: string; name: string }>(c, "SELECT m.role, u.placeholder, u.email, u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND m.user_id = ?", wid, target);
    // A reset link would turn a name into a sign-in; a real person joins through an invite and is then merged instead.
    if (m.placeholder) throw new HTTPException(400, { message: "This name has no account. Invite the person, then merge the name into their account." });
    if (RANK[m.role] >= RANK.admin && role !== "owner") throw new HTTPException(403, { message: "Only the owner can reset an admin's or owner's password." });
    const byEmail = emailConfigured(c.env);
    if (!byEmail) {
      const other = await c.env.DB.prepare("SELECT 1 AS x FROM memberships WHERE user_id = ? AND workspace_id != ?").bind(target, wid).first();
      if (other) throw new HTTPException(403, { message: "This person also belongs to another workspace, so only they can reset their password." });
    }
    const token = await issueResetToken(c.env, target, c.get("userId"));
    const link = resetLink(c, token);
    if (byEmail) {
      try {
        await sendEmail(c.env, { to: m.email, toName: m.name, ...buildResetEmail({ recipientName: m.name, link, minutes: RESET_TTL_MINUTES, appUrl: c.env.APP_URL ?? new URL(c.req.url).origin }) });
      } catch (e) {
        console.error("password reset email failed:", (e as Error).message);
        await c.env.DB.prepare("DELETE FROM password_resets WHERE user_id = ?").bind(target).run();
        throw new HTTPException(503, { message: "The email could not be sent just now. Please try again in a minute." });
      }
    }
    await logActivity(c, wid, "member", target, "reset_link_created").run();
    return c.json({ sentTo: byEmail ? maskEmail(m.email) : null, url: byEmail ? null : link, expiresInMinutes: RESET_TTL_MINUTES }, 201);
  });
}
