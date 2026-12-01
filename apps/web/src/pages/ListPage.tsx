import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PRIORITIES, type ListDetail, type Priority, type Task, type ViewConfig } from "@team-pm/shared";
import AutomationsManager from "../components/AutomationsManager";
import CalendarView from "../components/CalendarView";
import TimelineView from "../components/TimelineView";
import TableView from "../components/TableView";
import { TagsManager } from "../components/Tags";
import ImportDialog from "../components/ImportDialog";
import { useTags } from "../hooks";
import { downloadBlob, listFileName, listToCsv } from "../exportCsv";
import FieldsManager from "../components/FieldsManager";
import FilterBar from "../components/FilterBar";
import { EMPTY_FILTER, applyFilters } from "../components/filters";
import { useAuth } from "../auth";
import Board from "../components/Board";
import { api } from "../api";
import { Avatar, PRIORITY_STYLE, StatusChip, TagChips, formatDate, isOverdue, useRole } from "../components/shared";
import TaskPanel from "../components/TaskPanel";
import StatusEditor from "../components/StatusEditor";

type GroupBy = "status" | "assignee" | "priority";

export default function ListPage() {
  const { wid = "", lid = "" } = useParams();
  const [params, setParams] = useSearchParams();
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
  const { user } = useAuth();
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
        <header className="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b border-slate-200 bg-slate-50/95 px-3 py-3 backdrop-blur sm:px-6">
          <h1 className="mr-auto text-xl font-semibold">{d.list.name}</h1>
          <div className="flex rounded-md bg-slate-200 p-0.5 text-sm" role="tablist" aria-label="View">
            {(["list", "board", "table", "calendar", "timeline"] as const).map((v) => (
              <button key={v} role="tab" aria-selected={view === v} onClick={() => setView(v)}
                className={`rounded px-3 py-1 capitalize pointer-coarse:py-2.5 ${view === v ? "bg-white font-medium shadow-sm" : "text-slate-600"}`}>{v}</button>
            ))}
          </div>
          {view === "list" && (
            <label className="flex items-center gap-2 text-sm text-slate-600">Group by
              <select className="input w-32" value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupBy)}>
                <option value="status">Status</option><option value="assignee">Assignee</option><option value="priority">Priority</option>
              </select>
            </label>
          )}
          {(role === "owner" || role === "admin") && <button className="btn-ghost" onClick={() => setShowStatuses(true)}>Statuses</button>}
          {(role === "owner" || role === "admin") && <button className="btn-ghost" onClick={() => setShowFields(true)}>Fields</button>}
          {(role === "owner" || role === "admin") && <button className="btn-ghost" onClick={() => setShowAutomations(true)}>Automations{d.automations.length ? ` (${d.automations.length})` : ""}</button>}
          {(role === "owner" || role === "admin") && <button className="btn-ghost" onClick={async () => {
            const tname = window.prompt("Template name", d.list.name)?.trim();
            if (!tname) return;
            try { const r = await api.saveTemplate(lid, tname); qc.invalidateQueries({ queryKey: ["templates", wid] }); window.alert(`Saved template "${tname}" with ${r.taskCount} task(s). Use it from the space menu (the copy icon next to a space).`); }
            catch (e) { setError((e as Error).message); }
          }}>Save as template</button>}
          {canEdit && <button className="btn-ghost" onClick={() => setShowImport(true)}>Import</button>}
          {role !== "guest" && (
            <button className="btn-ghost" disabled={!filtered.length} title={`Download the ${filtered.length} task${filtered.length === 1 ? "" : "s"} shown here as a CSV file`}
              onClick={() => {
                downloadBlob(new Blob([listToCsv(d, filtered, memberName, new Map(tags.map((t) => [t.id, t.name])))], { type: "text/csv;charset=utf-8" }), listFileName(d.list.name));
                if (d.truncated) setError(`Only the first ${d.tasks.length} of ${d.total} tasks are in this list view, so the file has those.`);
              }}>Export</button>
          )}
          {canEdit && (
            <form className="flex gap-2" onSubmit={(e) => {
              e.preventDefault();
              const el = addRef.current!;
              if (el.value.trim()) { create.mutate({ title: el.value.trim() }); el.value = ""; }
            }}>
              <input ref={addRef} className="input w-full sm:w-56" placeholder="Add task (press C)" aria-label="New task title" />
              <button className="btn-primary">Add</button>
            </form>
          )}
        </header>
        <FilterBar filter={filter} onChange={setFilter} statuses={d.statuses} members={members.data?.members ?? []} tags={tags} onManageTags={role === "guest" ? undefined : () => setShowTags(true)} views={d.views}
          currentUserId={user?.id} isAdmin={role === "owner" || role === "admin"} canSave={canEdit}
          onSave={(name, shared) => saveView.mutate({ name, shared })} onDeleteView={(id) => removeView.mutate(id)} />

        {d.list.archived && (
          <div role="status" className="mx-3 mt-3 sm:mx-6 flex flex-wrap items-center gap-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <span>This list is archived and read-only. It is hidden from the sidebar, search, My Tasks and the dashboard.</span>
            {isAdmin ? <button className="btn-ghost ml-auto bg-white" disabled={restoreList.isPending} onClick={() => restoreList.mutate()}>Restore list</button> : <span className="ml-auto text-xs">Ask an admin to restore it.</span>}
          </div>
        )}
        {error && <p role="alert" className="mx-3 mt-3 sm:mx-6 text-sm text-red-600">{error}</p>}
        {d.truncated && (
          <p role="status" className="mx-3 mt-3 sm:mx-6 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
            Showing the first {d.tasks.length} of {d.total} tasks in this list. Archive or move finished work into another list to see the rest.
          </p>
        )}

        {selected.size > 0 && canEdit && (
          <div className="sticky top-[57px] z-10 mx-3 mt-3 sm:mx-6 flex flex-wrap items-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 text-sm text-white">
            <strong>{selected.size} selected</strong>
            <select className="rounded bg-white/15 px-2 py-1" defaultValue="" onChange={(e) => e.target.value && bulk({ statusId: e.target.value })} aria-label="Set status">
              <option value="" disabled>Set status…</option>{d.statuses.map((s) => <option className="text-black" key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <select className="rounded bg-white/15 px-2 py-1" defaultValue="" onChange={(e) => e.target.value && bulk({ assigneeIds: e.target.value === "none" ? [] : [e.target.value] })} aria-label="Set assignee">
              <option value="" disabled>Assign…</option><option className="text-black" value="none">Unassigned</option>
              {members.data?.members.map((m) => <option className="text-black" key={m.userId} value={m.userId}>{m.name}</option>)}
            </select>
            {tags.length > 0 && (
              <select className="rounded bg-white/15 px-2 py-1" defaultValue="" aria-label="Add tag" onChange={(e) => { if (e.target.value) { addTagToSelected(e.target.value); e.target.value = ""; } }}>
                <option value="" disabled>Add tag…</option>{tags.map((g) => <option className="text-black" key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            )}
            <input type="date" className="rounded bg-white/15 px-2 py-1" aria-label="Set due date" onChange={(e) => e.target.value && bulk({ dueDate: e.target.value })} />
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
        <div className="space-y-6 p-3 sm:p-6">
          {groups.map((g) => (
            <div key={g.key}>
              <div className="mb-2 flex items-center gap-2 text-sm font-semibold">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: g.color }} />{g.label}
                <span className="font-normal text-slate-500">{g.tasks.length}</span>
              </div>
              <div className="overflow-hidden rounded-lg bg-white ring-1 ring-slate-200">
                {g.tasks.length === 0 && <div className="px-4 py-3 text-sm text-slate-400">No tasks</div>}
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
            </div>
          ))}
        </div>
        )}
      </section>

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
    <form className="border-t border-slate-100" onSubmit={(e) => { e.preventDefault(); if (v.trim()) { onAdd(v.trim()); setV(""); } }}>
      <input className="w-full bg-transparent px-4 py-2 text-sm outline-none placeholder:text-slate-400 focus:bg-slate-50" placeholder="+ Add task" value={v}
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
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-100 px-3 py-2 text-sm last:border-0 sm:px-4 ${p.active ? "bg-indigo-50" : "hover:bg-slate-50"}`}>
      {p.canEdit && <input type="checkbox" checked={p.selected} onChange={p.onSelect} aria-label={`Select ${t.title}`} />}
      <button className="min-w-0 flex-1 basis-[10rem] break-words text-left sm:truncate pointer-coarse:py-2" onClick={p.onOpen}>
        <span className={t.completedAt ? "text-slate-400 line-through" : ""}>{t.title}</span>
        {t.subtaskCount > 0 && <span className="ml-2 text-xs text-slate-500">{t.subtaskDone}/{t.subtaskCount}</span>}
        {t.blockedCount > 0 && <span className="chip ml-2 bg-red-50 text-red-700" title="Waiting on other tasks">Blocked</span>}
        {t.attachmentCount > 0 && <span className="ml-2 text-xs text-slate-500" title={`${t.attachmentCount} attachment(s)`} aria-label={`${t.attachmentCount} attachments`}>{"\u{1F4CE}"} {t.attachmentCount}</span>}
        {t.recurrence && <span className="ml-2 text-xs text-slate-500" title={`Repeats ${t.recurrence}`}>↻</span>}
      </button>
      {t.tagIds.length > 0 && <TagChips ids={t.tagIds} byId={p.tagsById} max={2} />}
      {p.canEdit ? (
        <select className="rounded border border-transparent bg-transparent text-xs hover:border-slate-300 pointer-coarse:min-h-10 pointer-coarse:border-slate-300 pointer-coarse:text-sm" value={t.statusId} onChange={(e) => p.onStatus(e.target.value)} aria-label="Status">
          {p.statuses.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      ) : <StatusChip status={p.status} />}
      {t.priority !== "none" && <span className={`chip ${PRIORITY_STYLE[t.priority as Priority]}`}>{t.priority}</span>}
      <div className="flex -space-x-1 sm:w-16">{t.assigneeIds.slice(0, 3).map((id) => <Avatar key={id} name={p.names.get(id) ?? "?"} />)}</div>
      <span className={`text-xs sm:w-14 sm:text-right ${isOverdue(t) ? "font-semibold text-red-600" : "text-slate-500"}`}>{formatDate(t.dueDate)}</span>
    </div>
  );
}
