import { useMemo, useState, type ReactNode } from "react";
import { PRIORITIES, type CustomField, type Priority, type Status, type Tag, type Task } from "@team-pm/shared";
import { Avatar, PRIORITY_STYLE, TagChips, formatDate, isOverdue } from "./shared";

interface Props {
  tasks: Task[];
  statuses: Status[];
  names: Map<string, string>;
  tagsById: Map<string, Tag>;
  fields: CustomField[];
  values: Record<string, Record<string, string>>;
  canEdit: boolean;
  activeId: string | null;
  selected: Set<string>;
  onToggle: (id: string) => void;
  onToggleAll: (ids: string[], on: boolean) => void;
  onOpen: (id: string) => void;
  onStatus: (taskId: string, statusId: string) => void;
  onPriority: (taskId: string, priority: Priority) => void;
  onAdd: (title: string) => void;
}

type SortKey = "title" | "status" | "priority" | "assignee" | "due" | "created" | `f:${string}`;
interface Sort { key: SortKey; dir: 1 | -1 }

const cmp = (a: string | number, b: string | number) => (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" }));

export default function TableView(p: Props) {
  const [sort, setSort] = useState<Sort | null>(null);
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
  }, [p.tasks, p.values, p.fields, p.names, sort, statusIdx]);

  const toggleSort = (key: SortKey) =>
    setSort((s) => (s?.key !== key ? { key, dir: 1 } : s.dir === 1 ? { key, dir: -1 } : null)); // third click clears the sort

  // A plain function (not a component) so the heading buttons are not remounted, and keyboard focus kept, after each sort.
  const th = (id: string, children: ReactNode, k?: SortKey, className = "") => (
    <th key={id} scope="col" aria-sort={k && sort?.key === k ? (sort.dir === 1 ? "ascending" : "descending") : k ? "none" : undefined}
      className={`whitespace-nowrap border-b border-slate-200 bg-slate-50 px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 ${className}`}>
      {k ? (
        <button type="button" className="inline-flex items-center gap-1 uppercase tracking-wide hover:text-slate-800 pointer-coarse:min-h-11" onClick={() => toggleSort(k)}>
          {children}<span aria-hidden="true" className="w-3 text-indigo-600">{sort?.key === k ? (sort.dir === 1 ? "↑" : "↓") : ""}</span>
        </button>
      ) : children}
    </th>
  );

  const allSelected = rows.length > 0 && rows.every((t) => p.selected.has(t.id));
  const fieldText = (f: CustomField, v: string | undefined) => {
    if (v === undefined || v === "") return "";
    if (f.type === "checkbox") return v === "true" ? "✓" : "";
    if (f.type === "person") return p.names.get(v) ?? "";
    if (f.type === "date") return formatDate(v);
    return v;
  };

  return (
    <div className="p-3 sm:p-6">
      <div className="overflow-x-auto rounded-lg bg-white ring-1 ring-slate-200">
        <table className="w-full min-w-[56rem] border-collapse text-sm" aria-label="Tasks table">
          <thead>
            <tr>
              {p.canEdit && <th scope="col" className="w-10 border-b border-slate-200 bg-slate-50 px-3 py-2"><input type="checkbox" aria-label="Select all tasks" checked={allSelected} onChange={(e) => p.onToggleAll(rows.map((t) => t.id), e.target.checked)} /></th>}
              {th("title", "Task", "title", "sticky left-0 z-[1] min-w-[14rem]")}
              {th("status", "Status", "status")}
              {th("priority", "Priority", "priority")}
              {th("assignee", "Assignee", "assignee")}
              {th("due", "Due", "due")}
              {th("tags", "Tags")}
              {p.fields.map((f) => th(f.id, f.name, `f:${f.id}`))}
              {th("created", "Created", "created")}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={9 + p.fields.length} className="px-4 py-6 text-center text-slate-400">No tasks match.</td></tr>}
            {rows.map((t) => {
              const st = statusById.get(t.statusId);
              return (
                <tr key={t.id} className={`border-b border-slate-100 last:border-0 ${p.activeId === t.id ? "bg-indigo-50" : "hover:bg-slate-50"}`}>
                  {p.canEdit && <td className="px-3"><input type="checkbox" checked={p.selected.has(t.id)} onChange={() => p.onToggle(t.id)} aria-label={`Select ${t.title}`} /></td>}
                  <td className={`sticky left-0 z-[1] max-w-[22rem] px-3 py-1.5 ${p.activeId === t.id ? "bg-indigo-50" : "bg-white"}`}>
                    <button className="block max-w-full truncate text-left hover:underline pointer-coarse:py-2" title={t.title} onClick={() => p.onOpen(t.id)}>
                      <span className={t.completedAt ? "text-slate-400 line-through" : ""}>{t.title}</span>
                      {t.subtaskCount > 0 && <span className="ml-2 text-xs text-slate-500">{t.subtaskDone}/{t.subtaskCount}</span>}
                      {t.blockedCount > 0 && <span className="chip ml-2 bg-red-50 text-red-700">Blocked</span>}
                    </button>
                  </td>
                  <td className="px-3 py-1.5">
                    {p.canEdit
                      ? <select className="rounded border border-transparent bg-transparent text-xs hover:border-slate-300 pointer-coarse:min-h-10 pointer-coarse:border-slate-300 pointer-coarse:text-sm" aria-label={`Status of ${t.title}`} value={t.statusId} onChange={(e) => p.onStatus(t.id, e.target.value)}>{p.statuses.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                      : <span className="chip" style={{ background: (st?.color ?? "#64748b") + "26", color: st?.color }}>{st?.name}</span>}
                  </td>
                  <td className="px-3 py-1.5">
                    {p.canEdit
                      ? <select className="rounded border border-transparent bg-transparent text-xs capitalize hover:border-slate-300 pointer-coarse:min-h-10 pointer-coarse:border-slate-300 pointer-coarse:text-sm" aria-label={`Priority of ${t.title}`} value={t.priority} onChange={(e) => p.onPriority(t.id, e.target.value as Priority)}>{PRIORITIES.map((x) => <option key={x} value={x}>{x}</option>)}</select>
                      : t.priority !== "none" && <span className={`chip ${PRIORITY_STYLE[t.priority]}`}>{t.priority}</span>}
                  </td>
                  <td className="px-3 py-1.5">
                    <div className="flex items-center gap-1">
                      <span className="flex -space-x-1">{t.assigneeIds.slice(0, 3).map((id) => <Avatar key={id} name={p.names.get(id) ?? "?"} />)}</span>
                      {t.assigneeIds.length === 1 && <span className="truncate text-xs text-slate-600">{p.names.get(t.assigneeIds[0])}</span>}
                      {t.assigneeIds.length > 3 && <span className="text-xs text-slate-500">+{t.assigneeIds.length - 3}</span>}
                    </div>
                  </td>
                  <td className={`whitespace-nowrap px-3 py-1.5 text-xs ${isOverdue(t) ? "font-semibold text-red-600" : "text-slate-600"}`}>{formatDate(t.dueDate)}</td>
                  <td className="px-3 py-1.5"><TagChips ids={t.tagIds} byId={p.tagsById} max={2} /></td>
                  {p.fields.map((f) => <td key={f.id} className="max-w-[12rem] truncate px-3 py-1.5 text-xs text-slate-600" title={fieldText(f, p.values[t.id]?.[f.id])}>{fieldText(f, p.values[t.id]?.[f.id])}</td>)}
                  <td className="whitespace-nowrap px-3 py-1.5 text-xs text-slate-500">{formatDate(t.createdAt.slice(0, 10))}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {p.canEdit && (
          <form className="border-t border-slate-100" onSubmit={(e) => { e.preventDefault(); if (draft.trim()) { p.onAdd(draft.trim()); setDraft(""); } }}>
            <input className="w-full bg-transparent px-4 py-2 text-sm outline-none placeholder:text-slate-400 focus:bg-slate-50 pointer-coarse:min-h-11 pointer-coarse:text-base" placeholder="+ Add task" aria-label="Add a task to the table" value={draft} onChange={(e) => setDraft(e.target.value)} />
          </form>
        )}
      </div>
      <p className="mt-2 text-xs text-slate-500">Click a column heading to sort, again to reverse, a third time to clear.</p>
    </div>
  );
}
