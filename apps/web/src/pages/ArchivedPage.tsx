import { useState } from "react";
import { useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { useRole, PageHeader, EmptyState } from "../components/shared";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

export default function ArchivedPage() {
  const { wid = "" } = useParams();
  const role = useRole();
  const qc = useQueryClient();
  const isAdmin = role === "owner" || role === "admin";
  const isOwner = role === "owner";
  const [notice, setNotice] = useState("");
  const q = useQuery({ queryKey: ["archived", wid], queryFn: () => api.archived(wid), enabled: isAdmin });
  const [error, setError] = useState("");
  const done = () => { setError(""); setNotice(""); qc.invalidateQueries({ queryKey: ["archived", wid] }); qc.invalidateQueries({ queryKey: ["tree", wid] }); qc.invalidateQueries({ queryKey: ["list"] }); };
  const restore = useMutation({
    mutationFn: (v: { kind: "space" | "list"; id: string }) => (v.kind === "space" ? api.patchSpace(v.id, { archived: false }) : api.patchList(v.id, { archived: false })),
    onSuccess: done, onError: (e: Error) => setError(e.message),
  });
  // Owner only: permanent delete. The server refuses anything that is not archived.
  const purge = useMutation({
    mutationFn: (v: { kind: "space" | "list" | "all"; id: string }) =>
      v.kind === "all" ? api.deleteArchived(wid) : v.kind === "space" ? api.deleteSpace(v.id) : api.deleteList(v.id),
    onSuccess: (r) => {
      done();
      const parts = [r.spaces && plural(r.spaces, "space"), r.lists && plural(r.lists, "list"), plural(r.tasks, "task")].filter(Boolean);
      setNotice(`Deleted ${parts.join(", ")} for good.`);
    },
    onError: (e: Error) => setError(e.message),
  });
  const confirmPurge = (what: string, tasks: number) =>
    confirm(`Delete ${what} permanently?\n\nThis removes ${plural(tasks, "task")} with their subtasks, comments, files and time entries. It cannot be undone, and Restore will no longer be possible.\n\nTip: download a full backup from the Members page first if you might need any of it.`);

  if (!isAdmin) return <div className="p-6 text-slate-600">Only admins can see archived spaces and lists.</div>;
  const empty = q.data && q.data.spaces.length === 0 && q.data.lists.length === 0;
  const totalTasks = (q.data?.spaces.reduce((n, s) => n + s.taskCount, 0) ?? 0) + (q.data?.lists.reduce((n, l) => n + l.taskCount, 0) ?? 0);

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title="Archived" icon="inventory_2" />
      <div className="p-3 sm:p-5">
      <p className="mb-4 max-w-2xl text-sm text-on-surface-variant">Archived spaces and lists are hidden from everyone, including search, My Tasks, the dashboard and reminders. Nothing is deleted, and restoring brings everything back as it was.{isOwner ? " As the owner, you can also delete archived items permanently to keep the workspace tidy." : " Only the owner can delete them permanently."}</p>
      {isOwner && q.data && !empty && (
        <div className="mb-4 max-w-2xl">
          <button className="btn-secondary !text-red-700 dark:!text-red-400" disabled={purge.isPending}
            onClick={() => confirmPurge(`everything archived (${plural(q.data!.spaces.length, "space")}, ${plural(q.data!.lists.length, "list")})`, totalTasks) && purge.mutate({ kind: "all", id: "" })}>
            {purge.isPending ? "Deleting…" : "Delete everything archived"}
          </button>
        </div>
      )}
      {notice && <p role="status" className="mb-3 text-sm text-on-surface-variant">{notice}</p>}
      {error && <p role="alert" className="mb-3 text-sm text-red-600">{error}</p>}
      {q.isLoading && <p className="text-slate-500">Loading…</p>}
      {empty && <div className="max-w-2xl"><EmptyState icon="inventory_2" title="Nothing is archived" hint="Use the “…” menu next to a space or list in the sidebar to archive it." /></div>}

      {!!q.data?.spaces.length && (
        <section className="mb-6 max-w-2xl" aria-label="Archived spaces">
          <h2 className="mb-2 text-sm font-semibold">Spaces</h2>
          <ul className="overflow-hidden card ">
            {q.data.spaces.map((s) => (
              <li key={s.id} className="flex items-center gap-3 border-b border-outline-variant px-4 py-3 last:border-0">
                <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: s.color }} aria-hidden="true" />
                <div className="min-w-0 flex-1"><div className="truncate font-medium">{s.name}</div><div className="text-xs text-slate-500">Archived {when(s.archivedAt)} · {s.listCount} list{s.listCount === 1 ? "" : "s"} went with it · {plural(s.taskCount, "task")}</div></div>
                <button className="btn-ghost" disabled={restore.isPending || purge.isPending} onClick={() => restore.mutate({ kind: "space", id: s.id })} aria-label={`Restore space ${s.name}`}>Restore</button>
                {isOwner && <button className="btn-ghost !text-red-700 dark:!text-red-400" disabled={restore.isPending || purge.isPending}
                  onClick={() => confirmPurge(`the space "${s.name}" and all its lists and docs`, s.taskCount) && purge.mutate({ kind: "space", id: s.id })} aria-label={`Delete space ${s.name} permanently`}>Delete</button>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {!!q.data?.lists.length && (
        <section className="max-w-2xl" aria-label="Archived lists">
          <h2 className="mb-2 text-sm font-semibold">Lists</h2>
          <ul className="overflow-hidden card ">
            {q.data.lists.map((l) => (
              <li key={l.id} className="flex items-center gap-3 border-b border-outline-variant px-4 py-3 last:border-0">
                <div className="min-w-0 flex-1"><div className="truncate font-medium">{l.name}</div><div className="text-xs text-slate-500">In {l.spaceName} · archived {when(l.archivedAt)} · {plural(l.taskCount, "task")}</div></div>
                <button className="btn-ghost" disabled={restore.isPending || purge.isPending} onClick={() => restore.mutate({ kind: "list", id: l.id })} aria-label={`Restore list ${l.name}`}>Restore</button>
                {isOwner && <button className="btn-ghost !text-red-700 dark:!text-red-400" disabled={restore.isPending || purge.isPending}
                  onClick={() => confirmPurge(`the list "${l.name}"`, l.taskCount) && purge.mutate({ kind: "list", id: l.id })} aria-label={`Delete list ${l.name} permanently`}>Delete</button>}
              </li>
            ))}
          </ul>
        </section>
      )}
      </div>
    </div>
  );
}
