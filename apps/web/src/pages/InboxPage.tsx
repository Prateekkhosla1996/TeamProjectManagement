import { Link, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../auth";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { NotificationItem } from "@team-pm/shared";
import { api } from "../api";
import { Icon, PageHeader } from "../components/shared";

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
    <div className="h-full overflow-y-auto">
      <PageHeader title="Inbox" badge={q.data?.unread ? `${q.data.unread} unread` : undefined}>
        <button className="btn-secondary" disabled={!q.data?.unread} onClick={() => readAll.mutate()}><Icon name="done_all" />Mark all read</button>
      </PageHeader>
      <div className="max-w-3xl p-3 sm:p-5">
      {email.available && email.mode === "off" && (
        <p className="mb-4 max-w-2xl rounded-panel bg-secondary-container p-3 text-sm text-on-secondary-container">
          Want these in your email too? <Link className="font-medium underline" to={`/w/${wid}/account`}>Turn on email notifications</Link>.
        </p>
      )}
      {q.isLoading && <p className="text-slate-500">Loading…</p>}
      {q.data?.notifications.length === 0 && <p className="rounded-panel border border-outline-variant bg-surface-container-lowest p-6 text-center text-slate-500 ">You're all caught up.</p>}
      <div className="overflow-hidden rounded-panel empty:hidden border border-outline-variant bg-surface-container-lowest ">
        {q.data?.notifications.map((n) => (
          <button key={n.id} onClick={() => open(n)} className={`flex w-full items-start gap-3 border-b border-outline-variant px-3 py-3 text-left text-sm transition-colors duration-100 last:border-0 hover:bg-surface-container-low sm:px-4 ${n.read ? "" : "bg-primary-container/40"}`}>
            <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.read ? "bg-transparent" : "bg-primary"}`} aria-label={n.read ? "Read" : "Unread"} />
            <span className="min-w-0 flex-1">
              <span className={n.type === "overdue" ? "text-error" : "text-on-surface-variant"}>{TEXT[n.type](n)} </span>
              <strong className="font-medium">{n.taskTitle}</strong>
            </span>
            <span className="shrink-0 text-xs text-on-surface-variant tabular-nums">{ago(n.createdAt)}</span>
          </button>
        ))}
      </div>
      </div>
    </div>
  );
}
