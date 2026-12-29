import type { DashboardData, DecisionItem, DecisionReason, ProjectHealth } from "@team-pm/shared";

export const REASONS: { id: DecisionReason; label: string }[] = [
  { id: "overdue", label: "Overdue" },
  { id: "unassigned", label: "No owner" },
  { id: "blocked", label: "Blocked" },
  { id: "late_start", label: "Late to start" },
  { id: "quiet", label: "Quiet" },
];

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5);

/** What is wrong with a task, in a few words. */
export function reasonText(t: DecisionItem, r: DecisionReason, today: string): string {
  if (r === "overdue") return `${plural(daysBetween(t.dueDate!, today), "day")} late`;
  if (r === "late_start") return `Start was ${plural(daysBetween(t.startDate!, today), "day")} ago`;
  if (r === "quiet") return `Quiet ${plural(t.quietDays, "day")}`;
  return r === "blocked" ? "Waiting on another task" : "No owner";
}

/** A short list that takes turns between the reasons, so many overdue tasks never hide the one nobody owns. */
export function mixed(items: DecisionItem[], limit = 6): DecisionItem[] {
  const queues = REASONS.map((r) => items.filter((t) => t.reasons.includes(r.id)));
  const out: DecisionItem[] = [];
  while (out.length < limit) {
    const before = out.length;
    for (const q of queues) {
      const next = q.find((t) => !out.includes(t));
      if (next && out.length < limit) out.push(next);
    }
    if (out.length === before) break;
  }
  return out;
}

export function healthReason(p: ProjectHealth): string {
  const parts = [p.overdue && `${p.overdue} overdue`, p.lateStart && `${p.lateStart} late to start`].filter(Boolean);
  if (p.state === "on_hold") return p.reason ?? "Everything open is on hold";
  const late = parts.length ? parts.join(", ") : "Nothing is late";
  return p.reason ? `Delayed: ${p.reason} · ${late}` : late;
}

/** The first line of the page: is anything wrong? */
export function headline(d: Pick<DashboardData, "overdue" | "lateStart" | "dueThisWeek" | "openTasks">): string {
  if (d.overdue && d.lateStart) return `${plural(d.overdue, "task is", "tasks are")} overdue, and ${d.lateStart} should have started by now.`;
  if (d.overdue) return `${plural(d.overdue, "task is", "tasks are")} overdue.`;
  if (d.lateStart) return `Nothing is overdue, but ${plural(d.lateStart, "task", "tasks")} should have started by now.`;
  if (d.dueThisWeek) return `You're on track. ${plural(d.dueThisWeek, "task is", "tasks are")} due in the next 7 days.`;
  return d.openTasks ? "You're on track. Nothing is overdue or due in the next 7 days." : "All clear. There are no open tasks here.";
}

export type PeriodId = "this_week" | "last_week" | "this_month" | "last_month";
/** The usual periods around a day. Weeks start on Monday; those still running end today. */
export function periods(today: string): { id: PeriodId; label: string; from: string; to: string }[] {
  const add = (day: string, n: number) => new Date(Date.parse(day) + n * 864e5).toISOString().slice(0, 10);
  const monday = add(today, -((new Date(today).getUTCDay() + 6) % 7)), first = `${today.slice(0, 8)}01`, lastMonthEnd = add(first, -1);
  return [
    { id: "this_week", label: "This week", from: monday, to: today },
    { id: "last_week", label: "Last week", from: add(monday, -7), to: add(monday, -1) },
    { id: "this_month", label: "This month", from: first, to: today },
    { id: "last_month", label: "Last month", from: `${lastMonthEnd.slice(0, 8)}01`, to: lastMonthEnd },
  ];
}
