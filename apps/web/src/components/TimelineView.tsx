import { useEffect, useMemo, useRef, useState, Fragment } from "react";
import type { Status, Task } from "@team-pm/shared";
import { useIsPhone } from "../hooks";

interface Props {
  tasks: Task[];
  deps: { taskId: string; blockedById: string }[];
  statuses: Status[];
  canEdit: boolean;
  activeId: string | null;
  onOpen: (id: string) => void;
  onReschedule: (taskId: string, startDate: string | null, dueDate: string | null) => void;
}

const DAY_MS = 864e5;
const ROW = 36;
const LABEL_W_WIDE = 230;
const dayIndex = (iso: string) => Math.floor(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / DAY_MS);
const isoOf = (idx: number) => new Date(idx * DAY_MS).toISOString().slice(0, 10);
const todayIdx = () => { const d = new Date(); return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS); };

export default function TimelineView({ tasks, deps, statuses, canEdit, activeId, onOpen, onReschedule }: Props) {
  const labelW = useIsPhone() ? 110 : LABEL_W_WIDE;
  const [zoom, setZoom] = useState<"day" | "week">("day");
  const dayW = zoom === "day" ? 30 : 12;
  const scroller = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: string; startX: number; delta: number } | null>(null);
  const statusById = useMemo(() => new Map(statuses.map((s) => [s.id, s])), [statuses]);

  const scheduled = useMemo(
    () => tasks.filter((t) => t.startDate || t.dueDate).sort((a, b) => (a.startDate ?? a.dueDate!).localeCompare(b.startDate ?? b.dueDate!) || a.position - b.position),
    [tasks],
  );
  const unscheduled = tasks.length - scheduled.length;

  const { first, days } = useMemo(() => {
    const t0 = todayIdx();
    let lo = t0 - 7, hi = t0 + 35;
    for (const t of scheduled) {
      lo = Math.min(lo, dayIndex(t.startDate ?? t.dueDate!) - 3);
      hi = Math.max(hi, dayIndex(t.dueDate ?? t.startDate!) + 10);
    }
    return { first: lo, days: hi - lo + 1 };
  }, [scheduled]);

  // Start the view near today.
  useEffect(() => { scroller.current?.scrollTo({ left: Math.max(0, (todayIdx() - first - 5) * dayW) }); }, [zoom]); // eslint-disable-line react-hooks/exhaustive-deps

  const barOf = (t: Task) => {
    const s = dayIndex(t.startDate ?? t.dueDate!), e = dayIndex(t.dueDate ?? t.startDate!);
    const shift = drag?.id === t.id ? drag.delta : 0;
    const a = Math.min(s, e) + shift, b = Math.max(s, e) + shift;
    return { x: (a - first) * dayW, w: (b - a + 1) * dayW };
  };
  const rowOf = useMemo(() => new Map(scheduled.map((t, i) => [t.id, i])), [scheduled]);

  const onMove = (e: React.MouseEvent) => { if (drag) setDrag({ ...drag, delta: Math.round((e.clientX - drag.startX) / dayW) }); };
  const endDrag = () => {
    if (!drag) return;
    const t = tasks.find((x) => x.id === drag.id);
    if (t && drag.delta !== 0) {
      const move = (iso: string | null) => (iso ? isoOf(dayIndex(iso) + drag.delta) : null);
      onReschedule(t.id, move(t.startDate), move(t.dueDate));
    }
    setDrag(null);
  };

  const months = useMemo(() => {
    const out: { label: string; x: number }[] = [];
    let last = "";
    for (let i = 0; i < days; i++) {
      const d = new Date((first + i) * DAY_MS), key = `${d.getUTCFullYear()}-${d.getUTCMonth()}`;
      if (key !== last) { out.push({ label: d.toLocaleString(undefined, { month: "short", year: "numeric", timeZone: "UTC" }), x: i * dayW }); last = key; }
    }
    return out;
  }, [first, days, dayW]);

  const width = days * dayW, height = scheduled.length * ROW;
  const t0 = todayIdx();

  if (scheduled.length === 0) {
    return <p className="m-3 rounded-lg sm:m-6 bg-surface-container-lowest p-6 text-center text-slate-500 ring-1 ring-slate-200">No tasks have a start or due date yet. Set dates on a task, or drag tasks onto the calendar, and they will appear here.</p>;
  }

  return (
    <div className="p-3 sm:p-6">
      <div className="mb-3 flex items-center gap-3 text-sm">
        <div className="flex rounded-md bg-slate-200 p-0.5" role="group" aria-label="Zoom">
          {(["day", "week"] as const).map((z) => <button key={z} onClick={() => setZoom(z)} aria-pressed={zoom === z} className={`rounded px-3 py-1 capitalize pointer-coarse:py-2.5 ${zoom === z ? "bg-surface-container-lowest font-medium shadow-sm" : "text-slate-600"}`}>{z}</button>)}
        </div>
        <button className="btn-ghost" onClick={() => scroller.current?.scrollTo({ left: Math.max(0, (t0 - first - 5) * dayW), behavior: "smooth" })}>Today</button>
        {unscheduled > 0 && <span className="text-slate-500">{unscheduled} task{unscheduled === 1 ? "" : "s"} without dates not shown</span>}
        {canEdit && <span className="ml-auto text-xs text-slate-500">Drag a bar to move a task. Arrows show what blocks what.</span>}
      </div>
      <div className="flex overflow-hidden card ">
        <div className="shrink-0 border-r border-slate-200" style={{ width: labelW }}>
          <div className="h-12 border-b border-slate-200 bg-slate-50 px-3 text-xs font-medium leading-[3rem] text-slate-500">Task</div>
          {scheduled.map((t) => (
            <button key={t.id} onClick={() => onOpen(t.id)} style={{ height: ROW }} title={t.title}
              className={`flex w-full items-center gap-2 border-b border-outline-variant px-3 text-left text-sm hover:bg-surface-container-low ${activeId === t.id ? "bg-secondary-container" : ""}`}>
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: statusById.get(t.statusId)?.color }} />
              <span className={`truncate ${t.completedAt || t.standing === "closed" ? "text-slate-400 line-through" : ""}`}>{t.title}</span>
            </button>
          ))}
        </div>
        <div ref={scroller} className="min-w-0 flex-1 select-none overflow-x-auto" onMouseMove={onMove} onMouseUp={endDrag} onMouseLeave={endDrag}>
          <div style={{ width }} className="relative">
            <div className="relative h-12 border-b border-slate-200 bg-slate-50">
              {months.map((m) => <div key={m.x} className="absolute top-0 border-l border-slate-200 px-1 text-xs font-medium text-slate-600" style={{ left: m.x, height: 24 }}>{m.label}</div>)}
              {zoom === "week" && Array.from({ length: days }, (_, i) => {
                const d = new Date((first + i) * DAY_MS);
                if (d.getUTCDay() !== 1) return null;
                const end = new Date((first + i + 6) * DAY_MS);
                const fmt = (x: Date, withMonth: boolean) => x.toLocaleDateString(undefined, withMonth ? { month: "short", day: "numeric", timeZone: "UTC" } : { day: "numeric", timeZone: "UTC" });
                return <div key={i} className="absolute bottom-0 truncate border-l border-outline-variant px-1 text-[10px] text-on-surface-variant tabular-nums" style={{ left: i * dayW, width: dayW * 7, height: 20 }}>{fmt(d, true)} – {fmt(end, end.getUTCMonth() !== d.getUTCMonth())}</div>;
              })}
              {zoom === "day" && Array.from({ length: days }, (_, i) => {
                const d = new Date((first + i) * DAY_MS);
                return <div key={i} className={`absolute bottom-0 text-center text-[10px] ${first + i === t0 ? "font-bold text-primary" : "text-slate-400"}`} style={{ left: i * dayW, width: dayW, height: 20 }}>{d.getUTCDate()}</div>;
              })}
            </div>
            <div className="relative" style={{ height }}>
              {Array.from({ length: days }, (_, i) => {
                const dow = new Date((first + i) * DAY_MS).getUTCDay();
                if (dow === 1) return <div key={i} className="absolute top-0 w-px bg-outline-variant" style={{ left: i * dayW, height }} />;
                return dow === 0 || dow === 6 ? <div key={i} className="absolute top-0 bg-slate-50" style={{ left: i * dayW, width: dayW, height }} /> : null;
              })}
              {scheduled.map((_, i) => <div key={i} className="absolute left-0 right-0 border-b border-outline-variant" style={{ top: (i + 1) * ROW - 1 }} />)}
              <div className="absolute top-0 w-px bg-primary" style={{ left: (t0 - first) * dayW + dayW / 2, height }} aria-label="Today" />
              <svg className="pointer-events-none absolute left-0 top-0" width={width} height={height} aria-hidden="true">
                <defs><marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L8 4L0 8z" fill="#ef4444" /></marker></defs>
                {deps.map((d) => {
                  const from = rowOf.get(d.blockedById), to = rowOf.get(d.taskId);
                  if (from === undefined || to === undefined) return null;
                  const a = barOf(scheduled[from]), b = barOf(scheduled[to]);
                  const x1 = a.x + a.w, y1 = from * ROW + ROW / 2, x2 = b.x, y2 = to * ROW + ROW / 2;
                  const mid = Math.max(x1 + 8, Math.min(x2 - 8, (x1 + x2) / 2));
                  return <path key={`${d.taskId}-${d.blockedById}`} d={`M${x1} ${y1} H${mid} V${y2} H${x2 - 1}`} fill="none" stroke="#ef4444" strokeWidth="1.5" markerEnd="url(#arrow)" opacity="0.8" />;
                })}
              </svg>
              {scheduled.map((t, i) => {
                const { x, w } = barOf(t), st = statusById.get(t.statusId);
                const label = `${t.completedAt ? "Done" : st?.name ?? ""}${t.dueDate ? ` · ${new Date(t.dueDate + "T00:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : ""}`;
                return (
                  <Fragment key={t.id}>
                  <span aria-hidden="true" className="pointer-events-none absolute truncate whitespace-nowrap text-[11px] text-on-surface-variant tabular-nums" style={{ left: x + Math.max(w, dayW * 0.8) + 6, top: i * ROW + 6, lineHeight: `${ROW - 12}px`, maxWidth: 160 }}>{label}</span>
                  <div role="button" tabIndex={0} aria-label={`${t.title}, ${t.startDate ?? ""} to ${t.dueDate ?? ""}`}
                    onMouseDown={(e) => { if (canEdit && e.button === 0) setDrag({ id: t.id, startX: e.clientX, delta: 0 }); }}
                    onClick={() => { if (!drag || drag.delta === 0) onOpen(t.id); }} onKeyDown={(e) => e.key === "Enter" && onOpen(t.id)}
                    className={`absolute flex items-center overflow-hidden rounded-full px-2 text-xs text-white ${canEdit ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"} ${t.completedAt || t.standing ? "opacity-50" : ""} ${activeId === t.id ? "ring-2 ring-on-surface" : ""}`}
                    style={{ left: x, width: Math.max(w, dayW * 0.8), top: i * ROW + 6, height: ROW - 12, background: st?.color ?? "#6366f1" }}>
                    {w > 60 && <span className="truncate">{t.title}</span>}
                    {t.blockedCount > 0 && <span className="ml-auto pl-1" title="Blocked">⛔</span>}
                  </div>
                  </Fragment>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
