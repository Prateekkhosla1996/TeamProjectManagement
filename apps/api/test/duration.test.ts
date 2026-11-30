import { describe, expect, it } from "vitest";
import { formatDuration, parseDuration } from "@team-pm/shared";

describe("parseDuration", () => {
  it("reads common forms", () => {
    expect(parseDuration("1h 30m")).toBe(5400);
    expect(parseDuration("90m")).toBe(5400);
    expect(parseDuration("1.5h")).toBe(5400);
    expect(parseDuration("2h")).toBe(7200);
    expect(parseDuration("45")).toBe(2700); // bare number = minutes
    expect(parseDuration("1h30m")).toBe(5400);
  });
  it("rejects nonsense", () => {
    expect(parseDuration("")).toBeNull();
    expect(parseDuration("soon")).toBeNull();
    expect(parseDuration("h")).toBeNull();
  });
});

describe("formatDuration", () => {
  it("formats", () => {
    expect(formatDuration(0)).toBe("0m");
    expect(formatDuration(20)).toBe("<1m");
    expect(formatDuration(30)).toBe("1m"); // rounds to the nearest minute
    expect(formatDuration(600)).toBe("10m");
    expect(formatDuration(3600)).toBe("1h");
    expect(formatDuration(5400)).toBe("1h 30m");
  });
});
