import { useState, type ReactNode } from "react";
import { formatDuration, isTaskState, type Priority, type Status, type Tag, type Task, describeRepeat } from "@team-pm/shared";
import { ReasonLine } from "./ReasonDialog";
import { AvatarStack, DueDate, Icon, PriorityChip, SpaceTile, TagChips, colorVar, type PlaceOf } from "./shared";

interface Props {
  statuses: Status[];
  tasks: Task[];
  names: Map<string, string>;
  tagsById: Map<string, Tag>;
  canEdit: boolean;
  activeId: string | null;
  onOpen: (id: string) => void;
  /** Leave out where a new card would not know which list it belongs to. */
  onAdd?: (statusId: string, title: string) => void;
  onMove: (taskId: string, statusId: string, position: number) => void;
  /** For boards that mix lists: where each task lives, which columns it can go to, and a fixed card order. */
  placeOf?: PlaceOf;
  statusesFor?: (t: Task) => Status[];
  sorted?: boolean;
  note?: ReactNode;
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

export default function Board({ statuses, tasks, names, tagsById, canEdit, activeId, onOpen, onAdd, onMove, placeOf, statusesFor, sorted = false, note }: Props) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<string | null>(null);
  const [overCard, setOverCard] = useState<string | null>(null);

  const column = (statusId: string) => { const c = tasks.filter((t) => t.statusId === statusId); return sorted ? c : c.sort((a, b) => a.position - b.position); };
  // While a card is dragged, columns its own list does not have are dimmed and do not accept it.
  const dragged = dragId ? tasks.find((t) => t.id === dragId) : undefined;
  const accepts = (statusId: string) => !dragged || !statusesFor || statusesFor(dragged).some((s) => s.id === statusId);

  const drop = (statusId: string, beforeId: string | null) => {
    if (!dragId) return;
    const col = column(statusId);
    onMove(dragId, statusId, positionFor(col, beforeId, dragId));
    setDragId(null); setOverCol(null); setOverCard(null);
  };

  return (
    <div>
    <div className="flex min-h-[26rem] snap-x snap-mandatory items-start gap-3 overflow-x-auto p-3 sm:snap-none sm:p-5">
      {statuses.map((s) => {
        const col = column(s.id);
        const open = accepts(s.id);
        return (
          <div key={s.id} role="group" aria-label={`${s.name} column`}
            className={`flex w-[82vw] max-w-xs shrink-0 snap-start flex-col gap-2 rounded-2xl tint-soft p-2 sm:w-72 sm:max-w-none ${open ? "" : "opacity-40"} ${overCol === s.id && dragId ? "ring-2 ring-secondary" : ""}`} style={colorVar(s.color)}
            onDragOver={(e) => { if (dragId && open) { e.preventDefault(); setOverCol(s.id); } }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) { setOverCol(null); setOverCard(null); } }}
            onDrop={(e) => { e.preventDefault(); drop(s.id, overCard); }}>
            <div className="flex items-center gap-2 px-1.5 py-1">
              <span className="fill h-2.5 w-2.5 rounded-full" aria-hidden="true" />
              <h2 className="tint-ink text-sm font-semibold">{s.name}</h2>
              <span className="tint tint-ink ml-auto min-w-6 rounded-full px-2 py-0.5 text-center text-[11px] leading-[14px] font-semibold tabular-nums">{col.length}</span>
            </div>
            <div className="flex-1 space-y-2">
              {col.map((t) => (
                <div key={t.id}>
                  {dragId && overCard === t.id && dragId !== t.id && <div className="mb-2 h-1 rounded bg-secondary" />}
                  <div draggable={canEdit} tabIndex={0} role="button" aria-label={`Open ${t.title}`}
                    onDragStart={(e) => { setDragId(t.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", t.id); }}
                    onDragEnd={() => { setDragId(null); setOverCol(null); setOverCard(null); }}
                    onDragOver={(e) => { if (dragId && open && !sorted) { e.preventDefault(); e.stopPropagation(); setOverCol(s.id); setOverCard(t.id); } }}
                    onClick={() => onOpen(t.id)} onKeyDown={(e) => e.key === "Enter" && onOpen(t.id)}
                    className={`flex cursor-pointer flex-col gap-2 rounded-panel border bg-surface-container-lowest p-3 text-sm shadow-sm transition-[border-color,box-shadow,transform] duration-150 motion-safe:hover:-translate-y-px hover:shadow-lift ${canEdit ? "active:cursor-grabbing" : ""} ${dragId === t.id ? "opacity-40" : ""} ${activeId === t.id ? "border-secondary ring-1 ring-secondary" : "border-outline-variant/60 hover:border-outline"}`}>
                    <div className={`font-medium text-pretty ${t.completedAt || t.standing === "closed" ? "text-on-surface-variant line-through" : "text-on-surface"}`}>{t.title}</div>
                    <ReasonLine info={t.state} wrap />
                    {placeOf && <Place place={placeOf(t)} />}
                    {t.tagIds.length > 0 && <TagChips ids={t.tagIds} byId={tagsById} max={3} />}
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <PriorityChip priority={t.priority as Priority} />
                      {t.blockedCount > 0 && <span className="chip bg-error-container text-on-error-container">Blocked by {t.blockedCount}</span>}
                      {t.attachmentCount > 0 && <span className="inline-flex items-center gap-0.5 text-slate-500" aria-label={`${t.attachmentCount} attachments`}><Icon name="attach_file" size={13} />{t.attachmentCount}</span>}
                      {t.recurrence && <span className="inline-flex text-slate-500" title={`Repeats ${describeRepeat(t)}`} aria-label={`Repeats ${describeRepeat(t)}`}><Icon name="repeat" size={13} /></span>}
                      {t.subtaskCount > 0 && <span className="inline-flex items-center gap-0.5 text-on-surface-variant tabular-nums" title="Subtasks done"><Icon name="check_circle" size={12} />{t.subtaskDone}/{t.subtaskCount} subtasks</span>}
                      {t.trackedSec > 0 && <span className="inline-flex items-center gap-0.5 text-on-surface-variant tabular-nums" title="Time tracked"><Icon name="schedule" size={12} />{formatDuration(t.trackedSec)}</span>}
                      <DueDate task={t} icon />
                      <span className="ml-auto"><AvatarStack ids={t.assigneeIds} names={names} /></span>
                    </div>
                                        {/* Fingers cannot drag cards, so touch screens get a plain "move to" control instead. */}
                    {canEdit && (
                      <select aria-label={`Move ${t.title} to another column`} value={t.statusId}
                        className="hidden w-full rounded-md border border-outline-variant bg-surface-container-lowest px-2 py-2 text-base pointer-coarse:block"
                        onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}
                        onChange={(e) => { const to = e.target.value; if (to !== t.statusId) onMove(t.id, to, positionFor(tasks.filter((x) => x.statusId === to), null, t.id)); }}>
                        {(statusesFor?.(t) ?? statuses).map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
                      </select>
                    )}
                  </div>
                </div>
              ))}
              {dragId && overCol === s.id && !overCard && <div className="h-1 rounded bg-secondary" />}
              {canEdit && onAdd && !isTaskState(s.id) && <AddCard onAdd={(title) => onAdd(s.id, title)} />}
            </div>
          </div>
        );
      })}
    </div>
    <p className="px-3 pb-4 text-xs text-on-surface-variant sm:px-5">
      {canEdit
        ? <><span className="pointer-coarse:hidden">Drag a card between columns to change its status.</span><span className="hidden pointer-coarse:inline">Use "move to" on a card to change its status.</span> {note ?? <>Columns are the list's statuses{" "}(admins can edit them under the "..." menu).</>}</>
        : note ?? "Columns are the list's statuses."}
    </p>
    </div>
  );
}

function Place({ place }: { place: ReturnType<PlaceOf> }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs text-on-surface-variant">
      {place.space && <SpaceTile space={place.space} className="h-4 w-4 rounded text-[9px]" />}
      <span className="truncate">{place.space ? `${place.space.name} / ` : ""}{place.list}</span>
    </span>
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
