# Team PM

A lightweight, ClickUp-style project management platform for a small team. Hosted entirely on free tiers: **Cloudflare Workers** (API + static site) and **Cloudflare D1** (SQLite). No credit card needed.

Docs: [PRD](https://claude.ai/artifact/9ViTaPHLdZLserAVHqLhqG) · [Architecture](docs/architecture.md) · [Implementation plan](docs/implementation.md)

## Status

**Phase 1 (M0 + M1 foundations) and Phase 2 (collaboration) are complete**, except email notifications, file attachments and live push updates (see below).

Phase 2 adds: Board view with drag-and-drop, comments with @mentions (edit/delete), watchers, an in-app Inbox (assigned, mentioned, comment, due soon, overdue), a daily reminder job (free Cloudflare Cron Trigger), and global search (`Ctrl/Cmd+K`) across tasks and comments.

Phone and tablet layout: below 768px the sidebar becomes a slide-out menu with a top bar, the task panel opens full-screen (up to laptop width), list rows wrap, the Board swipes sideways with a "move to" dropdown on each card (dragging does not work with fingers), the Calendar shows a tap-a-day agenda with a date box, Docs shows the list and a document as separate screens, hover-only buttons are always visible on touch screens, and fields use 16px text so iPhones do not zoom. Desktop is unchanged.

Tags and Table view: tasks can carry tags (shared by the whole workspace, so one tag works on every list). Add or create them from a task's panel, filter by them in any view, add one to many selected tasks at once, and rename or recolour them from **Manage tags** (only admins can delete a tag). Every list also has a **Table** view with sortable columns (title, status, priority, assignee, due date, created, and any custom fields), inline status and priority editing, and the same selection and bulk actions as the List view. The **Columns** menu hides or shows any column (custom fields included); the choice is remembered per list on that device, and "Show all columns" resets it. Tags are not copied when a list is made from a template.

CSV and ClickUp import: the **Import** button on a list takes a CSV file, including a ClickUp export (in ClickUp, open the List and use Export to CSV). Columns are matched automatically (task name, description, status, priority, assignees, due and start dates, tags, and Task ID / Parent ID for subtasks) and can be changed before importing, with a preview and a summary of anything that will be skipped. The file is read in the browser and sent in small chunks; assignees are matched to workspace members by email or exact name, missing tags are created, statuses are matched by name or meaning (for example "complete" goes to a done status), and up to 5,000 tasks and 5 MB are accepted per file. Comments, attachments and time tracking are not imported, and imported tasks do not send assignment notifications or run automations.

Look and feel: the interface follows the "Relay PM" design from the team's Google Stitch project. It has cool light surfaces, a terracotta colour for create actions, cobalt for selection and links, thin dividers instead of shadows, Inter text with JetBrains Mono for numbers and shortcuts, and Material Symbols icons. The colours, type sizes and radii are tokens in `apps/web/src/index.css`, so one change there restyles every screen. Fonts and icons are bundled with the app because the security policy only allows the app's own files. To add an icon, put its name in `apps/web/scripts/icons.mjs` and run `node apps/web/scripts/icons.mjs`. A list's import, export and admin tools sit under its "..." menu, and the task panel groups subtasks, checklist, time, files and fields into tabs.

Design add-ons from the same Stitch project: Board cards show tracked time, and a hint under the board explains dragging. The Table view has a Tracked column. Calendar weeks start on Monday. On phones each list row has a short line showing status, priority, due date and subtasks. Timeline bars carry a "status · date" label, and the week zoom has week headers. The Inbox has All, Unread and Mentions tabs, the sender's avatar, a quote of the comment and the space / list it came from. My Tasks shows each task's list, a Completed section (last 7 days) and an Add task box that assigns the new task to you. The Dashboard adds an "Overdue and due soon" panel, the change against the previous 7 days, hours tracked this week and hours per person. The Docs list shows when each doc was last updated and by whom.

Light and dark mode: the sun/moon button at the bottom of the sidebar switches between light and dark. **Account → Appearance** also offers **Match device**, which follows the computer's or phone's setting (the default). The choice is saved per device and applied before the page draws, so there is no white flash. Colours come from theme tokens in `apps/web/src/index.css` (`:root[data-theme="dark"]` holds the dark values), so new screens get both themes by using the token classes rather than fixed colours.

Workspace name: the owner can rename the workspace under **Members → Workspace name**; everyone sees the new name at the top of the sidebar. Admins and members cannot rename it, and each rename is recorded in the activity log.

Workspace time zone: the owner sets it under **Members → Time zone** (India time by default). It decides what "today", "overdue" and "this week" mean on the server: dashboard counts and weekly buckets, the "due in N days" automation, in-app due/overdue reminders, and when push reminders, Inbox reminders and the daily email digest go out (9:00 local; `PUSH_REMINDER_LOCAL` and `DIGEST_LOCAL` in `wrangler.jsonc`). A person's digest follows the time zone of the first workspace they joined and goes out once per local day. Dates are still stored in UTC.

Adding members by email: on **Members**, owners and admins have an **Add a member** form (email, optional name, role). The owner can add admins, members and guests; admins can add members and guests (only the owner can add an admin). The person gets an email saying who added them to which workspace, with a link to join; the link is single-use, expires after 7 days and works only for that email address, and the sign-up page shows the workspace and fills in their address. Someone who already has an account is added at once and emailed to let them know. Sending again replaces the earlier invite. Pending invites are listed with the address, and can be resent or revoked. If the email cannot be sent, the page shows the link to pass on by hand. Plain invite links still work as before under **Share an invite link**.

Repeating tasks on chosen days: in a task's **Repeats** setting, **Weekly** shows the days of the week to pick (one or more, e.g. Mon and Thu), and **Monthly** shows a calendar of days 1 to 31 plus **Last day**. When a repeating task is finished, the next copy is due on the next chosen day; a monthly task set to the 29th, 30th or 31st falls on the last day of shorter months and goes back to the chosen day after. Picking days also moves the current due date to the first matching day if it no longer fits, and the panel says when this one and the next are due. Tasks set to repeat before this keep repeating from their due date as before.

Team tasks for admins and owners: on **My Tasks**, admins and owners get a **Show tasks for** filter: Me, Everyone (every open task across all spaces, grouped by due date or **by person**, with each person's overdue count), Unassigned, or any one person (including guests and names without an account). The choice stays in the address, so it can be bookmarked or shared with another admin. Clicking a task opens it as usual, and **Add task** there assigns the new task to the person being viewed. Members and guests keep seeing only their own tasks; the server refuses anything else.

Moving work around: open a task and click **Move** (top of the task panel) to send it to any list in any space; select several tasks in a list and use **Move…** in the selection bar to move them together. Subtasks go with their task, as do comments, files, time and history; the status carries over when the new list has one with the same name (otherwise it takes that list's first status), and custom field values stay behind because fields belong to a list. A subtask moved on its own becomes a task in its new list. To move a whole list to another space, use **Move to space…** in the list's ⋯ menu in the sidebar: its tasks, statuses, fields, views and automations go with it. Members and above can move; guests cannot, and nothing can be moved into an archived list or space.

Push notifications: under Account, **Push notifications**, each person turns push on for each phone or computer they use. They then get a notification as soon as a task is assigned to them (when it is created or later) or someone @mentions them, and deadline reminders for open tasks assigned to them: the day before it is due, on the day, and once the day after if it is still open (each reminder once, from 9:00 India time). Clicking a notification opens the task. It works in Chrome, Edge and Firefox on computers and Android; on iPhone and iPad, add Team PM to the Home Screen first (Share, Add to Home Screen) and turn push on from there. Notifications are encrypted so only the person's device can read them. Signing out on a device stops push there; signing out of all devices or changing the password stops it everywhere. Email is separate and unchanged. See [docs/operations.md](docs/operations.md#3f-push-notifications).

Claude connector: people can use Team PM from Claude (ask "what's overdue for me?", "create a task in Q4 Platform Launch for Maya, due Friday", "move the SSO task to Done"). In Claude, add a custom connector with the address `https://team-pm.team-pm-api.workers.dev/mcp` (shown under Account, Connected apps), sign in to Team PM when asked, and choose **Read only** or **Read and change**. Claude acts as you, with exactly your permissions; it can read workspaces, lists, tasks, comments, members and the dashboard, and with "Read and change" create spaces, lists and tasks, update tasks and comment, but never delete or change settings. Disconnect it any time from Account; signing out of all devices or changing your password disconnects it too. See [docs/operations.md](docs/operations.md#3e-claude-connector-mcp).

Names without an account: to assign work to someone who is not on the platform (a contractor, or a teammate who has not joined yet), click **New name** under Assignees in a task's panel, or add the name on the Members page. Any member can add or rename a name. These people can be assigned, filtered and imported by name like anyone else, but they cannot sign in, have no role, and get no notifications, reminders or email; they cannot be @mentioned. When the person joins, an admin uses **Merge into…** on the Members page to move their tasks (and any automation that assigns them) to the real account; removing a name takes it off every task. Up to 200 per workspace.

Emailed sign-in code: sign-in and sign-up finish with a 6-digit code sent to the person's email (10 minutes, one use, five tries). An account is only created once the code is entered, which also proves the address is real. It is on whenever email is set up; `OTP_REQUIRED=0` turns it off if email breaks.

CSV export: every list has an Export button that downloads the tasks shown (filters apply) with custom fields, and admins can export every task in the workspace from the Members page. Exports open in Excel, can be imported again, and spreadsheet formulas are defused.

Full backup: admins can download the whole workspace as one JSON file from the Members page (tasks, comments, docs, time, members, settings and history), for safekeeping or moving elsewhere. Secrets and attached file contents are never included.

Invite links: admins can see every open invite link on the Members page (role, who made it, how often it was used, when it expires), take a link back with Copy, revoke it so it stops working at once, and make a link single-use so it stops after one person joins. Only the person who made a link can see its secret again, so an admin cannot pick up an admin link the owner made; only the owner can revoke those. Revoking never removes people who already joined.

Security testing: `npm run security -w @team-pm/api` (against a local server) attacks the API as an outsider, a low-privilege member and a forger of tokens, across every route; see [docs/operations.md](docs/operations.md#3d-security-testing) for what it covers, what it found and fixed, and the risks that are known and accepted.

First-time onboarding: a new person gets a short welcome tour (spaces, lists and tasks, the four views, finding their own work, teamwork; guests get a read-only version) the first time they open the portal, then a "Getting started" checklist in the left menu that ticks itself off as they create a task, comment, finish a task and choose their email notifications. Both are remembered per person on the server, can be skipped or hidden, and come back from the Account page. People who already had an account before this shipped are not shown the tour.

Password reset: people can request a reset link by email (once email is set up), or an admin can have a one-time link emailed to someone from the Members page. Resetting or changing a password signs the account out everywhere else, and there is a "Sign out of all devices" button; see [docs/operations.md](docs/operations.md#2b-forgotten-passwords-and-ending-sessions).

Rename and archive: any member can rename a space or list from the "..." menu in the sidebar; admins can archive and restore them (sidebar menu, banner on an archived list, or the **Archived** page). Archiving a space takes its lists with it, and restoring it brings back exactly those lists. Archived work is read-only and hidden from the sidebar, search, My Tasks, the dashboard and reminders; nothing is deleted.

Company email only: sign-up and sign-in are limited to `@netcomlearning.com` addresses (configurable in `apps/api/wrangler.jsonc`); see [docs/operations.md](docs/operations.md#2a-company-email-domain-only).

Live updates: changes from teammates appear on your screen without a refresh (a WebSocket per workspace through a free Durable Object, with automatic reconnect and a polling fallback); see [docs/operations.md](docs/operations.md#3c-live-updates).

File attachments: drag and drop, browse or paste a screenshot onto a task (up to 5 MB per file, 20 per task, 200 MB per workspace). Files live in the free D1 database, are served as safe downloads, and respect guest scoping; see [docs/operations.md](docs/operations.md#3b-file-attachments).

Email notifications: people opt in under Account (Off, Instant, or Daily digest) to be emailed about assignments, mentions, comments on followed tasks and due-date reminders. The app sends through your own company mail server with a built-in SMTP client (no third-party service; Brevo and Resend are optional alternatives) and stays off until you configure it; see [docs/operations.md](docs/operations.md#3a-email-notifications).

v1.2 adds: a Timeline (Gantt) view with draggable bars and dependency arrows, a Dashboard (open/overdue/unassigned counts, tasks by status, workload per person, completed per week, time logged), Automations per list (when a task is created or changes status: assign someone, set priority, set a due date, or move to a status; automations never trigger each other), Docs with a Markdown editor, live preview, conflict detection and links from tasks, list Templates (save a list, create new lists from it), and scoped guest access (guests only see the spaces you share with them, read-only).

v1.1 adds: Calendar view (drag tasks onto days to set due dates), filters and saved views (personal or shared), custom fields per list (text, number, dropdown, date, checkbox, URL, person), task dependencies with cycle detection and a warning before finishing a blocked task, recurring tasks (daily, weekly, monthly; the next occurrence is created when one is completed), time tracking (timer, manual entries, estimates, one running timer per person) and a per-task activity log.

Beta hardening (M3) adds: sign-in and sign-up rate limiting, invite-only sign-up in production, change-password and an Account page, request-size limits, security headers and CSP, a 2,000-task cap per list view, a UI error boundary, unit tests, and an operations guide. See [docs/operations.md](docs/operations.md) for deploy, backups and the beta checklist.

Phase 1 delivered:

- Sign up / sign in, invite links with roles (owner, admin, member, guest)
- Workspace > Space > List hierarchy, custom statuses per list
- Tasks: priority, dates, multiple assignees, description, subtasks (multi-level), checklists
- List view grouped by status / assignee / priority, quick-add, bulk actions, keyboard shortcuts (`c`, `Esc`)
- My Tasks view grouped by due date
- Server-side permission checks on every route

Next ideas: guest comments, automations with more triggers (due date reached, assignee changed), CSV/ClickUp import, a mobile-friendly layout pass.

## Run locally

Requires Node.js 22+.

```powershell
npm install
npm run db:migrate        # create the local D1 database
npm run build             # build the web app (served by the Worker)
npm run dev:api           # http://localhost:8787  (API + built web app)
```

For hot reload while editing the UI, also run `npm run dev:web` and open http://localhost:5173 (it proxies `/api` to the Worker).

API code layout (`apps/api/src`): `index.ts` builds the app by calling each part's register function in order; `core.ts` holds the environment, the Hono app, the hardening middleware and shared helpers; `routes/*.ts` hold the routes by area (auth, connector, push, members, spaces, tasks, comments, taskExtras, activity, automations, dashboard, docs); `jobs.ts` holds the scheduled work. Requests are matched in registration order and everything registered after `registerAuth`'s sign-in check needs a signed-in person, so add new routes inside a register function, never at module top level. `test/routes-order.test.ts` checks this.

Checks:

```powershell
npm run typecheck
npm test                          # unit tests (crypto)
node apps/api/scripts/smoke.mjs   # 472 API checks; needs `npm run dev:api` running
node apps/api/scripts/connector.mjs   # 67 checks of the Claude connector, playing Claude; needs `npm run dev:api` running
node apps/api/scripts/add-member.mjs  # 53 checks of adding people by email and the workspace name and time zone: roles, the invite email, address-bound invites; needs `npm run dev:api` running
node apps/api/scripts/states.mjs      # 60 checks of Delayed, On hold and Closed (reasons, counts, reminders, whole projects); same requirements
node apps/api/scripts/repeat.mjs      # 35 checks of weekly/monthly repeats on chosen days; needs `npm run dev:api` running
node apps/api/scripts/team-tasks.mjs  # 29 checks of the My Tasks person filter and who may use it; needs `npm run dev:api` running
node apps/api/scripts/move.mjs        # 45 checks of moving tasks between lists and spaces and lists between spaces; needs `npm run dev:api` running
node apps/api/scripts/usage.mjs       # 23 checks of the owner's Usage page: who may see it and what counts as use; needs `npm run dev:api` running
node apps/api/scripts/push.mjs        # 52 checks of push notifications and deadline reminders, playing the browser; needs `npm run dev:api` running
node apps/api/scripts/smtp-test.mjs          # 20 checks of the SMTP sender against a fake mail server (see the file header for how to start the API)
node apps/api/scripts/restrict.mjs prepare   # then restart the API with the domain rule and run `verify` (14 checks; see the file header)
```

## Deploy for free (Cloudflare)

1. Create a free Cloudflare account.
2. `npx wrangler login`
3. `npx wrangler d1 create team-pm`, then paste the returned `database_id` into `apps/api/wrangler.jsonc`.
4. `npm run db:migrate:remote -w @team-pm/api`
5. `npx wrangler secret put JWT_SECRET -c apps/api/wrangler.jsonc` (a random string of 32+ characters; the API refuses to run with less)
6. `npm run deploy` (the very first time only, follow "Two Workers" in `docs/operations.md`: the two need each other)

You get a free `*.workers.dev` URL. Free-tier limits change, so check Cloudflare's current Workers and D1 limits; they are far above what a small team needs.

## Free-hosting design notes

- One Worker serves both the API (`/api/*`) and the React app (static assets), so there is a single deployable.
- Live updates use one free SQLite-backed Durable Object per workspace to hold WebSockets.
- File attachments are stored in D1 (Cloudflare R2 asks for a payment method even on its free tier), hence the small size limits.
- Email notifications go out through your own mail server over SMTP (Workers can open outbound TCP connections on ports 587/465).
- Passwords use PBKDF2 (WebCrypto), the strongest hash available on the free Workers runtime without extra libraries.
