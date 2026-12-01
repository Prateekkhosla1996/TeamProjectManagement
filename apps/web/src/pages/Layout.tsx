import { useEffect, useRef, useState } from "react";
import SearchModal from "../components/SearchModal";
import { ChecklistDialog, useChecklist, WelcomeTour } from "../components/Onboarding";
import TemplatePicker from "../components/TemplatePicker";
import { Elapsed } from "../components/TaskExtras";
import { useLiveUpdates } from "../live";
import { useIsPhone } from "../hooks";
import ItemMenu from "../components/ItemMenu";
import { NavLink, Outlet, useLocation, useNavigate, useParams } from "react-router-dom";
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
  // On a phone the sidebar is a slide-out menu instead of a permanent column.
  const phone = useIsPhone();
  const [drawer, setDrawer] = useState(false);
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

  // First-time onboarding: the welcome tour (once per person) and the getting-started checklist.
  const { onboarding, email } = useAuth();
  const [tour, setTour] = useState(false);
  const [checklist, setChecklist] = useState(false);
  const tourAuto = useRef(false);
  const isMemberUp = !!ws && ws.role !== "guest";
  useEffect(() => {
    if (ws && !onboarding.tourSeen && !tourAuto.current) { tourAuto.current = true; setTour(true); }
  }, [ws, onboarding.tourSeen]);
  useEffect(() => {
    const h = () => setTour(true);
    window.addEventListener("teampm:tour", h);
    return () => window.removeEventListener("teampm:tour", h);
  }, []);
  const saveOnboarding = useMutation({
    mutationFn: (b: { tourSeen?: boolean; checklistHidden?: boolean }) => api.setOnboarding(b),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["me"] }),
  });
  const firstList = tree.data?.spaces.flatMap((s) => s.lists)[0];
  const showChecklist = isMemberUp && !onboarding.checklistHidden;
  const cl = useChecklist(wid, showChecklist, email.available, {
    toList: () => nav(firstList ? `/w/${wid}/l/${firstList.id}` : `/w/${wid}/my`),
    toMyTasks: () => nav(`/w/${wid}/my`),
    toAccount: () => nav(`/w/${wid}/account`),
  });

  const pathname = useLocation().pathname;
  useEffect(() => setDrawer(false), [pathname]); // choosing anything closes the menu
  useEffect(() => {
    if (!drawer) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setDrawer(false); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [drawer]);

  const refresh = () => qc.invalidateQueries({ queryKey: ["tree", wid] });
  const isAdmin = ws?.role === "owner" || ws?.role === "admin";
  const [renaming, setRenaming] = useState<{ id: string; draft: string } | null>(null);
  const [sideError, setSideError] = useState("");
  const location = useLocation();
  // Resolves once the sidebar has actually refetched, so anything that navigates next never sees the old tree.
  const afterChange = () => {
    setSideError("");
    qc.invalidateQueries({ queryKey: ["list"] });
    qc.invalidateQueries({ queryKey: ["archived", wid] });
    return qc.invalidateQueries({ queryKey: ["tree", wid] });
  };
  const rename = useMutation({
    mutationFn: (v: { kind: "space" | "list"; id: string; name: string }) => (v.kind === "space" ? api.patchSpace(v.id, { name: v.name }) : api.patchList(v.id, { name: v.name })),
    onSuccess: afterChange, onError: (e: Error) => setSideError(e.message),
  });
  const archive = useMutation({
    mutationFn: (v: { kind: "space" | "list"; id: string; leaving: boolean }) => (v.kind === "space" ? api.patchSpace(v.id, { archived: true }) : api.patchList(v.id, { archived: true })),
    onSuccess: async (_r, v) => { await afterChange(); if (v.leaving) nav("/"); },
    onError: (e: Error) => setSideError(e.message),
  });
  const commitRename = (kind: "space" | "list", id: string, original: string) => {
    const name = renaming?.id === id ? renaming.draft.trim() : "";
    setRenaming(null);
    if (name && name !== original) rename.mutate({ kind, id, name });
  };
  const renameInput = (kind: "space" | "list", id: string, original: string) => (
    <input autoFocus className="input !py-0.5" aria-label={`New name for ${original}`} value={renaming?.draft ?? original} maxLength={100}
      onChange={(e) => setRenaming({ id, draft: e.target.value })} onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => { if (e.key === "Enter") commitRename(kind, id, original); if (e.key === "Escape") setRenaming(null); }}
      onBlur={() => commitRename(kind, id, original)} />
  );
  const archiveList = (l: { id: string; name: string }) => {
    if (confirm(`Archive the list "${l.name}"?\n\nIts tasks are hidden from everyone but nothing is deleted. An admin can restore it from Archived.`)) {
      archive.mutate({ kind: "list", id: l.id, leaving: location.pathname.includes(`/l/${l.id}`) });
    }
  };
  const archiveSpace = (s: { id: string; name: string; lists: { id: string }[] }) => {
    if (confirm(`Archive the space "${s.name}" and its ${s.lists.length} list(s)?\n\nTheir tasks are hidden from everyone but nothing is deleted. An admin can restore the space from Archived.`)) {
      archive.mutate({ kind: "space", id: s.id, leaving: s.lists.some((l) => location.pathname.includes(`/l/${l.id}`)) });
    }
  };
  const addSpace = useMutation({ mutationFn: (name: string) => api.createSpace(wid, name), onSuccess: refresh });
  const addList = useMutation({
    mutationFn: ({ spaceId, name }: { spaceId: string; name: string }) => api.createList(spaceId, name),
    onSuccess: (r) => { refresh(); nav(`/w/${wid}/l/${r.id}`); },
  });

  if (!ws) return workspaces.length ? <Splash /> : <Splash />;

  const ask = (label: string) => window.prompt(label)?.trim();
  const link = ({ isActive }: { isActive: boolean }) =>
    `flex items-center gap-2 rounded-md px-2 py-1.5 text-sm pointer-coarse:py-2.5 ${isActive ? "bg-indigo-100 text-indigo-800 font-medium" : "text-slate-700 hover:bg-slate-200/70"}`;

  return (
    <div className="flex h-dvh flex-col md:flex-row">
      <header className="flex items-center gap-1 border-b border-slate-200 bg-slate-100 px-2 py-1.5 md:hidden">
        <button className="btn-ghost !px-3" aria-label="Open menu" aria-expanded={drawer} onClick={() => setDrawer(true)}>{"\u2630"}</button>
        <div className="min-w-0 flex-1 truncate font-semibold">{ws.name}</div>
        <button className="btn-ghost !px-3" aria-label="Search" onClick={() => setSearching(true)}>Search</button>
        <NavLink to={`/w/${wid}/inbox`} className="btn-ghost relative !px-3" aria-label={unread ? `Inbox, ${unread} unread` : "Inbox"}>
          Inbox{!!unread && <span className="ml-1 rounded-full bg-indigo-600 px-1.5 text-xs font-semibold text-white">{unread}</span>}
        </NavLink>
      </header>
      {drawer && <div className="fixed inset-0 z-40 bg-black/40 md:hidden" onClick={() => setDrawer(false)} aria-hidden="true" />}
      <aside aria-label="Menu" inert={phone && !drawer ? true : undefined}
        className={`fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col border-r border-slate-200 bg-slate-100 transition-transform duration-200 md:static md:z-auto md:w-64 md:max-w-none md:shrink-0 md:translate-x-0 ${drawer ? "translate-x-0" : "-translate-x-full"}`}>
        <div className="flex justify-end px-2 pt-2 md:hidden"><button className="btn-ghost" aria-label="Close menu" onClick={() => setDrawer(false)}>{"\u2715"}</button></div>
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
            onClick={() => setSearching(true)}>Search <kbd className="hidden rounded bg-slate-100 px-1.5 text-xs md:inline">Ctrl K</kbd></button>
          <NavLink to={`/w/${wid}/inbox`} className={link}>
            Inbox
            {!!unread && <span className="ml-auto rounded-full bg-indigo-600 px-1.5 text-xs font-semibold text-white" aria-label={`${unread} unread`}>{unread}</span>}
          </NavLink>
          <NavLink to={`/w/${wid}/my`} className={link}>My Tasks</NavLink>
          {ws.role !== "guest" && <NavLink to={`/w/${wid}/dashboard`} className={link}>Dashboard</NavLink>}
          <NavLink to={`/w/${wid}/docs`} className={link}>Docs</NavLink>
          <NavLink to={`/w/${wid}/members`} className={link}>Members</NavLink>
          {isAdmin && <NavLink to={`/w/${wid}/archived`} className={link}>Archived</NavLink>}
          <div className="flex items-center justify-between px-2 pt-4 text-xs font-semibold uppercase tracking-wide text-slate-500">
            Spaces
            {canEdit && <button className="rounded px-1 text-base leading-none hover:bg-slate-200 pointer-coarse:px-3 pointer-coarse:py-1" title="New space"
              onClick={() => { const n = ask("Space name"); if (n) addSpace.mutate(n); }}>+</button>}
          </div>
          {sideError && <p role="alert" className="rounded-md bg-red-50 px-2 py-1 text-xs text-red-700">{sideError}</p>}
          {tree.data?.spaces.map((s) => (
            <div key={s.id}>
              <div className="group flex items-center justify-between rounded-md px-2 py-1 text-sm font-medium text-slate-800">
                {renaming?.id === s.id ? (
                  <div className="min-w-0 flex-1">{renameInput("space", s.id, s.name)}</div>
                ) : (
                <button className="flex min-w-0 items-center gap-2" onClick={() => setCollapsed({ ...collapsed, [s.id]: !collapsed[s.id] })}
                  aria-expanded={!collapsed[s.id]}>
                  <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: s.color }} />
                  <span className="truncate">{s.name}</span>
                </button>
                )}
                {canEdit && renaming?.id !== s.id && <ItemMenu label={s.name} onRename={() => setRenaming({ id: s.id, draft: s.name })} onArchive={isAdmin ? () => archiveSpace(s) : undefined} />}
                {canEdit && <button className="invisible rounded px-1 text-xs hover:bg-slate-200 group-hover:visible pointer-coarse:visible pointer-coarse:px-2 pointer-coarse:py-1.5" title="New list from template" aria-label={`New list from template in ${s.name}`}
                  onClick={() => setTemplateFor({ id: s.id, name: s.name })}>⎘</button>}
                {canEdit && <button className="invisible rounded px-1 hover:bg-slate-200 group-hover:visible pointer-coarse:visible pointer-coarse:px-2 pointer-coarse:py-1.5" title="New list"
                  onClick={() => { const n = ask("List name"); if (n) addList.mutate({ spaceId: s.id, name: n }); }}>+</button>}
              </div>
              {!collapsed[s.id] && s.lists.map((l) => (
                <div key={l.id} className="group ml-4 flex items-center">
                  {renaming?.id === l.id ? (
                    <div className="min-w-0 flex-1 px-1 py-0.5">{renameInput("list", l.id, l.name)}</div>
                  ) : (
                    <>
                      <NavLink to={`/w/${wid}/l/${l.id}`} className={(a) => link(a) + " min-w-0 flex-1"}><span className="truncate">{l.name}</span></NavLink>
                      {canEdit && <ItemMenu label={l.name} onRename={() => setRenaming({ id: l.id, draft: l.name })} onArchive={isAdmin ? () => archiveList(l) : undefined} />}
                    </>
                  )}
                </div>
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
        {showChecklist && cl.ready && (
          <button className="mx-2 mb-2 rounded-lg bg-white px-3 py-2 text-left text-sm ring-1 ring-slate-200 hover:ring-indigo-300"
            onClick={() => { cl.refetch(); setChecklist(true); }}>
            <span className="flex items-center justify-between font-medium">Getting started<span className="text-xs text-slate-500">{cl.doneCount}/{cl.items.length}</span></span>
            <span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-slate-200" aria-hidden="true"><span className="block h-full bg-indigo-600" style={{ width: `${(cl.doneCount / cl.items.length) * 100}%` }} /></span>
          </button>
        )}
        <div className="flex items-center justify-between border-t border-slate-200 px-3 py-2 text-sm">
          <div className="min-w-0"><div className="truncate font-medium">{user?.name}</div><div className="text-xs capitalize text-slate-500">{ws.role}</div></div>
          <NavLink to={`/w/${wid}/account`} className="btn-ghost" aria-label="Account settings">Account</NavLink>
        </div>
      </aside>
      <main className="min-h-0 min-w-0 flex-1 overflow-hidden"><Outlet context={{ role: ws.role }} /></main>
      {templateFor && <TemplatePicker wid={wid} spaceId={templateFor.id} spaceName={templateFor.name} isAdmin={ws.role === "owner" || ws.role === "admin"}
        onClose={() => setTemplateFor(null)} onCreated={(id) => { setTemplateFor(null); nav(`/w/${wid}/l/${id}`); }} />}
      {tour && ws && (
        <WelcomeTour role={ws.role} workspace={ws.name} name={user?.name ?? ""}
          onClose={({ openChecklist }) => {
            setTour(false);
            if (!onboarding.tourSeen) saveOnboarding.mutate({ tourSeen: true });
            if (openChecklist) { if (onboarding.checklistHidden) saveOnboarding.mutate({ checklistHidden: false }); cl.refetch(); setChecklist(true); }
          }} />
      )}
      {checklist && isMemberUp && cl.ready && (
        <ChecklistDialog items={cl.items} onClose={() => setChecklist(false)}
          onTour={() => { setChecklist(false); setTour(true); }}
          onHide={() => { setChecklist(false); saveOnboarding.mutate({ checklistHidden: true }); }} />
      )}
      {searching && <SearchModal wid={wid} onClose={() => setSearching(false)} />}
    </div>
  );
}
