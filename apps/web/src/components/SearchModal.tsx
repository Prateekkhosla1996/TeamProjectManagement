import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";

export default function SearchModal({ wid, onClose }: { wid: string; onClose: () => void }) {
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus(), []);
  useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 200); return () => clearTimeout(t); }, [q]);
  const res = useQuery({ queryKey: ["search", wid, debounced], queryFn: () => api.search(wid, debounced), enabled: debounced.length >= 2 });
  const results = res.data?.results ?? [];
  useEffect(() => setActive(0), [debounced]);

  const go = (i: number) => { const r = results[i]; if (r) { onClose(); nav(`/w/${wid}/l/${r.listId}?task=${r.taskId}`); } };

  return (
    <div className="fixed inset-0 z-50 grid place-items-start justify-center bg-scrim backdrop-blur-[2px] p-4 pt-24" role="dialog" aria-modal="true" aria-label="Search" onMouseDown={onClose}>
      <div className="w-full max-w-xl overflow-hidden rounded-2xl bg-surface-container-lowest fade-in shadow-xl" onMouseDown={(e) => e.stopPropagation()}>
        <input ref={input} className="w-full border-b border-slate-200 px-4 py-3 text-base outline-none" placeholder="Search tasks and comments…" value={q} aria-label="Search"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, results.length - 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
            else if (e.key === "Enter") go(active);
          }} />
        <ul className="max-h-96 overflow-y-auto" role="listbox">
          {debounced.length >= 2 && !res.isLoading && results.length === 0 && <li className="px-4 py-6 text-center text-sm text-slate-500">No results for “{debounced}”</li>}
          {results.map((r, i) => (
            <li key={`${r.type}-${r.taskId}-${i}`} role="option" aria-selected={i === active}>
              <button className={`block w-full px-4 py-2 text-left text-sm ${i === active ? "bg-indigo-50" : "hover:bg-slate-50"}`} onMouseEnter={() => setActive(i)} onClick={() => go(i)}>
                <div className="flex items-center gap-2"><span className="chip bg-slate-100 text-slate-600">{r.type}</span><span className="truncate font-medium">{r.title}</span></div>
                {r.snippet && <div className="mt-0.5 truncate text-xs text-slate-500">{r.snippet}</div>}
              </button>
            </li>
          ))}
        </ul>
        {debounced.length < 2 && <div className="px-4 py-3 text-xs text-slate-400">Type at least 2 characters · ↑↓ to move · Enter to open · Esc to close</div>}
      </div>
    </div>
  );
}
