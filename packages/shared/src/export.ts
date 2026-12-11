// CSV export helpers, shared by the browser (list export) and the API (workspace export).

/** One CSV cell. Text that a spreadsheet would run as a formula (starts with = + - @ or a tab/return) is prefixed with an
 *  apostrophe, so an exported task title can never execute in Excel or Sheets. Numbers are written as they are. */
export function csvCell(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  let s = v.replace(/\u0000/g, "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Rows to a CSV document: CRLF line ends and a UTF-8 byte-order mark so Excel reads accents correctly. */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  return "\u{FEFF}" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/** Column names for exports. They match the names the importer recognises, so an export can be imported again. */
export const EXPORT_HEADERS = [
  "Task ID", "Task name", "Description", "Status", "Priority", "Assignees", "Tags", "Start date", "Due date",
  "Parent ID", "Estimate (min)", "Time tracked (min)", "Created", "Completed", "Assigned by",
] as const;

/** A safe download name such as "team-pm-tasks-2026-12-01.csv". */
export function exportFileName(label: string, date = new Date(), ext: "csv" | "json" = "csv"): string {
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "export";
  return `team-pm-${slug}-${date.toISOString().slice(0, 10)}.${ext}`;
}

/** What a full workspace backup holds, in file order. Secrets (passwords, invite links, reset tokens, codes), personal
 *  inboxes (notifications), other people's private saved views and the bytes of attached files are never included. */
export const BACKUP_SECTIONS = [
  "members", "guestSpaces", "spaces", "lists", "statuses", "customFields", "tags", "tasks", "taskAssignees", "taskTags",
  "taskWatchers", "taskDependencies", "checklistItems", "customFieldValues", "comments", "commentMentions", "timeEntries",
  "docs", "taskDocs", "savedViews", "automations", "templates", "attachments", "activity",
] as const;
export type BackupSection = (typeof BACKUP_SECTIONS)[number];
export const BACKUP_FORMAT = "team-pm-backup";
export const BACKUP_VERSION = 1;
