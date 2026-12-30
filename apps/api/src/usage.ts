// Who uses the app and what they do in it, for the owner's Usage page.
import { DEFAULT_TIMEZONE, localDate, localDayStartUtc, utcOffsetMinutes } from "@team-pm/shared";
import type { Role, UsageData, UsageEvent, UsageKind } from "@team-pm/shared";
import type { Env } from "./core";

/** A gap this long between two signs of use starts a new visit. */
const VISIT_GAP_MIN = 30;
const WINDOW_DAYS = 30;
/** Days are kept a little over a year, then deleted by the daily job. */
export const KEEP_DAYS = 400;
const FEED_EVENTS = 400, FEED_ITEMS = 30;

/** Someone has the app open in front of them. The browser says so at most every 15 minutes (web: useSeen). */
export async function recordSeen(env: Env, wid: string, userId: string, tz: string, at = new Date()) {
  const now = at.toISOString();
  await env.DB.prepare(
    `INSERT INTO user_days (workspace_id, day, user_id, first_at, last_at, visits) VALUES (?1, ?2, ?3, ?4, ?4, 1)
     ON CONFLICT(workspace_id, day, user_id) DO UPDATE SET first_at = COALESCE(first_at, ?4),
       visits = visits + (last_at IS NULL OR last_at < ?5), last_at = ?4`,
  ).bind(wid, localDate(tz, at), userId, now, new Date(at.getTime() - VISIT_GAP_MIN * 60_000).toISOString()).run();
}

/** A finished sign-in (password, code, new account or reset link), counted in each workspace the person belongs to. */
export async function recordSignIn(env: Env, userId: string, at = new Date()) {
  const { results } = await env.DB.prepare("SELECT w.id, w.timezone FROM memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = ?")
    .bind(userId).all<{ id: string; timezone: string | null }>();
  if (!results.length) return;
  await env.DB.batch(results.map((w) => env.DB.prepare(
    "INSERT INTO user_days (workspace_id, day, user_id, sign_ins) VALUES (?,?,?,1) ON CONFLICT(workspace_id, day, user_id) DO UPDATE SET sign_ins = sign_ins + 1",
  ).bind(w.id, localDate(w.timezone || DEFAULT_TIMEZONE, at), userId)));
}

export const forgetOldDays = (env: Env, at = new Date()) =>
  env.DB.prepare("DELETE FROM user_days WHERE day < ?").bind(new Date(at.getTime() - KEEP_DAYS * 864e5).toISOString().slice(0, 10)).run();

/** What the app did by itself: the next copy of a repeating task, and automations. It is logged under a person's name but is not use. */
const BY_A_PERSON = `a.action != 'automation_ran' AND NOT (a.entity_type = 'task' AND a.action = 'created' AND a.detail LIKE '{"recurredFrom"%')`;
const KIND = `CASE
  WHEN a.entity_type = 'task' THEN CASE a.action
    WHEN 'created' THEN 'created' WHEN 'commented' THEN 'commented' WHEN 'deleted' THEN 'deleted'
    WHEN 'attachment_added' THEN 'files' WHEN 'attachment_removed' THEN 'files'
    ELSE CASE WHEN EXISTS (SELECT 1 FROM statuses s WHERE s.id = json_extract(a.detail, '$.statusId') AND s.category = 'done') THEN 'finished' ELSE 'updated' END END
  WHEN a.entity_type IN ('list', 'space') THEN 'projects'
  ELSE 'settings' END`;

interface Member { user_id: string; name: string; role: Role }
interface DayRow { user_id: string; day: string; first_at: string | null; last_at: string | null; visits: number; sign_ins: number }
interface ChangeRow { actor_id: string; day: string; kind: UsageKind; n: number; last_at: string }
export interface FeedRow { actor_id: string; actor: string; entity_type: string; entity_id: string; action: string; kind: UsageKind; name: string | null; task_list: string | null; created_at: string }

const iso = (t: string) => (t.includes("T") ? t : `${t.replace(" ", "T")}Z`);
const later = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const isWorkday = (day: string) => { const d = new Date(`${day}T00:00:00Z`).getUTCDay(); return d > 0 && d < 6; };

/** All the numbers, from one row per person and day. "Active" is having opened the app or changed something that day. */
export function usageNumbers(members: Member[], opened: DayRow[], changes: ChangeRow[], trackedSince: string | null, today: string): Omit<UsageData, "recent"> {
  const team = new Map(members.map((m) => [m.user_id, m]));
  const days = Array.from({ length: WINDOW_DAYS }, (_, i) => addDays(today, i - WINDOW_DAYS + 1));
  const active = new Map(days.map((d) => [d, new Set<string>()])), opens = new Map(days.map((d) => [d, 0])), signIns = new Map(days.map((d) => [d, new Set<string>()]));
  const people = new Map(members.map((m) => [m.user_id, { lastActive: null as string | null, days: new Set<string>(), visits7: 0, changes7: 0, changes30: 0 }]));
  const from7 = addDays(today, -6);
  for (const r of opened) {
    const p = people.get(r.user_id);
    if (!p || !active.has(r.day)) continue;
    if (r.sign_ins) signIns.get(r.day)!.add(r.user_id);
    if (r.sign_ins || r.visits) { active.get(r.day)!.add(r.user_id); p.days.add(r.day); opens.set(r.day, opens.get(r.day)! + 1); }
    p.lastActive = later(p.lastActive, r.last_at);
    if (r.day >= from7) p.visits7 += r.visits;
  }
  const doing = new Map<UsageKind, { count: number; people: Set<string> }>();
  for (const r of changes) {
    const p = people.get(r.actor_id);
    if (!p || !active.has(r.day)) continue;
    active.get(r.day)!.add(r.actor_id); p.days.add(r.day);
    p.changes30 += r.n;
    p.lastActive = later(p.lastActive, iso(r.last_at));
    if (r.day < from7) continue;
    p.changes7 += r.n;
    const k = doing.get(r.kind) ?? { count: 0, people: new Set<string>() };
    k.count += r.n; k.people.add(r.actor_id); doing.set(r.kind, k);
  }
  const during = (from: string, to: string) => new Set(days.filter((d) => d >= from && d <= to).flatMap((d) => [...active.get(d)!])).size;
  const workdays = days.filter((d) => d < today && isWorkday(d)).slice(-10);
  return {
    today, trackedSince, team: team.size,
    activeToday: active.get(today)!.size, active7: during(from7, today), activePrev7: during(addDays(today, -13), addDays(today, -7)), active30: during(days[0], today),
    signedInToday: signIns.get(today)!.size,
    typicalWorkday: Math.round((workdays.reduce((n, d) => n + active.get(d)!.size, 0) / Math.max(1, workdays.length)) * 10) / 10,
    days: days.map((d) => ({ date: d, active: active.get(d)!.size, opened: trackedSince && d >= trackedSince ? opens.get(d)! : null, signedIn: trackedSince && d >= trackedSince ? signIns.get(d)!.size : null })),
    people: members.map((m) => {
      const p = people.get(m.user_id)!;
      return { userId: m.user_id, name: m.name, role: m.role, lastActive: p.lastActive, daysActive: p.days.size, visits7: p.visits7, changes7: p.changes7, changes30: p.changes30 };
    }).sort((a, b) => (b.lastActive ?? "").localeCompare(a.lastActive ?? "") || a.name.localeCompare(b.name)),
    doing: [...doing].map(([kind, v]) => ({ kind, count: v.count, people: v.people.size })).sort((a, b) => b.people - a.people || b.count - a.count),
  };
}

const TASK_VERB: Record<string, string> = {
  created: "created", finished: "finished", updated: "updated", deleted: "deleted", commented: "commented on",
  attachment_added: "added a file to", attachment_removed: "removed a file from", dependency_added: "linked a blocker to",
};
const PROJECT_VERB: Record<string, string> = {
  archived: "archived", restored: "restored", renamed: "renamed", moved: "moved", deleted: "deleted", imported: "imported tasks into", created_from_template: "used a template for",
  resumed: "resumed", delayed: "marked as delayed", on_hold: "put on hold", closed: "closed",
};
const OTHER: Record<string, string> = {
  "workspace.exported": "exported the tasks", "workspace.backed_up": "downloaded a backup", "workspace.archive_emptied": "emptied the archive", "member.reset_link_created": "made a password reset link",
};
const GROUP: Record<string, string> = { workspace: "changed the workspace settings", member: "changed who is in the workspace", invite: "worked on invites", department: "changed the departments" };

/** The latest activity in words, newest first. A run of the same thing by the same person becomes one line. The logged details themselves never leave the server. */
export function usageFeed(rows: FeedRow[]): UsageEvent[] {
  const out: (UsageEvent & { key: string; ids: Set<string>; oldest: number; noun: string; verb: string })[] = [];
  for (const r of rows) {
    const what = r.entity_type === "task" || r.entity_type === "list" || r.entity_type === "space" ? r.entity_type : null;
    const verb = r.entity_type === "task" ? TASK_VERB[r.kind === "finished" ? "finished" : r.action] ?? "updated"
      : what ? PROJECT_VERB[r.action] ?? "changed"
      : OTHER[`${r.entity_type}.${r.action}`] ?? GROUP[r.entity_type] ?? "made a change";
    const at = iso(r.created_at), t = Date.parse(at), key = `${r.actor_id}|${what}|${verb}`;
    // Look back over the few most recent lines, so two people working at the same time still get one line each.
    const run = out.slice(-6).find((x) => x.key === key && x.oldest - t <= VISIT_GAP_MIN * 60_000);
    if (run) { run.ids.add(r.entity_id); run.oldest = t; continue; }
    out.push({
      key, ids: new Set([r.entity_id]), oldest: t, noun: what ?? "", verb, userId: r.actor_id, name: r.actor, kind: r.kind, at, text: "",
      target: what ? r.name ?? `a ${what}` : null, taskId: r.task_list ? r.entity_id : null, listId: r.task_list ?? null,
    });
  }
  return out.slice(0, FEED_ITEMS).map(({ key: _k, ids, oldest: _o, noun, verb, ...e }) =>
    noun && ids.size > 1 ? { ...e, text: `${verb} ${ids.size} ${noun}s`, target: null, taskId: null, listId: null } : { ...e, text: verb });
}

export async function loadUsage(env: Env, wid: string, tz: string, at = new Date()): Promise<UsageData> {
  const today = localDate(tz, at), first = addDays(today, 1 - WINDOW_DAYS);
  const since = localDayStartUtc(tz, first).toISOString().slice(0, 19).replace("T", " "); // the format activity times are stored in
  const min = utcOffsetMinutes(tz, at), offset = `${min >= 0 ? "+" : ""}${min} minutes`;
  const db = env.DB;
  const [members, opened, changes, start, feed] = await db.batch([
    // People added by name only cannot sign in, so they are not part of the team here.
    db.prepare("SELECT m.user_id, u.name, m.role FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND u.placeholder = 0").bind(wid),
    db.prepare("SELECT user_id, day, first_at, last_at, visits, sign_ins FROM user_days WHERE workspace_id = ? AND day >= ?").bind(wid, first),
    db.prepare(
      `SELECT a.actor_id, date(a.created_at, ?3) AS day, ${KIND} AS kind, count(*) AS n, max(a.created_at) AS last_at FROM activity_events a
       WHERE a.workspace_id = ?1 AND a.created_at >= ?2 AND ${BY_A_PERSON} GROUP BY 1, 2, 3`,
    ).bind(wid, since, offset),
    db.prepare("SELECT min(day) AS day FROM user_days WHERE workspace_id = ?").bind(wid),
    db.prepare(
      `SELECT a.actor_id, u.name AS actor, a.entity_type, a.entity_id, a.action, ${KIND} AS kind, t.list_id AS task_list, a.created_at,
         CASE a.entity_type WHEN 'task' THEN COALESCE(t.title, json_extract(a.detail, '$.title'))
           WHEN 'list' THEN COALESCE((SELECT name FROM lists WHERE id = a.entity_id), json_extract(a.detail, '$.name'))
           WHEN 'space' THEN COALESCE((SELECT name FROM spaces WHERE id = a.entity_id), json_extract(a.detail, '$.name')) END AS name
       FROM (SELECT * FROM activity_events a WHERE a.workspace_id = ?1 AND a.created_at >= ?2 AND ${BY_A_PERSON} ORDER BY a.created_at DESC LIMIT ${FEED_EVENTS}) a
       JOIN users u ON u.id = a.actor_id LEFT JOIN tasks t ON a.entity_type = 'task' AND t.id = a.entity_id ORDER BY a.created_at DESC`,
    ).bind(wid, since),
  ]);
  return {
    ...usageNumbers(members.results as unknown as Member[], opened.results as unknown as DayRow[], changes.results as unknown as ChangeRow[], (start.results[0] as { day: string | null })?.day ?? null, today),
    recent: usageFeed(feed.results as unknown as FeedRow[]),
  };
}
