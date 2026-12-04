import { useMemo, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../auth";
import type { Task } from "@team-pm/shared";
import { api } from "../api";
import { Icon, PRIORITY_STYLE, formatDate, isOverdue, useRole, PageHeader } from "../components/shared";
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
  const open = q.data?.tasks.find((t) => t.id === taskId) ?? q.data?.completed.find((t) => t.id === taskId);
  const list = useQuery({ queryKey: ["list", open?.listId], queryFn: () => api.list(open!.listId), enabled: !!open });
  // "Add task" makes a task assigned to me in a list I choose (remembered on this device).
  const { user } = useAuth();
  const tree = useQuery({ queryKey: ["tree", wid], queryFn: () => api.tree(wid), enabled: role !== "guest" });
  const lists = tree.data?.spaces.flatMap((sp) => sp.lists.map((l) => ({ id: l.id, name: l.name, space: sp.name }))) ?? [];
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [listId, setListId] = useState(() => localStorage.getItem(`teampm.mytasks.list.${wid}`) ?? "");
  const target = lists.find((l) => l.id === listId)?.id ?? lists[0]?.id ?? "";
  const [addError, setAddError] = useState("");
  const create = useMutation({
    mutationFn: () => api.createTask(target, { title: title.trim(), assigneeIds: user ? [user.id] : [] }),
    onSuccess: () => { localStorage.setItem(`teampm.mytasks.list.${wid}`, target); setTitle(""); setAddError(""); reload(); },
    onError: (e: Error) => setAddError(e.message),
  });
  const row = (t: Task, done = false) => (
    <button key={t.id} onClick={() => setParams({ task: t.id })}
      className={`flex min-h-10 w-full items-center gap-3 border-b border-outline-variant px-3 py-2 text-left text-sm transition-colors duration-100 last:border-0 sm:px-4 ${open?.id === t.id ? "bg-secondary-container text-on-secondary-container" : "hover:bg-surface-container-low"}`}>
      <span className="min-w-0 flex-1">
        <span className={`block truncate ${done ? "text-on-surface-variant line-through" : ""}`}>{t.title}</span>
        <span className="block truncate text-xs text-on-surface-variant">{q.data?.listNames[t.listId] ?? ""}</span>
      </span>
      {!done && t.priority !== "none" && <span className={`chip capitalize ${PRIORITY_STYLE[t.priority]}`}>{t.priority}</span>}
      <span className={`w-14 text-right text-xs tabular-nums ${!done && isOverdue(t) ? "font-semibold text-error" : "text-on-surface-variant"}`}>{done && t.completedAt ? formatDate(t.completedAt.slice(0, 10)) : formatDate(t.dueDate)}</span>
    </button>
  );
  const reload = () => { qc.invalidateQueries({ queryKey: ["my-tasks", wid] }); qc.invalidateQueries({ queryKey: ["list"] }); };

  return (
    <div className="flex h-full">
      <section className="min-w-0 flex-1 overflow-y-auto">
        <PageHeader title="My Tasks" badge={q.data ? `${q.data.tasks.length} open` : undefined}>
          {role !== "guest" && lists.length > 0 && <button className="btn-primary" aria-expanded={adding} onClick={() => setAdding((a) => !a)}><Icon name="add" />Add task</button>}
        </PageHeader>
        <div className="flex flex-col gap-4 p-3 sm:p-5">
        {adding && role !== "guest" && lists.length > 0 && (
          <form className="card flex flex-wrap items-end gap-2 p-3" onSubmit={(e) => { e.preventDefault(); if (title.trim() && target) create.mutate(); }}>
            <label className="min-w-48 flex-1"><span className="mb-1 block text-label-sm text-on-surface-variant">Task</span>
              <input autoFocus className="input" value={title} maxLength={500} placeholder="What needs doing?" onChange={(e) => setTitle(e.target.value)} /></label>
            <label className="w-full sm:w-56"><span className="mb-1 block text-label-sm text-on-surface-variant">List</span>
              <select className="input" value={target} onChange={(e) => setListId(e.target.value)}>
                {lists.map((l) => <option key={l.id} value={l.id}>{l.space} / {l.name}</option>)}
              </select></label>
            <button className="btn-primary" disabled={!title.trim() || create.isPending}>Add, assigned to me</button>
            {addError && <p role="alert" className="basis-full text-sm text-error">{addError}</p>}
          </form>
        )}
        {q.isLoading && <p className="text-slate-500">Loading…</p>}
        {q.data && grouped.length === 0 && !q.data.completed.length && <p className="rounded-panel border border-outline-variant bg-surface-container-lowest p-6 text-center text-slate-500 ">Nothing assigned to you. Nice.</p>}
        {grouped.map(([label, tasks]) => (
          <section key={label} aria-label={label} className="flex flex-col gap-1">
            <div className="flex items-center gap-2 px-1"><h2 className={`text-sm font-semibold ${label === "Overdue" ? "text-error" : "text-on-surface"}`}>{label}</h2><span className={`rounded-full px-2 py-0.5 font-mono text-[11px] leading-[14px] font-medium tabular-nums ${label === "Overdue" ? "bg-error-container text-on-error-container" : "bg-surface-container text-on-surface-variant"}`}>{tasks.length}</span></div>
            <div className="overflow-hidden rounded-panel border border-outline-variant bg-surface-container-lowest ">
              {tasks.map((t) => row(t))}
            </div>
          </section>
        ))}
        {!!q.data?.completed.length && (
          <section aria-label="Completed in the last 7 days" className="flex flex-col gap-1">
            <div className="flex items-center gap-2 px-1"><h2 className="text-sm font-semibold text-on-surface">Completed</h2><span className="rounded-full bg-success-container px-2 py-0.5 font-mono text-[11px] leading-[14px] font-medium text-on-success-container tabular-nums">{q.data.completed.length}</span><span className="text-xs text-on-surface-variant">last 7 days</span></div>
            <div className="overflow-hidden rounded-panel border border-outline-variant bg-surface-container-lowest">{q.data.completed.map((t) => row(t, true))}</div>
          </section>
        )}
        </div>
      </section>
      {open && list.data && (
        <TaskPanel key={open.id} taskId={open.id} wid={wid} statuses={list.data.statuses} canEdit={role !== "guest"} onClose={() => setParams({})} onChange={reload} />
      )}
    </div>
  );
}
