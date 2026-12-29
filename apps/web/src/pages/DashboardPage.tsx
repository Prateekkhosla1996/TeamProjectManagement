import { useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { formatDuration, type ViewConfig } from "@team-pm/shared";
import { api } from "../api";
import { useAuth } from "../auth";
import { headline } from "../dashboard";
import BriefPoints from "../components/BriefPoints";
import SummaryDialog from "../components/SummaryDialog";
import DecisionList from "../components/DecisionList";
import ProjectHealthList from "../components/ProjectHealthList";
import StoppedList from "../components/StoppedList";
import TeamLoad from "../components/TeamLoad";
import { Avatar, Icon, LoadError, PageHeader, SkeletonRows, StatusBar, colorVar, formatDate, useRole } from "../components/shared";
import type { MyTasksLink } from "./MyTasksPage";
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
  const { user } = useAuth();
  // What is being looked at ("space:<id>" or "list:<id>") is in the address, so going back returns to it.
  const [params, setParams] = useSearchParams();
  const scope = params.get("scope") ?? "";
  const setScope = (v: string) => setParams(v ? { scope: v } : {});
  const [kind, id] = scope.split(":");
  const tree = useQuery({ queryKey: ["tree", wid], queryFn: () => api.tree(wid) });
  const q = useQuery({
    queryKey: ["dashboard", wid, scope],
    queryFn: () => api.dashboard(wid, kind === "list" ? { listId: id } : kind === "space" ? { spaceId: id } : undefined),
  });
  const d = q.data;
  // Written once a day for the whole workspace. If it is off, missing or fails to load, the page simply goes without it.
  const brief = useQuery({ queryKey: ["brief", wid], queryFn: () => api.brief(wid), staleTime: 10 * 60_000, retry: false });
  const [summarizing, setSummarizing] = useState(false);
  const delta = d ? d.completedLast7 - d.completedPrev7 : 0;
  const weekHours = (sec: number) => `${Math.round(sec / 360) / 10}h`;
  const scopeName = kind === "space" ? tree.data?.spaces.find((x) => x.id === id)?.name ?? "this space" : kind === "list" ? tree.data?.spaces.flatMap((x) => x.lists).find((l) => l.id === id)?.name ?? "this list" : "the whole workspace";
  // The tasks behind a number open in My Tasks. Other people's tasks are listed there for admins and owners only.
  const isAdmin = role === "owner" || role === "admin";
  const open = (who: string, due: ViewConfig["due"] = "") => {
    const state: MyTasksLink = { due, today: d?.today, ...(kind === "space" && { spaceId: id }), ...(kind === "list" && { listId: id }) };
    nav(`/w/${wid}/my?view=list${who && who !== user?.id ? `&who=${who}` : ""}`, { state });
  };
  const openAll = (n: number, due: ViewConfig["due"] = "", who = "all") => (isAdmin && n > 0 ? () => open(who, due) : undefined);
  const members = useQuery({ queryKey: ["members", wid], queryFn: () => api.members(wid) });
  const people = members.data?.members ?? [];
  const names = useMemo(() => new Map((members.data?.members ?? []).map((m) => [m.userId, m.name])), [members.data]);
  const departmentOf = new Map(people.map((m) => [m.userId, m.departmentId]));
  const busy = new Set(d?.load.map((r) => r.userId));
  const free = people.filter((m) => m.role !== "guest" && !busy.has(m.userId)).sort((a, b) => a.name.localeCompare(b.name));
  const maxWeek = Math.max(1, ...(d?.completedByWeek.map((w) => w.count) ?? [1]));

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title="Dashboard" icon="bar_chart" badge={d ? `${d.openTasks} open` : undefined}>
        <select className="pill max-w-60 cursor-pointer !text-on-surface outline-none" value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Dashboard scope">
          <option value="">Whole workspace</option>
          {tree.data?.spaces.map((s) => (
            <optgroup key={s.id} label={s.name}>
              <option value={`space:${s.id}`}>All of {s.name}</option>
              {s.lists.map((l) => <option key={l.id} value={`list:${l.id}`}>{l.name}</option>)}
            </optgroup>
          ))}
        </select>
        {d && brief.data && brief.data.state !== "off" && <button type="button" className="btn-primary" onClick={() => setSummarizing(true)}><Icon name="sparkle" size={18} />Summarize</button>}
      </PageHeader>
      {summarizing && d && <SummaryDialog wid={wid} today={d.today} scopeName={scopeName} scope={kind === "list" ? { listId: id } : kind === "space" ? { spaceId: id } : {}} onOpen={(t) => nav(`/w/${wid}/l/${t.listId}?task=${t.id}`)} onClose={() => setSummarizing(false)} />}
      <div className="p-3 sm:p-6">
      {q.isPending && <div className="space-y-4"><span className="skeleton block h-24 !rounded-panel" /><div className="grid grid-cols-2 gap-3 lg:grid-cols-5">{[0, 1, 2, 3, 4].map((i) => <span key={i} className="skeleton h-28 !rounded-panel" />)}</div><SkeletonRows /></div>}
      {q.error && !d && <LoadError error={q.error} onRetry={() => q.refetch()} />}
      {d && (
        <div className="space-y-4">
          <section aria-label="Summary" className="card wash p-5 sm:p-6">
            <h2 className="max-w-3xl text-[22px] leading-8 font-semibold tracking-tight text-balance text-on-surface">{headline(d)}</h2>
            <p className="mt-1 text-sm text-on-surface-variant">{d.openTasks} open task{d.openTasks === 1 ? "" : "s"} in {scopeName}, counting subtasks. {d.dueThisWeek} due in the next 7 days.{d.stopped.delayed > 0 && ` ${d.stopped.delayed} delayed.`}{d.stopped.onHold > 0 && ` ${d.stopped.onHold} on hold.`}</p>
            {!scope && brief.data?.state === "ready" && <BriefPoints brief={brief.data.brief} today={d.today} onOpen={(t) => nav(`/w/${wid}/l/${t.listId}?task=${t.id}`)} />}
          </section>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5 max-lg:[&>:last-child]:col-span-2">
            <Stat icon="warning" label="Overdue" value={d.overdue} tone={d.overdue ? "bg-error-container text-on-error-container" : "bg-surface-container text-on-surface-variant"} note={d.overdue ? "Past their due date" : "Nothing is late"} onClick={openAll(d.overdue, "overdue")} />
            <Stat icon="schedule" label="Late to start" value={d.lateStart} tone={d.lateStart ? "bg-warning-container text-on-warning-container" : "bg-surface-container text-on-surface-variant"} note={d.lateStart ? "Start date passed, not begun" : "Everything started on time"} onClick={openAll(d.lateStart, "late_start")} />
            <Stat icon="event" label="Due in 7 days" value={d.dueThisWeek} tone="bg-secondary-container text-on-secondary-container" note="Coming up next" onClick={openAll(d.dueThisWeek, "week")} />
            <Stat icon="person_add" label="No owner" value={d.unassigned} tone={d.unassigned ? "bg-primary-container text-on-primary-container" : "bg-surface-container text-on-surface-variant"} note={d.unassigned ? "Nobody is assigned" : "Every task has an owner"} onClick={openAll(d.unassigned, "", "unassigned")} />
            <Stat icon="done_all" label="Finished" value={d.completedLast7} tone="bg-success-container text-on-success-container" note={`Last 7 days, ${delta ? `${Math.abs(delta)} ${delta > 0 ? "more" : "fewer"} than before` : "same as before"}`} />
          </div>
          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div className="grid grid-cols-1 gap-4">
          <Card icon="flag" title="Needs a decision">
            <DecisionList key={scope} data={d.decisions} today={d.today} members={people} names={names} onOpen={(t) => nav(`/w/${wid}/l/${t.listId}?task=${t.id}`)} />
          </Card>
          {d.stopped.projects.length + d.stopped.tasks.length > 0 && (
            <Card icon="pause_circle" title="Delayed, on hold and closed" note="Work on hold is not counted as late. Closed work is shown for 30 days and never counts as completed.">
              <StoppedList key={scope} data={d.stopped} onProject={(p) => (p.kind === "space" ? setScope(`space:${p.id}`) : nav(`/w/${wid}/l/${p.id}`))} onTask={(t) => nav(`/w/${wid}/l/${t.listId}?task=${t.id}`)} />
            </Card>
          )}
          <Card icon="group" title="Team load" note={`Tasks by when they are due. A task shared by several people counts for each of them.${isAdmin ? " Click a number to see the tasks." : ""}`}>
            <TeamLoad rows={d.load} free={free} departments={members.data?.departments ?? []} departmentOf={departmentOf} canOpen={(userId) => isAdmin || userId === user?.id} onOpen={open} />
          </Card>
          </div>
          <div className="grid grid-cols-1 gap-4">
          {kind !== "list" && (
            <Card icon="trending_up" title={kind === "space" ? "Health of each list" : "Project health"}
              note="Off track: 15% or more of the open tasks are overdue (at least 2). At risk: anything is overdue, or a quarter are late to start (at least 2).">
              <ProjectHealthList rows={d.health} onOpen={(p) => setScope(`${kind === "space" ? "list" : "space"}:${p.id}`)} />
            </Card>
          )}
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
            <Card icon="bar_chart" title="Completed per week (last 8 weeks)">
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
          {/* Hours only say something once people log them. */}
          {d.timeLast30Sec >= 3600 && (
            <Card icon="timer" title="Time logged">
              <p className="mb-4 flex gap-8 text-xs text-on-surface-variant"><span><strong className="block text-title-md text-on-surface tabular-nums">{weekHours(d.timeThisWeekSec)}</strong>this week</span><span><strong className="block text-title-md text-on-surface tabular-nums">{formatDuration(d.timeLast30Sec)}</strong>last 30 days</span></p>
              <HBars people empty="No time logged yet. Start a timer from any task." rows={d.timeByUser.map((t) => ({ label: t.name, value: Math.round(t.seconds / 360) / 10, color: "var(--color-tertiary)" }))} unit="h" />
            </Card>
          )}
        </div>
      )}
      </div>
    </div>
  );
}
