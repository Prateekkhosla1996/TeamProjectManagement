// Tasks: tags, CSV / ClickUp import, reading, editing and deleting tasks.
// Split out of index.ts; see index.ts for the order the parts are registered in.
import { one, TASK_SELECT, param, need, parse, uid, watchStmts, notifyStmts, logActivity, automationStmts, mapTask, mapStatus, rateLimit, now, ATTACHMENT_SELECT, mapAttachment, RANK, wsTimezone, standingSql } from "../core";
import type { AppCtx, TaskRow, App } from "../core";
import { createNextStmts, planNext } from "../repeats";
import { HTTPException } from "hono/http-exception";
import { createTagSchema, TAG_COLORS, patchTagSchema, createTaskSchema, importSchema, mapStatus as matchImportStatus, mapPriority, patchTaskSchema, localDate, isTaskState, stateStatuses, STATE_LABEL, STATE_QUESTION } from "@team-pm/shared";
import type { ImportResult } from "@team-pm/shared";

// ---------- tasks ----------
export async function loadTask(c: AppCtx, id: string) {
  const t = await one<TaskRow & { workspace_id: string }>(c, `${TASK_SELECT} WHERE t.id = ?`, id);
  c.set("spaceId", t.space_id);
  return t;
}

export async function validateAssignees(c: AppCtx, wid: string, ids: string[]) {
  if (!ids.length) return;
  const marks = ids.map(() => "?").join(",");
  const r = await c.env.DB.prepare(`SELECT count(*) AS n FROM memberships WHERE workspace_id = ? AND user_id IN (${marks})`).bind(wid, ...ids).first<{ n: number }>();
  if (r!.n !== new Set(ids).size) throw new HTTPException(400, { message: "All assignees must be workspace members" });
}

// ---------- tags ----------
export const MAX_TAGS = 100;
export const tagOut = (r: any) => ({ id: r.id, name: r.name, color: r.color, taskCount: r.task_count ?? 0 });

/** Every tag must belong to the task's workspace. */
export async function validateTags(c: AppCtx, wid: string, ids: string[]) {
  if (!ids.length) return;
  const marks = ids.map(() => "?").join(",");
  const r = await c.env.DB.prepare(`SELECT count(*) AS n FROM tags WHERE workspace_id = ? AND id IN (${marks})`).bind(wid, ...ids).first<{ n: number }>();
  if (r!.n !== new Set(ids).size) throw new HTTPException(400, { message: "Unknown tag" });
}

// Open tasks for one person (default: yourself), plus what they finished in the last 7 days.
// Admins and owners can also look at someone else's tasks (?who=<userId>), everyone's (?who=all), or unassigned ones
// (?who=unassigned). Everyone else only ever sees their own.
export const TEAM_TASKS_LIMIT = 2000;

export function registerTasks(app: App) {

  app.get("/api/workspaces/:wid/tags", async (c: AppCtx) => {
    const wid = param(c, "wid");
    const role = await need(c, wid, "guest");
    // A guest only learns the names of tags used on tasks in the spaces shared with them.
    const scope = role === "guest"
      ? "AND EXISTS (SELECT 1 FROM task_tags tt JOIN tasks t ON t.id = tt.task_id JOIN lists l ON l.id = t.list_id JOIN guest_spaces gs ON gs.space_id = l.space_id AND gs.user_id = ?2 WHERE tt.tag_id = g.id)"
      : "";
    // Counting reads every tagged task, so screens that only need names and colours ask for ?counts=0.
    const counts = c.req.query("counts") === "0" ? "NULL" : "(SELECT count(*) FROM task_tags WHERE tag_id = g.id)";
    const { results } = await c.env.DB.prepare(
      `SELECT g.id, g.name, g.color, ${counts} AS task_count FROM tags g WHERE g.workspace_id = ?1 ${scope} ORDER BY g.name`,
    ).bind(...(role === "guest" ? [wid, c.get("userId")] : [wid])).all();
    return c.json({ tags: results.map(tagOut) });
  });

  app.post("/api/workspaces/:wid/tags", async (c: AppCtx) => {
    const wid = param(c, "wid");
    await need(c, wid, "member");
    const b = await parse(c, createTagSchema);
    const n = await one<{ n: number }>(c, "SELECT count(*) AS n FROM tags WHERE workspace_id = ?", wid);
    if (n.n >= MAX_TAGS) throw new HTTPException(400, { message: `A workspace can have at most ${MAX_TAGS} tags` });
    const dup = await c.env.DB.prepare("SELECT id FROM tags WHERE workspace_id = ? AND name = ?").bind(wid, b.name).first();
    if (dup) throw new HTTPException(409, { message: "A tag with that name already exists" });
    const id = uid();
    const color = b.color ?? TAG_COLORS[n.n % TAG_COLORS.length];
    await c.env.DB.prepare("INSERT INTO tags (id, workspace_id, name, color) VALUES (?,?,?,?)").bind(id, wid, b.name, color).run();
    return c.json({ tag: { id, name: b.name, color, taskCount: 0 } }, 201);
  });

  app.patch("/api/tags/:id", async (c: AppCtx) => {
    const tag = await one<any>(c, "SELECT * FROM tags WHERE id = ?", param(c, "id"));
    await need(c, tag.workspace_id, "member");
    const b = await parse(c, patchTagSchema);
    if (b.name && b.name.toLowerCase() !== String(tag.name).toLowerCase()) {
      const dup = await c.env.DB.prepare("SELECT id FROM tags WHERE workspace_id = ? AND name = ? AND id != ?").bind(tag.workspace_id, b.name, tag.id).first();
      if (dup) throw new HTTPException(409, { message: "A tag with that name already exists" });
    }
    await c.env.DB.prepare("UPDATE tags SET name = ?, color = ? WHERE id = ?").bind(b.name ?? tag.name, b.color ?? tag.color, tag.id).run();
    return c.json({ tag: { id: tag.id, name: b.name ?? tag.name, color: b.color ?? tag.color } });
  });

  // Deleting a tag removes it from every task that carries it, so only admins may.
  app.delete("/api/tags/:id", async (c: AppCtx) => {
    const tag = await one<any>(c, "SELECT * FROM tags WHERE id = ?", param(c, "id"));
    await need(c, tag.workspace_id, "admin");
    await c.env.DB.batch([c.env.DB.prepare("DELETE FROM task_tags WHERE tag_id = ?").bind(tag.id), c.env.DB.prepare("DELETE FROM tags WHERE id = ?").bind(tag.id)]);
    return c.json({ ok: true });
  });

  app.post("/api/lists/:id/tasks", async (c: AppCtx) => {
    const l = await one<any>(c, "SELECT * FROM lists WHERE id = ?", param(c, "id"));
    await need(c, l.workspace_id, "member");
    if (l.archived_at) throw new HTTPException(409, { message: "This list is archived. Restore it to add tasks." });
    const b = await parse(c, createTaskSchema);

    let statusId = b.statusId;
    if (isTaskState(statusId)) throw new HTTPException(400, { message: `Create the task first, then change it to ${STATE_LABEL[statusId]} with a reason` });
    let category: string;
    if (statusId) {
      const ok = await c.env.DB.prepare("SELECT id, category FROM statuses WHERE id = ? AND list_id = ?").bind(statusId, l.id).first<{ category: string }>();
      if (!ok) throw new HTTPException(400, { message: "Invalid status" });
      category = ok.category;
    } else {
      const first = await c.env.DB.prepare("SELECT id, category FROM statuses WHERE list_id = ? ORDER BY position LIMIT 1").bind(l.id).first<{ id: string; category: string }>();
      statusId = first!.id;
      category = first!.category;
    }
    // A task created straight into a done status is finished now (counts as completed on the dashboard and in My Tasks).
    const completedAt = category === "done" ? now() : null;
    let inherited: string[] = [];
    if (b.parentId) {
      const p = await c.env.DB.prepare("SELECT id FROM tasks WHERE id = ? AND list_id = ?").bind(b.parentId, l.id).first();
      if (!p) throw new HTTPException(400, { message: "Invalid parent task" });
      // A new subtask starts with its parent's assignees unless others are given (change them on the subtask afterwards).
      if (b.assigneeIds === undefined) {
        const { results } = await c.env.DB.prepare("SELECT user_id FROM task_assignees WHERE task_id = ?").bind(b.parentId).all<{ user_id: string }>();
        inherited = results.map((r) => r.user_id);
      }
    }
    const assignees = [...new Set(b.assigneeIds ?? inherited)];
    await validateAssignees(c, l.workspace_id, assignees);
    const tagIds = [...new Set(b.tagIds ?? [])];
    await validateTags(c, l.workspace_id, tagIds);
    if (b.assignedById) await validateAssignees(c, l.workspace_id, [b.assignedById]);

    const id = uid();
    const pos = await c.env.DB.prepare("SELECT COALESCE(MAX(position),0)+1000 AS p FROM tasks WHERE list_id = ?").bind(l.id).first<{ p: number }>();
    await c.env.DB.batch([
      c.env.DB.prepare(
        "INSERT INTO tasks (id, workspace_id, list_id, parent_id, title, status_id, priority, due_date, position, created_by, completed_at, assigned_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      ).bind(id, l.workspace_id, l.id, b.parentId ?? null, b.title, statusId, b.priority ?? "none", b.dueDate ?? null, pos!.p, c.get("userId"), completedAt, b.assignedById ?? null),
      ...assignees.map((u) => c.env.DB.prepare("INSERT INTO task_assignees (task_id, user_id) VALUES (?,?)").bind(id, u)),
      ...tagIds.map((g) => c.env.DB.prepare("INSERT INTO task_tags (task_id, tag_id) VALUES (?,?)").bind(id, g)),
      ...watchStmts(c, id, [c.get("userId"), ...assignees]),
      ...notifyStmts(c, l.workspace_id, assignees, "assigned", id),
      logActivity(c, l.workspace_id, "task", id, "created", { title: b.title }),
      ...(await automationStmts(c, l.workspace_id, l.id, id, "task_created")),
    ]);
    return c.json({ task: mapTask(await loadTask(c, id)) }, 201);
  });

  // ---------- CSV / ClickUp import ----------
  // The browser reads and previews the file, then sends the tasks in small chunks. Everything is validated again here.
  app.post("/api/lists/:id/import", async (c: AppCtx) => {
    const l = await one<any>(c, "SELECT * FROM lists WHERE id = ?", param(c, "id"));
    await need(c, l.workspace_id, "member");
    if (l.archived_at) throw new HTTPException(409, { message: "This list is archived. Restore it to import tasks." });
    await rateLimit(c, `import:${c.get("userId")}`, 200, 3600);
    const b = await parse(c, importSchema);
    const wid: string = l.workspace_id;
    const me = c.get("userId");

    const [stRes, memRes, tagRes, posRow] = await Promise.all([
      c.env.DB.prepare("SELECT id, name, category, position FROM statuses WHERE list_id = ? ORDER BY position").bind(l.id).all<any>(),
      c.env.DB.prepare("SELECT u.id, u.email, u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND m.role != 'guest'").bind(wid).all<any>(),
      c.env.DB.prepare("SELECT id, name FROM tags WHERE workspace_id = ?").bind(wid).all<any>(),
      c.env.DB.prepare("SELECT COALESCE(MAX(position),0) AS p FROM tasks WHERE list_id = ?").bind(l.id).first<{ p: number }>(),
    ]);
    const statuses = stRes.results as { id: string; name: string; category: "todo" | "active" | "done"; position: number }[];
    const byEmail = new Map<string, string>(), byName = new Map<string, string[]>();
    for (const m of memRes.results) {
      byEmail.set(String(m.email).toLowerCase(), m.id);
      const k = String(m.name).trim().toLowerCase();
      byName.set(k, [...(byName.get(k) ?? []), m.id]);
    }
    const tagIdByName = new Map<string, string>((tagRes.results as any[]).map((t) => [String(t.name).toLowerCase(), t.id]));
    let tagCount = tagRes.results.length;

    // A parent must be a top-level task of this same list (the id came back from an earlier chunk of this import).
    const wantedParents = [...new Set(b.rows.map((r) => r.parentId).filter((x): x is string => !!x))];
    const validParents = new Set<string>();
    if (wantedParents.length) {
      const marks = wantedParents.map(() => "?").join(",");
      const { results } = await c.env.DB.prepare(`SELECT id FROM tasks WHERE list_id = ? AND parent_id IS NULL AND id IN (${marks})`).bind(l.id, ...wantedParents).all<{ id: string }>();
      results.forEach((r) => validParents.add(r.id));
    }

    const warnings = { statusDefaulted: 0, assigneesUnmatched: 0, tagsSkipped: 0, badPriority: 0 };
    const stmts: D1PreparedStatement[] = [];
    const ids: string[] = [];
    const stamp = now();
    b.rows.forEach((r, i) => {
      const id = uid();
      ids.push(id);
      const st = r.status?.trim() ? matchImportStatus(r.status, statuses) : { status: statuses[0], how: "default" as const };
      if (r.status?.trim() && st.how === "default") warnings.statusDefaulted++;
      let priority = "none";
      if (r.priority?.trim()) { const p = mapPriority(r.priority); if (p) priority = p; else warnings.badPriority++; }
      stmts.push(c.env.DB.prepare(
        `INSERT INTO tasks (id, workspace_id, list_id, parent_id, title, description, status_id, priority, start_date, due_date, position, created_by, completed_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).bind(
        id, wid, l.id, r.parentId && validParents.has(r.parentId) ? r.parentId : null, r.title, r.description ?? "", st.status.id, priority,
        r.startDate ?? null, r.dueDate ?? null, posRow!.p + 1000 * (i + 1), me, st.status.category === "done" ? stamp : null,
      ));
      const assigned = new Set<string>();
      for (const a of r.assignees ?? []) {
        const key = a.trim().toLowerCase();
        const hit = byEmail.get(key) ?? (byName.get(key)?.length === 1 ? byName.get(key)![0] : undefined); // an ambiguous name matches nobody
        if (hit) assigned.add(hit); else warnings.assigneesUnmatched++;
      }
      for (const u of assigned) stmts.push(c.env.DB.prepare("INSERT INTO task_assignees (task_id, user_id) VALUES (?,?)").bind(id, u));
      const tagged = new Set<string>();
      for (const name of r.tags ?? []) {
        const key = name.trim().toLowerCase();
        let tid = tagIdByName.get(key);
        if (!tid) {
          if (tagCount >= MAX_TAGS) { warnings.tagsSkipped++; continue; }
          tid = uid();
          tagIdByName.set(key, tid);
          stmts.push(c.env.DB.prepare("INSERT INTO tags (id, workspace_id, name, color) VALUES (?,?,?,?)").bind(tid, wid, name.trim(), TAG_COLORS[tagCount % TAG_COLORS.length]));
          tagCount++;
        }
        tagged.add(tid);
      }
      for (const tid of tagged) stmts.push(c.env.DB.prepare("INSERT INTO task_tags (task_id, tag_id) VALUES (?,?)").bind(id, tid));
    });
    stmts.push(logActivity(c, wid, "list", l.id, "imported", { count: b.rows.length }));
    for (let i = 0; i < stmts.length; i += 90) await c.env.DB.batch(stmts.slice(i, i + 90)); // D1 limits how much one batch may carry
    const result: ImportResult = { ids, created: ids.length, warnings };
    return c.json(result, 201);
  });

  app.get("/api/tasks/:id", async (c: AppCtx) => {
    const t = await loadTask(c, param(c, "id"));
    const viewerRole = await need(c, t.workspace_id, "guest", t.space_id);
    // A guest does not learn of linked tasks in spaces that are not shared with them.
    const linked = viewerRole === "guest" ? "AND b.list_id IN (SELECT l.id FROM lists l JOIN guest_spaces g ON g.space_id = l.space_id AND g.user_id = ?2)" : "";
    const linkedArgs = viewerRole === "guest" ? [t.id, c.get("userId")] : [t.id];
    const [checklist, subtasks, fieldValues, blockedBy, blocking, linkedDocs, files] = await c.env.DB.batch([
      c.env.DB.prepare("SELECT * FROM checklist_items WHERE task_id = ? ORDER BY position").bind(t.id),
      c.env.DB.prepare(`${TASK_SELECT} WHERE t.parent_id = ? ORDER BY t.position`).bind(t.id),
      c.env.DB.prepare("SELECT field_id, value FROM custom_field_values WHERE task_id = ?").bind(t.id),
      c.env.DB.prepare(
        `SELECT b.id, b.title, (s.category = 'done' OR b.state IS 'closed') AS done FROM task_dependencies d JOIN tasks b ON b.id = d.blocked_by_id
       JOIN statuses s ON s.id = b.status_id WHERE d.task_id = ?1 ${linked} ORDER BY b.title`,
      ).bind(...linkedArgs),
      c.env.DB.prepare(
        `SELECT b.id, b.title, (s.category = 'done' OR b.state IS 'closed') AS done FROM task_dependencies d JOIN tasks b ON b.id = d.task_id
       JOIN statuses s ON s.id = b.status_id WHERE d.blocked_by_id = ?1 ${linked} ORDER BY b.title`,
      ).bind(...linkedArgs),
      c.env.DB.prepare(
        `SELECT d.id, d.title FROM task_docs td JOIN docs d ON d.id = td.doc_id WHERE td.task_id = ?1
       ${viewerRole === "guest" ? "AND d.space_id IN (SELECT space_id FROM guest_spaces WHERE user_id = ?2)" : ""} ORDER BY d.title`,
      ).bind(...(viewerRole === "guest" ? [t.id, c.get("userId")] : [t.id])),
      c.env.DB.prepare(`${ATTACHMENT_SELECT} WHERE a.task_id = ? ORDER BY a.created_at, a.rowid`).bind(t.id),
    ]);
    const ref = (r: any) => ({ id: r.id, title: r.title, done: !!r.done });
    return c.json({
      task: mapTask(t),
      checklist: (checklist.results as any[]).map((r) => ({ id: r.id, taskId: r.task_id, text: r.text, done: !!r.done, position: r.position })),
      subtasks: (subtasks.results as unknown as TaskRow[]).map(mapTask),
      fieldValues: Object.fromEntries((fieldValues.results as any[]).map((r) => [r.field_id, r.value])),
      blockedBy: (blockedBy.results as any[]).map(ref),
      blocking: (blocking.results as any[]).map(ref),
      docs: (linkedDocs.results as any[]).map((d) => ({ id: d.id, title: d.title })),
      attachments: (files.results as any[]).map(mapAttachment),
    });
  });

  app.patch("/api/tasks/:id", async (c: AppCtx) => {
    const t = await loadTask(c, param(c, "id"));
    await need(c, t.workspace_id, "member");
    const b = await parse(c, patchTaskSchema);
    const stmts: D1PreparedStatement[] = [];
    let listId = t.list_id;
    // "Delayed", "On hold" and "Closed" sit on top of the task's own status, which stays as it was. Any ordinary status ends them.
    const asked = isTaskState(b.statusId) ? b.statusId : null;
    const state = asked ?? (b.statusId ? null : t.state);
    if (asked && asked !== t.state && !b.reason) throw new HTTPException(400, { message: `${STATE_QUESTION[asked]} Write one line.` });
    if (!asked && (b.reason || b.checkOn || b.onClose)) throw new HTTPException(400, { message: "A reason goes with Delayed, On hold or Closed" });
    if (b.checkOn && asked !== "on_hold") throw new HTTPException(400, { message: "Only a task on hold can have a day to check again" });
    if (b.checkOn && b.checkOn !== t.check_on && b.checkOn < localDate(await wsTimezone(c.env, t.workspace_id))) throw new HTTPException(400, { message: "The day to check again cannot be in the past" });
    if (asked) b.statusId = undefined;
    const said = !!asked && !!b.reason; // a new hold or close, or a new reason for the present one
    const checkOn = state !== "on_hold" ? null : b.checkOn !== undefined ? b.checkOn : asked === t.state || !asked ? t.check_on : null;
    let statusId = b.statusId ?? t.status_id;
    let parentId: string | null = t.parent_id;
    let moved: { fromList: string; toList: string } | null = null;

    // Moving to another list: map status by name, else first status; carry subtasks along.
    if (b.listId && b.listId !== t.list_id) {
      const target = await one<any>(c, "SELECT * FROM lists WHERE id = ?", b.listId);
      if (target.workspace_id !== t.workspace_id) throw new HTTPException(400, { message: "Cannot move tasks between workspaces" });
      if (target.archived_at) throw new HTTPException(409, { message: "That list is archived. Restore it before moving tasks into it." });
      listId = target.id;
      const from = await c.env.DB.prepare("SELECT name FROM lists WHERE id = ?").bind(t.list_id).first<{ name: string }>();
      moved = { fromList: from?.name ?? "", toList: target.name };
      // A subtask moved on its own becomes an ordinary task in its new list (subtasks are only shown under their parent).
      parentId = null;
      const mapStatusId = async (oldStatusId: string) => {
        const m = await c.env.DB.prepare(
          "SELECT n.id FROM statuses o JOIN statuses n ON n.list_id = ? AND n.name = o.name WHERE o.id = ?",
        ).bind(listId, oldStatusId).first();
        if (m) return (m as any).id as string;
        const f = await c.env.DB.prepare("SELECT id FROM statuses WHERE list_id = ? ORDER BY position LIMIT 1").bind(listId).first<{ id: string }>();
        return f!.id;
      };
      // A status chosen in the same request must belong to the new list; otherwise keep the status with the same name.
      if (b.statusId) {
        const ok = await c.env.DB.prepare("SELECT id FROM statuses WHERE id = ? AND list_id = ?").bind(b.statusId, listId).first();
        if (!ok) throw new HTTPException(400, { message: "Invalid status for the new list" });
        statusId = b.statusId;
      } else statusId = await mapStatusId(t.status_id);
      const { results: kids } = await c.env.DB.prepare("SELECT id, status_id FROM tasks WHERE parent_id = ?").bind(t.id).all<any>();
      for (const k of kids) {
        stmts.push(c.env.DB.prepare("UPDATE tasks SET list_id = ?, status_id = ? WHERE id = ?").bind(listId, await mapStatusId(k.status_id), k.id));
      }
      const pos = await c.env.DB.prepare("SELECT COALESCE(MAX(position),0)+1000 AS p FROM tasks WHERE list_id = ?").bind(listId).first<{ p: number }>();
      b.position = b.position ?? pos!.p;
      // Custom fields belong to a list, so values do not travel with the task.
      stmts.push(c.env.DB.prepare("DELETE FROM custom_field_values WHERE task_id = ? OR task_id IN (SELECT id FROM tasks WHERE parent_id = ?)").bind(t.id, t.id));
    } else if (b.statusId) {
      const ok = await c.env.DB.prepare("SELECT id FROM statuses WHERE id = ? AND list_id = ?").bind(b.statusId, t.list_id).first();
      if (!ok) throw new HTTPException(400, { message: "Invalid status" });
    }

    if (b.assigneeIds) {
      const ids = [...new Set(b.assigneeIds)];
      await validateAssignees(c, t.workspace_id, ids);
      const before = new Set(t.assignees ? t.assignees.split(",") : []);
      const added = ids.filter((u) => !before.has(u));
      stmts.push(c.env.DB.prepare("DELETE FROM task_assignees WHERE task_id = ?").bind(t.id));
      for (const u of ids) stmts.push(c.env.DB.prepare("INSERT INTO task_assignees (task_id, user_id) VALUES (?,?)").bind(t.id, u));
      stmts.push(...watchStmts(c, t.id, added), ...notifyStmts(c, t.workspace_id, added, "assigned", t.id));
    }

    // "Assigned by" must be someone in this workspace when set. Their role is not checked, so a value stays valid after a role change.
    if (b.assignedById) await validateAssignees(c, t.workspace_id, [b.assignedById]);
    const assignedBy = b.assignedById === undefined ? t.assigned_by : b.assignedById;

    if (b.tagIds) {
      const ids = [...new Set(b.tagIds)];
      await validateTags(c, t.workspace_id, ids);
      stmts.push(c.env.DB.prepare("DELETE FROM task_tags WHERE task_id = ?").bind(t.id));
      for (const g of ids) stmts.push(c.env.DB.prepare("INSERT INTO task_tags (task_id, tag_id) VALUES (?,?)").bind(t.id, g));
    }

    let cat = await c.env.DB.prepare("SELECT category FROM statuses WHERE id = ?").bind(statusId).first<{ category: string }>();
    // A finished task that is put on hold or closed is no longer finished: underneath it goes back to the list's first open status.
    if (state && cat?.category === "done") {
      const open = await c.env.DB.prepare("SELECT id, category FROM statuses WHERE list_id = ? AND category != 'done' ORDER BY position LIMIT 1").bind(listId).first<{ id: string; category: string }>();
      if (!open) throw new HTTPException(400, { message: "This list only has finished statuses. Add an open one first." });
      statusId = open.id; cat = open;
    }
    const completedAt = cat?.category === "done" ? (t.completed_at ?? now()) : null;

    const dueDate = b.dueDate === undefined ? t.due_date : b.dueDate;
    const startDate = b.startDate === undefined ? t.start_date : b.startDate;
    const closing = asked === "closed" && t.state !== "closed";
    const recurrence = closing && b.onClose === "stop" ? null : b.recurrence === undefined ? t.recurrence : b.recurrence;
    if (recurrence && !dueDate) throw new HTTPException(400, { message: "A recurring task needs a due date" });
    // The chosen days only apply to their kind of repeat: weekdays to weekly, a day of the month to monthly.
    let weekdays: string | null = b.repeatWeekdays === undefined ? t.repeat_weekdays : b.repeatWeekdays ? [...new Set(b.repeatWeekdays)].sort().join(",") : null;
    let monthDay: number | null = b.repeatMonthDay === undefined ? t.repeat_monthday : b.repeatMonthDay;
    if (recurrence !== "weekly") weekdays = null;
    if (recurrence !== "monthly") monthDay = null;
    if (b.repeatWeekdays && recurrence !== "weekly") throw new HTTPException(400, { message: "Weekdays can only be chosen for a weekly repeat" });
    if (b.repeatMonthDay && recurrence !== "monthly") throw new HTTPException(400, { message: "A day of the month can only be chosen for a monthly repeat" });
    const until = !recurrence ? null : b.repeatUntil === undefined ? t.repeat_until : b.repeatUntil;
    if (b.repeatUntil && !recurrence) throw new HTTPException(400, { message: "Only a repeating task can have a date to repeat until" });
    if (b.repeatUntil && dueDate && b.repeatUntil < dueDate) throw new HTTPException(400, { message: "\"Repeat until\" cannot be before the due date" });

    stmts.push(
      c.env.DB.prepare(
        `UPDATE tasks SET title = ?, description = ?, status_id = ?, list_id = ?, priority = ?, start_date = ?, due_date = ?,
         position = ?, completed_at = ?, updated_at = ?, estimate_min = ?, recurrence = ?, parent_id = ?, repeat_weekdays = ?, repeat_monthday = ?, repeat_until = ?, repeat_next_id = ?, assigned_by = ?,
         state = ?, state_reason = ?, state_by = ?, state_at = ?, check_on = ? WHERE id = ?`,
      ).bind(
        b.title ?? t.title, b.description ?? t.description, statusId, listId, b.priority ?? t.priority,
        startDate, dueDate, b.position ?? t.position, completedAt, now(),
        b.estimateMin === undefined ? t.estimate_min : b.estimateMin, recurrence, parentId, weekdays, monthDay, until, recurrence ? t.repeat_next_id : null, assignedBy,
        state, !state ? null : said ? b.reason! : t.state_reason, !state ? null : said ? c.get("userId") : t.state_by, !state ? null : said ? now() : t.state_at, checkOn, t.id,
      ),
      logActivity(c, t.workspace_id, "task", t.id, "updated", { ...b, ...(said && { statusId: asked }), ...moved }),
    );

    // Completing or closing a recurring task schedules the next occurrence (only on the not-done -> done transition).
    let spawnedId: string | null = null;
    if ((closing || (cat?.category === "done" && !t.completed_at)) && recurrence && dueDate && !t.parent_id && !t.repeat_next_id) {
      const next = planNext({ id: t.id, due_date: dueDate, start_date: startDate, recurrence, repeat_weekdays: weekdays, repeat_monthday: monthDay, repeat_until: until });
      if (next) {
        spawnedId = next.id;
        stmts.push(...createNextStmts(c.env.DB, [next], c.get("userId"))); // copies the row as the update above leaves it
      }
    }
    if (statusId !== t.status_id && listId === t.list_id && !state) stmts.push(...(await automationStmts(c, t.workspace_id, listId, t.id, "status_changed", statusId)));
    await c.env.DB.batch(stmts);
    const saved = await loadTask(c, t.id);
    // The 10-minute job may have created the next one a moment earlier; then ours was not.
    return c.json({ task: mapTask(saved), spawnedId: spawnedId && saved.repeat_next_id === spawnedId ? spawnedId : null });
  });

  app.delete("/api/tasks/:id", async (c: AppCtx) => {
    const t = await loadTask(c, param(c, "id"));
    await need(c, t.workspace_id, "member");
    // Deleting the next copy of a repeating task: if the one before is still open and not past its day, it carries on
    // repeating (this undoes marking it done by mistake). Otherwise the repeat ends here, or the job would bring it back.
    const keeps = "completed_at IS NULL AND state IS NOT 'closed' AND due_date >= ?2";
    await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE tasks SET repeat_next_id = NULL, recurrence = CASE WHEN ${keeps} THEN recurrence END, repeat_until = CASE WHEN ${keeps} THEN repeat_until END WHERE repeat_next_id = ?1 AND workspace_id = ?3`)
        .bind(t.id, localDate(await wsTimezone(c.env, t.workspace_id)), t.workspace_id),
      c.env.DB.prepare("DELETE FROM tasks WHERE id = ?").bind(t.id),
      logActivity(c, t.workspace_id, "task", t.id, "deleted", { title: t.title }),
    ]);
    return c.json({ ok: true });
  });
  app.get("/api/workspaces/:wid/my-tasks", async (c: AppCtx) => {
    const wid = param(c, "wid");
    const role = await need(c, wid);
    const me = c.get("userId");
    const who = c.req.query("who") || me;
    if (who !== me && RANK[role] < RANK.admin) throw new HTTPException(403, { message: "Only admins and owners can see other people's tasks" });
    if (who !== me && who !== "all" && who !== "unassigned") {
      const m = await c.env.DB.prepare("SELECT 1 AS x FROM memberships WHERE workspace_id = ? AND user_id = ?").bind(wid, who).first();
      if (!m) throw new HTTPException(404, { message: "That person is not in this workspace" });
    }
    // Which tasks: assigned to one person, to anyone, or to no one.
    const scope = who === "all" ? "" : who === "unassigned" ? " AND NOT EXISTS (SELECT 1 FROM task_assignees ua WHERE ua.task_id = t.id)" : " AND EXISTS (SELECT 1 FROM task_assignees ta WHERE ta.task_id = t.id AND ta.user_id = ?1)";
    const guestScope = role === "guest" ? " AND t.list_id IN (SELECT l.id FROM lists l JOIN guest_spaces g ON g.space_id = l.space_id AND g.user_id = ?3)" : "";
    const team = who === "all" || who === "unassigned";
    const stmt = c.env.DB.prepare(
      `${TASK_SELECT}
     JOIN statuses st ON st.id = t.status_id AND st.category != 'done'
     JOIN lists al ON al.id = t.list_id AND al.archived_at IS NULL
     JOIN spaces asp ON asp.id = al.space_id AND asp.archived_at IS NULL
     WHERE t.workspace_id = ?2 AND ${standingSql("al", "asp")} IS NOT 'closed'${scope}${guestScope} ORDER BY (t.due_date IS NULL), t.due_date, t.position LIMIT ${TEAM_TASKS_LIMIT + 1}`,
    );
    const done = c.env.DB.prepare(
      `${TASK_SELECT}
     JOIN statuses st ON st.id = t.status_id AND st.category = 'done'
     JOIN lists al ON al.id = t.list_id AND al.archived_at IS NULL
     JOIN spaces asp ON asp.id = al.space_id AND asp.archived_at IS NULL
     WHERE t.workspace_id = ?2${scope}${guestScope} AND t.completed_at >= datetime('now', '-7 days') ORDER BY t.completed_at DESC LIMIT ${team ? 100 : 20}`,
    );
    const bindArgs = role === "guest" ? [who, wid, me] : [who, wid];
    const [open, finished] = await c.env.DB.batch([stmt.bind(...bindArgs), done.bind(...bindArgs)]);
    const truncated = open.results.length > TEAM_TASKS_LIMIT;
    if (truncated) open.results.length = TEAM_TASKS_LIMIT;
    const tasks = (open.results as unknown as TaskRow[]).map(mapTask);
    const completed = (finished.results as unknown as TaskRow[]).map(mapTask);
    const ids = [...new Set([...tasks, ...completed].map((x) => x.listId))];
    const listNames: Record<string, string> = {};
    if (ids.length) {
      const { results: ls } = await c.env.DB.prepare("SELECT l.id, l.name FROM json_each(?2) j CROSS JOIN lists l ON l.id = j.value WHERE l.workspace_id = ?1").bind(wid, JSON.stringify(ids)).all<{ id: string; name: string }>();
      for (const l of ls) listNames[l.id] = l.name;
    }
    // Every status of those lists, so a board can show the columns and a task can be moved to any status its list has.
    // The ids go in as one JSON value: a query takes at most 100 separate ones, and "everyone" covers more than that.
    const statuses = ids.length
      ? (await c.env.DB.prepare("SELECT s.* FROM json_each(?1) j CROSS JOIN statuses s ON s.list_id = j.value ORDER BY s.position").bind(JSON.stringify(ids)).all()).results.map(mapStatus).concat(ids.flatMap(stateStatuses))
      : [];
    // Status names too, for the Claude connector.
    const statusNames = Object.fromEntries(statuses.map((x) => [x.id, x.name]));
    return c.json({ tasks, completed, listNames, statusNames, statuses, truncated });
  });
}
