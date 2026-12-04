import { useOutletContext } from "react-router-dom";
import type { Priority, Role, Status, Tag, Task } from "@team-pm/shared";
import { ICONS, type IconName } from "../icons";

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
  none: "bg-surface-container text-slate-500",
  low: "bg-tertiary-container text-on-tertiary-container",
  normal: "bg-surface-container text-on-surface-variant",
  high: "bg-warning-container text-on-warning-container",
  urgent: "bg-error-container text-on-error-container",
};

export function StatusChip({ status }: { status?: Status }) {
  if (!status) return null;
  return (
    <span className="chip" style={{ background: status.color + "26", color: status.color }}>
      {status.name}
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
  return name.split(/s+/).filter(Boolean).map((p) => p[0]).slice(0, 2).join("").toUpperCase() || "?";
}

/** A person shown as initials on a soft tone that stays the same for the same name. */
export function Avatar({ name, size = "sm" }: { name: string; size?: "sm" | "md" }) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const tone = AVATAR_TONES[h % AVATAR_TONES.length];
  const dims = size === "md" ? "h-8 w-8 text-xs" : "h-6 w-6 text-[10px]";
  return <span title={name} className={`grid shrink-0 place-items-center rounded-full font-semibold ${dims} ${tone}`}>{initials(name)}</span>;
}

/** The product mark shown above the sign-in, sign-up and password screens. */
export function Brand() {
  return (
    <div className="flex items-center gap-2">
      <span className="grid h-8 w-8 place-items-center rounded-md bg-primary text-[13px] font-semibold text-on-primary" aria-hidden="true">TP</span>
      <span className="text-headline-md text-on-surface">Team PM</span>
    </div>
  );
}

/** The white bar at the top of a page: title on the left, an optional badge, and actions on the right. */
export function PageHeader({ title, badge, children }: { title: string; badge?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <header className="top-0 z-10 flex min-h-12 md:sticky flex-wrap items-center gap-x-3 gap-y-2 border-b border-outline-variant bg-surface-container-lowest px-3 py-2 sm:px-5">
      <h1 className="min-w-0 truncate text-headline-md text-on-surface">{title}</h1>
      {badge && <span className="rounded-full bg-surface-container px-2 py-0.5 text-label-sm text-on-surface-variant tabular-nums">{badge}</span>}
      {children && <div className="ml-auto flex flex-wrap items-center gap-2">{children}</div>}
    </header>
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
