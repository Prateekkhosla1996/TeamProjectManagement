import { useEffect, useState } from "react";
import { ACTION_TYPES, PRIORITIES, isTaskState, type ActionType, type ListDetail, type Member, type TriggerType } from "@team-pm/shared";
import { api } from "../api";

const ACTION_LABEL: Record<ActionType, string> = {
  assign_user: "Assign to",
  set_priority: "Set priority to",
  set_due_in_days: "Set due date to today plus (days)",
  set_status: "Move to status",
};

export default function AutomationsManager({ list, members, onClose, onChange }: { list: ListDetail; members: Member[]; onClose: () => void; onChange: () => void }) {
  const own = list.statuses.filter((s) => !isTaskState(s.id)); // Delayed, On hold and Closed need a reason from a person
  const [error, setError] = useState("");
  const [trigger, setTrigger] = useState<TriggerType>("task_created");
  const [triggerStatus, setTriggerStatus] = useState("");
  const [action, setAction] = useState<ActionType>("set_priority");
  const [value, setValue] = useState("high");
  const [name, setName] = useState("");

  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);

  const statusName = (id: string | null) => list.statuses.find((s) => s.id === id)?.name ?? "any status";
  const memberName = (id: string) => members.find((m) => m.userId === id)?.name ?? "someone";
  const describe = (a: ListDetail["automations"][number]) => {
    const when = a.triggerType === "task_created" ? "a task is created" : `a task moves to ${a.triggerValue ? statusName(a.triggerValue) : "any status"}`;
    const then =
      a.actionType === "assign_user" ? `assign ${memberName(a.actionValue)}` :
      a.actionType === "set_priority" ? `set priority to ${a.actionValue}` :
      a.actionType === "set_due_in_days" ? `set the due date to ${a.actionValue} day(s) from today` :
      `move it to ${statusName(a.actionValue)}`;
    return `When ${when}, ${then}.`;
  };

  const pickAction = (a: ActionType) => {
    setAction(a);
    setValue(a === "set_priority" ? "high" : a === "set_due_in_days" ? "3" : a === "set_status" ? list.statuses[0]?.id ?? "" : members.find((m) => m.role !== "guest")?.userId ?? "");
  };
  const run = async (fn: () => Promise<unknown>) => { setError(""); try { await fn(); onChange(); } catch (e) { setError((e as Error).message); } };

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-scrim backdrop-blur-[2px] p-4" role="dialog" aria-modal="true" aria-label="Automations">
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-surface-container-lowest fade-in p-5 shadow-xl">
        <div className="mb-3 flex items-center justify-between"><h2 className="text-lg font-semibold">Automations for {list.list.name}</h2><button className="btn-ghost" onClick={onClose}>Done</button></div>
        {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
        <ul className="space-y-2">
          {list.automations.length === 0 && <li className="text-sm text-slate-500">No automations yet. Automate routine changes, like assigning a reviewer when a task reaches Review.</li>}
          {list.automations.map((a) => (
            <li key={a.id} className="flex items-center gap-3 rounded-lg bg-slate-50 p-3 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" checked={a.enabled} onChange={(e) => run(() => api.patchAutomation(a.id, { enabled: e.target.checked }))} aria-label={`Enable ${a.name}`} /></label>
              <div className={`min-w-0 flex-1 ${a.enabled ? "" : "text-slate-400"}`}><div className="font-medium">{a.name}</div><div>{describe(a)}</div></div>
              <button className="btn-danger" aria-label={`Delete ${a.name}`} onClick={() => confirm(`Delete automation "${a.name}"?`) && run(() => api.deleteAutomation(a.id))}>✕</button>
            </li>
          ))}
        </ul>

        <form className="mt-4 space-y-3 border-t border-outline-variant pt-4" onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return setError("Give the automation a name");
          run(() => api.createAutomation(list.list.id, {
            name: name.trim(), triggerType: trigger, triggerValue: trigger === "status_changed" ? triggerStatus || null : null, actionType: action, actionValue: value,
          }));
          setName("");
        }}>
          <h3 className="text-sm font-medium">New automation</h3>
          <input className="input" placeholder="Name, e.g. Assign reviewer" value={name} onChange={(e) => setName(e.target.value)} aria-label="Automation name" maxLength={80} />
          <div className="grid grid-cols-[4rem_1fr] items-center gap-2 text-sm">
            <span className="text-slate-500">When</span>
            <div className="flex gap-2">
              <select className="input" value={trigger} onChange={(e) => setTrigger(e.target.value as TriggerType)} aria-label="Trigger">
                <option value="task_created">a task is created</option><option value="status_changed">a task changes status</option>
              </select>
              {trigger === "status_changed" && (
                <select className="input" value={triggerStatus} onChange={(e) => setTriggerStatus(e.target.value)} aria-label="Trigger status">
                  <option value="">to any status</option>{own.map((s) => <option key={s.id} value={s.id}>to {s.name}</option>)}
                </select>
              )}
            </div>
            <span className="text-slate-500">Then</span>
            <div className="flex gap-2">
              <select className="input" value={action} onChange={(e) => pickAction(e.target.value as ActionType)} aria-label="Action">
                {ACTION_TYPES.map((a) => <option key={a} value={a}>{ACTION_LABEL[a]}</option>)}
              </select>
              {action === "assign_user" && <select className="input" value={value} onChange={(e) => setValue(e.target.value)} aria-label="Person">{members.filter((m) => m.role !== "guest").map((m) => <option key={m.userId} value={m.userId}>{m.name}</option>)}</select>}
              {action === "set_priority" && <select className="input" value={value} onChange={(e) => setValue(e.target.value)} aria-label="Priority">{PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}</select>}
              {action === "set_due_in_days" && <input className="input w-24" type="number" min={0} max={365} value={value} onChange={(e) => setValue(e.target.value)} aria-label="Days" />}
              {action === "set_status" && <select className="input" value={value} onChange={(e) => setValue(e.target.value)} aria-label="Target status">{own.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>}
            </div>
          </div>
          <button className="btn-primary">Add automation</button>
          <p className="text-xs text-slate-500">Automations run once per change and do not trigger other automations, so they cannot loop.</p>
        </form>
      </div>
    </div>
  );
}
