import { useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { UsageData, UsageKind } from "@team-pm/shared";
import { api } from "../api";
import { Card, Stat } from "../components/DashboardCards";
import { Avatar, EmptyState, Icon, LoadError, PageHeader, formatDate, timeAgo, useRole } from "../components/shared";
import type { IconName } from "../icons";

const KINDS: Record<UsageKind, { label: string; icon: IconName }> = {
  created: { label: "Created tasks", icon: "add" }, finished: { label: "Finished tasks", icon: "done_all" }, updated: { label: "Updated tasks", icon: "edit" },
  commented: { label: "Commented", icon: "mail" }, files: { label: "Files", icon: "attach_file" }, deleted: { label: "Deleted tasks", icon: "delete" },
  projects: { label: "Spaces and lists", icon: "workspaces" }, settings: { label: "Settings and people", icon: "settings" },
};
const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;
const plain = "bg-surface-container text-on-surface-variant";

function DailyChart({ d }: { d: UsageData }) {
  const max = Math.max(1, d.team);
  const known = d.trackedSince;
  const partly = d.days.some((x) => x.opened === null);
  return (
    <>
      <div className="flex h-40 items-end gap-0.5 sm:gap-1" role="img" aria-label={`People active per day: ${d.days.map((x) => `${formatDate(x.date)} ${x.active}`).join(", ")}`}>
        {d.days.map((x, i) => {
          const weekend = [0, 6].includes(new Date(`${x.date}T00:00:00`).getDay());
          const title = `${new Date(`${x.date}T00:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}: ${people(x.active)} active${x.opened === null ? " (made a change)" : `, ${x.opened} opened the app, ${x.signedIn} signed in`}`;
          return (
            <div key={x.date} title={title} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
              <span className="text-[10px] font-medium tabular-nums text-on-surface sm:text-[11px]">{x.active || ""}</span>
              <span className={`w-full max-w-6 rounded-t-sm ${x.opened === null ? "bg-primary/45" : "bg-primary"}`} style={{ height: `${(x.active / max) * 108}px`, minHeight: x.active ? 4 : 1, opacity: x.active ? 1 : 0.3 }} />
              <span className={`h-4 whitespace-nowrap text-[10px] ${weekend ? "text-on-surface-variant/60" : "text-on-surface-variant"}`}>{(d.days.length - 1 - i) % 7 === 0 ? formatDate(x.date) : ""}</span>
            </div>
          );
        })}
      </div>
      {partly && (
        <p className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-on-surface-variant">
          <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-primary/45" aria-hidden="true" />Made a change (all we know before {known ? formatDate(known) : "opens were recorded"})</span>
          <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-primary" aria-hidden="true" />Opened the app or made a change</span>
        </p>
      )}
    </>
  );
}

/** Owner only: how many people use the app, how often, and what they do in it. */
export default function UsagePage() {
  const { wid = "" } = useParams();
  const nav = useNavigate();
  const isOwner = useRole() === "owner";
  const q = useQuery({ queryKey: ["usage", wid], queryFn: () => api.usage(wid), enabled: isOwner, staleTime: 5 * 60_000 });
  const d = q.data;
  if (!isOwner) return <EmptyState icon="lock" title="Only the owner can see this page" />;
  const change = d ? d.active7 - d.activePrev7 : 0;
  // Opening the app was not recorded from the start. Two weeks are only compared once both were fully recorded; anything else would look like growth.
  const since = (n: number) => !!d?.trackedSince && (Date.parse(d.today) - Date.parse(d.trackedSince)) / 864e5 >= n;
  const comparable = since(13), settled = since(14);
  const maxPeople = Math.max(1, ...(d?.doing.map((x) => x.people) ?? []));
  const quiet = d?.people.filter((p) => !p.lastActive).length ?? 0;

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title="Usage" icon="trending_up" badge="Only you can see this">
        <button type="button" className="btn-ghost" onClick={() => q.refetch()} disabled={q.isFetching}><Icon name="repeat" size={16} />{q.isFetching ? "Refreshing…" : "Refresh"}</button>
      </PageHeader>
      <div className="p-3 sm:p-6">
        {q.isPending && <div className="space-y-4"><span className="skeleton block h-24 !rounded-panel" /><div className="grid grid-cols-2 gap-3 lg:grid-cols-5">{[0, 1, 2, 3, 4].map((i) => <span key={i} className="skeleton h-28 !rounded-panel" />)}</div><span className="skeleton block h-56 !rounded-panel" /></div>}
        {q.error && !d && <LoadError error={q.error} onRetry={() => q.refetch()} />}
        {d && (
          <div className="space-y-4">
            <section aria-label="Summary" className="card wash p-5 sm:p-6">
              <h2 className="max-w-3xl text-[22px] leading-8 font-semibold tracking-tight text-balance text-on-surface">
                {d.activeToday === 0 ? "Nobody has used Team PM yet today." : `${d.activeToday} of ${people(d.team)} used Team PM today.`}
              </h2>
              <p className="mt-1 text-sm text-on-surface-variant">
                On a typical workday it is {d.typicalWorkday}{settled ? "" : ", which is on the low side until opens have been recorded for two weeks"}. {d.active7} used it in the last 7 days{!comparable ? "" : change ? `, ${Math.abs(change)} ${change > 0 ? "more" : "fewer"} than the week before` : ", the same as the week before"}.
              </p>
            </section>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-5 max-lg:[&>:last-child]:col-span-2">
              <Stat icon="group" label="Active today" value={d.activeToday} tone="bg-primary-container text-on-primary-container" note={`Out of ${people(d.team)}`} />
              <Stat icon="calendar_today" label="Active in 7 days" value={d.active7} tone="bg-secondary-container text-on-secondary-container" note={comparable ? `${d.activePrev7} the week before` : `Out of ${people(d.team)}`} />
              <Stat icon="event" label="Active in 30 days" value={d.active30} tone="bg-tertiary-container text-on-tertiary-container" note={`${Math.round((d.active30 / Math.max(1, d.team)) * 100)}% of the team`} />
              <Stat icon="trending_up" label="Typical workday" value={d.typicalWorkday} tone="bg-success-container text-on-success-container" note={settled ? "Average of the last 10" : "Low until 2 weeks of data"} />
              <Stat icon="key" label="Signed in today" value={d.trackedSince ? d.signedInToday : "–"} tone={plain} note="Typed their password" />
            </div>
            <Card icon="bar_chart" title="People active each day (last 30 days)" note="Active means opening the app or changing something. People stay signed in for up to 14 days, so few need to sign in on any one day.">
              <DailyChart d={d} />
            </Card>
            <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              <div className="grid grid-cols-1 gap-4">
                <Card icon="group" title="People" note={`Days active and last active cover the last 30 days.${quiet ? ` ${people(quiet)} ${quiet === 1 ? "has" : "have"} not been active in that time.` : ""} People added by name only are left out, as they cannot sign in.`}>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead><tr className="text-left text-label-sm text-on-surface-variant">
                        <th className="pb-2 font-medium">Person</th><th className="pb-2 pl-3 font-medium">Last active</th><th className="pb-2 pl-3 text-right font-medium">Days active</th><th className="pb-2 pl-3 text-right font-medium">Changes, 7 days</th>
                      </tr></thead>
                      <tbody>
                        {d.people.map((p) => (
                          <tr key={p.userId} className="border-t border-outline-variant/70">
                            <td className="max-w-48 py-2"><span className="flex min-w-0 items-center gap-2"><Avatar name={p.name} /><span className="truncate text-on-surface" title={p.name}>{p.name}</span>{p.role === "guest" && <span className="text-xs text-on-surface-variant">Guest</span>}</span></td>
                            <td className={`py-2 pl-3 whitespace-nowrap ${p.lastActive ? "text-on-surface" : "text-on-surface-variant"}`} title={p.lastActive ? new Date(p.lastActive).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : undefined}>{p.lastActive ? timeAgo(p.lastActive) : "Not in 30 days"}</td>
                            <td className="py-2 pl-3 text-right tabular-nums">{p.daysActive}</td>
                            <td className="py-2 pl-3 text-right tabular-nums">{p.changes7}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>
                <Card icon="pie_chart" title="What people do (last 7 days)" note="Changes made by automations and repeating tasks are not counted. Editing docs and tracking time are not recorded as changes.">
                  {d.doing.length === 0 ? <p className="text-sm text-on-surface-variant">Nobody changed anything in the last 7 days.</p> : (
                    <ul className="space-y-2.5">
                      {d.doing.map((x) => (
                        <li key={x.kind} className="grid grid-cols-[minmax(0,10rem)_1fr_8.5rem] items-center gap-3 text-sm">
                          <span className="flex min-w-0 items-center gap-2 text-on-surface"><Icon name={KINDS[x.kind].icon} size={16} className="shrink-0 text-on-surface-variant" /><span className="truncate" title={KINDS[x.kind].label}>{KINDS[x.kind].label}</span></span>
                          <span className="h-2.5 overflow-hidden rounded-full bg-surface-container" aria-hidden="true"><span className="block h-full rounded-full bg-secondary" style={{ width: `${(x.people / maxPeople) * 100}%` }} /></span>
                          <span className="text-right text-xs whitespace-nowrap tabular-nums text-on-surface-variant"><strong className="font-semibold text-on-surface">{people(x.people)}</strong> · {x.count.toLocaleString()} {x.count === 1 ? "time" : "times"}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              </div>
              <Card icon="history" title="Recent activity">
                {d.recent.length === 0 ? <p className="text-sm text-on-surface-variant">Nothing has changed in the last 30 days.</p> : (
                  <ul className="space-y-3">
                    {d.recent.map((e, i) => (
                      <li key={i} className="flex items-start gap-2.5 text-sm">
                        <Avatar name={e.name} />
                        <span className="min-w-0 flex-1">
                          <span className="line-clamp-2 break-words text-on-surface-variant"><strong className="font-semibold text-on-surface">{e.name}</strong> {e.text}{" "}
                            {e.target && (e.taskId ? <button type="button" className="inline text-left font-medium text-on-surface underline-offset-2 hover:underline" onClick={() => nav(`/w/${wid}/l/${e.listId}?task=${e.taskId}`)}>{e.target}</button> : <span className="text-on-surface">{e.target}</span>)}
                          </span>
                          <span className="block text-xs text-on-surface-variant" title={new Date(e.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}>{timeAgo(e.at)}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
