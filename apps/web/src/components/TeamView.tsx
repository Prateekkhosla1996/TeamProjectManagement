import type { Status, Task, ViewConfig } from "@team-pm/shared";
import { teamRows } from "../myTasks";
import { Avatar, Icon, StatusBar } from "./shared";

interface Props {
  people: { userId: string; name: string }[];
  tasks: Task[];
  statuses: Status[];
  /** Opens one person's tasks, optionally only the overdue ones or those due in the next 7 days. */
  onOpen: (who: string, due?: ViewConfig["due"]) => void;
}

const COLS = "sm:grid sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1.5fr)_5rem_5.5rem_6rem] sm:items-center sm:gap-4";

/** One row per person: how much is open, what is late and what is coming up. */
export default function TeamView({ people, tasks, statuses, onOpen }: Props) {
  const rows = teamRows(people, tasks);
  const most = Math.max(1, ...rows.map((r) => r.open.length));
  const count = (n: number, label: string, tone: string, onClick: () => void, name: string) => (
    <span className="inline-flex items-center gap-1.5 text-sm sm:justify-end">
      {n > 0
        ? <button type="button" onClick={onClick} aria-label={`${name}: ${n} ${label.toLowerCase()}`} className={`min-w-8 rounded-full px-2.5 py-0.5 text-center text-xs font-semibold tabular-nums hover:underline pointer-coarse:min-h-10 ${tone}`}>{n}</button>
        : <span className="px-2.5 text-xs text-on-surface-variant tabular-nums">0</span>}
      <span className="text-xs text-on-surface-variant sm:hidden">{label}</span>
    </span>
  );
  return (
    <section aria-label="Team" className="p-3 sm:p-6">
      <div className="card overflow-hidden">
        <div className={`hidden border-b border-outline-variant bg-surface-container-low px-4 py-2 text-label-sm text-on-surface-variant ${COLS}`} aria-hidden="true">
          <span>Person</span><span>Open tasks by status</span><span className="text-right">Open</span><span className="text-right">Overdue</span><span className="text-right">Next 7 days</span>
        </div>
        {rows.map((r) => (
          <div key={r.id} className={`flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-outline-variant px-3 py-2.5 last:border-0 hover:bg-surface-container-low sm:px-4 ${COLS}`}>
            <button type="button" onClick={() => onOpen(r.id)} className="flex min-w-0 basis-full items-center gap-2.5 text-left text-sm font-medium text-on-surface hover:underline pointer-coarse:min-h-10">
              {r.id === "unassigned" ? <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-surface-container text-on-surface-variant"><Icon name="person_add" size={16} /></span> : <Avatar name={r.name} size="md" />}
              <span className="truncate">{r.name}</span>
            </button>
            {/* The bar's length compares people; its colours show how far their work is. */}
            <span className="hidden min-w-0 sm:block">
              {r.open.length > 0 ? <span className="block" style={{ width: `${Math.max(6, (r.open.length / most) * 100)}%` }}><StatusBar className="h-2.5" parts={statuses.map((s) => ({ name: s.name, color: s.color, count: r.open.filter((t) => t.statusId === s.id).length }))} /></span>
                : <span className="text-xs text-on-surface-variant">Nothing open</span>}
            </span>
            <span className="text-sm font-semibold text-on-surface tabular-nums sm:text-right">{r.open.length}<span className="ml-1 text-xs font-normal text-on-surface-variant sm:hidden">Open</span></span>
            {count(r.overdue, "Overdue", "bg-error-container text-on-error-container", () => onOpen(r.id, "overdue"), r.name)}
            {count(r.week, "Next 7 days", "bg-surface-container text-on-surface", () => onOpen(r.id, "week"), r.name)}
          </div>
        ))}
      </div>
      <p className="mt-2 text-xs text-on-surface-variant">Click a name to see that person's tasks, or a number to see just those. A task shared by several people counts for each of them.</p>
    </section>
  );
}
