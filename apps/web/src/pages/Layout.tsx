import { useState } from "react";
import { NavLink, Outlet, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { useAuth } from "../auth";
import { Splash } from "../App";

export default function Layout() {
  const { wid = "" } = useParams();
  const { user, workspaces, signOut } = useAuth();
  const qc = useQueryClient();
  const nav = useNavigate();
  const ws = workspaces.find((w) => w.id === wid);
  const tree = useQuery({ queryKey: ["tree", wid], queryFn: () => api.tree(wid), enabled: !!ws });
  const canEdit = ws && ws.role !== "guest";
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const refresh = () => qc.invalidateQueries({ queryKey: ["tree", wid] });
  const addSpace = useMutation({ mutationFn: (name: string) => api.createSpace(wid, name), onSuccess: refresh });
  const addList = useMutation({
    mutationFn: ({ spaceId, name }: { spaceId: string; name: string }) => api.createList(spaceId, name),
    onSuccess: (r) => { refresh(); nav(`/w/${wid}/l/${r.id}`); },
  });

  if (!ws) return workspaces.length ? <Splash /> : <Splash />;

  const ask = (label: string) => window.prompt(label)?.trim();
  const link = ({ isActive }: { isActive: boolean }) =>
    `flex items-center gap-2 rounded-md px-2 py-1.5 text-sm ${isActive ? "bg-indigo-100 text-indigo-800 font-medium" : "text-slate-700 hover:bg-slate-200/70"}`;

  return (
    <div className="flex h-screen">
      <aside className="flex w-64 shrink-0 flex-col border-r border-slate-200 bg-slate-100">
        <div className="border-b border-slate-200 px-3 py-3">
          {workspaces.length > 1 ? (
            <select className="input" value={wid} onChange={(e) => nav(`/w/${e.target.value}`)} aria-label="Workspace">
              {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
          ) : <div className="truncate font-semibold">{ws.name}</div>}
        </div>
        <nav className="flex-1 space-y-1 overflow-y-auto p-2" aria-label="Sidebar">
          <NavLink to={`/w/${wid}/my`} className={link}>My Tasks</NavLink>
          <NavLink to={`/w/${wid}/members`} className={link}>Members</NavLink>
          <div className="flex items-center justify-between px-2 pt-4 text-xs font-semibold uppercase tracking-wide text-slate-500">
            Spaces
            {canEdit && <button className="rounded px-1 text-base leading-none hover:bg-slate-200" title="New space"
              onClick={() => { const n = ask("Space name"); if (n) addSpace.mutate(n); }}>+</button>}
          </div>
          {tree.data?.spaces.map((s) => (
            <div key={s.id}>
              <div className="group flex items-center justify-between rounded-md px-2 py-1 text-sm font-medium text-slate-800">
                <button className="flex min-w-0 items-center gap-2" onClick={() => setCollapsed({ ...collapsed, [s.id]: !collapsed[s.id] })}
                  aria-expanded={!collapsed[s.id]}>
                  <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: s.color }} />
                  <span className="truncate">{s.name}</span>
                </button>
                {canEdit && <button className="invisible rounded px-1 hover:bg-slate-200 group-hover:visible" title="New list"
                  onClick={() => { const n = ask("List name"); if (n) addList.mutate({ spaceId: s.id, name: n }); }}>+</button>}
              </div>
              {!collapsed[s.id] && s.lists.map((l) => (
                <NavLink key={l.id} to={`/w/${wid}/l/${l.id}`} className={(a) => link(a) + " ml-4"}>
                  <span className="truncate">{l.name}</span>
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="flex items-center justify-between border-t border-slate-200 px-3 py-2 text-sm">
          <div className="min-w-0"><div className="truncate font-medium">{user?.name}</div><div className="text-xs capitalize text-slate-500">{ws.role}</div></div>
          <button className="btn-ghost" onClick={signOut}>Sign out</button>
        </div>
      </aside>
      <main className="min-w-0 flex-1 overflow-hidden"><Outlet context={{ role: ws.role }} /></main>
    </div>
  );
}
