import { describe, expect, it } from "vitest";
import { addInterval } from "../src/index";

describe("addInterval", () => {
  it("daily and weekly", () => {
    expect(addInterval("2030-01-31", "daily")).toBe("2030-02-01");
    expect(addInterval("2030-12-28", "weekly")).toBe("2031-01-04");
  });
  it("monthly keeps the day when possible", () => {
    expect(addInterval("2030-03-15", "monthly")).toBe("2030-04-15");
    expect(addInterval("2030-12-10", "monthly")).toBe("2031-01-10");
  });
  it("monthly clamps to the end of shorter months", () => {
    expect(addInterval("2030-01-31", "monthly")).toBe("2030-02-28");
    expect(addInterval("2028-01-31", "monthly")).toBe("2028-02-29"); // leap year
    expect(addInterval("2030-03-31", "monthly")).toBe("2030-04-30");
  });
});

import { describeRepeat, firstOccurrenceFrom, nextOccurrence } from "@team-pm/shared";

// 2030-12-02 is a Monday.
describe("nextOccurrence with chosen weekdays", () => {
  it("goes to the next chosen day in the same week", () => {
    expect(nextOccurrence("2030-12-02", "weekly", { weekdays: [1, 3] })).toBe("2030-12-04"); // Mon -> Wed
    expect(nextOccurrence("2030-12-04", "weekly", { weekdays: [1, 3] })).toBe("2030-12-09"); // Wed -> next Mon
  });
  it("one day a week is a week later", () => {
    expect(nextOccurrence("2030-12-06", "weekly", { weekdays: [5] })).toBe("2030-12-13");
  });
  it("crosses month and year ends", () => {
    expect(nextOccurrence("2030-12-31", "weekly", { weekdays: [4] })).toBe("2031-01-02"); // Tue -> Thu
  });
  it("from a date that is not one of the days, goes to the next chosen one", () => {
    expect(nextOccurrence("2030-12-05", "weekly", { weekdays: [1, 3] })).toBe("2030-12-09"); // Thu -> Mon
  });
  it("every day of the week behaves like daily", () => {
    expect(nextOccurrence("2030-12-02", "weekly", { weekdays: [0, 1, 2, 3, 4, 5, 6] })).toBe("2030-12-03");
  });
  it("no days chosen keeps the old one-week step", () => {
    expect(nextOccurrence("2030-12-02", "weekly", { weekdays: [] })).toBe("2030-12-09");
  });
});

describe("nextOccurrence with a chosen day of the month", () => {
  it("lands on that day next month", () => {
    expect(nextOccurrence("2030-03-15", "monthly", { monthDay: 15 })).toBe("2030-04-15");
    expect(nextOccurrence("2030-03-02", "monthly", { monthDay: 20 })).toBe("2030-04-20");
  });
  it("uses the month's last day when the month is shorter, then goes back to the chosen day", () => {
    expect(nextOccurrence("2030-01-31", "monthly", { monthDay: 31 })).toBe("2030-02-28");
    expect(nextOccurrence("2030-02-28", "monthly", { monthDay: 31 })).toBe("2030-03-31"); // no drift to the 28th
    expect(nextOccurrence("2028-01-30", "monthly", { monthDay: 30 })).toBe("2028-02-29");
  });
  it("last day of the month", () => {
    expect(nextOccurrence("2030-01-31", "monthly", { monthDay: -1 })).toBe("2030-02-28");
    expect(nextOccurrence("2030-02-28", "monthly", { monthDay: -1 })).toBe("2030-03-31");
    expect(nextOccurrence("2030-04-30", "monthly", { monthDay: -1 })).toBe("2030-05-31");
  });
  it("crosses the year end", () => {
    expect(nextOccurrence("2030-12-10", "monthly", { monthDay: 1 })).toBe("2031-01-01");
  });
});

describe("firstOccurrenceFrom", () => {
  it("weekly: the first chosen day on or after the date", () => {
    expect(firstOccurrenceFrom("2030-12-02", "weekly", { weekdays: [1] })).toBe("2030-12-02");
    expect(firstOccurrenceFrom("2030-12-03", "weekly", { weekdays: [1, 5] })).toBe("2030-12-06");
  });
  it("monthly: this month if the day is still ahead, otherwise next month", () => {
    expect(firstOccurrenceFrom("2030-12-10", "monthly", { monthDay: 15 })).toBe("2030-12-15");
    expect(firstOccurrenceFrom("2030-12-10", "monthly", { monthDay: 10 })).toBe("2030-12-10");
    expect(firstOccurrenceFrom("2030-12-10", "monthly", { monthDay: 5 })).toBe("2031-01-05");
    expect(firstOccurrenceFrom("2030-02-10", "monthly", { monthDay: 31 })).toBe("2030-02-28");
    expect(firstOccurrenceFrom("2030-12-10", "monthly", { monthDay: -1 })).toBe("2030-12-31");
  });
});

describe("describeRepeat", () => {
  it("reads naturally", () => {
    expect(describeRepeat({ recurrence: "daily" })).toBe("daily");
    expect(describeRepeat({ recurrence: "weekly", repeatWeekdays: [3, 1, 0] })).toBe("weekly on Mon, Wed, Sun");
    expect(describeRepeat({ recurrence: "monthly", repeatMonthDay: 1 })).toBe("monthly on the 1st");
    expect(describeRepeat({ recurrence: "monthly", repeatMonthDay: 22 })).toBe("monthly on the 22nd");
    expect(describeRepeat({ recurrence: "monthly", repeatMonthDay: 13 })).toBe("monthly on the 13th");
    expect(describeRepeat({ recurrence: "monthly", repeatMonthDay: -1 })).toBe("monthly on the last day");
    expect(describeRepeat({ recurrence: null })).toBe("");
  });
});
