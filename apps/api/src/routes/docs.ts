// Docs and list templates.
// Split out of index.ts; see index.ts for the order the parts are registered in.
import { param, need, one, parse, uid, now, RANK, logActivity } from "../core";
import type { Env, AppCtx, App } from "../core";
import { createDocSchema, patchDocSchema, linkDocSchema, saveTemplateSchema, MAX_TEMPLATE_TASKS, fromTemplateSchema } from "@team-pm/shared";
import { HTTPException } from "hono/http-exception";
import { loadTask } from "./tasks";

// ---------- docs ----------
export const mapDocSummary = (r: any) => ({ id: r.id, spaceId: r.space_id, title: r.title, updatedAt: r.updated_at, updatedByName: r.updated_by_name });
export const DOC_SELECT = "SELECT d.*, u.name AS updated_by_name, cu.name AS created_by_name FROM docs d JOIN users u ON u.id = d.updated_by JOIN users cu ON cu.id = d.created_by";

// ---------- templates ----------
export interface TemplateData {
  statuses: { name: string; category: string; color: string }[];
  fields: { name: string; type: string; options: string[] }[];
  tasks: { title: string; description: string; priority: string; status: string; estimateMin: number | null; checklist: string[]; subtasks: { title: string; status: string }[] }[];
}


export function registerDocs(app: App) {

  app.get("/api/workspaces/:wid/docs", async (c: AppCtx) => {
    const wid = param(c, "wid");
    const role = await need(c, wid);
    const guest = role === "guest";
    const { results } = await c.env.DB.prepare(
      `${DOC_SELECT} WHERE d.workspace_id = ?1${guest ? " AND d.space_id IN (SELECT space_id FROM guest_spaces WHERE user_id = ?2)" : ""} ORDER BY d.updated_at DESC LIMIT 200`,
    ).bind(...(guest ? [wid, c.get("userId")] : [wid])).all();
    return c.json({ docs: results.map(mapDocSummary) });
  });

  app.post("/api/spaces/:id/docs", async (c: AppCtx) => {
    const s = await one<any>(c, "SELECT * FROM spaces WHERE id = ?", param(c, "id"));
    await need(c, s.workspace_id, "member");
    const b = await parse(c, createDocSchema);
    const id = uid(), t = now();
    await c.env.DB.prepare("INSERT INTO docs (id, workspace_id, space_id, title, body, created_by, updated_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .bind(id, s.workspace_id, s.id, b.title, b.body, c.get("userId"), c.get("userId"), t, t).run();
    return c.json({ id, updatedAt: t }, 201);
  });

  app.get("/api/docs/:id", async (c: AppCtx) => {
    const d = await one<any>(c, `${DOC_SELECT} WHERE d.id = ?`, param(c, "id"));
    await need(c, d.workspace_id, "guest", d.space_id);
    return c.json({ doc: { ...mapDocSummary(d), body: d.body, createdByName: d.created_by_name } });
  });

  app.patch("/api/docs/:id", async (c: AppCtx) => {
    const d = await one<any>(c, "SELECT * FROM docs WHERE id = ?", param(c, "id"));
    await need(c, d.workspace_id, "member");
    const b = await parse(c, patchDocSchema);
    if (b.baseUpdatedAt && b.baseUpdatedAt !== d.updated_at) {
      throw new HTTPException(409, { message: "Someone else saved this doc while you were editing. Copy your changes, reload, and apply them again." });
    }
    const t = now();
    await c.env.DB.prepare("UPDATE docs SET title = ?, body = ?, updated_by = ?, updated_at = ? WHERE id = ?")
      .bind(b.title ?? d.title, b.body ?? d.body, c.get("userId"), t, d.id).run();
    return c.json({ ok: true, updatedAt: t });
  });

  app.delete("/api/docs/:id", async (c: AppCtx) => {
    const d = await one<any>(c, "SELECT * FROM docs WHERE id = ?", param(c, "id"));
    const role = await need(c, d.workspace_id, "member");
    if (d.created_by !== c.get("userId") && RANK[role] < RANK.admin) throw new HTTPException(403, { message: "Only the author or an admin can delete this doc" });
    await c.env.DB.prepare("DELETE FROM docs WHERE id = ?").bind(d.id).run();
    return c.json({ ok: true });
  });

  app.post("/api/tasks/:id/docs", async (c: AppCtx) => {
    const t = await loadTask(c, param(c, "id"));
    await need(c, t.workspace_id, "member");
    const { docId } = await parse(c, linkDocSchema);
    const d = await one<any>(c, "SELECT id, workspace_id FROM docs WHERE id = ?", docId);
    if (d.workspace_id !== t.workspace_id) throw new HTTPException(404, { message: "Not found" });
    await c.env.DB.prepare("INSERT OR IGNORE INTO task_docs (task_id, doc_id) VALUES (?,?)").bind(t.id, d.id).run();
    return c.json({ ok: true }, 201);
  });

  app.delete("/api/tasks/:id/docs/:docId", async (c: AppCtx) => {
    const t = await loadTask(c, param(c, "id"));
    await need(c, t.workspace_id, "member");
    await c.env.DB.prepare("DELETE FROM task_docs WHERE task_id = ? AND doc_id = ?").bind(t.id, param(c, "docId")).run();
    return c.json({ ok: true });
  });

  app.post("/api/lists/:id/save-template", async (c: AppCtx) => {
    const l = await one<any>(c, "SELECT * FROM lists WHERE id = ?", param(c, "id"));
    await need(c, l.workspace_id, "admin");
    const { name } = await parse(c, saveTemplateSchema);
    const [statuses, fields, tasks, subs, checks] = await c.env.DB.batch([
      c.env.DB.prepare("SELECT name, category, color FROM statuses WHERE list_id = ? ORDER BY position").bind(l.id),
      c.env.DB.prepare("SELECT name, type, options FROM custom_fields WHERE list_id = ? ORDER BY position").bind(l.id),
      c.env.DB.prepare(
        `SELECT t.id, t.title, t.description, t.priority, t.estimate_min, s.name AS status FROM tasks t JOIN statuses s ON s.id = t.status_id
       WHERE t.list_id = ? AND t.parent_id IS NULL ORDER BY t.position LIMIT ?`,
      ).bind(l.id, MAX_TEMPLATE_TASKS),
      c.env.DB.prepare(
        `SELECT t.parent_id, t.title, s.name AS status FROM tasks t JOIN statuses s ON s.id = t.status_id WHERE t.list_id = ? AND t.parent_id IS NOT NULL ORDER BY t.position`,
      ).bind(l.id),
      c.env.DB.prepare("SELECT ci.task_id, ci.text FROM checklist_items ci JOIN tasks t ON t.id = ci.task_id WHERE t.list_id = ? ORDER BY ci.position").bind(l.id),
    ]);
    const data: TemplateData = {
      statuses: statuses.results as any,
      fields: (fields.results as any[]).map((f) => ({ name: f.name, type: f.type, options: JSON.parse(f.options) })),
      tasks: (tasks.results as any[]).map((t) => ({
        title: t.title, description: String(t.description).slice(0, 2000), priority: t.priority, status: t.status, estimateMin: t.estimate_min,
        checklist: (checks.results as any[]).filter((x) => x.task_id === t.id).map((x) => x.text).slice(0, 30),
        subtasks: (subs.results as any[]).filter((x) => x.parent_id === t.id).slice(0, 20).map((x) => ({ title: x.title, status: x.status })),
      })),
    };
    const id = uid();
    await c.env.DB.prepare("INSERT INTO templates (id, workspace_id, name, data, created_by) VALUES (?,?,?,?,?)")
      .bind(id, l.workspace_id, name, JSON.stringify(data), c.get("userId")).run();
    return c.json({ id, taskCount: data.tasks.length }, 201);
  });

  app.get("/api/workspaces/:wid/templates", async (c: AppCtx) => {
    const wid = param(c, "wid");
    await need(c, wid, "member");
    const { results } = await c.env.DB.prepare("SELECT id, name, data, created_at FROM templates WHERE workspace_id = ? ORDER BY name").bind(wid).all<any>();
    return c.json({
      templates: results.map((r) => {
        const d = JSON.parse(r.data) as TemplateData;
        return { id: r.id, name: r.name, taskCount: d.tasks.length, statusCount: d.statuses.length, fieldCount: d.fields.length, createdAt: r.created_at };
      }),
    });
  });

  app.delete("/api/templates/:id", async (c: AppCtx) => {
    const tpl = await one<any>(c, "SELECT * FROM templates WHERE id = ?", param(c, "id"));
    await need(c, tpl.workspace_id, "admin");
    await c.env.DB.prepare("DELETE FROM templates WHERE id = ?").bind(tpl.id).run();
    return c.json({ ok: true });
  });

  app.post("/api/spaces/:id/lists-from-template", async (c: AppCtx) => {
    const s = await one<any>(c, "SELECT * FROM spaces WHERE id = ?", param(c, "id"));
    await need(c, s.workspace_id, "member");
    const b = await parse(c, fromTemplateSchema);
    const tpl = await one<any>(c, "SELECT * FROM templates WHERE id = ? AND workspace_id = ?", b.templateId, s.workspace_id);
    const data = JSON.parse(tpl.data) as TemplateData;
    const db = c.env.DB, me = c.get("userId"), wid = s.workspace_id;
    const listId = uid();
    const pos = await db.prepare("SELECT COALESCE(MAX(position),0)+1000 AS p FROM lists WHERE space_id = ?").bind(s.id).first<{ p: number }>();
    const statusIds = new Map<string, string>();
    const stmts: D1PreparedStatement[] = [db.prepare("INSERT INTO lists (id, space_id, workspace_id, name, position) VALUES (?,?,?,?,?)").bind(listId, s.id, wid, b.name, pos!.p)];
    data.statuses.forEach((st, i) => {
      const sid = uid(); statusIds.set(st.name, sid);
      stmts.push(db.prepare("INSERT INTO statuses (id, list_id, name, category, color, position) VALUES (?,?,?,?,?,?)").bind(sid, listId, st.name, st.category, st.color, (i + 1) * 1000));
    });
    data.fields.forEach((f, i) => stmts.push(db.prepare("INSERT INTO custom_fields (id, list_id, name, type, options, position) VALUES (?,?,?,?,?,?)").bind(uid(), listId, f.name, f.type, JSON.stringify(f.options), (i + 1) * 1000)));
    const firstStatus = statusIds.values().next().value as string;
    // Tasks saved in a done status are created finished, like any other task that is Done.
    const doneIds = new Set(data.statuses.filter((st) => st.category === "done").map((st) => statusIds.get(st.name)));
    const doneAt = now();
    const finishedAt = (sid: string) => (doneIds.has(sid) ? doneAt : null);
    data.tasks.forEach((t, i) => {
      const tid = uid();
      stmts.push(db.prepare(
        "INSERT INTO tasks (id, workspace_id, list_id, title, description, status_id, priority, position, created_by, estimate_min, completed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      ).bind(tid, wid, listId, t.title, t.description, statusIds.get(t.status) ?? firstStatus, t.priority, (i + 1) * 1000, me, t.estimateMin, finishedAt(statusIds.get(t.status) ?? firstStatus)));
      t.checklist.forEach((text, j) => stmts.push(db.prepare("INSERT INTO checklist_items (id, task_id, text, position) VALUES (?,?,?,?)").bind(uid(), tid, text, (j + 1) * 1000)));
      t.subtasks.forEach((st, j) => stmts.push(db.prepare(
        "INSERT INTO tasks (id, workspace_id, list_id, parent_id, title, status_id, position, created_by, completed_at) VALUES (?,?,?,?,?,?,?,?,?)",
      ).bind(uid(), wid, listId, tid, st.title, statusIds.get(st.status) ?? firstStatus, (j + 1) * 1000, me, finishedAt(statusIds.get(st.status) ?? firstStatus))));
    });
    stmts.push(logActivity(c, wid, "list", listId, "created_from_template", { template: tpl.name }));
    // D1 batches are atomic; keep chunks modest so large templates stay within per-request limits.
    for (let i = 0; i < stmts.length; i += 90) await db.batch(stmts.slice(i, i + 90));
    return c.json({ id: listId }, 201);
  });
}
