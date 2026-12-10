import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { Icon } from "./shared";

/**
 * Pick where to move something.
 *  - kind "task": choose a list (grouped by space). `currentId` is the list the task(s) are in now.
 *  - kind "list": choose a space. `currentId` is the list's current space.
 */
export default function MoveDialog({ wid, kind, what, currentId, note, onMove, onClose }: {
  wid: string;
  kind: "task" | "list";
  what: string;
  currentId: string;
  note?: string;
  onMove: (targetId: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const tree = useQuery({ queryKey: ["tree", wid], queryFn: () => api.tree(wid) });
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, [onClose, busy]);

  async function go(id: string) {
    setBusy(true); setError("");
    try { await onMove(id); onClose(); } catch (e) { setError((e as Error).message); setBusy(false); }
  }

  const q = filter.trim().toLowerCase();
  const spaces = (tree.data?.spaces ?? []).map((s) => ({
    ...s,
    lists: s.lists.filter((l) => !l.archived && (!q || l.name.toLowerCase().includes(q) || s.name.toLowerCase().includes(q))),
  })).filter((s) => (kind === "list" ? !q || s.name.toLowerCase().includes(q) : s.lists.length > 0));

  const row = "flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-surface-container-high disabled:cursor-default disabled:opacity-60 pointer-coarse:py-3";
  return (
    <div className="fixed inset-0 z-50 grid grid-cols-[minmax(0,1fr)] place-items-center bg-[rgb(31_35_40/0.22)] backdrop-blur-[2px] p-3" role="dialog" aria-modal="true" aria-labelledby="move-title"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="flex max-h-[80dvh] w-full min-w-0 max-w-md flex-col rounded-2xl bg-surface-container-lowest fade-in shadow-xl">
        <div className="flex items-center justify-between gap-2 border-b border-outline-variant px-4 py-3">
          <h2 id="move-title" className="min-w-0 truncate font-semibold">Move {what}</h2>
          <button className="btn-ghost !px-2" onClick={onClose} disabled={busy} aria-label="Close"><Icon name="close" size={18} /></button>
        </div>
        <div className="space-y-2 px-4 pt-3">
          <p className="text-sm text-on-surface-variant">{kind === "task" ? "Choose the list to move it to." : "Choose the space to move it to. Its tasks, statuses, fields and views go with it."}</p>
          {note && <p className="rounded-md bg-surface-container px-2 py-1.5 text-xs text-on-surface-variant">{note}</p>}
          <input className="input" autoFocus placeholder={kind === "task" ? "Find a list or space" : "Find a space"} value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter" />
          {error && <p role="alert" className="rounded-md bg-error-container px-2 py-1.5 text-sm text-on-error-container">{error}</p>}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {tree.isLoading && <p className="px-3 py-2 text-sm text-on-surface-variant">Loading…</p>}
          {!tree.isLoading && spaces.length === 0 && <p className="px-3 py-2 text-sm text-on-surface-variant">Nothing matches.</p>}
          {kind === "list"
            ? spaces.map((s) => (
                <button key={s.id} className={row} disabled={busy || s.id === currentId} onClick={() => go(s.id)}>
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: s.color }} />
                  <span className="min-w-0 flex-1 truncate">{s.name}</span>
                  {s.id === currentId && <span className="text-xs text-on-surface-variant">Current</span>}
                </button>
              ))
            : spaces.map((s) => (
                <div key={s.id} className="mb-1">
                  <div className="flex items-center gap-2 px-3 pb-1 pt-2 text-xs font-medium uppercase tracking-wide text-on-surface-variant">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: s.color }} />{s.name}
                  </div>
                  {s.lists.map((l) => (
                    <button key={l.id} className={`${row} pl-7`} disabled={busy || l.id === currentId} onClick={() => go(l.id)}>
                      <Icon name="format_list_bulleted" className="text-on-surface-variant" />
                      <span className="min-w-0 flex-1 truncate">{l.name}</span>
                      {l.id === currentId && <span className="text-xs text-on-surface-variant">Current</span>}
                    </button>
                  ))}
                </div>
              ))}
        </div>
      </div>
    </div>
  );
}
