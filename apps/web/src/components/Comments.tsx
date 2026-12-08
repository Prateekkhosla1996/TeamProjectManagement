import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Member } from "@team-pm/shared";
import { api } from "../api";
import { useAuth } from "../auth";

/** Highlight @Name tokens that match real members. */
function renderBody(body: string, members: Member[]) {
  const names = members.map((m) => m.name).sort((a, b) => b.length - a.length);
  if (!names.length) return body;
  const esc = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return body.split(new RegExp(`(@(?:${esc}))`, "g")).map((part, i) =>
    part.startsWith("@") && names.includes(part.slice(1))
      ? <span key={i} className="rounded bg-indigo-100 px-1 text-indigo-800">{part}</span>
      : part);
}

export default function Comments({ taskId, members, canEdit, isAdmin }: { taskId: string; members: Member[]; canEdit: boolean; isAdmin: boolean }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["comments", taskId], queryFn: () => api.comments(taskId) });
  const [text, setText] = useState("");
  const [mentions, setMentions] = useState<Map<string, string>>(new Map()); // id -> name
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);

  // Mention autocomplete: active when the caret follows "@partial" at a word boundary.
  const [caret, setCaret] = useState(0);
  const trigger = useMemo(() => {
    const m = /(^|\s)@([\w .'-]{0,30})$/.exec(text.slice(0, caret));
    return m ? { query: m[2].toLowerCase(), start: caret - m[2].length - 1 } : null;
  }, [text, caret]);
  const options = trigger ? members.filter((m) => m.role !== "guest" && !m.placeholder && m.name.toLowerCase().includes(trigger.query)).slice(0, 5) : [];

  const pick = (m: Member) => {
    if (!trigger) return;
    const next = `${text.slice(0, trigger.start)}@${m.name} ${text.slice(caret)}`;
    setText(next);
    setMentions(new Map(mentions).set(m.userId, m.name));
    requestAnimationFrame(() => { const pos = trigger.start + m.name.length + 2; ref.current?.focus(); ref.current?.setSelectionRange(pos, pos); });
  };

  const refresh = () => qc.invalidateQueries({ queryKey: ["comments", taskId] });
  const add = useMutation({
    mutationFn: () => api.addComment(taskId, { body: text.trim(), mentionIds: [...mentions].filter(([, n]) => text.includes(`@${n}`)).map(([id]) => id) }),
    onSuccess: () => { setText(""); setMentions(new Map()); setError(""); refresh(); },
    onError: (e: Error) => setError(e.message),
  });
  const save = useMutation({ mutationFn: () => api.patchComment(editing!.id, editing!.body.trim()), onSuccess: () => { setEditing(null); refresh(); }, onError: (e: Error) => setError(e.message) });
  const remove = useMutation({ mutationFn: (id: string) => api.deleteComment(id), onSuccess: refresh, onError: (e: Error) => setError(e.message) });

  return (
    <div>
      <div className="mb-2 text-xs font-medium text-on-surface">Comments {q.data && q.data.comments.length > 0 && <span className="font-normal text-slate-500">{q.data.comments.length}</span>}</div>
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      <ul className="space-y-3">
        {q.data?.comments.map((c) => (
          <li key={c.id} className="rounded-lg bg-slate-50 p-3 text-sm">
            <div className="mb-1 flex items-center gap-2 text-xs text-slate-500">
              <strong className="text-slate-700">{c.authorName}</strong>
              <time dateTime={c.createdAt}>{new Date(c.createdAt.replace(" ", "T") + (c.createdAt.endsWith("Z") ? "" : "Z")).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</time>
              {c.editedAt && <span>(edited)</span>}
              <span className="ml-auto flex gap-2">
                {c.authorId === user?.id && canEdit && <button className="hover:text-indigo-600" onClick={() => setEditing({ id: c.id, body: c.body })}>Edit</button>}
                {canEdit && (c.authorId === user?.id || isAdmin) && <button className="hover:text-red-600" onClick={() => confirm("Delete this comment?") && remove.mutate(c.id)}>Delete</button>}
              </span>
            </div>
            {editing?.id === c.id ? (
              <form onSubmit={(e) => { e.preventDefault(); editing.body.trim() && save.mutate(); }}>
                <textarea className="input" value={editing.body} onChange={(e) => setEditing({ id: c.id, body: e.target.value })} aria-label="Edit comment" />
                <div className="mt-1 flex gap-2"><button className="btn-primary">Save</button><button type="button" className="btn-ghost" onClick={() => setEditing(null)}>Cancel</button></div>
              </form>
            ) : <p className="whitespace-pre-wrap break-words">{renderBody(c.body, members)}</p>}
          </li>
        ))}
        {q.data?.comments.length === 0 && <li className="text-sm text-slate-400">No comments yet.</li>}
      </ul>

      {canEdit && (
        <form className="relative mt-3" onSubmit={(e) => { e.preventDefault(); text.trim() && add.mutate(); }}>
          <textarea ref={ref} className="input min-h-20" placeholder="Write a comment… type @ to mention" aria-label="New comment" value={text}
            onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionStart); }}
            onSelect={(e) => setCaret((e.target as HTMLTextAreaElement).selectionStart)}
            onKeyDown={(e) => {
              if (options.length && (e.key === "Tab" || e.key === "Enter")) { e.preventDefault(); pick(options[0]); }
              else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); text.trim() && add.mutate(); }
            }} />
          {options.length > 0 && (
            <ul className="absolute z-20 mt-1 w-64 overflow-hidden rounded-panel border border-outline-variant bg-surface-container-lowest text-sm shadow-lg" role="listbox" aria-label="Mention suggestions">
              {options.map((m) => (
                <li key={m.userId} role="option" aria-selected="false">
                  <button type="button" className="block w-full px-3 py-1.5 text-left hover:bg-indigo-50" onMouseDown={(e) => { e.preventDefault(); pick(m); }}>{m.name}</button>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-1 flex items-center justify-between"><span className="text-xs text-slate-400">Ctrl+Enter to send</span><button className="btn-primary" disabled={add.isPending || !text.trim()}>Comment</button></div>
        </form>
      )}
    </div>
  );
}
