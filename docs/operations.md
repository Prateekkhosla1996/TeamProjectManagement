# Operations guide (internal beta)

Everything here runs on free Cloudflare tiers. Limits and features change, so confirm current Workers and D1 limits in Cloudflare's docs before relying on a number.

## 1. First deploy

```powershell
npx wrangler login
npx wrangler d1 create team-pm
# paste the printed database_id into apps/api/wrangler.jsonc
npm run db:migrate:remote -w @team-pm/api
```

Create a strong signing secret (32+ characters; the API refuses to run with less) and store it as a secret, never in the repo:

```powershell
$bytes = New-Object byte[] 48; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes); [Convert]::ToBase64String($bytes)
npx wrangler secret put JWT_SECRET -c apps/api/wrangler.jsonc
```

Then deploy:

```powershell
npm run deploy
```

### Two Workers

- **team-pm** has the public address, the data, the secrets and the timed jobs. It answers near the person and serves the app's files.
- **team-pm-near-db** (`apps/api/near-db`) is a relay with no data, secrets or public address. Cloudflare runs it next to the database, and it calls team-pm's `Api` entrypoint, which then runs there too. Every API request goes through it.

`npm run deploy` deploys both. Each needs the other to exist, so the **first time only**:

1. Remove the `services` line from `apps/api/wrangler.jsonc` and run `npx wrangler deploy` (from `apps/api`).
2. `npx wrangler deploy -c near-db/wrangler.jsonc`
3. Put the `services` line back and run `npx wrangler deploy`.

**To undo the split:** remove the `services` line and deploy team-pm. The API then runs where requests arrive (slower pages, nothing else changes). Never delete team-pm-near-db while that line is there: the API would stop.

**To check it:** `curl -sI https://<address>/login` should have no `cf-placement` header, and pages should take about 0.5 s from India.

### The Usage page

Only the workspace owner sees it. The browser says "in use" when the app is opened or used (at most every 15 minutes), and each finished sign-in is counted. That is kept in `user_days`: one row per person per day with the first and last time, visits and sign-ins, and nothing about what was looked at. Rows older than 400 days are deleted. What people changed comes from the activity log that already existed. The table is not part of the backup file, which admins can download too.

## 2. Signing people up

Production is **invite-only** (`SIGNUP=invite-only` in `wrangler.jsonc`). The first account created becomes the workspace owner; everyone after that needs an invite link from **Members > Create invite link** (7-day expiry). Send links privately. Local dev uses `SIGNUP=open` from `.dev.vars`.

Do not set `DEV_ALLOW_IP_HEADER` in production. It exists only so local tests can simulate different clients.

### 2a. Company email domain only

Sign-up **and** sign-in are limited to the domain(s) in `ALLOWED_EMAIL_DOMAINS` (`apps/api/wrangler.jsonc`), currently `netcomlearning.com`.

- The match is exact on the part after the last `@`. Sub-domains (`mail.netcomlearning.com`) and look-alikes (`netcomlearning.com.evil.io`, `evilnetcomlearning.com`) are refused. Case is ignored.
- It applies to every path: registering, registering through an invite link, signing in, and every later request. Sessions are stamped with the domain they were issued for, so changing the setting signs everyone out and re-checks them at next sign-in.
- The sign-in and sign-up screens tell people which address to use. To allow several domains use a comma list (`"a.com,b.com"`); to remove the restriction delete the line and redeploy.
- Local development leaves it empty (`.dev.vars`), so tests can use `@test.dev` addresses. To exercise the rule locally, see the header of `apps/api/scripts/restrict.mjs`.
- **Changing an existing account's address** (for example when the first account was created with a personal address):
  ```powershell
  cd apps/api
  npx wrangler d1 execute team-pm --remote --command "UPDATE users SET email = 'name@netcomlearning.com' WHERE email = 'old@example.com'"
  ```
  Use lowercase. The person signs in with the new address and the same password.

**Limit to know about:** this checks the *text* of the address. It does not prove the person owns that mailbox, because sign-up requires an invite link from an admin and email verification needs the email provider connected (section 3a). Until then, only send invite links to people you know, and treat the invite link like a key.

### 2b. Forgotten passwords and ending sessions

There are two ways to recover an account, and both end every other session when the new password is set.

- **By email (self-service).** On the sign-in screen, "Forgot your password?" sends a link to the person's address. It works once, expires in 1 hour, and a newer request replaces older links. It needs email to be set up (section 3a); until then the page tells people to ask an admin. The answer is identical whether or not the address has an account, so it cannot be used to discover who is registered, and it is limited to 3 requests per address and 10 per network address per hour.
- **By an admin.** On **Members**, an admin clicks **Reset password** next to a person. This emails that person a one-time link (same 1-hour life); they open it and choose their own password. The admin never sees the link, because whoever opens it is signed in as that person. If email is not set up, the link is shown to the admin to pass on, but only for someone who belongs to no other workspace. Admins can do this for members and guests; only the owner can do it for admins. It is written to the activity log.

**Treat a reset link like a password.** Whoever opens it can set that account's password. Creating a new link replaces the old one.

**How sessions end.** Each account has a counter that every session is stamped with. Changing a password, using a reset link, or choosing **Account, Sign out of all devices** moves the counter on, which ends every older session at once, so a stolen session stops working. The device that changed the password is given a fresh session automatically. This adds one small database read to each request.

**What is stored.** Only a hash of each reset link is kept, so a copy of the database cannot be used to take over an account. Reset links are removed once used or replaced.

### 2c. First-time onboarding

The first time someone signs in they see a six-step welcome tour (guests get a shorter, read-only one), and members and above get a "Getting started" checklist in the left menu. The checklist ticks itself off from what the person has actually done in the workspace: created a task, written a comment, finished a task, and (only if email is set up) chosen their email notifications. Whether the tour was seen and whether the checklist is hidden is stored on the user's row (`onboarding_tour_at`, `onboarding_hidden_at`, migration `0009`). The migration marks everyone who already has an account as done, so only people who sign up after it ships see the tour. To show the tour to an existing person again, they can use **Account, Replay the welcome tour**; there is nothing to configure.

### 2d. Tags

Tags live in the `tags` and `task_tags` tables (migration `0010`). They belong to a workspace, so moving a task to another list keeps its tags. Members can create, rename and recolour tags; only admins can delete one, which removes it from every task that carries it (the tasks are untouched). A workspace can hold up to 100 tags. Guests only see tags that are used on tasks in the spaces shared with them.

### 2e. Invite links

The Members page lists every open invite link (migration `0011` adds a use counter and an optional use limit). Revoking deletes the link, so it stops working immediately for sign-up and for joining from an existing account; people who already joined are unaffected. A single-use link is claimed in one atomic step, so two people racing for it cannot both get in, and a person who is already in the workspace opening it does not use it up. Secrets are shown only to the admin who made the link; others see that it exists and can revoke it, except that an admin link made by someone else can only be revoked by the owner. Creating and revoking links is recorded in the activity log. A workspace can have at most 50 open links.

### 2f. Emailed sign-in code (OTP) and CSV export

**Sign-in and sign-up ask for a 6-digit code sent by email** (migration `0012`, table `login_codes`). Sign-in: the password is checked first (a wrong password never sends an email), then the code is emailed and sign-in finishes only when it is entered. Sign-up with an address that already has an account looks exactly the same on screen, and only the inbox is told ("You already have a Team PM account"), so the page cannot be used to find out who is registered. Sign-up: the account is **not created until the code is entered**, so nobody can register an address they cannot read; an invite link is not used up until then either. A code lasts 10 minutes, works once, and is stored only as a hash bound to its challenge. Five wrong tries kill the challenge (every try is counted before it is checked, in one atomic step, so parallel guessing cannot beat the limit); "Send a new code" is allowed 3 times, 30 seconds apart; one address gets at most 6 code emails an hour and one IP at most 30. The emailed code is the only second step: forgetting a password still uses the reset link.

It is **on whenever email is set up** (`EMAIL_FROM`, `SMTP_USER`, `SMTP_PASS`). If email is not set up there is nothing to send a code with, so sign-in stays password-only. **If Gmail stops working while codes are on, nobody can sign in** (they see "We could not email your code just now"). The escape hatch is a plain variable: set `"OTP_REQUIRED": "0"` under `vars` in `apps/api/wrangler.jsonc`, run `npx.cmd wrangler deploy`, fix email, then remove it. Before turning codes on for the first time, check that email works (for example with "Forgot your password?" on your own account).

**Repeating tasks.** Only one copy exists ahead of time. The next is created when a task is marked done or, by the 10-minute job, once its due day has passed in the workspace's time zone (`apps/api/src/repeats.ts`; missed dates are skipped, so the new one is due today or later). `tasks.repeat_next_id` records the next copy, so there is never more than one; `tasks.repeat_until` is the last day it may repeat on (migration `0026`). The calendar shows later dates as dashed previews, which are not tasks and are not counted anywhere. Deleting the newest copy ends the repeat, unless the one before is still open and not past its day.

**Departments.** Admins and the owner create departments on the **Members** page and choose who is in each (one per person; name-only people can be in one too). Everyone except guests sees them as a coloured tag on the Members page and in **Team load** on the dashboard, which can show one department at a time. They are labels only and never change what someone can see or do. Deleting a department leaves its people without one. Stored in `departments` and `memberships.department_id` (migration `0025`); changes are logged in `activity_events`.

**CSV export.** Every list has an **Export** button (members and admins; guests do not see it). It downloads the tasks currently shown, so any filters you have set apply, plus the list's custom fields. Admins also get **Export all tasks (CSV)** on the Members page: every task in the workspace with its space and list, up to 50,000 rows; archived spaces and lists are left out. That one is rate limited (10 an hour) and each run is logged in `activity_events` (who, when, how many tasks). The column names match the importer, so an export can be imported again. Text that starts with `=`, `+`, `-` or `@` is written with a leading apostrophe so a spreadsheet can never run it as a formula (the apostrophe shows in Excel; it is the standard defence). The file opens in Excel with accents intact (UTF-8 with byte-order mark).

**Full backup.** Admins also get **Download full backup** on the Members page: one JSON file with everything in the workspace, archived items included (members and roles, guest access, spaces, lists, statuses, custom fields and values, tags, tasks and subtasks, assignees, watchers, dependencies, checklists, comments and mentions, time entries, docs and their task links, shared saved views, automations, templates, attachment names/types/sizes, and the activity history). Left out on purpose: password hashes, invite links, reset tokens, sign-in codes, personal notifications, other people's private saved views, and the attached files themselves. Limited to 3 an hour, refused over 50,000 tasks (use the CSV exports then), and each run is logged in `activity_events`. The file ends with `"complete": true`, so a cut-off download is easy to spot. It holds everyone's names and email addresses: store it like any other personal data. There is no "restore from backup" button yet; the file is for safekeeping and for moving to another tool.

## 3. Built-in protections

| Area | What is in place |
| --- | --- |
| Sign-in | PBKDF2 password hashing; 8 attempts per account and 40 per IP per 15 minutes, then HTTP 429 |
| Sign-up | 15 attempts per IP per hour; invite-only in production |
| Access control | Every route checks workspace membership and role on the server; non-members get 404 |
| Requests | Bodies over 100 KB rejected; inputs validated with zod |
| Responses | `Cache-Control: no-store`, `nosniff`, `X-Frame-Options: DENY` on the API; CSP and friends on the web app (`apps/web/public/_headers`) |
| App files after a deploy | A file under `/assets/` that a server does not have yet is answered with 404 and `no-store`, so no browser keeps a wrong copy; refreshing the page is enough (`apps/api/src/appFiles.ts`) |
| Large lists | A list view loads at most 2,000 top-level tasks (open work first) and tells the user when it is truncated |
| Crashes | A UI error boundary shows a reload prompt instead of a blank page |
| Dependencies | `npm audit --omit=dev` reports 0 known vulnerabilities |

Known limits to be aware of during beta: tokens live 14 days and cannot be revoked individually (removing a member cuts access immediately because roles are checked on every request; changing a password does not log out other devices); tokens are kept in browser storage, so any XSS bug would expose them (the CSP and React escaping are the defenses); guests are read-only and only see the spaces an admin shares with them (Members > Spaces); they cannot comment yet.

## 3a. Email notifications

The app can email people when they are assigned, mentioned, or a followed task gets a comment, plus due-soon and overdue reminders. It is **off until you connect a mail server**. Until then, the Account page tells people email is not available, and everything still works in the Inbox.

**How it sends.** The app contains its own SMTP client, so it can send through **your company's mail server** with no third-party email service involved. A web app cannot deliver mail to inboxes by itself, because receiving servers only trust mail from servers with the right DNS records and reputation, and Cloudflare blocks the classic server-to-server port (25). Sending through your own organisation's mail server, as a normal mail client would, avoids both problems.

**How it behaves**

- Each person chooses **Off** (the default), **Instant**, or **Daily digest** under Account. Nothing is sent to an address until its owner opts in, and only updates made after opting in are emailed.
- Instant emails go out right after the change that caused them. Each person gets at most 30 instant emails a day (this protects your mail server and quotas); anything over the cap goes out on a later day's run.
- The daily digest and the due-soon/overdue Inbox reminders go out at 9:00 local time (`DIGEST_LOCAL` in `wrangler.jsonc`), from the 10-minute job. Each person's digest follows the time zone of the first workspace they joined (Members → Time zone), and goes out once per local day; anything that arrives later that day is in the next morning's digest.
- Failed sends are retried up to 3 times, then dropped. Emails contain the task title and the name of the person who acted, and link back to the task. Automatic replies (out-of-office) are suppressed.

**What your IT team needs to provide** (send them this list)

1. A mailbox the app may send from, for example `notifications@netcomlearning.com`.
2. The SMTP server address and port. Use **587 with STARTTLS** (preferred) or **465 with TLS**. Port 25 will not work.
3. The mailbox's SMTP username and password. If the account uses two-factor sign-in, an **app password**.
4. Confirmation that "authenticated SMTP" / "SMTP AUTH" is enabled for that mailbox. Some providers disable it by default or are phasing out password sign-in for SMTP, so IT should confirm what your system allows. Typical hosts are `smtp.office365.com` (Microsoft 365) and `smtp.gmail.com` (Google Workspace); a company-run relay also works.
5. Permission to send **as** the chosen From address, and ideally the standard sender records (SPF and DKIM) already set up for the domain, so messages are not marked as spam.

**Right now: sending through a Gmail account.** The app is set up to use Gmail's server (`smtp.gmail.com`, port 587, STARTTLS). Only three values are needed, and all three are stored as Cloudflare secrets so no personal address or password is in the code or on GitHub:

1. In the Google account that will send the mail, turn on **2-Step Verification**, then create an **App password** (Google Account, Security, 2-Step Verification, App passwords). Name it "Team PM". Google shows a 16-character code; remove the spaces.
2. Store the three secrets (you will be prompted to paste each value; nothing is echoed):
   ```powershell
   cd apps/api
   npx wrangler secret put EMAIL_FROM     # e.g.  Team PM <your.address@gmail.com>
   npx wrangler secret put SMTP_USER      # the full Gmail address
   npx wrangler secret put SMTP_PASS      # the 16-character app password
   ```
3. Open **Account** in the app, choose **Instant**, and have a teammate assign you a task.

Things to know about using Gmail: the From address must be that same Gmail account; a personal Gmail account has a daily sending limit of roughly 500 messages (check Google's current limit); messages will come from a personal address, so some people may distrust them at first; and an app password gives access to that Google account's mail, so keep it secret and revoke it in Google Account settings if you stop using it or it leaks. When your IT team provides a company mailbox, change `SMTP_HOST` and the three secrets and nothing else needs to change.

**Using a company mail server instead** follows the same steps with the values IT provides:
**Turn it on**

1. In `apps/api/wrangler.jsonc`, add to `vars` (use what IT gave you):
   ```jsonc
   "EMAIL_PROVIDER": "smtp",
   "SMTP_HOST": "smtp.office365.com",
   "SMTP_PORT": "587",
   "SMTP_SECURITY": "starttls",
   "SMTP_USER": "notifications@netcomlearning.com",
   "EMAIL_FROM": "Team PM <notifications@netcomlearning.com>"
   ```
2. Store the password as a secret (it is never written to a file) and deploy:
   ```powershell
   cd apps/api
   npx wrangler secret put SMTP_PASS
   npm run deploy
   ```
3. Sign in, open **Account**, choose **Instant**, then have a teammate assign you a task. Look for `email send failed` in `npx wrangler tail team-pm` if nothing arrives; the line includes the mail server's own error code (for example `SMTP 535` means the sign-in was refused).

**Safety built in.** The client refuses to send a password over an unencrypted connection and stops if the server does not offer STARTTLS. Addresses and header text are checked so task titles and names cannot inject extra recipients or headers. Credentials are never included in error messages or logs.

**Tested and not tested.** All of the message building, SMTP conversation, sign-in (PLAIN and LOGIN), retries and injection attempts are covered by automated tests against a local stand-in mail server (`apps/api/scripts/smtp-test.mjs`). The encrypted connection (STARTTLS/TLS) cannot be exercised locally, so the first send to your real server is the real test: send yourself one and tell the developer what you see.

**Alternative: an email service.** If you would rather not use your own mail server, Brevo and Resend also work through their HTTPS APIs (`"EMAIL_PROVIDER": "brevo"` or `"resend"`, plus `EMAIL_FROM`, and the key stored with `npx wrangler secret put EMAIL_API_KEY`). Brevo's free plan only needs a verified sender address; Resend can only send to other people once you verify a domain. Check each plan's current limits.

**Good to know**

- Sign-up verifies the address with an emailed code when email is set up (section 2f). Each person can switch notification email off themselves.
- Emails travel through whichever mail server you configure, so it sees task titles and names.
- Never set `EMAIL_PROVIDER` to `log` in production. It is for local testing only and stores email bodies in the database.
## 3b. File attachments

Files attach to tasks (drag and drop, paste a screenshot, or browse). To stay completely free and need no card, files are stored **inside the D1 database**, split into small chunks. That keeps everything in one place, but it means the limits are small:

| Limit | Value | Why |
| --- | --- | --- |
| Size per file | 5 MB | Keeps requests and database rows within free-tier limits |
| Files per task | 20 | Keeps task pages fast |
| Storage per workspace | 200 MB | The free D1 database is limited to a few hundred MB in total; check Cloudflare's current limit |
| Uploads per person | 40 per hour | Stops runaway uploads |

**Safety:** programs and scripts (`.exe`, `.bat`, `.js`, `.ps1` and similar) are refused. The server checks the real file contents, so only genuine PNG, JPEG, GIF and WebP files are shown as images; SVG and HTML are treated as plain downloads. Every download is forced as an attachment with a sandbox policy, needs a signed-in session, and guests can only reach files in spaces shared with them.

**Good to know**

- Attachments count toward your D1 storage, and they are included in the weekly export and restores (section 4). Large exports will be bigger once people attach files.
- To check usage: `npx wrangler d1 execute team-pm --remote --command "SELECT COUNT(*) AS files, SUM(size)/1048576 AS mb FROM attachments"`.
- Deleting a task, a file, or a workspace removes its stored chunks.
- If you outgrow this, the storage code lives in one place (`apps/api/src/attachments.ts` and three routes in `apps/api/src/routes/activity.ts`) and can be pointed at Cloudflare R2 or another object store. R2 needs a payment method on file even for its free tier, which is why it is not the default.
- After the first deployment, upload one file of about 4 to 5 MB as a real-world check. The automated tests run against a local database, which does not enforce Cloudflare's service limits.

## 3c. Live updates

Screens update by themselves when a teammate changes something: new tasks, edits, comments, moves on the board, new members and docs. A small status line under the workspace name shows **Live**, **Connecting** or **Reconnecting**.

**How it works.** Each browser keeps one WebSocket open to a small Durable Object (one per workspace, SQLite-backed, which is what Cloudflare's free plan allows). After any successful change, the API sends that object a tiny hint ("tasks changed"), which it forwards to everyone connected. The hint carries no data: each screen refetches what it is showing through the normal, permission-checked API.

**What it costs.** Nothing, within the free limits. A change costs one Durable Object request; the keep-alive "ping" is answered without waking the object, and an idle workspace uses no compute. Cloudflare's free limits change (check Durable Objects pricing); a small team is far below them.

**Safety.**
- The sign-in token travels as a WebSocket sub-protocol, not in the URL, so it stays out of logs and history. Connections are checked against workspace membership before they open.
- Guests only receive hints for spaces shared with them. If a guest's access is removed mid-session, they may still get hints until they reconnect, but every refetch is re-checked and returns "not found".
- Each person can have at most 6 connections (the oldest are closed), and at most 120 connection attempts per hour.

**If it is not live.** The app keeps working: it reconnects automatically (backing off up to 30 seconds), catches up when the connection returns or the tab becomes visible again, and checks for changes every 30 seconds in the meantime. Corporate proxies that block WebSockets simply fall back to that polling.

**People are never overwritten while typing.** A task title or description that someone is editing keeps their words when a teammate changes the same task. An open doc being edited shows a warning if someone saves a newer version, and saving is refused rather than overwriting.

**Deploying.** The first deployment that includes this creates the Durable Object automatically (the `migrations` entry in `apps/api/wrangler.jsonc`). Do not remove or rename that entry later.

## 3d. Security testing

`apps/api/scripts/security.mjs` plays an attacker against a **local** copy of the API (start it with `npm run dev:api`, then `npm run security -w @team-pm/api`). Never point it at the live site: it creates accounts and data. It builds two separate workspaces with every role and every kind of record, then tries to break in:

- an outsider calls every route with the other workspace's ids (the list of routes is read from the code, so a new route is covered automatically);
- members, guests and admins try to go beyond their role (promote themselves, invite admins, demote or remove each other, take over accounts);
- someone legitimate in one workspace tries to reach another through ids hidden in request bodies (templates, dependencies, linked docs, tags, parents, assignees, automations, guest access);
- forged, expired and stripped tokens, token placement tricks, WebSocket access, signed-out-everywhere and removed members;
- oversized, chunked and malformed bodies, SQL-style strings, odd ids, search edge cases, CORS, response headers, file-upload tricks (HTML, SVG, executables, header injection, path traversal), and login, reset and rate-limit abuse.

Run it after any change to permissions. What the first run found and what was fixed:

| Finding | Fix |
|---|---|
| An admin could create an **admin invite** and so make new admins (only the owner is meant to) | Admin invites are owner-only, and they expire after one day instead of seven |
| An admin could **demote or remove another admin** | Only the owner can change or remove an admin |
| The admin of one workspace could add someone from another, make a reset link and **sign in as them** | Reset links are emailed to the person and never shown to the admin |
| A removed member still got **emails** about tasks they had followed | Removing someone ends that, and every Inbox entry, email and push checks the person may still see the task |
| **Live connections** stayed open after someone was removed, lost a space or signed out everywhere | They are closed at once |
| Guests saw the **names** of linked tasks and lists in spaces not shared with them | Left out for guests |
| Sign-up said whether an address **has an account** | Same reply either way; only the inbox is told |
| A request body sent **without a declared length** (chunked) skipped the size limit | Bodies must declare their length; otherwise 411 |
| A **long search** (about 50 characters or more) made D1 return a 500 error | The search term is cut to what D1 accepts, counted in bytes |
| A custom **URL field** would render any stored link, including `javascript:` | The link is shown only for `http://` and `https://` addresses (the server already enforced this when saving) |
| API responses had no **CSP** or **HSTS** | Added to every API response, plus `object-src 'none'`, `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy` on the app |

Checked and found sound: every route has a permission check for the right workspace; tokens cannot be forged (algorithm confusion, tampering, guessed secrets, expiry); sessions end on password change and removal; guests are scoped; uploads are never rendered; there are no HTML sinks in the web app; there is no CORS access for other websites; no secrets or personal addresses are in the repository or its history; and the development-only IP header is not set on the live site.

**Known and accepted** (so nobody assumes otherwise):

- Email addresses are verified by the emailed code when email is set up (section 2f). Without email set up, they are not, and invite links are what gate sign-up. Only company addresses are accepted either way. Anyone who can read a person's inbox can sign in as them with the password; the code does not protect against a stolen password plus a stolen inbox.
- Invite links can be used by several people until they expire unless they were made single-use; admins can now see and revoke them. Treat a link like a password; admin links last one day.
- Sign-in attempts are limited per address and per account together, not per account alone, so a spread-out guessing attack is slowed but not stopped. A per-account lock would let anyone lock the whole company out, so it is deliberately not used. Passwords need 8 characters; common-password checking is not built.
- The session token lives in the browser's local storage, as is usual for an app like this. The Content-Security-Policy (scripts from this site only) is what protects it.
- Ordinary writes by signed-in people (creating tasks, comments) are not rate limited; uploads, imports, sign-in, reset and email are. A malicious insider could use up the free database quota.

## 3e. Claude connector (MCP)

People can use Team PM from Claude. The Worker serves a remote MCP server at `/mcp`, protected by OAuth 2.1 through Cloudflare's `@cloudflare/workers-oauth-provider` library (`apps/api/src/worker.ts` and `apps/api/src/mcp.ts`).

**Connecting (each person).** In Claude: Settings, Connectors, **Add custom connector**, address `https://team-pm.team-pm-api.workers.dev/mcp` (also shown, with a Copy button, under Account, Connected apps). Claude opens Team PM; the person signs in as usual (company address and emailed code included), sees which app is asking and where access goes, and picks **Read only** or **Read and change**. On Team and Enterprise plans an owner of the Claude organisation may have to add the connector first. In Claude Code: `claude mcp add --transport http team-pm https://team-pm.team-pm-api.workers.dev/mcp`, then `/mcp` to sign in.

**What it can do.** Read: list workspaces, spaces and lists, members, my tasks, search, list tasks, get a task with its comments, the dashboard. Change (only with "Read and change"): create a space, create a list (with the standard statuses), create a task, update a task (title, description, status by name, priority, dates, assignees), add a comment. It cannot delete anything, change settings, members, roles or automations, or upload files.

**Same rules as the app.** Every tool calls the normal API as the person who connected, with a two-minute session token minted inside the Worker. Roles, guest scoping, archived work, validation, rate limits, the activity log and live updates all apply, and changes are recorded as that person. The connector adds its own limit of 600 tool calls an hour per person.

**Ending a connection.** Account, Connected apps, **Disconnect** stops it at once. "Sign out of all devices", changing a password and resetting it also end every connection (the grant carries the person's session epoch, checked on every call, and the grants are revoked). Connecting the same app again replaces the earlier connection. Access tokens last an hour and are refreshed by the client; a connection unused for 30 days ends, and every connection ends after 90 days. Removing someone from a workspace removes the connector's access to it with theirs.

**Storage.** Clients, grants and tokens live in a free KV namespace bound as `OAUTH_KV`; tokens and codes are stored only as hashes. The first deploy creates the namespace (`wrangler.jsonc` lists the binding without an id). The daily cron job also deletes expired entries. Without the binding, `/authorize` and Connected apps answer 503 and the rest of the app works as before.

**Security notes.** Clients register themselves (dynamic client registration) or identify themselves by a metadata document at an https URL (CIMD, which needs the `global_fetch_strictly_public` compatibility flag; it also keeps every outgoing fetch on the public internet). PKCE S256 is required, redirect URIs must be https or a local loopback, unregistered redirects are never followed, and a replayed code revokes what it issued. The approval page is bound to the browser that started it by a `__Host-` cookie and its one-time handle, shows where access will be sent and warns when that is a local app; an app's name is self-chosen unless it has a verified domain, and the page says so. `/mcp` refuses requests that carry a foreign `Origin` and ordinary app session tokens. Task text, descriptions and comments are returned to Claude as data, and the server tells Claude to treat them that way, but a teammate could still write text meant to steer an AI; "Read only" is the cautious choice. `npm run security` attacks the connector too, and `node apps/api/scripts/connector.mjs` (56 checks, local server) walks the whole flow as Claude would.

## 3f. Push notifications

Pushes go straight to people's phones and computers through the browsers' own push services (Google, Mozilla, Apple, Microsoft), using the Web Push standard. Nothing extra to sign up for and no cost. Email is a separate system and is not affected.

**Switch it on (once).** Push needs one key pair. From `appsapi`, make it and store it as a secret in one step, so the key never shows on screen:

```powershell
node scripts/vapid-key.mjs | npx.cmd wrangler secret put VAPID_PRIVATE_JWK
```

Until the secret exists, the Account page says push is not set up, and nothing is sent. Make the key once: a new key turns push off on every device until each person turns it on again.

**What is pushed.**
- *Assigned to you*: as soon as someone assigns a task to you, when they create it or later (also by automations). Not when you assign yourself.
- *You were mentioned*: when someone @mentions you in a comment.
- *Due tomorrow*, *Due today*, *Overdue*: for open tasks assigned to you. The overdue reminder is sent once, the day after the due date. Each reminder goes out once per person, from `PUSH_REMINDER_LOCAL` (in `wrangler.jsonc`, default `09:00`) in each workspace's own time zone (Members → Time zone; India time by default). Finished tasks, archived lists and name-only people get none.

Pushes are sent right after the change; a job every 10 minutes (second entry under `crons`) picks up anything missed and sends the reminders. The same 10-minute job sends the Inbox reminders and email digests at 9:00 local time. The once-a-day job (`0 6 * * *`) now only tidies up expired sign-in codes: keep it first in the list.

**Safety.** Messages are encrypted for each device (RFC 8291) and signed with the key (VAPID, RFC 8292). The server only sends to the browsers' push services, never to an address a browser gives it otherwise. A notification shows the task title and who assigned it, so: signing out on a device turns push off there, and signing out of all devices, changing or resetting the password turns it off everywhere. Someone using a shared computer takes it over when they turn push on there. Devices that stop accepting pushes are removed by themselves.

**Free-plan limits.** Each run sends at most 40 pushes (the free plan allows 50 outgoing requests per run); the rest go out on the next run, 10 minutes later. Each person can have up to 10 devices.

**Testing.** Locally, `PUSH_PROVIDER=log` in `.dev.vars` encrypts each push for real and records it instead of sending it; `node apps/api/scripts/push.mjs` runs 49 checks. `apps/api/test/push.test.ts` decrypts our pushes with a separate implementation and verifies the signature.

## 3g. AI brief (Groq)

A few sentences at the top of the dashboard: what changed, what is at risk and what needs a decision. It is off until a Groq key exists.

**Switch it on.** Get approval to share the data below, create a key at https://console.groq.com/keys, turn on Zero Data Retention at https://console.groq.com/settings/data-controls, then from `apps/api` run the command and paste the key when asked:

```powershell
npx.cmd wrangler secret put GROQ_API_KEY
```

The first brief appears within about 10 minutes on a weekday after 9:10 (workspace time; 10 minutes after `DIGEST_LOCAL`, so it never shares a run with the digests). To switch it off: `npx.cmd wrangler secret delete GROQ_API_KEY`.

**What is sent to Groq (US servers).** Totals, project names, people's names with their late and upcoming counts, and up to about 25 task titles with their project, owners and how late they are. Never descriptions, comments, files or email addresses. Titles are sent as people typed them.

**How it works.** The 10-minute job writes one brief per workspace on weekdays and stores it in `ai_briefs` (kept 60 days); Monday's covers the past week. Opening the dashboard only reads the stored one. It is not given totals for the whole workspace (open, overdue, late to start, no owner): the dashboard shows those live right above it, and a morning's number would contradict them later in the day. It gets numbers per project, person and task, and what was finished and created. The AI never writes a number: it writes a code and the app fills in the dashboard's own number; a sentence with a number the AI typed itself, or a task that does not exist, is left out. The words around a number can still be wrong, so the card says to check before acting. A failed try is repeated up to 3 times a day, at least 15 minutes apart; without a brief the dashboard looks as it did before. Guests cannot see it.

**Summarize.** The button on the dashboard writes a summary of this or last week, this or last month, or any dates up to a year, for whatever the dashboard is showing (workspace, space or list). Members and above can use it. The same kinds of data are sent as for the brief: counts per project and person, and up to 20 task titles. Counts come from the tasks as they are now, so a task that was finished and reopened no longer counts, and archived work is left out. An answer is kept in `ai_summaries` and reused for everyone: for an hour if the period includes today, otherwise for a day. New ones are limited to 10 an hour per person and 45 a day for everyone, to stay within Groq's free daily allowance.

**Limits.** The brief makes one request a day per workspace, at most one per run, kept small enough for a limit of 8,000 tokens a minute. Check your own limits at https://console.groq.com/settings/limits. The model is `openai/gpt-oss-120b`; if Groq retires it, set `AI_MODEL` under `vars` in `wrangler.jsonc`. Failures are in the Worker's logs as "brief job failed".

**Testing.** Locally, `AI_PROVIDER=sample` in `.dev.vars` writes a made-up brief without calling Groq. `apps/api/test/brief.test.ts` runs the real job with stand-in replies.

## 4. Backups and recovery

- **Export (do this weekly during beta):**
  ```powershell
  npx wrangler d1 export team-pm --remote --output backup-$(Get-Date -Format yyyy-MM-dd).sql -c apps/api/wrangler.jsonc
  ```
  Keep exports somewhere private (not in the repo; `*.sql` backups contain password hashes).
- **Point-in-time restore (D1 Time Travel):**
  ```powershell
  npx wrangler d1 time-travel info team-pm -c apps/api/wrangler.jsonc
  npx wrangler d1 time-travel restore team-pm --timestamp=<ISO time> -c apps/api/wrangler.jsonc
  ```
  The retention window depends on the plan; check it in Cloudflare's docs.
- **Restore test:** once before the beta starts, import an export into a scratch database to confirm it works.

## 5. Rotating the signing secret

`npx wrangler secret put JWT_SECRET` with a new value, then redeploy. Everyone is signed out and signs in again. Do this if the secret may have leaked.

## 6. Monitoring

- Cloudflare dashboard > Workers > team-pm: request volume, errors, CPU time.
- Cloudflare dashboard > Workers > team-pm > Observability: errors, and one line (`"kind":"security"`) for every sign-in, sign-up, code, password change or reset, and for anything refused (403), blocked for trying too often (429) or broken (5xx), with the time, address, result, IP address and user id. Never names, emails, codes, tokens or contents. Kept 3 days on the free plan. Cloudflare's automatic request logs and traces are off on purpose: they would record headers and addresses that can hold sign-in tokens and invite links.
- `npx wrangler tail team-pm` streams the same logs live.
- Daily reminders and digests run from the 10-minute cron trigger in `wrangler.jsonc`, at 9:00 in each workspace's time zone. Check the dashboard's Triggers tab if reminders stop.

## 7. Beta checklist

- [ ] Deploy to production and confirm sign-up is invite-only (a second account without a link is refused)
- [ ] Take an export and test-restore it
- [ ] Invite the team; have each person create, assign, comment on and complete a real task
- [ ] Move one real project in (create the list, add tasks manually or by script)
- [ ] Run `node apps/api/scripts/smoke.mjs` against a local copy after every change
- [ ] Triage feedback from the GitHub issues link under **Account** weekly
- [ ] Review the success metrics in the PRD at day 30 and day 90
