import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Role } from "@team-pm/shared";
import { api } from "../api";

interface Step { title: string; body: ReactNode; art?: ReactNode }

const Box = ({ label, sub, tone }: { label: string; sub?: string; tone: string }) => (
  <div className={`rounded-lg p-2 text-left text-xs ring-1 ${tone}`}><div className="font-semibold">{label}</div>{sub && <div className="opacity-75">{sub}</div>}</div>
);

function stepsFor(role: Role, workspace: string, name: string): Step[] {
  const readOnly = role === "guest";
  const steps: Step[] = [
    {
      title: `Welcome, ${name.split(" ")[0] || "there"}!`,
      body: (
        <>
          <p>You have joined <strong>{workspace}</strong> as {role === "owner" || role === "admin" ? "an" : "a"} <strong>{role}</strong>. This quick tour (about a minute) shows how work is organised here.</p>
          {readOnly
            ? <p className="mt-2">As a guest you can read the spaces you were given access to, but not change anything.</p>
            : <p className="mt-2">You can skip it at any time and bring it back later from the <strong>Account</strong> page.</p>}
        </>
      ),
    },
    {
      title: "Spaces, lists and tasks",
      body: (
        <p>Work is organised in three levels. A <strong>space</strong> is a team or a project. Inside it, <strong>lists</strong> group related work. Each list holds <strong>tasks</strong>, and tasks can have subtasks and checklists. Find them all in the left menu.</p>
      ),
      art: (
        <div className="grid gap-2" aria-hidden="true">
          <Box label="Space: Marketing" tone="bg-indigo-50 text-indigo-900 ring-indigo-200" />
          <div className="ml-4 grid gap-2">
            <Box label="List: Launch plan" tone="bg-tertiary-container text-on-tertiary-container ring-tertiary/25" />
            <div className="ml-4 grid gap-2">
              <Box label="Task: Write the announcement" sub="Assignee · due date · priority · status" tone="bg-surface-container-lowest text-slate-800 ring-slate-300" />
            </div>
          </div>
        </div>
      ),
    },
    {
      title: "One list, four ways to see it",
      body: (
        <>
          <p>Every list can be shown as a <strong>List</strong>, a <strong>Board</strong> (drag cards between statuses), a <strong>Calendar</strong> or a <strong>Timeline</strong>. Switch with the tabs at the top of a list.</p>
          <p className="mt-2">Click any task to open it: add a description, assignees, a due date, a checklist, files, comments and tracked time.</p>
        </>
      ),
    },
    {
      title: "Find your own work",
      body: (
        <ul className="list-disc space-y-1.5 pl-5">
          <li><strong>My Tasks</strong> lists everything assigned to you across all spaces.</li>
          <li><strong>Inbox</strong> shows when you are assigned, mentioned, or a task you follow gets a comment.</li>
          <li><strong>Search</strong> (press <kbd className="rounded bg-slate-100 px-1.5 text-xs">Ctrl</kbd> + <kbd className="rounded bg-slate-100 px-1.5 text-xs">K</kbd>, or tap Search on a phone) finds tasks and docs fast.</li>
          <li>Prefer email? Turn on notifications in <strong>Account</strong>. They are off until you choose.</li>
        </ul>
      ),
    },
    {
      title: "Work together",
      body: (
        <ul className="list-disc space-y-1.5 pl-5">
          <li>{readOnly ? "Comments and mentions are visible to you but only members can write them." : "Comment on a task and type @ to mention a teammate. They get a notification straight away."}</li>
          <li><strong>Docs</strong> hold runbooks, notes and briefs, and can be linked from tasks.</li>
          <li>Changes from your team appear <strong>live</strong>. Look for the green dot in the menu.</li>
          <li>It works on your phone too: open the page and use the ☰ menu.</li>
        </ul>
      ),
    },
  ];
  if (!readOnly) {
    steps.push({
      title: "You are ready",
      body: (
        <>
          <p>A short <strong>Getting started</strong> checklist now sits at the bottom of the left menu. It ticks itself off as you try things, and you can hide it whenever you like.</p>
          <p className="mt-2">If you get stuck, the tour is always available again from your <strong>Account</strong> page.</p>
        </>
      ),
    });
  }
  return steps;
}

export function WelcomeTour({ role, workspace, name, onClose }: { role: Role; workspace: string; name: string; onClose: (opts: { openChecklist: boolean }) => void }) {
  const steps = stepsFor(role, workspace, name);
  const [i, setI] = useState(0);
  const last = i === steps.length - 1;
  const primary = useRef<HTMLButtonElement>(null);
  const step = steps[i];
  const finish = (openChecklist: boolean) => onClose({ openChecklist: openChecklist && role !== "guest" });

  useEffect(() => { primary.current?.focus(); }, [i]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") finish(false);
      if (e.key === "ArrowRight") setI((n) => Math.min(n + 1, steps.length - 1));
      if (e.key === "ArrowLeft") setI((n) => Math.max(n - 1, 0));
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="fixed inset-0 z-[60] grid place-items-center bg-scrim backdrop-blur-[2px] p-3" role="dialog" aria-modal="true" aria-labelledby="tour-title">
      <div className="flex max-h-[90dvh] w-full max-w-lg flex-col rounded-2xl bg-surface-container-lowest fade-in shadow-xl">
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          <div className="mb-1 text-xs font-medium uppercase tracking-wide text-indigo-600" aria-live="polite">Step {i + 1} of {steps.length}</div>
          <h2 id="tour-title" className="mb-3 text-xl font-semibold">{step.title}</h2>
          <div className="text-sm leading-relaxed text-slate-700">{step.body}</div>
          {step.art && <div className="mt-4 rounded-lg bg-slate-50 p-3">{step.art}</div>}
        </div>
        <div className="flex items-center gap-2 border-t border-slate-200 p-3">
          <div className="mr-auto flex gap-1.5" aria-hidden="true">
            {steps.map((_, n) => <span key={n} className={`h-2 w-2 rounded-full ${n === i ? "bg-indigo-600" : "bg-slate-300"}`} />)}
          </div>
          {!last && <button className="btn-ghost" onClick={() => finish(false)}>Skip</button>}
          {i > 0 && <button className="btn-ghost" onClick={() => setI(i - 1)}>Back</button>}
          {last ? (
            <>
              <button className="btn-ghost" onClick={() => finish(false)}>Close</button>
              {role !== "guest" && <button ref={primary} className="btn-primary" onClick={() => finish(true)}>Show the checklist</button>}
              {role === "guest" && <button ref={primary} className="btn-primary" onClick={() => finish(false)}>Start exploring</button>}
            </>
          ) : <button ref={primary} className="btn-primary" onClick={() => setI(i + 1)}>Next</button>}
        </div>
      </div>
    </div>
  );
}

export interface ChecklistItem { key: string; label: string; hint: string; done: boolean; action: string; go: () => void }

export function useChecklist(wid: string, enabled: boolean, emailAvailable: boolean, go: { toList: () => void; toMyTasks: () => void; toAccount: () => void }) {
  const q = useQuery({ queryKey: ["onboarding", wid], queryFn: () => api.onboardingProgress(wid), enabled, refetchInterval: 60_000 });
  const p = q.data;
  const items: ChecklistItem[] = [
    { key: "task", label: "Create your first task", hint: "Open a list and type a title in the add-task box.", done: !!p?.createdTask, action: "Open a list", go: go.toList },
    { key: "comment", label: "Comment on a task", hint: "Open any task and write a comment. Use @ to mention a teammate.", done: !!p?.commented, action: "Open a list", go: go.toList },
    { key: "finish", label: "Finish a task", hint: "Change a task's status to Done, or tick it off in My Tasks.", done: !!p?.finishedTask, action: "Go to My Tasks", go: go.toMyTasks },
  ];
  if (emailAvailable) items.push({ key: "email", label: "Choose how to get notified", hint: "Email is off until you turn it on. Instant or a daily digest.", done: !!p?.emailOn, action: "Open Account", go: go.toAccount });
  return { items, doneCount: items.filter((x) => x.done).length, ready: !!p, refetch: q.refetch };
}

export function ChecklistDialog({ items, onClose, onTour, onHide }: { items: ChecklistItem[]; onClose: () => void; onTour: () => void; onHide: () => void }) {
  const done = items.filter((x) => x.done).length;
  const all = done === items.length;
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] grid place-items-center bg-scrim backdrop-blur-[2px] p-3" role="dialog" aria-modal="true" aria-labelledby="check-title" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl bg-surface-container-lowest fade-in p-5 shadow-xl">
        <div className="mb-1 flex items-center justify-between">
          <h2 id="check-title" className="text-lg font-semibold">Getting started</h2>
          <button className="btn-ghost" onClick={onClose}>Close</button>
        </div>
        <div className="mb-3 flex items-center gap-2 text-sm text-slate-600">
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-200" role="progressbar" aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={done} aria-label="Getting started progress">
            <div className="h-full bg-indigo-600 transition-all" style={{ width: `${(done / items.length) * 100}%` }} />
          </div>
          {done} of {items.length}
        </div>
        {all && <p role="status" className="mb-3 rounded-md bg-success-container p-3 text-sm text-on-success-container">Nicely done, you have tried the basics. You can hide this checklist now.</p>}
        <ul className="space-y-2">
          {items.map((it) => (
            <li key={it.key} className={`flex items-start gap-3 rounded-lg p-3 ring-1 ${it.done ? "bg-slate-50 ring-slate-200" : "ring-slate-300"}`}>
              <span aria-hidden="true" className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full text-xs ${it.done ? "bg-success text-white" : "border border-slate-400"}`}>{it.done ? "✓" : ""}</span>
              <div className="min-w-0 flex-1 text-sm">
                <div className={`font-medium ${it.done ? "text-slate-500 line-through" : ""}`}><span className="sr-only">{it.done ? "Done: " : "To do: "}</span>{it.label}</div>
                {!it.done && <div className="text-slate-600">{it.hint}</div>}
              </div>
              {!it.done && <button className="btn-ghost shrink-0 !px-2 text-indigo-700" onClick={() => { onClose(); it.go(); }}>{it.action}</button>}
            </li>
          ))}
        </ul>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm">
          <button className="btn-ghost" onClick={onTour}>Replay the welcome tour</button>
          <button className={all ? "btn-primary" : "btn-ghost"} onClick={onHide}>Hide this checklist</button>
        </div>
      </div>
    </div>
  );
}
