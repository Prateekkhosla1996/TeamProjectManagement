import { describe, expect, it } from "vitest";
import { isTimeZone, localDate, localDayStartUtc, localMinuteOfDay, localWeekStart, utcOffsetMinutes, updateWorkspaceSchema } from "@team-pm/shared";

describe("workspace time zones", () => {
  // 10 Dec 2026, 20:00 UTC = 11 Dec 01:30 in India, 10 Dec 15:00 in New York.
  const at = new Date("2026-12-10T20:00:00Z");
  it("knows real zones and refuses made-up ones", () => {
    expect(isTimeZone("Asia/Kolkata")).toBe(true);
    expect(isTimeZone("America/New_York")).toBe(true);
    expect(isTimeZone("UTC")).toBe(true);
    expect(isTimeZone("Mars/Olympus")).toBe(false);
    expect(isTimeZone("")).toBe(false);
  });
  it("works out the local date, which can differ from UTC's", () => {
    expect(localDate("UTC", at)).toBe("2026-12-10");
    expect(localDate("Asia/Kolkata", at)).toBe("2026-12-11");
    expect(localDate("America/New_York", at)).toBe("2026-12-10");
    expect(localDate("Asia/Kolkata", at, 1)).toBe("2026-12-12");
    expect(localDate("Asia/Kolkata", at, -11)).toBe("2026-11-30");
  });
  it("works out the local time of day", () => {
    expect(localMinuteOfDay("Asia/Kolkata", at)).toBe(90);
    expect(localMinuteOfDay("America/New_York", at)).toBe(15 * 60);
  });
  it("knows the offset from UTC, including daylight saving", () => {
    expect(utcOffsetMinutes("Asia/Kolkata", at)).toBe(330);
    expect(utcOffsetMinutes("America/New_York", at)).toBe(-300);
    expect(utcOffsetMinutes("America/New_York", new Date("2026-07-01T12:00:00Z"))).toBe(-240);
  });
  it("finds when a local day starts in UTC", () => {
    expect(localDayStartUtc("Asia/Kolkata", "2026-12-07").toISOString()).toBe("2026-12-06T18:30:00.000Z");
    expect(localDayStartUtc("America/New_York", "2026-03-08").toISOString()).toBe("2026-03-08T05:00:00.000Z");
    expect(localDayStartUtc("America/New_York", "2026-03-09").toISOString()).toBe("2026-03-09T04:00:00.000Z");
  });
  it("finds the Monday of the local week", () => {
    expect(localWeekStart("Asia/Kolkata", at)).toBe("2026-12-07");
    // Sunday 13 Dec 20:00 UTC is already Monday 14 Dec in India, but still Sunday in New York.
    const sun = new Date("2026-12-13T20:00:00Z");
    expect(localWeekStart("Asia/Kolkata", sun)).toBe("2026-12-14");
    expect(localWeekStart("America/New_York", sun)).toBe("2026-12-07");
  });
  it("accepts a name, a time zone or both, but not nothing or a bad zone", () => {
    expect(updateWorkspaceSchema.safeParse({ name: "Team" }).success).toBe(true);
    expect(updateWorkspaceSchema.safeParse({ timezone: "Europe/London" }).success).toBe(true);
    expect(updateWorkspaceSchema.safeParse({}).success).toBe(false);
    expect(updateWorkspaceSchema.safeParse({ timezone: "Nowhere/Land" }).success).toBe(false);
  });
});
