import { Fragment, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AddMemberResult, Member } from "@team-pm/shared";
import { api } from "../api";
import Departments from "../components/Departments";
import { Avatar, Icon, PageHeader, SectionTitle, StatusSelect, TagChip } from "../components/shared";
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
  const [resetFor, setResetFor] = useState<{ userId: string; name: string; url: string | null; sentTo: string | null } | null>(null);
  const makeLink = useMutation({
    mutationFn: (m: { userId: string; name: string }) => api.createResetLink(wid, m.userId).then((r) => ({ ...m, url: r.url, sentTo: r.sentTo })),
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

  // Add someone by email: they get an invite email (or are added at once if they already have an account).
  const [addEmail, setAddEmail] = useState("");
  const [addWho, setAddWho] = useState("");
  const [addRole, setAddRole] = useState("member");
  const [added, setAdded] = useState<AddMemberResult | null>(null);
  const add = useMutation({
    mutationFn: (b: { email: string; name?: string; role: string }) => api.addMember(wid, b),
    onSuccess: (r) => { setError(""); setAdded(r); setAddEmail(""); setAddWho(""); reload(); qc.invalidateQueries({ queryKey: ["invites", wid] }); },
    onError: (e: Error) => { setAdded(null); setError(e.message); },
  });
  // The owner can rename the workspace; everyone sees the new name on their next refresh.
  const wsName = workspaces.find((w) => w.id === wid)?.name ?? "";
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [nameSaved, setNameSaved] = useState(false);
  const renameWs = useMutation({
    mutationFn: (n: string) => api.updateWorkspace(wid, { name: n }),
    onSuccess: async () => { setError(""); setNameDraft(null); setNameSaved(true); setTimeout(() => setNameSaved(false), 2500); await qc.invalidateQueries({ queryKey: ["me"] }); },
    onError: (e: Error) => setError(e.message),
  });
  // The workspace's time zone decides what "today" and "this week" mean for due dates, reminders and the dashboard.
  const wsTz = workspaces.find((w) => w.id === wid)?.timezone ?? "Asia/Kolkata";
  const [tzDraft, setTzDraft] = useState<string | null>(null);
  const [tzSaved, setTzSaved] = useState(false);
  const zones = useMemo(() => {
    const all: string[] = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
    return Array.from(new Set([wsTz, ...all, "UTC"])).sort();
  }, [wsTz]);
  const deviceTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const setTz = useMutation({
    mutationFn: (tz: string) => api.updateWorkspace(wid, { timezone: tz }),
    onSuccess: async () => { setError(""); setTzDraft(null); setTzSaved(true); setTimeout(() => setTzSaved(false), 2500); await qc.invalidateQueries(); },
    onError: (e: Error) => setError(e.message),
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
  const accounts = members.data?.members.filter((m) => !m.placeholder) ?? [];
  const names = members.data?.members.filter((m) => m.placeholder) ?? [];
  const departments = members.data?.departments ?? [];
  const move = useMutation({ mutationFn: (v: { id: string; to: string }) => api.moveToDepartment(wid, v.to || null, [v.id]), onSuccess: () => ok(), onError: (e: Error) => setError(e.message) });
  /** Someone's department: admins can change it right there, everyone else sees it as a tag. */
  const department = (m: Member) => {
    const d = departments.find((x) => x.id === m.departmentId);
    if (isAdmin && departments.length) return <StatusSelect label={`Department of ${m.name}`} value={d?.id ?? ""} onChange={(to) => move.mutate({ id: m.userId, to })} statuses={[{ id: "", name: "No department", color: "#94a3b8" }, ...departments]} />;
    return d ? <TagChip tag={d} /> : null;
  };
  const canAddNames = myRole !== undefined && myRole !== "guest";
  const [newName, setNewName] = useState("");
  const ok = () => { setError(""); reload(); };
  const addName = useMutation({ mutationFn: (n: string) => api.addPerson(wid, n), onSuccess: () => { setNewName(""); ok(); }, onError: (e: Error) => setError(e.message) });
  const rename = useMutation({ mutationFn: (v: { id: string; name: string }) => api.renamePerson(wid, v.id, v.name), onSuccess: ok, onError: (e: Error) => setError(e.message) });
  const merge = useMutation({ mutationFn: (v: { id: string; into: string }) => api.mergePerson(wid, v.id, v.into), onSuccess: ok, onError: (e: Error) => setError(e.message) });

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title="Members" icon="group" badge={members.data ? `${accounts.length} active` : undefined} />
      <div className="flex max-w-3xl flex-col gap-4 p-3 sm:p-5">
      {error && <p role="alert" className="rounded-md bg-error-container px-3 py-2 text-sm text-on-error-container">{error}</p>}
      {resetFor && !resetFor.url && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-panel bg-secondary-container p-4 text-sm text-on-secondary-container">
          <span className="min-w-0 flex-1">We emailed {resetFor.name} a link to choose a new password, at {resetFor.sentTo}. It works once and expires in 1 hour.</span>
          <button className="btn-ghost" onClick={() => setResetFor(null)}>Done</button>
        </div>
      )}
      {resetFor?.url && (
        <div role="status" className="rounded-panel bg-warning-container p-4 text-sm text-on-warning-container">
          <div className="mb-1 font-medium">Reset link for {resetFor.name}</div>
          <p className="mb-2">Send this to {resetFor.name} privately (not in a group chat). It works once and expires in 1 hour. Creating a new link replaces this one.</p>
          <div className="flex gap-2">
            <input className="input" readOnly value={resetFor.url} onFocus={(e) => e.target.select()} aria-label={`Reset link for ${resetFor.name}`} />
            <button className="btn-secondary" onClick={() => navigator.clipboard.writeText(resetFor.url!)}><Icon name="content_copy" />Copy</button>
            <button className="btn-ghost" onClick={() => setResetFor(null)}>Done</button>
          </div>
        </div>
      )}
      {myRole === "owner" && (
        <section aria-labelledby="ws-name-heading" className="card p-4">
          <SectionTitle id="ws-name-heading" icon="workspaces" title="Workspace name" hint="Shown to everyone in the workspace, at the top of the sidebar. Only the owner can change the name and time zone." />
          <form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); const n = (nameDraft ?? wsName).trim(); if (n && n !== wsName) renameWs.mutate(n); }}>
            <input className="input min-w-56 flex-1" maxLength={80} required aria-label="Workspace name" value={nameDraft ?? wsName} onChange={(e) => setNameDraft(e.target.value)} />
            <button className="btn-primary" disabled={renameWs.isPending || !(nameDraft ?? wsName).trim() || (nameDraft ?? wsName).trim() === wsName}><Icon name={nameSaved ? "check" : "edit"} />{nameSaved ? "Saved" : "Rename"}</button>
          </form>
          <div className="mt-5 border-t border-outline-variant pt-4">
            <SectionTitle id="ws-tz-heading" icon="schedule" title="Time zone" hint={`Decides when a day and a week start for everyone: due today, overdue, the dashboard's week and when deadline reminders go out (9:00). Now: ${new Date().toLocaleString([], { timeZone: wsTz, weekday: "short", hour: "numeric", minute: "2-digit" })}.`} />
            <form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); const z = tzDraft ?? wsTz; if (z !== wsTz) setTz.mutate(z); }}>
              <select className="input min-w-56 flex-1" aria-label="Workspace time zone" aria-describedby="ws-tz-heading" value={tzDraft ?? wsTz} onChange={(e) => setTzDraft(e.target.value)}>
                {zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
              </select>
              {deviceTz && deviceTz !== (tzDraft ?? wsTz) && <button type="button" className="btn-ghost" onClick={() => setTzDraft(deviceTz)}>Use mine ({deviceTz.replace(/_/g, " ")})</button>}
              <button className="btn-primary" disabled={setTz.isPending || (tzDraft ?? wsTz) === wsTz}><Icon name={tzSaved ? "check" : "schedule"} />{tzSaved ? "Saved" : "Save"}</button>
            </form>
          </div>
        </section>
      )}
      {isAdmin && (
        <section aria-labelledby="add-heading" className="card p-4">
          <SectionTitle id="add-heading" icon="person_add" title="Add a member" hint="They get an email saying they've been added, with a link to join. Someone who already has an account is added straight away." />
          <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (addEmail.trim()) add.mutate({ email: addEmail.trim(), name: addWho.trim() || undefined, role: addRole }); }}>
            <label className="min-w-56 flex-[2]"><span className="mb-1 block text-label-sm text-on-surface-variant">Email</span>
              <input className="input" type="email" required maxLength={200} placeholder="name@company.com" value={addEmail} onChange={(e) => setAddEmail(e.target.value)} /></label>
            <label className="min-w-40 flex-1"><span className="mb-1 block text-label-sm text-on-surface-variant">Name (optional)</span>
              <input className="input" maxLength={80} placeholder="Used in the email" value={addWho} onChange={(e) => setAddWho(e.target.value)} /></label>
            <label className="w-full sm:w-36"><span className="mb-1 block text-label-sm text-on-surface-variant">Role</span>
              <select className="input" value={addRole} onChange={(e) => setAddRole(e.target.value)}>
                {myRole === "owner" && <option value="admin">Admin</option>}<option value="member">Member</option><option value="guest">Guest</option>
              </select></label>
            <button className="btn-primary" disabled={!addEmail.trim() || add.isPending}><Icon name="send" />{add.isPending ? "Sending…" : "Add and send invite"}</button>
          </form>
          <p className="mt-2 text-xs text-on-surface-variant">{myRole === "owner" ? "As the owner you can add admins, members and guests." : "Admins can add members and guests. Only the owner can add admins."} Email invites work only for the address they were sent to and expire after 7 days.</p>
          {added && (
            <div role="status" className={`mt-3 rounded-md p-3 text-sm ${added.emailed ? "bg-success-container text-on-success-container" : "bg-warning-container text-on-warning-container"}`}>
              {added.status === "added"
                ? <>{added.email} already had an account and is now a {added.role} here.{added.emailed ? " We emailed them to let them know." : ""}</>
                : added.emailed ? <>Invite sent to {added.email} as {added.role === "admin" ? "an admin" : `a ${added.role}`}. They'll appear in the list once they join.</>
                : <>Invite created for {added.email}, but {added.emailError ? added.emailError.charAt(0).toLowerCase() + added.emailError.slice(1, -1) : "the email was not sent"}. Send them this link privately:</>}
              {!added.emailed && added.status === "invited" && (
                <div className="mt-2 flex gap-2">
                  <input className="input" readOnly value={added.link} onFocus={(e) => e.target.select()} aria-label={`Invite link for ${added.email}`} />
                  <button className="btn-secondary" onClick={() => navigator.clipboard.writeText(added.link)}><Icon name="content_copy" />Copy</button>
                </div>
              )}
            </div>
          )}
        </section>
      )}
      {isAdmin && members.data && <Departments wid={wid} departments={departments} people={members.data.members} />}
      <section aria-label="Workspace members" className="overflow-hidden card">
        {accounts.map((m) => (
          <Fragment key={m.userId}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-outline-variant px-3 py-3 last:border-0 sm:px-4">
            <Avatar name={m.name} size="md" />
            <div className="min-w-32 flex-1"><div className="flex flex-wrap items-center gap-x-2 gap-y-1"><span className="truncate text-sm font-medium text-on-surface">{m.name}{m.userId === user?.id && " (you)"}</span>{department(m)}</div><div className="truncate text-xs text-on-surface-variant">{m.email}</div></div>
            {isAdmin && m.role !== "owner" ? (
              <>
                <select className="input !w-auto" value={m.role} onChange={(e) => setRole.mutate({ id: m.userId, role: e.target.value })} aria-label={`Role for ${m.name}`}>
                  {myRole === "owner" && <option value="admin">Admin</option>}
                  <option value="member">Member</option><option value="guest">Guest</option>
                  {m.role === "admin" && myRole !== "owner" && <option value="admin">Admin</option>}
                </select>
                {(m.role === "member" || m.role === "guest" || myRole === "owner") && m.userId !== user?.id && (
                  <button className="btn-ghost" disabled={makeLink.isPending} aria-label={`Reset the password for ${m.name}`}
                    onClick={() => confirm(`Email ${m.name} a password reset link?\n\nOnly ${m.name} gets the link. Their password stays the same until they choose a new one. This is recorded in the activity log.`) && makeLink.mutate({ userId: m.userId, name: m.name })}><Icon name="key" />Reset password</button>
                )}
                <button className="btn-danger" onClick={() => confirm(`Remove ${m.name}?`) && remove.mutate(m.userId)}><Icon name="delete" />Remove</button>
              </>
            ) : <span className="rounded-md border border-outline-variant bg-surface px-2 py-1 text-xs font-medium capitalize text-on-surface">{m.role}</span>}
            {isAdmin && m.role === "guest" && (
              <button className="btn-ghost" aria-expanded={open === m.userId} onClick={() => setOpen(open === m.userId ? null : m.userId)}>
                Spaces ({access.data?.access[m.userId]?.length ?? 0})
              </button>
            )}
          </div>
          {isAdmin && m.role === "guest" && open === m.userId && (
            <div className="border-b border-outline-variant bg-surface-container-low px-4 py-3 text-sm">
              <p className="mb-2 text-on-surface-variant">{m.name} can only read the spaces you tick. Guests cannot edit or comment.</p>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {tree.data?.spaces.map((s) => {
                  const cur = access.data?.access[m.userId] ?? [];
                  const on = cur.includes(s.id);
                  return (
                    <label key={s.id} className="flex items-center gap-2">
                      <input type="checkbox" className="accent-primary" checked={on} onChange={() => setSpaces.mutate({ userId: m.userId, spaceIds: on ? cur.filter((x) => x !== s.id) : [...cur, s.id] })} />{s.name}
                    </label>
                  );
                })}
              </div>
            </div>
          )}
          </Fragment>
        ))}
      </section>
      {(names.length > 0 || canAddNames) && (
        <section aria-labelledby="names-heading" className="card">
          <div className="border-b border-outline-variant p-4">
            <SectionTitle id="names-heading" icon="sell" title="Names without an account" hint={<>People you can assign work to before they join (or who never will). They can't sign in and get no notifications or email. When someone joins, merge their name into their account to hand over their tasks.</>} />
            {canAddNames && (
              <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (newName.trim()) addName.mutate(newName.trim()); }}>
                <input className="input" maxLength={80} placeholder="Name, e.g. Alex (contractor)" aria-label="New name" value={newName} onChange={(e) => setNewName(e.target.value)} />
                <button className="btn-secondary" disabled={!newName.trim() || addName.isPending}><Icon name="add" />Add name</button>
              </form>
            )}
          </div>
          {names.map((m) => (
            <div key={m.userId} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-outline-variant px-3 py-3 last:border-0 sm:px-4">
              <Avatar name={m.name} size="md" />
              <div className="min-w-32 flex-1"><div className="flex flex-wrap items-center gap-x-2 gap-y-1"><span className="truncate text-sm font-medium text-on-surface">{m.name}</span>{department(m)}</div><div className="text-xs text-on-surface-variant">Name only</div></div>
              {canAddNames && <button className="btn-ghost" aria-label={`Rename ${m.name}`} onClick={() => { const n = prompt(`Rename ${m.name} to:`, m.name)?.trim(); if (n && n !== m.name) rename.mutate({ id: m.userId, name: n }); }}>Rename</button>}
              {isAdmin && (
                <select className="input !w-auto" value="" aria-label={`Merge ${m.name} into a member`} onChange={(e) => {
                  const into = accounts.find((a) => a.userId === e.target.value);
                  if (into && confirm(`Merge "${m.name}" into ${into.name}?\n\nEverything assigned to ${m.name} moves to ${into.name}, and the name is removed. This cannot be undone.`)) merge.mutate({ id: m.userId, into: into.userId });
                }}>
                  <option value="">Merge into…</option>
                  {accounts.filter((a) => a.role !== "guest").map((a) => <option key={a.userId} value={a.userId}>{a.name}</option>)}
                </select>
              )}
              {isAdmin && <button className="btn-danger" onClick={() => confirm(`Remove ${m.name}? They are taken off every task they are assigned to.`) && remove.mutate(m.userId)}>Remove</button>}
            </div>
          ))}
        </section>
      )}
      {isAdmin && (
        <section aria-labelledby="invite-heading" className="card p-4">
          <div className="mb-3"><SectionTitle id="invite-heading" icon="link" title="Share an invite link" hint="Or make a link anyone with it can use, for example to post in a team chat." /></div>
          <div className="flex flex-wrap gap-2">
            <select className="input !w-auto" value={inviteRole} onChange={(e) => setInviteRole(e.target.value)} aria-label="Invite role">
              {myRole === "owner" && <option value="admin">Admin</option>}<option value="member">Member</option><option value="guest">Guest</option>
            </select>
            <button className="btn-primary" disabled={invite.isPending} onClick={() => { setError(""); invite.mutate(); }}><Icon name="link" />Create invite link</button>
          </div>
          <label className="mt-2 flex items-center gap-2 text-sm text-on-surface pointer-coarse:min-h-11"><input type="checkbox" className="accent-primary" checked={singleUse} onChange={(e) => setSingleUse(e.target.checked)} />Single use: stops working after one person joins</label>
          {link && (
            <div className="mt-3 flex gap-2">
              <input className="input" readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Invite link" />
              <button className="btn-secondary" onClick={() => navigator.clipboard.writeText(link)}><Icon name="content_copy" />Copy</button>
            </div>
          )}
          <p className="mt-2 text-xs text-slate-500">Member and guest links expire after 7 days, admin links after 1 day. Share them privately, and revoke any you no longer need.</p>

          <h3 className="mb-2 mt-5 flex items-center gap-1.5 text-label-sm uppercase tracking-[0.08em] text-slate-500"><Icon name="mark_email_read" size={14} />Pending invites{invites.data ? ` (${invites.data.invites.length})` : ""}</h3>
          {invites.isLoading && <p className="text-sm text-slate-500">Loading…</p>}
          {invites.data?.invites.length === 0 && <p className="rounded-md bg-surface-container-low p-3 text-sm text-on-surface-variant">No pending invites. Invites that expired, were used up or were revoked are not shown.</p>}
          <ul className="divide-y divide-outline-variant overflow-hidden rounded-md border border-outline-variant empty:hidden">
            {invites.data?.invites.map((i) => {
              const canRevoke = myRole === "owner" || i.role !== "admin" || i.mine;
              return (
                <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                  <span className="icon-tile h-8 w-8 rounded-full"><Icon name={i.email ? "mail" : "link"} size={16} /></span><span className="chip bg-secondary-container capitalize text-on-secondary-container">{i.role}</span>
                  <span className="min-w-0 flex-1 text-slate-600">
                    {i.email ? <span className="font-medium text-on-surface">{i.name ? `${i.name} · ` : ""}{i.email}</span> : i.maxUses === 1 ? "Single use" : i.uses > 0 ? `Used ${i.uses} time${i.uses === 1 ? "" : "s"}` : "Not used yet"}
                    <span className="text-slate-400"> · by {i.mine ? "you" : i.createdByName} · {expiresIn(i.expiresAt)}</span>
                  </span>
                  {i.email && canRevoke && <button className="btn-ghost" disabled={add.isPending} aria-label={`Send the invite to ${i.email} again`}
                    onClick={() => add.mutate({ email: i.email!, name: i.name ?? undefined, role: i.role })}><Icon name="send" />Resend</button>}
                  {i.token && <button className="btn-ghost" onClick={() => copyInvite(i.id, i.token!)} aria-label={`Copy the ${i.role} invite link`}><Icon name={copied === i.id ? "check" : "content_copy"} />{copied === i.id ? "Copied" : "Copy link"}</button>}
                  {canRevoke
                    ? <button className="btn-danger" disabled={revoke.isPending} aria-label={`Revoke the ${i.role} invite link`}
                        onClick={() => confirm(`Revoke this ${i.role} invite link?\n\nAnyone who has it will no longer be able to join with it. People who already joined stay.`) && revoke.mutate(i.id)}><Icon name="link_off" />Revoke</button>
                    : <span className="text-xs text-slate-400" title="Only the owner can revoke an admin link made by someone else">Owner only</span>}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {isAdmin && (
        <section aria-labelledby="export-heading" className="card p-4">
          <div className="mb-3"><SectionTitle id="export-heading" icon="download" title="Export your data" /></div>
          <div className="space-y-4 text-sm">
            <div>
              <p className="mb-2 text-on-surface-variant">
                <strong className="font-medium text-on-surface">All tasks (CSV).</strong> One spreadsheet of every task: space, list, status, assignees, tags, dates and time tracked. Opens in Excel or Google Sheets. Archived spaces and lists are left out. Created and Completed times are in the workspace time zone. To export one list, use the Export button on that list.
              </p>
              <button className="btn-secondary" disabled={!!exporting} onClick={() => runExport("csv")}><Icon name="download" />
                {exporting === "csv" ? "Preparing…" : "Export all tasks (CSV)"}
              </button>
            </div>
            <div>
              <p className="mb-2 text-on-surface-variant">
                <strong className="font-medium text-on-surface">Full backup (JSON).</strong> Everything in the workspace in one file, archived items included: members and roles, spaces, lists, statuses, tasks and subtasks, assignees, tags, checklists, custom fields, dependencies, comments, time entries, docs, shared views, automations, templates and the activity history. Keep it somewhere safe: it holds your team's names and email addresses.
              </p>
              <button className="btn-secondary" disabled={!!exporting} onClick={() => runExport("backup")}><Icon name="download" />
                {exporting === "backup" ? "Preparing…" : "Download full backup"}
              </button>
              <p className="mt-1 text-xs text-slate-500">Not included: passwords, invite links, personal notifications, other people's private views, and the attached files themselves (they are listed by name, type and size). Up to 3 backups an hour.</p>
            </div>
          </div>
          {exportError && <p role="alert" className="mt-3 text-sm text-error">{exportError}</p>}
          <p className="mt-3 text-xs text-slate-500">Every export and backup is logged with who ran it and when.</p>
        </section>
      )}
      </div>
    </div>
  );
}
