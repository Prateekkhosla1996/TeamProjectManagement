// End-to-end checks of the My Tasks person filter: admins and owners can see anyone's tasks, everyone's, or unassigned
// ones; members and guests only ever see their own.
// Needs `npm run dev:api` (http://localhost:8787) running with the local .dev.vars.
// Usage: node apps/api/scripts/team-tasks.mjs
const BASE = process.env.BASE ?? "http://localhost:8787/api";
const RUN = Date.now().toString(36);
let failures = 0, passes = 0;
const check = (name, ok, extra = "") => { if (ok) passes++; else failures++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${extra}`}`); };
async function call(method, path, token, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "Content-Type": "application/json", "X-Test-Ip": `team-${RUN}`, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

// ---------- setup: owner, admin, two members, a guest, an outsider ----------
let invite = null;
const reg = async (who) => (await call("POST", "/auth/register", null, { email: `${who}${RUN}@test.dev`, name: `${who} Team`, password: "password123", ...(invite ? { inviteToken: invite } : {}) })).data.token;
const owner = await reg("olive");
const wid = (await call("GET", "/me", owner)).data.workspaces[0].id;
const join = async (who, role) => { invite = (await call("POST", `/workspaces/${wid}/invites`, owner, { role })).data.token; const t = await reg(who); invite = null; return t; };
const admin = await join("ada", "admin");
const maya = await join("maya", "member");
const noah = await join("noah", "member");
const gus = await join("gus", "guest");
const outsider = await reg("otto");
const idOf = async (t) => (await call("GET", "/me", t)).data.user.id;
const [ownerId, adminId, mayaId, noahId, gusId] = await Promise.all([owner, admin, maya, noah, gus].map(idOf));
check("(setup) everyone signs up", [owner, admin, maya, noah, gus, outsider].every(Boolean));

const sA = (await call("POST", `/workspaces/${wid}/spaces`, owner, { name: "Sales" })).data.id;
const sB = (await call("POST", `/workspaces/${wid}/spaces`, owner, { name: "Ops" })).data.id;
const lA = (await call("POST", `/spaces/${sA}/lists`, owner, { name: "Deals" })).data.id;
const lB = (await call("POST", `/spaces/${sB}/lists`, owner, { name: "Runbook" })).data.id;
const done = (await call("GET", `/lists/${lA}`, owner)).data.statuses.find((s) => s.category === "done");
const mk = async (lid, title, assigneeIds = [], extra = {}) => { const r = await call("POST", `/lists/${lid}/tasks`, owner, { title: `${title} ${RUN}`, assigneeIds, ...extra }); return r.data.task?.id ?? r.data.id; };
const tMaya1 = await mk(lA, "Maya deal", [mayaId], { dueDate: "2031-01-10" });
const tMaya2 = await mk(lB, "Maya runbook", [mayaId]);
const tNoah = await mk(lB, "Noah runbook", [noahId], { dueDate: "2031-01-05" });
const tBoth = await mk(lA, "Shared deal", [mayaId, noahId]);
const tNone = await mk(lB, "Nobody's job");
const tDone = await mk(lA, "Maya closed", [mayaId]);
await call("PATCH", `/tasks/${tDone}`, owner, { statusId: done.id });
const lArch = (await call("POST", `/spaces/${sA}/lists`, owner, { name: "Old deals" })).data.id;
const tArch = await mk(lArch, "Archived work", [mayaId]);
await call("PATCH", `/lists/${lArch}`, owner, { archived: true });
const ids = (r) => (r.data.tasks ?? []).map((t) => t.id);
const has = (r, ...want) => want.every((id) => ids(r).includes(id));
const lacks = (r, ...nope) => nope.every((id) => !ids(r).includes(id));
const path = (who) => `/workspaces/${wid}/my-tasks${who ? `?who=${encodeURIComponent(who)}` : ""}`;

// ---------- default: your own tasks ----------
let r = await call("GET", path(), maya);
check("by default a member sees their own open tasks", r.status === 200 && has(r, tMaya1, tMaya2, tBoth) && lacks(r, tNoah, tNone));
check("finished tasks are listed as completed, not open", lacks(r, tDone) && r.data.completed.some((t) => t.id === tDone));
check("tasks in archived lists are left out", lacks(r, tArch));

// ---------- admins and owners ----------
for (const [label, tok] of [["owner", owner], ["admin", admin]]) {
  r = await call("GET", path(mayaId), tok);
  check(`the ${label} can see one member's tasks`, r.status === 200 && has(r, tMaya1, tMaya2, tBoth) && lacks(r, tNoah, tNone), JSON.stringify(r.data).slice(0, 200));
  r = await call("GET", path("all"), tok);
  check(`the ${label} can see everyone's open tasks, across spaces`, r.status === 200 && has(r, tMaya1, tMaya2, tNoah, tBoth, tNone) && lacks(r, tDone, tArch));
  check(`…each task once, even with two assignees (${label})`, ids(r).filter((x) => x === tBoth).length === 1);
  check(`…with their assignees, list and status names (${label})`, r.data.tasks.find((t) => t.id === tBoth)?.assigneeIds.length === 2 && r.data.listNames[lA] === "Deals" && Object.keys(r.data.statusNames ?? {}).length > 0);
  r = await call("GET", path("unassigned"), tok);
  check(`the ${label} can see unassigned tasks`, r.status === 200 && has(r, tNone) && lacks(r, tMaya1, tNoah, tBoth));
}
r = await call("GET", path("all"), owner);
check("everyone's tasks come soonest-due first", ids(r).indexOf(tNoah) < ids(r).indexOf(tMaya1) && ids(r).indexOf(tMaya1) < ids(r).indexOf(tNone));
check("everyone's completed tasks are included", r.data.completed.some((t) => t.id === tDone));
check("the owner can see a guest's tasks", (await call("GET", path(gusId), owner)).status === 200);
check("…and their own by id", (await call("GET", path(ownerId), owner)).status === 200);
check("someone outside the workspace is refused (404)", (await call("GET", path(await idOf(outsider)), owner)).status === 404);
check("a made-up person is refused (404)", (await call("GET", path("not-a-person"), owner)).status === 404);

// ---------- members and guests only see their own ----------
check("a member cannot see another member's tasks (403)", (await call("GET", path(noahId), maya)).status === 403);
check("a member cannot see everyone's tasks (403)", (await call("GET", path("all"), maya)).status === 403);
check("a member cannot see unassigned tasks this way (403)", (await call("GET", path("unassigned"), maya)).status === 403);
check("a member asking for themselves by id is fine", (await call("GET", path(mayaId), maya)).status === 200);
check("a guest cannot see everyone's tasks (403)", (await call("GET", path("all"), gus)).status === 403);
check("a guest cannot see a member's tasks (403)", (await call("GET", path(mayaId), gus)).status === 403);
check("an outsider cannot see this workspace's tasks", [403, 404].includes((await call("GET", path("all"), outsider)).status));
check("signed out is refused (401)", (await call("GET", path("all"), null)).status === 401);

// ---------- a demoted admin loses it at once ----------
await call("PATCH", `/workspaces/${wid}/members/${adminId}`, owner, { role: "member" });
check("an admin made a member can no longer see everyone's tasks", (await call("GET", path("all"), admin)).status === 403);

console.log(failures ? `\n${failures} check(s) FAILED, ${passes} passed` : `\nAll ${passes} checks passed`);
process.exit(failures ? 1 : 0);
