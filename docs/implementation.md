# Implementation Plan: Team Project Management Platform

Companion to the PRD and `architecture.md`. This is the build order: what to set up, what to build in each milestone, and what "done" means. It assumes 2-3 engineers and the suggested stack (React + TypeScript, NestJS, PostgreSQL, Redis, S3-compatible storage). Swap names if you choose differently.

## 1. Working agreements

- **Trunk-based development**: short-lived branches, PRs under ~400 lines, merge to `main` daily.
- **Every PR**: lint, typecheck, tests and a preview deploy must pass; one review required.
- **Definition of done** for a feature: works for all roles, permission-checked on the server, has tests, has loading/empty/error states, keyboard-accessible, shipped behind a flag if incomplete.
- **Vertical slices**: build each feature end to end (DB, API, UI, tests) rather than all backend first.
- **Demo every Friday** to the team; the team's feedback shapes the next sprint.

## 2. Repository layout (monorepo)

```
/
  apps/
    web/            React SPA (Vite)
    api/            NestJS API + WebSocket gateway
    worker/         Job processor (same codebase as api, different entrypoint)
  packages/
    shared/         Types, zod schemas, constants shared by web and api
    ui/             Reusable components (buttons, menus, task row)
    config/         ESLint, TSConfig, Prettier presets
  infra/
    docker/         Dockerfiles, docker-compose.yml
    migrations/     SQL / ORM migrations
  docs/             PRD.md, architecture.md, implementation.md, ADRs
  .github/workflows/ CI/CD
```

Tooling: pnpm workspaces + Turborepo, Prisma (or Drizzle) for the database, zod for validation, Vitest/Jest for unit tests, Playwright for end-to-end tests.

## 3. Milestone plan

| Milestone | Weeks | Outcome |
| --- | --- | --- |
| M0: Setup and design | 1-2 | Repo, CI, wireframes, data model approved |
| M1: Foundations | 3-6 | Sign-in, workspace hierarchy, task CRUD, List view |
| M2: MVP complete | 7-10 | Board, comments, files, notifications, search, My Tasks |
| M3: Internal beta | 11-12 | Team uses it for real work; fixes and polish |
| M4: v1.1 | 13-18 | Calendar, custom fields, time tracking, dependencies, saved views |
| M5: v1.2 | 19-26 | Timeline, dashboards, automations, docs, guest access |

## 4. M0: Setup and design (weeks 1-2)

**Tasks**

- [ ] Confirm build-vs-fork decision (ClickUp / Plane / Focalboard / build) and the open questions in the PRD
- [ ] Create monorepo, pnpm workspaces, Turborepo, shared lint/TS config
- [ ] Docker Compose for local Postgres, Redis, MinIO (S3) and Mailpit (email testing)
- [ ] CI pipeline: install, lint, typecheck, test, build; preview deploys per PR
- [ ] Staging environment with managed Postgres, Redis and bucket
- [ ] Wireframes for: sidebar + List view, Board, task panel, inbox, settings
- [ ] Design tokens (colors, spacing, type) and base UI components
- [ ] Review and freeze the v1 database schema (see architecture section 5)
- [ ] Write ADRs for stack, auth provider and hosting

**Done when**: a "hello world" is deployed to staging from `main`, and the team has signed off on wireframes and schema.

## 5. M1: Foundations (weeks 3-6)

### Sprint 1 (weeks 3-4): identity and hierarchy

- [ ] Auth: email/password sign-up and login, Google SSO, session refresh, logout
- [ ] Workspace creation on first sign-in; invite members by email with a role
- [ ] Authorization layer: role + permission guards on every route, tested with a permission matrix
- [ ] Spaces, Folders, Lists: CRUD, archive, reorder (fractional positions)
- [ ] Default statuses per list; status editor (rename, color, reorder, category)
- [ ] App shell: collapsible sidebar tree, favorites, breadcrumbs, 404/empty states

### Sprint 2 (weeks 5-6): tasks and List view

- [ ] Task CRUD: title, rich-text description (TipTap), status, priority, assignees, dates, tags
- [ ] Subtasks (multi-level), checklists, parent progress roll-up
- [ ] Task detail side panel with deep link (`?task=:id`)
- [ ] List view: group by status/assignee/priority, sort, inline edit, virtualized rows
- [ ] Quick-add row, keyboard shortcuts (`c` create, `Esc` close, arrow keys)
- [ ] Activity events written on every task change (log UI comes later)
- [ ] Bulk select and actions: status, assignee, due date, move, delete

**Done when**: an invited teammate can sign in, create a Space and List, add and edit tasks with subtasks, and see another user's role limits enforced.

## 6. M2: MVP complete (weeks 7-10)

### Sprint 3 (weeks 7-8): board, comments, files

- [ ] Board view with drag-and-drop between statuses and reorder within a column
- [ ] Comments: rich text, @mentions, edit/delete, emoji reactions
- [ ] Attachments: presigned direct upload, 50 MB cap, image preview, delete
- [ ] WebSocket gateway + Redis pub/sub; live updates for list, board and task panel
- [ ] Task watchers/followers

### Sprint 4 (weeks 9-10): notifications, search, My Tasks

- [ ] Event bus + transactional outbox
- [ ] Notifications: in-app inbox (assigned, mentioned, comment on followed, due soon, overdue), unread badge, mark all read
- [ ] Email notifications via worker, per-user preferences, daily digest
- [ ] Scheduled job for due-soon and overdue reminders
- [ ] Global search (Cmd/Ctrl+K): tasks, comments, lists via Postgres full-text
- [ ] "My Tasks" view across all lists, grouped by due date
- [ ] Task duplicate, move between lists, archive and restore
- [ ] Performance pass: seed 100k tasks, hit 1.5 s render target, add missing indexes

**Done when**: every P0 requirement in the PRD works on staging and the full Playwright critical-path suite is green.

## 7. M3: Internal beta (weeks 11-12)

- [ ] Onboard the whole team; migrate real projects (manual or CSV import script)
- [ ] In-app feedback button and a shared issue list
- [ ] Add error tracking (Sentry), uptime checks and alerts
- [ ] Production environment, backups enabled, restore test performed
- [ ] Security review: permission matrix, rate limits, upload checks, dependency audit
- [ ] Accessibility pass on core flows
- [ ] Fix the top issues from feedback; cut the v1.0 release

**Done when**: beta success metrics are on track (90% weekly active, 80% of work tracked in the tool) and no known data-loss or permission bugs remain.

## 8. M4: v1.1 (weeks 13-18)

- [ ] Saved views and filters (personal and shared)
- [ ] Calendar view with drag-to-reschedule
- [ ] Custom fields (text, number, dropdown, date, checkbox, URL, person) with filter and sort support
- [ ] Dependencies (blocked by / blocking) with warnings on status change
- [ ] Recurring tasks (worker job generates next occurrence on completion or schedule)
- [ ] Time tracking: timer, manual entries, estimate vs actual per task
- [ ] Activity log UI per task and per list

## 9. M5: v1.2 (weeks 19-26)

- [ ] Timeline/Gantt view with dependency lines
- [ ] Dashboards: tasks by status, by assignee, overdue, completed over time, time logged
- [ ] Automations: trigger, condition, action rules evaluated by the worker
- [ ] Docs/wiki pages with links to tasks
- [ ] List and Space templates
- [ ] Guest access with scoped sharing

## 10. Cross-cutting work (every milestone)

| Area | Practice |
| --- | --- |
| Testing | Unit tests for rules; API integration tests against real Postgres; Playwright for critical flows; add a test with every bug fix |
| Security | Authorization test per endpoint; dependency scanning in CI; secrets only in the secret manager |
| Migrations | Backward-compatible, expand-then-contract; migration runs as a release step before the new version starts |
| Observability | Structured logs with request IDs; track p95 latency, error rate, queue depth |
| Documentation | Update the PRD and architecture when decisions change; short ADR for each major choice |
| Feature flags | Wrap anything unfinished so `main` always deploys |

## 11. API conventions

- REST with JSON, versioned under `/api/v1`; resource-based paths (`/lists/:id/tasks`, `/tasks/:id/comments`).
- Cursor pagination (`?cursor=&limit=`), default 50, max 200.
- Filtering via query params (`?status=&assignee=&due_before=`); `PATCH` for partial updates.
- Errors follow one shape: `{ "error": { "code", "message", "details" } }` with correct HTTP status codes.
- Every write returns the updated resource; clients use it to reconcile optimistic updates.
- Idempotency key support on create endpoints to make retries safe.

## 12. Risks during delivery

| Risk | Watch for | Response |
| --- | --- | --- |
| Scope creep toward ClickUp parity | Requests not in the P0 list during M1-M2 | Log in a backlog; only pull in if something P0 is cut |
| Drag-and-drop and real-time bugs | Flaky board behavior, ordering conflicts | Fractional positions, integration tests, ship List view first |
| Permission mistakes | A role seeing data it should not | Permission matrix tests per endpoint; row-level security as backstop |
| Slow lists at scale | Render over 1.5 s with 100k tasks | Virtualization, indexes, pagination, measure each sprint |
| Low adoption | Team still using spreadsheets after beta | Migrate real data, weekly demos, fix their top annoyance first |
| Single-engineer bottleneck | Only one person knows auth or real-time | Pair on those modules; write ADRs |

## 13. First week checklist

1. Settle the build-vs-fork question and answer the PRD's open questions.
2. Create the repo and push the monorepo skeleton with CI.
3. Run `docker compose up` locally with Postgres, Redis, MinIO and Mailpit.
4. Deploy an empty app to staging from `main`.
5. Review wireframes and the database schema with the team.
6. Create the M1 sprint board with the tasks from section 5, and start with auth.
