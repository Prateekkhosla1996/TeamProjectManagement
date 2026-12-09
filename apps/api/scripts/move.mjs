// End-to-end checks of moving: tasks to another list (in the same or another space) and lists to another space.
// Needs `npm run dev:api` (http://localhost:8787) running with the local .dev.vars.
// Usage: node apps/api/scripts/move.mjs
const BASE = process.env.BASE ?? "http://localhost:8787/api";
const RUN = Date.now().toString(36);
let failures = 0, passes = 0;
const check = (name, ok, extra = "") => { if (ok) passes++; else failures++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${extra}`}`); };
async function call(method, path, token, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "Content-Type": "application/json", "X-Test-Ip": `move-${RUN}`, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

// ---------- setup ----------
let invite = null;
const reg = async (who) => (await call("POST", "/auth/register", null, { email: `${who}${RUN}@test.dev`, name: `${who} Mover`, password: "password123", ...(invite ? { inviteToken: invite } : {}) })).data.token;
const owner = await reg("olive");
const wid = (await call("GET", "/me", owner)).data.workspaces[0].id;
invite = (await call("POST", `/workspaces/${wid}/invites`, owner, { role: "member" })).data.token;
const member = await reg("maya");
invite = (await call("POST", `/workspaces/${wid}/invites`, owner, { role: "guest" })).data.token;
const guest = await reg("gus");
invite = null;
const outsider = await reg("otto");
const outsiderWid = (await call("GET", "/me", outsider)).data.workspaces[0].id;
check("(setup) owner, member, guest and an outsider sign up", !!owner && !!member && !!guest && !!outsider);

const space = async (name) => (await call("POST", `/workspaces/${wid}/spaces`, owner, { name: `${name} ${RUN}` })).data.id;
const list = async (sid, name) => (await call("POST", `/spaces/${sid}/lists`, owner, { name })).data.id;
const sA = await space("Marketing"), sB = await space("Engineering");
const lA1 = await list(sA, "Campaigns"), lA2 = await list(sA, "Content"), lB1 = await list(sB, "Backlog");
const statuses = async (lid) => (await call("GET", `/lists/${lid}`, owner)).data.statuses;
const [a1Todo, a1Prog] = await statuses(lA1);
// The Backlog list gets a status the others do not have, and loses "In Progress".
const b1 = await statuses(lB1);
const b1Prog = b1.find((s) => s.name === "In Progress");
const custom = (await call("POST", `/lists/${lB1}/statuses`, owner, { name: "Triage", category: "todo" })).data;
const tree = async (tok = owner, w = wid) => (await call("GET", `/workspaces/${w}/tree`, tok)).data.spaces;
const task = async (id, tok = owner) => (await call("GET", `/tasks/${id}`, tok)).data;
const mk = async (lid, b, tok = member) => { const r = await call("POST", `/lists/${lid}/tasks`, tok, b); return r.data.task?.id ?? r.data.id; };

// ---------- moving a task within a space ----------
const t1 = await mk(lA1, { title: "Spring launch email", statusId: a1Prog.id, priority: "high", dueDate: "2031-04-01" });
let r = await call("PATCH", `/tasks/${t1}`, member, { listId: lA2 });
check("a member can move a task to another list in the same space", r.status === 200, JSON.stringify(r.data));
let d = await task(t1);
const a2Prog = (await statuses(lA2)).find((s) => s.name === "In Progress");
check("the task is now in the new list", d.task.listId === lA2);
check("it keeps a status with the same name", d.task.statusId === a2Prog.id);
check("its other details are unchanged", d.task.priority === "high" && d.task.dueDate === "2031-04-01" && d.task.title === "Spring launch email");
let l = (await call("GET", `/lists/${lA2}`, owner)).data;
check("the new list shows it", l.tasks.some((t) => t.id === t1));
check("the old list no longer does", !(await call("GET", `/lists/${lA1}`, owner)).data.tasks.some((t) => t.id === t1));

// ---------- moving a task to another space, with subtasks, comments and fields ----------
const t2 = await mk(lA1, { title: "Website refresh", statusId: a1Prog.id });
const k1 = await mk(lA1, { title: "Hero image", parentId: t2 });
const k2 = await mk(lA1, { title: "Copy", parentId: t2 });
await call("POST", `/tasks/${t2}/comments`, member, { body: "Kick-off notes" });
const field = (await call("POST", `/lists/${lA1}/fields`, owner, { name: "Budget", type: "number" })).data;
await call("PUT", `/tasks/${t2}/fields/${field.id ?? field.field?.id}`, member, { value: "500" });
r = await call("PATCH", `/tasks/${t2}`, member, { listId: lB1 });
check("a task can move to a list in another space", r.status === 200, JSON.stringify(r.data));
d = await task(t2);
check("it lands in the other space's list", d.task.listId === lB1);
check("its status maps by name (In Progress → In Progress)", d.task.statusId === b1Prog.id);
check("its subtasks move with it", d.subtasks.length === 2 && d.subtasks.every((s) => s.listId === lB1), JSON.stringify(d.subtasks.map((s) => s.listId)));
check("its subtasks stay its subtasks", (await task(k1)).task.parentId === t2 && (await task(k2)).task.parentId === t2);
check("its comments stay with it", (await call("GET", `/tasks/${t2}/comments`, owner)).data.comments?.length === 1);
check("custom field values stay behind (fields belong to a list)", Object.keys(d.fieldValues).length === 0);
const act = (await call("GET", `/tasks/${t2}/activity`, owner)).data.events;
const mv = act.find((e) => e.detail?.listId);
check("the activity log records where it moved from and to", mv?.detail.fromList === "Campaigns" && mv?.detail.toList === "Backlog", JSON.stringify(mv?.detail));

// ---------- statuses that do not exist in the new list ----------
await call("PATCH", `/tasks/${t1}`, owner, { statusId: (await statuses(lA2)).find((s) => s.name === "In Review" || s.category === "active" && s.name !== "In Progress")?.id ?? a2Prog.id });
const t3 = await mk(lB1, { title: "Bug triage", statusId: custom.id ?? custom.status?.id });
r = await call("PATCH", `/tasks/${t3}`, member, { listId: lA1 });
d = await task(t3);
check("with no status of the same name, it gets the new list's first status", r.status === 200 && d.task.statusId === a1Todo.id, `${d.task.statusId} vs ${a1Todo.id}`);
r = await call("PATCH", `/tasks/${t3}`, member, { listId: lB1, statusId: b1Prog.id });
check("a status of the new list can be chosen in the same step", r.status === 200 && (await task(t3)).task.statusId === b1Prog.id, JSON.stringify(r.data));
r = await call("PATCH", `/tasks/${t3}`, member, { listId: lA1, statusId: b1Prog.id });
check("a status from the old list is refused when moving (400)", r.status === 400);
check("…and the task stays where it was", (await task(t3)).task.listId === lB1);

// ---------- subtasks moved on their own ----------
r = await call("PATCH", `/tasks/${k1}`, member, { listId: lA2 });
d = await task(k1);
check("a subtask moved on its own becomes a task in the new list", r.status === 200 && d.task.listId === lA2 && d.task.parentId === null, JSON.stringify(d.task));
check("it shows in the new list", (await call("GET", `/lists/${lA2}`, owner)).data.tasks.some((t) => t.id === k1));
check("its old parent no longer lists it", !(await task(t2)).subtasks.some((s) => s.id === k1));

// ---------- who may move tasks ----------
check("a guest cannot move a task (403)", (await call("PATCH", `/tasks/${t1}`, guest, { listId: lA1 })).status === 403);
check("an outsider cannot move a task (404)", [403, 404].includes((await call("PATCH", `/tasks/${t1}`, outsider, { listId: lA1 })).status));
const outList = (await tree(outsider, outsiderWid))[0].lists[0].id;
r = await call("PATCH", `/tasks/${t1}`, owner, { listId: outList });
check("a task cannot be moved into another workspace", [400, 403, 404].includes(r.status) && (await task(t1)).task.listId === lA2, `${r.status}`);
const myOut = await mk(outList, { title: "Outsider's task" }, outsider);
r = await call("PATCH", `/tasks/${myOut}`, outsider, { listId: lA1 });
check("an outsider cannot move their task into this workspace", [400, 403, 404].includes(r.status), `${r.status}`);
check("…and nothing of theirs appears here", !(await call("GET", `/lists/${lA1}`, owner)).data.tasks.some((t) => t.id === myOut));
check("moving to a list that does not exist is refused (404)", (await call("PATCH", `/tasks/${t1}`, member, { listId: "nope" })).status === 404);
const lArch = await list(sA, "Old stuff");
await call("PATCH", `/lists/${lArch}`, owner, { archived: true });
check("moving into an archived list is refused (409)", (await call("PATCH", `/tasks/${t1}`, member, { listId: lArch })).status === 409);

// ---------- several tasks at once (the selection bar sends one request per task) ----------
const many = [await mk(lA1, { title: "One" }), await mk(lA1, { title: "Two" }), await mk(lA1, { title: "Three" })];
const res = await Promise.all(many.map((id) => call("PATCH", `/tasks/${id}`, member, { listId: lA2 })));
check("several tasks can move together", res.every((x) => x.status === 200) && (await Promise.all(many.map((id) => task(id)))).every((x) => x.task.listId === lA2));

// ---------- moving a list to another space ----------
const lMove = await list(sA, "Events");
const ev = await mk(lMove, { title: "Conference booth" });
await call("POST", `/lists/${lMove}/fields`, owner, { name: "Venue", type: "text" });
await call("POST", `/lists/${lMove}/views`, owner, { name: "Mine", config: {}, shared: true });
r = await call("PATCH", `/lists/${lMove}`, member, { spaceId: sB });
check("a member can move a list to another space", r.status === 200, JSON.stringify(r.data));
let sp = await tree();
check("the sidebar shows it under the new space", sp.find((s) => s.id === sB).lists.some((x) => x.id === lMove) && !sp.find((s) => s.id === sA).lists.some((x) => x.id === lMove));
check("it goes to the end of the new space", sp.find((s) => s.id === sB).lists.at(-1).id === lMove);
l = (await call("GET", `/lists/${lMove}`, owner)).data;
check("its tasks, fields, views and statuses go with it", l.tasks.some((t) => t.id === ev) && l.fields.length === 1 && l.views?.length >= 1 && l.statuses.length >= 4, JSON.stringify({ t: l.tasks.length, f: l.fields.length, v: l.views?.length }));
check("the list keeps its name", sp.find((s) => s.id === sB).lists.find((x) => x.id === lMove).name === "Events");
check("moving it back works", (await call("PATCH", `/lists/${lMove}`, member, { spaceId: sA })).status === 200 && (await tree()).find((s) => s.id === sA).lists.some((x) => x.id === lMove));
check("renaming and moving in one step works", (await call("PATCH", `/lists/${lMove}`, owner, { spaceId: sB, name: "Events 2031" })).status === 200 && (await tree()).find((s) => s.id === sB).lists.some((x) => x.id === lMove && x.name === "Events 2031"));

check("a guest cannot move a list (403)", (await call("PATCH", `/lists/${lMove}`, guest, { spaceId: sA })).status === 403);
check("an outsider cannot move a list (403/404)", [403, 404].includes((await call("PATCH", `/lists/${lMove}`, outsider, { spaceId: sA })).status));
const outSpace = (await tree(outsider, outsiderWid))[0].id;
r = await call("PATCH", `/lists/${lMove}`, owner, { spaceId: outSpace });
check("a list cannot be moved into another workspace's space (404)", r.status === 404 && (await tree()).find((s) => s.id === sB).lists.some((x) => x.id === lMove), `${r.status}`);
r = await call("PATCH", `/lists/${outList}`, outsider, { spaceId: sA });
check("an outsider cannot move their list into this workspace", r.status === 404 && !(await tree()).some((s) => s.lists.some((x) => x.id === outList)), `${r.status}`);
check("moving to a space that does not exist is refused (404)", (await call("PATCH", `/lists/${lMove}`, owner, { spaceId: "nope" })).status === 404);
const sArch = await space("Old");
await call("PATCH", `/spaces/${sArch}`, owner, { archived: true });
check("moving into an archived space is refused (409)", (await call("PATCH", `/lists/${lMove}`, owner, { spaceId: sArch })).status === 409);
check("an archived list cannot be moved until restored (409)", (await call("PATCH", `/lists/${lArch}`, owner, { spaceId: sB })).status === 409);

// ---------- the Claude connector's update_task (through the API it uses) ----------
// (covered by connector.mjs for the protocol; here only the API shape it relies on)
r = await call("PATCH", `/tasks/${t1}`, owner, { listId: lB1, statusId: (await statuses(lB1)).find((s) => s.category === "done").id });
check("moving and finishing in one step works", r.status === 200 && (await task(t1)).task.completedAt !== null, JSON.stringify(r.data));

console.log(failures ? `\n${failures} check(s) FAILED, ${passes} passed` : `\nAll ${passes} checks passed`);
process.exit(failures ? 1 : 0);
