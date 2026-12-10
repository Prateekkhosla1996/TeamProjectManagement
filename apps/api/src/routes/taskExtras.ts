// Custom fields, dependencies, time tracking and saved views.
// Split out of index.ts; see index.ts for the order the parts are registered in.
import { one, param, need, parse, uid, logActivity, now, RANK } from "../core";
import type { AppCtx, App } from "../core";
import { createFieldSchema, patchFieldSchema, setFieldValueSchema, dependencySchema, manualTimeSchema, createViewSchema, viewConfigSchema } from "@team-pm/shared";
import { HTTPException } from "hono/http-exception";
import { loadTask } from "./tasks";

// ---------- time tracking ----------
export const mapTime = (r: any) => ({ id: r.id, taskId: r.task_id, userId: r.user_id, userName: r.user_name, startedAt: r.started_at, durationSec: r.duration_sec, note: r.note });
export const TIME_SELECT = "SELECT te.*, u.name AS user_name FROM time_entries te JOIN users u ON u.id = te.user_id";
export const secondsSince = (iso: string) => Math.max(60, Math.round((Date.now() - new Date(iso).getTime()) / 1000));

export function registerTaskExtras(app: App) {

  // ---------- custom fields ----------
  app.post("/api/lists/:id/fields", async (c: AppCtx) => {
    const l = await one<any>(c, "SELECT * FROM lists WHERE id = ?", param(c, "id"));
    await need(c, l.workspace_id, "admin");
    const b = await parse(c, createFieldSchema);
    if (b.type === "dropdown" && !(b.options?.length)) throw new HTTPException(400, { message: "A dropdown field needs at least one option" });
    const count = await c.env.DB.prepare("SELECT count(*) AS n FROM custom_fields WHERE list_id = ?").bind(l.id).first<{ n: number }>();
    if (count!.n >= 25) throw new HTTPException(400, { message: "A list can have at most 25 custom fields" });
    const id = uid();
    const pos = await c.env.DB.prepare("SELECT COALESCE(MAX(position),0)+1000 AS p FROM custom_fields WHERE list_id = ?").bind(l.id).first<{ p: number }>();
    await c.env.DB.prepare("INSERT INTO custom_fields (id, list_id, name, type, options, position) VALUES (?,?,?,?,?,?)")
      .bind(id, l.id, b.name, b.type, JSON.stringify(b.type === "dropdown" ? b.options : []), pos!.p).run();
    return c.json({ id }, 201);
  });

  app.patch("/api/fields/:id", async (c: AppCtx) => {
    const f = await one<any>(c, "SELECT f.*, l.workspace_id FROM custom_fields f JOIN lists l ON l.id = f.list_id WHERE f.id = ?", param(c, "id"));
    await need(c, f.workspace_id, "admin");
    const b = await parse(c, patchFieldSchema);
    if (b.options && f.type !== "dropdown") throw new HTTPException(400, { message: "Only dropdown fields have options" });
    if (b.options && !b.options.length) throw new HTTPException(400, { message: "A dropdown field needs at least one option" });
    await c.env.DB.prepare("UPDATE custom_fields SET name = ?, options = ?, position = ? WHERE id = ?")
      .bind(b.name ?? f.name, b.options ? JSON.stringify(b.options) : f.options, b.position ?? f.position, f.id).run();
    return c.json({ ok: true });
  });

  app.delete("/api/fields/:id", async (c: AppCtx) => {
    const f = await one<any>(c, "SELECT f.*, l.workspace_id FROM custom_fields f JOIN lists l ON l.id = f.list_id WHERE f.id = ?", param(c, "id"));
    await need(c, f.workspace_id, "admin");
    await c.env.DB.prepare("DELETE FROM custom_fields WHERE id = ?").bind(f.id).run();
    return c.json({ ok: true });
  });

  app.put("/api/tasks/:id/fields/:fieldId", async (c: AppCtx) => {
    const t = await loadTask(c, param(c, "id"));
    await need(c, t.workspace_id, "member");
    const f = await one<any>(c, "SELECT * FROM custom_fields WHERE id = ? AND list_id = ?", param(c, "fieldId"), t.list_id);
    const { value } = await parse(c, setFieldValueSchema);
    if (value === null || value === "") {
      await c.env.DB.prepare("DELETE FROM custom_field_values WHERE task_id = ? AND field_id = ?").bind(t.id, f.id).run();
      return c.json({ ok: true });
    }
    const bad = (m: string) => new HTTPException(400, { message: m });
    switch (f.type) {
      case "number": if (!Number.isFinite(Number(value))) throw bad("Enter a valid number"); break;
      case "checkbox": if (value !== "true" && value !== "false") throw bad("Invalid checkbox value"); break;
      case "date": if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw bad("Enter a valid date"); break;
      case "url": if (!/^https?:\/\/[^\s]+$/i.test(value)) throw bad("Enter a URL starting with http:// or https://"); break;
      case "dropdown": if (!(JSON.parse(f.options) as string[]).includes(value)) throw bad("Choose one of the listed options"); break;
      case "person": {
        const m = await c.env.DB.prepare("SELECT 1 AS x FROM memberships WHERE workspace_id = ? AND user_id = ?").bind(t.workspace_id, value).first();
        if (!m) throw bad("That person is not in this workspace");
        break;
      }
    }
    await c.env.DB.prepare(
      "INSERT INTO custom_field_values (task_id, field_id, value) VALUES (?,?,?) ON CONFLICT(task_id, field_id) DO UPDATE SET value = excluded.value",
    ).bind(t.id, f.id, value).run();
    return c.json({ ok: true });
  });

  // ---------- dependencies ----------
  app.post("/api/tasks/:id/dependencies", async (c: AppCtx) => {
    const t = await loadTask(c, param(c, "id"));
    await need(c, t.workspace_id, "member");
    const { blockedById } = await parse(c, dependencySchema);
    if (blockedById === t.id) throw new HTTPException(400, { message: "A task cannot block itself" });
    const other = await one<any>(c, "SELECT id, workspace_id FROM tasks WHERE id = ?", blockedById);
    if (other.workspace_id !== t.workspace_id) throw new HTTPException(404, { message: "Not found" });
    // Reject cycles: the proposed blocker must not already depend (transitively) on this task.
    const cycle = await c.env.DB.prepare(
      `WITH RECURSIVE anc(id) AS (
       SELECT blocked_by_id FROM task_dependencies WHERE task_id = ?1
       UNION SELECT d.blocked_by_id FROM task_dependencies d JOIN anc ON d.task_id = anc.id
     ) SELECT 1 AS x FROM anc WHERE id = ?2 LIMIT 1`,
    ).bind(blockedById, t.id).first();
    if (cycle) throw new HTTPException(400, { message: "That would create a circular dependency" });
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT OR IGNORE INTO task_dependencies (task_id, blocked_by_id) VALUES (?,?)").bind(t.id, blockedById),
      logActivity(c, t.workspace_id, "task", t.id, "dependency_added", { blockedById }),
    ]);
    return c.json({ ok: true }, 201);
  });

  app.delete("/api/tasks/:id/dependencies/:blockedById", async (c: AppCtx) => {
    const t = await loadTask(c, param(c, "id"));
    await need(c, t.workspace_id, "member");
    await c.env.DB.prepare("DELETE FROM task_dependencies WHERE task_id = ? AND blocked_by_id = ?").bind(t.id, param(c, "blockedById")).run();
    return c.json({ ok: true });
  });

  app.get("/api/tasks/:id/time", async (c: AppCtx) => {
    const t = await loadTask(c, param(c, "id"));
    await need(c, t.workspace_id, "guest", t.space_id);
    const { results } = await c.env.DB.prepare(`${TIME_SELECT} WHERE te.task_id = ? ORDER BY te.started_at DESC LIMIT 100`).bind(t.id).all();
    return c.json({ entries: results.map(mapTime) });
  });

  app.post("/api/tasks/:id/time", async (c: AppCtx) => {
    const t = await loadTask(c, param(c, "id"));
    await need(c, t.workspace_id, "member");
    const b = await parse(c, manualTimeSchema);
    const id = uid();
    await c.env.DB.prepare("INSERT INTO time_entries (id, task_id, workspace_id, user_id, started_at, duration_sec, note) VALUES (?,?,?,?,?,?,?)")
      .bind(id, t.id, t.workspace_id, c.get("userId"), b.startedAt ?? now(), b.durationSec, b.note ?? "").run();
    return c.json({ id }, 201);
  });

  app.post("/api/tasks/:id/time/start", async (c: AppCtx) => {
    const t = await loadTask(c, param(c, "id"));
    await need(c, t.workspace_id, "member");
    const me = c.get("userId");
    const running = await c.env.DB.prepare("SELECT id, started_at FROM time_entries WHERE user_id = ? AND duration_sec IS NULL").bind(me).all<any>();
    const id = uid();
    await c.env.DB.batch([
      // One running timer per person: starting a new one stops the old one.
      ...running.results.map((r) => c.env.DB.prepare("UPDATE time_entries SET duration_sec = ? WHERE id = ?").bind(secondsSince(r.started_at), r.id)),
      c.env.DB.prepare("INSERT INTO time_entries (id, task_id, workspace_id, user_id, started_at) VALUES (?,?,?,?,?)").bind(id, t.id, t.workspace_id, me, now()),
    ]);
    return c.json({ id }, 201);
  });

  app.post("/api/time/:id/stop", async (c: AppCtx) => {
    const e = await one<any>(c, "SELECT * FROM time_entries WHERE id = ?", param(c, "id"));
    await need(c, e.workspace_id, "member");
    if (e.user_id !== c.get("userId")) throw new HTTPException(403, { message: "That is not your timer" });
    if (e.duration_sec !== null) return c.json({ ok: true });
    await c.env.DB.prepare("UPDATE time_entries SET duration_sec = ? WHERE id = ?").bind(secondsSince(e.started_at), e.id).run();
    return c.json({ ok: true });
  });

  app.delete("/api/time/:id", async (c: AppCtx) => {
    const e = await one<any>(c, "SELECT * FROM time_entries WHERE id = ?", param(c, "id"));
    const role = await need(c, e.workspace_id, "member");
    if (e.user_id !== c.get("userId") && RANK[role] < RANK.admin) throw new HTTPException(403, { message: "You can only delete your own time entries" });
    await c.env.DB.prepare("DELETE FROM time_entries WHERE id = ?").bind(e.id).run();
    return c.json({ ok: true });
  });

  app.get("/api/workspaces/:wid/timer", async (c: AppCtx) => {
    const wid = param(c, "wid");
    await need(c, wid);
    const row = await c.env.DB.prepare(
      `SELECT te.id, te.task_id, te.started_at, t.title, t.list_id FROM time_entries te JOIN tasks t ON t.id = te.task_id
     WHERE te.user_id = ? AND te.workspace_id = ? AND te.duration_sec IS NULL LIMIT 1`,
    ).bind(c.get("userId"), wid).first<any>();
    return c.json({ running: row ? { id: row.id, taskId: row.task_id, taskTitle: row.title, listId: row.list_id, startedAt: row.started_at } : null });
  });

  // ---------- saved views ----------
  app.post("/api/lists/:id/views", async (c: AppCtx) => {
    const l = await one<any>(c, "SELECT * FROM lists WHERE id = ?", param(c, "id"));
    await need(c, l.workspace_id, "member");
    const b = await parse(c, createViewSchema);
    const count = await c.env.DB.prepare("SELECT count(*) AS n FROM saved_views WHERE list_id = ? AND owner_id = ?").bind(l.id, c.get("userId")).first<{ n: number }>();
    if (count!.n >= 30) throw new HTTPException(400, { message: "You can save up to 30 views per list" });
    const id = uid();
    await c.env.DB.prepare("INSERT INTO saved_views (id, workspace_id, list_id, owner_id, name, config, shared) VALUES (?,?,?,?,?,?,?)")
      .bind(id, l.workspace_id, l.id, c.get("userId"), b.name, JSON.stringify(viewConfigSchema.parse(b.config)), b.shared ? 1 : 0).run();
    return c.json({ id }, 201);
  });

  app.delete("/api/views/:id", async (c: AppCtx) => {
    const v = await one<any>(c, "SELECT * FROM saved_views WHERE id = ?", param(c, "id"));
    const role = await need(c, v.workspace_id, "member");
    if (v.owner_id !== c.get("userId") && RANK[role] < RANK.admin) throw new HTTPException(403, { message: "Only the creator or an admin can delete this view" });
    await c.env.DB.prepare("DELETE FROM saved_views WHERE id = ?").bind(v.id).run();
    return c.json({ ok: true });
  });
}
