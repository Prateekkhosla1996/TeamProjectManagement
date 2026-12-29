import { useEffect, useRef, useState } from "react";
import { MAX_REASON, STATE_LABEL, STATE_QUESTION, isTaskState, type StateInfo, type Task, type TaskState } from "@team-pm/shared";
import type { IconName } from "../icons";
import { localDay } from "../myTasks";
import { Icon, formatDate } from "./shared";

export const STATE_ICON: Record<TaskState, IconName> = { delayed: "hourglass_top", on_hold: "pause_circle", closed: "close" };
export const STATE_TONE: Record<TaskState, string> = {
  delayed: "bg-warning-container text-on-warning-container", on_hold: "bg-secondary-container text-on-secondary-container", closed: "bg-surface-container-high text-on-surface",
};
const ACTION: Record<TaskState, string> = { delayed: "Mark as delayed", on_hold: "Put on hold", closed: "Close" };
const EXAMPLE: Record<TaskState, string> = { delayed: "e.g. Vendor sent the files late", on_hold: "e.g. Waiting for vendor approval", closed: "e.g. Vendor cancelled the course" };
const day = (iso: string) => formatDate(localDay(0, new Date(iso)));

/** What a person answers: goes to the server with the new status. */
export interface Answer { reason: string; checkOn?: string | null; dueDate?: string; onClose?: "next" | "stop" }
interface Question {
  state: TaskState;
  /** What it is about, e.g. the task's title or "3 tasks". */
  what: string;
  /** A space or list: no dates or repeats to ask about. */
  project?: "space" | "list";
  repeats?: boolean;
  /** Changing the reason of something already in this state. */
  current?: { reason: string; checkOn?: string | null };
}

let ask: ((q: Question, answer: (a: Answer | null) => void) => void) | null = null;

/** Opens the one-line reason box. Resolves with null if the person cancels. */
export const askReason = (q: Question) => new Promise<Answer | null>((resolve) => (ask ? ask(q, resolve) : resolve(null)));

/** The change to send for a new status: for Delayed, On hold and Closed it asks why first. null means it was cancelled. */
export async function statusChange(statusId: string, tasks: Pick<Task, "title" | "recurrence" | "repeatNextId" | "parentId" | "dueDate">[]): Promise<({ statusId: string } & Partial<Answer>) | null> {
  if (!isTaskState(statusId)) return { statusId };
  const answer = await askReason({
    state: statusId, what: tasks.length === 1 ? tasks[0].title : `${tasks.length} tasks`,
    repeats: tasks.some((t) => t.recurrence && !t.repeatNextId && !t.parentId && t.dueDate),
  });
  return answer && { statusId, ...answer };
}

/** Shows the box when askReason is called. Mounted once, around the app's pages. */
export function ReasonHost() {
  const [open, setOpen] = useState<{ q: Question; answer: (a: Answer | null) => void; key: number } | null>(null);
  useEffect(() => {
    let key = 0;
    ask = (q, answer) => setOpen((was) => { was?.answer(null); return { q, answer, key: ++key }; });
    return () => { ask = null; };
  }, []);
  if (!open) return null;
  return <ReasonDialog key={open.key} q={open.q} onDone={(a) => { open.answer(a); setOpen(null); }} />;
}

function ReasonDialog({ q, onDone }: { q: Question; onDone: (a: Answer | null) => void }) {
  const [reason, setReason] = useState(q.current?.reason ?? "");
  // A day to check again that has already passed is not offered again; saving without a new one leaves it as it was.
  const saved = q.current?.checkOn && q.current.checkOn >= localDay() ? q.current.checkOn : "";
  const [date, setDate] = useState(saved);
  const [onClose, setOnClose] = useState<"next" | "stop">("next");
  const back = useRef(document.activeElement as HTMLElement | null);
  const box = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); onDone(null); }
      // Keep the keyboard inside the box while it is open.
      if (e.key === "Tab") {
        const items = [...box.current!.querySelectorAll<HTMLElement>("input, button:not(:disabled)")];
        const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, [onDone]);
  useEffect(() => { const el = back.current; return () => el?.focus?.(); }, []);
  const said = reason.trim();
  const dated = !q.project && q.state !== "closed" && !(q.state === "delayed" && q.current);
  const save = () => {
    if (!said) return;
    onDone({
      reason: said,
      ...(!q.project && q.state === "on_hold" && date !== saved && { checkOn: date || null }),
      ...(dated && q.state === "delayed" && date && { dueDate: date }),
      ...(q.state === "closed" && q.repeats && { onClose }),
    });
  };
  const effect = q.project
    ? { delayed: "Work goes on. Everyone sees the reason at the top of the page.", on_hold: "Its tasks stay as they are, but none counts as late and no reminders are sent until it starts again.", closed: "Its tasks leave everyone's open work. Nothing is deleted, and it can be reopened." }[q.state]
    : { delayed: "It stays open and still counts as late once its due date passes.", on_hold: "It stays open, but does not count as late and sends no reminders.", closed: "It leaves everyone's open work and does not count as completed. It can be reopened." }[q.state];
  return (
    <div className="fixed inset-0 z-[60] grid grid-cols-[minmax(0,1fr)] place-items-center bg-scrim p-3 backdrop-blur-[2px]" role="dialog" aria-modal="true" aria-labelledby="reason-title"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onDone(null); }}>
      <form ref={box} className="flex max-h-[90dvh] w-full max-w-md flex-col gap-4 overflow-y-auto rounded-2xl bg-surface-container-lowest p-5 shadow-xl fade-in" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <div className="flex items-start gap-3">
          <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${STATE_TONE[q.state]}`}><Icon name={STATE_ICON[q.state]} size={19} /></span>
          <div className="min-w-0">
            <h2 id="reason-title" className="text-title-md font-semibold text-on-surface">{STATE_QUESTION[q.state]}</h2>
            <p className="truncate text-sm text-on-surface-variant" title={q.what}>{q.what}</p>
          </div>
        </div>
        <div>
          <input autoFocus className="input" maxLength={MAX_REASON} value={reason} placeholder={EXAMPLE[q.state]} aria-label={STATE_QUESTION[q.state]} aria-describedby="reason-help" onChange={(e) => setReason(e.target.value)} />
          <p id="reason-help" className="mt-1 flex justify-between gap-3 text-xs text-on-surface-variant"><span>One line. Everyone who can see it can read this.</span><span className="tabular-nums">{reason.length}/{MAX_REASON}</span></p>
        </div>
        {dated && (
          <label className="block text-sm text-on-surface">{q.state === "on_hold" ? "Check again on" : "New due date"} <span className="text-on-surface-variant">(optional)</span>
            <input type="date" className="input mt-1 tabular-nums" min={localDay()} value={date} onChange={(e) => setDate(e.target.value)} />
            {q.state === "on_hold" && <span className="mt-1 block text-xs text-on-surface-variant">The people on the task get a reminder that day.</span>}
          </label>
        )}
        {q.state === "closed" && q.repeats && (
          <fieldset className="text-sm text-on-surface">
            <legend className="mb-1">This repeats. What about the next one?</legend>
            {([["next", "Skip only this one"], ["stop", "Stop the repeat"]] as const).map(([v, label]) => (
              <label key={v} className="flex cursor-pointer items-center gap-2 py-1 pointer-coarse:min-h-11"><input type="radio" name="on-close" className="accent-primary" checked={onClose === v} onChange={() => setOnClose(v)} />{label}</label>
            ))}
          </fieldset>
        )}
        <p className="rounded-md bg-surface-container px-3 py-2 text-xs text-on-surface-variant">{effect}</p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={() => onDone(null)}>Cancel</button>
          <button className="btn-primary" disabled={!said}>{q.current ? "Save" : ACTION[q.state]}</button>
        </div>
      </form>
    </div>
  );
}

/** "Waiting for vendor approval · Asha, 29 Dec". */
export function ReasonLine({ info, label = false, wrap = false, className = "" }: { info: (StateInfo & { checkOn?: string | null }) | null | undefined; label?: boolean; wrap?: boolean; className?: string }) {
  if (!info) return null;
  const by = [info.byName, day(info.at)].filter(Boolean).join(", ");
  const text = `${label ? `${STATE_LABEL[info.state]}: ` : ""}${info.reason}`;
  return (
    <span className={`flex min-w-0 items-start gap-1 text-xs text-on-surface-variant ${className}`} title={`${text} (${by})`}>
      <Icon name={STATE_ICON[info.state]} size={13} className="mt-px" />
      {/* On one line a long reason is cut short, but never who wrote it. */}
      <span className={wrap ? "min-w-0 break-words" : "flex min-w-0"}><span className={`text-on-surface ${wrap ? "" : "truncate"}`}>{text}</span><span className={wrap ? "" : "shrink-0 whitespace-pre"}> · {by}{info.checkOn ? ` · check again ${formatDate(info.checkOn)}` : ""}</span></span>
    </span>
  );
}
