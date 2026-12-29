// Email-domain restriction test. Two phases, because it needs an account that already exists from before the policy:
//   1. Start the API normally (npm run dev:api)                 -> node apps/api/scripts/restrict.mjs prepare
//   2. Restart it with the policy on:
//        npx wrangler dev -c wrangler.jsonc -c near-db/wrangler.jsonc --port 8787 --var ALLOWED_EMAIL_DOMAINS:netcomlearning.com   (from apps/api)
//                                                                 -> node apps/api/scripts/restrict.mjs verify
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BASE = process.env.BASE ?? "http://localhost:8787/api";
const STATE = join(tmpdir(), "teampm-restrict-state.json");
const run = Date.now();
let failures = 0;
const check = (name, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  " + extra}`); if (!cond) failures++; };
const call = async (method, path, token, body) => {
  const res = await fetch(BASE + path, {
    method, headers: { "Content-Type": "application/json", "X-Test-Ip": `restrict-${run}`, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
};
const reg = (email, extra = {}) => call("POST", "/auth/register", null, { email, name: "Tester", password: "password123", ...extra });

const phase = process.argv[2];
if (phase === "prepare") {
  const email = `legacy${run}@test.dev`;
  const r = await reg(email);
  if (r.status !== 201) { console.log("prepare failed (is the server running WITHOUT the restriction?)", r.status, JSON.stringify(r.data)); process.exit(1); }
  writeFileSync(STATE, JSON.stringify({ email, token: r.data.token }));
  console.log(`Created a pre-existing non-company account (${email}). Now restart the API with the restriction and run: verify`);
  process.exit(0);
}

if (phase !== "verify") { console.log("usage: restrict.mjs prepare | verify"); process.exit(1); }
const legacy = JSON.parse(readFileSync(STATE, "utf8"));

let r = await call("GET", "/auth/config");
check("config advertises the allowed domain", r.status === 200 && r.data.allowedDomains?.join() === "netcomlearning.com", JSON.stringify(r.data));
if (!r.data.allowedDomains?.length) { console.log("The server is not running with the restriction; see the header of this file."); process.exit(1); }

const good = `owner${run}@netcomlearning.com`;
r = await reg(good);
check("an allowed address can register", r.status === 201 && !!r.data.token, JSON.stringify(r.data));
const goodToken = r.data.token;
r = await call("GET", "/me", goodToken);
check("its session works", r.status === 200 && r.data.user.email === good);

r = await reg(`someone${run}@gmail.com`);
check("a Gmail address cannot register (403)", r.status === 403 && /netcomlearning\.com/.test(r.data.error?.message ?? ""), JSON.stringify(r.data));
for (const bad of [`x${run}@netcomlearning.com.evil.io`, `x${run}@evilnetcomlearning.com`, `x${run}@mail.netcomlearning.com`, `netcomlearning.com@gmail.com`]) {
  r = await reg(bad);
  check(`look-alike "${bad.replace(String(run), "")}" cannot register (403)`, r.status === 403, `got ${r.status}`);
}
r = await reg(`Mixed${run}@NetcomLearning.COM`);
check("domain matching ignores case", r.status === 201, JSON.stringify(r.data));

r = await call("POST", "/auth/login", null, { email: legacy.email, password: "password123" });
check("an existing non-company account cannot sign in (403)", r.status === 403 && /netcomlearning\.com/.test(r.data.error?.message ?? ""), JSON.stringify(r.data));
r = await call("POST", "/auth/login", null, { email: good, password: "password123" });
check("an allowed account signs in", r.status === 200 && !!r.data.token);
r = await call("POST", "/auth/login", null, { email: good, password: "wrong-password" });
check("wrong passwords are still refused (401)", r.status === 401);

r = await call("GET", "/me", legacy.token);
check("an old session from before the policy is ended (401)", r.status === 401, `got ${r.status}`);

const inv = (await call("POST", `/workspaces/${(await call("GET", "/me", goodToken)).data.workspaces[0].id}/invites`, goodToken, { role: "member" })).data.token;
r = await reg(`invitee${run}@gmail.com`, { inviteToken: inv });
check("an invite does not bypass the domain rule (403)", r.status === 403);
r = await reg(`invitee${run}@netcomlearning.com`, { inviteToken: inv });
check("an allowed invitee can join through an invite", r.status === 201);

console.log(failures ? `\n${failures} check(s) FAILED` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
