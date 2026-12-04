import { useMemo } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Task } from "@team-pm/shared";
import { api } from "../api";
import { PRIORITY_STYLE, formatDate, isOverdue, useRole, PageHeader } from "../components/shared";
import TaskPanel from "../components/TaskPanel";

function bucket(t: Task): string {
  if (!t.dueDate) return "No due date";
  const today = new Date().toISOString().slice(0, 10);
  const weekOut = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  if (t.dueDate < today) return "Overdue";
  if (t.dueDate === today) return "Today";
  return t.dueDate <= weekOut ? "Next 7 days" : "Later";
}
const ORDER = ["Overdue", "Today", "Next 7 days", "Later", "No due date"];

export default function MyTasksPage() {
  const { wid = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const role = useRole();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["my-tasks", wid], queryFn: () => api.myTasks(wid) });
  const taskId = params.get("task");
  const grouped = useMemo(() => {
    const m = new Map<string, Task[]>();
    q.data?.tasks.forEach((t) => m.set(bucket(t), [...(m.get(bucket(t)) ?? []), t]));
    return ORDER.filter((k) => m.has(k)).map((k) => [k, m.get(k)!] as const);
  }, [q.data]);

  // The panel needs the status list of the task's own list.
  const open = q.data?.tasks.find((t) => t.id === taskId);
  const list = useQuery({ queryKey: ["list", open?.listId], queryFn: () => api.list(open!.listId), enabled: !!open });
  const reload = () => { qc.invalidateQueries({ queryKey: ["my-tasks", wid] }); qc.invalidateQueries({ queryKey: ["list"] }); };

  return (
    <div className="flex h-full">
      <section className="min-w-0 flex-1 overflow-y-auto">
        <PageHeader title="My Tasks" badge={q.data ? `${q.data.tasks.length} open` : undefined} />
        <div className="flex flex-col gap-4 p-3 sm:p-5">
        {q.isLoading && <p className="text-slate-500">Loading…</p>}
        {q.data && grouped.length === 0 && <p className="rounded-panel border border-outline-variant bg-surface-container-lowest p-6 text-center text-slate-500 ">Nothing assigned to you. Nice.</p>}
        {grouped.map(([label, tasks]) => (
          <section key={label} aria-label={label} className="flex flex-col gap-1">
            <div className="flex items-center gap-2 px-1"><h2 className={`text-sm font-semibold ${label === "Overdue" ? "text-error" : "text-on-surface"}`}>{label}</h2><span className={`rounded-full px-2 py-0.5 font-mono text-[11px] leading-[14px] font-medium tabular-nums ${label === "Overdue" ? "bg-error-container text-on-error-container" : "bg-surface-container text-on-surface-variant"}`}>{tasks.length}</span></div>
            <div className="overflow-hidden rounded-panel border border-outline-variant bg-surface-container-lowest ">
              {tasks.map((t) => (
                <button key={t.id} onClick={() => setParams({ task: t.id })}
                  className={`flex min-h-10 w-full items-center gap-3 border-b border-outline-variant px-3 py-2 text-left text-sm transition-colors duration-100 last:border-0 sm:px-4 ${open?.id === t.id ? "bg-secondary-container text-on-secondary-container" : "hover:bg-surface-container-low"}`}>
                  <span className="min-w-0 flex-1 truncate">{t.title}</span>
                  {t.priority !== "none" && <span className={`chip capitalize ${PRIORITY_STYLE[t.priority]}`}>{t.priority}</span>}
                  <span className={`w-14 text-right text-xs tabular-nums ${isOverdue(t) ? "font-semibold text-error" : "text-on-surface-variant"}`}>{formatDate(t.dueDate)}</span>
                </button>
              ))}
            </div>
          </section>
        ))}
        </div>
      </section>
      {open && list.data && (
        <TaskPanel key={open.id} taskId={open.id} wid={wid} statuses={list.data.statuses} canEdit={role !== "guest"} onClose={() => setParams({})} onChange={reload} />
      )}
    </div>
  );
}
