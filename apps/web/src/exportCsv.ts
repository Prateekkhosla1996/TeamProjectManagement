import { EXPORT_HEADERS, exportFileName, toCsv, type ListDetail, type Task } from "@team-pm/shared";

/** The tasks you pass in (so whatever filters are on), plus the list's custom fields, as CSV text. */
export function listToCsv(d: ListDetail, tasks: Task[], names: Map<string, string>, tagNames: Map<string, string>): string {
  const status = new Map(d.statuses.map((s) => [s.id, s.name]));
  const header: string[] = [...EXPORT_HEADERS, ...d.fields.map((f) => f.name)];
  const rows: (string | number | null)[][] = [header];
  for (const t of tasks) {
    const custom = d.fields.map((f) => {
      const v = d.values[t.id]?.[f.id];
      if (v === undefined || v === "") return "";
      if (f.type === "person") return names.get(v) ?? "";
      if (f.type === "checkbox") return v === "true" ? "Yes" : "No";
      return v;
    });
    rows.push([
      t.id, t.title, t.description, status.get(t.statusId) ?? "", t.priority,
      t.assigneeIds.map((id) => names.get(id) ?? "").filter(Boolean).join("; "),
      t.tagIds.map((id) => tagNames.get(id) ?? "").filter(Boolean).join("; "),
      t.startDate, t.dueDate, t.parentId, t.estimateMin, Math.round(t.trackedSec / 60), t.createdAt, t.completedAt, t.assignedByName ?? "",
      ...custom,
    ]);
  }
  return toCsv(rows);
}

export const listFileName = (listName: string) => exportFileName(listName);

/** Hands a text file to the browser as a download. */
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
