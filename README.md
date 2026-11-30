# Team PM

A lightweight, ClickUp-style project management platform for a small team. Hosted entirely on free tiers: **Cloudflare Workers** (API + static site) and **Cloudflare D1** (SQLite). No credit card needed.

Docs: [PRD](https://claude.ai/artifact/9ViTaPHLdZLserAVHqLhqG) · [Architecture](docs/architecture.md) · [Implementation plan](docs/implementation.md)

## Status

**Phase 1 (M0 + M1 foundations) is complete.**

- Sign up / sign in, invite links with roles (owner, admin, member, guest)
- Workspace > Space > List hierarchy, custom statuses per list
- Tasks: priority, dates, multiple assignees, description, subtasks (multi-level), checklists
- List view grouped by status / assignee / priority, quick-add, bulk actions, keyboard shortcuts (`c`, `Esc`)
- My Tasks view grouped by due date
- Server-side permission checks on every route

Next: Phase 2 (M2) adds the Board view, comments with @mentions, notifications, search and attachments.

## Run locally

Requires Node.js 22+.

```powershell
npm install
npm run db:migrate        # create the local D1 database
npm run build             # build the web app (served by the Worker)
npm run dev:api           # http://localhost:8787  (API + built web app)
```

For hot reload while editing the UI, also run `npm run dev:web` and open http://localhost:5173 (it proxies `/api` to the Worker).

Checks:

```powershell
npm run typecheck
node apps/api/scripts/smoke.mjs   # 44 API checks; needs `npm run dev:api` running
```

## Deploy for free (Cloudflare)

1. Create a free Cloudflare account.
2. `npx wrangler login`
3. `npx wrangler d1 create team-pm`, then paste the returned `database_id` into `apps/api/wrangler.jsonc`.
4. `npm run db:migrate:remote -w @team-pm/api`
5. `npx wrangler secret put JWT_SECRET -c apps/api/wrangler.jsonc` (use a long random string)
6. `npm run deploy`

You get a free `*.workers.dev` URL. Free-tier limits change, so check Cloudflare's current Workers and D1 limits; they are far above what a small team needs.

## Free-hosting design notes

- One Worker serves both the API (`/api/*`) and the React app (static assets), so there is a single deployable.
- Real-time sync is not in Phase 1; views refetch on focus. Live updates can use Durable Objects (free SQLite-backed tier) later.
- File attachments (Phase 2) need object storage. Cloudflare R2 asks for a payment method even on its free tier, so the plan is to evaluate free alternatives first.
- Email notifications can use a free email-API tier (for example Resend) when added.
- Passwords use PBKDF2 (WebCrypto), the strongest hash available on the free Workers runtime without extra libraries.
