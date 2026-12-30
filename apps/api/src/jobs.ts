// Scheduled work: reminders into the Inbox, emailing notifications, and the once-a-day job's schedule.
// Split out of index.ts; see index.ts for the order the parts are registered in.
import { maySeeSql, standingSql } from "./core";
import type { Env } from "./core";
import { workspaceTimezones } from "./pushJobs";
import { CHECK_AGAIN_PREFIX, localDate, localMinuteOfDay, MAX_INSTANT_EMAILS_PER_DAY } from "@team-pm/shared";
import { emailConfigured, buildEmail, sendEmail } from "./email";
import type { EmailItem } from "./email";

/** "09:00" → minutes after local midnight: when each time zone's digest and Inbox reminders go out. */
export const dailyMinute = (env: Env) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(env.DIGEST_LOCAL ?? "09:00");
  return m ? Math.min(23, +m[1]) * 60 + Math.min(59, +m[2]) : 540;
};

/** A person's time zone for the digest: that of the first workspace they joined. */
const HOME_TZ = "COALESCE((SELECT w.timezone FROM memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = users.id ORDER BY m.rowid LIMIT 1), 'Asia/Kolkata')";

/**
 * The daily work that follows local time, run by the 10-minute job. For every time zone whose clock has passed 9:00:
 * due-soon and overdue reminders into the Inbox (never duplicated), emailed to instant-mode people, then the daily
 * digest for digest-mode people whose day it is and who have not had today's yet. Returns the number of digests sent.
 */
export async function runLocalDaily(env: Env, now: Date = new Date()): Promise<number> {
  let digests = 0;
  for (const tz of await workspaceTimezones(env)) {
    if (localMinuteOfDay(tz, now) < dailyMinute(env)) continue;
    await runRemindersFor(env, tz, now);
    digests += await sendDigests(env, tz, localDate(tz, now));
  }
  await sendPendingEmails(env, "instant");
  return digests;
}

/** One digest per person per local day: claim the day first, so overlapping runs never send two. */
async function sendDigests(env: Env, tz: string, today: string): Promise<number> {
  if (!emailConfigured(env)) return 0;
  const { results } = await env.DB.prepare(
    `UPDATE users SET digest_sent_on = ?1
     WHERE email_mode = 'digest' AND placeholder = 0 AND (digest_sent_on IS NULL OR digest_sent_on < ?1) AND ${HOME_TZ} = ?2
     RETURNING id`,
  ).bind(today, tz).all<{ id: string }>();
  let sent = 0;
  for (let i = 0; i < results.length; i += 90) sent += await sendPendingEmails(env, "digest", undefined, results.slice(i, i + 90).map((r) => r.id));
  return sent;
}

/** Due-soon and overdue reminders into the Inbox for every time zone, de-duplicated per task and person. */
export async function runReminders(env: Env, at: Date = new Date()) {
  for (const tz of await workspaceTimezones(env)) await runRemindersFor(env, tz, at);
}
export async function runRemindersFor(env: Env, tz: string, at: Date) {
  const today = localDate(tz, at), tomorrow = localDate(tz, at, 1);
  const inZone = " AND t.workspace_id IN (SELECT id FROM workspaces WHERE timezone = ?)";
  const base = `INSERT OR IGNORE INTO notifications (id, user_id, workspace_id, type, task_id, actor_id, dedupe_key)
    SELECT lower(hex(randomblob(16))), ta.user_id, t.workspace_id, ?, t.id, NULL, ? || ':' || t.id || ':' || ta.user_id
    FROM tasks t JOIN task_assignees ta ON ta.task_id = t.id JOIN statuses s ON s.id = t.status_id AND s.category != 'done'
    JOIN lists rl ON rl.id = t.list_id AND rl.archived_at IS NULL JOIN spaces rs ON rs.id = rl.space_id AND ${standingSql("rl", "rs")} IS NULL
    JOIN users ru ON ru.id = ta.user_id AND ru.placeholder = 0`; // work that is archived, on hold or closed, and name-only people, get no reminders
  await env.DB.batch([
    env.DB.prepare(`${base} WHERE t.due_date >= ? AND t.due_date <= ?${inZone}`).bind("due_soon", "due_soon", today, tomorrow, tz),
    env.DB.prepare(`${base} WHERE t.due_date < ?${inZone}`).bind("overdue", "overdue", today, tz),
    // "Check again on": for the people on a task that is on hold and whoever put it on hold, once per chosen day.
    env.DB.prepare(
      `INSERT OR IGNORE INTO notifications (id, user_id, workspace_id, type, task_id, actor_id, dedupe_key)
       SELECT lower(hex(randomblob(16))), u.id, t.workspace_id, 'due_soon', t.id, NULL, '${CHECK_AGAIN_PREFIX}' || t.id || ':' || t.check_on || ':' || u.id
       FROM tasks t JOIN lists l ON l.id = t.list_id AND l.archived_at IS NULL JOIN spaces sp ON sp.id = l.space_id AND sp.archived_at IS NULL
       JOIN memberships m ON m.workspace_id = t.workspace_id AND (m.user_id = t.state_by OR m.user_id IN (SELECT user_id FROM task_assignees WHERE task_id = t.id))
       JOIN users u ON u.id = m.user_id AND u.placeholder = 0
       WHERE t.state = 'on_hold' AND t.check_on <= ? AND ${standingSql()} IS NOT 'closed'${inZone}`,
    ).bind(today, tz),
  ]);
}

/**
 * Email people their unsent notifications. Rows are claimed first (so overlapping runs never double-send),
 * grouped into one email per person, and released for retry if delivery fails. Returns the number of emails sent.
 *  - "instant": people who chose instant mode (capped per day; anything over the cap goes out on a later day's run)
 *  - "digest":  people who chose the daily digest
 */
export async function sendPendingEmails(env: Env, scope: "instant" | "digest", originHint?: string, onlyUsers?: string[]): Promise<number> {
  if (!emailConfigured(env)) return 0;
  const appUrl = (env.APP_URL ?? originHint ?? "").replace(/\/$/, "");
  const cap = scope === "instant"
    ? ` AND (SELECT count(*) FROM notifications n2 WHERE n2.user_id = notifications.user_id AND n2.emailed_at >= date('now')) < ${MAX_INSTANT_EMAILS_PER_DAY}`
    : "";
  if (onlyUsers && !onlyUsers.length) return 0;
  const only = onlyUsers ? ` AND user_id IN (${onlyUsers.map(() => "?").join(",")})` : "";
  const claimed = await env.DB.prepare(
    `UPDATE notifications SET emailed_at = ?1
     WHERE emailed_at IS NULL AND email_attempts < 3
       AND created_at >= datetime('now', ?2)
       AND user_id IN (SELECT id FROM users WHERE email_mode = ?3)
       AND created_at > COALESCE((SELECT email_enabled_at FROM users u WHERE u.id = notifications.user_id), '9999')${cap}${only}
     RETURNING id`,
  ).bind(new Date().toISOString(), scope === "instant" ? "-2 days" : "-36 hours", scope, ...(onlyUsers ?? [])).all<{ id: string }>();
  const ids = claimed.results.map((r) => r.id);
  if (!ids.length) return 0;

  const rows: any[] = [];
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const { results } = await env.DB.prepare(
      `SELECT n.id, n.user_id, CASE WHEN n.dedupe_key LIKE '${CHECK_AGAIN_PREFIX}%' THEN 'check_again' ELSE n.type END AS type, n.task_id, n.workspace_id, t.title, t.list_id, a.name AS actor_name, u.email, u.name AS user_name
       FROM notifications n JOIN tasks t ON t.id = n.task_id JOIN users u ON u.id = n.user_id LEFT JOIN users a ON a.id = n.actor_id
       WHERE n.id IN (${part.map(() => "?").join(",")}) AND ${maySeeSql("n.user_id", "t")} ORDER BY n.created_at, n.rowid`,
    ).bind(...part).all<any>();
    rows.push(...results);
  }

  const byUser = new Map<string, any[]>();
  for (const r of rows) byUser.set(r.user_id, [...(byUser.get(r.user_id) ?? []), r]);
  let sent = 0;
  for (const [, list] of byUser) {
    const items: EmailItem[] = list.slice(0, 50).map((r) => ({
      type: r.type, actorName: r.actor_name, taskTitle: r.title, url: `${appUrl}/w/${r.workspace_id}/l/${r.list_id}?task=${r.task_id}`,
    }));
    const mail = buildEmail(items, { appUrl, mode: scope, recipientName: list[0].user_name });
    try {
      await sendEmail(env, { to: list[0].email, toName: list[0].user_name, ...mail });
      sent++;
    } catch (e) {
      console.error("email send failed:", (e as Error).message);
      for (let i = 0; i < list.length; i += 90) {
        const part = list.slice(i, i + 90).map((r) => r.id);
        await env.DB.prepare(`UPDATE notifications SET emailed_at = NULL, email_attempts = email_attempts + 1 WHERE id IN (${part.map(() => "?").join(",")})`).bind(...part).run();
      }
      // A digest that failed to send is tried again on the next run, the same day.
      if (scope === "digest") await env.DB.prepare("UPDATE users SET digest_sent_on = NULL WHERE id = ?").bind(list[0].user_id).run();
    }
  }
  return sent;
}

/** The once-a-day job (housekeeping; the digest and Inbox reminders follow local time, see runLocalDaily). Must match the first entry under "crons" in wrangler.jsonc. */
export const DAILY_CRON = "0 6 * * *";