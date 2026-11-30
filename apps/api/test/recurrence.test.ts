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
