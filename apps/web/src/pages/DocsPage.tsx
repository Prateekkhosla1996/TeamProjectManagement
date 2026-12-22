import { useEffect, useState } from "react";
import { Link, NavLink, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { useAuth } from "../auth";
import Markdown from "../components/Markdown";
import { Icon, LoadError, timeAgo, useRole } from "../components/shared";

const fmt = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

export default function DocsPage() {
  const { wid = "", docId } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const role = useRole();
  const canEdit = role !== "guest";
  const tree = useQuery({ queryKey: ["tree", wid], queryFn: () => api.tree(wid) });
  const docs = useQuery({ queryKey: ["docs", wid], queryFn: () => api.docs(wid) });
  const spaces = tree.data?.spaces ?? [];
  const spaceName = (id: string) => spaces.find((s) => s.id === id)?.name ?? "Space";

  const create = useMutation({
    mutationFn: (v: { spaceId: string; title: string }) => api.createDoc(v.spaceId, { title: v.title, body: "" }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["docs", wid] }); nav(`/w/${wid}/docs/${r.id}?edit=1`); },
  });
  const newDoc = () => {
    if (!spaces.length) return;
    const title = window.prompt("Doc title")?.trim();
    if (!title) return;
    let spaceId = spaces[0].id;
    if (spaces.length > 1) {
      const pick = window.prompt(`Which space?\n${spaces.map((s, i) => `${i + 1}. ${s.name}`).join("\n")}\n\nEnter a number:`, "1");
      const idx = parseInt(pick ?? "", 10) - 1;
      if (!(idx >= 0 && idx < spaces.length)) return;
      spaceId = spaces[idx].id;
    }
    create.mutate({ spaceId, title });
  };

  const grouped = spaces.map((s) => ({ space: s, docs: (docs.data?.docs ?? []).filter((d) => d.spaceId === s.id) })).filter((g) => g.docs.length);

  return (
    <div className="flex h-full">
      <aside className={`${docId ? "hidden md:block" : "block"} w-full shrink-0 overflow-y-auto border-r border-outline-variant bg-surface-container-lowest p-3 md:w-72`} aria-label="Docs">
        <div className="mb-3 flex items-center justify-between"><h1 className="text-headline-md text-on-surface">Docs</h1>
          {canEdit && <button className="btn-primary" onClick={newDoc} disabled={create.isPending}><Icon name="add" />New doc</button>}</div>
        {docs.isLoading && <p className="text-sm text-slate-500">Loading…</p>}
        {docs.data && docs.data.docs.length === 0 && <p className="rounded-md bg-surface-container-low p-3 text-sm text-on-surface-variant">No docs yet. Use docs for runbooks, meeting notes and project briefs, then link them from tasks.</p>}
        {grouped.map((g) => (
          <div key={g.space.id} className="mb-3">
            <div className="px-2 pb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{g.space.name}</div>
            {g.docs.map((d) => (
              <NavLink key={d.id} to={`/w/${wid}/docs/${d.id}`} className={({ isActive }) => `block rounded-md px-2 py-1.5 text-sm pointer-coarse:py-2.5 ${isActive ? "bg-secondary-container text-on-secondary-container" : "hover:bg-surface-container-low"}`}>
                <span className="block truncate font-medium">{d.title}</span>
                <span className="block truncate text-xs text-on-surface-variant">Updated {timeAgo(d.updatedAt)} · {d.updatedByName}</span>
              </NavLink>
            ))}
          </div>
        ))}
      </aside>
      <section className={`min-w-0 flex-1 overflow-y-auto ${docId ? "" : "hidden md:block"}`}>
        {docId ? <DocEditor key={docId} docId={docId} wid={wid} canEdit={canEdit} isAdmin={role === "owner" || role === "admin"} spaceName={spaceName} />
          : <div className="grid h-full place-items-center p-6 text-slate-400">Select a doc, or create a new one.</div>}
      </section>
    </div>
  );
}

function DocEditor({ docId, wid, canEdit, isAdmin, spaceName }: { docId: string; wid: string; canEdit: boolean; isAdmin: boolean; spaceName: (id: string) => string }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const { user } = useAuth();
  const q = useQuery({ queryKey: ["doc", docId], queryFn: () => api.doc(docId), staleTime: 0 });
  const [editing, setEditing] = useState(() => new URLSearchParams(location.search).get("edit") === "1");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [base, setBase] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const doc = q.data?.doc;

  useEffect(() => { if (doc && !editing) { setTitle(doc.title); setBody(doc.body); setBase(doc.updatedAt); } }, [doc?.updatedAt, editing]); // eslint-disable-line
  useEffect(() => { if (doc && editing && !base) { setTitle(doc.title); setBody(doc.body); setBase(doc.updatedAt); } }, [doc, editing, base]);

  const dirty = !!doc && (title !== doc.title || body !== doc.body);
  useEffect(() => {
    if (!editing || !dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [editing, dirty]);

  const save = useMutation({
    mutationFn: () => api.patchDoc(docId, { title: title.trim() || doc!.title, body, baseUpdatedAt: base }),
    onSuccess: async (r) => {
      setBase(r.updatedAt); setError(""); setSaved(true); setEditing(false);
      await qc.invalidateQueries({ queryKey: ["doc", docId] }); qc.invalidateQueries({ queryKey: ["docs", wid] });
    },
    onError: (e: Error) => setError(e.message),
  });
  const del = useMutation({
    mutationFn: () => api.deleteDoc(docId),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["docs", wid] }); nav(`/w/${wid}/docs`); },
    onError: (e: Error) => setError(e.message),
  });

  if (q.isPending) return <div className="p-6 text-slate-500">Loading…</div>;
  if (!doc) return <div className="p-3 sm:p-6"><LoadError error={q.error ?? new Error("Doc not found")} onRetry={() => q.refetch()} /></div>;
  const mine = doc.createdByName && user?.name === doc.createdByName;

  return (
    <article className="mx-auto max-w-3xl p-3 sm:p-6">
      <Link className="mb-3 inline-block py-2 text-sm text-indigo-600 md:hidden" to={`/w/${wid}/docs`}>{"\u2190"} All docs</Link>
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm text-slate-500">
        <span>{spaceName(doc.spaceId)}</span><span>·</span><span>Updated {fmt(doc.updatedAt)} by {doc.updatedByName}</span>
        <span className="ml-auto flex gap-2">
          {canEdit && !editing && <button className="btn-ghost" onClick={() => { setSaved(false); setEditing(true); }}>Edit</button>}
          {canEdit && (mine || isAdmin) && !editing && <button className="btn-danger" onClick={() => confirm(`Delete "${doc.title}"? Links from tasks are removed too.`) && del.mutate()}>Delete</button>}
        </span>
      </div>
      {error && <p role="alert" className="mb-3 rounded-md bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {saved && !editing && <p role="status" className="mb-3 text-sm text-on-success-container">Saved.</p>}
      {editing && base && doc.updatedAt !== base && (
        <p role="status" className="mb-3 rounded-md bg-warning-container p-3 text-sm text-on-warning-container">{doc.updatedByName} saved a newer version while you were editing. Your draft is kept; saving now will be refused so nothing is overwritten. Copy your changes, then cancel and reopen the doc.</p>
      )}
      {editing ? (
        <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-3">
          <input className="input text-xl font-semibold" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Doc title" maxLength={200} />
          <div className="grid gap-3 md:grid-cols-2">
            <textarea className="input min-h-[28rem] font-mono" value={body} onChange={(e) => setBody(e.target.value)} aria-label="Doc content (Markdown)" placeholder="Write in Markdown: # Heading, **bold**, - list, [link](https://…)" />
            <div className="min-h-[28rem] overflow-y-auto rounded-md border border-slate-200 bg-surface-container-lowest p-3" aria-label="Preview"><Markdown source={body || "*Nothing to preview yet.*"} /></div>
          </div>
          <div className="flex gap-2">
            <button className="btn-primary" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save"}</button>
            <button type="button" className="btn-ghost" onClick={() => { setEditing(false); setTitle(doc.title); setBody(doc.body); setBase(doc.updatedAt); setError(""); }}>Cancel</button>
          </div>
        </form>
      ) : (
        <>
          <h1 className="mb-4 text-headline-lg text-on-surface">{doc.title}</h1>
          {doc.body.trim() ? <Markdown source={doc.body} /> : <p className="text-slate-400">This doc is empty.</p>}
        </>
      )}
    </article>
  );
}
