// Spaces, lists and statuses.
// Split out of index.ts; see index.ts for the order the parts are registered in.
import { param, need, parse, uid, one, now, logActivity, seedStatuses, TASK_SELECT, mapList, mapStatus, mapTask, mapField, mapView, mapAutomation, STATE_BY_NAME } from "../core";
import type { AppCtx, TaskRow, App } from "../core";
import { nameSchema, patchNameSchema, patchListSchema, MAX_LIST_TASKS, createStatusSchema, patchStatusSchema, stateStatuses, STATE_QUESTION } from "@team-pm/shared";
import type { TaskState } from "@team-pm/shared";
import { HTTPException } from "hono/http-exception";

/** Marking a whole project (space or list) as delayed, putting it on hold, closing it or starting it again: the columns to set, and the log entry. */
function projectState(c: AppCtx, kind: "space" | "list", row: any, b: { state?: TaskState | null; reason?: string }) {
  const same = { set: [row.state, row.state_reason, row.state_by, row.state_at], log: [] as D1PreparedStatement[] };
  if (b.state === undefined) { if (b.reason) throw new HTTPException(400, { message: "A reason goes with Delayed, On hold or Closed" }); return same; }
  if (b.state === null) return row.state ? { set: [null, null, null, null], log: [logActivity(c, row.workspace_id, kind, row.id, "resumed", { name: row.name, from: row.state })] } : same;
  if (!b.reason) throw new HTTPException(400, { message: `${STATE_QUESTION[b.state]} Write one line.` });
  return { set: [b.state, b.reason, c.get("userId"), now()], log: [logActivity(c, row.workspace_id, kind, row.id, b.state, { name: row.name, reason: b.reason })] };
}

export function registerSpaces(app: App) {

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

  // Renaming is open to members; archiving and restoring hides or reveals work for everyone, so it needs an admin.
  // Archiving a space archives its lists with the same timestamp, so restoring it brings back exactly those lists.
  app.patch("/api/spaces/:id", async (c: AppCtx) => {
    const s = await one<any>(c, "SELECT * FROM spaces WHERE id = ?", param(c, "id"));
    const b = await parse(c, patchNameSchema);
    await need(c, s.workspace_id, b.archived === undefined && b.state === undefined ? "member" : "admin");
    const st = projectState(c, "space", s, b);
    const stmts: D1PreparedStatement[] = [];
    let archivedAt: string | null = s.archived_at;
    if (b.archived === true && !s.archived_at) {
      archivedAt = now();
      stmts.push(c.env.DB.prepare("UPDATE lists SET archived_at = ? WHERE space_id = ? AND archived_at IS NULL").bind(archivedAt, s.id));
      stmts.push(logActivity(c, s.workspace_id, "space", s.id, "archived", { name: s.name }));
    } else if (b.archived === false && s.archived_at) {
      archivedAt = null;
      stmts.push(c.env.DB.prepare("UPDATE lists SET archived_at = NULL WHERE space_id = ? AND archived_at = ?").bind(s.id, s.archived_at));
      stmts.push(logActivity(c, s.workspace_id, "space", s.id, "restored", { name: s.name }));
    }
    if (b.name !== undefined && b.name !== s.name) stmts.push(logActivity(c, s.workspace_id, "space", s.id, "renamed", { from: s.name, to: b.name }));
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE spaces SET name = ?, color = ?, position = ?, archived_at = ?, state = ?, state_reason = ?, state_by = ?, state_at = ? WHERE id = ?")
        .bind(b.name ?? s.name, b.color ?? s.color, b.position ?? s.position, archivedAt, ...st.set, s.id),
      ...stmts, ...st.log,
    ]);
    return c.json({ ok: true });
  });

  app.post("/api/spaces/:id/lists", async (c: AppCtx) => {
    const s = await one<any>(c, "SELECT * FROM spaces WHERE id = ?", param(c, "id"));
    await need(c, s.workspace_id, "member");
    if (s.archived_at) throw new HTTPException(409, { message: "This space is archived. Restore it to add lists." });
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
    const b = await parse(c, patchListSchema);
    await need(c, l.workspace_id, b.archived === undefined && b.state === undefined ? "member" : "admin");
    const st = projectState(c, "list", l, b);
    let archivedAt: string | null = l.archived_at;
    const log: D1PreparedStatement[] = [];
    // Moving the list to another space: its tasks, statuses, fields, views and automations all go with it.
    let spaceId: string = l.space_id;
    let position: number = b.position ?? l.position;
    if (b.spaceId && b.spaceId !== l.space_id) {
      const to = await c.env.DB.prepare("SELECT id, name, workspace_id, archived_at FROM spaces WHERE id = ?").bind(b.spaceId).first<any>();
      if (!to || to.workspace_id !== l.workspace_id) throw new HTTPException(404, { message: "Space not found" });
      if (to.archived_at) throw new HTTPException(409, { message: "That space is archived. Restore it before moving lists into it." });
      if (l.archived_at) throw new HTTPException(409, { message: "Restore this list before moving it." });
      const from = await c.env.DB.prepare("SELECT name FROM spaces WHERE id = ?").bind(l.space_id).first<{ name: string }>();
      spaceId = to.id;
      if (b.position === undefined) position = (await c.env.DB.prepare("SELECT COALESCE(MAX(position),0)+1000 AS p FROM lists WHERE space_id = ?").bind(to.id).first<{ p: number }>())!.p;
      log.push(logActivity(c, l.workspace_id, "list", l.id, "moved", { name: l.name, fromSpace: from?.name ?? "", toSpace: to.name }));
    }
    if (b.archived === true && !l.archived_at) {
      archivedAt = now();
      log.push(logActivity(c, l.workspace_id, "list", l.id, "archived", { name: l.name }));
    } else if (b.archived === false && l.archived_at) {
      const sp = await c.env.DB.prepare("SELECT archived_at FROM spaces WHERE id = ?").bind(l.space_id).first<{ archived_at: string | null }>();
      if (sp?.archived_at) throw new HTTPException(409, { message: "This list's space is archived. Restore the space first." });
      archivedAt = null;
      log.push(logActivity(c, l.workspace_id, "list", l.id, "restored", { name: l.name }));
    }
    if (b.name !== undefined && b.name !== l.name) log.push(logActivity(c, l.workspace_id, "list", l.id, "renamed", { from: l.name, to: b.name }));
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE lists SET name = ?, position = ?, archived_at = ?, space_id = ?, state = ?, state_reason = ?, state_by = ?, state_at = ? WHERE id = ?").bind(b.name ?? l.name, position, archivedAt, spaceId, ...st.set, l.id),
      ...log, ...st.log,
    ]);
    return c.json({ ok: true });
  });

  // Admins only: everything that has been archived, so it can be restored. Lists that went with an archived space
  // are shown under that space; lists archived on their own are shown separately.
  app.get("/api/workspaces/:wid/archived", async (c: AppCtx) => {
    const wid = param(c, "wid");
    await need(c, wid, "admin");
    const [spaces, lists] = await c.env.DB.batch([
      c.env.DB.prepare(
        `SELECT s.id, s.name, s.color, s.archived_at, (SELECT count(*) FROM lists l WHERE l.space_id = s.id AND l.archived_at = s.archived_at) AS list_count,
         (SELECT count(*) FROM tasks t JOIN lists l ON l.id = t.list_id WHERE l.space_id = s.id) AS task_count
       FROM spaces s WHERE s.workspace_id = ? AND s.archived_at IS NOT NULL ORDER BY s.archived_at DESC`,
      ).bind(wid),
      c.env.DB.prepare(
        `SELECT l.id, l.name, l.space_id, l.archived_at, s.name AS space_name, (SELECT count(*) FROM tasks t WHERE t.list_id = l.id) AS task_count
       FROM lists l JOIN spaces s ON s.id = l.space_id
       WHERE l.workspace_id = ? AND l.archived_at IS NOT NULL AND s.archived_at IS NULL ORDER BY l.archived_at DESC`,
      ).bind(wid),
    ]);
    return c.json({
      spaces: (spaces.results as any[]).map((s) => ({ id: s.id, name: s.name, color: s.color, archivedAt: s.archived_at, listCount: s.list_count, taskCount: s.task_count })),
      lists: (lists.results as any[]).map((l) => ({ id: l.id, name: l.name, spaceId: l.space_id, spaceName: l.space_name, archivedAt: l.archived_at, taskCount: l.task_count })),
    });
  });

  // The list export: every subtask in the list, with its custom field values. The list view itself only loads
  // top-level tasks (subtasks open inside their parent), so without this the export would leave subtasks out.
  app.get("/api/lists/:id/subtasks", async (c: AppCtx) => {
    const l = await one<any>(c, "SELECT * FROM lists WHERE id = ?", param(c, "id"));
    await need(c, l.workspace_id, "guest", l.space_id);
    const [tasks, values] = await c.env.DB.batch([
      c.env.DB.prepare(`${TASK_SELECT} WHERE t.list_id = ? AND t.parent_id IS NOT NULL ORDER BY t.parent_id, t.position LIMIT ?`).bind(l.id, MAX_LIST_TASKS),
      c.env.DB.prepare("SELECT v.task_id, v.field_id, v.value FROM custom_field_values v JOIN tasks t ON t.id = v.task_id WHERE t.list_id = ? AND t.parent_id IS NOT NULL").bind(l.id),
    ]);
    const valueMap: Record<string, Record<string, string>> = {};
    for (const v of values.results as any[]) (valueMap[v.task_id] ??= {})[v.field_id] = v.value;
    return c.json({ tasks: (tasks.results as TaskRow[]).map(mapTask), values: valueMap });
  });

  // ---------- permanent delete (owner only, archived items only) ----------
  // Deleting a list removes its statuses, tasks and subtasks, and with them comments, files, time, fields, views and
  // automations (the database cascades). Deleting a space removes all its lists and docs. There is no undo, so only
  // the owner may do it, and only to something already archived: archive first, then delete from the Archived page.
  /** How many lists, and tasks in them, match `where` (a condition on lists aliased as l). */
  const counts = async (c: AppCtx, where: string, ...bind: unknown[]) => {
    const [l, t] = await c.env.DB.batch([
      c.env.DB.prepare(`SELECT count(*) AS n FROM lists l WHERE ${where}`).bind(...bind),
      c.env.DB.prepare(`SELECT count(*) AS n FROM tasks t JOIN lists l ON l.id = t.list_id WHERE ${where}`).bind(...bind),
    ]);
    return { lists: (l.results[0] as any)?.n ?? 0, tasks: (t.results[0] as any)?.n ?? 0 };
  };

  app.delete("/api/spaces/:id", async (c: AppCtx) => {
    const s = await one<any>(c, "SELECT * FROM spaces WHERE id = ?", param(c, "id"));
    await need(c, s.workspace_id, "owner");
    if (!s.archived_at) throw new HTTPException(409, { message: "Archive this space before deleting it." });
    const n = await counts(c, "l.space_id = ?", s.id);
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM spaces WHERE id = ?").bind(s.id),
      logActivity(c, s.workspace_id, "space", s.id, "deleted", { name: s.name, lists: n.lists, tasks: n.tasks }),
    ]);
    return c.json({ spaces: 1, lists: n.lists, tasks: n.tasks });
  });

  app.delete("/api/lists/:id", async (c: AppCtx) => {
    const l = await one<any>(c, "SELECT l.*, s.archived_at AS space_archived_at FROM lists l JOIN spaces s ON s.id = l.space_id WHERE l.id = ?", param(c, "id"));
    await need(c, l.workspace_id, "owner");
    if (!l.archived_at) throw new HTTPException(409, { message: "Archive this list before deleting it." });
    const n = await counts(c, "l.id = ?", l.id);
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM lists WHERE id = ?").bind(l.id),
      logActivity(c, l.workspace_id, "list", l.id, "deleted", { name: l.name, tasks: n.tasks }),
    ]);
    return c.json({ spaces: 0, lists: 1, tasks: n.tasks });
  });

  // "Delete everything archived": every archived space (with all its lists) and every archived list.
  app.delete("/api/workspaces/:wid/archived", async (c: AppCtx) => {
    const wid = param(c, "wid");
    await need(c, wid, "owner");
    const sp = await c.env.DB.prepare("SELECT count(*) AS n FROM spaces WHERE workspace_id = ? AND archived_at IS NOT NULL").bind(wid).first<{ n: number }>();
    const where = "l.workspace_id = ? AND (l.archived_at IS NOT NULL OR l.space_id IN (SELECT id FROM spaces WHERE workspace_id = l.workspace_id AND archived_at IS NOT NULL))";
    const n = await counts(c, where, wid);
    if (!sp?.n && !n.lists) return c.json({ spaces: 0, lists: 0, tasks: 0 });
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM lists WHERE workspace_id = ? AND archived_at IS NOT NULL").bind(wid),
      c.env.DB.prepare("DELETE FROM spaces WHERE workspace_id = ? AND archived_at IS NOT NULL").bind(wid),
      logActivity(c, wid, "workspace", wid, "archive_emptied", { spaces: sp?.n ?? 0, lists: n.lists, tasks: n.tasks }),
    ]);
    return c.json({ spaces: sp?.n ?? 0, lists: n.lists, tasks: n.tasks });
  });

  app.get("/api/lists/:id", async (c: AppCtx) => {
    const l = await one<any>(c, `SELECT *, ${STATE_BY_NAME} FROM lists WHERE id = ?`, param(c, "id"));
    await need(c, l.workspace_id, "guest", l.space_id);
    // Open work first, capped so one huge list cannot make the page or the free-tier row budget explode.
    const [statuses, tasks, total, fields, values, views, deps, automations] = await c.env.DB.batch([
      c.env.DB.prepare("SELECT * FROM statuses WHERE list_id = ? ORDER BY position").bind(l.id),
      c.env.DB.prepare(
        `${TASK_SELECT} JOIN statuses ls ON ls.id = t.status_id WHERE t.list_id = ? AND t.parent_id IS NULL
       ORDER BY (ls.category = 'done' OR t.state IS 'closed'), t.position LIMIT ?`,
      ).bind(l.id, MAX_LIST_TASKS),
      c.env.DB.prepare("SELECT count(*) AS n FROM tasks WHERE list_id = ? AND parent_id IS NULL").bind(l.id),
      c.env.DB.prepare("SELECT * FROM custom_fields WHERE list_id = ? ORDER BY position").bind(l.id),
      c.env.DB.prepare("SELECT v.task_id, v.field_id, v.value FROM custom_field_values v JOIN tasks t ON t.id = v.task_id WHERE t.list_id = ? AND t.parent_id IS NULL").bind(l.id),
      c.env.DB.prepare("SELECT * FROM saved_views WHERE list_id = ? AND (shared = 1 OR owner_id = ?) ORDER BY name").bind(l.id, c.get("userId")),
      c.env.DB.prepare("SELECT d.task_id, d.blocked_by_id FROM task_dependencies d JOIN tasks t ON t.id = d.task_id WHERE t.list_id = ?").bind(l.id),
      c.env.DB.prepare("SELECT * FROM automations WHERE list_id = ? ORDER BY created_at").bind(l.id),
    ]);
    const n = (total.results[0] as { n: number }).n;
    const valueMap: Record<string, Record<string, string>> = {};
    for (const v of values.results as any[]) (valueMap[v.task_id] ??= {})[v.field_id] = v.value;
    return c.json({
      list: { ...mapList(l), workspaceId: l.workspace_id, archived: !!l.archived_at },
      statuses: [...(statuses.results as any[]).map(mapStatus), ...stateStatuses(l.id)],
      tasks: (tasks.results as unknown as TaskRow[]).map(mapTask).sort((a, b) => a.position - b.position),
      truncated: n > MAX_LIST_TASKS,
      total: n,
      fields: (fields.results as any[]).map(mapField),
      values: valueMap,
      views: (views.results as any[]).map(mapView),
      deps: (deps.results as any[]).map((d) => ({ taskId: d.task_id, blockedById: d.blocked_by_id })),
      automations: (automations.results as any[]).map(mapAutomation),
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
}
