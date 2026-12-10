import { useState } from "react";
import { formatDuration, type Priority, type Status, type Tag, type Task, describeRepeat } from "@team-pm/shared";
import { Avatar, Icon, PriorityChip, TagChips, formatDate, isOverdue } from "./shared";

interface Props {
  statuses: Status[];
  tasks: Task[];
  names: Map<string, string>;
  tagsById: Map<string, Tag>;
  canEdit: boolean;
  activeId: string | null;
  onOpen: (id: string) => void;
  onAdd: (statusId: string, title: string) => void;
  onMove: (taskId: string, statusId: string, position: number) => void;
}

/** Position for a card dropped before `beforeId` (or at the end) in a column; fractional so only one row changes. */
export function positionFor(column: Task[], beforeId: string | null, movingId: string): number {
  const items = column.filter((t) => t.id !== movingId).sort((a, b) => a.position - b.position);
  if (!items.length) return 1000;
  const idx = beforeId ? items.findIndex((t) => t.id === beforeId) : items.length;
  if (idx === -1) return items[items.length - 1].position + 1000;
  if (idx === 0) return items[0].position - 1000;
  if (idx >= items.length) return items[items.length - 1].position + 1000;
  return (items[idx - 1].position + items[idx].position) / 2;
}

export default function Board({ statuses, tasks, names, tagsById, canEdit, activeId, onOpen, onAdd, onMove }: Props) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<string | null>(null);
  const [overCard, setOverCard] = useState<string | null>(null);

  const drop = (statusId: string, beforeId: string | null) => {
    if (!dragId) return;
    const col = tasks.filter((t) => t.statusId === statusId).sort((a, b) => a.position - b.position);
    onMove(dragId, statusId, positionFor(col, beforeId, dragId));
    setDragId(null); setOverCol(null); setOverCard(null);
  };

  return (
    <div>
    <div className="flex min-h-[26rem] snap-x snap-mandatory items-start gap-3 overflow-x-auto p-3 sm:snap-none sm:p-5">
      {statuses.map((s) => {
        const col = tasks.filter((t) => t.statusId === s.id).sort((a, b) => a.position - b.position);
        return (
          <div key={s.id} role="group" aria-label={`${s.name} column`}
            className={`flex w-[82vw] max-w-xs shrink-0 snap-start flex-col gap-2 rounded-panel bg-surface-container-low p-2 sm:w-72 sm:max-w-none ${overCol === s.id && dragId ? "ring-2 ring-secondary" : ""}`}
            onDragOver={(e) => { if (dragId) { e.preventDefault(); setOverCol(s.id); } }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) { setOverCol(null); setOverCard(null); } }}
            onDrop={(e) => { e.preventDefault(); drop(s.id, overCard); }}>
            <div className="flex items-center gap-2 px-1 pt-1">
              <span className="h-2 w-2 rounded-full" style={{ background: s.color }} aria-hidden="true" />
              <h2 className="text-sm font-semibold text-on-surface">{s.name}</h2>
              <span className="rounded-full bg-surface-container-highest px-2 py-0.5 font-mono text-[11px] leading-[14px] font-medium text-on-surface-variant tabular-nums">{col.length}</span>
            </div>
            <div className="flex-1 space-y-2">
              {col.map((t) => (
                <div key={t.id}>
                  {dragId && overCard === t.id && dragId !== t.id && <div className="mb-2 h-1 rounded bg-secondary" />}
                  <div draggable={canEdit} tabIndex={0} role="button" aria-label={`Open ${t.title}`}
                    onDragStart={(e) => { setDragId(t.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", t.id); }}
                    onDragEnd={() => { setDragId(null); setOverCol(null); setOverCard(null); }}
                    onDragOver={(e) => { if (dragId) { e.preventDefault(); e.stopPropagation(); setOverCol(s.id); setOverCard(t.id); } }}
                    onClick={() => onOpen(t.id)} onKeyDown={(e) => e.key === "Enter" && onOpen(t.id)}
                    className={`flex cursor-pointer flex-col gap-2 rounded-panel border bg-surface-container-lowest p-3 text-sm transition-colors duration-100 ${canEdit ? "active:cursor-grabbing" : ""} ${dragId === t.id ? "opacity-40" : ""} ${activeId === t.id ? "border-secondary ring-1 ring-secondary" : "border-outline-variant hover:border-outline"}`}>
                    <div className={`font-medium text-pretty ${t.completedAt ? "text-on-surface-variant line-through" : "text-on-surface"}`}>{t.title}</div>
                    {t.tagIds.length > 0 && <TagChips ids={t.tagIds} byId={tagsById} max={3} />}
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <PriorityChip priority={t.priority as Priority} />
                      {t.blockedCount > 0 && <span className="chip bg-error-container text-on-error-container">Blocked by {t.blockedCount}</span>}
                      {t.attachmentCount > 0 && <span className="inline-flex items-center gap-0.5 text-slate-500" aria-label={`${t.attachmentCount} attachments`}><Icon name="attach_file" size={13} />{t.attachmentCount}</span>}
                      {t.recurrence && <span className="inline-flex text-slate-500" title={`Repeats ${describeRepeat(t)}`} aria-label={`Repeats ${describeRepeat(t)}`}><Icon name="repeat" size={13} /></span>}
                      {t.subtaskCount > 0 && <span className="inline-flex items-center gap-0.5 text-on-surface-variant tabular-nums" title="Subtasks done"><Icon name="check_circle" size={12} />{t.subtaskDone}/{t.subtaskCount} subtasks</span>}
                      {t.trackedSec > 0 && <span className="inline-flex items-center gap-0.5 text-on-surface-variant tabular-nums" title="Time tracked"><Icon name="schedule" size={12} />{formatDuration(t.trackedSec)}</span>}
                      {t.dueDate && <span className={`inline-flex items-center gap-1 tabular-nums ${isOverdue(t) ? "font-semibold text-error" : "text-on-surface-variant"}`}><Icon name="calendar_today" size={12} />{formatDate(t.dueDate)}</span>}
                      <span className="ml-auto flex -space-x-1">{t.assigneeIds.slice(0, 3).map((id) => <Avatar key={id} name={names.get(id) ?? "?"} />)}</span>
                    </div>
                                        {/* Fingers cannot drag cards, so touch screens get a plain "move to" control instead. */}
                    {canEdit && (
                      <select aria-label={`Move ${t.title} to another column`} value={t.statusId}
                        className="hidden w-full rounded-md border border-outline-variant bg-surface-container-lowest px-2 py-2 text-base pointer-coarse:block"
                        onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}
                        onChange={(e) => { const to = e.target.value; if (to !== t.statusId) onMove(t.id, to, positionFor(tasks.filter((x) => x.statusId === to), null, t.id)); }}>
                        {statuses.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
                      </select>
                    )}
                  </div>
                </div>
              ))}
              {dragId && overCol === s.id && !overCard && <div className="h-1 rounded bg-secondary" />}
              {canEdit && <AddCard onAdd={(title) => onAdd(s.id, title)} />}
            </div>
          </div>
        );
      })}
    </div>
    <p className="px-3 pb-4 text-xs text-on-surface-variant sm:px-5">
      {canEdit
        ? <><span className="pointer-coarse:hidden">Drag a card between columns to change its status.</span><span className="hidden pointer-coarse:inline">Use "move to" on a card to change its status.</span> Columns are the list's statuses{" "}(admins can edit them under the "..." menu).</>
        : "Columns are the list's statuses."}
    </p>
    </div>
  );
}

function AddCard({ onAdd }: { onAdd: (title: string) => void }) {
  const [v, setV] = useState("");
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (v.trim()) { onAdd(v.trim()); setV(""); } }}>
      <input className="w-full rounded-md bg-transparent px-2 py-1.5 text-sm outline-none placeholder:text-on-surface-variant hover:bg-surface-container focus:bg-surface-container-lowest pointer-coarse:min-h-11" placeholder="+ Add task"
        aria-label="Add task to this column" value={v} onChange={(e) => setV(e.target.value)} />
    </form>
  );
}
