import { useState } from "react";
import { PRIORITIES, type Member, type SavedView, type Status, type Tag, type ViewConfig } from "@team-pm/shared";
import { EMPTY_FILTER, isFiltering } from "./filters";
import { Icon } from "./shared";

interface Props {
  filter: ViewConfig;
  onChange: (f: ViewConfig) => void;
  statuses: Status[];
  /** Leave out to have no Assignee filter. */
  members?: Member[];
  /** Adds a Space filter, for pages that mix lists. */
  spaces?: { items: { id: string; name: string }[]; selected: string[]; onChange: (ids: string[]) => void };
  tags: Tag[];
  onManageTags?: () => void;
  /** Saved views belong to a list; leave these out elsewhere. */
  views?: SavedView[];
  currentUserId?: string;
  isAdmin?: boolean;
  canSave?: boolean;
  onSave?: (name: string, shared: boolean) => void;
  onDeleteView?: (id: string) => void;
}

function toggle<T>(list: T[], v: T): T[] { return list.includes(v) ? list.filter((x) => x !== v) : [...list, v]; }

function Menu({ label, count, children }: { label: string; count: number; children: React.ReactNode }) {
  return (
    <details className="sm:relative">
      <summary className={`pill cursor-pointer list-none ${count ? "!border-secondary-container !bg-secondary-container !text-on-secondary-container" : ""}`}>
        {label}{count > 0 && <span className="rounded-full bg-secondary px-1.5 text-[11px] text-on-secondary tabular-nums">{count}</span>}
      </summary>
      <div className="absolute inset-x-3 z-30 mt-1 max-h-72 space-y-1 overflow-y-auto card p-2 text-sm shadow-lg sm:inset-x-auto sm:left-0 sm:min-w-44">{children}</div>
    </details>
  );
}

const Check = ({ checked, onChange, children }: { checked: boolean; onChange: () => void; children: React.ReactNode }) => (
  <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 hover:bg-surface-container-low pointer-coarse:py-2"><input type="checkbox" className="accent-primary" checked={checked} onChange={onChange} />{children}</label>
);

export default function FilterBar({ filter, onChange, statuses, members, spaces, tags, onManageTags, views, currentUserId, isAdmin, canSave, onSave, onDeleteView }: Props) {
  const [activeView, setActiveView] = useState("");
  const set = (patch: Partial<ViewConfig>) => { setActiveView(""); onChange({ ...filter, ...patch }); };
  const selected = views?.find((v) => v.id === activeView);

  return (
    <div className="relative flex flex-wrap items-center gap-1.5 px-3 pt-1 pb-2.5 sm:static sm:px-6" role="search" aria-label="Filter tasks">
      <span className="relative flex w-full items-center sm:w-44"><Icon name="search" size={14} className="pointer-events-none absolute left-2.5 text-on-surface-variant" />
      <input type="search" className="input !rounded-full !py-1 !pl-7 sm:!text-xs" placeholder="Filter by title…" aria-label="Filter by title" value={filter.text} onChange={(e) => set({ text: e.target.value })} /></span>
      <Menu label="Status" count={filter.statusIds.length}>
        {statuses.map((s) => <Check key={s.id} checked={filter.statusIds.includes(s.id)} onChange={() => set({ statusIds: toggle(filter.statusIds, s.id) })}>{s.name}</Check>)}
      </Menu>
      {spaces && <Menu label="Space" count={spaces.selected.length}>
        {spaces.items.map((s) => <Check key={s.id} checked={spaces.selected.includes(s.id)} onChange={() => spaces.onChange(toggle(spaces.selected, s.id))}>{s.name}</Check>)}
      </Menu>}
      {members && <Menu label="Assignee" count={filter.assigneeIds.length}>
        <Check checked={filter.assigneeIds.includes("none")} onChange={() => set({ assigneeIds: toggle(filter.assigneeIds, "none") })}>Unassigned</Check>
        {members.map((m) => <Check key={m.userId} checked={filter.assigneeIds.includes(m.userId)} onChange={() => set({ assigneeIds: toggle(filter.assigneeIds, m.userId) })}>{m.name}</Check>)}
      </Menu>}
      <Menu label="Priority" count={filter.priorities.length}>
        {PRIORITIES.map((p) => <Check key={p} checked={filter.priorities.includes(p)} onChange={() => set({ priorities: toggle(filter.priorities, p) })}><span className="capitalize">{p}</span></Check>)}
      </Menu>
      <Menu label="Tags" count={filter.tagIds?.length ?? 0}>
        <Check checked={(filter.tagIds ?? []).includes("none")} onChange={() => set({ tagIds: toggle(filter.tagIds ?? [], "none") })}>No tags</Check>
        {tags.map((g) => (
          <Check key={g.id} checked={(filter.tagIds ?? []).includes(g.id)} onChange={() => set({ tagIds: toggle(filter.tagIds ?? [], g.id) })}>
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: g.color }} aria-hidden="true" />{g.name}
          </Check>
        ))}
        {tags.length === 0 && <p className="px-1 text-xs text-slate-500">No tags yet.</p>}
        {onManageTags && <button type="button" className="mt-1 w-full rounded px-1 py-1 text-left text-xs text-secondary hover:bg-surface-container-low" onClick={onManageTags}>Manage tags…</button>}
      </Menu>
      <select className={`pill cursor-pointer outline-none ${filter.due ? "!border-secondary-container !bg-secondary-container !text-on-secondary-container" : ""}`} aria-label="Due date filter" value={filter.due} onChange={(e) => set({ due: e.target.value as ViewConfig["due"] })}>
        <option value="">Due date</option><option value="overdue">Overdue</option><option value="week">Next 7 days</option><option value="next_week">In 8 to 14 days</option><option value="late_start">Late to start</option><option value="none">No due date</option>
      </select>
      {(isFiltering(filter) || !!spaces?.selected.length) && <button className="pill !border-transparent !bg-transparent" onClick={() => { setActiveView(""); spaces?.onChange([]); onChange(EMPTY_FILTER); }}><Icon name="close" size={14} />Clear</button>}

      {views && <div className="ml-auto flex items-center gap-2">
        <select className={`pill max-w-48 cursor-pointer outline-none ${activeView ? "!border-secondary-container !bg-secondary-container !text-on-secondary-container" : "!text-on-surface"}`} aria-label="Saved views" value={activeView}
          onChange={(e) => { const v = views.find((x) => x.id === e.target.value); setActiveView(e.target.value); onChange(v ? { ...EMPTY_FILTER, ...v.config } : EMPTY_FILTER); }}>
          <option value="">Saved views</option>
          {views.map((v) => <option key={v.id} value={v.id}>{v.name}{v.shared ? " (shared)" : ""}</option>)}
        </select>
        {selected && (selected.ownerId === currentUserId || isAdmin) && (
          <button className="pill !text-error" onClick={() => confirm(`Delete view "${selected.name}"?`) && (onDeleteView?.(selected.id), setActiveView(""))}>Delete view</button>
        )}
        {canSave && isFiltering(filter) && !selected && (
          <button className="pill" onClick={() => {
            const name = window.prompt("Name this view")?.trim();
            if (!name) return;
            onSave?.(name, window.confirm("Share this view with the whole team?\n\nOK = shared, Cancel = only me"));
          }}><Icon name="bookmark" size={14} />Save view</button>
        )}
      </div>}
    </div>
  );
}
