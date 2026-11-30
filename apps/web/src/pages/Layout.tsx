import { useEffect, useState } from "react";
import SearchModal from "../components/SearchModal";
import TemplatePicker from "../components/TemplatePicker";
import { Elapsed } from "../components/TaskExtras";
import { useLiveUpdates } from "../live";
import { NavLink, Outlet, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { useAuth } from "../auth";
import { Splash } from "../App";

export default function Layout() {
  const { wid = "" } = useParams();
  const { user, workspaces } = useAuth();
  const qc = useQueryClient();
  const nav = useNavigate();
  const ws = workspaces.find((w) => w.id === wid);
  const tree = useQuery({ queryKey: ["tree", wid], queryFn: () => api.tree(wid), enabled: !!ws });
  const canEdit = ws && ws.role !== "guest";
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [searching, setSearching] = useState(false);
  const [templateFor, setTemplateFor] = useState<{ id: string; name: string } | null>(null);
  const live = useLiveUpdates(wid, !!ws);
  const notes = useQuery({ queryKey: ["notifications", wid], queryFn: () => api.notifications(wid), enabled: !!ws, refetchInterval: live === "live" ? false : 30_000 });
  const unread = notes.data?.unread ?? 0;
  const timer = useQuery({ queryKey: ["timer", wid], queryFn: () => api.runningTimer(wid), enabled: !!ws, refetchInterval: 60_000 });
  const running = timer.data?.running;
  const stopTimer = useMutation({ mutationFn: (id: string) => api.stopTimer(id), onSuccess: () => { qc.invalidateQueries({ queryKey: ["timer", wid] }); qc.invalidateQueries({ queryKey: ["time"] }); qc.invalidateQueries({ queryKey: ["task"] }); } });

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setSearching(true); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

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
          <div className="mt-1 flex items-center gap-1.5 text-xs text-slate-500" role="status" aria-live="polite"
            title={live === "live" ? "Changes from your team appear instantly" : live === "connecting" ? "Connecting for live updates" : "Live updates are paused; the app checks for changes every 30 seconds"}>
            <span className={`h-2 w-2 rounded-full ${live === "live" ? "bg-green-500" : live === "connecting" ? "bg-amber-400" : "bg-slate-400"}`} aria-hidden="true" />
            {live === "live" ? "Live" : live === "connecting" ? "Connecting…" : "Reconnecting…"}
          </div>
        </div>
        <nav className="flex-1 space-y-1 overflow-y-auto p-2" aria-label="Sidebar">
          <button className="flex w-full items-center justify-between rounded-md bg-white px-2 py-1.5 text-sm text-slate-500 ring-1 ring-slate-200 hover:ring-slate-300"
            onClick={() => setSearching(true)}>Search <kbd className="rounded bg-slate-100 px-1.5 text-xs">Ctrl K</kbd></button>
          <NavLink to={`/w/${wid}/inbox`} className={link}>
            Inbox
            {!!unread && <span className="ml-auto rounded-full bg-indigo-600 px-1.5 text-xs font-semibold text-white" aria-label={`${unread} unread`}>{unread}</span>}
          </NavLink>
          <NavLink to={`/w/${wid}/my`} className={link}>My Tasks</NavLink>
          {ws.role !== "guest" && <NavLink to={`/w/${wid}/dashboard`} className={link}>Dashboard</NavLink>}
          <NavLink to={`/w/${wid}/docs`} className={link}>Docs</NavLink>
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
                {canEdit && <button className="invisible rounded px-1 text-xs hover:bg-slate-200 group-hover:visible" title="New list from template" aria-label={`New list from template in ${s.name}`}
                  onClick={() => setTemplateFor({ id: s.id, name: s.name })}>⎘</button>}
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
        {running && (
          <div className="border-t border-slate-200 bg-indigo-50 px-3 py-2 text-xs" role="status" aria-label="Running timer">
            <div className="truncate text-indigo-900">⏱ <button className="hover:underline" onClick={() => nav(`/w/${wid}/l/${running.listId}?task=${running.taskId}`)}>{running.taskTitle}</button></div>
            <div className="mt-1 flex items-center justify-between"><Elapsed since={running.startedAt} /><button className="rounded px-2 py-0.5 text-red-700 hover:bg-red-100" onClick={() => stopTimer.mutate(running.id)}>Stop</button></div>
          </div>
        )}
        <div className="flex items-center justify-between border-t border-slate-200 px-3 py-2 text-sm">
          <div className="min-w-0"><div className="truncate font-medium">{user?.name}</div><div className="text-xs capitalize text-slate-500">{ws.role}</div></div>
          <NavLink to={`/w/${wid}/account`} className="btn-ghost" aria-label="Account settings">Account</NavLink>
        </div>
      </aside>
      <main className="min-w-0 flex-1 overflow-hidden"><Outlet context={{ role: ws.role }} /></main>
      {templateFor && <TemplatePicker wid={wid} spaceId={templateFor.id} spaceName={templateFor.name} isAdmin={ws.role === "owner" || ws.role === "admin"}
        onClose={() => setTemplateFor(null)} onCreated={(id) => { setTemplateFor(null); nav(`/w/${wid}/l/${id}`); }} />}
      {searching && <SearchModal wid={wid} onClose={() => setSearching(false)} />}
    </div>
  );
}
