import { useMemo, useState } from "react";
import type { Task } from "@team-pm/shared";
import { toIsoDate } from "./filters";

interface Props {
  tasks: Task[];
  canEdit: boolean;
  activeId: string | null;
  onOpen: (id: string) => void;
  onReschedule: (taskId: string, date: string | null) => void;
}

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export default function CalendarView({ tasks, canEdit, activeId, onOpen, onReschedule }: Props) {
  const [cursor, setCursor] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [dragId, setDragId] = useState<string | null>(null);
  const [overDay, setOverDay] = useState<string | null>(null);
  const today = toIsoDate(new Date());

  const days = useMemo(() => {
    const start = new Date(cursor); start.setDate(1 - start.getDay());
    return Array.from({ length: 42 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d; });
  }, [cursor]);

  const byDay = useMemo(() => {
    const m = new Map<string, Task[]>();
    tasks.forEach((t) => t.dueDate && m.set(t.dueDate, [...(m.get(t.dueDate) ?? []), t]));
    return m;
  }, [tasks]);
  const unscheduled = tasks.filter((t) => !t.dueDate && !t.completedAt);

  const drop = (date: string | null) => { if (dragId) onReschedule(dragId, date); setDragId(null); setOverDay(null); };
  const shift = (n: number) => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + n, 1));
  const chip = (t: Task) => (
    <button key={t.id} draggable={canEdit} onDragStart={(e) => { setDragId(t.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", t.id); }}
      onDragEnd={() => { setDragId(null); setOverDay(null); }} onClick={() => onOpen(t.id)} title={t.title}
      className={`block w-full truncate rounded px-1.5 py-0.5 text-left text-xs ${t.completedAt ? "bg-slate-100 text-slate-400 line-through" : "bg-indigo-50 text-indigo-900 hover:bg-indigo-100"} ${activeId === t.id ? "ring-2 ring-indigo-500" : ""} ${dragId === t.id ? "opacity-40" : ""}`}>
      {t.priority === "urgent" || t.priority === "high" ? <span className={`mr-1 inline-block h-1.5 w-1.5 rounded-full ${t.priority === "urgent" ? "bg-red-500" : "bg-orange-500"}`} /> : null}
      {t.title}
    </button>
  );

  return (
    <div className="flex h-[calc(100%-110px)] min-h-96 gap-4 p-6">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="mb-3 flex items-center gap-2">
          <h2 className="mr-auto text-lg font-semibold" aria-live="polite">{cursor.toLocaleString(undefined, { month: "long", year: "numeric" })}</h2>
          <button className="btn-ghost" onClick={() => shift(-1)} aria-label="Previous month">←</button>
          <button className="btn-ghost" onClick={() => { const d = new Date(); setCursor(new Date(d.getFullYear(), d.getMonth(), 1)); }}>Today</button>
          <button className="btn-ghost" onClick={() => shift(1)} aria-label="Next month">→</button>
        </div>
        <div className="grid grid-cols-7 gap-px overflow-hidden rounded-lg bg-slate-200 text-sm ring-1 ring-slate-200" role="grid">
          {DOW.map((d) => <div key={d} className="bg-slate-100 py-1 text-center text-xs font-medium text-slate-500" role="columnheader">{d}</div>)}
          {days.map((d) => {
            const key = toIsoDate(d), inMonth = d.getMonth() === cursor.getMonth(), list = byDay.get(key) ?? [];
            return (
              <div key={key} role="gridcell" aria-label={d.toDateString()}
                onDragOver={(e) => { if (dragId) { e.preventDefault(); setOverDay(key); } }}
                onDragLeave={() => setOverDay((o) => (o === key ? null : o))}
                onDrop={(e) => { e.preventDefault(); drop(key); }}
                className={`min-h-24 space-y-0.5 p-1 ${inMonth ? "bg-white" : "bg-slate-50 text-slate-400"} ${overDay === key ? "ring-2 ring-inset ring-indigo-400" : ""}`}>
                <div className={`mb-0.5 text-xs ${key === today ? "inline-grid h-5 w-5 place-items-center rounded-full bg-indigo-600 font-semibold text-white" : ""}`}>{d.getDate()}</div>
                {list.slice(0, 4).map(chip)}
                {list.length > 4 && <div className="px-1 text-xs text-slate-500">+{list.length - 4} more</div>}
              </div>
            );
          })}
        </div>
      </div>
      <aside className="w-56 shrink-0 overflow-y-auto" aria-label="Unscheduled tasks">
        <div className="mb-2 text-sm font-semibold">Unscheduled <span className="font-normal text-slate-500">{unscheduled.length}</span></div>
        <div className={`space-y-1 rounded-lg bg-white p-2 ring-1 ring-slate-200 ${overDay === "none" ? "ring-2 ring-indigo-400" : ""}`}
          onDragOver={(e) => { if (dragId) { e.preventDefault(); setOverDay("none"); } }} onDragLeave={() => setOverDay(null)}
          onDrop={(e) => { e.preventDefault(); drop(null); }}>
          {unscheduled.length === 0 && <p className="px-1 py-2 text-xs text-slate-400">Everything has a date. Drop a task here to clear its date.</p>}
          {unscheduled.map(chip)}
        </div>
        {canEdit && <p className="mt-2 text-xs text-slate-500">Drag tasks onto a day to set the due date.</p>}
      </aside>
    </div>
  );
}
