import { useState } from "react";
import type { DashboardData } from "@team-pm/shared";
import { ReasonLine } from "./ReasonDialog";

const FIRST = 6;
type Stopped = DashboardData["stopped"];

/** Projects and tasks that are delayed, on hold or closed, each with why. */
export default function StoppedList({ data, onProject, onTask }: { data: Stopped; onProject: (p: Stopped["projects"][number]) => void; onTask: (t: Stopped["tasks"][number]) => void }) {
  const [all, setAll] = useState(false);
  const rows = [
    ...data.projects.map((p) => ({ key: p.id, name: p.name, where: p.kind === "space" ? "Whole space" : "Whole list", info: p, open: () => onProject(p) })),
    ...data.tasks.map((t) => ({ key: t.id, name: t.title, where: `${t.spaceName} / ${t.listName}`, info: t, open: () => onTask(t) })),
  ];
  return (
    <>
      <p className="mb-2 text-sm text-on-surface-variant">
        <strong className="text-on-surface tabular-nums">{data.delayed}</strong> delayed, <strong className="text-on-surface tabular-nums">{data.onHold}</strong> on hold, <strong className="text-on-surface tabular-nums">{data.closedLast30}</strong> closed in the last 30 days.
      </p>
      <ul className="-mx-2">
        {(all ? rows : rows.slice(0, FIRST)).map((r) => (
          <li key={r.key}>
            <button type="button" onClick={r.open} className="block w-full rounded-lg px-2 py-2 text-left transition-colors duration-100 hover:bg-surface-container-low pointer-coarse:min-h-11">
              <span className="flex items-baseline gap-2"><span className="min-w-0 truncate text-sm font-medium text-on-surface">{r.name}</span><span className="ml-auto max-w-[45%] shrink-0 truncate text-xs text-on-surface-variant">{r.where}</span></span>
              <ReasonLine info={r.info} label className="mt-0.5" />
            </button>
          </li>
        ))}
      </ul>
      {rows.length > FIRST && <button type="button" className="mt-2 text-sm font-medium text-secondary underline pointer-coarse:min-h-11" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${rows.length}`}</button>}
    </>
  );
}
