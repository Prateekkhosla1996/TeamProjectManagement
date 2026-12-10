import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";

export default function TemplatePicker({ wid, spaceId, spaceName, isAdmin, onClose, onCreated }: {
  wid: string; spaceId: string; spaceName: string; isAdmin: boolean; onClose: () => void; onCreated: (listId: string) => void;
}) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["templates", wid], queryFn: () => api.templates(wid) });
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);

  const create = useMutation({
    mutationFn: () => api.listFromTemplate(spaceId, selected, name.trim()),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["tree", wid] }); onCreated(r.id); },
    onError: (e: Error) => setError(e.message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteTemplate(id),
    onSuccess: () => { setSelected(""); qc.invalidateQueries({ queryKey: ["templates", wid] }); },
    onError: (e: Error) => setError(e.message),
  });

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-scrim backdrop-blur-[2px] p-4" role="dialog" aria-modal="true" aria-label="New list from template">
      <div className="w-full max-w-lg rounded-2xl bg-surface-container-lowest fade-in p-5 shadow-xl">
        <div className="mb-3 flex items-center justify-between"><h2 className="text-lg font-semibold">New list in {spaceName} from a template</h2><button className="btn-ghost" onClick={onClose}>Cancel</button></div>
        {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
        {q.isLoading && <p className="text-sm text-slate-500">Loading…</p>}
        {q.data?.templates.length === 0 && <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-500">No templates yet. An admin can open any list and choose “Save as template”.</p>}
        <ul className="space-y-2" role="radiogroup" aria-label="Templates">
          {q.data?.templates.map((t) => (
            <li key={t.id} className={`flex items-center gap-3 rounded-lg p-3 text-sm ring-1 ${selected === t.id ? "bg-indigo-50 ring-indigo-400" : "ring-slate-200"}`}>
              <label className="flex flex-1 cursor-pointer items-center gap-3">
                <input type="radio" name="tpl" checked={selected === t.id} onChange={() => { setSelected(t.id); if (!name) setName(t.name); }} />
                <span><span className="font-medium">{t.name}</span><br /><span className="text-xs text-slate-500">{t.taskCount} tasks · {t.statusCount} statuses · {t.fieldCount} fields</span></span>
              </label>
              {isAdmin && <button className="btn-danger" aria-label={`Delete template ${t.name}`} onClick={() => confirm(`Delete template "${t.name}"?`) && remove.mutate(t.id)}>✕</button>}
            </li>
          ))}
        </ul>
        <form className="mt-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (selected && name.trim()) create.mutate(); }}>
          <input className="input" placeholder="Name for the new list" value={name} onChange={(e) => setName(e.target.value)} aria-label="New list name" maxLength={100} />
          <button className="btn-primary" disabled={!selected || !name.trim() || create.isPending}>{create.isPending ? "Creating…" : "Create"}</button>
        </form>
        <p className="mt-2 text-xs text-slate-500">Copies statuses, custom fields, tasks, subtasks and checklists. Dates, assignees and comments are not copied.</p>
      </div>
    </div>
  );
}
