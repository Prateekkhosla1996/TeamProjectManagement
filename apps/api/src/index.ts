import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ZodTypeAny, z } from "zod";
import {
  DEFAULT_STATUSES,
  MAX_LIST_TASKS,
  MAX_AUTOMATIONS_PER_LIST,
  MAX_TEMPLATE_TASKS,
  PRIORITIES,
  nextOccurrence,
  createAutomationSchema,
  createDocSchema,
  fromTemplateSchema,
  guestSpacesSchema,
  linkDocSchema,
  patchAutomationSchema,
  patchDocSchema,
  saveTemplateSchema,
  changePasswordSchema,
  createFieldSchema,
  createViewSchema,
  dependencySchema,
  manualTimeSchema,
  patchFieldSchema,
  setFieldValueSchema,
  viewConfigSchema,
  type Recurrence,
  checklistItemSchema,
  createCommentSchema,
  addMemberSchema,
  updateWorkspaceSchema,
  localDate,
  localWeekStart,
  localDayStartUtc,
  utcOffsetMinutes,
  DEFAULT_TIMEZONE,
  createInviteSchema,
  createStatusSchema,
  patchCommentSchema,
  type NotificationType,
  createTaskSchema,
  loginSchema,
  nameSchema,
  patchChecklistItemSchema,
  patchNameSchema,
  patchStatusSchema,
  patchTaskSchema,
  registerSchema,
  updateMemberSchema,
  personNameSchema,
  connectConsentSchema,
  pushSubscriptionSchema,
  patchListSchema,
  pushRemoveSchema,
  mergePersonSchema,
  forgotSchema,
  resetSchema,
  domainPolicyMessage,
  emailDomainAllowed,
  parseAllowedDomains,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_TASK,
  WORKSPACE_ATTACHMENT_QUOTA,
  MAX_INSTANT_EMAILS_PER_DAY,
  emailPrefsSchema,
  onboardingSchema,
  createTagSchema,
  patchTagSchema,
  TAG_COLORS,
  importSchema,
  mapPriority,
  mapStatus as matchImportStatus,
  verifyCodeSchema,
  resendCodeSchema,
  OTP_TTL_MINUTES,
  toCsv,
  EXPORT_HEADERS,
  exportFileName,
  BACKUP_SECTIONS,
  BACKUP_FORMAT,
  BACKUP_VERSION,
  type BackupSection,
  type OtpChallenge,
  type ImportResult,
  type Member,
  type AddMemberResult,
  type InviteInfo,
  type InvitePreview,
  type EmailMode,
  type Role,
} from "@team-pm/shared";
// Types only: the library imports "cloudflare:workers", which the unit tests (plain Node) cannot load.
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { hashPassword, signJwt, verifyJwt, verifyPassword } from "./crypto";
import { buildEmail, buildInviteEmail, buildResetEmail, emailConfigured, sendEmail, type EmailItem } from "./email";
import { RESET_TTL_MINUTES, newResetToken, plausibleToken, resetExpiry, sha256Hex } from "./reset";
import { contentDisposition, fromChunks, isBlockedName, safeName, sniffKind, toChunks } from "./attachments";
import { groupsFor, type LiveEvent } from "./live";
import { pushConfigured, pushToUser, runPushReminders, sendPendingPushes, vapidFor, workspaceTimezones } from "./pushJobs";
import { pushEndpointAllowed } from "./push";
import { OTP_MAX_ATTEMPTS, OTP_MAX_RESENDS, OTP_RESEND_GAP_SEC, buildCodeEmail, hashCode, maskEmail, newChallengeId, newCode, safeEqual } from "./otp";

export interface Env {
  DB: D1Database;
  JWT_SECRET: string;
  /** Push notifications: the VAPID key pair as a JSON Web Key (secret). Without it, push is switched off. */
  VAPID_PRIVATE_JWK?: string;
  /** "log" (local development only): record pushes in push_log instead of sending them. */
  PUSH_PROVIDER?: string;
  /** Time of day (UTC, "HH:MM") from which deadline reminders are pushed. Default "03:30" (9:00 in India). */
  /** Local time ("HH:MM", in each workspace's time zone) from which deadline reminders are pushed. Default 09:00. */
  PUSH_REMINDER_LOCAL?: string;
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
type Vars = { userId: string; wsId?: string; spaceId?: string; notified?: boolean };
type AppCtx = Context<{ Bindings: Env; Variables: Vars }>;

const RANK: Record<Role, number> = { guest: 0, member: 1, admin: 2, owner: 3 };
const uid = () => crypto.randomUUID();
const param = (c: AppCtx, k: string) => c.req.param(k) as string;
const now = () => new Date().toISOString();

const app = new Hono<{ Bindings: Env; Variables: Vars }>();

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return c.json({ error: { message: err.message } }, err.status);
  }
  console.error(err);
  return c.json({ error: { message: "Internal server error" } }, 500);
});

// ---------- hardening middleware ----------
const MAX_BODY_BYTES = 100_000;
const MAX_IMPORT_BODY_BYTES = 600_000; // one chunk of a CSV import (a few dozen tasks)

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
  // After any successful write, email instant-mode people about the notifications it created (off the request path).
  if (c.req.method !== "GET" && c.res.status < 400 && emailConfigured(c.env)) {
    try { c.executionCtx.waitUntil(sendPendingEmails(c.env, "instant", new URL(c.req.url).origin).catch((e) => console.error("instant email failed:", (e as Error).message))); } catch { /* no execution context (tests) */ }
  }
  // Push new assignments and mentions to people's devices (off the request path). The 10-minute job catches anything missed.
  if (c.req.method !== "GET" && c.res.status < 400 && c.get("notified") && pushConfigured(c.env)) {
    try { c.executionCtx.waitUntil(sendPendingPushes(c.env).catch((e) => console.error("push failed:", (e as Error).message))); } catch { /* no execution context (tests) */ }
  }
  // Tell everyone in the workspace (off the request path) that something changed, so their screens refresh themselves.
  if (c.req.method !== "GET" && c.res.status < 400 && c.env.HUB && c.get("wsId")) {
    const g = groupsFor(c.req.method, c.req.path);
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

function clientIp(c: AppCtx) {
  if (c.env.DEV_ALLOW_IP_HEADER === "1" && c.req.header("X-Test-Ip")) return c.req.header("X-Test-Ip")!;
  return c.req.header("CF-Connecting-IP") ?? "unknown";
}

/** Fixed-window limiter backed by D1. Throws 429 once `max` hits occur inside `windowSec`. */
async function rateLimit(c: AppCtx, key: string, max: number, windowSec: number) {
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
async function parse<S extends ZodTypeAny>(c: AppCtx, schema: S): Promise<z.infer<S>> {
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

async function roleIn(c: AppCtx, workspaceId: string): Promise<Role | null> {
  const row = await c.env.DB.prepare("SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?")
    .bind(workspaceId, c.get("userId"))
    .first<{ role: Role }>();
  return row?.role ?? null;
}

/** Throws 404 if not a member (hides existence), 403 if the role is too low. */
async function need(c: AppCtx, workspaceId: string, min: Role = "guest", spaceId?: string): Promise<Role> {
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

async function one<T>(c: AppCtx, sql: string, ...args: unknown[]): Promise<T> {
  const row = await c.env.DB.prepare(sql).bind(...args).first<T>();
  if (!row) throw new HTTPException(404, { message: "Not found" });
  return row;
}

function logActivity(c: AppCtx, workspaceId: string, entityType: string, entityId: string, action: string, detail?: unknown) {
  return c.env.DB.prepare(
    "INSERT INTO activity_events (id, workspace_id, actor_id, entity_type, entity_id, action, detail) VALUES (?,?,?,?,?,?,?)",
  ).bind(uid(), workspaceId, c.get("userId"), entityType, entityId, action, detail ? JSON.stringify(detail) : null);
}

function watchStmts(c: AppCtx, taskId: string, userIds: string[]) {
  return [...new Set(userIds)].map((u) => c.env.DB.prepare("INSERT OR IGNORE INTO task_watchers (task_id, user_id) VALUES (?,?)").bind(taskId, u));
}

/** In-app notifications for everyone except the person who caused the event. */
function notifyStmts(c: AppCtx, wid: string, userIds: string[], type: NotificationType, taskId: string, commentId?: string) {
  if (userIds.length) c.set("notified", true);
  // Name-only people have no account to read an inbox, so they are skipped.
  return [...new Set(userIds)].filter((u) => u !== c.get("userId")).map((u) =>
    c.env.DB.prepare(
      `INSERT INTO notifications (id, user_id, workspace_id, type, task_id, comment_id, actor_id)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE EXISTS (SELECT 1 FROM users WHERE id = ?2 AND placeholder = 0)`,
    ).bind(uid(), u, wid, type, taskId, commentId ?? null, c.get("userId")),
  );
}

/** Statements for automations that fire on this trigger. Automation changes never trigger further automations (no loops). */
async function automationStmts(c: AppCtx, wid: string, listId: string, taskId: string, trigger: "task_created" | "status_changed", statusId = ""): Promise<D1PreparedStatement[]> {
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
interface TaskRow {
  id: string; list_id: string; parent_id: string | null; title: string; description: string; status_id: string;
  priority: string; start_date: string | null; due_date: string | null; position: number;
  created_at: string; updated_at: string; completed_at: string | null;
  assignees: string | null; tags: string | null; sub_count: number; sub_done: number;
  estimate_min: number | null; recurrence: Recurrence | null; repeat_weekdays: string | null; repeat_monthday: number | null; blocked_count: number; tracked_sec: number; space_id: string; attachment_count: number;
}
const TASK_SELECT = `
  SELECT t.*,
    (SELECT group_concat(user_id) FROM task_assignees WHERE task_id = t.id) AS assignees,
    (SELECT group_concat(tag_id) FROM task_tags WHERE task_id = t.id) AS tags,
    (SELECT count(*) FROM tasks s WHERE s.parent_id = t.id) AS sub_count,
    (SELECT count(*) FROM tasks s JOIN statuses st ON st.id = s.status_id WHERE s.parent_id = t.id AND st.category = 'done') AS sub_done,
    (SELECT count(*) FROM task_dependencies d JOIN tasks bt ON bt.id = d.blocked_by_id JOIN statuses bs ON bs.id = bt.status_id
       WHERE d.task_id = t.id AND bs.category != 'done') AS blocked_count,
    (SELECT COALESCE(SUM(duration_sec), 0) FROM time_entries WHERE task_id = t.id) AS tracked_sec,
    (SELECT space_id FROM lists WHERE id = t.list_id) AS space_id,
    (SELECT count(*) FROM attachments WHERE task_id = t.id) AS attachment_count
  FROM tasks t`;
const mapTask = (r: TaskRow) => ({
  id: r.id, listId: r.list_id, parentId: r.parent_id, title: r.title, description: r.description, statusId: r.status_id,
  priority: r.priority, startDate: r.start_date, dueDate: r.due_date, position: r.position,
  assigneeIds: r.assignees ? r.assignees.split(",") : [],
  tagIds: r.tags ? r.tags.split(",") : [],
  createdAt: r.created_at, updatedAt: r.updated_at, completedAt: r.completed_at,
  subtaskCount: r.sub_count, subtaskDone: r.sub_done,
  estimateMin: r.estimate_min, recurrence: r.recurrence,
  repeatWeekdays: r.recurrence === "weekly" && r.repeat_weekdays ? r.repeat_weekdays.split(",").map(Number) : null,
  repeatMonthDay: r.recurrence === "monthly" ? r.repeat_monthday ?? null : null,
  blockedCount: r.blocked_count, trackedSec: r.tracked_sec, attachmentCount: r.attachment_count,
});

/** Next occurrence of a YYYY-MM-DD date for a recurring task with no chosen days (monthly clamps to month end). */
export function addInterval(date: string, rec: Recurrence): string {
  return nextOccurrence(date, rec);
}
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);
const shiftDate = (date: string, days: number) => new Date(Date.parse(date + "T00:00:00Z") + days * 864e5).toISOString().slice(0, 10);
const mapStatus = (r: any) => ({ id: r.id, listId: r.list_id, name: r.name, category: r.category, color: r.color, position: r.position });
const ATTACHMENT_SELECT = "SELECT a.*, u.name AS uploader_name FROM attachments a JOIN users u ON u.id = a.uploader_id";
const mapAttachment = (r: any) => ({
  id: r.id, taskId: r.task_id, name: r.name, mime: r.mime, kind: r.kind as "image" | "file", size: r.size,
  uploaderId: r.uploader_id, uploaderName: r.uploader_name, createdAt: r.created_at,
});
const mapField = (r: any) => ({ id: r.id, listId: r.list_id, name: r.name, type: r.type, options: JSON.parse(r.options || "[]") as string[], position: r.position });
const mapView = (r: any) => ({ id: r.id, listId: r.list_id, ownerId: r.owner_id, name: r.name, config: viewConfigSchema.parse(JSON.parse(r.config)), shared: !!r.shared }); // parsing adds defaults for fields older saved views lack
const mapAutomation = (r: any) => ({
  id: r.id, listId: r.list_id, name: r.name, triggerType: r.trigger_type, triggerValue: r.trigger_value,
  actionType: r.action_type, actionValue: r.action_value, enabled: !!r.enabled,
});
const mapList = (r: any) => ({ id: r.id, spaceId: r.space_id, name: r.name, position: r.position });

function seedStatuses(c: AppCtx, listId: string) {
  return DEFAULT_STATUSES.map((s, i) =>
    c.env.DB.prepare("INSERT INTO statuses (id, list_id, name, category, color, position) VALUES (?,?,?,?,?,?)")
      .bind(uid(), listId, s.name, s.category, s.color, (i + 1) * 1000),
  );
}

// ---------- auth ----------
app.get("/api/health", (c) => c.json({ ok: true }));

const domainOf = (email: string) => email.slice(email.lastIndexOf("@") + 1).toLowerCase();
const allowedDomains = (env: Env) => parseAllowedDomains(env.ALLOWED_EMAIL_DOMAINS);
/** Reject addresses outside the allowed company domain(s). Applies to sign-up, sign-in and every later request. */
function requireAllowedDomain(env: Env, email: string) {
  const allowed = allowedDomains(env);
  if (!emailDomainAllowed(email, allowed)) throw new HTTPException(403, { message: domainPolicyMessage(allowed) });
}

// Public: lets the sign-in screen tell people which addresses are accepted.
app.get("/api/auth/config", (c) => c.json({
  allowedDomains: allowedDomains(c.env),
  signup: c.env.SIGNUP === "invite-only" ? "invite-only" : "open",
  /** Whether "Forgot password" can send an email; if not, an admin has to hand out a reset link. */
  passwordResetByEmail: emailConfigured(c.env),
  /** Whether sign-in and sign-up ask for an emailed code. */
  otp: otpRequired(c),
}));

/** Emailed codes are on whenever email is set up, unless OTP_REQUIRED="0". (If email is not set up there is no way to send a
 *  code, so sign-in stays password-only rather than locking everyone out.) Local tests can force it per request. */
function otpRequired(c: AppCtx): boolean {
  if (c.env.DEV_ALLOW_IP_HEADER === "1") {
    const h = c.req.header("X-Test-Otp");
    if (h === "1") return true;
    if (h === "0") return false;
  }
  return c.env.OTP_REQUIRED !== "0" && emailConfigured(c.env);
}

/** Uses up one use of an invite in a single step, so two people cannot both take the last use of a single-use link.
 *  Returns null when the link is unknown, expired, revoked or used up. */
async function claimInvite(env: Env, token: string, email: string): Promise<{ workspace_id: string; role: Role } | null> {
  // An invite sent to one address can only be used by an account with that address.
  return env.DB.prepare(
    "UPDATE invites SET uses = uses + 1 WHERE token = ?1 AND expires_at > ?2 AND (max_uses IS NULL OR uses < max_uses) AND (email IS NULL OR email = ?3) RETURNING workspace_id, role",
  ).bind(token, now(), email.toLowerCase()).first<{ workspace_id: string; role: Role }>();
}
/** Why an invite cannot be used by this address, if it was sent to a different one. */
async function inviteEmailMismatch(env: Env, token: string, email: string): Promise<string | null> {
  const r = await env.DB.prepare("SELECT email FROM invites WHERE token = ?").bind(token).first<{ email: string | null }>();
  return r?.email && r.email !== email.toLowerCase() ? "This invite was sent to a different email address. Use the address it was sent to, or ask for a new invite." : null;
}

app.post("/api/auth/register", async (c: AppCtx) => {
  await rateLimit(c, `register:${clientIp(c)}`, 15, 3600);
  const body = await parse(c, registerSchema);
  requireAllowedDomain(c.env, body.email);
  if (c.env.SIGNUP === "invite-only" && !body.inviteToken) {
    // The very first account may always create the workspace; after that, sign-up needs an invite.
    const any = await c.env.DB.prepare("SELECT 1 AS x FROM users LIMIT 1").first();
    if (any) throw new HTTPException(403, { message: "Sign-up is by invitation only. Ask a workspace admin for an invite link." });
  }
  const existing = await c.env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(body.email).first();
  if (existing) throw new HTTPException(409, { message: "An account with this email already exists" });

  const passwordHash = await hashPassword(body.password);
  if (otpRequired(c)) {
    // Fail early (without using the link up) if the invite is already dead, then wait for the emailed code.
    if (body.inviteToken) {
      const mismatch = await inviteEmailMismatch(c.env, body.inviteToken, body.email);
      if (mismatch) throw new HTTPException(403, { message: mismatch });
      const live = await c.env.DB.prepare("SELECT 1 AS x FROM invites WHERE token = ? AND expires_at > ? AND (max_uses IS NULL OR uses < max_uses)").bind(body.inviteToken, now()).first();
      if (!live) throw new HTTPException(400, { message: INVITE_DEAD });
    }
    const out = await startChallenge(c, { purpose: "register", email: body.email, name: body.name, payload: { passwordHash, inviteToken: body.inviteToken ?? null } });
    return c.json(out, 202);
  }
  return createAccount(c, { email: body.email, name: body.name, passwordHash, inviteToken: body.inviteToken });
});

const INVITE_DEAD = "This invite link is invalid, has expired, was revoked or has already been used";

/** Creates the user (and either joins the invited workspace or makes a new one) and signs them in. */
async function createAccount(c: AppCtx, a: { email: string; name: string; passwordHash: string; inviteToken?: string | null }) {
  const body = { email: a.email, name: a.name, inviteToken: a.inviteToken ?? undefined };
  const exists = await c.env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(a.email).first();
  if (exists) throw new HTTPException(409, { message: "An account with this email already exists" });
  const userId = uid();
  const stmts = [c.env.DB.prepare("INSERT INTO users (id, email, name, password_hash) VALUES (?,?,?,?)").bind(userId, body.email, body.name, a.passwordHash)];

  if (body.inviteToken) {
    const mismatch = await inviteEmailMismatch(c.env, body.inviteToken, body.email);
    if (mismatch) throw new HTTPException(403, { message: mismatch });
    const inv = await claimInvite(c.env, body.inviteToken, body.email);
    if (!inv) throw new HTTPException(400, { message: INVITE_DEAD });
    stmts.push(c.env.DB.prepare("INSERT INTO memberships (workspace_id, user_id, role) VALUES (?,?,?)").bind(inv.workspace_id, userId, inv.role));
  } else {
    const wsId = uid(), spaceId = uid(), listId = uid();
    stmts.push(
      c.env.DB.prepare("INSERT INTO workspaces (id, name) VALUES (?,?)").bind(wsId, `${body.name}'s Workspace`),
      c.env.DB.prepare("INSERT INTO memberships (workspace_id, user_id, role) VALUES (?,?,'owner')").bind(wsId, userId),
      c.env.DB.prepare("INSERT INTO spaces (id, workspace_id, name, position) VALUES (?,?,?,1000)").bind(spaceId, wsId, "General"),
      c.env.DB.prepare("INSERT INTO lists (id, space_id, workspace_id, name, position) VALUES (?,?,?,?,1000)").bind(listId, spaceId, wsId, "Tasks"),
      ...seedStatuses(c, listId),
    );
  }
  await c.env.DB.batch(stmts);
  // "dom" records which domain this session was issued for, so tightening the policy later ends old sessions.
  const token = await signJwt({ sub: userId, dom: domainOf(body.email), se: 0 }, c.env.JWT_SECRET);
  return c.json({ token, user: { id: userId, email: body.email, name: body.name } }, 201);
}

// ---------- emailed one-time codes ----------
/** Makes a challenge, emails the code, and returns what the browser needs to ask for it. The code is never stored, only its hash. */
async function startChallenge(
  c: AppCtx,
  o: { purpose: "login" | "register"; email: string; name: string; userId?: string; payload?: unknown },
): Promise<OtpChallenge> {
  // Per address and per IP, so nobody can use this to flood someone's inbox.
  await rateLimit(c, `otp-mail:${o.email}`, 6, 3600);
  await rateLimit(c, `otp-mail-ip:${clientIp(c)}`, 30, 3600);
  const challenge = newChallengeId();
  const code = newCode();
  const expires = new Date(Date.now() + OTP_TTL_MINUTES * 60_000).toISOString();
  await c.env.DB.batch([
    // A newer attempt replaces any older one for the same address and purpose.
    c.env.DB.prepare("DELETE FROM login_codes WHERE email = ? AND purpose = ?").bind(o.email, o.purpose),
    c.env.DB.prepare(
      "INSERT INTO login_codes (id, purpose, email, name, user_id, payload, code_hash, expires_at, sent_at) VALUES (?,?,?,?,?,?,?,?,?)",
    ).bind(challenge, o.purpose, o.email, o.name, o.userId ?? null, o.payload ? JSON.stringify(o.payload) : null, await hashCode(challenge, code), expires, now()),
  ]);
  await mailCode(c, challenge, o.email, o.name, o.purpose, code);
  const out: OtpChallenge = { otpRequired: true, challenge, email: maskEmail(o.email), expiresInMinutes: OTP_TTL_MINUTES };
  if (c.env.DEV_ALLOW_IP_HEADER === "1" && c.req.header("X-Test-Otp") === "1") out.devCode = code; // local tests only
  return out;
}

async function mailCode(c: AppCtx, challenge: string, email: string, name: string, purpose: "login" | "register", code: string) {
  try {
    await sendEmail(c.env, { to: email, toName: name, ...buildCodeEmail({ recipientName: name, code, minutes: OTP_TTL_MINUTES, purpose }) });
  } catch (e) {
    console.error("sign-in code email failed:", (e as Error).message);
    await c.env.DB.prepare("DELETE FROM login_codes WHERE id = ?").bind(challenge).run();
    throw new HTTPException(503, { message: "We could not email your code just now. Please try again in a minute." });
  }
}

// Step two of sign-in and sign-up: check the code. Every try is counted before it is checked, in one atomic step, so
// parallel guesses cannot beat the limit; after five wrong tries the challenge is dead.
app.post("/api/auth/verify", async (c: AppCtx) => {
  await rateLimit(c, `otp-verify-ip:${clientIp(c)}`, 60, 900);
  const body = await parse(c, verifyCodeSchema);
  const dead = new HTTPException(400, { message: "This code has expired or was entered wrongly too many times. Start again." });
  const row = await c.env.DB.prepare(
    "UPDATE login_codes SET attempts = attempts + 1 WHERE id = ?1 AND expires_at > ?2 AND attempts < ?3 RETURNING *",
  ).bind(body.challenge, now(), OTP_MAX_ATTEMPTS).first<any>();
  if (!row) throw dead;
  if (!safeEqual(await hashCode(body.challenge, body.code), row.code_hash)) {
    const left = OTP_MAX_ATTEMPTS - row.attempts;
    throw new HTTPException(400, { message: left > 0 ? `That code is not right. ${left} ${left === 1 ? "try" : "tries"} left.` : "That code is not right, and there are no tries left. Start again." });
  }
  // Use it up in one step: only one request can ever win this, so a code cannot be used twice.
  const used = await c.env.DB.prepare("DELETE FROM login_codes WHERE id = ? RETURNING id").bind(body.challenge).first();
  if (!used) throw dead;

  if (row.purpose === "register") {
    requireAllowedDomain(c.env, row.email);
    const p = JSON.parse(row.payload ?? "{}") as { passwordHash?: string; inviteToken?: string | null };
    if (!p.passwordHash) throw dead;
    return createAccount(c, { email: row.email, name: row.name, passwordHash: p.passwordHash, inviteToken: p.inviteToken });
  }
  const u = await c.env.DB.prepare("SELECT id, email, name, session_epoch FROM users WHERE id = ?").bind(row.user_id).first<any>();
  if (!u) throw dead;
  requireAllowedDomain(c.env, u.email);
  const token = await signJwt({ sub: u.id, dom: domainOf(u.email), se: u.session_epoch }, c.env.JWT_SECRET);
  return c.json({ token, user: { id: u.id, email: u.email, name: u.name } });
});

// "Send a new code": at most 3 times per challenge and 30 seconds apart; a new code resets the try counter.
app.post("/api/auth/resend", async (c: AppCtx) => {
  await rateLimit(c, `otp-resend-ip:${clientIp(c)}`, 20, 3600);
  const body = await parse(c, resendCodeSchema);
  const row = await c.env.DB.prepare("SELECT * FROM login_codes WHERE id = ? AND expires_at > ?").bind(body.challenge, now()).first<any>();
  if (!row) throw new HTTPException(400, { message: "This sign-in has expired. Start again." });
  if (row.resends >= OTP_MAX_RESENDS) throw new HTTPException(400, { message: "A new code was already sent several times. Start again." });
  const wait = OTP_RESEND_GAP_SEC - Math.floor((Date.now() - Date.parse(row.sent_at)) / 1000);
  if (wait > 0) throw new HTTPException(429, { message: `Please wait ${wait} seconds before asking for another code.` });
  await rateLimit(c, `otp-mail:${row.email}`, 6, 3600);
  const code = newCode();
  const expires = new Date(Date.now() + OTP_TTL_MINUTES * 60_000).toISOString();
  await c.env.DB.prepare("UPDATE login_codes SET code_hash = ?, expires_at = ?, sent_at = ?, attempts = 0, resends = resends + 1 WHERE id = ?")
    .bind(await hashCode(body.challenge, code), expires, now(), body.challenge).run();
  await mailCode(c, body.challenge, row.email, row.name, row.purpose, code);
  const out: { ok: true; expiresInMinutes: number; devCode?: string } = { ok: true, expiresInMinutes: OTP_TTL_MINUTES };
  if (c.env.DEV_ALLOW_IP_HEADER === "1" && c.req.header("X-Test-Otp") === "1") out.devCode = code;
  return c.json(out);
});

app.post("/api/auth/login", async (c: AppCtx) => {
  const body = await parse(c, loginSchema);
  requireAllowedDomain(c.env, body.email);
  // Per-account limit slows password guessing; per-IP limit slows spraying many accounts.
  await rateLimit(c, `login:${clientIp(c)}:${body.email}`, 8, 900);
  await rateLimit(c, `login-ip:${clientIp(c)}`, 40, 900);
  const u = await c.env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(body.email).first<any>();
  // Always run a hash to keep timing similar whether or not the user exists.
  const ok = u ? await verifyPassword(body.password, u.password_hash) : (await hashPassword(body.password), false);
  if (!u || !ok) throw new HTTPException(401, { message: "Incorrect email or password" });
  // Right password: now prove the inbox too. (Wrong passwords never send an email, so this cannot be used to spam anyone.)
  if (otpRequired(c)) return c.json(await startChallenge(c, { purpose: "login", email: u.email, name: u.name, userId: u.id }));
  const token = await signJwt({ sub: u.id, dom: domainOf(u.email), se: u.session_epoch }, c.env.JWT_SECRET);
  return c.json({ token, user: { id: u.id, email: u.email, name: u.name } });
});

// ---------- password reset ----------
const resetLink = (c: AppCtx, token: string) => `${(c.env.APP_URL ?? new URL(c.req.url).origin).replace(/\/$/, "")}/reset-password?token=${token}`;

/** Replace any earlier reset links for this person with one new link. Returns the raw token (only its hash is stored). */
async function issueResetToken(env: Env, userId: string, createdBy: string | null): Promise<string> {
  const token = newResetToken();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM password_resets WHERE user_id = ?").bind(userId),
    env.DB.prepare("INSERT INTO password_resets (id, user_id, token_hash, expires_at, created_by) VALUES (?,?,?,?,?)").bind(uid(), userId, await sha256Hex(token), resetExpiry(), createdBy),
  ]);
  return token;
}

// "Forgot password": always answers the same way, so it cannot be used to find out who has an account, and the
// work happens after the reply so the timing does not give it away either.
app.post("/api/auth/forgot", async (c: AppCtx) => {
  const body = await parse(c, forgotSchema);
  await rateLimit(c, `forgot-ip:${clientIp(c)}`, 10, 3600);
  await rateLimit(c, `forgot:${body.email}`, 3, 3600);
  const work = (async () => {
    if (!emailConfigured(c.env) || !emailDomainAllowed(body.email, allowedDomains(c.env))) return;
    const u = await c.env.DB.prepare("SELECT id, name, email FROM users WHERE email = ?").bind(body.email).first<any>();
    if (!u) return;
    const token = await issueResetToken(c.env, u.id, null);
    const mail = buildResetEmail({ recipientName: u.name, link: resetLink(c, token), minutes: RESET_TTL_MINUTES, appUrl: c.env.APP_URL ?? new URL(c.req.url).origin });
    await sendEmail(c.env, { to: u.email, toName: u.name, ...mail });
  })().catch((e) => console.error("password reset email failed:", (e as Error).message));
  try { c.executionCtx.waitUntil(work); } catch { await work; }
  return c.json({ ok: true, message: "If an account exists for that address and email is set up, a reset link has been sent. It expires in 1 hour." });
});

// Using a reset link: it works once, sets the new password, and ends every existing session for the account.
app.post("/api/auth/reset", async (c: AppCtx) => {
  await rateLimit(c, `reset-ip:${clientIp(c)}`, 20, 3600);
  const body = await parse(c, resetSchema);
  const invalid = new HTTPException(400, { message: "This reset link is invalid or has expired. Ask for a new one." });
  if (!plausibleToken(body.token)) throw invalid;
  // Claim the token in one atomic step so it can never be used twice, even by two simultaneous requests.
  const claimed = await c.env.DB.prepare("DELETE FROM password_resets WHERE token_hash = ? AND expires_at > ? RETURNING user_id")
    .bind(await sha256Hex(body.token), new Date().toISOString()).first<{ user_id: string }>();
  if (!claimed) throw invalid;
  const u = await c.env.DB.prepare("SELECT id, email, name FROM users WHERE id = ?").bind(claimed.user_id).first<any>();
  if (!u) throw invalid;
  requireAllowedDomain(c.env, u.email);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE users SET password_hash = ?, session_epoch = session_epoch + 1 WHERE id = ?").bind(await hashPassword(body.password), u.id),
    c.env.DB.prepare("DELETE FROM password_resets WHERE user_id = ?").bind(u.id),
  ]);
  await revokeAllConnections(c.env, u.id);
  await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE user_id = ?").bind(u.id).run();
  const fresh = await c.env.DB.prepare("SELECT session_epoch FROM users WHERE id = ?").bind(u.id).first<{ session_epoch: number }>();
  const token = await signJwt({ sub: u.id, dom: domainOf(u.email), se: fresh!.session_epoch }, c.env.JWT_SECRET);
  return c.json({ token, user: { id: u.id, email: u.email, name: u.name } });
});

// Everything below requires a valid token.
app.use("/api/*", async (c, next) => {
  if (c.req.path === "/api/health" || c.req.path.startsWith("/api/auth/")) return next();
  const header = c.req.header("Authorization") ?? "";
  let token = header.startsWith("Bearer ") ? header.slice(7) : "";
  // Browsers cannot set headers on a WebSocket, so the live connection carries the token as a sub-protocol
  // ("bearer", <token>) instead of in the URL, which keeps it out of logs and history.
  if (!token && c.req.path.endsWith("/live") && c.req.header("Upgrade")?.toLowerCase() === "websocket") {
    const parts = (c.req.header("Sec-WebSocket-Protocol") ?? "").split(",").map((s) => s.trim());
    if (parts[0] === "bearer" && parts[1]) token = parts[1];
  }
  const payload = token ? await verifyJwt(token, c.env.JWT_SECRET) : null;
  if (!payload || typeof payload.sub !== "string") throw new HTTPException(401, { message: "Please sign in" });
  // With a domain policy, a session must have been issued for an allowed domain (older sessions have no "dom" and end here).
  const allowed = allowedDomains(c.env);
  if (allowed.length && !(typeof payload.dom === "string" && allowed.includes(payload.dom))) throw new HTTPException(401, { message: "Please sign in again" });
  // A session is only valid while its "epoch" matches the account's. A password change, a reset or "sign out everywhere"
  // moves the account's epoch on, which ends every older session at once. Sessions from before epochs existed count as 0.
  const acct = await c.env.DB.prepare("SELECT session_epoch FROM users WHERE id = ?").bind(payload.sub).first<{ session_epoch: number }>();
  if (!acct || (typeof payload.se === "number" ? payload.se : 0) !== acct.session_epoch) throw new HTTPException(401, { message: "Please sign in again" });
  c.set("userId", payload.sub);
  await next();
});

app.get("/api/me", async (c: AppCtx) => {
  const row = await one<any>(c, "SELECT id, email, name, email_mode, onboarding_tour_at, onboarding_hidden_at FROM users WHERE id = ?", c.get("userId"));
  const { results } = await c.env.DB.prepare(
    "SELECT w.id, w.name, m.role, w.timezone FROM memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = ? ORDER BY w.name",
  ).bind(row.id).all();
  return c.json({
    user: { id: row.id, email: row.email, name: row.name },
    workspaces: results,
    email: { mode: row.email_mode as EmailMode, available: emailConfigured(c.env) },
    onboarding: { tourSeen: !!row.onboarding_tour_at, checklistHidden: !!row.onboarding_hidden_at },
  });
});

// First-time-user onboarding: remember that the welcome tour was seen / that the checklist was hidden (or brought back).
app.put("/api/me/onboarding", async (c: AppCtx) => {
  const b = await parse(c, onboardingSchema);
  const me = c.get("userId");
  if (b.tourSeen !== undefined) {
    await c.env.DB.prepare("UPDATE users SET onboarding_tour_at = CASE WHEN ?1 = 1 THEN COALESCE(onboarding_tour_at, datetime('now')) ELSE NULL END WHERE id = ?2").bind(b.tourSeen ? 1 : 0, me).run();
  }
  if (b.checklistHidden !== undefined) {
    await c.env.DB.prepare("UPDATE users SET onboarding_hidden_at = CASE WHEN ?1 = 1 THEN COALESCE(onboarding_hidden_at, datetime('now')) ELSE NULL END WHERE id = ?2").bind(b.checklistHidden ? 1 : 0, me).run();
  }
  const row = await one<any>(c, "SELECT onboarding_tour_at, onboarding_hidden_at FROM users WHERE id = ?", me);
  return c.json({ tourSeen: !!row.onboarding_tour_at, checklistHidden: !!row.onboarding_hidden_at });
});

// What the person has already done in this workspace, so the getting-started checklist ticks itself off.
app.get("/api/workspaces/:wid/onboarding", async (c: AppCtx) => {
  const wid = param(c, "wid");
  await need(c, wid, "member");
  const me = c.get("userId");
  const r = await one<any>(
    c,
    `SELECT
       EXISTS (SELECT 1 FROM tasks WHERE workspace_id = ?1 AND created_by = ?2) AS created_task,
       EXISTS (SELECT 1 FROM comments WHERE workspace_id = ?1 AND author_id = ?2) AS commented,
       EXISTS (SELECT 1 FROM tasks t WHERE t.workspace_id = ?1 AND t.completed_at IS NOT NULL
               AND (t.created_by = ?2 OR EXISTS (SELECT 1 FROM task_assignees a WHERE a.task_id = t.id AND a.user_id = ?2))) AS finished_task,
       (SELECT email_mode FROM users WHERE id = ?2) AS email_mode`,
    wid, me,
  );
  return c.json({ createdTask: !!r.created_task, commented: !!r.commented, finishedTask: !!r.finished_task, emailOn: r.email_mode !== "off" });
});

app.put("/api/me/email", async (c: AppCtx) => {
  const { mode } = await parse(c, emailPrefsSchema);
  const u = await one<any>(c, "SELECT email_mode FROM users WHERE id = ?", c.get("userId"));
  if (mode !== "off" && !emailConfigured(c.env)) throw new HTTPException(400, { message: "Email is not set up on this server yet. Ask an admin to enable it." });
  // Only notifications created after opting in are ever emailed.
  await c.env.DB.prepare(
    "UPDATE users SET email_mode = ?1, email_enabled_at = CASE WHEN ?2 = 'off' AND ?1 != 'off' THEN datetime('now') ELSE email_enabled_at END WHERE id = ?3",
  ).bind(mode, u.email_mode, c.get("userId")).run();
  return c.json({ mode, available: emailConfigured(c.env) });
});

// Local development only: read back what the "log" provider recorded for the signed-in user.
// Everything in the workspace as one CSV file. Admins only, rate limited, and recorded in the activity log. Archived spaces
// and lists are left out. (Exporting one list is done in the browser from the tasks it is already allowed to see.)
const MAX_EXPORT_ROWS = 50_000;
app.get("/api/workspaces/:wid/export.csv", async (c: AppCtx) => {
  const wid = param(c, "wid");
  await need(c, wid, "admin");
  await rateLimit(c, `export:${c.get("userId")}`, 10, 3600);
  const { results } = await c.env.DB.prepare(
    `SELECT t.id, t.title, t.description, t.priority, t.start_date, t.due_date, t.parent_id, t.estimate_min, t.created_at, t.completed_at,
       sp.name AS space_name, l.name AS list_name, st.name AS status_name,
       (SELECT group_concat(u.name, '; ') FROM task_assignees ta JOIN users u ON u.id = ta.user_id WHERE ta.task_id = t.id) AS assignees,
       (SELECT group_concat(tg.name, '; ') FROM task_tags tt JOIN tags tg ON tg.id = tt.tag_id WHERE tt.task_id = t.id) AS tag_names,
       (SELECT COALESCE(SUM(duration_sec), 0) FROM time_entries WHERE task_id = t.id) AS tracked_sec
     FROM tasks t
     JOIN lists l ON l.id = t.list_id JOIN spaces sp ON sp.id = l.space_id JOIN statuses st ON st.id = t.status_id
     WHERE l.workspace_id = ?1 AND l.archived_at IS NULL AND sp.archived_at IS NULL
     ORDER BY sp.position, l.position, t.parent_id IS NOT NULL, t.position
     LIMIT ?2`,
  ).bind(wid, MAX_EXPORT_ROWS + 1).all<any>();
  if (results.length > MAX_EXPORT_ROWS) throw new HTTPException(413, { message: `This workspace has more than ${MAX_EXPORT_ROWS.toLocaleString("en-US")} tasks. Export one list at a time instead.` });
  const rows = [["Space", "List", ...EXPORT_HEADERS] as (string | number | null)[]];
  for (const r of results) {
    rows.push([
      r.space_name, r.list_name, r.id, r.title, r.description, r.status_name, r.priority, r.assignees, r.tag_names,
      r.start_date, r.due_date, r.parent_id, r.estimate_min, Math.round(r.tracked_sec / 60), r.created_at, r.completed_at,
    ]);
  }
  await logActivity(c, wid, "workspace", wid, "exported", { tasks: results.length }).run();
  const ws = await c.env.DB.prepare("SELECT name FROM workspaces WHERE id = ?").bind(wid).first<{ name: string }>();
  return new Response(toCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": contentDisposition(exportFileName(ws?.name ?? "workspace")),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
});

// Full backup: everything in the workspace as one JSON file, for safekeeping or moving elsewhere. Admins only, 3 an hour,
// logged. One batch of read-only queries, each scoped to this workspace. Secrets, personal inboxes, other people's private
// saved views and attachment file bytes are left out (attachments are listed by name, size and type).
const BACKUP_SQL: Record<BackupSection, string> = {
  members: "SELECT u.id, u.name, u.email, m.role, u.created_at FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?1 ORDER BY u.name",
  guestSpaces: "SELECT user_id, space_id FROM guest_spaces WHERE workspace_id = ?1",
  spaces: "SELECT * FROM spaces WHERE workspace_id = ?1 ORDER BY position",
  lists: "SELECT * FROM lists WHERE workspace_id = ?1 ORDER BY space_id, position",
  statuses: "SELECT s.* FROM statuses s JOIN lists l ON l.id = s.list_id WHERE l.workspace_id = ?1 ORDER BY s.list_id, s.position",
  customFields: "SELECT f.* FROM custom_fields f JOIN lists l ON l.id = f.list_id WHERE l.workspace_id = ?1 ORDER BY f.list_id, f.position",
  tags: "SELECT * FROM tags WHERE workspace_id = ?1 ORDER BY name",
  tasks: "SELECT * FROM tasks WHERE workspace_id = ?1 ORDER BY list_id, parent_id IS NOT NULL, position",
  taskAssignees: "SELECT x.* FROM task_assignees x JOIN tasks t ON t.id = x.task_id WHERE t.workspace_id = ?1",
  taskTags: "SELECT x.* FROM task_tags x JOIN tasks t ON t.id = x.task_id WHERE t.workspace_id = ?1",
  taskWatchers: "SELECT x.* FROM task_watchers x JOIN tasks t ON t.id = x.task_id WHERE t.workspace_id = ?1",
  taskDependencies: "SELECT x.* FROM task_dependencies x JOIN tasks t ON t.id = x.task_id WHERE t.workspace_id = ?1",
  checklistItems: "SELECT x.* FROM checklist_items x JOIN tasks t ON t.id = x.task_id WHERE t.workspace_id = ?1 ORDER BY x.task_id, x.position",
  customFieldValues: "SELECT x.* FROM custom_field_values x JOIN tasks t ON t.id = x.task_id WHERE t.workspace_id = ?1",
  comments: "SELECT * FROM comments WHERE workspace_id = ?1 ORDER BY created_at",
  commentMentions: "SELECT x.* FROM comment_mentions x JOIN comments c ON c.id = x.comment_id WHERE c.workspace_id = ?1",
  timeEntries: "SELECT * FROM time_entries WHERE workspace_id = ?1 ORDER BY started_at",
  docs: "SELECT * FROM docs WHERE workspace_id = ?1 ORDER BY created_at",
  taskDocs: "SELECT x.* FROM task_docs x JOIN docs d ON d.id = x.doc_id WHERE d.workspace_id = ?1",
  savedViews: "SELECT * FROM saved_views WHERE workspace_id = ?1 AND (shared = 1 OR owner_id = ?2)",
  automations: "SELECT * FROM automations WHERE workspace_id = ?1",
  templates: "SELECT * FROM templates WHERE workspace_id = ?1",
  attachments: "SELECT id, task_id, uploader_id, name, mime, kind, size, created_at FROM attachments WHERE workspace_id = ?1",
  activity: "SELECT id, actor_id, entity_type, entity_id, action, detail, created_at FROM activity_events WHERE workspace_id = ?1 ORDER BY created_at",
};
/** Columns that hold JSON as text are written out as real JSON. */
const JSON_COLUMNS = new Set(["options", "config", "data", "detail"]);
const MAX_BACKUP_TASKS = 50_000;

app.get("/api/workspaces/:wid/backup.json", async (c: AppCtx) => {
  const wid = param(c, "wid");
  await need(c, wid, "admin");
  await rateLimit(c, `backup:${c.get("userId")}`, 3, 3600);
  const ws = await one<{ id: string; name: string; created_at: string }>(c, "SELECT id, name, created_at FROM workspaces WHERE id = ?", wid);
  const count = await c.env.DB.prepare("SELECT count(*) AS n FROM tasks WHERE workspace_id = ?").bind(wid).first<{ n: number }>();
  if ((count?.n ?? 0) > MAX_BACKUP_TASKS) throw new HTTPException(413, { message: `This workspace has more than ${MAX_BACKUP_TASKS.toLocaleString("en-US")} tasks, which is too large for one backup file. Use the CSV exports instead.` });
  const results = await c.env.DB.batch(BACKUP_SECTIONS.map((s) => BACKUP_SQL[s].includes("?2") ? c.env.DB.prepare(BACKUP_SQL[s]).bind(wid, c.get("userId")) : c.env.DB.prepare(BACKUP_SQL[s]).bind(wid)));
  const sections: Record<string, unknown[]> = {};
  const counts: Record<string, number> = {};
  BACKUP_SECTIONS.forEach((s, i) => {
    sections[s] = (results[i].results as Record<string, unknown>[]).map((row) => {
      for (const k of Object.keys(row)) {
        if (JSON_COLUMNS.has(k) && typeof row[k] === "string") { try { row[k] = JSON.parse(row[k] as string); } catch { /* keep as text */ } }
      }
      return row;
    });
    counts[s] = sections[s].length;
  });
  await logActivity(c, wid, "workspace", wid, "backed_up", counts).run();
  const body = JSON.stringify({
    format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: now(), exportedBy: c.get("userId"),
    workspace: ws, counts,
    note: "Passwords, invite links, sign-in codes, personal notifications and attachment file contents are not included.",
    ...sections,
    complete: true,
  }, null, 1);
  return new Response(body, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": contentDisposition(exportFileName(`${ws.name} backup`, new Date(), "json")),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
});

app.get("/api/dev/emails", async (c: AppCtx) => {
  if (c.env.DEV_ALLOW_IP_HEADER !== "1") throw new HTTPException(404, { message: "Not found" });
  const me = await one<any>(c, "SELECT email FROM users WHERE id = ?", c.get("userId"));
  const { results } = await c.env.DB.prepare("SELECT subject, body_text, created_at FROM email_log WHERE to_email = ? ORDER BY created_at DESC, rowid DESC LIMIT 50").bind(me.email).all();
  return c.json({ emails: results });
});

app.post("/api/me/password", async (c: AppCtx) => {
  await rateLimit(c, `pwchange:${c.get("userId")}`, 5, 900);
  const b = await parse(c, changePasswordSchema);
  const u = await one<any>(c, "SELECT email, password_hash, session_epoch FROM users WHERE id = ?", c.get("userId"));
  if (!(await verifyPassword(b.currentPassword, u.password_hash))) throw new HTTPException(400, { message: "Current password is incorrect" });
  // Changing the password ends every other session (a stolen session stops working); this device gets a fresh one.
  const epoch = u.session_epoch + 1;
  await c.env.DB.prepare("UPDATE users SET password_hash = ?, session_epoch = ? WHERE id = ?").bind(await hashPassword(b.newPassword), epoch, c.get("userId")).run();
  await revokeAllConnections(c.env, c.get("userId"));
  await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE user_id = ?").bind(c.get("userId")).run();
  return c.json({ ok: true, token: await signJwt({ sub: c.get("userId"), dom: domainOf(u.email), se: epoch }, c.env.JWT_SECRET) });
});

// Ends this account's sessions on every device, including this one.
app.post("/api/me/sign-out-everywhere", async (c: AppCtx) => {
  await c.env.DB.prepare("UPDATE users SET session_epoch = session_epoch + 1 WHERE id = ?").bind(c.get("userId")).run();
  // Connected apps stop working at once (their session epoch no longer matches); take them off the list too.
  // Devices stop receiving pushes too, since a push shows task titles on the lock screen.
  await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE user_id = ?").bind(c.get("userId")).run();
  await revokeAllConnections(c.env, c.get("userId"));
  return c.json({ ok: true });
});

// ---------- Claude connector: approving and managing connections ----------
// Claude (or another MCP client) sends the person's browser to /authorize. The page that asks "Allow Claude to …?" is
// part of the web app (/connect), so it can use the person's normal sign-in, the emailed code included. The OAuth
// request itself never leaves the server: the browser carries only a one-time handle that is bound to it by a cookie.
/** The library's errors, recognised by name (see the type-only import above). */
const isAuthorizationError = (e: unknown): e is { description: string; redirectTo?: string } => (e as Error)?.name === "AuthorizationError";
const isCimdError = (e: unknown) => (e as Error)?.name === "CimdFetchError";

function connectorHelpers(c: AppCtx) {
  if (!c.env.OAUTH_PROVIDER || !c.env.OAUTH_KV) throw new HTTPException(503, { message: "Connecting apps is not set up on this server." });
  return c.env.OAUTH_PROVIDER;
}
const consentKey = async (handle: string) => `teampm-consent:${await sha256Hex(handle)}`;
const CONNECT_EXPIRED = "This request has expired or was already used. Start connecting again from Claude.";

async function revokeAllConnections(env: Env, userId: string) {
  if (!env.OAUTH_PROVIDER) return;
  try {
    const { items } = await env.OAUTH_PROVIDER.listUserGrants(userId, { limit: 100 });
    await Promise.all(items.map((g) => env.OAUTH_PROVIDER!.revokeGrant(g.id, userId)));
  } catch (e) {
    console.error("could not revoke connections:", (e as Error).message); // they still stop working: see mcp.ts
  }
}

app.get("/authorize", async (c: AppCtx) => {
  const oauth = connectorHelpers(c);
  try {
    const request = await oauth.parseAuthRequest(c.req.raw);
    const d = await oauth.describeConsent(request);
    const consent = await oauth.beginConsent(request);
    await c.env.OAUTH_KV!.put(await consentKey(consent.handle), JSON.stringify({
      clientName: d.clientName.slice(0, 100), clientDomain: d.clientDomain ?? null, redirectHost: d.redirectHost.slice(0, 200),
      loopback: d.redirectIsLoopback, scope: d.scope,
    }), { expirationTtl: 600 });
    const headers = new Headers(consent.headers);
    headers.set("Location", `/connect#${encodeURIComponent(consent.handle)}`);
    headers.set("Cache-Control", "no-store");
    return new Response(null, { status: 302, headers });
  } catch (e) {
    if (isAuthorizationError(e) && e.redirectTo) return Response.redirect(e.redirectTo, 302);
    if (isAuthorizationError(e) || isCimdError(e)) {
      return new Response(`Team PM could not start connecting this app: ${isAuthorizationError(e) ? e.description : "the app could not be verified"}.`,
        { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
    }
    throw e;
  }
});

// What the approval page shows: which app, where the access goes, what it asked for. Every string came from the app.
app.get("/api/oauth/consent/:handle", async (c: AppCtx) => {
  connectorHelpers(c);
  const v = await c.env.OAUTH_KV!.get(await consentKey(param(c, "handle")));
  if (!v) throw new HTTPException(404, { message: CONNECT_EXPIRED });
  return c.json(JSON.parse(v));
});

app.post("/api/oauth/consent", async (c: AppCtx) => {
  const oauth = connectorHelpers(c);
  const me = c.get("userId");
  await rateLimit(c, `consent:${me}`, 30, 3600);
  const b = await parse(c, connectConsentSchema);
  const key = await consentKey(b.handle);
  const saved = await c.env.OAUTH_KV!.get(key);
  if (!saved) throw new HTTPException(400, { message: CONNECT_EXPIRED });
  const info = JSON.parse(saved) as { clientName: string; scope: string[] };
  const out = (redirectTo: string, headers: Headers) => {
    for (const cookie of headers.getSetCookie()) c.header("Set-Cookie", cookie, { append: true });
    c.header("Cache-Control", "no-store");
    return c.json({ redirectTo });
  };
  try {
    if (!b.allow) {
      const denied = await oauth.denyConsent(c.req.raw, b.handle);
      await c.env.OAUTH_KV!.delete(key);
      return out(denied.redirectTo, denied.headers);
    }
    const u = await one<{ session_epoch: number; placeholder: number }>(c, "SELECT session_epoch, placeholder FROM users WHERE id = ?", me);
    const scope = ["read", ...(b.write ? ["write"] : []), ...(info.scope.includes("offline_access") ? ["offline_access"] : [])];
    const approved = await oauth.approveConsent(c.req.raw, b.handle, { scope });
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request, userId: me, scope,
      metadata: { label: info.clientName, access: b.write ? "write" : "read" },
      props: { userId: me, se: u.session_epoch },
    });
    await c.env.OAUTH_KV!.delete(key);
    return out(redirectTo, approved.headers);
  } catch (e) {
    if (isAuthorizationError(e)) throw new HTTPException(400, { message: CONNECT_EXPIRED });
    throw e;
  }
});

// ---------- push notifications ----------
const MAX_DEVICES = 10;

// The public key browsers need to subscribe, or null when push is not set up on this server.
app.get("/api/push/config", async (c: AppCtx) => {
  const v = await vapidFor(c.env);
  return c.json({ publicKey: v?.publicKey ?? null });
});

// This person's devices (no endpoints or keys: those stay on the server).
app.get("/api/push/subscriptions", async (c: AppCtx) => {
  const { results } = await c.env.DB.prepare("SELECT id, device, created_at, last_sent_at FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC").bind(c.get("userId")).all<any>();
  return c.json({ devices: results.map((r) => ({ id: r.id, device: r.device, createdAt: r.created_at, lastSentAt: r.last_sent_at })) });
});

app.post("/api/push/subscriptions", async (c: AppCtx) => {
  if (!pushConfigured(c.env)) throw new HTTPException(503, { message: "Push notifications are not set up on this server." });
  await rateLimit(c, `pushsub:${c.get("userId")}`, 30, 3600);
  const b = await parse(c, pushSubscriptionSchema);
  if (!pushEndpointAllowed(b.endpoint, c.env.PUSH_PROVIDER === "log")) throw new HTTPException(400, { message: "This browser's push service is not supported." });
  const me = c.get("userId");
  // A device belongs to whoever turned push on last: signing in as someone else on the same browser moves it to them.
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, device) VALUES (?,?,?,?,?,?)
       ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, device = excluded.device, failures = 0, created_at = datetime('now')`,
    ).bind(uid(), me, b.endpoint, b.keys.p256dh, b.keys.auth, (b.device ?? "").slice(0, 80)),
    // Keep the newest devices only.
    c.env.DB.prepare(`DELETE FROM push_subscriptions WHERE user_id = ?1 AND id NOT IN (SELECT id FROM push_subscriptions WHERE user_id = ?1 ORDER BY created_at DESC LIMIT ${MAX_DEVICES})`).bind(me),
  ]);
  return c.json({ ok: true }, 201);
});

// Turn push off for one device: by its endpoint (from that browser) or by id (from the device list).
app.post("/api/push/subscriptions/remove", async (c: AppCtx) => {
  const b = await parse(c, pushRemoveSchema);
  await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE user_id = ? AND (endpoint = ? OR id = ?)").bind(c.get("userId"), b.endpoint ?? "", b.id ?? "").run();
  return c.json({ ok: true });
});

// "Send a test notification" on the Account page.
app.post("/api/push/test", async (c: AppCtx) => {
  if (!pushConfigured(c.env)) throw new HTTPException(503, { message: "Push notifications are not set up on this server." });
  await rateLimit(c, `pushtest:${c.get("userId")}`, 10, 3600);
  const r = await pushToUser(c.env, c.get("userId"), { title: "Team PM", body: "Push notifications work on this device.", url: "/", tag: "test" }, MAX_DEVICES, "high");
  return c.json({ sent: r.sent, failed: r.failed });
});

// Local development only: what the "log" push provider recorded for the signed-in person.
app.get("/api/dev/pushes", async (c: AppCtx) => {
  if (c.env.DEV_ALLOW_IP_HEADER !== "1" || c.env.PUSH_PROVIDER !== "log") throw new HTTPException(404, { message: "Not found" });
  const { results } = await c.env.DB.prepare("SELECT title, body, url, bytes, created_at FROM push_log WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 50").bind(c.get("userId")).all();
  return c.json({ pushes: results });
});
app.post("/api/dev/push-reminders", async (c: AppCtx) => {
  if (c.env.DEV_ALLOW_IP_HEADER !== "1" || c.env.PUSH_PROVIDER !== "log") throw new HTTPException(404, { message: "Not found" });
  const at = c.req.query("at");
  return c.json({ requests: await runPushReminders(c.env, at ? new Date(at) : new Date()) });
});

// The apps this person has connected, so they can see and end them from the Account page.
app.get("/api/me/connections", async (c: AppCtx) => {
  const oauth = connectorHelpers(c);
  const { items } = await oauth.listUserGrants(c.get("userId"), { limit: 100 });
  return c.json({
    connections: items.map((g) => ({
      id: g.id, name: String(g.metadata?.label ?? "An app").slice(0, 100), canChange: g.scope.includes("write"),
      connectedAt: new Date(g.createdAt * 1000).toISOString(), expiresAt: g.expiresAt ? new Date(g.expiresAt * 1000).toISOString() : null,
    })),
  });
});

app.delete("/api/me/connections/:id", async (c: AppCtx) => {
  const oauth = connectorHelpers(c);
  const id = param(c, "id");
  const { items } = await oauth.listUserGrants(c.get("userId"), { limit: 100 });
  if (!items.some((g) => g.id === id)) throw new HTTPException(404, { message: "No such connection" });
  await oauth.revokeGrant(id, c.get("userId"));
  return c.json({ ok: true });
});

// An admin hands someone a one-time reset link (for when email is not set up, or the person cannot get their email).
// Whoever holds the link can set that account's password, so only owners may do this for admins and owners, and it is logged.
app.post("/api/workspaces/:wid/members/:userId/reset-link", async (c: AppCtx) => {
  const wid = param(c, "wid"), target = param(c, "userId");
  const role = await need(c, wid, "admin");
  await rateLimit(c, `resetlink:${c.get("userId")}`, 20, 3600);
  if (target === c.get("userId")) throw new HTTPException(400, { message: "Use Account, Change password for your own password." });
  const m = await one<{ role: Role; placeholder: number }>(c, "SELECT m.role, u.placeholder FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND m.user_id = ?", wid, target);
  // A reset link would turn a name into a sign-in; a real person joins through an invite and is then merged instead.
  if (m.placeholder) throw new HTTPException(400, { message: "This name has no account. Invite the person, then merge the name into their account." });
  if (RANK[m.role] >= RANK.admin && role !== "owner") throw new HTTPException(403, { message: "Only the owner can reset an admin's or owner's password." });
  const token = await issueResetToken(c.env, target, c.get("userId"));
  await logActivity(c, wid, "member", target, "reset_link_created").run();
  return c.json({ url: resetLink(c, token), expiresInMinutes: RESET_TTL_MINUTES }, 201);
});

// ---------- workspace, members, invites ----------
app.get("/api/workspaces/:wid/tree", async (c: AppCtx) => {
  const wid = param(c, "wid");
  const role = await need(c, wid);
  const gs = role === "guest" ? " AND space_id IN (SELECT space_id FROM guest_spaces WHERE user_id = ?2)" : "";
  const bindFor = (sql: string) => (role === "guest" ? c.env.DB.prepare(sql.replace("?", "?1")).bind(wid, c.get("userId")) : c.env.DB.prepare(sql).bind(wid));
  const [spaces, lists] = await c.env.DB.batch([
    bindFor(`SELECT * FROM spaces WHERE workspace_id = ? AND archived_at IS NULL${gs.replace("space_id", "id")} ORDER BY position`),
    bindFor(`SELECT * FROM lists WHERE workspace_id = ? AND archived_at IS NULL${gs} ORDER BY position`),
  ]);
  const tree = (spaces.results as any[]).map((s) => ({
    id: s.id, name: s.name, color: s.color, position: s.position,
    lists: (lists.results as any[]).filter((l) => l.space_id === s.id).map(mapList),
  }));
  return c.json({ spaces: tree });
});

// Workspace settings: its name and time zone. Only the owner can change them, since everyone in it is affected.
app.patch("/api/workspaces/:wid", async (c: AppCtx) => {
  const wid = param(c, "wid");
  const role = await need(c, wid);
  if (role !== "owner") throw new HTTPException(403, { message: "Only the owner can change the workspace settings" });
  const body = await parse(c, updateWorkspaceSchema);
  const ws = await one<{ name: string; timezone: string }>(c, "SELECT name, timezone FROM workspaces WHERE id = ?", wid);
  const name = body.name ?? ws.name, timezone = body.timezone ?? ws.timezone;
  const stmts: D1PreparedStatement[] = [];
  if (name !== ws.name) stmts.push(logActivity(c, wid, "workspace", wid, "renamed", { from: ws.name, to: name }));
  if (timezone !== ws.timezone) stmts.push(logActivity(c, wid, "workspace", wid, "timezone_changed", { from: ws.timezone, to: timezone }));
  if (stmts.length) await c.env.DB.batch([c.env.DB.prepare("UPDATE workspaces SET name = ?, timezone = ? WHERE id = ?").bind(name, timezone, wid), ...stmts]);
  return c.json({ id: wid, name, timezone });
});

app.get("/api/workspaces/:wid/members", async (c: AppCtx) => {
  const wid = param(c, "wid");
  const role = await need(c, wid);
  const { results } = await c.env.DB.prepare(
    "SELECT u.id AS userId, u.name, u.email, m.role, u.placeholder FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY u.name",
  ).bind(wid).all<any>();
  // Guests can see names (to read assignees) but not other people's email addresses.
  const members: Member[] = results.map((m) => ({
    userId: m.userId, name: m.name, role: m.role, placeholder: !!m.placeholder,
    email: m.placeholder || (role === "guest" && m.userId !== c.get("userId")) ? "" : m.email,
  }));
  return c.json({ members });
});

// ---------- name-only people (assignees without an account) ----------
const MAX_PLACEHOLDERS = 200;

async function placeholderIn(c: AppCtx, wid: string, userId: string) {
  const p = await c.env.DB.prepare(
    "SELECT u.id, u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND m.user_id = ? AND u.placeholder = 1",
  ).bind(wid, userId).first<{ id: string; name: string }>();
  if (!p) throw new HTTPException(404, { message: "No such name-only person" });
  return p;
}

async function nameTaken(c: AppCtx, wid: string, name: string, except = "") {
  const r = await c.env.DB.prepare(
    "SELECT 1 AS x FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND lower(u.name) = lower(?) AND u.id != ?",
  ).bind(wid, name, except).first();
  if (r) throw new HTTPException(409, { message: `Someone called "${name}" is already in this workspace.` });
}

// Any member can add a name so work can be assigned to someone who has no account yet.
app.post("/api/workspaces/:wid/people", async (c: AppCtx) => {
  const wid = param(c, "wid");
  await need(c, wid, "member");
  await rateLimit(c, `people:${c.get("userId")}`, 60, 3600);
  const { name } = await parse(c, personNameSchema);
  await nameTaken(c, wid, name);
  const count = await one<{ n: number }>(c,
    "SELECT count(*) AS n FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND u.placeholder = 1", wid);
  if (count.n >= MAX_PLACEHOLDERS) throw new HTTPException(400, { message: `A workspace can have up to ${MAX_PLACEHOLDERS} name-only people.` });
  const id = uid();
  // "placeholder:<id>" is not an email address, so it can never be typed into sign-in, sign-up or password reset,
  // and "!" is not a password hash, so it never verifies.
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO users (id, email, name, password_hash, placeholder) VALUES (?,?,?,?,1)").bind(id, `placeholder:${id}`, name, "!"),
    c.env.DB.prepare("INSERT INTO memberships (workspace_id, user_id, role) VALUES (?,?,'member')").bind(wid, id),
    logActivity(c, wid, "member", id, "placeholder_added", { name }),
  ]);
  const member: Member = { userId: id, name, email: "", role: "member", placeholder: true };
  return c.json(member, 201);
});

app.patch("/api/workspaces/:wid/people/:userId", async (c: AppCtx) => {
  const wid = param(c, "wid"), target = param(c, "userId");
  await need(c, wid, "member");
  const p = await placeholderIn(c, wid, target);
  const { name } = await parse(c, personNameSchema);
  await nameTaken(c, wid, name, target);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE users SET name = ? WHERE id = ? AND placeholder = 1").bind(name, target),
    logActivity(c, wid, "member", target, "placeholder_renamed", { from: p.name, to: name }),
  ]);
  return c.json({ ok: true });
});

// When the person joins for real, an admin hands everything assigned to the name over to their account.
app.post("/api/workspaces/:wid/people/:userId/merge", async (c: AppCtx) => {
  const wid = param(c, "wid"), target = param(c, "userId");
  await need(c, wid, "admin");
  const p = await placeholderIn(c, wid, target);
  const { intoUserId } = await parse(c, mergePersonSchema);
  const into = await c.env.DB.prepare(
    "SELECT u.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND m.user_id = ? AND u.placeholder = 0 AND m.role != 'guest'",
  ).bind(wid, intoUserId).first();
  if (!into) throw new HTTPException(400, { message: "Choose a member or admin with an account." });
  const mine = "SELECT id FROM tasks WHERE workspace_id = ?3";
  await c.env.DB.batch([
    c.env.DB.prepare(`INSERT OR IGNORE INTO task_assignees (task_id, user_id) SELECT task_id, ?2 FROM task_assignees WHERE user_id = ?1 AND task_id IN (${mine})`).bind(target, intoUserId, wid),
    c.env.DB.prepare(`INSERT OR IGNORE INTO task_watchers (task_id, user_id) SELECT task_id, ?2 FROM task_watchers WHERE user_id = ?1 AND task_id IN (${mine})`).bind(target, intoUserId, wid),
    c.env.DB.prepare("UPDATE automations SET action_value = ?2 WHERE action_type = 'assign_user' AND action_value = ?1 AND workspace_id = ?3").bind(target, intoUserId, wid),
    c.env.DB.prepare("DELETE FROM users WHERE id = ? AND placeholder = 1").bind(target),
    logActivity(c, wid, "member", target, "placeholder_merged", { name: p.name, into: intoUserId }),
  ]);
  return c.json({ ok: true });
});

app.patch("/api/workspaces/:wid/members/:userId", async (c: AppCtx) => {
  const wid = param(c, "wid"), target = param(c, "userId");
  const role = await need(c, wid, "admin");
  const { role: newRole } = await parse(c, updateMemberSchema);
  const current = await one<{ role: Role; placeholder: number }>(c, "SELECT m.role, u.placeholder FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND m.user_id = ?", wid, target);
  if (current.placeholder) throw new HTTPException(400, { message: "A name without an account has no role." });
  if (current.role === "owner" || newRole === "owner") throw new HTTPException(400, { message: "Ownership cannot be changed here" });
  if (role !== "owner" && RANK[newRole] >= RANK.admin) throw new HTTPException(403, { message: "Only the owner can grant admin" });
  // Peers cannot demote or lock out each other: changing an admin is the owner's call.
  if (role !== "owner" && RANK[current.role] >= RANK.admin) throw new HTTPException(403, { message: "Only the owner can change an admin's role" });
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE memberships SET role = ? WHERE workspace_id = ? AND user_id = ?").bind(newRole, wid, target),
    logActivity(c, wid, "member", target, "role_changed", { role: newRole }),
  ]);
  return c.json({ ok: true });
});

app.delete("/api/workspaces/:wid/members/:userId", async (c: AppCtx) => {
  const wid = param(c, "wid"), target = param(c, "userId");
  const role = await need(c, wid, "admin");
  const current = await one<{ role: Role }>(c, "SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?", wid, target);
  if (current.role === "owner") throw new HTTPException(400, { message: "The owner cannot be removed" });
  if (role !== "owner" && RANK[current.role] >= RANK.admin) throw new HTTPException(403, { message: "Only the owner can remove an admin" });
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM task_assignees WHERE user_id = ? AND task_id IN (SELECT id FROM tasks WHERE workspace_id = ?)").bind(target, wid),
    c.env.DB.prepare("DELETE FROM memberships WHERE workspace_id = ? AND user_id = ?").bind(wid, target),
    // A name-only person belongs to this workspace alone, so removing them removes them entirely.
    c.env.DB.prepare("DELETE FROM users WHERE id = ? AND placeholder = 1").bind(target),
    logActivity(c, wid, "member", target, "removed"),
  ]);
  return c.json({ ok: true });
});

app.post("/api/workspaces/:wid/invites", async (c: AppCtx) => {
  const wid = param(c, "wid");
  const viewerRole = await need(c, wid, "admin");
  const { role, singleUse } = await parse(c, createInviteSchema);
  // An admin invite is a way to create a new admin, so it follows the same rule as promoting someone: owner only.
  if (role === "admin" && viewerRole !== "owner") throw new HTTPException(403, { message: "Only the owner can invite an admin" });
  const token = uid().replace(/-/g, "") + uid().replace(/-/g, "").slice(0, 8);
  // A link that creates an admin is the most dangerous one to leave lying around, so it lives for a day, not a week.
  const expires = new Date(Date.now() + (role === "admin" ? 1 : 7) * 864e5).toISOString();
  // Keep a tidy list: an admin can have only so many open links at once.
  const open = await one<{ n: number }>(c, "SELECT count(*) AS n FROM invites WHERE workspace_id = ? AND expires_at > ?", wid, now());
  if (open.n >= MAX_OPEN_INVITES) throw new HTTPException(400, { message: `There are already ${MAX_OPEN_INVITES} open invite links. Revoke some you no longer need.` });
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO invites (token, workspace_id, role, created_by, expires_at, max_uses) VALUES (?,?,?,?,?,?)")
      .bind(token, wid, role, c.get("userId"), expires, singleUse ? 1 : null),
    logActivity(c, wid, "invite", token.slice(0, 8), "created", { role, singleUse }),
  ]);
  return c.json({ token, role, expiresAt: expires, singleUse }, 201);
});

const MAX_OPEN_INVITES = 50;
const EMAIL_INVITE_DAYS = 7;
const appUrlOf = (c: AppCtx) => (c.env.APP_URL ?? new URL(c.req.url).origin).replace(/\/$/, "");

// Add someone by email. The owner can add admins, members and guests; an admin can add members and guests.
// Someone who already has an account is added at once; anyone else gets a single-use invite that only works for their
// address. Either way they are emailed. If the email cannot be sent, the link comes back so it can be shared by hand.
app.post("/api/workspaces/:wid/members/add", async (c: AppCtx) => {
  const wid = param(c, "wid");
  const viewerRole = await need(c, wid, "admin");
  await rateLimit(c, `addmember:${c.get("userId")}`, 60, 3600);
  const { email, name, role } = await parse(c, addMemberSchema);
  if (role === "admin" && viewerRole !== "owner") throw new HTTPException(403, { message: "Only the owner can add an admin" });
  requireAllowedDomain(c.env, email);
  const ws = await one<{ name: string }>(c, "SELECT name FROM workspaces WHERE id = ?", wid);
  const inviter = await one<{ name: string }>(c, "SELECT name FROM users WHERE id = ?", c.get("userId"));
  const existing = await c.env.DB.prepare("SELECT id, name FROM users WHERE email = ? AND placeholder = 0").bind(email).first<{ id: string; name: string }>();
  const appUrl = appUrlOf(c);
  let status: AddMemberResult["status"], link: string, recipientName: string | null;

  if (existing) {
    const already = await c.env.DB.prepare("SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?").bind(wid, existing.id).first<{ role: Role }>();
    if (already) throw new HTTPException(409, { message: `${existing.name} is already in this workspace (as ${already.role}).` });
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT INTO memberships (workspace_id, user_id, role) VALUES (?,?,?)").bind(wid, existing.id, role),
      // Any invites still waiting for this address are no longer needed.
      c.env.DB.prepare("DELETE FROM invites WHERE workspace_id = ? AND email = ?").bind(wid, email),
      logActivity(c, wid, "member", existing.id, "added", { role, email }),
    ]);
    status = "added"; link = `${appUrl}/w/${wid}/my`; recipientName = existing.name;
  } else {
    const open = await one<{ n: number }>(c, "SELECT count(*) AS n FROM invites WHERE workspace_id = ? AND expires_at > ? AND (email IS NULL OR email != ?)", wid, now(), email);
    if (open.n >= MAX_OPEN_INVITES) throw new HTTPException(400, { message: `There are already ${MAX_OPEN_INVITES} open invites. Revoke some you no longer need.` });
    const token = uid().replace(/-/g, "") + uid().replace(/-/g, "").slice(0, 8);
    const expires = new Date(Date.now() + EMAIL_INVITE_DAYS * 864e5).toISOString();
    await c.env.DB.batch([
      // Sending again replaces the earlier invite to the same address, so only the newest link works.
      c.env.DB.prepare("DELETE FROM invites WHERE workspace_id = ? AND email = ?").bind(wid, email),
      c.env.DB.prepare("INSERT INTO invites (token, workspace_id, role, created_by, expires_at, max_uses, email, name) VALUES (?,?,?,?,?,1,?,?)")
        .bind(token, wid, role, c.get("userId"), expires, email, name || null),
      logActivity(c, wid, "invite", token.slice(0, 8), "emailed", { role, email }),
    ]);
    status = "invited"; link = `${appUrl}/invite/${token}`; recipientName = name || null;
  }

  let emailed = false, emailError: string | undefined;
  if (!emailConfigured(c.env)) emailError = "Email is not set up on this server.";
  else {
    try {
      const mail = buildInviteEmail({ recipientName, inviterName: inviter.name, workspaceName: ws.name, role, link, hasAccount: status === "added", days: EMAIL_INVITE_DAYS });
      await sendEmail(c.env, { to: email, toName: recipientName ?? undefined, ...mail });
      emailed = true;
    } catch (e) {
      console.error("invite email failed", (e as Error).message);
      emailError = "The email could not be sent.";
    }
  }
  const out: AddMemberResult = { status, email, role, emailed, ...(emailError ? { emailError } : {}), link };
  return c.json(out, 201);
});

// What the sign-up page shows about an invite: whose workspace, which role, and the address it was sent to.
// Only someone holding the link's secret can ask.
app.get("/api/auth/invite/:token", async (c: AppCtx) => {
  await rateLimit(c, `invitepreview:${clientIp(c)}`, 60, 3600);
  const r = await c.env.DB.prepare(
    `SELECT i.role, i.email, i.name, w.name AS workspace_name, u.name AS inviter FROM invites i JOIN workspaces w ON w.id = i.workspace_id
     LEFT JOIN users u ON u.id = i.created_by WHERE i.token = ? AND i.expires_at > ? AND (i.max_uses IS NULL OR i.uses < i.max_uses)`,
  ).bind(param(c, "token"), now()).first<any>();
  if (!r) throw new HTTPException(404, { message: INVITE_DEAD });
  const out: InvitePreview = { workspaceName: r.workspace_name, role: r.role, invitedBy: r.inviter ?? "A teammate", email: r.email, name: r.name };
  return c.json(out);
});

// The open invite links, so an admin can see what is out there and take a link back.
// A link's secret is shown only to the person who made it; everyone else sees that it exists and can revoke it.
app.get("/api/workspaces/:wid/invites", async (c: AppCtx) => {
  const wid = param(c, "wid");
  await need(c, wid, "admin");
  const { results } = await c.env.DB.prepare(
    `SELECT i.rowid AS id, i.token, i.role, i.created_by, i.created_at, i.expires_at, i.uses, i.max_uses, i.email, i.name, u.name AS created_by_name
     FROM invites i LEFT JOIN users u ON u.id = i.created_by
     WHERE i.workspace_id = ? AND i.expires_at > ? AND (i.max_uses IS NULL OR i.uses < i.max_uses)
     ORDER BY i.created_at DESC, i.rowid DESC LIMIT 100`,
  ).bind(wid, now()).all<any>();
  const me = c.get("userId");
  const invites: InviteInfo[] = results.map((r) => ({
    id: r.id, role: r.role, createdByName: r.created_by_name ?? "Former member", createdAt: r.created_at, expiresAt: r.expires_at,
    uses: r.uses, maxUses: r.max_uses, mine: r.created_by === me, email: r.email ?? null, name: r.name ?? null, ...(r.created_by === me ? { token: r.token } : {}),
  }));
  return c.json({ invites });
});

// Revoking kills the link at once. The owner can revoke any link; an admin can revoke member and guest links,
// and their own admin links, but not an admin link the owner made.
app.delete("/api/workspaces/:wid/invites/:id", async (c: AppCtx) => {
  const wid = param(c, "wid");
  const role = await need(c, wid, "admin");
  const rowid = Number(param(c, "id"));
  if (!Number.isInteger(rowid)) throw new HTTPException(404, { message: "Not found" });
  const inv = await one<any>(c, "SELECT rowid AS id, token, role, created_by FROM invites WHERE rowid = ? AND workspace_id = ?", rowid, wid);
  if (role !== "owner" && inv.role === "admin" && inv.created_by !== c.get("userId")) throw new HTTPException(403, { message: "Only the owner can revoke an admin invite made by someone else" });
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM invites WHERE rowid = ? AND workspace_id = ?").bind(rowid, wid),
    logActivity(c, wid, "invite", String(inv.token).slice(0, 8), "revoked", { role: inv.role }),
  ]);
  return c.json({ ok: true });
});

app.post("/api/invites/:token/accept", async (c: AppCtx) => {
  await rateLimit(c, `invite:${c.get("userId")}`, 20, 3600);
  const token = param(c, "token");
  const inv = await c.env.DB.prepare("SELECT workspace_id FROM invites WHERE token = ? AND expires_at > ?").bind(token, now()).first<{ workspace_id: string }>();
  if (inv) {
    // Someone who is already in simply lands there; the link is not used up by them.
    const already = await c.env.DB.prepare("SELECT 1 AS x FROM memberships WHERE workspace_id = ? AND user_id = ?").bind(inv.workspace_id, c.get("userId")).first();
    if (already) return c.json({ workspaceId: inv.workspace_id });
  }
  const me = await one<{ email: string }>(c, "SELECT email FROM users WHERE id = ?", c.get("userId"));
  const mismatch = await inviteEmailMismatch(c.env, token, me.email);
  if (mismatch) throw new HTTPException(403, { message: mismatch });
  const claimed = await claimInvite(c.env, token, me.email);
  if (!claimed) throw new HTTPException(400, { message: "This invite link is invalid, has expired, was revoked or has already been used" });
  await c.env.DB.prepare("INSERT OR IGNORE INTO memberships (workspace_id, user_id, role) VALUES (?,?,?)")
    .bind(claimed.workspace_id, c.get("userId"), claimed.role).run();
  return c.json({ workspaceId: claimed.workspace_id });
});

// ---------- spaces & lists ----------
app.post("/api/workspaces/:wid/spaces", async (c: AppCtx) => {
  const wid = param(c, "wid");
  await need(c, wid, "member");
  const body = await parse(c, nameSchema);
  const id = uid();
  const pos = await c.env.DB.prepare("SELECT COALESCE(MAX(position),0)+1000 AS p FROM spaces WHERE workspace_id = ?").bind(wid).first<{ p: number }>();
  await c.env.DB.prepare("INSERT INTO spaces (id, workspace_id, name, color, position) VALUES (?,?,?,?,?)")
    .bind(id, wid, body.name, body.color ?? "#6366f1", pos!.p).run();
  return c.json({ id }, 201);
});

// Renaming is open to members; archiving and restoring hides or reveals work for everyone, so it needs an admin.
// Archiving a space archives its lists with the same timestamp, so restoring it brings back exactly those lists.
app.patch("/api/spaces/:id", async (c: AppCtx) => {
  const s = await one<any>(c, "SELECT * FROM spaces WHERE id = ?", param(c, "id"));
  const b = await parse(c, patchNameSchema);
  await need(c, s.workspace_id, b.archived === undefined ? "member" : "admin");
  const stmts: D1PreparedStatement[] = [];
  let archivedAt: string | null = s.archived_at;
  if (b.archived === true && !s.archived_at) {
    archivedAt = now();
    stmts.push(c.env.DB.prepare("UPDATE lists SET archived_at = ? WHERE space_id = ? AND archived_at IS NULL").bind(archivedAt, s.id));
    stmts.push(logActivity(c, s.workspace_id, "space", s.id, "archived", { name: s.name }));
  } else if (b.archived === false && s.archived_at) {
    archivedAt = null;
    stmts.push(c.env.DB.prepare("UPDATE lists SET archived_at = NULL WHERE space_id = ? AND archived_at = ?").bind(s.id, s.archived_at));
    stmts.push(logActivity(c, s.workspace_id, "space", s.id, "restored", { name: s.name }));
  }
  if (b.name !== undefined && b.name !== s.name) stmts.push(logActivity(c, s.workspace_id, "space", s.id, "renamed", { from: s.name, to: b.name }));
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE spaces SET name = ?, color = ?, position = ?, archived_at = ? WHERE id = ?")
      .bind(b.name ?? s.name, b.color ?? s.color, b.position ?? s.position, archivedAt, s.id),
    ...stmts,
  ]);
  return c.json({ ok: true });
});

app.post("/api/spaces/:id/lists", async (c: AppCtx) => {
  const s = await one<any>(c, "SELECT * FROM spaces WHERE id = ?", param(c, "id"));
  await need(c, s.workspace_id, "member");
  if (s.archived_at) throw new HTTPException(409, { message: "This space is archived. Restore it to add lists." });
  const body = await parse(c, nameSchema);
  const id = uid();
  const pos = await c.env.DB.prepare("SELECT COALESCE(MAX(position),0)+1000 AS p FROM lists WHERE space_id = ?").bind(s.id).first<{ p: number }>();
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO lists (id, space_id, workspace_id, name, position) VALUES (?,?,?,?,?)").bind(id, s.id, s.workspace_id, body.name, pos!.p),
    ...seedStatuses(c, id),
  ]);
  return c.json({ id }, 201);
});

app.patch("/api/lists/:id", async (c: AppCtx) => {
  const l = await one<any>(c, "SELECT * FROM lists WHERE id = ?", param(c, "id"));
  const b = await parse(c, patchListSchema);
  await need(c, l.workspace_id, b.archived === undefined ? "member" : "admin");
  let archivedAt: string | null = l.archived_at;
  const log: D1PreparedStatement[] = [];
  // Moving the list to another space: its tasks, statuses, fields, views and automations all go with it.
  let spaceId: string = l.space_id;
  let position: number = b.position ?? l.position;
  if (b.spaceId && b.spaceId !== l.space_id) {
    const to = await c.env.DB.prepare("SELECT id, name, workspace_id, archived_at FROM spaces WHERE id = ?").bind(b.spaceId).first<any>();
    if (!to || to.workspace_id !== l.workspace_id) throw new HTTPException(404, { message: "Space not found" });
    if (to.archived_at) throw new HTTPException(409, { message: "That space is archived. Restore it before moving lists into it." });
    if (l.archived_at) throw new HTTPException(409, { message: "Restore this list before moving it." });
    const from = await c.env.DB.prepare("SELECT name FROM spaces WHERE id = ?").bind(l.space_id).first<{ name: string }>();
    spaceId = to.id;
    if (b.position === undefined) position = (await c.env.DB.prepare("SELECT COALESCE(MAX(position),0)+1000 AS p FROM lists WHERE space_id = ?").bind(to.id).first<{ p: number }>())!.p;
    log.push(logActivity(c, l.workspace_id, "list", l.id, "moved", { name: l.name, fromSpace: from?.name ?? "", toSpace: to.name }));
  }
  if (b.archived === true && !l.archived_at) {
    archivedAt = now();
    log.push(logActivity(c, l.workspace_id, "list", l.id, "archived", { name: l.name }));
  } else if (b.archived === false && l.archived_at) {
    const sp = await c.env.DB.prepare("SELECT archived_at FROM spaces WHERE id = ?").bind(l.space_id).first<{ archived_at: string | null }>();
    if (sp?.archived_at) throw new HTTPException(409, { message: "This list's space is archived. Restore the space first." });
    archivedAt = null;
    log.push(logActivity(c, l.workspace_id, "list", l.id, "restored", { name: l.name }));
  }
  if (b.name !== undefined && b.name !== l.name) log.push(logActivity(c, l.workspace_id, "list", l.id, "renamed", { from: l.name, to: b.name }));
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE lists SET name = ?, position = ?, archived_at = ?, space_id = ? WHERE id = ?").bind(b.name ?? l.name, position, archivedAt, spaceId, l.id),
    ...log,
  ]);
  return c.json({ ok: true });
});

// Admins only: everything that has been archived, so it can be restored. Lists that went with an archived space
// are shown under that space; lists archived on their own are shown separately.
app.get("/api/workspaces/:wid/archived", async (c: AppCtx) => {
  const wid = param(c, "wid");
  await need(c, wid, "admin");
  const [spaces, lists] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT s.id, s.name, s.color, s.archived_at, (SELECT count(*) FROM lists l WHERE l.space_id = s.id AND l.archived_at = s.archived_at) AS list_count
       FROM spaces s WHERE s.workspace_id = ? AND s.archived_at IS NOT NULL ORDER BY s.archived_at DESC`,
    ).bind(wid),
    c.env.DB.prepare(
      `SELECT l.id, l.name, l.space_id, l.archived_at, s.name AS space_name FROM lists l JOIN spaces s ON s.id = l.space_id
       WHERE l.workspace_id = ? AND l.archived_at IS NOT NULL AND s.archived_at IS NULL ORDER BY l.archived_at DESC`,
    ).bind(wid),
  ]);
  return c.json({
    spaces: (spaces.results as any[]).map((s) => ({ id: s.id, name: s.name, color: s.color, archivedAt: s.archived_at, listCount: s.list_count })),
    lists: (lists.results as any[]).map((l) => ({ id: l.id, name: l.name, spaceId: l.space_id, spaceName: l.space_name, archivedAt: l.archived_at })),
  });
});

app.get("/api/lists/:id", async (c: AppCtx) => {
  const l = await one<any>(c, "SELECT * FROM lists WHERE id = ?", param(c, "id"));
  await need(c, l.workspace_id, "guest", l.space_id);
  // Open work first, capped so one huge list cannot make the page or the free-tier row budget explode.
  const [statuses, tasks, total, fields, values, views, deps, automations] = await c.env.DB.batch([
    c.env.DB.prepare("SELECT * FROM statuses WHERE list_id = ? ORDER BY position").bind(l.id),
    c.env.DB.prepare(
      `${TASK_SELECT} JOIN statuses ls ON ls.id = t.status_id WHERE t.list_id = ? AND t.parent_id IS NULL
       ORDER BY (ls.category = 'done'), t.position LIMIT ?`,
    ).bind(l.id, MAX_LIST_TASKS),
    c.env.DB.prepare("SELECT count(*) AS n FROM tasks WHERE list_id = ? AND parent_id IS NULL").bind(l.id),
    c.env.DB.prepare("SELECT * FROM custom_fields WHERE list_id = ? ORDER BY position").bind(l.id),
    c.env.DB.prepare("SELECT v.task_id, v.field_id, v.value FROM custom_field_values v JOIN tasks t ON t.id = v.task_id WHERE t.list_id = ? AND t.parent_id IS NULL").bind(l.id),
    c.env.DB.prepare("SELECT * FROM saved_views WHERE list_id = ? AND (shared = 1 OR owner_id = ?) ORDER BY name").bind(l.id, c.get("userId")),
    c.env.DB.prepare("SELECT d.task_id, d.blocked_by_id FROM task_dependencies d JOIN tasks t ON t.id = d.task_id WHERE t.list_id = ?").bind(l.id),
    c.env.DB.prepare("SELECT * FROM automations WHERE list_id = ? ORDER BY created_at").bind(l.id),
  ]);
  const n = (total.results[0] as { n: number }).n;
  const valueMap: Record<string, Record<string, string>> = {};
  for (const v of values.results as any[]) (valueMap[v.task_id] ??= {})[v.field_id] = v.value;
  return c.json({
    list: { ...mapList(l), workspaceId: l.workspace_id, archived: !!l.archived_at },
    statuses: (statuses.results as any[]).map(mapStatus),
    tasks: (tasks.results as unknown as TaskRow[]).map(mapTask).sort((a, b) => a.position - b.position),
    truncated: n > MAX_LIST_TASKS,
    total: n,
    fields: (fields.results as any[]).map(mapField),
    values: valueMap,
    views: (views.results as any[]).map(mapView),
    deps: (deps.results as any[]).map((d) => ({ taskId: d.task_id, blockedById: d.blocked_by_id })),
    automations: (automations.results as any[]).map(mapAutomation),
  });
});

// ---------- statuses ----------
app.post("/api/lists/:id/statuses", async (c: AppCtx) => {
  const l = await one<any>(c, "SELECT * FROM lists WHERE id = ?", param(c, "id"));
  await need(c, l.workspace_id, "admin");
  const b = await parse(c, createStatusSchema);
  const id = uid();
  const pos = await c.env.DB.prepare("SELECT COALESCE(MAX(position),0)+1000 AS p FROM statuses WHERE list_id = ?").bind(l.id).first<{ p: number }>();
  await c.env.DB.prepare("INSERT INTO statuses (id, list_id, name, category, color, position) VALUES (?,?,?,?,?,?)")
    .bind(id, l.id, b.name, b.category, b.color, pos!.p).run();
  return c.json({ id }, 201);
});

app.patch("/api/statuses/:id", async (c: AppCtx) => {
  const s = await one<any>(c, "SELECT s.*, l.workspace_id FROM statuses s JOIN lists l ON l.id = s.list_id WHERE s.id = ?", param(c, "id"));
  await need(c, s.workspace_id, "admin");
  const b = await parse(c, patchStatusSchema);
  await c.env.DB.prepare("UPDATE statuses SET name = ?, category = ?, color = ?, position = ? WHERE id = ?")
    .bind(b.name ?? s.name, b.category ?? s.category, b.color ?? s.color, b.position ?? s.position, s.id).run();
  return c.json({ ok: true });
});

app.delete("/api/statuses/:id", async (c: AppCtx) => {
  const s = await one<any>(c, "SELECT s.*, l.workspace_id FROM statuses s JOIN lists l ON l.id = s.list_id WHERE s.id = ?", param(c, "id"));
  await need(c, s.workspace_id, "admin");
  const moveTo = c.req.query("moveTo");
  const used = await c.env.DB.prepare("SELECT count(*) AS n FROM tasks WHERE status_id = ?").bind(s.id).first<{ n: number }>();
  const stmts = [];
  if (used!.n > 0) {
    if (!moveTo || moveTo === s.id) throw new HTTPException(409, { message: "This status has tasks. Choose a status to move them to." });
    const target = await c.env.DB.prepare("SELECT id FROM statuses WHERE id = ? AND list_id = ?").bind(moveTo, s.list_id).first();
    if (!target) throw new HTTPException(400, { message: "Invalid target status" });
    stmts.push(c.env.DB.prepare("UPDATE tasks SET status_id = ? WHERE status_id = ?").bind(moveTo, s.id));
  }
  const count = await c.env.DB.prepare("SELECT count(*) AS n FROM statuses WHERE list_id = ?").bind(s.list_id).first<{ n: number }>();
  if (count!.n <= 1) throw new HTTPException(400, { message: "A list needs at least one status" });
  stmts.push(c.env.DB.prepare("DELETE FROM statuses WHERE id = ?").bind(s.id));
  await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});

// ---------- tasks ----------
async function loadTask(c: AppCtx, id: string) {
  const t = await one<TaskRow & { workspace_id: string }>(c, `${TASK_SELECT} WHERE t.id = ?`, id);
  c.set("spaceId", t.space_id);
  return t;
}

async function validateAssignees(c: AppCtx, wid: string, ids: string[]) {
  if (!ids.length) return;
  const marks = ids.map(() => "?").join(",");
  const r = await c.env.DB.prepare(`SELECT count(*) AS n FROM memberships WHERE workspace_id = ? AND user_id IN (${marks})`).bind(wid, ...ids).first<{ n: number }>();
  if (r!.n !== new Set(ids).size) throw new HTTPException(400, { message: "All assignees must be workspace members" });
}

// ---------- tags ----------
const MAX_TAGS = 100;
const tagOut = (r: any) => ({ id: r.id, name: r.name, color: r.color, taskCount: r.task_count ?? 0 });

app.get("/api/workspaces/:wid/tags", async (c: AppCtx) => {
  const wid = param(c, "wid");
  const role = await need(c, wid, "guest");
  // A guest only learns the names of tags used on tasks in the spaces shared with them.
  const scope = role === "guest"
    ? "AND EXISTS (SELECT 1 FROM task_tags tt JOIN tasks t ON t.id = tt.task_id JOIN lists l ON l.id = t.list_id JOIN guest_spaces gs ON gs.space_id = l.space_id AND gs.user_id = ?2 WHERE tt.tag_id = g.id)"
    : "";
  const { results } = await c.env.DB.prepare(
    `SELECT g.id, g.name, g.color, (SELECT count(*) FROM task_tags WHERE tag_id = g.id) AS task_count FROM tags g WHERE g.workspace_id = ?1 ${scope} ORDER BY g.name`,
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

/** Every tag must belong to the task's workspace. */
async function validateTags(c: AppCtx, wid: string, ids: string[]) {
  if (!ids.length) return;
  const marks = ids.map(() => "?").join(",");
  const r = await c.env.DB.prepare(`SELECT count(*) AS n FROM tags WHERE workspace_id = ? AND id IN (${marks})`).bind(wid, ...ids).first<{ n: number }>();
  if (r!.n !== new Set(ids).size) throw new HTTPException(400, { message: "Unknown tag" });
}

app.post("/api/lists/:id/tasks", async (c: AppCtx) => {
  const l = await one<any>(c, "SELECT * FROM lists WHERE id = ?", param(c, "id"));
  await need(c, l.workspace_id, "member");
  if (l.archived_at) throw new HTTPException(409, { message: "This list is archived. Restore it to add tasks." });
  const b = await parse(c, createTaskSchema);

  let statusId = b.statusId;
  if (statusId) {
    const ok = await c.env.DB.prepare("SELECT id FROM statuses WHERE id = ? AND list_id = ?").bind(statusId, l.id).first();
    if (!ok) throw new HTTPException(400, { message: "Invalid status" });
  } else {
    const first = await c.env.DB.prepare("SELECT id FROM statuses WHERE list_id = ? ORDER BY position LIMIT 1").bind(l.id).first<{ id: string }>();
    statusId = first!.id;
  }
  if (b.parentId) {
    const p = await c.env.DB.prepare("SELECT id FROM tasks WHERE id = ? AND list_id = ?").bind(b.parentId, l.id).first();
    if (!p) throw new HTTPException(400, { message: "Invalid parent task" });
  }
  const assignees = [...new Set(b.assigneeIds ?? [])];
  await validateAssignees(c, l.workspace_id, assignees);
  const tagIds = [...new Set(b.tagIds ?? [])];
  await validateTags(c, l.workspace_id, tagIds);

  const id = uid();
  const pos = await c.env.DB.prepare("SELECT COALESCE(MAX(position),0)+1000 AS p FROM tasks WHERE list_id = ?").bind(l.id).first<{ p: number }>();
  await c.env.DB.batch([
    c.env.DB.prepare(
      "INSERT INTO tasks (id, workspace_id, list_id, parent_id, title, status_id, priority, due_date, position, created_by) VALUES (?,?,?,?,?,?,?,?,?,?)",
    ).bind(id, l.workspace_id, l.id, b.parentId ?? null, b.title, statusId, b.priority ?? "none", b.dueDate ?? null, pos!.p, c.get("userId")),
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
  const [checklist, subtasks, fieldValues, blockedBy, blocking, linkedDocs, files] = await c.env.DB.batch([
    c.env.DB.prepare("SELECT * FROM checklist_items WHERE task_id = ? ORDER BY position").bind(t.id),
    c.env.DB.prepare(`${TASK_SELECT} WHERE t.parent_id = ? ORDER BY t.position`).bind(t.id),
    c.env.DB.prepare("SELECT field_id, value FROM custom_field_values WHERE task_id = ?").bind(t.id),
    c.env.DB.prepare(
      `SELECT b.id, b.title, (s.category = 'done') AS done FROM task_dependencies d JOIN tasks b ON b.id = d.blocked_by_id
       JOIN statuses s ON s.id = b.status_id WHERE d.task_id = ? ORDER BY b.title`,
    ).bind(t.id),
    c.env.DB.prepare(
      `SELECT b.id, b.title, (s.category = 'done') AS done FROM task_dependencies d JOIN tasks b ON b.id = d.task_id
       JOIN statuses s ON s.id = b.status_id WHERE d.blocked_by_id = ? ORDER BY b.title`,
    ).bind(t.id),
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

  if (b.tagIds) {
    const ids = [...new Set(b.tagIds)];
    await validateTags(c, t.workspace_id, ids);
    stmts.push(c.env.DB.prepare("DELETE FROM task_tags WHERE task_id = ?").bind(t.id));
    for (const g of ids) stmts.push(c.env.DB.prepare("INSERT INTO task_tags (task_id, tag_id) VALUES (?,?)").bind(t.id, g));
  }

  const cat = await c.env.DB.prepare("SELECT category FROM statuses WHERE id = ?").bind(statusId).first<{ category: string }>();
  const completedAt = cat?.category === "done" ? (t.completed_at ?? now()) : null;

  const dueDate = b.dueDate === undefined ? t.due_date : b.dueDate;
  const startDate = b.startDate === undefined ? t.start_date : b.startDate;
  const recurrence = b.recurrence === undefined ? t.recurrence : b.recurrence;
  if (recurrence && !dueDate) throw new HTTPException(400, { message: "A recurring task needs a due date" });
  // The chosen days only apply to their kind of repeat: weekdays to weekly, a day of the month to monthly.
  let weekdays: string | null = b.repeatWeekdays === undefined ? t.repeat_weekdays : b.repeatWeekdays ? [...new Set(b.repeatWeekdays)].sort().join(",") : null;
  let monthDay: number | null = b.repeatMonthDay === undefined ? t.repeat_monthday : b.repeatMonthDay;
  if (recurrence !== "weekly") weekdays = null;
  if (recurrence !== "monthly") monthDay = null;
  if (b.repeatWeekdays && recurrence !== "weekly") throw new HTTPException(400, { message: "Weekdays can only be chosen for a weekly repeat" });
  if (b.repeatMonthDay && recurrence !== "monthly") throw new HTTPException(400, { message: "A day of the month can only be chosen for a monthly repeat" });
  const rule = { weekdays: weekdays ? weekdays.split(",").map(Number) : null, monthDay };

  stmts.push(
    c.env.DB.prepare(
      `UPDATE tasks SET title = ?, description = ?, status_id = ?, list_id = ?, priority = ?, start_date = ?, due_date = ?,
         position = ?, completed_at = ?, updated_at = ?, estimate_min = ?, recurrence = ?, parent_id = ?, repeat_weekdays = ?, repeat_monthday = ? WHERE id = ?`,
    ).bind(
      b.title ?? t.title, b.description ?? t.description, statusId, listId, b.priority ?? t.priority,
      startDate, dueDate, b.position ?? t.position, completedAt, now(),
      b.estimateMin === undefined ? t.estimate_min : b.estimateMin, recurrence, parentId, weekdays, monthDay, t.id,
    ),
    logActivity(c, t.workspace_id, "task", t.id, "updated", moved ? { ...b, ...moved } : b),
  );

  // Completing a recurring task schedules the next occurrence (only on the not-done -> done transition).
  let spawnedId: string | null = null;
  if (cat?.category === "done" && !t.completed_at && recurrence && dueDate && !t.parent_id) {
    spawnedId = uid();
    const nextDue = nextOccurrence(dueDate, recurrence, rule);
    const first = await c.env.DB.prepare("SELECT id FROM statuses WHERE list_id = ? ORDER BY position LIMIT 1").bind(listId).first<{ id: string }>();
    const pos = await c.env.DB.prepare("SELECT COALESCE(MAX(position),0)+1000 AS p FROM tasks WHERE list_id = ?").bind(listId).first<{ p: number }>();
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO tasks (id, workspace_id, list_id, title, description, status_id, priority, start_date, due_date, position, created_by, estimate_min, recurrence, repeat_weekdays, repeat_monthday)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).bind(
        spawnedId, t.workspace_id, listId, b.title ?? t.title, b.description ?? t.description, first!.id, b.priority ?? t.priority,
        // The start date keeps the same distance from the due date.
        startDate ? shiftDate(startDate, daysBetween(dueDate, nextDue)) : null, nextDue, pos!.p, c.get("userId"),
        b.estimateMin === undefined ? t.estimate_min : b.estimateMin, recurrence, weekdays, monthDay,
      ),
      c.env.DB.prepare("INSERT INTO task_assignees (task_id, user_id) SELECT ?, user_id FROM task_assignees WHERE task_id = ?").bind(spawnedId, t.id),
      c.env.DB.prepare("INSERT INTO task_watchers (task_id, user_id) SELECT ?, user_id FROM task_watchers WHERE task_id = ?").bind(spawnedId, t.id),
      c.env.DB.prepare("INSERT INTO task_tags (task_id, tag_id) SELECT ?, tag_id FROM task_tags WHERE task_id = ?").bind(spawnedId, t.id),
      logActivity(c, t.workspace_id, "task", spawnedId, "created", { recurredFrom: t.id }),
    );
    if (b.listId === undefined || b.listId === t.list_id) {
      stmts.push(c.env.DB.prepare("INSERT INTO custom_field_values (task_id, field_id, value) SELECT ?, field_id, value FROM custom_field_values WHERE task_id = ?").bind(spawnedId, t.id));
    }
  }
  if (statusId !== t.status_id && listId === t.list_id) stmts.push(...(await automationStmts(c, t.workspace_id, listId, t.id, "status_changed", statusId)));
  await c.env.DB.batch(stmts);
  return c.json({ task: mapTask(await loadTask(c, t.id)), spawnedId });
});

app.delete("/api/tasks/:id", async (c: AppCtx) => {
  const t = await loadTask(c, param(c, "id"));
  await need(c, t.workspace_id, "member");
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM tasks WHERE id = ?").bind(t.id),
    logActivity(c, t.workspace_id, "task", t.id, "deleted", { title: t.title }),
  ]);
  return c.json({ ok: true });
});

// Open tasks for one person (default: yourself), plus what they finished in the last 7 days.
// Admins and owners can also look at someone else's tasks (?who=<userId>), everyone's (?who=all), or unassigned ones
// (?who=unassigned). Everyone else only ever sees their own.
const TEAM_TASKS_LIMIT = 2000;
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
     WHERE t.workspace_id = ?2${scope}${guestScope} ORDER BY (t.due_date IS NULL), t.due_date, t.position LIMIT ${TEAM_TASKS_LIMIT + 1}`,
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
    const { results: ls } = await c.env.DB.prepare(`SELECT id, name FROM lists WHERE workspace_id = ? AND id IN (${ids.map(() => "?").join(",")})`).bind(wid, ...ids).all<{ id: string; name: string }>();
    for (const l of ls) listNames[l.id] = l.name;
  }
  // Status names too, so callers without the lists loaded (the Claude connector) can show them.
  const sids = [...new Set([...tasks, ...completed].map((x) => x.statusId))];
  const statusNames: Record<string, string> = {};
  if (sids.length) {
    const { results: ss } = await c.env.DB.prepare(`SELECT s.id, s.name FROM statuses s JOIN lists l ON l.id = s.list_id WHERE l.workspace_id = ? AND s.id IN (${sids.map(() => "?").join(",")})`).bind(wid, ...sids).all<{ id: string; name: string }>();
    for (const x of ss) statusNames[x.id] = x.name;
  }
  return c.json({ tasks, completed, listNames, statusNames, truncated });
});

// ---------- checklist ----------
app.post("/api/tasks/:id/checklist", async (c: AppCtx) => {
  const t = await loadTask(c, param(c, "id"));
  await need(c, t.workspace_id, "member");
  const b = await parse(c, checklistItemSchema);
  const id = uid();
  const pos = await c.env.DB.prepare("SELECT COALESCE(MAX(position),0)+1000 AS p FROM checklist_items WHERE task_id = ?").bind(t.id).first<{ p: number }>();
  await c.env.DB.prepare("INSERT INTO checklist_items (id, task_id, text, position) VALUES (?,?,?,?)").bind(id, t.id, b.text, pos!.p).run();
  return c.json({ id }, 201);
});

app.patch("/api/checklist/:id", async (c: AppCtx) => {
  const item = await one<any>(c, "SELECT ci.*, t.workspace_id FROM checklist_items ci JOIN tasks t ON t.id = ci.task_id WHERE ci.id = ?", param(c, "id"));
  await need(c, item.workspace_id, "member");
  const b = await parse(c, patchChecklistItemSchema);
  await c.env.DB.prepare("UPDATE checklist_items SET text = ?, done = ? WHERE id = ?")
    .bind(b.text ?? item.text, b.done === undefined ? item.done : b.done ? 1 : 0, item.id).run();
  return c.json({ ok: true });
});

app.delete("/api/checklist/:id", async (c: AppCtx) => {
  const item = await one<any>(c, "SELECT ci.id, t.workspace_id FROM checklist_items ci JOIN tasks t ON t.id = ci.task_id WHERE ci.id = ?", param(c, "id"));
  await need(c, item.workspace_id, "member");
  await c.env.DB.prepare("DELETE FROM checklist_items WHERE id = ?").bind(item.id).run();
  return c.json({ ok: true });
});

// ---------- comments ----------
const mapComment = (r: any) => ({
  id: r.id, taskId: r.task_id, authorId: r.author_id, authorName: r.author_name,
  body: r.body, createdAt: r.created_at, editedAt: r.edited_at,
});
const COMMENT_SELECT = "SELECT cm.*, u.name AS author_name FROM comments cm JOIN users u ON u.id = cm.author_id";

app.get("/api/tasks/:id/comments", async (c: AppCtx) => {
  const t = await loadTask(c, param(c, "id"));
  await need(c, t.workspace_id, "guest", t.space_id);
  const { results } = await c.env.DB.prepare(`${COMMENT_SELECT} WHERE cm.task_id = ? ORDER BY cm.created_at, cm.rowid`).bind(t.id).all();
  return c.json({ comments: results.map(mapComment) });
});

app.post("/api/tasks/:id/comments", async (c: AppCtx) => {
  const t = await loadTask(c, param(c, "id"));
  await need(c, t.workspace_id, "member");
  const b = await parse(c, createCommentSchema);
  const mentions = [...new Set(b.mentionIds ?? [])];
  await validateAssignees(c, t.workspace_id, mentions); // same rule: must be workspace members
  const me = c.get("userId");
  const id = uid();
  const { results: watchers } = await c.env.DB.prepare("SELECT user_id FROM task_watchers WHERE task_id = ?").bind(t.id).all<{ user_id: string }>();
  const mentioned = new Set(mentions);
  const commentRecipients = watchers.map((w) => w.user_id).filter((u) => !mentioned.has(u));
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO comments (id, task_id, workspace_id, author_id, body) VALUES (?,?,?,?,?)").bind(id, t.id, t.workspace_id, me, b.body),
    ...mentions.map((u) => c.env.DB.prepare("INSERT INTO comment_mentions (comment_id, user_id) VALUES (?,?)").bind(id, u)),
    ...watchStmts(c, t.id, [me, ...mentions]),
    ...notifyStmts(c, t.workspace_id, mentions, "mentioned", t.id, id),
    ...notifyStmts(c, t.workspace_id, commentRecipients, "comment", t.id, id),
    logActivity(c, t.workspace_id, "task", t.id, "commented", { commentId: id }),
  ]);
  const row = await one<any>(c, `${COMMENT_SELECT} WHERE cm.id = ?`, id);
  return c.json({ comment: mapComment(row) }, 201);
});

app.patch("/api/comments/:id", async (c: AppCtx) => {
  const cm = await one<any>(c, "SELECT * FROM comments WHERE id = ?", param(c, "id"));
  await need(c, cm.workspace_id, "member");
  if (cm.author_id !== c.get("userId")) throw new HTTPException(403, { message: "You can only edit your own comments" });
  const b = await parse(c, patchCommentSchema);
  await c.env.DB.prepare("UPDATE comments SET body = ?, edited_at = ? WHERE id = ?").bind(b.body, now(), cm.id).run();
  return c.json({ ok: true });
});

app.delete("/api/comments/:id", async (c: AppCtx) => {
  const cm = await one<any>(c, "SELECT * FROM comments WHERE id = ?", param(c, "id"));
  const role = await need(c, cm.workspace_id, "member");
  if (cm.author_id !== c.get("userId") && RANK[role] < RANK.admin) throw new HTTPException(403, { message: "You can only delete your own comments" });
  await c.env.DB.prepare("DELETE FROM comments WHERE id = ?").bind(cm.id).run();
  return c.json({ ok: true });
});

// ---------- notifications ----------
app.get("/api/workspaces/:wid/notifications", async (c: AppCtx) => {
  const wid = param(c, "wid");
  const role = await need(c, wid);
  const me = c.get("userId");
  const nScope = role === "guest" ? " AND t.list_id IN (SELECT l.id FROM lists l JOIN guest_spaces g ON g.space_id = l.space_id AND g.user_id = n.user_id)" : "";
  const [items, unread] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT n.id, n.type, n.task_id, n.created_at, n.read_at, t.title, t.list_id, u.name AS actor_name,
         substr(cm.body, 1, 160) AS snippet, nl.name AS list_name, nsp.name AS space_name
       FROM notifications n JOIN tasks t ON t.id = n.task_id LEFT JOIN users u ON u.id = n.actor_id
       LEFT JOIN comments cm ON cm.id = n.comment_id AND cm.task_id = n.task_id
       JOIN lists nl ON nl.id = t.list_id JOIN spaces nsp ON nsp.id = nl.space_id
       WHERE n.user_id = ? AND n.workspace_id = ?${nScope} ORDER BY n.created_at DESC, n.rowid DESC LIMIT 50`,
    ).bind(me, wid),
    c.env.DB.prepare(`SELECT count(*) AS n FROM notifications n JOIN tasks t ON t.id = n.task_id WHERE n.user_id = ? AND n.workspace_id = ? AND n.read_at IS NULL${nScope}`).bind(me, wid),
  ]);
  return c.json({
    unread: (unread.results[0] as any).n as number,
    notifications: (items.results as any[]).map((r) => ({
      id: r.id, type: r.type, taskId: r.task_id, taskTitle: r.title, listId: r.list_id,
      actorName: r.actor_name, createdAt: r.created_at, read: !!r.read_at,
      snippet: r.snippet ?? null, listName: r.list_name, spaceName: r.space_name,
    })),
  });
});

app.post("/api/workspaces/:wid/notifications/read", async (c: AppCtx) => {
  const wid = param(c, "wid");
  await need(c, wid);
  const body = (await c.req.json().catch(() => ({}))) as { ids?: string[] };
  const me = c.get("userId");
  if (Array.isArray(body.ids) && body.ids.length) {
    const ids = body.ids.slice(0, 100);
    await c.env.DB.prepare(`UPDATE notifications SET read_at = ? WHERE user_id = ? AND workspace_id = ? AND read_at IS NULL AND id IN (${ids.map(() => "?").join(",")})`)
      .bind(now(), me, wid, ...ids).run();
  } else {
    await c.env.DB.prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND workspace_id = ? AND read_at IS NULL").bind(now(), me, wid).run();
  }
  return c.json({ ok: true });
});

// ---------- search ----------
app.get("/api/workspaces/:wid/search", async (c: AppCtx) => {
  const wid = param(c, "wid");
  const role = await need(c, wid);
  const q = (c.req.query("q") ?? "").trim().slice(0, 100);
  if (q.length < 2) return c.json({ results: [] });
  // D1 refuses LIKE patterns longer than 50 bytes (an error, not just no results), so long searches are cut to fit.
  // The pattern is %escaped term%, and escaping and multi-byte characters both make it longer than the term itself.
  const enc = new TextEncoder();
  let escaped = "";
  for (const ch of q) {
    const piece = /[\\%_]/.test(ch) ? "\\" + ch : ch;
    if (enc.encode(`%${escaped}${piece}%`).length > 48) break;
    escaped += piece;
  }
  const like = `%${escaped}%`;
  const gScope = (col: string) => (role === "guest" ? ` AND ${col} IN (SELECT space_id FROM guest_spaces WHERE user_id = ?)` : "");
  const gArgs = role === "guest" ? [c.get("userId")] : [];
  const [tasks, comments] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT t.id, t.list_id, t.title, t.description FROM tasks t JOIN lists l ON l.id = t.list_id AND l.archived_at IS NULL
       WHERE t.workspace_id = ? AND (t.title LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\')${gScope("l.space_id")} ORDER BY t.updated_at DESC LIMIT 15`,
    ).bind(wid, like, like, ...gArgs),
    c.env.DB.prepare(
      `SELECT cm.task_id, cm.body, t.list_id, t.title FROM comments cm JOIN tasks t ON t.id = cm.task_id JOIN lists l ON l.id = t.list_id
       WHERE cm.workspace_id = ? AND cm.body LIKE ? ESCAPE '\\'${gScope("l.space_id")} ORDER BY cm.created_at DESC LIMIT 10`,
    ).bind(wid, like, ...gArgs),
  ]);
  const snip = (s: string) => {
    const i = s.toLowerCase().indexOf(q.toLowerCase());
    return i < 0 ? s.slice(0, 80) : (i > 30 ? "…" : "") + s.slice(Math.max(0, i - 30), i + 60);
  };
  return c.json({
    results: [
      ...(tasks.results as any[]).map((r) => ({ type: "task", taskId: r.id, listId: r.list_id, title: r.title, snippet: r.title.toLowerCase().includes(q.toLowerCase()) ? "" : snip(r.description) })),
      ...(comments.results as any[]).map((r) => ({ type: "comment", taskId: r.task_id, listId: r.list_id, title: r.title, snippet: snip(r.body) })),
    ],
  });
});

// ---------- custom fields ----------
app.post("/api/lists/:id/fields", async (c: AppCtx) => {
  const l = await one<any>(c, "SELECT * FROM lists WHERE id = ?", param(c, "id"));
  await need(c, l.workspace_id, "admin");
  const b = await parse(c, createFieldSchema);
  if (b.type === "dropdown" && !(b.options?.length)) throw new HTTPException(400, { message: "A dropdown field needs at least one option" });
  const count = await c.env.DB.prepare("SELECT count(*) AS n FROM custom_fields WHERE list_id = ?").bind(l.id).first<{ n: number }>();
  if (count!.n >= 25) throw new HTTPException(400, { message: "A list can have at most 25 custom fields" });
  const id = uid();
  const pos = await c.env.DB.prepare("SELECT COALESCE(MAX(position),0)+1000 AS p FROM custom_fields WHERE list_id = ?").bind(l.id).first<{ p: number }>();
  await c.env.DB.prepare("INSERT INTO custom_fields (id, list_id, name, type, options, position) VALUES (?,?,?,?,?,?)")
    .bind(id, l.id, b.name, b.type, JSON.stringify(b.type === "dropdown" ? b.options : []), pos!.p).run();
  return c.json({ id }, 201);
});

app.patch("/api/fields/:id", async (c: AppCtx) => {
  const f = await one<any>(c, "SELECT f.*, l.workspace_id FROM custom_fields f JOIN lists l ON l.id = f.list_id WHERE f.id = ?", param(c, "id"));
  await need(c, f.workspace_id, "admin");
  const b = await parse(c, patchFieldSchema);
  if (b.options && f.type !== "dropdown") throw new HTTPException(400, { message: "Only dropdown fields have options" });
  if (b.options && !b.options.length) throw new HTTPException(400, { message: "A dropdown field needs at least one option" });
  await c.env.DB.prepare("UPDATE custom_fields SET name = ?, options = ?, position = ? WHERE id = ?")
    .bind(b.name ?? f.name, b.options ? JSON.stringify(b.options) : f.options, b.position ?? f.position, f.id).run();
  return c.json({ ok: true });
});

app.delete("/api/fields/:id", async (c: AppCtx) => {
  const f = await one<any>(c, "SELECT f.*, l.workspace_id FROM custom_fields f JOIN lists l ON l.id = f.list_id WHERE f.id = ?", param(c, "id"));
  await need(c, f.workspace_id, "admin");
  await c.env.DB.prepare("DELETE FROM custom_fields WHERE id = ?").bind(f.id).run();
  return c.json({ ok: true });
});

app.put("/api/tasks/:id/fields/:fieldId", async (c: AppCtx) => {
  const t = await loadTask(c, param(c, "id"));
  await need(c, t.workspace_id, "member");
  const f = await one<any>(c, "SELECT * FROM custom_fields WHERE id = ? AND list_id = ?", param(c, "fieldId"), t.list_id);
  const { value } = await parse(c, setFieldValueSchema);
  if (value === null || value === "") {
    await c.env.DB.prepare("DELETE FROM custom_field_values WHERE task_id = ? AND field_id = ?").bind(t.id, f.id).run();
    return c.json({ ok: true });
  }
  const bad = (m: string) => new HTTPException(400, { message: m });
  switch (f.type) {
    case "number": if (!Number.isFinite(Number(value))) throw bad("Enter a valid number"); break;
    case "checkbox": if (value !== "true" && value !== "false") throw bad("Invalid checkbox value"); break;
    case "date": if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw bad("Enter a valid date"); break;
    case "url": if (!/^https?:\/\/[^\s]+$/i.test(value)) throw bad("Enter a URL starting with http:// or https://"); break;
    case "dropdown": if (!(JSON.parse(f.options) as string[]).includes(value)) throw bad("Choose one of the listed options"); break;
    case "person": {
      const m = await c.env.DB.prepare("SELECT 1 AS x FROM memberships WHERE workspace_id = ? AND user_id = ?").bind(t.workspace_id, value).first();
      if (!m) throw bad("That person is not in this workspace");
      break;
    }
  }
  await c.env.DB.prepare(
    "INSERT INTO custom_field_values (task_id, field_id, value) VALUES (?,?,?) ON CONFLICT(task_id, field_id) DO UPDATE SET value = excluded.value",
  ).bind(t.id, f.id, value).run();
  return c.json({ ok: true });
});

// ---------- dependencies ----------
app.post("/api/tasks/:id/dependencies", async (c: AppCtx) => {
  const t = await loadTask(c, param(c, "id"));
  await need(c, t.workspace_id, "member");
  const { blockedById } = await parse(c, dependencySchema);
  if (blockedById === t.id) throw new HTTPException(400, { message: "A task cannot block itself" });
  const other = await one<any>(c, "SELECT id, workspace_id FROM tasks WHERE id = ?", blockedById);
  if (other.workspace_id !== t.workspace_id) throw new HTTPException(404, { message: "Not found" });
  // Reject cycles: the proposed blocker must not already depend (transitively) on this task.
  const cycle = await c.env.DB.prepare(
    `WITH RECURSIVE anc(id) AS (
       SELECT blocked_by_id FROM task_dependencies WHERE task_id = ?1
       UNION SELECT d.blocked_by_id FROM task_dependencies d JOIN anc ON d.task_id = anc.id
     ) SELECT 1 AS x FROM anc WHERE id = ?2 LIMIT 1`,
  ).bind(blockedById, t.id).first();
  if (cycle) throw new HTTPException(400, { message: "That would create a circular dependency" });
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT OR IGNORE INTO task_dependencies (task_id, blocked_by_id) VALUES (?,?)").bind(t.id, blockedById),
    logActivity(c, t.workspace_id, "task", t.id, "dependency_added", { blockedById }),
  ]);
  return c.json({ ok: true }, 201);
});

app.delete("/api/tasks/:id/dependencies/:blockedById", async (c: AppCtx) => {
  const t = await loadTask(c, param(c, "id"));
  await need(c, t.workspace_id, "member");
  await c.env.DB.prepare("DELETE FROM task_dependencies WHERE task_id = ? AND blocked_by_id = ?").bind(t.id, param(c, "blockedById")).run();
  return c.json({ ok: true });
});

// ---------- time tracking ----------
const mapTime = (r: any) => ({ id: r.id, taskId: r.task_id, userId: r.user_id, userName: r.user_name, startedAt: r.started_at, durationSec: r.duration_sec, note: r.note });
const TIME_SELECT = "SELECT te.*, u.name AS user_name FROM time_entries te JOIN users u ON u.id = te.user_id";
const secondsSince = (iso: string) => Math.max(60, Math.round((Date.now() - new Date(iso).getTime()) / 1000));

app.get("/api/tasks/:id/time", async (c: AppCtx) => {
  const t = await loadTask(c, param(c, "id"));
  await need(c, t.workspace_id, "guest", t.space_id);
  const { results } = await c.env.DB.prepare(`${TIME_SELECT} WHERE te.task_id = ? ORDER BY te.started_at DESC LIMIT 100`).bind(t.id).all();
  return c.json({ entries: results.map(mapTime) });
});

app.post("/api/tasks/:id/time", async (c: AppCtx) => {
  const t = await loadTask(c, param(c, "id"));
  await need(c, t.workspace_id, "member");
  const b = await parse(c, manualTimeSchema);
  const id = uid();
  await c.env.DB.prepare("INSERT INTO time_entries (id, task_id, workspace_id, user_id, started_at, duration_sec, note) VALUES (?,?,?,?,?,?,?)")
    .bind(id, t.id, t.workspace_id, c.get("userId"), b.startedAt ?? now(), b.durationSec, b.note ?? "").run();
  return c.json({ id }, 201);
});

app.post("/api/tasks/:id/time/start", async (c: AppCtx) => {
  const t = await loadTask(c, param(c, "id"));
  await need(c, t.workspace_id, "member");
  const me = c.get("userId");
  const running = await c.env.DB.prepare("SELECT id, started_at FROM time_entries WHERE user_id = ? AND duration_sec IS NULL").bind(me).all<any>();
  const id = uid();
  await c.env.DB.batch([
    // One running timer per person: starting a new one stops the old one.
    ...running.results.map((r) => c.env.DB.prepare("UPDATE time_entries SET duration_sec = ? WHERE id = ?").bind(secondsSince(r.started_at), r.id)),
    c.env.DB.prepare("INSERT INTO time_entries (id, task_id, workspace_id, user_id, started_at) VALUES (?,?,?,?,?)").bind(id, t.id, t.workspace_id, me, now()),
  ]);
  return c.json({ id }, 201);
});

app.post("/api/time/:id/stop", async (c: AppCtx) => {
  const e = await one<any>(c, "SELECT * FROM time_entries WHERE id = ?", param(c, "id"));
  await need(c, e.workspace_id, "member");
  if (e.user_id !== c.get("userId")) throw new HTTPException(403, { message: "That is not your timer" });
  if (e.duration_sec !== null) return c.json({ ok: true });
  await c.env.DB.prepare("UPDATE time_entries SET duration_sec = ? WHERE id = ?").bind(secondsSince(e.started_at), e.id).run();
  return c.json({ ok: true });
});

app.delete("/api/time/:id", async (c: AppCtx) => {
  const e = await one<any>(c, "SELECT * FROM time_entries WHERE id = ?", param(c, "id"));
  const role = await need(c, e.workspace_id, "member");
  if (e.user_id !== c.get("userId") && RANK[role] < RANK.admin) throw new HTTPException(403, { message: "You can only delete your own time entries" });
  await c.env.DB.prepare("DELETE FROM time_entries WHERE id = ?").bind(e.id).run();
  return c.json({ ok: true });
});

app.get("/api/workspaces/:wid/timer", async (c: AppCtx) => {
  const wid = param(c, "wid");
  await need(c, wid);
  const row = await c.env.DB.prepare(
    `SELECT te.id, te.task_id, te.started_at, t.title, t.list_id FROM time_entries te JOIN tasks t ON t.id = te.task_id
     WHERE te.user_id = ? AND te.workspace_id = ? AND te.duration_sec IS NULL LIMIT 1`,
  ).bind(c.get("userId"), wid).first<any>();
  return c.json({ running: row ? { id: row.id, taskId: row.task_id, taskTitle: row.title, listId: row.list_id, startedAt: row.started_at } : null });
});

// ---------- saved views ----------
app.post("/api/lists/:id/views", async (c: AppCtx) => {
  const l = await one<any>(c, "SELECT * FROM lists WHERE id = ?", param(c, "id"));
  await need(c, l.workspace_id, "member");
  const b = await parse(c, createViewSchema);
  const count = await c.env.DB.prepare("SELECT count(*) AS n FROM saved_views WHERE list_id = ? AND owner_id = ?").bind(l.id, c.get("userId")).first<{ n: number }>();
  if (count!.n >= 30) throw new HTTPException(400, { message: "You can save up to 30 views per list" });
  const id = uid();
  await c.env.DB.prepare("INSERT INTO saved_views (id, workspace_id, list_id, owner_id, name, config, shared) VALUES (?,?,?,?,?,?,?)")
    .bind(id, l.workspace_id, l.id, c.get("userId"), b.name, JSON.stringify(viewConfigSchema.parse(b.config)), b.shared ? 1 : 0).run();
  return c.json({ id }, 201);
});

app.delete("/api/views/:id", async (c: AppCtx) => {
  const v = await one<any>(c, "SELECT * FROM saved_views WHERE id = ?", param(c, "id"));
  const role = await need(c, v.workspace_id, "member");
  if (v.owner_id !== c.get("userId") && RANK[role] < RANK.admin) throw new HTTPException(403, { message: "Only the creator or an admin can delete this view" });
  await c.env.DB.prepare("DELETE FROM saved_views WHERE id = ?").bind(v.id).run();
  return c.json({ ok: true });
});

// ---------- activity ----------
app.get("/api/tasks/:id/activity", async (c: AppCtx) => {
  const t = await loadTask(c, param(c, "id"));
  await need(c, t.workspace_id, "guest", t.space_id);
  const { results } = await c.env.DB.prepare(
    `SELECT a.id, a.action, a.detail, a.created_at, u.name AS actor_name FROM activity_events a JOIN users u ON u.id = a.actor_id
     WHERE a.entity_type = 'task' AND a.entity_id = ? ORDER BY a.created_at DESC, a.rowid DESC LIMIT 50`,
  ).bind(t.id).all<any>();
  return c.json({
    events: results.map((r) => ({ id: r.id, actorName: r.actor_name, action: r.action, detail: r.detail ? JSON.parse(r.detail) : null, createdAt: r.created_at })),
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
  return c.json({ ok: true });
});

// ---------- automations ----------
app.post("/api/lists/:id/automations", async (c: AppCtx) => {
  const l = await one<any>(c, "SELECT * FROM lists WHERE id = ?", param(c, "id"));
  await need(c, l.workspace_id, "admin");
  const b = await parse(c, createAutomationSchema);
  const bad = (m: string) => new HTTPException(400, { message: m });
  const count = await c.env.DB.prepare("SELECT count(*) AS n FROM automations WHERE list_id = ?").bind(l.id).first<{ n: number }>();
  if (count!.n >= MAX_AUTOMATIONS_PER_LIST) throw bad(`A list can have at most ${MAX_AUTOMATIONS_PER_LIST} automations`);
  const inList = async (statusId: string) => !!(await c.env.DB.prepare("SELECT 1 AS x FROM statuses WHERE id = ? AND list_id = ?").bind(statusId, l.id).first());
  if (b.triggerType === "status_changed" && b.triggerValue && !(await inList(b.triggerValue))) throw bad("Trigger status is not in this list");
  switch (b.actionType) {
    case "assign_user": {
      const m = await c.env.DB.prepare("SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?").bind(l.workspace_id, b.actionValue).first<{ role: Role }>();
      if (!m || m.role === "guest") throw bad("Choose a member of this workspace");
      break;
    }
    case "set_priority": if (!(PRIORITIES as readonly string[]).includes(b.actionValue)) throw bad("Invalid priority"); break;
    case "set_due_in_days": if (!/^\d{1,3}$/.test(b.actionValue) || Number(b.actionValue) > 365) throw bad("Enter a number of days from 0 to 365"); break;
    case "set_status": if (!(await inList(b.actionValue))) throw bad("Target status is not in this list"); break;
  }
  const id = uid();
  await c.env.DB.prepare(
    "INSERT INTO automations (id, workspace_id, list_id, name, trigger_type, trigger_value, action_type, action_value, created_by) VALUES (?,?,?,?,?,?,?,?,?)",
  ).bind(id, l.workspace_id, l.id, b.name, b.triggerType, b.triggerType === "status_changed" ? b.triggerValue ?? null : null, b.actionType, b.actionValue, c.get("userId")).run();
  return c.json({ id }, 201);
});

app.patch("/api/automations/:id", async (c: AppCtx) => {
  const a = await one<any>(c, "SELECT * FROM automations WHERE id = ?", param(c, "id"));
  await need(c, a.workspace_id, "admin");
  const b = await parse(c, patchAutomationSchema);
  await c.env.DB.prepare("UPDATE automations SET enabled = ?, name = ? WHERE id = ?").bind(b.enabled === undefined ? a.enabled : b.enabled ? 1 : 0, b.name ?? a.name, a.id).run();
  return c.json({ ok: true });
});

app.delete("/api/automations/:id", async (c: AppCtx) => {
  const a = await one<any>(c, "SELECT * FROM automations WHERE id = ?", param(c, "id"));
  await need(c, a.workspace_id, "admin");
  await c.env.DB.prepare("DELETE FROM automations WHERE id = ?").bind(a.id).run();
  return c.json({ ok: true });
});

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

// ---------- docs ----------
const mapDocSummary = (r: any) => ({ id: r.id, spaceId: r.space_id, title: r.title, updatedAt: r.updated_at, updatedByName: r.updated_by_name });
const DOC_SELECT = "SELECT d.*, u.name AS updated_by_name, cu.name AS created_by_name FROM docs d JOIN users u ON u.id = d.updated_by JOIN users cu ON cu.id = d.created_by";

app.get("/api/workspaces/:wid/docs", async (c: AppCtx) => {
  const wid = param(c, "wid");
  const role = await need(c, wid);
  const guest = role === "guest";
  const { results } = await c.env.DB.prepare(
    `${DOC_SELECT} WHERE d.workspace_id = ?1${guest ? " AND d.space_id IN (SELECT space_id FROM guest_spaces WHERE user_id = ?2)" : ""} ORDER BY d.updated_at DESC LIMIT 200`,
  ).bind(...(guest ? [wid, c.get("userId")] : [wid])).all();
  return c.json({ docs: results.map(mapDocSummary) });
});

app.post("/api/spaces/:id/docs", async (c: AppCtx) => {
  const s = await one<any>(c, "SELECT * FROM spaces WHERE id = ?", param(c, "id"));
  await need(c, s.workspace_id, "member");
  const b = await parse(c, createDocSchema);
  const id = uid(), t = now();
  await c.env.DB.prepare("INSERT INTO docs (id, workspace_id, space_id, title, body, created_by, updated_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .bind(id, s.workspace_id, s.id, b.title, b.body, c.get("userId"), c.get("userId"), t, t).run();
  return c.json({ id, updatedAt: t }, 201);
});

app.get("/api/docs/:id", async (c: AppCtx) => {
  const d = await one<any>(c, `${DOC_SELECT} WHERE d.id = ?`, param(c, "id"));
  await need(c, d.workspace_id, "guest", d.space_id);
  return c.json({ doc: { ...mapDocSummary(d), body: d.body, createdByName: d.created_by_name } });
});

app.patch("/api/docs/:id", async (c: AppCtx) => {
  const d = await one<any>(c, "SELECT * FROM docs WHERE id = ?", param(c, "id"));
  await need(c, d.workspace_id, "member");
  const b = await parse(c, patchDocSchema);
  if (b.baseUpdatedAt && b.baseUpdatedAt !== d.updated_at) {
    throw new HTTPException(409, { message: "Someone else saved this doc while you were editing. Copy your changes, reload, and apply them again." });
  }
  const t = now();
  await c.env.DB.prepare("UPDATE docs SET title = ?, body = ?, updated_by = ?, updated_at = ? WHERE id = ?")
    .bind(b.title ?? d.title, b.body ?? d.body, c.get("userId"), t, d.id).run();
  return c.json({ ok: true, updatedAt: t });
});

app.delete("/api/docs/:id", async (c: AppCtx) => {
  const d = await one<any>(c, "SELECT * FROM docs WHERE id = ?", param(c, "id"));
  const role = await need(c, d.workspace_id, "member");
  if (d.created_by !== c.get("userId") && RANK[role] < RANK.admin) throw new HTTPException(403, { message: "Only the author or an admin can delete this doc" });
  await c.env.DB.prepare("DELETE FROM docs WHERE id = ?").bind(d.id).run();
  return c.json({ ok: true });
});

app.post("/api/tasks/:id/docs", async (c: AppCtx) => {
  const t = await loadTask(c, param(c, "id"));
  await need(c, t.workspace_id, "member");
  const { docId } = await parse(c, linkDocSchema);
  const d = await one<any>(c, "SELECT id, workspace_id FROM docs WHERE id = ?", docId);
  if (d.workspace_id !== t.workspace_id) throw new HTTPException(404, { message: "Not found" });
  await c.env.DB.prepare("INSERT OR IGNORE INTO task_docs (task_id, doc_id) VALUES (?,?)").bind(t.id, d.id).run();
  return c.json({ ok: true }, 201);
});

app.delete("/api/tasks/:id/docs/:docId", async (c: AppCtx) => {
  const t = await loadTask(c, param(c, "id"));
  await need(c, t.workspace_id, "member");
  await c.env.DB.prepare("DELETE FROM task_docs WHERE task_id = ? AND doc_id = ?").bind(t.id, param(c, "docId")).run();
  return c.json({ ok: true });
});

// ---------- templates ----------
interface TemplateData {
  statuses: { name: string; category: string; color: string }[];
  fields: { name: string; type: string; options: string[] }[];
  tasks: { title: string; description: string; priority: string; status: string; estimateMin: number | null; checklist: string[]; subtasks: { title: string; status: string }[] }[];
}

app.post("/api/lists/:id/save-template", async (c: AppCtx) => {
  const l = await one<any>(c, "SELECT * FROM lists WHERE id = ?", param(c, "id"));
  await need(c, l.workspace_id, "admin");
  const { name } = await parse(c, saveTemplateSchema);
  const [statuses, fields, tasks, subs, checks] = await c.env.DB.batch([
    c.env.DB.prepare("SELECT name, category, color FROM statuses WHERE list_id = ? ORDER BY position").bind(l.id),
    c.env.DB.prepare("SELECT name, type, options FROM custom_fields WHERE list_id = ? ORDER BY position").bind(l.id),
    c.env.DB.prepare(
      `SELECT t.id, t.title, t.description, t.priority, t.estimate_min, s.name AS status FROM tasks t JOIN statuses s ON s.id = t.status_id
       WHERE t.list_id = ? AND t.parent_id IS NULL ORDER BY t.position LIMIT ?`,
    ).bind(l.id, MAX_TEMPLATE_TASKS),
    c.env.DB.prepare(
      `SELECT t.parent_id, t.title, s.name AS status FROM tasks t JOIN statuses s ON s.id = t.status_id WHERE t.list_id = ? AND t.parent_id IS NOT NULL ORDER BY t.position`,
    ).bind(l.id),
    c.env.DB.prepare("SELECT ci.task_id, ci.text FROM checklist_items ci JOIN tasks t ON t.id = ci.task_id WHERE t.list_id = ? ORDER BY ci.position").bind(l.id),
  ]);
  const data: TemplateData = {
    statuses: statuses.results as any,
    fields: (fields.results as any[]).map((f) => ({ name: f.name, type: f.type, options: JSON.parse(f.options) })),
    tasks: (tasks.results as any[]).map((t) => ({
      title: t.title, description: String(t.description).slice(0, 2000), priority: t.priority, status: t.status, estimateMin: t.estimate_min,
      checklist: (checks.results as any[]).filter((x) => x.task_id === t.id).map((x) => x.text).slice(0, 30),
      subtasks: (subs.results as any[]).filter((x) => x.parent_id === t.id).slice(0, 20).map((x) => ({ title: x.title, status: x.status })),
    })),
  };
  const id = uid();
  await c.env.DB.prepare("INSERT INTO templates (id, workspace_id, name, data, created_by) VALUES (?,?,?,?,?)")
    .bind(id, l.workspace_id, name, JSON.stringify(data), c.get("userId")).run();
  return c.json({ id, taskCount: data.tasks.length }, 201);
});

app.get("/api/workspaces/:wid/templates", async (c: AppCtx) => {
  const wid = param(c, "wid");
  await need(c, wid, "member");
  const { results } = await c.env.DB.prepare("SELECT id, name, data, created_at FROM templates WHERE workspace_id = ? ORDER BY name").bind(wid).all<any>();
  return c.json({
    templates: results.map((r) => {
      const d = JSON.parse(r.data) as TemplateData;
      return { id: r.id, name: r.name, taskCount: d.tasks.length, statusCount: d.statuses.length, fieldCount: d.fields.length, createdAt: r.created_at };
    }),
  });
});

app.delete("/api/templates/:id", async (c: AppCtx) => {
  const tpl = await one<any>(c, "SELECT * FROM templates WHERE id = ?", param(c, "id"));
  await need(c, tpl.workspace_id, "admin");
  await c.env.DB.prepare("DELETE FROM templates WHERE id = ?").bind(tpl.id).run();
  return c.json({ ok: true });
});

app.post("/api/spaces/:id/lists-from-template", async (c: AppCtx) => {
  const s = await one<any>(c, "SELECT * FROM spaces WHERE id = ?", param(c, "id"));
  await need(c, s.workspace_id, "member");
  const b = await parse(c, fromTemplateSchema);
  const tpl = await one<any>(c, "SELECT * FROM templates WHERE id = ? AND workspace_id = ?", b.templateId, s.workspace_id);
  const data = JSON.parse(tpl.data) as TemplateData;
  const db = c.env.DB, me = c.get("userId"), wid = s.workspace_id;
  const listId = uid();
  const pos = await db.prepare("SELECT COALESCE(MAX(position),0)+1000 AS p FROM lists WHERE space_id = ?").bind(s.id).first<{ p: number }>();
  const statusIds = new Map<string, string>();
  const stmts: D1PreparedStatement[] = [db.prepare("INSERT INTO lists (id, space_id, workspace_id, name, position) VALUES (?,?,?,?,?)").bind(listId, s.id, wid, b.name, pos!.p)];
  data.statuses.forEach((st, i) => {
    const sid = uid(); statusIds.set(st.name, sid);
    stmts.push(db.prepare("INSERT INTO statuses (id, list_id, name, category, color, position) VALUES (?,?,?,?,?,?)").bind(sid, listId, st.name, st.category, st.color, (i + 1) * 1000));
  });
  data.fields.forEach((f, i) => stmts.push(db.prepare("INSERT INTO custom_fields (id, list_id, name, type, options, position) VALUES (?,?,?,?,?,?)").bind(uid(), listId, f.name, f.type, JSON.stringify(f.options), (i + 1) * 1000)));
  const firstStatus = statusIds.values().next().value as string;
  data.tasks.forEach((t, i) => {
    const tid = uid();
    stmts.push(db.prepare(
      "INSERT INTO tasks (id, workspace_id, list_id, title, description, status_id, priority, position, created_by, estimate_min) VALUES (?,?,?,?,?,?,?,?,?,?)",
    ).bind(tid, wid, listId, t.title, t.description, statusIds.get(t.status) ?? firstStatus, t.priority, (i + 1) * 1000, me, t.estimateMin));
    t.checklist.forEach((text, j) => stmts.push(db.prepare("INSERT INTO checklist_items (id, task_id, text, position) VALUES (?,?,?,?)").bind(uid(), tid, text, (j + 1) * 1000)));
    t.subtasks.forEach((st, j) => stmts.push(db.prepare(
      "INSERT INTO tasks (id, workspace_id, list_id, parent_id, title, status_id, position, created_by) VALUES (?,?,?,?,?,?,?,?)",
    ).bind(uid(), wid, listId, tid, st.title, statusIds.get(st.status) ?? firstStatus, (j + 1) * 1000, me)));
  });
  stmts.push(logActivity(c, wid, "list", listId, "created_from_template", { template: tpl.name }));
  // D1 batches are atomic; keep chunks modest so large templates stay within per-request limits.
  for (let i = 0; i < stmts.length; i += 90) await db.batch(stmts.slice(i, i + 90));
  return c.json({ id: listId }, 201);
});

/** A workspace's time zone (India time if the row predates time zones). */
export async function wsTimezone(env: Env, wid: string): Promise<string> {
  const r = await env.DB.prepare("SELECT timezone FROM workspaces WHERE id = ?").bind(wid).first<{ timezone: string | null }>();
  return r?.timezone || DEFAULT_TIMEZONE;
}

app.notFound((c) => c.json({ error: { message: "Not found" } }, 404));

/** Daily job (Cloudflare Cron Trigger, free): due-soon and overdue reminders, de-duplicated per task and person. */
export async function runReminders(env: Env, at: Date = new Date()) {
  for (const tz of await workspaceTimezones(env)) await runRemindersFor(env, tz, at);
}
async function runRemindersFor(env: Env, tz: string, at: Date) {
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

export default {
  fetch: app.fetch,
  scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    // Every 10 minutes: push anything not pushed yet, and the day's deadline reminders once their time has come.
    ctx.waitUntil((async () => { await sendPendingPushes(env); await runPushReminders(env); })().catch((e) => console.error("push job failed:", (e as Error).message)));
    if (event.cron !== DAILY_CRON) return;
    ctx.waitUntil(
      (async () => {
        await env.DB.prepare("DELETE FROM login_codes WHERE expires_at < ?").bind(new Date(Date.now() - 3600_000).toISOString()).run();
        await runReminders(env);
        // Reminders are new notifications: send them to instant-mode people now, and everyone's digest.
        await sendPendingEmails(env, "instant");
        await sendPendingEmails(env, "digest");
      })().catch((e) => console.error("scheduled job failed:", (e as Error).message)),
    );
  },
};
