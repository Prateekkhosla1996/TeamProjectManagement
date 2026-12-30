import { z } from "zod";

export const ROLES = ["owner", "admin", "member", "guest"] as const;
export type Role = (typeof ROLES)[number];

export const PRIORITIES = ["none", "low", "normal", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const RECURRENCES = ["daily", "weekly", "monthly"] as const;
export type Recurrence = (typeof RECURRENCES)[number];
/** Weekdays as numbers, 0 = Sunday … 6 = Saturday. */
export const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
/** -1 stands for "the last day of the month". */
export const LAST_DAY_OF_MONTH = -1;
const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;
export const monthDayLabel = (d: number) => (d === LAST_DAY_OF_MONTH ? "the last day" : `the ${ordinal(d)}`);
/** "daily", "weekly on Mon, Wed", "monthly on the 15th", "monthly on the last day". */
export function describeRepeat(t: { recurrence: Recurrence | null; repeatWeekdays?: number[] | null; repeatMonthDay?: number | null }): string {
  if (!t.recurrence) return "";
  if (t.recurrence === "weekly" && t.repeatWeekdays?.length) return `weekly on ${[...t.repeatWeekdays].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => WEEKDAY_SHORT[d]).join(", ")}`;
  if (t.recurrence === "monthly" && t.repeatMonthDay) return `monthly on ${monthDayLabel(t.repeatMonthDay)}`;
  return t.recurrence;
}
/**
 * The next due date of a repeating task after `date` (YYYY-MM-DD):
 *  - daily: the next day;
 *  - weekly: the next of the chosen weekdays (or a week later if none were chosen);
 *  - monthly: the chosen day of next month, moved to the month's last day when the month is shorter (or, if no day
 *    was chosen, the same day as `date` next month, clamped the same way).
 */
export function nextOccurrence(date: string, rec: Recurrence, rule: { weekdays?: number[] | null; monthDay?: number | null } = {}): string {
  const d = new Date(date + "T00:00:00Z");
  if (rec === "daily") d.setUTCDate(d.getUTCDate() + 1);
  else if (rec === "weekly") {
    const days = new Set((rule.weekdays ?? []).filter((x) => x >= 0 && x <= 6));
    if (!days.size) d.setUTCDate(d.getUTCDate() + 7);
    else do d.setUTCDate(d.getUTCDate() + 1); while (!days.has(d.getUTCDay()));
  } else {
    const want = rule.monthDay ?? d.getUTCDate();
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return new Date(Date.UTC(y, m, want === LAST_DAY_OF_MONTH ? last : Math.min(want, last))).toISOString().slice(0, 10);
  }
  return d.toISOString().slice(0, 10);
}
/** The first date on or after `from` that fits the rule (used to line the due date up with newly chosen days). */
export function firstOccurrenceFrom(from: string, rec: Recurrence, rule: { weekdays?: number[] | null; monthDay?: number | null } = {}): string {
  const d = new Date(from + "T00:00:00Z");
  if (rec === "weekly" && rule.weekdays?.length) { while (!rule.weekdays.includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); }
  if (rec === "monthly" && rule.monthDay) {
    const y = d.getUTCFullYear(), m = d.getUTCMonth();
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const day = rule.monthDay === LAST_DAY_OF_MONTH ? last : Math.min(rule.monthDay, last);
    return day >= d.getUTCDate() ? new Date(Date.UTC(y, m, day)).toISOString().slice(0, 10) : nextOccurrence(new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10), "monthly", rule);
  }
  return from;
}

export interface RepeatRule { dueDate: string | null; recurrence: Recurrence | null; repeatWeekdays?: number[] | null; repeatMonthDay?: number | null; repeatUntil?: string | null }
/** The date after the due date that the task repeats on (the first on or after `notBefore`, if given), or null when the repeat has ended. */
export function nextRepeat(t: RepeatRule, notBefore = ""): string | null {
  if (!t.recurrence || !t.dueDate) return null;
  const rule = { weekdays: t.repeatWeekdays, monthDay: t.repeatMonthDay ?? Number(t.dueDate.slice(8)) };
  let d = nextOccurrence(t.dueDate, t.recurrence, rule);
  while (d < notBefore) d = nextOccurrence(d, t.recurrence, rule);
  return t.repeatUntil && d > t.repeatUntil ? null : d;
}
/** Dates from `from` to `to` on which later copies of this task will be due. Only the newest open copy has any. */
export function upcomingRepeats(t: RepeatRule & { completedAt: string | null; parentId: string | null; repeatNextId: string | null; standing?: Standing | null }, from: string, to: string): string[] {
  const out: string[] = [];
  if (t.completedAt || t.parentId || t.repeatNextId || t.standing) return out;
  for (let d = nextRepeat(t, from); d && d <= to; d = nextRepeat({ ...t, repeatMonthDay: t.repeatMonthDay ?? Number(t.dueDate!.slice(8)), dueDate: d })) out.push(d);
  return out;
}
/**
 * Someone may have entered the day a repeat should end as the due date. When the due date is several repeats away, this
 * is the date the first one would normally have (from today, or the start date if later); otherwise null.
 */
export function earlierFirstDate(t: RepeatRule & { startDate: string | null }, today: string): string | null {
  if (!t.recurrence || !t.dueDate) return null;
  const first = firstOccurrenceFrom(t.startDate && t.startDate > today ? t.startDate : today, t.recurrence, {
    weekdays: t.repeatWeekdays?.length ? t.repeatWeekdays : [new Date(t.dueDate + "T00:00:00Z").getUTCDay()],
    monthDay: t.repeatMonthDay ?? Number(t.dueDate.slice(8)),
  });
  const gap = (Date.parse(t.dueDate) - Date.parse(first)) / 864e5;
  return gap > { daily: 7, weekly: 14, monthly: 62 }[t.recurrence] ? first : null;
}

export const STATUS_CATEGORIES = ["todo", "active", "done"] as const;
/**
 * The built-in statuses every list has besides its own. They need a reason, and cannot be edited or deleted.
 * Delayed work goes on and still counts as late; work on hold pauses; closed work has ended without being finished.
 */
export const TASK_STATES = ["delayed", "on_hold", "closed"] as const;
export type TaskState = (typeof TASK_STATES)[number];
export type StatusCategory = (typeof STATUS_CATEGORIES)[number] | TaskState;
export const STATE_LABEL: Record<TaskState, string> = { delayed: "Delayed", on_hold: "On hold", closed: "Closed" };
export const STATE_QUESTION: Record<TaskState, string> = { delayed: "Why is this delayed?", on_hold: "Why is this on hold?", closed: "Why is this closed?" };
/** Work that has stopped, for now or for good: never late, and no reminders. */
export type Standing = Exclude<TaskState, "delayed">;
export const isTaskState = (s: string | null | undefined): s is TaskState => (TASK_STATES as readonly (string | null | undefined)[]).includes(s);
/** The built-in statuses as a list shows them. Their id is the state itself, the same in every list. */
export const stateStatuses = (listId: string): Status[] => [
  { id: "delayed", listId, name: STATE_LABEL.delayed, category: "delayed", color: "#c2410c", position: 1e9 - 1 },
  { id: "on_hold", listId, name: STATE_LABEL.on_hold, category: "on_hold", color: "#7c3aed", position: 1e9 },
  { id: "closed", listId, name: STATE_LABEL.closed, category: "closed", color: "#64748b", position: 1e9 + 1 },
];
export const MAX_REASON = 120;
/** Why something is on hold or closed: one line. */
export const reasonSchema = z.string().transform((s) => s.replace(/\s+/g, " ").trim()).pipe(z.string().min(1, "Write one line saying why").max(MAX_REASON, `Keep the reason to one line (${MAX_REASON} characters)`));

export const DEFAULT_STATUSES: { name: string; category: StatusCategory; color: string }[] = [
  { name: "To Do", category: "todo", color: "#94a3b8" },
  { name: "In Progress", category: "active", color: "#3b82f6" },
  { name: "Review", category: "active", color: "#f59e0b" },
  { name: "Done", category: "done", color: "#22c55e" },
];

// ---------- request schemas ----------
const email = z.string().trim().toLowerCase().email().max(200);

export const registerSchema = z.object({
  email,
  name: z.string().trim().min(1).max(100),
  password: z.string().min(8).max(200),
  inviteToken: z.string().optional(),
});
export const forgotSchema = z.object({ email });
export const resetSchema = z.object({
  token: z.string().min(20).max(100),
  password: z.string().min(8).max(200),
});
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(8).max(200),
});
export const MAX_LIST_TASKS = 2000;
export const loginSchema = z.object({ email, password: z.string().min(1).max(200) });

export const createInviteSchema = z.object({ role: z.enum(["admin", "member", "guest"]).default("member"), singleUse: z.boolean().default(false) });
// ---------- time zones ----------
/** New and existing workspaces start in India time; the owner can change it. */
export const DEFAULT_TIMEZONE = "Asia/Kolkata";
/** True for an IANA time zone name the runtime knows, such as "Asia/Kolkata" or "America/New_York". */
export function isTimeZone(tz: string): boolean {
  if (!tz || tz.length > 64) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}
function zonedParts(at: Date, tz: string) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, min: +p.minute, s: +p.second };
}
const isoDay = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
/** The calendar date (YYYY-MM-DD) in a time zone at an instant, optionally some days later or earlier. */
export function localDate(tz: string, at: Date = new Date(), offsetDays = 0): string {
  const p = zonedParts(at, tz);
  return isoDay(p.y, p.m, p.d + offsetDays);
}
/** Minutes since local midnight in a time zone (0–1439). */
export function localMinuteOfDay(tz: string, at: Date = new Date()): number {
  const p = zonedParts(at, tz);
  return p.h * 60 + p.min;
}
/** How many minutes the zone is ahead of UTC at that instant (330 for India, -240 for New York in summer). */
export function utcOffsetMinutes(tz: string, at: Date = new Date()): number {
  const p = zonedParts(at, tz);
  return Math.round((Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(at.getTime() / 1000) * 1000) / 60000);
}
/** The UTC instant at which a local calendar day (YYYY-MM-DD) begins in a time zone. */
export function localDayStartUtc(tz: string, date: string): Date {
  const wall = Date.parse(date + "T00:00:00Z");
  let t = wall - utcOffsetMinutes(tz, new Date(wall)) * 60000;
  t = wall - utcOffsetMinutes(tz, new Date(t)) * 60000; // once more, in case a clock change falls in between
  return new Date(t);
}
/** The Monday (YYYY-MM-DD) of the local week containing an instant. */
export function localWeekStart(tz: string, at: Date = new Date()): string {
  const d = localDate(tz, at);
  const dow = new Date(d + "T00:00:00Z").getUTCDay();
  const [y, m, dd] = d.split("-").map(Number);
  return isoDay(y, m, dd - ((dow + 6) % 7));
}

/** Workspace settings the owner can change: its name and its time zone. */
export const updateWorkspaceSchema = z.object({
  name: z.string().trim().min(1, "Enter a name").max(80).optional(),
  timezone: z.string().refine(isTimeZone, "Choose a valid time zone").optional(),
}).refine((b) => b.name !== undefined || b.timezone !== undefined, "Nothing to change");
/** Add someone by email: they get an emailed invite (or, if they already have an account, are added at once). */
export const addMemberSchema = z.object({
  email,
  name: z.string().trim().max(80).optional(),
  role: z.enum(["admin", "member", "guest"]).default("member"),
});
export interface AddMemberResult {
  /** "added": they already had an account and are now in; "invited": an invite went to their email. */
  status: "added" | "invited";
  email: string;
  role: "admin" | "member" | "guest";
  /** Whether the email went out. If not, `link` can be shared by hand. */
  emailed: boolean;
  emailError?: string;
  link: string;
}
/** What the sign-up page can show about an invite (only to someone holding its link). */
export interface InvitePreview { workspaceName: string; role: "admin" | "member" | "guest"; invitedBy: string; email: string | null; name: string | null }
export interface InviteInfo {
  id: number; role: "admin" | "member" | "guest"; createdByName: string; createdAt: string; expiresAt: string;
  uses: number; maxUses: number | null; mine: boolean;
  /** Set when the invite was sent to one email address; only that address can use it. */
  email?: string | null;
  name?: string | null;
  /** Only the person who made a link can see it again, so one admin cannot pick up another admin's admin link. */
  token?: string;
}
export const updateMemberSchema = z.object({ role: z.enum(ROLES) });
/** A name-only person: someone who can be assigned work but has no account. */
export const personNameSchema = z.object({ name: z.string().trim().min(1).max(80) });
/** The answer on the "Allow this app?" page of the Claude connector. */
export const connectConsentSchema = z.object({ handle: z.string().min(1).max(200), allow: z.boolean(), write: z.boolean().optional() });
/** A browser's push subscription (PushSubscription.toJSON()), plus a short device label. */
const b64urlKey = (min: number, max: number) => z.string().regex(/^[A-Za-z0-9_-]+$/).min(min).max(max);
export const pushSubscriptionSchema = z.object({
  endpoint: z.string().url().max(1000),
  keys: z.object({ p256dh: b64urlKey(86, 88), auth: b64urlKey(22, 24) }),
  device: z.string().max(80).optional(),
});
export const pushRemoveSchema = z.object({ endpoint: z.string().max(1000).optional(), id: z.string().max(64).optional() });
export const mergePersonSchema = z.object({ intoUserId: z.string().min(1).max(64) });

export const nameSchema = z.object({
  name: z.string().trim().min(1).max(100),
  color: z.string().max(20).optional(),
});
export const patchNameSchema = nameSchema.partial().extend({
  archived: z.boolean().optional(), position: z.number().optional(),
  /** Mark the whole project (a space or a list) as delayed, put it on hold or close it, with a reason; null starts it again. */
  state: z.enum(TASK_STATES).nullable().optional(), reason: reasonSchema.optional(),
});
/** A list can also move to another space in the same workspace. */
export const patchListSchema = patchNameSchema.extend({ spaceId: z.string().max(64).optional() });

export const createStatusSchema = z.object({
  name: z.string().trim().min(1).max(50),
  category: z.enum(STATUS_CATEGORIES).default("active"),
  color: z.string().max(20).default("#94a3b8"),
});
export const patchStatusSchema = createStatusSchema.partial().extend({ position: z.number().optional() });

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();

export const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(300),
  statusId: z.string().optional(),
  parentId: z.string().nullable().optional(),
  priority: z.enum(PRIORITIES).optional(),
  dueDate: dateStr.optional(),
  assigneeIds: z.array(z.string()).max(20).optional(),
  tagIds: z.array(z.string()).max(20).optional(),
  /** Who asked for the task: a workspace member or name-only person. */
  assignedById: z.string().max(64).nullable().optional(),
});

// ---------- tags ----------
export const TAG_COLORS = ["#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#ec4899", "#8b5cf6", "#64748b"] as const;
const tagColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const createTagSchema = z.object({ name: z.string().trim().min(1).max(30), color: tagColor.optional() });
export const patchTagSchema = z.object({ name: z.string().trim().min(1).max(30).optional(), color: tagColor.optional() });
const departmentName = z.string().trim().min(1).max(40);
export const createDepartmentSchema = z.object({ name: departmentName, color: tagColor.optional() });
export const patchDepartmentSchema = z.object({ name: departmentName.optional(), color: tagColor.optional() });
export const moveToDepartmentSchema = z.object({ departmentId: z.string().max(64).nullable(), userIds: z.array(z.string().max(64)).min(1).max(500) });
export interface Tag { id: string; name: string; color: string; taskCount: number }
export const patchTaskSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  description: z.string().max(20000).optional(),
  statusId: z.string().optional(),
  priority: z.enum(PRIORITIES).optional(),
  startDate: dateStr.optional(),
  dueDate: dateStr.optional(),
  assigneeIds: z.array(z.string()).max(20).optional(),
  tagIds: z.array(z.string()).max(20).optional(),
  /** Who asked for the task (a member or name-only person), or null to clear. */
  assignedById: z.string().max(64).nullable().optional(),
  listId: z.string().optional(),
  position: z.number().optional(),
  estimateMin: z.number().int().min(0).max(100_000).nullable().optional(),
  recurrence: z.enum(RECURRENCES).nullable().optional(),
  /** Weekly tasks: the days to repeat on (0 = Sunday … 6 = Saturday). */
  repeatWeekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).nullable().optional(),
  /** Monthly tasks: the day of the month (1-31), or -1 for the last day. */
  repeatMonthDay: z.number().int().min(-1).max(31).refine((n) => n !== 0, "Choose a day from 1 to 31, or the last day").nullable().optional(),
  /** The last day the task may repeat on, or null for no end. */
  repeatUntil: dateStr.optional(),
  /** Needed when statusId is "delayed", "on_hold" or "closed": why, in one line. */
  reason: reasonSchema.optional(),
  /** On hold: the day to be reminded to look at it again. */
  checkOn: dateStr.optional(),
  /** Closing a repeating task: carry on with the next one (the default) or stop repeating. */
  onClose: z.enum(["next", "stop"]).optional(),
});

// ---------- v1.1: custom fields, dependencies, time, views ----------
export const FIELD_TYPES = ["text", "number", "dropdown", "date", "checkbox", "url", "person"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const createFieldSchema = z.object({
  name: z.string().trim().min(1).max(60),
  type: z.enum(FIELD_TYPES),
  options: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
});
export const patchFieldSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  options: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  position: z.number().optional(),
});
export const setFieldValueSchema = z.object({ value: z.string().max(1000).nullable() });

export const dependencySchema = z.object({ blockedById: z.string().min(1) });

export const manualTimeSchema = z.object({
  durationSec: z.number().int().min(60).max(7 * 86400),
  note: z.string().trim().max(300).optional(),
  startedAt: z.string().datetime().optional(),
});

export const viewConfigSchema = z.object({
  statusIds: z.array(z.string()).max(50).default([]),
  assigneeIds: z.array(z.string()).max(50).default([]), // "none" means unassigned
  priorities: z.array(z.enum(PRIORITIES)).max(5).default([]),
  tagIds: z.array(z.string()).max(50).default([]), // "none" means no tags
  due: z.enum(["", "overdue", "week", "next_week", "late_start", "none"]).default(""),
  text: z.string().max(100).default(""),
});
export type ViewConfig = z.infer<typeof viewConfigSchema>;
export const createViewSchema = z.object({
  name: z.string().trim().min(1).max(60),
  config: viewConfigSchema,
  shared: z.boolean().default(false),
});

// ---------- who may sign up and sign in ----------
/** "a.com, B.org" -> ["a.com", "b.org"]. An empty list means no restriction. */
export function parseAllowedDomains(csv: string | undefined | null): string[] {
  return (csv ?? "").split(",").map((d) => d.trim().toLowerCase().replace(/^@/, "")).filter(Boolean);
}
/** Exact-domain match on the part after the last "@". Sub-domains and look-alikes (netcomlearning.com.evil.io) do not match. */
export function emailDomainAllowed(email: string, allowed: string[]): boolean {
  if (allowed.length === 0) return true;
  const at = email.lastIndexOf("@");
  if (at < 1) return false;
  return allowed.includes(email.slice(at + 1).trim().toLowerCase());
}
export function domainPolicyMessage(allowed: string[]): string {
  const list = allowed.map((d) => `@${d}`);
  return `Only ${list.length > 1 ? list.slice(0, -1).join(", ") + " or " + list[list.length - 1] : list[0]} email addresses can use this app.`;
}

// ---------- file attachments (stored in D1, so deliberately small) ----------
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_TASK = 20;
/** Total attachment bytes per workspace; the free D1 database is capped at a few hundred MB overall. */
export const WORKSPACE_ATTACHMENT_QUOTA = 200 * 1024 * 1024;

// ---------- email notifications ----------
export const EMAIL_MODES = ["off", "instant", "digest"] as const;
export type EmailMode = (typeof EMAIL_MODES)[number];
export const emailPrefsSchema = z.object({ mode: z.enum(EMAIL_MODES) });
export const onboardingSchema = z.object({ tourSeen: z.boolean().optional(), checklistHidden: z.boolean().optional() });
export interface OnboardingState { tourSeen: boolean; checklistHidden: boolean }
export interface OnboardingProgress { createdTask: boolean; commented: boolean; finishedTask: boolean; emailOn: boolean }
/** Instant emails per person per day; protects the free email quota. Overflow is sent by a later daily run (within 2 days). */
export const MAX_INSTANT_EMAILS_PER_DAY = 30;

// ---------- v1.2: guests, automations, docs, templates ----------
export const guestSpacesSchema = z.object({ spaceIds: z.array(z.string()).max(100) });

export const TRIGGER_TYPES = ["status_changed", "task_created"] as const;
export const ACTION_TYPES = ["assign_user", "set_priority", "set_due_in_days", "set_status"] as const;
export type TriggerType = (typeof TRIGGER_TYPES)[number];
export type ActionType = (typeof ACTION_TYPES)[number];
export const MAX_AUTOMATIONS_PER_LIST = 20;
export const createAutomationSchema = z.object({
  name: z.string().trim().min(1).max(80),
  triggerType: z.enum(TRIGGER_TYPES),
  triggerValue: z.string().nullable().optional(),
  actionType: z.enum(ACTION_TYPES),
  actionValue: z.string().min(1).max(100),
});
export const patchAutomationSchema = z.object({ enabled: z.boolean().optional(), name: z.string().trim().min(1).max(80).optional() });

export const createDocSchema = z.object({ title: z.string().trim().min(1).max(200), body: z.string().max(100_000).default("") });
export const patchDocSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  body: z.string().max(100_000).optional(),
  /** The updatedAt the editor last saw; a mismatch means someone else saved first. */
  baseUpdatedAt: z.string().optional(),
});
export const linkDocSchema = z.object({ docId: z.string().min(1) });

export const saveTemplateSchema = z.object({ name: z.string().trim().min(1).max(80) });
export const fromTemplateSchema = z.object({ templateId: z.string().min(1), name: z.string().trim().min(1).max(100) });
export const MAX_TEMPLATE_TASKS = 100;

export const checklistItemSchema = z.object({ text: z.string().trim().min(1).max(300) });
export const patchChecklistItemSchema = z.object({
  text: z.string().trim().min(1).max(300).optional(),
  done: z.boolean().optional(),
});

export const createCommentSchema = z.object({
  body: z.string().trim().min(1).max(5000),
  mentionIds: z.array(z.string()).max(20).optional(),
});
export const patchCommentSchema = z.object({ body: z.string().trim().min(1).max(5000) });

export const NOTIFICATION_TYPES = ["assigned", "mentioned", "comment", "due_soon", "overdue"] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];
/** "check_again" is stored as "due_soon" with a dedupe key that starts with this. */
export const CHECK_AGAIN_PREFIX = "check:";

// ---------- helpers shared by client and tests ----------
/** "1h 30m", "90m", "1.5h", "45" (minutes) -> seconds, or null if it cannot be read. */
export function parseDuration(input: string): number | null {
  const s = input.trim().toLowerCase();
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(parseFloat(s) * 60);
  const m = /^(?:(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?)?\s*(?:(\d+(?:\.\d+)?)\s*m(?:in(?:ute)?s?)?)?$/.exec(s);
  if (!m || (m[1] === undefined && m[2] === undefined)) return null;
  return Math.round((parseFloat(m[1] ?? "0") * 60 + parseFloat(m[2] ?? "0")) * 60);
}
export function formatDuration(totalSec: number): string {
  const mins = Math.round(totalSec / 60);
  if (mins < 1) return totalSec > 0 ? "<1m" : "0m";
  const h = Math.floor(mins / 60), m = mins % 60;
  return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
}

// ---------- response types ----------
export interface Attachment {
  id: string; taskId: string; name: string; mime: string; kind: "image" | "file"; size: number; uploaderId: string; uploaderName: string; createdAt: string;
}
export interface Comment { id: string; taskId: string; authorId: string; authorName: string; body: string; createdAt: string; editedAt: string | null }
export interface NotificationItem {
  id: string; type: NotificationType | "check_again"; taskId: string; taskTitle: string; listId: string;
  actorName: string | null; createdAt: string; read: boolean;
  /** The first part of the comment, for mention and comment notifications (null if it was deleted). */
  snippet: string | null;
  listName: string; spaceName: string;
}
export interface SearchResult { type: "task" | "comment"; taskId: string; listId: string; title: string; snippet: string }
export interface User { id: string; email: string; name: string }
export interface MeResponse {
  user: User;
  workspaces: Workspace[];
  email: { mode: EmailMode; available: boolean };
  onboarding: OnboardingState;
}
export interface Workspace { id: string; name: string; role: Role; timezone: string }
/** placeholder: a name-only person (no account, cannot sign in, gets no notifications); email is then "". */
export interface Member { userId: string; name: string; email: string; role: Role; placeholder?: boolean; departmentId?: string | null }
/** A label for people; each person has one at most. It never changes what they can see or do. */
export interface Department { id: string; name: string; color: string }
export interface Status { id: string; listId: string; name: string; category: StatusCategory; color: string; position: number }
/** Why something is delayed, on hold or closed, who said so and when. */
export interface StateInfo { state: TaskState; reason: string; byName: string | null; at: string }
export interface ListInfo { id: string; spaceId: string; name: string; position: number; archived?: boolean; state: StateInfo | null }
export interface ArchivedData {
  spaces: { id: string; name: string; color: string; archivedAt: string; listCount: number; taskCount: number }[];
  lists: { id: string; name: string; spaceId: string; spaceName: string; archivedAt: string; taskCount: number }[];
}
/** What a permanent delete of archived items removed. */
export interface PurgeResult { spaces: number; lists: number; tasks: number }
export interface SpaceNode { id: string; name: string; color: string; position: number; lists: ListInfo[]; state: StateInfo | null }
export interface ChecklistItem { id: string; taskId: string; text: string; done: boolean; position: number }
export interface Task {
  id: string;
  listId: string;
  parentId: string | null;
  title: string;
  description: string;
  /** "delayed", "on_hold" and "closed" are the built-in statuses. */
  statusId: string;
  /** Set while the task itself is delayed, on hold or closed. resumeStatusId is the status it goes back to. */
  state: (StateInfo & { checkOn: string | null; resumeStatusId: string }) | null;
  /** On hold or closed by itself, by its parent task or by its project. Such a task is never late and sends no reminders. */
  standing: Standing | null;
  priority: Priority;
  startDate: string | null;
  dueDate: string | null;
  position: number;
  assigneeIds: string[];
  tagIds: string[];
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  subtaskCount: number;
  subtaskDone: number;
  estimateMin: number | null;
  recurrence: Recurrence | null;
  /** Weekly tasks: the days they repeat on (0 = Sunday … 6 = Saturday), or null for "a week after the due date". */
  repeatWeekdays: number[] | null;
  /** Monthly tasks: the day of the month they repeat on (-1 = last day), or null for "the due date's day". */
  repeatMonthDay: number | null;
  /** The last day the task may repeat on, or null for no end. */
  repeatUntil: string | null;
  /** The next copy of a repeating task, once it exists; the repeat then carries on from that one. */
  repeatNextId: string | null;
  /** Number of blocking tasks that are not done yet. */
  blockedCount: number;
  trackedSec: number;
  attachmentCount: number;
  /** Who asked for the task, and their name (kept even if they later leave the workspace). */
  assignedById: string | null;
  assignedByName: string | null;
}
export interface CustomField { id: string; listId: string; name: string; type: FieldType; options: string[]; position: number }
export interface SavedView { id: string; listId: string; ownerId: string; name: string; config: ViewConfig; shared: boolean }
export interface TimeEntry { id: string; taskId: string; userId: string; userName: string; startedAt: string; durationSec: number | null; note: string }
export interface ActivityItem { id: string; actorName: string; action: string; detail: Record<string, unknown> | null; createdAt: string }
export interface TaskRef { id: string; title: string; done: boolean }
export interface Automation {
  id: string; listId: string; name: string; triggerType: TriggerType; triggerValue: string | null;
  actionType: ActionType; actionValue: string; enabled: boolean;
}
export interface DocSummary { id: string; spaceId: string; title: string; updatedAt: string; updatedByName: string }
export interface DocFull extends DocSummary { body: string; createdByName: string }
export interface TemplateInfo { id: string; name: string; taskCount: number; statusCount: number; fieldCount: number; createdAt: string }
/** The AI-written brief on the dashboard. "off": not set up. "none": nothing written yet. */
export interface Brief {
  /** The workspace's local day it was written for, YYYY-MM-DD. */
  day: string;
  writtenAt: string;
  /** Can be empty, when the AI's summary did not match the numbers. */
  summary: string;
  points: { kind: "changed" | "risk" | "decision"; text: string; tasks: { id: string; title: string; listId: string }[] }[];
}
export type BriefState = { state: "off" | "none" } | { state: "ready"; brief: Brief };
/** Counts for a period, from the tasks as they are now. "stillOpen": due in the period, before today, and not finished. */
export interface PeriodStats { finished: number; onTime: number; late: number; created: number; previousFinished: number; stillOpen: number }
/** An AI-written summary of a period (days included). No points: nothing happened in it. */
export interface PeriodSummary { from: string; to: string; writtenAt: string; stats: PeriodStats; summary: string; points: Brief["points"] }
export const MAX_SUMMARY_DAYS = 366;
const realDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => { const t = Date.parse(d); return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d; }, "Choose a real date");
export const periodSummarySchema = z.object({ from: realDay, to: realDay, spaceId: z.string().max(64).optional(), listId: z.string().max(64).optional() })
  .refine((b) => b.from <= b.to, "The start date must be before the end date")
  .refine((b) => (Date.parse(b.to) - Date.parse(b.from)) / 864e5 < MAX_SUMMARY_DAYS, "Choose a period of one year at most");
/** Why a task needs someone's attention. */
export type DecisionReason = "overdue" | "unassigned" | "blocked" | "late_start" | "quiet";
export interface DecisionItem {
  id: string; title: string; listId: string; listName: string; spaceName: string; priority: Priority;
  startDate: string | null; dueDate: string | null; assigneeIds: string[];
  /** Every reason that applies. */
  reasons: DecisionReason[];
  /** Days since the last change or comment. */
  quietDays: number;
}
export interface ProjectHealth { id: string; name: string; state: "on_track" | "at_risk" | "off_track" | "on_hold"; /** Why it is on hold or delayed. */ reason?: string; open: number; done: number; overdue: number; lateStart: number }
/** All counts include subtasks and leave out archived spaces and lists, like My Tasks. */
/** What people do in the app, in broad groups. */
export type UsageKind = "created" | "finished" | "updated" | "commented" | "files" | "deleted" | "projects" | "settings";
/** One line of recent activity: "<name> <text> <target>". The task can be opened when taskId and listId are there. */
export interface UsageEvent { userId: string; name: string; kind: UsageKind; text: string; target: string | null; taskId: string | null; listId: string | null; at: string }
/** The owner's Usage page. "Active" means opened the app or changed something that day; people added by name only are left out. */
export interface UsageData {
  today: string;
  /** The first day opening the app was recorded. Before it, only people who changed something are known. */
  trackedSince: string | null;
  team: number;
  activeToday: number; active7: number; activePrev7: number; active30: number;
  signedInToday: number;
  /** Average number of active people over the last 10 workdays, today not included. */
  typicalWorkday: number;
  days: { date: string; active: number; opened: number | null; signedIn: number | null }[];
  people: { userId: string; name: string; role: Role; lastActive: string | null; daysActive: number; visits7: number; changes7: number; changes30: number }[];
  doing: { kind: UsageKind; count: number; people: number }[];
  recent: UsageEvent[];
}
export interface DashboardData {
  /** Today in the workspace's time zone. */
  today: string;
  /** Open tasks whose start date has passed but are still in a "to do" status. */
  lateStart: number;
  /** How many tasks each reason applies to, and the most pressing ones (at least 8 per reason, when there are that many). */
  decisions: { counts: Record<DecisionReason, number>; items: DecisionItem[] };
  /** Spaces with open tasks (or the lists of the space being looked at), worst first. */
  health: ProjectHealth[];
  /** Open tasks per person: overdue, due in the next 7 days, and due in the 7 days after that. */
  load: { userId: string; name: string; open: number; overdue: number; week: number; nextWeek: number }[];
  /** Work that is delayed or has stopped. Tasks on hold are open but in none of the late, due or decision numbers; closed ones are not open. */
  stopped: {
    /** Open tasks on hold, by themselves or with their project. */
    onHold: number;
    /** Open tasks marked as delayed. */
    delayed: number;
    /** Tasks closed in the last 30 days. */
    closedLast30: number;
    projects: (StateInfo & { kind: "space" | "list"; id: string; name: string })[];
    /** The latest ones: on hold, then delayed, then closed. */
    tasks: (StateInfo & { id: string; title: string; listId: string; listName: string; spaceName: string; checkOn: string | null })[];
  };
  openTasks: number; overdue: number; dueThisWeek: number; unassigned: number; completedLast7: number;
  byStatus: { name: string; category: StatusCategory; color: string; count: number }[];
  byAssignee: { userId: string; name: string; open: number }[];
  completedByWeek: { weekStart: string; count: number }[];
  timeByUser: { userId: string; name: string; seconds: number }[];
  timeLast30Sec: number;
  /** Tasks completed 8 to 14 days ago, to compare with completedLast7. */
  completedPrev7: number;
  /** Time logged since Monday (UTC), in total and per person. */
  timeThisWeekSec: number;
  timeThisWeekByUser: { userId: string; seconds: number }[];
  /** Open tasks that are overdue or due in the next 2 days, soonest first (at most 8). */
  dueSoon: { id: string; title: string; listId: string; listName: string; spaceName: string; dueDate: string }[];
}
export interface MyTasksResponse {
  tasks: Task[];
  /** Tasks finished in the last 7 days, newest first (at most 20 for one person, 100 for everyone). */
  completed: Task[];
  /** Names of the lists the tasks above belong to. */
  listNames: Record<string, string>;
  /** Names of the statuses the tasks above have. */
  statusNames?: Record<string, string>;
  /** Every status of the lists the tasks above belong to. */
  statuses?: Status[];
  /** True when there were more open tasks than could be returned (only likely for "everyone"). */
  truncated?: boolean;
}

export interface ListDetail {
  list: ListInfo & { workspaceId: string };
  /** Dependency edges between tasks in this list (task is blocked by blockedById). */
  deps: { taskId: string; blockedById: string }[];
  automations: Automation[];
  statuses: Status[];
  tasks: Task[];
  truncated?: boolean;
  total?: number;
  fields: CustomField[];
  /** taskId -> fieldId -> value */
  values: Record<string, Record<string, string>>;
  views: SavedView[];
}
export interface TaskDetail {
  task: Task;
  checklist: ChecklistItem[];
  subtasks: Task[];
  fieldValues: Record<string, string>;
  blockedBy: TaskRef[];
  blocking: TaskRef[];
  docs: { id: string; title: string }[];
  attachments: Attachment[];
}
export * from "./csv";
export * from "./export";
export * from "./otp";
