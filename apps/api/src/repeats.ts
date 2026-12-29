// Repeating tasks: creating the next one, either when a task is marked done (routes/tasks.ts) or, from the 10-minute
// job here, once its day has passed.
import { localDate, nextRepeat } from "@team-pm/shared";
import type { Env, TaskRow } from "./core";
import { daysBetween, shiftDate, standingSql, uid } from "./core";
import { workspaceTimezones } from "./pushJobs";

export interface NextTask { from: string; id: string; due: string; start: string | null }
/** Tasks handled per time zone and run; any others wait for the next run. */
const MAX_PER_RUN = 100;

type RepeatRow = Pick<TaskRow, "id" | "recurrence" | "repeat_weekdays" | "repeat_monthday" | "repeat_until"> & { due_date: string; start_date: string | null };

/** The task to create after this one, or null when the repeat has ended. `notBefore` skips dates that were missed. */
export function planNext(t: RepeatRow, notBefore?: string): NextTask | null {
  const due = nextRepeat({
    dueDate: t.due_date, recurrence: t.recurrence, repeatUntil: t.repeat_until, repeatMonthDay: t.repeat_monthday,
    repeatWeekdays: t.repeat_weekdays ? t.repeat_weekdays.split(",").map(Number) : null,
  }, notBefore);
  // The start date keeps the same distance from the due date.
  return due ? { from: t.id, id: uid(), due, start: t.start_date ? shiftDate(t.start_date, daysBetween(t.due_date, due)) : null } : null;
}

/**
 * Statements that create the next tasks, copying the current rows. Run them in one batch: the first claims each task,
 * and the rest do nothing for a task that something else claimed first, so no task is ever followed by two.
 */
export function createNextStmts(db: D1Database, items: NextTask[], actorId: string | null) {
  const json = JSON.stringify(items);
  const j = (k: string) => `json_extract(j.value, '$.${k}')`;
  // Only tasks this batch really created.
  const made = `json_each(?1) j JOIN tasks n ON n.id = ${j("id")}`;
  return [
    db.prepare(
      `UPDATE tasks SET repeat_next_id = (SELECT ${j("id")} FROM json_each(?1) j WHERE ${j("from")} = tasks.id)
       WHERE id IN (SELECT ${j("from")} FROM json_each(?1) j) AND repeat_next_id IS NULL AND recurrence IS NOT NULL`,
    ).bind(json),
    db.prepare(
      `INSERT INTO tasks (id, workspace_id, list_id, title, description, status_id, priority, start_date, due_date, position, created_by, estimate_min,
         recurrence, repeat_weekdays, repeat_monthday, repeat_until, assigned_by)
       SELECT ${j("id")}, t.workspace_id, t.list_id, t.title, t.description, (SELECT id FROM statuses WHERE list_id = t.list_id ORDER BY position LIMIT 1), t.priority,
         ${j("start")}, ${j("due")}, (SELECT COALESCE(MAX(position), 0) + 1000 FROM tasks WHERE list_id = t.list_id) + j.key, COALESCE(?2, t.created_by), t.estimate_min,
         t.recurrence, t.repeat_weekdays, t.repeat_monthday, t.repeat_until, t.assigned_by
       FROM json_each(?1) j JOIN tasks t ON t.id = ${j("from")} AND t.repeat_next_id = ${j("id")}`,
    ).bind(json, actorId),
    db.prepare(`INSERT INTO task_assignees (task_id, user_id) SELECT n.id, a.user_id FROM ${made} JOIN task_assignees a ON a.task_id = ${j("from")}`).bind(json),
    db.prepare(`INSERT INTO task_watchers (task_id, user_id) SELECT n.id, a.user_id FROM ${made} JOIN task_watchers a ON a.task_id = ${j("from")}`).bind(json),
    db.prepare(`INSERT INTO task_tags (task_id, tag_id) SELECT n.id, a.tag_id FROM ${made} JOIN task_tags a ON a.task_id = ${j("from")}`).bind(json),
    db.prepare(`INSERT INTO custom_field_values (task_id, field_id, value) SELECT n.id, a.field_id, a.value FROM ${made} JOIN custom_field_values a ON a.task_id = ${j("from")}`).bind(json),
    db.prepare(
      `INSERT INTO activity_events (id, workspace_id, actor_id, entity_type, entity_id, action, detail)
       SELECT lower(hex(randomblob(16))), n.workspace_id, n.created_by, 'task', n.id, 'created',
         CASE WHEN ?2 IS NULL THEN json_object('recurredFrom', ${j("from")}, 'onSchedule', 1) ELSE json_object('recurredFrom', ${j("from")}) END
       FROM ${made}`,
    ).bind(json, actorId),
  ];
}

/**
 * For every open repeating task whose day has passed (in its workspace's time zone), creates the next one. Dates that
 * were missed are skipped: the new task is due today or later. Returns how many were created.
 */
export async function runRepeats(env: Env, now: Date = new Date()): Promise<number> {
  let made = 0;
  for (const tz of await workspaceTimezones(env)) {
    const today = localDate(tz, now);
    const { results } = await env.DB.prepare(
      `SELECT t.id, t.due_date, t.start_date, t.recurrence, t.repeat_weekdays, t.repeat_monthday, t.repeat_until
       FROM tasks t JOIN workspaces w ON w.id = t.workspace_id AND w.timezone = ?2
       JOIN lists l ON l.id = t.list_id AND l.archived_at IS NULL
       JOIN spaces sp ON sp.id = l.space_id AND ${standingSql()} IS NULL
       JOIN statuses s ON s.id = t.status_id AND s.category != 'done'
       WHERE t.recurrence IS NOT NULL AND t.repeat_next_id IS NULL AND t.completed_at IS NULL AND t.parent_id IS NULL
         AND t.due_date < ?1 AND (t.repeat_until IS NULL OR t.repeat_until >= ?1)
       ORDER BY t.due_date DESC LIMIT ${MAX_PER_RUN}`,
    ).bind(today, tz).all<RepeatRow>();
    const items = results.map((t) => planNext(t, today)).filter((x): x is NextTask => !!x);
    if (!items.length) continue;
    await env.DB.batch(createNextStmts(env.DB, items, null));
    made += items.length;
  }
  return made;
}
