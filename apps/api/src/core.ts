// Shared pieces of the API: environment, the Hono app, hardening middleware, helpers and row mapping.
// Split out of index.ts; see index.ts for the order the parts are registered in.
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import type { Context } from "hono";
import { DEFAULT_TIMEZONE, localDate, nextOccurrence, viewConfigSchema, DEFAULT_STATUSES, MAX_ATTACHMENT_BYTES } from "@team-pm/shared";
import type { Role, NotificationType, Recurrence, Standing, StateInfo, TaskState } from "@team-pm/shared";
import { HTTPException } from "hono/http-exception";
import type { ZodTypeAny, z } from "zod";
import { emailConfigured } from "./email";
import { sendPendingEmails } from "./jobs";
import { pushConfigured, sendPendingPushes } from "./pushJobs";
import { groupsFor } from "./live";
import type { LiveEvent } from "./live";

export interface Env {
  /** The built web app. Optional so tests can run without it. */
  ASSETS?: Fetcher;
  /** The relay that runs the API next to the database (near-db/). Without it, the API runs where the request arrives. */
  NEAR_DB?: Fetcher;
  DB: D1Database;
  JWT_SECRET: string;
  /** Push notifications: the VAPID key pair as a JSON Web Key (secret). Without it, push is switched off. */
  VAPID_PRIVATE_JWK?: string;
  /** "log" (local development only): record pushes in push_log instead of sending them. */
  PUSH_PROVIDER?: string;
  /** Time of day (UTC, "HH:MM") from which deadline reminders are pushed. Default "03:30" (9:00 in India). */
  /** Local time ("HH:MM", in each workspace's time zone) from which deadline reminders are pushed. Default 09:00. */
  PUSH_REMINDER_LOCAL?: string;
  /** Local time ("HH:MM", in each person's workspace time zone) from which the daily digest and Inbox reminders go out. Default 09:00. */
  DIGEST_LOCAL?: string;
  /** The AI brief on the dashboard: Groq's API key (secret). Without it the brief is switched off and nothing is sent. */
  GROQ_API_KEY?: string;
  /** Groq model id, when it should differ from the default in brief.ts (models get retired). */
  AI_MODEL?: string;
  /** "sample" (local development only): write made-up briefs without calling Groq. */
  AI_PROVIDER?: string;
  /** Claude connector: storage for OAuth clients, grants and tokens (hashed). Without it, connecting is switched off. */
  OAUTH_KV?: KVNamespace;
  /** Claude connector: the OAuth helpers, put here by the provider in worker.ts for every request it passes to the app. */
  OAUTH_PROVIDER?: OAuthHelpers;
  /** Live updates: one Durable Object per workspace holds the open WebSockets. Optional so tests can run without it. */
  HUB?: DurableObjectNamespace;
  /** Comma-separated list of email domains allowed to sign up and sign in, e.g. "netcomlearning.com". Empty = anyone. */
  ALLOWED_EMAIL_DOMAINS?: string;
  /** Public address of the app, used for links in emails (no trailing slash). */
  APP_URL?: string;
  /** "resend", "brevo", or "log" (local development only). Leave unset to disable email. */
  EMAIL_PROVIDER?: string;
  /** Secret: the provider's API key (Brevo or Resend only; not needed for SMTP). */
  EMAIL_API_KEY?: string;
  /** SMTP (company mail server): host, port, security ("starttls" | "tls"), account name; the password is the SMTP_PASS secret. */
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_SECURITY?: string;
  SMTP_USER?: string;
  SMTP_PASS?: string;
  /** Sender shown on emails, e.g. "Team PM <notifications@example.com>". Must be verified with the provider. */
  EMAIL_FROM?: string;
  /** "open" lets anyone create a workspace; "invite-only" (production default) requires an invite link. */
  SIGNUP?: string;
  /** Local testing only: trust the X-Test-Ip header as the client IP. Never set in production. */
  DEV_ALLOW_IP_HEADER?: string;
  /** "0" turns the emailed sign-in / sign-up code off (an escape hatch if email breaks). Otherwise it is on whenever email is set up. */
  OTP_REQUIRED?: string;
}
export type Vars = { userId: string; wsId?: string; spaceId?: string; notified?: boolean };
export type AppCtx = Context<{ Bindings: Env; Variables: Vars }>;

export const RANK: Record<Role, number> = { guest: 0, member: 1, admin: 2, owner: 3 };
export const uid = () => crypto.randomUUID();
export const param = (c: AppCtx, k: string) => c.req.param(k) as string;
export const now = () => new Date().toISOString();

export const app = new Hono<{ Bindings: Env; Variables: Vars }>();

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return c.json({ error: { message: err.message } }, err.status);
  }
  console.error(err);
  return c.json({ error: { message: "Internal server error" } }, 500);
});

// ---------- hardening middleware ----------
export const MAX_BODY_BYTES = 100_000;
export const MAX_IMPORT_BODY_BYTES = 600_000;

export function clientIp(c: AppCtx) {
  if (c.env.DEV_ALLOW_IP_HEADER === "1" && c.req.header("X-Test-Ip")) return c.req.header("X-Test-Ip")!;
  return c.req.header("CF-Connecting-IP") ?? "unknown";
}

/** Fixed-window limiter backed by D1. Throws 429 once `max` hits occur inside `windowSec`. */
export async function rateLimit(c: AppCtx, key: string, max: number, windowSec: number) {
  const nowSec = Math.floor(Date.now() / 1000);
  const row = await c.env.DB.prepare(
    `INSERT INTO rate_limits (key, count, window_start) VALUES (?1, 1, ?2)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN window_start <= ?2 - ?3 THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN window_start <= ?2 - ?3 THEN ?2 ELSE window_start END
     RETURNING count`,
  ).bind(key, nowSec, windowSec).first<{ count: number }>();
  if (row && row.count > max) {
    c.header("Retry-After", String(windowSec));
    throw new HTTPException(429, { message: "Too many attempts. Please wait a few minutes and try again." });
  }
}

// ---------- helpers ----------
export async function parse<S extends ZodTypeAny>(c: AppCtx, schema: S): Promise<z.infer<S>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new HTTPException(400, { message: "Invalid JSON body" });
  }
  const r = schema.safeParse(body);
  if (!r.success) throw new HTTPException(400, { message: r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
  return r.data;
}

export async function roleIn(c: AppCtx, workspaceId: string): Promise<Role | null> {
  const row = await c.env.DB.prepare("SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?")
    .bind(workspaceId, c.get("userId"))
    .first<{ role: Role }>();
  return row?.role ?? null;
}

/** Throws 404 if not a member (hides existence), 403 if the role is too low. */
export async function need(c: AppCtx, workspaceId: string, min: Role = "guest", spaceId?: string): Promise<Role> {
  const role = await roleIn(c, workspaceId);
  if (!role) throw new HTTPException(404, { message: "Not found" });
  // Remember where this request happened so a successful write can notify the right workspace (and space).
  c.set("wsId", workspaceId);
  if (spaceId) c.set("spaceId", spaceId);
  // Guests only see spaces an admin shared with them; anything else looks like it does not exist.
  if (role === "guest" && spaceId) {
    const ok = await c.env.DB.prepare("SELECT 1 AS x FROM guest_spaces WHERE user_id = ? AND space_id = ?").bind(c.get("userId"), spaceId).first();
    if (!ok) throw new HTTPException(404, { message: "Not found" });
  }
  if (RANK[role] < RANK[min]) throw new HTTPException(403, { message: "You do not have permission to do that" });
  return role;
}

export async function one<T>(c: AppCtx, sql: string, ...args: unknown[]): Promise<T> {
  const row = await c.env.DB.prepare(sql).bind(...args).first<T>();
  if (!row) throw new HTTPException(404, { message: "Not found" });
  return row;
}

export function logActivity(c: AppCtx, workspaceId: string, entityType: string, entityId: string, action: string, detail?: unknown) {
  return c.env.DB.prepare(
    "INSERT INTO activity_events (id, workspace_id, actor_id, entity_type, entity_id, action, detail) VALUES (?,?,?,?,?,?,?)",
  ).bind(uid(), workspaceId, c.get("userId"), entityType, entityId, action, detail ? JSON.stringify(detail) : null);
}

export function watchStmts(c: AppCtx, taskId: string, userIds: string[]) {
  return [...new Set(userIds)].map((u) => c.env.DB.prepare("INSERT OR IGNORE INTO task_watchers (task_id, user_id) VALUES (?,?)").bind(taskId, u));
}

/**
 * SQL: may this person see this task? They must still be in its workspace and, if a guest, have its space shared with them.
 * Used wherever a task's title could reach someone (Inbox, email, push). `user` is a column or parameter, `task` a tasks alias.
 */
export const maySeeSql = (user: string, task: string) =>
  `EXISTS (SELECT 1 FROM memberships sm WHERE sm.workspace_id = ${task}.workspace_id AND sm.user_id = ${user} AND (sm.role != 'guest'
    OR EXISTS (SELECT 1 FROM guest_spaces sg JOIN lists sl ON sl.space_id = sg.space_id WHERE sg.user_id = ${user} AND sl.id = ${task}.list_id)))`;

/** In-app notifications for everyone except the person who caused the event. People who may not see the task get none. */
export function notifyStmts(c: AppCtx, wid: string, userIds: string[], type: NotificationType, taskId: string, commentId?: string) {
  if (userIds.length) c.set("notified", true);
  // Name-only people have no account to read an inbox, so they are skipped.
  return [...new Set(userIds)].filter((u) => u !== c.get("userId")).map((u) =>
    c.env.DB.prepare(
      `INSERT INTO notifications (id, user_id, workspace_id, type, task_id, comment_id, actor_id)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE EXISTS (SELECT 1 FROM users WHERE id = ?2 AND placeholder = 0)
         AND EXISTS (SELECT 1 FROM tasks nt WHERE nt.id = ?5 AND ${maySeeSql("?2", "nt")})`,
    ).bind(uid(), u, wid, type, taskId, commentId ?? null, c.get("userId")),
  );
}

/** Statements for automations that fire on this trigger. Automation changes never trigger further automations (no loops). */
export async function automationStmts(c: AppCtx, wid: string, listId: string, taskId: string, trigger: "task_created" | "status_changed", statusId = ""): Promise<D1PreparedStatement[]> {
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM automations WHERE list_id = ? AND enabled = 1 AND trigger_type = ? AND (trigger_value IS NULL OR trigger_value = ?) ORDER BY created_at",
  ).bind(listId, trigger, statusId).all<any>();
  const out: D1PreparedStatement[] = [];
  for (const a of results) {
    const db = c.env.DB;
    switch (a.action_type) {
      case "assign_user":
        out.push(
          db.prepare("INSERT OR IGNORE INTO task_assignees (task_id, user_id) SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM memberships WHERE workspace_id = ?3 AND user_id = ?2)").bind(taskId, a.action_value, wid),
          db.prepare("INSERT OR IGNORE INTO task_watchers (task_id, user_id) SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM memberships WHERE workspace_id = ?3 AND user_id = ?2)").bind(taskId, a.action_value, wid),
          ...notifyStmts(c, wid, [a.action_value], "assigned", taskId),
        );
        break;
      case "set_priority":
        out.push(db.prepare("UPDATE tasks SET priority = ? WHERE id = ?").bind(a.action_value, taskId));
        break;
      case "set_due_in_days":
        out.push(db.prepare("UPDATE tasks SET due_date = ? WHERE id = ?").bind(localDate(await wsTimezone(c.env, wid), new Date(), parseInt(a.action_value, 10) || 0), taskId));
        break;
      case "set_status":
        out.push(db.prepare(
          `UPDATE tasks SET status_id = ?1, completed_at = CASE WHEN (SELECT category FROM statuses WHERE id = ?1) = 'done' THEN COALESCE(completed_at, ?3) ELSE NULL END
           WHERE id = ?2 AND EXISTS (SELECT 1 FROM statuses WHERE id = ?1 AND list_id = ?4)`,
        ).bind(a.action_value, taskId, now(), listId));
        break;
    }
    out.push(logActivity(c, wid, "task", taskId, "automation_ran", { name: a.name }));
  }
  return out;
}

// ---------- row mapping ----------
export interface TaskRow {
  id: string; list_id: string; parent_id: string | null; title: string; description: string; status_id: string;
  priority: string; start_date: string | null; due_date: string | null; position: number;
  created_at: string; updated_at: string; completed_at: string | null;
  assignees: string | null; tags: string | null; sub_count: number; sub_done: number;
  estimate_min: number | null; recurrence: Recurrence | null; repeat_weekdays: string | null; repeat_monthday: number | null; repeat_until: string | null; repeat_next_id: string | null; blocked_count: number; tracked_sec: number; space_id: string; attachment_count: number;
  assigned_by: string | null; assigned_by_name: string | null;
  state: TaskState | null; state_reason: string | null; state_by: string | null; state_at: string | null; state_by_name: string | null; check_on: string | null; outer_state: Standing | null;
}
/**
 * "on_hold", "closed" or NULL: how a task stands, counting its parent task, list and space as well as itself. Closed wins.
 * For a query with tasks as `t` and the given aliases for its list and space. Do not use it for finished (done) tasks.
 */
export const standingSql = (l = "l", sp = "sp") => {
  const all = `(t.state, (SELECT pt.state FROM tasks pt WHERE pt.id = t.parent_id), ${l}.state, ${sp}.state)`;
  return `(CASE WHEN 'closed' IN ${all} THEN 'closed' WHEN 'on_hold' IN ${all} THEN 'on_hold' END)`;
};
export const TASK_SELECT = `
  SELECT t.*,
    (SELECT group_concat(user_id) FROM task_assignees WHERE task_id = t.id) AS assignees,
    (SELECT group_concat(tag_id) FROM task_tags WHERE task_id = t.id) AS tags,
    (SELECT count(*) FROM tasks s WHERE s.parent_id = t.id AND s.state IS NOT 'closed') AS sub_count,
    (SELECT count(*) FROM tasks s JOIN statuses st ON st.id = s.status_id WHERE s.parent_id = t.id AND st.category = 'done') AS sub_done,
    (SELECT count(*) FROM task_dependencies d JOIN tasks bt ON bt.id = d.blocked_by_id JOIN statuses bs ON bs.id = bt.status_id
       WHERE d.task_id = t.id AND bs.category != 'done' AND bt.state IS NOT 'closed') AS blocked_count,
    (SELECT name FROM users WHERE id = t.state_by) AS state_by_name,
    (SELECT CASE WHEN 'closed' IN (ol.state, os.state, (SELECT state FROM tasks WHERE id = t.parent_id)) THEN 'closed'
       WHEN 'on_hold' IN (ol.state, os.state, (SELECT state FROM tasks WHERE id = t.parent_id)) THEN 'on_hold' END FROM lists ol JOIN spaces os ON os.id = ol.space_id WHERE ol.id = t.list_id) AS outer_state,
    (SELECT COALESCE(SUM(duration_sec), 0) FROM time_entries WHERE task_id = t.id) AS tracked_sec,
    (SELECT space_id FROM lists WHERE id = t.list_id) AS space_id,
    (SELECT count(*) FROM attachments WHERE task_id = t.id) AS attachment_count,
    (SELECT name FROM users WHERE id = t.assigned_by) AS assigned_by_name
  FROM tasks t`;
export const mapTask = (r: TaskRow) => ({
  id: r.id, listId: r.list_id, parentId: r.parent_id, title: r.title, description: r.description, statusId: r.state ?? r.status_id,
  state: r.state ? { state: r.state, reason: r.state_reason ?? "", byName: r.state_by_name, at: r.state_at ?? r.updated_at, checkOn: r.check_on, resumeStatusId: r.status_id } : null,
  standing: r.completed_at ? null : r.state === "closed" ? r.state : r.outer_state ?? (r.state === "on_hold" ? r.state : null),
  priority: r.priority, startDate: r.start_date, dueDate: r.due_date, position: r.position,
  assigneeIds: r.assignees ? r.assignees.split(",") : [],
  tagIds: r.tags ? r.tags.split(",") : [],
  createdAt: r.created_at, updatedAt: r.updated_at, completedAt: r.completed_at,
  subtaskCount: r.sub_count, subtaskDone: r.sub_done,
  estimateMin: r.estimate_min, recurrence: r.recurrence,
  repeatWeekdays: r.recurrence === "weekly" && r.repeat_weekdays ? r.repeat_weekdays.split(",").map(Number) : null,
  repeatMonthDay: r.recurrence === "monthly" ? r.repeat_monthday ?? null : null,
  repeatUntil: r.recurrence ? r.repeat_until ?? null : null, repeatNextId: r.recurrence ? r.repeat_next_id ?? null : null,
  blockedCount: r.blocked_count, trackedSec: r.tracked_sec, attachmentCount: r.attachment_count,
  assignedById: r.assigned_by ?? null, assignedByName: r.assigned_by ? r.assigned_by_name : null,
});

/** Next occurrence of a YYYY-MM-DD date for a recurring task with no chosen days (monthly clamps to month end). */
export function addInterval(date: string, rec: Recurrence): string {
  return nextOccurrence(date, rec);
}
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);
export const shiftDate = (date: string, days: number) => new Date(Date.parse(date + "T00:00:00Z") + days * 864e5).toISOString().slice(0, 10);
export const mapStatus = (r: any) => ({ id: r.id, listId: r.list_id, name: r.name, category: r.category, color: r.color, position: r.position });
export const ATTACHMENT_SELECT = "SELECT a.*, u.name AS uploader_name FROM attachments a JOIN users u ON u.id = a.uploader_id";
export const mapAttachment = (r: any) => ({
  id: r.id, taskId: r.task_id, name: r.name, mime: r.mime, kind: r.kind as "image" | "file", size: r.size,
  uploaderId: r.uploader_id, uploaderName: r.uploader_name, createdAt: r.created_at,
});
export const mapField = (r: any) => ({ id: r.id, listId: r.list_id, name: r.name, type: r.type, options: JSON.parse(r.options || "[]") as string[], position: r.position });
export const mapView = (r: any) => ({ id: r.id, listId: r.list_id, ownerId: r.owner_id, name: r.name, config: viewConfigSchema.parse(JSON.parse(r.config)), shared: !!r.shared }); // parsing adds defaults for fields older saved views lack
export const mapAutomation = (r: any) => ({
  id: r.id, listId: r.list_id, name: r.name, triggerType: r.trigger_type, triggerValue: r.trigger_value,
  actionType: r.action_type, actionValue: r.action_value, enabled: !!r.enabled,
});
/** A space's or list's hold or close. The row needs `state_by_name` for the name. */
export const mapState = (r: any): StateInfo | null => (r.state ? { state: r.state, reason: r.state_reason ?? "", byName: r.state_by_name ?? null, at: r.state_at } : null);
/** Selects a space or list with the name of whoever put it on hold or closed it. */
export const STATE_BY_NAME = "(SELECT name FROM users WHERE id = state_by) AS state_by_name";
export const mapList = (r: any) => ({ id: r.id, spaceId: r.space_id, name: r.name, position: r.position, state: mapState(r) });

export function seedStatuses(c: AppCtx, listId: string) {
  return DEFAULT_STATUSES.map((s, i) =>
    c.env.DB.prepare("INSERT INTO statuses (id, list_id, name, category, color, position) VALUES (?,?,?,?,?,?)")
      .bind(uid(), listId, s.name, s.category, s.color, (i + 1) * 1000),
  );
}

/** Work that may finish after the reply. */
export function later(c: AppCtx, work: Promise<unknown>) {
  try { c.executionCtx.waitUntil(work); } catch { /* no execution context (tests) */ }
}

/**
 * Closes a person's open live connections, in one workspace or in all of theirs. Connections are only checked when they
 * open, so this runs whenever access changes; a browser that is still allowed reconnects by itself within seconds.
 */
export async function dropLive(c: AppCtx, userId: string, wid?: string) {
  const hub = c.env.HUB;
  if (!hub) return;
  const wids = wid ? [wid] : (await c.env.DB.prepare("SELECT workspace_id FROM memberships WHERE user_id = ?").bind(userId).all<{ workspace_id: string }>()).results.map((r) => r.workspace_id);
  later(c, Promise.all(wids.map((w) => hub.get(hub.idFromName(w)).fetch("https://hub/drop", { method: "POST", body: JSON.stringify({ userId }) })))
    .catch((e) => console.error("closing live connections failed:", (e as Error).message)));
}

/** A path that is safe to log: ids stay, anything else long (an invite token) does not. */
export const logPath = (path: string) => path.split("/").map((s) => (s.length > 24 && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s) ? ":hidden" : s)).join("/").slice(0, 200);

/**
 * One line in Workers Logs for each thing worth looking back at: every sign-in, sign-up, code and password request, and
 * anything refused (403), blocked for trying too often (429) or broken (5xx). Never any names, emails, codes, tokens or bodies.
 */
export function shouldLog(method: string, path: string, status: number) {
  if (status === 403 || status === 429 || status >= 500) return true;
  return method !== "GET" && (path.startsWith("/api/auth/") || /^\/api\/me\/(password|sign-out-everywhere)$/.test(path) || /\/reset-link$/.test(path));
}

export function registerHardening(app: App) {   // one chunk of a CSV import (a few dozen tasks)

  app.use("/api/*", async (c, next) => {
    // Refuse to run with a missing or weak signing secret rather than issue forgeable tokens.
    if (!c.env.JWT_SECRET || c.env.JWT_SECRET.length < 32) {
      console.error("JWT_SECRET is missing or shorter than 32 characters");
      return c.json({ error: { message: "Server is not configured correctly" } }, 500);
    }
    // JSON bodies are tiny; only file uploads may be larger, and they must declare their size up front.
    const isUpload = c.req.method === "POST" && /^\/api\/tasks\/[^/]+\/attachments$/.test(c.req.path);
    const len = Number(c.req.header("Content-Length") ?? 0);
    if (isUpload && !c.req.header("Content-Length")) return c.json({ error: { message: "Content-Length is required for uploads" } }, 411);
    // The size limit reads the declared length, so a body that does not declare one (chunked transfer) is refused outright.
    if (["POST", "PUT", "PATCH"].includes(c.req.method) && !c.req.header("Content-Length") && c.req.raw.body) return c.json({ error: { message: "Content-Length is required" } }, 411);
    if (Number.isNaN(len) || len < 0) return c.json({ error: { message: "Bad Content-Length" } }, 400);
    const isImport = c.req.method === "POST" && /^\/api\/lists\/[^/]+\/import$/.test(c.req.path);
    if (len > (isUpload ? MAX_ATTACHMENT_BYTES : isImport ? MAX_IMPORT_BODY_BYTES : MAX_BODY_BYTES)) {
      return c.json({ error: { message: isUpload ? `Files can be at most ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB` : "Request too large" } }, 413);
    }
    await next();
    if (shouldLog(c.req.method, c.req.path, c.res.status)) {
      console.log(JSON.stringify({ kind: "security", method: c.req.method, path: logPath(c.req.path), status: c.res.status, ip: clientIp(c), user: c.get("userId") ?? null }));
    }
    // After any successful write, email instant-mode people about the notifications it created (off the request path).
    // Only writes that created notifications can have anything to email, so others skip the check.
    if (c.req.method !== "GET" && c.res.status < 400 && c.get("notified") && emailConfigured(c.env)) {
      try { c.executionCtx.waitUntil(sendPendingEmails(c.env, "instant", new URL(c.req.url).origin).catch((e) => console.error("instant email failed:", (e as Error).message))); } catch { /* no execution context (tests) */ }
    }
    // Push new assignments and mentions to people's devices (off the request path). The 10-minute job catches anything missed.
    if (c.req.method !== "GET" && c.res.status < 400 && c.get("notified") && pushConfigured(c.env)) {
      try { c.executionCtx.waitUntil(sendPendingPushes(c.env).catch((e) => console.error("push failed:", (e as Error).message))); } catch { /* no execution context (tests) */ }
    }
    // Tell everyone in the workspace (off the request path) that something changed, so their screens refresh themselves.
    if (c.req.method !== "GET" && c.res.status < 400 && c.env.HUB && c.get("wsId")) {
      const g = groupsFor(c.req.method, c.req.path);
      if (g.length && c.get("notified")) g.push("inbox");
      if (g.length) {
        const ev: LiveEvent = { g, space: c.get("spaceId"), at: Date.now() };
        try {
          c.executionCtx.waitUntil(
            c.env.HUB.get(c.env.HUB.idFromName(c.get("wsId")!)).fetch("https://hub/publish", { method: "POST", body: JSON.stringify(ev) }).then(() => undefined, (e) => console.error("live publish failed:", (e as Error).message)),
          );
        } catch { /* no execution context (tests) */ }
      }
    }
    if (c.res.status !== 101) {
      c.header("Cache-Control", "no-store");
      c.header("X-Content-Type-Options", "nosniff");
      c.header("Referrer-Policy", "no-referrer");
      c.header("X-Frame-Options", "DENY");
      c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
      c.header("Cross-Origin-Resource-Policy", "same-origin");
      // JSON never needs to load anything. File downloads set their own, stricter policy, which is kept.
      if (!c.res.headers.get("Content-Security-Policy")) c.header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    }
  });
}

/** A workspace's time zone (India time if the row predates time zones). */
export async function wsTimezone(env: Env, wid: string): Promise<string> {
  const r = await env.DB.prepare("SELECT timezone FROM workspaces WHERE id = ?").bind(wid).first<{ timezone: string | null }>();
  return r?.timezone || DEFAULT_TIMEZONE;
}

/** The Hono app's type, for the route modules' register functions. */
export type App = typeof app;
