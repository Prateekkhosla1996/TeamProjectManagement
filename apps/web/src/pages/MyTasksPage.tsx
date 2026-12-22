import { useMemo, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../auth";
import type { Task } from "@team-pm/shared";
import { api } from "../api";
import { Avatar, AvatarStack, DueDate, Icon, LoadError, PriorityChip, SkeletonRows, SpaceTile, formatDate, isOverdue, spaceOfList, useRole, PageHeader, EmptyState } from "../components/shared";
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
const UNASSIGNED = "Unassigned";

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
  const members = useQuery({ queryKey: ["members", wid], queryFn: () => api.members(wid), enabled: isAdmin });
  const people = useMemo(() => [...(members.data?.members ?? [])].sort((a, b) => a.name.localeCompare(b.name)), [members.data]);
  const nameOf = useMemo(() => new Map(people.map((m) => [m.userId, m.name])), [people]);
  const taskId = params.get("task");
  const forMe = !who || who === user?.id;
  const team = who === "all" || who === "unassigned";
  const byPerson = who === "all" && groupBy === "person";
  const personName = !forMe && !team ? nameOf.get(who) ?? "Someone" : "";
  const title = forMe ? "My Tasks" : who === "all" ? "Everyone's tasks" : who === "unassigned" ? "Unassigned tasks" : `${personName}'s tasks`;

  const grouped = useMemo(() => {
    const m = new Map<string, Task[]>();
    const add = (k: string, t: Task) => m.set(k, [...(m.get(k) ?? []), t]);
    if (byPerson) {
      // A task with several assignees shows under each of them.
      q.data?.tasks.forEach((t) => (t.assigneeIds.length ? t.assigneeIds.forEach((id) => add(nameOf.get(id) ?? "Former member", t)) : add(UNASSIGNED, t)));
      return [...m.keys()].sort((a, b) => (a === UNASSIGNED ? 1 : b === UNASSIGNED ? -1 : a.localeCompare(b))).map((k) => [k, m.get(k)!] as const);
    }
    q.data?.tasks.forEach((t) => add(bucket(t), t));
    return ORDER.filter((k) => m.has(k)).map((k) => [k, m.get(k)!] as const);
  }, [q.data, byPerson, nameOf]);

  // The panel needs the status list of the task's own list.
  const open = q.data?.tasks.find((t) => t.id === taskId) ?? q.data?.completed.find((t) => t.id === taskId);
  const list = useQuery({ queryKey: ["list", open?.listId], queryFn: () => api.list(open!.listId), enabled: !!open });
  // "Add task" makes a task assigned to the person shown (me by default) in a list I choose (remembered on this device).
  const tree = useQuery({ queryKey: ["tree", wid], queryFn: () => api.tree(wid) });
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
  const keep = (extra: Record<string, string>) => setParams({ ...(who ? { who } : {}), ...extra });
  const choosePerson = (v: string) => { setAdding(false); setParams(v ? { who: v } : {}); };
  const chooseGroup = (g: "due" | "person") => { setGroupBy(g); try { localStorage.setItem("teampm.mytasks.group", g); } catch { /* private mode */ } };

  const row = (t: Task, done = false) => {
    const space = spaceOfList(tree.data?.spaces, t.listId);
    return (
    <button key={t.id} onClick={() => keep({ task: t.id })}
      className={`flex min-h-12 w-full items-center gap-3 border-b border-outline-variant px-3 py-2 text-left text-sm transition-colors duration-100 last:border-0 sm:px-4 ${open?.id === t.id ? "bg-secondary-container text-on-secondary-container" : "hover:bg-surface-container-low"}`}>
      {space && <SpaceTile space={space} className={`h-7 w-7 rounded-lg text-xs ${done ? "opacity-60" : ""}`} />}
      <span className="min-w-0 flex-1">
        <span className={`line-clamp-2 sm:block sm:truncate ${done ? "text-on-surface-variant line-through" : ""}`}>{t.title}</span>
        <span className="block truncate text-xs text-on-surface-variant">
          {space && <>{space.name} / </>}{q.data?.listNames[t.listId] ?? ""}
          {!forMe && !byPerson && t.assigneeIds.length > 0 && <> · {t.assigneeIds.map((id) => nameOf.get(id) ?? "Former member").join(", ")}</>}
        </span>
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
        <PageHeader title={title} icon={forMe ? "check_circle" : who === "all" ? "group" : who === "unassigned" ? "person_add" : "person"} badge={q.data ? `${q.data.tasks.length}${q.data.truncated ? "+" : ""} open` : undefined}>
          {canAdd && <button className="btn-primary" aria-expanded={adding} onClick={() => setAdding((a) => !a)}><Icon name="add" />Add task</button>}
        </PageHeader>
        <div className="flex flex-col gap-5 p-3 sm:p-6">
        {isAdmin && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="w-full sm:w-64"><span className="mb-1 block text-label-sm text-on-surface-variant">Show tasks for</span>
              <select className="input" value={who} onChange={(e) => choosePerson(e.target.value)} aria-label="Show tasks for">
                <option value="">Me</option>
                <option value="all">Everyone</option>
                <option value="unassigned">Unassigned</option>
                <optgroup label="People">
                  {people.filter((m) => m.userId !== user?.id).map((m) => (
                    <option key={m.userId} value={m.userId}>{m.name}{m.placeholder ? " (no account)" : m.role === "guest" ? " (guest)" : ""}</option>
                  ))}
                </optgroup>
              </select></label>
            {who === "all" && (
              <div role="radiogroup" aria-label="Group by" className="flex rounded-lg bg-surface-container p-0.5 text-sm">
                {(["due", "person"] as const).map((g) => (
                  <button key={g} role="radio" aria-checked={groupBy === g} onClick={() => chooseGroup(g)}
                    className={`rounded-md px-3 py-1.5 pointer-coarse:py-2.5 ${groupBy === g ? "bg-surface-container-lowest font-medium text-on-surface shadow-sm" : "text-on-surface-variant hover:text-on-surface"}`}>
                    {g === "due" ? "By due date" : "By person"}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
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
        {q.data && grouped.length === 0 && !q.data.completed.length && <EmptyState icon={forMe ? "done_all" : "check_circle"} title={empty} />}
        {grouped.map(([label, tasks]) => (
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
        {!!q.data?.completed.length && (
          <section aria-label="Completed in the last 7 days" className="flex flex-col gap-1">
            <div className="flex items-center gap-2 px-1"><h2 className="text-sm font-semibold text-on-surface">Completed</h2><span className="rounded-full bg-success-container px-2 py-0.5 font-mono text-[11px] leading-[14px] font-medium text-on-success-container tabular-nums">{q.data.completed.length}</span><span className="text-xs text-on-surface-variant">last 7 days</span></div>
            <div className="overflow-hidden card">{q.data.completed.map((t) => row(t, true))}</div>
          </section>
        )}
        </div>
      </section>
      {open && list.data && (
        <TaskPanel key={open.id} taskId={open.id} wid={wid} statuses={list.data.statuses} canEdit={role !== "guest"} onClose={() => keep({})} onChange={reload} />
      )}
    </div>
  );
}
