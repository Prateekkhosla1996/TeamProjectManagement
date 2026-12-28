import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { DashboardData, DecisionItem, DecisionReason, Member } from "@team-pm/shared";
import { api } from "../api";
import { REASONS, mixed, reasonText } from "../dashboard";
import { AvatarStack, PriorityChip } from "./shared";

type Mode = "dates" | "people" | "ask";
const TONE: Record<DecisionReason, string> = {
  overdue: "bg-error-container text-on-error-container",
  unassigned: "bg-primary-container text-on-primary-container",
  blocked: "bg-warning-container text-on-warning-container",
  late_start: "bg-warning-container text-on-warning-container",
  quiet: "bg-surface-container text-on-surface-variant",
};

interface Props {
  data: DashboardData["decisions"];
  today: string;
  members: Member[];
  names: Map<string, string>;
  onOpen: (t: DecisionItem) => void;
}

/** The tasks that need someone to decide something, with the usual fixes one click away. */
export default function DecisionList({ data, today, members, names, onOpen }: Props) {
  const [reason, setReason] = useState<DecisionReason | "">("");
  const [editing, setEditing] = useState<{ id: string; mode: Mode } | null>(null);
  const [saved, setSaved] = useState("");
  const shownReason = reason && data.counts[reason] ? reason : "";
  const items = shownReason ? data.items.filter((t) => t.reasons.includes(shownReason)).slice(0, 8) : mixed(data.items);
  const chips = REASONS.filter((r) => data.counts[r.id] > 0);
  const finish = (message: string) => { setEditing(null); setSaved(message); };

  if (!chips.length) return <p className="text-sm text-on-surface-variant">Nothing needs a decision. Every open task has an owner, is on time and is moving.</p>;
  return (
    <>
      <div role="radiogroup" aria-label="Show" className="mb-2 flex flex-wrap gap-1.5">
        {[{ id: "" as const, label: "Most pressing" }, ...chips].map((r) => (
          <button key={r.id} type="button" role="radio" aria-checked={shownReason === r.id} onClick={() => { setReason(r.id); setEditing(null); setSaved(""); }}
            className={`pill cursor-pointer ${shownReason === r.id ? "!border-secondary-container !bg-secondary-container !text-on-secondary-container" : ""}`}>
            {r.label}{r.id && <span className="tabular-nums opacity-80">{data.counts[r.id]}</span>}
          </button>
        ))}
      </div>
      <p role="status" className={saved ? "my-2 text-sm text-success" : "sr-only"}>{saved}</p>
      <ul className="divide-y divide-outline-variant">
        {items.map((t) => {
          const mode = editing?.id === t.id ? editing.mode : null;
          const reasons = shownReason ? [shownReason, ...t.reasons.filter((r) => r !== shownReason)] : t.reasons;
          const action = (m: Mode, label: string) => (
            <button type="button" aria-expanded={mode === m} aria-label={`${label}: ${t.title}`} className={`pill cursor-pointer ${mode === m ? "!border-secondary !text-secondary" : ""}`}
              onClick={() => { setSaved(""); setEditing(mode === m ? null : { id: t.id, mode: m }); }}>{label}</button>
          );
          return (
            <li key={t.id} className="py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <button type="button" onClick={() => onOpen(t)} className="group min-w-0 flex-1 basis-60 text-left pointer-coarse:min-h-11">
                  <span className="line-clamp-2 text-sm font-medium text-on-surface group-hover:underline">{t.title}</span>
                  <span className="block truncate text-xs text-on-surface-variant">{t.spaceName} / {t.listName}</span>
                </button>
                <AvatarStack ids={t.assigneeIds} names={names} />
                <span className="flex basis-full flex-wrap items-center gap-1.5">
                  {reasons.slice(0, 2).map((r) => <span key={r} className={`rounded-full px-2 py-0.5 text-label-sm tabular-nums ${TONE[r]}`}>{reasonText(t, r, today)}</span>)}
                  {(t.priority === "urgent" || t.priority === "high") && <PriorityChip priority={t.priority} />}
                  <span className="flex flex-wrap gap-1.5 sm:ml-auto">
                    {action("dates", "Move dates")}
                    {action("people", t.assigneeIds.length ? "Reassign" : "Assign")}
                    {t.assigneeIds.length > 0 && action("ask", "Ask for update")}
                  </span>
                </span>
              </div>
              {mode === "dates" && <DatesForm t={t} onDone={finish} onCancel={() => setEditing(null)} />}
              {mode === "people" && <PeopleForm t={t} members={members} onDone={finish} onCancel={() => setEditing(null)} />}
              {mode === "ask" && <AskForm t={t} members={members} names={names} onDone={finish} onCancel={() => setEditing(null)} />}
            </li>
          );
        })}
      </ul>
      {shownReason && data.counts[shownReason] > items.length && <p className="mt-2 text-xs text-on-surface-variant">Showing the first {items.length} of {data.counts[shownReason]}, highest priority first.</p>}
    </>
  );
}

interface FormProps { t: DecisionItem; onDone: (message: string) => void; onCancel: () => void }

/** Saves, then reloads everything that shows this task. */
function useSave(run: () => Promise<unknown>, onSaved: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: () => {
      for (const key of ["dashboard", "my-tasks", "list", "task", "comments"]) qc.invalidateQueries({ queryKey: [key] });
      onSaved();
    },
  });
}

function Form({ label, submit, disabled, save, problem, onCancel, children }: { label: string; submit: string; disabled?: boolean; save: ReturnType<typeof useSave>; problem?: string; onCancel: () => void; children: React.ReactNode }) {
  const error = problem || (save.error as Error | null)?.message;
  return (
    <form aria-label={label} className="mt-3 flex flex-col gap-3 rounded-xl bg-surface-container-low p-3" onKeyDown={(e) => { if (e.key === "Escape") onCancel(); }}
      onSubmit={(e) => { e.preventDefault(); if (!disabled && !problem) save.mutate(); }}>
      {children}
      {error && <p role="alert" className="text-sm text-error">{error}</p>}
      <span className="flex gap-2">
        <button className="btn-primary" disabled={disabled || !!problem || save.isPending}>{save.isPending ? "Saving…" : submit}</button>
        <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>
      </span>
    </form>
  );
}

function DatesForm({ t, onDone, onCancel }: FormProps) {
  const [start, setStart] = useState(t.startDate ?? "");
  const [due, setDue] = useState(t.dueDate ?? "");
  const change = { ...(start !== (t.startDate ?? "") && { startDate: start || null }), ...(due !== (t.dueDate ?? "") && { dueDate: due || null }) };
  const save = useSave(() => api.patchTask(t.id, change), () => onDone(`Dates changed for "${t.title}".`));
  return (
    <Form label={`Move dates: ${t.title}`} submit="Save dates" save={save} onCancel={onCancel} disabled={!Object.keys(change).length} problem={start && due && start > due ? "The start date is after the due date." : ""}>
      <span className="flex flex-wrap gap-3">
        <label className="min-w-36 flex-1 sm:flex-none"><span className="mb-1 block text-label-sm text-on-surface-variant">Start date</span><input type="date" autoFocus className="input" value={start} onChange={(e) => setStart(e.target.value)} /></label>
        <label className="min-w-36 flex-1 sm:flex-none"><span className="mb-1 block text-label-sm text-on-surface-variant">Due date</span><input type="date" className="input" value={due} onChange={(e) => setDue(e.target.value)} /></label>
      </span>
    </Form>
  );
}

function PeopleForm({ t, members, onDone, onCancel }: FormProps & { members: Member[] }) {
  const [ids, setIds] = useState(t.assigneeIds);
  const people = members.filter((m) => m.role !== "guest" || t.assigneeIds.includes(m.userId)).sort((a, b) => a.name.localeCompare(b.name));
  const same = ids.length === t.assigneeIds.length && ids.every((id) => t.assigneeIds.includes(id));
  const save = useSave(() => api.patchTask(t.id, { assigneeIds: ids }), () => onDone(ids.length ? `"${t.title}" is now with ${people.filter((m) => ids.includes(m.userId)).map((m) => m.name).join(", ")}.` : `"${t.title}" has no owner now.`));
  return (
    <Form label={`Assign: ${t.title}`} submit="Save" save={save} onCancel={onCancel} disabled={same}>
      <fieldset className="flex max-h-48 flex-wrap gap-1.5 overflow-y-auto">
        <legend className="mb-1.5 text-label-sm text-on-surface-variant">Who should do this?</legend>
        {people.map((m) => {
          const on = ids.includes(m.userId);
          return (
            <label key={m.userId} className={`pill cursor-pointer has-focus-visible:ring-2 has-focus-visible:ring-secondary ${on ? "!border-secondary-container !bg-secondary-container !text-on-secondary-container" : ""}`}>
              <input type="checkbox" className="accent-primary" checked={on} onChange={() => setIds(on ? ids.filter((x) => x !== m.userId) : [...ids, m.userId])} />{m.name}
            </label>
          );
        })}
      </fieldset>
    </Form>
  );
}

function AskForm({ t, members, names, onDone, onCancel }: FormProps & { members: Member[]; names: Map<string, string> }) {
  const who = t.assigneeIds.filter((id) => names.has(id));
  const [body, setBody] = useState(`${who.map((id) => `@${names.get(id)}`).join(" ")} could you share a quick update on this task?`.trim());
  // Name-only people have no account, so nothing can reach them.
  const unreachable = members.filter((m) => m.placeholder && who.includes(m.userId)).map((m) => m.name);
  const save = useSave(() => api.addComment(t.id, { body: body.trim(), mentionIds: who.filter((id) => body.includes(`@${names.get(id)}`)) }), () => onDone(`Comment added to "${t.title}".`));
  return (
    <Form label={`Ask for update: ${t.title}`} submit="Post comment" save={save} onCancel={onCancel} disabled={!body.trim()}>
      <label><span className="mb-1 block text-label-sm text-on-surface-variant">Comment on the task</span>
        <textarea autoFocus rows={2} maxLength={5000} className="input" value={body} onChange={(e) => setBody(e.target.value)} /></label>
      {unreachable.length > 0 && <p className="text-xs text-on-surface-variant">{unreachable.join(", ")} {unreachable.length === 1 ? "has" : "have"} no account yet, so {unreachable.length === 1 ? "they" : "they all"} won't be notified.</p>}
    </Form>
  );
}
