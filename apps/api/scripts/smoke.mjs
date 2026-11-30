// End-to-end API smoke test. Start the API first (npm run dev:api), then: node apps/api/scripts/smoke.mjs
const BASE = process.env.BASE ?? "http://localhost:8787/api";
let failures = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  " + extra}`);
  if (!cond) failures++;
};
async function call(method, path, token, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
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
check("list seeded with 4 statuses", statuses.length === 4);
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
const guest = r.data.token;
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
check("guest can read list", r.status === 200 && r.data.tasks.length === 1);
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

console.log(failures ? `\n${failures} check(s) FAILED` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
