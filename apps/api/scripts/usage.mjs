// End-to-end checks of the owner's Usage page: who may see it, and what counts as using the app.
// Needs `npm run dev:api` (http://localhost:8787) running with the local .dev.vars and migrations applied.
// Usage: node apps/api/scripts/usage.mjs
const BASE = process.env.BASE ?? "http://localhost:8787/api";
const RUN = Date.now().toString(36);
let failures = 0, passes = 0;
const check = (name, ok, extra = "") => { if (ok) passes++; else failures++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${typeof extra === "string" ? extra : JSON.stringify(extra)}`}`); };
async function call(method, path, token, body) {
  const res = await fetch(BASE + path, {
    method, signal: AbortSignal.timeout(15000), body: body ? JSON.stringify(body) : undefined,
    headers: { "Content-Type": "application/json", "X-Test-Ip": `usage-${RUN}`, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  const text = await res.text();
  let data = {}; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
const password = "password123";
const reg = async (who, invite) => (await call("POST", "/auth/register", null, { email: `${who}${RUN}@test.dev`, name: `${who[0].toUpperCase()}${who.slice(1)} Usage`, password, ...(invite ? { inviteToken: invite } : {}) })).data.token;
const soon = () => new Promise((r) => setTimeout(r, 700)); // sign-ins are counted just after the reply

const owner = await reg("uma"), me = (await call("GET", "/me", owner)).data, wid = me.workspaces[0].id;
const invite = async (role) => (await call("POST", `/workspaces/${wid}/invites`, owner, { role })).data.token;
const admin = await reg("ada", await invite("admin")), member = await reg("max", await invite("member")), guest = await reg("gus", await invite("guest"));
await call("POST", `/workspaces/${wid}/placeholders`, owner, { name: "Paper Person" });
const outsider = await reg("oli");
await soon();
const usage = async () => (await call("GET", `/workspaces/${wid}/usage`, owner)).data;
const person = (d, n) => d.people.find((p) => p.name.startsWith(n));

for (const [who, t, want] of [["an admin", admin, 403], ["a member", member, 403], ["a guest", guest, 403], ["someone from another workspace", outsider, 404], ["nobody signed in", null, 401]]) {
  const r = await call("GET", `/workspaces/${wid}/usage`, t);
  check(`${who} cannot see the usage page (${want})`, r.status === want, r.status);
}
check("someone from another workspace cannot be counted here", (await call("POST", `/workspaces/${wid}/seen`, outsider)).status === 404);
let d = await usage();
check("new accounts count as signed in today", d.signedInToday === 4, d.signedInToday);
check("the team leaves out people added by name only", d.team === 4 && !person(d, "Paper"), d.people);
check("30 days are shown, ending today", d.days.length === 30 && d.days.at(-1).date === d.today);
check("nobody has a visit before the app says it is open", d.people.every((p) => p.visits7 === 0), d.people);

await call("GET", `/workspaces/${wid}/timer`, guest); await call("GET", `/workspaces/${wid}/tree`, guest);
check("background loading is not a visit", person(await usage(), "Gus").visits7 === 0);
check("opening the app is recorded", (await call("POST", `/workspaces/${wid}/seen`, guest)).status === 200);
await call("POST", `/workspaces/${wid}/seen`, guest);
d = await usage();
check("saying it twice in a row is still one visit, and works for guests", person(d, "Gus").visits7 === 1 && !!person(d, "Gus").lastActive, person(d, "Gus"));
check("opens are counted per day", d.days.at(-1).opened >= 1 && d.trackedSince === d.today, d.days.at(-1));

await call("POST", "/auth/login", null, { email: `max${RUN}@test.dev`, password }); await soon();
check("signing in again on the same day counts the person once", (await usage()).signedInToday === 4);
await call("POST", "/auth/login", null, { email: `max${RUN}@test.dev`, password: "wrong-password" }); await soon();
check("a wrong password changes nothing", (await usage()).signedInToday === 4);

const sid = (await call("POST", `/workspaces/${wid}/spaces`, owner, { name: "Vendors" })).data.id;
const lid = (await call("POST", `/spaces/${sid}/lists`, owner, { name: "Courses" })).data.id;
const done = (await call("GET", `/lists/${lid}`, owner)).data.statuses.find((s) => s.category === "done").id;
const mk = async (title, extra = {}) => (await call("POST", `/lists/${lid}/tasks`, member, { title, ...extra })).data.task.id;
const a = await mk("Alpha"), b = await mk("Beta");
await call("PATCH", `/tasks/${a}`, member, { statusId: done });
await call("PATCH", `/tasks/${b}`, admin, { description: "SECRET-DETAIL" });
await call("POST", `/tasks/${b}/comments`, admin, { body: "Looks good" });
d = await usage();
const did = (k) => d.doing.find((x) => x.kind === k);
check("creating, finishing, updating and commenting are told apart", did("created")?.count === 2 && did("finished")?.count === 1 && did("updated")?.count === 1 && did("commented")?.count === 1, d.doing);
check("changes are counted per person", person(d, "Max").changes7 === 3 && person(d, "Ada").changes7 === 2, d.people);
const lines = d.recent.map((e) => `${e.name} ${e.text} ${e.target ?? ""}`.trim());
check("recent activity reads as sentences, grouped", lines.includes("Max Usage created 2 tasks") && lines.includes("Max Usage finished Alpha") && lines.includes("Ada Usage commented on Beta"), lines);
check("a line about one task says where to open it", d.recent.find((e) => e.text === "finished")?.taskId === a && d.recent.find((e) => e.text === "finished")?.listId === lid);
check("what was typed into a task is never sent along", !JSON.stringify(d).includes("SECRET-DETAIL"));

const before = person(d, "Max").changes7;
const r = await mk("Weekly report", { dueDate: d.today });
await call("PATCH", `/tasks/${r}`, member, { recurrence: "daily" });
await call("PATCH", `/tasks/${r}`, member, { statusId: done });
d = await usage();
check("the next copy of a repeating task is not counted as someone's work", person(d, "Max").changes7 === before + 3, person(d, "Max"));
await call("DELETE", `/tasks/${b}`, member);
d = await usage();
check("a deleted task keeps its name in the activity, without a link", d.recent.some((e) => e.text === "deleted" && e.target === "Beta" && e.taskId === null), d.recent[0]);

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
