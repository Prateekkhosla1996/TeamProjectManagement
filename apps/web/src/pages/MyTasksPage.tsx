import { useMemo } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Task } from "@team-pm/shared";
import { api } from "../api";
import { PRIORITY_STYLE, formatDate, isOverdue, useRole } from "../components/shared";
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
      <section className="min-w-0 flex-1 overflow-y-auto p-3 sm:p-6">
        <h1 className="mb-4 text-xl font-semibold">My Tasks</h1>
        {q.isLoading && <p className="text-slate-500">Loading…</p>}
        {q.data && grouped.length === 0 && <p className="rounded-lg bg-white p-6 text-center text-slate-500 ring-1 ring-slate-200">Nothing assigned to you. Nice.</p>}
        {grouped.map(([label, tasks]) => (
          <div key={label} className="mb-6">
            <div className={`mb-2 text-sm font-semibold ${label === "Overdue" ? "text-red-600" : ""}`}>{label} <span className="font-normal text-slate-500">{tasks.length}</span></div>
            <div className="overflow-hidden rounded-lg bg-white ring-1 ring-slate-200">
              {tasks.map((t) => (
                <button key={t.id} onClick={() => setParams({ task: t.id })}
                  className="flex w-full items-center gap-3 border-b border-slate-100 px-4 py-2 text-left text-sm last:border-0 hover:bg-slate-50">
                  <span className="min-w-0 flex-1 truncate">{t.title}</span>
                  {t.priority !== "none" && <span className={`chip ${PRIORITY_STYLE[t.priority]}`}>{t.priority}</span>}
                  <span className={`text-xs ${isOverdue(t) ? "font-semibold text-red-600" : "text-slate-500"}`}>{formatDate(t.dueDate)}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </section>
      {open && list.data && (
        <TaskPanel key={open.id} taskId={open.id} wid={wid} statuses={list.data.statuses} canEdit={role !== "guest"} onClose={() => setParams({})} onChange={reload} />
      )}
    </div>
  );
}
