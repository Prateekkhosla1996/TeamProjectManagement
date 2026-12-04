import { useState } from "react";
import { useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { useRole, PageHeader } from "../components/shared";

const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

export default function ArchivedPage() {
  const { wid = "" } = useParams();
  const role = useRole();
  const qc = useQueryClient();
  const isAdmin = role === "owner" || role === "admin";
  const q = useQuery({ queryKey: ["archived", wid], queryFn: () => api.archived(wid), enabled: isAdmin });
  const [error, setError] = useState("");
  const done = () => { setError(""); qc.invalidateQueries({ queryKey: ["archived", wid] }); qc.invalidateQueries({ queryKey: ["tree", wid] }); qc.invalidateQueries({ queryKey: ["list"] }); };
  const restore = useMutation({
    mutationFn: (v: { kind: "space" | "list"; id: string }) => (v.kind === "space" ? api.patchSpace(v.id, { archived: false }) : api.patchList(v.id, { archived: false })),
    onSuccess: done, onError: (e: Error) => setError(e.message),
  });

  if (!isAdmin) return <div className="p-6 text-slate-600">Only admins can see archived spaces and lists.</div>;
  const empty = q.data && q.data.spaces.length === 0 && q.data.lists.length === 0;

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title="Archived" />
      <div className="p-3 sm:p-5">
      <p className="mb-4 max-w-2xl text-sm text-on-surface-variant">Archived spaces and lists are hidden from everyone, including search, My Tasks, the dashboard and reminders. Nothing is deleted, and restoring brings everything back as it was.</p>
      {error && <p role="alert" className="mb-3 text-sm text-red-600">{error}</p>}
      {q.isLoading && <p className="text-slate-500">Loading…</p>}
      {empty && <p className="max-w-2xl rounded-panel border border-outline-variant bg-surface-container-lowest p-6 text-center text-slate-500 ">Nothing is archived. Use the “…” menu next to a space or list in the sidebar to archive it.</p>}

      {!!q.data?.spaces.length && (
        <section className="mb-6 max-w-2xl" aria-label="Archived spaces">
          <h2 className="mb-2 text-sm font-semibold">Spaces</h2>
          <ul className="overflow-hidden rounded-panel border border-outline-variant bg-surface-container-lowest ">
            {q.data.spaces.map((s) => (
              <li key={s.id} className="flex items-center gap-3 border-b border-outline-variant px-4 py-3 last:border-0">
                <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: s.color }} aria-hidden="true" />
                <div className="min-w-0 flex-1"><div className="truncate font-medium">{s.name}</div><div className="text-xs text-slate-500">Archived {when(s.archivedAt)} · {s.listCount} list{s.listCount === 1 ? "" : "s"} went with it</div></div>
                <button className="btn-ghost" disabled={restore.isPending} onClick={() => restore.mutate({ kind: "space", id: s.id })} aria-label={`Restore space ${s.name}`}>Restore</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!!q.data?.lists.length && (
        <section className="max-w-2xl" aria-label="Archived lists">
          <h2 className="mb-2 text-sm font-semibold">Lists</h2>
          <ul className="overflow-hidden rounded-panel border border-outline-variant bg-surface-container-lowest ">
            {q.data.lists.map((l) => (
              <li key={l.id} className="flex items-center gap-3 border-b border-outline-variant px-4 py-3 last:border-0">
                <div className="min-w-0 flex-1"><div className="truncate font-medium">{l.name}</div><div className="text-xs text-slate-500">In {l.spaceName} · archived {when(l.archivedAt)}</div></div>
                <button className="btn-ghost" disabled={restore.isPending} onClick={() => restore.mutate({ kind: "list", id: l.id })} aria-label={`Restore list ${l.name}`}>Restore</button>
              </li>
            ))}
          </ul>
        </section>
      )}
      </div>
    </div>
  );
}
