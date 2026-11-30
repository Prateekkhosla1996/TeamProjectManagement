import { useState } from "react";
import { useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { useAuth } from "../auth";

export default function MembersPage() {
  const { wid = "" } = useParams();
  const { user, workspaces } = useAuth();
  const qc = useQueryClient();
  const myRole = workspaces.find((w) => w.id === wid)?.role;
  const isAdmin = myRole === "owner" || myRole === "admin";
  const members = useQuery({ queryKey: ["members", wid], queryFn: () => api.members(wid) });
  const [inviteRole, setInviteRole] = useState("member");
  const [link, setLink] = useState("");
  const [error, setError] = useState("");
  const reload = () => qc.invalidateQueries({ queryKey: ["members", wid] });

  const invite = useMutation({
    mutationFn: () => api.createInvite(wid, inviteRole),
    onSuccess: (r) => setLink(`${location.origin}/invite/${r.token}`),
    onError: (e: Error) => setError(e.message),
  });
  const setRole = useMutation({ mutationFn: (v: { id: string; role: string }) => api.setMemberRole(wid, v.id, v.role), onSuccess: reload, onError: (e: Error) => setError(e.message) });
  const remove = useMutation({ mutationFn: (id: string) => api.removeMember(wid, id), onSuccess: reload, onError: (e: Error) => setError(e.message) });

  return (
    <div className="h-full overflow-y-auto p-6">
      <h1 className="mb-4 text-xl font-semibold">Members</h1>
      {error && <p role="alert" className="mb-3 text-sm text-red-600">{error}</p>}
      <div className="max-w-2xl overflow-hidden rounded-lg bg-white ring-1 ring-slate-200">
        {members.data?.members.map((m) => (
          <div key={m.userId} className="flex items-center gap-3 border-b border-slate-100 px-4 py-3 last:border-0">
            <div className="min-w-0 flex-1"><div className="truncate font-medium">{m.name}{m.userId === user?.id && " (you)"}</div><div className="truncate text-sm text-slate-500">{m.email}</div></div>
            {isAdmin && m.role !== "owner" ? (
              <>
                <select className="input w-28" value={m.role} onChange={(e) => setRole.mutate({ id: m.userId, role: e.target.value })} aria-label={`Role for ${m.name}`}>
                  {myRole === "owner" && <option value="admin">Admin</option>}
                  <option value="member">Member</option><option value="guest">Guest</option>
                  {m.role === "admin" && myRole !== "owner" && <option value="admin">Admin</option>}
                </select>
                <button className="btn-danger" onClick={() => confirm(`Remove ${m.name}?`) && remove.mutate(m.userId)}>Remove</button>
              </>
            ) : <span className="chip bg-slate-100 capitalize text-slate-600">{m.role}</span>}
          </div>
        ))}
      </div>
      {isAdmin && (
        <div className="mt-6 max-w-2xl rounded-lg bg-white p-4 ring-1 ring-slate-200">
          <h2 className="mb-2 font-medium">Invite a teammate</h2>
          <div className="flex gap-2">
            <select className="input w-32" value={inviteRole} onChange={(e) => setInviteRole(e.target.value)} aria-label="Invite role">
              {myRole === "owner" && <option value="admin">Admin</option>}<option value="member">Member</option><option value="guest">Guest</option>
            </select>
            <button className="btn-primary" onClick={() => { setError(""); invite.mutate(); }}>Create invite link</button>
          </div>
          {link && (
            <div className="mt-3 flex gap-2">
              <input className="input" readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Invite link" />
              <button className="btn-ghost" onClick={() => navigator.clipboard.writeText(link)}>Copy</button>
            </div>
          )}
          <p className="mt-2 text-xs text-slate-500">Links expire after 7 days. Share them privately.</p>
        </div>
      )}
    </div>
  );
}
