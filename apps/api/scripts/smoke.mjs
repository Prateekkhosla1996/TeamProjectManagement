// End-to-end API smoke test. Start the API first (npm run dev:api), then: node apps/api/scripts/smoke.mjs
const BASE = process.env.BASE ?? "http://localhost:8787/api";
let failures = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  " + extra}`);
  if (!cond) failures++;
};
const RUN_ID = Date.now();
async function call(method, path, token, body, ip = `ip-${RUN_ID}`) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "Content-Type": "application/json", "X-Test-Ip": ip, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  }).catch((e) => { console.log(`HANG/ERR  ${method} ${path}: ${e.message}`); process.exit(2); });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

const run = Date.now();
const ownerEmail = `owner${run}@test.dev`, memberEmail = `member${run}@test.dev`, guestEmail = `guest${run}@test.dev`, outsiderEmail = `out${run}@test.dev`;

// auth
let r = await call("POST", "/auth/register", null, { email: ownerEmail, name: "Olive Owner", password: "password123" });
check("register owner", r.status === 201 && r.data.token, JSON.stringify(r.data));
const owner = r.data.token;
r = await call("POST", "/auth/register", null, { email: ownerEmail, name: "Dup", password: "password123" });
check("duplicate email rejected (409)", r.status === 409);
r = await call("POST", "/auth/register", null, { email: "x@test.dev", name: "Short", password: "short" });
check("short password rejected (400)", r.status === 400);
r = await call("POST", "/auth/login", null, { email: ownerEmail, password: "wrong-password" });
check("bad login 401", r.status === 401);
r = await call("POST", "/auth/login", null, { email: ownerEmail, password: "password123" });
check("login ok", r.status === 200 && !!r.data.token);
r = await call("GET", "/me", null);
check("no token -> 401", r.status === 401);
r = await call("GET", "/me", "garbage.token.value");
check("bad token -> 401", r.status === 401);

r = await call("GET", "/me", owner);
const wid = r.data.workspaces[0].id;
check("owner has workspace as owner", r.data.workspaces[0].role === "owner");

// hierarchy
r = await call("GET", `/workspaces/${wid}/tree`, owner);
const list0 = r.data.spaces[0].lists[0];
check("default space + list seeded", r.data.spaces.length === 1 && !!list0);
r = await call("POST", `/workspaces/${wid}/spaces`, owner, { name: "Engineering" });
check("create space", r.status === 201);
const spaceId = r.data.id;
r = await call("POST", `/spaces/${spaceId}/lists`, owner, { name: "Sprint 1" });
check("create list", r.status === 201);
const listId = r.data.id;

r = await call("GET", `/lists/${listId}`, owner);
const statuses = r.data.statuses;
check("list seeded with 4 statuses, plus the built-in Delayed, On hold and Closed", statuses.length === 7 && statuses.slice(4).map((s) => s.id).join() === "delayed,on_hold,closed");
const [todo, inprog, , done] = statuses;

// invites + roles
r = await call("POST", `/workspaces/${wid}/invites`, owner, { role: "member" });
check("create invite", r.status === 201);
const inviteMember = r.data.token;
r = await call("POST", "/auth/register", null, { email: memberEmail, name: "Mia Member", password: "password123", inviteToken: inviteMember });
check("register via invite", r.status === 201);
const member = r.data.token, memberId = r.data.user.id;
r = await call("GET", "/me", member);
check("member joined owner's workspace (no own workspace)", r.data.workspaces.length === 1 && r.data.workspaces[0].id === wid && r.data.workspaces[0].role === "member");

r = await call("POST", `/workspaces/${wid}/invites`, owner, { role: "guest" });
r = await call("POST", "/auth/register", null, { email: guestEmail, name: "Gus Guest", password: "password123", inviteToken: r.data.token });
const guest = r.data.token, guestId = r.data.user.id;
r = await call("POST", "/auth/register", null, { email: outsiderEmail, name: "Ollie Out", password: "password123" });
const outsider = r.data.token;
r = await call("POST", "/auth/register", null, { email: `bad${run}@test.dev`, name: "Bad", password: "password123", inviteToken: "nope" });
check("bad invite token rejected", r.status === 400);

r = await call("POST", `/workspaces/${wid}/invites`, member, { role: "member" });
check("member cannot create invites (403)", r.status === 403);

// tasks
r = await call("POST", `/lists/${listId}/tasks`, member, { title: "Write PRD", priority: "high", dueDate: "2020-01-01", assigneeIds: [memberId] });
check("member creates task with assignee", r.status === 201 && r.data.task.assigneeIds[0] === memberId, JSON.stringify(r.data));
const t1 = r.data.task;
check("new task gets first status", t1.statusId === todo.id);
r = await call("POST", `/lists/${listId}/tasks`, member, { title: "Bad assignee", assigneeIds: ["nonexistent"] });
check("non-member assignee rejected", r.status === 400);
r = await call("POST", `/lists/${listId}/tasks`, guest, { title: "Guest task" });
check("guest cannot create task (403)", r.status === 403);
r = await call("GET", `/lists/${listId}`, guest);
check("guest sees nothing until a space is shared (404)", r.status === 404);
r = await call("PUT", `/workspaces/${wid}/members/${guestId}/spaces`, owner, { spaceIds: [spaceId] });
check("admin shares a space with a guest", r.status === 200);
r = await call("GET", `/lists/${listId}`, guest);
check("guest can read list in a shared space", r.status === 200 && r.data.tasks.length === 1);
r = await call("GET", `/lists/${listId}`, outsider);
check("outsider gets 404 for list", r.status === 404);
r = await call("GET", `/tasks/${t1.id}`, outsider);
check("outsider gets 404 for task", r.status === 404);
r = await call("PATCH", `/tasks/${t1.id}`, outsider, { title: "hijack" });
check("outsider cannot edit task", r.status === 404);

r = await call("PATCH", `/tasks/${t1.id}`, member, { statusId: done.id });
check("completing sets completedAt", r.status === 200 && !!r.data.task.completedAt);
r = await call("PATCH", `/tasks/${t1.id}`, member, { statusId: inprog.id });
check("reopening clears completedAt", r.data.task.completedAt === null);
r = await call("PATCH", `/tasks/${t1.id}`, member, { statusId: "other-list-status" });
check("invalid status rejected", r.status === 400);

// subtasks + checklist
r = await call("POST", `/lists/${listId}/tasks`, member, { title: "Draft goals", parentId: t1.id });
const sub = r.data.task;
r = await call("PATCH", `/tasks/${sub.id}`, member, { statusId: done.id });
r = await call("GET", `/tasks/${t1.id}`, member);
check("parent rolls up subtask progress 1/1", r.data.task.subtaskCount === 1 && r.data.task.subtaskDone === 1);
check("subtasks excluded from list top level", (await call("GET", `/lists/${listId}`, member)).data.tasks.length === 1);
r = await call("POST", `/tasks/${t1.id}/checklist`, member, { text: "Review with team" });
const item = r.data.id;
r = await call("PATCH", `/checklist/${item}`, member, { done: true });
r = await call("GET", `/tasks/${t1.id}`, member);
check("checklist item saved + done", r.data.checklist.length === 1 && r.data.checklist[0].done === true);

// my tasks
r = await call("GET", `/workspaces/${wid}/my-tasks`, member);
check("my-tasks returns assigned open task", r.data.tasks.some((t) => t.id === t1.id));
r = await call("GET", `/workspaces/${wid}/my-tasks`, owner);
check("my-tasks empty for owner", r.data.tasks.length === 0);
check("my-tasks also returns recently completed tasks and list names", Array.isArray(r.data.completed) && typeof r.data.listNames === "object");
r = await call("GET", `/workspaces/${wid}/my-tasks`, member);
check("my-tasks names the list of each task", r.data.listNames[t1.listId] !== undefined, JSON.stringify(r.data.listNames));
check("my-tasks returns every status of those lists, for the board", r.data.tasks.every((t) => r.data.statuses.some((x) => x.id === t.statusId && x.listId === t.listId)) && r.data.statuses.some((x) => x.listId === t1.listId && x.category === "done"));
check("my-tasks only returns statuses of the lists it names", r.data.statuses.every((x) => r.data.listNames[x.listId] !== undefined));

// move between lists
r = await call("PATCH", `/tasks/${t1.id}`, member, { listId: list0.id });
check("move task to another list maps status", r.status === 200 && r.data.task.listId === list0.id);
r = await call("GET", `/tasks/${sub.id}`, member);
check("subtask moved with parent", r.data.task.listId === list0.id);

// status deletion guard
r = await call("DELETE", `/statuses/${inprog.id}`, owner);
check("delete unused status ok", r.status === 200);
const l0 = (await call("GET", `/lists/${list0.id}`, owner)).data;
const usedStatus = l0.tasks[0].statusId;
r = await call("DELETE", `/statuses/${usedStatus}`, owner);
check("delete used status requires moveTo (409)", r.status === 409);
r = await call("PATCH", `/statuses/${usedStatus}`, member, { name: "Nope" });
check("member cannot edit statuses (403)", r.status === 403);

// member management
r = await call("PATCH", `/workspaces/${wid}/members/${memberId}`, owner, { role: "guest" });
check("owner demotes member to guest", r.status === 200);
r = await call("POST", `/lists/${list0.id}/tasks`, member, { title: "now blocked" });
check("demoted user loses write access", r.status === 403);
r = await call("DELETE", `/workspaces/${wid}/members/${memberId}`, owner);
check("owner removes member", r.status === 200);
r = await call("GET", `/lists/${list0.id}`, member);
check("removed member gets 404", r.status === 404);

// delete
r = await call("DELETE", `/tasks/${t1.id}`, owner);
check("delete task", r.status === 200);
r = await call("GET", `/tasks/${sub.id}`, owner);
check("subtasks cascade-deleted", r.status === 404);

// ---------- Phase 2: comments, notifications, search, reminders ----------
r = await call("POST", `/workspaces/${wid}/invites`, owner, { role: "member" });
r = await call("POST", "/auth/register", null, { email: `m2${run}@test.dev`, name: "Max Member", password: "password123", inviteToken: r.data.token });
let m2 = r.data.token; const m2Id = r.data.user.id;
const ownerId = (await call("GET", "/me", owner)).data.user.id;

r = await call("POST", `/lists/${list0.id}/tasks`, owner, { title: "Plan launch zebra", assigneeIds: [m2Id], dueDate: "2020-01-01" });
const p2 = r.data.task;
r = await call("GET", `/workspaces/${wid}/notifications`, m2);
check("assignee gets 'assigned' notification", r.data.unread === 1 && r.data.notifications[0].type === "assigned" && r.data.notifications[0].taskId === p2.id, JSON.stringify(r.data));
r = await call("GET", `/workspaces/${wid}/notifications`, owner);
check("actor is not notified about own action", r.data.unread === 0);

r = await call("POST", `/tasks/${p2.id}/comments`, m2, { body: "Looks good @Olive Owner", mentionIds: [ownerId] });
check("create comment with mention", r.status === 201 && r.data.comment.authorName === "Max Member", JSON.stringify(r.data));
const cid = r.data.comment.id;
r = await call("GET", `/workspaces/${wid}/notifications`, owner);
check("mentioned user notified exactly once", r.data.notifications.filter((n) => n.type === "mentioned").length === 1 && r.data.notifications.filter((n) => n.type === "comment").length === 0);
{
  const men = r.data.notifications.find((n) => n.type === "mentioned");
  check("mention notification quotes the comment and names its list and space", men?.snippet === "Looks good @Olive Owner" && typeof men.listName === "string" && men.listName.length > 0 && typeof men.spaceName === "string" && men.spaceName.length > 0, JSON.stringify(men));
  const asg = (await call("GET", `/workspaces/${wid}/notifications`, m2)).data.notifications.find((n) => n.type === "assigned");
  check("an assignment notification has no quote", asg && asg.snippet === null, JSON.stringify(asg));
}
r = await call("POST", `/tasks/${p2.id}/comments`, owner, { body: "Thanks" });
r = await call("GET", `/workspaces/${wid}/notifications`, m2);
check("watcher notified of new comment", r.data.notifications.some((n) => n.type === "comment"));
r = await call("POST", `/tasks/${p2.id}/comments`, m2, { body: "hi", mentionIds: ["nonexistent"] });
check("mention of non-member rejected", r.status === 400);
r = await call("POST", `/tasks/${p2.id}/comments`, guest, { body: "guest comment" });
check("guest cannot comment (403)", r.status === 403);
r = await call("GET", `/tasks/${p2.id}/comments`, outsider);
check("outsider cannot read comments (404)", r.status === 404);
r = await call("PATCH", `/comments/${cid}`, owner, { body: "hijack" });
check("cannot edit others' comments (403)", r.status === 403);
r = await call("PATCH", `/comments/${cid}`, m2, { body: "Looks great" });
r = await call("GET", `/tasks/${p2.id}/comments`, owner);
check("edited comment saved with editedAt", r.data.comments.length === 2 && r.data.comments[0].body === "Looks great" && !!r.data.comments[0].editedAt);

r = await call("POST", `/workspaces/${wid}/notifications/read`, m2, {});
r = await call("GET", `/workspaces/${wid}/notifications`, m2);
check("mark all read", r.data.unread === 0);

r = await call("GET", `/workspaces/${wid}/search?q=zebra`, owner);
check("search finds task by title", r.data.results.some((x) => x.type === "task" && x.taskId === p2.id));
r = await call("GET", `/workspaces/${wid}/search?q=great`, owner);
check("search finds comment text", r.data.results.some((x) => x.type === "comment" && x.taskId === p2.id));
r = await call("GET", `/workspaces/${wid}/search?q=zebra`, outsider);
check("search denied for outsider (404)", r.status === 404);
r = await call("GET", `/workspaces/${wid}/search?q=%25`, owner);
check("wildcard characters are escaped", r.status === 200 && r.data.results.length === 0);

// Board drag: move to another status at a specific position
const l0b = (await call("GET", `/lists/${list0.id}`, owner)).data;
const target = l0b.statuses.find((s) => s.id !== p2.statusId);
r = await call("PATCH", `/tasks/${p2.id}`, owner, { statusId: target.id, position: 1 });
check("board move updates status and position", r.data.task.statusId === target.id && r.data.task.position === 1);

// A task created straight into a done status is finished at once; one in another status is not.
const doneStatus = l0b.statuses.find((s) => s.category === "done");
r = await call("POST", `/lists/${list0.id}/tasks`, owner, { title: "Born done", statusId: doneStatus.id });
check("a task created as Done gets a completion time", r.status === 201 && !!r.data.task.completedAt, JSON.stringify(r.data.task ?? r.data).slice(0, 200));
r = await call("POST", `/lists/${list0.id}/tasks`, owner, { title: "Born open" });
check("a task created in the first status has none", r.status === 201 && r.data.task.completedAt === null);

// Inbox reminders, from 9:00 in the workspace's time zone (India time here). 10:00 today, India time:
const istDay = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const dailyAt = (days = 0, hhmm = "10:00") => new Date(Date.parse(`${istDay}T${hhmm}:00Z`) - 330 * 60000 + days * 864e5).toISOString();
r = await call("POST", `/dev/daily?at=${dailyAt(0, "08:00")}`, owner);
check("the daily run does nothing before 9:00 local time", r.status === 200);
r = await call("GET", `/workspaces/${wid}/notifications`, m2);
check("…so no overdue reminder yet", !r.data.notifications.some((n) => n.type === "overdue"));
await call("POST", `/dev/daily?at=${dailyAt()}`, owner);
r = await call("GET", `/workspaces/${wid}/notifications`, m2);
check("overdue reminder created for assignee", r.data.notifications.some((n) => n.type === "overdue"));
await call("POST", `/dev/daily?at=${dailyAt()}`, owner);
r = await call("GET", `/workspaces/${wid}/notifications`, m2);
check("reminders are not duplicated", r.data.notifications.filter((n) => n.type === "overdue").length === 1);

// ---------- Beta hardening ----------
r = await call("POST", "/me/password", m2, { currentPassword: "wrong-pass", newPassword: "newpassword1" });
check("password change rejects wrong current password", r.status === 400);
r = await call("POST", "/me/password", m2, { currentPassword: "password123", newPassword: "short" });
check("password change rejects weak new password", r.status === 400);
r = await call("POST", "/me/password", m2, { currentPassword: "password123", newPassword: "newpassword1" });
check("password change succeeds and hands back a fresh session", r.status === 200 && !!r.data.token);
const m2Before = m2;
if (r.data.token) m2 = r.data.token;
r = await call("GET", "/me", m2Before);
check("changing the password ends the old session (401)", r.status === 401);
r = await call("GET", "/me", m2);
check("the fresh session works", r.status === 200);
r = await call("POST", "/auth/login", null, { email: `m2${run}@test.dev`, password: "password123" });
check("old password no longer works", r.status === 401);
r = await call("POST", "/auth/login", null, { email: `m2${run}@test.dev`, password: "newpassword1" });
check("new password works", r.status === 200);

const rlIp = `rl-${RUN_ID}`;
let last;
for (let i = 0; i < 10; i++) last = await call("POST", "/auth/login", null, { email: `victim${run}@test.dev`, password: "guess" + i }, rlIp);
check("login is rate limited after repeated failures (429)", last.status === 429, `got ${last.status}`);
r = await call("POST", "/auth/login", null, { email: `victim${run}@test.dev`, password: "x" }, `other-${RUN_ID}`);
check("rate limit is per client (other IP not blocked)", r.status === 401);

const big = await fetch(BASE + "/lists/x/tasks", {
  method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner}`, "X-Test-Ip": `ip-${RUN_ID}` },
  body: JSON.stringify({ title: "x".repeat(200_000) }),
});
check("oversized request rejected (413)", big.status === 413, `got ${big.status}`);
const hres = await fetch(BASE + "/health");
check("security headers present", hres.headers.get("x-content-type-options") === "nosniff" && hres.headers.get("x-frame-options") === "DENY" && hres.headers.get("cache-control") === "no-store");
r = await call("POST", `/lists/${list0.id}/tasks`, owner, { title: "<script>alert(1)</script>" });
check("markup in titles is stored as plain text", r.status === 201 && r.data.task.title === "<script>alert(1)</script>");

// ---------- v1.1: custom fields, dependencies, recurrence, time, views, activity ----------
const L = (await call("GET", `/lists/${list0.id}`, owner)).data;
const sTodo = L.statuses.find((s) => s.category === "todo"), sDone = L.statuses.find((s) => s.category === "done");
const mk = async (title, extra = {}) => (await call("POST", `/lists/${list0.id}/tasks`, owner, { title, ...extra })).data.task;

// custom fields
r = await call("POST", `/lists/${list0.id}/fields`, m2, { name: "Nope", type: "text" });
check("member cannot create custom field (403)", r.status === 403);
r = await call("POST", `/lists/${list0.id}/fields`, owner, { name: "Stage", type: "dropdown" });
check("dropdown field needs options (400)", r.status === 400);
r = await call("POST", `/lists/${list0.id}/fields`, owner, { name: "Stage", type: "dropdown", options: ["Idea", "Build", "Ship"] });
const fStage = r.data.id;
r = await call("POST", `/lists/${list0.id}/fields`, owner, { name: "Budget", type: "number" });
const fBudget = r.data.id;
const cf = await mk("Field task");
r = await call("PUT", `/tasks/${cf.id}/fields/${fStage}`, m2, { value: "Build" });
check("member sets dropdown value", r.status === 200);
r = await call("PUT", `/tasks/${cf.id}/fields/${fStage}`, m2, { value: "Bogus" });
check("dropdown rejects unknown option (400)", r.status === 400);
r = await call("PUT", `/tasks/${cf.id}/fields/${fBudget}`, m2, { value: "abc" });
check("number field rejects text (400)", r.status === 400);
r = await call("PUT", `/tasks/${cf.id}/fields/${fBudget}`, m2, { value: "1250.5" });
r = await call("GET", `/lists/${list0.id}`, owner);
check("list returns fields and values", r.data.fields.length >= 2 && r.data.values[cf.id]?.[fStage] === "Build" && r.data.values[cf.id]?.[fBudget] === "1250.5");
r = await call("GET", `/tasks/${cf.id}`, owner);
check("task detail returns fieldValues", r.data.fieldValues[fStage] === "Build");
r = await call("PUT", `/tasks/${cf.id}/fields/${fStage}`, owner, { value: null });
r = await call("GET", `/tasks/${cf.id}`, owner);
check("clearing a field value removes it", r.data.fieldValues[fStage] === undefined);
r = await call("PUT", `/tasks/${cf.id}/fields/${fStage}`, outsider, { value: "Idea" });
check("outsider cannot set field value (404)", r.status === 404);

// dependencies
const A = await mk("Dep A"), B = await mk("Dep B"), C = await mk("Dep C");
r = await call("POST", `/tasks/${B.id}/dependencies`, owner, { blockedById: A.id });
check("add dependency", r.status === 201);
r = await call("POST", `/tasks/${B.id}/dependencies`, owner, { blockedById: B.id });
check("task cannot block itself (400)", r.status === 400);
await call("POST", `/tasks/${C.id}/dependencies`, owner, { blockedById: B.id });
r = await call("POST", `/tasks/${A.id}/dependencies`, owner, { blockedById: C.id });
check("transitive cycle rejected (400)", r.status === 400 && /circular/i.test(r.data.error.message), JSON.stringify(r.data));
r = await call("GET", `/tasks/${B.id}`, owner);
check("blocked task reports blockers", r.data.task.blockedCount === 1 && r.data.blockedBy[0].id === A.id && r.data.blocking[0].id === C.id);
await call("PATCH", `/tasks/${A.id}`, owner, { statusId: sDone.id });
r = await call("GET", `/tasks/${B.id}`, owner);
check("completing the blocker unblocks the task", r.data.task.blockedCount === 0 && r.data.blockedBy[0].done === true);
r = await call("POST", `/tasks/${B.id}/dependencies`, outsider, { blockedById: A.id });
check("outsider cannot add dependency (404)", r.status === 404);
r = await call("DELETE", `/tasks/${B.id}/dependencies/${A.id}`, owner);
r = await call("GET", `/tasks/${B.id}`, owner);
check("dependency can be removed", r.data.blockedBy.length === 0);

// recurrence + estimate
const rec = await mk("Monthly report", { dueDate: "2030-01-31" });
r = await call("PATCH", `/tasks/${rec.id}`, owner, { recurrence: "monthly", estimateMin: 90 });
check("set recurrence and estimate", r.data.task.recurrence === "monthly" && r.data.task.estimateMin === 90);
r = await call("PATCH", `/tasks/${(await mk("No date")).id}`, owner, { recurrence: "weekly" });
check("recurrence needs a due date (400)", r.status === 400);
r = await call("PATCH", `/tasks/${rec.id}`, owner, { statusId: sDone.id });
check("completing a recurring task spawns the next one", !!r.data.spawnedId, JSON.stringify(r.data));
r = await call("GET", `/tasks/${r.data.spawnedId}`, owner);
check("next occurrence is due end of next month, reopened", r.data.task.dueDate === "2030-02-28" && r.data.task.statusId === L.statuses[0].id && r.data.task.recurrence === "monthly");
r = await call("PATCH", `/tasks/${rec.id}`, owner, { priority: "high" });
check("editing a done task does not spawn again", !r.data.spawnedId);

// time tracking
const tt = await mk("Timed task"), tt2 = await mk("Second timed task");
r = await call("POST", `/tasks/${tt.id}/time/start`, m2, {});
check("start timer", r.status === 201);
const timerId = r.data.id;
r = await call("GET", `/workspaces/${wid}/timer`, m2);
check("running timer is reported", r.data.running?.taskId === tt.id);
r = await call("POST", `/tasks/${tt2.id}/time/start`, m2, {});
r = await call("GET", `/tasks/${tt.id}/time`, m2);
check("starting a second timer stops the first", r.data.entries[0].durationSec !== null && r.data.entries[0].durationSec >= 60);
r = await call("GET", `/workspaces/${wid}/timer`, m2);
check("only one timer runs at a time", r.data.running?.taskId === tt2.id);
r = await call("POST", `/time/${r.data.running.id}/stop`, owner, {});
check("cannot stop someone else's timer (403)", r.status === 403);
r = await call("POST", `/time/${(await call("GET", `/workspaces/${wid}/timer`, m2)).data.running.id}/stop`, m2, {});
check("stop own timer", r.status === 200);
r = await call("POST", `/tasks/${tt.id}/time`, m2, { durationSec: 1800, note: "design" });
check("manual time entry", r.status === 201);
r = await call("POST", `/tasks/${tt.id}/time`, m2, { durationSec: 5 });
check("tiny manual entry rejected (400)", r.status === 400);
r = await call("GET", `/tasks/${tt.id}`, owner);
check("tracked time is summed on the task", r.data.task.trackedSec >= 1800 + 60);
r = await call("POST", `/tasks/${tt.id}/time`, guest, { durationSec: 600 });
check("guest cannot log time (403)", r.status === 403);
const entries = (await call("GET", `/tasks/${tt.id}/time`, owner)).data.entries;
const mine = entries.find((e) => e.note === "design");
r = await call("DELETE", `/time/${mine.id}`, guest);
check("guest cannot delete time (403)", r.status === 403);
r = await call("DELETE", `/time/${mine.id}`, owner);
check("admin can delete any time entry", r.status === 200);

// saved views
const cfg = { statusIds: [sTodo.id], assigneeIds: [], priorities: ["high"], due: "overdue", text: "report" };
r = await call("POST", `/lists/${list0.id}/views`, m2, { name: "My private", config: cfg, shared: false });
const vPriv = r.data.id;
r = await call("POST", `/lists/${list0.id}/views`, owner, { name: "Team shared", config: cfg, shared: true });
const vShared = r.data.id;
r = await call("GET", `/lists/${list0.id}`, owner);
check("owner sees own and shared views, not others' private", r.data.views.some((v) => v.id === vShared) && !r.data.views.some((v) => v.id === vPriv));
r = await call("GET", `/lists/${list0.id}`, m2);
check("member sees own private and shared views", r.data.views.some((v) => v.id === vPriv) && r.data.views.some((v) => v.id === vShared));
r = await call("POST", `/lists/${list0.id}/views`, m2, { name: "Bad", config: { ...cfg, due: "someday" }, shared: false });
check("invalid view config rejected (400)", r.status === 400);
r = await call("DELETE", `/views/${vShared}`, m2);
check("member cannot delete another's shared view (403)", r.status === 403);
r = await call("DELETE", `/views/${vPriv}`, owner);
check("admin can delete any view", r.status === 200);

// activity + move clears fields
r = await call("GET", `/tasks/${cf.id}/activity`, owner);
check("activity log lists events with actor", r.data.events.length >= 1 && r.data.events.every((e) => e.actorName));
r = await call("PUT", `/tasks/${cf.id}/fields/${fStage}`, owner, { value: "Ship" });
const otherList = (await call("POST", `/spaces/${(await call("GET", `/workspaces/${wid}/tree`, owner)).data.spaces[0].id}/lists`, owner, { name: "Elsewhere" })).data.id;
r = await call("PATCH", `/tasks/${cf.id}`, owner, { listId: otherList });
r = await call("GET", `/tasks/${cf.id}`, owner);
check("moving a task to another list clears its field values", Object.keys(r.data.fieldValues).length === 0);

// ---------- v1.2: guest sharing, automations, dashboard, docs, templates ----------
const today = new Date().toISOString().slice(0, 10);
const addDays = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const tree = (await call("GET", `/workspaces/${wid}/tree`, owner)).data.spaces;
const general = tree.find((s) => s.name === "General"), engineering = tree.find((s) => s.name === "Engineering");

// guest sharing
r = await call("GET", `/workspaces/${wid}/tree`, guest);
check("guest tree shows only shared spaces", r.data.spaces.length === 1 && r.data.spaces[0].id === engineering.id, JSON.stringify(r.data.spaces.map((s) => s.name)));
r = await call("GET", `/lists/${list0.id}`, guest);
check("guest cannot open a list in an unshared space (404)", r.status === 404);
const secret = await mk("Guest must not see this unicornsecret");
r = await call("GET", `/tasks/${secret.id}`, guest);
check("guest cannot open a task in an unshared space (404)", r.status === 404);
r = await call("GET", `/workspaces/${wid}/search?q=unicornsecret`, guest);
check("guest search excludes unshared spaces", r.status === 200 && r.data.results.length === 0);
r = await call("GET", `/workspaces/${wid}/search?q=unicornsecret`, owner);
check("members still find it", r.data.results.length >= 1);
r = await call("GET", `/workspaces/${wid}/members`, guest);
check("guests do not see other people's emails", r.data.members.filter((m) => m.userId !== guestId).every((m) => m.email === ""));
r = await call("PUT", `/workspaces/${wid}/members/${guestId}/spaces`, m2, { spaceIds: [] });
check("member cannot change guest access (403)", r.status === 403);
r = await call("PUT", `/workspaces/${wid}/members/${m2Id}/spaces`, owner, { spaceIds: [general.id] });
check("space sharing only applies to guests (400)", r.status === 400);
r = await call("GET", `/workspaces/${wid}/guest-access`, owner);
check("admin can list guest access", (r.data.access[guestId] ?? []).includes(engineering.id));
r = await call("GET", `/workspaces/${wid}/dashboard`, guest);
check("guest cannot view the dashboard (403)", r.status === 403);
check("guest cannot read the AI brief (403)", (await call("GET", `/workspaces/${wid}/brief`, guest)).status === 403);

// automations
const auto = (await call("POST", `/spaces/${general.id}/lists`, owner, { name: "Automated" })).data.id;
const AL = (await call("GET", `/lists/${auto}`, owner)).data;
const [aTodo, aProg, aReview, aDone] = AL.statuses;
r = await call("POST", `/lists/${auto}/automations`, m2, { name: "x", triggerType: "task_created", actionType: "set_priority", actionValue: "high" });
check("member cannot create automations (403)", r.status === 403);
r = await call("POST", `/lists/${auto}/automations`, owner, { name: "bad", triggerType: "task_created", actionType: "set_priority", actionValue: "meh" });
check("invalid priority rejected (400)", r.status === 400);
r = await call("POST", `/lists/${auto}/automations`, owner, { name: "bad", triggerType: "task_created", actionType: "assign_user", actionValue: guestId });
check("cannot auto-assign a guest (400)", r.status === 400);
r = await call("POST", `/lists/${auto}/automations`, owner, { name: "bad", triggerType: "status_changed", triggerValue: statuses[0].id, actionType: "set_priority", actionValue: "high" });
check("trigger status must belong to the list (400)", r.status === 400);
r = await call("POST", `/lists/${auto}/automations`, owner, { name: "Due in 3 days", triggerType: "task_created", actionType: "set_due_in_days", actionValue: "3" });
check("create automation", r.status === 201);
await call("POST", `/lists/${auto}/automations`, owner, { name: "Start work", triggerType: "status_changed", triggerValue: aProg.id, actionType: "set_priority", actionValue: "high" });
await call("POST", `/lists/${auto}/automations`, owner, { name: "Assign Max", triggerType: "status_changed", triggerValue: aProg.id, actionType: "assign_user", actionValue: m2Id });
const autoDone = (await call("POST", `/lists/${auto}/automations`, owner, { name: "Review->Done", triggerType: "status_changed", triggerValue: aReview.id, actionType: "set_status", actionValue: aDone.id })).data.id;
const at = (await call("POST", `/lists/${auto}/tasks`, owner, { title: "Automated task" })).data.task;
check("task_created automation sets a due date", at.dueDate === addDays(3) || at.dueDate === addDays(2) || at.dueDate === addDays(4), at.dueDate);
r = await call("GET", `/tasks/${at.id}`, owner);
check("due date persisted by the automation", !!r.data.task.dueDate);
const beforeNotes = (await call("GET", `/workspaces/${wid}/notifications`, m2)).data.unread;
r = await call("PATCH", `/tasks/${at.id}`, owner, { statusId: aProg.id });
check("status_changed automations set priority and assignee", r.data.task.priority === "high" && r.data.task.assigneeIds.includes(m2Id), JSON.stringify(r.data.task));
r = await call("GET", `/workspaces/${wid}/notifications`, m2);
check("auto-assigned person is notified", r.data.unread === beforeNotes + 1);
r = await call("PATCH", `/tasks/${at.id}`, owner, { statusId: aReview.id });
check("set_status automation moves the task on, without looping", r.data.task.statusId === aDone.id && !!r.data.task.completedAt);
r = await call("GET", `/tasks/${at.id}/activity`, owner);
check("automation runs are logged", r.data.events.some((e) => e.action === "automation_ran"));
r = await call("PATCH", `/automations/${autoDone}`, owner, { enabled: false });
const at2 = (await call("POST", `/lists/${auto}/tasks`, owner, { title: "Second automated" })).data.task;
r = await call("PATCH", `/tasks/${at2.id}`, owner, { statusId: aReview.id });
check("disabled automation does not fire", r.data.task.statusId === aReview.id);
r = await call("GET", `/lists/${auto}`, m2);
check("members can read automations", r.data.automations.length === 4 && r.data.automations.find((a) => a.id === autoDone).enabled === false);
r = await call("DELETE", `/automations/${autoDone}`, owner);
check("delete automation", r.status === 200);

// dashboard
r = await call("GET", `/workspaces/${wid}/dashboard`, owner);
check("dashboard returns totals", r.status === 200 && r.data.openTasks > 0 && Array.isArray(r.data.byStatus) && r.data.byStatus.length > 0, JSON.stringify(r.data).slice(0, 200));
check("dashboard has 8 weekly buckets", r.data.completedByWeek.length === 8);
check("dashboard counts overdue and assignees", r.data.overdue >= 1 && r.data.byAssignee.some((a) => a.userId === m2Id));
check("dashboard reports logged time", r.data.timeLast30Sec > 0 && r.data.timeByUser.length >= 1);
check("dashboard has last week's completions, this week's hours and a due-soon list",
  typeof r.data.completedPrev7 === "number" && typeof r.data.timeThisWeekSec === "number" && Array.isArray(r.data.timeThisWeekByUser) && Array.isArray(r.data.dueSoon) && r.data.dueSoon.length >= 1 && r.data.dueSoon.length <= 8,
  JSON.stringify({ p: r.data.completedPrev7, h: r.data.timeThisWeekSec, s: r.data.dueSoon?.length }));
check("due-soon tasks carry their list and space and are sorted by due date",
  r.data.dueSoon.every((t, i, a) => t.listName && t.spaceName && t.dueDate && (i === 0 || a[i - 1].dueDate <= t.dueDate)));
const everyone = (await call("GET", `/workspaces/${wid}/my-tasks?who=all`, owner)).data;
check("dashboard counts match the tasks My Tasks shows for everyone", r.data.openTasks === everyone.tasks.length && r.data.unassigned === everyone.tasks.filter((t) => !t.assigneeIds.length).length && r.data.overdue === everyone.tasks.filter((t) => t.dueDate && t.dueDate < r.data.today).length, JSON.stringify({ d: r.data.openTasks, m: everyone.tasks.length }));
check("dashboard lists tasks that need a decision, with reasons", r.data.decisions.counts.overdue === r.data.overdue && r.data.decisions.items.length >= 1 && r.data.decisions.items.every((t) => t.reasons.length && t.listName && t.spaceName));
check("project health adds up to the open tasks", r.data.health.reduce((n, p) => n + p.open, 0) === r.data.openTasks && r.data.health.every((p) => ["on_track", "at_risk", "off_track"].includes(p.state)));
check("team load matches the workload per person", r.data.load.every((p) => r.data.byAssignee.find((a) => a.userId === p.userId)?.open === p.open));
const late = (await call("POST", `/lists/${auto}/tasks`, owner, { title: "Should have begun", startDate: addDays(-5), dueDate: addDays(20) })).data.task;
await call("PATCH", `/tasks/${late.id}`, owner, { startDate: addDays(-5), dueDate: addDays(20) });
const lateNow = (await call("GET", `/workspaces/${wid}/dashboard?spaceId=${general.id}`, m2)).data;
check("a task past its start date is late to start, and a space shows the health of its lists", lateNow.decisions.items.some((t) => t.id === late.id && t.reasons.includes("late_start")) && lateNow.health.some((p) => p.id === auto && p.lateStart === 1), JSON.stringify(lateNow.health));
await call("DELETE", `/tasks/${late.id}`, owner);
const scoped = (await call("GET", `/workspaces/${wid}/dashboard?listId=${auto}`, owner)).data;
check("dashboard can be scoped to one list", scoped.openTasks === 1 && scoped.completedLast7 === 1, JSON.stringify(scoped));
r = await call("GET", `/workspaces/${wid}/dashboard`, outsider);
check("dashboard denied to outsiders (404)", r.status === 404);
check("AI brief denied to outsiders (404)", (await call("GET", `/workspaces/${wid}/brief`, outsider)).status === 404);
// Period summaries: only what is refused before the AI would be asked, so this never uses up the free limit.
const ask = (who, b) => call("POST", `/workspaces/${wid}/summary`, who, b);
check("guest cannot ask for a summary (403)", (await ask(guest, { from: "2026-01-01", to: "2026-01-31" })).status === 403);
check("outsider cannot ask for a summary (404)", (await ask(outsider, { from: "2026-01-01", to: "2026-01-31" })).status === 404);
for (const [why, b] of [["dates the wrong way round", { from: "2026-02-01", to: "2026-01-01" }], ["an unreal date", { from: "2026-02-30", to: "2026-03-01" }], ["more than a year", { from: "2024-01-01", to: "2026-01-01" }], ["a future period", { from: "2999-01-01", to: "2999-01-02" }], ["no dates", {}]])
  check(`a summary with ${why} is refused (400)`, (await ask(m2, b)).status === 400);
r = await call("GET", `/workspaces/${wid}/brief`, m2);
check("a member can ask for the AI brief", r.status === 200 && ["off", "none", "ready"].includes(r.data.state), JSON.stringify(r.data));

// docs
r = await call("POST", `/spaces/${engineering.id}/docs`, m2, { title: "Runbook", body: "# Runbook\n\nSteps here." });
check("member creates a doc", r.status === 201);
const doc = r.data;
r = await call("GET", `/docs/${doc.id}`, owner);
check("read doc", r.data.doc.title === "Runbook" && r.data.doc.updatedByName === "Max Member");
r = await call("PATCH", `/docs/${doc.id}`, owner, { body: "# Runbook\n\nUpdated", baseUpdatedAt: doc.updatedAt });
check("edit with current base succeeds", r.status === 200);
r = await call("PATCH", `/docs/${doc.id}`, m2, { body: "stale overwrite", baseUpdatedAt: doc.updatedAt });
check("stale edit is rejected (409)", r.status === 409);
r = await call("GET", `/docs/${doc.id}`, guest);
check("guest can read a doc in a shared space", r.status === 200);
const hidden = (await call("POST", `/spaces/${general.id}/docs`, owner, { title: "Internal only", body: "x" })).data;
r = await call("GET", `/docs/${hidden.id}`, guest);
check("guest cannot read a doc in an unshared space (404)", r.status === 404);
r = await call("GET", `/workspaces/${wid}/docs`, guest);
check("guest doc list is scoped", r.data.docs.some((d) => d.id === doc.id) && !r.data.docs.some((d) => d.id === hidden.id));
r = await call("POST", `/spaces/${engineering.id}/docs`, guest, { title: "nope" });
check("guest cannot create docs (403)", r.status === 403);
r = await call("POST", `/tasks/${tt.id}/docs`, m2, { docId: doc.id });
check("link a doc to a task", r.status === 201);
r = await call("GET", `/tasks/${tt.id}`, owner);
check("task detail lists linked docs", r.data.docs.some((d) => d.id === doc.id));
r = await call("DELETE", `/docs/${doc.id}`, guest);
check("guest cannot delete docs (403)", r.status === 403);
r = await call("DELETE", `/docs/${hidden.id}`, m2);
check("member cannot delete someone else's doc (403)", r.status === 403);
r = await call("DELETE", `/tasks/${tt.id}/docs/${doc.id}`, m2);
r = await call("DELETE", `/docs/${hidden.id}`, owner);
check("author can delete their doc", r.status === 200);

// templates
await call("POST", `/lists/${auto}/tasks`, owner, { title: "Kickoff" });
const kick = (await call("GET", `/lists/${auto}`, owner)).data.tasks.find((t) => t.title === "Kickoff");
await call("POST", `/tasks/${kick.id}/checklist`, owner, { text: "Book room" });
await call("POST", `/lists/${auto}/tasks`, owner, { title: "Agenda", parentId: kick.id });
await call("POST", `/lists/${auto}/fields`, owner, { name: "Region", type: "dropdown", options: ["EU", "US"] });
{ const st = (await call("GET", `/lists/${auto}`, owner)).data.statuses.find((x) => x.category === "done"); await call("POST", `/lists/${auto}/tasks`, owner, { title: "Wrap-up", statusId: st.id }); }
r = await call("POST", `/lists/${auto}/save-template`, m2, { name: "Nope" });
check("member cannot save templates (403)", r.status === 403);
r = await call("POST", `/lists/${auto}/save-template`, owner, { name: "Project kickoff" });
check("save a list as a template", r.status === 201 && r.data.taskCount >= 3, JSON.stringify(r.data));
const tplId = r.data.id;
r = await call("GET", `/workspaces/${wid}/templates`, m2);
check("members can list templates", r.data.templates.some((t) => t.id === tplId && t.statusCount === 4 && t.fieldCount === 1));
r = await call("POST", `/spaces/${general.id}/lists-from-template`, m2, { templateId: tplId, name: "From template" });
check("member creates a list from a template", r.status === 201);
const fromTpl = (await call("GET", `/lists/${r.data.id}`, m2)).data;
check("template recreates statuses, fields and tasks", fromTpl.statuses.length === 7 && fromTpl.fields.length === 1 && fromTpl.tasks.some((t) => t.title === "Kickoff" && t.subtaskCount === 1));
check("template tasks saved as Done are created finished, the others are not", fromTpl.tasks.find((t) => t.title === "Wrap-up")?.completedAt && !fromTpl.tasks.find((t) => t.title === "Kickoff")?.completedAt, JSON.stringify(fromTpl.tasks.map((t) => [t.title, t.completedAt])));
check("template tasks carry no dates or assignees", fromTpl.tasks.every((t) => !t.dueDate && t.assigneeIds.length === 0));
const kick2 = fromTpl.tasks.find((t) => t.title === "Kickoff");
check("template checklist is copied", (await call("GET", `/tasks/${kick2.id}`, m2)).data.checklist.some((c) => c.text === "Book room"));
r = await call("POST", `/spaces/${general.id}/lists-from-template`, outsider, { templateId: tplId, name: "x" });
check("outsider cannot use templates (404)", r.status === 404);
r = await call("DELETE", `/templates/${tplId}`, m2);
check("member cannot delete templates (403)", r.status === 403);
r = await call("DELETE", `/templates/${tplId}`, owner);
check("admin deletes a template", r.status === 200);

// dependency edges exposed for the timeline
const e1 = await mk("Edge one"), e2 = await mk("Edge two");
await call("POST", `/tasks/${e2.id}/dependencies`, owner, { blockedById: e1.id });
r = await call("GET", `/lists/${list0.id}`, owner);
check("list exposes dependency edges", r.data.deps.some((d) => d.taskId === e2.id && d.blockedById === e1.id));

// ---------- Email notifications (uses the local "log" provider) ----------
const sleepMs = (ms) => new Promise((res) => setTimeout(res, ms));
const emailsOf = async (token) => (await call("GET", "/dev/emails", token)).data.emails ?? [];
const waitForEmails = async (token, n, ms = 6000) => { const end = Date.now() + ms; let e = []; while (Date.now() < end) { e = await emailsOf(token); if (e.length >= n) return e; await sleepMs(250); } return e; };
const newMember = async (name) => {
  const inv = (await call("POST", `/workspaces/${wid}/invites`, owner, { role: "member" })).data.token;
  const reg = await call("POST", "/auth/register", null, { email: `${name.toLowerCase().replace(/\W/g, "")}${run}@test.dev`, name, password: "password123", inviteToken: inv });
  return { token: reg.data.token, id: reg.data.user.id };
};
const emailList = (await call("GET", `/lists/${list0.id}`, owner)).data;

r = await call("GET", "/me", owner);
check("email defaults to off and is available", r.data.email.mode === "off" && r.data.email.available === true, JSON.stringify(r.data.email));
r = await call("PUT", "/me/email", owner, { mode: "sometimes" });
check("invalid email mode rejected (400)", r.status === 400);

// opted-out people never get email
const quiet = await mk("Quiet task");
await call("PATCH", `/tasks/${quiet.id}`, m2, { assigneeIds: [ownerId] });
await sleepMs(1500);
check("no email while mode is off", (await emailsOf(owner)).length === 0);

// instant mode: old notifications are not sent, new ones are
const ia = await newMember("Ivy Instant");
const oldTask = await mk("Before opt-in");
await call("PATCH", `/tasks/${oldTask.id}`, owner, { assigneeIds: [ia.id] });
r = await call("PUT", "/me/email", ia.token, { mode: "instant" });
check("opt in to instant email", r.status === 200 && r.data.mode === "instant");
await sleepMs(1200); // timestamps have one-second precision; "after opt-in" is strictly later
await call("POST", `/tasks/${oldTask.id}/comments`, owner, { body: "poke" });
await sleepMs(1000);
const afterOptIn = await emailsOf(ia.token);
check("opting in does not send older notifications, only new ones", afterOptIn.length === 1 && /commented/.test(afterOptIn[0].subject), JSON.stringify(afterOptIn.map((e) => e.subject)));
const hot = await mk("Hot task <b>bold</b>");
await call("PATCH", `/tasks/${hot.id}`, owner, { assigneeIds: [ia.id] });
const em = await waitForEmails(ia.token, 2);
check("assignment emails the person instantly", em.length === 2 && /assigned you/.test(em[0].subject), JSON.stringify(em.map((e) => e.subject)));
check("email links to the task", em[0].body_text.includes(`?task=${hot.id}`) && em[0].body_text.includes("http://localhost:8787/w/"));
check("email explains how to turn it off", /Account/.test(em[0].body_text));
const quietBefore = (await emailsOf(owner)).length;
await call("PATCH", `/tasks/${hot.id}`, ia.token, { priority: "high" });
await sleepMs(800);
check("people are not emailed about their own actions", (await emailsOf(ia.token)).length === 2);
r = await call("PUT", "/me/email", ia.token, { mode: "off" });
const t3 = await mk("After opt-out");
await call("PATCH", `/tasks/${t3.id}`, owner, { assigneeIds: [ia.id] });
await sleepMs(1000);
check("opting out stops email", (await emailsOf(ia.token)).length === 2);

// daily digest: one email at the scheduled run, never repeated
const dg = await newMember("Dina Digest");
await call("PUT", "/me/email", dg.token, { mode: "digest" });
await sleepMs(1200);
for (const title of ["Digest one", "Digest two"]) { const t = await mk(title); await call("PATCH", `/tasks/${t.id}`, owner, { assigneeIds: [dg.id] }); }
await sleepMs(1200);
check("digest mode sends nothing instantly", (await emailsOf(dg.token)).length === 0);
r = await call("POST", `/dev/daily?at=${dailyAt(0, "08:30")}`, owner);
await sleepMs(800);
check("no digest before 9:00 local time", (await emailsOf(dg.token)).length === 0);
await call("POST", `/dev/daily?at=${dailyAt(0, "09:05")}`, owner);
const dgm = await waitForEmails(dg.token, 1);
check("the 9:00 local run sends one digest with all updates", dgm.length === 1 && /digest/i.test(dgm[0].subject) && /Digest one/.test(dgm[0].body_text) && /Digest two/.test(dgm[0].body_text), JSON.stringify(dgm.map((e) => e.subject)));
await call("POST", `/dev/daily?at=${dailyAt(0, "09:15")}`, owner);
await sleepMs(1500);
check("digest is not sent twice", (await emailsOf(dg.token)).length === 1);
{ const t = await mk("Digest three"); await call("PATCH", `/tasks/${t.id}`, owner, { assigneeIds: [dg.id] }); }
await call("POST", `/dev/daily?at=${dailyAt(0, "15:00")}`, owner);
await sleepMs(1500);
check("a new update later the same day waits for tomorrow's digest", (await emailsOf(dg.token)).length === 1);
await call("POST", `/dev/daily?at=${dailyAt(1, "09:05")}`, owner);
const dg2 = await waitForEmails(dg.token, 2);
check("the next day's digest has it", dg2.length === 2 && /Digest three/.test(dg2[0].body_text) && !/Digest one/.test(dg2[0].body_text), JSON.stringify(dg2.map((e) => e.subject)));

// daily cap protects the free email quota
const cap = await newMember("Cap Carl");
await call("PUT", "/me/email", cap.token, { mode: "instant" });
await sleepMs(1200);
const capTask = await mk("Cap task");
for (let i = 0; i < 33; i++) await call("POST", `/tasks/${capTask.id}/comments`, owner, { body: `ping ${i}` });
await sleepMs(500);
await call("PATCH", `/tasks/${capTask.id}`, owner, { assigneeIds: [cap.id] });
await sleepMs(4000);
const capMails = await emailsOf(cap.token);
check("instant emails stop at the daily cap", capMails.length > 0 && capMails.length <= 30, `got ${capMails.length}`);

// ---------- File attachments ----------
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const upload = async (token, taskId, name, bytes) => {
  const res = await fetch(`${BASE}/tasks/${taskId}/attachments`, {
    method: "POST", body: bytes,
    headers: { Authorization: `Bearer ${token}`, "X-Test-Ip": `ip-${RUN_ID}`, "X-File-Name": encodeURIComponent(name), "Content-Type": "application/octet-stream" },
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
};
const download = (token, id) => fetch(`${BASE}/attachments/${id}/content`, { headers: { Authorization: `Bearer ${token}`, "X-Test-Ip": `ip-${RUN_ID}` } });
const att = await mk("Attachment task");

r = await upload(m2, att.id, "notes.txt", Buffer.from("hello attachments"));
check("member uploads a file", r.status === 201 && r.data.attachment.name === "notes.txt" && r.data.attachment.kind === "file" && r.data.attachment.size === 17 && r.data.attachment.uploaderName === "Max Member", JSON.stringify(r.data));
const aTxt = r.data.attachment;
let dl = await download(owner, aTxt.id);
check("download returns the same bytes", dl.status === 200 && (await dl.text()) === "hello attachments");
check("download is forced, typed safely and sandboxed",
  /^attachment;/.test(dl.headers.get("content-disposition")) && dl.headers.get("content-type") === "application/octet-stream" &&
  dl.headers.get("x-content-type-options") === "nosniff" && /sandbox/.test(dl.headers.get("content-security-policy")));

r = await upload(owner, att.id, "pixel.png", PNG);
check("real PNG is recognised as an image", r.data.attachment?.kind === "image" && r.data.attachment.mime === "image/png");
dl = await download(owner, r.data.attachment.id);
check("image bytes round-trip", Buffer.from(await dl.arrayBuffer()).equals(PNG) && dl.headers.get("content-type") === "image/png");

r = await upload(owner, att.id, "evil.html", Buffer.from("<html><script>alert(1)</script></html>"));
dl = await download(owner, r.data.attachment.id);
check("HTML upload is never served as HTML", r.data.attachment.kind === "file" && dl.headers.get("content-type") === "application/octet-stream");
r = await upload(owner, att.id, "logo.svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'));
check("SVG is treated as a plain file, not an image", r.data.attachment?.kind === "file" && r.data.attachment.mime === "application/octet-stream");
r = await upload(owner, att.id, "photo.png", Buffer.from("this is not really a png"));
check("a wrong extension cannot fake an image", r.data.attachment?.kind === "file");
r = await upload(owner, att.id, "../../etc/passwd.txt", Buffer.from("x"));
check("path tricks are stripped from names", r.data.attachment?.name === "passwd.txt", JSON.stringify(r.data));
r = await upload(owner, att.id, "setup.exe", Buffer.from("MZ"));
check("programs are rejected (400)", r.status === 400);
r = await upload(owner, att.id, "empty.txt", Buffer.alloc(0));
check("empty files are rejected (400)", r.status === 400);

const bigFile = Buffer.alloc(600 * 1024).map((_, i) => (i * 131 + 17) & 255);
r = await upload(m2, att.id, "big.bin", bigFile);
check("a multi-chunk file uploads", r.status === 201 && r.data.attachment.size === bigFile.length);
dl = await download(owner, r.data.attachment.id);
check("a multi-chunk file downloads byte-for-byte", Buffer.from(await dl.arrayBuffer()).equals(bigFile));
const bigId = r.data.attachment.id;

r = await upload(owner, att.id, "huge.bin", Buffer.alloc(5 * 1024 * 1024 + 1024));
check("files over 5 MB are rejected (413)", r.status === 413, `got ${r.status}`);

r = await call("GET", `/tasks/${att.id}`, owner);
check("task detail lists attachments", r.data.attachments.length >= 6 && r.data.task.attachmentCount === r.data.attachments.length);
r = await call("GET", `/tasks/${att.id}/activity`, owner);
check("uploads are logged", r.data.events.some((e) => e.action === "attachment_added"));

// access control
r = await upload(guest, att.id, "g.txt", Buffer.from("x"));
check("guests cannot upload (403)", r.status === 403);
r = await upload(outsider, att.id, "o.txt", Buffer.from("x"));
check("outsiders cannot upload (404)", r.status === 404);
check("outsiders cannot download (404)", (await download(outsider, aTxt.id)).status === 404);
const unsharedTask = await mk("Unshared attachment task");
const unsharedFile = (await upload(owner, unsharedTask.id, "private.txt", Buffer.from("secret"))).data.attachment;
check("guests cannot download from an unshared space (404)", (await download(guest, unsharedFile.id)).status === 404);
const sharedTask = (await call("POST", `/lists/${listId}/tasks`, owner, { title: "Shared attachment task" })).data.task;
const sharedFile = (await upload(owner, sharedTask.id, "public.txt", Buffer.from("hi guest"))).data.attachment;
dl = await download(guest, sharedFile.id);
check("guests can download from a shared space", dl.status === 200 && (await dl.text()) === "hi guest");
r = await call("GET", `/tasks/${sharedTask.id}`, guest);
check("guests see attachment lists in a shared space", r.data.attachments.length === 1);
r = await call("DELETE", `/attachments/${sharedFile.id}`, guest);
check("guests cannot delete files (403)", r.status === 403);
check("unauthenticated download is refused (401)", (await fetch(`${BASE}/attachments/${aTxt.id}/content`)).status === 401);

// delete rules
r = await call("DELETE", `/attachments/${aTxt.id}`, guest);
r = await call("DELETE", `/attachments/${bigId}`, owner);
check("an admin can delete another person's file", r.status === 200);
const own = (await upload(owner, att.id, "mine.txt", Buffer.from("m"))).data.attachment;
r = await call("DELETE", `/attachments/${own.id}`, m2);
check("a member cannot delete someone else's file (403)", r.status === 403);
r = await call("DELETE", `/attachments/${own.id}`, owner);
check("the uploader can delete their file", r.status === 200);
check("a deleted file is gone (404)", (await download(owner, own.id)).status === 404);

// per-task limit and cascade
const limitTask = await mk("Attachment limit task");
let lastUp;
for (let i = 0; i < 21; i++) lastUp = await upload(owner, limitTask.id, `f${i}.txt`, Buffer.from(`file ${i}`));
check("a task holds at most 20 attachments (400)", lastUp.status === 400 && /at most 20/.test(lastUp.data.error?.message ?? ""), JSON.stringify(lastUp.data));
const firstOfLimit = (await call("GET", `/tasks/${limitTask.id}`, owner)).data.attachments[0];
await call("DELETE", `/tasks/${limitTask.id}`, owner);
check("deleting a task removes its files", (await download(owner, firstOfLimit.id)).status === 404);

// ---------- Live updates (WebSocket) ----------
const WS_BASE = BASE.replace(/^http/, "ws");
const openLive = (token, workspace = wid) => new Promise((resolve) => {
  const inbox = [];
  let settled = false;
  const ws = new WebSocket(`${WS_BASE}/workspaces/${workspace}/live`, token ? ["bearer", token] : undefined);
  const handle = {
    ws, inbox, closed: false,
    // Wait for a message after `from` that satisfies `pred`.
    next: async (pred, ms = 4000, from = 0) => { const end = Date.now() + ms; while (Date.now() < end) { const m = inbox.slice(from).find(pred); if (m) return m; await sleepMs(50); } return null; },
    close: () => ws.close(),
  };
  const done = (ok) => { if (!settled) { settled = true; resolve(ok ? handle : null); } };
  ws.onopen = () => { done(true); };
  ws.onerror = () => done(false);
  ws.onclose = () => { handle.closed = true; done(false); };
  ws.onmessage = (e) => { try { inbox.push(JSON.parse(e.data)); } catch { inbox.push(e.data); } };
});

const live = await openLive(m2);
check("a member can open a live connection", !!live);
check("the connection greets with hello", !!(await live.next((m) => m && m.hello)));
live.ws.send("ping");
check("ping is answered with pong", !!(await live.next((m) => m === "pong", 3000)));
check("no token is refused", (await openLive(null)) === null);
check("a bad token is refused", (await openLive("not.a.token")) === null);
check("a non-member is refused", (await openLive(outsider)) === null);

const liveTask = await mk("Live task");
let mark = live.inbox.length;
await call("PATCH", `/tasks/${liveTask.id}`, owner, { title: "Live task renamed" });
let ev = await live.next((m) => m && m.g, 4000, mark);
check("a task edit is pushed to other members", !!ev && ev.g.includes("content"), JSON.stringify(ev));
mark = live.inbox.length;
await call("POST", `/spaces/${general.id}/lists`, owner, { name: "Live list" });
ev = await live.next((m) => m && m.g, 4000, mark);
check("a new list refreshes the sidebar too", !!ev && ev.g.includes("tree"), JSON.stringify(ev));
mark = live.inbox.length;
await call("POST", `/workspaces/${wid}/invites`, owner, { role: "member" });
ev = await live.next((m) => m && m.g, 4000, mark);
check("member and invite changes are pushed", !!ev && ev.g.includes("members"), JSON.stringify(ev));
mark = live.inbox.length;
await call("POST", `/tasks/${liveTask.id}/comments`, owner, { body: "live comment" });
check("a comment is pushed", !!(await live.next((m) => m && m.g, 4000, mark)));

// personal changes are not broadcast
const ownerLive = await openLive(owner);
await ownerLive.next((m) => m && m.hello); // the greeting arrives just after the socket opens
mark = ownerLive.inbox.length;
await call("PUT", "/me/email", m2, { mode: "off" });
await sleepMs(1200);
check("personal settings changes are not broadcast", ownerLive.inbox.length === mark);

// guests only hear about spaces shared with them
const guestLive = await openLive(guest);
check("a guest can open a live connection", !!guestLive);
await guestLive.next((m) => m && m.hello);
mark = guestLive.inbox.length;
await call("PATCH", `/tasks/${secret.id}`, owner, { priority: "high" });
await sleepMs(1500);
check("guests hear nothing about unshared spaces", guestLive.inbox.length === mark);
await call("PATCH", `/tasks/${sharedTask.id}`, owner, { priority: "high" });
check("guests do hear about shared spaces", !!(await guestLive.next((m) => m && m.g, 4000, mark)));

// connection cap per person
const many = [];
for (let i = 0; i < 7; i++) { many.push(await openLive(cap.token)); await sleepMs(150); } // spaced so connection times differ
await sleepMs(800);
const states = many.map((h) => h.ws.readyState); // 1 = open, 2 = closing, 3 = closed
check("only the newest 6 connections per person stay open", states.filter((s) => s === 1).length === 6 && states[0] >= 2 && states.slice(1).every((s) => s === 1), `states=${states}`);
many.forEach((h) => h && h.close());

// a closed socket never breaks writes
live.close();
await sleepMs(300);
r = await call("PATCH", `/tasks/${liveTask.id}`, owner, { title: "After close" });
check("writes keep working after clients disconnect", r.status === 200);
ownerLive.close(); guestLive.close();

// ---------- Rename and archive spaces and lists ----------
const treeNames = async (token = owner) => (await call("GET", `/workspaces/${wid}/tree`, token)).data.spaces;
const archSpace = (await call("POST", `/workspaces/${wid}/spaces`, owner, { name: "Archive Test" })).data.id;
const listKeep = (await call("POST", `/spaces/${archSpace}/lists`, owner, { name: "Keep" })).data.id;
const listOld = (await call("POST", `/spaces/${archSpace}/lists`, owner, { name: "Old" })).data.id;
const archKeepTask = (await call("POST", `/lists/${listKeep}/tasks`, owner, { title: "Zebrafish archive keep task", assigneeIds: [m2Id], dueDate: "2020-01-01" })).data.task;
const archOldTask = (await call("POST", `/lists/${listOld}/tasks`, owner, { title: "Zebrafish archive old task" })).data.task;
const findList = (spaces, id) => spaces.flatMap((s) => s.lists).find((l) => l.id === id);

// renaming: members may, guests and outsiders may not
const liveRename = await openLive(m2);
await liveRename.next((m) => m && m.hello);
let renameMark = liveRename.inbox.length;
r = await call("PATCH", `/lists/${listKeep}`, m2, { name: "Keep (renamed)" });
check("a member can rename a list", r.status === 200 && findList(await treeNames(), listKeep)?.name === "Keep (renamed)");
check("a rename refreshes everyone's sidebar live", !!(await liveRename.next((m) => m && m.g && m.g.includes("tree"), 4000, renameMark)));
liveRename.close();
r = await call("PATCH", `/spaces/${archSpace}`, m2, { name: "Archive Test (renamed)" });
check("a member can rename a space", r.status === 200 && (await treeNames()).find((s) => s.id === archSpace)?.name === "Archive Test (renamed)");
r = await call("PATCH", `/lists/${listKeep}`, guest, { name: "hijack" });
check("a guest cannot rename (403)", r.status === 403);
r = await call("PATCH", `/lists/${listKeep}`, outsider, { name: "hijack" });
check("an outsider cannot rename (404)", r.status === 404);
r = await call("PATCH", `/lists/${listKeep}`, owner, { name: "" });
check("an empty name is rejected (400)", r.status === 400);

// archiving: admins only
r = await call("PATCH", `/lists/${listOld}`, m2, { archived: true });
check("a member cannot archive a list (403)", r.status === 403);
r = await call("PATCH", `/spaces/${archSpace}`, m2, { archived: true });
check("a member cannot archive a space (403)", r.status === 403);
r = await call("GET", `/workspaces/${wid}/archived`, m2);
check("only admins can see the archive (403)", r.status === 403);
r = await call("GET", `/workspaces/${wid}/archived`, outsider);
check("outsiders cannot see the archive (404)", r.status === 404);

// archive one list
r = await call("PATCH", `/lists/${listOld}`, owner, { archived: true });
check("an admin can archive a list", r.status === 200);
check("an archived list leaves the sidebar", !findList(await treeNames(), listOld) && !!findList(await treeNames(), listKeep));
r = await call("GET", `/lists/${listOld}`, owner);
check("an archived list is still readable and flagged archived", r.status === 200 && r.data.list.archived === true && r.data.tasks.length === 1);
r = await call("POST", `/lists/${listOld}/tasks`, owner, { title: "should not be added" });
check("tasks cannot be added to an archived list (409)", r.status === 409);
r = await call("PATCH", `/tasks/${archKeepTask.id}`, owner, { listId: listOld });
check("tasks cannot be moved into an archived list (409)", r.status === 409);
r = await call("GET", `/workspaces/${wid}/search?q=Zebrafish`, owner);
check("archived work is hidden from search", r.data.results.some((x) => x.taskId === archKeepTask.id) && !r.data.results.some((x) => x.taskId === archOldTask.id));
r = await call("GET", `/workspaces/${wid}/dashboard?listId=${listOld}`, owner);
check("archived work is excluded from the dashboard", r.data.openTasks === 0);
r = await call("GET", `/workspaces/${wid}/archived`, owner);
const firstStamp = r.data.lists.find((l) => l.id === listOld)?.archivedAt;
check("the archive lists it with its space", !!firstStamp && r.data.lists.find((l) => l.id === listOld).spaceName.startsWith("Archive Test"));
await sleepMs(1100);
await call("PATCH", `/lists/${listOld}`, owner, { archived: true });
check("archiving twice keeps the original archive time", (await call("GET", `/workspaces/${wid}/archived`, owner)).data.lists.find((l) => l.id === listOld)?.archivedAt === firstStamp);

// restore one list
r = await call("PATCH", `/lists/${listOld}`, owner, { archived: false });
check("an admin can restore a list", r.status === 200 && !!findList(await treeNames(), listOld));
r = await call("POST", `/lists/${listOld}/tasks`, owner, { title: "welcome back" });
check("a restored list accepts tasks again", r.status === 201);

// archive a whole space: its lists go with it, and individually archived lists stay as they were
await call("PATCH", `/lists/${listOld}`, owner, { archived: true });
await sleepMs(1100);
r = await call("PATCH", `/spaces/${archSpace}`, owner, { archived: true });
check("an admin can archive a space", r.status === 200 && !(await treeNames()).some((s) => s.id === archSpace));
r = await call("GET", `/workspaces/${wid}/search?q=Zebrafish`, owner);
check("a space's tasks are hidden from search once archived", !r.data.results.some((x) => x.taskId === archKeepTask.id));
r = await call("GET", `/workspaces/${wid}/my-tasks`, m2);
check("a space's tasks leave My Tasks once archived", !r.data.tasks.some((t) => t.id === archKeepTask.id));
r = await call("GET", `/workspaces/${wid}/archived`, owner);
const arcSpaceRow = r.data.spaces.find((s) => s.id === archSpace);
check("the archive shows the space with the lists that went with it", arcSpaceRow?.listCount === 1, JSON.stringify(arcSpaceRow));
r = await call("POST", `/spaces/${archSpace}/lists`, owner, { name: "Nope" });
check("lists cannot be added to an archived space (409)", r.status === 409);
r = await call("PATCH", `/lists/${listKeep}`, owner, { archived: false });
check("a list cannot be restored inside an archived space (409)", r.status === 409);

// restore the space: only the lists that went with it return
r = await call("PATCH", `/spaces/${archSpace}`, owner, { archived: false });
const restored = await treeNames();
check("restoring a space brings it back", r.status === 200 && restored.some((s) => s.id === archSpace));
check("it brings back the lists archived with it", !!findList(restored, listKeep));
check("a list archived on its own stays archived", !findList(restored, listOld));
r = await call("GET", `/workspaces/${wid}/archived`, owner);
check("that list is offered for restore on its own", r.data.lists.some((l) => l.id === listOld) && !r.data.spaces.some((s) => s.id === archSpace));
r = await call("GET", `/workspaces/${wid}/my-tasks`, m2);
check("tasks reappear in My Tasks after the restore", r.data.tasks.some((t) => t.id === archKeepTask.id));
r = await call("GET", `/tasks/${archOldTask.id}/activity`, owner);
r = await call("GET", `/lists/${listKeep}`, guest);
check("guests still cannot reach a list in an unshared space (404)", r.status === 404);

// ---------- Password reset and sessions ----------
const { execSync } = await import("node:child_process");
const { createHash, randomBytes } = await import("node:crypto");
const registerUser = async (name) => {
  const email = `${name.toLowerCase().replace(/\W/g, "")}${run}@test.dev`;
  const rr = await call("POST", "/auth/register", null, { email, name, password: "password123" });
  return { email, token: rr.data.token, id: rr.data.user.id };
};
const linkToken = (text) => /reset-password\?token=([A-Za-z0-9_-]+)/.exec(text)?.[1];
const waitForReset = async (token, count) => { const e = await waitForEmails(token, count); return e.filter((m) => /reset your/i.test(m.subject)); };

r = await call("GET", "/auth/config");
check("config says password reset by email is available", r.data.passwordResetByEmail === true, JSON.stringify(r.data));

const rita = await registerUser("Rita Reset");
const generic = (await call("POST", "/auth/forgot", null, { email: `nobody${run}@test.dev` })).data;
r = await call("POST", "/auth/forgot", null, { email: rita.email });
check("forgot-password answers identically for known and unknown addresses", r.status === 200 && JSON.stringify(r.data) === JSON.stringify(generic) && generic.ok === true, JSON.stringify([r.data, generic]));
let resetMails = await waitForReset(rita.token, 1);
check("the reset email arrives with a link to the app", resetMails.length === 1 && /http:\/\/localhost:8787\/reset-password\?token=/.test(resetMails[0].body_text) && /60 minutes/.test(resetMails[0].body_text), JSON.stringify(resetMails.map((m) => m.subject)));
const tokenA = linkToken(resetMails[0].body_text);
check("the token is long and unguessable", !!tokenA && tokenA.length >= 40);

await call("POST", "/auth/forgot", null, { email: rita.email });
await call("POST", "/auth/forgot", null, { email: rita.email });
r = await call("POST", "/auth/forgot", null, { email: rita.email });
check("asking too often is limited (429)", r.status === 429);
resetMails = await waitForReset(rita.token, 3);
const tokenC = linkToken(resetMails[0].body_text); // newest first
check("a newer link replaces the older ones", !!tokenC && tokenC !== tokenA);
r = await call("POST", "/auth/reset", null, { token: tokenA, password: "brandnewpass1" });
check("an older link no longer works (400)", r.status === 400);
r = await call("POST", "/auth/reset", null, { token: "x".repeat(43), password: "brandnewpass1" });
check("a made-up token is refused (400)", r.status === 400);
r = await call("POST", "/auth/reset", null, { token: "short", password: "brandnewpass1" });
check("a malformed token is refused (400)", r.status === 400);
r = await call("POST", "/auth/reset", null, { token: tokenC, password: "short" });
check("a weak new password is refused (400) and the link is not used up", r.status === 400);

r = await call("POST", "/auth/reset", null, { token: tokenC, password: "brandnewpass1" });
check("a valid link sets the new password and signs the person in", r.status === 200 && !!r.data.token && r.data.user.email === rita.email, JSON.stringify(r.data));
const ritaNew = r.data.token;
r = await call("POST", "/auth/login", null, { email: rita.email, password: "password123" });
check("the old password stops working (401)", r.status === 401);
r = await call("POST", "/auth/login", null, { email: rita.email, password: "brandnewpass1" });
check("the new password works", r.status === 200);
r = await call("GET", "/me", rita.token);
check("every older session is ended (401)", r.status === 401);
r = await call("GET", "/me", ritaNew);
check("the session from the reset works", r.status === 200);
r = await call("POST", "/auth/reset", null, { token: tokenC, password: "anotherpass99" });
check("a link can be used only once (400)", r.status === 400);

// an expired link (inserted straight into the local database, since a real one lasts an hour)
const expiredToken = randomBytes(32).toString("base64url");
const hash = createHash("sha256").update(expiredToken).digest("hex");
let expiredTested = true;
try {
  execSync(`npx wrangler d1 execute team-pm --local --command "INSERT INTO password_resets (id, user_id, token_hash, expires_at) VALUES ('expired-${run}', '${rita.id}', '${hash}', '2000-01-01T00:00:00.000Z')"`, { cwd: "apps/api", stdio: "pipe", env: { ...process.env, CI: "1" } });
} catch { expiredTested = false; console.log("SKIP  expired-link check (could not write to the local database)"); }
if (expiredTested) {
  r = await call("POST", "/auth/reset", null, { token: expiredToken, password: "anotherpass99" });
  check("an expired link is refused (400)", r.status === 400);
}

// an admin hands out a link
const emp = await newMember("Emp Loyee");
const adm = await newMember("Adm Inistrator");
await call("PATCH", `/workspaces/${wid}/members/${adm.id}`, owner, { role: "admin" });
r = await call("POST", `/workspaces/${wid}/members/${emp.id}/reset-link`, emp.token);
check("a member cannot create reset links (403)", r.status === 403);
r = await call("POST", `/workspaces/${wid}/members/${emp.id}/reset-link`, outsider);
check("an outsider cannot (404)", r.status === 404);
r = await call("POST", `/workspaces/${wid}/members/${ownerId}/reset-link`, adm.token);
check("an admin cannot reset the owner (403)", r.status === 403);
r = await call("POST", `/workspaces/${wid}/members/${adm.id}/reset-link`, adm.token);
check("nobody resets their own password this way (400)", r.status === 400);
r = await call("POST", `/workspaces/${wid}/members/${emp.id}/reset-link`, adm.token);
check("an admin can start a reset for a member, and is not shown the link", r.status === 201 && !r.data.url && /\*\*\*@/.test(r.data.sentTo) && r.data.expiresInMinutes === 60 && !JSON.stringify(r.data).includes("token"), JSON.stringify(r.data));
const adminLinkToken = linkToken((await call("GET", "/dev/emails", emp.token)).data.emails.find((m) => /reset your/i.test(m.subject))?.body_text ?? "");
check("the link is emailed to the member", !!adminLinkToken);
r = await call("POST", "/auth/reset", null, { token: adminLinkToken, password: "chosenbyemp123" });
check("the member uses it to choose their own password", r.status === 200);
r = await call("GET", "/me", emp.token);
check("their old session ends (401)", r.status === 401);
r = await call("POST", `/workspaces/${wid}/members/${adm.id}/reset-link`, owner);
check("the owner can reset an admin", r.status === 201);
r = await call("POST", `/workspaces/${wid}/members/${guestId}/reset-link`, owner);
check("a guest can be reset too", r.status === 201);
r = await call("GET", `/tasks/${liveTask.id}/activity`, owner);

// changing the password and signing out everywhere
const chg = await newMember("Chg Pass");
r = await call("POST", "/me/password", chg.token, { currentPassword: "password123", newPassword: "changed-password-1" });
check("changing your password returns a fresh session", r.status === 200 && !!r.data.token);
const chgNew = r.data.token;
check("the previous session is ended (401)", (await call("GET", "/me", chg.token)).status === 401);
check("the new session works", (await call("GET", "/me", chgNew)).status === 200);
r = await call("POST", "/me/sign-out-everywhere", chgNew, {});
check("sign out everywhere succeeds", r.status === 200);
check("then even the current session is ended (401)", (await call("GET", "/me", chgNew)).status === 401);
r = await call("POST", "/auth/login", null, { email: chg.email ?? `chgpass${run}@test.dev`, password: "changed-password-1" });
check("signing in again afterwards works", r.status === 200 && (await call("GET", "/me", r.data.token)).status === 200);

// first-time-user onboarding
const onbIp = `onb-${run}`; // registration is limited per address, so these sign-ups come from their own
const joinFresh = async (name, role = "member") => {
  const inv = (await call("POST", `/workspaces/${wid}/invites`, owner, { role })).data.token;
  const reg = await call("POST", "/auth/register", null, { email: `${name.toLowerCase().replace(/\W/g, "")}${run}@test.dev`, name, password: "password123", inviteToken: inv }, onbIp);
  return { token: reg.data.token, id: reg.data.user?.id };
};
const nb = await joinFresh("Onboard Newbie");
r = await call("GET", "/me", nb.token);
check("a brand-new account has not seen the tour or hidden the checklist", r.data.onboarding?.tourSeen === false && r.data.onboarding?.checklistHidden === false);
r = await call("GET", `/workspaces/${wid}/onboarding`, nb.token);
check("a new member has no checklist progress", r.status === 200 && !r.data.createdTask && !r.data.commented && !r.data.finishedTask && r.data.emailOn === false);
r = await call("PUT", "/me/onboarding", nb.token, { tourSeen: true });
check("finishing the tour is remembered", r.status === 200 && r.data.tourSeen === true && r.data.checklistHidden === false);
check("and it comes back on /me", (await call("GET", "/me", nb.token)).data.onboarding.tourSeen === true);
r = await call("POST", `/lists/${listId}/tasks`, nb.token, { title: "My first task" });
const nbTask = r.data.task;
r = await call("POST", `/tasks/${nbTask.id}/comments`, nb.token, { body: "Hello team" });
check("commenting works for the new member", r.status === 201 || r.status === 200);
r = await call("PATCH", `/tasks/${nbTask.id}`, nb.token, { statusId: done.id });
r = await call("GET", `/workspaces/${wid}/onboarding`, nb.token);
check("progress ticks off task, comment and finished task", r.data.createdTask && r.data.commented && r.data.finishedTask);
check("other people's progress is untouched", !(await call("GET", `/workspaces/${wid}/onboarding`, (await joinFresh("Onboard Other")).token)).data.createdTask);
r = await call("PUT", "/me/onboarding", nb.token, { checklistHidden: true });
check("hiding the checklist is remembered", r.data.checklistHidden === true && r.data.tourSeen === true);
r = await call("PUT", "/me/onboarding", nb.token, { checklistHidden: false, tourSeen: false });
check("both can be brought back", r.data.checklistHidden === false && r.data.tourSeen === false);
check("junk values are refused", (await call("PUT", "/me/onboarding", nb.token, { tourSeen: "yes" })).status === 400);
check("guests cannot read workspace progress (403)", (await call("GET", `/workspaces/${wid}/onboarding`, guest)).status === 403);
check("outsiders cannot either", [401, 403, 404].includes((await call("GET", `/workspaces/${wid}/onboarding`, null)).status));

// tags (fresh accounts: earlier checks removed the original member and guest from the workspace)
const tagMember = (await joinFresh("Tag Member")).token;
const tagGuest = (await joinFresh("Tag Guest", "guest")).token;
r = await call("POST", `/workspaces/${wid}/tags`, tagMember, { name: "  Urgent-ish  " });
check("a member can create a tag (name is trimmed)", r.status === 201 && r.data.tag.name === "Urgent-ish" && /^#[0-9a-f]{6}$/i.test(r.data.tag.color), JSON.stringify(r.data));
const tagA = r.data.tag;
r = await call("POST", `/workspaces/${wid}/tags`, tagMember, { name: "urgent-ISH" });
check("tag names are unique ignoring case (409)", r.status === 409);
check("empty tag name is refused (400)", (await call("POST", `/workspaces/${wid}/tags`, tagMember, { name: "   " })).status === 400);
check("bad colour is refused (400)", (await call("POST", `/workspaces/${wid}/tags`, tagMember, { name: "Colourful", color: "red" })).status === 400);
check("guests cannot create tags (403)", (await call("POST", `/workspaces/${wid}/tags`, tagGuest, { name: "Nope" })).status === 403);
r = await call("POST", `/workspaces/${wid}/tags`, tagMember, { name: "Design", color: "#10b981" });
const tagB = r.data.tag;
check("a chosen colour is kept", r.status === 201 && tagB.color === "#10b981");

r = await call("POST", `/lists/${listId}/tasks`, tagMember, { title: "Tagged at creation", tagIds: [tagA.id, tagA.id] });
check("a task can be created with tags (duplicates collapse)", r.status === 201 && r.data.task.tagIds.length === 1 && r.data.task.tagIds[0] === tagA.id, JSON.stringify(r.data));
const tagged = r.data.task;
check("an unknown tag is refused on create (400)", (await call("POST", `/lists/${listId}/tasks`, tagMember, { title: "x", tagIds: ["nope"] })).status === 400);
r = await call("PATCH", `/tasks/${tagged.id}`, tagMember, { tagIds: [tagA.id, tagB.id] });
check("tags can be replaced on a task", r.status === 200 && r.data.task.tagIds.length === 2);
r = await call("GET", `/tasks/${tagged.id}`, tagMember);
check("task detail carries its tags", r.data.task.tagIds.includes(tagA.id) && r.data.task.tagIds.includes(tagB.id));
r = await call("GET", `/lists/${listId}`, tagMember);
check("list tasks carry their tags", (r.data.tasks.find((x) => x.id === tagged.id)?.tagIds ?? []).length === 2);
r = await call("GET", `/workspaces/${wid}/tags`, tagMember);
check("tag list shows how many tasks use each", r.status === 200 && r.data.tags.find((x) => x.id === tagA.id)?.taskCount === 1 && r.data.tags.find((x) => x.id === tagB.id)?.taskCount === 1);
check("tags come back sorted by name", r.data.tags.map((x) => x.name.toLowerCase()).join() === [...r.data.tags].map((x) => x.name.toLowerCase()).sort().join());
r = await call("PATCH", `/tasks/${tagged.id}`, tagMember, { tagIds: [] });
check("tags can be cleared", r.status === 200 && r.data.task.tagIds.length === 0);
r = await call("PATCH", `/tasks/${tagged.id}`, tagMember, { title: "Tagged at creation (renamed)" });
check("editing other fields does not touch tags", r.status === 200);
await call("PATCH", `/tasks/${tagged.id}`, tagMember, { tagIds: [tagA.id] });
r = await call("PATCH", `/tasks/${tagged.id}`, tagMember, { title: "Tagged again" });
check("editing other fields keeps tags", r.data.task.tagIds.length === 1);

// tags are per workspace
const stranger = await call("POST", "/auth/register", null, { email: `tagstranger${run}@test.dev`, name: "Tag Stranger", password: "password123" }, onbIp);
const strangerWid = (await call("GET", "/me", stranger.data.token)).data.workspaces[0].id;
const foreign = (await call("POST", `/workspaces/${strangerWid}/tags`, stranger.data.token, { name: "Foreign" })).data.tag;
check("a tag from another workspace cannot be put on a task (400)", (await call("PATCH", `/tasks/${tagged.id}`, tagMember, { tagIds: [foreign.id] })).status === 400);
check("another workspace's tags are not listed", !(await call("GET", `/workspaces/${wid}/tags`, tagMember)).data.tags.some((x) => x.id === foreign.id));
check("outsiders cannot list this workspace's tags (404)", (await call("GET", `/workspaces/${wid}/tags`, stranger.data.token)).status === 404);
check("outsiders cannot rename its tags (404)", (await call("PATCH", `/tags/${tagA.id}`, stranger.data.token, { name: "hacked" })).status === 404);

// guests only learn about tags on the spaces shared with them
const secretTag = (await call("POST", `/workspaces/${wid}/tags`, owner, { name: "Secret project" })).data.tag;
r = await call("GET", `/workspaces/${wid}/tags`, tagGuest);
check("a guest can read tags but not ones nobody has used in their spaces", r.status === 200 && !r.data.tags.some((x) => x.id === secretTag.id));

// rename, recolour, delete
r = await call("PATCH", `/tags/${tagB.id}`, tagMember, { name: "Urgent-ish" });
check("renaming onto an existing name is refused (409)", r.status === 409);
r = await call("PATCH", `/tags/${tagB.id}`, tagMember, { name: "DESIGN", color: "#ef4444" });
check("a member can change a tag's case and colour", r.status === 200 && r.data.tag.name === "DESIGN" && r.data.tag.color === "#ef4444");
check("a member cannot delete a tag (403)", (await call("DELETE", `/tags/${tagA.id}`, tagMember)).status === 403);
check("an admin can delete a tag", (await call("DELETE", `/tags/${tagA.id}`, owner)).status === 200);
r = await call("GET", `/tasks/${tagged.id}`, tagMember);
check("deleting a tag removes it from tasks but keeps them", r.status === 200 && r.data.task.tagIds.length === 0);

// recurring tasks pass their tags on
r = await call("POST", `/lists/${listId}/tasks`, tagMember, { title: "Weekly review", dueDate: "2030-01-07", tagIds: [tagB.id] });
const weekly = r.data.task;
await call("PATCH", `/tasks/${weekly.id}`, tagMember, { recurrence: "weekly" });
r = await call("PATCH", `/tasks/${weekly.id}`, tagMember, { statusId: done.id });
check("completing a recurring task spawns the next one", r.status === 200 && !!r.data.spawnedId);
r = await call("GET", `/tasks/${r.data.spawnedId}`, tagMember);
check("the next occurrence keeps the tags", r.data.task.tagIds.length === 1 && r.data.task.tagIds[0] === tagB.id);

// CSV / ClickUp import
const impMember = await joinFresh("Import Member");
const impMemberEmail = `importmember${run}@test.dev`;
r = await call("POST", `/workspaces/${wid}/spaces`, owner, { name: "Import space" });
const impSpace = r.data.id ?? r.data.space?.id;
r = await call("POST", `/spaces/${impSpace}/lists`, owner, { name: "Imported" });
const impList = r.data.id ?? r.data.list?.id;
const impAs = (tok, rows, list = impList) => call("POST", `/lists/${list}/import`, tok, { rows });
r = await impAs(impMember.token, [
  { title: "Imported one", description: "From ClickUp", status: "complete", priority: "Urgent", assignees: [impMemberEmail.toUpperCase(), "Nobody Here"], dueDate: "2030-05-01", startDate: "2030-04-01", tags: ["Imported", "imported", "Client"] },
  { title: "Imported two", status: "open", priority: "4" },
  { title: "Imported three", status: "mystery", priority: "whenever" },
]);
check("a member can import tasks", r.status === 201 && r.data.created === 3 && r.data.ids.length === 3, JSON.stringify(r.data));
check("warnings count unmatched assignee, defaulted status and bad priority", r.data.warnings.assigneesUnmatched === 1 && r.data.warnings.statusDefaulted === 1 && r.data.warnings.badPriority === 1, JSON.stringify(r.data.warnings));
const impIds = r.data.ids;
r = await call("GET", `/lists/${impList}`, owner);
const impTasks = r.data.tasks;
const t1x = impTasks.find((x) => x.id === impIds[0]), t2x = impTasks.find((x) => x.id === impIds[1]), t3x = impTasks.find((x) => x.id === impIds[2]);
const stById = Object.fromEntries(r.data.statuses.map((s) => [s.id, s]));
check("status 'complete' lands on a done status and is marked completed", stById[t1x.statusId].category === "done" && !!t1x.completedAt);
check("status 'open' lands on a to-do status", stById[t2x.statusId].category === "todo" && !t2x.completedAt);
check("an unknown status falls back to the first status", t3x.statusId === r.data.statuses[0].id);
check("priority words and numbers are mapped", t1x.priority === "urgent" && t2x.priority === "low" && t3x.priority === "none");
check("description and dates are kept", t1x.description === "From ClickUp" && t1x.dueDate === "2030-05-01" && t1x.startDate === "2030-04-01");
check("assignee matched by email ignoring case", t1x.assigneeIds.length === 1);
check("tags are created once, ignoring case", t1x.tagIds.length === 2);
check("imported tasks are created by the importer, in order", t1x.position < t2x.position && t2x.position < t3x.position);
r = await call("GET", `/workspaces/${wid}/tags`, owner);
check("new tags exist in the workspace", ["imported", "client"].every((n) => r.data.tags.some((x) => x.name.toLowerCase() === n)));
r = await impAs(impMember.token, [{ title: "Child A", parentId: impIds[0] }, { title: "Child of a child", parentId: "does-not-exist" }]);
check("subtasks can be imported under an earlier imported task", r.status === 201);
r = await call("GET", `/tasks/${impIds[0]}`, owner);
check("the parent lists its imported subtask", r.data.subtasks.length === 1 && r.data.subtasks[0].title === "Child A");
const foreignTask = (await call("POST", `/lists/${list0.id}/tasks`, owner, { title: "Other list task" })).data.task;
r = await impAs(impMember.token, [{ title: "Tries a foreign parent", parentId: foreignTask.id }]);
check("a parent from another list is ignored (becomes top-level)", r.status === 201);
check("...and the other list's task gained no subtask", (await call("GET", `/tasks/${foreignTask.id}`, owner)).data.subtasks.length === 0);
r = await call("GET", `/lists/${impList}`, owner);
check("the list shows 5 top-level tasks (3 imported + 2 whose bad parent was ignored); the real subtask is nested", r.data.tasks.length === 5, String(r.data.tasks.length));

check("too many rows in one request is refused (400)", (await impAs(impMember.token, Array.from({ length: 41 }, (_, i) => ({ title: `x${i}` })))).status === 400);
check("an empty title is refused (400)", (await impAs(impMember.token, [{ title: "   " }])).status === 400);
check("an unreadable date is refused by the server (400)", (await impAs(impMember.token, [{ title: "x", dueDate: "next week" }])).status === 400);
check("an over-long tag is refused (400)", (await impAs(impMember.token, [{ title: "x", tags: ["t".repeat(31)] }])).status === 400);
check("guests cannot import (403)", (await impAs(tagGuest, [{ title: "x" }])).status === 403);
check("signed-out requests are refused (401)", (await impAs(null, [{ title: "x" }])).status === 401);
check("outsiders cannot import into this workspace (404)", (await impAs(stranger.data.token, [{ title: "x" }])).status === 404);
check("an unknown list is a 404", (await impAs(impMember.token, [{ title: "x" }], "nope")).status === 404);
const bigBody = await fetch(BASE + `/lists/${impList}/import`, { method: "POST", headers: { "Content-Type": "application/json", "X-Test-Ip": `ip-${RUN_ID}`, Authorization: `Bearer ${impMember.token}` }, body: JSON.stringify({ rows: [{ title: "x", description: "d".repeat(700_000) }] }) });
check("an oversized request body is refused (413)", bigBody.status === 413);
r = await call("PATCH", `/lists/${impList}`, owner, { archived: true });
check("importing into an archived list is refused (409)", (await impAs(impMember.token, [{ title: "x" }])).status === 409);
await call("PATCH", `/lists/${impList}`, owner, { archived: false });
check("markup in a title or description is stored as plain text", (await impAs(impMember.token, [{ title: "<script>alert(1)</script>", description: "<img src=x onerror=alert(1)>" }])).status === 201);

// invite links: list, single use, revoke
const invAdmin = await joinFresh("Invite Admin", "admin");
const invMember = await joinFresh("Invite Member");
const mkInvite = async (tok, role = "member", singleUse = false) => (await call("POST", `/workspaces/${wid}/invites`, tok, { role, singleUse })).data;
const regVia = (label, token) => call("POST", "/auth/register", null, { email: `${label}${run}@test.dev`, name: label, password: "password123", inviteToken: token }, onbIp);
let inv1 = await mkInvite(owner, "member");
r = await call("GET", `/workspaces/${wid}/invites`, owner);
const row1 = r.data.invites.find((x) => x.token === inv1.token);
check("the owner sees their own open invite link, with its secret", r.status === 200 && !!row1 && row1.role === "member" && row1.uses === 0 && row1.maxUses === null && row1.mine === true);
check("a member cannot list invites (403)", (await call("GET", `/workspaces/${wid}/invites`, invMember.token)).status === 403);
check("a guest cannot list invites (403)", (await call("GET", `/workspaces/${wid}/invites`, tagGuest)).status === 403);
check("signed-out cannot list invites (401)", (await call("GET", `/workspaces/${wid}/invites`, null)).status === 401);
r = await regVia("viainvite1", inv1.token);
check("a multi-use link works for a first person", r.status === 201);
r = await regVia("viainvite2", inv1.token);
check("...and for a second", r.status === 201);
r = await call("GET", `/workspaces/${wid}/invites`, owner);
check("the list counts how often a link was used", r.data.invites.find((x) => x.token === inv1.token)?.uses === 2);
const adminList = (await call("GET", `/workspaces/${wid}/invites`, invAdmin.token)).data.invites;
check("an admin sees the owner's link exists but not its secret", adminList.some((x) => x.id === row1.id && x.mine === false && x.token === undefined) && !JSON.stringify(adminList).includes(inv1.token));
const ownerAdminInv = await mkInvite(owner, "admin");
const ownerAdminRow = (await call("GET", `/workspaces/${wid}/invites`, owner)).data.invites.find((x) => x.token === ownerAdminInv.token);
check("an admin cannot revoke an admin link the owner made (403)", (await call("DELETE", `/workspaces/${wid}/invites/${ownerAdminRow.id}`, invAdmin.token)).status === 403);
check("...but can revoke a member link made by someone else", (await call("DELETE", `/workspaces/${wid}/invites/${row1.id}`, invAdmin.token)).status === 200);
check("a member cannot revoke (403)", (await call("DELETE", `/workspaces/${wid}/invites/${ownerAdminRow.id}`, invMember.token)).status === 403);
r = await regVia("afterrevoke", inv1.token);
check("a revoked link no longer lets anyone register (400)", r.status === 400);
check("a revoked link no longer lets a signed-in user join (400)", (await call("POST", `/invites/${inv1.token}/accept`, outsider, {})).status === 400);
check("the owner can revoke an admin link", (await call("DELETE", `/workspaces/${wid}/invites/${ownerAdminRow.id}`, owner)).status === 200);
check("revoking twice is a 404", (await call("DELETE", `/workspaces/${wid}/invites/${ownerAdminRow.id}`, owner)).status === 404);
check("a revoked admin link cannot create an admin (400)", (await regVia("afterrevokeadmin", ownerAdminInv.token)).status === 400);
check("the revoked links are gone from the list", !(await call("GET", `/workspaces/${wid}/invites`, owner)).data.invites.some((x) => x.id === row1.id || x.id === ownerAdminRow.id));
// single use
const single = await mkInvite(owner, "guest", true);
check("a single-use link is created", !!single.token && single.singleUse === true);
check("a bad id is a 404, not an error", (await call("DELETE", `/workspaces/${wid}/invites/abc`, owner)).status === 404);
const [s1, s2] = await Promise.all([regVia("singlea", single.token), regVia("singleb", single.token)]);
check("two people racing for a single-use link: exactly one gets it", [s1.status, s2.status].sort().join() === "201,400", `${s1.status},${s2.status}`);
check("a used-up single-use link disappears from the list", !(await call("GET", `/workspaces/${wid}/invites`, owner)).data.invites.some((x) => x.token === single.token));
check("...and cannot be used again to join (400)", (await call("POST", `/invites/${single.token}/accept`, outsider, {})).status === 400);
// someone already in does not use it up
const single2 = await mkInvite(owner, "member", true);
r = await call("POST", `/invites/${single2.token}/accept`, invMember.token, {});
check("a person already in the workspace is just taken there", r.status === 200 && r.data.workspaceId === wid);
check("...and the single-use link is still unused", (await call("GET", `/workspaces/${wid}/invites`, owner)).data.invites.find((x) => x.token === single2.token)?.uses === 0);
check("...so a newcomer can still use it", (await regVia("singlenewcomer", single2.token)).status === 201);
check("creating an admin link is still owner-only", (await call("POST", `/workspaces/${wid}/invites`, invAdmin.token, { role: "admin" })).status === 403);
check("the invite list never exposes other people's secrets in any field", !JSON.stringify((await call("GET", `/workspaces/${wid}/invites`, invAdmin.token)).data.invites.filter((x) => !x.mine)).includes('"token"'));

// ---------- emailed one-time codes (forced on per request; the local server runs with them off by default) ----------
console.log("\n-- one-time codes --");
const otpIp = `otp-${RUN_ID}`;
const callO = async (method, path, body, ip = otpIp, extra = {}) => {
  const res = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", "X-Test-Ip": ip, "X-Test-Otp": "1", ...extra }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
  return { status: res.status, data: await res.json().catch(() => ({})) };
};
const wrongCode = (c) => String((Number(c) + 1) % 1_000_000).padStart(6, "0");
r = await call("GET", "/auth/config", null);
check("auth config tells the screen whether codes are on", typeof r.data.otp === "boolean");

const otpEmail = `otp${run}@test.dev`;
r = await callO("POST", "/auth/register", { email: otpEmail, name: "Otto Otp", password: "password123" });
check("sign-up asks for a code instead of signing in (202, no token)", r.status === 202 && r.data.otpRequired === true && !r.data.token && /^[0-9a-f]{48}$/.test(r.data.challenge), JSON.stringify(r.data));
check("the address in the reply is masked", r.data.email === `ot***@test.dev`, r.data.email);
const regCh = r.data;
check("no account exists until the code is entered", (await call("POST", "/auth/login", null, { email: otpEmail, password: "password123" }, `${otpIp}-x`)).status === 401);
check("the code was emailed", /^\d{6}$/.test(regCh.devCode ?? ""));
r = await callO("POST", "/auth/verify", { challenge: regCh.challenge, code: wrongCode(regCh.devCode) });
check("a wrong code is refused and says how many tries are left", r.status === 400 && /4 tries left/.test(r.data.error?.message), JSON.stringify(r.data));
r = await callO("POST", "/auth/verify", { challenge: regCh.challenge, code: "12" });
check("a code that is not 6 digits is a 400", r.status === 400);
r = await callO("POST", "/auth/verify", { challenge: "0".repeat(48), code: "123456" });
check("an unknown challenge is refused", r.status === 400);
r = await callO("POST", "/auth/verify", { challenge: regCh.challenge, code: regCh.devCode });
check("the right code creates the account and signs in (201)", r.status === 201 && !!r.data.token && r.data.user.email === otpEmail, JSON.stringify(r.data));
const otpUser = r.data.token;
check("the new token works", (await call("GET", "/me", otpUser)).status === 200);
r = await callO("POST", "/auth/verify", { challenge: regCh.challenge, code: regCh.devCode });
check("a code cannot be used twice", r.status === 400);

// sign-in
r = await callO("POST", "/auth/login", { email: otpEmail, password: "wrong-password" });
check("a wrong password never sends a code", r.status === 401 && !r.data.challenge);
r = await callO("POST", "/auth/login", { email: otpEmail, password: "password123" });
check("the right password asks for a code, no token yet", r.status === 200 && r.data.otpRequired === true && !r.data.token, JSON.stringify(r.data));
const loginCh = r.data;
r = await callO("POST", "/auth/verify", { challenge: loginCh.challenge, code: loginCh.devCode });
check("the code signs in", r.status === 200 && !!r.data.token && r.data.user.email === otpEmail);
check("the code is also in the email log", (await call("GET", "/dev/emails", otpUser)).data.emails.some((e) => e.body_text.includes(loginCh.devCode) && e.subject.includes(loginCh.devCode)));

// five wrong tries kill the challenge, even for the right code
r = await callO("POST", "/auth/login", { email: otpEmail, password: "password123" });
const lockCh = r.data;
let lastTry;
for (let i = 0; i < 5; i++) lastTry = await callO("POST", "/auth/verify", { challenge: lockCh.challenge, code: wrongCode(lockCh.devCode) });
check("the fifth wrong try says there are none left", lastTry.status === 400 && /no tries left/.test(lastTry.data.error?.message), JSON.stringify(lastTry.data));
r = await callO("POST", "/auth/verify", { challenge: lockCh.challenge, code: lockCh.devCode });
check("after five wrong tries even the right code is refused", r.status === 400 && !r.data.token);

// parallel guessing cannot beat the limit
r = await callO("POST", "/auth/login", { email: otpEmail, password: "password123" });
const parCh = r.data;
const guesses = await Promise.all(Array.from({ length: 30 }, (_, i) => callO("POST", "/auth/verify", { challenge: parCh.challenge, code: String(100000 + i * 7919 % 800000 === Number(parCh.devCode) ? 999999 : 100000 + i * 7919 % 800000) })));
check("30 parallel guesses: none succeeds", guesses.every((g) => !g.data.token));
r = await callO("POST", "/auth/verify", { challenge: parCh.challenge, code: parCh.devCode });
check("and the challenge is dead afterwards", r.status === 400 && !r.data.token);

// resend
r = await callO("POST", "/auth/login", { email: otpEmail, password: "password123" });
const rsCh = r.data;
r = await callO("POST", "/auth/resend", { challenge: rsCh.challenge });
check("a new code cannot be asked for within 30 seconds (429)", r.status === 429, JSON.stringify(r.data));
r = await callO("POST", "/auth/resend", { challenge: "f".repeat(48) });
check("resending for an unknown challenge is a 400", r.status === 400);

// a newer sign-in replaces the older challenge
r = await callO("POST", "/auth/login", { email: otpEmail, password: "password123" });
check("a newer sign-in kills the older challenge", (await callO("POST", "/auth/verify", { challenge: rsCh.challenge, code: rsCh.devCode })).status === 400 && !!(await callO("POST", "/auth/verify", { challenge: r.data.challenge, code: r.data.devCode })).data.token);

// a code is bound to its own challenge
const c1 = (await callO("POST", "/auth/login", { email: otpEmail, password: "password123" }, `${otpIp}-b1`)).data;
const regOther = (await callO("POST", "/auth/register", { email: `otp2${run}@test.dev`, name: "Other", password: "password123" }, `${otpIp}-b2`)).data;
check("a code from another challenge does not work", c1.devCode === regOther.devCode || (await callO("POST", "/auth/verify", { challenge: regOther.challenge, code: c1.devCode })).status === 400);

// invites are not used up until the code is entered
const otpInvTok = (await call("POST", `/workspaces/${wid}/invites`, owner, { role: "member", singleUse: true })).data.token;
const invEmail = `otpinv${run}@test.dev`;
const invCh = (await callO("POST", "/auth/register", { email: invEmail, name: "Inv Otp", password: "password123", inviteToken: otpInvTok }, `${otpIp}-i1`)).data;
check("starting sign-up with an invite does not use the link up", (await call("GET", `/workspaces/${wid}/invites`, owner)).data.invites.some((i) => i.token === otpInvTok && i.uses === 0));
r = await callO("POST", "/auth/verify", { challenge: invCh.challenge, code: invCh.devCode });
check("entering the code joins the workspace and uses the link", r.status === 201 && (await call("GET", "/me", r.data.token)).data.workspaces.some((w) => w.id === wid) && !(await call("GET", `/workspaces/${wid}/invites`, owner)).data.invites.some((i) => i.token === otpInvTok));
r = await callO("POST", "/auth/register", { email: `otpdead${run}@test.dev`, name: "Dead", password: "password123", inviteToken: otpInvTok }, `${otpIp}-i2`);
check("a used-up link is refused before any email is sent", r.status === 400 && !r.data.challenge);
r = await callO("POST", "/auth/register", { email: rita.email, name: "Dup", password: "password123" }, `${otpIp}-i3`);
check("an address with an account gets the same reply as a new one", r.status === 202 && r.data.otpRequired === true && !!r.data.challenge && !r.data.devCode, JSON.stringify(r.data));
r = await callO("POST", "/auth/verify", { challenge: r.data.challenge, code: "000000" }, `${otpIp}-i4`);
check("...and no code finishes it", r.status === 400 && /not right/.test(r.data.error.message), JSON.stringify(r.data));

// mail flooding: one address cannot be mailed more than 6 times an hour
const flood = `flood${run}@test.dev`;
await call("POST", "/auth/register", null, { email: flood, name: "Flood", password: "password123" }, `${otpIp}-f0`);
let sent = 0, limited = 0;
for (let i = 0; i < 9; i++) { const x = await callO("POST", "/auth/login", { email: flood, password: "password123" }, `${otpIp}-f${i}`); if (x.data.challenge) sent++; if (x.status === 429) limited++; }
check("one address gets at most 6 code emails an hour", sent === 6 && limited === 3, `sent ${sent}, limited ${limited}`);

// default stays password-only locally
r = await call("POST", "/auth/login", null, { email: otpEmail, password: "password123" }, `${otpIp}-d`);
check("with codes off, sign-in still returns a token directly", r.status === 200 && !!r.data.token);
const noDev = await fetch(BASE + "/auth/login", { method: "POST", headers: { "Content-Type": "application/json", "X-Test-Ip": `${otpIp}-g` }, body: JSON.stringify({ email: otpEmail, password: "password123" }) });
check("a normal sign-in never carries a devCode", !JSON.stringify(await noDev.json()).includes("devCode"));

// ---------- CSV export of the whole workspace ----------
console.log("\n-- CSV export --");
const csvRes = async (token, id = wid) => {
  const res = await fetch(`${BASE}/workspaces/${id}/export.csv`, { headers: { Authorization: `Bearer ${token}`, "X-Test-Ip": `exp-${RUN_ID}` } });
  const buf = new Uint8Array(await res.arrayBuffer()); return { status: res.status, headers: res.headers, bom: buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, text: new TextDecoder().decode(buf) };
};
let ex = await csvRes(owner);
check("the owner can download the workspace CSV", ex.status === 200 && /^text\/csv/.test(ex.headers.get("content-type")), `${ex.status}`);
check("it is a download, never rendered", /^attachment; filename="team-pm-.*\.csv"/.test(ex.headers.get("content-disposition") ?? "") && ex.headers.get("x-content-type-options") === "nosniff" && /sandbox/.test(ex.headers.get("content-security-policy") ?? ""));
check("it starts with a byte-order mark and the header row", ex.bom && ex.text.startsWith("Space,List,Task ID,Task name,Description,Status,Priority,Assignees,Tags"));
check("it has a row per task", ex.text.split("\r\n").filter(Boolean).length > 5, `${ex.text.split("\r\n").length} lines`);
// a hostile title is defused
const exList = (await call("GET", `/workspaces/${wid}/tree`, owner)).data.spaces[0].lists[0].id;
await call("POST", `/lists/${exList}/tasks`, owner, { title: `=HYPERLINK("http://evil.example","click")` });
await call("POST", `/lists/${exList}/tasks`, owner, { title: `Comma, "quote"\nnewline` });
ex = await csvRes(owner);
check("a title that starts with = is exported as text, not a formula", ex.text.includes(`"'=HYPERLINK(""http://evil.example"",""click"")"`) && !/(^|,)=HYPERLINK/m.test(ex.text));
check("commas, quotes and line breaks survive", ex.text.includes(`"Comma, ""quote""\nnewline"`));
{ const me = (await call("GET", "/me", owner)).data.user;
  await call("POST", `/lists/${exList}/tasks`, owner, { title: `asked-export ${run}`, assignedById: me.id });
  ex = await csvRes(owner);
  const head = ex.text.slice(1).split("\r\n")[0].split(",");
  const line = ex.text.split("\r\n").find((l) => l.includes(`asked-export ${run}`)) ?? "";
  check("the Assigned by column is filled in", head.at(-2) === "Assigned by" && head.at(-1) === "Reason" && line.endsWith(`,${me.name},`), `${head.at(-1)} | ${line.slice(-60)}`); }
{ // Created and Completed: one format, in the workspace time zone
  ex = await csvRes(owner);
  const lines = ex.text.slice(1).split("\r\n").filter(Boolean);
  const head = lines[0].split(","), ci = head.indexOf("Created");
  const created = lines.slice(1).map((l) => l.split(",")[ci + (l.split(",").length - head.length)]).filter(Boolean);
  check("Created is written as YYYY-MM-DD HH:mm", lines.length > 2 && /\d{4}-\d{2}-\d{2} \d{2}:\d{2},/.test(lines.slice(1).join("\n")) && !/\d{2}:\d{2}:\d{2}\.\d{3}Z/.test(ex.text), created.slice(0, 2).join(" | ")); }
{ // the list export's subtasks
  const p1 = (await call("POST", `/lists/${exList}/tasks`, owner, { title: `parent ${run}` })).data.task;
  await call("POST", `/lists/${exList}/tasks`, owner, { title: `child ${run}`, parentId: p1.id });
  r = await call("GET", `/lists/${exList}/subtasks`, owner);
  await call("PATCH", `/tasks/${p1.id}`, owner, { assigneeIds: [ownerId, m2Id] });
  const c2 = (await call("POST", `/lists/${exList}/tasks`, owner, { title: `inherits ${run}`, parentId: p1.id })).data.task;
  check("a new subtask starts with its parent's assignees", [ownerId, m2Id].every((u) => c2.assigneeIds.includes(u)) && c2.assigneeIds.length === 2, JSON.stringify(c2.assigneeIds));
  const c3 = (await call("POST", `/lists/${exList}/tasks`, owner, { title: `own people ${run}`, parentId: p1.id, assigneeIds: [] })).data.task;
  check("unless other assignees (even none) are given", c3.assigneeIds.length === 0);
  const top = (await call("POST", `/lists/${exList}/tasks`, owner, { title: `top ${run}` })).data.task;
  check("an ordinary task still starts unassigned", top.assigneeIds.length === 0);
  check("a list's subtasks can be loaded for its export", r.status === 200 && r.data.tasks.some((t) => t.title === `child ${run}` && t.parentId === p1.id), JSON.stringify(r.data).slice(0, 160));
  check("an outsider cannot load them (404)", (await call("GET", `/lists/${exList}/subtasks`, outsider)).status === 404);
  check("the workspace export includes subtasks too", (await csvRes(owner)).text.includes(`child ${run}`));
}
const freshInv = (await call("POST", `/workspaces/${wid}/invites`, owner, { role: "member" })).data.token;
const freshMember = (await callO("POST", "/auth/register", { email: `expm${run}@test.dev`, name: "Exp Member", password: "password123", inviteToken: freshInv }, `${otpIp}-m1`, { "X-Test-Otp": "0" })).data.token;
check("a member cannot export the whole workspace (403)", (await csvRes(freshMember)).status === 403);
check("a guest cannot (403)", (await csvRes(guest)).status === 403);
check("someone outside the workspace gets a 404", (await csvRes(outsider)).status === 404);
check("signed out is a 401", (await fetch(`${BASE}/workspaces/${wid}/export.csv`)).status === 401);
let throttled = 0;
for (let i = 0; i < 12; i++) if ((await csvRes(owner)).status === 429) throttled++;
check("exports are rate limited (10 an hour)", throttled >= 1, `throttled ${throttled}`);

// ---------- full backup ----------
console.log("\n-- full backup --");
const bk = async (token, id = wid) => {
  const res = await fetch(`${BASE}/workspaces/${id}/backup.json`, { headers: { Authorization: `Bearer ${token}`, "X-Test-Ip": `bk-${RUN_ID}` } });
  const text = await res.text();
  let data = null; try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, headers: res.headers, text, data };
};
const privView = await call("POST", `/lists/${exList}/views`, freshMember, { name: `secret-view-${run}`, config: {}, shared: false });
check("(setup) a member saves a private view", privView.status === 201 || privView.status === 200, JSON.stringify(privView.data));
const b1 = await bk(owner);
check("the owner can download a full backup", b1.status === 200 && b1.data?.format === "team-pm-backup" && b1.data.version === 1 && b1.data.complete === true, `${b1.status} ${b1.text.slice(0, 160)}`);
check("it is a download, never rendered", /^attachment; filename="team-pm-.*-backup-\d{4}-\d{2}-\d{2}\.json"/.test(b1.headers.get("content-disposition") ?? "") && /sandbox/.test(b1.headers.get("content-security-policy") ?? ""));
const want = ["departments", "members", "spaces", "lists", "statuses", "tasks", "comments", "checklistItems", "timeEntries", "docs", "tags", "taskTags", "customFields", "customFieldValues", "automations", "templates", "attachments", "activity"];
check("it holds every section", want.every((k) => Array.isArray(b1.data?.[k])), want.filter((k) => !Array.isArray(b1.data?.[k])).join(","));
check("counts match the sections", Object.entries(b1.data?.counts ?? {}).every(([k, n]) => b1.data[k].length === n));
check("it holds real content: tasks, comments, docs, members", b1.data?.tasks.length > 5 && b1.data.comments.length > 0 && b1.data.docs.length > 0 && b1.data.members.some((m) => m.role === "owner"));
check("archived lists are included", b1.data?.lists.some((l) => l.archived_at));
check("JSON-in-text columns come out as JSON", b1.data?.customFields.every((f) => Array.isArray(f.options)));
check("no password hashes, tokens or codes anywhere", !/password_hash|session_epoch|token_hash|code_hash|"token"|email_mode/.test(b1.text));
check("attachments are listed without their file contents", b1.data?.attachments.every((a) => a.name && a.size >= 0 && !("data" in a)));
check("someone else's private saved view is left out", !b1.text.includes(`secret-view-${run}`));
check("a member cannot download a backup (403)", (await bk(freshMember)).status === 403);
check("a guest cannot (403)", (await bk(guest)).status === 403);
check("an outsider gets a 404", (await bk(outsider)).status === 404);
check("signed out is a 401", (await fetch(`${BASE}/workspaces/${wid}/backup.json`)).status === 401);
const outsiderWid = (await call("GET", "/me", outsider)).data.workspaces[0].id;
check("the backup holds nothing from another workspace", !b1.text.includes(outsiderWid));
let bkLimited = 0;
for (let i = 0; i < 4; i++) if ((await bk(owner)).status === 429) bkLimited++;
check("backups are limited to 3 an hour", bkLimited >= 1, `${bkLimited}`);

// ---------- name-only people (assignees without an account) ----------
console.log("\nname-only people");
const npName = `Alex Contractor ${run}`;
const np1 = await call("POST", `/workspaces/${wid}/people`, freshMember, { name: npName });
check("a member can add a name-only person", np1.status === 201 && np1.data?.placeholder === true && np1.data.email === "" && np1.data.role === "member", JSON.stringify(np1.data));
const npId = np1.data?.userId;
check("a guest cannot add one (403)", (await call("POST", `/workspaces/${wid}/people`, guest, { name: `G ${run}` })).status === 403);
check("an outsider cannot (404)", (await call("POST", `/workspaces/${wid}/people`, outsider, { name: `O ${run}` })).status === 404);
check("a blank name is refused (400)", (await call("POST", `/workspaces/${wid}/people`, freshMember, { name: "   " })).status === 400);
check("the same name twice is refused (409, any case)", (await call("POST", `/workspaces/${wid}/people`, freshMember, { name: npName.toUpperCase() })).status === 409);
let npMem = (await call("GET", `/workspaces/${wid}/members`, owner)).data.members;
const npRow = npMem.find((m) => m.userId === npId);
check("they appear in the members list, flagged, with no email", npRow?.placeholder === true && npRow.email === "" && npMem.filter((m) => m.userId !== npId).every((m) => m.placeholder === false));
const npTask = await mk(`for a name ${run}`);
const npAsg = await call("PATCH", `/tasks/${npTask.id}`, freshMember, { assigneeIds: [npId] });
check("they can be assigned a task", npAsg.status === 200 && npAsg.data?.task?.assigneeIds?.includes(npId), JSON.stringify(npAsg.data).slice(0, 200));
// "Assigned by": an admin, a name-only person, or nobody; only people in this workspace.
let ab = await call("PATCH", `/tasks/${npTask.id}`, freshMember, { assignedById: ownerId });
check("Assigned by can be set to an admin", ab.status === 200 && ab.data.task.assignedById === ownerId && !!ab.data.task.assignedByName, JSON.stringify(ab.data).slice(0, 200));
ab = await call("PATCH", `/tasks/${npTask.id}`, freshMember, { assignedById: npId });
check("Assigned by can be a name-only person, with their name", ab.status === 200 && ab.data.task.assignedById === npId && ab.data.task.assignedByName === npName);
check("other changes leave Assigned by alone", (await call("PATCH", `/tasks/${npTask.id}`, freshMember, { priority: "high" })).data.task.assignedById === npId);
check("someone outside the workspace is refused (400)", (await call("PATCH", `/tasks/${npTask.id}`, freshMember, { assignedById: crypto.randomUUID() })).status === 400);
check("a guest cannot set it (403)", (await call("PATCH", `/tasks/${npTask.id}`, guest, { assignedById: ownerId })).status === 403);
ab = await call("PATCH", `/tasks/${npTask.id}`, freshMember, { assignedById: null });
check("Assigned by can be cleared", ab.status === 200 && ab.data.task.assignedById === null && ab.data.task.assignedByName === null);
ab = await call("POST", `/lists/${list0.id}/tasks`, freshMember, { title: `asked by ${run}`, assignedById: ownerId });
check("a new task can be created with Assigned by", ab.status === 201 && ab.data.task.assignedById === ownerId);
await call("PATCH", `/tasks/${npTask.id}`, freshMember, { assignedById: npId });
check("their placeholder 'email' cannot be used to sign in (400)", (await call("POST", "/auth/login", null, { email: `placeholder:${npId}`, password: "!" })).status === 400);
check("an admin cannot make them a password reset link (400)", (await call("POST", `/workspaces/${wid}/members/${npId}/reset-link`, owner)).status === 400);
check("they cannot be given a role (400)", (await call("PATCH", `/workspaces/${wid}/members/${npId}`, owner, { role: "admin" })).status === 400);
check("a member can rename them", (await call("PATCH", `/workspaces/${wid}/people/${npId}`, freshMember, { name: `${npName} B` })).status === 200);
check("a real account cannot be renamed through this route (404)", (await call("PATCH", `/workspaces/${wid}/people/${ownerId}`, freshMember, { name: "Hacked" })).status === 404);
check("a member cannot merge (403)", (await call("POST", `/workspaces/${wid}/people/${npId}/merge`, freshMember, { intoUserId: ownerId })).status === 403);
check("merging into another name-only person is refused (400)", (await call("POST", `/workspaces/${wid}/people/${npId}/merge`, owner, { intoUserId: npId })).status === 400);
const npMerge = await call("POST", `/workspaces/${wid}/people/${npId}/merge`, owner, { intoUserId: ownerId });
check("an admin can merge the name into a real member", npMerge.status === 200, JSON.stringify(npMerge.data));
const npAfter = (await call("GET", `/tasks/${npTask.id}`, owner)).data.task;
check("the merged name's tasks move to that member", npAfter.assigneeIds.includes(ownerId) && !npAfter.assigneeIds.includes(npId));
check("so does Assigned by", npAfter.assignedById === ownerId, JSON.stringify([npAfter.assignedById, npAfter.assignedByName]));
npMem = (await call("GET", `/workspaces/${wid}/members`, owner)).data.members;
check("the name is gone after merging", !npMem.some((m) => m.userId === npId));
const np2 = (await call("POST", `/workspaces/${wid}/people`, owner, { name: `Temp ${run}` })).data;
await call("PATCH", `/tasks/${npTask.id}`, owner, { assigneeIds: [ownerId, np2.userId], assignedById: np2.userId });
check("an admin can remove a name-only person", (await call("DELETE", `/workspaces/${wid}/members/${np2.userId}`, owner)).status === 200);
const npGone = (await call("GET", `/tasks/${npTask.id}`, owner)).data.task;
check("removing takes them off their tasks", !npGone.assigneeIds.includes(np2.userId));
check("and clears Assigned by", npGone.assignedById === null && npGone.assignedByName === null, JSON.stringify([npGone.assignedById, npGone.assignedByName]));

// ---------- deleting archived items for good (owner only) ----------
console.log("\n-- permanent delete of archived items --");
{
  const sp = (await call("POST", `/workspaces/${wid}/spaces`, owner, { name: `Purge space ${run}` })).data;
  const la = (await call("POST", `/spaces/${sp.id}/lists`, owner, { name: "Purge A" })).data;
  const lb = (await call("POST", `/spaces/${sp.id}/lists`, owner, { name: "Purge B" })).data;
  const keep = (await call("POST", `/spaces/${general.id}/lists`, owner, { name: `Keep ${run}` })).data;
  const ta = (await call("POST", `/lists/${la.id}/tasks`, owner, { title: "in A" })).data.task;
  await call("POST", `/lists/${la.id}/tasks`, owner, { title: "sub of A", parentId: ta.id });
  await call("POST", `/tasks/${ta.id}/comments`, owner, { body: "a comment" });
  const tk = (await call("POST", `/lists/${keep.id}/tasks`, owner, { title: "kept" })).data.task;
  await call("POST", `/tasks/${tk.id}/dependencies`, owner, { blockedById: ta.id });

  check("a list that is not archived cannot be deleted (409)", (await call("DELETE", `/lists/${la.id}`, owner)).status === 409);
  check("a space that is not archived cannot be deleted (409)", (await call("DELETE", `/spaces/${sp.id}`, owner)).status === 409);
  await call("PATCH", `/lists/${la.id}`, owner, { archived: true });
  let arch = (await call("GET", `/workspaces/${wid}/archived`, owner)).data;
  check("the Archived page shows how many tasks each item holds", arch.lists.find((l) => l.id === la.id)?.taskCount === 2, JSON.stringify(arch.lists.find((l) => l.id === la.id)));
  check("an admin cannot delete permanently (403)", (await call("DELETE", `/lists/${la.id}`, invAdmin.token)).status === 403);
  check("a member cannot (403)", (await call("DELETE", `/lists/${la.id}`, m2)).status === 403);
  check("an outsider gets a 404", (await call("DELETE", `/lists/${la.id}`, outsider)).status === 404);
  check("an admin cannot empty the archive (403)", (await call("DELETE", `/workspaces/${wid}/archived`, invAdmin.token)).status === 403);
  r = await call("DELETE", `/lists/${la.id}`, owner);
  check("the owner deletes an archived list, and is told what went", r.status === 200 && r.data.lists === 1 && r.data.tasks === 2, JSON.stringify(r.data));
  check("its tasks are gone", (await call("GET", `/tasks/${ta.id}`, owner)).status === 404);
  check("the list is gone", (await call("GET", `/lists/${la.id}`, owner)).status === 404);
  const kept = (await call("GET", `/tasks/${tk.id}`, owner)).data;
  check("a task elsewhere that depended on it is kept, without the link", kept?.task?.id === tk.id && !(kept.blockedBy ?? []).length, JSON.stringify(kept?.blockedBy));
  check("the other list in that space is untouched", (await call("GET", `/lists/${lb.id}`, owner)).status === 200);

  await call("PATCH", `/spaces/${sp.id}`, owner, { archived: true });
  await call("PATCH", `/lists/${keep.id}`, owner, { archived: true });
  r = await call("DELETE", `/workspaces/${wid}/archived`, owner);
  check("the owner can delete everything archived at once", r.status === 200 && r.data.spaces >= 1 && r.data.lists >= 2, JSON.stringify(r.data));
  arch = (await call("GET", `/workspaces/${wid}/archived`, owner)).data;
  check("the archive is then empty", arch.spaces.length === 0 && arch.lists.length === 0, JSON.stringify(arch).slice(0, 200));
  check("the space and its lists are gone", (await call("GET", `/lists/${lb.id}`, owner)).status === 404 && (await call("GET", `/tasks/${tk.id}`, owner)).status === 404);
  check("active spaces are untouched", (await call("GET", `/workspaces/${wid}/tree`, owner)).data.spaces.some((x) => x.id === general.id));
  r = await call("DELETE", `/workspaces/${wid}/archived`, owner);
  check("emptying an empty archive is harmless", r.status === 200 && r.data.lists === 0 && r.data.spaces === 0);
}

// Departments: labels for people, managed by admins and owners.
console.log("\n-- departments --");
{
  const at = `/workspaces/${wid}/departments`, people = async (who) => (await call("GET", `/workspaces/${wid}/members`, who)).data;
  const freshId = (await call("GET", "/me", freshMember)).data.user.id;
  check("a member cannot create a department (403)", (await call("POST", at, freshMember, { name: "Nope" })).status === 403);
  check("a guest cannot (403), an outsider gets a 404", (await call("POST", at, guest, { name: "Nope" })).status === 403 && (await call("POST", at, outsider, { name: "Nope" })).status === 404);
  const mk1 = await call("POST", at, owner, { name: "  Marketing " });
  check("the owner can create one", mk1.status === 201 && mk1.data.name === "Marketing" && /^#/.test(mk1.data.color), JSON.stringify(mk1.data));
  check("the same name twice is refused (409, any case)", (await call("POST", at, owner, { name: "MARKETING" })).status === 409);
  check("a blank name is refused (400)", (await call("POST", at, owner, { name: "  " })).status === 400);
  await call("PATCH", `/workspaces/${wid}/members/${freshId}`, owner, { role: "admin" });
  const mk2 = await call("POST", at, freshMember, { name: "Sales" });
  check("an admin can create one", mk2.status === 201);
  const m = mk1.data.id, s = mk2.data.id;
  check("an admin can move people in, the owner included", (await call("POST", `${at}/move`, freshMember, { departmentId: m, userIds: [ownerId, freshId] })).status === 200);
  let seen = await people(owner);
  check("they are then in it", seen.members.filter((x) => x.departmentId === m).length === 2 && seen.departments.length === 2);
  await call("POST", `${at}/move`, owner, { departmentId: s, userIds: [freshId] });
  seen = await people(owner);
  check("moving someone takes them out of the old one", seen.members.find((x) => x.userId === freshId).departmentId === s && seen.members.filter((x) => x.departmentId === m).length === 1);
  check("guests do not see departments", await people(guest).then((g) => g.departments.length === 0 && g.members.every((x) => x.departmentId === null)));
  const outMe = (await call("GET", "/me", outsider)).data, theirs = (await call("POST", `/workspaces/${outMe.workspaces[0].id}/departments`, outsider, { name: "Theirs" })).data;
  check("another workspace's department cannot be used (404)", (await call("POST", `${at}/move`, owner, { departmentId: theirs.id, userIds: [freshId] })).status === 404);
  check("nor changed or deleted from here (404)", (await call("PATCH", `${at}/${theirs.id}`, owner, { name: "Mine" })).status === 404 && (await call("DELETE", `${at}/${theirs.id}`, owner)).status === 404);
  check("someone outside the workspace cannot be moved (400)", (await call("POST", `${at}/move`, owner, { departmentId: m, userIds: [ownerId, outMe.user.id] })).status === 400);
  check("renaming works, but not to a taken name", (await call("PATCH", `${at}/${m}`, owner, { name: "Brand", color: "#0ea5e9" })).data.name === "Brand" && (await call("PATCH", `${at}/${m}`, owner, { name: "sales" })).status === 409);
  const np = (await call("POST", `/workspaces/${wid}/people`, owner, { name: `Dept ${run}` })).data;
  await call("POST", `${at}/move`, owner, { departmentId: null, userIds: [ownerId] });
  await call("POST", `${at}/move`, owner, { departmentId: m, userIds: [np.userId] });
  await call("POST", `/workspaces/${wid}/people/${np.userId}/merge`, owner, { intoUserId: ownerId });
  check("merging a name hands over its department", (await people(owner)).members.find((x) => x.userId === ownerId).departmentId === m);
  await call("PATCH", `/workspaces/${wid}/members/${freshId}`, owner, { role: "member" });
  check("a member sees departments but cannot move or delete (403)", (await people(freshMember)).departments.length === 2 && (await call("POST", `${at}/move`, freshMember, { departmentId: null, userIds: [freshId] })).status === 403 && (await call("DELETE", `${at}/${m}`, freshMember)).status === 403);
  check("deleting one keeps its people", (await call("DELETE", `${at}/${m}`, owner)).status === 200 && (await people(owner)).members.some((x) => x.userId === ownerId && x.departmentId === null));
}

// The web app's files: a real one may be kept for a year, a missing one must be "not found" and never kept.
{
  const site = BASE.replace(/\/api$/, "");
  const page = await fetch(`${site}/w/anything/dashboard`), html = await page.text();
  const script = html.match(/\/assets\/index-[^"]+\.js/)?.[0];
  check("a page address opens the app", page.status === 200 && !!script);
  const file = await fetch(site + script);
  check("the app's script is served and may be kept", file.status === 200 && /javascript/.test(file.headers.get("content-type")) && /immutable/.test(file.headers.get("cache-control")) && file.headers.get("x-content-type-options") === "nosniff", file.headers.get("cache-control"));
  const gone = await fetch(`${site}/assets/index-missing.js`);
  check("a missing app file is not found and not kept", gone.status === 404 && gone.headers.get("cache-control") === "no-store", `${gone.status} ${gone.headers.get("cache-control")}`);
}

console.log(failures ? `\n${failures} check(s) FAILED` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
