import { describe, expect, it } from "vitest";
import { detectMapping, importSchema, mapPriority, mapStatus, normalizeDate, parseCsv, splitList } from "@team-pm/shared";

describe("parseCsv", () => {
  it("reads quotes, doubled quotes, embedded newlines and commas", () => {
    const rows = parseCsv('a,b,c\r\n"x, y","say ""hi""","line1\nline2"\r\n');
    expect(rows).toEqual([["a", "b", "c"], ["x, y", 'say "hi"', "line1\nline2"]]);
  });
  it("handles a BOM, LF and CR line endings and skips blank lines", () => {
    expect(parseCsv("﻿a,b\n\n1,2\r3,4")).toEqual([["a", "b"], ["1", "2"], ["3", "4"]]);
  });
  it("keeps empty fields and a final row with no newline", () => {
    expect(parseCsv("a,b,c\n1,,3")).toEqual([["a", "b", "c"], ["1", "", "3"]]);
  });
  it("guesses semicolon and tab delimiters but ignores delimiters inside quotes", () => {
    expect(parseCsv("a;b\n1;2")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv("a\tb\n1\t2")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv('"a;b",c\n1,2')).toEqual([["a;b", "c"], ["1", "2"]]);
  });
  it("copes with an unterminated quote without hanging", () => {
    expect(parseCsv('a,b\n1,"oops').length).toBe(2);
  });
  it("does not treat a formula as anything special (values stay plain text)", () => {
    expect(parseCsv("a\n=1+1")[1][0]).toBe("=1+1");
  });
});

describe("detectMapping", () => {
  it("recognises a ClickUp export, preferring exact names", () => {
    const headers = ["Task ID", "Task Name", "Task Content", "Status", "Due Date", "Due Date Text", "Start Date", "Assignees", "Priority", "Tags", "Parent ID", "List Name"];
    const m = detectMapping(headers);
    expect(m.id).toBe(0); expect(m.title).toBe(1); expect(m.description).toBe(2); expect(m.status).toBe(3);
    expect(m.dueDate).toBe(4); expect(m.startDate).toBe(6); expect(m.assignees).toBe(7); expect(m.priority).toBe(8);
    expect(m.tags).toBe(9); expect(m.parent).toBe(10);
  });
  it("recognises plain CSV headers and returns -1 for missing ones", () => {
    const m = detectMapping(["Title", "Description", "due_date"]);
    expect(m.title).toBe(0); expect(m.description).toBe(1); expect(m.dueDate).toBe(2); expect(m.status).toBe(-1);
  });
  it("uses a column for one field only", () => {
    const m = detectMapping(["Name", "Status"]);
    expect(Object.values(m).filter((i) => i === 0).length).toBe(1);
  });
});

describe("normalizeDate", () => {
  it("reads ISO, ISO with time, epoch milliseconds and seconds", () => {
    expect(normalizeDate("2023-03-28")).toBe("2023-03-28");
    expect(normalizeDate("2023-03-28T10:00:00Z")).toBe("2023-03-28");
    expect(normalizeDate("1680000000000")).toBe("2023-03-28");
    expect(normalizeDate("1680000000")).toBe("2023-03-28");
  });
  it("reads month/day/year, day.month.year and written-out dates", () => {
    expect(normalizeDate("03/28/2023")).toBe("2023-03-28");
    expect(normalizeDate("03/28/2023, 12:00:00 AM UTC")).toBe("2023-03-28");
    expect(normalizeDate("28.03.2023")).toBe("2023-03-28");
    expect(normalizeDate("March 28 2023")).toBe("2023-03-28");
    expect(normalizeDate("Tuesday, March 28th 2023")).toBe("2023-03-28");
  });
  it("reads 03/04/2023 as month/day, never guessing day/month", () => {
    expect(normalizeDate("03/04/2023")).toBe("2023-03-04");
  });
  it("rejects nonsense and impossible dates", () => {
    for (const bad of ["", "soon", "2023-02-31", "13/45/2023", "0000-00-00", "99999999999999999"]) expect(normalizeDate(bad)).toBeNull();
  });
});

describe("splitList, mapPriority", () => {
  it("splits assignee and tag lists, trims, drops brackets and duplicates", () => {
    expect(splitList("[Ann Lee], Bob; ann lee ,, Cy")).toEqual(["Ann Lee", "Bob", "Cy"]);
    expect(splitList("a,b,c,d", 2)).toEqual(["a", "b"]);
  });
  it("maps priorities by word and by ClickUp number", () => {
    expect(mapPriority("Urgent")).toBe("urgent"); expect(mapPriority("1")).toBe("urgent"); expect(mapPriority("HIGH")).toBe("high");
    expect(mapPriority("Normal")).toBe("normal"); expect(mapPriority("4")).toBe("low"); expect(mapPriority("whenever")).toBeNull(); expect(mapPriority("")).toBeNull();
  });
});

describe("mapStatus", () => {
  const sts = [
    { id: "t", name: "To Do", category: "todo" as const, position: 0 }, { id: "p", name: "In Progress", category: "active" as const, position: 1 },
    { id: "r", name: "Review", category: "active" as const, position: 2 }, { id: "d", name: "Done", category: "done" as const, position: 3 },
  ];
  it("prefers an exact name, ignoring case and spacing", () => {
    expect(mapStatus("in  progress", sts)).toMatchObject({ status: { id: "p" }, how: "exact" });
  });
  it("maps ClickUp-style names by meaning", () => {
    expect(mapStatus("complete", sts)).toMatchObject({ status: { id: "d" }, how: "similar" });
    expect(mapStatus("Open", sts)).toMatchObject({ status: { id: "t" }, how: "similar" });
    expect(mapStatus("doing", sts)).toMatchObject({ status: { id: "p" }, how: "similar" });
  });
  it("falls back to the first status, flagged as a default", () => {
    expect(mapStatus("zzz", sts)).toMatchObject({ status: { id: "t" }, how: "default" });
    expect(mapStatus("", sts).how).toBe("default");
  });
});

describe("importSchema", () => {
  it("accepts a normal chunk and rejects oversized or malformed ones", () => {
    expect(importSchema.safeParse({ rows: [{ title: "A" }] }).success).toBe(true);
    expect(importSchema.safeParse({ rows: [] }).success).toBe(false);
    expect(importSchema.safeParse({ rows: Array.from({ length: 41 }, () => ({ title: "A" })) }).success).toBe(false);
    expect(importSchema.safeParse({ rows: [{ title: "  " }] }).success).toBe(false);
    expect(importSchema.safeParse({ rows: [{ title: "A", dueDate: "tomorrow" }] }).success).toBe(false);
    expect(importSchema.safeParse({ rows: [{ title: "A", description: "x".repeat(20001) }] }).success).toBe(false);
  });
});
