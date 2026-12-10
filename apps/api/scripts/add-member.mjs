// End-to-end checks of adding people by email: who may add which role, the invite email, the invite only working for
// that address, people who already have an account being added at once, resending, and revoking.
// Needs `npm run dev:api` (http://localhost:8787) running with the local .dev.vars (EMAIL_PROVIDER=log).
// Usage: node apps/api/scripts/add-member.mjs
const BASE = process.env.BASE ?? "http://localhost:8787/api";
const RUN = Date.now().toString(36);
let failures = 0, passes = 0;
const check = (name, ok, extra = "") => { if (ok) passes++; else failures++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${extra}`}`); };
async function call(method, path, token, body) {
  const res = await fetch(BASE + path, {
    method, signal: AbortSignal.timeout(15000), body: body ? JSON.stringify(body) : undefined,
    headers: { "Content-Type": "application/json", "X-Test-Ip": `add-${RUN}`, "X-Test-Otp": "0", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const addr = (who) => `${who}${RUN}@test.dev`;
const register = async (who, inviteToken) => call("POST", "/auth/register", null, { email: addr(who), name: `${who} Person`, password: "password123", ...(inviteToken ? { inviteToken } : {}) });
const tokenOf = (link) => link.split("/invite/")[1];

// ---------- setup: an owner, an admin (joined by link), a member ----------
const owner = (await register("owen")).data.token;
const wid = (await call("GET", "/me", owner)).data.workspaces[0].id;
const add = (tok, body) => call("POST", `/workspaces/${wid}/members/add`, tok, body);
const roleIn = async (tok) => (await call("GET", "/me", tok)).data.workspaces?.find((w) => w.id === wid)?.role;
let inv = (await call("POST", `/workspaces/${wid}/invites`, owner, { role: "admin" })).data.token;
const admin = (await register("adele", inv)).data.token;
inv = (await call("POST", `/workspaces/${wid}/invites`, owner, { role: "member" })).data.token;
const member = (await register("milo", inv)).data.token;
check("(setup) owner, admin and member", (await roleIn(admin)) === "admin" && (await roleIn(member)) === "member");

// ---------- who may add which role ----------
let r = await add(owner, { email: addr("anna"), name: "Anna Admin", role: "admin" });
check("the owner can add an admin by email", r.status === 201 && r.data.status === "invited" && r.data.role === "admin", JSON.stringify(r.data));
check("…and the invite email went out", r.data.emailed === true);
const annaLink = r.data.link;
r = await add(owner, { email: addr("gail"), role: "guest" });
check("the owner can add a guest", r.status === 201 && r.data.role === "guest");
r = await add(owner, { email: addr("mia"), role: "member" });
check("the owner can add a member", r.status === 201);
r = await add(admin, { email: addr("ned"), name: "Ned New", role: "member" });
check("an admin can add a member", r.status === 201 && r.data.emailed);
const nedLink = r.data.link;
check("an admin can add a guest", (await add(admin, { email: addr("gwen"), role: "guest" })).status === 201);
r = await add(admin, { email: addr("ada2"), role: "admin" });
check("an admin cannot add an admin (403)", r.status === 403);
check("a member cannot add anyone (403)", (await add(member, { email: addr("zed"), role: "member" })).status === 403);
check("nobody can add an owner (400)", (await add(owner, { email: addr("olly"), role: "owner" })).status === 400);
check("a bad email address is refused (400)", (await add(owner, { email: "not-an-email", role: "member" })).status === 400);
check("signed out is refused (401)", (await add(null, { email: addr("x"), role: "member" })).status === 401);

// ---------- the invite and its email ----------
const preview = await call("GET", `/auth/invite/${tokenOf(nedLink)}`, null);
check("the invite link shows the workspace, role and address before sign-up", preview.status === 200 && preview.data.email === addr("ned") && preview.data.role === "member" && preview.data.name === "Ned New" && !!preview.data.workspaceName && preview.data.invitedBy === "adele Person", JSON.stringify(preview.data));
check("a made-up invite shows nothing (404)", (await call("GET", "/auth/invite/nope", null)).status === 404);
r = await register("stranger", tokenOf(nedLink));
check("someone else cannot use an invite sent to Ned (403)", r.status === 403 && /different email/.test(JSON.stringify(r.data)));
const stranger = r.data.token ? r.data.token : (await register("stranger")).data.token;
check("…nor accept it while signed in as someone else (403)", (await call("POST", `/invites/${tokenOf(nedLink)}/accept`, stranger)).status === 403);
r = await register("ned", tokenOf(nedLink));
check("Ned can sign up with the emailed invite", r.status === 201 && !!r.data.token, JSON.stringify(r.data));
const ned = r.data.token;
check("…and lands in the workspace as a member", (await roleIn(ned)) === "member");
const mails = (await call("GET", "/dev/emails", ned)).data.emails ?? [];
const mail = mails.find((m) => m.subject.includes("added you to"));
check("Ned got an email saying he was added", !!mail && mail.subject.startsWith("adele Person added you to"), JSON.stringify(mails.map((m) => m.subject)));
check("…which greets him, names the role and has the link", !!mail && mail.body_text.includes("Hi Ned New,") && mail.body_text.includes("as a member") && mail.body_text.includes(nedLink));
check("the invite cannot be used twice", (await call("GET", `/auth/invite/${tokenOf(nedLink)}`, null)).status === 404);
check("adding Ned again says he is already in (409)", (await add(owner, { email: addr("ned"), role: "member" })).status === 409);

// ---------- people who already have an account ----------
const sol = (await register("sol")).data.token; // has their own workspace, not this one
r = await add(admin, { email: addr("sol"), role: "member" });
check("someone with an account is added at once", r.status === 201 && r.data.status === "added" && (await roleIn(sol)) === "member", JSON.stringify(r.data));
const solMail = ((await call("GET", "/dev/emails", sol)).data.emails ?? []).find((m) => m.subject.includes("added you to"));
check("…and emailed to let them know (sign in, no sign-up)", !!solMail && solMail.body_text.includes("Sign in with your usual email"));
check("…and appears in the member list", (await call("GET", `/workspaces/${wid}/members`, owner)).data.members.some((m) => m.email === addr("sol")));
check("the email address is matched without regard to case", (await add(owner, { email: addr("SOL").replace("SOL", "SOL"), role: "member" })).status === 409);

// ---------- pending invites, resend, revoke ----------
let list = (await call("GET", `/workspaces/${wid}/invites`, owner)).data.invites;
const annaInv = list.find((i) => i.email === addr("anna"));
check("pending invites show who they were sent to", !!annaInv && annaInv.name === "Anna Admin" && annaInv.role === "admin" && annaInv.maxUses === 1);
check("Ned's used invite is no longer pending", !list.some((i) => i.email === addr("ned")));
r = await add(owner, { email: addr("anna"), name: "Anna Admin", role: "admin" });
list = (await call("GET", `/workspaces/${wid}/invites`, owner)).data.invites;
check("resending replaces the earlier invite (one pending per address)", r.status === 201 && list.filter((i) => i.email === addr("anna")).length === 1);
check("…and the old link stops working", (await call("GET", `/auth/invite/${tokenOf(annaLink)}`, null)).status === 404);
const anna2 = r.data.link;
const annaRow = list.find((i) => i.email === addr("anna"));
check("an admin cannot revoke the owner's admin invite (403)", (await call("DELETE", `/workspaces/${wid}/invites/${annaRow.id}`, admin)).status === 403);
check("the owner can revoke it", (await call("DELETE", `/workspaces/${wid}/invites/${annaRow.id}`, owner)).status === 200);
r = await register("anna", tokenOf(anna2));
check("a revoked invite cannot be used", r.status === 400);

// ---------- the domain rule still applies ----------
// (Locally any domain is accepted; production limits addresses to the company domain with ALLOWED_EMAIL_DOMAINS.)
check("an address with a different domain is accepted locally", (await add(owner, { email: `ext${RUN}@elsewhere.example`, role: "guest" })).status === 201);

// ---------- renaming the workspace (owner only) ----------
const ren = (tok, name) => call("PATCH", `/workspaces/${wid}`, tok, { name });
r = await ren(owner, "  Netcom Learning Product Team  ");
check("the owner can rename the workspace (trimmed)", r.status === 200 && r.data.name === "Netcom Learning Product Team");
check("…and everyone sees the new name", (await call("GET", "/me", member)).data.workspaces.find((w) => w.id === wid)?.name === "Netcom Learning Product Team");
check("an admin cannot rename it (403)", (await ren(admin, "Admin's pick")).status === 403);
check("a member cannot rename it (403)", (await ren(member, "Member's pick")).status === 403);
check("someone outside cannot rename it", [403, 404].includes((await ren(stranger, "Hijacked")).status));
check("an empty name is refused (400)", (await ren(owner, "   ")).status === 400);
check("a name over 80 characters is refused (400)", (await ren(owner, "x".repeat(81))).status === 400);
check("signed out is refused (401)", (await ren(null, "Nope")).status === 401);
check("the name is unchanged after the refused attempts", (await call("GET", "/me", owner)).data.workspaces.find((w) => w.id === wid)?.name === "Netcom Learning Product Team");

// ---------- workspace time zone (owner only) ----------
const tz = (tok, timezone) => call("PATCH", `/workspaces/${wid}`, tok, { timezone });
check("a workspace starts in India time", (await call("GET", "/me", owner)).data.workspaces.find((w) => w.id === wid)?.timezone === "Asia/Kolkata");
r = await tz(owner, "America/New_York");
check("the owner can change the time zone", r.status === 200 && r.data.timezone === "America/New_York" && r.data.name === "Netcom Learning Product Team");
check("…and everyone sees it", (await call("GET", "/me", member)).data.workspaces.find((w) => w.id === wid)?.timezone === "America/New_York");
check("an admin cannot change it (403)", (await tz(admin, "Europe/London")).status === 403);
check("a member cannot change it (403)", (await tz(member, "Europe/London")).status === 403);
check("a made-up time zone is refused (400)", (await tz(owner, "Mars/Olympus")).status === 400);
check("an empty change is refused (400)", (await call("PATCH", `/workspaces/${wid}`, owner, {})).status === 400);
r = await call("GET", `/workspaces/${wid}/dashboard`, owner);
check("the dashboard still works in another time zone", r.status === 200 && r.data.completedByWeek.length === 8 && /^\d{4}-\d{2}-\d{2}$/.test(r.data.completedByWeek[7].weekStart));
check("the dashboard's weeks start on Monday", r.data.completedByWeek.every((w) => new Date(w.weekStart + "T00:00:00Z").getUTCDay() === 1));
check("changing it back works", (await tz(owner, "Asia/Kolkata")).data?.timezone === "Asia/Kolkata");

console.log(failures ? `\n${failures} check(s) FAILED, ${passes} passed` : `\nAll ${passes} checks passed`);
process.exit(failures ? 1 : 0);
