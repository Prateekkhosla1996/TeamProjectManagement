// End-to-end checks of Delayed, On hold and Closed, each with a one-line reason, for tasks and for whole projects.
// Needs `npm run dev:api` (http://localhost:8787) running with the local .dev.vars and migrations applied.
// Usage: node apps/api/scripts/states.mjs
const BASE = process.env.BASE ?? "http://localhost:8787/api";
const RUN = Date.now().toString(36);
let failures = 0, passes = 0;
const check = (name, ok, extra = "") => { if (ok) passes++; else failures++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${typeof extra === "string" ? extra : JSON.stringify(extra)}`}`); };
async function call(method, path, token, body) {
  const res = await fetch(BASE + path, {
    method, signal: AbortSignal.timeout(15000), body: body ? JSON.stringify(body) : undefined,
    headers: { "Content-Type": "application/json", "X-Test-Ip": `states-${RUN}`, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  const text = await res.text();
  let data = {}; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
const TZ = "Asia/Kolkata";
const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: TZ });
/** 9:05 in the morning in India, some days from today. */
const morning = (n) => encodeURIComponent(`${day(n)}T03:35:00.000Z`);

const reg = async (who, invite) => (await call("POST", "/auth/register", null, { email: `${who}${RUN}@test.dev`, name: `${who[0].toUpperCase()}${who.slice(1)} State`, password: "password123", ...(invite && { inviteToken: invite }) })).data.token;
const owner = await reg("ona");
const me = (await call("GET", "/me", owner)).data, wid = me.workspaces[0].id, ownerId = me.user.id;
await call("PATCH", `/workspaces/${wid}`, owner, { timezone: TZ });
const member = await reg("mina", (await call("POST", `/workspaces/${wid}/invites`, owner, { role: "member" })).data.token);
const minaId = (await call("GET", "/me", member)).data.user.id;
const sid = (await call("POST", `/workspaces/${wid}/spaces`, owner, { name: "Vendors" })).data.id;
const lid = (await call("POST", `/spaces/${sid}/lists`, owner, { name: "Courses" })).data.id;
const statuses = (await call("GET", `/lists/${lid}`, owner)).data.statuses;
const by = (n) => statuses.find((s) => s.name === n).id;
const mk = async (title, extra = {}) => (await call("POST", `/lists/${lid}/tasks`, owner, { title, ...extra })).data.task?.id;
const get = async (id) => (await call("GET", `/tasks/${id}`, owner)).data.task;
const patch = (id, b, who = member) => call("PATCH", `/tasks/${id}`, who, b);
const dash = async () => (await call("GET", `/workspaces/${wid}/dashboard`, owner)).data;
const mine = async () => (await call("GET", `/workspaces/${wid}/my-tasks`, member)).data;
const inbox = async (who = member) => (await call("GET", `/workspaces/${wid}/notifications`, who)).data.notifications;
const daily = async (n) => { const r = await call("POST", `/dev/daily?at=${morning(n)}`, owner); if (r.status >= 400) console.log("daily", r); };
check("(setup) workspace, member and list", !!owner && !!minaId && !!lid);

// ---------- a reason is needed, on one line ----------
const t1 = await mk("Late course", { dueDate: day(-3), assigneeIds: [minaId] });
await patch(t1, { statusId: by("In Progress") });
for (const s of ["delayed", "on_hold", "closed"]) {
  check(`${s} without a reason is refused (400)`, (await patch(t1, { statusId: s })).status === 400);
  check(`${s} with only spaces is refused (400)`, (await patch(t1, { statusId: s, reason: "  \n " })).status === 400);
  check(`${s} with 121 characters is refused (400)`, (await patch(t1, { statusId: s, reason: "x".repeat(121) })).status === 400);
  check(`a task cannot be created as ${s} (400)`, (await call("POST", `/lists/${lid}/tasks`, owner, { title: "x", statusId: s })).status === 400);
}
check("a reason without one of the three is refused (400)", (await patch(t1, { reason: "why" })).status === 400);
check("a check-again date is only for On hold (400)", (await patch(t1, { statusId: "closed", reason: "x", checkOn: day(2) })).status === 400);
check("a check-again date in the past is refused (400)", (await patch(t1, { statusId: "on_hold", reason: "x", checkOn: day(-1) })).status === 400);

// ---------- delayed: goes on, still late ----------
let r = await patch(t1, { statusId: "delayed", reason: "Vendor sent\nfiles   late" });
let t = r.data.task;
check("a member can mark a task as delayed, on one line", r.status === 200 && t.statusId === "delayed" && t.state.reason === "Vendor sent files late" && t.state.byName === "Mina State", r.data);
let d = await dash();
check("a delayed task still counts as overdue", d.overdue === 1 && d.stopped.delayed === 1 && d.openTasks === 1, { o: d.overdue, s: d.stopped });
check("…and is shown with its reason", d.stopped.tasks[0]?.reason === "Vendor sent files late" && d.byStatus.some((s) => s.name === "Delayed" && s.count === 1));
r = await patch(t1, { statusId: "delayed", reason: "New date agreed", dueDate: day(-2) });
check("a new due date can be set with it", r.data.task.dueDate === day(-2) && r.data.task.state.reason === "New date agreed");

// ---------- on hold: open, not late, no reminders ----------
r = await patch(t1, { statusId: "on_hold", reason: "Waiting for vendor approval", checkOn: day(2) });
check("on hold with a day to check again", r.data.task.statusId === "on_hold" && r.data.task.standing === "on_hold" && r.data.task.state.checkOn === day(2), r.data);
d = await dash();
check("on hold: still open, not overdue, no decision needed", d.openTasks === 1 && d.overdue === 0 && d.stopped.onHold === 1 && d.decisions.items.length === 0 && d.load[0].overdue === 0, { d: d.decisions, l: d.load });
check("…and still in My Tasks", (await mine()).tasks.some((x) => x.id === t1 && x.standing === "on_hold"));
const sub = await mk("Late subtask", { parentId: t1, dueDate: day(-1), assigneeIds: [minaId] });
await patch(sub, { assigneeIds: [minaId], dueDate: day(-1) });
check("a subtask of it is paused too", (await get(sub)).standing === "on_hold" && (await dash()).overdue === 0);
await daily(0);
check("no overdue reminder while on hold", !(await inbox()).some((n) => n.type === "overdue"));
await daily(2);
let n = (await inbox()).filter((x) => x.type === "check_again");
check("on the chosen day the person gets one reminder", n.length === 1 && n[0].taskId === t1, n);
await daily(2);
check("…only once", (await inbox()).filter((x) => x.type === "check_again").length === 1);
r = await patch(t1, { statusId: by("In Progress") });
check("starting again clears the reason and brings back its status", r.data.task.state === null && r.data.task.standing === null && r.data.task.statusId === by("In Progress") && (await dash()).overdue === 2);
const ev = (await call("GET", `/tasks/${t1}/activity`, owner)).data.events;
check("old reasons stay in the history", ["Vendor sent files late", "Waiting for vendor approval"].every((x) => JSON.stringify(ev).includes(x)));

// ---------- closed ----------
r = await patch(t1, { statusId: "closed", reason: "Vendor cancelled" });
d = await dash();
check("closed: not open, not completed, subtask leaves too", r.data.task.completedAt === null && d.openTasks === 0 && d.overdue === 0 && d.completedLast7 === 0 && d.stopped.closedLast30 === 1, { o: d.openTasks, c: d.completedLast7, s: d.stopped });
check("…and gone from My Tasks", !(await mine()).tasks.some((x) => x.id === t1 || x.id === sub));
const csv = (await call("GET", `/workspaces/${wid}/export.csv`, owner)).data;
check("the export has the status and the reason", typeof csv === "string" && /Late course.*,Closed,.*Vendor cancelled/.test(csv), String(csv).slice(0, 400));
await patch(t1, { statusId: by("Done") });
check("a closed task can be finished after all", !!(await get(t1)).completedAt && (await get(t1)).state === null);
await patch(t1, { statusId: "on_hold", reason: "Came back" });
check("a finished task put on hold is open again", (await get(t1)).completedAt === null && (await get(t1)).statusId === "on_hold");
await call("DELETE", `/tasks/${t1}`, owner);

// ---------- blocked by a closed task ----------
const a = await mk("Blocker"), b = await mk("Waiting");
await call("POST", `/tasks/${b}/dependencies`, owner, { blockedById: a });
const before = (await get(b)).blockedCount;
await patch(a, { statusId: "closed", reason: "Not needed" });
check("a closed task no longer blocks others", before === 1 && (await get(b)).blockedCount === 0, before);

// ---------- repeating ----------
const rep = async () => { const id = await mk("Weekly", { dueDate: day(1), assigneeIds: [minaId] }); await patch(id, { recurrence: "weekly" }); return id; };
const w1 = await rep();
r = await patch(w1, { statusId: "closed", reason: "Holiday", onClose: "next" });
check("closing a repeating task can skip only this one", !!r.data.spawnedId && (await get(r.data.spawnedId)).dueDate === day(8) && (await get(r.data.spawnedId)).state === null, r.data);
const w2 = await rep();
r = await patch(w2, { statusId: "closed", reason: "No longer needed", onClose: "stop" });
check("…or stop the repeat", !r.data.spawnedId && r.data.task.recurrence === null, r.data);

// ---------- whole projects ----------
const p1 = await mk("In project", { dueDate: day(-5), assigneeIds: [minaId] });
for (const [kind, path] of [["list", `/lists/${lid}`], ["space", `/spaces/${sid}`]]) {
  check(`a member cannot put a ${kind} on hold (403)`, (await call("PATCH", path, member, { state: "on_hold", reason: "x" })).status === 403);
  check(`a ${kind} needs a reason (400)`, (await call("PATCH", path, owner, { state: "on_hold" })).status === 400);
  check(`a member can still rename the ${kind}`, (await call("PATCH", path, member, { name: kind === "list" ? "Courses" : "Vendors" })).status === 200);
  await call("PATCH", path, owner, { state: "delayed", reason: "Contract is late" });
  d = await dash();
  check(`a delayed ${kind}: its tasks count as usual`, d.overdue === 1 && d.stopped.projects[0]?.reason === "Contract is late", d.stopped.projects);
  await call("PATCH", path, owner, { state: "on_hold", reason: "Budget is frozen" });
  d = await dash(); t = await get(p1);
  check(`a ${kind} on hold: tasks keep their status but are not late`, d.overdue === 0 && t.standing === "on_hold" && t.state === null && t.statusId === by("To Do"), { o: d.overdue, t });
  if (kind === "space") check("…and Project health says so", d.health[0]?.state === "on_hold" && d.health[0].reason === "Budget is frozen", d.health);
  await daily(0);
  check("…and no reminder is sent", !(await inbox()).some((x) => x.type === "overdue"));
  await call("PATCH", path, owner, { state: "closed", reason: "Vendor left" });
  d = await dash();
  check(`a closed ${kind}: its tasks leave open work`, d.openTasks === 0 && !(await mine()).tasks.length && d.stopped.projects[0]?.state === "closed", { o: d.openTasks });
  const tree = (await call("GET", `/workspaces/${wid}/tree`, member)).data.spaces.find((s) => s.id === sid);
  const shown = kind === "space" ? tree.state : tree.lists[0].state;
  check("everyone can read why, who and when", shown?.reason === "Vendor left" && shown.byName === "Ona State" && !!shown.at, shown);
  await call("PATCH", path, owner, { state: null });
  d = await dash();
  check(`starting the ${kind} again puts everything back`, d.overdue === 1 && (await get(p1)).standing === null, d.overdue);
}
await daily(0);
check("reminders are back afterwards", (await inbox()).some((x) => x.type === "overdue" && x.taskId === p1));

// ---------- nothing else can set them without a reason ----------
r = await call("POST", `/lists/${lid}/import`, owner, { rows: [{ title: "Old ClickUp task", status: "closed" }] });
const imported = (await call("GET", `/lists/${lid}`, owner)).data.tasks.find((x) => x.title === "Old ClickUp task");
check("a file's closed tasks are imported as Done", !!imported?.completedAt, { s: r.status, d: r.data, imported });
check("an automation cannot set them (400)", (await call("POST", `/lists/${lid}/automations`, owner, { name: "x", triggerType: "task_created", actionType: "set_status", actionValue: "closed" })).status === 400);
check("they cannot be edited or deleted", (await call("PATCH", "/statuses/closed", owner, { name: "x" })).status === 404 && (await call("DELETE", "/statuses/on_hold", owner)).status === 404);

console.log(failures ? `\n${failures} check(s) FAILED, ${passes} passed` : `\nAll ${passes} checks passed`);
process.exit(failures ? 1 : 0);
