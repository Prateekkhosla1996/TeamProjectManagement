import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PRIORITIES, type ListDetail, type Priority, type Task, type ViewConfig, describeRepeat } from "@team-pm/shared";
import AutomationsManager from "../components/AutomationsManager";
import CalendarView from "../components/CalendarView";
import TimelineView from "../components/TimelineView";
import TableView from "../components/TableView";
import { TagsManager } from "../components/Tags";
import ImportDialog from "../components/ImportDialog";
import MoveDialog from "../components/MoveDialog";
import { useTags } from "../hooks";
import { downloadBlob, listFileName, listToCsv } from "../exportCsv";
import FieldsManager from "../components/FieldsManager";
import FilterBar from "../components/FilterBar";
import { EMPTY_FILTER, applyFilters } from "../components/filters";
import { useAuth } from "../auth";
import Board from "../components/Board";
import { api } from "../api";
import { Avatar, Icon, PriorityChip, StatusChip, TagChips, formatDate, isOverdue, useRole } from "../components/shared";
import type { IconName } from "../icons";
import Menu from "../components/Menu";

const VIEWS: { id: "list" | "board" | "table" | "calendar" | "timeline"; label: string; icon: IconName }[] = [
  { id: "list", label: "List", icon: "format_list_bulleted" },
  { id: "board", label: "Board", icon: "view_kanban" },
  { id: "table", label: "Table", icon: "table_chart" },
  { id: "calendar", label: "Calendar", icon: "calendar_today" },
  { id: "timeline", label: "Timeline", icon: "timeline" },
];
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
  type ViewName = "list" | "board" | "table" | "calendar" | "timeline";
  const view: ViewName = viewParam === "board" || viewParam === "table" || viewParam === "calendar" || viewParam === "timeline" ? viewParam : "list";
  const openTask = (id: string | null) =>
    setParams((p) => { const n = new URLSearchParams(p); if (id) n.set("task", id); else n.delete("task"); return n; });
  const setView = (v: ViewName) =>
    setParams((p) => { const n = new URLSearchParams(p); if (v !== "list") n.set("view", v); else n.delete("view"); return n; });

  const list = useQuery({ queryKey: ["list", lid], queryFn: () => api.list(lid) });
  const archived = !!list.data?.list.archived;
  const canEdit = role !== "guest" && !archived; // an archived list is read-only until an admin restores it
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
  const reload = () => { qc.invalidateQueries({ queryKey: ["list", lid] }); qc.invalidateQueries({ queryKey: ["my-tasks"] }); qc.invalidateQueries({ queryKey: ["task"] }); };
  const onErr = (e: Error) => setError(e.message);
  const create = useMutation({ mutationFn: (b: object) => api.createTask(lid, b), onSuccess: reload, onError: onErr });
  const patch = useMutation({ mutationFn: (v: { id: string; b: object }) => api.patchTask(v.id, v.b), onSuccess: reload, onError: onErr });
  // Board drag-and-drop: update the cache immediately, roll back if the server rejects it.
  const move = useMutation({
    mutationFn: (v: { id: string; statusId: string; position: number }) => api.patchTask(v.id, { statusId: v.statusId, position: v.position }),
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

  const filtered = useMemo(() => applyFilters(list.data?.tasks ?? [], filter), [list.data, filter]);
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

  if (list.isLoading) return <div className="p-6 text-slate-500">Loading…</div>;
  if (list.error) return <div className="p-6 text-red-600">{(list.error as Error).message}</div>;
  const d = list.data!;

  /** Warn before finishing a task that still has unfinished blockers. */
  const confirmUnblocked = (taskId: string, statusId: string) => {
    const task = d.tasks.find((x) => x.id === taskId);
    const done = d.statuses.find((s) => s.id === statusId)?.category === "done";
    return !(task && done && !task.completedAt && task.blockedCount > 0)
      || confirm(`"${task.title}" is still blocked by ${task.blockedCount} unfinished task(s). Mark it done anyway?`);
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
        <div className="top-0 z-10 md:sticky">
        <header className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 border-b border-outline-variant/80 bg-surface-container-lowest/85 px-3 py-2.5 backdrop-blur-md sm:px-6">
          <span className="icon-tile h-8 w-8 bg-primary-container text-primary"><Icon name="format_list_bulleted" size={18} /></span>
          <h1 className="mr-auto min-w-0 truncate text-headline-md text-on-surface">{d.list.name}</h1>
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
              <button className="btn-primary shrink-0" title="Add task (press C to start typing)"><Icon name="add" />Add task<kbd className="hidden rounded-sm bg-on-primary-container px-1 py-0.5 font-mono text-[11px] leading-[14px] sm:inline">C</kbd></button>
            </form>
          )}
        </header>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant bg-surface-container-lowest px-3 py-1.5 sm:px-5">
          <div className="-mx-1 max-w-full overflow-x-auto px-1">
            <div className="inline-flex items-center gap-0.5 rounded-full bg-surface-container p-0.5" role="tablist" aria-label="View">
              {VIEWS.map((v) => (
                <button key={v.id} role="tab" aria-selected={view === v.id} onClick={() => setView(v.id)}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition-colors duration-100 pointer-coarse:min-h-10 ${view === v.id ? "bg-surface-container-lowest text-on-surface ring-1 ring-outline-variant" : "text-on-surface-variant hover:text-on-surface"}`}>
                  <Icon name={v.icon} size={14} />{v.label}
                </button>
              ))}
            </div>
          </div>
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
        {error && <p role="alert" className="mx-3 mt-3 sm:mx-5 text-sm text-red-600">{error}</p>}
        {d.truncated && (
          <p role="status" className="mx-3 mt-3 sm:mx-5 rounded-panel bg-warning-container px-3 py-2 text-sm text-on-warning-container">
            Showing the first {d.tasks.length} of {d.total} tasks in this list. Archive or move finished work into another list to see the rest.
          </p>
        )}

        {selected.size > 0 && canEdit && (
          <div className="sticky top-2 z-20 mx-3 mt-3 flex flex-wrap items-center gap-2 rounded-panel bg-inverse-surface px-3 py-2 text-sm text-inverse-on-surface shadow-lg sm:mx-5">
            <strong>{selected.size} selected</strong>
            <select className="rounded bg-white/15 px-2 py-1" defaultValue="" onChange={(e) => e.target.value && bulk({ statusId: e.target.value })} aria-label="Set status">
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
            onMove={(id, statusId, position) => { if (confirmUnblocked(id, statusId)) move.mutate({ id, statusId, position }); }} />
        ) : view === "table" ? (
          <TableView key={lid} storageKey={lid} tasks={filtered} statuses={d.statuses} names={memberName} tagsById={tagsById} fields={d.fields} values={d.values} canEdit={canEdit}
            activeId={taskId} selected={selected} onToggle={toggle}
            onToggleAll={(ids, on) => setSelected((s) => { const n = new Set(s); ids.forEach((id) => (on ? n.add(id) : n.delete(id))); return n; })}
            onOpen={openTask} onAdd={(title) => create.mutate({ title })}
            onStatus={(id, statusId) => { if (confirmUnblocked(id, statusId)) patch.mutate({ id, b: { statusId } }); }}
            onPriority={(id, priority) => patch.mutate({ id, b: { priority } })} />
        ) : view === "timeline" ? (
          <TimelineView tasks={filtered} deps={d.deps} statuses={d.statuses} canEdit={canEdit} activeId={taskId} onOpen={openTask}
            onReschedule={(id, startDate, dueDate) => timelineMove.mutate({ id, startDate, dueDate })} />
        ) : view === "calendar" ? (
          <CalendarView tasks={filtered} canEdit={canEdit} activeId={taskId} onOpen={openTask} onReschedule={(id, date) => reschedule.mutate({ id, date })} />
        ) : (
        <div className="flex flex-col gap-4 p-3 sm:p-5">
          {groups.map((g) => (
            <section key={g.key} aria-label={`${g.label}, ${g.tasks.length} task${g.tasks.length === 1 ? "" : "s"}`} className="flex flex-col gap-1">
              <div className="flex items-center gap-2 px-1">
                <span className="h-2.5 w-2.5 rounded-full ring-4" style={{ background: g.color, ["--tw-ring-color" as string]: g.color + "22" }} aria-hidden="true" />
                <h2 className="text-sm font-semibold text-on-surface">{g.label}</h2>
                <span className="rounded-full bg-surface-container-low px-2 ring-1 ring-outline-variant/70 py-0.5 font-mono text-[11px] leading-[14px] font-medium text-on-surface-variant tabular-nums">{g.tasks.length}</span>
              </div>
              <div className="card overflow-hidden">
                {g.tasks.length === 0 && <div className="flex items-center gap-2 px-4 py-3 text-sm text-slate-400"><Icon name="check" size={14} />No tasks here</div>}
                {g.tasks.map((t) => (
                  <TaskRow key={t.id} task={t} selected={selected.has(t.id)} canEdit={canEdit}
                    onSelect={() => toggle(t.id)} onOpen={() => openTask(t.id)} active={t.id === taskId}
                    status={statusById.get(t.statusId)} statuses={d.statuses} names={memberName} tagsById={tagsById}
                    onStatus={(statusId) => { if (confirmUnblocked(t.id, statusId)) patch.mutate({ id: t.id, b: { statusId } }); }} />
                ))}
                {canEdit && groupBy === "status" && (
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

function QuickAdd({ onAdd }: { onAdd: (title: string) => void }) {
  const [v, setV] = useState("");
  return (
    <form className="border-t border-outline-variant" onSubmit={(e) => { e.preventDefault(); if (v.trim()) { onAdd(v.trim()); setV(""); } }}>
      <input className="w-full bg-transparent px-3 py-2 text-sm outline-none placeholder:text-on-surface-variant hover:placeholder:text-primary focus:bg-surface-container-low sm:px-4 pointer-coarse:min-h-11" placeholder="+ Add task" value={v}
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
    <div className={`flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 border-b border-outline-variant px-3 py-1.5 text-sm transition-colors duration-100 last:border-0 sm:px-4 ${p.active ? "bg-secondary-container text-on-secondary-container" : "hover:bg-surface-container-low"}`}>
      {p.canEdit && <input type="checkbox" className="h-4 w-4 accent-primary" checked={p.selected} onChange={p.onSelect} aria-label={`Select ${t.title}`} />}
      <button className="min-w-0 flex-1 basis-[10rem] break-words text-left sm:truncate pointer-coarse:py-2" onClick={p.onOpen}>
        <span className={t.completedAt ? "text-on-surface-variant line-through" : p.active ? "font-medium" : ""}>{t.title}</span>
        {t.subtaskCount > 0 && <span className="ml-2 hidden items-center gap-0.5 align-middle font-mono text-[11px] text-slate-500 tabular-nums sm:inline-flex" title="Subtasks done"><Icon name="subdirectory_arrow_right" size={13} />{t.subtaskDone}/{t.subtaskCount}</span>}
        {t.blockedCount > 0 && <span className="chip ml-2 bg-error-container align-middle text-on-error-container" title="Waiting on other tasks"><Icon name="lock" size={12} />Blocked</span>}
        {t.attachmentCount > 0 && <span className="ml-2 inline-flex items-center gap-0.5 align-middle text-xs text-slate-500" title={`${t.attachmentCount} attachment(s)`} aria-label={`${t.attachmentCount} attachments`}><Icon name="attach_file" size={13} />{t.attachmentCount}</span>}
        {t.recurrence && <span className="ml-2 inline-flex align-middle text-slate-500" title={`Repeats ${describeRepeat(t)}`} aria-label={`Repeats ${describeRepeat(t)}`}><Icon name="repeat" size={13} /></span>}
      </button>
      {/* Phones: one quiet line of facts under the title (status is changed from the task panel or Board). */}
      <button type="button" tabIndex={-1} aria-hidden="true" onClick={p.onOpen} className="flex basis-full items-center gap-2 pl-6 text-left text-xs text-on-surface-variant sm:hidden">
        <span className="min-w-0 flex-1 truncate tabular-nums">
          {[p.status?.name,
            t.priority !== "none" ? t.priority[0].toUpperCase() + t.priority.slice(1) : "",
            t.dueDate ? (isOverdue(t) ? `Overdue ${formatDate(t.dueDate)}` : formatDate(t.dueDate)) : "",
            t.subtaskCount ? `${t.subtaskDone}/${t.subtaskCount} subtasks` : ""].filter(Boolean).join(" · ")}
        </span>
        <span className="flex -space-x-1">{t.assigneeIds.slice(0, 3).map((id) => <Avatar key={id} name={p.names.get(id) ?? "?"} />)}</span>
      </button>
      <span className="hidden sm:contents">
      {t.tagIds.length > 0 && <TagChips ids={t.tagIds} byId={p.tagsById} max={2} />}
      {p.canEdit ? (
        <select className="rounded-md border border-transparent bg-transparent px-1 py-0.5 text-xs text-on-surface-variant hover:border-outline-variant hover:bg-surface-container-lowest pointer-coarse:min-h-10 pointer-coarse:border-slate-300 pointer-coarse:text-sm" value={t.statusId} onChange={(e) => p.onStatus(e.target.value)} aria-label="Status">
          {p.statuses.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      ) : <StatusChip status={p.status} />}
      <span className="sm:w-16 sm:text-center"><PriorityChip priority={t.priority as Priority} /></span>
      <div className="flex -space-x-1 sm:w-16">{t.assigneeIds.slice(0, 3).map((id) => <Avatar key={id} name={p.names.get(id) ?? "?"} />)}</div>
      <span className={`text-xs tabular-nums sm:w-14 sm:text-right ${isOverdue(t) ? "font-semibold text-error" : "text-on-surface-variant"}`}>{formatDate(t.dueDate)}</span>
      </span>
    </div>
  );
}
