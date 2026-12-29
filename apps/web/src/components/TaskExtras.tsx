import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { LAST_DAY_OF_MONTH, MAX_ATTACHMENTS_PER_TASK, MAX_ATTACHMENT_BYTES, RECURRENCES, WEEKDAY_SHORT, describeRepeat, firstOccurrenceFrom, formatDuration, monthDayLabel, earlierFirstDate, isTaskState, nextRepeat, type Recurrence, type TaskState, parseDuration, type Attachment, type CustomField, type Member, type Status, type Task, type TaskDetail } from "@team-pm/shared";
import { api } from "../api";
import { Icon } from "./shared";
import { useAuth } from "../auth";

type Fail = (e: Error) => void;
const run = async (fn: () => Promise<unknown>, after: () => void, fail: Fail) => { try { await fn(); after(); } catch (e) { fail(e as Error); } };

// ---------- schedule: recurrence + estimate ----------
export function ScheduleSection({ task, canEdit, patch, openTask }: { task: Task; canEdit: boolean; patch: (b: object) => void; openTask: (id: string) => void }) {
  const [est, setEst] = useState(task.estimateMin ? formatDuration(task.estimateMin * 60) : "");
  useEffect(() => setEst(task.estimateMin ? formatDuration(task.estimateMin * 60) : ""), [task.estimateMin]);
  return (
    <>
      <span className="flex items-center gap-1 self-start pt-2 text-slate-500"><Icon name="repeat" size={14} className="text-slate-400" />Repeats</span>
      <RepeatPicker task={task} canEdit={canEdit} patch={patch} openTask={openTask} />
      <span className="flex items-center gap-1 text-slate-500"><Icon name="schedule" size={14} className="text-slate-400" />Estimate</span>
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

// ---------- repeat: how often, and on which days ----------
const localToday = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD in the viewer's time zone
const weekdayOf = (iso: string) => new Date(iso + "T00:00:00Z").getUTCDay();
const dayOf = (iso: string) => new Date(iso + "T00:00:00Z").getUTCDate();
const niceYear = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]; // Monday first
const WEEKDAY_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Saved on leaving the box or Enter, so that a year being typed (0002, 0020, …) is never taken as the date. */
function UntilInput({ task, canEdit, save }: { task: Task; canEdit: boolean; save: (v: string | null) => void }) {
  const [draft, setDraft] = useState(task.repeatUntil ?? "");
  useEffect(() => setDraft(task.repeatUntil ?? ""), [task.repeatUntil]);
  const early = !!draft && !!task.dueDate && draft < task.dueDate;
  return (
    <>
      <input type="date" className="input w-auto min-w-40 flex-1" disabled={!canEdit} min={task.dueDate ?? undefined} value={draft} aria-invalid={early}
        onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        onBlur={(e) => {
          if (e.target.validity.badInput) return; // half-typed
          if (!early && draft !== (task.repeatUntil ?? "")) save(draft || null);
        }} />
      {early && <span role="alert" className="w-full text-error">Choose the due date or a later day.</span>}
    </>
  );
}

function RepeatPicker({ task, canEdit, patch, openTask }: { task: Task; canEdit: boolean; patch: (b: object) => void; openTask: (id: string) => void }) {
  const rec = task.recurrence;
  const base = task.dueDate ?? localToday();
  // Choosing how often fills in sensible days at once (the due date's weekday or day of the month), and sets a due
  // date when there is none, since a repeating task needs one.
  const chooseKind = (v: string) => {
    if (!v) return patch({ recurrence: null });
    const kind = v as Recurrence;
    patch({
      recurrence: kind,
      ...(task.dueDate ? {} : { dueDate: base }),
      ...(kind === "weekly" ? { repeatWeekdays: task.repeatWeekdays?.length ? task.repeatWeekdays : [weekdayOf(base)] } : {}),
      ...(kind === "monthly" ? { repeatMonthDay: task.repeatMonthDay ?? dayOf(base) } : {}),
    });
  };
  // Changing the days also moves the due date to the first matching day from today, if it no longer fits.
  const alignDue = (rule: { weekdays?: number[]; monthDay?: number }) => {
    const fits = task.dueDate && firstOccurrenceFrom(task.dueDate, rec!, rule) === task.dueDate;
    return fits ? {} : { dueDate: firstOccurrenceFrom(localToday(), rec!, rule) };
  };
  const toggleDay = (d: number) => {
    const cur = task.repeatWeekdays ?? [];
    const next = cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d];
    if (!next.length) return; // at least one day
    patch({ repeatWeekdays: next, ...alignDue({ weekdays: next }) });
  };
  const pickMonthDay = (d: number) => d !== task.repeatMonthDay && patch({ repeatMonthDay: d, ...alignDue({ monthDay: d }) });
  const following = nextRepeat(task, localToday());
  const earlier = task.completedAt ? null : earlierFirstDate(task, localToday());
  const cell = (on: boolean) => `grid place-items-center rounded-md text-xs tabular-nums transition-colors disabled:cursor-default ${on ? "bg-primary font-semibold text-on-primary" : "text-on-surface hover:bg-surface-container-high"}`;

  // Once the next copy exists, the repeat belongs to that one; changing it here would do nothing.
  if (rec && task.repeatNextId) return (
    <div className="min-w-0 space-y-1 py-2 text-sm">
      <p>Repeats {describeRepeat(task)}.</p>
      <p className="text-xs text-on-surface-variant">The next one has been created. To change or stop the repeat, do it there. <button type="button" className="font-medium text-primary underline" onClick={() => openTask(task.repeatNextId!)}>Open the next one</button></p>
    </div>
  );

  return (
    <div className="min-w-0 space-y-2">
      <select className="input" disabled={!canEdit} value={rec ?? ""} aria-label="Repeat" onChange={(e) => chooseKind(e.target.value)}>
        <option value="">Does not repeat</option>
        {RECURRENCES.map((r) => <option key={r} value={r}>{r[0].toUpperCase() + r.slice(1)}</option>)}
      </select>

      {rec === "weekly" && (
        <div role="group" aria-label="Repeat on these days" className="flex flex-wrap gap-1">
          {WEEK_ORDER.map((d) => {
            const on = !!task.repeatWeekdays?.includes(d);
            return (
              <button key={d} type="button" disabled={!canEdit} aria-pressed={on} aria-label={WEEKDAY_FULL[d]} title={WEEKDAY_FULL[d]}
                className={`${cell(on)} h-8 min-w-10 flex-1 border ${on ? "border-primary" : "border-outline-variant"} pointer-coarse:h-11`}
                onClick={() => toggleDay(d)}>{WEEKDAY_SHORT[d]}</button>
            );
          })}
        </div>
      )}

      {rec === "monthly" && (
        <div className="rounded-lg border border-outline-variant p-2">
          <p className="mb-1.5 text-xs text-on-surface-variant">Day of every month</p>
          <div role="radiogroup" aria-label="Day of the month" className="grid grid-cols-7 gap-1">
            {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
              <button key={d} type="button" role="radio" aria-checked={task.repeatMonthDay === d} disabled={!canEdit}
                aria-label={`The ${d}${d === 1 || d === 21 || d === 31 ? "st" : d === 2 || d === 22 ? "nd" : d === 3 || d === 23 ? "rd" : "th"}`}
                className={`${cell(task.repeatMonthDay === d)} h-8 pointer-coarse:h-10`} onClick={() => pickMonthDay(d)}>{d}</button>
            ))}
            <button type="button" role="radio" aria-checked={task.repeatMonthDay === LAST_DAY_OF_MONTH} disabled={!canEdit}
              className={`${cell(task.repeatMonthDay === LAST_DAY_OF_MONTH)} col-span-4 h-8 pointer-coarse:h-10`} onClick={() => pickMonthDay(LAST_DAY_OF_MONTH)}>Last day</button>
          </div>
          {!!task.repeatMonthDay && task.repeatMonthDay > 28 && (
            <p className="mt-1.5 text-xs text-on-surface-variant">In months without the {monthDayLabel(task.repeatMonthDay).replace("the ", "")}, it falls on the last day of the month.</p>
          )}
        </div>
      )}

      {rec && task.dueDate && (
        <label className="flex flex-wrap items-center gap-2 text-xs text-on-surface-variant">
          Repeat until
          <UntilInput task={task} canEdit={canEdit} save={(v) => patch({ repeatUntil: v })} />
        </label>
      )}
      {rec && task.dueDate && !earlier && (
        <p className="text-xs text-on-surface-variant">
          Repeats {describeRepeat(task)}{task.repeatUntil ? ` until ${niceYear(task.repeatUntil)}` : ""}. This one is due {niceYear(task.dueDate)}. {following ? <>The next, due {niceYear(following)}, is created when this one is done or its day has passed.</> : "It is the last one."}
        </p>
      )}
      {earlier && (
        <div className="rounded-lg bg-warning-container px-3 py-2 text-xs text-on-warning-container">
          <p>The first one is due {niceYear(task.dueDate!)}, so nothing shows before then. If that is the day it should <strong>stop</strong> repeating:</p>
          {canEdit && <button type="button" className="mt-1 text-left font-semibold underline pointer-coarse:py-2" onClick={() => patch({ dueDate: earlier, repeatUntil: task.dueDate })}>Start {niceYear(earlier)} and repeat until {niceYear(task.dueDate!)}</button>}
        </div>
      )}
    </div>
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
      <div className="mb-1 text-label-sm text-on-surface-variant">Fields</div>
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
      {field.type === "url" && /^https?:\/\//i.test(value) && <a className="text-indigo-600 hover:underline" href={value} target="_blank" rel="noreferrer noopener" aria-label={`Open ${field.name}`}>↗</a>}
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
      <span className={`chip ${r.done ? "bg-success-container text-on-success-container" : "bg-red-50 text-red-700"}`}>{r.done ? "Done" : "Open"}</span>
      <button className="truncate text-left hover:underline" onClick={() => openTask(r.id)}>{r.title}</button>
      {onRemove && canEdit && <button className="ml-auto text-slate-400 hover:text-red-600" onClick={onRemove} aria-label={`Remove dependency on ${r.title}`}>✕</button>}
    </li>
  );
  return (
    <div>
      <div className="mb-1 text-label-sm text-on-surface-variant">Dependencies</div>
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
      <div className="mb-1 flex items-center justify-between text-label-sm text-on-surface-variant">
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
              <button className="invisible text-slate-400 hover:text-red-600 group-hover:visible pointer-coarse:visible pointer-coarse:px-2" aria-label="Delete time entry" onClick={() => run(() => api.deleteTime(e.id), refresh, fail)}>✕</button>}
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
      <div className="mb-1 text-label-sm text-on-surface-variant">Docs</div>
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

// ---------- attachments ----------
const formatBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

function Thumb({ file, onOpen }: { file: Attachment; onOpen: (url: string) => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true, made: string | null = null;
    api.fileBlob(file.id).then((b) => { if (alive) { made = URL.createObjectURL(b); setUrl(made); } }).catch(() => undefined);
    return () => { alive = false; if (made) URL.revokeObjectURL(made); };
  }, [file.id]);
  if (!url) return <span className="grid h-10 w-10 shrink-0 place-items-center rounded bg-slate-100 text-xs text-slate-400" aria-hidden="true">{"\u{1F5BC}"}</span>;
  return <button type="button" onClick={() => onOpen(url)} aria-label={`Preview ${file.name}`}><img src={url} alt="" className="h-10 w-10 shrink-0 rounded object-cover" /></button>;
}

export function AttachmentsSection({ taskId, files, canEdit, isAdmin, onChange, fail }: {
  taskId: string; files: Attachment[]; canEdit: boolean; isAdmin: boolean; onChange: () => void; fail: Fail;
}) {
  const { user } = useAuth();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [preview, setPreview] = useState<{ url: string; name: string } | null>(null);
  useEffect(() => {
    if (!preview) return;
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopImmediatePropagation(); setPreview(null); } };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, [preview]);

  const addFiles = async (list: FileList | File[]) => {
    for (const f of Array.from(list)) {
      if (f.size > MAX_ATTACHMENT_BYTES) { fail(new Error(`"${f.name}" is ${formatBytes(f.size)}. Files can be at most ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB.`)); continue; }
      if (f.size === 0) { fail(new Error(`"${f.name}" is empty.`)); continue; }
      setBusy(f.name);
      try { await api.uploadFile(taskId, f); onChange(); } catch (e) { fail(e as Error); }
    }
    setBusy(null);
  };

  // Pasting a screenshot anywhere in the panel attaches it.
  useEffect(() => {
    if (!canEdit) return;
    const h = (e: ClipboardEvent) => {
      const imgs = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
      if (imgs.length) { e.preventDefault(); addFiles(imgs.map((f, i) => new File([f], f.name && f.name !== "image.png" ? f.name : `screenshot-${Date.now()}-${i}.png`, { type: f.type }))); }
    };
    window.addEventListener("paste", h);
    return () => window.removeEventListener("paste", h);
  }, [canEdit, taskId]); // eslint-disable-line react-hooks/exhaustive-deps

  const download = async (f: Attachment) => {
    try {
      const url = URL.createObjectURL(await api.fileBlob(f.id));
      const a = document.createElement("a"); a.href = url; a.download = f.name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) { fail(e as Error); }
  };

  if (!files.length && !canEdit) return null;
  return (
    <div>
      <div className="mb-1 text-label-sm text-on-surface-variant">Attachments {files.length > 0 && <span className="font-normal text-slate-500">{files.length}</span>}</div>
      <ul className="space-y-2">
        {files.map((f) => (
          <li key={f.id} className="group flex items-center gap-3 text-sm">
            {f.kind === "image" && f.size <= 2 * 1024 * 1024 ? <Thumb file={f} onOpen={(u) => setPreview({ url: u, name: f.name })} /> : <span className="grid h-10 w-10 shrink-0 place-items-center rounded bg-slate-100 text-slate-500" aria-hidden="true">{"\u{1F4C4}"}</span>}
            <div className="min-w-0 flex-1">
              <button className="block max-w-full truncate text-left font-medium text-indigo-700 hover:underline" onClick={() => download(f)} title="Download">{f.name}</button>
              <div className="text-xs text-slate-500">{formatBytes(f.size)} · {f.uploaderName} · {new Date(f.createdAt.replace(" ", "T") + "Z").toLocaleDateString(undefined, { month: "short", day: "numeric" })}</div>
            </div>
            {canEdit && (f.uploaderId === user?.id || isAdmin) && (
              <button className="invisible text-slate-400 hover:text-red-600 group-hover:visible focus:visible pointer-coarse:visible pointer-coarse:px-2" aria-label={`Delete ${f.name}`}
                onClick={() => confirm(`Delete "${f.name}"?`) && run(() => api.deleteAttachment(f.id), onChange, fail)}>{"✕"}</button>
            )}
          </li>
        ))}
      </ul>
      {canEdit && (
        <div className={`mt-2 rounded-lg border-2 border-dashed p-3 text-center text-sm ${over ? "border-indigo-400 bg-indigo-50" : "border-slate-200 text-slate-500"}`}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); }}>
          {busy ? <span role="status">Uploading {busy}…</span> : <>
            Drop files here, paste a screenshot, or <button type="button" className="font-medium text-indigo-600 hover:underline" onClick={() => input.current?.click()}>browse</button>
            <div className="mt-1 text-xs text-slate-400">Up to {MAX_ATTACHMENT_BYTES / 1024 / 1024} MB each, {MAX_ATTACHMENTS_PER_TASK} per task</div>
          </>}
          <input ref={input} type="file" multiple className="sr-only" aria-label="Attach files" onChange={(e) => { if (e.target.files?.length) addFiles(e.target.files); e.target.value = ""; }} />
        </div>
      )}
      {preview && (
        <div className="fixed inset-0 z-[60] grid place-items-center bg-black/70 p-6" role="dialog" aria-modal="true" aria-label={`Preview of ${preview.name}`} onClick={() => setPreview(null)}>
          <figure className="max-h-full max-w-full" onClick={(e) => e.stopPropagation()}>
            <img src={preview.url} alt={preview.name} className="max-h-[80vh] max-w-full rounded bg-surface-container-lowest object-contain" />
            <figcaption className="mt-2 flex items-center justify-between gap-4 text-sm text-white"><span className="truncate">{preview.name}</span><button className="rounded bg-white/20 px-3 py-1 hover:bg-white/30" onClick={() => setPreview(null)}>Close</button></figcaption>
          </figure>
        </div>
      )}
    </div>
  );
}

// ---------- activity ----------
const WHEN = (iso: string) => new Date(iso.replace(" ", "T") + (iso.endsWith("Z") ? "" : "Z")).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

export function describeEvent(action: string, detail: Record<string, unknown> | null, statuses: Status[], names: Map<string, string>): string[] {
  if (action === "created") return [detail?.onSchedule ? "set this to repeat; this copy was created on schedule" : detail?.recurredFrom ? "created this recurring task" : "created this task"];
  if (action === "commented") return ["added a comment"];
  if (action === "dependency_added") return ["added a dependency"];
  if (action === "attachment_added") return [`attached “${detail?.name ?? "a file"}”`];
  if (action === "attachment_removed") return [`removed the attachment “${detail?.name ?? "a file"}”`];
  if (action === "automation_ran") return [`ran the automation \u201C${detail?.name ?? ""}\u201D`];
  if (action !== "updated" || !detail) return [action.replace(/_/g, " ")];
  const out: string[] = [];
  if (detail.title !== undefined) out.push(`renamed the task to “${detail.title}”`);
  if (isTaskState(detail.statusId as string)) out.push(`${{ delayed: "marked it as delayed", on_hold: "put it on hold", closed: "closed it" }[detail.statusId as TaskState]}: “${detail.reason}”`);
  else if (detail.statusId !== undefined) out.push(`moved it to ${statuses.find((s) => s.id === detail.statusId)?.name ?? "another status"}`);
  if (detail.priority !== undefined) out.push(`set priority to ${detail.priority}`);
  if (detail.dueDate !== undefined) out.push(detail.dueDate ? `set the due date to ${detail.dueDate}` : "cleared the due date");
  if (detail.startDate !== undefined) out.push(detail.startDate ? `set the start date to ${detail.startDate}` : "cleared the start date");
  if (Array.isArray(detail.assigneeIds)) out.push(detail.assigneeIds.length ? `assigned ${(detail.assigneeIds as string[]).map((id) => names.get(id) ?? "someone").join(", ")}` : "removed all assignees");
  if (detail.description !== undefined) out.push("edited the description");
  if (detail.listId !== undefined) out.push(detail.toList ? `moved it from “${detail.fromList}” to “${detail.toList}”` : "moved it to another list");
  if (detail.recurrence !== undefined) out.push(detail.recurrence ? `made it repeat ${describeRepeat({ recurrence: detail.recurrence as Recurrence, repeatWeekdays: detail.repeatWeekdays as number[] | undefined, repeatMonthDay: detail.repeatMonthDay as number | undefined })}` : "stopped it repeating");
  else if (Array.isArray(detail.repeatWeekdays)) out.push(`set it to repeat on ${describeRepeat({ recurrence: "weekly", repeatWeekdays: detail.repeatWeekdays as number[] }).replace("weekly on ", "")}`);
  else if (typeof detail.repeatMonthDay === "number") out.push(`set it to repeat monthly on ${monthDayLabel(detail.repeatMonthDay)}`);
  if (detail.checkOn !== undefined) out.push(detail.checkOn ? `set it to be checked again on ${detail.checkOn}` : "removed the date to check again");
  if (detail.onClose === "stop") out.push("stopped it repeating");
  if (detail.repeatUntil !== undefined) out.push(detail.repeatUntil ? `set it to repeat until ${detail.repeatUntil}` : "removed the date it repeats until");
  if (detail.estimateMin !== undefined) out.push(detail.estimateMin ? `set the estimate to ${formatDuration(Number(detail.estimateMin) * 60)}` : "cleared the estimate");
  return out;
}

export function ActivitySection({ taskId, statuses, members, refreshKey }: { taskId: string; statuses: Status[]; members: Member[]; refreshKey: string }) {
  const q = useQuery({ queryKey: ["activity", taskId, refreshKey], queryFn: () => api.activity(taskId) });
  const names = new Map(members.map((m) => [m.userId, m.name]));
  const rows = (q.data?.events ?? []).flatMap((e) => describeEvent(e.action, e.detail, statuses, names).map((text, i) => ({ key: `${e.id}-${i}`, who: e.actorName, text, at: e.createdAt })));
  return (
    <details className="group">
      <summary className="flex cursor-pointer items-center gap-1.5 text-sm font-medium"><Icon name="history" size={15} className="text-slate-400" />Activity <span className="font-normal text-slate-500">{rows.length}</span></summary>
      <ul className="mt-2 space-y-1.5 border-l-2 border-outline-variant pl-3 text-sm">
        {rows.map((r) => <li key={r.key}><strong className="font-medium">{r.who}</strong> {r.text} <span className="text-xs text-slate-400">{WHEN(r.at)}</span></li>)}
        {rows.length === 0 && <li className="text-slate-400">No activity yet.</li>}
      </ul>
    </details>
  );
}
