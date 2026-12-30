// Workspace settings, members, name-only people and invites.
// Split out of index.ts; see index.ts for the order the parts are registered in.
import { dropLive, param, need, mapList, mapState, STATE_BY_NAME, parse, one, logActivity, rateLimit, uid, RANK, now, clientIp } from "../core";
import type { AppCtx, App } from "../core";
import { HTTPException } from "hono/http-exception";
import { updateWorkspaceSchema, personNameSchema, mergePersonSchema, updateMemberSchema, createInviteSchema, addMemberSchema } from "@team-pm/shared";
import type { Member, Role, AddMemberResult, InvitePreview, InviteInfo } from "@team-pm/shared";
import { requireAllowedDomain, INVITE_DEAD, inviteEmailMismatch, claimInvite } from "./auth";
import { emailConfigured, buildInviteEmail, sendEmail } from "../email";

// ---------- name-only people (assignees without an account) ----------
export const MAX_PLACEHOLDERS = 200;

export async function placeholderIn(c: AppCtx, wid: string, userId: string) {
  const p = await c.env.DB.prepare(
    "SELECT u.id, u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND m.user_id = ? AND u.placeholder = 1",
  ).bind(wid, userId).first<{ id: string; name: string }>();
  if (!p) throw new HTTPException(404, { message: "No such name-only person" });
  return p;
}

export async function nameTaken(c: AppCtx, wid: string, name: string, except = "") {
  const r = await c.env.DB.prepare(
    "SELECT 1 AS x FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND lower(u.name) = lower(?) AND u.id != ?",
  ).bind(wid, name, except).first();
  if (r) throw new HTTPException(409, { message: `Someone called "${name}" is already in this workspace.` });
}

export const MAX_OPEN_INVITES = 50;
export const EMAIL_INVITE_DAYS = 7;
export const appUrlOf = (c: AppCtx) => (c.env.APP_URL ?? new URL(c.req.url).origin).replace(/\/$/, "");

export function registerMembers(app: App) {

  // ---------- workspace, members, invites ----------
  app.get("/api/workspaces/:wid/tree", async (c: AppCtx) => {
    const wid = param(c, "wid");
    const role = await need(c, wid);
    const gs = role === "guest" ? " AND space_id IN (SELECT space_id FROM guest_spaces WHERE user_id = ?2)" : "";
    const bindFor = (sql: string) => (role === "guest" ? c.env.DB.prepare(sql.replace("?", "?1")).bind(wid, c.get("userId")) : c.env.DB.prepare(sql).bind(wid));
    const [spaces, lists] = await c.env.DB.batch([
      bindFor(`SELECT *, ${STATE_BY_NAME} FROM spaces WHERE workspace_id = ? AND archived_at IS NULL${gs.replace("space_id", "id")} ORDER BY position`),
      bindFor(`SELECT *, ${STATE_BY_NAME} FROM lists WHERE workspace_id = ? AND archived_at IS NULL${gs} ORDER BY position`),
    ]);
    const tree = (spaces.results as any[]).map((s) => ({
      id: s.id, name: s.name, color: s.color, position: s.position, state: mapState(s),
      lists: (lists.results as any[]).filter((l) => l.space_id === s.id).map(mapList),
    }));
    return c.json({ spaces: tree });
  });

  // Workspace settings: its name and time zone. Only the owner can change them, since everyone in it is affected.
  app.patch("/api/workspaces/:wid", async (c: AppCtx) => {
    const wid = param(c, "wid");
    const role = await need(c, wid);
    if (role !== "owner") throw new HTTPException(403, { message: "Only the owner can change the workspace settings" });
    const body = await parse(c, updateWorkspaceSchema);
    const ws = await one<{ name: string; timezone: string }>(c, "SELECT name, timezone FROM workspaces WHERE id = ?", wid);
    const name = body.name ?? ws.name, timezone = body.timezone ?? ws.timezone;
    const stmts: D1PreparedStatement[] = [];
    if (name !== ws.name) stmts.push(logActivity(c, wid, "workspace", wid, "renamed", { from: ws.name, to: name }));
    if (timezone !== ws.timezone) stmts.push(logActivity(c, wid, "workspace", wid, "timezone_changed", { from: ws.timezone, to: timezone }));
    if (stmts.length) await c.env.DB.batch([c.env.DB.prepare("UPDATE workspaces SET name = ?, timezone = ? WHERE id = ?").bind(name, timezone, wid), ...stmts]);
    return c.json({ id: wid, name, timezone });
  });

  app.get("/api/workspaces/:wid/members", async (c: AppCtx) => {
    const wid = param(c, "wid");
    const role = await need(c, wid);
    const [people, departments] = await c.env.DB.batch<any>([
      c.env.DB.prepare("SELECT u.id AS userId, u.name, u.email, m.role, u.placeholder, m.department_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY u.name").bind(wid),
      c.env.DB.prepare("SELECT id, name, color FROM departments WHERE workspace_id = ? ORDER BY lower(name)").bind(wid),
    ]);
    // Guests can see names (to read assignees) but not other people's email addresses, nor how the team is organised.
    const members: Member[] = people.results.map((m: any) => ({
      userId: m.userId, name: m.name, role: m.role, placeholder: !!m.placeholder,
      email: m.placeholder || (role === "guest" && m.userId !== c.get("userId")) ? "" : m.email,
      departmentId: role === "guest" ? null : m.department_id,
    }));
    return c.json({ members, departments: role === "guest" ? [] : departments.results });
  });

  // Any member can add a name so work can be assigned to someone who has no account yet.
  app.post("/api/workspaces/:wid/people", async (c: AppCtx) => {
    const wid = param(c, "wid");
    await need(c, wid, "member");
    await rateLimit(c, `people:${c.get("userId")}`, 60, 3600);
    const { name } = await parse(c, personNameSchema);
    await nameTaken(c, wid, name);
    const count = await one<{ n: number }>(c,
      "SELECT count(*) AS n FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND u.placeholder = 1", wid);
    if (count.n >= MAX_PLACEHOLDERS) throw new HTTPException(400, { message: `A workspace can have up to ${MAX_PLACEHOLDERS} name-only people.` });
    const id = uid();
    // "placeholder:<id>" is not an email address, so it can never be typed into sign-in, sign-up or password reset,
    // and "!" is not a password hash, so it never verifies.
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT INTO users (id, email, name, password_hash, placeholder) VALUES (?,?,?,?,1)").bind(id, `placeholder:${id}`, name, "!"),
      c.env.DB.prepare("INSERT INTO memberships (workspace_id, user_id, role) VALUES (?,?,'member')").bind(wid, id),
      logActivity(c, wid, "member", id, "placeholder_added", { name }),
    ]);
    const member: Member = { userId: id, name, email: "", role: "member", placeholder: true };
    return c.json(member, 201);
  });

  app.patch("/api/workspaces/:wid/people/:userId", async (c: AppCtx) => {
    const wid = param(c, "wid"), target = param(c, "userId");
    await need(c, wid, "member");
    const p = await placeholderIn(c, wid, target);
    const { name } = await parse(c, personNameSchema);
    await nameTaken(c, wid, name, target);
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE users SET name = ? WHERE id = ? AND placeholder = 1").bind(name, target),
      logActivity(c, wid, "member", target, "placeholder_renamed", { from: p.name, to: name }),
    ]);
    return c.json({ ok: true });
  });

  // When the person joins for real, an admin hands everything assigned to the name over to their account.
  app.post("/api/workspaces/:wid/people/:userId/merge", async (c: AppCtx) => {
    const wid = param(c, "wid"), target = param(c, "userId");
    await need(c, wid, "admin");
    const p = await placeholderIn(c, wid, target);
    const { intoUserId } = await parse(c, mergePersonSchema);
    const into = await c.env.DB.prepare(
      "SELECT u.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND m.user_id = ? AND u.placeholder = 0 AND m.role != 'guest'",
    ).bind(wid, intoUserId).first();
    if (!into) throw new HTTPException(400, { message: "Choose a member or admin with an account." });
    const mine = "SELECT id FROM tasks WHERE workspace_id = ?3";
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT OR IGNORE INTO task_assignees (task_id, user_id) SELECT task_id, ?2 FROM task_assignees WHERE user_id = ?1 AND task_id IN (${mine})`).bind(target, intoUserId, wid),
      c.env.DB.prepare(`INSERT OR IGNORE INTO task_watchers (task_id, user_id) SELECT task_id, ?2 FROM task_watchers WHERE user_id = ?1 AND task_id IN (${mine})`).bind(target, intoUserId, wid),
      c.env.DB.prepare("UPDATE automations SET action_value = ?2 WHERE action_type = 'assign_user' AND action_value = ?1 AND workspace_id = ?3").bind(target, intoUserId, wid),
      c.env.DB.prepare("UPDATE tasks SET assigned_by = ?2 WHERE assigned_by = ?1 AND workspace_id = ?3").bind(target, intoUserId, wid),
      // The account keeps its own department; if it has none, it takes over the name's.
      c.env.DB.prepare("UPDATE memberships SET department_id = (SELECT department_id FROM memberships WHERE workspace_id = ?1 AND user_id = ?2) WHERE workspace_id = ?1 AND user_id = ?3 AND department_id IS NULL").bind(wid, target, intoUserId),
      c.env.DB.prepare("DELETE FROM users WHERE id = ? AND placeholder = 1").bind(target),
      logActivity(c, wid, "member", target, "placeholder_merged", { name: p.name, into: intoUserId }),
    ]);
    return c.json({ ok: true });
  });

  app.patch("/api/workspaces/:wid/members/:userId", async (c: AppCtx) => {
    const wid = param(c, "wid"), target = param(c, "userId");
    const role = await need(c, wid, "admin");
    const { role: newRole } = await parse(c, updateMemberSchema);
    const current = await one<{ role: Role; placeholder: number }>(c, "SELECT m.role, u.placeholder FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND m.user_id = ?", wid, target);
    if (current.placeholder) throw new HTTPException(400, { message: "A name without an account has no role." });
    if (current.role === "owner" || newRole === "owner") throw new HTTPException(400, { message: "Ownership cannot be changed here" });
    if (role !== "owner" && RANK[newRole] >= RANK.admin) throw new HTTPException(403, { message: "Only the owner can grant admin" });
    // Peers cannot demote or lock out each other: changing an admin is the owner's call.
    if (role !== "owner" && RANK[current.role] >= RANK.admin) throw new HTTPException(403, { message: "Only the owner can change an admin's role" });
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE memberships SET role = ? WHERE workspace_id = ? AND user_id = ?").bind(newRole, wid, target),
      logActivity(c, wid, "member", target, "role_changed", { role: newRole }),
    ]);
    await dropLive(c, target, wid);
    return c.json({ ok: true });
  });

  app.delete("/api/workspaces/:wid/members/:userId", async (c: AppCtx) => {
    const wid = param(c, "wid"), target = param(c, "userId");
    const role = await need(c, wid, "admin");
    const current = await one<{ role: Role }>(c, "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?", wid, target);
    if (current.role === "owner") throw new HTTPException(400, { message: "The owner cannot be removed" });
    if (role !== "owner" && RANK[current.role] >= RANK.admin) throw new HTTPException(403, { message: "Only the owner can remove an admin" });
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM task_assignees WHERE user_id = ? AND task_id IN (SELECT id FROM tasks WHERE workspace_id = ?)").bind(target, wid),
      // Nothing about this workspace reaches them any more, and nothing old comes back if they are added again.
      c.env.DB.prepare("DELETE FROM task_watchers WHERE user_id = ? AND task_id IN (SELECT id FROM tasks WHERE workspace_id = ?)").bind(target, wid),
      c.env.DB.prepare("DELETE FROM notifications WHERE user_id = ? AND workspace_id = ?").bind(target, wid),
      c.env.DB.prepare("DELETE FROM guest_spaces WHERE user_id = ? AND workspace_id = ?").bind(target, wid),
      c.env.DB.prepare("DELETE FROM memberships WHERE workspace_id = ? AND user_id = ?").bind(wid, target),
      // A name-only person belongs to this workspace alone, so removing them removes them entirely.
      c.env.DB.prepare("DELETE FROM users WHERE id = ? AND placeholder = 1").bind(target),
      logActivity(c, wid, "member", target, "removed"),
    ]);
    await dropLive(c, target, wid);
    return c.json({ ok: true });
  });

  app.post("/api/workspaces/:wid/invites", async (c: AppCtx) => {
    const wid = param(c, "wid");
    const viewerRole = await need(c, wid, "admin");
    const { role, singleUse } = await parse(c, createInviteSchema);
    // An admin invite is a way to create a new admin, so it follows the same rule as promoting someone: owner only.
    if (role === "admin" && viewerRole !== "owner") throw new HTTPException(403, { message: "Only the owner can invite an admin" });
    const token = uid().replace(/-/g, "") + uid().replace(/-/g, "").slice(0, 8);
    // A link that creates an admin is the most dangerous one to leave lying around, so it lives for a day, not a week.
    const expires = new Date(Date.now() + (role === "admin" ? 1 : 7) * 864e5).toISOString();
    // Keep a tidy list: an admin can have only so many open links at once.
    const open = await one<{ n: number }>(c, "SELECT count(*) AS n FROM invites WHERE workspace_id = ? AND expires_at > ?", wid, now());
    if (open.n >= MAX_OPEN_INVITES) throw new HTTPException(400, { message: `There are already ${MAX_OPEN_INVITES} open invite links. Revoke some you no longer need.` });
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT INTO invites (token, workspace_id, role, created_by, expires_at, max_uses) VALUES (?,?,?,?,?,?)")
        .bind(token, wid, role, c.get("userId"), expires, singleUse ? 1 : null),
      logActivity(c, wid, "invite", token.slice(0, 8), "created", { role, singleUse }),
    ]);
    return c.json({ token, role, expiresAt: expires, singleUse }, 201);
  });

  // Add someone by email. The owner can add admins, members and guests; an admin can add members and guests.
  // Someone who already has an account is added at once; anyone else gets a single-use invite that only works for their
  // address. Either way they are emailed. If the email cannot be sent, the link comes back so it can be shared by hand.
  app.post("/api/workspaces/:wid/members/add", async (c: AppCtx) => {
    const wid = param(c, "wid");
    const viewerRole = await need(c, wid, "admin");
    await rateLimit(c, `addmember:${c.get("userId")}`, 60, 3600);
    const { email, name, role } = await parse(c, addMemberSchema);
    if (role === "admin" && viewerRole !== "owner") throw new HTTPException(403, { message: "Only the owner can add an admin" });
    requireAllowedDomain(c.env, email);
    const ws = await one<{ name: string }>(c, "SELECT name FROM workspaces WHERE id = ?", wid);
    const inviter = await one<{ name: string }>(c, "SELECT name FROM users WHERE id = ?", c.get("userId"));
    const existing = await c.env.DB.prepare("SELECT id, name FROM users WHERE email = ? AND placeholder = 0").bind(email).first<{ id: string; name: string }>();
    const appUrl = appUrlOf(c);
    let status: AddMemberResult["status"], link: string, recipientName: string | null;

    if (existing) {
      const already = await c.env.DB.prepare("SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?").bind(wid, existing.id).first<{ role: Role }>();
      if (already) throw new HTTPException(409, { message: `${existing.name} is already in this workspace (as ${already.role}).` });
      await c.env.DB.batch([
        c.env.DB.prepare("INSERT INTO memberships (workspace_id, user_id, role) VALUES (?,?,?)").bind(wid, existing.id, role),
        // Any invites still waiting for this address are no longer needed.
        c.env.DB.prepare("DELETE FROM invites WHERE workspace_id = ? AND email = ?").bind(wid, email),
        logActivity(c, wid, "member", existing.id, "added", { role, email }),
      ]);
      status = "added"; link = `${appUrl}/w/${wid}/my`; recipientName = existing.name;
    } else {
      const open = await one<{ n: number }>(c, "SELECT count(*) AS n FROM invites WHERE workspace_id = ? AND expires_at > ? AND (email IS NULL OR email != ?)", wid, now(), email);
      if (open.n >= MAX_OPEN_INVITES) throw new HTTPException(400, { message: `There are already ${MAX_OPEN_INVITES} open invites. Revoke some you no longer need.` });
      const token = uid().replace(/-/g, "") + uid().replace(/-/g, "").slice(0, 8);
      const expires = new Date(Date.now() + EMAIL_INVITE_DAYS * 864e5).toISOString();
      await c.env.DB.batch([
        // Sending again replaces the earlier invite to the same address, so only the newest link works.
        c.env.DB.prepare("DELETE FROM invites WHERE workspace_id = ? AND email = ?").bind(wid, email),
        c.env.DB.prepare("INSERT INTO invites (token, workspace_id, role, created_by, expires_at, max_uses, email, name) VALUES (?,?,?,?,?,1,?,?)")
          .bind(token, wid, role, c.get("userId"), expires, email, name || null),
        logActivity(c, wid, "invite", token.slice(0, 8), "emailed", { role, email }),
      ]);
      status = "invited"; link = `${appUrl}/invite/${token}`; recipientName = name || null;
    }

    let emailed = false, emailError: string | undefined;
    if (!emailConfigured(c.env)) emailError = "Email is not set up on this server.";
    else {
      try {
        const mail = buildInviteEmail({ recipientName, inviterName: inviter.name, workspaceName: ws.name, role, link, hasAccount: status === "added", days: EMAIL_INVITE_DAYS });
        await sendEmail(c.env, { to: email, toName: recipientName ?? undefined, ...mail });
        emailed = true;
      } catch (e) {
        console.error("invite email failed", (e as Error).message);
        emailError = "The email could not be sent.";
      }
    }
    const out: AddMemberResult = { status, email, role, emailed, ...(emailError ? { emailError } : {}), link };
    return c.json(out, 201);
  });

  // What the sign-up page shows about an invite: whose workspace, which role, and the address it was sent to.
  // Only someone holding the link's secret can ask.
  app.get("/api/auth/invite/:token", async (c: AppCtx) => {
    await rateLimit(c, `invitepreview:${clientIp(c)}`, 60, 3600);
    const r = await c.env.DB.prepare(
      `SELECT i.role, i.email, i.name, w.name AS workspace_name, u.name AS inviter FROM invites i JOIN workspaces w ON w.id = i.workspace_id
     LEFT JOIN users u ON u.id = i.created_by WHERE i.token = ? AND i.expires_at > ? AND (i.max_uses IS NULL OR i.uses < i.max_uses)`,
    ).bind(param(c, "token"), now()).first<any>();
    if (!r) throw new HTTPException(404, { message: INVITE_DEAD });
    const out: InvitePreview = { workspaceName: r.workspace_name, role: r.role, invitedBy: r.inviter ?? "A teammate", email: r.email, name: r.name };
    return c.json(out);
  });

  // The open invite links, so an admin can see what is out there and take a link back.
  // A link's secret is shown only to the person who made it; everyone else sees that it exists and can revoke it.
  app.get("/api/workspaces/:wid/invites", async (c: AppCtx) => {
    const wid = param(c, "wid");
    await need(c, wid, "admin");
    const { results } = await c.env.DB.prepare(
      `SELECT i.rowid AS id, i.token, i.role, i.created_by, i.created_at, i.expires_at, i.uses, i.max_uses, i.email, i.name, u.name AS created_by_name
     FROM invites i LEFT JOIN users u ON u.id = i.created_by
     WHERE i.workspace_id = ? AND i.expires_at > ? AND (i.max_uses IS NULL OR i.uses < i.max_uses)
     ORDER BY i.created_at DESC, i.rowid DESC LIMIT 100`,
    ).bind(wid, now()).all<any>();
    const me = c.get("userId");
    const invites: InviteInfo[] = results.map((r) => ({
      id: r.id, role: r.role, createdByName: r.created_by_name ?? "Former member", createdAt: r.created_at, expiresAt: r.expires_at,
      uses: r.uses, maxUses: r.max_uses, mine: r.created_by === me, email: r.email ?? null, name: r.name ?? null, ...(r.created_by === me ? { token: r.token } : {}),
    }));
    return c.json({ invites });
  });

  // Revoking kills the link at once. The owner can revoke any link; an admin can revoke member and guest links,
  // and their own admin links, but not an admin link the owner made.
  app.delete("/api/workspaces/:wid/invites/:id", async (c: AppCtx) => {
    const wid = param(c, "wid");
    const role = await need(c, wid, "admin");
    const rowid = Number(param(c, "id"));
    if (!Number.isInteger(rowid)) throw new HTTPException(404, { message: "Not found" });
    const inv = await one<any>(c, "SELECT rowid AS id, token, role, created_by FROM invites WHERE rowid = ? AND workspace_id = ?", rowid, wid);
    if (role !== "owner" && inv.role === "admin" && inv.created_by !== c.get("userId")) throw new HTTPException(403, { message: "Only the owner can revoke an admin invite made by someone else" });
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM invites WHERE rowid = ? AND workspace_id = ?").bind(rowid, wid),
      logActivity(c, wid, "invite", String(inv.token).slice(0, 8), "revoked", { role: inv.role }),
    ]);
    return c.json({ ok: true });
  });

  app.post("/api/invites/:token/accept", async (c: AppCtx) => {
    await rateLimit(c, `invite:${c.get("userId")}`, 20, 3600);
    const token = param(c, "token");
    const inv = await c.env.DB.prepare("SELECT workspace_id FROM invites WHERE token = ? AND expires_at > ?").bind(token, now()).first<{ workspace_id: string }>();
    if (inv) {
      // Someone who is already in simply lands there; the link is not used up by them.
      const already = await c.env.DB.prepare("SELECT 1 AS x FROM memberships WHERE workspace_id = ? AND user_id = ?").bind(inv.workspace_id, c.get("userId")).first();
      if (already) return c.json({ workspaceId: inv.workspace_id });
    }
    const me = await one<{ email: string }>(c, "SELECT email FROM users WHERE id = ?", c.get("userId"));
    const mismatch = await inviteEmailMismatch(c.env, token, me.email);
    if (mismatch) throw new HTTPException(403, { message: mismatch });
    const claimed = await claimInvite(c.env, token, me.email);
    if (!claimed) throw new HTTPException(400, { message: "This invite link is invalid, has expired, was revoked or has already been used" });
    await c.env.DB.prepare("INSERT OR IGNORE INTO memberships (workspace_id, user_id, role) VALUES (?,?,?)")
      .bind(claimed.workspace_id, c.get("userId"), claimed.role).run();
    return c.json({ workspaceId: claimed.workspace_id });
  });
}
