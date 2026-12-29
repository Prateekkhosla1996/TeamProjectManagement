import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { STATE_LABEL, type StateInfo, type TaskState } from "@team-pm/shared";
import { api } from "../api";
import { Icon } from "./shared";
import { ReasonLine, STATE_ICON, STATE_TONE, askReason } from "./ReasonDialog";

export interface Project { kind: "space" | "list"; id: string; name: string; state: StateInfo | null }

/** Marking a whole space or list as delayed, putting it on hold, closing it or starting it again. For admins and owners. */
export function useProjectState() {
  const qc = useQueryClient();
  const [error, setError] = useState("");
  const set = async (p: Project, state: TaskState | null) => {
    const answer = state && (await askReason({ state, what: `${p.kind === "space" ? "Space" : "List"}: ${p.name}`, project: p.kind, current: p.state?.state === state ? p.state : undefined }));
    if (state && !answer) return;
    setError("");
    const body = { state, ...(answer && { reason: answer.reason }) };
    try { await (p.kind === "space" ? api.patchSpace(p.id, body) : api.patchList(p.id, body)); } catch (e) { setError((e as Error).message); }
    for (const key of ["tree", "list", "my-tasks", "task", "dashboard"]) qc.invalidateQueries({ queryKey: [key] });
  };
  /** The menu lines for one project. */
  const options = (p: Project) => [
    ...(p.state ? [{ label: p.state.state === "closed" ? "Reopen" : p.state.state === "on_hold" ? "Start again" : "No longer delayed", onClick: () => set(p, null) }] : []),
    ...([["delayed", "Mark as delayed…"], ["on_hold", "Put on hold…"], ["closed", `Close ${p.kind}…`]] as const).filter(([s]) => s !== p.state?.state).map(([s, label]) => ({ label, onClick: () => set(p, s) })),
  ];
  return { set, options, error };
}

/** The reason at the top of a project's page. */
export function ProjectBanner({ project, onChange }: { project: Project; onChange?: (state: TaskState | null) => void }) {
  const s = project.state;
  if (!s) return null;
  return (
    <div role="status" className={`mx-3 mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-panel px-3 py-2 text-sm sm:mx-6 ${STATE_TONE[s.state]}`}>
      <div className="min-w-0 flex-1 basis-60">
        <strong className="font-semibold">{project.name}</strong> {s.state === "closed" ? "is closed" : s.state === "on_hold" ? "is on hold" : "is delayed"}
        <ReasonLine info={s} wrap className="mt-0.5 !text-inherit [&_span]:text-inherit" />
      </div>
      {onChange && <span className="flex gap-2">
        <button type="button" className="btn-ghost" onClick={() => onChange(s.state)}>Change reason</button>
        <button type="button" className="btn-secondary" onClick={() => onChange(null)}>{s.state === "closed" ? "Reopen" : s.state === "on_hold" ? "Start again" : "No longer delayed"}</button>
      </span>}
    </div>
  );
}

/** The small mark next to a project's name in the sidebar. */
export function ProjectMark({ state }: { state: StateInfo | null }) {
  if (!state) return null;
  return <span className="ml-auto shrink-0" title={`${STATE_LABEL[state.state]}: ${state.reason}`}><Icon name={STATE_ICON[state.state]} size={14} label={STATE_LABEL[state.state]} /></span>;
}
