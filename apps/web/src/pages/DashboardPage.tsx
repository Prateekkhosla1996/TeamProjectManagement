import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { formatDuration } from "@team-pm/shared";
import { api } from "../api";
import { Icon, PageHeader } from "../components/shared";
import type { IconName } from "../icons";

function Stat({ label, value, tone = "", note, onClick, icon }: { label: string; value: number | string; tone?: string; note?: React.ReactNode; onClick?: () => void; icon: IconName }) {
  const body = (<><div className="flex items-center gap-2 text-xs font-medium text-on-surface-variant"><span className="icon-tile h-6 w-6 rounded-md"><Icon name={icon} size={14} /></span>{label}</div><div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1"><span className={`text-headline-lg tabular-nums ${tone || "text-on-surface"}`}>{value}</span>{note}</div></>);
  return onClick
    ? <button onClick={onClick} className="card p-4 text-left transition-shadow hover:shadow-lift">{body}</button>
    : <div className="card p-4 ">{body}</div>;
}

const Card = ({ title, children, note, icon }: { title: string; children: React.ReactNode; note?: string; icon: IconName }) => (
  <section className="card p-4 sm:p-5">
    <h2 className="mb-4 flex items-center gap-2 text-title-md text-on-surface"><Icon name={icon} size={18} className="text-slate-400" />{title}</h2>
    {children}
    {note && <p className="mt-2 text-xs text-slate-500">{note}</p>}
  </section>
);

function HBars({ rows, unit = "" }: { rows: { label: string; value: number; color?: string; extra?: string }[]; unit?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <p className="text-sm text-slate-400">Nothing to show yet.</p>;
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[8rem_1fr_auto] items-center gap-2 text-sm">
          <span className="truncate" title={r.label}>{r.label}</span>
          <span className="h-2.5 overflow-hidden rounded-full bg-surface-container" aria-hidden="true"><span className="block h-full rounded-full" style={{ width: `${(r.value / max) * 100}%`, background: r.color ?? "var(--color-secondary)" }} /></span>
          <span className="whitespace-nowrap text-right font-mono text-[11px] font-medium tabular-nums text-on-surface-variant">{r.value}{unit}{r.extra ? ` · ${r.extra}` : ""}</span>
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
  const pill = (text: string, tone: string) => <span className={`rounded-full px-2 py-0.5 text-label-sm tabular-nums ${tone}`}>{text}</span>;
  const delta = d ? d.completedLast7 - d.completedPrev7 : 0;
  const weekHours = (sec: number) => `${Math.round(sec / 360) / 10}h`;
  const hoursOf = new Map((d?.timeThisWeekByUser ?? []).map((t) => [t.userId, t.seconds]));
  const today = new Date().toISOString().slice(0, 10);
  const whenDue = (due: string) => {
    const days = Math.round((Date.parse(due) - Date.parse(today)) / 864e5);
    return days < 0 ? `${-days} day${days === -1 ? "" : "s"} late` : days === 0 ? "Today" : days === 1 ? "Tomorrow" : `In ${days} days`;
  };
  const maxWeek = Math.max(1, ...(d?.completedByWeek.map((w) => w.count) ?? [1]));

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title="Dashboard" icon="bar_chart" badge="Team workload">
        <select className="pill max-w-60 cursor-pointer !text-on-surface outline-none" value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Dashboard scope">
          <option value="">Whole workspace</option>
          {tree.data?.spaces.map((s) => (
            <optgroup key={s.id} label={s.name}>
              <option value={`space:${s.id}`}>All of {s.name}</option>
              {s.lists.map((l) => <option key={l.id} value={`list:${l.id}`}>{l.name}</option>)}
            </optgroup>
          ))}
        </select>
      </PageHeader>
      <div className="p-3 sm:p-5">
      {q.isLoading && <p className="text-slate-500">Loading…</p>}
      {q.error && <p role="alert" className="text-red-600">{(q.error as Error).message}</p>}
      {d && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
            <Stat icon="format_list_bulleted" label="Open tasks" value={d.openTasks} />
            <Stat icon="warning" label="Overdue" value={d.overdue} tone={d.overdue ? "text-error" : ""} note={d.overdue ? pill("Needs triage", "bg-error-container text-on-error-container") : undefined} />
            <Stat icon="event" label="Due in next 7 days" value={d.dueThisWeek} />
            <Stat icon="person_add" label="Unassigned" value={d.unassigned} tone={d.unassigned ? "text-warning" : ""} />
            <Stat icon="done_all" label="Completed (7 days)" value={d.completedLast7} tone="text-success"
              note={pill(`${delta > 0 ? "+" : ""}${delta} vs previous 7 days`, delta >= 0 ? "bg-success-container text-on-success-container" : "bg-surface-container text-on-surface-variant")} />
            <Stat icon="timer" label="Hours tracked this week" value={weekHours(d.timeThisWeekSec)} note={<span className="text-label-sm text-on-surface-variant">since Monday</span>} />
          </div>
          <Card icon="schedule" title="Overdue and due soon">
            {d.dueSoon.length === 0 ? <p className="text-sm text-slate-500">Nothing is overdue or due in the next two days.</p> : (
              <ul className="-mx-4 divide-y divide-outline-variant border-y border-outline-variant">
                {d.dueSoon.map((t) => {
                  const late = t.dueDate < today;
                  return (
                    <li key={t.id}>
                      <button className="flex w-full items-center gap-3 px-4 py-2 text-left text-sm hover:bg-surface-container-low pointer-coarse:min-h-11" onClick={() => nav(`/w/${wid}/l/${t.listId}?task=${t.id}`)}>
                        <span className="min-w-0 flex-1"><span className="block truncate text-on-surface">{t.title}</span><span className="block truncate text-xs text-on-surface-variant">{t.spaceName} / {t.listName}</span></span>
                        {pill(whenDue(t.dueDate), late ? "bg-error-container text-on-error-container" : "bg-warning-container text-on-warning-container")}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <button className="mt-2 text-xs font-medium text-secondary hover:underline pointer-coarse:min-h-11" onClick={() => nav(`/w/${wid}/my`)}>View my tasks</button>
          </Card>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card icon="pie_chart" title="Tasks by status">
              <HBars rows={d.byStatus.map((s) => ({ label: s.name, value: s.count, color: s.color }))} />
            </Card>
            <Card icon="group" title="Workload by person" note="Open tasks per assignee, then hours tracked this week. A task with several assignees counts for each.">
              <HBars rows={d.byAssignee.map((a) => ({ label: a.name, value: a.open, extra: a.userId && hoursOf.get(a.userId) ? weekHours(hoursOf.get(a.userId)!) : undefined }))} />
            </Card>
            <Card icon="trending_up" title="Completed per week (last 8 weeks)">
              <div className="flex h-36 items-end gap-2" role="img" aria-label={`Tasks completed per week: ${d.completedByWeek.map((w) => `${w.weekStart}: ${w.count}`).join(", ")}`}>
                {d.completedByWeek.map((w) => (
                  <div key={w.weekStart} className="flex flex-1 flex-col items-center justify-end gap-1">
                    <span className="text-xs tabular-nums text-slate-600">{w.count}</span>
                    <div className="w-full rounded-t-md bg-primary" style={{ height: `${(w.count / maxWeek) * 100}px`, minHeight: w.count ? 4 : 1, opacity: w.count ? 1 : 0.3 }} />
                    <span className="text-[10px] text-slate-500">{w.weekStart.slice(5)}</span>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-xs text-slate-500">Week starting (Monday).</p>
            </Card>
            <Card icon="history" title={`Time logged (30 days): ${formatDuration(d.timeLast30Sec)}`}>
              <HBars rows={d.timeByUser.map((t) => ({ label: t.name, value: Math.round(t.seconds / 360) / 10, color: "var(--color-tertiary)" }))} unit="h" />
            </Card>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
