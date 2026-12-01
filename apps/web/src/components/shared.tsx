import { useOutletContext } from "react-router-dom";
import type { Priority, Role, Status, Tag, Task } from "@team-pm/shared";

export const useRole = () => useOutletContext<{ role: Role }>().role;

export const PRIORITY_STYLE: Record<Priority, string> = {
  none: "bg-slate-100 text-slate-500",
  low: "bg-sky-100 text-sky-700",
  normal: "bg-slate-200 text-slate-700",
  high: "bg-orange-100 text-orange-700",
  urgent: "bg-red-100 text-red-700",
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
    <span className={`chip max-w-[10rem] gap-1.5 bg-slate-100 text-slate-700 ring-1 ring-slate-200 ${onRemove ? "pointer-coarse:py-0" : ""}`}>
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

export function Avatar({ name }: { name: string }) {
  const initials = name.split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();
  return <span title={name} className="grid h-6 w-6 place-items-center rounded-full bg-indigo-200 text-[10px] font-semibold text-indigo-800">{initials}</span>;
}
