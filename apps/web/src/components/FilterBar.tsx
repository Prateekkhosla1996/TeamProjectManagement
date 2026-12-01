import { useState } from "react";
import { PRIORITIES, type Member, type SavedView, type Status, type Tag, type ViewConfig } from "@team-pm/shared";
import { EMPTY_FILTER, isFiltering } from "./filters";

interface Props {
  filter: ViewConfig;
  onChange: (f: ViewConfig) => void;
  statuses: Status[];
  members: Member[];
  tags: Tag[];
  onManageTags?: () => void;
  views: SavedView[];
  currentUserId?: string;
  isAdmin: boolean;
  canSave: boolean;
  onSave: (name: string, shared: boolean) => void;
  onDeleteView: (id: string) => void;
}

function toggle<T>(list: T[], v: T): T[] { return list.includes(v) ? list.filter((x) => x !== v) : [...list, v]; }

function Menu({ label, count, children }: { label: string; count: number; children: React.ReactNode }) {
  return (
    <details className="sm:relative">
      <summary className={`btn-ghost cursor-pointer list-none ${count ? "bg-indigo-50 text-indigo-700" : ""}`}>
        {label}{count > 0 && <span className="ml-1 rounded-full bg-indigo-600 px-1.5 text-xs text-white">{count}</span>}
      </summary>
      <div className="absolute inset-x-3 z-30 mt-1 max-h-72 space-y-1 overflow-y-auto rounded-lg bg-white p-2 text-sm shadow-lg ring-1 ring-slate-200 sm:inset-x-auto sm:left-0 sm:min-w-44">{children}</div>
    </details>
  );
}

const Check = ({ checked, onChange, children }: { checked: boolean; onChange: () => void; children: React.ReactNode }) => (
  <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 hover:bg-slate-50"><input type="checkbox" checked={checked} onChange={onChange} />{children}</label>
);

export default function FilterBar({ filter, onChange, statuses, members, tags, onManageTags, views, currentUserId, isAdmin, canSave, onSave, onDeleteView }: Props) {
  const [activeView, setActiveView] = useState("");
  const set = (patch: Partial<ViewConfig>) => { setActiveView(""); onChange({ ...filter, ...patch }); };
  const selected = views.find((v) => v.id === activeView);

  return (
    <div className="relative flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-3 py-2 sm:static sm:px-6" role="search" aria-label="Filter tasks">
      <input className="input w-full sm:w-44" placeholder="Filter by title…" aria-label="Filter by title" value={filter.text} onChange={(e) => set({ text: e.target.value })} />
      <Menu label="Status" count={filter.statusIds.length}>
        {statuses.map((s) => <Check key={s.id} checked={filter.statusIds.includes(s.id)} onChange={() => set({ statusIds: toggle(filter.statusIds, s.id) })}>{s.name}</Check>)}
      </Menu>
      <Menu label="Assignee" count={filter.assigneeIds.length}>
        <Check checked={filter.assigneeIds.includes("none")} onChange={() => set({ assigneeIds: toggle(filter.assigneeIds, "none") })}>Unassigned</Check>
        {members.map((m) => <Check key={m.userId} checked={filter.assigneeIds.includes(m.userId)} onChange={() => set({ assigneeIds: toggle(filter.assigneeIds, m.userId) })}>{m.name}</Check>)}
      </Menu>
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
        {onManageTags && <button type="button" className="mt-1 w-full rounded px-1 py-1 text-left text-xs text-indigo-600 hover:bg-slate-50" onClick={onManageTags}>Manage tags…</button>}
      </Menu>
      <select className="input w-36" aria-label="Due date filter" value={filter.due} onChange={(e) => set({ due: e.target.value as ViewConfig["due"] })}>
        <option value="">Any due date</option><option value="overdue">Overdue</option><option value="week">Next 7 days</option><option value="none">No due date</option>
      </select>
      {isFiltering(filter) && <button className="btn-ghost" onClick={() => { setActiveView(""); onChange(EMPTY_FILTER); }}>Clear</button>}

      <div className="ml-auto flex items-center gap-2">
        <select className="input w-40" aria-label="Saved views" value={activeView}
          onChange={(e) => { const v = views.find((x) => x.id === e.target.value); setActiveView(e.target.value); onChange(v ? { ...EMPTY_FILTER, ...v.config } : EMPTY_FILTER); }}>
          <option value="">Saved views…</option>
          {views.map((v) => <option key={v.id} value={v.id}>{v.name}{v.shared ? " (shared)" : ""}</option>)}
        </select>
        {selected && (selected.ownerId === currentUserId || isAdmin) && (
          <button className="btn-danger" onClick={() => confirm(`Delete view "${selected.name}"?`) && (onDeleteView(selected.id), setActiveView(""))}>Delete view</button>
        )}
        {canSave && isFiltering(filter) && !selected && (
          <button className="btn-ghost" onClick={() => {
            const name = window.prompt("Name this view")?.trim();
            if (!name) return;
            onSave(name, window.confirm("Share this view with the whole team?\n\nOK = shared, Cancel = only me"));
          }}>Save view</button>
        )}
      </div>
    </div>
  );
}
