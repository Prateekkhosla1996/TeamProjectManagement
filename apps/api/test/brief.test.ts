import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { MAX_PROMPT_CHARS, buildFacts, buildPrompt, latestBrief, readAnswer, runBriefs, withCodes, type Changes } from "../src/brief";
import { loadDashboard } from "../src/routes/dashboard";
import { summarize } from "../src/summary";
import { periods } from "../../web/src/dashboard";
import { periodSummarySchema } from "@team-pm/shared";
import type { Env } from "../src/core";

// The real job on an in-memory database with every migration applied; only Groq is replaced.
const dir = fileURLToPath(new URL("../migrations/", import.meta.url).href);
function d1(db: DatabaseSync) {
  const stmt = (sql: string, args: any[] = []): any => {
    const all = () => ({ results: db.prepare(sql).all(...args) as any[] });
    return { bind: (...a: any[]) => stmt(sql, a), all: async () => all(), first: async () => all().results[0] ?? null, run: async () => all(), all_: all };
  };
  return { prepare: (sql: string) => stmt(sql), batch: async (s: any[]) => s.map((x) => x.all_()) };
}
const TUE = new Date("2026-12-29T05:00:00Z"); // 10:30 in India
let db: DatabaseSync, env: Env, sent: any[];
const add = (id: string, o: { title?: string; due?: string; status?: string; done?: string; ws?: string } = {}) =>
  db.prepare("INSERT INTO tasks (id, workspace_id, list_id, title, description, status_id, priority, due_date, position, created_by, completed_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, o.ws ?? "w1", `${o.ws ?? "w1"}-l`, o.title ?? `Task ${id}`, "SECRET description", `${o.ws ?? "w1"}-${o.status ?? "todo"}`, "none", o.due ?? null, 1, "u1", o.done ?? null, "2026-12-01 00:00:00", "2026-12-28T00:00:00.000Z");
function workspace(w: string) {
  db.prepare("INSERT INTO workspaces (id, name) VALUES (?,?)").run(w, w);
  db.prepare("INSERT INTO memberships (workspace_id, user_id, role) VALUES (?,?,?)").run(w, "u1", "owner");
  db.prepare("INSERT INTO spaces (id, workspace_id, name, position) VALUES (?,?,?,1)").run(`${w}-s`, w, "Launch");
  db.prepare("INSERT INTO lists (id, workspace_id, space_id, name, position) VALUES (?,?,?,?,1)").run(`${w}-l`, w, `${w}-s`, "Plan");
  for (const c of ["todo", "done"]) db.prepare("INSERT INTO statuses (id, list_id, name, color, category, position) VALUES (?,?,?,?,?,1)").run(`${w}-${c}`, `${w}-l`, c, "#888888", c);
}
const reply = (body: unknown, finish = "stop", status = 200) => (async (_u: any, init: any) => {
  sent.push(JSON.parse(init.body));
  return new Response(JSON.stringify({ choices: [{ finish_reason: finish, message: { content: typeof body === "string" ? body : JSON.stringify(body) } }] }), { status });
}) as unknown as typeof fetch;
const good = { summary: "[N2] task is overdue.", points: [{ kind: "risk", text: "This is late.", refs: ["T1"] }] };
const later = (min: number) => new Date(TUE.getTime() + min * 60_000);

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(dir + f, "utf8"));
  db.prepare("INSERT INTO users (id, email, name, password_hash) VALUES (?,?,?,?)").run("u1", "asha.private@example.com", "Asha", "x");
  workspace("w1");
  sent = [];
  env = { DB: d1(db) as any, JWT_SECRET: "x", GROQ_API_KEY: "test-key" };
  add("a", { due: "2026-12-20" });
  db.prepare("INSERT INTO task_assignees (task_id, user_id) VALUES ('a','u1')").run();
});

describe("writing the brief", () => {
  it("writes once a day and shows it, with tasks as they are now", async () => {
    expect(await latestBrief(env, "w1", "2026-12-29")).toEqual({ state: "none" });
    expect(await runBriefs(env, TUE, reply(good))).toBe("w1");
    expect(await runBriefs(env, later(20), reply(good))).toBe(null);
    expect(sent).toHaveLength(1);
    db.prepare("UPDATE tasks SET title = 'New name'").run();
    const r = await latestBrief(env, "w1", "2026-12-29");
    expect(r).toMatchObject({ state: "ready", brief: { day: "2026-12-29", summary: "1 task is overdue.", points: [{ kind: "risk", tasks: [{ id: "a", title: "New name", listId: "w1-l" }] }] } });
    db.prepare("DELETE FROM tasks").run();
    expect((await latestBrief(env, "w1", "2026-12-29") as any).brief.points[0].tasks).toEqual([]);
    expect(await latestBrief(env, "w1", "2027-01-05")).toEqual({ state: "none" });
  });
  it("sends what Groq needs, and no descriptions, email addresses or event details", async () => {
    for (let i = 0; i < 2; i++) db.prepare("INSERT INTO activity_events (id, workspace_id, actor_id, entity_type, entity_id, action, detail, created_at) VALUES (?,?,?,?,?,?,?,?)").run(`e${i}`, "w1", "u1", "task", "a", "updated", '{"dueDate":"2026-12-20","description":"SECRET"}', "2026-12-29 01:00:00");
    await runBriefs(env, TUE, reply(good));
    expect(sent[0]).toMatchObject({ model: "openai/gpt-oss-120b", response_format: { json_schema: { strict: true } } });
    const prompt = sent[0].messages[0].content;
    expect(prompt).toContain('=9","owners"');
    expect(prompt).toContain("Asha");
    expect(JSON.stringify(sent[0])).not.toMatch(/SECRET|asha\.private|test-key/);
  });
  it("does nothing without a key, before 9:10, at weekends or with no open tasks", async () => {
    expect(await runBriefs({ ...env, GROQ_API_KEY: undefined }, TUE, reply(good))).toBe(null);
    expect(await latestBrief({ ...env, GROQ_API_KEY: undefined }, "w1", "2026-12-29")).toEqual({ state: "off" });
    expect(await runBriefs(env, new Date("2026-12-29T03:35:00Z"), reply(good))).toBe(null); // 9:05
    expect(await runBriefs(env, new Date("2026-12-27T05:00:00Z"), reply(good))).toBe(null); // Sunday
    db.prepare("DELETE FROM tasks").run();
    expect(await runBriefs(env, TUE, reply(good))).toBe(null);
    expect(sent).toHaveLength(0);
  });
  it("gives the AI no totals for the whole workspace, which the page shows live", async () => {
    const d = { ...(await loadDashboard(env, "w1", {}, TUE)), openTasks: 7001, overdue: 7002, lateStart: 7003, dueThisWeek: 7004, unassigned: 7005 };
    d.decisions = { ...d.decisions, counts: { ...d.decisions.counts, blocked: 7006, quiet: 7007 } };
    const { facts } = buildFacts(d, { finished: [], finishedCount: 3, created: 4 }, false);
    expect(buildPrompt(facts, false)).not.toMatch(/700\d/);
    expect(facts.projectsInTrouble[0]).toMatchObject({ name: "Launch", overdue: 1 });
    expect(facts.inPeriod).toMatchObject({ finished: 3, created: 4 });
  });
  it("covers the week on Mondays", async () => {
    await runBriefs(env, new Date("2026-12-28T05:00:00Z"), reply(good));
    expect(sent[0].messages[0].content).toContain('"period":"in the last 7 days"');
  });
  it("gives the dashboard's own number of finished tasks on Mondays", async () => {
    const at = new Date("2026-12-28T05:00:00Z"), d = { ...(await loadDashboard(env, "w1", {}, at)), completedLast7: 7 };
    expect(buildFacts(d, { finished: [], finishedCount: 5, created: 0 }, true).facts.inPeriod.finished).toBe(7);
    expect(buildFacts(d, { finished: [], finishedCount: 5, created: 0 }, false).facts.inPeriod.finished).toBe(5);
  });
  it("logs Groq's error code but not its message", async () => {
    const no = (async () => Response.json({ error: { code: "model_not_found", message: "SECRET" } }, { status: 404 })) as unknown as typeof fetch;
    await expect(runBriefs(env, TUE, no)).rejects.toThrow(/^Groq answered 404 model_not_found$/);
  });
  it("never writes the same brief twice when two runs overlap", async () => {
    await Promise.all([runBriefs(env, TUE, reply(good)), runBriefs(env, TUE, reply(good))]);
    expect(sent).toHaveLength(1);
  });
  it.each([["busy", reply("", "stop", 429)], ["too big", reply("", "stop", 413)], ["cut short", reply('{"summary":"', "length")], ["not JSON", reply("Sorry")], ["wrong shape", reply({ summary: 1 })]])(
    "tries again later, three times at most, when the answer is %s", async (_name, bad) => {
      await expect(runBriefs(env, TUE, bad)).rejects.toThrow();
      expect(await latestBrief(env, "w1", "2026-12-29")).toEqual({ state: "none" });
      expect(await runBriefs(env, later(10), bad)).toBe(null);
      await expect(runBriefs(env, later(20), bad)).rejects.toThrow();
      await expect(runBriefs(env, later(40), bad)).rejects.toThrow();
      expect(await runBriefs(env, later(60), bad)).toBe(null);
      expect(sent).toHaveLength(3);
    });
  it("lets other workspaces go first when one fails", async () => {
    workspace("w2"); add("b", { ws: "w2", due: "2026-12-20" });
    await expect(runBriefs(env, TUE, reply("Sorry"))).rejects.toThrow();
    expect(await runBriefs(env, later(20), reply(good))).toBe("w2");
    expect(await runBriefs(env, later(30), reply(good))).toBe("w1");
  });
});

describe("trusting nothing in the answer", () => {
  const facts = async () => buildFacts(await loadDashboard(env, "w1", {}, TUE), { finished: [], finishedCount: 0, created: 0 }, false);
  const read = async (points: any[], summary = "ok") => { const f = await facts(); return readAnswer(JSON.stringify({ summary, points }), f.facts, f.ids); };
  const p = (text: string, refs: string[] = []) => ({ kind: "risk", text, refs });
  it("fills in the numbers itself, and drops any the AI wrote", async () => {
    const f = await facts(), { values } = withCodes(f.facts);
    const late = [...values].find(([, v]) => v === 9)![0];
    expect((await read([p(`It is [${late}] days late.`, ["T1"]), p("It is 9 days late.", ["T1"]), p("Over ten are late."), p("[N999] are late.")])).points.map((x) => x.text)).toEqual(["It is 9 days late."]);
  });
  it("accepts a code copied with its own number, but not with another", async () => {
    expect((await read([p("[N2]=1 is late."), p("[N2]=5 are late.")])).points.map((x) => x.text)).toEqual(["1 is late."]);
  });
  it("allows numbers that belong to a name or to the period", async () => {
    db.prepare("UPDATE tasks SET title = 'Azure 900 exam'").run();
    expect((await read([p("Azure 900 exam is late."), p("Nothing moved in the last 7 days.")])).points).toHaveLength(2);
  });
  it("never sends a zero", async () => expect(withCodes((await facts()).facts).json).not.toMatch(/=0"|"created"/));
  it("drops unknown tasks and labels in the text, and a summary with a made-up number", async () => {
    const r = await read([p("Late work (T1, T2).", ["T1", "T9", "T1"])], "83 are late");
    expect(r).toEqual({ summary: "", points: [{ kind: "risk", text: "Late work.", taskIds: ["a"] }] });
  });
  it("shows the task's title where the AI wrote its label, and links it", async () => {
    expect(await read([p("Decide on T1.")], "T1 is late")).toEqual({ summary: "“Task a” is late", points: [{ kind: "risk", text: "Decide on “Task a”.", taskIds: ["a"] }] });
  });
  it("drops a repeated kind and puts decisions first", async () => {
    const r = await read([p("Risk: this is late.", ["T1"]), { kind: "decision", text: "Decide on a new date.", refs: [] }]);
    expect(r.points.map((x) => x.text)).toEqual(["Decide on a new date.", "this is late."]);
  });
  it("counts an answer with nothing usable as failed", async () => { await expect(read([p("99 problems")])).rejects.toThrow("no usable points"); });
});

it("keeps the question small for a busy workspace with long titles", async () => {
  for (let i = 0; i < 300; i++) add(`x${i}`, { title: `${i} ${"very long title ".repeat(20)}`, due: i % 2 ? "2026-12-01" : undefined });
  const many = Array.from({ length: 8 }, (_, i) => ({ id: `f${i}`, title: "t".repeat(400), space: "s".repeat(200) }));
  const changes: Changes = { finished: many, finishedCount: 900, created: 900 };
  const { facts, ids } = buildFacts(await loadDashboard(env, "w1", {}, TUE), changes, true);
  expect(buildPrompt(facts, true).length).toBeLessThanOrEqual(MAX_PROMPT_CHARS);
  expect(facts.exampleTasks.length).toBeGreaterThan(5);
  expect(ids.size).toBe(facts.exampleTasks.length);
});

describe("summarizing a period", () => {
  const DEC = ["2026-12-01", "2026-12-28"] as const, IST = "Asia/Kolkata";
  const answer = { summary: "Work moved on.", points: [{ kind: "risk", text: "[N5] is still open.", refs: ["T1"] }, { kind: "changed", text: "Finished.", refs: ["T2"] }] };
  let asked = 0;
  const run = (from: string = DEC[0], to: string = DEC[1], o: { scope?: any; now?: Date; f?: typeof fetch } = {}) =>
    summarize(env, "w1", o.scope ?? { kind: "", id: "" }, from, to, IST, async () => { asked++; }, o.now ?? TUE, o.f ?? reply(answer));
  beforeEach(() => {
    asked = 0;
    // India is 5:30 ahead: 18:29 UTC on 28 December is still the 28th there, 18:31 is the 29th.
    add("d1", { status: "done", due: "2026-12-28", done: "2026-12-28 18:29:00" }); // the other stored form
    add("d2", { status: "done", due: "2026-12-05", done: "2026-12-28T18:29:00.000Z" });
    add("d3", { status: "done", done: "2026-12-28T18:31:00.000Z" });
    add("d4", { status: "done", done: "2026-11-30 18:29:00" }); // 30 November in India
    add("soon", { due: "2026-12-29" }); // due today: not late yet
  });
  it("counts by the workspace's days", async () => {
    const r = await run();
    // Every task here was created at midnight UTC on 1 December, which is that day in India too.
    expect(r.stats).toEqual({ finished: 2, onTime: 1, late: 1, created: 6, previousFinished: 1, stillOpen: 1 });
    expect(r.points.map((p) => p.kind)).toEqual(["changed", "risk"]);
    expect(r.points[1].tasks).toEqual([{ id: "a", title: "Task a", listId: "w1-l" }]);
    expect((await run("2026-12-29", "2026-12-29")).stats).toMatchObject({ finished: 1, stillOpen: 0, created: 0 });
  });
  it("sends no descriptions, addresses or dates", async () => {
    await run();
    const facts = sent[0].messages[0].content.split("FACTS (JSON):")[1];
    expect(facts).toContain("was due in this period, still open");
    expect(facts).not.toMatch(/SECRET|@|2026/);
  });
  it("reuses a recent answer, for a shorter time when the period includes today", async () => {
    await run(); await run(DEC[0], DEC[1], { now: later(23 * 60) });
    expect([asked, sent.length]).toEqual([1, 1]);
    await run(DEC[0], DEC[1], { now: later(25 * 60) });
    expect(asked).toBe(2);
    await run("2026-12-28", "2026-12-29"); await run("2026-12-28", "2026-12-29", { now: later(59) }); await run("2026-12-28", "2026-12-29", { now: later(61) });
    expect(asked).toBe(4);
  });
  it("keeps to the space or list asked about, and never mixes up their answers", async () => {
    db.prepare("INSERT INTO spaces (id, workspace_id, name, position) VALUES ('other','w1','Other',2)").run();
    expect((await run(DEC[0], DEC[1], { scope: { kind: "space", id: "other" } })).stats.finished).toBe(0);
    expect((await run(DEC[0], DEC[1], { scope: { kind: "space", id: "w1-s" } })).stats.finished).toBe(2);
    expect((await run(DEC[0], DEC[1], { scope: { kind: "list", id: "w1-l" } })).stats.finished).toBe(2);
    expect(asked).toBe(2);
  });
  it("does not ask the AI about an empty period, and keeps nothing when the AI fails", async () => {
    expect(await run("2026-01-01", "2026-01-31")).toMatchObject({ points: [], stats: { finished: 0 } });
    expect(asked).toBe(0);
    await expect(run(DEC[0], DEC[1], { f: reply("", "stop", 429) })).rejects.toMatchObject({ status: 429 });
    expect((await run()).points).toHaveLength(2);
  });
  it("works out the usual weeks and months", () => {
    const of = (d: string) => Object.fromEntries(periods(d).map((x) => [x.id, [x.from, x.to]]));
    expect(of("2026-12-29")).toEqual({ this_week: ["2026-12-28", "2026-12-29"], last_week: ["2026-12-21", "2026-12-27"], this_month: ["2026-12-01", "2026-12-29"], last_month: ["2026-11-01", "2026-11-30"] });
    expect(of("2027-03-07")).toMatchObject({ this_week: ["2027-03-01", "2027-03-07"], last_month: ["2027-02-01", "2027-02-28"] }); // a Sunday
    expect(of("2027-01-01").last_month).toEqual(["2026-12-01", "2026-12-31"]);
  });
  it("accepts a year and no more", () => {
    const ok = (from: string, to: string) => periodSummarySchema.safeParse({ from, to }).success;
    expect([ok("2028-01-01", "2028-12-31"), ok("2026-01-01", "2027-01-02"), ok("2026-02-30", "2026-03-01"), ok("2026-03-02", "2026-03-01")]).toEqual([true, false, false, false]);
  });
});
