import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { formatDuration } from "@team-pm/shared";
import { api } from "../api";

function Stat({ label, value, tone = "", onClick }: { label: string; value: number | string; tone?: string; onClick?: () => void }) {
  const body = (<><div className={`text-3xl font-semibold tabular-nums ${tone}`}>{value}</div><div className="mt-1 text-sm text-slate-500">{label}</div></>);
  return onClick
    ? <button onClick={onClick} className="rounded-xl bg-white p-4 text-left ring-1 ring-slate-200 hover:ring-indigo-300">{body}</button>
    : <div className="rounded-xl bg-white p-4 ring-1 ring-slate-200">{body}</div>;
}

const Card = ({ title, children, note }: { title: string; children: React.ReactNode; note?: string }) => (
  <section className="rounded-xl bg-white p-4 ring-1 ring-slate-200">
    <h2 className="mb-3 text-sm font-semibold">{title}</h2>
    {children}
    {note && <p className="mt-2 text-xs text-slate-500">{note}</p>}
  </section>
);

function HBars({ rows, unit = "" }: { rows: { label: string; value: number; color?: string }[]; unit?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <p className="text-sm text-slate-400">Nothing to show yet.</p>;
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[8rem_1fr_3.5rem] items-center gap-2 text-sm">
          <span className="truncate" title={r.label}>{r.label}</span>
          <span className="h-3 overflow-hidden rounded bg-slate-100" aria-hidden="true"><span className="block h-full rounded" style={{ width: `${(r.value / max) * 100}%`, background: r.color ?? "#6366f1" }} /></span>
          <span className="text-right tabular-nums text-slate-600">{r.value}{unit}</span>
        </li>
      ))}
    </ul>
  );
}

export default function DashboardPage() {
  const { wid = "" } = useParams();
  const nav = useNavigate();
  const [scope, setScope] = useState("");
  const [kind, id] = scope.split(":");
  const tree = useQuery({ queryKey: ["tree", wid], queryFn: () => api.tree(wid) });
  const q = useQuery({
    queryKey: ["dashboard", wid, scope],
    queryFn: () => api.dashboard(wid, kind === "list" ? { listId: id } : kind === "space" ? { spaceId: id } : undefined),
  });
  const d = q.data;
  const maxWeek = Math.max(1, ...(d?.completedByWeek.map((w) => w.count) ?? [1]));

  return (
    <div className="h-full overflow-y-auto p-3 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-xl font-semibold">Dashboard</h1>
        <select className="input w-56" value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Dashboard scope">
          <option value="">Whole workspace</option>
          {tree.data?.spaces.map((s) => (
            <optgroup key={s.id} label={s.name}>
              <option value={`space:${s.id}`}>All of {s.name}</option>
              {s.lists.map((l) => <option key={l.id} value={`list:${l.id}`}>{l.name}</option>)}
            </optgroup>
          ))}
        </select>
      </div>
      {q.isLoading && <p className="text-slate-500">Loading…</p>}
      {q.error && <p role="alert" className="text-red-600">{(q.error as Error).message}</p>}
      {d && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Stat label="Open tasks" value={d.openTasks} />
            <Stat label="Overdue" value={d.overdue} tone={d.overdue ? "text-red-600" : ""} />
            <Stat label="Due in next 7 days" value={d.dueThisWeek} />
            <Stat label="Unassigned" value={d.unassigned} tone={d.unassigned ? "text-amber-600" : ""} />
            <Stat label="Completed (7 days)" value={d.completedLast7} tone="text-green-700" />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Tasks by status">
              <HBars rows={d.byStatus.map((s) => ({ label: s.name, value: s.count, color: s.color }))} />
            </Card>
            <Card title="Workload by person" note="Open tasks per assignee; a task with several assignees counts for each.">
              <HBars rows={d.byAssignee.map((a) => ({ label: a.name, value: a.open }))} />
            </Card>
            <Card title="Completed per week (last 8 weeks)">
              <div className="flex h-36 items-end gap-2" role="img" aria-label={`Tasks completed per week: ${d.completedByWeek.map((w) => `${w.weekStart}: ${w.count}`).join(", ")}`}>
                {d.completedByWeek.map((w) => (
                  <div key={w.weekStart} className="flex flex-1 flex-col items-center justify-end gap-1">
                    <span className="text-xs tabular-nums text-slate-600">{w.count}</span>
                    <div className="w-full rounded-t bg-indigo-500" style={{ height: `${(w.count / maxWeek) * 100}px`, minHeight: w.count ? 4 : 1, opacity: w.count ? 1 : 0.3 }} />
                    <span className="text-[10px] text-slate-500">{w.weekStart.slice(5)}</span>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-xs text-slate-500">Week starting (Monday).</p>
            </Card>
            <Card title={`Time logged (30 days): ${formatDuration(d.timeLast30Sec)}`}>
              <HBars rows={d.timeByUser.map((t) => ({ label: t.name, value: Math.round(t.seconds / 360) / 10, color: "#0ea5e9" }))} unit="h" />
            </Card>
          </div>
          {d.overdue > 0 && <button className="btn-ghost" onClick={() => nav(`/w/${wid}/my`)}>See my tasks →</button>}
        </div>
      )}
    </div>
  );
}
