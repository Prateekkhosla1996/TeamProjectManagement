import type { ProjectHealth } from "@team-pm/shared";
import type { IconName } from "../icons";
import { healthReason } from "../dashboard";
import { Icon } from "./shared";

const STATE: Record<ProjectHealth["state"], { label: string; icon: IconName; tone: string }> = {
  off_track: { label: "Off track", icon: "warning", tone: "bg-error-container text-on-error-container" },
  at_risk: { label: "At risk", icon: "flag", tone: "bg-warning-container text-on-warning-container" },
  on_track: { label: "On track", icon: "check", tone: "bg-success-container text-on-success-container" },
  on_hold: { label: "On hold", icon: "pause_circle", tone: "bg-secondary-container text-on-secondary-container" },
};

/** One row per project: how far along it is, whether it is in trouble, and why. */
export default function ProjectHealthList({ rows, onOpen }: { rows: ProjectHealth[]; onOpen: (p: ProjectHealth) => void }) {
  if (!rows.length) return <p className="text-sm text-on-surface-variant">Nothing is open here.</p>;
  return (
    <ul className="-mx-2">
      {rows.map((p) => {
        const s = STATE[p.state], pct = Math.round((p.done / (p.done + p.open)) * 100);
        return (
          <li key={p.id}>
            <button type="button" onClick={() => onOpen(p)} className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors duration-100 hover:bg-surface-container-low pointer-coarse:min-h-11">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-on-surface">{p.name}</span>
                <span className="block truncate text-xs text-on-surface-variant" title={p.reason}>{healthReason(p)}</span>
              </span>
              <span className="hidden w-24 shrink-0 sm:block" title={`${p.done} of ${p.done + p.open} tasks done`}>
                <span className="block h-1.5 overflow-hidden rounded-full bg-surface-container-high" aria-hidden="true"><span className="block h-full rounded-full bg-secondary" style={{ width: `${pct}%` }} /></span>
                <span className="mt-1 block text-right text-[11px] text-on-surface-variant tabular-nums">{pct}% done</span>
              </span>
              <span className={`inline-flex w-[5.75rem] shrink-0 items-center justify-center gap-1 rounded-full px-2 py-1 text-label-sm ${s.tone}`}><Icon name={s.icon} size={13} />{s.label}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
