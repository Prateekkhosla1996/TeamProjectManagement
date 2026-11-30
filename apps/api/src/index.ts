import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ZodTypeAny, z } from "zod";
import {
  DEFAULT_STATUSES,
  checklistItemSchema,
  createInviteSchema,
  createStatusSchema,
  createTaskSchema,
  loginSchema,
  nameSchema,
  patchChecklistItemSchema,
  patchNameSchema,
  patchStatusSchema,
  patchTaskSchema,
  registerSchema,
  updateMemberSchema,
  type Role,
} from "@team-pm/shared";
import { hashPassword, signJwt, verifyJwt, verifyPassword } from "./crypto";

export interface Env {
  DB: D1Database;
  JWT_SECRET: string;
}
type AppCtx = Context<{ Bindings: Env; Variables: { userId: string } }>;

const RANK: Record<Role, number> = { guest: 0, member: 1, admin: 2, owner: 3 };
const uid = () => crypto.randomUUID();
const param = (c: AppCtx, k: string) => c.req.param(k) as string;
const now = () => new Date().toISOString();

const app = new Hono<{ Bindings: Env; Variables: { userId: string } }>();

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return c.json({ error: { message: err.message } }, err.status);
  }
  console.error(err);
  return c.json({ error: { message: "Internal server error" } }, 500);
});

// ---------- helpers ----------
async function parse<S extends ZodTypeAny>(c: AppCtx, schema: S): Promise<z.infer<S>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new HTTPException(400, { message: "Invalid JSON body" });
  }
  const r = schema.safeParse(body);
  if (!r.success) throw new HTTPException(400, { message: r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
  return r.data;
}

async function roleIn(c: AppCtx, workspaceId: string): Promise<Role | null> {
  const row = await c.env.DB.prepare("SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?")
    .bind(workspaceId, c.get("userId"))
    .first<{ role: Role }>();
  return row?.role ?? null;
}

/** Throws 404 if not a member (hides existence), 403 if the role is too low. */
async function need(c: AppCtx, workspaceId: string, min: Role = "guest"): Promise<Role> {
  const role = await roleIn(c, workspaceId);
  if (!role) throw new HTTPException(404, { message: "Not found" });
  if (RANK[role] < RANK[min]) throw new HTTPException(403, { message: "You do not have permission to do that" });
  return role;
}

async function one<T>(c: AppCtx, sql: string, ...args: unknown[]): Promise<T> {
  const row = await c.env.DB.prepare(sql).bind(...args).first<T>();
  if (!row) throw new HTTPException(404, { message: "Not found" });
  return row;
}

function logActivity(c: AppCtx, workspaceId: string, entityType: string, entityId: string, action: string, detail?: unknown) {
  return c.env.DB.prepare(
    "INSERT INTO activity_events (id, workspace_id, actor_id, entity_type, entity_id, action, detail) VALUES (?,?,?,?,?,?,?)",
  ).bind(uid(), workspaceId, c.get("userId"), entityType, entityId, action, detail ? JSON.stringify(detail) : null);
}

// ---------- row mapping ----------
interface TaskRow {
  id: string; list_id: string; parent_id: string | null; title: string; description: string; status_id: string;
  priority: string; start_date: string | null; due_date: string | null; position: number;
  created_at: string; updated_at: string; completed_at: string | null;
  assignees: string | null; sub_count: number; sub_done: number;
}
const TASK_SELECT = `
  SELECT t.*,
    (SELECT group_concat(user_id) FROM task_assignees WHERE task_id = t.id) AS assignees,
    (SELECT count(*) FROM tasks s WHERE s.parent_id = t.id) AS sub_count,
    (SELECT count(*) FROM tasks s JOIN statuses st ON st.id = s.status_id WHERE s.parent_id = t.id AND st.category = 'done') AS sub_done
  FROM tasks t`;
const mapTask = (r: TaskRow) => ({
  id: r.id, listId: r.list_id, parentId: r.parent_id, title: r.title, description: r.description, statusId: r.status_id,
  priority: r.priority, startDate: r.start_date, dueDate: r.due_date, position: r.position,
  assigneeIds: r.assignees ? r.assignees.split(",") : [],
  createdAt: r.created_at, updatedAt: r.updated_at, completedAt: r.completed_at,
  subtaskCount: r.sub_count, subtaskDone: r.sub_done,
});
const mapStatus = (r: any) => ({ id: r.id, listId: r.list_id, name: r.name, category: r.category, color: r.color, position: r.position });
const mapList = (r: any) => ({ id: r.id, spaceId: r.space_id, name: r.name, position: r.position });

function seedStatuses(c: AppCtx, listId: string) {
  return DEFAULT_STATUSES.map((s, i) =>
    c.env.DB.prepare("INSERT INTO statuses (id, list_id, name, category, color, position) VALUES (?,?,?,?,?,?)")
      .bind(uid(), listId, s.name, s.category, s.color, (i + 1) * 1000),
  );
}

// ---------- auth ----------
app.get("/api/health", (c) => c.json({ ok: true }));

app.post("/api/auth/register", async (c: AppCtx) => {
  const body = await parse(c, registerSchema);
  const existing = await c.env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(body.email).first();
  if (existing) throw new HTTPException(409, { message: "An account with this email already exists" });

  const userId = uid();
  const passwordHash = await hashPassword(body.password);
  const stmts = [c.env.DB.prepare("INSERT INTO users (id, email, name, password_hash) VALUES (?,?,?,?)").bind(userId, body.email, body.name, passwordHash)];

  if (body.inviteToken) {
    const inv = await c.env.DB.prepare("SELECT * FROM invites WHERE token = ? AND expires_at > ?").bind(body.inviteToken, now()).first<any>();
    if (!inv) throw new HTTPException(400, { message: "This invite link is invalid or has expired" });
    stmts.push(c.env.DB.prepare("INSERT INTO memberships (workspace_id, user_id, role) VALUES (?,?,?)").bind(inv.workspace_id, userId, inv.role));
  } else {
    const wsId = uid(), spaceId = uid(), listId = uid();
    stmts.push(
      c.env.DB.prepare("INSERT INTO workspaces (id, name) VALUES (?,?)").bind(wsId, `${body.name}'s Workspace`),
      c.env.DB.prepare("INSERT INTO memberships (workspace_id, user_id, role) VALUES (?,?,'owner')").bind(wsId, userId),
      c.env.DB.prepare("INSERT INTO spaces (id, workspace_id, name, position) VALUES (?,?,?,1000)").bind(spaceId, wsId, "General"),
      c.env.DB.prepare("INSERT INTO lists (id, space_id, workspace_id, name, position) VALUES (?,?,?,?,1000)").bind(listId, spaceId, wsId, "Tasks"),
      ...seedStatuses(c, listId),
    );
  }
  await c.env.DB.batch(stmts);
  const token = await signJwt({ sub: userId }, c.env.JWT_SECRET);
  return c.json({ token, user: { id: userId, email: body.email, name: body.name } }, 201);
});

app.post("/api/auth/login", async (c: AppCtx) => {
  const body = await parse(c, loginSchema);
  const u = await c.env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(body.email).first<any>();
  // Always run a hash to keep timing similar whether or not the user exists.
  const ok = u ? await verifyPassword(body.password, u.password_hash) : (await hashPassword(body.password), false);
  if (!u || !ok) throw new HTTPException(401, { message: "Incorrect email or password" });
  const token = await signJwt({ sub: u.id }, c.env.JWT_SECRET);
  return c.json({ token, user: { id: u.id, email: u.email, name: u.name } });
});

// Everything below requires a valid token.
app.use("/api/*", async (c, next) => {
  if (c.req.path === "/api/health" || c.req.path.startsWith("/api/auth/")) return next();
  const header = c.req.header("Authorization") ?? "";
  const payload = header.startsWith("Bearer ") ? await verifyJwt(header.slice(7), c.env.JWT_SECRET) : null;
  if (!payload || typeof payload.sub !== "string") throw new HTTPException(401, { message: "Please sign in" });
  c.set("userId", payload.sub);
  await next();
});

app.get("/api/me", async (c: AppCtx) => {
  const user = await one<any>(c, "SELECT id, email, name FROM users WHERE id = ?", c.get("userId"));
  const { results } = await c.env.DB.prepare(
    "SELECT w.id, w.name, m.role FROM memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = ? ORDER BY w.name",
  ).bind(user.id).all();
  return c.json({ user, workspaces: results });
});

// ---------- workspace, members, invites ----------
app.get("/api/workspaces/:wid/tree", async (c: AppCtx) => {
  const wid = param(c, "wid");
  await need(c, wid);
  const [spaces, lists] = await c.env.DB.batch([
    c.env.DB.prepare("SELECT * FROM spaces WHERE workspace_id = ? AND archived_at IS NULL ORDER BY position").bind(wid),
    c.env.DB.prepare("SELECT * FROM lists WHERE workspace_id = ? AND archived_at IS NULL ORDER BY position").bind(wid),
  ]);
  const tree = (spaces.results as any[]).map((s) => ({
    id: s.id, name: s.name, color: s.color, position: s.position,
    lists: (lists.results as any[]).filter((l) => l.space_id === s.id).map(mapList),
  }));
  return c.json({ spaces: tree });
});

app.get("/api/workspaces/:wid/members", async (c: AppCtx) => {
  const wid = param(c, "wid");
  await need(c, wid);
  const { results } = await c.env.DB.prepare(
    "SELECT u.id AS userId, u.name, u.email, m.role FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY u.name",
  ).bind(wid).all();
  return c.json({ members: results });
});

app.patch("/api/workspaces/:wid/members/:userId", async (c: AppCtx) => {
  const wid = param(c, "wid"), target = param(c, "userId");
  const role = await need(c, wid, "admin");
  const { role: newRole } = await parse(c, updateMemberSchema);
  const current = await one<{ role: Role }>(c, "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?", wid, target);
  if (current.role === "owner" || newRole === "owner") throw new HTTPException(400, { message: "Ownership cannot be changed here" });
  if (role !== "owner" && RANK[newRole] >= RANK.admin) throw new HTTPException(403, { message: "Only the owner can grant admin" });
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE memberships SET role = ? WHERE workspace_id = ? AND user_id = ?").bind(newRole, wid, target),
    logActivity(c, wid, "member", target, "role_changed", { role: newRole }),
  ]);
  return c.json({ ok: true });
});

app.delete("/api/workspaces/:wid/members/:userId", async (c: AppCtx) => {
  const wid = param(c, "wid"), target = param(c, "userId");
  await need(c, wid, "admin");
  const current = await one<{ role: Role }>(c, "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?", wid, target);
  if (current.role === "owner") throw new HTTPException(400, { message: "The owner cannot be removed" });
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM task_assignees WHERE user_id = ? AND task_id IN (SELECT id FROM tasks WHERE workspace_id = ?)").bind(target, wid),
    c.env.DB.prepare("DELETE FROM memberships WHERE workspace_id = ? AND user_id = ?").bind(wid, target),
    logActivity(c, wid, "member", target, "removed"),
  ]);
  return c.json({ ok: true });
});

app.post("/api/workspaces/:wid/invites", async (c: AppCtx) => {
  const wid = param(c, "wid");
  await need(c, wid, "admin");
  const { role } = await parse(c, createInviteSchema);
  const token = uid().replace(/-/g, "") + uid().replace(/-/g, "").slice(0, 8);
  const expires = new Date(Date.now() + 7 * 864e5).toISOString();
  await c.env.DB.prepare("INSERT INTO invites (token, workspace_id, role, created_by, expires_at) VALUES (?,?,?,?,?)")
    .bind(token, wid, role, c.get("userId"), expires).run();
  return c.json({ token, role, expiresAt: expires }, 201);
});

app.post("/api/invites/:token/accept", async (c: AppCtx) => {
  const inv = await c.env.DB.prepare("SELECT * FROM invites WHERE token = ? AND expires_at > ?").bind(param(c, "token"), now()).first<any>();
  if (!inv) throw new HTTPException(400, { message: "This invite link is invalid or has expired" });
  await c.env.DB.prepare("INSERT OR IGNORE INTO memberships (workspace_id, user_id, role) VALUES (?,?,?)")
    .bind(inv.workspace_id, c.get("userId"), inv.role).run();
  return c.json({ workspaceId: inv.workspace_id });
});

// ---------- spaces & lists ----------
app.post("/api/workspaces/:wid/spaces", async (c: AppCtx) => {
  const wid = param(c, "wid");
  await need(c, wid, "member");
  const body = await parse(c, nameSchema);
  const id = uid();
  const pos = await c.env.DB.prepare("SELECT COALESCE(MAX(position),0)+1000 AS p FROM spaces WHERE workspace_id = ?").bind(wid).first<{ p: number }>();
  await c.env.DB.prepare("INSERT INTO spaces (id, workspace_id, name, color, position) VALUES (?,?,?,?,?)")
    .bind(id, wid, body.name, body.color ?? "#6366f1", pos!.p).run();
  return c.json({ id }, 201);
});

app.patch("/api/spaces/:id", async (c: AppCtx) => {
  const s = await one<any>(c, "SELECT * FROM spaces WHERE id = ?", param(c, "id"));
  await need(c, s.workspace_id, "member");
  const b = await parse(c, patchNameSchema);
  await c.env.DB.prepare("UPDATE spaces SET name = ?, color = ?, position = ?, archived_at = ? WHERE id = ?")
    .bind(b.name ?? s.name, b.color ?? s.color, b.position ?? s.position, b.archived === undefined ? s.archived_at : b.archived ? now() : null, s.id).run();
  return c.json({ ok: true });
});

app.post("/api/spaces/:id/lists", async (c: AppCtx) => {
  const s = await one<any>(c, "SELECT * FROM spaces WHERE id = ?", param(c, "id"));
  await need(c, s.workspace_id, "member");
  const body = await parse(c, nameSchema);
  const id = uid();
  const pos = await c.env.DB.prepare("SELECT COALESCE(MAX(position),0)+1000 AS p FROM lists WHERE space_id = ?").bind(s.id).first<{ p: number }>();
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO lists (id, space_id, workspace_id, name, position) VALUES (?,?,?,?,?)").bind(id, s.id, s.workspace_id, body.name, pos!.p),
    ...seedStatuses(c, id),
  ]);
  return c.json({ id }, 201);
});

app.patch("/api/lists/:id", async (c: AppCtx) => {
  const l = await one<any>(c, "SELECT * FROM lists WHERE id = ?", param(c, "id"));
  await need(c, l.workspace_id, "member");
  const b = await parse(c, patchNameSchema);
  await c.env.DB.prepare("UPDATE lists SET name = ?, position = ?, archived_at = ? WHERE id = ?")
    .bind(b.name ?? l.name, b.position ?? l.position, b.archived === undefined ? l.archived_at : b.archived ? now() : null, l.id).run();
  return c.json({ ok: true });
});

app.get("/api/lists/:id", async (c: AppCtx) => {
  const l = await one<any>(c, "SELECT * FROM lists WHERE id = ?", param(c, "id"));
  await need(c, l.workspace_id);
  const [statuses, tasks] = await c.env.DB.batch([
    c.env.DB.prepare("SELECT * FROM statuses WHERE list_id = ? ORDER BY position").bind(l.id),
    c.env.DB.prepare(`${TASK_SELECT} WHERE t.list_id = ? AND t.parent_id IS NULL ORDER BY t.position`).bind(l.id),
  ]);
  return c.json({
    list: { ...mapList(l), workspaceId: l.workspace_id },
    statuses: (statuses.results as any[]).map(mapStatus),
    tasks: (tasks.results as unknown as TaskRow[]).map(mapTask),
  });
});

// ---------- statuses ----------
app.post("/api/lists/:id/statuses", async (c: AppCtx) => {
  const l = await one<any>(c, "SELECT * FROM lists WHERE id = ?", param(c, "id"));
  await need(c, l.workspace_id, "admin");
  const b = await parse(c, createStatusSchema);
  const id = uid();
  const pos = await c.env.DB.prepare("SELECT COALESCE(MAX(position),0)+1000 AS p FROM statuses WHERE list_id = ?").bind(l.id).first<{ p: number }>();
  await c.env.DB.prepare("INSERT INTO statuses (id, list_id, name, category, color, position) VALUES (?,?,?,?,?,?)")
    .bind(id, l.id, b.name, b.category, b.color, pos!.p).run();
  return c.json({ id }, 201);
});

app.patch("/api/statuses/:id", async (c: AppCtx) => {
  const s = await one<any>(c, "SELECT s.*, l.workspace_id FROM statuses s JOIN lists l ON l.id = s.list_id WHERE s.id = ?", param(c, "id"));
  await need(c, s.workspace_id, "admin");
  const b = await parse(c, patchStatusSchema);
  await c.env.DB.prepare("UPDATE statuses SET name = ?, category = ?, color = ?, position = ? WHERE id = ?")
    .bind(b.name ?? s.name, b.category ?? s.category, b.color ?? s.color, b.position ?? s.position, s.id).run();
  return c.json({ ok: true });
});

app.delete("/api/statuses/:id", async (c: AppCtx) => {
  const s = await one<any>(c, "SELECT s.*, l.workspace_id FROM statuses s JOIN lists l ON l.id = s.list_id WHERE s.id = ?", param(c, "id"));
  await need(c, s.workspace_id, "admin");
  const moveTo = c.req.query("moveTo");
  const used = await c.env.DB.prepare("SELECT count(*) AS n FROM tasks WHERE status_id = ?").bind(s.id).first<{ n: number }>();
  const stmts = [];
  if (used!.n > 0) {
    if (!moveTo || moveTo === s.id) throw new HTTPException(409, { message: "This status has tasks. Choose a status to move them to." });
    const target = await c.env.DB.prepare("SELECT id FROM statuses WHERE id = ? AND list_id = ?").bind(moveTo, s.list_id).first();
    if (!target) throw new HTTPException(400, { message: "Invalid target status" });
    stmts.push(c.env.DB.prepare("UPDATE tasks SET status_id = ? WHERE status_id = ?").bind(moveTo, s.id));
  }
  const count = await c.env.DB.prepare("SELECT count(*) AS n FROM statuses WHERE list_id = ?").bind(s.list_id).first<{ n: number }>();
  if (count!.n <= 1) throw new HTTPException(400, { message: "A list needs at least one status" });
  stmts.push(c.env.DB.prepare("DELETE FROM statuses WHERE id = ?").bind(s.id));
  await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});

// ---------- tasks ----------
async function loadTask(c: AppCtx, id: string) {
  return one<TaskRow & { workspace_id: string }>(c, `${TASK_SELECT} WHERE t.id = ?`, id);
}

async function validateAssignees(c: AppCtx, wid: string, ids: string[]) {
  if (!ids.length) return;
  const marks = ids.map(() => "?").join(",");
  const r = await c.env.DB.prepare(`SELECT count(*) AS n FROM memberships WHERE workspace_id = ? AND user_id IN (${marks})`).bind(wid, ...ids).first<{ n: number }>();
  if (r!.n !== new Set(ids).size) throw new HTTPException(400, { message: "All assignees must be workspace members" });
}

app.post("/api/lists/:id/tasks", async (c: AppCtx) => {
  const l = await one<any>(c, "SELECT * FROM lists WHERE id = ?", param(c, "id"));
  await need(c, l.workspace_id, "member");
  const b = await parse(c, createTaskSchema);

  let statusId = b.statusId;
  if (statusId) {
    const ok = await c.env.DB.prepare("SELECT id FROM statuses WHERE id = ? AND list_id = ?").bind(statusId, l.id).first();
    if (!ok) throw new HTTPException(400, { message: "Invalid status" });
  } else {
    const first = await c.env.DB.prepare("SELECT id FROM statuses WHERE list_id = ? ORDER BY position LIMIT 1").bind(l.id).first<{ id: string }>();
    statusId = first!.id;
  }
  if (b.parentId) {
    const p = await c.env.DB.prepare("SELECT id FROM tasks WHERE id = ? AND list_id = ?").bind(b.parentId, l.id).first();
    if (!p) throw new HTTPException(400, { message: "Invalid parent task" });
  }
  const assignees = [...new Set(b.assigneeIds ?? [])];
  await validateAssignees(c, l.workspace_id, assignees);

  const id = uid();
  const pos = await c.env.DB.prepare("SELECT COALESCE(MAX(position),0)+1000 AS p FROM tasks WHERE list_id = ?").bind(l.id).first<{ p: number }>();
  await c.env.DB.batch([
    c.env.DB.prepare(
      "INSERT INTO tasks (id, workspace_id, list_id, parent_id, title, status_id, priority, due_date, position, created_by) VALUES (?,?,?,?,?,?,?,?,?,?)",
    ).bind(id, l.workspace_id, l.id, b.parentId ?? null, b.title, statusId, b.priority ?? "none", b.dueDate ?? null, pos!.p, c.get("userId")),
    ...assignees.map((u) => c.env.DB.prepare("INSERT INTO task_assignees (task_id, user_id) VALUES (?,?)").bind(id, u)),
    logActivity(c, l.workspace_id, "task", id, "created", { title: b.title }),
  ]);
  return c.json({ task: mapTask(await loadTask(c, id)) }, 201);
});

app.get("/api/tasks/:id", async (c: AppCtx) => {
  const t = await loadTask(c, param(c, "id"));
  await need(c, t.workspace_id);
  const [checklist, subtasks] = await c.env.DB.batch([
    c.env.DB.prepare("SELECT * FROM checklist_items WHERE task_id = ? ORDER BY position").bind(t.id),
    c.env.DB.prepare(`${TASK_SELECT} WHERE t.parent_id = ? ORDER BY t.position`).bind(t.id),
  ]);
  return c.json({
    task: mapTask(t),
    checklist: (checklist.results as any[]).map((r) => ({ id: r.id, taskId: r.task_id, text: r.text, done: !!r.done, position: r.position })),
    subtasks: (subtasks.results as unknown as TaskRow[]).map(mapTask),
  });
});

app.patch("/api/tasks/:id", async (c: AppCtx) => {
  const t = await loadTask(c, param(c, "id"));
  await need(c, t.workspace_id, "member");
  const b = await parse(c, patchTaskSchema);
  const stmts: D1PreparedStatement[] = [];
  let listId = t.list_id;
  let statusId = b.statusId ?? t.status_id;

  // Moving to another list: map status by name, else first status; carry subtasks along.
  if (b.listId && b.listId !== t.list_id) {
    const target = await one<any>(c, "SELECT * FROM lists WHERE id = ?", b.listId);
    if (target.workspace_id !== t.workspace_id) throw new HTTPException(400, { message: "Cannot move tasks between workspaces" });
    listId = target.id;
    const mapStatusId = async (oldStatusId: string) => {
      const m = await c.env.DB.prepare(
        "SELECT n.id FROM statuses o JOIN statuses n ON n.list_id = ? AND n.name = o.name WHERE o.id = ?",
      ).bind(listId, oldStatusId).first();
      if (m) return (m as any).id as string;
      const f = await c.env.DB.prepare("SELECT id FROM statuses WHERE list_id = ? ORDER BY position LIMIT 1").bind(listId).first<{ id: string }>();
      return f!.id;
    };
    statusId = await mapStatusId(t.status_id);
    const { results: kids } = await c.env.DB.prepare("SELECT id, status_id FROM tasks WHERE parent_id = ?").bind(t.id).all<any>();
    for (const k of kids) {
      stmts.push(c.env.DB.prepare("UPDATE tasks SET list_id = ?, status_id = ? WHERE id = ?").bind(listId, await mapStatusId(k.status_id), k.id));
    }
    const pos = await c.env.DB.prepare("SELECT COALESCE(MAX(position),0)+1000 AS p FROM tasks WHERE list_id = ?").bind(listId).first<{ p: number }>();
    b.position = b.position ?? pos!.p;
  } else if (b.statusId) {
    const ok = await c.env.DB.prepare("SELECT id FROM statuses WHERE id = ? AND list_id = ?").bind(b.statusId, t.list_id).first();
    if (!ok) throw new HTTPException(400, { message: "Invalid status" });
  }

  if (b.assigneeIds) {
    const ids = [...new Set(b.assigneeIds)];
    await validateAssignees(c, t.workspace_id, ids);
    stmts.push(c.env.DB.prepare("DELETE FROM task_assignees WHERE task_id = ?").bind(t.id));
    for (const u of ids) stmts.push(c.env.DB.prepare("INSERT INTO task_assignees (task_id, user_id) VALUES (?,?)").bind(t.id, u));
  }

  const cat = await c.env.DB.prepare("SELECT category FROM statuses WHERE id = ?").bind(statusId).first<{ category: string }>();
  const completedAt = cat?.category === "done" ? (t.completed_at ?? now()) : null;

  stmts.push(
    c.env.DB.prepare(
      `UPDATE tasks SET title = ?, description = ?, status_id = ?, list_id = ?, priority = ?, start_date = ?, due_date = ?,
         position = ?, completed_at = ?, updated_at = ? WHERE id = ?`,
    ).bind(
      b.title ?? t.title, b.description ?? t.description, statusId, listId, b.priority ?? t.priority,
      b.startDate === undefined ? t.start_date : b.startDate, b.dueDate === undefined ? t.due_date : b.dueDate,
      b.position ?? t.position, completedAt, now(), t.id,
    ),
    logActivity(c, t.workspace_id, "task", t.id, "updated", b),
  );
  await c.env.DB.batch(stmts);
  return c.json({ task: mapTask(await loadTask(c, t.id)) });
});

app.delete("/api/tasks/:id", async (c: AppCtx) => {
  const t = await loadTask(c, param(c, "id"));
  await need(c, t.workspace_id, "member");
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM tasks WHERE id = ?").bind(t.id),
    logActivity(c, t.workspace_id, "task", t.id, "deleted", { title: t.title }),
  ]);
  return c.json({ ok: true });
});

app.get("/api/workspaces/:wid/my-tasks", async (c: AppCtx) => {
  const wid = param(c, "wid");
  await need(c, wid);
  const { results } = await c.env.DB.prepare(
    `${TASK_SELECT} JOIN task_assignees ta ON ta.task_id = t.id AND ta.user_id = ?
     JOIN statuses st ON st.id = t.status_id AND st.category != 'done'
     WHERE t.workspace_id = ? ORDER BY (t.due_date IS NULL), t.due_date, t.position`,
  ).bind(c.get("userId"), wid).all();
  return c.json({ tasks: (results as unknown as TaskRow[]).map(mapTask) });
});

// ---------- checklist ----------
app.post("/api/tasks/:id/checklist", async (c: AppCtx) => {
  const t = await loadTask(c, param(c, "id"));
  await need(c, t.workspace_id, "member");
  const b = await parse(c, checklistItemSchema);
  const id = uid();
  const pos = await c.env.DB.prepare("SELECT COALESCE(MAX(position),0)+1000 AS p FROM checklist_items WHERE task_id = ?").bind(t.id).first<{ p: number }>();
  await c.env.DB.prepare("INSERT INTO checklist_items (id, task_id, text, position) VALUES (?,?,?,?)").bind(id, t.id, b.text, pos!.p).run();
  return c.json({ id }, 201);
});

app.patch("/api/checklist/:id", async (c: AppCtx) => {
  const item = await one<any>(c, "SELECT ci.*, t.workspace_id FROM checklist_items ci JOIN tasks t ON t.id = ci.task_id WHERE ci.id = ?", param(c, "id"));
  await need(c, item.workspace_id, "member");
  const b = await parse(c, patchChecklistItemSchema);
  await c.env.DB.prepare("UPDATE checklist_items SET text = ?, done = ? WHERE id = ?")
    .bind(b.text ?? item.text, b.done === undefined ? item.done : b.done ? 1 : 0, item.id).run();
  return c.json({ ok: true });
});

app.delete("/api/checklist/:id", async (c: AppCtx) => {
  const item = await one<any>(c, "SELECT ci.id, t.workspace_id FROM checklist_items ci JOIN tasks t ON t.id = ci.task_id WHERE ci.id = ?", param(c, "id"));
  await need(c, item.workspace_id, "member");
  await c.env.DB.prepare("DELETE FROM checklist_items WHERE id = ?").bind(item.id).run();
  return c.json({ ok: true });
});

app.notFound((c) => c.json({ error: { message: "Not found" } }, 404));

export default app;
