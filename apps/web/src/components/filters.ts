import type { Status, Task, ViewConfig } from "@team-pm/shared";

export const EMPTY_FILTER: ViewConfig = { statusIds: [], assigneeIds: [], priorities: [], tagIds: [], due: "", text: "" };

export const isFiltering = (f: ViewConfig) =>
  f.statusIds.length > 0 || f.assigneeIds.length > 0 || f.priorities.length > 0 || (f.tagIds?.length ?? 0) > 0 || f.due !== "" || f.text.trim() !== "";

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** `statuses` are those the tasks use; "late to start" needs to know which of them mean "not started". */
export function applyFilters(tasks: Task[], f: ViewConfig, statuses: Pick<Status, "id" | "category">[], today = iso(new Date())): Task[] {
  if (!isFiltering(f)) return tasks;
  const after = (days: number) => new Date(Date.parse(today) + days * 864e5).toISOString().slice(0, 10);
  const weekOut = after(7), twoWeeksOut = after(14);
  const todo = new Set(statuses.filter((s) => s.category === "todo").map((s) => s.id));
  const text = f.text.trim().toLowerCase();
  const tagIds = f.tagIds ?? [];
  return tasks.filter((t) => {
    if (f.statusIds.length && !f.statusIds.includes(t.statusId)) return false;
    if (f.priorities.length && !f.priorities.includes(t.priority)) return false;
    if (f.assigneeIds.length) {
      const unassigned = t.assigneeIds.length === 0;
      const ok = f.assigneeIds.some((id) => (id === "none" ? unassigned : t.assigneeIds.includes(id)));
      if (!ok) return false;
    }
    // A task matches when it carries any of the chosen tags ("none" = no tags at all).
    if (tagIds.length && !tagIds.some((id) => (id === "none" ? t.tagIds.length === 0 : t.tagIds.includes(id)))) return false;
    // Work on hold or closed is not late and not coming up.
    if (t.standing && f.due && f.due !== "none") return false;
    if (f.due === "overdue" && !(t.dueDate && t.dueDate < today && !t.completedAt)) return false;
    if (f.due === "week" && !(t.dueDate && t.dueDate >= today && t.dueDate <= weekOut)) return false;
    if (f.due === "next_week" && !(t.dueDate && t.dueDate > weekOut && t.dueDate <= twoWeeksOut)) return false;
    if (f.due === "late_start" && !(t.startDate && t.startDate < today && todo.has(t.statusId))) return false;
    if (f.due === "none" && t.dueDate) return false;
    if (text && !t.title.toLowerCase().includes(text)) return false;
    return true;
  });
}

export const toIsoDate = iso;
