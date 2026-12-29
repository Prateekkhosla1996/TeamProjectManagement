import { useEffect, useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { TAG_COLORS, type Tag } from "@team-pm/shared";
import { api } from "../api";
import { useTags } from "../hooks";
import { TagChip } from "./shared";

export const COLOR_NAMES = ["Indigo", "Sky blue", "Green", "Amber", "Red", "Pink", "Purple", "Grey"]; // same order as TAG_COLORS

/** Tags on one task: shows them, lets people add an existing tag (tap) or type a new one. */
export function TagField({ wid, tagIds, canEdit, onSet, onManage }: { wid: string; tagIds: string[]; canEdit: boolean; onSet: (ids: string[]) => void; onManage?: () => void }) {
  const { tags, byId } = useTags(wid);
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const listId = useId();
  const mine = tagIds.map((id) => byId.get(id)).filter((t): t is Tag => !!t);
  const unused = tags.filter((t) => !tagIds.includes(t.id));

  const add = useMutation({
    mutationFn: async (name: string) => {
      const existing = tags.find((t) => t.name.toLowerCase() === name.toLowerCase());
      if (existing) return existing;
      return (await api.createTag(wid, { name })).tag;
    },
    onSuccess: async (tag) => {
      setText(""); setError("");
      await qc.invalidateQueries({ queryKey: ["tags", wid] });
      if (!tagIds.includes(tag.id)) onSet([...tagIds, tag.id]);
    },
    onError: (e: Error) => setError(e.message),
  });

  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-label-sm text-on-surface-variant">Tags{onManage && <button type="button" className="text-xs font-normal text-indigo-600 hover:underline" onClick={onManage}>Manage tags</button>}</div>
      <div className="flex flex-wrap items-center gap-1.5">
        {mine.length === 0 && <span className="text-sm text-slate-400">No tags</span>}
        {mine.map((t) => <TagChip key={t.id} tag={t} onRemove={canEdit ? () => onSet(tagIds.filter((x) => x !== t.id)) : undefined} />)}
      </div>
      {canEdit && (
        <>
          {unused.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Add an existing tag">
              {unused.slice(0, 10).map((t) => (
                <button key={t.id} type="button" className="chip gap-1.5 border border-dashed border-slate-300 bg-surface-container-lowest text-slate-600 hover:bg-slate-50 pointer-coarse:py-1.5" onClick={() => onSet([...tagIds, t.id])}>
                  <span className="h-2 w-2 rounded-full" style={{ background: t.color }} aria-hidden="true" />+ {t.name}
                </button>
              ))}
            </div>
          )}
          <form className="mt-2" onSubmit={(e) => { e.preventDefault(); const n = text.trim(); if (n) add.mutate(n); }}>
            <input className="input" list={listId} placeholder="+ Add or create a tag" aria-label="Add or create a tag" maxLength={30} value={text} onChange={(e) => setText(e.target.value)} />
            <datalist id={listId}>{unused.map((t) => <option key={t.id} value={t.name} />)}</datalist>
          </form>
          {error && <p role="alert" className="mt-1 text-sm text-red-600">{error}</p>}
        </>
      )}
    </div>
  );
}

/** Rename, recolour and (admins) delete the workspace's tags. */
export function TagsManager({ wid, isAdmin, onClose, onChange }: { wid: string; isAdmin: boolean; onClose: () => void; onChange: () => void }) {
  const { tags, loading } = useTags(wid, true);
  const qc = useQueryClient();
  const [error, setError] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);

  const done = async () => { setError(""); await qc.invalidateQueries({ queryKey: ["tags", wid] }); onChange(); };
  const patch = useMutation({ mutationFn: (v: { id: string; b: { name?: string; color?: string } }) => api.patchTag(v.id, v.b), onSuccess: done, onError: (e: Error) => setError(e.message) });
  const del = useMutation({ mutationFn: (id: string) => api.deleteTag(id), onSuccess: done, onError: (e: Error) => setError(e.message) });
  const rename = (t: Tag) => {
    const name = (drafts[t.id] ?? t.name).trim();
    setDrafts((d) => { const n = { ...d }; delete n[t.id]; return n; });
    if (name && name !== t.name) patch.mutate({ id: t.id, b: { name } });
  };

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-scrim backdrop-blur-[2px] p-3" role="dialog" aria-modal="true" aria-labelledby="tags-title" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-2xl bg-surface-container-lowest fade-in p-5 shadow-xl">
        <div className="mb-3 flex items-center justify-between"><h2 id="tags-title" className="text-lg font-semibold">Tags</h2><button className="btn-ghost" onClick={onClose}>Close</button></div>
        <p className="mb-3 text-sm text-slate-600">Tags are shared by the whole workspace, so one tag works on every list. Add them to a task from its details panel.</p>
        {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
        {loading && <p className="text-sm text-slate-500">Loading…</p>}
        {!loading && tags.length === 0 && <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-500">No tags yet. Open a task and type a name under Tags to create the first one.</p>}
        <ul className="space-y-2">
          {tags.map((t) => (
            <li key={t.id} className="rounded-lg p-3 ring-1 ring-slate-200">
              <div className="flex items-center gap-2">
                <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: t.color }} aria-hidden="true" />
                <input className="input" aria-label={`Name of tag ${t.name}`} maxLength={30} value={drafts[t.id] ?? t.name}
                  onChange={(e) => setDrafts({ ...drafts, [t.id]: e.target.value })} onBlur={() => rename(t)}
                  onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
                <span className="shrink-0 text-xs text-slate-500">{t.taskCount} task{t.taskCount === 1 ? "" : "s"}</span>
                {isAdmin && <button className="btn-danger" aria-label={`Delete tag ${t.name}`}
                  onClick={() => confirm(`Delete the tag "${t.name}"?\n\nIt is removed from ${t.taskCount} task(s). The tasks themselves are not touched.`) && del.mutate(t.id)}>{"✕"}</button>}
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5" role="radiogroup" aria-label={`Colour of ${t.name}`}>
                {TAG_COLORS.map((c, i) => (
                  <button key={c} role="radio" aria-checked={t.color === c} aria-label={COLOR_NAMES[i]} title={COLOR_NAMES[i]} onClick={() => t.color !== c && patch.mutate({ id: t.id, b: { color: c } })}
                    className={`h-6 w-6 rounded-full pointer-coarse:h-9 pointer-coarse:w-9 ${t.color === c ? "ring-2 ring-offset-2 ring-slate-700" : ""}`} style={{ background: c }} />
                ))}
              </div>
            </li>
          ))}
        </ul>
        {!isAdmin && tags.length > 0 && <p className="mt-3 text-xs text-slate-500">Only admins can delete tags.</p>}
      </div>
    </div>
  );
}
