// CSV import helpers, shared by the browser (to preview) and the server (to apply) so both follow the same rules.
import { z } from "zod";
import type { Priority } from "./index";

export const IMPORT_MAX_ROWS = 5000;
export const IMPORT_CHUNK_ROWS = 40;
export const IMPORT_MAX_FILE_BYTES = 5 * 1024 * 1024;

// ---------- parsing ----------
/** Parses CSV text (quotes, doubled quotes, embedded newlines, CRLF, BOM). The delimiter is guessed from the first line. */
export function parseCsv(input: string): string[][] {
  const text = input.replace(/^﻿/, "");
  const firstLine = text.split(/\r\n|\n|\r/, 1)[0] ?? "";
  // Count delimiters outside quotes on the first line.
  const count = (d: string) => { let n = 0, q = false; for (const ch of firstLine) { if (ch === '"') q = !q; else if (!q && ch === d) n++; } return n; };
  const delimiter = [",", ";", "\t"].map((d) => ({ d, n: count(d) })).sort((a, b) => b.n - a.n)[0];
  const sep = delimiter.n > 0 ? delimiter.d : ",";

  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false, started = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += ch;
    } else if (ch === '"' && field === "") { quoted = true; started = true; }
    else if (ch === sep) { row.push(field); field = ""; started = true; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      if (started || field !== "" || row.length) { row.push(field); rows.push(row); }
      row = []; field = ""; started = false;
    } else { field += ch; started = true; }
  }
  if (started || field !== "" || row.length) { row.push(field); rows.push(row); }
  // Drop rows that are entirely empty.
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

// ---------- field mapping ----------
export const IMPORT_FIELDS = ["title", "description", "status", "priority", "assignees", "dueDate", "startDate", "tags", "id", "parent"] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];
export const IMPORT_FIELD_LABELS: Record<ImportField, string> = {
  title: "Task name", description: "Description", status: "Status", priority: "Priority", assignees: "Assignees",
  dueDate: "Due date", startDate: "Start date", tags: "Tags", id: "Task ID (to link subtasks)", parent: "Parent task ID (makes a subtask)",
};

// Header names that identify each field. ClickUp's own export uses "Task Name", "Task Content", "Assignees", "Parent ID" and so on.
const HEADER_HINTS: Record<ImportField, string[]> = {
  title: ["task name", "name", "title", "summary", "task", "subject"],
  description: ["task content", "description", "content", "details", "notes", "body"],
  status: ["status", "state", "stage", "column"],
  priority: ["priority"],
  assignees: ["assignees", "assignee", "assigned to", "owner", "owners", "members"],
  dueDate: ["due date", "due", "deadline", "end date", "date due"],
  startDate: ["start date", "start", "date started"],
  tags: ["tags", "tag", "labels", "label"],
  id: ["task id", "id", "key", "issue key", "custom task id"],
  parent: ["parent id", "parent task id", "parent", "parent key"],
};
const norm = (s: string) => s.toLowerCase().replace(/[_\-]+/g, " ").replace(/\s+/g, " ").trim();

/** Guess which column feeds which field. Returns the column index, or -1 when nothing fits. Each column is used at most once. */
export function detectMapping(headers: string[]): Record<ImportField, number> {
  const heads = headers.map(norm);
  const used = new Set<number>();
  const out = {} as Record<ImportField, number>;
  for (const field of IMPORT_FIELDS) {
    let found = -1;
    // Exact header match, in order of preference, so "Due Date" wins over "Due Date Text" and "Task ID" over "Parent ID".
    for (const hint of HEADER_HINTS[field]) {
      const i = heads.findIndex((h, idx) => h === hint && !used.has(idx));
      if (i !== -1) { found = i; break; }
    }
    out[field] = found;
    if (found !== -1) used.add(found);
  }
  return out;
}

// ---------- value cleaning ----------
const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const validYmd = (y: number, m: number, d: number) => {
  if (y < 1970 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 ? `${y}-${pad(m)}-${pad(d)}` : null; // rejects 31 February and the like
};

/** Turns the date formats seen in exports into YYYY-MM-DD, or null when it cannot be read.
 *  Day/month/year is not guessed: 03/04/2023 is read as month/day (US style), as ClickUp writes it. */
export function normalizeDate(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d{12,14}$/.test(s)) { const d = new Date(Number(s)); return validYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()); } // epoch milliseconds
  if (/^\d{9,11}$/.test(s)) { const d = new Date(Number(s) * 1000); return validYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()); } // epoch seconds
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/.exec(s);
  if (m) return validYmd(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s].*)?$/.exec(s);
  if (m) return validYmd(+m[3], +m[1], +m[2]);
  m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s); // 28.03.2023 is unambiguous day.month.year
  if (m) return validYmd(+m[3], +m[2], +m[1]);
  // Written-out dates such as "March 28 2023" or "Tuesday, March 28th 2023".
  const t = Date.parse(s.replace(/(\d)(st|nd|rd|th)\b/g, "$1").replace(/^[A-Za-z]+,\s*/, "") + " UTC");
  if (!Number.isNaN(t)) { const d = new Date(t); return validYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()); }
  return null;
}

/** "Ann, Bob; [Cy]" -> ["Ann", "Bob", "Cy"]. */
export function splitList(raw: string, max = 20): string[] {
  const out: string[] = [];
  for (const part of raw.replace(/[\[\]"]/g, "").split(/[,;\n|]/)) {
    const v = part.trim();
    if (v && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
    if (out.length >= max) break;
  }
  return out;
}

export function mapPriority(raw: string): Priority | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (["urgent", "critical", "highest", "blocker", "p0", "1"].includes(s)) return "urgent";
  if (["high", "major", "p1", "2"].includes(s)) return "high";
  if (["normal", "medium", "default", "p2", "3"].includes(s)) return "normal";
  if (["low", "minor", "lowest", "trivial", "p3", "4"].includes(s)) return "low";
  if (["none", "no priority", "-"].includes(s)) return "none";
  return null;
}

export interface StatusLike { id: string; name: string; category: "todo" | "active" | "done"; position?: number }
const STATUS_WORDS: Record<StatusLike["category"], string[]> = {
  done: ["complete", "completed", "closed", "done", "resolved", "finished", "shipped", "released"],
  todo: ["open", "to do", "todo", "backlog", "new", "not started", "planned", "pending"],
  active: ["in progress", "doing", "in review", "review", "started", "active", "wip", "working", "blocked", "testing", "qa"],
};

/** Picks the list status for a status name from the file: exact name first, then a category by common wording, else the first status. */
export function mapStatus(raw: string, statuses: StatusLike[]): { status: StatusLike; how: "exact" | "similar" | "default" } {
  const sorted = [...statuses].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const s = norm(raw);
  const exact = s ? sorted.find((x) => norm(x.name) === s) : undefined;
  if (exact) return { status: exact, how: "exact" };
  for (const cat of ["done", "todo", "active"] as const) {
    if (s && STATUS_WORDS[cat].includes(s)) {
      const hit = sorted.find((x) => x.category === cat);
      if (hit) return { status: hit, how: "similar" };
    }
  }
  return { status: sorted[0], how: "default" };
}

// ---------- what the server accepts ----------
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const importRowSchema = z.object({
  title: z.string().trim().min(1).max(300),
  description: z.string().max(20000).optional(),
  status: z.string().max(100).optional(),
  priority: z.string().max(30).optional(),
  assignees: z.array(z.string().trim().min(1).max(200)).max(20).optional(), // matched to members by email or name
  dueDate: dateStr.optional(),
  startDate: dateStr.optional(),
  tags: z.array(z.string().trim().min(1).max(30)).max(20).optional(),
  parentId: z.string().max(100).optional(), // id of a task created by an earlier request of the same import
});
export const importSchema = z.object({ rows: z.array(importRowSchema).min(1).max(IMPORT_CHUNK_ROWS) });
export type ImportRow = z.infer<typeof importRowSchema>;
export interface ImportResult {
  ids: string[];
  created: number;
  warnings: { statusDefaulted: number; assigneesUnmatched: number; tagsSkipped: number; badPriority: number };
}
