import { describe, expect, it } from "vitest";
import { csvCell, exportFileName, parseCsv, toCsv, detectMapping, EXPORT_HEADERS, exportTime } from "@team-pm/shared";
import { buildCodeEmail, hashCode, maskEmail, newChallengeId, newCode, safeEqual } from "../src/otp";

describe("CSV export", () => {
  it("quotes commas, quotes and line breaks", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("two\nlines")).toBe('"two\nlines"');
  });
  it("defuses spreadsheet formulas", () => {
    for (const bad of ["=1+1", "+SUM(A1)", "-2+3", "@cmd", "\tx", "\rx"]) expect(csvCell(bad).replace(/^"/, "").startsWith("'")).toBe(true);
    expect(csvCell("=HYPERLINK(\"http://evil\",\"x\")")).toBe("\"'=HYPERLINK(\"\"http://evil\"\",\"\"x\"\")\"");
  });
  it("leaves numbers and empty values alone", () => {
    expect(csvCell(-5)).toBe("-5");
    expect(csvCell(0)).toBe("0");
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
    expect(csvCell(Number.NaN)).toBe("");
  });
  it("starts with a byte-order mark and uses CRLF", () => {
    const out = toCsv([["a", "b"], ["1", "2"]]);
    expect(out.charCodeAt(0)).toBe(0xfeff);
    expect(out.slice(1)).toBe("a,b\r\n1,2\r\n");
  });
  it("is read back correctly by the importer, header names included", () => {
    const rows = [[...EXPORT_HEADERS], ["id1", "Fix, the \"bug\"", "line1\nline2", "To do", "high", "Ann; Bob", "x; y", "2026-01-02", "2026-01-09", "", 30, 5, "2026-01-01", ""]];
    const back = parseCsv(toCsv(rows).replace(/^\u{FEFF}/u, ""));
    expect(back[1][1]).toBe('Fix, the "bug"');
    expect(back[1][2]).toBe("line1\nline2");
    const m = detectMapping(back[0]);
    expect(m.title).toBe(1);
    expect(m.status).toBe(3);
    expect(m.assignees).toBe(5);
    expect(m.dueDate).toBe(8);
    expect(m.parent).toBe(9);
  });
  it("builds a safe file name", () => {
    expect(exportFileName("Olive's Workspace!", new Date("2026-12-01T10:00:00Z"))).toBe("team-pm-olive-s-workspace-2026-12-01.csv");
    expect(exportFileName("../../etc/passwd")).toMatch(/^team-pm-etc-passwd-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(exportFileName("!!!")).toMatch(/^team-pm-export-/);
    expect(exportFileName("Acme backup", new Date("2026-12-04T00:00:00Z"), "json")).toBe("team-pm-acme-backup-2026-12-04.json");
  });
});

describe("one-time codes", () => {
  it("makes 6 digits, with leading zeros kept", () => {
    for (let i = 0; i < 500; i++) expect(newCode()).toMatch(/^\d{6}$/);
  });
  it("is not biased toward any first digit", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) seen.add(newCode()[0]);
    expect(seen.size).toBe(10);
  });
  it("makes unique, long challenge ids", () => {
    const ids = new Set(Array.from({ length: 200 }, newChallengeId));
    expect(ids.size).toBe(200);
    expect([...ids][0]).toMatch(/^[0-9a-f]{48}$/);
  });
  it("binds a code to its challenge", async () => {
    const a = await hashCode("challenge-a", "123456");
    expect(a).toBe(await hashCode("challenge-a", "123456"));
    expect(a).not.toBe(await hashCode("challenge-b", "123456"));
    expect(a).not.toBe(await hashCode("challenge-a", "123457"));
  });
  it("compares without stopping early", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
  it("masks the address", () => {
    expect(maskEmail("prateek@netcomlearning.com")).toBe("pr***@netcomlearning.com");
    expect(maskEmail("a@x.com")).toBe("a***@x.com");
  });
  it("puts the code in the email and escapes the name", () => {
    const m = buildCodeEmail({ recipientName: "<b>Eve</b>\r\nBcc: x@y.z", code: "042517", minutes: 10, purpose: "login" });
    expect(m.subject).toBe("042517 is your Team PM code");
    expect(m.subject).not.toMatch(/[\r\n]/);
    expect(m.text).toContain("042517");
    expect(m.html).toContain("042517");
    expect(m.html).not.toContain("<b>Eve</b>");
    expect(m.text).toContain("sign in to Team PM");
    expect(buildCodeEmail({ recipientName: "A", code: "000000", minutes: 10, purpose: "register" }).text).toContain("finish creating your Team PM account");
  });
});

describe("exportTime", () => {
  it("shows both stored formats in the workspace time zone, the same way", () => {
    expect(exportTime("2026-12-21 20:00:00", "Asia/Kolkata")).toBe("2026-12-22 01:30"); // after 6:30 pm IST is the next day
    expect(exportTime("2026-12-21T20:00:00.000Z", "Asia/Kolkata")).toBe("2026-12-22 01:30");
    expect(exportTime("2026-12-21 20:00:00", "America/New_York")).toBe("2026-12-21 15:00");
  });
  it("is empty for no value and falls back to UTC for a bad zone", () => {
    expect(exportTime(null, "Asia/Kolkata")).toBe("");
    expect(exportTime("2026-12-21 20:00:00", "Not/AZone")).toBe("2026-12-21 20:00");
    expect(exportTime("garbage", "UTC")).toBe("garbage");
  });
});
