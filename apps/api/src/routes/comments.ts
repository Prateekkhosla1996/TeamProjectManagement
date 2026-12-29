// Checklists, comments, the inbox and search.
// Split out of index.ts; see index.ts for the order the parts are registered in.
import { param, need, parse, uid, one, watchStmts, notifyStmts, logActivity, now, RANK } from "../core";
import type { AppCtx, App } from "../core";
import { loadTask, validateAssignees } from "./tasks";
import { checklistItemSchema, patchChecklistItemSchema, createCommentSchema, patchCommentSchema, CHECK_AGAIN_PREFIX } from "@team-pm/shared";
import { HTTPException } from "hono/http-exception";

// ---------- comments ----------
export const mapComment = (r: any) => ({
  id: r.id, taskId: r.task_id, authorId: r.author_id, authorName: r.author_name,
  body: r.body, createdAt: r.created_at, editedAt: r.edited_at,
});
export const COMMENT_SELECT = "SELECT cm.*, u.name AS author_name FROM comments cm JOIN users u ON u.id = cm.author_id";

export function registerComments(app: App) {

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

  app.get("/api/tasks/:id/comments", async (c: AppCtx) => {
    const t = await loadTask(c, param(c, "id"));
    await need(c, t.workspace_id, "guest", t.space_id);
    const { results } = await c.env.DB.prepare(`${COMMENT_SELECT} WHERE cm.task_id = ? ORDER BY cm.created_at, cm.rowid`).bind(t.id).all();
    return c.json({ comments: results.map(mapComment) });
  });

  app.post("/api/tasks/:id/comments", async (c: AppCtx) => {
    const t = await loadTask(c, param(c, "id"));
    await need(c, t.workspace_id, "member");
    const b = await parse(c, createCommentSchema);
    const mentions = [...new Set(b.mentionIds ?? [])];
    await validateAssignees(c, t.workspace_id, mentions); // same rule: must be workspace members
    const me = c.get("userId");
    const id = uid();
    const { results: watchers } = await c.env.DB.prepare("SELECT user_id FROM task_watchers WHERE task_id = ?").bind(t.id).all<{ user_id: string }>();
    const mentioned = new Set(mentions);
    const commentRecipients = watchers.map((w) => w.user_id).filter((u) => !mentioned.has(u));
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT INTO comments (id, task_id, workspace_id, author_id, body) VALUES (?,?,?,?,?)").bind(id, t.id, t.workspace_id, me, b.body),
      ...mentions.map((u) => c.env.DB.prepare("INSERT INTO comment_mentions (comment_id, user_id) VALUES (?,?)").bind(id, u)),
      ...watchStmts(c, t.id, [me, ...mentions]),
      ...notifyStmts(c, t.workspace_id, mentions, "mentioned", t.id, id),
      ...notifyStmts(c, t.workspace_id, commentRecipients, "comment", t.id, id),
      logActivity(c, t.workspace_id, "task", t.id, "commented", { commentId: id }),
    ]);
    const row = await one<any>(c, `${COMMENT_SELECT} WHERE cm.id = ?`, id);
    return c.json({ comment: mapComment(row) }, 201);
  });

  app.patch("/api/comments/:id", async (c: AppCtx) => {
    const cm = await one<any>(c, "SELECT * FROM comments WHERE id = ?", param(c, "id"));
    await need(c, cm.workspace_id, "member");
    if (cm.author_id !== c.get("userId")) throw new HTTPException(403, { message: "You can only edit your own comments" });
    const b = await parse(c, patchCommentSchema);
    await c.env.DB.prepare("UPDATE comments SET body = ?, edited_at = ? WHERE id = ?").bind(b.body, now(), cm.id).run();
    return c.json({ ok: true });
  });

  app.delete("/api/comments/:id", async (c: AppCtx) => {
    const cm = await one<any>(c, "SELECT * FROM comments WHERE id = ?", param(c, "id"));
    const role = await need(c, cm.workspace_id, "member");
    if (cm.author_id !== c.get("userId") && RANK[role] < RANK.admin) throw new HTTPException(403, { message: "You can only delete your own comments" });
    await c.env.DB.prepare("DELETE FROM comments WHERE id = ?").bind(cm.id).run();
    return c.json({ ok: true });
  });

  // ---------- notifications ----------
  app.get("/api/workspaces/:wid/notifications", async (c: AppCtx) => {
    const wid = param(c, "wid");
    const role = await need(c, wid);
    const me = c.get("userId");
    const nScope = role === "guest" ? " AND t.list_id IN (SELECT l.id FROM lists l JOIN guest_spaces g ON g.space_id = l.space_id AND g.user_id = n.user_id)" : "";
    const [items, unread] = await c.env.DB.batch([
      c.env.DB.prepare(
        `SELECT n.id, CASE WHEN n.dedupe_key LIKE '${CHECK_AGAIN_PREFIX}%' THEN 'check_again' ELSE n.type END AS type, n.task_id, n.created_at, n.read_at, t.title, t.list_id, u.name AS actor_name,
         substr(cm.body, 1, 160) AS snippet, nl.name AS list_name, nsp.name AS space_name
       FROM notifications n JOIN tasks t ON t.id = n.task_id LEFT JOIN users u ON u.id = n.actor_id
       LEFT JOIN comments cm ON cm.id = n.comment_id AND cm.task_id = n.task_id
       JOIN lists nl ON nl.id = t.list_id JOIN spaces nsp ON nsp.id = nl.space_id
       WHERE n.user_id = ? AND n.workspace_id = ?${nScope} ORDER BY n.created_at DESC, n.rowid DESC LIMIT 50`,
      ).bind(me, wid),
      c.env.DB.prepare(`SELECT count(*) AS n FROM notifications n${role === "guest" ? " JOIN tasks t ON t.id = n.task_id" : ""} WHERE n.user_id = ? AND n.workspace_id = ? AND n.read_at IS NULL${nScope}`).bind(me, wid),
    ]);
    return c.json({
      unread: (unread.results[0] as any).n as number,
      notifications: (items.results as any[]).map((r) => ({
        id: r.id, type: r.type, taskId: r.task_id, taskTitle: r.title, listId: r.list_id,
        actorName: r.actor_name, createdAt: r.created_at, read: !!r.read_at,
        snippet: r.snippet ?? null, listName: r.list_name, spaceName: r.space_name,
      })),
    });
  });

  app.post("/api/workspaces/:wid/notifications/read", async (c: AppCtx) => {
    const wid = param(c, "wid");
    await need(c, wid);
    const body = (await c.req.json().catch(() => ({}))) as { ids?: string[] };
    const me = c.get("userId");
    if (Array.isArray(body.ids) && body.ids.length) {
      const ids = body.ids.slice(0, 100);
      await c.env.DB.prepare(`UPDATE notifications SET read_at = ? WHERE user_id = ? AND workspace_id = ? AND read_at IS NULL AND id IN (${ids.map(() => "?").join(",")})`)
        .bind(now(), me, wid, ...ids).run();
    } else {
      await c.env.DB.prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND workspace_id = ? AND read_at IS NULL").bind(now(), me, wid).run();
    }
    return c.json({ ok: true });
  });

  // ---------- search ----------
  app.get("/api/workspaces/:wid/search", async (c: AppCtx) => {
    const wid = param(c, "wid");
    const role = await need(c, wid);
    const q = (c.req.query("q") ?? "").trim().slice(0, 100);
    if (q.length < 2) return c.json({ results: [] });
    // D1 refuses LIKE patterns longer than 50 bytes (an error, not just no results), so long searches are cut to fit.
    // The pattern is %escaped term%, and escaping and multi-byte characters both make it longer than the term itself.
    const enc = new TextEncoder();
    let escaped = "";
    for (const ch of q) {
      const piece = /[\\%_]/.test(ch) ? "\\" + ch : ch;
      if (enc.encode(`%${escaped}${piece}%`).length > 48) break;
      escaped += piece;
    }
    const like = `%${escaped}%`;
    const gScope = (col: string) => (role === "guest" ? ` AND ${col} IN (SELECT space_id FROM guest_spaces WHERE user_id = ?)` : "");
    const gArgs = role === "guest" ? [c.get("userId")] : [];
    const [tasks, comments] = await c.env.DB.batch([
      c.env.DB.prepare(
        `SELECT t.id, t.list_id, t.title, t.description FROM tasks t JOIN lists l ON l.id = t.list_id AND l.archived_at IS NULL
       WHERE t.workspace_id = ? AND (t.title LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\')${gScope("l.space_id")} ORDER BY t.updated_at DESC LIMIT 15`,
      ).bind(wid, like, like, ...gArgs),
      c.env.DB.prepare(
        `SELECT cm.task_id, cm.body, t.list_id, t.title FROM comments cm JOIN tasks t ON t.id = cm.task_id JOIN lists l ON l.id = t.list_id
       WHERE cm.workspace_id = ? AND cm.body LIKE ? ESCAPE '\\'${gScope("l.space_id")} ORDER BY cm.created_at DESC LIMIT 10`,
      ).bind(wid, like, ...gArgs),
    ]);
    const snip = (s: string) => {
      const i = s.toLowerCase().indexOf(q.toLowerCase());
      return i < 0 ? s.slice(0, 80) : (i > 30 ? "…" : "") + s.slice(Math.max(0, i - 30), i + 60);
    };
    return c.json({
      results: [
        ...(tasks.results as any[]).map((r) => ({ type: "task", taskId: r.id, listId: r.list_id, title: r.title, snippet: r.title.toLowerCase().includes(q.toLowerCase()) ? "" : snip(r.description) })),
        ...(comments.results as any[]).map((r) => ({ type: "comment", taskId: r.task_id, listId: r.list_id, title: r.title, snippet: snip(r.body) })),
      ],
    });
  });
}
