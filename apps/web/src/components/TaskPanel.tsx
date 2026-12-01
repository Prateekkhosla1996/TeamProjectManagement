import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PRIORITIES, type Status } from "@team-pm/shared";
import { api } from "../api";
import { useAuth } from "../auth";
import Comments from "./Comments";
import { TagField, TagsManager } from "./Tags";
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
  const [manageTags, setManageTags] = useState(false);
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

  if (detail.isLoading || !task) return <aside className="fixed inset-0 z-30 w-full bg-white p-6 text-slate-500 lg:static lg:z-auto lg:w-[28rem] lg:shrink-0 lg:border-l lg:border-slate-200">Loading…</aside>;
  const d = detail.data!;
  const ro = !canEdit;
  const toggleAssignee = (id: string) =>
    patch.mutate({ assigneeIds: task.assigneeIds.includes(id) ? task.assigneeIds.filter((x) => x !== id) : [...task.assigneeIds, id] });
  const checkDone = d.checklist.filter((c) => c.done).length;

  return (
    <aside className="fixed inset-0 z-30 flex w-full flex-col overflow-y-auto bg-white lg:static lg:z-auto lg:w-[28rem] lg:shrink-0 lg:border-l lg:border-slate-200" aria-label="Task details">
      <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
        {task.parentId
          ? <button className="text-sm text-indigo-600 hover:underline" onClick={() => setParams({ task: task.parentId! })}>← Parent task</button>
          : <span className="text-xs uppercase tracking-wide text-slate-500">Task</span>}
        <button className="btn-ghost" onClick={onClose} aria-label="Close panel">✕</button>
      </div>

      <div className="space-y-5 p-5">
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <input className="w-full rounded border border-transparent px-1 py-1 text-lg font-semibold outline-none hover:border-slate-200 focus:border-indigo-500" value={title} readOnly={ro}
          onChange={(e) => setTitle(e.target.value)} onBlur={() => title.trim() && title !== task.title && patch.mutate({ title: title.trim() })} aria-label="Title" />

        <div className="grid grid-cols-[6rem_1fr] items-center gap-x-3 gap-y-3 text-sm">
          <span className="text-slate-500">Status</span>
          <select className="input" disabled={ro} value={task.statusId} onChange={(e) => {
            const toDone = statuses.find((s) => s.id === e.target.value)?.category === "done";
            const open = d.blockedBy.filter((b) => !b.done).length;
            if (toDone && !task.completedAt && open > 0 && !confirm(`This task is still blocked by ${open} unfinished task(s). Mark it done anyway?`)) return;
            patch.mutate({ statusId: e.target.value });
          }}>
            {statuses.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <span className="text-slate-500">Priority</span>
          <select className="input" disabled={ro} value={task.priority} onChange={(e) => patch.mutate({ priority: e.target.value })}>
            {PRIORITIES.map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}
          </select>
          <span className="text-slate-500">Start date</span>
          <input type="date" className="input" disabled={ro} value={task.startDate ?? ""} onChange={(e) => patch.mutate({ startDate: e.target.value || null })} />
          <span className="text-slate-500">Due date</span>
          <input type="date" className="input" disabled={ro} value={task.dueDate ?? ""} onChange={(e) => patch.mutate({ dueDate: e.target.value || null })} />
          <ScheduleSection task={task} canEdit={canEdit} patch={(b) => patch.mutate(b)} />
          <span className="self-start pt-1 text-slate-500">Assignees</span>
          <div className="flex flex-wrap gap-1.5">
            {members.data?.members.filter((m) => m.role !== "guest").map((m) => {
              const on = task.assigneeIds.includes(m.userId);
              return (
                <button key={m.userId} disabled={ro} aria-pressed={on} onClick={() => toggleAssignee(m.userId)}
                  className={`chip border ${on ? "border-indigo-500 bg-indigo-100 text-indigo-800" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}>{m.name}</button>
              );
            })}
          </div>
        </div>

        <TagField wid={wid} tagIds={task.tagIds} canEdit={canEdit} onSet={(ids) => patch.mutate({ tagIds: ids })} onManage={ro ? undefined : () => setManageTags(true)} />

        <div>
          <label className="mb-1 block text-sm font-medium" htmlFor="desc">Description</label>
          <textarea id="desc" className="input min-h-28" readOnly={ro} value={desc} placeholder="Add details…" onChange={(e) => setDesc(e.target.value)}
            onBlur={() => desc !== task.description && patch.mutate({ description: desc })} />
        </div>

        <div>
          <div className="mb-1 text-sm font-medium">Subtasks {d.subtasks.length > 0 && <span className="font-normal text-slate-500">{task.subtaskDone}/{task.subtaskCount}</span>}</div>
          <ul className="space-y-1">
            {d.subtasks.map((s) => (
              <li key={s.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" disabled={ro} checked={!!s.completedAt} aria-label={`Complete ${s.title}`}
                  onChange={(e) => {
                    const target = e.target.checked ? statuses.find((x) => x.category === "done") : statuses.find((x) => x.category === "todo") ?? statuses[0];
                    if (target) api.patchTask(s.id, { statusId: target.id }).then(done).catch(fail);
                  }} />
                <button className={`truncate text-left hover:underline ${s.completedAt ? "text-slate-400 line-through" : ""}`} onClick={() => setParams({ task: s.id })}>{s.title}</button>
              </li>
            ))}
          </ul>
          {!ro && <form className="mt-2" onSubmit={(e) => { e.preventDefault(); sub.trim() && addSub.mutate(sub.trim()); }}>
            <input className="input" placeholder="+ Add subtask" value={sub} onChange={(e) => setSub(e.target.value)} />
          </form>}
        </div>

        <div>
          <div className="mb-1 text-sm font-medium">Checklist {d.checklist.length > 0 && <span className="font-normal text-slate-500">{checkDone}/{d.checklist.length}</span>}</div>
          <ul className="space-y-1">
            {d.checklist.map((c) => (
              <li key={c.id} className="group flex items-center gap-2 text-sm">
                <input type="checkbox" disabled={ro} checked={c.done} onChange={(e) => patchItem.mutate({ id: c.id, b: { done: e.target.checked } })} aria-label={c.text} />
                <span className={`flex-1 ${c.done ? "text-slate-400 line-through" : ""}`}>{c.text}</span>
                {!ro && <button className="invisible text-slate-400 hover:text-red-600 group-hover:visible pointer-coarse:visible pointer-coarse:px-2" onClick={() => delItem.mutate(c.id)} aria-label={`Delete ${c.text}`}>✕</button>}
              </li>
            ))}
          </ul>
          {!ro && <form className="mt-2" onSubmit={(e) => { e.preventDefault(); item.trim() && addItem.mutate(item.trim()); }}>
            <input className="input" placeholder="+ Add checklist item" value={item} onChange={(e) => setItem(e.target.value)} />
          </form>}
        </div>

        <FieldsSection taskId={taskId} fields={listQ.data?.fields ?? []} values={d.fieldValues} members={members.data?.members ?? []} canEdit={canEdit} onChange={done} fail={fail} />
        <DependenciesSection taskId={taskId} detail={d} candidates={listQ.data?.tasks ?? []} canEdit={canEdit} onChange={done} fail={fail} openTask={(id) => setParams({ task: id })} />
        <AttachmentsSection taskId={taskId} files={d.attachments} canEdit={canEdit} isAdmin={isAdmin} onChange={done} fail={fail} />
        <DocsSection taskId={taskId} wid={wid} linked={d.docs} canEdit={canEdit} onChange={done} fail={fail} />
        <TimeSection task={task} wid={wid} canEdit={canEdit} onChange={done} fail={fail} isAdmin={isAdmin} />
        <Comments taskId={taskId} members={members.data?.members ?? []} canEdit={canEdit} isAdmin={isAdmin} />

        <ActivitySection taskId={taskId} statuses={statuses} members={members.data?.members ?? []} refreshKey={task.updatedAt + d.blockedBy.length + d.checklist.length} />

        {!ro && <button className="btn-danger" onClick={() => confirm("Delete this task and its subtasks?") && del.mutate()}>Delete task</button>}
      </div>
      {manageTags && <TagsManager wid={wid} isAdmin={isAdmin} onClose={() => setManageTags(false)} onChange={done} />}
    </aside>
  );
}
