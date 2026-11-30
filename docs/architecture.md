# Architecture: Team Project Management Platform

Companion to the PRD. Covers the MVP (v1) design and how it extends to v1.1/v1.2. Stack choices are suggestions; swap to match your team's skills.

> **Update (free-hosting requirement):** hosting must be completely free, so the built stack differs from the diagram below. It uses one Cloudflare Worker (Hono API + static React app) with Cloudflare D1 (SQLite) instead of a Node server, PostgreSQL, Redis and a separate worker. The module boundaries, data model, permissions and flows below still apply. Real-time, email and file storage are deferred to Phase 2 and will use free-tier options. See the README.

## 1. Goals and constraints

- Serve a single team (5-50 users, up to ~100k tasks) with a fast, real-time UI.
- Keep ops overhead low: one deployable backend, one database, managed services where possible.
- Enforce permissions on the server for every request.
- Build so that Board/Calendar/Timeline views, automations and integrations can be added without reworking the core.

## 2. System overview

```
                        +---------------------------+
                        |  Browser (React SPA, PWA) |
                        |  - TanStack Query cache   |
                        |  - WebSocket client       |
                        +------------+--------------+
                                     | HTTPS (REST/JSON) + WSS
                        +------------v--------------+
                        |  Reverse proxy / CDN      |
                        +------------+--------------+
                                     |
              +----------------------v----------------------+
              |            API server (modular monolith)   |
              |  Auth | Workspaces | Tasks | Comments |     |
              |  Notifications | Search | Files | Activity  |
              |  Realtime gateway (WebSocket)               |
              +--+--------------+---------------+-----------+
                 |              |               |
        +--------v----+  +------v------+  +-----v--------+
        | PostgreSQL  |  | Redis       |  | Object store |
        | (system of  |  | pub/sub,    |  | (S3-compat.) |
        |  record,    |  | job queue,  |  | attachments  |
        |  FTS)       |  | rate limit  |  +--------------+
        +-------------+  +------+------+
                                |
                        +-------v--------+      +----------------+
                        | Worker process |----->| Email provider |
                        | (jobs: email,  |      | (SMTP/Resend)  |
                        |  digests,      |      +----------------+
                        |  recurring     |
                        |  tasks, thumbs)|
                        +----------------+
```

**Style: modular monolith.** One codebase and one deployable API, split into clearly bounded modules. At this team size, microservices add cost without benefit. Modules communicate through in-process interfaces and an internal event bus, so any module can be extracted later.

## 3. Components

| Component | Responsibility | Suggested tech |
| --- | --- | --- |
| Web client | SPA with list/board views, task panel, inbox; optimistic updates; offline-tolerant cache | React, TypeScript, Vite, Tailwind, TanStack Query, dnd-kit |
| API server | REST endpoints, validation, authorization, business logic | NestJS (Node) or FastAPI (Python) |
| Realtime gateway | Pushes change events to clients viewing the same list/task | WebSocket (Socket.IO / native), Redis pub/sub for fan-out |
| Worker | Async jobs: emails, digests, due-date reminders, recurring task generation, attachment thumbnails | BullMQ (Node) or Celery/RQ (Python) on Redis |
| Database | System of record, full-text search | PostgreSQL 16 |
| Cache / queue | Pub/sub, job queue, rate limiting, sessions | Redis |
| File storage | Attachments, avatars | S3-compatible (S3, R2, MinIO) with signed URLs |
| Auth | Email/password, Google SSO, sessions | Auth library or provider (Auth.js, Clerk, Supabase Auth) |

## 4. API module boundaries

| Module | Owns | Publishes events |
| --- | --- | --- |
| identity | users, sessions, invites, roles | `user.invited`, `member.role_changed` |
| workspace | workspaces, spaces, folders, lists, statuses | `list.created`, `list.archived` |
| tasks | tasks, subtasks, checklists, tags, assignees, dependencies, custom fields | `task.created`, `task.updated`, `task.moved`, `task.deleted` |
| comments | comments, mentions, reactions | `comment.created` |
| files | attachment metadata, signed upload/download URLs | `file.attached` |
| notifications | inbox items, preferences, email rendering | consumes events; emits `notification.created` |
| activity | immutable audit/activity log | consumes all events |
| search | query endpoint over tasks and comments | consumes events (index updates) |

Rule: modules never read each other's tables directly. They call each other's service interfaces or react to events.

## 5. Data architecture

### 5.1 Schema (core tables)

```
users(id, email, name, avatar_url, password_hash?, created_at)
workspaces(id, name, created_at)
memberships(workspace_id, user_id, role)            -- owner|admin|member|guest
spaces(id, workspace_id, name, color, position, archived_at)
folders(id, space_id, name, position)
lists(id, space_id, folder_id?, name, position, archived_at)
statuses(id, list_id, name, category, color, position) -- category: todo|active|done
tasks(id, list_id, parent_id?, title, description_json, status_id,
      priority, start_at, due_at, estimate_min, position,
      created_by, created_at, updated_at, completed_at, deleted_at)
task_assignees(task_id, user_id)
task_watchers(task_id, user_id)
tags(id, workspace_id, name, color)  task_tags(task_id, tag_id)
checklists(id, task_id, title)  checklist_items(id, checklist_id, text, done)
dependencies(task_id, blocked_by_task_id)            -- v1.1
custom_fields(id, list_id, name, type, options_json) -- v1.1
custom_field_values(task_id, field_id, value_json)   -- v1.1
comments(id, task_id, author_id, body_json, created_at, edited_at)
reactions(comment_id, user_id, emoji)
attachments(id, task_id, comment_id?, storage_key, name, size, mime, uploaded_by)
time_entries(id, task_id, user_id, started_at, duration_sec) -- v1.1
notifications(id, user_id, type, task_id, comment_id?, read_at, created_at)
activity_events(id, workspace_id, actor_id, entity_type, entity_id,
                action, diff_json, created_at)
saved_views(id, owner_id, list_id?, config_json, shared)     -- v1.1
```

### 5.2 Design decisions

- **UUIDv7 primary keys**: globally unique and time-ordered (good index locality).
- **Ordering**: `position` stored as a fractional index (e.g. LexoRank-style string) so drag-and-drop reorders update one row, not the whole list.
- **Soft delete** (`deleted_at`) for tasks, with a 30-day purge job, so deletes are recoverable.
- **Rich text** stored as ProseMirror/TipTap JSON, with a plain-text copy for search.
- **Statuses belong to lists** (copied from a space default) so teams can customize without affecting others; each maps to a category (todo/active/done) for cross-list reporting.
- **Full-text search** via a generated `tsvector` column on tasks and comments with GIN indexes. Move to OpenSearch/Meilisearch only if Postgres FTS proves insufficient.
- **Indexes**: `tasks(list_id, status_id, position)`, `tasks(due_at) WHERE deleted_at IS NULL`, `task_assignees(user_id)`, `notifications(user_id, read_at)`, `activity_events(entity_type, entity_id, created_at)`.

## 6. Key flows

### 6.1 Update a task (optimistic UI + real-time)

1. Client applies the change locally and sends `PATCH /tasks/:id`.
2. API authenticates, checks role/permissions, validates, writes to Postgres in a transaction (task row + activity event + outbox row).
3. Transaction commits; the outbox publisher emits `task.updated` on the event bus.
4. Subscribers react: realtime gateway pushes to clients in that list; notifications module creates inbox items and queues emails; search updates its column (already in-DB).
5. If the API rejects the change, the client rolls back its optimistic state and shows an error.

The **transactional outbox** guarantees events are never lost if the process crashes between the DB write and the publish.

### 6.2 Drag a card across the Board

`PATCH /tasks/:id { status_id, position_after: <task id> }`. Server computes the new fractional position between neighbors and returns it; concurrent moves resolve last-write-wins on that task (acceptable at this scale).

### 6.3 Notifications

Event -> notifications module decides recipients (assignees, watchers, mentioned users, excluding the actor) -> inserts inbox rows -> pushes over WebSocket -> queues email per user preference (instant or daily digest). Due-soon and overdue reminders come from a scheduled worker job scanning `tasks.due_at`.

### 6.4 File upload

Client requests `POST /files/presign` -> API checks permission and returns a signed upload URL -> client uploads directly to object storage -> client confirms with `POST /files` -> API records metadata. Downloads use short-lived signed URLs. Files over 50 MB are rejected at presign time.

### 6.5 Real-time

Clients open one WebSocket and subscribe to channels (`list:<id>`, `task:<id>`, `user:<id>`). The gateway checks channel access on subscribe. Redis pub/sub fans out events across API instances, so scaling horizontally needs no extra work. Clients refetch on reconnect to cover missed events.

## 7. Security architecture

| Concern | Approach |
| --- | --- |
| Authentication | Short-lived access token + rotating refresh token in an httpOnly, SameSite cookie; Google SSO via OIDC |
| Authorization | Central policy layer: every handler declares the required permission (`task:update`, `list:create`); membership role and guest grants resolved server-side. Never trust client-sent roles |
| Multi-workspace safety | Every query scoped by `workspace_id`; Postgres row-level security as defense in depth |
| Input handling | Schema validation on all inputs; rich text sanitized on render; parameterized queries only |
| Transport and storage | TLS everywhere; encrypted database and bucket at rest; private buckets with signed URLs |
| Abuse protection | Rate limiting per user/IP in Redis; upload type and size checks; optional antivirus scan job |
| Auditability | Immutable `activity_events`; permission changes logged separately |
| Secrets | Environment/secret manager, never in the repo |

## 8. Frontend architecture

- **State**: server state via TanStack Query (cache keyed by list/task ids); small UI state (selection, open panels) in Zustand.
- **Realtime**: WebSocket events patch the query cache directly, so views update without refetching.
- **Views as projections**: List, Board, Calendar and Timeline are different renderers over the same `useTasks(listId, filters, groupBy)` data hook, so adding a view adds one component.
- **Performance**: virtualized lists (TanStack Virtual) for large lists; code-split per view; prefetch task detail on hover.
- **Routing**: `/w/:workspace/l/:list?view=board&task=:id` keeps views and the open task deep-linkable.
- **Accessibility**: keyboard-first (Cmd/Ctrl+K search, `c` to create), focus management in the task panel, WCAG 2.1 AA for core flows.

## 9. Deployment and operations

| Topic | Plan |
| --- | --- |
| Environments | `dev` (local Docker Compose), `staging`, `production` |
| Packaging | Docker images for API and worker (same codebase, different entrypoints) |
| Hosting | Single region; API + worker on Fly.io / Render / ECS; managed Postgres and Redis; S3-compatible storage |
| CI/CD | GitHub Actions: lint, typecheck, unit + integration tests, build, deploy on merge to main; DB migrations run as a release step |
| Migrations | Versioned, forward-only migration tool (Prisma Migrate, Drizzle, or Alembic); backward-compatible changes so deploys are zero-downtime |
| Backups | Daily automated Postgres snapshots + point-in-time recovery; 30-day retention; quarterly restore test |
| Observability | Structured JSON logs; error tracking (Sentry); metrics and uptime checks (Grafana/Prometheus or hosted APM); alerts on error rate, p95 latency, queue depth |
| Config | 12-factor environment variables; feature flags for unfinished v1.1 features |

## 10. Testing strategy

- **Unit**: business rules (permissions, position calculation, recurrence).
- **Integration**: API + real Postgres in CI (Testcontainers) for each module.
- **End-to-end**: Playwright for the critical paths: sign in, create task, drag on board, comment with @mention, receive notification.
- **Load check before beta**: seed 100k tasks and verify the 1.5 s list-render target.

## 11. Extensibility (post-MVP)

| Future feature | Where it plugs in |
| --- | --- |
| Automations | A rules table (`trigger`, `conditions`, `actions`) evaluated by the worker on the same event stream |
| Public API and webhooks | Expose the existing service layer with API keys; webhooks are another event-bus subscriber with retry |
| Integrations (Slack, GitHub, Google Calendar) | Integration modules that subscribe to events and call external APIs via the worker |
| Dashboards | Read-only aggregate queries; add a read replica or materialized views if they become heavy |
| Timeline/Gantt | New view renderer over tasks with `start_at`, `due_at` and `dependencies` |
| Import (CSV, ClickUp, Trello) | Worker job with a mapping step that writes through the normal task service |
| Native mobile | Reuses the REST + WebSocket API unchanged |

## 12. Key decisions and trade-offs

| Decision | Chosen | Alternative | Reason |
| --- | --- | --- | --- |
| Architecture style | Modular monolith | Microservices | Small team and user base; lower cost and complexity; modules can be split out later |
| Database | PostgreSQL | MongoDB | Strongly relational hierarchy, filtering and reporting needs |
| Search | Postgres FTS | Elasticsearch | Enough for 100k tasks; one less system to run |
| Real-time | WebSockets + Redis pub/sub | Polling / SSE | Instant board updates; SSE is a viable simpler fallback |
| Conflict handling | Last-write-wins per field | CRDTs / OT | Tasks are small records; only the description editor may need collaborative editing later (TipTap + Yjs) |
| Build vs. fork | Build on custom stack | Start from Plane/Focalboard | Revisit before M1; forking could halve MVP time (see PRD open questions) |

## 13. Open technical questions

- [ ] Language/framework preference for the team (Node/TypeScript vs. Python)?
- [ ] Self-hosted infrastructure or managed cloud?
- [ ] Is real-time collaborative editing of descriptions needed in v1, or is last-save-wins fine?
- [ ] Data residency or compliance requirements (SOC 2, GDPR)?
- [ ] Expected peak concurrent users (drives WebSocket and database sizing)?
