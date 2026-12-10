import { useEffect, useState } from "react";
import { FIELD_TYPES, type FieldType, type ListDetail } from "@team-pm/shared";
import { api } from "../api";

export default function FieldsManager({ list, onClose, onChange }: { list: ListDetail; onClose: () => void; onChange: () => void }) {
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState<FieldType>("text");
  const [options, setOptions] = useState("");

  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);

  const run = async (fn: () => Promise<unknown>) => {
    setError("");
    try { await fn(); onChange(); } catch (e) { setError((e as Error).message); }
  };
  const parseOptions = (s: string) => s.split(",").map((o) => o.trim()).filter(Boolean);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-scrim backdrop-blur-[2px] p-4" role="dialog" aria-modal="true" aria-label="Custom fields">
      <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl bg-surface-container-lowest fade-in p-5 shadow-xl">
        <div className="mb-3 flex items-center justify-between"><h2 className="text-lg font-semibold">Custom fields for {list.list.name}</h2><button className="btn-ghost" onClick={onClose}>Done</button></div>
        {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
        {list.fields.length === 0 && <p className="mb-3 text-sm text-slate-500">No custom fields yet. Add one below; it appears on every task in this list.</p>}
        <ul className="space-y-2">
          {list.fields.map((f) => (
            <li key={f.id} className="flex items-center gap-2">
              <input className="input" defaultValue={f.name} aria-label="Field name"
                onBlur={(e) => e.target.value.trim() && e.target.value !== f.name && run(() => api.patchField(f.id, { name: e.target.value.trim() }))} />
              <span className="chip w-20 shrink-0 justify-center bg-slate-100 text-slate-600">{f.type}</span>
              {f.type === "dropdown" && (
                <input className="input" defaultValue={f.options.join(", ")} aria-label={`Options for ${f.name}`} title="Comma-separated options"
                  onBlur={(e) => { const o = parseOptions(e.target.value); if (o.join() !== f.options.join()) run(() => api.patchField(f.id, { options: o })); }} />
              )}
              <button className="btn-danger" aria-label={`Delete ${f.name}`}
                onClick={() => confirm(`Delete field "${f.name}"? Its values on every task are removed.`) && run(() => api.deleteField(f.id))}>✕</button>
            </li>
          ))}
        </ul>
        <form className="mt-4 space-y-2 border-t border-outline-variant pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            run(() => api.createField(list.list.id, { name: name.trim(), type, options: type === "dropdown" ? parseOptions(options) : undefined }));
            setName(""); setOptions("");
          }}>
          <div className="flex gap-2">
            <input className="input" placeholder="New field name" value={name} onChange={(e) => setName(e.target.value)} aria-label="New field name" />
            <select className="input w-32" value={type} onChange={(e) => setType(e.target.value as FieldType)} aria-label="Field type">
              {FIELD_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <button className="btn-primary">Add</button>
          </div>
          {type === "dropdown" && <input className="input" placeholder="Options, comma separated (e.g. Idea, Build, Ship)" value={options} onChange={(e) => setOptions(e.target.value)} aria-label="Dropdown options" />}
        </form>
      </div>
    </div>
  );
}
