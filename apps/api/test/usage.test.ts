import { describe, expect, it } from "vitest";
import { usageFeed, usageNumbers, type FeedRow } from "../src/usage";
import { groupsFor } from "../src/live";

const today = "2026-12-30"; // a Wednesday
const team = [{ user_id: "ann", name: "Ann", role: "owner" as const }, { user_id: "bob", name: "Bob", role: "member" as const }, { user_id: "cat", name: "Cat", role: "guest" as const }];
const open = (user_id: string, day: string, o = {}) => ({ user_id, day, first_at: `${day}T04:00:00.000Z`, last_at: `${day}T09:00:00.000Z`, visits: 1, sign_ins: 0, ...o });
const did = (actor_id: string, day: string, n = 1, kind = "updated" as const) => ({ actor_id, day, kind, n, last_at: `${day} 10:00:00` });

describe("usage numbers", () => {
  it("counts a person once a day, whether they opened the app, changed something or both", () => {
    const d = usageNumbers(team, [open("ann", today, { visits: 3, sign_ins: 1 }), open("bob", today)], [did("ann", today, 5), did("bob", "2026-12-25", 2)], "2026-12-30", today);
    expect([d.team, d.activeToday, d.active7, d.active30, d.signedInToday]).toEqual([3, 2, 2, 2, 1]);
    expect(d.people.map((p) => [p.name, p.daysActive, p.visits7, p.changes7])).toEqual([["Ann", 1, 3, 5], ["Bob", 2, 1, 2], ["Cat", 0, 0, 0]]);
    expect(d.people[0].lastActive).toBe("2026-12-30T10:00:00Z");
    expect(d.people[2].lastActive).toBeNull();
  });
  it("does not claim nobody opened the app before that was recorded", () => {
    const d = usageNumbers(team, [open("ann", today)], [did("ann", "2026-12-28")], today, today);
    expect(d.days).toHaveLength(30);
    expect(d.days.at(-1)).toEqual({ date: today, active: 1, opened: 1, signedIn: 0 });
    expect(d.days.at(-3)).toEqual({ date: "2026-12-28", active: 1, opened: null, signedIn: null });
  });
  it("leaves out people who are no longer in the workspace", () => {
    expect(usageNumbers(team, [open("gone", today)], [did("gone", today)], today, today).activeToday).toBe(0);
  });
  it("averages the last 10 workdays, without weekends or today", () => {
    const d = usageNumbers(team, [], [did("ann", today), did("ann", "2026-12-27"), did("ann", "2026-12-29"), did("bob", "2026-12-29"), did("ann", "2026-12-16"), did("ann", "2026-12-15")], null, today);
    expect(d.typicalWorkday).toBe(0.3); // 29 Dec: two people, 16 Dec: one; 27 Dec is a Sunday and 15 Dec is the 11th workday back
  });
  it("compares this week with the one before", () => {
    const d = usageNumbers(team, [], [did("ann", "2026-12-24"), did("ann", "2026-12-23"), did("bob", "2026-12-17")], null, today);
    expect([d.active7, d.activePrev7]).toEqual([1, 2]);
  });
});

describe("recent activity", () => {
  const ev = (o: Partial<FeedRow>): FeedRow => ({ actor_id: "ann", actor: "Ann", entity_type: "task", entity_id: "t1", action: "updated", kind: "updated", name: "Budget", task_list: "L", created_at: "2026-12-30 10:00:00", ...o });
  it("says one thing plainly, with a way to open it", () => {
    expect(usageFeed([ev({ action: "updated", kind: "finished" })])).toEqual([{ userId: "ann", name: "Ann", kind: "finished", text: "finished", target: "Budget", taskId: "t1", listId: "L", at: "2026-12-30T10:00:00Z" }]);
  });
  it("turns a run of the same thing into one line, even with someone else working in between", () => {
    const f = usageFeed([ev({}), ev({ actor_id: "bob", actor: "Bob", entity_id: "t9" }), ev({ entity_id: "t2", created_at: "2026-12-30 09:50:00" }), ev({ entity_id: "t2", created_at: "2026-12-30 09:30:00" }), ev({ entity_id: "t3", created_at: "2026-12-30 08:00:00" })]);
    expect(f.map((x) => `${x.name} ${x.text} ${x.target ?? ""}`.trim())).toEqual(["Ann updated 2 tasks", "Bob updated Budget", "Ann updated Budget"]);
  });
  it("copes with deleted tasks and things it does not know", () => {
    const f = usageFeed([ev({ action: "deleted", kind: "deleted", name: null, task_list: null }), ev({ entity_type: "planet", action: "spun", kind: "settings", name: null, task_list: null })]);
    expect(f.map((x) => [x.text, x.target, x.taskId])).toEqual([["deleted", "a task", null], ["made a change", null, null]]);
  });
});

it("saying the app is open refreshes nobody's screen", () => expect(groupsFor("POST", "/api/workspaces/w/seen")).toEqual([]));
