// Sending push notifications: assignments and mentions as they happen, and deadline reminders once a day.
// Email is separate and unchanged; these jobs never send email or add anything to the Inbox.
import { buildPushRequest, loadVapid, type PushMessage, type PushSubscriptionRow, type Vapid } from "./push";
import { maySeeSql, standingSql } from "./core";
import type { Env } from "./index";
import { CHECK_AGAIN_PREFIX, DEFAULT_TIMEZONE, localDate, localMinuteOfDay } from "@team-pm/shared";

/** Every time zone some workspace uses, so scheduled jobs can work out each zone's "today". */
export async function workspaceTimezones(env: Env): Promise<string[]> {
  const { results } = await env.DB.prepare("SELECT DISTINCT timezone FROM workspaces").all<{ timezone: string }>();
  return [...new Set(results.map((r) => r.timezone || DEFAULT_TIMEZONE))];
}

/** Notification types that are pushed as they happen. Comments are not (too noisy); reminders come from runPushReminders. */
const PUSHED_TYPES = ["assigned", "mentioned"];
/** Workers on the free plan may make 50 outgoing requests per invocation; keep well under it. */
const MAX_SENDS_PER_RUN = 40;
/** A subscription that keeps failing (not "gone", just failing) is dropped after this many tries in a row. */
const MAX_FAILURES = 10;

export const pushConfigured = (env: Env) => !!env.VAPID_PRIVATE_JWK;
const vapidSubject = (env: Env) => (env.APP_URL?.startsWith("https://") ? env.APP_URL : "mailto:noreply@team-pm.invalid");

let cached: { jwk: string; vapid: Vapid } | undefined;
export async function vapidFor(env: Env) {
  if (!env.VAPID_PRIVATE_JWK) return null;
  if (cached?.jwk !== env.VAPID_PRIVATE_JWK) cached = { jwk: env.VAPID_PRIVATE_JWK, vapid: (await loadVapid(env.VAPID_PRIVATE_JWK, vapidSubject(env)))! };
  return cached.vapid;
}

type Sub = PushSubscriptionRow & { id: string; user_id: string };

/** Deliver one message to every device a person turned push on for. Returns how many requests were made. */
export async function pushToUser(env: Env, userId: string, msg: PushMessage, budget = MAX_SENDS_PER_RUN, urgency: "normal" | "high" = "normal") {
  const vapid = await vapidFor(env);
  if (!vapid) return { sent: 0, failed: 0, requests: 0 };
  const { results } = await env.DB.prepare("SELECT id, user_id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT 10").bind(userId).all<Sub>();
  let sent = 0, failed = 0, requests = 0;
  for (const s of results.slice(0, budget)) {
    requests++;
    if (await deliver(env, vapid, s, msg, urgency)) sent++; else failed++;
  }
  return { sent, failed, requests };
}

async function deliver(env: Env, vapid: Vapid, s: Sub, msg: PushMessage, urgency: "normal" | "high") {
  try {
    const req = await buildPushRequest(vapid, s, msg, 24 * 3600, urgency);
    if (env.PUSH_PROVIDER === "log") {
      // Local development: encrypt as for real, then record instead of sending.
      const bytes = (await req.arrayBuffer()).byteLength;
      await env.DB.prepare("INSERT INTO push_log (id, user_id, title, body, url, bytes) VALUES (?,?,?,?,?,?)").bind(crypto.randomUUID(), s.user_id, msg.title, msg.body, msg.url, bytes).run();
      await env.DB.prepare("UPDATE push_subscriptions SET last_sent_at = datetime('now'), failures = 0 WHERE id = ?").bind(s.id).run();
      return true;
    }
    const res = await fetch(req);
    if (res.ok) {
      await env.DB.prepare("UPDATE push_subscriptions SET last_sent_at = datetime('now'), failures = 0 WHERE id = ?").bind(s.id).run();
      return true;
    }
    // 404/410: the browser unsubscribed or the person cleared site data. The subscription is gone for good.
    if (res.status === 404 || res.status === 410) {
      await env.DB.prepare("DELETE FROM push_subscriptions WHERE id = ?").bind(s.id).run();
    } else {
      console.error("push failed:", res.status, new URL(s.endpoint).hostname, (await res.text()).slice(0, 200));
      await env.DB.prepare("UPDATE push_subscriptions SET failures = failures + 1 WHERE id = ?").bind(s.id).run();
      await env.DB.prepare("DELETE FROM push_subscriptions WHERE id = ? AND failures >= ?").bind(s.id, MAX_FAILURES).run();
    }
    return false;
  } catch (e) {
    console.error("push error:", (e as Error).message);
    await env.DB.prepare("UPDATE push_subscriptions SET failures = failures + 1 WHERE id = ?").bind(s.id).run();
    return false;
  }
}

const taskUrl = (wid: string, listId: string, taskId: string) => `/w/${wid}/l/${listId}?task=${taskId}`;
const shortDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * Push new assignments and mentions. Rows are claimed first (pushed_at is set before sending), so two overlapping runs
 * never push the same thing twice. Anything older than a day is marked handled without being pushed.
 */
export async function sendPendingPushes(env: Env) {
  if (!pushConfigured(env)) return 0;
  const now = new Date().toISOString();
  const { results } = await env.DB.prepare(
    `UPDATE notifications SET pushed_at = ?1
     WHERE id IN (SELECT id FROM notifications WHERE pushed_at IS NULL ORDER BY created_at LIMIT 60)
     RETURNING id, user_id, workspace_id, type, task_id, actor_id, created_at, dedupe_key`,
  ).bind(now).all<any>();
  const again = (n: any) => String(n.dedupe_key ?? "").startsWith(CHECK_AGAIN_PREFIX);
  const fresh = results.filter((n) => (PUSHED_TYPES.includes(n.type) || again(n)) && Date.now() - Date.parse(`${n.created_at.replace(" ", "T")}Z`) < 864e5);
  if (!fresh.length) return 0;
  // Only people with at least one device, and only tasks that still exist in lists that are not archived.
  const ids = fresh.map((n) => n.id);
  const { results: rows } = await env.DB.prepare(
    `SELECT n.id, n.user_id, n.workspace_id, n.type, n.dedupe_key, t.id AS task_id, t.title, t.list_id, t.due_date, t.state_reason, a.name AS actor
     FROM notifications n JOIN tasks t ON t.id = n.task_id JOIN lists l ON l.id = t.list_id AND l.archived_at IS NULL
     LEFT JOIN users a ON a.id = n.actor_id
     WHERE n.id IN (${ids.map(() => "?").join(",")}) AND EXISTS (SELECT 1 FROM push_subscriptions p WHERE p.user_id = n.user_id) AND ${maySeeSql("n.user_id", "t")}`,
  ).bind(...ids).all<any>();
  let requests = 0;
  for (const r of rows) {
    if (requests >= MAX_SENDS_PER_RUN) break;
    const who = r.actor ?? "Someone";
    const msg: PushMessage = again(r)
      ? { title: "Time to check again", body: `"${clip(r.title, 100)}" is on hold${r.state_reason ? `: ${r.state_reason}` : ""}`, url: taskUrl(r.workspace_id, r.list_id, r.task_id), tag: `check-${r.task_id}` }
      : r.type === "assigned"
      ? { title: "Assigned to you", body: `${who} assigned you "${clip(r.title, 120)}"${r.due_date ? ` · due ${shortDate(r.due_date)}` : ""}`, url: taskUrl(r.workspace_id, r.list_id, r.task_id), tag: `task-${r.task_id}` }
      : { title: "You were mentioned", body: `${who} mentioned you on "${clip(r.title, 120)}"`, url: taskUrl(r.workspace_id, r.list_id, r.task_id), tag: `mention-${r.task_id}` };
    requests += (await pushToUser(env, r.user_id, msg, MAX_SENDS_PER_RUN - requests, "high")).requests;
  }
  return requests;
}

/** "09:00" → minutes after local midnight. Reminders go out from this time each day, in each workspace's time zone. */
const reminderMinute = (env: Env) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(env.PUSH_REMINDER_LOCAL ?? "09:00");
  return m ? Math.min(23, +m[1]) * 60 + Math.min(59, +m[2]) : 540;
};

/**
 * Deadline reminders by push: "due tomorrow" and "due today" for open tasks, and "overdue" once, the day after the due
 * date. Each person gets each reminder once (push_reminders_sent). Runs every few minutes but does nothing before the
 * reminder time, and picks up where it stopped if there were more than one run can send.
 */
export async function runPushReminders(env: Env, now = new Date()) {
  if (!pushConfigured(env)) return 0;
  let requests = 0;
  // Each time zone gets its reminders once its own clock passes the reminder time, with its own "today".
  for (const tz of await workspaceTimezones(env)) {
    if (requests >= MAX_SENDS_PER_RUN) break;
    if (localMinuteOfDay(tz, now) < reminderMinute(env)) continue;
    requests += await remindersFor(env, tz, now, MAX_SENDS_PER_RUN - requests);
  }
  return requests;
}

async function remindersFor(env: Env, tz: string, now: Date, budget: number) {
  const today = localDate(tz, now), tomorrow = localDate(tz, now, 1), yesterday = localDate(tz, now, -1);
  const { results } = await env.DB.prepare(
    `SELECT t.id AS task_id, t.title, t.list_id, t.workspace_id, t.due_date, ta.user_id,
       CASE WHEN t.due_date = ?2 THEN 'tomorrow' WHEN t.due_date = ?1 THEN 'today' ELSE 'overdue' END AS kind
     FROM tasks t
     JOIN task_assignees ta ON ta.task_id = t.id
     JOIN statuses s ON s.id = t.status_id AND s.category != 'done'
     JOIN lists l ON l.id = t.list_id AND l.archived_at IS NULL
     JOIN spaces sp ON sp.id = l.space_id AND ${standingSql()} IS NULL
     JOIN users u ON u.id = ta.user_id AND u.placeholder = 0
     WHERE t.due_date IN (?1, ?2, ?3) AND ${maySeeSql("ta.user_id", "t")} AND t.workspace_id IN (SELECT id FROM workspaces WHERE timezone = ?4)
       AND EXISTS (SELECT 1 FROM push_subscriptions p WHERE p.user_id = ta.user_id)
       AND NOT EXISTS (SELECT 1 FROM push_reminders_sent r WHERE r.key = (CASE WHEN t.due_date = ?2 THEN 'tomorrow' WHEN t.due_date = ?1 THEN 'today' ELSE 'overdue' END) || ':' || t.due_date || ':' || t.id || ':' || ta.user_id)
     ORDER BY t.due_date, t.id
     LIMIT 60`,
  ).bind(today, tomorrow, yesterday, tz).all<any>();
  let requests = 0;
  for (const r of results) {
    if (requests >= budget) break;
    const key = `${r.kind}:${r.due_date}:${r.task_id}:${r.user_id}`;
    // Claim the reminder first, so overlapping runs never send it twice.
    const claimed = await env.DB.prepare("INSERT OR IGNORE INTO push_reminders_sent (key) VALUES (?) RETURNING key").bind(key).first();
    if (!claimed) continue;
    const title = r.kind === "tomorrow" ? "Due tomorrow" : r.kind === "today" ? "Due today" : "Overdue";
    const body = r.kind === "overdue" ? `"${clip(r.title, 120)}" was due ${shortDate(r.due_date)}` : `"${clip(r.title, 140)}"`;
    requests += (await pushToUser(env, r.user_id, { title, body, url: taskUrl(r.workspace_id, r.list_id, r.task_id), tag: `due-${r.task_id}` }, budget - requests, r.kind === "tomorrow" ? "normal" : "high")).requests;
  }
  // Old claims are no longer needed once their day has passed.
  await env.DB.prepare("DELETE FROM push_reminders_sent WHERE sent_at < datetime('now', '-7 days')").run();
  return requests;
}
