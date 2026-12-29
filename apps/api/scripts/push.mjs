// End-to-end checks of push notifications: turning push on, pushes for assignments and mentions, deadline reminders,
// who gets what, and turning push off. It plays the part of the browser: its subscription points at a test host and
// the local server records each push (PUSH_PROVIDER=log) after encrypting it for real.
// Needs `npm run dev:api` (http://localhost:8787) running with the local .dev.vars (VAPID_PRIVATE_JWK set, PUSH_PROVIDER=log).
// Usage: node apps/api/scripts/push.mjs
import { createECDH, randomBytes } from "node:crypto";

const BASE = process.env.BASE ?? "http://localhost:8787/api";
const RUN = Date.now().toString(36);
let failures = 0, passes = 0;
const check = (name, ok, extra = "") => { if (ok) passes++; else failures++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${extra}`}`); };
async function call(method, path, token, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "Content-Type": "application/json", "X-Test-Ip": `push-${RUN}`, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A browser subscription with real keys, so the server can encrypt for it. */
function fakeBrowser(name) {
  const ecdh = createECDH("prime256v1"); ecdh.generateKeys();
  return { endpoint: `https://push.example.test/${name}-${RUN}-${randomBytes(6).toString("hex")}`, keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") }, device: `${name} test device` };
}
/** Pushes are sent just after the request finishes; wait for them to be recorded. */
async function pushesOf(token, want, tries = 30) {
  let list = [];
  for (let i = 0; i < tries; i++) {
    list = (await call("GET", "/dev/pushes", token)).data.pushes ?? [];
    if (list.length >= want) return list;
    await sleep(200);
  }
  return list;
}

// ---------- setup: an owner, two members, a list ----------
const reg = async (who) => (await call("POST", "/auth/register", null, { email: `${who}${RUN}@test.dev`, name: `${who[0].toUpperCase()}${who.slice(1)} Push`, password: "password123", ...(invite ? { inviteToken: invite } : {}) })).data.token;
let invite = null;
const owner = await reg("olive");
check("(setup) owner signs up", !!owner);
const wid = (await call("GET", "/me", owner)).data.workspaces[0].id;
invite = (await call("POST", `/workspaces/${wid}/invites`, owner, { role: "member" })).data.token;
const maya = await reg("maya");
const noah = await reg("noah");
const mayaId = (await call("GET", "/me", maya)).data.user.id, noahId = (await call("GET", "/me", noah)).data.user.id;
check("(setup) two members join", !!maya && !!noah);
const space = (await call("POST", `/workspaces/${wid}/spaces`, owner, { name: `Push ${RUN}` })).data.id;
const listId = (await call("POST", `/spaces/${space}/lists`, owner, { name: "Push list" })).data.id;
const statuses = (await call("GET", `/lists/${listId}`, owner)).data.statuses;
const done = statuses.find((s) => s.category === "done");

// ---------- turning push on ----------
const cfg = await call("GET", "/push/config", maya);
check("the server gives out its public key", cfg.status === 200 && /^[A-Za-z0-9_-]{87}$/.test(cfg.data.publicKey ?? ""), JSON.stringify(cfg.data));
check("signed out, push settings are refused (401)", (await call("GET", "/push/subscriptions", null)).status === 401);
const mayaPhone = fakeBrowser("maya-phone");
let r = await call("POST", "/push/subscriptions", maya, mayaPhone);
check("a member turns push on for a device", r.status === 201, JSON.stringify(r.data));
r = await call("POST", "/push/subscriptions", maya, mayaPhone);
check("turning it on again for the same device is fine", r.status === 201);
let devs = (await call("GET", "/push/subscriptions", maya)).data.devices;
check("the device shows once in their list, with its label", devs.length === 1 && devs[0].device === "maya-phone test device", JSON.stringify(devs));
check("the list does not reveal the endpoint or keys", devs.length === 1 && !JSON.stringify(devs).includes("push.example.test") && !JSON.stringify(devs).includes(mayaPhone.keys.auth));
check("a push service that browsers do not use is refused (400)", (await call("POST", "/push/subscriptions", maya, { ...fakeBrowser("x"), endpoint: "https://evil.example/hook" })).status === 400);
check("an internal address is refused (400)", (await call("POST", "/push/subscriptions", maya, { ...fakeBrowser("x"), endpoint: "https://169.254.169.254/latest" })).status === 400);
check("plain http is refused (400)", (await call("POST", "/push/subscriptions", maya, { ...fakeBrowser("x"), endpoint: "http://push.example.test/x" })).status === 400);
check("malformed keys are refused (400)", (await call("POST", "/push/subscriptions", maya, { ...fakeBrowser("x"), keys: { p256dh: "short", auth: "x" } })).status === 400);
const noahLaptop = fakeBrowser("noah-laptop");
check("another member turns push on", (await call("POST", "/push/subscriptions", noah, noahLaptop)).status === 201);

// ---------- the test button ----------
r = await call("POST", "/push/test", maya);
check("a test push reaches their device", r.status === 200 && r.data.sent === 1, JSON.stringify(r.data));
let mp = await pushesOf(maya, 1);
check("the test push was encrypted and recorded", mp.length === 1 && mp[0].title === "Team PM" && mp[0].bytes > 100, JSON.stringify(mp));

// ---------- a task assigned on creation ----------
r = await call("POST", `/lists/${listId}/tasks`, owner, { title: "Prepare the Q3 report", assigneeIds: [mayaId], dueDate: "2030-05-17" });
const t1 = r.data.task?.id ?? r.data.id;
mp = await pushesOf(maya, 2);
const a1 = mp.find((p) => p.title === "Assigned to you");
check("creating a task for someone pushes it to them", !!a1, JSON.stringify(mp));
check("the push names who assigned it, the task and the due date", !!a1 && a1.body.includes("Olive Push") && a1.body.includes("Prepare the Q3 report") && a1.body.includes("May 17"), a1?.body);
check("the push opens the task", !!a1 && a1.url === `/w/${wid}/l/${listId}?task=${t1}`, a1?.url);
check("the person who assigned it gets nothing", (await pushesOf(owner, 0, 1)).length === 0);
check("people not assigned get nothing", (await pushesOf(noah, 1, 5)).length === 0);

// ---------- assigned later ----------
r = await call("PATCH", `/tasks/${t1}`, owner, { assigneeIds: [mayaId, noahId] });
let np = await pushesOf(noah, 1);
check("adding someone to a task pushes it to them", np.length === 1 && np[0].title === "Assigned to you" && np[0].body.includes("Prepare the Q3 report"), JSON.stringify(np));
await sleep(600);
check("people already on the task are not pushed again", (await pushesOf(maya, 3, 1)).length === 2);

// ---------- assigning yourself ----------
await call("POST", `/lists/${listId}/tasks`, noah, { title: "Noah's own task", assigneeIds: [noahId] });
await sleep(800);
check("assigning yourself pushes nothing", (await pushesOf(noah, 2, 1)).length === 1);

// ---------- mentions ----------
await call("POST", `/tasks/${t1}/comments`, owner, { body: "Can you check this @Maya Push", mentionIds: [mayaId] });
mp = await pushesOf(maya, 3);
check("a mention pushes to the person mentioned", mp.some((p) => p.title === "You were mentioned" && p.body.includes("Olive Push")), JSON.stringify(mp.map((p) => p.title)));
await sleep(500);
check("an ordinary comment does not push to others on the task", (await pushesOf(noah, 2, 1)).length === 1);

// ---------- people without push ----------
r = await call("POST", `/lists/${listId}/tasks`, maya, { title: "For the owner", assigneeIds: [(await call("GET", "/me", owner)).data.user.id] });
check("assigning someone without push on still works", r.status === 201);

// ---------- deadline reminders ----------
const at = new Date(Date.UTC(2031, 2, 10, 9, 0)); // 10 March 2031, 09:00 UTC (after the reminder time)
const d = (offset) => new Date(Date.UTC(2031, 2, 10 + offset)).toISOString().slice(0, 10);
const mk = async (title, dueDate, extra = {}) => (await call("POST", `/lists/${listId}/tasks`, owner, { title, dueDate, assigneeIds: [mayaId], ...extra })).data;
const tTomorrow = await mk(`Tomorrow ${RUN}`, d(1));
const tToday = await mk(`Today ${RUN}`, d(0));
const tLate = await mk(`Late ${RUN}`, d(-1));
await mk(`Later ${RUN}`, d(3));
await mk(`Long overdue ${RUN}`, d(-5));
const tDone = await mk(`Done ${RUN}`, d(0));
await call("PATCH", `/tasks/${tDone.task?.id ?? tDone.id}`, owner, { statusId: done.id });
await pushesOf(maya, 9); // the six assignment pushes (plus the earlier three)
const before = (await pushesOf(maya, 9)).length;
// A workspace in New York gets its reminders from 9:00 New York time: at 09:00 UTC it is only 05:00 there.
check("the test workspace can be set to New York time", (await call("PATCH", `/workspaces/${wid}`, owner, { timezone: "America/New_York" })).status === 200);
const ny = await call("POST", `/dev/push-reminders?at=${at.toISOString()}`, owner);
check("before 9:00 in the workspace's own time zone, no reminders are sent", ny.status === 200 && ny.data.requests === 0, JSON.stringify(ny.data));
check("…and back to India time", (await call("PATCH", `/workspaces/${wid}`, owner, { timezone: "Asia/Kolkata" })).status === 200);
const early = await call("POST", `/dev/push-reminders?at=${new Date(Date.UTC(2031, 2, 10, 2, 0)).toISOString()}`, owner);
check("before the reminder time, no reminders are sent", early.status === 200 && early.data.requests === 0, JSON.stringify(early.data));
r = await call("POST", `/dev/push-reminders?at=${at.toISOString()}`, owner);
check("the reminder run sends to devices", r.status === 200 && r.data.requests >= 3, JSON.stringify(r.data));
mp = (await pushesOf(maya, before + 3)).slice(0, (await pushesOf(maya, 0, 1)).length - before);
const titleOf = (t) => mp.find((p) => p.body.includes(t))?.title;
check("a task due tomorrow gets a \"Due tomorrow\" reminder", titleOf(`Tomorrow ${RUN}`) === "Due tomorrow", JSON.stringify(mp));
check("a task due today gets a \"Due today\" reminder", titleOf(`Today ${RUN}`) === "Due today");
check("a task that became overdue yesterday gets an \"Overdue\" reminder", titleOf(`Late ${RUN}`) === "Overdue");
check("the overdue reminder says when it was due", (mp.find((p) => p.title === "Overdue")?.body ?? "").includes("Mar 9"));
check("a task due in three days gets nothing yet", !titleOf(`Later ${RUN}`));
check("an old overdue task is not reminded every day", !titleOf(`Long overdue ${RUN}`));
check("a finished task gets no reminder", !titleOf(`Done ${RUN}`));
check("reminders open the task", mp.find((p) => p.title === "Due today")?.url === `/w/${wid}/l/${listId}?task=${tToday.task?.id ?? tToday.id}`);
const count = (await pushesOf(maya, 0, 1)).length;
r = await call("POST", `/dev/push-reminders?at=${new Date(at.getTime() + 3600_000).toISOString()}`, owner);
await sleep(300);
check("running again the same day sends nothing twice", (await pushesOf(maya, 0, 1)).length === count, `${count} → ${(await pushesOf(maya, 0, 1)).length}`);
r = await call("POST", `/dev/push-reminders?at=${new Date(at.getTime() + 864e5).toISOString()}`, owner);
mp = (await pushesOf(maya, count + 1)).slice(0, (await pushesOf(maya, 0, 1)).length - count);
check("the next day, tomorrow's task gets its \"Due today\" reminder", mp.some((p) => p.title === "Due today" && p.body.includes(`Tomorrow ${RUN}`)), JSON.stringify(mp));
check("the next day, today's task gets its \"Overdue\" reminder", mp.some((p) => p.title === "Overdue" && p.body.includes(`Today ${RUN}`)));
check("the next day, yesterday's overdue task is not reminded again", !mp.some((p) => p.body.includes(`Late ${RUN}`)));
check("reminders only go to assignees", !(await pushesOf(noah, 2, 1)).some((p) => p.body.includes(`Today ${RUN}`)));
void tTomorrow; void tLate;

// ---------- turning push off ----------
devs = (await call("GET", "/push/subscriptions", maya)).data.devices;
check("someone else cannot remove a member's device", (await call("POST", "/push/subscriptions/remove", noah, { id: devs[0].id })).status === 200 && (await call("GET", "/push/subscriptions", maya)).data.devices.length === 1);
check("removing a device by its id works", (await call("POST", "/push/subscriptions/remove", maya, { id: devs[0].id })).status === 200 && (await call("GET", "/push/subscriptions", maya)).data.devices.length === 0);
const n = (await pushesOf(maya, 0, 1)).length;
await call("PATCH", `/tasks/${t1}`, owner, { assigneeIds: [noahId] });
await call("PATCH", `/tasks/${t1}`, owner, { assigneeIds: [noahId, mayaId] });
await sleep(1000);
check("with push off, nothing more is pushed to them", (await pushesOf(maya, 0, 1)).length === n);
check("the test button says there is nothing to send to", (await call("POST", "/push/test", maya)).data.sent === 0);
check("turning off by endpoint works too", (await call("POST", "/push/subscriptions/remove", noah, { endpoint: noahLaptop.endpoint })).status === 200 && (await call("GET", "/push/subscriptions", noah)).data.devices.length === 0);

// ---------- signing out everywhere ----------
await call("POST", "/push/subscriptions", maya, fakeBrowser("maya-again"));
check("(setup) push is on again", (await call("GET", "/push/subscriptions", maya)).data.devices.length === 1);
await call("POST", "/me/sign-out-everywhere", maya, {});
const mayaBack = (await call("POST", "/auth/login", null, { email: `maya${RUN}@test.dev`, password: "password123" })).data.token;
check("signing out of all devices turns push off on all of them", !!mayaBack && (await call("GET", "/push/subscriptions", mayaBack)).data.devices?.length === 0);

// ---------- a shared browser ----------
const shared = fakeBrowser("shared");
await call("POST", "/push/subscriptions", noah, shared);
await call("POST", "/push/subscriptions", owner, shared);
check("a browser belongs to whoever turned push on last", (await call("GET", "/push/subscriptions", noah)).data.devices.length === 0 && (await call("GET", "/push/subscriptions", owner)).data.devices.length === 1);

// ---------- "check again on" for a task on hold ----------
const held = await mk(`Held ${RUN}`, d(-1));
const heldId = held.task?.id ?? held.id;
await call("PATCH", `/tasks/${heldId}`, owner, { statusId: "on_hold", reason: "Waiting for approval", checkOn: "2031-03-15" });
await call("POST", "/dev/daily?at=2031-03-15T04:00:00.000Z", owner);
for (let i = 0; i < 4; i++) await call("POST", `/tasks/${heldId}/comments`, owner, { body: `note ${i}` }); // pushes go out after a change that notifies someone, 60 at a time (or every 10 minutes)
const again = (await pushesOf(owner, 1)).find((p) => p.title === "Time to check again");
check("a task on hold is pushed on its check-again day, with the reason", again?.body.includes("Waiting for approval") && again.url.includes(heldId), JSON.stringify(again));

console.log(failures ? `\n${failures} check(s) FAILED, ${passes} passed` : `\nAll ${passes} checks passed`);
process.exit(failures ? 1 : 0);
