import { useState } from "react";
import type { Priority, Status, Tag, Task } from "@team-pm/shared";
import { Avatar, PRIORITY_STYLE, TagChips, formatDate, isOverdue } from "./shared";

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
    <div className="flex min-h-[26rem] snap-x snap-mandatory gap-3 overflow-x-auto p-3 sm:h-[calc(100%-57px)] sm:snap-none sm:gap-4 sm:p-6">
      {statuses.map((s) => {
        const col = tasks.filter((t) => t.statusId === s.id).sort((a, b) => a.position - b.position);
        return (
          <div key={s.id} role="group" aria-label={`${s.name} column`}
            className={`flex w-[82vw] max-w-xs shrink-0 snap-start flex-col rounded-xl bg-slate-200/60 sm:w-72 sm:max-w-none ${overCol === s.id && dragId ? "ring-2 ring-indigo-400" : ""}`}
            onDragOver={(e) => { if (dragId) { e.preventDefault(); setOverCol(s.id); } }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) { setOverCol(null); setOverCard(null); } }}
            onDrop={(e) => { e.preventDefault(); drop(s.id, overCard); }}>
            <div className="flex items-center gap-2 px-3 py-2 text-sm font-semibold">
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: s.color }} />{s.name}
              <span className="font-normal text-slate-500">{col.length}</span>
            </div>
            <div className="flex-1 space-y-2 overflow-y-auto px-2 pb-2">
              {col.map((t) => (
                <div key={t.id}>
                  {dragId && overCard === t.id && dragId !== t.id && <div className="mb-2 h-1 rounded bg-indigo-400" />}
                  <div draggable={canEdit} tabIndex={0} role="button" aria-label={`Open ${t.title}`}
                    onDragStart={(e) => { setDragId(t.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", t.id); }}
                    onDragEnd={() => { setDragId(null); setOverCol(null); setOverCard(null); }}
                    onDragOver={(e) => { if (dragId) { e.preventDefault(); e.stopPropagation(); setOverCol(s.id); setOverCard(t.id); } }}
                    onClick={() => onOpen(t.id)} onKeyDown={(e) => e.key === "Enter" && onOpen(t.id)}
                    className={`cursor-pointer rounded-lg bg-white p-3 text-sm shadow-sm ring-1 ring-slate-200 hover:ring-indigo-300 ${dragId === t.id ? "opacity-40" : ""} ${activeId === t.id ? "ring-2 ring-indigo-500" : ""}`}>
                    <div className={t.completedAt ? "text-slate-400 line-through" : ""}>{t.title}</div>
                    <div className="mt-2 flex items-center gap-2 text-xs">
                      {t.priority !== "none" && <span className={`chip ${PRIORITY_STYLE[t.priority as Priority]}`}>{t.priority}</span>}
                      {t.blockedCount > 0 && <span className="chip bg-red-50 text-red-700">Blocked</span>}
                      {t.attachmentCount > 0 && <span className="text-slate-500" aria-label={`${t.attachmentCount} attachments`}>{"\u{1F4CE}"} {t.attachmentCount}</span>}
                      {t.recurrence && <span className="text-slate-500" title={`Repeats ${t.recurrence}`}>↻</span>}
                      {t.subtaskCount > 0 && <span className="text-slate-500">{t.subtaskDone}/{t.subtaskCount}</span>}
                      {t.dueDate && <span className={isOverdue(t) ? "font-semibold text-red-600" : "text-slate-500"}>{formatDate(t.dueDate)}</span>}
                      <span className="ml-auto flex -space-x-1">{t.assigneeIds.slice(0, 3).map((id) => <Avatar key={id} name={names.get(id) ?? "?"} />)}</span>
                    </div>
                    {t.tagIds.length > 0 && <div className="mt-2"><TagChips ids={t.tagIds} byId={tagsById} max={3} /></div>}
                    {/* Fingers cannot drag cards, so touch screens get a plain "move to" control instead. */}
                    {canEdit && (
                      <select aria-label={`Move ${t.title} to another column`} value={t.statusId}
                        className="mt-2 hidden w-full rounded-md border border-slate-300 bg-white px-2 py-2 text-base pointer-coarse:block"
                        onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}
                        onChange={(e) => { const to = e.target.value; if (to !== t.statusId) onMove(t.id, to, positionFor(tasks.filter((x) => x.statusId === to), null, t.id)); }}>
                        {statuses.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
                      </select>
                    )}
                  </div>
                </div>
              ))}
              {dragId && overCol === s.id && !overCard && <div className="h-1 rounded bg-indigo-400" />}
              {canEdit && <AddCard onAdd={(title) => onAdd(s.id, title)} />}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function AddCard({ onAdd }: { onAdd: (title: string) => void }) {
  const [v, setV] = useState("");
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (v.trim()) { onAdd(v.trim()); setV(""); } }}>
      <input className="w-full rounded-lg bg-transparent px-3 py-2 text-sm outline-none placeholder:text-slate-500 focus:bg-white" placeholder="+ Add task"
        aria-label="Add task to this column" value={v} onChange={(e) => setV(e.target.value)} />
    </form>
  );
}
