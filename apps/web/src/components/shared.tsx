import { useOutletContext } from "react-router-dom";
import type { Priority, Role, Status, Tag, Task } from "@team-pm/shared";
import { ICONS, type IconName } from "../icons";
import { setThemePref, useTheme } from "../theme";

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

export const PRIORITY_STYLE: Record<Priority, string> = {
  none: "bg-surface-container-low text-slate-500",
  low: "bg-tertiary-container/70 text-on-tertiary-container",
  normal: "bg-surface-container-low text-on-surface-variant",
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
    <span className="chip" style={{ background: status.color + "1a", color: status.color }}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: status.color }} aria-hidden="true" />{status.name}
    </span>
  );
}

/** A tag shown as a small label. The colour is a dot, so the text always keeps good contrast. */
export function TagChip({ tag, onRemove }: { tag: Tag; onRemove?: () => void }) {
  return (
    <span className={`chip max-w-[10rem] gap-1.5 bg-surface-container text-on-surface-variant ${onRemove ? "pointer-coarse:py-0" : ""}`}>
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: tag.color }} aria-hidden="true" />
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

export function isOverdue(t: Pick<Task, "dueDate" | "completedAt">) {
  return !!t.dueDate && !t.completedAt && t.dueDate < new Date().toISOString().slice(0, 10);
}

export function formatDate(d: string | null) {
  if (!d) return "";
  return new Date(d + "T00:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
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
    <div className="card flex flex-col items-center gap-2 px-6 py-10 text-center">
      <span className="icon-tile mb-1 h-11 w-11 rounded-full"><Icon name={icon} size={22} /></span>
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
