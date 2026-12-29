import { useCallback, useMemo, useState } from "react";
import { useLocation, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../auth";
import type { MyTasksResponse, Task, ViewConfig } from "@team-pm/shared";
import { api } from "../api";
import { Avatar, AvatarStack, DueDate, Icon, LoadError, PriorityChip, SkeletonRows, SpaceTile, formatDate, isOverdue, spaceOfList, useRole, PageHeader, EmptyState } from "../components/shared";
import TaskPanel from "../components/TaskPanel";
import Board from "../components/Board";
import TableView from "../components/TableView";
import CalendarView from "../components/CalendarView";
import TimelineView from "../components/TimelineView";
import FilterBar from "../components/FilterBar";
import PeoplePicker from "../components/PeoplePicker";
import { ReasonLine, statusChange, type Answer } from "../components/ReasonDialog";
import TeamView from "../components/TeamView";
import ViewTabs, { VIEWS, type ViewName, type ViewTab } from "../components/ViewTabs";
import { EMPTY_FILTER, applyFilters, isFiltering } from "../components/filters";
import { useTags } from "../hooks";
import { localDay, mergeStatuses, withChange } from "../myTasks";

type MyView = ViewName | "team";
const TEAM_TAB: ViewTab<MyView> = { id: "team", label: "Team", icon: "group" };
const isView = (v: string | null): v is MyView => v === "team" || VIEWS.some((x) => x.id === v);
const VIEW_KEY = "teampm.mytasks.view";
const savedView = () => { try { return localStorage.getItem(VIEW_KEY); } catch { return null; } };

function bucket(t: Task): string {
  if (t.standing) return "On hold"; // closed ones are not listed here
  if (!t.dueDate) return "No due date";
  const today = localDay();
  const weekOut = localDay(7);
  if (t.dueDate < today) return "Overdue";
  if (t.dueDate === today) return "Today";
  return t.dueDate <= weekOut ? "Next 7 days" : "Later";
}
const ORDER = ["Overdue", "Today", "Next 7 days", "Later", "No due date", "On hold"];
const UNASSIGNED = "Unassigned";
/** What the dashboard hands over, so that a number there opens exactly the tasks behind it. */
export interface MyTasksLink {
  due?: ViewConfig["due"]; spaceId?: string; listId?: string;
  /** The day the dashboard counted from (the workspace's), which can differ from this device's. */
  today?: string;
}

export default function MyTasksPage() {
  const { wid = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const role = useRole();
  const isAdmin = role === "owner" || role === "admin";
  const qc = useQueryClient();
  const { user } = useAuth();
  // Admins and owners can look at anyone's tasks: "" (me), a person's id, "all" or "unassigned". Kept in the address.
  const who = isAdmin ? params.get("who") ?? "" : "";
  const [groupBy, setGroupBy] = useState<"due" | "person">(() => (localStorage.getItem("teampm.mytasks.group") === "person" ? "person" : "due"));
  const q = useQuery({ queryKey: ["my-tasks", wid, who], queryFn: () => api.myTasks(wid, who || undefined) });
  const members = useQuery({ queryKey: ["members", wid], queryFn: () => api.members(wid) });
  const people = useMemo(() => [...(members.data?.members ?? [])].sort((a, b) => a.name.localeCompare(b.name)), [members.data]);
  const nameOf = useMemo(() => new Map(people.map((m) => [m.userId, m.name])), [people]);
  const taskId = params.get("task");
  const forMe = !who || who === user?.id;
  const team = who === "all" || who === "unassigned";
  const byPerson = who === "all" && groupBy === "person";
  const personName = !forMe && !team ? nameOf.get(who) ?? "Someone" : "";
  const title = forMe ? "My Tasks" : who === "all" ? "Everyone's tasks" : who === "unassigned" ? "Unassigned tasks" : `${personName}'s tasks`;

  // The view is in the address, so it can be bookmarked or shared; without one, the last view used on this device opens.
  const asked = isView(params.get("view")) ? params.get("view") : savedView();
  const view: MyView = !isView(asked) || (asked === "team" && who !== "all") ? "list" : asked;
  const setView = (v: MyView) => {
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* private mode */ }
    edit((n) => { n.set("view", v); });
  };
  const edit = (change: (n: URLSearchParams) => void) => setParams((cur) => { const n = new URLSearchParams(cur); change(n); return n; });

  // Tasks here come from many lists. The views show one "To Do", one "Done" and so on; changes go to the task's own list.
  const merged = useMemo(() => mergeStatuses(q.data?.statuses ?? []), [q.data?.statuses]);
  const tree = useQuery({ queryKey: ["tree", wid], queryFn: () => api.tree(wid) });
  const { tags, byId: tagsById } = useTags(wid);
  const [from] = useState(useLocation().state as MyTasksLink | null);
  const [filter, setFilter] = useState<ViewConfig>({ ...EMPTY_FILTER, due: from?.due ?? "" });
  const [spaceIds, setSpaceIds] = useState<string[]>(from?.spaceId ? [from.spaceId] : []);
  const [onlyList, setOnlyList] = useState(from?.listId ?? "");
  const spaceByList = useMemo(() => new Map((tree.data?.spaces ?? []).flatMap((s) => s.lists.map((l) => [l.id, s] as const))), [tree.data]);
  const placeOf = useCallback((t: Task) => ({ space: spaceByList.get(t.listId), list: q.data?.listNames[t.listId] ?? "" }), [spaceByList, q.data?.listNames]);
  const countFrom = from?.today && filter.due === from.due ? from.today : undefined;
  const shown = useMemo(() => {
    const pick = (list: Task[]) => applyFilters(list.map((t) => ({ ...t, statusId: merged.sharedId(t.statusId) })), filter, merged.statuses, countFrom)
      .filter((t) => !onlyList || t.listId === onlyList)
      .filter((t) => !spaceIds.length || spaceIds.includes(spaceByList.get(t.listId)?.id ?? ""));
    const open = pick(q.data?.tasks ?? []), completed = pick(q.data?.completed ?? []);
    return { open, completed, all: [...open, ...completed] };
  }, [q.data, merged, filter, countFrom, spaceIds, onlyList, spaceByList]);
  const filtering = isFiltering(filter) || spaceIds.length > 0 || !!onlyList;
  const spacesHere = useMemo(() => {
    const ids = new Set([...(q.data?.tasks ?? []), ...(q.data?.completed ?? [])].map((t) => spaceByList.get(t.listId)?.id));
    return (tree.data?.spaces ?? []).filter((s) => ids.has(s.id) || spaceIds.includes(s.id));
  }, [q.data, spaceByList, tree.data, spaceIds]);

  // Changes show at once and go back if the server refuses them.
  const canEdit = role !== "guest";
  const [error, setError] = useState("");
  const patch = useMutation({
    mutationFn: (v: { id: string; b: Partial<Task> & Partial<Omit<Answer, "dueDate">> }) => api.patchTask(v.id, v.b),
    onMutate: async (v) => {
      const key = ["my-tasks", wid, who];
      setError("");
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<MyTasksResponse>(key);
      if (before) qc.setQueryData(key, withChange(before, v.id, v.b));
      return { key, before };
    },
    onError: (e: Error, _v, ctx) => { if (ctx?.before) qc.setQueryData(ctx.key, ctx.before); setError(e.message); },
    onSettled: () => { reload(); qc.invalidateQueries({ queryKey: ["task"] }); },
  });
  const setStatus = async (id: string, sharedId: string) => {
    const t = shown.all.find((x) => x.id === id);
    const target = merged.statuses.find((s) => s.id === sharedId);
    if (!t || !target || t.statusId === sharedId) return;
    const statusId = merged.ownId(t.listId, sharedId);
    if (!statusId) { setError(`"${q.data?.listNames[t.listId] ?? "That list"}" has no "${target.name}" status.`); return; }
    if (target.category === "done" && t.blockedCount > 0 && !confirm(`"${t.title}" is still blocked by ${t.blockedCount} unfinished task(s). Mark it done anyway?`)) return;
    const b = await statusChange(statusId, [t]);
    if (b) patch.mutate({ id, b });
  };

  const grouped = useMemo(() => {
    const m = new Map<string, Task[]>();
    const add = (k: string, t: Task) => m.set(k, [...(m.get(k) ?? []), t]);
    if (byPerson) {
      // A task with several assignees shows under each of them.
      shown.open.forEach((t) => (t.assigneeIds.length ? t.assigneeIds.forEach((id) => add(nameOf.get(id) ?? "Former member", t)) : add(UNASSIGNED, t)));
      return [...m.keys()].sort((a, b) => (a === UNASSIGNED ? 1 : b === UNASSIGNED ? -1 : a.localeCompare(b))).map((k) => [k, m.get(k)!] as const);
    }
    shown.open.forEach((t) => add(bucket(t), t));
    return ORDER.filter((k) => m.has(k)).map((k) => [k, m.get(k)!] as const);
  }, [shown, byPerson, nameOf]);

  // The panel needs the status list of the task's own list.
  const open = q.data?.tasks.find((t) => t.id === taskId) ?? q.data?.completed.find((t) => t.id === taskId);
  const list = useQuery({ queryKey: ["list", open?.listId], queryFn: () => api.list(open!.listId), enabled: !!open });
  // "Add task" makes a task assigned to the person shown (me by default) in a list I choose (remembered on this device).
  const lists = tree.data?.spaces.flatMap((sp) => sp.lists.map((l) => ({ id: l.id, name: l.name, space: sp.name }))) ?? [];
  const [adding, setAdding] = useState(false);
  const [title_, setTitle] = useState("");
  const [listId, setListId] = useState(() => localStorage.getItem(`teampm.mytasks.list.${wid}`) ?? "");
  const target = lists.find((l) => l.id === listId)?.id ?? lists[0]?.id ?? "";
  const [addError, setAddError] = useState("");
  const assignTo = forMe ? user?.id : team ? undefined : who;
  const create = useMutation({
    mutationFn: () => api.createTask(target, { title: title_.trim(), assigneeIds: assignTo ? [assignTo] : [] }),
    onSuccess: () => { localStorage.setItem(`teampm.mytasks.list.${wid}`, target); setTitle(""); setAddError(""); reload(); },
    onError: (e: Error) => setAddError(e.message),
  });
  const openTask = (id: string | null) => edit((n) => { if (id) n.set("task", id); else n.delete("task"); });
  const choosePerson = (v: string) => { setAdding(false); setError(""); edit((n) => { if (v) n.set("who", v); else n.delete("who"); n.delete("task"); }); };
  // From the Team view: that person's tasks as a list, narrowed to what was clicked.
  const openPerson = (id: string, due: ViewConfig["due"] = "") => {
    setFilter({ ...filter, due });
    edit((n) => { if (id === user?.id) n.delete("who"); else n.set("who", id); n.set("view", "list"); n.delete("task"); });
  };
  const chooseGroup = (g: "due" | "person") => { setGroupBy(g); try { localStorage.setItem("teampm.mytasks.group", g); } catch { /* private mode */ } };

  const row = (t: Task, done = false) => {
    const space = spaceOfList(tree.data?.spaces, t.listId);
    return (
    <button key={t.id} onClick={() => openTask(t.id)}
      className={`flex min-h-12 w-full items-center gap-3 border-b border-outline-variant px-3 py-2 text-left text-sm transition-colors duration-100 last:border-0 sm:px-4 ${open?.id === t.id ? "bg-secondary-container text-on-secondary-container" : "hover:bg-surface-container-low"}`}>
      {space && <SpaceTile space={space} className={`h-7 w-7 rounded-lg text-xs ${done ? "opacity-60" : ""}`} />}
      <span className="min-w-0 flex-1">
        <span className={`line-clamp-2 sm:block sm:truncate ${done ? "text-on-surface-variant line-through" : ""}`}>{t.title}</span>
        <span className="block truncate text-xs text-on-surface-variant">
          {space && <>{space.name} / </>}{q.data?.listNames[t.listId] ?? ""}
          {!forMe && !byPerson && t.assigneeIds.length > 0 && <> · {t.assigneeIds.map((id) => nameOf.get(id) ?? "Former member").join(", ")}</>}
        </span>
        <ReasonLine info={t.state ?? (t.standing ? space?.lists.find((l) => l.id === t.listId)?.state ?? space?.state : null)} label className="mt-0.5" />
      </span>
      {byPerson && !done && <span className={`hidden w-20 text-xs sm:block ${t.dueDate && isOverdue(t) ? "font-medium text-error" : "text-on-surface-variant"}`}>{t.dueDate ? bucket(t) : ""}</span>}
      {!done && <PriorityChip priority={t.priority} className={t.priority === "high" || t.priority === "urgent" ? "" : "max-sm:hidden"} />}
      {!forMe && !byPerson && <span className="hidden sm:block"><AvatarStack ids={t.assigneeIds} names={nameOf} /></span>}
      <span className="shrink-0 text-right text-xs sm:w-20 text-on-surface-variant tabular-nums">{done && t.completedAt ? formatDate(t.completedAt.slice(0, 10)) : <DueDate task={t} />}</span>
    </button>
    );
  };
  const reload = () => { qc.invalidateQueries({ queryKey: ["my-tasks", wid] }); qc.invalidateQueries({ queryKey: ["list"] }); };
  const canAdd = role !== "guest" && lists.length > 0 && who !== "all";
  const empty = forMe ? "Nothing assigned to you. Nice." : who === "all" ? "No open tasks in this workspace." : who === "unassigned" ? "Every open task has someone assigned." : `Nothing assigned to ${personName}.`;

  return (
    <div className="flex h-full">
      <section className="min-w-0 flex-1 overflow-y-auto">
        <PageHeader title={title} icon={forMe ? "check_circle" : who === "all" ? "group" : who === "unassigned" ? "person_add" : "person"} badge={q.data ? `${filtering ? `${shown.open.length} of ` : ""}${q.data.tasks.length}${q.data.truncated ? "+" : ""} open` : undefined}>
          {canAdd && <button className="btn-primary" aria-expanded={adding} onClick={() => setAdding((a) => !a)}><Icon name="add" />Add task</button>}
        </PageHeader>
        <div className="flex flex-col gap-2.5 border-b border-outline-variant bg-surface-container-lowest px-3 pt-3 pb-1.5 sm:px-6">
          {isAdmin && <PeoplePicker people={people} meId={user?.id} value={who} onChange={choosePerson} />}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <ViewTabs<MyView> views={who === "all" ? [...VIEWS, TEAM_TAB] : VIEWS} value={view} onChange={setView} />
            {who === "all" && view === "list" && (
              <div role="radiogroup" aria-label="Group by" className="flex rounded-full bg-surface-container p-0.5 text-xs">
                {(["due", "person"] as const).map((g) => (
                  <button key={g} role="radio" aria-checked={groupBy === g} onClick={() => chooseGroup(g)}
                    className={`rounded-full px-3 py-1 pointer-coarse:min-h-10 ${groupBy === g ? "bg-surface-container-lowest font-semibold text-on-surface shadow-sm" : "text-on-surface-variant hover:text-on-surface"}`}>
                    {g === "due" ? "By due date" : "By person"}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="-mx-3 sm:-mx-6">
            <FilterBar filter={filter} onChange={setFilter} statuses={merged.statuses} tags={tags}
              spaces={{ items: spacesHere, selected: spaceIds, onChange: setSpaceIds }} />
            {onlyList && <p className="px-3 pb-2 sm:px-6"><button type="button" className="pill cursor-pointer !border-secondary-container !bg-secondary-container !text-on-secondary-container" onClick={() => setOnlyList("")}>Only the list "{lists.find((l) => l.id === onlyList)?.name ?? "chosen"}"<Icon name="close" size={13} label="Show every list" /></button></p>}
          </div>
        </div>
        <div className="flex flex-col gap-5 p-3 empty:hidden sm:p-6">
        {error && <p role="alert" className="text-sm text-error">{error}</p>}
        {adding && canAdd && (
          <form className="card flex flex-wrap items-end gap-2 p-3" onSubmit={(e) => { e.preventDefault(); if (title_.trim() && target) create.mutate(); }}>
            <label className="min-w-48 flex-1"><span className="mb-1 block text-label-sm text-on-surface-variant">Task</span>
              <input autoFocus className="input" value={title_} maxLength={500} placeholder="What needs doing?" onChange={(e) => setTitle(e.target.value)} /></label>
            <label className="w-full sm:w-56"><span className="mb-1 block text-label-sm text-on-surface-variant">List</span>
              <select className="input" value={target} onChange={(e) => setListId(e.target.value)}>
                {lists.map((l) => <option key={l.id} value={l.id}>{l.space} / {l.name}</option>)}
              </select></label>
            <button className="btn-primary" disabled={!title_.trim() || create.isPending}>{forMe ? "Add, assigned to me" : team ? "Add, unassigned" : `Add, assigned to ${personName}`}</button>
            {addError && <p role="alert" className="basis-full text-sm text-error">{addError}</p>}
          </form>
        )}
        {q.isPending && <SkeletonRows />}
        {q.isError && !q.data && <LoadError error={q.error} onRetry={() => q.refetch()} />}
        {q.data?.truncated && <p className="rounded-md bg-surface-container px-3 py-2 text-sm text-on-surface-variant">Showing the first {q.data.tasks.length} open tasks, soonest due first. Pick a person to see all of theirs.</p>}
        {q.data && !shown.all.length && view !== "team" && (filtering
          ? <EmptyState icon="search" title="No tasks match these filters" hint="Try fewer filters, or clear them to see everything."><button className="btn-secondary mt-2" onClick={() => { setFilter(EMPTY_FILTER); setSpaceIds([]); setOnlyList(""); }}>Clear filters</button></EmptyState>
          : <EmptyState icon={forMe ? "done_all" : "check_circle"} title={empty} />)}
        {view === "list" && grouped.map(([label, tasks]) => (
          <section key={label} aria-label={label} className="flex flex-col gap-1">
            <div className="flex items-center gap-2 px-1">
              {byPerson && label !== UNASSIGNED && <Avatar name={label} />}
              <h2 className={`text-sm font-semibold ${label === "Overdue" ? "text-error" : "text-on-surface"}`}>{label}</h2>
              <span className={`rounded-full px-2 py-0.5 font-mono text-[11px] leading-[14px] font-medium tabular-nums ${label === "Overdue" ? "bg-error-container text-on-error-container" : "bg-surface-container text-on-surface-variant"}`}>{tasks.length}</span>
              {byPerson && tasks.some((t) => isOverdue(t)) && <span className="text-xs font-medium text-error">{tasks.filter((t) => isOverdue(t)).length} overdue</span>}
            </div>
            <div className="overflow-hidden card ">
              {tasks.map((t) => row(t))}
            </div>
          </section>
        ))}
        {view === "list" && shown.completed.length > 0 && (
          <section aria-label="Completed in the last 7 days" className="flex flex-col gap-1">
            <div className="flex items-center gap-2 px-1"><h2 className="text-sm font-semibold text-on-surface">Completed</h2><span className="rounded-full bg-success-container px-2 py-0.5 font-mono text-[11px] leading-[14px] font-medium text-on-success-container tabular-nums">{shown.completed.length}</span><span className="text-xs text-on-surface-variant">last 7 days</span></div>
            <div className="overflow-hidden card">{shown.completed.map((t) => row(t, true))}</div>
          </section>
        )}
        </div>
        {q.data && shown.all.length > 0 && view === "board" && (
          <Board sorted statuses={merged.statuses} tasks={shown.all} names={nameOf} tagsById={tagsById} canEdit={canEdit} activeId={taskId} onOpen={openTask}
            onMove={(id, statusId) => setStatus(id, statusId)} placeOf={placeOf} statusesFor={(t) => merged.forList(t.listId)}
            note="Cards are in due date order. Finished tasks stay for 7 days." />
        )}
        {q.data && shown.all.length > 0 && view === "table" && (
          <TableView storageKey="my-tasks" tasks={shown.all} statuses={merged.statuses} names={nameOf} tagsById={tagsById} fields={[]} values={{}} canEdit={canEdit} activeId={taskId}
            onOpen={openTask} onStatus={setStatus} onPriority={(id, priority) => patch.mutate({ id, b: { priority } })} placeOf={placeOf} statusesFor={(t) => merged.forList(t.listId)} />
        )}
        {q.data && shown.all.length > 0 && view === "calendar" && (
          <CalendarView tasks={shown.all} canEdit={canEdit} activeId={taskId} onOpen={openTask} onReschedule={(id, dueDate) => patch.mutate({ id, b: { dueDate } })} />
        )}
        {q.data && shown.all.length > 0 && view === "timeline" && (
          <TimelineView tasks={shown.all} deps={[]} statuses={merged.statuses} canEdit={canEdit} activeId={taskId} onOpen={openTask}
            onReschedule={(id, startDate, dueDate) => patch.mutate({ id, b: { startDate, dueDate } })} />
        )}
        {q.data && view === "team" && <TeamView people={people} tasks={shown.open} statuses={merged.statuses} onOpen={openPerson} />}
      </section>
      {open && list.data && (
        <TaskPanel key={open.id} taskId={open.id} wid={wid} statuses={list.data.statuses} canEdit={role !== "guest"} onClose={() => openTask(null)} onChange={reload} />
      )}
    </div>
  );
}
