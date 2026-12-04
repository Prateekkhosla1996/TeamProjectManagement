import { Fragment, useState } from "react";
import { useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { useAuth } from "../auth";
import { downloadBlob } from "../exportCsv";

/** "expires in 6 days" / "expires in 5 hours" / "expires soon". */
function expiresIn(iso: string) {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 60_000) return "expires now";
  const h = Math.floor(ms / 3_600_000);
  if (h >= 48) return `expires in ${Math.round(h / 24)} days`;
  if (h >= 1) return `expires in ${h} hour${h === 1 ? "" : "s"}`;
  return `expires in ${Math.max(1, Math.floor(ms / 60_000))} minutes`;
}

export default function MembersPage() {
  const { wid = "" } = useParams();
  const { user, workspaces } = useAuth();
  const qc = useQueryClient();
  const myRole = workspaces.find((w) => w.id === wid)?.role;
  const isAdmin = myRole === "owner" || myRole === "admin";
  const members = useQuery({ queryKey: ["members", wid], queryFn: () => api.members(wid) });
  const [inviteRole, setInviteRole] = useState("member");
  const [singleUse, setSingleUse] = useState(false);
  const [link, setLink] = useState("");
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState<"csv" | "backup" | null>(null);
  const [exportError, setExportError] = useState("");
  const runExport = async (kind: "csv" | "backup") => {
    setExportError(""); setExporting(kind);
    try { const f = await api.exportWorkspace(wid, kind); downloadBlob(f.blob, f.filename); }
    catch (e) { setExportError((e as Error).message); }
    finally { setExporting(null); }
  };
  const [resetFor, setResetFor] = useState<{ userId: string; name: string; url: string } | null>(null);
  const makeLink = useMutation({
    mutationFn: (m: { userId: string; name: string }) => api.createResetLink(wid, m.userId).then((r) => ({ ...m, url: r.url })),
    onSuccess: (r) => { setError(""); setResetFor(r); },
    onError: (e: Error) => setError(e.message),
  });
  const reload = () => qc.invalidateQueries({ queryKey: ["members", wid] });
  const tree = useQuery({ queryKey: ["tree", wid], queryFn: () => api.tree(wid), enabled: isAdmin });
  const access = useQuery({ queryKey: ["guest-access", wid], queryFn: () => api.guestAccess(wid), enabled: isAdmin });
  const [open, setOpen] = useState<string | null>(null);
  const setSpaces = useMutation({
    mutationFn: (v: { userId: string; spaceIds: string[] }) => api.setGuestSpaces(wid, v.userId, v.spaceIds),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["guest-access", wid] }), onError: (e: Error) => setError(e.message),
  });

  const invites = useQuery({ queryKey: ["invites", wid], queryFn: () => api.invites(wid), enabled: isAdmin });
  const invite = useMutation({
    mutationFn: () => api.createInvite(wid, inviteRole, singleUse),
    onSuccess: (r) => { setLink(`${location.origin}/invite/${r.token}`); qc.invalidateQueries({ queryKey: ["invites", wid] }); },
    onError: (e: Error) => setError(e.message),
  });
  const revoke = useMutation({
    mutationFn: (id: number) => api.revokeInvite(wid, id),
    onSuccess: () => { setError(""); setLink(""); qc.invalidateQueries({ queryKey: ["invites", wid] }); },
    onError: (e: Error) => setError(e.message),
  });
  const [copied, setCopied] = useState<number | null>(null);
  const copyInvite = (id: number, token: string) => {
    navigator.clipboard.writeText(`${location.origin}/invite/${token}`).then(() => { setCopied(id); setTimeout(() => setCopied((c) => (c === id ? null : c)), 2000); }, () => setError("Could not copy. Select the link and copy it by hand."));
  };
  const setRole = useMutation({ mutationFn: (v: { id: string; role: string }) => api.setMemberRole(wid, v.id, v.role), onSuccess: reload, onError: (e: Error) => setError(e.message) });
  const remove = useMutation({ mutationFn: (id: string) => api.removeMember(wid, id), onSuccess: reload, onError: (e: Error) => setError(e.message) });

  return (
    <div className="h-full overflow-y-auto p-3 sm:p-6">
      <h1 className="mb-4 text-xl font-semibold">Members</h1>
      {error && <p role="alert" className="mb-3 text-sm text-red-600">{error}</p>}
      {resetFor && (
        <div role="status" className="mb-4 max-w-2xl rounded-lg bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-200">
          <div className="mb-1 font-medium">Reset link for {resetFor.name}</div>
          <p className="mb-2">Send this to {resetFor.name} privately (not in a group chat). It works once and expires in 1 hour. Creating a new link replaces this one.</p>
          <div className="flex gap-2">
            <input className="input" readOnly value={resetFor.url} onFocus={(e) => e.target.select()} aria-label={`Reset link for ${resetFor.name}`} />
            <button className="btn-ghost bg-white" onClick={() => navigator.clipboard.writeText(resetFor.url)}>Copy</button>
            <button className="btn-ghost" onClick={() => setResetFor(null)}>Done</button>
          </div>
        </div>
      )}
      <div className="max-w-2xl overflow-hidden rounded-lg bg-white ring-1 ring-slate-200">
        {members.data?.members.map((m) => (
          <Fragment key={m.userId}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-slate-100 px-3 py-3 last:border-0 sm:px-4">
            <div className="min-w-0 flex-1"><div className="truncate font-medium">{m.name}{m.userId === user?.id && " (you)"}</div><div className="truncate text-sm text-slate-500">{m.email}</div></div>
            {isAdmin && m.role !== "owner" ? (
              <>
                <select className="input w-28" value={m.role} onChange={(e) => setRole.mutate({ id: m.userId, role: e.target.value })} aria-label={`Role for ${m.name}`}>
                  {myRole === "owner" && <option value="admin">Admin</option>}
                  <option value="member">Member</option><option value="guest">Guest</option>
                  {m.role === "admin" && myRole !== "owner" && <option value="admin">Admin</option>}
                </select>
                {(m.role === "member" || m.role === "guest" || myRole === "owner") && m.userId !== user?.id && (
                  <button className="btn-ghost" disabled={makeLink.isPending} aria-label={`Create a password reset link for ${m.name}`}
                    onClick={() => confirm(`Create a one-time password reset link for ${m.name}?\n\nWhoever opens the link can set a new password for this account, so send it only to ${m.name}, privately. It works once and expires in 1 hour. This is recorded in the activity log.`) && makeLink.mutate({ userId: m.userId, name: m.name })}>Reset password</button>
                )}
                <button className="btn-danger" onClick={() => confirm(`Remove ${m.name}?`) && remove.mutate(m.userId)}>Remove</button>
              </>
            ) : <span className="chip bg-slate-100 capitalize text-slate-600">{m.role}</span>}
            {isAdmin && m.role === "guest" && (
              <button className="btn-ghost" aria-expanded={open === m.userId} onClick={() => setOpen(open === m.userId ? null : m.userId)}>
                Spaces ({access.data?.access[m.userId]?.length ?? 0})
              </button>
            )}
          </div>
          {isAdmin && m.role === "guest" && open === m.userId && (
            <div className="border-b border-slate-100 bg-slate-50 px-4 py-3 text-sm">
              <p className="mb-2 text-slate-600">{m.name} can only read the spaces you tick. Guests cannot edit or comment.</p>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {tree.data?.spaces.map((s) => {
                  const cur = access.data?.access[m.userId] ?? [];
                  const on = cur.includes(s.id);
                  return (
                    <label key={s.id} className="flex items-center gap-2">
                      <input type="checkbox" checked={on} onChange={() => setSpaces.mutate({ userId: m.userId, spaceIds: on ? cur.filter((x) => x !== s.id) : [...cur, s.id] })} />{s.name}
                    </label>
                  );
                })}
              </div>
            </div>
          )}
          </Fragment>
        ))}
      </div>
      {isAdmin && (
        <div className="mt-6 max-w-2xl rounded-lg bg-white p-4 ring-1 ring-slate-200">
          <h2 className="mb-2 font-medium">Invite a teammate</h2>
          <div className="flex gap-2">
            <select className="input w-32" value={inviteRole} onChange={(e) => setInviteRole(e.target.value)} aria-label="Invite role">
              {myRole === "owner" && <option value="admin">Admin</option>}<option value="member">Member</option><option value="guest">Guest</option>
            </select>
            <button className="btn-primary" disabled={invite.isPending} onClick={() => { setError(""); invite.mutate(); }}>Create invite link</button>
          </div>
          <label className="mt-2 flex items-center gap-2 text-sm text-slate-700 pointer-coarse:min-h-11"><input type="checkbox" checked={singleUse} onChange={(e) => setSingleUse(e.target.checked)} />Single use: stops working after one person joins</label>
          {link && (
            <div className="mt-3 flex gap-2">
              <input className="input" readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Invite link" />
              <button className="btn-ghost" onClick={() => navigator.clipboard.writeText(link)}>Copy</button>
            </div>
          )}
          <p className="mt-2 text-xs text-slate-500">Member and guest links expire after 7 days, admin links after 1 day. Share them privately, and revoke any you no longer need.</p>

          <h3 className="mb-2 mt-5 text-sm font-medium">Open invite links{invites.data ? ` (${invites.data.invites.length})` : ""}</h3>
          {invites.isLoading && <p className="text-sm text-slate-500">Loading…</p>}
          {invites.data?.invites.length === 0 && <p className="rounded-md bg-slate-50 p-3 text-sm text-slate-500">No open invite links. Links that expired, were used up or were revoked are not shown.</p>}
          <ul className="space-y-2">
            {invites.data?.invites.map((i) => {
              const canRevoke = myRole === "owner" || i.role !== "admin" || i.mine;
              return (
                <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md p-2 text-sm ring-1 ring-slate-200">
                  <span className="chip bg-indigo-50 capitalize text-indigo-700">{i.role}</span>
                  <span className="min-w-0 flex-1 text-slate-600">
                    {i.maxUses === 1 ? "Single use" : i.uses > 0 ? `Used ${i.uses} time${i.uses === 1 ? "" : "s"}` : "Not used yet"}
                    <span className="text-slate-400"> · by {i.mine ? "you" : i.createdByName} · {expiresIn(i.expiresAt)}</span>
                  </span>
                  {i.token && <button className="btn-ghost" onClick={() => copyInvite(i.id, i.token!)} aria-label={`Copy the ${i.role} invite link`}>{copied === i.id ? "Copied" : "Copy link"}</button>}
                  {canRevoke
                    ? <button className="btn-danger" disabled={revoke.isPending} aria-label={`Revoke the ${i.role} invite link`}
                        onClick={() => confirm(`Revoke this ${i.role} invite link?\n\nAnyone who has it will no longer be able to join with it. People who already joined stay.`) && revoke.mutate(i.id)}>Revoke</button>
                    : <span className="text-xs text-slate-400" title="Only the owner can revoke an admin link made by someone else">Owner only</span>}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {isAdmin && (
        <div className="mt-6 max-w-xl rounded-lg bg-white p-4 ring-1 ring-slate-200">
          <h2 className="mb-3 font-medium">Export your data</h2>
          <div className="space-y-4 text-sm">
            <div>
              <p className="mb-2 text-slate-600">
                <strong className="text-slate-800">All tasks (CSV).</strong> One spreadsheet of every task: space, list, status, assignees, tags, dates and time tracked. Opens in Excel or Google Sheets. Archived spaces and lists are left out. To export one list, use the Export button on that list.
              </p>
              <button className="btn-ghost pointer-coarse:min-h-11" disabled={!!exporting} onClick={() => runExport("csv")}>
                {exporting === "csv" ? "Preparing…" : "Export all tasks (CSV)"}
              </button>
            </div>
            <div>
              <p className="mb-2 text-slate-600">
                <strong className="text-slate-800">Full backup (JSON).</strong> Everything in the workspace in one file, archived items included: members and roles, spaces, lists, statuses, tasks and subtasks, assignees, tags, checklists, custom fields, dependencies, comments, time entries, docs, shared views, automations, templates and the activity history. Keep it somewhere safe: it holds your team's names and email addresses.
              </p>
              <button className="btn-ghost pointer-coarse:min-h-11" disabled={!!exporting} onClick={() => runExport("backup")}>
                {exporting === "backup" ? "Preparing…" : "Download full backup"}
              </button>
              <p className="mt-1 text-xs text-slate-500">Not included: passwords, invite links, personal notifications, other people's private views, and the attached files themselves (they are listed by name, type and size). Up to 3 backups an hour.</p>
            </div>
          </div>
          {exportError && <p role="alert" className="mt-3 text-sm text-red-600">{exportError}</p>}
          <p className="mt-3 text-xs text-slate-500">Every export and backup is logged with who ran it and when.</p>
        </div>
      )}
    </div>
  );
}
