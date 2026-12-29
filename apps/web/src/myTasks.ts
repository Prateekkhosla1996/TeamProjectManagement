import { isTaskState, type MyTasksResponse, type Status, type StatusCategory, type Task } from "@team-pm/shared";

/**
 * My Tasks shows tasks from many lists, and every list has its own statuses. Statuses with the same name and meaning are
 * shown as one ("To Do" in every list is one board column). These helpers go between the shared ones and each list's own.
 */
const RANK: Record<StatusCategory, number> = { todo: 0, active: 1, delayed: 2, on_hold: 3, done: 4, closed: 5 };
export const statusKey = (s: Pick<Status, "name" | "category">) => `${s.category}:${s.name.trim().toLowerCase()}`;

export interface MergedStatuses {
  /** One per name, in board order. */
  statuses: Status[];
  /** A list's own status id -> the shared one. */
  sharedId: (statusId: string) => string;
  /** The shared statuses one list has. */
  forList: (listId: string) => Status[];
  /** A shared status -> the list's own status id, if that list has it. */
  ownId: (listId: string, sharedId: string) => string | undefined;
}

export function mergeStatuses(all: Status[]): MergedStatuses {
  const merged = new Map<string, Status>();
  const toShared = new Map<string, string>();
  const byList = new Map<string, Map<string, string>>();
  for (const s of all) {
    const key = statusKey(s);
    toShared.set(s.id, key); // the built-in ones have the same id in every list
    if (!byList.has(s.listId)) byList.set(s.listId, new Map());
    const own = byList.get(s.listId)!;
    if (!own.has(key)) own.set(key, s.id);
    const seen = merged.get(key);
    if (!seen) merged.set(key, { ...s, id: key, listId: "", name: s.name.trim() });
    else if (s.position < seen.position) seen.position = s.position;
  }
  const statuses = [...merged.values()].sort((a, b) => RANK[a.category] - RANK[b.category] || a.position - b.position || a.name.localeCompare(b.name));
  return {
    statuses,
    sharedId: (id) => toShared.get(id) ?? id,
    forList: (listId) => statuses.filter((s) => byList.get(listId)?.has(s.id)),
    ownId: (listId, sharedId) => byList.get(listId)?.get(sharedId),
  };
}

/** The answer as it will look after a change, so the screen can move at once. A finished task goes to "completed", and back; a closed one leaves. */
export function withChange(data: MyTasksResponse, id: string, change: Partial<Task>, now = new Date().toISOString()): MyTasksResponse {
  const task = data.tasks.find((t) => t.id === id) ?? data.completed.find((t) => t.id === id);
  if (!task) return data;
  const next = { ...task, ...change };
  const status = data.statuses?.find((s) => s.id === next.statusId);
  const done = status ? status.category === "done" : !!task.completedAt;
  next.completedAt = done ? task.completedAt ?? now : null;
  if (change.statusId && change.statusId !== task.statusId) next.standing = isTaskState(change.statusId) && change.statusId !== "delayed" ? change.statusId : null;
  if (next.standing === "closed") return { ...data, tasks: data.tasks.filter((t) => t.id !== id), completed: data.completed.filter((t) => t.id !== id) };
  const put = (list: Task[], here: boolean, atStart: boolean) => {
    if (!here) return list.filter((t) => t.id !== id);
    if (list.some((t) => t.id === id)) return list.map((t) => (t.id === id ? next : t));
    return atStart ? [next, ...list] : [...list, next];
  };
  return { ...data, tasks: put(data.tasks, !done, false), completed: put(data.completed, done, true) };
}

/** The date some days from today, on this device's calendar. */
export function localDay(addDays = 0, from = new Date()): string {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + addDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export interface TeamRow { id: string; name: string; open: Task[]; overdue: number; week: number }

/** One row per person with their open tasks: most overdue first, then most open. A shared task counts for each person on it. */
export function teamRows(people: { userId: string; name: string }[], tasks: Task[], today = localDay(), weekOut = localDay(7)): TeamRow[] {
  const row = (id: string, name: string, open: Task[]): TeamRow => ({
    id, name, open,
    overdue: open.filter((t) => !t.standing && t.dueDate && t.dueDate < today).length,
    week: open.filter((t) => !t.standing && t.dueDate && t.dueDate >= today && t.dueDate <= weekOut).length,
  });
  const open = tasks.filter((t) => !t.completedAt);
  const rows = people.map((p) => row(p.userId, p.name, open.filter((t) => t.assigneeIds.includes(p.userId))))
    .sort((a, b) => b.overdue - a.overdue || b.open.length - a.open.length || a.name.localeCompare(b.name));
  const nobody = open.filter((t) => !t.assigneeIds.length);
  return nobody.length ? [...rows, row("unassigned", "Unassigned", nobody)] : rows;
}
