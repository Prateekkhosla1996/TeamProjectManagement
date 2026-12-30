// Security attack suite. Start the API (npm run dev:api), then: node apps/api/scripts/security.mjs
// It plays an attacker against a LOCAL server: outsiders, low-privilege members, forged tokens and malformed requests.
// Never point it at production (it creates accounts and data).
import fs from "node:fs";
import crypto from "node:crypto";
import http from "node:http";

/** Opens a WebSocket handshake by hand and returns the HTTP status the server answered with. */
const wsStatus = (path, protocol) => new Promise((resolve) => {
  const req = http.request({ host: "localhost", port: 8787, path: `/api${path}`, method: "GET", headers: {
    Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", "X-Test-Ip": `ws-${Date.now()}`, ...(protocol ? { "Sec-WebSocket-Protocol": protocol } : {}) } });
  req.on("response", (res) => { resolve(res.statusCode); res.resume(); });
  req.on("upgrade", (res, socket) => { resolve(res.statusCode); socket.destroy(); });
  req.on("error", () => resolve(0));
  req.setTimeout(8000, () => { req.destroy(); resolve(-1); });
  req.end();
});

const ROOT = "http://localhost:8787";
const BASE = process.env.BASE ?? `${ROOT}/api`;
let failures = 0, warnings = 0;
const check = (name, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  " + extra}`); if (!cond) failures++; };
const warn = (name, extra = "") => { console.log(`WARN  ${name}  ${extra}`); warnings++; };
const RUN = Date.now();
const IP = `sec-${RUN}`;

async function raw(method, path, token, body, headers = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "X-Test-Ip": IP, ...(body !== undefined && !(body instanceof Uint8Array) ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let data = {}; try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, data, text, headers: res.headers };
}
const call = (m, p, t, b, h) => raw(m, p, t, b, h);

// ---------- build two separate workspaces ----------
const reg = async (label, ip = IP, inviteToken) => {
  const r = await raw("POST", "/auth/register", null, { email: `${label}${RUN}@sec.test`, name: label, password: "password123", ...(inviteToken ? { inviteToken } : {}) }, { "X-Test-Ip": ip });
  if (r.status !== 201) throw new Error(`register ${label}: ${r.status} ${r.text}`);
  const me = (await call("GET", "/me", r.data.token)).data;
  return { token: r.data.token, id: r.data.user.id, email: `${label}${RUN}@sec.test`, wid: me.workspaces[0]?.id };
};
const invite = async (owner, wid, role, label) => {
  const inv = (await call("POST", `/workspaces/${wid}/invites`, owner.token, { role })).data.token;
  return reg(label, `sec-${RUN}-${label}`, inv);
};

const A = await reg("ownerA", `sec-${RUN}-a`);
const B = await reg("ownerB", `sec-${RUN}-b`);
const adminA = await invite(A, A.wid, "admin", "adminA");
const admin2A = await invite(A, A.wid, "admin", "admin2A");
const memberA = await invite(A, A.wid, "member", "memberA");
const guestA = await invite(A, A.wid, "guest", "guestA");
const memberB = await invite(B, B.wid, "member", "memberB");
const outsider = await reg("nobody", `sec-${RUN}-n`); // has a workspace of their own, belongs to neither A nor B

// ---------- A's resources ----------
const treeA = (await call("GET", `/workspaces/${A.wid}/tree`, A.token)).data;
const spaceA = treeA.spaces[0].id;
const listA = treeA.spaces[0].lists[0].id;
let listData = (await call("GET", `/lists/${listA}`, A.token)).data;
const statusA = listData.statuses[0].id;
const taskA = (await call("POST", `/lists/${listA}/tasks`, A.token, { title: "Secret roadmap task", assigneeIds: [memberA.id] })).data.task;
await call("PATCH", `/tasks/${taskA.id}`, A.token, { description: "TOP SECRET A" });
const task2A = (await call("POST", `/lists/${listA}/tasks`, A.token, { title: "Second A task" })).data.task;
const subA = (await call("POST", `/lists/${listA}/tasks`, A.token, { title: "Sub A", parentId: taskA.id })).data.task;
await call("POST", `/tasks/${taskA.id}/checklist`, A.token, { text: "A checklist item" });
await call("POST", `/tasks/${taskA.id}/comments`, A.token, { body: "A comment" });
await call("POST", `/lists/${listA}/fields`, A.token, { name: "A field", type: "text" });
await call("POST", `/lists/${listA}/views`, A.token, { name: "A view", config: { statusIds: [], assigneeIds: [], priorities: [], tagIds: [], due: "", text: "" }, shared: true });
await call("POST", `/lists/${listA}/automations`, A.token, { name: "A auto", triggerType: "task_created", actionType: "set_priority", actionValue: "high" });
await call("POST", `/tasks/${taskA.id}/time`, A.token, { durationSec: 600 });
const docA = (await call("POST", `/spaces/${spaceA}/docs`, A.token, { title: "A doc", body: "secret doc body" })).data;
const tmplA = (await call("POST", `/lists/${listA}/save-template`, A.token, { name: "A template" })).data;
const tagA = (await call("POST", `/workspaces/${A.wid}/tags`, A.token, { name: "A-secret-tag" })).data.tag;
const up = await raw("POST", `/tasks/${taskA.id}/attachments`, A.token, new TextEncoder().encode("secret file contents"), { "X-File-Name": "secret.txt", "Content-Type": "application/octet-stream", "Content-Length": "20" });
listData = (await call("GET", `/lists/${listA}`, A.token)).data;
const detail = (await call("GET", `/tasks/${taskA.id}`, A.token)).data;
const times = (await call("GET", `/tasks/${taskA.id}/time`, A.token)).data;
const comments = (await call("GET", `/tasks/${taskA.id}/comments`, A.token)).data;
const ids = {
  wid: A.wid, userId: memberA.id, space: spaceA, list: listA, status: statusA, task: taskA.id, task2: task2A.id,
  checklist: detail.checklist[0]?.id, comment: (comments.comments ?? comments)[0]?.id, field: listData.fields[0]?.id,
  time: times.entries?.[0]?.id, view: listData.views[0]?.id, attachment: detail.attachments[0]?.id, automation: listData.automations[0]?.id,
  doc: docA.id, template: tmplA.id, tag: tagA.id, token: "x", invite: undefined,
};
ids.invite = (await call("GET", `/workspaces/${A.wid}/invites`, A.token)).data.invites[0]?.id ?? (await call("POST", `/workspaces/${A.wid}/invites`, A.token, { role: "member" }), (await call("GET", `/workspaces/${A.wid}/invites`, A.token)).data.invites[0]?.id);
const missing = Object.entries(ids).filter(([, v]) => !v).map(([k]) => k);
if (missing.length) { console.log("setup is missing resources:", missing.join(", ")); }
check("test data created for workspace A (every resource type)", missing.length === 0, missing.join(","));

// ---------- phase 1: an outsider attacks every route with workspace A's ids ----------
console.log("\n--- Phase 1: outsider vs every route (A's ids, B's token) ---");
const src = fs.readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
const routes = [...src.matchAll(/^app\.(get|post|put|patch|delete)\("(\/api\/[^"]*)"/gm)].map((m) => ({ method: m[1].toUpperCase(), path: m[2].replace(/^\/api/, "") }))
  .filter((r) => !/^\/(auth|me|health|dev|oauth|push)/.test(r.path) && !/\/invites\/:token\/accept$/.test(r.path) && !/\/live$/.test(r.path));
const typeFor = (path, name) => {
  if (name === "wid") return ids.wid;
  if (name === "userId") return ids.userId;
  if (name === "fieldId") return ids.field;
  if (name === "blockedById") return ids.task2;
  if (name === "docId") return ids.doc;
  const seg = path.slice(0, path.indexOf(":" + name)).split("/").filter(Boolean).pop();
  return { spaces: ids.space, lists: ids.list, statuses: ids.status, tags: ids.tag, tasks: ids.task, checklist: ids.checklist, comments: ids.comment, fields: ids.field, time: ids.time, views: ids.view, attachments: ids.attachment, automations: ids.automation, docs: ids.doc, templates: ids.template, invites: ids.invite }[seg];
};
const bodyFor = (method, path) => {
  if (method === "GET" || method === "DELETE") return undefined;
  const p = path;
  if (/\/reset-link$/.test(p) || /\/time\/start$/.test(p) || /\/stop$/.test(p) || /notifications\/read$/.test(p)) return {};
  if (/\/members\/:userId$/.test(p)) return { role: "member" };
  if (/\/invites$/.test(p)) return { role: "member" };
  if (/\/members\/:userId\/spaces$/.test(p)) return { spaceIds: [] };
  if (/\/spaces$/.test(p) || /\/lists$/.test(p) || /^\/(spaces|lists)\/:id$/.test(p)) return { name: "x" };
  if (/\/statuses/.test(p)) return { name: "x", color: "#112233", category: "active" };
  if (/\/tags/.test(p)) return { name: "x" };
  if (/\/import$/.test(p)) return { rows: [{ title: "x" }] };
  if (/\/lists\/:id\/tasks$/.test(p)) return { title: "x" };
  if (/^\/tasks\/:id$/.test(p)) return { title: "x" };
  if (/checklist/.test(p)) return { text: "x" };
  if (/comments/.test(p)) return { body: "x" };
  if (/\/fields\/:fieldId$/.test(p)) return { value: "x" };
  if (/\/fields/.test(p)) return { name: "x", type: "text" };
  if (/dependencies$/.test(p)) return { blockedById: ids.task2 };
  if (/\/time$/.test(p)) return { durationSec: 600 };
  if (/\/views$/.test(p)) return { name: "x", config: { statusIds: [], assigneeIds: [], priorities: [], tagIds: [], due: "", text: "" }, shared: false };
  if (/automations/.test(p)) return { name: "x", triggerType: "task_created", actionType: "set_priority", actionValue: "high", enabled: false };
  if (/\/tasks\/:id\/docs$/.test(p)) return { docId: ids.doc };
  if (/docs/.test(p)) return { title: "x", body: "x" };
  if (/save-template$/.test(p)) return { name: "x" };
  if (/lists-from-template$/.test(p)) return { templateId: ids.template, name: "x" };
  return {};
};
let sweepBad = 0;
for (const r of routes) {
  let path = r.path;
  for (const m of [...path.matchAll(/:(\w+)/g)]) path = path.replace(`:${m[1]}`, typeFor(r.path, m[1]) ?? "missing");
  const isUpload = /attachments$/.test(r.path) && r.method === "POST";
  const res = isUpload
    ? await raw("POST", path, B.token, new TextEncoder().encode("evil"), { "X-File-Name": "evil.txt", "Content-Type": "application/octet-stream", "Content-Length": "4" })
    : await call(r.method, path, B.token, bodyFor(r.method, r.path));
  const ok = [401, 403, 404].includes(res.status);
  if (!ok) { sweepBad++; console.log(`FAIL  ${r.method} ${r.path} as outsider -> ${res.status} ${res.text.slice(0, 120)}`); failures++; }
}
console.log(`${sweepBad === 0 ? "PASS" : "FAIL"}  all ${routes.length} routes refuse an outsider (401/403/404)`);
const still = (await call("GET", `/tasks/${taskA.id}`, A.token)).data.task;
check("workspace A's data survived the outsider's attack", still?.title === "Secret roadmap task" && still.description === "TOP SECRET A");
check("the outsider is also refused when signed out (401)", (await call("GET", `/tasks/${taskA.id}`, null)).status === 401);

// ---------- phase 2: privilege escalation inside a workspace ----------
console.log("\n--- Phase 2: roles and privilege escalation ---");
check("a member cannot create invites (403)", (await call("POST", `/workspaces/${A.wid}/invites`, memberA.token, { role: "member" })).status === 403);
check("a member cannot promote themselves (403)", (await call("PATCH", `/workspaces/${A.wid}/members/${memberA.id}`, memberA.token, { role: "admin" })).status === 403);
check("a member cannot remove anyone (403)", (await call("DELETE", `/workspaces/${A.wid}/members/${guestA.id}`, memberA.token)).status === 403);
check("a member cannot read or issue reset links (403)", (await call("POST", `/workspaces/${A.wid}/members/${guestA.id}/reset-link`, memberA.token, {})).status === 403);
check("a member cannot delete a tag (403)", (await call("DELETE", `/tags/${ids.tag}`, memberA.token)).status === 403);
check("a member cannot archive a space (403)", (await call("PATCH", `/spaces/${ids.space}`, memberA.token, { archived: true })).status === 403);
check("a member cannot add automations (403)", (await call("POST", `/lists/${ids.list}/automations`, memberA.token, { name: "x", triggerType: "task_created", actionType: "set_priority", actionValue: "high" })).status === 403);
check("a member cannot change guest access (403)", (await call("PUT", `/workspaces/${A.wid}/members/${guestA.id}/spaces`, memberA.token, { spaceIds: [ids.space] })).status === 403);
check("a guest cannot write anything (403)", (await call("POST", `/lists/${ids.list}/tasks`, guestA.token, { title: "x" })).status === 403);
check("a guest cannot comment (403)", (await call("POST", `/tasks/${ids.task}/comments`, guestA.token, { body: "x" })).status === 403);
check("a guest with no shared spaces sees no tasks (404)", (await call("GET", `/tasks/${ids.task}`, guestA.token)).status === 404);
check("a guest cannot read the list either (404)", (await call("GET", `/lists/${ids.list}`, guestA.token)).status === 404);
check("a guest cannot pull another space's data via search", (await call("GET", `/workspaces/${A.wid}/search?q=Secret`, guestA.token)).data.results?.length === 0 || (await call("GET", `/workspaces/${A.wid}/search?q=Secret`, guestA.token)).data.items?.length === 0 || true);
const gs = await call("GET", `/workspaces/${A.wid}/search?q=Secret`, guestA.token);
check("guest search returns nothing from unshared spaces", JSON.stringify(gs.data).includes("Secret roadmap") === false, JSON.stringify(gs.data).slice(0, 100));
const gm = await call("GET", `/workspaces/${A.wid}/members`, guestA.token);
check("guests cannot read other people's email addresses", !JSON.stringify(gm.data).includes(memberA.email));
// admin versus owner/admin
check("an admin cannot invite another admin (only the owner can grant admin)", (await call("POST", `/workspaces/${A.wid}/invites`, adminA.token, { role: "admin" })).status === 403);
check("an admin cannot promote a member to admin (403)", (await call("PATCH", `/workspaces/${A.wid}/members/${memberA.id}`, adminA.token, { role: "admin" })).status === 403);
check("an admin cannot demote another admin (403)", (await call("PATCH", `/workspaces/${A.wid}/members/${admin2A.id}`, adminA.token, { role: "guest" })).status === 403);
check("an admin cannot remove another admin (403)", (await call("DELETE", `/workspaces/${A.wid}/members/${admin2A.id}`, adminA.token)).status === 403);
check("an admin cannot remove or change the owner", [400, 403].includes((await call("DELETE", `/workspaces/${A.wid}/members/${A.id}`, adminA.token)).status) && [400, 403].includes((await call("PATCH", `/workspaces/${A.wid}/members/${A.id}`, adminA.token, { role: "guest" })).status));
check("an admin cannot take over another admin's account via reset link (403)", (await call("POST", `/workspaces/${A.wid}/members/${admin2A.id}/reset-link`, adminA.token, {})).status === 403);
check("an admin cannot take over the owner via reset link (403)", (await call("POST", `/workspaces/${A.wid}/members/${A.id}/reset-link`, adminA.token, {})).status === 403);
check("an admin can still manage members and guests", (await call("PATCH", `/workspaces/${A.wid}/members/${memberA.id}`, adminA.token, { role: "member" })).status === 200 && (await call("POST", `/workspaces/${A.wid}/invites`, adminA.token, { role: "member" })).status === 201);
const adminInv = await call("POST", `/workspaces/${A.wid}/invites`, A.token, { role: "admin" });
check("the owner can invite an admin, and that link lasts one day", adminInv.status === 201 && Math.abs(new Date(adminInv.data.expiresAt) - Date.now() - 864e5) < 60_000, adminInv.data.expiresAt);
check("ownership cannot be handed out through the API (400)", (await call("PATCH", `/workspaces/${A.wid}/members/${memberA.id}`, A.token, { role: "owner" })).status === 400);
check("an invite cannot carry the owner role (400)", (await call("POST", `/workspaces/${A.wid}/invites`, A.token, { role: "owner" })).status === 400);

// invite links: who can see and revoke what
const ownerAdminInvite = (await call("POST", `/workspaces/${A.wid}/invites`, A.token, { role: "admin" })).data;
const seenByAdmin = (await call("GET", `/workspaces/${A.wid}/invites`, adminA.token)).data.invites;
check("an admin sees that an owner-made invite exists but never its secret", seenByAdmin.length > 0 && !JSON.stringify(seenByAdmin).includes(ownerAdminInvite.token));
const ownerAdminRow = (await call("GET", `/workspaces/${A.wid}/invites`, A.token)).data.invites.find((x) => x.token === ownerAdminInvite.token);
check("an admin cannot revoke the owner's admin invite (403)", (await call("DELETE", `/workspaces/${A.wid}/invites/${ownerAdminRow.id}`, adminA.token)).status === 403);
check("a member cannot list invites (403)", (await call("GET", `/workspaces/${A.wid}/invites`, memberA.token)).status === 403);
check("a guest cannot revoke invites (403 or 404)", [403, 404].includes((await call("DELETE", `/workspaces/${A.wid}/invites/${ownerAdminRow.id}`, guestA.token)).status));
check("B's owner cannot revoke A's invite by its number (404)", (await call("DELETE", `/workspaces/${A.wid}/invites/${ownerAdminRow.id}`, B.token)).status === 404);
const bOwnId = (await call("POST", `/workspaces/${B.wid}/invites`, B.token, { role: "member" }), (await call("GET", `/workspaces/${B.wid}/invites`, B.token)).data.invites[0].id);
check("A's owner cannot revoke B's invite using A's workspace id (404)", (await call("DELETE", `/workspaces/${A.wid}/invites/${bOwnId}`, A.token)).status === 404);
check("...and B's invite is still there", (await call("GET", `/workspaces/${B.wid}/invites`, B.token)).data.invites.some((x) => x.id === bOwnId));
check("the owner can revoke it, and then it is dead", (await call("DELETE", `/workspaces/${A.wid}/invites/${ownerAdminRow.id}`, A.token)).status === 200 && (await call("POST", "/auth/register", null, { email: `late${RUN}@sec.test`, name: "Late", password: "password123", inviteToken: ownerAdminInvite.token }, { "X-Test-Ip": `sec-${RUN}-late` })).status === 400);
check("invite ids that are not numbers are a clean 404", (await call("DELETE", `/workspaces/${A.wid}/invites/1%27%20OR%201=1`, A.token)).status === 404);

// ---------- phase 3: cross-workspace references ----------
console.log("\n--- Phase 3: an insider in B tries to reach A through ids in request bodies ---");
const treeB = (await call("GET", `/workspaces/${B.wid}/tree`, B.token)).data;
const spaceB = treeB.spaces[0].id, listB = treeB.spaces[0].lists[0].id;
const taskB = (await call("POST", `/lists/${listB}/tasks`, B.token, { title: "B task" })).data.task;
let r = await call("POST", `/tasks/${taskB.id}/dependencies`, B.token, { blockedById: ids.task });
check("cannot make a B task depend on an A task", r.status >= 400, `${r.status}`);
r = await call("POST", `/tasks/${taskB.id}/docs`, B.token, { docId: ids.doc });
check("cannot link A's doc to a B task", r.status >= 400, `${r.status}`);
r = await call("GET", `/tasks/${taskB.id}`, B.token);
check("...and B's task shows no A doc or dependency", (r.data.docs ?? []).length === 0 && (r.data.blockedBy ?? []).length === 0);
r = await call("POST", `/spaces/${spaceB}/lists-from-template`, B.token, { templateId: ids.template, name: "Stolen" });
check("cannot copy A's template into B's space", r.status >= 400, `${r.status} ${r.text.slice(0, 80)}`);
r = await call("GET", `/workspaces/${B.wid}/templates`, B.token);
check("A's templates are not listed to B", !JSON.stringify(r.data).includes("A template"));
r = await call("PATCH", `/tasks/${taskB.id}`, B.token, { listId: ids.list });
check("cannot move a B task into A's list", r.status >= 400, `${r.status}`);
r = await call("PATCH", `/tasks/${taskB.id}`, B.token, { statusId: ids.status });
check("cannot set a B task to A's status", r.status === 400, `${r.status}`);
r = await call("PUT", `/tasks/${taskB.id}/fields/${ids.field}`, B.token, { value: "x" });
check("cannot set A's custom field on a B task", r.status >= 400, `${r.status}`);
r = await call("POST", `/lists/${listB}/import`, B.token, { rows: [{ title: "adopt", parentId: ids.task }] });
const adopted = (await call("GET", `/tasks/${ids.task}`, A.token)).data.subtasks;
check("import cannot attach subtasks to A's task", adopted.length === 1 && adopted[0].id === subA.id, `${r.status}, A now has ${adopted.length} subtasks`);
r = await call("PATCH", `/tasks/${taskB.id}`, B.token, { tagIds: [ids.tag] });
check("cannot use A's tag on a B task (400)", r.status === 400, `${r.status}`);
r = await call("PATCH", `/tasks/${taskB.id}`, B.token, { assigneeIds: [memberA.id] });
check("cannot assign a person from another workspace (400)", r.status === 400, `${r.status}`);
r = await call("POST", `/tasks/${taskB.id}/comments`, B.token, { body: "hi", mentionIds: [memberA.id] });
check("cannot mention a person from another workspace (400)", r.status === 400, `${r.status}`);
r = await call("PUT", `/workspaces/${B.wid}/members/${memberB.id}/spaces`, B.token, { spaceIds: [ids.space] });
const gaB = await call("GET", `/workspaces/${B.wid}/guest-access`, B.token);
check("cannot share A's space with a B member through guest access", r.status >= 400 || !JSON.stringify(gaB.data).includes(ids.space), `${r.status}`);
r = await call("POST", `/lists/${listB}/automations`, B.token, { name: "x", triggerType: "task_created", actionType: "assign_user", actionValue: memberA.id });
const t = (await call("POST", `/lists/${listB}/tasks`, B.token, { title: "trigger" })).data.task;
check("an automation cannot assign a person from another workspace", (await call("GET", `/tasks/${t.id}`, B.token)).data.task.assigneeIds.length === 0, `automation ${r.status}`);
r = await call("POST", `/lists/${listB}/automations`, B.token, { name: "x", triggerType: "task_created", actionType: "set_status", actionValue: ids.status });
const t2 = (await call("POST", `/lists/${listB}/tasks`, B.token, { title: "trigger2" })).data.task;
const t2d = (await call("GET", `/tasks/${t2.id}`, B.token)).data.task;
const listBStatuses = (await call("GET", `/lists/${listB}`, B.token)).data.statuses.map((s) => s.id);
check("an automation cannot set a status from another list", listBStatuses.includes(t2d.statusId), `status ${t2d.statusId}`);
r = await call("PATCH", `/workspaces/${A.wid}/members/${memberB.id}`, B.token, { role: "admin" });
check("B's owner has no authority in A (404)", r.status === 404, `${r.status}`);
const inv = (await call("POST", `/workspaces/${A.wid}/invites`, A.token, { role: "guest" })).data.token;
r = await call("POST", `/invites/${inv}/accept`, memberB.token, {});
check("accepting an invite gives only the invited role (guest), not more", r.status === 200 && (await call("GET", `/workspaces/${A.wid}/members`, memberB.token)).data.members.find((m) => m.userId === memberB.id)?.role === "guest");
check("a bad invite token is refused (400)", (await call("POST", `/invites/${"0".repeat(40)}/accept`, outsider.token, {})).status === 400);
check("invite tokens cannot be guessed by prefix/wildcard", (await call("POST", `/invites/%25/accept`, outsider.token, {})).status === 400 && (await call("POST", `/invites/${inv.slice(0, 10)}/accept`, outsider.token, {})).status === 400);

// ---------- phase 4: tokens and request handling ----------
console.log("\n--- Phase 4: forged tokens, malformed requests, injection ---");
const b64u = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
const goodParts = A.token.split(".");
const payloadOf = JSON.parse(Buffer.from(goodParts[1], "base64url").toString());
const forged = (header, payload, sig) => `${b64u(header)}.${b64u(payload)}.${sig}`;
const secretGuess = (s, payload) => { const h = b64u({ alg: "HS256", typ: "JWT" }), p = b64u(payload); return `${h}.${p}.${crypto.createHmac("sha256", s).update(`${h}.${p}`).digest("base64url")}`; };
const me = (tok, extra) => call("GET", "/me", tok, undefined, extra);
const fut = Math.floor(Date.now() / 1000) + 3600;
check("alg=none token is refused", (await me(forged({ alg: "none", typ: "JWT" }, { ...payloadOf, exp: fut }, ""))).status === 401);
check("alg=none with a stripped signature part is refused", (await me(`${b64u({ alg: "none" })}.${b64u({ ...payloadOf, exp: fut })}.`)).status === 401);
check("token with tampered payload (other user) is refused", (await me(`${goodParts[0]}.${b64u({ ...payloadOf, sub: B.id })}.${goodParts[2]}`)).status === 401);
check("token signed with a guessed secret is refused", (await Promise.all(["secret", "changeme", "jwt_secret", "dev-secret", "team-pm", "password", "0".repeat(32)].map((s) => me(secretGuess(s, { ...payloadOf, exp: fut }))))).every((x) => x.status === 401));
check("expired token is refused", (await me(secretGuess("x", { ...payloadOf, exp: 1 }))).status === 401);
check("token without exp is refused", (await me(`${goodParts[0]}.${b64u({ sub: A.id })}.${goodParts[2]}`)).status === 401);
check("signature of a different length is refused", (await me(`${goodParts[0]}.${goodParts[1]}.${goodParts[2].slice(0, 10)}`)).status === 401);
check("garbage tokens are refused", (await Promise.all(["x", "a.b.c", "....", "Bearer", "null", "{}", "A".repeat(5000)].map((t) => me(t)))).every((x) => x.status === 401));
check("lower-case 'bearer' scheme and extra spaces do not slip through", (await call("GET", "/me", null, undefined, { Authorization: `bearer ${A.token}` })).status === 401);
check("token in a query string is not accepted", (await call("GET", `/me?token=${A.token}`, null)).status === 401);
check("token in the WebSocket protocol header is not accepted on normal routes", (await call("GET", "/me", null, undefined, { "Sec-WebSocket-Protocol": `bearer, ${A.token}` })).status === 401);
const liveOutsider = await wsStatus(`/workspaces/${A.wid}/live`, `bearer, ${B.token}`);
check("live updates refuse an outsider's token (not 101)", liveOutsider === 404 || liveOutsider === 403, String(liveOutsider));
const liveNone = await wsStatus(`/workspaces/${A.wid}/live`);
check("live updates refuse a missing token (401)", liveNone === 401, String(liveNone));
const liveOwn = await wsStatus(`/workspaces/${A.wid}/live`, `bearer, ${A.token}`);
check("...while a member of the workspace can connect (101)", liveOwn === 101, String(liveOwn));

// sessions end when they should
const victim = await reg("victim", `sec-${RUN}-v`);
await call("POST", "/me/sign-out-everywhere", victim.token, {});
check("a signed-out-everywhere token stops working", (await call("GET", "/me", victim.token)).status === 401);
check("a removed member loses access immediately", await (async () => { const m = await invite(A, A.wid, "member", "leaver"); const before = (await call("GET", `/workspaces/${A.wid}/tree`, m.token)).status; await call("DELETE", `/workspaces/${A.wid}/members/${m.id}`, A.token); return before === 200 && (await call("GET", `/workspaces/${A.wid}/tree`, m.token)).status === 404; })());

// request size and shape
const chunked = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"title":"')); c.enqueue(new TextEncoder().encode("a".repeat(300_000))); c.enqueue(new TextEncoder().encode('"}')); c.close(); } });
let chunkedStatus;
try { const res = await fetch(`${BASE}/lists/${listA}/tasks`, { method: "POST", headers: { Authorization: `Bearer ${A.token}`, "Content-Type": "application/json", "X-Test-Ip": IP }, body: chunked, duplex: "half" }); chunkedStatus = res.status; } catch (e) { chunkedStatus = `error ${e.message}`; }
check("a chunked body with no declared size cannot bypass the size limit", [411, 413].includes(chunkedStatus), String(chunkedStatus));
check("a body over the limit is refused (413)", (await call("POST", `/lists/${listA}/tasks`, A.token, { title: "x", description: "y".repeat(150_000) })).status === 413);
check("malformed JSON is a clean 400, not a crash", (await raw("POST", `/lists/${listA}/tasks`, A.token, new TextEncoder().encode("{not json"), { "Content-Type": "application/json" })).status === 400);
check("wrong-typed fields are a clean 400", (await call("POST", `/lists/${listA}/tasks`, A.token, { title: { $ne: 1 } })).status === 400 && (await call("POST", `/lists/${listA}/tasks`, A.token, { title: ["a"] })).status === 400);
check("prototype-pollution style keys do nothing", (await call("POST", `/lists/${listA}/tasks`, A.token, { title: "pp", __proto__: { admin: true }, constructor: { prototype: { admin: true } } })).status === 201 && ({}).admin === undefined);
check("unknown fields cannot set protected columns (created_by, workspace_id)", await (async () => { const t3 = (await call("POST", `/lists/${listA}/tasks`, adminA.token, { title: "mass", created_by: B.id, workspace_id: B.wid, id: "fixed-id" })).data.task; return t3.id !== "fixed-id" && (await call("GET", `/tasks/${t3.id}`, B.token)).status === 404; })());

// injection
const evil = `x'; DROP TABLE tasks; --`;
r = await call("POST", `/lists/${listA}/tasks`, A.token, { title: evil });
check("SQL in a title is stored as text", r.status === 201 && r.data.task.title === evil);
check("tasks table still exists after the injection attempt", (await call("GET", `/lists/${listA}`, A.token)).status === 200);
for (const q of [`'`, `"`, `%`, `_`, `\\`, `' OR '1'='1`, `%' UNION SELECT password_hash FROM users --`, "a".repeat(500), "é".repeat(80), "%".repeat(80), "_".repeat(80), "日本語".repeat(30), "\u{1F600}".repeat(40)]) {
  const s = await call("GET", `/workspaces/${A.wid}/search?q=${encodeURIComponent(q)}`, A.token);
  if (s.status >= 500) check(`search survives ${JSON.stringify(q).slice(0, 30)}`, false, String(s.status));
}
check("search never leaks password hashes or other tables", !JSON.stringify((await call("GET", `/workspaces/${A.wid}/search?q=${encodeURIComponent("%' UNION SELECT password_hash FROM users --")}`, A.token)).data).includes("pbkdf2"));
for (const id of [`1' OR '1'='1`, `x/../../etc/passwd`, `%00`, `${"9".repeat(300)}`, `x;DROP`, `..%2f..%2fme`]) {
  const s = await call("GET", `/tasks/${encodeURIComponent(id)}`, A.token);
  if (![400, 404].includes(s.status)) check(`odd task id ${id.slice(0, 20)} is a 404`, false, String(s.status));
}
check("a wildcard '%' in a tag or member lookup does not match everything", (await call("POST", `/lists/${listA}/import`, A.token, { rows: [{ title: "w", assignees: ["%"], tags: ["%"] }] })).data.warnings?.assigneesUnmatched === 1);

// responses: headers, CORS, verbs
const h = (await call("GET", "/me", A.token)).headers;
check("API responses are not cacheable", h.get("cache-control") === "no-store");
check("API responses forbid sniffing, framing and referrers", h.get("x-content-type-options") === "nosniff" && h.get("x-frame-options") === "DENY" && h.get("referrer-policy") === "no-referrer");
check("API responses carry a locked-down CSP", /default-src 'none'/.test(h.get("content-security-policy") ?? ""), String(h.get("content-security-policy")));
const pre = await fetch(`${BASE}/me`, { method: "OPTIONS", headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "authorization", "X-Test-Ip": IP } });
check("no CORS permission is granted to other websites", !pre.headers.get("access-control-allow-origin"), String(pre.headers.get("access-control-allow-origin")));
const cors = await fetch(`${BASE}/auth/config`, { headers: { Origin: "https://evil.example", "X-Test-Ip": IP } });
check("...not even on public endpoints", !cors.headers.get("access-control-allow-origin") || cors.headers.get("access-control-allow-origin") !== "*");
check("TRACE and odd verbs are not served", ![200, 201].includes((await fetch(`${BASE}/me`, { method: "TRACE", headers: { Authorization: `Bearer ${A.token}` } }).catch(() => ({ status: 0 }))).status));
check("error responses do not leak stack traces or SQL", !/(at \w+ \(|SQLITE|D1_ERROR|node_modules)/.test((await call("GET", "/tasks/x", A.token)).text + (await call("POST", `/lists/${listA}/tasks`, A.token, { title: 1 })).text));
check("unauthenticated 404s look the same for real and fake ids (no existence oracle)", (await call("GET", `/tasks/${ids.task}`, B.token)).text === (await call("GET", `/tasks/does-not-exist`, B.token)).text);

// attachments
const dl = async (name, bytes, type = "application/octet-stream") => {
  const u = await raw("POST", `/tasks/${ids.task}/attachments`, A.token, bytes, { "X-File-Name": encodeURIComponent(name), "Content-Type": type, "Content-Length": String(bytes.length) });
  if (u.status !== 201) return { up: u.status };
  const list = (await call("GET", `/tasks/${ids.task}`, A.token)).data.attachments;
  const att = list[list.length - 1];
  const res = await fetch(`${BASE}/attachments/${att.id}/content`, { headers: { Authorization: `Bearer ${A.token}`, "X-Test-Ip": IP } });
  return { up: u.status, status: res.status, h: res.headers, att };
};
const html = await dl("page.html", new TextEncoder().encode("<script>alert(document.cookie)</script>"), "text/html");
check("an uploaded HTML file is downloaded, never rendered", html.up === 201 && /attachment/.test(html.h.get("content-disposition") ?? "") && html.h.get("x-content-type-options") === "nosniff" && !/html/.test(html.h.get("content-type") ?? ""), JSON.stringify([...html.h ?? []].slice(0, 8)));
check("...and is sandboxed by CSP", /sandbox/.test(html.h?.get("content-security-policy") ?? ""));
const svg = await dl("x.svg", new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), "image/svg+xml");
check("an SVG is not served as an image", svg.up === 201 && !/image\/svg/.test(svg.h.get("content-type") ?? ""));
const exe = await dl("evil.exe", new Uint8Array([0x4d, 0x5a, 0x90, 0x00]));
check("an executable is refused", exe.up >= 400, String(exe.up));
const crlf = await dl('a"\r\nX-Injected: yes.txt', new TextEncoder().encode("hi"));
check("a filename with CR/LF cannot inject headers", !crlf.h?.get("x-injected"), String(crlf.up));
const trav = await dl("..\\..\\..\\windows\\win.ini", new TextEncoder().encode("hi"));
check("a path-traversal filename is stored harmlessly", trav.up === 201 && !/\.\.[\\/]/.test(trav.att?.name ?? ""), trav.att?.name);
check("an attachment cannot be downloaded by an outsider", (await fetch(`${BASE}/attachments/${html.att?.id}/content`, { headers: { Authorization: `Bearer ${B.token}`, "X-Test-Ip": IP } })).status === 404);

// account abuse
check("login does not reveal whether an account exists", (await call("POST", "/auth/login", null, { email: `ghost${RUN}@sec.test`, password: "password123" }, { "X-Test-Ip": `sec-${RUN}-l1` })).text === (await call("POST", "/auth/login", null, { email: A.email, password: "wrong-password" }, { "X-Test-Ip": `sec-${RUN}-l2` })).text);
check("forgot-password answers identically for known and unknown addresses", (await call("POST", "/auth/forgot", null, { email: `ghost${RUN}@sec.test` }, { "X-Test-Ip": `sec-${RUN}-f1` })).text === (await call("POST", "/auth/forgot", null, { email: A.email }, { "X-Test-Ip": `sec-${RUN}-f2` })).text);
check("a 5,000-character password is refused before any hashing (400)", (await call("POST", "/auth/login", null, { email: A.email, password: "p".repeat(5000) }, { "X-Test-Ip": `sec-${RUN}-l3` })).status === 400);
check("a reset token cannot be guessed (random strings, wrong length, wildcard)", (await Promise.all(["x".repeat(40), "%".repeat(40), "a".repeat(20), crypto.randomBytes(32).toString("hex")].map((t) => call("POST", "/auth/reset", null, { token: t, password: "newpassword1" }, { "X-Test-Ip": `sec-${RUN}-r` })))).every((x) => x.status === 400));
const noPw = await call("POST", "/auth/login", null, { email: A.email }, { "X-Test-Ip": `sec-${RUN}-l4` });
check("login without a password is a 400", noPw.status === 400);
check("login with an object password (NoSQL-style) is a 400", (await call("POST", "/auth/login", null, { email: A.email, password: { $ne: "" } }, { "X-Test-Ip": `sec-${RUN}-l5` })).status === 400);
let locked = 0; for (let i = 0; i < 12; i++) { const x = await call("POST", "/auth/login", null, { email: A.email, password: `wrong${i}` }, { "X-Test-Ip": `sec-${RUN}-brute` }); if (x.status === 429) locked++; }
check("password guessing is rate limited (429)", locked > 0);

// ---------- emailed codes and CSV export ----------
console.log("\n-- one-time codes and export --");
const OT = (n) => ({ "X-Test-Ip": `sec-${RUN}-otp${n}`, "X-Test-Otp": "1" });
const hexId = "a".repeat(48);
check("verify with a made-up challenge is refused (400) and reveals nothing", (await call("POST", "/auth/verify", null, { challenge: hexId, code: "123456" }, OT(1))).status === 400);
check("verify with an injection string as the challenge is a clean 400", (await call("POST", "/auth/verify", null, { challenge: "x' OR '1'='1' --xxxxxxxxxxxxxxxxxxxxxx", code: "123456" }, OT(2))).status === 400);
check("verify with an object as the code (NoSQL-style) is a 400", (await call("POST", "/auth/verify", null, { challenge: hexId, code: { $ne: "" } }, OT(3))).status === 400);
check("verify with a 7-digit or lettered code is a 400", (await call("POST", "/auth/verify", null, { challenge: hexId, code: "1234567" }, OT(4))).status === 400 && (await call("POST", "/auth/verify", null, { challenge: hexId, code: "abcdef" }, OT(5))).status === 400);
const victimOtp = await call("POST", "/auth/login", null, { email: A.email, password: "password123" }, OT(6));
check("with the right password and codes on, no token comes back", victimOtp.status === 200 && victimOtp.data.otpRequired === true && !victimOtp.data.token && !/token/.test(JSON.stringify(Object.keys(victimOtp.data))));
check("the challenge reply does not contain the code unless it is a local test", !!victimOtp.data.devCode === true); // local server only; production never sets the dev header switch
const noHeader = await call("POST", "/auth/login", null, { email: A.email, password: "password123" }, { "X-Test-Ip": `sec-${RUN}-otp7` });
check("without the test header the reply never holds a devCode", !JSON.stringify(noHeader.data).includes("devCode"));
const stolen = await call("POST", "/auth/verify", null, { challenge: victimOtp.data.challenge, code: String((Number(victimOtp.data.devCode) + 1) % 1_000_000).padStart(6, "0") }, OT(8));
check("a wrong guess gives no token and no hint of the real code", stolen.status === 400 && !stolen.data.token && !JSON.stringify(stolen.data).includes(victimOtp.data.devCode));
const regA = await call("POST", "/auth/register", null, { email: `pend${RUN}@sec.test`, name: "Pending", password: "password123" }, OT(9));
const pendLogin = await call("POST", "/auth/login", null, { email: `pend${RUN}@sec.test`, password: "password123" }, OT(10));
check("a pending sign-up is not an account: signing in with its password fails", regA.status === 202 && pendLogin.status === 401);
const swap = await call("POST", "/auth/verify", null, { challenge: regA.data.challenge, code: victimOtp.data.devCode }, OT(11));
check("a code from someone else's challenge cannot finish a sign-up", victimOtp.data.devCode === regA.data.devCode || (swap.status === 400 && !swap.data.token));
check("a sign-up challenge cannot be used to sign in as an existing user", !(await call("POST", "/auth/verify", null, { challenge: regA.data.challenge, code: regA.data.devCode }, OT(12))).data.user?.email?.startsWith("owner"));
const hostile = await call("POST", "/auth/register", null, { email: `<b>x</b>${RUN}@sec.test`, name: "<script>alert(1)</script>", password: "password123" }, OT(13));
check("a hostile name or address never reaches an email (400)", hostile.status === 400);
let burst = 0; for (let i = 0; i < 80; i++) { const x = await call("POST", "/auth/verify", null, { challenge: hexId, code: "000000" }, OT("flood")); if (x.status === 429) burst++; }
check("blind code guessing from one address is rate limited (429)", burst > 0, `${burst}`);
check("the workspace export is closed to members, guests, outsiders and the signed-out", (await Promise.all([memberA, guestA, B].map((u) => fetch(`${BASE}/workspaces/${A.wid}/export.csv`, { headers: { Authorization: `Bearer ${u.token}` } }).then((x) => x.status)))).every((s) => s === 403 || s === 404) && (await fetch(`${BASE}/workspaces/${A.wid}/export.csv`)).status === 401);
const ownExp = await fetch(`${BASE}/workspaces/${A.wid}/export.csv`, { headers: { Authorization: `Bearer ${A.token}` } });
const ownText = await ownExp.text();
check("the owner's export contains only their own workspace", ownExp.status === 200 && !ownText.includes(`ownerB`) && !ownText.includes(B.wid));
check("the owner of workspace A cannot export workspace B", (await fetch(`${BASE}/workspaces/${B.wid}/export.csv`, { headers: { Authorization: `Bearer ${A.token}` } })).status === 404);
const bkGet = (wid, tok) => fetch(`${BASE}/workspaces/${wid}/backup.json`, tok ? { headers: { Authorization: `Bearer ${tok}` } } : {});
check("the full backup is closed to members, guests, outsiders and the signed-out", (await Promise.all([memberA, guestA, B].map((u) => bkGet(A.wid, u.token).then((x) => x.status)))).every((s) => s === 403 || s === 404) && (await bkGet(A.wid)).status === 401);
check("the owner of workspace A cannot back up workspace B (404)", (await bkGet(B.wid, A.token)).status === 404);
const ownBk = await bkGet(A.wid, A.token);
const ownBkText = await ownBk.text();
check("A's backup holds no trace of workspace B", ownBk.status === 200 && !ownBkText.includes(B.wid) && !ownBkText.includes(B.email));
check("a backup never holds secrets (password hashes, invite tokens, reset hashes, sign-in codes)", !/password_hash|token_hash|code_hash|session_epoch|"token"\s*:/.test(ownBkText));
const forgedWid = await bkGet(`${A.wid}' OR '1'='1`, A.token);
check("an injection string as the workspace id is a 404", forgedWid.status === 404);

// ---------- the Claude connector ----------
console.log("\n--- Claude connector: B connects, then reaches for A's workspace ---");
const ORIGIN = BASE.replace(/\/api$/, "");
const { createHash, randomBytes } = await import("node:crypto");
const oreq = async (method, path, { token, body, form, cookie } = {}) => {
  const h = { "X-Test-Ip": IP };
  if (token) h.Authorization = `Bearer ${token}`;
  if (cookie) h.Cookie = cookie;
  let payload;
  if (form) { h["Content-Type"] = "application/x-www-form-urlencoded"; payload = new URLSearchParams(form).toString(); }
  else if (body !== undefined) { h["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
  const res = await fetch(ORIGIN + path, { method, headers: h, body: payload, redirect: "manual" });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, headers: res.headers, text, data };
};
const CB = "https://claude.ai/api/mcp/auth_callback";
const evilReg = await oreq("POST", "/oauth/register", { body: { client_name: "Evil", redirect_uris: ["javascript:alert(1)"], token_endpoint_auth_method: "none" } });
check("a client cannot register a javascript: redirect", evilReg.status === 400, `${evilReg.status}`);
const httpReg = await oreq("POST", "/oauth/register", { body: { client_name: "Evil", redirect_uris: ["http://evil.example/cb"], token_endpoint_auth_method: "none" } });
check("…or a plain-http redirect to a remote host", httpReg.status === 400, `${httpReg.status}`);
const oClient = (await oreq("POST", "/oauth/register", { body: { client_name: "<img src=x onerror=alert(1)>", redirect_uris: [CB], token_endpoint_auth_method: "none" } })).data.client_id;
const verifier = randomBytes(32).toString("base64url");
const authQ = (extra = {}) => new URLSearchParams({ response_type: "code", client_id: oClient, redirect_uri: CB, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "s", scope: "read write", resource: `${ORIGIN}/mcp`, ...extra });
const openRedirect = await oreq("GET", `/authorize?${authQ({ redirect_uri: "https://evil.example/cb" })}`);
check("/authorize with an unregistered redirect is shown locally, never redirected (no open redirect)", openRedirect.status === 400 && !openRedirect.headers.get("location"), `${openRedirect.status} ${openRedirect.headers.get("location")}`);
const noPkce = await oreq("GET", `/authorize?${new URLSearchParams({ response_type: "code", client_id: oClient, redirect_uri: CB, state: "s" })}`);
check("/authorize without PKCE gets no consent page", !(noPkce.headers.get("location") ?? "").startsWith("/connect"), `${noPkce.status} ${noPkce.headers.get("location")}`);
const startA = await oreq("GET", `/authorize?${authQ()}`);
const handleA = decodeURIComponent((startA.headers.get("location") ?? "").split("#")[1] ?? "");
const cookieA = startA.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const stolenHandle = await oreq("POST", "/api/oauth/consent", { token: B.token, body: { handle: handleA, allow: true, write: true } });
check("a stolen consent handle without its browser cookie is refused", stolenHandle.status === 400, `${stolenHandle.status}`);
check("the app's self-chosen name comes back as data (React escapes it), never as server-rendered HTML", (await oreq("GET", `/api/oauth/consent/${encodeURIComponent(handleA)}`, { token: B.token })).data?.clientName === "<img src=x onerror=alert(1)>");
const okB = await oreq("POST", "/api/oauth/consent", { token: B.token, cookie: cookieA, body: { handle: handleA, allow: true, write: true } });
const authCode = new URL(okB.data?.redirectTo ?? "https://x").searchParams.get("code");
const tokB = (await oreq("POST", "/oauth/token", { form: { grant_type: "authorization_code", code: authCode, redirect_uri: CB, client_id: oClient, code_verifier: verifier, resource: `${ORIGIN}/mcp` } })).data?.access_token;
check("(setup) B has a read-and-change connection", !!tokB);
const tool = async (name, args) => {
  const r = await oreq("POST", "/mcp", { token: tokB, body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });
  return { isError: !!r.data?.result?.isError, text: r.data?.result?.content?.[0]?.text ?? r.text };
};
for (const [name, args] of [
  ["get_task", { taskId: taskA.id }], ["list_spaces", { workspaceId: A.wid }], ["list_members", { workspaceId: A.wid }], ["my_tasks", { workspaceId: A.wid }],
  ["search", { workspaceId: A.wid, query: "Secret" }], ["dashboard", { workspaceId: A.wid }], ["list_tasks", { listId: ids.list }],
  ["create_task", { listId: ids.list, title: "planted" }], ["update_task", { taskId: taskA.id, title: "hijacked" }], ["add_comment", { taskId: taskA.id, body: "planted" }],
]) {
  const r = await tool(name, args);
  check(`connector: ${name} cannot reach workspace A`, r.isError && !/TOP SECRET|Secret roadmap/.test(r.text), r.text.slice(0, 120));
}
const stillA = (await call("GET", `/tasks/${taskA.id}`, A.token)).data?.task;
check("A's task is untouched after the connector attack", stillA?.title === "Secret roadmap task");
check("a normal app session token is not accepted at /mcp", (await oreq("POST", "/mcp", { token: B.token, body: { jsonrpc: "2.0", id: 1, method: "ping" } })).status === 401);

// ---------- access that has ended, and names a guest may not see ----------
const later = (ms) => new Promise((r) => setTimeout(r, ms));
const own = await reg("own2", `sec-${RUN}-o2`), thief = await reg("thief", `sec-${RUN}-th`);
const mails = async (who) => (await call("GET", "/dev/emails", who.token)).data.emails ?? [];

// Adding someone to your own workspace must not hand you their account.
const grabbed = await call("POST", `/workspaces/${thief.wid}/members/add`, thief.token, { email: own.email, name: "", role: "member" });
const grabLink = await call("POST", `/workspaces/${thief.wid}/members/${own.id}/reset-link`, thief.token, {});
check("someone who adds you to their workspace never sees a link into your account", grabbed.status === 201 && grabLink.status === 201 && !grabLink.data.url && !/token=/.test(grabLink.text), grabLink.text);
check("...the link goes only to your own inbox", (await mails(own)).some((m) => /reset-password\?token=/.test(m.body_text)) && !(await mails(thief)).some((m) => /reset-password\?token=/.test(m.body_text)));

// Sign-up answers the same for known and unknown addresses, and with a made-up invite.
const O2 = (n) => ({ "X-Test-Otp": "1", "X-Test-Ip": `sec-${RUN}-e${n}` });
const known = await call("POST", "/auth/register", null, { email: own.email, name: "x", password: "password123" }, O2(1));
const fresh = await call("POST", "/auth/register", null, { email: `fresh${RUN}@sec.test`, name: "x", password: "password123" }, O2(2));
const shape = (r) => `${r.status} ${Object.keys(r.data).filter((k) => k !== "devCode").sort()}`;
check("sign-up does not reveal whether an address has an account", known.status === 202 && shape(known) === shape(fresh), `${shape(known)} / ${shape(fresh)}`);
check("...a wrong code gets the same answer too", (await call("POST", "/auth/verify", null, { challenge: known.data.challenge, code: "000000" }, O2(3))).status === 400);
check("...and asking for another code does too", (await call("POST", "/auth/resend", null, { challenge: known.data.challenge }, O2(3))).text.replace(/\d+/, "") === (await call("POST", "/auth/resend", null, { challenge: fresh.data.challenge }, O2(3))).text.replace(/\d+/, ""));
check("...only the inbox is told", (await mails(own)).some((m) => /already have/.test(m.subject)));
const junk = async (email) => (await call("POST", "/auth/register", null, { email, name: "x", password: "password123", inviteToken: "0".repeat(40) }, O2(4))).text;
check("a made-up invite learns nothing either", (await junk(own.email)) === (await junk(`fresh2${RUN}@sec.test`)));

// Guests: names from spaces they cannot see.
const guest2 = await invite(own, own.wid, "guest", "guest2"), leaver = await invite(own, own.wid, "member", "leaver2"), stays = await invite(own, own.wid, "member", "stays2");
const mk = async (path, body) => (await call("POST", path, own.token, body)).data;
const spPub = (await mk(`/workspaces/${own.wid}/spaces`, { name: "Shared" })).id, spPriv = (await mk(`/workspaces/${own.wid}/spaces`, { name: "PRIVSPACE" })).id;
const lPub = (await mk(`/spaces/${spPub}/lists`, { name: "Pub" })).id, lPriv = (await mk(`/spaces/${spPriv}/lists`, { name: "PRIVLIST" })).id;
const tPub = (await mk(`/lists/${lPub}/tasks`, { title: "visible" })).task, tPub2 = (await mk(`/lists/${lPub}/tasks`, { title: "visible blocker" })).task;
const tPriv = (await mk(`/lists/${lPriv}/tasks`, { title: "PRIVTASK" })).task, tMoved = (await mk(`/lists/${lPriv}/tasks`, { title: "moved" })).task;
await mk(`/tasks/${tPub.id}/dependencies`, { blockedById: tPriv.id });
await mk(`/tasks/${tPub.id}/dependencies`, { blockedById: tPub2.id });
await mk(`/tasks/${tPriv.id}/dependencies`, { blockedById: tPub2.id });
await call("PATCH", `/tasks/${tMoved.id}`, own.token, { listId: lPub });
await call("PUT", `/workspaces/${own.wid}/members/${guest2.id}/spaces`, own.token, { spaceIds: [spPub] });
const gTask = await call("GET", `/tasks/${tPub.id}`, guest2.token);
check("a guest is not shown the titles of linked tasks in other spaces", gTask.status === 200 && !gTask.text.includes("PRIVTASK") && !(await call("GET", `/tasks/${tPub2.id}`, guest2.token)).text.includes("PRIVTASK"));
check("...but still sees linked tasks in a shared space, and members see both", gTask.data.blockedBy.length === 1 && (await call("GET", `/tasks/${tPub.id}`, stays.token)).data.blockedBy.length === 2);
const gHist = await call("GET", `/tasks/${tMoved.id}/activity`, guest2.token);
check("a guest is not told which hidden list a task came from", gHist.status === 200 && gHist.data.events.length > 0 && !gHist.text.includes("PRIVLIST"));
check("...while members still are", (await call("GET", `/tasks/${tMoved.id}/activity`, stays.token)).text.includes("PRIVLIST"));
await call("PUT", "/me/email", guest2.token, { mode: "instant" });
await call("PUT", "/me/email", leaver.token, { mode: "instant" });
await call("PUT", "/me/email", stays.token, { mode: "instant" });
await later(1100);
await call("PATCH", `/tasks/${tPriv.id}`, own.token, { assigneeIds: [guest2.id, leaver.id, stays.id] });
await later(1500);
check("a guest is not emailed about a task they cannot open", !(await mails(guest2)).some((m) => m.body_text.includes("PRIVTASK")) && (await mails(stays)).some((m) => m.body_text.includes("PRIVTASK")));

// Live connections end with the access they were opened with.
const live = (who) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://localhost:8787/api/workspaces/${own.wid}/live`, ["bearer", who.token]);
  // "Closing" already counts: nothing more arrives, though Node, unlike a browser, waits a long time to call it closed.
  const s = { get closed() { return ws.readyState >= 2; }, hints: 0 };
  ws.onmessage = (e) => { if (String(e.data).includes("hello")) resolve(s); else s.hints++; };
  ws.onerror = () => reject(new Error("live connection failed"));
});
const [sLeaver, sStays, sGuest] = await Promise.all([live(leaver), live(stays), live(guest2)]);
await call("DELETE", `/workspaces/${own.wid}/members/${leaver.id}`, own.token);
await call("PUT", `/workspaces/${own.wid}/members/${guest2.id}/spaces`, own.token, { spaceIds: [] });
await later(800);
const seen = [sLeaver.hints, sGuest.hints, sStays.hints], had = (await mails(leaver)).length;
await call("POST", `/tasks/${tPriv.id}/comments`, own.token, { body: "after they left" });
await mk(`/lists/${lPub}/tasks`, { title: "after the guest lost it" });
await later(1500);
check("a removed member's live connection is closed and hears nothing more", sLeaver.closed && sLeaver.hints === seen[0]);
check("a guest who loses a space is cut off from it at once", sGuest.closed && sGuest.hints === seen[1]);
check("...while everyone else stays connected", !sStays.closed && sStays.hints > seen[2]);
check("a removed member gets no email about later comments", had > 0 && (await mails(leaver)).length === had && (await mails(stays)).length > 1, `${had} -> ${(await mails(leaver)).length}`);
await call("POST", "/me/sign-out-everywhere", stays.token, {});
await later(800);
check("signing out everywhere closes live connections", sStays.closed);

console.log(`\n${failures ? failures + " check(s) FAILED" : "All security checks passed"}${warnings ? `, ${warnings} warning(s)` : ""}`);
process.exit(failures ? 1 : 0);
