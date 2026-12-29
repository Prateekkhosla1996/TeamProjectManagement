import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PRIORITIES, isTaskState, type ListDetail, type Priority, type Task, type ViewConfig, describeRepeat } from "@team-pm/shared";
import AutomationsManager from "../components/AutomationsManager";
import CalendarView from "../components/CalendarView";
import TimelineView from "../components/TimelineView";
import TableView from "../components/TableView";
import { TagsManager } from "../components/Tags";
import ImportDialog from "../components/ImportDialog";
import MoveDialog from "../components/MoveDialog";
import { ReasonLine, statusChange } from "../components/ReasonDialog";
import { ProjectBanner, useProjectState } from "../components/ProjectState";
import { useTags } from "../hooks";
import { downloadBlob, listFileName, listToCsv } from "../exportCsv";
import FieldsManager from "../components/FieldsManager";
import FilterBar from "../components/FilterBar";
import { EMPTY_FILTER, applyFilters } from "../components/filters";
import { useAuth } from "../auth";
import Board from "../components/Board";
import { api } from "../api";
import { AvatarStack, DueDate, EmptyState, Icon, LoadError, PriorityChip, SkeletonRows, SpaceTile, StatusBar, StatusChip, StatusSelect, TagChips, colorVar, dueLabel, isOverdue, spaceOfList, useRole } from "../components/shared";
import Menu from "../components/Menu";
import ViewTabs, { VIEWS, type ViewName } from "../components/ViewTabs";

import TaskPanel from "../components/TaskPanel";
import StatusEditor from "../components/StatusEditor";

type GroupBy = "status" | "assignee" | "priority";

export default function ListPage() {
  const { wid = "", lid = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const [bulkMove, setBulkMove] = useState(false);
  const role = useRole();
  const isAdmin = role === "owner" || role === "admin";
  const qc = useQueryClient();
  const [groupBy, setGroupBy] = useState<GroupBy>("status");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showStatuses, setShowStatuses] = useState(false);
  const [showFields, setShowFields] = useState(false);
  const [showAutomations, setShowAutomations] = useState(false);
  const [showTags, setShowTags] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [filter, setFilter] = useState<ViewConfig>(EMPTY_FILTER);
  const { user, workspaces } = useAuth();
  const [error, setError] = useState("");
  const addRef = useRef<HTMLInputElement>(null);
  const taskId = params.get("task");
  const viewParam = params.get("view");
  const view: ViewName = viewParam === "board" || viewParam === "table" || viewParam === "calendar" || viewParam === "timeline" ? viewParam : "list";
  const openTask = (id: string | null) =>
    setParams((p) => { const n = new URLSearchParams(p); if (id) n.set("task", id); else n.delete("task"); return n; });
  const setView = (v: ViewName) =>
    setParams((p) => { const n = new URLSearchParams(p); if (v !== "list") n.set("view", v); else n.delete("view"); return n; });

  const list = useQuery({ queryKey: ["list", lid], queryFn: () => api.list(lid) });
  const archived = !!list.data?.list.archived;
  const canEdit = role !== "guest" && !archived; // an archived list is read-only until an admin restores it
  const tree = useQuery({ queryKey: ["tree", wid], queryFn: () => api.tree(wid) });
  const space = spaceOfList(tree.data?.spaces, lid);
  const members = useQuery({ queryKey: ["members", wid], queryFn: () => api.members(wid) });
  const memberName = useMemo(() => new Map(members.data?.members.map((m) => [m.userId, m.name])), [members.data]);
  const { tags, byId: tagsById } = useTags(wid);
  const statusById = useMemo(() => new Map(list.data?.statuses.map((s) => [s.id, s])), [list.data]);

  useEffect(() => { setSelected(new Set()); setFilter(EMPTY_FILTER); }, [lid]);

  const restoreList = useMutation({
    mutationFn: () => api.patchList(lid, { archived: false }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["tree", wid] }); qc.invalidateQueries({ queryKey: ["archived", wid] }); qc.invalidateQueries({ queryKey: ["list", lid] }); },
    onError: (e: Error) => setError(e.message),
  });
  const project = useProjectState();
  const reload = () => { qc.invalidateQueries({ queryKey: ["list", lid] }); qc.invalidateQueries({ queryKey: ["my-tasks"] }); qc.invalidateQueries({ queryKey: ["task"] }); };
  const onErr = (e: Error) => setError(e.message);
  const create = useMutation({ mutationFn: (b: object) => api.createTask(lid, b), onSuccess: reload, onError: onErr });
  const patch = useMutation({ mutationFn: (v: { id: string; b: object }) => api.patchTask(v.id, v.b), onSuccess: reload, onError: onErr });
  // Board drag-and-drop: update the cache immediately, roll back if the server rejects it.
  const move = useMutation({
    mutationFn: ({ id, ...b }: { id: string; statusId: string; position: number }) => api.patchTask(id, b),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: ["list", lid] });
      const prev = qc.getQueryData<ListDetail>(["list", lid]);
      if (prev) qc.setQueryData<ListDetail>(["list", lid], { ...prev, tasks: prev.tasks.map((t) => (t.id === v.id ? { ...t, statusId: v.statusId, position: v.position } : t)) });
      return { prev };
    },
    onError: (e: Error, _v, ctx) => { if (ctx?.prev) qc.setQueryData(["list", lid], ctx.prev); setError(e.message); },
    onSettled: reload,
  });

  const saveView = useMutation({
    mutationFn: (v: { name: string; shared: boolean }) => api.createView(lid, { name: v.name, config: filter, shared: v.shared }),
    onSuccess: reload, onError: onErr,
  });
  const removeView = useMutation({ mutationFn: (id: string) => api.deleteView(id), onSuccess: reload, onError: onErr });
  const timelineMove = useMutation({
    mutationFn: (v: { id: string; startDate: string | null; dueDate: string | null }) => api.patchTask(v.id, { startDate: v.startDate, dueDate: v.dueDate }),
    onSuccess: reload, onError: onErr,
  });
  const reschedule = useMutation({
    mutationFn: (v: { id: string; date: string | null }) => api.patchTask(v.id, { dueDate: v.date }),
    onSuccess: reload, onError: onErr,
  });

  // Keyboard shortcuts: "c" focuses quick-add, Esc closes the panel.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (/INPUT|TEXTAREA|SELECT/.test(el.tagName) || el.isContentEditable) return;
      if (e.key === "c" && canEdit) { e.preventDefault(); addRef.current?.focus(); }
      if (e.key === "Escape" && taskId) openTask(null);
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [canEdit, taskId]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = useMemo(() => applyFilters(list.data?.tasks ?? [], filter, list.data?.statuses ?? []), [list.data, filter]);
  const groups = useMemo(() => {
    const d = list.data;
    if (!d) return [];
    const all = filtered;
    if (groupBy === "status") return d.statuses.map((s) => ({ key: s.id, label: s.name, color: s.color, tasks: all.filter((t) => t.statusId === s.id), statusId: s.id }));
    if (groupBy === "priority") {
      return [...PRIORITIES].reverse().map((p) => ({ key: p, label: p[0].toUpperCase() + p.slice(1), color: "#64748b", tasks: all.filter((t) => t.priority === p), statusId: undefined as string | undefined }));
    }
    const ids = [...new Set(all.flatMap((t) => t.assigneeIds))];
    return [
      ...ids.map((id) => ({ key: id, label: memberName.get(id) ?? "Unknown", color: "#6366f1", tasks: all.filter((t) => t.assigneeIds.includes(id)), statusId: undefined as string | undefined })),
      { key: "none", label: "Unassigned", color: "#94a3b8", tasks: all.filter((t) => !t.assigneeIds.length), statusId: undefined as string | undefined },
    ];
  }, [list.data, groupBy, memberName, filtered]);

  // A failed refresh keeps the list already on screen; only a list that never arrived shows the error.
  if (!list.data && list.error) return <div className="p-3 sm:p-6"><LoadError error={list.error} onRetry={() => list.refetch()} /></div>;
  if (!list.data) return <div className="flex flex-col gap-6 p-3 sm:p-6"><span className="skeleton h-9 w-64" /><SkeletonRows /><SkeletonRows rows={3} /></div>;
  const d = list.data;
  const progress = d.statuses.map((s) => ({ name: s.name, color: s.color, count: d.tasks.filter((t) => t.statusId === s.id).length })).filter((s, i) => d.statuses[i].id !== "closed");
  const doneCount = d.tasks.filter((t) => t.completedAt).length;
  const toDo = d.tasks.filter((t) => t.state?.state !== "closed").length; // closed tasks will never be done
  const here = { kind: "list" as const, id: d.list.id, name: d.list.name, state: d.list.state };
  // Only the first group with tasks carries the column names, so they are there once and not repeated all the way down.
  const firstFull = groups.find((g) => g.tasks.length)?.key;

  /** Warn before finishing a task that still has unfinished blockers. */
  const confirmUnblocked = (taskId: string, statusId: string) => {
    const task = d.tasks.find((x) => x.id === taskId);
    const done = d.statuses.find((s) => s.id === statusId)?.category === "done";
    return !(task && done && !task.completedAt && task.blockedCount > 0)
      || confirm(`"${task.title}" is still blocked by ${task.blockedCount} unfinished task(s). Mark it done anyway?`);
  };
  /** Every way of changing a status on this page comes through here, so Delayed, On hold and Closed always ask why. */
  const changeStatus = async (id: string, statusId: string, position?: number) => {
    const t = d.tasks.find((x) => x.id === id);
    if (!t || !confirmUnblocked(id, statusId)) return;
    // Moving a card within its own column is not a new status.
    const b = statusId === t.statusId ? {} : await statusChange(statusId, [t]);
    if (!b) return;
    if (position === undefined) patch.mutate({ id, b });
    else if (statusId === t.statusId) patch.mutate({ id, b: { position } });
    else move.mutate({ id, statusId, position, ...b });
  };
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  // Adds one tag to every selected task, keeping the tags each already has.
  const addTagToSelected = async (tagId: string) => {
    try {
      await Promise.all([...selected].map((id) => {
        const cur = d.tasks.find((x) => x.id === id)?.tagIds ?? [];
        return cur.includes(tagId) ? null : api.patchTask(id, { tagIds: [...cur, tagId] });
      }));
      setSelected(new Set());
    } catch (e) { setError((e as Error).message); }
    reload();
  };
  const bulk = async (b: object | "delete") => {
    try {
      await Promise.all([...selected].map((id) => (b === "delete" ? api.deleteTask(id) : api.patchTask(id, b))));
      setSelected(new Set());
    } catch (e) { setError((e as Error).message); }
    reload();
  };

  return (
    <div className="flex h-full">
      <section className="min-w-0 flex-1 overflow-y-auto">
        <div className="top-0 z-10 border-b border-outline-variant bg-surface-container-lowest/90 backdrop-blur-md md:sticky">
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 pt-3 pb-2 sm:px-6">
          {space ? <SpaceTile space={space} className="h-10 w-10 rounded-xl text-lg" /> : <span className="icon-tile h-10 w-10 !rounded-xl"><Icon name="format_list_bulleted" size={20} /></span>}
          <div className="mr-auto min-w-0 flex-1 sm:flex-none">
            {space && <p className="truncate text-xs text-on-surface-variant">{space.name}</p>}
            <h1 className="truncate text-headline-md text-on-surface">{d.list.name}</h1>
          </div>
          {d.tasks.length > 0 && !d.truncated && (
            <div className="order-last flex basis-full items-center gap-2.5 sm:order-none sm:basis-auto" title={progress.filter((s) => s.count).map((s) => `${s.name}: ${s.count}`).join("\n")}>
              <StatusBar parts={progress} className="h-2 flex-1 sm:w-32 sm:flex-none" />
              <span className="whitespace-nowrap text-xs text-on-surface-variant tabular-nums"><strong className="font-semibold text-on-surface">{doneCount}</strong> of {toDo} done</span>
            </div>
          )}
          <Menu label="List actions" button={<Icon name="more_horiz" size={18} />} className="btn-ghost !px-2"
            items={[
              canEdit && { label: "Import CSV…", icon: <Icon name="upload" />, onClick: () => setShowImport(true) },
              role !== "guest" && { label: "Export CSV", icon: <Icon name="download" />, disabled: !filtered.length,
                title: `Download the ${filtered.length} task${filtered.length === 1 ? "" : "s"} shown here as a CSV file`,
                onClick: async () => {
                  // Subtasks are not loaded in the list view, so fetch them; each one follows its parent in the file.
                  let subs;
                  try { subs = await api.listSubtasks(d.list.id); } catch (e) { setError(`Export failed: ${(e as Error).message}`); return; }
                  const tz = workspaces.find((w) => w.id === wid)?.timezone ?? "UTC";
                  downloadBlob(new Blob([listToCsv(d, filtered, memberName, new Map(tags.map((t) => [t.id, t.name])), tz, subs)], { type: "text/csv;charset=utf-8" }), listFileName(d.list.name));
                  if (d.truncated) setError(`Only the first ${d.tasks.length} of ${d.total} tasks are in this list view, so the file has those and their subtasks.`);
                } },
              ...(isAdmin && !archived ? project.options(here) : []),
              isAdmin && { label: "Statuses", icon: <Icon name="flag" />, onClick: () => setShowStatuses(true) },
              isAdmin && { label: "Custom fields", icon: <Icon name="tune" />, onClick: () => setShowFields(true) },
              isAdmin && { label: `Automations${d.automations.length ? ` (${d.automations.length})` : ""}`, icon: <Icon name="bolt" />, onClick: () => setShowAutomations(true) },
              isAdmin && { label: "Save as template", icon: <Icon name="content_copy" />, onClick: async () => {
                const tname = window.prompt("Template name", d.list.name)?.trim();
                if (!tname) return;
                try { const r = await api.saveTemplate(lid, tname); qc.invalidateQueries({ queryKey: ["templates", wid] }); window.alert(`Saved template "${tname}" with ${r.taskCount} task(s). Use it from the space menu (the copy icon next to a space).`); }
                catch (e) { setError((e as Error).message); }
              } },
            ]} />
          {canEdit && (
            <form className="flex w-full gap-2 sm:w-auto" onSubmit={(e) => {
              e.preventDefault();
              const el = addRef.current!;
              if (el.value.trim()) { create.mutate({ title: el.value.trim() }); el.value = ""; }
            }}>
              <input ref={addRef} className="input w-full sm:w-56" placeholder="New task title" aria-label="New task title" aria-keyshortcuts="c" />
              <button className="btn-primary shrink-0" title="Add task (press C to start typing)"><Icon name="add" />Add task<kbd className="hidden rounded-sm bg-black/25 px-1 py-0.5 font-mono text-[11px] leading-[14px] sm:inline">C</kbd></button>
            </form>
          )}
        </header>
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1 sm:px-6">
          <ViewTabs views={VIEWS} value={view} onChange={setView} />
          {view === "list" && (
            <label className="pill relative cursor-pointer">
              <Icon name="workspaces" size={14} />
              <span>Group:</span>
              <select className="cursor-pointer appearance-none bg-transparent pr-4 font-medium text-on-surface outline-none" value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupBy)} aria-label="Group by">
                <option value="status">Status</option><option value="assignee">Assignee</option><option value="priority">Priority</option>
              </select>
              <Icon name="keyboard_arrow_down" size={14} className="pointer-events-none absolute right-2" />
            </label>
          )}
        </div>
        <FilterBar filter={filter} onChange={setFilter} statuses={d.statuses} members={members.data?.members ?? []} tags={tags} onManageTags={role === "guest" ? undefined : () => setShowTags(true)} views={d.views}
          currentUserId={user?.id} isAdmin={role === "owner" || role === "admin"} canSave={canEdit}
          onSave={(name, shared) => saveView.mutate({ name, shared })} onDeleteView={(id) => removeView.mutate(id)} />
        </div>

        {d.list.archived && (
          <div role="status" className="mx-3 mt-3 sm:mx-5 flex flex-wrap items-center gap-3 rounded-panel bg-warning-container px-3 py-2 text-sm text-on-warning-container">
            <span>This list is archived and read-only. It is hidden from the sidebar, search, My Tasks and the dashboard.</span>
            {isAdmin ? <button className="btn-ghost ml-auto bg-surface-container-lowest" disabled={restoreList.isPending} onClick={() => restoreList.mutate()}>Restore list</button> : <span className="ml-auto text-xs">Ask an admin to restore it.</span>}
          </div>
        )}
        {space && <ProjectBanner project={{ kind: "space", ...space }} onChange={isAdmin ? (s) => project.set({ kind: "space", ...space }, s) : undefined} />}
        <ProjectBanner project={here} onChange={isAdmin && !archived ? (s) => project.set(here, s) : undefined} />
        {(error || project.error) && <p role="alert" className="mx-3 mt-3 sm:mx-5 text-sm text-red-600">{error || project.error}</p>}
        {d.truncated && (
          <p role="status" className="mx-3 mt-3 sm:mx-5 rounded-panel bg-warning-container px-3 py-2 text-sm text-on-warning-container">
            Showing the first {d.tasks.length} of {d.total} tasks in this list. Archive or move finished work into another list to see the rest.
          </p>
        )}

        {selected.size > 0 && canEdit && (
          <div className="sticky top-2 z-20 mx-3 mt-3 flex flex-wrap items-center gap-2 rounded-panel bg-inverse-surface px-3 py-2 text-sm text-inverse-on-surface shadow-lg sm:mx-5">
            <strong>{selected.size} selected</strong>
            <select className="rounded bg-white/15 px-2 py-1" defaultValue="" onChange={async (e) => {
              const el = e.target, to = el.value;
              el.value = ""; // so the same choice works again after a cancel
              const b = to && await statusChange(to, d.tasks.filter((t) => selected.has(t.id)));
              if (b) bulk(b);
            }} aria-label="Set status">
              <option value="" disabled>Set status…</option>{d.statuses.map((s) => <option className="bg-surface-container-lowest text-on-surface" key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <select className="rounded bg-white/15 px-2 py-1" defaultValue="" onChange={(e) => e.target.value && bulk({ assigneeIds: e.target.value === "none" ? [] : [e.target.value] })} aria-label="Set assignee">
              <option value="" disabled>Assign…</option><option className="bg-surface-container-lowest text-on-surface" value="none">Unassigned</option>
              {members.data?.members.map((m) => <option className="bg-surface-container-lowest text-on-surface" key={m.userId} value={m.userId}>{m.name}</option>)}
            </select>
            {tags.length > 0 && (
              <select className="rounded bg-white/15 px-2 py-1" defaultValue="" aria-label="Add tag" onChange={(e) => { if (e.target.value) { addTagToSelected(e.target.value); e.target.value = ""; } }}>
                <option value="" disabled>Add tag…</option>{tags.map((g) => <option className="bg-surface-container-lowest text-on-surface" key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            )}
            <input type="date" className="rounded bg-white/15 px-2 py-1" aria-label="Set due date" onChange={(e) => e.target.value && bulk({ dueDate: e.target.value })} />
            <button className="inline-flex items-center gap-1 rounded bg-white/15 px-2 py-1 hover:bg-white/25" onClick={() => setBulkMove(true)}><Icon name="drive_file_move" size={16} />Move…</button>
            <button className="rounded bg-white/15 px-2 py-1 hover:bg-white/25" onClick={() => confirm(`Delete ${selected.size} task(s)?`) && bulk("delete")}>Delete</button>
            <button className="ml-auto underline" onClick={() => setSelected(new Set())}>Clear</button>
          </div>
        )}

        {view === "board" ? (
          <Board statuses={d.statuses} tasks={filtered} names={memberName} tagsById={tagsById} canEdit={canEdit} activeId={taskId}
            onOpen={openTask} onAdd={(statusId, title) => create.mutate({ title, statusId })}
            onMove={changeStatus} />
        ) : view === "table" ? (
          <TableView key={lid} storageKey={lid} tasks={filtered} statuses={d.statuses} names={memberName} tagsById={tagsById} fields={d.fields} values={d.values} canEdit={canEdit}
            activeId={taskId} selected={selected} onToggle={toggle}
            onToggleAll={(ids, on) => setSelected((s) => { const n = new Set(s); ids.forEach((id) => (on ? n.add(id) : n.delete(id))); return n; })}
            onOpen={openTask} onAdd={(title) => create.mutate({ title })}
            onStatus={changeStatus}
            onPriority={(id, priority) => patch.mutate({ id, b: { priority } })} />
        ) : view === "timeline" ? (
          <TimelineView tasks={filtered} deps={d.deps} statuses={d.statuses} canEdit={canEdit} activeId={taskId} onOpen={openTask}
            onReschedule={(id, startDate, dueDate) => timelineMove.mutate({ id, startDate, dueDate })} />
        ) : view === "calendar" ? (
          <CalendarView tasks={filtered} canEdit={canEdit} activeId={taskId} onOpen={openTask} onReschedule={(id, date) => reschedule.mutate({ id, date })} />
        ) : (
        <div className="@container flex flex-col gap-5 p-3 sm:p-6">
          {d.tasks.length === 0 ? <EmptyState icon="format_list_bulleted" title="This list is ready for its first task" hint={canEdit ? "Type a title in the box at the top, or press C to start typing." : "Tasks will show up here once someone adds them."} />
            : filtered.length === 0 && <EmptyState icon="search" title="No tasks match these filters" hint="Try fewer filters, or clear them to see the whole list."><button className="btn-secondary mt-2" onClick={() => setFilter(EMPTY_FILTER)}>Clear filters</button></EmptyState>}
          {(filtered.length > 0 || groupBy === "status") && groups.map((g) => g.tasks.length === 0 ? (groupBy === "status" && !isTaskState(g.statusId) && (filtered.length > 0 || d.tasks.length === 0) && (
            // An empty status takes one slim line, so the lists with work in them stand out.
            <section key={g.key} aria-label={`${g.label}, no tasks`} className="flex min-h-9 items-center gap-3 rounded-panel border border-dashed border-outline-variant pl-3">
              <GroupPill label={g.label} color={g.color} count={0} />
              {canEdit ? <QuickAdd slim onAdd={(title) => create.mutate({ title, statusId: g.statusId })} /> : <span className="text-xs text-on-surface-variant">No tasks here</span>}
            </section>
          )) : (
            <section key={g.key} aria-label={`${g.label}, ${g.tasks.length} task${g.tasks.length === 1 ? "" : "s"}`} className="flex flex-col gap-2">
              <div className="flex items-end gap-3 pr-[17px] pl-0.5">
                <GroupPill label={g.label} color={g.color} count={g.tasks.length} />
                {g.key === firstFull && (
                  <span className="ml-auto hidden items-center gap-3 text-label-sm text-on-surface-variant sm:flex" aria-hidden="true">
                    <span className={`${COL.status} pl-2`}>Status</span><span className={`${COL.priority} pl-2`}>Priority</span><span className={COL.people}>Assignees</span><span className={COL.due}>Due</span>
                  </span>
                )}
              </div>
              <div className="card overflow-hidden">
                {g.tasks.map((t) => (
                  <TaskRow key={t.id} task={t} selected={selected.has(t.id)} canEdit={canEdit}
                    onSelect={() => toggle(t.id)} onOpen={() => openTask(t.id)} active={t.id === taskId}
                    status={statusById.get(t.statusId)} statuses={d.statuses} names={memberName} tagsById={tagsById}
                    onStatus={(statusId) => changeStatus(t.id, statusId)} />
                ))}
                {canEdit && groupBy === "status" && !isTaskState(g.statusId) && (
                  <QuickAdd onAdd={(title) => create.mutate({ title, statusId: g.statusId })} />
                )}
              </div>
            </section>
          ))}
        </div>
        )}
      </section>

      {bulkMove && (
        <MoveDialog wid={wid} kind="task" what={`${selected.size} task(s)`} currentId={lid}
          note="Subtasks move with their tasks. Custom field values stay behind, since fields belong to a list."
          onClose={() => setBulkMove(false)}
          onMove={async (to) => {
            await Promise.all([...selected].map((id) => api.patchTask(id, { listId: to })));
            setSelected(new Set());
            if (taskId && selected.has(taskId)) openTask(null);
            reload();
          }} />
      )}
      {taskId && <TaskPanel key={taskId} taskId={taskId} wid={wid} statuses={d.statuses} canEdit={canEdit} onClose={() => openTask(null)} onChange={reload} />}
      {showAutomations && <AutomationsManager list={d} members={members.data?.members ?? []} onClose={() => setShowAutomations(false)} onChange={reload} />}
      {showFields && <FieldsManager list={d} onClose={() => setShowFields(false)} onChange={reload} />}
      {showImport && <ImportDialog list={d} wid={wid} onClose={() => setShowImport(false)} onDone={reload} />}
      {showTags && <TagsManager wid={wid} isAdmin={isAdmin} onClose={() => setShowTags(false)} onChange={reload} />}
      {showStatuses && <StatusEditor list={d} onClose={() => setShowStatuses(false)} onChange={reload} />}
    </div>
  );
}

/** Widths shared by the task rows and the column names above them. In a narrow space (task panel open) priority makes way for the title. */
const COL = { status: "w-28 shrink-0 @2xl:w-32", priority: "hidden w-20 shrink-0 @2xl:block", people: "w-16 shrink-0 @2xl:w-20", due: "w-20 shrink-0 text-right @2xl:w-24" };

function GroupPill({ label, color, count }: { label: string; color: string; count: number }) {
  return (
    <h2 className="tint tint-ink inline-flex min-w-0 shrink-0 items-center gap-2 rounded-full py-1 pr-1.5 pl-2.5 text-xs font-semibold" style={colorVar(color)}>
      <span className="fill h-2 w-2 shrink-0 rounded-full" aria-hidden="true" /><span className="truncate">{label}</span>
      <span className="min-w-5 rounded-full bg-surface-container-lowest/80 px-1.5 text-center text-[11px] leading-[18px] tabular-nums">{count}</span>
    </h2>
  );
}

function QuickAdd({ onAdd, slim = false }: { onAdd: (title: string) => void; slim?: boolean }) {
  const [v, setV] = useState("");
  return (
    <form className={slim ? "min-w-0 flex-1" : "border-t border-outline-variant"} onSubmit={(e) => { e.preventDefault(); if (v.trim()) { onAdd(v.trim()); setV(""); } }}>
      <input className="w-full rounded-b-panel bg-transparent px-3 py-2 text-sm outline-none placeholder:text-on-surface-variant hover:placeholder:text-primary focus:bg-surface-container-low sm:px-4 pointer-coarse:min-h-11" placeholder="+ Add task" value={v}
        onChange={(e) => setV(e.target.value)} aria-label="Add task to this status" />
    </form>
  );
}

function TaskRow(p: {
  task: Task; selected: boolean; canEdit: boolean; active: boolean; status?: import("@team-pm/shared").Status;
  statuses: import("@team-pm/shared").Status[]; names: Map<string, string>; tagsById: Map<string, import("@team-pm/shared").Tag>;
  onSelect: () => void; onOpen: () => void; onStatus: (id: string) => void;
}) {
  const t = p.task;
  return (
    <div className={`flex min-h-11 flex-wrap items-center sm:flex-nowrap gap-x-3 gap-y-1 border-b border-outline-variant px-3 py-1.5 text-sm transition-colors duration-100 last:border-0 sm:px-4 ${p.active ? "bg-secondary-container text-on-secondary-container" : "hover:bg-surface-container-low"}`}>
      {p.canEdit && <input type="checkbox" className="h-4 w-4 accent-primary" checked={p.selected} onChange={p.onSelect} aria-label={`Select ${t.title}`} />}
      <button className="min-w-0 flex-1 basis-[10rem] break-words text-left sm:truncate pointer-coarse:py-2" onClick={p.onOpen}>
        <span className={t.completedAt || t.standing === "closed" ? "text-on-surface-variant line-through" : p.active ? "font-medium" : ""}>{t.title}</span>
        {t.subtaskCount > 0 && <span className="ml-2 hidden items-center gap-0.5 align-middle font-mono text-[11px] text-slate-500 tabular-nums sm:inline-flex" title="Subtasks done"><Icon name="subdirectory_arrow_right" size={13} />{t.subtaskDone}/{t.subtaskCount}</span>}
        {t.blockedCount > 0 && <span className="chip ml-2 bg-error-container align-middle text-on-error-container" title="Waiting on other tasks"><Icon name="lock" size={12} />Blocked</span>}
        {t.attachmentCount > 0 && <span className="ml-2 inline-flex items-center gap-0.5 align-middle text-xs text-slate-500" title={`${t.attachmentCount} attachment(s)`} aria-label={`${t.attachmentCount} attachments`}><Icon name="attach_file" size={13} />{t.attachmentCount}</span>}
        {t.recurrence && <span className="ml-2 inline-flex align-middle text-slate-500" title={`Repeats ${describeRepeat(t)}`} aria-label={`Repeats ${describeRepeat(t)}`}><Icon name="repeat" size={13} /></span>}
        <ReasonLine info={t.state} className="mt-0.5" />
      </button>
      {/* Phones: one quiet line of facts under the title (status is changed from the task panel or Board). */}
      <button type="button" tabIndex={-1} aria-hidden="true" onClick={p.onOpen} className="flex basis-full items-center gap-2 pl-6 text-left text-xs text-on-surface-variant sm:hidden">
        <span className="min-w-0 flex-1 truncate tabular-nums">
          {[p.status?.name,
            t.priority !== "none" ? t.priority[0].toUpperCase() + t.priority.slice(1) : "",
            t.dueDate && !t.completedAt && !t.standing && !isOverdue(t) ? dueLabel(t.dueDate) : "",
            t.subtaskCount ? `${t.subtaskDone}/${t.subtaskCount} subtasks` : ""].filter(Boolean).join(" · ")}
        </span>
        {isOverdue(t) && <DueDate task={t} />}
        <AvatarStack ids={t.assigneeIds} names={p.names} />
      </button>
      <span className="hidden sm:contents">
      {t.tagIds.length > 0 && <span className="hidden @3xl:block"><TagChips ids={t.tagIds} byId={p.tagsById} max={2} /></span>}
      <span className={COL.status}>{p.canEdit ? <StatusSelect statuses={p.statuses} value={t.statusId} onChange={p.onStatus} label={`Status of ${t.title}`} /> : <StatusChip status={p.status} />}</span>
      <span className={COL.priority}><PriorityChip priority={t.priority as Priority} /></span>
      <span className={COL.people}><AvatarStack ids={t.assigneeIds} names={p.names} /></span>
      <span className={COL.due}><DueDate task={t} /></span>
      </span>
    </div>
  );
}
