// End-to-end checks of repeating tasks on chosen days: weekly on chosen weekdays, monthly on a chosen day of the month.
// Needs `npm run dev:api` (http://localhost:8787) running with the local .dev.vars and migrations applied.
// Usage: node apps/api/scripts/repeat.mjs
const BASE = process.env.BASE ?? "http://localhost:8787/api";
const RUN = Date.now().toString(36);
let failures = 0, passes = 0;
const check = (name, ok, extra = "") => { if (ok) passes++; else failures++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${extra}`}`); };
async function call(method, path, token, body) {
  const res = await fetch(BASE + path, {
    method, signal: AbortSignal.timeout(15000), body: body ? JSON.stringify(body) : undefined,
    headers: { "Content-Type": "application/json", "X-Test-Ip": `repeat-${RUN}`, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

const owner = (await call("POST", "/auth/register", null, { email: `rita${RUN}@test.dev`, name: "Rita Repeat", password: "password123" })).data.token;
const wid = (await call("GET", "/me", owner)).data.workspaces[0].id;
const sid = (await call("POST", `/workspaces/${wid}/spaces`, owner, { name: "Routines" })).data.id;
const lid = (await call("POST", `/spaces/${sid}/lists`, owner, { name: "Chores" })).data.id;
const statuses = (await call("GET", `/lists/${lid}`, owner)).data.statuses;
const done = statuses.find((s) => s.category === "done").id;
const mk = async (title, extra = {}) => { const r = await call("POST", `/lists/${lid}/tasks`, owner, { title: `${title} ${RUN}`, ...extra }); return r.data.task?.id ?? r.data.id; };
const get = async (id) => (await call("GET", `/tasks/${id}`, owner)).data.task;
const patch = (id, b) => call("PATCH", `/tasks/${id}`, owner, b);
const finish = async (id) => (await patch(id, { statusId: done })).data.spawnedId;
check("(setup) workspace and list", !!owner && !!lid);

// ---------- weekly on chosen weekdays (2030-12-02 is a Monday) ----------
const w = await mk("Standup notes", { dueDate: "2030-12-02" });
let r = await patch(w, { recurrence: "weekly", repeatWeekdays: [3, 1] });
let t = await get(w);
check("a weekly task can repeat on chosen weekdays", r.status === 200 && JSON.stringify(t.repeatWeekdays) === "[1,3]", JSON.stringify(r.data));
let next = await get(await finish(w));
check("finishing Monday's copy schedules Wednesday", next.dueDate === "2030-12-04" && next.recurrence === "weekly");
check("…and the next copy keeps the chosen days", JSON.stringify(next.repeatWeekdays) === "[1,3]");
next = await get(await finish(next.id));
check("finishing Wednesday's copy schedules next Monday", next.dueDate === "2030-12-09");
r = await patch(next.id, { repeatWeekdays: [5] });
check("the days can be changed on their own", r.status === 200 && JSON.stringify((await get(next.id)).repeatWeekdays) === "[5]");
next = await get(await finish(next.id));
check("…then the next copy follows the new day (Mon -> Fri)", next.dueDate === "2030-12-13");

// ---------- monthly on a chosen day ----------
const m = await mk("Pay rent", { dueDate: "2031-01-31" });
r = await patch(m, { recurrence: "monthly", repeatMonthDay: 31 });
check("a monthly task can repeat on a chosen day", r.status === 200 && (await get(m)).repeatMonthDay === 31);
next = await get(await finish(m));
check("the 31st falls on Feb 28 in February", next.dueDate === "2031-02-28" && next.repeatMonthDay === 31);
next = await get(await finish(next.id));
check("…and goes back to the 31st in March (no drift)", next.dueDate === "2031-03-31");
const last = await mk("Month-end report", { dueDate: "2031-04-30" });
await patch(last, { recurrence: "monthly", repeatMonthDay: -1 });
next = await get(await finish(last));
check("'last day of the month' goes Apr 30 -> May 31", next.dueDate === "2031-05-31" && next.repeatMonthDay === -1);
const fifth = await mk("Invoices", { dueDate: "2031-01-20" });
await patch(fifth, { recurrence: "monthly", repeatMonthDay: 5 });
next = await get(await finish(fifth));
check("a chosen day other than the due date's is used for the next copy (Jan 20 -> Feb 5)", next.dueDate === "2031-02-05");

// ---------- start dates keep their distance ----------
const s = await mk("Prep and present", { dueDate: "2030-12-04" });
await patch(s, { startDate: "2030-12-02", recurrence: "weekly", repeatWeekdays: [3] });
next = await get(await finish(s));
check("the start date moves with the due date", next.dueDate === "2030-12-11" && next.startDate === "2030-12-09");

// ---------- tasks set up before this keep working ----------
const old = await mk("Old weekly", { dueDate: "2030-12-05" });
await patch(old, { recurrence: "weekly" });
t = await get(old);
check("a weekly task with no chosen days has none", t.repeatWeekdays === null);
check("…and still repeats a week later", (await get(await finish(old))).dueDate === "2030-12-12");
const oldM = await mk("Old monthly", { dueDate: "2030-12-15" });
await patch(oldM, { recurrence: "monthly" });
check("a monthly task with no chosen day repeats on its due date's day", (await get(await finish(oldM))).dueDate === "2031-01-15");

// ---------- switching kinds clears the other kind's days ----------
const sw = await mk("Switcher", { dueDate: "2030-12-02" });
await patch(sw, { recurrence: "weekly", repeatWeekdays: [1, 2] });
await patch(sw, { recurrence: "monthly", repeatMonthDay: 2 });
t = await get(sw);
check("switching weekly -> monthly drops the weekdays", t.repeatWeekdays === null && t.repeatMonthDay === 2);
await patch(sw, { recurrence: null });
t = await get(sw);
check("turning repeat off clears the chosen day", t.recurrence === null && t.repeatMonthDay === null && t.repeatWeekdays === null);

// ---------- bad input is refused ----------
const bad = await mk("Bad", { dueDate: "2030-12-02" });
await patch(bad, { recurrence: "daily" });
check("weekdays on a daily task are refused (400)", (await patch(bad, { repeatWeekdays: [1] })).status === 400);
check("a day of the month on a daily task is refused (400)", (await patch(bad, { repeatMonthDay: 3 })).status === 400);
await patch(bad, { recurrence: "weekly" });
check("weekday 7 is refused (400)", (await patch(bad, { repeatWeekdays: [7] })).status === 400);
check("an empty set of weekdays is refused (400)", (await patch(bad, { repeatWeekdays: [] })).status === 400);
await patch(bad, { recurrence: "monthly" });
check("day 0 is refused (400)", (await patch(bad, { repeatMonthDay: 0 })).status === 400);
check("day 32 is refused (400)", (await patch(bad, { repeatMonthDay: 32 })).status === 400);
check("a day of the month that is not a whole number is refused (400)", (await patch(bad, { repeatMonthDay: 1.5 })).status === 400);
check("duplicated weekdays are stored once", (await patch(bad, { recurrence: "weekly", repeatWeekdays: [2, 2, 4] })).status === 200 && JSON.stringify((await get(bad)).repeatWeekdays) === "[2,4]");

// ---------- the change shows in the task's activity ----------
const act = (await call("GET", `/tasks/${w}/activity`, owner)).data;
const events = act.activity ?? act.events ?? act;
check("the activity records the chosen days", JSON.stringify(events).includes("repeatWeekdays"));

// ---------- repeat until, and one next copy only ----------
const u = await mk("Weekly report", { dueDate: "2031-01-02" });
check("repeat until needs a repeating task (400)", (await patch(u, { repeatUntil: "2031-01-09" })).status === 400);
r = await patch(u, { recurrence: "weekly", repeatWeekdays: [4], repeatUntil: "2031-01-09" });
check("a repeat can have an end date", r.status === 200 && r.data.task.repeatUntil === "2031-01-09", JSON.stringify(r.data));
check("it cannot end before the due date (400)", (await patch(u, { repeatUntil: "2031-01-01" })).status === 400);
const u2 = await finish(u);
check("the next copy keeps the end date, and the first points to it", (await get(u2)).repeatUntil === "2031-01-09" && (await get(u)).repeatNextId === u2);
await patch(u, { statusId: statuses[0].id });
check("reopening and finishing again does not create a second copy", (await finish(u)) === null);
check("nothing is created after the end date", (await finish(u2)) === null);
await patch(u, { statusId: statuses[0].id });
await call("DELETE", `/tasks/${u2}`, owner);
t = await get(u);
check("deleting the next copy lets the open one before it carry on", t.recurrence === "weekly" && t.repeatNextId === null && t.repeatUntil === "2031-01-09");
const u3 = await finish(u);
await call("DELETE", `/tasks/${u3}`, owner);
check("deleting it when the one before is done ends the repeat", !!u3 && (await get(u)).recurrence === null);

console.log(failures ? `\n${failures} check(s) FAILED, ${passes} passed` : `\nAll ${passes} checks passed`);
process.exit(failures ? 1 : 0);
