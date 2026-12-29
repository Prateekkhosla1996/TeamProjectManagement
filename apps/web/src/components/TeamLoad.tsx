import { useState } from "react";
import type { DashboardData, Department, ViewConfig } from "@team-pm/shared";
import { Avatar, TagChip } from "./shared";

interface Props {
  rows: DashboardData["load"];
  /** People with no open tasks here. */
  free: { userId: string; name: string }[];
  departments: Department[];
  /** Each person's department id. */
  departmentOf: Map<string, string | null | undefined>;
  canOpen: (userId: string) => boolean;
  onOpen: (userId: string, due: ViewConfig["due"]) => void;
}

/** Who has how much coming up. The deeper the blue, the more tasks. */
export default function TeamLoad({ rows: all, free: allFree, departments, departmentOf, canOpen, onOpen }: Props) {
  // "" is everyone, "none" is people without a department.
  const [choice, setChoice] = useState("");
  const only = choice === "none" || departments.some((d) => d.id === choice) ? choice : "";
  const byId = new Map(departments.map((d) => [d.id, d]));
  const of = (userId: string) => byId.get(departmentOf.get(userId) ?? "");
  const shown = (p: { userId: string }) => !only || (of(p.userId)?.id ?? "none") === only;
  const rows = all.filter(shown), free = allFree.filter(shown);
  const most = Math.max(1, ...rows.flatMap((r) => [r.week, r.nextWeek]));
  const cell = (r: Props["rows"][number], n: number, label: string, due: ViewConfig["due"]) => {
    const look = `block w-full rounded-md py-1.5 text-center text-xs font-semibold tabular-nums ${!n ? "font-normal text-on-surface-variant" : due === "overdue" ? "bg-error-container text-on-error-container" : "text-on-surface"}`;
    const style = n && due !== "overdue" ? { background: `color-mix(in srgb, var(--color-secondary) ${Math.round(10 + (n / most) * 30)}%, transparent)` } : undefined;
    return (
      <td className="p-0.5">
        {n && canOpen(r.userId)
          ? <button type="button" className={`${look} hover:underline pointer-coarse:min-h-10`} style={style} aria-label={`${r.name}: ${n} ${label}`} onClick={() => onOpen(r.userId, due)}>{n}</button>
          : <span className={look} style={style}>{n}</span>}
      </td>
    );
  };
  if (!all.length) return <p className="text-sm text-on-surface-variant">No open task here has an owner.</p>;
  return (
    <>
      {departments.length > 0 && (
        <div role="group" aria-label="Department" className="mb-3 flex flex-wrap gap-1.5">
          {[{ id: "", name: "Everyone" }, ...departments, ...([...all, ...allFree].some((p) => !of(p.userId)) ? [{ id: "none", name: "No department" }] : [])].map((d) => (
            <button key={d.id} type="button" aria-pressed={only === d.id} onClick={() => setChoice(d.id)} className={`pill max-w-48 ${only === d.id ? "!border-secondary-container !bg-secondary-container !text-on-secondary-container" : ""}`}><span className="truncate">{d.name}</span></button>
          ))}
        </div>
      )}
      {rows.length === 0 ? <p className="text-sm text-on-surface-variant">Nobody in this department has open tasks here.</p> : <table className="w-full table-fixed text-sm">
        <thead className="text-label-sm text-on-surface-variant">
          <tr><th scope="col" className="pb-1 text-left font-medium">Person</th><th scope="col" className="w-[17%] pb-1 font-medium">Overdue</th><th scope="col" className="w-[17%] pb-1 font-medium">Next 7 days</th><th scope="col" className="w-[17%] pb-1 font-medium">Days 8–14</th><th scope="col" className="w-[14%] pb-1 font-medium">All open</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.userId}>
              <th scope="row" className="py-0.5 pr-2 text-left font-medium text-on-surface"><span className="flex min-w-0 items-center gap-2"><Avatar name={r.name} /><span className="min-w-0"><span className="block truncate">{r.name}</span>{!only && of(r.userId) && <><span className="hidden *:min-w-0 sm:flex"><TagChip tag={of(r.userId)!} /></span><span className="block truncate text-xs font-normal text-on-surface-variant sm:hidden">{of(r.userId)!.name}</span></>}</span></span></th>
              {cell(r, r.overdue, "overdue", "overdue")}
              {cell(r, r.week, "due in the next 7 days", "week")}
              {cell(r, r.nextWeek, "due in 8 to 14 days", "next_week")}
              <td className="text-center text-xs text-on-surface-variant tabular-nums">{r.open}</td>
            </tr>
          ))}
        </tbody>
      </table>}
      {free.length > 0 && <p className="mt-3 text-xs text-on-surface-variant">No open tasks: {free.map((p) => p.name).join(", ")}.</p>}
    </>
  );
}
