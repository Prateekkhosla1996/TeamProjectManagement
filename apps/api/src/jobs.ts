// Scheduled work: reminders into the Inbox, emailing notifications, and the once-a-day job's schedule.
// Split out of index.ts; see index.ts for the order the parts are registered in.
import type { Env } from "./core";
import { workspaceTimezones } from "./pushJobs";
import { localDate, MAX_INSTANT_EMAILS_PER_DAY } from "@team-pm/shared";
import { emailConfigured, buildEmail, sendEmail } from "./email";
import type { EmailItem } from "./email";

/** Daily job (Cloudflare Cron Trigger, free): due-soon and overdue reminders, de-duplicated per task and person. */
export async function runReminders(env: Env, at: Date = new Date()) {
  for (const tz of await workspaceTimezones(env)) await runRemindersFor(env, tz, at);
}
export async function runRemindersFor(env: Env, tz: string, at: Date) {
  const today = localDate(tz, at), tomorrow = localDate(tz, at, 1);
  const inZone = " AND t.workspace_id IN (SELECT id FROM workspaces WHERE timezone = ?)";
  const base = `INSERT OR IGNORE INTO notifications (id, user_id, workspace_id, type, task_id, actor_id, dedupe_key)
    SELECT lower(hex(randomblob(16))), ta.user_id, t.workspace_id, ?, t.id, NULL, ? || ':' || t.id || ':' || ta.user_id
    FROM tasks t JOIN task_assignees ta ON ta.task_id = t.id JOIN statuses s ON s.id = t.status_id AND s.category != 'done'
    JOIN lists rl ON rl.id = t.list_id AND rl.archived_at IS NULL
    JOIN users ru ON ru.id = ta.user_id AND ru.placeholder = 0`; // archived work and name-only people get no reminders
  await env.DB.batch([
    env.DB.prepare(`${base} WHERE t.due_date >= ? AND t.due_date <= ?${inZone}`).bind("due_soon", "due_soon", today, tomorrow, tz),
    env.DB.prepare(`${base} WHERE t.due_date < ?${inZone}`).bind("overdue", "overdue", today, tz),
  ]);
}

/**
 * Email people their unsent notifications. Rows are claimed first (so overlapping runs never double-send),
 * grouped into one email per person, and released for retry if delivery fails. Returns the number of emails sent.
 *  - "instant": people who chose instant mode (capped per day; anything over the cap goes out on a later day's run)
 *  - "digest":  people who chose the daily digest
 */
export async function sendPendingEmails(env: Env, scope: "instant" | "digest", originHint?: string): Promise<number> {
  if (!emailConfigured(env)) return 0;
  const appUrl = (env.APP_URL ?? originHint ?? "").replace(/\/$/, "");
  const cap = scope === "instant"
    ? ` AND (SELECT count(*) FROM notifications n2 WHERE n2.user_id = notifications.user_id AND n2.emailed_at >= date('now')) < ${MAX_INSTANT_EMAILS_PER_DAY}`
    : "";
  const claimed = await env.DB.prepare(
    `UPDATE notifications SET emailed_at = ?1
     WHERE emailed_at IS NULL AND email_attempts < 3
       AND created_at >= datetime('now', ?2)
       AND user_id IN (SELECT id FROM users WHERE email_mode = ?3)
       AND created_at > COALESCE((SELECT email_enabled_at FROM users u WHERE u.id = notifications.user_id), '9999')${cap}
     RETURNING id`,
  ).bind(new Date().toISOString(), scope === "instant" ? "-2 days" : "-36 hours", scope).all<{ id: string }>();
  const ids = claimed.results.map((r) => r.id);
  if (!ids.length) return 0;

  const rows: any[] = [];
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const { results } = await env.DB.prepare(
      `SELECT n.id, n.user_id, n.type, n.task_id, n.workspace_id, t.title, t.list_id, a.name AS actor_name, u.email, u.name AS user_name
       FROM notifications n JOIN tasks t ON t.id = n.task_id JOIN users u ON u.id = n.user_id LEFT JOIN users a ON a.id = n.actor_id
       WHERE n.id IN (${part.map(() => "?").join(",")}) ORDER BY n.created_at, n.rowid`,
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
    }
  }
  return sent;
}

/** The once-a-day job (reminders into the Inbox, email digests). Must match the first entry under "crons" in wrangler.jsonc. */
export const DAILY_CRON = "0 6 * * *";