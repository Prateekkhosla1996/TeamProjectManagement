import { useOutletContext } from "react-router-dom";
import type { Priority, Role, Status, Task } from "@team-pm/shared";

export const useRole = () => useOutletContext<{ role: Role }>().role;

export const PRIORITY_STYLE: Record<Priority, string> = {
  none: "bg-slate-100 text-slate-500",
  low: "bg-sky-100 text-sky-700",
  normal: "bg-slate-200 text-slate-700",
  high: "bg-orange-100 text-orange-700",
  urgent: "bg-red-100 text-red-700",
};

export function StatusChip({ status }: { status?: Status }) {
  if (!status) return null;
  return (
    <span className="chip" style={{ background: status.color + "26", color: status.color }}>
      {status.name}
    </span>
  );
}

export function isOverdue(t: Pick<Task, "dueDate" | "completedAt">) {
  return !!t.dueDate && !t.completedAt && t.dueDate < new Date().toISOString().slice(0, 10);
}

export function formatDate(d: string | null) {
  if (!d) return "";
  return new Date(d + "T00:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function Avatar({ name }: { name: string }) {
  const initials = name.split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();
  return <span title={name} className="grid h-6 w-6 place-items-center rounded-full bg-indigo-200 text-[10px] font-semibold text-indigo-800">{initials}</span>;
}
