import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { TAG_COLORS, type Department, type Member } from "@team-pm/shared";
import { api } from "../api";
import { plural } from "../dashboard";
import { COLOR_NAMES } from "./Tags";
import { Avatar, Icon, SectionTitle, TagChip } from "./shared";

/** Where admins and owners create departments and choose who is in them. */
export default function Departments({ wid, departments, people }: { wid: string; departments: Department[]; people: Member[] }) {
  const qc = useQueryClient();
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [open, setOpen] = useState("");
  const [draft, setDraft] = useState("");
  const opts = {
    onSuccess: () => { setError(""); return qc.invalidateQueries({ queryKey: ["members", wid] }); },
    onError: (e: Error) => setError(e.message),
  };
  const create = useMutation({ mutationFn: (n: string) => api.createDepartment(wid, n), ...opts, onSuccess: async (d) => { setName(""); await opts.onSuccess(); setOpen(d.id); setDraft(d.name); } });
  const patch = useMutation({ mutationFn: (v: { id: string; b: { name?: string; color?: string } }) => api.patchDepartment(wid, v.id, v.b), ...opts });
  const del = useMutation({ mutationFn: (id: string) => api.deleteDepartment(wid, id), ...opts });
  const move = useMutation({ mutationFn: (v: { userId: string; to: string | null }) => api.moveToDepartment(wid, v.to, [v.userId]), ...opts });
  const byId = new Map(departments.map((d) => [d.id, d]));

  return (
    <section aria-labelledby="departments-heading" className="card">
      <div className="p-4">
        <SectionTitle id="departments-heading" icon="workspaces" title="Departments" hint="Group people by the team they work in. Each person can be in one department. It is a label only: it does not change what anyone can see or do." />
        <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim() && !create.isPending) create.mutate(name.trim()); }}>
          <input className="input" maxLength={40} placeholder="Name, e.g. Marketing" aria-label="New department" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn-primary shrink-0" disabled={!name.trim() || create.isPending}><Icon name="add" />Create</button>
        </form>
        {error && <p role="alert" className="mt-3 rounded-md bg-error-container px-3 py-2 text-sm text-on-error-container">{error}</p>}
      </div>
      <ul>
        {departments.map((d) => {
          const count = people.filter((p) => p.departmentId === d.id).length;
          return (
            <li key={d.id} className="border-t border-outline-variant">
              <button type="button" className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-container-low" aria-expanded={open === d.id}
                onClick={() => { setOpen(open === d.id ? "" : d.id); setDraft(d.name); }}>
                <TagChip tag={d} />
                <span className="text-xs text-on-surface-variant">{plural(count, "person", "people")}</span>
                <span className="ml-auto text-xs font-medium text-on-surface-variant">{open === d.id ? "Done" : "Manage"}</span>
                <Icon name="keyboard_arrow_down" size={18} className={`text-on-surface-variant transition-transform duration-150 ${open === d.id ? "rotate-180" : ""}`} />
              </button>
              {open === d.id && (
                <div className="space-y-4 bg-surface-container-low px-4 py-4">
                  <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); const n = draft.trim(); if (n && n !== d.name) patch.mutate({ id: d.id, b: { name: n } }); }}>
                    <input className="input min-w-40 flex-1" maxLength={40} aria-label={`Name of ${d.name}`} value={draft} onChange={(e) => setDraft(e.target.value)} />
                    <button className="btn-secondary" disabled={!draft.trim() || draft.trim() === d.name || patch.isPending}>Rename</button>
                    <button type="button" className="btn-danger" disabled={del.isPending} onClick={() => confirm(`Delete the department "${d.name}"?\n\n${count ? `${plural(count, "person", "people")} will have no department. ` : ""}Nobody is removed from the workspace, and no tasks change.`) && del.mutate(d.id)}><Icon name="delete" />Delete</button>
                  </form>
                  <div className="flex flex-wrap gap-2" role="group" aria-label={`Colour of ${d.name}`}>
                    {TAG_COLORS.map((c, i) => (
                      <button key={c} type="button" aria-pressed={d.color === c} aria-label={COLOR_NAMES[i]} title={COLOR_NAMES[i]} onClick={() => d.color !== c && patch.mutate({ id: d.id, b: { color: c } })}
                        className={`h-6 w-6 rounded-full pointer-coarse:h-9 pointer-coarse:w-9 ${d.color === c ? "ring-2 ring-on-surface ring-offset-2 ring-offset-surface-container-low" : ""}`} style={{ background: c }} />
                    ))}
                  </div>
                  <fieldset>
                    <legend className="mb-1 text-sm font-medium text-on-surface">Tick the people in {d.name}</legend>
                    <div className="grid max-h-80 gap-x-4 overflow-y-auto sm:grid-cols-2">
                      {people.map((p) => {
                        const now = p.departmentId ? byId.get(p.departmentId) : undefined;
                        return (
                          <label key={p.userId} className="flex min-h-10 min-w-0 cursor-pointer items-center gap-2 text-sm pointer-coarse:min-h-11">
                            <input type="checkbox" className="shrink-0 accent-primary" checked={now?.id === d.id} disabled={move.isPending} onChange={(e) => move.mutate({ userId: p.userId, to: e.target.checked ? d.id : null })} />
                            <Avatar name={p.name} /><span className="truncate">{p.name}</span>
                            {now && now.id !== d.id && <span className="ml-auto shrink-0 text-xs text-on-surface-variant">in {now.name}</span>}
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
