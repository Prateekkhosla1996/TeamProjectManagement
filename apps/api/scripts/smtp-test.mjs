// End-to-end test of the built-in SMTP sender. It hosts a fake mail server, so no real email is sent anywhere.
// Start the API pointed at it (from apps/api), then run this script:
//   npx wrangler dev -c wrangler.jsonc -c near-db/wrangler.jsonc --port 8787 --var EMAIL_PROVIDER:smtp --var SMTP_HOST:127.0.0.1 --var SMTP_PORT:2525 \
//       --var SMTP_SECURITY:none --var SMTP_USER:mailer --var SMTP_PASS:s3cret --var EMAIL_FROM:noreply@netcomlearning.com
//   node apps/api/scripts/smtp-test.mjs
// (Encrypted modes STARTTLS/TLS cannot be exercised locally because the runtime insists on a trusted certificate.)
import net from "node:net";

const BASE = process.env.BASE ?? "http://localhost:8787/api";
const run = Date.now();
let failures = 0;
const check = (name, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  " + extra}`); if (!cond) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (method, path, token, body) => {
  const res = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", "X-Test-Ip": `smtp-${run}`, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => ({})) };
};

// ---------- fake mail server ----------
const cfg = { mechs: "PLAIN LOGIN", user: "mailer", pass: "s3cret" };
const delivered = [];       // complete messages the server accepted
const stats = { authFailures: 0, rcptAttempts: new Map(), sessions: 0 };
const server = net.createServer((sock) => {
  stats.sessions++;
  let buf = "", data = null, mail = null, authed = false, authStage = null, loginUser = "";
  const say = (s) => sock.write(s + "\r\n");
  say("220 fake.test ESMTP");
  const finishAuth = (u, p) => { if (u === cfg.user && p === cfg.pass) { authed = true; say("235 2.7.0 Authentication successful"); } else { stats.authFailures++; say("535 5.7.8 Authentication credentials invalid"); } };
  sock.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let i;
    while ((i = buf.indexOf("\r\n")) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 2);
      if (data) {
        if (line === ".") { delivered.push({ ...mail, data: data.join("\r\n"), authed }); data = null; mail = null; say("250 2.0.0 queued"); }
        else data.push(line.startsWith("..") ? line.slice(1) : line);
        continue;
      }
      if (authStage === "plain") { authStage = null; const [, u, p] = Buffer.from(line, "base64").toString("utf8").split("\u0000"); finishAuth(u, p); continue; }
      if (authStage === "login-user") { loginUser = Buffer.from(line, "base64").toString("utf8"); authStage = "login-pass"; say("334 UGFzc3dvcmQ6"); continue; }
      if (authStage === "login-pass") { authStage = null; finishAuth(loginUser, Buffer.from(line, "base64").toString("utf8")); continue; }
      const up = line.toUpperCase();
      if (up.startsWith("EHLO")) { say("250-fake.test"); say(`250-AUTH ${cfg.mechs}`); say("250 8BITMIME"); }
      else if (up.startsWith("AUTH PLAIN ")) { if (!cfg.mechs.includes("PLAIN")) { say("504 mechanism not supported"); continue; } const [, u, p] = Buffer.from(line.slice(11), "base64").toString("utf8").split("\u0000"); finishAuth(u, p); }
      else if (up === "AUTH PLAIN") { authStage = "plain"; say("334 "); }
      else if (up === "AUTH LOGIN") { if (!cfg.mechs.includes("LOGIN")) { say("504 mechanism not supported"); continue; } authStage = "login-user"; say("334 VXNlcm5hbWU6"); }
      else if (up.startsWith("MAIL FROM:")) { if (!authed) { say("530 5.7.0 Authentication required"); continue; } mail = { from: line.slice(10).replace(/[<>]/g, "").trim(), rcpts: [] }; say("250 2.1.0 ok"); }
      else if (up.startsWith("RCPT TO:")) {
        const to = line.slice(8).replace(/[<>]/g, "").trim();
        stats.rcptAttempts.set(to, (stats.rcptAttempts.get(to) ?? 0) + 1);
        if (to.startsWith("reject")) { say("550 5.1.1 No such user here"); continue; }
        mail.rcpts.push(to); say("250 2.1.5 ok");
      }
      else if (up === "DATA") { if (!mail?.rcpts.length) { say("503 need RCPT first"); continue; } data = []; say("354 end with <CRLF>.<CRLF>"); }
      else if (up === "QUIT") { say("221 bye"); sock.end(); }
      else say("250 ok");
    }
  });
  sock.on("error", () => undefined);
});
await new Promise((res) => server.listen(2525, "127.0.0.1", res));

// ---------- helpers ----------
const waitFor = async (pred, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = pred(); if (v) return v; await sleep(100); } return null; };
const decodeWords = (s) => s.replace(/(\?=)\s+(=\?UTF-8\?B\?)/g, "$1$2").replace(/=\?UTF-8\?B\?([^?]*)\?=/g, (_, b) => Buffer.from(b, "base64").toString("utf8"));
function parse(raw) {
  const [head, ...rest] = raw.split("\r\n\r\n");
  const headers = []; // unfolded header lines
  for (const l of head.split("\r\n")) { if (/^[ \t]/.test(l) && headers.length) headers[headers.length - 1] += " " + l.trim(); else headers.push(l); }
  const get = (n) => headers.find((h) => h.toLowerCase().startsWith(n.toLowerCase() + ":"))?.slice(n.length + 1).trim();
  const boundary = /boundary="([^"]+)"/.exec(get("Content-Type") ?? "")?.[1];
  const parts = boundary ? rest.join("\r\n\r\n").split(`--${boundary}`).filter((p) => p.includes("Content-Transfer-Encoding: base64")).map((p) => Buffer.from(p.split("\r\n\r\n")[1].replace(/\s+/g, ""), "base64").toString("utf8")) : [];
  return { headers, get, text: parts[0] ?? "", html: parts[1] ?? "" };
}

// ---------- scenario ----------
const owner = (await call("POST", "/auth/register", null, { email: `owner${run}@test.dev`, name: "Olive Owner", password: "password123" })).data;
const wid = (await call("GET", "/me", owner.token)).data.workspaces[0].id;
const me = await call("GET", "/me", owner.token);
check("email is available with the SMTP provider configured", me.data.email.available === true, JSON.stringify(me.data.email));
const list = (await call("GET", `/workspaces/${wid}/tree`, owner.token)).data.spaces[0].lists[0];
const member = async (name, email) => {
  const inv = (await call("POST", `/workspaces/${wid}/invites`, owner.token, { role: "member" })).data.token;
  const r = await call("POST", "/auth/register", null, { email, name, password: "password123", inviteToken: inv });
  await call("PUT", "/me/email", r.data.token, { mode: "instant" });
  await sleep(1200); // opt-in time has one-second precision
  return r.data;
};
const ivyEmail = `ivy${run}@test.dev`;
const ivy = await member("Ivy Instant", ivyEmail);
const assign = (title, user = ivy) => call("POST", `/lists/${list.id}/tasks`, owner.token, { title, assigneeIds: [user.user.id] });

// 1) a normal notification, including an attempted header injection in the task title
let t = (await assign("Quarterly plan\r\nBcc: attacker@evil.io")).data.task;
let mailIn = await waitFor(() => delivered[0]);
check("a notification is delivered to the mail server", !!mailIn);
check("the app signed in with the configured account", mailIn?.authed === true);
check("the envelope sender is the configured address", mailIn?.from === "noreply@netcomlearning.com", mailIn?.from);
check("only the intended person is a recipient (no Bcc injection)", mailIn?.rcpts.length === 1 && mailIn.rcpts[0] === ivyEmail, JSON.stringify(mailIn?.rcpts));
let m = parse(mailIn.data);
check("headers are well formed", m.get("From")?.includes("noreply@netcomlearning.com") && m.get("To")?.includes(ivyEmail) && /^Message-ID: <.+@netcomlearning\.com>$/m.test(mailIn.data.split("\r\n\r\n")[0]) && m.get("MIME-Version") === "1.0");
check("no forged header from the task title", !m.headers.some((h) => /^bcc:/i.test(h)));
check("the subject names the task on a single line", /Olive Owner assigned you to/.test(decodeWords(m.get("Subject") ?? "")) && !/[\r\n]/.test(m.get("Subject") ?? ""));
check("automatic replies are suppressed", m.get("Auto-Submitted") === "auto-generated");
check("the text part links to the task", m.text.includes(`?task=${t.id}`) && m.text.includes("http://localhost:8787/w/"), m.text.slice(0, 200));
check("the HTML part has the same link", m.html.includes(`?task=${t.id}`));

// 2) non-ASCII text survives
await assign("Café ☕ planning");
mailIn = await waitFor(() => delivered[1]);
m = mailIn ? parse(mailIn.data) : null;
check("non-ASCII subjects are encoded and decode correctly", !!m && decodeWords(m.get("Subject")).includes("Café ☕ planning"), m && m.get("Subject"));
check("non-ASCII bodies round-trip", !!m && m.text.includes("Café ☕ planning"));

// 3) HTML in a title is escaped in the HTML part
await assign("<script>alert(1)</script> fix");
mailIn = await waitFor(() => delivered[2]);
m = mailIn ? parse(mailIn.data) : null;
check("markup in titles is escaped in the HTML body", !!m && !m.html.includes("<script>") && m.html.includes("&lt;script&gt;"));

// 4) a server that only offers AUTH LOGIN
cfg.mechs = "LOGIN";
await assign("Login mechanism task");
mailIn = await waitFor(() => delivered[3]);
check("AUTH LOGIN is used when PLAIN is not offered", !!mailIn && mailIn.authed === true);
cfg.mechs = "PLAIN LOGIN";

// 5) wrong credentials: nothing is delivered, the notification is retried 3 times, then given up on
const before = delivered.length;
cfg.pass = "changed-on-server";
await assign("Wrong password task");
for (let i = 0; i < 5; i++) { await call("PATCH", `/tasks/${t.id}`, owner.token, { title: `Rename ${i}` }); await sleep(500); }
await sleep(1500);
check("a failed sign-in delivers nothing", delivered.length === before);
check("a failing notification is tried exactly 3 times, then stops", stats.authFailures === 3, `authFailures=${stats.authFailures}`);
cfg.pass = "s3cret";
await call("PATCH", `/tasks/${t.id}`, owner.token, { title: "Rename again" });
await sleep(1500);
check("given-up notifications are not sent later", delivered.length === before);

// 6) a rejected recipient does not break anyone else
const rejectEmail = `reject${run}@test.dev`;
const rej = await member("Rita Reject", rejectEmail);
await assign("Rejected recipient task", rej);
for (let i = 0; i < 5; i++) { await call("PATCH", `/tasks/${t.id}`, owner.token, { title: `Again ${i}` }); await sleep(400); }
await sleep(1000);
check("a refused recipient is retried at most 3 times", stats.rcptAttempts.get(rejectEmail) === 3, `attempts=${stats.rcptAttempts.get(rejectEmail)}`);
const afterReject = delivered.length;
await assign("Ivy still gets mail");
const ok = await waitFor(() => delivered[afterReject]);
check("other people still receive mail after a failure", !!ok && ok.rcpts[0] === ivyEmail, JSON.stringify(ok?.rcpts));

server.close();
console.log(failures ? `\n${failures} check(s) FAILED` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
