// The workspace dashboard.
// Split out of index.ts; see index.ts for the order the parts are registered in.
import { param, need, wsTimezone } from "../core";
import type { AppCtx, App } from "../core";
import { localDate, localDayStartUtc, localWeekStart, utcOffsetMinutes } from "@team-pm/shared";

export function registerDashboard(app: App) {

  // ---------- dashboard ----------
  app.get("/api/workspaces/:wid/dashboard", async (c: AppCtx) => {
    const wid = param(c, "wid");
    await need(c, wid, "member");
    const listId = c.req.query("listId"), spaceId = c.req.query("spaceId");
    let scope = "";
    const args: unknown[] = [wid];
    if (listId) { scope = " AND l.id = ?"; args.push(listId); } else if (spaceId) { scope = " AND l.space_id = ?"; args.push(spaceId); }
    const from = `FROM tasks t JOIN statuses s ON s.id = t.status_id JOIN lists l ON l.id = t.list_id
                WHERE t.workspace_id = ? AND t.parent_id IS NULL AND l.archived_at IS NULL${scope}`;
    // "Today" and "this week" follow the workspace's time zone, not UTC.
    const tz = await wsTimezone(c.env, wid);
    const nowAt = new Date();
    const today = localDate(tz, nowAt), weekOut = localDate(tz, nowAt, 7), soonTo = localDate(tz, nowAt, 2);
    const db = c.env.DB;
    const mondayUtc = localDayStartUtc(tz, localWeekStart(tz, nowAt)).toISOString();
    const offset = `${utcOffsetMinutes(tz, nowAt) >= 0 ? "+" : ""}${utcOffsetMinutes(tz, nowAt)} minutes`;
    const [counts, byStatus, byAssignee, weeks, time, weekTime, soon] = await db.batch([
      db.prepare(
        `SELECT
         SUM(CASE WHEN s.category != 'done' THEN 1 ELSE 0 END) AS open,
         SUM(CASE WHEN s.category != 'done' AND t.due_date < ? THEN 1 ELSE 0 END) AS overdue,
         SUM(CASE WHEN s.category != 'done' AND t.due_date >= ? AND t.due_date <= ? THEN 1 ELSE 0 END) AS week,
         SUM(CASE WHEN s.category != 'done' AND NOT EXISTS (SELECT 1 FROM task_assignees a WHERE a.task_id = t.id) THEN 1 ELSE 0 END) AS unassigned,
         SUM(CASE WHEN t.completed_at >= datetime('now', '-7 days') THEN 1 ELSE 0 END) AS done7,
         SUM(CASE WHEN t.completed_at >= datetime('now', '-14 days') AND t.completed_at < datetime('now', '-7 days') THEN 1 ELSE 0 END) AS donePrev7
       ${from}`,
      ).bind(today, today, weekOut, ...args),
      db.prepare(`SELECT s.name, s.category, MIN(s.color) AS color, count(*) AS n ${from} GROUP BY s.name, s.category ORDER BY MIN(s.position)`).bind(...args),
      db.prepare(
        `SELECT a.user_id, u.name, SUM(CASE WHEN s.category != 'done' THEN 1 ELSE 0 END) AS open, SUM(CASE WHEN s.category = 'done' THEN 1 ELSE 0 END) AS done
       ${from.replace("WHERE", "JOIN task_assignees a ON a.task_id = t.id JOIN users u ON u.id = a.user_id WHERE")} GROUP BY a.user_id, u.name ORDER BY open DESC, u.name`,
      ).bind(...args),
      db.prepare(
        `SELECT date(t.completed_at, ?, 'weekday 0', '-6 days') AS week_start, count(*) AS n ${from} AND t.completed_at >= date('now', '-63 days') GROUP BY week_start`,
      ).bind(offset, ...args),
      db.prepare(
        `SELECT te.user_id, u.name, SUM(te.duration_sec) AS sec FROM time_entries te JOIN tasks t ON t.id = te.task_id JOIN lists l ON l.id = t.list_id JOIN users u ON u.id = te.user_id
       WHERE t.workspace_id = ? AND te.duration_sec IS NOT NULL AND te.started_at >= datetime('now', '-30 days')${scope} GROUP BY te.user_id, u.name ORDER BY sec DESC`,
      ).bind(...args),
      db.prepare(
        `SELECT te.user_id, SUM(te.duration_sec) AS sec FROM time_entries te JOIN tasks t ON t.id = te.task_id JOIN lists l ON l.id = t.list_id
       WHERE t.workspace_id = ? AND te.duration_sec IS NOT NULL AND datetime(te.started_at) >= datetime(?)${scope} GROUP BY te.user_id`,
      ).bind(wid, mondayUtc, ...args.slice(1)),
      db.prepare(
        `SELECT t.id, t.title, t.list_id, t.due_date, l.name AS list_name, sp.name AS space_name
       ${from.replace("WHERE", "JOIN spaces sp ON sp.id = l.space_id WHERE")} AND s.category != 'done' AND t.due_date IS NOT NULL AND t.due_date <= ? ORDER BY t.due_date, t.position LIMIT 8`,
      ).bind(...args, soonTo),
    ]);
    const k = (counts.results[0] ?? {}) as any;
    const unassignedOpen = k.unassigned ?? 0;
    const weekMap = new Map((weeks.results as any[]).map((w) => [w.week_start as string, w.n as number]));
    const completedByWeek = Array.from({ length: 8 }, (_, i) => { const ws = localWeekStart(tz, new Date(nowAt.getTime() - (7 - i) * 7 * 864e5)); return { weekStart: ws, count: weekMap.get(ws) ?? 0 }; });
    const timeByUser = (time.results as any[]).map((r) => ({ userId: r.user_id, name: r.name, seconds: r.sec }));
    return c.json({
      openTasks: k.open ?? 0, overdue: k.overdue ?? 0, dueThisWeek: k.week ?? 0, unassigned: unassignedOpen, completedLast7: k.done7 ?? 0,
      byStatus: (byStatus.results as any[]).map((r) => ({ name: r.name, category: r.category, color: r.color, count: r.n })),
      byAssignee: (byAssignee.results as any[]).map((r) => ({ userId: r.user_id, name: r.name, open: r.open, done: r.done })),
      completedByWeek,
      timeByUser,
      timeLast30Sec: timeByUser.reduce((n, r) => n + r.seconds, 0),
      completedPrev7: k.donePrev7 ?? 0,
      timeThisWeekSec: (weekTime.results as any[]).reduce((n, r) => n + (r.sec ?? 0), 0),
      timeThisWeekByUser: (weekTime.results as any[]).map((r) => ({ userId: r.user_id, seconds: r.sec ?? 0 })),
      dueSoon: (soon.results as any[]).map((r) => ({ id: r.id, title: r.title, listId: r.list_id, listName: r.list_name, spaceName: r.space_name, dueDate: r.due_date })),
    });
  });
}
