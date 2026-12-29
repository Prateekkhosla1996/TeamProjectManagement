import { describe, expect, it } from "vitest";
import type { Task } from "@team-pm/shared";
import { decisions, healthState, projectHealth, teamLoad, type OpenTask } from "../src/dashboardRules";
import { headline, healthReason, mixed, reasonText } from "../../web/src/dashboard";
import { EMPTY_FILTER, applyFilters } from "../../web/src/components/filters";

const at = new Date("2026-12-28T15:00:00Z"), today = "2026-12-28", week = "2027-01-04", twoWeeks = "2027-01-11";
const t = (id: string, o: Partial<OpenTask> = {}): OpenTask => ({
  id, title: id, listId: "L", listName: "List", spaceId: "S", spaceName: "Space", category: "todo", priority: "none",
  startDate: null, dueDate: null, assigneeIds: ["ann"], blocked: 0, lastActivity: "2026-12-27T10:00:00.000Z", ...o,
});
const why = (o: Partial<OpenTask>) => decisions([t("x", o)], today, week, at).items[0]?.reasons ?? [];

describe("what needs a decision", () => {
  it("leaves a healthy task alone", () => expect(why({ startDate: today, dueDate: today })).toEqual([]));
  it("sees overdue, unowned and late to start", () => {
    expect(why({ dueDate: "2026-12-27" })).toEqual(["overdue"]);
    expect(why({ assigneeIds: [] })).toEqual(["unassigned"]);
    expect(why({ startDate: "2026-12-27", dueDate: "2027-02-01" })).toEqual(["late_start"]);
    expect(why({ startDate: "2026-12-27", category: "active" })).toEqual([]);
  });
  it("only mentions a blocker when the task is due soon", () => {
    expect(why({ blocked: 1, dueDate: week })).toEqual(["blocked"]);
    expect(why({ blocked: 1, dueDate: "2027-03-01" })).toEqual([]);
  });
  it("calls work quiet after 14 days, in both stored time formats, but not work planned for later", () => {
    expect(why({ category: "active", lastActivity: "2026-12-14 14:00:00" })).toEqual(["quiet"]);
    expect(why({ category: "active", lastActivity: "2026-12-14T16:00:00.000Z" })).toEqual([]);
    expect(why({ startDate: "2027-02-01", lastActivity: "2026-11-01 10:00:00" })).toEqual([]);
  });
  it("counts everything, keeps the most important of each kind, and never hides a rare one", () => {
    const many = Array.from({ length: 30 }, (_, i) => t(`late${i}`, { dueDate: "2026-12-01", priority: i === 29 ? "urgent" : "high" }));
    const r = decisions([...many, t("nobody", { assigneeIds: [], priority: "low" })], today, week, at);
    expect(r.counts).toEqual({ overdue: 30, unassigned: 1, blocked: 0, late_start: 0, quiet: 0 });
    expect(r.items).toHaveLength(9);
    expect(r.items[0].id).toBe("late29");
    expect(mixed(r.items).map((x) => x.id).slice(0, 2)).toEqual(["late29", "nobody"]);
    expect(mixed(r.items)).toHaveLength(6);
    expect(mixed(r.items.slice(0, 2))).toHaveLength(2);
  });
  it("says why in words", () => {
    const [item] = decisions([t("x", { dueDate: "2026-12-27", startDate: "2026-12-18" })], today, week, at).items;
    expect(item.reasons.map((r) => reasonText(item, r, today))).toEqual(["1 day late", "Start was 10 days ago"]);
  });
});

describe("project health", () => {
  it("follows the rule shown on the page", () => {
    expect([healthState(39, 9, 22), healthState(24, 3, 10), healthState(2, 1, 0), healthState(16, 0, 5), healthState(11, 0, 2), healthState(3, 0, 1)])
      .toEqual(["off_track", "at_risk", "at_risk", "at_risk", "on_track", "on_track"]);
  });
  it("groups by space or list, worst first, with finished work", () => {
    const rows = projectHealth([t("a", { spaceId: "A", spaceName: "A" }), t("b", { spaceId: "B", spaceName: "B", dueDate: "2026-12-01" })], new Map([["A", 3]]), "space", today);
    expect(rows.map((r) => [r.id, r.state, r.open, r.done])).toEqual([["B", "at_risk", 1, 0], ["A", "on_track", 1, 3]]);
    expect(rows.map(healthReason)).toEqual(["1 overdue", "Nothing is late"]);
    expect(projectHealth([t("a")], new Map(), "list", today)[0].id).toBe("L");
  });
});

describe("team load", () => {
  it("counts a shared task for each person and splits by due date without overlap", () => {
    const rows = teamLoad([
      t("1", { dueDate: "2026-12-27", assigneeIds: ["ann", "bob"] }), t("2", { dueDate: today }), t("3", { dueDate: week }),
      t("4", { dueDate: "2027-01-05" }), t("5", { dueDate: twoWeeks }), t("6", { dueDate: "2027-01-12" }), t("7"), t("8", { assigneeIds: [] }),
    ], new Map([["ann", "Ann"]]), today, week, twoWeeks);
    expect(rows).toEqual([
      { userId: "ann", name: "Ann", open: 7, overdue: 1, week: 2, nextWeek: 2 },
      { userId: "bob", name: "Former member", open: 1, overdue: 1, week: 0, nextWeek: 0 },
    ]);
  });
});

it("the first line says what is wrong", () => {
  expect(headline({ overdue: 21, lateStart: 74, dueThisWeek: 47, openTasks: 227 })).toBe("21 tasks are overdue, and 74 should have started by now.");
  expect(headline({ overdue: 0, lateStart: 1, dueThisWeek: 0, openTasks: 3 })).toBe("Nothing is overdue, but 1 task should have started by now.");
});

it("the date filters count from the day they are given, and do not overlap", () => {
  const list = ["2026-12-27", today, week, "2027-01-05", twoWeeks, "2027-01-12"].map((dueDate) => ({ id: dueDate, dueDate, completedAt: null, title: "" }) as Task);
  const ids = (due: "overdue" | "week" | "next_week") => applyFilters(list, { ...EMPTY_FILTER, due }, [], today).map((x) => x.id);
  expect([ids("overdue"), ids("week"), ids("next_week")]).toEqual([["2026-12-27"], [today, week], ["2027-01-05", twoWeeks]]);
});

it("the late-to-start filter shows only tasks not begun", () => {
  const task = (id: string, statusId: string, startDate: string | null) => ({ id, statusId, startDate, dueDate: null, completedAt: null, title: id }) as Task;
  const statuses = [{ id: "todo", category: "todo" as const }, { id: "doing", category: "active" as const }];
  const list = [task("a", "todo", "2020-01-01"), task("b", "doing", "2020-01-01"), task("c", "todo", null), task("d", "todo", "2099-01-01")];
  expect(applyFilters(list, { ...EMPTY_FILTER, due: "late_start" }, statuses).map((x) => x.id)).toEqual(["a"]);
});

describe("work on hold", () => {
  const late = { dueDate: "2020-01-01" };
  it("needs no decision and leaves the late numbers, but stays open", () => {
    const tasks = [t("a", { ...late, held: true }), t("b", late)];
    expect(decisions(tasks, "2026-01-01", "2026-01-08", new Date("2026-01-01")).counts.overdue).toBe(1);
    expect(projectHealth(tasks, new Map(), "space", "2026-01-01")[0]).toMatchObject({ open: 2, overdue: 1 });
  });
  it("shows a project as on hold with its reason, or when all its open tasks are", () => {
    const tasks = [t("a", late)], id = tasks[0].spaceId;
    expect(projectHealth(tasks, new Map(), "space", "2026-01-01", new Map([[id, { held: true, reason: "Budget" }]]))[0]).toMatchObject({ state: "on_hold", reason: "Budget" });
    expect(projectHealth([t("a", { ...late, held: true })], new Map(), "space", "2026-01-01")[0].state).toBe("on_hold");
    expect(projectHealth(tasks, new Map(), "space", "2026-01-01", new Map([[id, { held: false, reason: "Late" }]]))[0]).toMatchObject({ state: "at_risk", reason: "Late" });
  });
});
