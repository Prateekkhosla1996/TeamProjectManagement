import { useEffect, useState } from "react";
import { STATUS_CATEGORIES, isTaskState, type ListDetail } from "@team-pm/shared";
import { api } from "../api";

export default function StatusEditor({ list, onClose, onChange }: { list: ListDetail; onClose: () => void; onChange: () => void }) {
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  const run = async (fn: () => Promise<unknown>) => {
    setError("");
    try { await fn(); onChange(); } catch (e) { setError((e as Error).message); }
  };

  const own = list.statuses.filter((s) => !isTaskState(s.id));
  const remove = (id: string) => {
    const used = list.tasks.some((t) => (t.state?.resumeStatusId ?? t.statusId) === id);
    if (!used) return run(() => api.deleteStatus(id));
    const others = own.filter((s) => s.id !== id);
    const choice = window.prompt(`Tasks use this status. Move them to which status? Type one of: ${others.map((s) => s.name).join(", ")}`);
    const target = others.find((s) => s.name.toLowerCase() === choice?.trim().toLowerCase());
    if (!target) return setError("No tasks were moved and the status was not deleted.");
    return run(() => api.deleteStatus(id, target.id));
  };

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-scrim backdrop-blur-[2px] p-4" role="dialog" aria-modal="true" aria-label="Edit statuses">
      <div className="w-full max-w-lg rounded-2xl bg-surface-container-lowest fade-in p-5 shadow-xl">
        <div className="mb-3 flex items-center justify-between"><h2 className="text-lg font-semibold">Statuses for {list.list.name}</h2><button className="btn-ghost" onClick={onClose}>Done</button></div>
        {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
        <ul className="space-y-2">
          {own.map((s) => (
            <li key={s.id} className="flex items-center gap-2">
              <input type="color" value={s.color} aria-label={`Color for ${s.name}`} className="h-8 w-8 rounded" onChange={(e) => run(() => api.patchStatus(s.id, { color: e.target.value }))} />
              <input className="input" defaultValue={s.name} aria-label="Status name" onBlur={(e) => e.target.value.trim() && e.target.value !== s.name && run(() => api.patchStatus(s.id, { name: e.target.value.trim() }))} />
              <select className="input w-28" value={s.category} onChange={(e) => run(() => api.patchStatus(s.id, { category: e.target.value }))} aria-label="Category">
                {STATUS_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <button className="btn-danger" onClick={() => remove(s.id)} aria-label={`Delete ${s.name}`}>✕</button>
            </li>
          ))}
        </ul>
        <form className="mt-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { run(() => api.createStatus(list.list.id, { name: name.trim() })); setName(""); } }}>
          <input className="input" placeholder="New status name" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn-primary">Add</button>
        </form>
        <p className="mt-3 text-xs text-slate-500">Category decides what counts as done (completed date, subtask progress, My Tasks). Every list also has Delayed, On hold and Closed, which ask for a reason and cannot be changed.</p>
      </div>
    </div>
  );
}
