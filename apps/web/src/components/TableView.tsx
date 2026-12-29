import { useMemo, useState, type ReactNode } from "react";
import { PRIORITIES, type CustomField, type Priority, type Status, type Tag, type Task, formatDuration } from "@team-pm/shared";
import { ReasonLine } from "./ReasonDialog";
import { AvatarStack, DueDate, Icon, PriorityChip, StatusChip, StatusSelect, SpaceTile, TagChips, formatDate, type PlaceOf } from "./shared";

interface Props {
  tasks: Task[];
  statuses: Status[];
  names: Map<string, string>;
  tagsById: Map<string, Tag>;
  fields: CustomField[];
  values: Record<string, Record<string, string>>;
  canEdit: boolean;
  activeId: string | null;
  /** Tick boxes for changing several tasks at once; leave these out to have none. */
  selected?: Set<string>;
  onToggle?: (id: string) => void;
  onToggleAll?: (ids: string[], on: boolean) => void;
  onOpen: (id: string) => void;
  onStatus: (taskId: string, statusId: string) => void;
  onPriority: (taskId: string, priority: Priority) => void;
  onAdd?: (title: string) => void;
  /** For tables that mix lists: adds Space and List columns, and limits each task to its own list's statuses. */
  placeOf?: PlaceOf;
  statusesFor?: (t: Task) => Status[];
  /** Identifies the list, so each list remembers its own column choice. */
  storageKey: string;
}

type SortKey = "title" | "status" | "priority" | "assignee" | "due" | "created" | "tracked" | "space" | "list" | `f:${string}`;
interface Sort { key: SortKey; dir: 1 | -1 }

const cmp = (a: string | number, b: string | number) => (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" }));

const PLACE_COLUMNS = [{ id: "space", label: "Space" }, { id: "list", label: "List" }];
/** Columns people can switch off. The task title is always shown. */
const BUILT_IN_COLUMNS: { id: string; label: string }[] = [
  { id: "status", label: "Status" }, { id: "priority", label: "Priority" }, { id: "assignee", label: "Assignee" },
  { id: "due", label: "Due" }, { id: "tags", label: "Tags" }, { id: "created", label: "Created" },
  { id: "tracked", label: "Tracked" },
];
const storeKey = (k: string) => `teampm.table.hidden.${k}`;
function loadHidden(k: string): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(storeKey(k)) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : []);
  } catch { return new Set(); }
}

export default function TableView(p: Props) {
  const [sort, setSort] = useState<Sort | null>(null);
  // Which columns are hidden is remembered per list, on this device.
  const [hidden, setHidden] = useState<Set<string>>(() => loadHidden(p.storageKey));
  const show = (id: string) => !hidden.has(id);
  const columns = useMemo(() => [...BUILT_IN_COLUMNS.slice(0, 4), ...(p.placeOf ? PLACE_COLUMNS : []), ...BUILT_IN_COLUMNS.slice(4), ...p.fields.map((f) => ({ id: `f:${f.id}`, label: f.name }))], [p.fields, !!p.placeOf]); // eslint-disable-line react-hooks/exhaustive-deps
  const ticks = p.canEdit && !!p.selected;
  const visibleCount = columns.filter((c) => !hidden.has(c.id)).length;
  const hiddenCount = columns.length - visibleCount;
  const setColumn = (id: string, on: boolean) => {
    const next = new Set(hidden);
    if (on) next.delete(id); else next.add(id);
    setHidden(next);
    try { localStorage.setItem(storeKey(p.storageKey), JSON.stringify([...next])); } catch { /* storage may be unavailable; the choice then lasts until the page closes */ }
    if (!on && sort?.key === id) setSort(null); // a hidden column cannot stay the sort order
  };
  const resetColumns = () => {
    setHidden(new Set());
    try { localStorage.removeItem(storeKey(p.storageKey)); } catch { /* see above */ }
  };
  const [draft, setDraft] = useState("");
  const statusIdx = useMemo(() => new Map(p.statuses.map((s, i) => [s.id, i])), [p.statuses]);
  const statusById = useMemo(() => new Map(p.statuses.map((s) => [s.id, s])), [p.statuses]);

  const rows = useMemo(() => {
    if (!sort) return p.tasks;
    // Empty values always sort to the bottom, whichever way the column is sorted.
    const keyOf = (t: Task): string | number | null => {
      switch (sort.key) {
        case "title": return t.title;
        case "status": return statusIdx.get(t.statusId) ?? 0;
        case "priority": return PRIORITIES.indexOf(t.priority);
        case "assignee": return t.assigneeIds.length ? p.names.get(t.assigneeIds[0]) ?? "" : null;
        case "due": return t.dueDate;
        case "created": return t.createdAt;
        case "tracked": return t.trackedSec || null;
        case "space": return p.placeOf?.(t).space?.name ?? null;
        case "list": return p.placeOf?.(t).list || null;
        default: {
          const f = p.fields.find((x) => `f:${x.id}` === sort.key);
          const v = p.values[t.id]?.[sort.key.slice(2)];
          if (v === undefined || v === "") return null;
          return f?.type === "number" && !Number.isNaN(Number(v)) ? Number(v) : v;
        }
      }
    };
    return [...p.tasks].sort((a, b) => {
      const ka = keyOf(a), kb = keyOf(b);
      if (ka === null && kb === null) return 0;
      if (ka === null) return 1;
      if (kb === null) return -1;
      return cmp(ka, kb) * sort.dir || a.position - b.position;
    });
  }, [p.tasks, p.values, p.fields, p.names, p.placeOf, sort, statusIdx]);

  const toggleSort = (key: SortKey) =>
    setSort((s) => (s?.key !== key ? { key, dir: 1 } : s.dir === 1 ? { key, dir: -1 } : null)); // third click clears the sort

  // A plain function (not a component) so the heading buttons are not remounted, and keyboard focus kept, after each sort.
  const th = (id: string, children: ReactNode, k?: SortKey, className = "") => (
    <th key={id} scope="col" aria-sort={k && sort?.key === k ? (sort.dir === 1 ? "ascending" : "descending") : k ? "none" : undefined}
      className={`whitespace-nowrap border-b border-slate-200 bg-slate-50 px-3 py-2 text-left text-label-sm text-on-surface-variant ${className}`}>
      {k ? (
        <button type="button" className="inline-flex items-center gap-1 hover:text-on-surface pointer-coarse:min-h-11" onClick={() => toggleSort(k)}>
          {children}<span aria-hidden="true" className="w-3 text-indigo-600">{sort?.key === k ? (sort.dir === 1 ? "↑" : "↓") : ""}</span>
        </button>
      ) : children}
    </th>
  );

  const allSelected = rows.length > 0 && rows.every((t) => p.selected?.has(t.id));
  const fieldText = (f: CustomField, v: string | undefined) => {
    if (v === undefined || v === "") return "";
    if (f.type === "checkbox") return v === "true" ? "✓" : "";
    if (f.type === "person") return p.names.get(v) ?? "";
    if (f.type === "date") return formatDate(v);
    return v;
  };

  return (
    <div className="p-3 sm:p-6">
      <div className="mb-2 flex items-center justify-end">
        <details className="relative">
          <summary className={`btn-ghost cursor-pointer list-none ${hiddenCount ? "bg-indigo-50 text-indigo-700" : ""}`}>
            Columns{hiddenCount > 0 && <span className="ml-1 rounded-full bg-indigo-600 px-1.5 text-xs text-white" aria-label={`${hiddenCount} hidden`}>{hiddenCount} hidden</span>}
          </summary>
          <div className="absolute bottom-full right-0 z-30 mb-1 max-h-72 w-60 sm:bottom-auto sm:mb-0 sm:mt-1 space-y-1 overflow-y-auto card p-2 text-sm shadow-lg " role="group" aria-label="Choose columns">
            <label className="flex items-center gap-2 rounded px-1 py-0.5 text-slate-400"><input type="checkbox" checked disabled />Task (always shown)</label>
            {columns.map((c) => (
              <label key={c.id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 hover:bg-slate-50 pointer-coarse:py-2">
                <input type="checkbox" checked={show(c.id)} onChange={(e) => setColumn(c.id, e.target.checked)} /><span className="truncate">{c.label}</span>
              </label>
            ))}
            {hiddenCount > 0 && <button type="button" className="mt-1 w-full rounded px-1 py-1 text-left text-xs text-indigo-600 hover:bg-slate-50 pointer-coarse:py-2" onClick={resetColumns}>Show all columns</button>}
          </div>
        </details>
      </div>
      <div className="overflow-x-auto card ">
        <table className="w-full border-collapse text-sm" style={{ minWidth: `${14 + visibleCount * 7}rem` }} aria-label="Tasks table">
          <thead>
            <tr>
              {ticks && <th scope="col" className="w-10 border-b border-slate-200 bg-slate-50 px-3 py-2"><input type="checkbox" aria-label="Select all tasks" checked={allSelected} onChange={(e) => p.onToggleAll?.(rows.map((t) => t.id), e.target.checked)} /></th>}
              {th("title", "Task", "title", "sticky left-0 z-[1] min-w-[14rem]")}
              {show("status") && th("status", "Status", "status")}
              {show("priority") && th("priority", "Priority", "priority")}
              {show("assignee") && th("assignee", "Assignee", "assignee")}
              {show("due") && th("due", "Due", "due")}
              {p.placeOf && show("space") && th("space", "Space", "space")}
              {p.placeOf && show("list") && th("list", "List", "list")}
              {show("tags") && th("tags", "Tags")}
              {p.fields.filter((f) => show("f:" + f.id)).map((f) => th(f.id, f.name, `f:${f.id}`))}
              {show("created") && th("created", "Created", "created")}
              {show("tracked") && th("tracked", "Tracked", "tracked")}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={visibleCount + 1 + (ticks ? 1 : 0)} className="px-4 py-6 text-center text-slate-400">No tasks match.</td></tr>}
            {rows.map((t) => {
              const st = statusById.get(t.statusId);
              const place = p.placeOf?.(t);
              return (
                <tr key={t.id} className={`border-b border-outline-variant last:border-0 ${p.activeId === t.id ? "bg-secondary-container" : "hover:bg-surface-container-low"}`}>
                  {ticks && <td className="px-3"><input type="checkbox" checked={!!p.selected?.has(t.id)} onChange={() => p.onToggle?.(t.id)} aria-label={`Select ${t.title}`} /></td>}
                  <td className={`sticky left-0 z-[1] max-w-[22rem] px-3 py-1.5 ${p.activeId === t.id ? "bg-secondary-container" : "bg-surface-container-lowest"}`}>
                    <button className="block max-w-full truncate text-left hover:underline pointer-coarse:py-2" title={t.title} onClick={() => p.onOpen(t.id)}>
                      <span className={t.completedAt || t.standing === "closed" ? "text-slate-400 line-through" : ""}>{t.title}</span>
                      {t.subtaskCount > 0 && <span className="ml-2 text-xs text-slate-500">{t.subtaskDone}/{t.subtaskCount}</span>}
                      {t.blockedCount > 0 && <span className="chip ml-2 bg-error-container text-on-error-container"><Icon name="lock" size={12} />Blocked</span>}
                    </button>
                    <ReasonLine info={t.state} className="pb-0.5" />
                  </td>
                  {show("status") && (
                  <td className="px-3 py-1.5">
                    {p.canEdit
                      ? <StatusSelect statuses={p.statusesFor?.(t) ?? p.statuses} value={t.statusId} onChange={(v) => p.onStatus(t.id, v)} label={`Status of ${t.title}`} />
                      : <StatusChip status={st} />}
                  </td>)}
                  {show("priority") && (
                  <td className="px-3 py-1.5">
                    {p.canEdit
                      ? <select className="rounded border border-transparent bg-transparent text-xs capitalize hover:border-slate-300 pointer-coarse:min-h-10 pointer-coarse:border-slate-300 pointer-coarse:text-sm" aria-label={`Priority of ${t.title}`} value={t.priority} onChange={(e) => p.onPriority(t.id, e.target.value as Priority)}>{PRIORITIES.map((x) => <option key={x} value={x}>{x}</option>)}</select>
                      : <PriorityChip priority={t.priority} />}
                  </td>)}
                  {show("assignee") && (
                  <td className="px-3 py-1.5">
                    <div className="flex items-center gap-1">
                      <AvatarStack ids={t.assigneeIds} names={p.names} />
                      {t.assigneeIds.length === 1 && <span className="truncate text-xs text-slate-600">{p.names.get(t.assigneeIds[0])}</span>}
                    </div>
                  </td>)}
                  {show("due") && <td className="whitespace-nowrap px-3 py-2"><DueDate task={t} /></td>}
                  {place && show("space") && <td className="px-3 py-1.5"><span className="flex max-w-[11rem] items-center gap-1.5 text-xs text-on-surface-variant">{place.space && <SpaceTile space={place.space} />}<span className="truncate">{place.space?.name}</span></span></td>}
                  {place && show("list") && <td className="max-w-[11rem] truncate px-3 py-1.5 text-xs text-on-surface-variant" title={place.list}>{place.list}</td>}
                  {show("tags") && <td className="px-3 py-1.5"><TagChips ids={t.tagIds} byId={p.tagsById} max={2} /></td>}
                  {p.fields.filter((f) => show("f:" + f.id)).map((f) => <td key={f.id} className="max-w-[12rem] truncate px-3 py-1.5 text-xs text-slate-600" title={fieldText(f, p.values[t.id]?.[f.id])}>{fieldText(f, p.values[t.id]?.[f.id])}</td>)}
                  {show("created") && <td className="whitespace-nowrap px-3 py-1.5 text-xs text-slate-500">{formatDate(t.createdAt.slice(0, 10))}</td>}
                  {show("tracked") && <td className="whitespace-nowrap px-3 py-1.5 text-right font-mono text-[11px] text-on-surface-variant tabular-nums">{t.trackedSec ? formatDuration(t.trackedSec) : "–"}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
        {p.canEdit && p.onAdd && (
          <form className="border-t border-outline-variant" onSubmit={(e) => { e.preventDefault(); if (draft.trim()) { p.onAdd?.(draft.trim()); setDraft(""); } }}>
            <input className="w-full bg-transparent px-4 py-2 text-sm outline-none placeholder:text-slate-400 focus:bg-slate-50 pointer-coarse:min-h-11 pointer-coarse:text-base" placeholder="+ Add task" aria-label="Add a task to the table" value={draft} onChange={(e) => setDraft(e.target.value)} />
          </form>
        )}
      </div>
      <p className="mt-2 text-xs text-slate-500">Click a column heading to sort, again to reverse, a third time to clear.</p>
    </div>
  );
}
