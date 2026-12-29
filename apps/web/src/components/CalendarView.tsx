import { useMemo, useState } from "react";
import { STATE_LABEL, upcomingRepeats, type Task } from "@team-pm/shared";
import { STATE_ICON } from "./ReasonDialog";
import { Icon } from "./shared";
import { toIsoDate } from "./filters";

interface Props {
  tasks: Task[];
  canEdit: boolean;
  activeId: string | null;
  onOpen: (id: string) => void;
  onReschedule: (taskId: string, date: string | null) => void;
}

const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export default function CalendarView({ tasks, canEdit, activeId, onOpen, onReschedule }: Props) {
  const [cursor, setCursor] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [dragId, setDragId] = useState<string | null>(null);
  const [overDay, setOverDay] = useState<string | null>(null);
  const [selected, setSelected] = useState(() => toIsoDate(new Date())); // the day shown in the phone agenda
  const today = toIsoDate(new Date());

  const days = useMemo(() => {
    const start = new Date(cursor); start.setDate(1 - ((start.getDay() + 6) % 7)); // weeks start on Monday
    return Array.from({ length: 42 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d; });
  }, [cursor]);

  const byDay = useMemo(() => {
    const m = new Map<string, Task[]>();
    tasks.forEach((t) => t.dueDate && m.set(t.dueDate, [...(m.get(t.dueDate) ?? []), t]));
    return m;
  }, [tasks]);
  // Later copies of repeating tasks that do not exist yet: shown as previews on the days in view.
  const ahead = useMemo(() => {
    const m = new Map<string, Task[]>(), last = toIsoDate(days[41]);
    for (const t of tasks) for (const d of upcomingRepeats(t, today, last)) m.set(d, [...(m.get(d) ?? []), t]);
    return m;
  }, [tasks, days, today]);
  const preview = (t: Task) => (
    <button key={`next-${t.id}`} onClick={() => onOpen(t.id)} title={`Upcoming repeat: ${t.title}`} aria-label={`Upcoming repeat: ${t.title}`}
      className="flex w-full items-center gap-1 rounded border border-dashed border-outline-variant px-1.5 py-0.5 text-left text-xs text-on-surface-variant hover:bg-surface-container-low pointer-coarse:py-2">
      <Icon name="repeat" size={12} className="shrink-0" /><span className="truncate">{t.title}</span>
    </button>
  );
  const unscheduled = tasks.filter((t) => !t.dueDate && !t.completedAt && t.standing !== "closed");

  const drop = (date: string | null) => { if (dragId) onReschedule(dragId, date); setDragId(null); setOverDay(null); };
  const shift = (n: number) => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + n, 1));
  const chip = (t: Task) => (
    <button key={t.id} draggable={canEdit} onDragStart={(e) => { setDragId(t.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", t.id); }}
      onDragEnd={() => { setDragId(null); setOverDay(null); }} onClick={() => onOpen(t.id)} title={t.state ? `${t.title} (${STATE_LABEL[t.state.state]}: ${t.state.reason})` : t.title}
      className={`block w-full truncate rounded px-1.5 py-0.5 text-left text-xs pointer-coarse:py-2 ${t.completedAt || t.standing === "closed" ? "bg-slate-100 text-slate-400 line-through" : "bg-indigo-50 text-indigo-900 hover:bg-indigo-100"} ${activeId === t.id ? "ring-2 ring-indigo-500" : ""} ${dragId === t.id ? "opacity-40" : ""}`}>
      {t.priority === "urgent" || t.priority === "high" ? <span className={`mr-1 inline-block h-1.5 w-1.5 rounded-full ${t.priority === "urgent" ? "bg-red-500" : "bg-warning"}`} /> : null}
      {t.state && <Icon name={STATE_ICON[t.state.state]} size={11} className="mr-1 inline" label={STATE_LABEL[t.state.state]} />}{t.title}
    </button>
  );

  // Touch screens cannot drag, so each task there gets a date box instead.
  const withDate = (t: Task) => (
    <div key={t.id} className="flex items-center gap-2">
      <div className="min-w-0 flex-1">{chip(t)}</div>
      {canEdit && <input type="date" aria-label={`Due date for ${t.title}`} value={t.dueDate ?? ""} onChange={(e) => onReschedule(t.id, e.target.value || null)}
        className="hidden w-36 shrink-0 rounded-md border border-slate-300 bg-surface-container-lowest px-2 py-1.5 text-base pointer-coarse:block" />}
    </div>
  );
  const agenda = byDay.get(selected) ?? [], agendaNext = ahead.get(selected) ?? [];

  return (
    <div className="flex flex-col gap-4 p-3 sm:p-6 lg:h-[calc(100%-110px)] lg:min-h-96 lg:flex-row">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="mb-3 flex items-center gap-2">
          <h2 className="mr-auto text-lg font-semibold" aria-live="polite">{cursor.toLocaleString(undefined, { month: "long", year: "numeric" })}</h2>
          <button className="btn-ghost" onClick={() => shift(-1)} aria-label="Previous month">{"\u2190"}</button>
          <button className="btn-ghost" onClick={() => { const d = new Date(); setCursor(new Date(d.getFullYear(), d.getMonth(), 1)); setSelected(toIsoDate(d)); }}>Today</button>
          <button className="btn-ghost" onClick={() => shift(1)} aria-label="Next month">{"\u2192"}</button>
        </div>
        <div className="grid grid-cols-7 gap-px overflow-hidden rounded-lg bg-slate-200 text-sm ring-1 ring-slate-200" role="grid">
          {DOW.map((d) => <div key={d} className="bg-slate-100 py-1 text-center text-xs font-medium text-slate-500" role="columnheader"><span className="sm:hidden">{d[0]}</span><span className="hidden sm:inline">{d}</span></div>)}
          {days.map((d) => {
            const key = toIsoDate(d), inMonth = d.getMonth() === cursor.getMonth(), list = byDay.get(key) ?? [], next = ahead.get(key) ?? [], room = Math.max(0, 4 - list.length), hidden = list.length + next.length - 4;
            return (
              <div key={key} role="gridcell" aria-label={d.toDateString()} aria-selected={selected === key} tabIndex={0}
                onClick={() => setSelected(key)} onKeyDown={(e) => e.key === "Enter" && setSelected(key)}
                onDragOver={(e) => { if (dragId) { e.preventDefault(); setOverDay(key); } }}
                onDragLeave={() => setOverDay((o) => (o === key ? null : o))}
                onDrop={(e) => { e.preventDefault(); drop(key); }}
                className={`min-h-14 cursor-pointer space-y-0.5 p-1 sm:min-h-24 sm:cursor-default ${inMonth ? "bg-surface-container-lowest" : "bg-slate-50 text-slate-400"} ${selected === key ? "ring-2 ring-inset ring-indigo-400 sm:ring-0" : ""} ${overDay === key ? "ring-2 ring-inset ring-indigo-400" : ""}`}>
                <div className={`mb-0.5 text-xs ${key === today ? "inline-grid h-5 w-5 place-items-center rounded-full bg-indigo-600 font-semibold text-white" : ""}`}>{d.getDate()}</div>
                <div className="hidden sm:block">
                  {list.slice(0, 4).map(chip)}
                  {next.slice(0, room).map(preview)}
                  {hidden > 0 && <div className="px-1 text-xs text-slate-500">+{hidden} more</div>}
                </div>
                {list.length + next.length > 0 && <div className="flex flex-wrap gap-0.5 sm:hidden" aria-hidden="true">{list.slice(0, 3).map((t) => <span key={t.id} className={`h-1.5 w-1.5 rounded-full ${t.completedAt ? "bg-slate-300" : "bg-indigo-500"}`} />)}{next.slice(0, Math.max(0, 3 - list.length)).map((t) => <span key={`next-${t.id}`} className="h-1.5 w-1.5 rounded-full border border-indigo-500" />)}</div>}
              </div>
            );
          })}
        </div>
        {ahead.size > 0 && <p className="mt-2 flex items-center gap-1 text-xs text-on-surface-variant"><Icon name="repeat" size={12} /><span><span className="hidden sm:inline">Dashed tasks</span><span className="sm:hidden">Hollow dots</span> are upcoming repeats. Each is created when the one before is done or its day has passed.</span></p>}
        <section className="mt-4 sm:hidden" aria-label="Tasks on the selected day">
          <h3 className="mb-2 text-sm font-semibold">{new Date(selected + "T00:00:00").toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</h3>
          <div className="space-y-1 card p-2 ">
            {agenda.length + agendaNext.length === 0 && <p className="px-1 py-2 text-sm text-slate-400">Nothing due this day.</p>}
            {agenda.map(withDate)}
            {agendaNext.map(preview)}
          </div>
        </section>
      </div>
      <aside className="w-full shrink-0 lg:w-56 lg:overflow-y-auto" aria-label="Unscheduled tasks">
        <div className="mb-2 text-sm font-semibold">Unscheduled <span className="font-normal text-slate-500">{unscheduled.length}</span></div>
        <div className={`space-y-1 card p-2  ${overDay === "none" ? "ring-2 ring-indigo-400" : ""}`}
          onDragOver={(e) => { if (dragId) { e.preventDefault(); setOverDay("none"); } }} onDragLeave={() => setOverDay(null)}
          onDrop={(e) => { e.preventDefault(); drop(null); }}>
          {unscheduled.length === 0 && <p className="px-1 py-2 text-xs text-slate-400">Everything has a date. Drop a task here to clear its date.</p>}
          {unscheduled.map(withDate)}
        </div>
        {canEdit && <p className="mt-2 hidden text-xs text-slate-500 pointer-fine:block">Drag tasks onto a day to set the due date.</p>}
      </aside>
    </div>
  );
}