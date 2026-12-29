// What the dashboard says about open work: what needs a decision, how each project is doing and who is loaded.
// Plain functions over the open tasks, so the rules can be tested without a database.
import type { DashboardData, DecisionReason, ProjectHealth, StatusCategory } from "@team-pm/shared";

export interface OpenTask {
  id: string; title: string; listId: string; listName: string; spaceId: string; spaceName: string;
  category: StatusCategory; priority: string; startDate: string | null; dueDate: string | null;
  assigneeIds: string[]; blocked: number;
  /** On hold, by itself or with its project: still open, but not late, due or in need of a decision. */
  held?: boolean;
  /** The last change or comment. */
  lastActivity: string;
}

export const QUIET_DAYS = 14;
const PER_REASON = 8;
const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3, none: 4 };

/** Times are stored as "2026-12-28 09:00:00" or as ISO; both are UTC. */
const time = (s: string) => Date.parse(s.includes("T") ? s : `${s.replace(" ", "T")}Z`);
const daysSince = (s: string, at: Date) => Math.floor((at.getTime() - time(s)) / 864e5);

export const isLate = (t: OpenTask, today: string) => !t.held && !!t.dueDate && t.dueDate < today;
/** The planned start has passed, but nobody has moved it out of its first stage. */
export const isLateToStart = (t: OpenTask, today: string) => !t.held && t.category === "todo" && !!t.startDate && t.startDate < today;
/** Work that should be moving, with no change or comment for two weeks. Tasks planned for later are left alone. */
export const isQuiet = (t: OpenTask, today: string, at: Date) =>
  (t.category === "active" || (!!t.startDate && t.startDate <= today)) && daysSince(t.lastActivity, at) >= QUIET_DAYS;

export function decisions(tasks: OpenTask[], today: string, weekOut: string, at: Date): DashboardData["decisions"] {
  const rules: Record<DecisionReason, (t: OpenTask) => boolean> = {
    overdue: (t) => isLate(t, today),
    unassigned: (t) => !t.assigneeIds.length,
    blocked: (t) => t.blocked > 0 && !!t.dueDate && t.dueDate <= weekOut,
    late_start: (t) => isLateToStart(t, today),
    quiet: (t) => isQuiet(t, today, at),
  };
  const kinds = Object.keys(rules) as DecisionReason[];
  const counts = Object.fromEntries(kinds.map((k) => [k, 0])) as Record<DecisionReason, number>;
  // Most important first, then the one that has waited longest.
  const when = (t: OpenTask) => t.dueDate ?? t.startDate ?? "9999";
  const sorted = tasks.filter((t) => !t.held).sort((a, b) => (PRIORITY_RANK[a.priority] ?? 4) - (PRIORITY_RANK[b.priority] ?? 4) || when(a).localeCompare(when(b)));
  const items: DashboardData["decisions"]["items"] = [];
  for (const t of sorted) {
    const reasons = kinds.filter((k) => rules[k](t));
    const wanted = reasons.some((k) => counts[k] < PER_REASON);
    for (const k of reasons) counts[k]++;
    if (wanted) {
      items.push({
        id: t.id, title: t.title, listId: t.listId, listName: t.listName, spaceName: t.spaceName, priority: t.priority as any,
        startDate: t.startDate, dueDate: t.dueDate, assigneeIds: t.assigneeIds, reasons, quietDays: Math.max(0, daysSince(t.lastActivity, at)),
      });
    }
  }
  return { counts, items };
}

const HEALTH_ORDER: Record<ProjectHealth["state"], number> = { off_track: 0, at_risk: 1, on_track: 2, on_hold: 3 };

/** Off track: 15% or more of the open tasks are overdue (at least 2). At risk: anything overdue, or a quarter late to start (at least 2). */
export function healthState(open: number, overdue: number, lateStart: number): ProjectHealth["state"] {
  if (overdue >= 2 && overdue / open >= 0.15) return "off_track";
  if (overdue > 0 || (lateStart >= 2 && lateStart / open >= 0.25)) return "at_risk";
  return "on_track";
}

/** One row per space, or per list when looking at one space. Those with nothing open are left out. `said`: the projects on hold or delayed, with why. */
export function projectHealth(tasks: OpenTask[], done: Map<string, number>, by: "space" | "list", today: string, said: Map<string, { held: boolean; reason: string }> = new Map()): ProjectHealth[] {
  const rows = new Map<string, ProjectHealth>();
  for (const t of tasks) {
    const id = by === "space" ? t.spaceId : t.listId;
    let r = rows.get(id);
    if (!r) rows.set(id, (r = { id, name: by === "space" ? t.spaceName : t.listName, state: "on_track", open: 0, done: done.get(id) ?? 0, overdue: 0, lateStart: 0 }));
    r.open++;
    if (isLate(t, today)) r.overdue++;
    if (isLateToStart(t, today)) r.lateStart++;
  }
  for (const r of rows.values()) {
    const s = said.get(r.id);
    // Nothing is moving when the project is on hold, or every open task in it is.
    r.state = s?.held || tasks.filter((t) => (by === "space" ? t.spaceId : t.listId) === r.id).every((t) => t.held) ? "on_hold" : healthState(r.open, r.overdue, r.lateStart);
    if (s) r.reason = s.reason;
  }
  return [...rows.values()].sort((a, b) => HEALTH_ORDER[a.state] - HEALTH_ORDER[b.state] || b.overdue - a.overdue || b.lateStart - a.lateStart || a.name.localeCompare(b.name));
}

/** Open work per person by when it is due. A shared task counts for each person on it. */
export function teamLoad(tasks: OpenTask[], names: Map<string, string>, today: string, weekOut: string, twoWeeksOut: string): DashboardData["load"] {
  const rows = new Map<string, DashboardData["load"][number]>();
  for (const t of tasks) {
    for (const userId of t.assigneeIds) {
      let r = rows.get(userId);
      if (!r) rows.set(userId, (r = { userId, name: names.get(userId) ?? "Former member", open: 0, overdue: 0, week: 0, nextWeek: 0 }));
      r.open++;
      if (!t.dueDate || t.held) continue;
      if (t.dueDate < today) r.overdue++;
      else if (t.dueDate <= weekOut) r.week++;
      else if (t.dueDate <= twoWeeksOut) r.nextWeek++;
    }
  }
  return [...rows.values()].sort((a, b) => b.overdue + b.week - (a.overdue + a.week) || b.nextWeek - a.nextWeek || b.open - a.open || a.name.localeCompare(b.name));
}
