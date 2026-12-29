import type { CSSProperties } from "react";
import { useOutletContext } from "react-router-dom";
import type { Priority, Role, SpaceNode, Status, Tag, Task } from "@team-pm/shared";
import { ICONS, type IconName } from "../icons";
import { setThemePref, useTheme } from "../theme";
import { localDay } from "../myTasks";

/** A Material Symbols Outlined icon, drawn inline (decorative unless a label is given). */
export function Icon({ name, size = 16, className = "", label }: { name: IconName; size?: number; className?: string; label?: string }) {
  return (
    <svg viewBox="0 -960 960 960" width={size} height={size} fill="currentColor" className={`shrink-0 ${className}`}
      aria-hidden={label ? undefined : true} role={label ? "img" : undefined} aria-label={label}>
      <path d={ICONS[name]} />
    </svg>
  );
}

export const useRole = () => useOutletContext<{ role: Role }>().role;

/** Passes a colour from the data to the tint / tint-ink / fill utilities. */
export const colorVar = (color: string) => ({ "--c": color }) as CSSProperties;

const DEFAULT_SPACE_COLOR = "#6366f1";
/** White text on any of these has a contrast of at least 5:1. */
const SPACE_COLORS = ["#b84a22", "#2f62d0", "#0b766c", "#8f5e00", "#7c4dbd", "#b83a64", "#3d7528", "#0a6f94", "#a23b9b", "#5558c9"];

/** A space's colour. Spaces that never had one chosen get a steady colour from their id, so each is easy to recognise. */
export function spaceColor(s: Pick<SpaceNode, "id" | "color">) {
  if (s.color && s.color.toLowerCase() !== DEFAULT_SPACE_COLOR) return s.color;
  let h = 1160; // a starting value that spreads neighbouring spaces well
  for (const ch of s.id) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return SPACE_COLORS[(h >>> 8) % SPACE_COLORS.length];
}

/** The space's first letter on a tile of its colour. */
export function SpaceTile({ space, className = "h-5 w-5 rounded-md text-[11px]" }: { space: Pick<SpaceNode, "id" | "color" | "name">; className?: string }) {
  return <span className={`fill grid shrink-0 place-items-center font-semibold text-white uppercase ${className}`} style={colorVar(spaceColor(space))} aria-hidden="true">{[...space.name.trim()][0] ?? "?"}</span>;
}

/** Where a task lives, for views that mix lists. */
export type PlaceOf = (t: Task) => { space?: SpaceNode; list: string };

/** Finds the space a list belongs to. */
export const spaceOfList = (spaces: SpaceNode[] | undefined, listId: string) => spaces?.find((s) => s.lists.some((l) => l.id === listId));

export const PRIORITY_STYLE: Record<Priority, string> = {
  none: "bg-surface-container-low text-slate-500",
  low: "bg-tertiary-container/70 text-on-tertiary-container",
  normal: "text-on-surface-variant",
  high: "bg-warning-container text-on-warning-container",
  urgent: "bg-error-container text-on-error-container",
};
const PRIORITY_FLAG: Record<Priority, string> = {
  none: "text-slate-400", low: "text-tertiary/70", normal: "text-slate-400", high: "text-warning", urgent: "text-error",
};

/** A task's priority as a soft pill with a flag. */
export function PriorityChip({ priority, className = "" }: { priority: Priority; className?: string }) {
  if (priority === "none") return null;
  return (
    <span className={`chip capitalize ${PRIORITY_STYLE[priority]} ${className}`}>
      <Icon name="flag" size={12} className={PRIORITY_FLAG[priority]} />{priority}
    </span>
  );
}

/** A status as a soft tint of its colour with a dot. */
export function StatusChip({ status }: { status?: Status }) {
  if (!status) return null;
  return (
    <span className="chip tint tint-ink gap-1.5" style={colorVar(status.color)}>
      <span className="fill h-2 w-2 shrink-0 rounded-full" aria-hidden="true" />{status.name}
    </span>
  );
}

/** The same status pill as a control: the browser's own menu, so it works with a keyboard, on phones and inside clipped cards. */
export function StatusSelect({ statuses, value, onChange, label }: { statuses: Pick<Status, "id" | "name" | "color">[]; value: string; onChange: (id: string) => void; label: string }) {
  const s = statuses.find((x) => x.id === value);
  return (
    <span className="relative inline-flex max-w-full items-center" style={colorVar(s?.color ?? "#94a3b8")}>
      <span className="fill pointer-events-none absolute left-2 h-2 w-2 rounded-full" aria-hidden="true" />
      <select className="tint tint-ink field-sizing-content max-w-full cursor-pointer appearance-none truncate rounded-full py-0.5 pr-6 pl-5.5 text-xs font-medium transition-shadow duration-150 hover:shadow-[inset_0_0_0_1px_var(--c)] pointer-coarse:min-h-10 pointer-coarse:text-sm"
        value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
        {statuses.map((x) => <option key={x.id} className="bg-surface-container-lowest text-on-surface" value={x.id}>{x.name}</option>)}
      </select>
      <Icon name="keyboard_arrow_down" size={14} className="tint-ink pointer-events-none absolute right-1.5" />
    </span>
  );
}

/** How far along a list is: one bar split by status, in the statuses' own colours. */
export function StatusBar({ parts, className = "h-2" }: { parts: { name: string; color: string; count: number }[]; className?: string }) {
  const shown = parts.filter((p) => p.count > 0);
  return (
    <span className={`flex gap-0.5 overflow-hidden rounded-full ${shown.length ? "" : "bg-surface-container-high"} ${className}`} role="img" aria-label={shown.map((p) => `${p.name}: ${p.count}`).join(", ") || "No tasks yet"}>
      {shown.map((p, i) => <span key={i} className="fill min-w-1" style={{ ...colorVar(p.color), flexGrow: p.count, flexBasis: 0 }} title={`${p.name}: ${p.count}`} />)}
    </span>
  );
}

/** A tag shown as a small label. The colour is a dot, so the text always keeps good contrast. */
export function TagChip({ tag, onRemove }: { tag: Pick<Tag, "name" | "color">; onRemove?: () => void }) {
  return (
    <span className={`chip tint tint-ink max-w-[10rem] gap-1.5 ${onRemove ? "pointer-coarse:py-0" : ""}`} style={colorVar(tag.color)}>
      <span className="fill h-1.5 w-1.5 shrink-0 rounded-full" aria-hidden="true" />
      <span className="truncate">{tag.name}</span>
      {onRemove && <button type="button" className="-mr-1 rounded px-1 text-slate-500 hover:text-red-600 pointer-coarse:min-h-10 pointer-coarse:min-w-10" aria-label={`Remove tag ${tag.name}`} onClick={onRemove}>{"✕"}</button>}
    </span>
  );
}

export function TagChips({ ids, byId, max = 3 }: { ids: string[]; byId: Map<string, Tag>; max?: number }) {
  const tags = ids.map((id) => byId.get(id)).filter((t): t is Tag => !!t).sort((a, b) => a.name.localeCompare(b.name));
  if (!tags.length) return null;
  return (
    <span className="flex flex-wrap items-center gap-1">
      {tags.slice(0, max).map((t) => <TagChip key={t.id} tag={t} />)}
      {tags.length > max && <span className="text-xs text-slate-500" title={tags.slice(max).map((t) => t.name).join(", ")}>+{tags.length - max}</span>}
    </span>
  );
}

/** Late: past its due date and neither finished, on hold nor closed. */
export function isOverdue(t: Pick<Task, "dueDate" | "completedAt" | "standing">) {
  return !!t.dueDate && !t.completedAt && !t.standing && t.dueDate < localDay();
}

export function formatDate(d: string | null) {
  if (!d) return "";
  return new Date(d + "T00:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** "3 days late", "Today", "Tomorrow", then the date. */
export function dueLabel(due: string, today = localDay()) {
  const days = Math.round((Date.parse(due) - Date.parse(today)) / 864e5);
  if (days < 0) return `${-days} day${days === -1 ? "" : "s"} late`;
  return days === 0 ? "Today" : days === 1 ? "Tomorrow" : formatDate(due);
}

/** A task's due date in words, red when late and amber when it is close. Hover shows the exact date. */
export function DueDate({ task, icon = false }: { task: Pick<Task, "dueDate" | "completedAt" | "standing">; icon?: boolean }) {
  if (!task.dueDate) return null;
  const quiet = !!task.completedAt || !!task.standing;
  const label = quiet ? formatDate(task.dueDate) : dueLabel(task.dueDate);
  const tone = isOverdue(task) ? "font-semibold text-error" : !quiet && (label === "Today" || label === "Tomorrow") ? "font-semibold text-warning" : "text-on-surface-variant";
  return <span className={`inline-flex items-center gap-1 whitespace-nowrap text-xs tabular-nums ${tone}`} title={`Due ${formatDate(task.dueDate)}`}>{icon && <Icon name="calendar_today" size={12} />}{label}</span>;
}

const AVATAR_TONES = [
  "bg-secondary-container text-on-secondary-container",
  "bg-primary-container text-on-primary-container",
  "bg-tertiary-container text-on-tertiary-container",
  "bg-success-container text-on-success-container",
  "bg-warning-container text-on-warning-container",
];

export function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).map((p) => p[0]).slice(0, 2).join("").toUpperCase() || "?";
}

/** A person shown as initials on a soft tone that stays the same for the same name. */
export function Avatar({ name, size = "sm" }: { name: string; size?: "sm" | "md" }) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const tone = AVATAR_TONES[h % AVATAR_TONES.length];
  const dims = size === "md" ? "h-8 w-8 text-xs" : "h-6 w-6 text-[10px]";
  return <span title={name} className={`grid shrink-0 place-items-center rounded-full font-semibold tracking-tight ring-2 ring-surface-container-lowest ${dims} ${tone}`}>{initials(name)}</span>;
}

/** Up to three people side by side, then "+2". */
export function AvatarStack({ ids, names }: { ids: string[]; names: Map<string, string> }) {
  if (!ids.length) return null;
  return (
    <span className="flex items-center -space-x-0.5">
      {ids.slice(0, 3).map((id) => <Avatar key={id} name={names.get(id) ?? "?"} />)}
      {ids.length > 3 && <span className="!ml-1 text-xs text-on-surface-variant tabular-nums" title={ids.slice(3).map((id) => names.get(id) ?? "?").join(", ")}>+{ids.length - 3}</span>}
    </span>
  );
}

/** Shown when something could not be loaded, with a way to try again. */
export function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div role="alert" className="card flex flex-col items-center gap-2 px-6 py-10 text-center">
      <span className="grid h-12 w-12 place-items-center rounded-2xl bg-error-container text-on-error-container"><Icon name="link_off" size={22} /></span>
      <p className="mt-1 text-sm font-medium text-on-surface">This didn't load</p>
      <p className="max-w-sm text-sm text-on-surface-variant">{(error as Error)?.message ?? "Something went wrong."}</p>
      <button className="btn-secondary mt-2" onClick={onRetry}><Icon name="repeat" />Try again</button>
    </div>
  );
}

/** Grey rows in the shape of a task list, shown while it loads. */
export function SkeletonRows({ rows = 5 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Loading" className="flex flex-col gap-2">
      <span className="skeleton h-5 w-28" />
      <div className="card overflow-hidden">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex h-11 items-center gap-3 border-b border-outline-variant px-4 last:border-0">
            <span className="skeleton h-3.5" style={{ width: `${[38, 27, 44, 31, 35][i % 5]}%` }} />
            <span className="skeleton ml-auto h-5 w-20 !rounded-full" /><span className="skeleton h-6 w-6 !rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** The product mark shown above the sign-in, sign-up and password screens. */
export function Brand() {
  return (
    <div className="flex items-center gap-2">
      <span className="grid h-8 w-8 place-items-center rounded-lg bg-gradient-to-br from-[#b9552c] to-primary text-[13px] font-semibold text-on-primary shadow-sm" aria-hidden="true">TP</span>
      <span className="text-headline-md text-on-surface">Team PM</span>
    </div>
  );
}

/** The bar at the top of a page: an optional icon, the title, an optional badge, and actions on the right. */
export function PageHeader({ title, badge, icon, children }: { title: string; badge?: React.ReactNode; icon?: IconName; children?: React.ReactNode }) {
  return (
    <header className="top-0 z-10 flex min-h-14 md:sticky flex-wrap items-center gap-x-3 gap-y-2 border-b border-outline-variant/80 bg-surface-container-lowest/85 px-3 py-2.5 backdrop-blur-md sm:px-6">
      {icon && <span className="icon-tile h-8 w-8 bg-primary-container text-primary"><Icon name={icon} size={18} /></span>}
      <h1 className="min-w-0 truncate text-headline-md text-on-surface">{title}</h1>
      {badge && <span className="rounded-full bg-surface-container-low px-2 py-0.5 text-label-sm text-on-surface-variant ring-1 ring-outline-variant/70 tabular-nums">{badge}</span>}
      {children && <div className="ml-auto flex flex-wrap items-center gap-2">{children}</div>}
    </header>
  );
}

/** Switches between light and dark (an explicit choice; "match the device" is on Account). */
export function ThemeToggle({ className = "" }: { className?: string }) {
  const { theme } = useTheme();
  const next = theme === "dark" ? "light" : "dark";
  return (
    <button type="button" onClick={() => setThemePref(next)} aria-label={`Switch to ${next} mode`} title={`Switch to ${next} mode`}
      className={`grid h-8 w-8 shrink-0 place-items-center rounded-md text-slate-500 transition-colors hover:bg-surface-container hover:text-on-surface pointer-coarse:h-11 pointer-coarse:w-11 ${className}`}>
      <Icon name={theme === "dark" ? "light_mode" : "dark_mode"} size={18} />
    </button>
  );
}

/** A section heading with a small icon tile, for cards on settings-style pages. */
export function SectionTitle({ icon, title, hint, id, children }: { icon: IconName; title: string; hint?: React.ReactNode; id?: string; children?: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <span className="icon-tile h-8 w-8"><Icon name={icon} size={18} /></span>
      <div className="min-w-0 flex-1">
        <h2 id={id} className="text-title-md text-on-surface">{title}</h2>
        {hint && <p className="mt-0.5 text-sm text-on-surface-variant">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

/** A calm, centred empty state with an icon. */
export function EmptyState({ icon, title, hint, children }: { icon: IconName; title: string; hint?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="card wash flex flex-col items-center gap-2 px-6 py-12 text-center">
      <span className="icon-tile mb-1 h-12 w-12 !rounded-2xl !bg-primary-container !text-primary"><Icon name={icon} size={22} /></span>
      <p className="text-sm font-medium text-on-surface">{title}</p>
      {hint && <p className="max-w-sm text-sm text-on-surface-variant">{hint}</p>}
      {children}
    </div>
  );
}

/** "just now", "14m ago", "3h ago", "2d ago", then a short date. Accepts ISO or SQLite ("YYYY-MM-DD HH:MM:SS", UTC) times. */
export function timeAgo(iso: string) {
  const t = new Date(iso.includes("T") ? iso : iso.replace(" ", "T") + "Z").getTime();
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
