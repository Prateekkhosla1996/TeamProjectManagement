// The workspace dashboard.
// Split out of index.ts; see index.ts for the order the parts are registered in.
import { HTTPException } from "hono/http-exception";
import { one, param, parse, need, rateLimit, wsTimezone, standingSql, mapState } from "../core";
import type { AppCtx, App, Env } from "../core";
import { AiError, briefsOn, latestBrief } from "../brief";
import { summarize } from "../summary";
import { loadUsage, recordSeen } from "../usage";
import { decisions, projectHealth, teamLoad } from "../dashboardRules";
import type { OpenTask } from "../dashboardRules";
import { isTaskState, stateStatuses, localDate, localDayStartUtc, localWeekStart, periodSummarySchema, utcOffsetMinutes } from "@team-pm/shared";
import type { DashboardData, StatusCategory } from "@team-pm/shared";

/** Everything the dashboard shows. Also what the AI brief is written from (../brief.ts), so both always give the same numbers. */
export async function loadDashboard(env: Env, wid: string, { listId, spaceId }: { listId?: string; spaceId?: string } = {}, nowAt: Date = new Date()): Promise<DashboardData> {
  let scope = "";
  const args: unknown[] = [wid];
  if (listId) { scope = " AND l.id = ?"; args.push(listId); } else if (spaceId) { scope = " AND l.space_id = ?"; args.push(spaceId); }
  const from = `FROM tasks t JOIN statuses s ON s.id = t.status_id JOIN lists l ON l.id = t.list_id JOIN spaces sp ON sp.id = l.space_id
              WHERE t.workspace_id = ? AND l.archived_at IS NULL AND sp.archived_at IS NULL${scope}`;
  // "Today" and "this week" follow the workspace's time zone, not UTC.
  const tz = await wsTimezone(env, wid);
  const today = localDate(tz, nowAt), weekOut = localDate(tz, nowAt, 7), twoWeeksOut = localDate(tz, nowAt, 14), soonTo = localDate(tz, nowAt, 2);
  const db = env.DB;
  const mondayUtc = localDayStartUtc(tz, localWeekStart(tz, nowAt)).toISOString();
  const offset = `${utcOffsetMinutes(tz, nowAt) >= 0 ? "+" : ""}${utcOffsetMinutes(tz, nowAt)} minutes`;
  // The open tasks are read once, lightly; what is late, stuck or too much is worked out from them (dashboardRules.ts).
  // A finished task stays finished, whatever its project does. Work in a closed project is not open.
  const standing = `(CASE WHEN s.category != 'done' THEN ${standingSql()} END)`;
  const by = "(SELECT name FROM users WHERE id = %.state_by) AS state_by_name";
  const [openRows, byList, memberRows, weeks, time, stoppedRows, projectRows] = await db.batch([
    db.prepare(
      `SELECT t.id, t.title, t.list_id, l.name AS list_name, l.space_id, sp.name AS space_name, s.category, t.priority, t.start_date, t.due_date, t.updated_at, ${standing} IS NOT NULL AS held, t.state,
       (SELECT group_concat(user_id) FROM task_assignees WHERE task_id = t.id) AS assignees,
       (SELECT count(*) FROM task_dependencies d JOIN tasks bt ON bt.id = d.blocked_by_id JOIN statuses bs ON bs.id = bt.status_id WHERE d.task_id = t.id AND bs.category != 'done' AND bt.state IS NOT 'closed') AS blocked,
       CASE WHEN t.updated_at < datetime('now', '-13 days') THEN (SELECT MAX(created_at) FROM activity_events e WHERE e.entity_type = 'task' AND e.entity_id = t.id) END AS last_event
     ${from} AND s.category != 'done' AND ${standing} IS NOT 'closed' ORDER BY (t.due_date IS NULL), t.due_date, t.position`,
    ).bind(...args),
    db.prepare(`SELECT t.list_id, l.space_id, s.name, s.category, s.color, s.position, COALESCE(${standing}, t.state) AS standing, count(*) AS n ${from} GROUP BY s.id, standing`).bind(...args),
    db.prepare("SELECT u.id, u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?").bind(wid),
    db.prepare(
      `SELECT date(t.completed_at, ?, 'weekday 0', '-6 days') AS week_start, count(*) AS n,
       SUM(t.completed_at >= datetime('now', '-7 days')) AS done7,
       SUM(t.completed_at >= datetime('now', '-14 days') AND t.completed_at < datetime('now', '-7 days')) AS done_prev7 ${from} AND t.completed_at >= date('now', '-63 days') GROUP BY week_start`,
    ).bind(offset, ...args),
    // Starts from the time entries (CROSS JOIN keeps that order): there are far fewer of them than tasks.
    db.prepare(
      `SELECT te.user_id, u.name, SUM(te.duration_sec) AS sec, SUM(CASE WHEN datetime(te.started_at) >= datetime(?) THEN te.duration_sec ELSE 0 END) AS week_sec
     FROM time_entries te CROSS JOIN tasks t ON t.id = te.task_id JOIN lists l ON l.id = t.list_id JOIN users u ON u.id = te.user_id
     WHERE t.workspace_id = ? AND te.duration_sec IS NOT NULL AND te.started_at >= datetime('now', '-30 days')${scope} GROUP BY te.user_id, u.name ORDER BY sec DESC`,
    ).bind(mondayUtc, ...args),
    db.prepare(
      `SELECT t.id, t.title, t.list_id, l.name AS list_name, sp.name AS space_name, t.state, t.state_reason, t.state_at, t.check_on, ${by.replace("%", "t")},
       SUM(t.state = 'closed') OVER () AS closed_n ${from} AND t.state IS NOT NULL AND (t.state != 'closed' OR t.state_at >= ?)
     ORDER BY t.state DESC, t.state_at DESC LIMIT 40`,
    ).bind(...args, new Date(nowAt.getTime() - 30 * 864e5).toISOString()),
    db.prepare(
      `SELECT 'space' AS kind, x.id, x.name, x.id AS space_id, x.state, x.state_reason, x.state_at, ${by.replace("%", "x")} FROM spaces x WHERE x.workspace_id = ?1 AND x.archived_at IS NULL AND x.state IS NOT NULL
       UNION ALL SELECT 'list', x.id, x.name, x.space_id, x.state, x.state_reason, x.state_at, ${by.replace("%", "x")} FROM lists x JOIN spaces xs ON xs.id = x.space_id AND xs.archived_at IS NULL
       WHERE x.workspace_id = ?1 AND x.archived_at IS NULL AND x.state IS NOT NULL ORDER BY 5 DESC, 7 DESC`,
    ).bind(wid),
  ]);
  const open: OpenTask[] = (openRows.results as any[]).map((r) => ({
    id: r.id, title: r.title, listId: r.list_id, listName: r.list_name, spaceId: r.space_id, spaceName: r.space_name, category: r.state === "delayed" ? "active" : r.category, priority: r.priority, // a delayed task is already explained, so it is not "late to start"
    startDate: r.start_date, dueDate: r.due_date, assigneeIds: r.assignees ? r.assignees.split(",") : [], blocked: r.blocked, held: !!r.held,
    lastActivity: r.last_event && r.last_event > r.updated_at ? r.last_event : r.updated_at,
  }));
  const statusMap = new Map<string, { name: string; category: StatusCategory; color: string; count: number; position: number }>();
  const doneBy = new Map<string, number>();
  for (const row of byList.results as any[]) {
    const built = isTaskState(row.standing) ? stateStatuses("").find((x) => x.id === row.standing) : undefined;
    const r = built ? { ...row, name: built.name, category: built.category, color: built.color, position: built.position } : row;
    const key = `${r.category}:${r.name}`, seen = statusMap.get(key);
    if (!seen) statusMap.set(key, { name: r.name, category: r.category, color: r.color, count: r.n, position: r.position });
    else { seen.count += r.n; seen.position = Math.min(seen.position, r.position); if (r.color < seen.color) seen.color = r.color; }
    const group = spaceId ? r.list_id : r.space_id;
    if (r.category === "done") doneBy.set(group, (doneBy.get(group) ?? 0) + r.n);
  }
  // Projects that are delayed or have stopped, within what is being looked at. A space on hold holds every list in it.
  const projects = (projectRows.results as any[]).filter((p) => (listId ? p.id === listId : spaceId ? p.space_id === spaceId : true));
  const said = new Map<string, { held: boolean; reason: string }>(projects.filter((p) => p.state !== "closed" && p.kind === (spaceId ? "list" : "space")).map((p) => [p.id, { held: p.state === "on_hold", reason: p.state_reason }]));
  const wholeSpace = spaceId && projects.find((p) => p.kind === "space" && p.state === "on_hold");
  if (wholeSpace) for (const t of open) if (!said.get(t.listId)?.held) said.set(t.listId, { held: true, reason: wholeSpace.state_reason });
  const todo = decisions(open, today, weekOut, nowAt);
  const names = new Map((memberRows.results as any[]).map((r) => [r.id as string, r.name as string]));
  const sum = (key: string) => (weeks.results as any[]).reduce((n, w) => n + (w[key] ?? 0), 0);
  const weekMap = new Map((weeks.results as any[]).map((w) => [w.week_start as string, w.n as number]));
  const completedByWeek = Array.from({ length: 8 }, (_, i) => { const ws = localWeekStart(tz, new Date(nowAt.getTime() - (7 - i) * 7 * 864e5)); return { weekStart: ws, count: weekMap.get(ws) ?? 0 }; });
  const timeByUser = (time.results as any[]).map((r) => ({ userId: r.user_id, name: r.name, seconds: r.sec }));
  const load = teamLoad(open, names, today, weekOut, twoWeeksOut);
  return {
    today,
    openTasks: open.length, overdue: todo.counts.overdue, dueThisWeek: open.filter((t) => !t.held && t.dueDate && t.dueDate >= today && t.dueDate <= weekOut).length,
    unassigned: open.filter((t) => !t.assigneeIds.length).length, lateStart: todo.counts.late_start, completedLast7: sum("done7"),
    decisions: todo,
    health: projectHealth(open, doneBy, spaceId ? "list" : "space", today, said),
    stopped: {
      onHold: open.filter((t) => t.held).length,
      delayed: (openRows.results as any[]).filter((r) => r.state === "delayed" && !r.held).length,
      closedLast30: (stoppedRows.results[0] as any)?.closed_n ?? 0,
      projects: projects.map((p) => ({ kind: p.kind, id: p.id, name: p.name, ...mapState(p)! })),
      tasks: (stoppedRows.results as any[]).map((r) => ({ id: r.id, title: r.title, listId: r.list_id, listName: r.list_name, spaceName: r.space_name, checkOn: r.check_on, ...mapState(r)! })),
    },
    load,
    byStatus: [...statusMap.values()].sort((a, b) => a.position - b.position).map(({ position: _p, ...x }) => x),
    byAssignee: load.map((r) => ({ userId: r.userId, name: r.name, open: r.open })).sort((a, b) => b.open - a.open || a.name.localeCompare(b.name)),
    completedByWeek,
    timeByUser,
    timeLast30Sec: timeByUser.reduce((n, r) => n + r.seconds, 0),
    completedPrev7: sum("done_prev7"),
    timeThisWeekSec: (time.results as any[]).reduce((n, r) => n + r.week_sec, 0),
    timeThisWeekByUser: (time.results as any[]).filter((r) => r.week_sec > 0).map((r) => ({ userId: r.user_id, seconds: r.week_sec })),
    dueSoon: open.filter((t) => !t.held && t.dueDate && t.dueDate <= soonTo).slice(0, 8).map((t) => ({ id: t.id, title: t.title, listId: t.listId, listName: t.listName, spaceName: t.spaceName, dueDate: t.dueDate! })),
  };
}

export function registerDashboard(app: App) {
  // ---------- dashboard ----------
  app.get("/api/workspaces/:wid/dashboard", async (c: AppCtx) => {
    const wid = param(c, "wid");
    await need(c, wid, "member");
    return c.json(await loadDashboard(c.env, wid, { listId: c.req.query("listId"), spaceId: c.req.query("spaceId") }));
  });

  // The browser says "someone is using the app" when it is opened or used, at most every 15 minutes.
  app.post("/api/workspaces/:wid/seen", async (c: AppCtx) => {
    const wid = param(c, "wid");
    await need(c, wid);
    await recordSeen(c.env, wid, c.get("userId"), await wsTimezone(c.env, wid));
    return c.json({ ok: true });
  });

  // Who uses the app, and what they do in it. Only the owner sees this.
  app.get("/api/workspaces/:wid/usage", async (c: AppCtx) => {
    const wid = param(c, "wid");
    await need(c, wid, "owner");
    return c.json(await loadUsage(c.env, wid, await wsTimezone(c.env, wid)));
  });

  // The AI-written brief (whole workspace only). Reading it never calls the AI.
  app.get("/api/workspaces/:wid/brief", async (c: AppCtx) => {
    const wid = param(c, "wid");
    await need(c, wid, "member");
    return c.json(await latestBrief(c.env, wid, localDate(await wsTimezone(c.env, wid))));
  });

  // "Summarize": what happened between two dates, for the workspace, a space or a list. Changes nothing; the answer is kept for a while.
  app.post("/api/workspaces/:wid/summary", async (c: AppCtx) => {
    const wid = param(c, "wid");
    await need(c, wid, "member");
    const b = await parse(c, periodSummarySchema);
    if (!briefsOn(c.env)) throw new HTTPException(400, { message: "AI summaries are not set up yet" });
    const tz = await wsTimezone(c.env, wid), today = localDate(tz);
    if (b.from > today) throw new HTTPException(400, { message: "Choose a period that has already started" });
    if (b.listId) await one(c, "SELECT id FROM lists WHERE id = ? AND workspace_id = ?", b.listId, wid);
    else if (b.spaceId) await one(c, "SELECT id FROM spaces WHERE id = ? AND workspace_id = ?", b.spaceId, wid);
    const scope = b.listId ? { kind: "list" as const, id: b.listId } : b.spaceId ? { kind: "space" as const, id: b.spaceId } : { kind: "" as const, id: "" };
    // Groq's free plan allows about 200,000 tokens a day for everyone together, some 55 summaries; a few are left for the morning briefs.
    const allow = async (key: string, max: number, seconds: number, message: string) => {
      try { await rateLimit(c, key, max, seconds); } catch (e) { throw e instanceof HTTPException && e.status === 429 ? new HTTPException(429, { message }) : e; }
    };
    const beforeAsking = async () => {
      await allow(`summary:user:${c.get("userId")}`, 10, 3600, "You have asked for 10 new summaries in the last hour. Please try again later.");
      await allow("summary:all", 45, 86400, "Today's free AI summaries are used up. Please try again tomorrow.");
    };
    try {
      return c.json(await summarize(c.env, wid, scope, b.from, b.to < today ? b.to : today, tz, beforeAsking));
    } catch (e) {
      if (e instanceof HTTPException) throw e;
      console.error("summary failed:", (e as Error).message);
      const busy = e instanceof AiError && e.status === 429;
      // Groq did nothing, so it does not count towards anyone's limit.
      if (busy) await c.env.DB.prepare("UPDATE rate_limits SET count = count - 1 WHERE key IN (?, 'summary:all') AND count > 0").bind(`summary:user:${c.get("userId")}`).run();
      throw new HTTPException(busy ? 429 : 502, { message: busy ? "The AI is busy. Please try again in a minute." : "The AI could not write this summary. Please try again." });
    }
  });
}
