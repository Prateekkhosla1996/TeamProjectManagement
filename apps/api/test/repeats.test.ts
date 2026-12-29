import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { earlierFirstDate, nextRepeat, upcomingRepeats, type Recurrence } from "@team-pm/shared";
import { createNextStmts, planNext, runRepeats } from "../src/repeats";
import type { Env } from "../src/core";

const dir = fileURLToPath(new URL("../migrations/", import.meta.url).href);
const files = readdirSync(dir).sort();
function d1(db: DatabaseSync) {
  // Numbered parameters (?1) can be used many times, so bind them by number as D1 does.
  const stmt = (sql: string, args: any[] = []): any => {
    const all = () => ({ results: (/\?\d/.test(sql) ? db.prepare(sql).all(Object.fromEntries(args.map((a, i) => [`?${i + 1}`, a])) as any) : db.prepare(sql).all(...args)) as any[] });
    return { bind: (...a: any[]) => stmt(sql, a), all: async () => all(), first: async () => all().results[0] ?? null, all_: all };
  };
  return { prepare: (sql: string) => stmt(sql), batch: async (s: any[]) => { db.exec("BEGIN"); const r = s.map((x) => x.all_()); db.exec("COMMIT"); return r; } };
}
const rule = (dueDate: string, recurrence: Recurrence, o: object = {}) => ({ dueDate, recurrence, repeatWeekdays: null, repeatMonthDay: null, repeatUntil: null, startDate: null, completedAt: null, parentId: null, repeatNextId: null, ...o });

describe("dates of a repeat", () => {
  it("lists every Thursday ahead, up to and including the end date", () => {
    const t = rule("2026-12-31", "weekly", { repeatWeekdays: [4], repeatUntil: "2027-01-21" });
    expect(upcomingRepeats(t, "2026-12-29", "2027-02-28")).toEqual(["2027-01-07", "2027-01-14", "2027-01-21"]);
    expect(upcomingRepeats({ ...t, repeatNextId: "x" }, "2026-12-29", "2027-02-28")).toEqual([]);
    expect(upcomingRepeats({ ...t, completedAt: "x" }, "2026-12-29", "2027-02-28")).toEqual([]);
  });
  it("keeps the 31st through a short month", () => {
    expect(upcomingRepeats(rule("2027-01-31", "monthly"), "2027-01-01", "2027-04-30")).toEqual(["2027-02-28", "2027-03-31", "2027-04-30"]);
  });
  it("skips missed dates and stops after the end date", () => {
    expect(nextRepeat(rule("2026-12-03", "weekly", { repeatWeekdays: [4] }), "2026-12-29")).toBe("2026-12-31");
    expect(nextRepeat(rule("2026-12-31", "weekly", { repeatUntil: "2027-01-06" }))).toBe(null);
  });
  it("spots a due date that looks like the end date", () => {
    expect(earlierFirstDate(rule("2027-08-19", "weekly", { repeatWeekdays: [4], startDate: "2026-12-19" }), "2026-12-29")).toBe("2026-12-31");
    expect(earlierFirstDate(rule("2027-12-31", "monthly", { repeatMonthDay: 31 }), "2026-12-29")).toBe("2026-12-31");
    expect(earlierFirstDate(rule("2027-01-07", "weekly", { repeatWeekdays: [4] }), "2026-12-29")).toBe(null);
    expect(earlierFirstDate(rule("2027-08-19", "weekly", { repeatWeekdays: [4], startDate: "2027-08-16" }), "2026-12-29")).toBe(null);
  });
});

describe("creating the next one on schedule", () => {
  const NOW = new Date("2026-12-29T05:00:00Z"); // Tuesday morning in India
  let db: DatabaseSync, env: Env;
  const add = (id: string, due: string, o: Record<string, any> = {}) => {
    const r: Record<string, any> = { id, workspace_id: "w1", list_id: "l1", title: id, status_id: "todo", due_date: due, position: 1, created_by: "u1", recurrence: "weekly", ...o };
    db.prepare(`INSERT INTO tasks (${Object.keys(r).join(",")}) VALUES (${Object.keys(r).map(() => "?").join(",")})`).run(...Object.values(r));
  };
  const nextOf = (id: string) => db.prepare("SELECT n.* FROM tasks t JOIN tasks n ON n.id = t.repeat_next_id WHERE t.id = ?").get(id) as any;
  const count = () => (db.prepare("SELECT count(*) AS n FROM tasks").get() as any).n;
  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    for (const f of files) db.exec(readFileSync(dir + f, "utf8"));
    db.exec(`INSERT INTO users (id, email, name, password_hash) VALUES ('u1','a@example.com','Asha','x');
      INSERT INTO workspaces (id, name) VALUES ('w1','W'); INSERT INTO spaces (id, workspace_id, name, position) VALUES ('s1','w1','S',1);
      INSERT INTO lists (id, workspace_id, space_id, name, position) VALUES ('l1','w1','s1','L',1);
      INSERT INTO statuses (id, list_id, name, color, category, position) VALUES ('todo','l1','To do','#888888','todo',1),('done','l1','Done','#888888','done',2);`);
    env = { DB: d1(db) as any, JWT_SECRET: "x" };
  });

  it("creates one copy, due today or later, with its people, and only once", async () => {
    add("a", "2026-12-10", { repeat_weekdays: "4", start_date: "2026-12-08", repeat_until: "2027-03-01", priority: "high" });
    db.exec("INSERT INTO task_assignees (task_id, user_id) VALUES ('a','u1')");
    expect(await runRepeats(env, NOW)).toBe(1);
    expect(nextOf("a")).toMatchObject({ due_date: "2026-12-31", start_date: "2026-12-29", repeat_until: "2027-03-01", priority: "high", status_id: "todo", recurrence: "weekly", repeat_next_id: null });
    expect(db.prepare("SELECT user_id FROM task_assignees WHERE task_id = ?").all(nextOf("a").id)).toHaveLength(1);
    expect(await runRepeats(env, NOW)).toBe(0);
    expect(count()).toBe(2);
  });
  it("leaves alone tasks due today or later, done, ended, subtasks and archived lists", async () => {
    add("today", "2026-12-29"); add("later", "2027-08-19");
    add("done", "2026-12-20", { status_id: "done", completed_at: "2026-12-20" });
    add("ended", "2026-12-20", { repeat_until: "2026-12-28" });
    add("ends-before-next", "2026-12-24", { repeat_until: "2026-12-30" });
    add("sub", "2026-12-20", { parent_id: "today" });
    expect(await runRepeats(env, NOW)).toBe(0);
    add("a", "2026-12-20");
    db.exec("UPDATE lists SET archived_at = '2026-12-21'");
    expect(await runRepeats(env, NOW)).toBe(0);
  });
  it("handles several in one list, each in its own place", async () => {
    add("a", "2026-12-20"); add("b", "2026-12-21", { recurrence: "daily" });
    expect(await runRepeats(env, NOW)).toBe(2);
    expect(nextOf("b").due_date).toBe("2026-12-29");
    expect(nextOf("a").position).not.toBe(nextOf("b").position);
  });
  it("does nothing for a task that already has a next one", async () => {
    add("a", "2026-12-20");
    const row = db.prepare("SELECT * FROM tasks WHERE id = 'a'").get() as any;
    await env.DB.batch(createNextStmts(env.DB, [planNext(row)!], "u1"));
    await env.DB.batch(createNextStmts(env.DB, [planNext(row)!], "u1"));
    expect(count()).toBe(2);
    expect(db.prepare("SELECT count(*) AS n FROM activity_events").get()).toMatchObject({ n: 1 });
  });
  it("marks tasks that had a next one before this version", async () => {
    db = new DatabaseSync(":memory:");
    for (const f of files.filter((x) => x < "0026")) db.exec(readFileSync(dir + f, "utf8"));
    db.exec(`INSERT INTO users (id, email, name, password_hash) VALUES ('u1','a@example.com','Asha','x'); INSERT INTO workspaces (id, name) VALUES ('w1','W');
      INSERT INTO spaces (id, workspace_id, name, position) VALUES ('s1','w1','S',1); INSERT INTO lists (id, workspace_id, space_id, name, position) VALUES ('l1','w1','s1','L',1);
      INSERT INTO statuses (id, list_id, name, color, category, position) VALUES ('todo','l1','To do','#888888','todo',1);`);
    add("a", "2026-12-20"); add("b", "2026-12-27"); add("c", "2026-12-27");
    db.exec(`INSERT INTO activity_events (id, workspace_id, actor_id, entity_type, entity_id, action, detail) VALUES ('e','w1','u1','task','b','created','{"recurredFrom":"a"}'),('f','w1','u1','task','deleted-one','created','{"recurredFrom":"c"}')`);
    db.exec(readFileSync(dir + "0026_repeat_schedule.sql", "utf8"));
    expect(db.prepare("SELECT id, repeat_next_id FROM tasks ORDER BY id").all()).toMatchObject([{ id: "a", repeat_next_id: "b" }, { id: "b", repeat_next_id: null }, { id: "c", repeat_next_id: null }]);
  });
});
