import { Suspense, useEffect, useRef, useState } from "react";
import SearchModal from "../components/SearchModal";
import { ChecklistDialog, useChecklist, WelcomeTour } from "../components/Onboarding";
import TemplatePicker from "../components/TemplatePicker";
import { Elapsed } from "../components/TaskExtras";
import { useLiveUpdates } from "../live";
import { useIsPhone, useSeen } from "../hooks";
import ItemMenu from "../components/ItemMenu";
import MoveDialog from "../components/MoveDialog";
import { ReasonHost } from "../components/ReasonDialog";
import { ProjectMark, useProjectState } from "../components/ProjectState";
import { NavLink, Outlet, useLocation, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { useAuth } from "../auth";
import { Splash } from "../App";
import { Avatar, Icon, SpaceTile, ThemeToggle, colorVar, spaceColor, spaceOfList } from "../components/shared";

export default function Layout() {
  const { wid = "" } = useParams();
  const { user, workspaces } = useAuth();
  const qc = useQueryClient();
  const nav = useNavigate();
  const ws = workspaces.find((w) => w.id === wid);
  const tree = useQuery({ queryKey: ["tree", wid], queryFn: () => api.tree(wid), enabled: !!ws });
  const canEdit = ws && ws.role !== "guest";
  // Which spaces are folded is remembered per workspace, on this device.
  const foldKey = `teampm.folded.${wid}`;
  const [collapsed, setCollapsedState] = useState<Record<string, boolean>>(() => { try { return JSON.parse(localStorage.getItem(foldKey) ?? "{}") ?? {}; } catch { return {}; } });
  const setCollapsed = (next: Record<string, boolean>) => {
    setCollapsedState(next);
    try { localStorage.setItem(foldKey, JSON.stringify(next)); } catch { /* storage may be unavailable; the choice then lasts until the page closes */ }
  };
  const [searching, setSearching] = useState(false);
  // On a phone the sidebar is a slide-out menu instead of a permanent column.
  const phone = useIsPhone();
  const [drawer, setDrawer] = useState(false);
  const [templateFor, setTemplateFor] = useState<{ id: string; name: string } | null>(null);
  const live = useLiveUpdates(wid, !!ws);
  useSeen(wid, !!ws);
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
  // Opening a list (from search, a notification, a link) unfolds its space, so the sidebar always shows where you are.
  const activeSpace = spaceOfList(tree.data?.spaces, /\/l\/([^/]+)/.exec(pathname)?.[1] ?? "")?.id;
  useEffect(() => { if (activeSpace && collapsed[activeSpace]) setCollapsed({ ...collapsed, [activeSpace]: false }); }, [pathname, activeSpace]); // eslint-disable-line react-hooks/exhaustive-deps
  const allFolded = !!tree.data?.spaces.length && tree.data.spaces.every((s) => collapsed[s.id]);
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
  const project = useProjectState();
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
  const [movingList, setMovingList] = useState<{ id: string; name: string; spaceId: string } | null>(null);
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
    `flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm transition-colors duration-150 pointer-coarse:py-2.5 ${isActive ? "bg-primary-container font-semibold text-on-primary-container [&>svg]:text-primary" : "text-on-surface-variant hover:bg-surface-container/70 hover:text-on-surface [&>svg]:text-slate-400 hover:[&>svg]:text-on-surface-variant"}`;
  const wsInitials = ws.name.split(/\s+/).filter(Boolean).map((p) => p[0]).slice(0, 2).join("").toUpperCase() || "W";
  const liveLabel = live === "live" ? "Live" : live === "connecting" ? "Connecting…" : "Reconnecting…";

  return (
    <>
    <ReasonHost />
    {movingList && (
      <MoveDialog wid={wid} kind="list" what={`the list “${movingList.name}”`} currentId={movingList.spaceId}
        onClose={() => setMovingList(null)}
        onMove={async (to) => { await api.patchList(movingList.id, { spaceId: to }); await afterChange(); setCollapsed({ ...collapsed, [to]: false }); }} />
    )}
    <div className="flex h-dvh flex-col bg-surface md:flex-row">
      <header className="flex items-center gap-1 border-b border-outline-variant bg-surface-container-lowest px-2 py-1.5 md:hidden">
        <button className="btn-ghost !px-3" aria-label="Open menu" aria-expanded={drawer} onClick={() => setDrawer(true)}><Icon name="menu" size={20} /></button>
        <div className="min-w-0 flex-1 truncate text-title-md">{ws.name}</div>
        <button className="btn-ghost !px-3" aria-label="Search" onClick={() => setSearching(true)}><Icon name="search" size={20} /></button>
        <NavLink to={`/w/${wid}/inbox`} className="btn-ghost relative !px-3" aria-label={unread ? `Inbox, ${unread} unread` : "Inbox"}>
          <Icon name="inbox" size={20} />{!!unread && <span className="rounded-full bg-primary px-1.5 text-[11px] font-semibold text-on-primary tabular-nums">{unread}</span>}
        </NavLink>
      </header>
      {drawer && <div className="fixed inset-0 z-40 bg-scrim md:hidden" onClick={() => setDrawer(false)} aria-hidden="true" />}
      <aside aria-label="Menu" inert={phone && !drawer ? true : undefined}
        className={`fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col border-r border-outline-variant/80 bg-surface transition-transform duration-200 ease-surface-enter md:static md:z-auto md:w-64 md:max-w-none md:shrink-0 md:translate-x-0 ${drawer ? "translate-x-0" : "-translate-x-full"}`}>
        <div className="flex justify-end px-2 pt-2 md:hidden"><button className="btn-ghost" aria-label="Close menu" onClick={() => setDrawer(false)}><Icon name="close" size={20} /></button></div>
        <div className="flex flex-col gap-3 px-3 pt-3">
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="flex min-w-0 items-center gap-2">
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-[#b9552c] to-primary text-xs font-semibold text-on-primary shadow-sm" aria-hidden="true">{wsInitials}</span>
              {workspaces.length > 1 ? (
                <select title={ws.name} className="min-w-0 flex-1 truncate rounded bg-transparent text-sm font-semibold text-on-surface outline-none hover:bg-surface-container pointer-coarse:min-h-11" value={wid} onChange={(e) => nav(`/w/${e.target.value}`)} aria-label="Workspace">
                  {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                </select>
              ) : <span className="line-clamp-2 break-words text-sm font-semibold leading-tight text-on-surface" title={ws.name}>{ws.name}</span>}
            </div>
            <span role="status" aria-live="polite"
              title={live === "live" ? "Changes from your team appear instantly" : live === "connecting" ? "Connecting for live updates" : "Live updates are paused; the app checks for changes every 30 seconds"}
              className={`inline-flex shrink-0 items-center rounded-full p-1.5 text-label-sm ${live === "live" ? "text-on-success-container" : live === "connecting" ? "text-on-warning-container" : "text-on-surface-variant"}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${live === "live" ? "bg-success shadow-[0_0_0_3px_rgb(22_101_52/0.12)]" : live === "connecting" ? "animate-pulse bg-warning" : "bg-slate-400"}`} aria-hidden="true" />
              <span className="sr-only">{liveLabel}</span>
            </span>
          </div>
          <button className="flex w-full items-center justify-between gap-2 rounded-md border border-outline-variant bg-surface-container-lowest px-2.5 py-1.5 text-xs text-slate-500 shadow-xs transition-colors duration-150 hover:border-outline hover:text-on-surface pointer-coarse:min-h-11"
            onClick={() => setSearching(true)}>
            <span className="flex items-center gap-1.5"><Icon name="search" />Search</span><kbd className="kbd hidden md:inline">Ctrl K</kbd>
          </button>
        </div>
        <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 py-3" aria-label="Sidebar">
          <NavLink to={`/w/${wid}/inbox`} className={link}>
            <Icon name="inbox" size={17} />Inbox
            {!!unread && <span className="ml-auto rounded-full bg-surface-container-highest px-1.5 py-0.5 text-label-sm text-on-surface tabular-nums" aria-label={`${unread} unread`}>{unread}</span>}
          </NavLink>
          <NavLink to={`/w/${wid}/my`} className={link}><Icon name="check_circle" size={17} />My Tasks</NavLink>
          {ws.role !== "guest" && <NavLink to={`/w/${wid}/dashboard`} className={link}><Icon name="bar_chart" size={17} />Dashboard</NavLink>}
          {ws.role === "owner" && <NavLink to={`/w/${wid}/usage`} className={link}><Icon name="trending_up" size={17} />Usage</NavLink>}
          <NavLink to={`/w/${wid}/docs`} className={link}><Icon name="description" size={17} />Docs</NavLink>
          <NavLink to={`/w/${wid}/members`} className={link}><Icon name="group" size={17} />Members</NavLink>
          {isAdmin && <NavLink to={`/w/${wid}/archived`} className={link}><Icon name="inventory_2" size={17} />Archived</NavLink>}
          <div className="!mt-5 flex items-center justify-between px-2 pb-1 text-label-sm uppercase tracking-[0.08em] text-on-surface-variant">
            Spaces
            <span className="flex items-center">
            {(tree.data?.spaces.length ?? 0) > 1 && <button className="grid h-6 w-6 place-items-center rounded text-on-surface-variant hover:bg-surface-container hover:text-on-surface pointer-coarse:h-10 pointer-coarse:w-10" title={allFolded ? "Unfold all spaces" : "Fold all spaces"} aria-label={allFolded ? "Unfold all spaces" : "Fold all spaces"}
              onClick={() => setCollapsed(allFolded ? {} : Object.fromEntries(tree.data!.spaces.map((s) => [s.id, true])))}><Icon name="keyboard_arrow_down" className={`transition-transform duration-150 ${allFolded ? "-rotate-90" : ""}`} /></button>}
            {canEdit && <button className="grid h-6 w-6 place-items-center rounded text-on-surface-variant hover:bg-surface-container hover:text-on-surface pointer-coarse:h-10 pointer-coarse:w-10" title="New space" aria-label="New space"
              onClick={() => { const n = ask("Space name"); if (n) addSpace.mutate(n); }}><Icon name="add" /></button>}
            </span>
          </div>
          {(sideError || project.error) && <p role="alert" className="rounded-md bg-error-container px-2 py-1 text-xs text-on-error-container">{sideError || project.error}</p>}
          {tree.error && !tree.data && <p role="alert" className="px-2 text-xs text-on-surface-variant">Your spaces didn't load. <button className="font-medium text-secondary underline pointer-coarse:min-h-11" onClick={() => tree.refetch()}>Try again</button></p>}
          {tree.data?.spaces.map((s) => (
            <div key={s.id}>
              <div className="group flex items-center justify-between gap-0.5 rounded-md px-2 py-1 text-sm font-medium text-on-surface hover:bg-surface-container/70">
                {renaming?.id === s.id ? (
                  <div className="min-w-0 flex-1">{renameInput("space", s.id, s.name)}</div>
                ) : (
                <button className="flex min-w-0 flex-1 items-center gap-2 text-left pointer-coarse:min-h-10" onClick={() => setCollapsed({ ...collapsed, [s.id]: !collapsed[s.id] })}
                  aria-expanded={!collapsed[s.id]} title={s.name}>
                  <SpaceTile space={s} />
                  <span className="line-clamp-2 break-words leading-snug">{s.name}</span>
                  <ProjectMark state={s.state} />
                  <Icon name="keyboard_arrow_down" size={14} className={`text-on-surface-variant transition-transform duration-150 ${collapsed[s.id] ? "-rotate-90" : "hidden group-hover:block"}`} />
                  {collapsed[s.id] && s.lists.length > 0 && <span className="ml-auto text-label-sm text-on-surface-variant tabular-nums group-hover:hidden" title={`${s.lists.length} list${s.lists.length === 1 ? "" : "s"}`}>{s.lists.length}</span>}
                </button>
                )}
                {canEdit && renaming?.id !== s.id && <ItemMenu label={s.name} onRename={() => setRenaming({ id: s.id, draft: s.name })} more={isAdmin ? project.options({ kind: "space", ...s }) : []} onArchive={isAdmin ? () => archiveSpace(s) : undefined} />}
                {canEdit && <button className="hidden h-6 w-6 shrink-0 place-items-center rounded text-on-surface-variant hover:bg-surface-container-high focus:grid group-hover:grid group-focus-within:grid pointer-coarse:grid pointer-coarse:h-10 pointer-coarse:w-10" title="New list from template" aria-label={`New list from template in ${s.name}`}
                  onClick={() => setTemplateFor({ id: s.id, name: s.name })}><Icon name="content_copy" size={14} /></button>}
                {canEdit && <button className="hidden h-6 w-6 shrink-0 place-items-center rounded text-on-surface-variant hover:bg-surface-container-high focus:grid group-hover:grid group-focus-within:grid pointer-coarse:grid pointer-coarse:h-10 pointer-coarse:w-10" title="New list" aria-label={`New list in ${s.name}`}
                  onClick={() => { const n = ask("List name"); if (n) addList.mutate({ spaceId: s.id, name: n }); }}><Icon name="add" /></button>}
              </div>
              {!collapsed[s.id] && s.lists.length > 0 && <div className="mb-1.5 ml-[1.05rem] border-l-2 pl-1.5" style={{ ...colorVar(spaceColor(s)), borderColor: "color-mix(in srgb, var(--c) 30%, transparent)" }}>{s.lists.map((l) => (
                <div key={l.id} className="group flex items-center">
                  {renaming?.id === l.id ? (
                    <div className="min-w-0 flex-1 px-1 py-0.5">{renameInput("list", l.id, l.name)}</div>
                  ) : (
                    <>
                      <NavLink to={`/w/${wid}/l/${l.id}`} className={(a) => link(a) + " min-w-0 flex-1"} title={l.name}><span className="line-clamp-2 break-words leading-snug">{l.name}</span><ProjectMark state={l.state} /></NavLink>
                      {canEdit && <ItemMenu label={l.name} onRename={() => setRenaming({ id: l.id, draft: l.name })} onMove={() => setMovingList({ id: l.id, name: l.name, spaceId: s.id })} more={isAdmin ? project.options({ kind: "list", ...l }) : []} onArchive={isAdmin ? () => archiveList(l) : undefined} />}
                    </>
                  )}
                </div>
              ))}</div>}
            </div>
          ))}
        </nav>
        <div className="flex flex-col gap-3 border-t border-outline-variant/80 p-3">
          {running && (
            <div className="rounded-panel border border-secondary-container bg-surface-container-lowest p-2 text-xs" role="status" aria-label="Running timer">
              <div className="flex items-center gap-1.5 truncate text-on-surface"><Icon name="timer" className="text-secondary" /><button className="truncate hover:underline" onClick={() => nav(`/w/${wid}/l/${running.listId}?task=${running.taskId}`)}>{running.taskTitle}</button></div>
              <div className="mt-1 flex items-center justify-between font-mono tabular-nums text-on-surface-variant"><Elapsed since={running.startedAt} /><button className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-sans font-medium text-error hover:bg-error-container pointer-coarse:min-h-10" onClick={() => stopTimer.mutate(running.id)}><Icon name="stop_circle" size={14} />Stop</button></div>
            </div>
          )}
          {showChecklist && cl.ready && (
            <button className="card p-2 text-left transition-colors duration-100 hover:border-outline"
              onClick={() => { cl.refetch(); setChecklist(true); }}>
              <span className="flex items-center justify-between text-xs font-medium text-on-surface"><span className="flex items-center gap-1.5"><Icon name="flag" size={14} className="text-primary" />Getting started</span><span className="font-mono text-[11px] text-on-surface-variant tabular-nums">{cl.doneCount}/{cl.items.length}</span></span>
              <span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-surface-container" aria-hidden="true"><span className="block h-full rounded-full bg-primary" style={{ width: `${(cl.doneCount / cl.items.length) * 100}%` }} /></span>
            </button>
          )}
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="flex min-w-0 items-center gap-2">
              <Avatar name={user?.name ?? "?"} />
              <div className="min-w-0"><div className="truncate text-xs font-medium text-on-surface">{user?.name}</div><div className="text-xs capitalize text-on-surface-variant">{ws.role}</div></div>
            </div>
            <div className="flex shrink-0 items-center"><ThemeToggle /><NavLink to={`/w/${wid}/account`} className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-slate-500 transition-colors hover:bg-surface-container hover:text-on-surface pointer-coarse:h-11 pointer-coarse:w-11" aria-label="Account settings" title="Account settings"><Icon name="settings" size={18} /></NavLink></div>
          </div>
        </div>
      </aside>
      <main className="min-h-0 min-w-0 flex-1 overflow-hidden"><Suspense fallback={<Splash />}><Outlet context={{ role: ws.role }} /></Suspense></main>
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
    </>
  );
}
