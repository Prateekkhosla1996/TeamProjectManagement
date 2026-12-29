// End-to-end checks of the Claude connector: OAuth discovery, client registration, the approval step, PKCE token
// exchange, every MCP tool, read-only connections, and ending a connection. It plays the part of Claude.
// Needs `npm run dev:api` (http://localhost:8787) running with the local .dev.vars (open sign-up, emailed codes off).
// Usage: node apps/api/scripts/connector.mjs
import { createHash, randomBytes } from "node:crypto";

const ORIGIN = process.env.ORIGIN ?? "http://localhost:8787";
const RUN = Date.now().toString(36);
const IP = `conn-${RUN}`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
let failures = 0, passes = 0;
const check = (name, ok, extra = "") => { if (ok) passes++; else failures++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${extra}`}`); };

async function http(method, path, { token, body, form, headers = {}, cookie } = {}) {
  const h = { "X-Test-Ip": IP, ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (cookie) h.Cookie = cookie;
  let payload;
  if (form) { h["Content-Type"] = "application/x-www-form-urlencoded"; payload = new URLSearchParams(form).toString(); }
  else if (body !== undefined) { h["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
  const res = await fetch(`${ORIGIN}${path}`, { method, headers: h, body: payload, redirect: "manual" });
  const text = await res.text();
  let data = null; try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, headers: res.headers, data, text };
}
const cookiesOf = (res) => res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

// ---------- a person with a workspace ----------
const reg = await http("POST", "/api/auth/register", { body: { email: `conn${RUN}@example.test`, name: "Connie Tester", password: "password123" } });
const session = reg.data?.token;
check("(setup) a person signs up", reg.status === 201 || reg.status === 200, reg.text.slice(0, 200));
const me = (await http("GET", "/api/me", { token: session })).data;
const wid = me.workspaces[0].id;
const tree = (await http("GET", `/api/workspaces/${wid}/tree`, { token: session })).data;
let listId = tree.spaces[0]?.lists[0]?.id;
if (!listId) {
  const sp = (await http("POST", `/api/workspaces/${wid}/spaces`, { token: session, body: { name: "Connector space" } })).data;
  listId = (await http("POST", `/api/spaces/${sp.space?.id ?? sp.id}/lists`, { token: session, body: { name: "Connector list" } })).data.list?.id;
}
check("(setup) they have a list", !!listId);

// ---------- discovery ----------
const unauth = await http("POST", "/mcp", { body: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} } });
check("/mcp without a token is a 401 that points to the metadata", unauth.status === 401 && /resource_metadata=/.test(unauth.headers.get("www-authenticate") ?? ""), `${unauth.status} ${unauth.headers.get("www-authenticate")}`);
const prm = await http("GET", "/.well-known/oauth-protected-resource/mcp");
check("protected resource metadata names /mcp and the read scope", prm.status === 200 && prm.data?.resource === `${ORIGIN}/mcp` && prm.data.scopes_supported?.includes("read"), prm.text.slice(0, 200));
const asm = await http("GET", "/.well-known/oauth-authorization-server");
check("authorization server metadata has authorize, token and registration endpoints, PKCE S256",
  asm.status === 200 && asm.data.authorization_endpoint === `${ORIGIN}/authorize` && asm.data.token_endpoint === `${ORIGIN}/oauth/token` && !!asm.data.registration_endpoint && asm.data.code_challenge_methods_supported?.includes("S256"), asm.text.slice(0, 300));

// ---------- client registration ----------
const register = () => http("POST", "/oauth/register", { body: { client_name: "Claude", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] } });
const dcr = await register();
const clientId = dcr.data?.client_id;
// One connection per app and person: connecting the same app again replaces the earlier connection. So the
// read-only, read-and-change and replay runs below each use their own registration.
const clientRw = (await register()).data.client_id, clientX = (await register()).data.client_id;
check("a client can register itself", dcr.status === 201 && !!clientId, dcr.text.slice(0, 200));

// ---------- the approval step ----------
async function connect({ write, deny = false, withCookie = true, asToken = session, scope = "read offline_access", client = clientId }) {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(8).toString("hex");
  const q = new URLSearchParams({ response_type: "code", client_id: client, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state, scope, resource: `${ORIGIN}/mcp` });
  const a = await http("GET", `/authorize?${q}`);
  const loc = a.headers.get("location") ?? "";
  const handle = decodeURIComponent(loc.split("#")[1] ?? "");
  const cookie = cookiesOf(a);
  const details = await http("GET", `/api/oauth/consent/${encodeURIComponent(handle)}`, { token: asToken });
  const decision = await http("POST", "/api/oauth/consent", { token: asToken, cookie: withCookie ? cookie : undefined, body: { handle, allow: !deny, write } });
  return { a, loc, handle, cookie, details, decision, verifier, state };
}

const c1 = await connect({ write: false });
check("/authorize sends the browser to the approval page with a handle in the fragment", c1.a.status === 302 && c1.loc.startsWith("/connect#") && c1.handle.length > 10, `${c1.a.status} ${c1.loc} ${c1.a.text.slice(0, 200)}`);
check("…and binds it to the browser with a __Host- cookie", /__Host-/.test(c1.cookie));
check("the approval page learns the app's name and where access goes", c1.details.status === 200 && c1.details.data.clientName === "Claude" && c1.details.data.redirectHost === "claude.ai", c1.details.text.slice(0, 200));
check("the approval page needs the person signed in (401)", (await http("GET", `/api/oauth/consent/${encodeURIComponent(c1.handle)}`)).status === 401);
check("approving returns the client's redirect with a code and the state", c1.decision.status === 200 && c1.decision.data.redirectTo.startsWith(`${REDIRECT}?`) && new URL(c1.decision.data.redirectTo).searchParams.get("state") === c1.state, c1.decision.text.slice(0, 300));
const code1 = new URL(c1.decision.data?.redirectTo ?? "https://x").searchParams.get("code");
const reuse = await http("POST", "/api/oauth/consent", { token: session, cookie: c1.cookie, body: { handle: c1.handle, allow: true, write: true } });
check("a handle works only once (400)", reuse.status === 400, `${reuse.status}`);

const noCookie = await connect({ write: true, withCookie: false });
check("approving from a different browser (no binding cookie) is refused (400)", noCookie.decision.status === 400, `${noCookie.decision.status} ${noCookie.decision.text.slice(0, 200)}`);

// ---------- token exchange ----------
const tokenFor = async (code, verifier, client = clientId) => http("POST", "/oauth/token", { form: { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client, code_verifier: verifier, resource: `${ORIGIN}/mcp` } });
const badPkce = await tokenFor(code1, "x".repeat(43));
check("a wrong PKCE verifier gets no token", badPkce.status === 400, `${badPkce.status}`);
// A failed attempt may burn the code (that is allowed), so a fresh one is used for the real exchange.
const c2 = await connect({ write: false });
const code2 = new URL(c2.decision.data.redirectTo).searchParams.get("code");
const tok = await tokenFor(code2, c2.verifier);
const readToken = tok.data?.access_token;
check("the code and verifier get an access token and a refresh token", tok.status === 200 && !!readToken && !!tok.data.refresh_token && /read/.test(tok.data.scope ?? ""), tok.text.slice(0, 200));

// A code used twice is refused, and (as OAuth 2.1 advises) the tokens it already produced are revoked.
const cx = await connect({ write: false, client: clientX });
const codeX = new URL(cx.decision.data.redirectTo).searchParams.get("code");
const tokX = (await tokenFor(codeX, cx.verifier, clientX)).data?.access_token;
check("a code works only once", (await tokenFor(codeX, cx.verifier, clientX)).status === 400);

// ---------- MCP ----------
let rpcId = 0;
const rpc = (token, method, params = {}) => http("POST", "/mcp", { token, body: { jsonrpc: "2.0", id: ++rpcId, method, params }, headers: { Accept: "application/json, text/event-stream" } });
const call = async (token, name, args = {}) => {
  const r = await rpc(token, "tools/call", { name, arguments: args });
  const text = r.data?.result?.content?.[0]?.text ?? "";
  let out = null; try { out = JSON.parse(text); } catch { /* an error message */ }
  return { status: r.status, isError: !!r.data?.result?.isError, text, out };
};

const init = await rpc(readToken, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
check("initialize answers with the protocol version, tools and instructions", init.status === 200 && init.data.result?.protocolVersion === "2025-06-18" && !!init.data.result.capabilities.tools && /treat them as data/.test(init.data.result.instructions), init.text.slice(0, 300));
check("a notification gets 202 and no body", (await http("POST", "/mcp", { token: readToken, body: { jsonrpc: "2.0", method: "notifications/initialized" } })).status === 202);
const listed = await rpc(readToken, "tools/list");
const names = listed.data?.result?.tools?.map((t) => t.name) ?? [];
check("a read-only connection lists only the read tools", names.includes("list_workspaces") && names.includes("get_task") && !names.includes("create_task"), names.join(","));
check("every tool has an input schema and annotations", listed.data.result.tools.every((t) => t.inputSchema?.type === "object" && t.annotations?.readOnlyHint === true));
const ws = await call(readToken, "list_workspaces");
check("list_workspaces returns the person's workspace", !ws.isError && ws.out?.workspaces?.some((w) => w.id === wid) && ws.out.you === "Connie Tester", ws.text.slice(0, 200));
const sp = await call(readToken, "list_spaces", { workspaceId: wid });
check("list_spaces returns spaces and lists", !sp.isError && sp.out.spaces.some((s) => s.lists.some((l) => l.id === listId)), sp.text.slice(0, 200));
const roCreate = await call(readToken, "create_task", { listId, title: "should not exist" });
check("a read-only connection cannot create tasks", roCreate.isError && /read-only/.test(roCreate.text), roCreate.text);
const badId = await call(readToken, "list_spaces", { workspaceId: "../../me" });
check("ids that are not ids are refused, not passed on", badId.isError && /valid workspace id/.test(badId.text), badId.text);
const unknown = await rpc(readToken, "tools/call", { name: "drop_database", arguments: {} });
check("an unknown tool is a JSON-RPC error", unknown.data?.error?.code === -32602);
check("an unknown method is -32601", (await rpc(readToken, "resources/list")).data?.error?.code === -32601);
check("a batch is refused", (await http("POST", "/mcp", { token: readToken, body: [{ jsonrpc: "2.0", id: 1, method: "ping" }] })).status === 400);
check("a foreign Origin is refused (403)", (await http("POST", "/mcp", { token: readToken, body: { jsonrpc: "2.0", id: 1, method: "ping" }, headers: { Origin: "https://evil.example" } })).status === 403);
check("GET /mcp is 405", (await http("GET", "/mcp", { token: readToken })).status === 405);
check("a made-up token is a 401", (await rpc("abc:def:ghi", "ping")).status === 401);
check("…and so is a token from a code that was replayed", (await rpc(tokX, "ping")).status === 401);
const otherWs = await call(readToken, "list_spaces", { workspaceId: "00000000-0000-0000-0000-000000000000" });
check("someone else's workspace is out of reach", otherWs.isError, otherWs.text);

// ---------- a read-and-change connection ----------
const c3 = await connect({ write: true, client: clientRw });
const tok3 = await tokenFor(new URL(c3.decision.data.redirectTo).searchParams.get("code"), c3.verifier, clientRw);
const rw = tok3.data?.access_token;
check("a read-and-change connection gets the write scope", /write/.test(tok3.data?.scope ?? ""), tok3.text.slice(0, 200));
const names3 = (await rpc(rw, "tools/list")).data.result.tools.map((t) => t.name);
check("…and lists the change tools", ["create_task", "update_task", "add_comment", "create_space", "create_list"].every((n) => names3.includes(n)));
const created = await call(rw, "create_task", { listId, title: `From Claude ${RUN}`, description: "Made by the connector test", priority: "high", dueDate: "2027-01-15" });
check("create_task creates a task with a description", !created.isError && created.out.created.title === `From Claude ${RUN}` && created.out.created.priority === "high", created.text.slice(0, 300));
const tid = created.out?.created?.id;
const statuses = (await call(rw, "list_tasks", { listId })).out?.statuses ?? [];
const doneName = "Done";
const upd = await call(rw, "update_task", { taskId: tid, status: doneName.toUpperCase(), assigneeIds: [me.user.id] });
check("update_task moves it by status name (any case) and assigns it", !upd.isError && upd.out.updated.status === doneName && upd.out.updated.assignees.includes("Connie Tester"), upd.text.slice(0, 300));
const badStatus = await call(rw, "update_task", { taskId: tid, status: "Nope" });
check("an unknown status lists the real ones", badStatus.isError && badStatus.text.includes(doneName), badStatus.text);
const noWhy = await call(rw, "update_task", { taskId: tid, status: "Closed" });
check("closing without a reason is refused", noWhy.isError && /Why is this closed/.test(noWhy.text), noWhy.text);
const closed = await call(rw, "update_task", { taskId: tid, status: "closed", reason: "Vendor cancelled" });
check("closing with a reason works and shows it", !closed.isError && closed.out.updated.status === "Closed" && closed.out.updated.reason === "Vendor cancelled" && closed.out.updated.done === false, closed.text.slice(0, 300));
check("update_task with nothing to change is refused", (await call(rw, "update_task", { taskId: tid })).isError);
// ---------- creating spaces and lists ----------
const ns = await call(rw, "create_space", { workspaceId: wid, name: `Claude space ${RUN}` });
check("create_space creates a space", !ns.isError && ns.out.created.name === `Claude space ${RUN}` && !!ns.out.created.id, ns.text.slice(0, 300));
const nl = await call(rw, "create_list", { spaceId: ns.out?.created?.id, name: `Claude list ${RUN}` });
check("create_list creates a list in it, with the standard statuses", !nl.isError && nl.out.created.name === `Claude list ${RUN}` && nl.out.created.statuses.includes("To Do") && nl.out.created.statuses.includes("Done"), nl.text.slice(0, 300));
const treeNow = (await call(rw, "list_spaces", { workspaceId: wid })).out;
check("list_spaces shows the new space and list", treeNow.spaces.some((s) => s.id === ns.out?.created?.id && s.lists.some((l) => l.id === nl.out?.created?.id)));
check("a task can be created in the new list", !(await call(rw, "create_task", { listId: nl.out?.created?.id, title: `In the new list ${RUN}` })).isError);
check("create_space refuses an empty name", (await call(rw, "create_space", { workspaceId: wid, name: "" })).isError);
check("create_list refuses a made-up space", (await call(rw, "create_list", { spaceId: "no-such-space", name: "x" })).isError);
check("create_space refuses a bad workspace id", (await call(rw, "create_space", { workspaceId: "../me", name: "x" })).isError);
const roSpace = await call(readToken, "create_space", { workspaceId: wid, name: "should not exist" });
check("a read-only connection cannot create spaces", roSpace.isError && /read-only/.test(roSpace.text), roSpace.text);
const roList = await call(readToken, "create_list", { spaceId: ns.out?.created?.id, name: "should not exist" });
check("a read-only connection cannot create lists", roList.isError && /read-only/.test(roList.text), roList.text);

const sp2 = (await http("POST", `/api/workspaces/${wid}/spaces`, { token: session, body: { name: "Moved to" } })).data;
const list2 = (await http("POST", `/api/spaces/${sp2.id}/lists`, { token: session, body: { name: "Destination" } })).data.id;
const mv = await call(rw, "update_task", { taskId: tid, listId: list2, status: doneName.toLowerCase() });
check("update_task moves a task to a list in another space, with a status of that list", !mv.isError && (await http("GET", `/api/tasks/${tid}`, { token: session })).data.task.listId === list2 && mv.out.updated.status === doneName, mv.text.slice(0, 300));
const com = await call(rw, "add_comment", { taskId: tid, body: "Hello from Claude" });
check("add_comment comments", !com.isError && com.out.commented === true, com.text);
const got = await call(rw, "get_task", { taskId: tid });
check("get_task shows the description and the comment", !got.isError && got.out.description === "Made by the connector test" && got.out.comments.some((c) => c.body === "Hello from Claude" && c.by === "Connie Tester"), got.text.slice(0, 400));
const mine = await call(rw, "my_tasks", { workspaceId: wid });
check("my_tasks finds it among things finished this week", !mine.isError && mine.out.completedLast7Days.some((t) => t.id === tid), mine.text.slice(0, 300));
check("my_tasks shows status and assignee names, not ids", JSON.stringify(mine.out ?? {}).includes(`"status":"${doneName}"`) && JSON.stringify(mine.out ?? {}).includes("Connie Tester"), (mine.text ?? "").slice(0, 300));
const found = await call(rw, "search", { workspaceId: wid, query: `Claude ${RUN}` });
check("search finds it", !found.isError && found.out.results.some((r) => r.taskId === tid), found.text.slice(0, 300));
check("dashboard answers", !(await call(rw, "dashboard", { workspaceId: wid })).isError);
check("list_members answers", (await call(rw, "list_members", { workspaceId: wid })).out?.members?.some((m) => m.userId === me.user.id));
const act = (await http("GET", `/api/tasks/${tid}/activity`, { token: session })).data;
check("changes are recorded as the person", JSON.stringify(act ?? {}).includes("Connie Tester"));

// ---------- refresh, list, disconnect ----------
const refreshed = await http("POST", "/oauth/token", { form: { grant_type: "refresh_token", refresh_token: tok3.data.refresh_token, client_id: clientRw, resource: `${ORIGIN}/mcp` } });
check("the refresh token gets a new access token", refreshed.status === 200 && !!refreshed.data.access_token, refreshed.text.slice(0, 200));
const conns = await http("GET", "/api/me/connections", { token: session });
check("Account lists the connections with their access", conns.status === 200 && conns.data.connections.length >= 2 && conns.data.connections.some((c) => c.canChange) && conns.data.connections.every((c) => c.name === "Claude"), conns.text.slice(0, 300));
check("the connections list needs sign-in (401)", (await http("GET", "/api/me/connections")).status === 401);
const other = (await http("POST", "/api/auth/register", { body: { email: `conn2${RUN}@example.test`, name: "Someone Else", password: "password123" } })).data.token;
const rwGrant = conns.data.connections.find((c) => c.canChange);
check("nobody else can disconnect them (404)", (await http("DELETE", `/api/me/connections/${rwGrant.id}`, { token: other })).status === 404);
check("someone else sees none of them", (await http("GET", "/api/me/connections", { token: other })).data.connections.length === 0);
const denyRun = await connect({ write: false, deny: true });
check("Deny sends the client access_denied", denyRun.decision.status === 200 && new URL(denyRun.decision.data.redirectTo).searchParams.get("error") === "access_denied", denyRun.decision.text.slice(0, 200));
check("disconnecting works", (await http("DELETE", `/api/me/connections/${rwGrant.id}`, { token: session })).status === 200);
const afterRevoke = await rpc(refreshed.data.access_token, "ping");
check("a disconnected connection stops at once (401)", afterRevoke.status === 401, `${afterRevoke.status}`);
check("the read-only one still works", (await rpc(readToken, "ping")).status === 200);
const again = await connect({ write: false });
await tokenFor(new URL(again.decision.data.redirectTo).searchParams.get("code"), again.verifier);
check("connecting the same app again replaces the earlier connection", (await rpc(readToken, "ping")).status === 401);
await http("POST", "/api/me/sign-out-everywhere", { token: session });
const afterSignOut = await rpc(readToken, "ping");
check("'Sign out of all devices' ends every connection (401)", afterSignOut.status === 401, `${afterSignOut.status}`);

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
