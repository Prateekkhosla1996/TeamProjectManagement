// Sign-up, sign-in, emailed codes, password reset, the sign-in check for everything after it, and the signed-in person's account.
// Split out of index.ts; see index.ts for the order the parts are registered in.
import { dropLive, wsTimezone, now, uid, seedStatuses, rateLimit, clientIp, parse, one, param, need, logActivity } from "../core";
import type { Env, AppCtx, App } from "../core";
import { runLocalDaily } from "../jobs";
import { parseAllowedDomains, emailDomainAllowed, domainPolicyMessage, OTP_TTL_MINUTES, registerSchema, verifyCodeSchema, resendCodeSchema, loginSchema, forgotSchema, resetSchema, onboardingSchema, emailPrefsSchema, EXPORT_HEADERS, toCsv, exportFileName, exportTime, BACKUP_SECTIONS, BACKUP_FORMAT, BACKUP_VERSION, changePasswordSchema } from "@team-pm/shared";
import type { Role, OtpChallenge, BackupSection, EmailMode } from "@team-pm/shared";
import { HTTPException } from "hono/http-exception";
import { emailConfigured, sendEmail, buildResetEmail } from "../email";
import { signJwt, hashPassword, verifyPassword, verifyJwt } from "../crypto";
import { recordSignIn } from "../usage";
import { newChallengeId, newCode, hashCode, maskEmail, buildAlreadyMemberEmail, buildCodeEmail, OTP_MAX_ATTEMPTS, safeEqual, OTP_MAX_RESENDS, OTP_RESEND_GAP_SEC } from "../otp";
import { newResetToken, sha256Hex, resetExpiry, RESET_TTL_MINUTES, plausibleToken } from "../reset";
import { revokeAllConnections } from "./connector";
import { contentDisposition } from "../attachments";

export const domainOf = (email: string) => email.slice(email.lastIndexOf("@") + 1).toLowerCase();
export const allowedDomains = (env: Env) => parseAllowedDomains(env.ALLOWED_EMAIL_DOMAINS);
/** Reject addresses outside the allowed company domain(s). Applies to sign-up, sign-in and every later request. */
export function requireAllowedDomain(env: Env, email: string) {
  const allowed = allowedDomains(env);
  if (!emailDomainAllowed(email, allowed)) throw new HTTPException(403, { message: domainPolicyMessage(allowed) });
}

/** Emailed codes are on whenever email is set up, unless OTP_REQUIRED="0". (If email is not set up there is no way to send a
 *  code, so sign-in stays password-only rather than locking everyone out.) Local tests can force it per request. */
export function otpRequired(c: AppCtx): boolean {
  if (c.env.DEV_ALLOW_IP_HEADER === "1") {
    const h = c.req.header("X-Test-Otp");
    if (h === "1") return true;
    if (h === "0") return false;
  }
  return c.env.OTP_REQUIRED !== "0" && emailConfigured(c.env);
}

/** Uses up one use of an invite in a single step, so two people cannot both take the last use of a single-use link.
 *  Returns null when the link is unknown, expired, revoked or used up. */
export async function claimInvite(env: Env, token: string, email: string): Promise<{ workspace_id: string; role: Role } | null> {
  // An invite sent to one address can only be used by an account with that address.
  return env.DB.prepare(
    "UPDATE invites SET uses = uses + 1 WHERE token = ?1 AND expires_at > ?2 AND (max_uses IS NULL OR uses < max_uses) AND (email IS NULL OR email = ?3) RETURNING workspace_id, role",
  ).bind(token, now(), email.toLowerCase()).first<{ workspace_id: string; role: Role }>();
}
/** Why an invite cannot be used by this address, if it was sent to a different one. */
export async function inviteEmailMismatch(env: Env, token: string, email: string): Promise<string | null> {
  const r = await env.DB.prepare("SELECT email FROM invites WHERE token = ?").bind(token).first<{ email: string | null }>();
  return r?.email && r.email !== email.toLowerCase() ? "This invite was sent to a different email address. Use the address it was sent to, or ask for a new invite." : null;
}

export const INVITE_DEAD = "This invite link is invalid, has expired, was revoked or has already been used";

/** Creates the user (and either joins the invited workspace or makes a new one) and signs them in. */
export async function createAccount(c: AppCtx, a: { email: string; name: string; passwordHash: string; inviteToken?: string | null }) {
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
  countSignIn(c, userId);
  return c.json({ token, user: { id: userId, email: body.email, name: body.name } }, 201);
}

/** Counts a finished sign-in for the Usage page, after the reply. Trouble here never stops anyone signing in. */
function countSignIn(c: AppCtx, userId: string) {
  const work = recordSignIn(c.env, userId).catch((e) => console.error("counting a sign-in failed:", (e as Error).message));
  try { c.executionCtx.waitUntil(work); } catch { /* no execution context (tests) */ }
}

// ---------- emailed one-time codes ----------
/** Makes a challenge, emails the code, and returns what the browser needs to ask for it. The code is never stored, only its hash. */
export async function startChallenge(
  c: AppCtx,
  o: { purpose: "login" | "register"; email: string; name: string; userId?: string; payload?: unknown; /** Sign-up with an address that has an account: no code can finish it. */ taken?: boolean },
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
    ).bind(challenge, o.purpose, o.email, o.name, o.userId ?? null, o.payload ? JSON.stringify(o.payload) : null, o.taken ? NO_CODE : await hashCode(challenge, code), expires, now()),
  ]);
  await mailCode(c, challenge, o.email, o.name, o.purpose, o.taken ? null : code);
  const out: OtpChallenge = { otpRequired: true, challenge, email: maskEmail(o.email), expiresInMinutes: OTP_TTL_MINUTES };
  if (c.env.DEV_ALLOW_IP_HEADER === "1" && c.req.header("X-Test-Otp") === "1" && !o.taken) out.devCode = code; // local tests only
  return out;
}

/** Stored in place of a code's hash when no code will do (a real hash is 64 hex digits, so nothing ever matches this). */
const NO_CODE = "none";

/** `code` is null when the address already has an account: they are told so, by email only. */
export async function mailCode(c: AppCtx, challenge: string, email: string, name: string, purpose: "login" | "register", code: string | null) {
  try {
    const mail = code === null
      ? buildAlreadyMemberEmail({ recipientName: name, appUrl: c.env.APP_URL ?? new URL(c.req.url).origin })
      : buildCodeEmail({ recipientName: name, code, minutes: OTP_TTL_MINUTES, purpose });
    await sendEmail(c.env, { to: email, toName: name, ...mail });
  } catch (e) {
    console.error("sign-in code email failed:", (e as Error).message);
    await c.env.DB.prepare("DELETE FROM login_codes WHERE id = ?").bind(challenge).run();
    throw new HTTPException(503, { message: "We could not email your code just now. Please try again in a minute." });
  }
}

// ---------- password reset ----------
export const resetLink = (c: AppCtx, token: string) => `${(c.env.APP_URL ?? new URL(c.req.url).origin).replace(/\/$/, "")}/reset-password?token=${token}`;

/** Replace any earlier reset links for this person with one new link. Returns the raw token (only its hash is stored). */
export async function issueResetToken(env: Env, userId: string, createdBy: string | null): Promise<string> {
  const token = newResetToken();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM password_resets WHERE user_id = ?").bind(userId),
    env.DB.prepare("INSERT INTO password_resets (id, user_id, token_hash, expires_at, created_by) VALUES (?,?,?,?,?)").bind(uid(), userId, await sha256Hex(token), resetExpiry(), createdBy),
  ]);
  return token;
}

// Local development only: read back what the "log" provider recorded for the signed-in user.
// Everything in the workspace as one CSV file. Admins only, rate limited, and recorded in the activity log. Archived spaces
// and lists are left out. (Exporting one list is done in the browser from the tasks it is already allowed to see.)
export const MAX_EXPORT_ROWS = 50_000;

// Full backup: everything in the workspace as one JSON file, for safekeeping or moving elsewhere. Admins only, 3 an hour,
// logged. One batch of read-only queries, each scoped to this workspace. Secrets, personal inboxes, other people's private
// saved views and attachment file bytes are left out (attachments are listed by name, size and type).
export const BACKUP_SQL: Record<BackupSection, string> = {
  departments: "SELECT * FROM departments WHERE workspace_id = ?1 ORDER BY name",
  members: "SELECT u.id, u.name, u.email, m.role, m.department_id, u.created_at FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?1 ORDER BY u.name",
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
export const JSON_COLUMNS = new Set(["options", "config", "data", "detail"]);
export const MAX_BACKUP_TASKS = 50_000;

export function registerAuth(app: App) {

  // ---------- auth ----------
  app.get("/api/health", (c) => c.json({ ok: true }));

  // Public: lets the sign-in screen tell people which addresses are accepted.
  app.get("/api/auth/config", (c) => c.json({
    allowedDomains: allowedDomains(c.env),
    signup: c.env.SIGNUP === "invite-only" ? "invite-only" : "open",
    /** Whether "Forgot password" can send an email; if not, an admin has to hand out a reset link. */
    passwordResetByEmail: emailConfigured(c.env),
    /** Whether sign-in and sign-up ask for an emailed code. */
    otp: otpRequired(c),
  }));

  app.post("/api/auth/register", async (c: AppCtx) => {
    await rateLimit(c, `register:${clientIp(c)}`, 15, 3600);
    const body = await parse(c, registerSchema);
    requireAllowedDomain(c.env, body.email);
    if (c.env.SIGNUP === "invite-only" && !body.inviteToken) {
      // The very first account may always create the workspace; after that, sign-up needs an invite.
      const any = await c.env.DB.prepare("SELECT 1 AS x FROM users LIMIT 1").first();
      if (any) throw new HTTPException(403, { message: "Sign-up is by invitation only. Ask a workspace admin for an invite link." });
    }
    // Fail early (without using the link up) if the invite is already dead. This comes before looking for an account, so a
    // made-up invite learns nothing.
    if (body.inviteToken) {
      const mismatch = await inviteEmailMismatch(c.env, body.inviteToken, body.email);
      if (mismatch) throw new HTTPException(403, { message: mismatch });
      const live = await c.env.DB.prepare("SELECT 1 AS x FROM invites WHERE token = ? AND expires_at > ? AND (max_uses IS NULL OR uses < max_uses)").bind(body.inviteToken, now()).first();
      if (!live) throw new HTTPException(400, { message: INVITE_DEAD });
    }
    const passwordHash = await hashPassword(body.password);
    const existing = await c.env.DB.prepare("SELECT name FROM users WHERE email = ?").bind(body.email).first<{ name: string }>();
    // With emailed codes the reply is the same whether or not the address has an account; only its inbox is told. Without
    // email there is no private way to say it, so the page has to.
    if (existing && !otpRequired(c)) throw new HTTPException(409, { message: "An account with this email already exists" });
    if (otpRequired(c)) {
      const out = await startChallenge(c, { taken: !!existing, purpose: "register", email: body.email, name: existing?.name ?? body.name, payload: { passwordHash, inviteToken: body.inviteToken ?? null } });
      return c.json(out, 202);
    }
    return createAccount(c, { email: body.email, name: body.name, passwordHash, inviteToken: body.inviteToken });
  });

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
    countSignIn(c, u.id);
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
    const taken = row.code_hash === NO_CODE;
    const code = newCode();
    const expires = new Date(Date.now() + OTP_TTL_MINUTES * 60_000).toISOString();
    await c.env.DB.prepare("UPDATE login_codes SET code_hash = ?, expires_at = ?, sent_at = ?, attempts = 0, resends = resends + 1 WHERE id = ?")
      .bind(taken ? NO_CODE : await hashCode(body.challenge, code), expires, now(), body.challenge).run();
    await mailCode(c, body.challenge, row.email, row.name, row.purpose, taken ? null : code);
    const out: { ok: true; expiresInMinutes: number; devCode?: string } = { ok: true, expiresInMinutes: OTP_TTL_MINUTES };
    if (c.env.DEV_ALLOW_IP_HEADER === "1" && c.req.header("X-Test-Otp") === "1" && !taken) out.devCode = code;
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
    countSignIn(c, u.id);
    return c.json({ token, user: { id: u.id, email: u.email, name: u.name } });
  });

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
    await dropLive(c, u.id);
    await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE user_id = ?").bind(u.id).run();
    const fresh = await c.env.DB.prepare("SELECT session_epoch FROM users WHERE id = ?").bind(u.id).first<{ session_epoch: number }>();
    const token = await signJwt({ sub: u.id, dom: domainOf(u.email), se: fresh!.session_epoch }, c.env.JWT_SECRET);
    countSignIn(c, u.id);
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
  app.get("/api/workspaces/:wid/export.csv", async (c: AppCtx) => {
    const wid = param(c, "wid");
    await need(c, wid, "admin");
    await rateLimit(c, `export:${c.get("userId")}`, 10, 3600);
    const { results } = await c.env.DB.prepare(
      `SELECT t.id, t.title, t.description, t.priority, t.start_date, t.due_date, t.parent_id, t.estimate_min, t.created_at, t.completed_at,
       sp.name AS space_name, l.name AS list_name, CASE t.state WHEN 'delayed' THEN 'Delayed' WHEN 'on_hold' THEN 'On hold' WHEN 'closed' THEN 'Closed' ELSE st.name END AS status_name, t.state_reason,
       (SELECT group_concat(u.name, '; ') FROM task_assignees ta JOIN users u ON u.id = ta.user_id WHERE ta.task_id = t.id) AS assignees,
       (SELECT group_concat(tg.name, '; ') FROM task_tags tt JOIN tags tg ON tg.id = tt.tag_id WHERE tt.task_id = t.id) AS tag_names,
       (SELECT COALESCE(SUM(duration_sec), 0) FROM time_entries WHERE task_id = t.id) AS tracked_sec,
       (SELECT name FROM users WHERE id = t.assigned_by) AS assigned_by_name
     FROM tasks t
     JOIN lists l ON l.id = t.list_id JOIN spaces sp ON sp.id = l.space_id JOIN statuses st ON st.id = t.status_id
     WHERE l.workspace_id = ?1 AND l.archived_at IS NULL AND sp.archived_at IS NULL
     ORDER BY sp.position, l.position, t.parent_id IS NOT NULL, t.position
     LIMIT ?2`,
    ).bind(wid, MAX_EXPORT_ROWS + 1).all<any>();
    if (results.length > MAX_EXPORT_ROWS) throw new HTTPException(413, { message: `This workspace has more than ${MAX_EXPORT_ROWS.toLocaleString("en-US")} tasks. Export one list at a time instead.` });
    const rows = [["Space", "List", ...EXPORT_HEADERS] as (string | number | null)[]];
    const tz = await wsTimezone(c.env, wid); // Created and Completed in the team's own time zone
    for (const r of results) {
      rows.push([
        r.space_name, r.list_name, r.id, r.title, r.description, r.status_name, r.priority, r.assignees, r.tag_names,
        r.start_date, r.due_date, r.parent_id, r.estimate_min, Math.round(r.tracked_sec / 60), exportTime(r.created_at, tz), exportTime(r.completed_at, tz), r.assigned_by_name ?? "", r.state_reason ?? "",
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

  // Local development only: run the local-time daily work (Inbox reminders, digests) as if it were the given time.
  app.post("/api/dev/daily", async (c: AppCtx) => {
    if (c.env.DEV_ALLOW_IP_HEADER !== "1") throw new HTTPException(404, { message: "Not found" });
    const at = c.req.query("at");
    return c.json({ digests: await runLocalDaily(c.env, at ? new Date(at) : new Date()) });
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
    await dropLive(c, c.get("userId"));
    return c.json({ ok: true, token: await signJwt({ sub: c.get("userId"), dom: domainOf(u.email), se: epoch }, c.env.JWT_SECRET) });
  });

  // Ends this account's sessions on every device, including this one.
  app.post("/api/me/sign-out-everywhere", async (c: AppCtx) => {
    await c.env.DB.prepare("UPDATE users SET session_epoch = session_epoch + 1 WHERE id = ?").bind(c.get("userId")).run();
    // Connected apps stop working at once (their session epoch no longer matches); take them off the list too.
    // Devices stop receiving pushes too, since a push shows task titles on the lock screen.
    await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE user_id = ?").bind(c.get("userId")).run();
    await revokeAllConnections(c.env, c.get("userId"));
    await dropLive(c, c.get("userId"));
    return c.json({ ok: true });
  });
}
