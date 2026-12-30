// Task history, live updates, attachments and guest access.
// Split out of index.ts; see index.ts for the order the parts are registered in.
import { dropLive, param, need, rateLimit, uid, logActivity, one, ATTACHMENT_SELECT, mapAttachment, RANK, parse } from "../core";
import type { AppCtx, App } from "../core";
import { loadTask } from "./tasks";
import { HTTPException } from "hono/http-exception";
import { safeName, isBlockedName, sniffKind, toChunks, fromChunks, contentDisposition } from "../attachments";
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_TASK, WORKSPACE_ATTACHMENT_QUOTA, guestSpacesSchema } from "@team-pm/shared";
import type { Role } from "@team-pm/shared";

export function registerActivity(app: App) {

  // ---------- activity ----------
  app.get("/api/tasks/:id/activity", async (c: AppCtx) => {
    const t = await loadTask(c, param(c, "id"));
    const role = await need(c, t.workspace_id, "guest", t.space_id);
    const { results } = await c.env.DB.prepare(
      `SELECT a.id, a.action, a.detail, a.created_at, u.name AS actor_name FROM activity_events a JOIN users u ON u.id = a.actor_id
     WHERE a.entity_type = 'task' AND a.entity_id = ? ORDER BY a.created_at DESC, a.rowid DESC LIMIT 50`,
    ).bind(t.id).all<any>();
    // A guest is not told the names of lists the task moved between: those may be in spaces they cannot see.
    const detail = (text: string | null) => {
      const d = text ? JSON.parse(text) : null;
      if (d && role === "guest") { delete d.fromList; delete d.toList; }
      return d;
    };
    return c.json({
      events: results.map((r) => ({ id: r.id, actorName: r.actor_name, action: r.action, detail: detail(r.detail), createdAt: r.created_at })),
    });
  });

  // ---------- live updates ----------
  app.get("/api/workspaces/:wid/live", async (c: AppCtx) => {
    if (c.req.header("Upgrade")?.toLowerCase() !== "websocket") throw new HTTPException(426, { message: "This address is for live connections only" });
    if (!c.env.HUB) throw new HTTPException(503, { message: "Live updates are not available" });
    const wid = param(c, "wid");
    const role = await need(c, wid);
    await rateLimit(c, `live:${c.get("userId")}`, 120, 3600);
    const spaces = role === "guest"
      ? (await c.env.DB.prepare("SELECT space_id FROM guest_spaces WHERE user_id = ? AND workspace_id = ?").bind(c.get("userId"), wid).all<{ space_id: string }>()).results.map((r) => r.space_id)
      : [];
    const upstream = await c.env.HUB.get(c.env.HUB.idFromName(wid)).fetch("https://hub/connect", {
      headers: { Upgrade: "websocket", "X-Meta": JSON.stringify({ userId: c.get("userId"), role, spaces }) },
    });
    // Copy into a fresh Response so later middleware may adjust headers (upstream responses are immutable).
    return new Response(upstream.body, upstream);
  });

  // ---------- attachments ----------
  app.post("/api/tasks/:id/attachments", async (c: AppCtx) => {
    const t = await loadTask(c, param(c, "id"));
    await need(c, t.workspace_id, "member");
    await rateLimit(c, `upload:${c.get("userId")}`, 40, 3600);
    const name = safeName(decodeURIComponent(c.req.header("X-File-Name") ?? "file").slice(0, 400));
    if (isBlockedName(name)) throw new HTTPException(400, { message: "This file type is not allowed (programs and scripts cannot be attached)" });

    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.length === 0) throw new HTTPException(400, { message: "That file is empty" });
    if (bytes.length > MAX_ATTACHMENT_BYTES) throw new HTTPException(413, { message: `Files can be at most ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB` });

    const usage = await c.env.DB.prepare(
      "SELECT (SELECT count(*) FROM attachments WHERE task_id = ?1) AS on_task, (SELECT COALESCE(SUM(size), 0) FROM attachments WHERE workspace_id = ?2) AS used",
    ).bind(t.id, t.workspace_id).first<{ on_task: number; used: number }>();
    if (usage!.on_task >= MAX_ATTACHMENTS_PER_TASK) throw new HTTPException(400, { message: `A task can have at most ${MAX_ATTACHMENTS_PER_TASK} attachments` });
    if (usage!.used + bytes.length > WORKSPACE_ATTACHMENT_QUOTA) throw new HTTPException(400, { message: "This workspace has used all of its attachment storage. Delete some files first." });

    const { kind, mime } = sniffKind(bytes);
    const chunks = toChunks(bytes);
    const id = uid();
    const db = c.env.DB;
    const head = [
      db.prepare("INSERT INTO attachments (id, task_id, workspace_id, uploader_id, name, mime, kind, size, chunk_count) VALUES (?,?,?,?,?,?,?,?,?)")
        .bind(id, t.id, t.workspace_id, c.get("userId"), name, mime, kind, bytes.length, chunks.length),
    ];
    await db.batch(head);
    try {
      // Chunks go in small batches; if anything fails the half-written attachment is removed.
      for (let i = 0; i < chunks.length; i += 12) {
        await db.batch(chunks.slice(i, i + 12).map((data, j) => db.prepare("INSERT INTO attachment_chunks (attachment_id, idx, data) VALUES (?,?,?)").bind(id, i + j, data)));
      }
    } catch (e) {
      await db.prepare("DELETE FROM attachments WHERE id = ?").bind(id).run().catch(() => undefined);
      throw e;
    }
    await logActivity(c, t.workspace_id, "task", t.id, "attachment_added", { name }).run();
    const row = await one<any>(c, `${ATTACHMENT_SELECT} WHERE a.id = ?`, id);
    return c.json({ attachment: mapAttachment(row) }, 201);
  });

  app.get("/api/attachments/:id/content", async (c: AppCtx) => {
    const a = await one<any>(
      c,
      `SELECT a.*, (SELECT space_id FROM lists WHERE id = t.list_id) AS space_id FROM attachments a JOIN tasks t ON t.id = a.task_id WHERE a.id = ?`,
      param(c, "id"),
    );
    await need(c, a.workspace_id, "guest", a.space_id);
    const { results } = await c.env.DB.prepare("SELECT data FROM attachment_chunks WHERE attachment_id = ? ORDER BY idx").bind(a.id).all<{ data: string }>();
    if (results.length !== a.chunk_count) throw new HTTPException(500, { message: "This file is damaged and cannot be read" });
    const body = fromChunks(results.map((r) => r.data));
    // Served as a download with a type we verified ourselves; the sandbox CSP stops anything from running even if opened directly.
    return new Response(body, {
      headers: {
        "Content-Type": a.mime,
        "Content-Length": String(body.length),
        "Content-Disposition": contentDisposition(a.name),
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cache-Control": "private, no-store",
      },
    });
  });

  app.delete("/api/attachments/:id", async (c: AppCtx) => {
    const a = await one<any>(c, "SELECT * FROM attachments WHERE id = ?", param(c, "id"));
    const role = await need(c, a.workspace_id, "member");
    if (a.uploader_id !== c.get("userId") && RANK[role] < RANK.admin) throw new HTTPException(403, { message: "Only the uploader or an admin can delete this file" });
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM attachments WHERE id = ?").bind(a.id),
      logActivity(c, a.workspace_id, "task", a.task_id, "attachment_removed", { name: a.name }),
    ]);
    return c.json({ ok: true });
  });

  // ---------- guest access ----------
  app.get("/api/workspaces/:wid/guest-access", async (c: AppCtx) => {
    const wid = param(c, "wid");
    await need(c, wid, "admin");
    const { results } = await c.env.DB.prepare("SELECT user_id, space_id FROM guest_spaces WHERE workspace_id = ?").bind(wid).all<any>();
    const access: Record<string, string[]> = {};
    for (const r of results) (access[r.user_id] ??= []).push(r.space_id);
    return c.json({ access });
  });

  app.put("/api/workspaces/:wid/members/:userId/spaces", async (c: AppCtx) => {
    const wid = param(c, "wid"), target = param(c, "userId");
    await need(c, wid, "admin");
    const { spaceIds } = await parse(c, guestSpacesSchema);
    const m = await one<{ role: Role }>(c, "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?", wid, target);
    if (m.role !== "guest") throw new HTTPException(400, { message: "Space sharing only applies to guests" });
    const ids = [...new Set(spaceIds)];
    if (ids.length) {
      const r = await c.env.DB.prepare(`SELECT count(*) AS n FROM spaces WHERE workspace_id = ? AND id IN (${ids.map(() => "?").join(",")})`).bind(wid, ...ids).first<{ n: number }>();
      if (r!.n !== ids.length) throw new HTTPException(400, { message: "Unknown space" });
    }
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM guest_spaces WHERE user_id = ? AND workspace_id = ?").bind(target, wid),
      ...ids.map((s) => c.env.DB.prepare("INSERT INTO guest_spaces (user_id, workspace_id, space_id) VALUES (?,?,?)").bind(target, wid, s)),
      logActivity(c, wid, "member", target, "guest_access_changed", { spaceIds: ids }),
    ]);
    await dropLive(c, target, wid);
    return c.json({ ok: true });
  });
}
