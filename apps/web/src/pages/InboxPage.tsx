import { Link, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../auth";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { NotificationItem } from "@team-pm/shared";
import { api } from "../api";

const TEXT: Record<NotificationItem["type"], (n: NotificationItem) => string> = {
  assigned: (n) => `${n.actorName ?? "Someone"} assigned you to`,
  mentioned: (n) => `${n.actorName ?? "Someone"} mentioned you on`,
  comment: (n) => `${n.actorName ?? "Someone"} commented on`,
  due_soon: () => "Due soon:",
  overdue: () => "Overdue:",
};

function ago(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso.replace(" ", "T") + (iso.endsWith("Z") ? "" : "Z")).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export default function InboxPage() {
  const { wid = "" } = useParams();
  const nav = useNavigate();
  const { email } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["notifications", wid], queryFn: () => api.notifications(wid) });
  const refresh = () => qc.invalidateQueries({ queryKey: ["notifications", wid] });
  const readAll = useMutation({ mutationFn: () => api.markRead(wid), onSuccess: refresh });
  const open = async (n: NotificationItem) => {
    if (!n.read) await api.markRead(wid, [n.id]).then(refresh);
    nav(`/w/${wid}/l/${n.listId}?task=${n.taskId}`);
  };

  return (
    <div className="h-full overflow-y-auto p-3 sm:p-6">
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-semibold">Inbox</h1>
        <button className="btn-ghost" disabled={!q.data?.unread} onClick={() => readAll.mutate()}>Mark all read</button>
      </div>
      {email.available && email.mode === "off" && (
        <p className="mb-4 max-w-2xl rounded-lg bg-indigo-50 p-3 text-sm text-indigo-900">
          Want these in your email too? <Link className="font-medium underline" to={`/w/${wid}/account`}>Turn on email notifications</Link>.
        </p>
      )}
      {q.isLoading && <p className="text-slate-500">Loading…</p>}
      {q.data?.notifications.length === 0 && <p className="rounded-lg bg-white p-6 text-center text-slate-500 ring-1 ring-slate-200">You're all caught up.</p>}
      <div className="max-w-2xl overflow-hidden rounded-lg bg-white ring-1 ring-slate-200">
        {q.data?.notifications.map((n) => (
          <button key={n.id} onClick={() => open(n)} className={`flex w-full items-start gap-3 border-b border-slate-100 px-4 py-3 text-left text-sm last:border-0 hover:bg-slate-50 ${n.read ? "" : "bg-indigo-50/60"}`}>
            <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.read ? "bg-transparent" : "bg-indigo-600"}`} aria-label={n.read ? "Read" : "Unread"} />
            <span className="min-w-0 flex-1">
              <span className={n.type === "overdue" ? "text-red-700" : "text-slate-600"}>{TEXT[n.type](n)} </span>
              <strong className="font-medium">{n.taskTitle}</strong>
            </span>
            <span className="shrink-0 text-xs text-slate-400">{ago(n.createdAt)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
