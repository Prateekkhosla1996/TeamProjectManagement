import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RECURRENCES, formatDuration, parseDuration, type CustomField, type Member, type Status, type Task, type TaskDetail } from "@team-pm/shared";
import { api } from "../api";
import { useAuth } from "../auth";

type Fail = (e: Error) => void;
const run = async (fn: () => Promise<unknown>, after: () => void, fail: Fail) => { try { await fn(); after(); } catch (e) { fail(e as Error); } };

// ---------- schedule: recurrence + estimate ----------
export function ScheduleSection({ task, canEdit, patch }: { task: Task; canEdit: boolean; patch: (b: object) => void }) {
  const [est, setEst] = useState(task.estimateMin ? formatDuration(task.estimateMin * 60) : "");
  useEffect(() => setEst(task.estimateMin ? formatDuration(task.estimateMin * 60) : ""), [task.estimateMin]);
  return (
    <>
      <span className="text-slate-500">Repeats</span>
      <div>
        <select className="input" disabled={!canEdit} value={task.recurrence ?? ""} aria-label="Repeat"
          onChange={(e) => patch({ recurrence: e.target.value || null })}>
          <option value="">Does not repeat</option>
          {RECURRENCES.map((r) => <option key={r} value={r}>{r[0].toUpperCase() + r.slice(1)}</option>)}
        </select>
        {!task.dueDate && <p className="mt-1 text-xs text-slate-500">Set a due date to repeat this task.</p>}
      </div>
      <span className="text-slate-500">Estimate</span>
      <input className="input" disabled={!canEdit} placeholder="e.g. 2h 30m" value={est} aria-label="Time estimate"
        onChange={(e) => setEst(e.target.value)}
        onBlur={() => {
          if (!est.trim()) return task.estimateMin !== null && patch({ estimateMin: null });
          const s = parseDuration(est);
          if (s === null) return setEst(task.estimateMin ? formatDuration(task.estimateMin * 60) : "");
          const m = Math.round(s / 60);
          if (m !== task.estimateMin) patch({ estimateMin: m });
        }} />
    </>
  );
}

// ---------- custom fields ----------
export function FieldsSection({ taskId, fields, values, members, canEdit, onChange, fail }: {
  taskId: string; fields: CustomField[]; values: Record<string, string>; members: Member[]; canEdit: boolean; onChange: () => void; fail: Fail;
}) {
  if (!fields.length) return null;
  const save = (f: CustomField, v: string | null) => run(() => api.setFieldValue(taskId, f.id, v), onChange, fail);
  return (
    <div>
      <div className="mb-1 text-sm font-medium">Fields</div>
      <div className="grid grid-cols-[7rem_1fr] items-center gap-x-3 gap-y-2 text-sm">
        {fields.map((f) => {
          const v = values[f.id] ?? "";
          return (
            <FieldRow key={f.id} label={f.name}>
              {f.type === "checkbox" ? (
                <input type="checkbox" disabled={!canEdit} checked={v === "true"} aria-label={f.name} onChange={(e) => save(f, e.target.checked ? "true" : "false")} />
              ) : f.type === "dropdown" ? (
                <select className="input" disabled={!canEdit} value={v} aria-label={f.name} onChange={(e) => save(f, e.target.value || null)}>
                  <option value="">—</option>{f.options.map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              ) : f.type === "person" ? (
                <select className="input" disabled={!canEdit} value={v} aria-label={f.name} onChange={(e) => save(f, e.target.value || null)}>
                  <option value="">—</option>{members.filter((m) => m.role !== "guest").map((m) => <option key={m.userId} value={m.userId}>{m.name}</option>)}
                </select>
              ) : (
                <TextishInput field={f} value={v} disabled={!canEdit} onSave={(nv) => save(f, nv)} />
              )}
            </FieldRow>
          );
        })}
      </div>
    </div>
  );
}
const FieldRow = ({ label, children }: { label: string; children: React.ReactNode }) => (<><span className="truncate text-slate-500" title={label}>{label}</span><div>{children}</div></>);

function TextishInput({ field, value, disabled, onSave }: { field: CustomField; value: string; disabled: boolean; onSave: (v: string | null) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const type = field.type === "number" ? "number" : field.type === "date" ? "date" : field.type === "url" ? "url" : "text";
  return (
    <div className="flex items-center gap-1">
      <input className="input" type={type} disabled={disabled} value={v} aria-label={field.name} onChange={(e) => setV(e.target.value)}
        onBlur={() => v !== value && onSave(v.trim() || null)} />
      {field.type === "url" && value && <a className="text-indigo-600 hover:underline" href={value} target="_blank" rel="noreferrer noopener" aria-label={`Open ${field.name}`}>↗</a>}
    </div>
  );
}

// ---------- dependencies ----------
export function DependenciesSection({ taskId, detail, candidates, canEdit, onChange, fail, openTask }: {
  taskId: string; detail: TaskDetail; candidates: Task[]; canEdit: boolean; onChange: () => void; fail: Fail; openTask: (id: string) => void;
}) {
  const taken = new Set([taskId, ...detail.blockedBy.map((b) => b.id), ...detail.blocking.map((b) => b.id)]);
  const options = candidates.filter((c) => !taken.has(c.id) && !c.parentId);
  const link = (r: { id: string; title: string; done: boolean }, onRemove?: () => void) => (
    <li key={r.id} className="flex items-center gap-2 text-sm">
      <span className={`chip ${r.done ? "bg-green-50 text-green-700" : "bg-red-50 text-red-700"}`}>{r.done ? "Done" : "Open"}</span>
      <button className="truncate text-left hover:underline" onClick={() => openTask(r.id)}>{r.title}</button>
      {onRemove && canEdit && <button className="ml-auto text-slate-400 hover:text-red-600" onClick={onRemove} aria-label={`Remove dependency on ${r.title}`}>✕</button>}
    </li>
  );
  return (
    <div>
      <div className="mb-1 text-sm font-medium">Dependencies</div>
      {detail.blockedBy.length > 0 && <>
        <div className="text-xs text-slate-500">Blocked by</div>
        <ul className="mb-2 space-y-1">{detail.blockedBy.map((b) => link(b, () => run(() => api.removeDependency(taskId, b.id), onChange, fail)))}</ul>
      </>}
      {detail.blocking.length > 0 && <>
        <div className="text-xs text-slate-500">Blocking</div>
        <ul className="mb-2 space-y-1">{detail.blocking.map((b) => link(b))}</ul>
      </>}
      {canEdit && (
        <select className="input" value="" aria-label="Add a blocking task" onChange={(e) => e.target.value && run(() => api.addDependency(taskId, e.target.value), onChange, fail)}>
          <option value="">+ Blocked by…</option>
          {options.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
        </select>
      )}
      {!canEdit && detail.blockedBy.length === 0 && detail.blocking.length === 0 && <p className="text-sm text-slate-400">None</p>}
    </div>
  );
}

// ---------- time tracking ----------
function Elapsed({ since }: { since: string }) {
  const [, tick] = useState(0);
  useEffect(() => { const i = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(i); }, []);
  const s = Math.max(0, Math.floor((Date.now() - new Date(since).getTime()) / 1000));
  const p = (n: number) => String(n).padStart(2, "0");
  return <span className="font-mono tabular-nums">{p(Math.floor(s / 3600))}:{p(Math.floor((s % 3600) / 60))}:{p(s % 60)}</span>;
}
export { Elapsed };

export function TimeSection({ task, wid, canEdit, onChange, fail, isAdmin }: { task: Task; wid: string; canEdit: boolean; onChange: () => void; fail: Fail; isAdmin: boolean }) {
  const { user } = useAuth();
  const entries = useQuery({ queryKey: ["time", task.id], queryFn: () => api.timeEntries(task.id) });
  const timer = useQuery({ queryKey: ["timer", wid], queryFn: () => api.runningTimer(wid) });
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const running = timer.data?.running;
  const runningHere = running?.taskId === task.id;
  const refresh = () => { entries.refetch(); timer.refetch(); onChange(); };
  const total = task.trackedSec;
  const est = task.estimateMin ? task.estimateMin * 60 : 0;

  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-sm font-medium">
        <span>Time tracked <span className="font-normal text-slate-500">{formatDuration(total)}{est ? ` of ${formatDuration(est)}` : ""}</span></span>
        {canEdit && (runningHere
          ? <button className="btn-danger" onClick={() => run(() => api.stopTimer(running!.id), refresh, fail)}>Stop <Elapsed since={running!.startedAt} /></button>
          : <button className="btn-ghost" onClick={() => run(() => api.startTimer(task.id), refresh, fail)}>▶ Start timer</button>)}
      </div>
      {est > 0 && <div className="mb-2 h-1.5 overflow-hidden rounded bg-slate-200" role="progressbar" aria-valuenow={Math.min(100, Math.round((total / est) * 100))} aria-valuemin={0} aria-valuemax={100} aria-label="Time vs estimate">
        <div className={`h-full ${total > est ? "bg-red-500" : "bg-indigo-500"}`} style={{ width: `${Math.min(100, (total / est) * 100)}%` }} /></div>}
      {running && !runningHere && <p className="mb-2 text-xs text-slate-500">Your timer is running on “{running.taskTitle}”. Starting here stops it.</p>}
      <ul className="space-y-1">
        {entries.data?.entries.map((e) => (
          <li key={e.id} className="group flex items-center gap-2 text-sm">
            <span className="w-20 shrink-0 text-xs text-slate-500">{new Date(e.startedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>
            <span className="min-w-0 flex-1 truncate">{e.userName}{e.note && <span className="text-slate-500"> · {e.note}</span>}</span>
            <span className="font-mono text-xs">{e.durationSec === null ? <Elapsed since={e.startedAt} /> : formatDuration(e.durationSec)}</span>
            {e.durationSec !== null && canEdit && (e.userId === user?.id || isAdmin) &&
              <button className="invisible text-slate-400 hover:text-red-600 group-hover:visible" aria-label="Delete time entry" onClick={() => run(() => api.deleteTime(e.id), refresh, fail)}>✕</button>}
          </li>
        ))}
        {entries.data?.entries.length === 0 && <li className="text-sm text-slate-400">No time logged yet.</li>}
      </ul>
      {canEdit && (
        <form className="mt-2 flex gap-2" onSubmit={(e) => {
          e.preventDefault();
          const sec = parseDuration(text);
          if (sec === null || sec < 60) return fail(new Error('Enter a duration like "1h 30m" or "45m"'));
          run(() => api.addTime(task.id, { durationSec: sec, note: note.trim() || undefined }), () => { setText(""); setNote(""); refresh(); }, fail);
        }}>
          <input className="input w-28" placeholder="1h 30m" value={text} onChange={(e) => setText(e.target.value)} aria-label="Time to log" />
          <input className="input" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Time note" />
          <button className="btn-ghost">Log</button>
        </form>
      )}
    </div>
  );
}

// ---------- linked docs ----------
export function DocsSection({ taskId, wid, linked, canEdit, onChange, fail }: {
  taskId: string; wid: string; linked: { id: string; title: string }[]; canEdit: boolean; onChange: () => void; fail: Fail;
}) {
  const docs = useQuery({ queryKey: ["docs", wid], queryFn: () => api.docs(wid) });
  const taken = new Set(linked.map((d) => d.id));
  const options = (docs.data?.docs ?? []).filter((d) => !taken.has(d.id));
  if (!linked.length && !(canEdit && options.length)) return null;
  return (
    <div>
      <div className="mb-1 text-sm font-medium">Docs</div>
      <ul className="mb-2 space-y-1">
        {linked.map((d) => (
          <li key={d.id} className="flex items-center gap-2 text-sm">
            <a className="truncate text-indigo-600 hover:underline" href={`/w/${wid}/docs/${d.id}`}>{d.title}</a>
            {canEdit && <button className="ml-auto text-slate-400 hover:text-red-600" aria-label={`Unlink ${d.title}`} onClick={() => run(() => api.unlinkDoc(taskId, d.id), onChange, fail)}>{"\u2715"}</button>}
          </li>
        ))}
      </ul>
      {canEdit && options.length > 0 && (
        <select className="input" value="" aria-label="Link a doc" onChange={(e) => e.target.value && run(() => api.linkDoc(taskId, e.target.value), onChange, fail)}>
          <option value="">+ Link a doc…</option>{options.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
        </select>
      )}
    </div>
  );
}

// ---------- activity ----------
const WHEN = (iso: string) => new Date(iso.replace(" ", "T") + (iso.endsWith("Z") ? "" : "Z")).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

export function describeEvent(action: string, detail: Record<string, unknown> | null, statuses: Status[], names: Map<string, string>): string[] {
  if (action === "created") return [detail?.recurredFrom ? "created this recurring task" : "created this task"];
  if (action === "commented") return ["added a comment"];
  if (action === "dependency_added") return ["added a dependency"];
  if (action === "automation_ran") return [`ran the automation \u201C${detail?.name ?? ""}\u201D`];
  if (action !== "updated" || !detail) return [action.replace(/_/g, " ")];
  const out: string[] = [];
  if (detail.title !== undefined) out.push(`renamed the task to “${detail.title}”`);
  if (detail.statusId !== undefined) out.push(`moved it to ${statuses.find((s) => s.id === detail.statusId)?.name ?? "another status"}`);
  if (detail.priority !== undefined) out.push(`set priority to ${detail.priority}`);
  if (detail.dueDate !== undefined) out.push(detail.dueDate ? `set the due date to ${detail.dueDate}` : "cleared the due date");
  if (detail.startDate !== undefined) out.push(detail.startDate ? `set the start date to ${detail.startDate}` : "cleared the start date");
  if (Array.isArray(detail.assigneeIds)) out.push(detail.assigneeIds.length ? `assigned ${(detail.assigneeIds as string[]).map((id) => names.get(id) ?? "someone").join(", ")}` : "removed all assignees");
  if (detail.description !== undefined) out.push("edited the description");
  if (detail.listId !== undefined) out.push("moved it to another list");
  if (detail.recurrence !== undefined) out.push(detail.recurrence ? `made it repeat ${detail.recurrence}` : "stopped it repeating");
  if (detail.estimateMin !== undefined) out.push(detail.estimateMin ? `set the estimate to ${formatDuration(Number(detail.estimateMin) * 60)}` : "cleared the estimate");
  return out;
}

export function ActivitySection({ taskId, statuses, members, refreshKey }: { taskId: string; statuses: Status[]; members: Member[]; refreshKey: string }) {
  const q = useQuery({ queryKey: ["activity", taskId, refreshKey], queryFn: () => api.activity(taskId) });
  const names = new Map(members.map((m) => [m.userId, m.name]));
  const rows = (q.data?.events ?? []).flatMap((e) => describeEvent(e.action, e.detail, statuses, names).map((text, i) => ({ key: `${e.id}-${i}`, who: e.actorName, text, at: e.createdAt })));
  return (
    <details className="group">
      <summary className="cursor-pointer text-sm font-medium">Activity <span className="font-normal text-slate-500">{rows.length}</span></summary>
      <ul className="mt-2 space-y-1.5 border-l-2 border-slate-100 pl-3 text-sm">
        {rows.map((r) => <li key={r.key}><strong className="font-medium">{r.who}</strong> {r.text} <span className="text-xs text-slate-400">{WHEN(r.at)}</span></li>)}
        {rows.length === 0 && <li className="text-slate-400">No activity yet.</li>}
      </ul>
    </details>
  );
}
