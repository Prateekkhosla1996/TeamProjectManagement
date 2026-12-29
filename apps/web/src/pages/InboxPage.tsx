import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../auth";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { NotificationItem } from "@team-pm/shared";
import { api } from "../api";
import { Avatar, EmptyState, Icon, LoadError, PageHeader, SkeletonRows, timeAgo } from "../components/shared";

type Filter = "all" | "unread" | "mentions";

const TEXT: Record<NotificationItem["type"], (n: NotificationItem) => string> = {
  assigned: (n) => `${n.actorName ?? "Someone"} assigned you to`,
  mentioned: (n) => `${n.actorName ?? "Someone"} mentioned you on`,
  comment: (n) => `${n.actorName ?? "Someone"} commented on`,
  due_soon: () => "Due soon:",
  overdue: () => "Overdue:",
  check_again: () => "On hold, time to check again:",
};

export default function InboxPage() {
  const { wid = "" } = useParams();
  const nav = useNavigate();
  const { email } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["notifications", wid], queryFn: () => api.notifications(wid) });
  const refresh = () => qc.invalidateQueries({ queryKey: ["notifications", wid] });
  const readAll = useMutation({ mutationFn: () => api.markRead(wid), onSuccess: refresh });
  const [filter, setFilter] = useState<Filter>("all");
  const all = q.data?.notifications ?? [];
  const mentions = all.filter((n) => n.type === "mentioned").length;
  const shown = all.filter((n) => filter === "all" || (filter === "unread" ? !n.read : n.type === "mentioned"));
  const tabs: { id: Filter; label: string }[] = [
    { id: "all", label: "All" },
    { id: "unread", label: `Unread${q.data?.unread ? ` (${q.data.unread})` : ""}` },
    { id: "mentions", label: `Mentions${mentions ? ` (${mentions})` : ""}` },
  ];
  const open = async (n: NotificationItem) => {
    if (!n.read) await api.markRead(wid, [n.id]).then(refresh);
    nav(`/w/${wid}/l/${n.listId}?task=${n.taskId}`);
  };

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title="Inbox" icon="inbox" badge={q.data?.unread ? `${q.data.unread} unread` : undefined}>
        <button className="btn-secondary" disabled={!q.data?.unread} onClick={() => readAll.mutate()}><Icon name="done_all" />Mark all read</button>
      </PageHeader>
      <div className="max-w-4xl p-3 sm:p-6">
      {email.available && email.mode === "off" && (
        <p className="mb-4 max-w-2xl rounded-panel bg-secondary-container p-3 text-sm text-on-secondary-container">
          Want these in your email too? <Link className="font-medium underline" to={`/w/${wid}/account`}>Turn on email notifications</Link>.
        </p>
      )}
      {q.isPending && <SkeletonRows />}
      {q.isError && !q.data && <LoadError error={q.error} onRetry={() => q.refetch()} />}
      {q.data && (
        <div role="tablist" aria-label="Show" className="mb-3 inline-flex items-center gap-0.5 rounded-full bg-surface-container p-0.5">
          {tabs.map((t) => (
            <button key={t.id} role="tab" aria-selected={filter === t.id} onClick={() => setFilter(t.id)}
              className={`rounded-full px-3 py-1 text-xs font-medium tabular-nums transition-colors duration-100 pointer-coarse:min-h-10 ${filter === t.id ? "bg-surface-container-lowest font-semibold text-on-surface shadow-sm" : "text-on-surface-variant hover:text-on-surface"}`}>{t.label}</button>
          ))}
        </div>
      )}
      {q.data && shown.length === 0 && <EmptyState icon={filter === "all" ? "mark_email_read" : "inbox"} title={filter === "all" ? "You're all caught up." : filter === "unread" ? "Nothing unread." : "No one has mentioned you yet."} />}
      <div className="card overflow-hidden empty:hidden">
        {shown.map((n) => (
          <button key={n.id} onClick={() => open(n)} className={`flex w-full items-start gap-3 border-b border-outline-variant px-3 py-3 text-left text-sm transition-colors duration-100 last:border-0 hover:bg-surface-container-low sm:px-4 ${n.read ? "" : "bg-primary-container/40"}`}>
            <span className={`mt-2.5 h-2 w-2 shrink-0 rounded-full ${n.read ? "bg-transparent" : "bg-primary"}`} aria-label={n.read ? "Read" : "Unread"} />
            {n.actorName ? <Avatar name={n.actorName} size="md" /> : <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-full ${n.type === "overdue" ? "bg-error-container text-on-error-container" : "bg-warning-container text-on-warning-container"}`}><Icon name="schedule" /></span>}
            <span className="min-w-0 flex-1">
              <span className="block">
                <span className={n.type === "overdue" ? "text-error" : "text-on-surface-variant"}>{TEXT[n.type](n)} </span>
                <strong className={`text-on-surface ${n.read ? "font-medium" : "font-semibold"}`}>{n.taskTitle}</strong>
              </span>
              {n.snippet && <span className="mt-1 block truncate rounded-md bg-surface-container-low px-2 py-1 text-xs text-on-surface-variant">“{n.snippet}”</span>}
              <span className="mt-0.5 block truncate text-xs text-on-surface-variant">{n.spaceName} / {n.listName}</span>
            </span>
            <span className="shrink-0 text-xs text-on-surface-variant tabular-nums">{timeAgo(n.createdAt)}</span>
          </button>
        ))}
      </div>
      </div>
    </div>
  );
}
