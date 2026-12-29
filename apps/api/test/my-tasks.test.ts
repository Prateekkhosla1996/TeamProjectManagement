import { describe, expect, it } from "vitest";
import { stateStatuses, type MyTasksResponse, type Status, type Task } from "@team-pm/shared";
import { localDay, mergeStatuses, teamRows, withChange } from "../../web/src/myTasks";

const st = (id: string, listId: string, name: string, category: Status["category"], position: number): Status => ({ id, listId, name, category, color: "#123456", position });
const all = [
  st("a1", "A", "To Do", "todo", 0), st("a2", "A", "In Progress", "active", 1), st("a3", "A", "Done", "done", 3),
  st("b1", "B", "to do ", "todo", 0), st("b2", "B", "Waiting", "active", 2), st("b3", "B", "Done", "done", 3),
];
const task = (id: string, o: Partial<Task> = {}) => ({ id, listId: "A", statusId: "a1", assigneeIds: [], dueDate: null, completedAt: null, ...o }) as Task;

describe("statuses from many lists", () => {
  const m = mergeStatuses(all);
  it("shows the same name once, in board order", () => expect(m.statuses.map((s) => s.name)).toEqual(["To Do", "In Progress", "Waiting", "Done"]));
  it("maps to the task's own list", () => {
    expect(m.sharedId("a1")).toBe(m.sharedId("b1"));
    expect(m.ownId("B", m.sharedId("a3"))).toBe("b3");
    expect(m.ownId("A", m.sharedId("b2"))).toBeUndefined();
    expect(m.forList("B").map((s) => s.name)).toEqual(["To Do", "Waiting", "Done"]);
  });
  it("keeps a same-named status with another meaning apart", () =>
    expect(mergeStatuses([st("x", "X", "Review", "active", 1), st("y", "Y", "Review", "done", 1)]).statuses).toHaveLength(2));
});

describe("changing a task on screen", () => {
  const data = { tasks: [task("1"), task("2")], completed: [task("3", { statusId: "a3", completedAt: "2026-12-01" })], listNames: {}, statuses: all } as MyTasksResponse;
  it("moves a finished task to completed, and back", () => {
    const done = withChange(data, "1", { statusId: "a3" }, "2026-12-28");
    expect([done.tasks.map((t) => t.id), done.completed.map((t) => t.id), done.completed[0].completedAt]).toEqual([["2"], ["1", "3"], "2026-12-28"]);
    const back = withChange(done, "1", { statusId: "a2" });
    expect([back.tasks.map((t) => t.id), back.tasks.at(-1)!.completedAt]).toEqual([["2", "1"], null]);
  });
  it("keeps the place for other changes and ignores unknown tasks", () => {
    expect(withChange(data, "1", { dueDate: "2027-01-01" }).tasks.map((t) => [t.id, t.dueDate])).toEqual([["1", "2027-01-01"], ["2", null]]);
    expect(withChange(data, "3", { dueDate: "2027-01-01" }).completed[0].completedAt).toBe("2026-12-01");
    expect(withChange(data, "nope", {})).toBe(data);
  });
});

describe("team rows", () => {
  const people = [{ userId: "u1", name: "Ann" }, { userId: "u2", name: "Bo" }, { userId: "u3", name: "Cy" }];
  const rows = teamRows(people, [
    task("1", { assigneeIds: ["u1", "u2"], dueDate: "2026-12-27" }), task("2", { assigneeIds: ["u2"], dueDate: "2026-12-28" }),
    task("3", { assigneeIds: ["u2"], dueDate: "2027-01-05" }), task("4"), task("5", { assigneeIds: ["u1"], completedAt: "x" }),
  ], "2026-12-28", "2027-01-04");
  it("counts open, overdue and due soon for each person, and unassigned last", () =>
    expect(rows.map((r) => [r.name, r.open.length, r.overdue, r.week])).toEqual([["Bo", 3, 1, 1], ["Ann", 1, 1, 0], ["Cy", 0, 0, 0], ["Unassigned", 1, 0, 0]]));
});

it("uses the device's own calendar day", () => {
  expect(localDay(0, new Date(2026, 11, 28, 23, 30))).toBe("2026-12-28");
  expect(localDay(7, new Date(2026, 11, 28))).toBe("2027-01-04");
});

describe("delayed, on hold and closed", () => {
  const built = stateStatuses("A");
  const data = { tasks: [task("x", { dueDate: "2026-01-01" })], completed: [], listNames: {}, statusNames: {}, statuses: [{ id: "a1", listId: "A", name: "To Do", category: "todo", color: "#000", position: 1 }, ...built], truncated: false } as unknown as MyTasksResponse;
  it("keeps delayed and held tasks on the screen, and takes a closed one away", () => {
    expect(withChange(data, "x", { statusId: "delayed" }).tasks[0].standing).toBeNull();
    expect(withChange(data, "x", { statusId: "on_hold" }).tasks[0].standing).toBe("on_hold");
    expect(withChange(data, "x", { statusId: "closed" }).tasks).toHaveLength(0);
  });
  it("does not count work on hold as late", () => {
    const held = [task("h", { dueDate: "2026-01-01", assigneeIds: ["p"], standing: "on_hold" }), task("l", { dueDate: "2026-01-01", assigneeIds: ["p"], standing: null })];
    expect(teamRows([{ userId: "p", name: "P" }], held, "2026-02-01", "2026-02-08")[0]).toMatchObject({ overdue: 1 });
  });
  it("puts them in the order delayed, on hold, done, closed", () => {
    const done = { id: "d", listId: "A", name: "Done", category: "done" as const, color: "#000", position: 5 };
    expect(mergeStatuses([...built, done]).statuses.map((s) => s.name)).toEqual(["Delayed", "On hold", "Done", "Closed"]);
  });
});
