import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PRIORITIES, STATE_LABEL, isTaskState, type Status } from "@team-pm/shared";
import { api } from "../api";
import { useAuth } from "../auth";
import Comments from "./Comments";
import { TagField, TagsManager } from "./Tags";
import { Icon, LoadError, SpaceTile, colorVar } from "./shared";
import MoveDialog from "./MoveDialog";
import { ReasonLine, askReason, statusChange } from "./ReasonDialog";
import { ActivitySection, AttachmentsSection, DependenciesSection, DocsSection, FieldsSection, ScheduleSection, TimeSection } from "./TaskExtras";

interface Props {
  taskId: string;
  wid: string;
  statuses: Status[];
  canEdit: boolean;
  onClose: () => void;
  onChange: () => void;
}

export default function TaskPanel({ taskId, wid, statuses, canEdit, onClose, onChange }: Props) {
  const qc = useQueryClient();
  const { workspaces } = useAuth();
  const myRole = workspaces.find((w) => w.id === wid)?.role;
  const isAdmin = myRole === "owner" || myRole === "admin";
  const [, setParams] = useSearchParams();
  const detail = useQuery({ queryKey: ["task", taskId], queryFn: () => api.task(taskId) });
  const members = useQuery({ queryKey: ["members", wid], queryFn: () => api.members(wid) });
  // The list query is shared with the list page; it supplies custom field definitions and sibling tasks.
  const listQ = useQuery({ queryKey: ["list", detail.data?.task.listId], queryFn: () => api.list(detail.data!.task.listId), enabled: !!detail.data });
  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");
  const [error, setError] = useState("");
  const [sub, setSub] = useState("");
  const [item, setItem] = useState("");
  const [tab, setTab] = useState<"subtasks" | "checklist" | "time" | "files" | "fields">("subtasks");
  const [manageTags, setManageTags] = useState(false);
  const [newName, setNewName] = useState<string | null>(null);
  const [newBy, setNewBy] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const tree = useQuery({ queryKey: ["tree", wid], queryFn: () => api.tree(wid) });
  const task = detail.data?.task;

  // Adopt changes from teammates, but never overwrite words this person is in the middle of typing.
  const synced = useRef({ id: "", title: "", desc: "" });
  useEffect(() => {
    if (!task) return;
    const s = synced.current;
    if (s.id !== task.id) { setTitle(task.title); setDesc(task.description); }
    else {
      if (title === s.title) setTitle(task.title);
      if (desc === s.desc) setDesc(task.description);
    }
    synced.current = { id: task.id, title: task.title, desc: task.description };
  }, [task?.id, task?.updatedAt]); // eslint-disable-line

  const done = () => { qc.invalidateQueries({ queryKey: ["task", taskId] }); onChange(); };
  const fail = (e: Error) => setError(e.message);
  const patch = useMutation({ mutationFn: (b: object) => api.patchTask(taskId, b), onSuccess: done, onError: fail });
  const addSub = useMutation({
    mutationFn: (t: string) => api.createTask(task!.listId, { title: t, parentId: taskId }),
    onSuccess: () => { setSub(""); done(); }, onError: fail,
  });
  const addItem = useMutation({ mutationFn: (t: string) => api.addChecklist(taskId, t), onSuccess: () => { setItem(""); done(); }, onError: fail });
  const patchItem = useMutation({ mutationFn: (v: { id: string; b: object }) => api.patchChecklist(v.id, v.b), onSuccess: done, onError: fail });
  const delItem = useMutation({ mutationFn: (id: string) => api.deleteChecklist(id), onSuccess: done, onError: fail });
  const del = useMutation({ mutationFn: () => api.deleteTask(taskId), onSuccess: () => { onChange(); onClose(); }, onError: fail });
  // A new assignee name: reuse anyone already called that, otherwise add a name-only person, then assign them.
  const addName = useMutation({
    mutationFn: async (name: string) => {
      const existing = members.data?.members.find((m) => m.role !== "guest" && m.name.trim().toLowerCase() === name.toLowerCase());
      const id = existing?.userId ?? (await api.addPerson(wid, name)).userId;
      const ids = task!.assigneeIds.includes(id) ? task!.assigneeIds : [...task!.assigneeIds, id];
      await api.patchTask(taskId, { assigneeIds: ids });
    },
    onSuccess: () => { setNewName(null); qc.invalidateQueries({ queryKey: ["members", wid] }); done(); },
    onError: fail,
  });

  // "Assigned by" a new name: reuse anyone already called that, otherwise add a name-only person.
  const addBy = useMutation({
    mutationFn: async (name: string) => {
      const existing = members.data?.members.find((m) => m.role !== "guest" && m.name.trim().toLowerCase() === name.toLowerCase());
      const id = existing?.userId ?? (await api.addPerson(wid, name)).userId;
      await api.patchTask(taskId, { assignedById: id });
    },
    onSuccess: () => { setNewBy(null); qc.invalidateQueries({ queryKey: ["members", wid] }); done(); },
    onError: fail,
  });

  if (!task && detail.error) return <aside aria-label="Task details" className="fixed inset-0 z-30 w-full bg-surface-container-lowest p-4 lg:static lg:z-auto lg:w-[26rem] lg:shrink-0 lg:border-l lg:border-outline-variant"><div className="mb-3 flex justify-end"><button className="btn-ghost !px-2" onClick={onClose} aria-label="Close panel"><Icon name="close" size={18} /></button></div><LoadError error={detail.error} onRetry={() => detail.refetch()} /></aside>;
  if (!task) return <aside className="fixed inset-0 z-30 w-full bg-surface-container-lowest p-6 text-slate-500 lg:static lg:z-auto lg:w-[26rem] lg:shrink-0 lg:border-l lg:border-outline-variant"><span role="status" aria-label="Loading" className="flex flex-col gap-4"><span className="skeleton h-4 w-32" /><span className="skeleton h-7 w-4/5" /><span className="skeleton h-24" /><span className="skeleton h-32" /></span></aside>;
  const d = detail.data!;
  const ro = !canEdit;
  const toggleAssignee = (id: string) =>
    patch.mutate({ assigneeIds: task.assigneeIds.includes(id) ? task.assigneeIds.filter((x) => x !== id) : [...task.assigneeIds, id] });
  const checkDone = d.checklist.filter((c) => c.done).length;

  const label = "mb-1 flex items-center gap-1 text-label-sm text-on-surface-variant [&>svg]:text-slate-400";
  const space = tree.data?.spaces.find((s) => s.lists.some((l) => l.id === task.listId));
  const where = space ? `${space.name} / ${space.lists.find((l) => l.id === task.listId)!.name}` : null;
  const TABS = [
    { id: "subtasks", icon: "subdirectory_arrow_right", label: "Subtasks", count: d.subtasks.length ? `${task.subtaskDone}/${task.subtaskCount}` : "" },
    { id: "checklist", icon: "done_all", label: "Checklist", count: d.checklist.length ? `${checkDone}/${d.checklist.length}` : "" },
    { id: "time", icon: "timer", label: "Time", count: "" },
    { id: "files", icon: "attach_file", label: "Files", count: d.attachments.length + d.docs.length ? String(d.attachments.length + d.docs.length) : "" },
    { id: "fields", icon: "tune", label: "Fields", count: "" },
  ] as const;

  return (
    <aside className="fixed inset-0 z-30 flex w-full flex-col overflow-y-auto bg-surface-container-lowest lg:static lg:z-auto lg:w-[26rem] lg:shrink-0 lg:border-l lg:border-outline-variant" aria-label="Task details">
      <div className="flex items-center justify-between gap-2 px-4 pt-3">
        {task.parentId
          ? <button className="inline-flex items-center gap-1 text-xs font-medium text-secondary hover:underline pointer-coarse:min-h-11" onClick={() => setParams({ task: task.parentId! })}><Icon name="arrow_back" size={14} />Parent task</button>
          : <span className="flex min-w-0 items-center gap-2 text-xs font-medium text-on-surface-variant">{space && <SpaceTile space={space} />}<span className="truncate">{where ?? listQ.data?.list.name ?? "Task"}</span></span>}
        <span className="flex shrink-0 items-center">
          {!ro && <button className="btn-ghost !px-2" onClick={() => setMoving(true)} aria-label="Move to another list" title="Move to another list or space"><Icon name="drive_file_move" size={18} /><span className="hidden sm:inline">Move</span></button>}
          <button className="btn-ghost !px-2" onClick={onClose} aria-label="Close panel"><Icon name="close" size={18} /></button>
        </span>
        {moving && (
          <MoveDialog wid={wid} kind="task" what={`“${task.title}”`} currentId={task.listId}
            note={[
              task.parentId ? "This is a subtask: it will become a task of its own in the new list." : "",
              task.subtaskCount ? `Its ${task.subtaskCount} subtask(s) move with it.` : "",
              Object.keys(d.fieldValues).length ? "Custom field values stay behind, since fields belong to a list." : "",
              "If the new list has no status with the same name, the task gets that list's first status.",
            ].filter(Boolean).join(" ")}
            onClose={() => setMoving(false)}
            onMove={async (to) => {
              await api.patchTask(taskId, { listId: to });
              qc.invalidateQueries({ queryKey: ["list"] });
              qc.invalidateQueries({ queryKey: ["task", taskId] });
              onChange();
              // On a list page, follow the task to its new list; elsewhere (My Tasks) it stays where it is.
              if (location.pathname.includes("/l/")) navigate(`/w/${wid}/l/${to}?task=${taskId}`);
            }} />
        )}
      </div>

      <div className="flex flex-col gap-4 px-4 pb-6 pt-1">
        {error && <p role="alert" className="rounded-md bg-error-container px-2 py-1.5 text-sm text-on-error-container">{error}</p>}
        <textarea rows={1} className="field-sizing-content w-full resize-none rounded-md border border-transparent px-1 py-0.5 text-headline-md text-on-surface outline-none hover:border-outline-variant focus:border-secondary" value={title} readOnly={ro}
          onChange={(e) => setTitle(e.target.value.replace(/\n/g, ""))} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
          onBlur={() => title.trim() && title !== task.title && patch.mutate({ title: title.trim() })} aria-label="Title" />

        <div className="grid grid-cols-2 gap-3">
          <label className="min-w-0"><span className={label}><Icon name="check_circle" size={13} />Status</span>
          <span className="relative block" style={colorVar(statuses.find((s) => s.id === task.statusId)?.color ?? "#94a3b8")}><span className="fill pointer-events-none absolute top-1/2 left-3 h-2.5 w-2.5 -translate-y-1/2 rounded-full" aria-hidden="true" />
          <select className="input tint tint-ink !pl-7 font-medium [&>option]:bg-surface-container-lowest [&>option]:text-on-surface" disabled={ro} value={task.statusId} onChange={(e) => {
            const toDone = statuses.find((s) => s.id === e.target.value)?.category === "done";
            const open = d.blockedBy.filter((b) => !b.done).length;
            if (toDone && !task.completedAt && open > 0 && !confirm(`This task is still blocked by ${open} unfinished task(s). Mark it done anyway?`)) return;
            statusChange(e.target.value, [task]).then((b) => b && patch.mutate(b));
          }}>
            {statuses.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select></span></label>
          <label className="min-w-0"><span className={label}><Icon name="flag" size={13} />Priority</span>
          <select className="input" disabled={ro} value={task.priority} onChange={(e) => patch.mutate({ priority: e.target.value })}>
            {PRIORITIES.map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}
          </select></label>
          <label className="min-w-0"><span className={label}><Icon name="event" size={13} />Start date</span>
          <input type="date" className="input tabular-nums" disabled={ro} value={task.startDate ?? ""} onChange={(e) => patch.mutate({ startDate: e.target.value || null })} /></label>
          <label className="min-w-0"><span className={label}><Icon name="calendar_today" size={13} />Due date</span>
          <input type="date" className="input tabular-nums" disabled={ro} value={task.dueDate ?? ""} onChange={(e) => patch.mutate({ dueDate: e.target.value || null })} /></label>
        </div>
        {task.state && (
          <div className="-mt-1 flex items-start gap-2 rounded-panel bg-surface-container px-3 py-2">
            <ReasonLine info={task.state} wrap className="flex-1 !text-sm" />
            {!ro && <button type="button" className="shrink-0 text-xs font-medium text-secondary underline pointer-coarse:min-h-11" onClick={async () => {
              const s = task.state!;
              const b = await askReason({ state: s.state, what: task.title, current: s });
              if (b) patch.mutate({ statusId: s.state, ...b });
            }}>Change</button>}
          </div>
        )}
        {!task.state && task.standing && <p className="-mt-1 rounded-panel bg-surface-container px-3 py-2 text-xs text-on-surface-variant">{task.parentId ? "Its parent task or its project" : "Its project"} is {task.standing === "closed" ? "closed" : "on hold"}, so this is not counted as late and sends no reminders.</p>}
        <div className="grid grid-cols-[6rem_1fr] items-center gap-x-3 gap-y-2 text-sm empty:hidden">
          <ScheduleSection task={task} canEdit={canEdit} patch={(b) => patch.mutate(b)} openTask={(id) => setParams({ task: id })} />
        </div>
        <div>
          <span className={label}><Icon name="group" size={13} />Assignees</span>
          <div className="flex flex-wrap gap-1.5">
            {members.data?.members.filter((m) => m.role !== "guest").map((m) => {
              const on = task.assigneeIds.includes(m.userId);
              return (
                <button key={m.userId} disabled={ro} aria-pressed={on} onClick={() => toggleAssignee(m.userId)}
                  title={m.placeholder ? `${m.name} (name only, no account)` : undefined}
                  className={`chip border pointer-coarse:min-h-10 ${m.placeholder ? "border-dashed" : ""} ${on ? "border-secondary-container bg-secondary-container text-on-secondary-container" : "border-outline-variant bg-surface-container-lowest text-on-surface-variant hover:bg-surface-container-low"}`}>{on && <Icon name="check_circle" size={12} className="mr-1" />}{m.name}</button>
              );
            })}
            {!ro && myRole !== "guest" && (newName === null
              ? <button className="chip border border-dashed border-outline-variant text-on-surface-variant hover:bg-surface-container-low pointer-coarse:min-h-10" onClick={() => setNewName("")}
                  title="Assign someone who does not have an account"><Icon name="add" size={12} className="mr-0.5" />New name</button>
              : <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); if (newName.trim()) addName.mutate(newName.trim()); }}>
                  <input autoFocus className="input !h-7 !w-36 !py-0 text-xs" maxLength={80} placeholder="Name" aria-label="New assignee name" value={newName}
                    onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setNewName(null); } }} />
                  <button className="btn-primary !h-7 !px-2 text-xs" disabled={!newName.trim() || addName.isPending}>Add</button>
                  <button type="button" className="btn-ghost !h-7 !px-1.5" aria-label="Cancel" onClick={() => setNewName(null)}><Icon name="close" size={14} /></button>
                </form>)}
          </div>
          {newName !== null && <p className="mt-1 text-xs text-on-surface-variant">For someone without an account. They can't sign in or get notifications; an admin can merge the name into their account when they join.</p>}
        </div>

        <div>
          <label htmlFor="assigned-by" className={label}><Icon name="person" size={13} />Assigned by</label>
          {newBy === null ? (() => {
            // Admins, then name-only people. The current value is always offered, even if they are no longer one of those.
            const all = members.data?.members ?? [];
            const admins = all.filter((m) => !m.placeholder && (m.role === "owner" || m.role === "admin"));
            const names = all.filter((m) => m.placeholder);
            const known = new Set([...admins, ...names].map((m) => m.userId));
            return (
              <select id="assigned-by" className="input" disabled={ro} value={task.assignedById ?? ""} onChange={(e) => {
                if (e.target.value === "__new") setNewBy("");
                else patch.mutate({ assignedById: e.target.value || null });
              }}>
                <option value="">—</option>
                {task.assignedById && !known.has(task.assignedById) && <option value={task.assignedById}>{task.assignedByName ?? "Someone"}</option>}
                {admins.length > 0 && <optgroup label="Admins">{admins.map((m) => <option key={m.userId} value={m.userId}>{m.name}</option>)}</optgroup>}
                {names.length > 0 && <optgroup label="Names without an account">{names.map((m) => <option key={m.userId} value={m.userId}>{m.name}</option>)}</optgroup>}
                {myRole !== "guest" && <option value="__new">+ New name…</option>}
              </select>
            );
          })() : (
            <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); if (newBy.trim()) addBy.mutate(newBy.trim()); }}>
              <input id="assigned-by" autoFocus className="input" maxLength={80} placeholder="Name" aria-label="New name for Assigned by" value={newBy}
                onChange={(e) => setNewBy(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setNewBy(null); } }} />
              <button className="btn-primary" disabled={!newBy.trim() || addBy.isPending}>Add</button>
              <button type="button" className="btn-ghost !px-1.5" aria-label="Cancel" onClick={() => setNewBy(null)}><Icon name="close" size={16} /></button>
            </form>
          )}
          {newBy !== null && <p className="mt-1 text-xs text-on-surface-variant">For someone without an account. They're added as a name only; an admin can merge it into their account when they join.</p>}
        </div>

        <TagField wid={wid} tagIds={task.tagIds} canEdit={canEdit} onSet={(ids) => patch.mutate({ tagIds: ids })} onManage={ro ? undefined : () => setManageTags(true)} />

        <div>
          <label className={label} htmlFor="desc">Description</label>
          <textarea id="desc" className="input min-h-28 !bg-surface-container-low focus:!bg-surface-container-lowest" readOnly={ro} value={desc} placeholder="Add details…" onChange={(e) => setDesc(e.target.value)}
            onBlur={() => desc !== task.description && patch.mutate({ description: desc })} />
        </div>

        <div>
          <div role="tablist" aria-label="Task detail sections" className="flex gap-3 overflow-x-auto border-b border-outline-variant">
            {TABS.map((t) => (
              <button key={t.id} role="tab" id={`tp-tab-${t.id}`} aria-controls={`tp-panel-${t.id}`} aria-selected={tab === t.id} tabIndex={tab === t.id ? 0 : -1}
                onClick={() => setTab(t.id)}
                onKeyDown={(e) => {
                  if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
                  const i = TABS.findIndex((x) => x.id === tab);
                  const next = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length].id;
                  setTab(next); document.getElementById(`tp-tab-${next}`)?.focus();
                }}
                className={`-mb-px inline-flex shrink-0 items-center gap-1 border-b-2 pb-1.5 text-xs font-medium transition-colors duration-150 pointer-coarse:min-h-11 ${tab === t.id ? "border-primary text-on-surface" : "border-transparent text-on-surface-variant hover:text-on-surface"}`}>
                <Icon name={t.icon} size={14} className={tab === t.id ? "text-primary" : "text-slate-400"} />{t.label}{t.count && <span className="ml-1 font-mono text-[11px] text-on-surface-variant tabular-nums">{t.count}</span>}
              </button>
            ))}
          </div>
          {/* Every panel stays mounted (only hidden), so pasting a screenshot still attaches it from any tab. */}
          <div role="tabpanel" id="tp-panel-subtasks" aria-labelledby="tp-tab-subtasks" hidden={tab !== "subtasks"} className="pt-3">
            <ul className="space-y-1">
              {d.subtasks.map((s) => (
                <li key={s.id} className="flex items-center gap-2 rounded-md bg-surface-container-low px-2 py-1.5 text-sm">
                  <input type="checkbox" className="accent-primary" disabled={ro} checked={!!s.completedAt} aria-label={`Complete ${s.title}`}
                    onChange={(e) => {
                      const target = e.target.checked ? statuses.find((x) => x.category === "done") : statuses.find((x) => x.category === "todo") ?? statuses.find((x) => !isTaskState(x.id));
                      if (target) api.patchTask(s.id, { statusId: target.id }).then(done).catch(fail);
                    }} />
                  <button className={`truncate text-left hover:underline ${s.completedAt ? "text-on-surface-variant line-through" : ""}`} onClick={() => setParams({ task: s.id })}>{s.title}</button>
                  {s.state && <span className="ml-auto shrink-0 text-xs text-on-surface-variant" title={s.state.reason}>{STATE_LABEL[s.state.state]}</span>}
                </li>
              ))}
            </ul>
            {!d.subtasks.length && ro && <p className="text-sm text-slate-500">No subtasks.</p>}
            {!ro && <form className="mt-2" onSubmit={(e) => { e.preventDefault(); sub.trim() && addSub.mutate(sub.trim()); }}>
              <input className="input" placeholder="+ Add subtask" aria-label="Add subtask" value={sub} onChange={(e) => setSub(e.target.value)} />
            </form>}
          </div>
          <div role="tabpanel" id="tp-panel-checklist" aria-labelledby="tp-tab-checklist" hidden={tab !== "checklist"} className="pt-3">
            <ul className="space-y-1">
              {d.checklist.map((c) => (
                <li key={c.id} className="group flex items-center gap-2 rounded-md bg-surface-container-low px-2 py-1.5 text-sm">
                  <input type="checkbox" className="accent-primary" disabled={ro} checked={c.done} onChange={(e) => patchItem.mutate({ id: c.id, b: { done: e.target.checked } })} aria-label={c.text} />
                  <span className={`flex-1 ${c.done ? "text-on-surface-variant line-through" : ""}`}>{c.text}</span>
                  {!ro && <button className="invisible text-slate-500 hover:text-error group-hover:visible focus:visible pointer-coarse:visible pointer-coarse:px-2" onClick={() => delItem.mutate(c.id)} aria-label={`Delete ${c.text}`}><Icon name="close" size={14} /></button>}
                </li>
              ))}
            </ul>
            {!d.checklist.length && ro && <p className="text-sm text-slate-500">No checklist items.</p>}
            {!ro && <form className="mt-2" onSubmit={(e) => { e.preventDefault(); item.trim() && addItem.mutate(item.trim()); }}>
              <input className="input" placeholder="+ Add checklist item" aria-label="Add checklist item" value={item} onChange={(e) => setItem(e.target.value)} />
            </form>}
          </div>
          <div role="tabpanel" id="tp-panel-time" aria-labelledby="tp-tab-time" hidden={tab !== "time"} className="pt-3">
            <TimeSection task={task} wid={wid} canEdit={canEdit} onChange={done} fail={fail} isAdmin={isAdmin} />
          </div>
          <div role="tabpanel" id="tp-panel-files" aria-labelledby="tp-tab-files" hidden={tab !== "files"} className="space-y-4 pt-3">
            <AttachmentsSection taskId={taskId} files={d.attachments} canEdit={canEdit} isAdmin={isAdmin} onChange={done} fail={fail} />
            <DocsSection taskId={taskId} wid={wid} linked={d.docs} canEdit={canEdit} onChange={done} fail={fail} />
          </div>
          <div role="tabpanel" id="tp-panel-fields" aria-labelledby="tp-tab-fields" hidden={tab !== "fields"} className="space-y-4 pt-3">
            <FieldsSection taskId={taskId} fields={listQ.data?.fields ?? []} values={d.fieldValues} members={members.data?.members ?? []} canEdit={canEdit} onChange={done} fail={fail} />
            <DependenciesSection taskId={taskId} detail={d} candidates={listQ.data?.tasks ?? []} canEdit={canEdit} onChange={done} fail={fail} openTask={(id) => setParams({ task: id })} />
          </div>
        </div>

        <div className="border-t border-outline-variant pt-4">
          <Comments taskId={taskId} members={members.data?.members ?? []} canEdit={canEdit} isAdmin={isAdmin} />
        </div>

        <ActivitySection taskId={taskId} statuses={statuses} members={members.data?.members ?? []} refreshKey={task.updatedAt + d.blockedBy.length + d.checklist.length} />

        {!ro && <button className="btn-danger self-start" onClick={() => confirm(`Delete this task and its subtasks?${task.recurrence && !task.repeatNextId ? "\n\nThis can stop it repeating. To skip only this one, close it instead." : ""}`) && del.mutate()}><Icon name="delete" />Delete task</button>}
      </div>
      {manageTags && <TagsManager wid={wid} isAdmin={isAdmin} onClose={() => setManageTags(false)} onChange={done} />}
    </aside>
  );
}
