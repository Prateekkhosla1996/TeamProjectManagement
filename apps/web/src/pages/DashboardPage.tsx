import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { formatDuration } from "@team-pm/shared";
import { api } from "../api";
import { Avatar, Icon, LoadError, PageHeader, SkeletonRows, SpaceTile, StatusBar, colorVar, dueLabel, formatDate, spaceOfList, useRole } from "../components/shared";
import type { IconName } from "../icons";

function Stat({ label, value, tone, note, onClick, icon }: { label: string; value: number | string; tone: string; note?: React.ReactNode; onClick?: () => void; icon: IconName }) {
  const body = (
    <>
      <span className="flex items-center gap-2.5">
        <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${tone}`}><Icon name={icon} size={19} /></span>
        <span className="text-[26px] leading-8 font-semibold tracking-tight text-on-surface tabular-nums">{value}</span>
        {onClick && <Icon name="arrow_forward" size={16} className="ml-auto text-on-surface-variant opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100 pointer-coarse:opacity-100" />}
      </span>
      <span className="mt-2 block text-sm font-medium text-on-surface">{label}</span>
      {note && <span className="mt-0.5 block text-xs text-on-surface-variant">{note}</span>}
    </>
  );
  return onClick
    ? <button onClick={onClick} className="group card flex flex-col items-stretch justify-start p-4 text-left transition-[box-shadow,border-color] duration-150 hover:border-outline hover:shadow-lift">{body}</button>
    : <div className="card p-4">{body}</div>;
}

const Card = ({ title, children, note, icon }: { title: string; children: React.ReactNode; note?: string; icon: IconName }) => (
  <section className="card p-4 sm:p-5">
    <h2 className="mb-4 flex items-center gap-2 text-title-md text-on-surface"><Icon name={icon} size={18} className="text-primary" />{title}</h2>
    {children}
    {note && <p className="mt-3 text-xs text-on-surface-variant">{note}</p>}
  </section>
);

function HBars({ rows, unit = "", people = false, empty = "Nothing to show yet." }: { rows: { label: string; value: number; color?: string; extra?: string }[]; unit?: string; people?: boolean; empty?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <p className="text-sm text-on-surface-variant">{empty}</p>;
  return (
    <ul className="space-y-2.5">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[9rem_1fr_auto] items-center gap-3 text-sm" title={`${r.label}: ${r.value}${unit}${r.extra ? `, ${r.extra} this week` : ""}`}>
          <span className="flex min-w-0 items-center gap-2">{people && <Avatar name={r.label} />}<span className="truncate">{r.label}</span></span>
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
  const role = useRole();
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
  // The first line answers "is anything wrong?" before any number has to be read.
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  const headline = !d ? "" : d.overdue
    ? `${n(d.overdue, "task is", "tasks are")} overdue${d.dueThisWeek ? `, and ${n(d.dueThisWeek, "is", "are")} due in the next 7 days` : ""}.`
    : d.dueThisWeek ? `Nothing is overdue. ${n(d.dueThisWeek, "task is", "tasks are")} due in the next 7 days.`
    : d.openTasks ? "You're on track. Nothing is overdue or due in the next 7 days." : "All clear. There are no open tasks here.";
  const scopeName = kind === "space" ? tree.data?.spaces.find((x) => x.id === id)?.name ?? "this space" : kind === "list" ? tree.data?.spaces.flatMap((x) => x.lists).find((l) => l.id === id)?.name ?? "this list" : "the whole workspace";
  // The task lists behind these numbers cover the whole workspace and are open to admins only.
  const canOpen = (role === "owner" || role === "admin") && !scope;
  const openAll = canOpen ? () => nav(`/w/${wid}/my?who=all`) : undefined;
  const openUnassigned = canOpen ? () => nav(`/w/${wid}/my?who=unassigned`) : undefined;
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
      <div className="p-3 sm:p-6">
      {q.isPending && <div className="space-y-4"><span className="skeleton block h-24 !rounded-panel" /><div className="grid grid-cols-2 gap-3 lg:grid-cols-5">{[0, 1, 2, 3, 4].map((i) => <span key={i} className="skeleton h-28 !rounded-panel" />)}</div><SkeletonRows /></div>}
      {q.error && !d && <LoadError error={q.error} onRetry={() => q.refetch()} />}
      {d && (
        <div className="space-y-4">
          <section aria-label="Summary" className="card wash p-5 sm:p-6">
            <h2 className="max-w-3xl text-[22px] leading-8 font-semibold tracking-tight text-balance text-on-surface">{headline}</h2>
            <p className="mt-1 text-sm text-on-surface-variant">{d.openTasks} open task{d.openTasks === 1 ? "" : "s"} in {scopeName}. {d.completedLast7} finished in the last 7 days{delta ? `, ${Math.abs(delta)} ${delta > 0 ? "more" : "fewer"} than the week before` : ""}.</p>
          </section>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5 max-lg:[&>:last-child]:col-span-2">
            <Stat icon="format_list_bulleted" label="Open tasks" value={d.openTasks} tone="bg-secondary-container text-on-secondary-container" note="Not counting subtasks" onClick={openAll} />
            <Stat icon="warning" label="Overdue" value={d.overdue} tone={d.overdue ? "bg-error-container text-on-error-container" : "bg-surface-container text-on-surface-variant"} note={d.overdue ? "Past their due date" : "Nothing is late"} onClick={d.overdue ? openAll : undefined} />
            <Stat icon="event" label="Due in 7 days" value={d.dueThisWeek} tone="bg-warning-container text-on-warning-container" note="Coming up next" />
            <Stat icon="person_add" label="Unassigned" value={d.unassigned} tone={d.unassigned ? "bg-primary-container text-on-primary-container" : "bg-surface-container text-on-surface-variant"} note={d.unassigned ? "Need an owner" : "Every task has an owner"} onClick={d.unassigned ? openUnassigned : undefined} />
            <Stat icon="done_all" label="Completed" value={d.completedLast7} tone="bg-success-container text-on-success-container" note={`${delta > 0 ? "+" : ""}${delta} vs previous 7 days`} />
          </div>
          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <Card icon="schedule" title="Needs attention">
            {d.dueSoon.length === 0 ? <p className="text-sm text-on-surface-variant">Nothing is overdue or due in the next two days.</p> : (
              <ul className="-mx-2 space-y-0.5">
                {d.dueSoon.map((t) => {
                  const space = spaceOfList(tree.data?.spaces, t.listId);
                  return (
                    <li key={t.id}>
                      <button className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-sm transition-colors duration-100 hover:bg-surface-container-low pointer-coarse:min-h-11" onClick={() => nav(`/w/${wid}/l/${t.listId}?task=${t.id}`)}>
                        {space && <SpaceTile space={space} className="h-8 w-8 rounded-lg text-sm" />}
                        <span className="min-w-0 flex-1"><span className="block truncate font-medium text-on-surface">{t.title}</span><span className="block truncate text-xs text-on-surface-variant">{t.spaceName} / {t.listName}</span></span>
                        {pill(dueLabel(t.dueDate, today), t.dueDate < today ? "bg-error-container text-on-error-container" : "bg-warning-container text-on-warning-container")}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <button className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-secondary hover:underline pointer-coarse:min-h-11" onClick={() => nav(`/w/${wid}/my`)}>View my tasks<Icon name="arrow_forward" size={13} /></button>
          </Card>
          <div className="grid grid-cols-1 gap-4">
            <Card icon="pie_chart" title="Tasks by status">
              <StatusBar parts={d.byStatus} className="mb-4 h-3" />
              <ul className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
                {d.byStatus.map((s) => (
                  <li key={s.name} className="flex items-center gap-2" style={colorVar(s.color)}>
                    <span className="fill h-2.5 w-2.5 shrink-0 rounded-full" aria-hidden="true" /><span className="min-w-0 truncate text-on-surface-variant" title={s.name}>{s.name}</span><span className="ml-auto font-semibold text-on-surface tabular-nums">{s.count}</span>
                  </li>
                ))}
              </ul>
            </Card>
            <Card icon="trending_up" title="Completed per week (last 8 weeks)">
              <div className="flex h-36 items-end gap-2" role="img" aria-label={`Tasks completed per week: ${d.completedByWeek.map((w) => `${w.weekStart}: ${w.count}`).join(", ")}`}>
                {d.completedByWeek.map((w) => (
                  <div key={w.weekStart} title={`Week of ${formatDate(w.weekStart)}: ${w.count} completed`} className="flex flex-1 flex-col items-center justify-end gap-1">
                    <span className="text-xs font-medium tabular-nums text-on-surface">{w.count}</span>
                    <div className="w-full max-w-8 rounded-t-sm bg-primary" style={{ height: `${(w.count / maxWeek) * 100}px`, minHeight: w.count ? 4 : 1, opacity: w.count ? 1 : 0.3 }} />
                    <span className="whitespace-nowrap text-[10px] text-on-surface-variant">{formatDate(w.weekStart)}</span>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-xs text-on-surface-variant">Week starting (Monday).</p>
            </Card>
          </div>
          </div>
          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <Card icon="group" title="Workload by person" note="Open tasks per assignee, then hours tracked this week. A task with several assignees counts for each.">
              <HBars people rows={d.byAssignee.map((a) => ({ label: a.name, value: a.open, extra: a.userId && hoursOf.get(a.userId) ? weekHours(hoursOf.get(a.userId)!) : undefined }))} />
            </Card>
            <Card icon="timer" title="Time logged">
              <p className="mb-4 flex gap-8 text-xs text-on-surface-variant"><span><strong className="block text-title-md text-on-surface tabular-nums">{weekHours(d.timeThisWeekSec)}</strong>this week</span><span><strong className="block text-title-md text-on-surface tabular-nums">{formatDuration(d.timeLast30Sec)}</strong>last 30 days</span></p>
              <HBars people empty="No time logged yet. Start a timer from any task." rows={d.timeByUser.map((t) => ({ label: t.name, value: Math.round(t.seconds / 360) / 10, color: "var(--color-tertiary)" }))} unit="h" />
            </Card>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
