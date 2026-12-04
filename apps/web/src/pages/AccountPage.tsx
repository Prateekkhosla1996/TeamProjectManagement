import { useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { EmailMode } from "@team-pm/shared";
import { api } from "../api";
import { Avatar, PageHeader } from "../components/shared";
import { useAuth } from "../auth";

export const FEEDBACK_URL = "https://github.com/Prateekkhosla1996/TeamProjectManagement/issues/new";

const MODES: { value: EmailMode; label: string; help: string }[] = [
  { value: "off", label: "Off", help: "No emails. You will still see everything in your Inbox." },
  { value: "instant", label: "Instant", help: "An email soon after you are assigned, mentioned, or a followed task gets a comment." },
  { value: "digest", label: "Daily digest", help: "One summary email each morning (about 06:00 UTC), including due-soon and overdue reminders." },
];

export function EmailSettings() {
  const { user, email } = useAuth();
  const qc = useQueryClient();
  const [error, setError] = useState("");
  const save = useMutation({
    mutationFn: (mode: EmailMode) => api.setEmailMode(mode),
    onSuccess: () => { setError(""); qc.invalidateQueries({ queryKey: ["me"] }); },
    onError: (e: Error) => setError(e.message),
  });
  return (
    <fieldset className="space-y-3 rounded-panel border border-outline-variant bg-surface-container-lowest p-4 " disabled={save.isPending}>
      <legend className="sr-only">Email notifications</legend>
      <h2 className="font-medium">Email notifications</h2>
      <p className="text-sm text-slate-600">Sent to <strong>{user?.email}</strong>. Only updates after you turn this on are emailed.</p>
      {!email.available && <p role="status" className="rounded-md bg-amber-50 p-2 text-sm text-amber-800">Email is not set up on this server yet, so it cannot be turned on. An admin can enable it (see the operations guide).</p>}
      <div className="space-y-2" role="radiogroup" aria-label="Email notification mode">
        {MODES.map((m) => (
          <label key={m.value} className={`flex cursor-pointer items-start gap-3 rounded-md p-2 ring-1 ${email.mode === m.value ? "bg-indigo-50 ring-indigo-300" : "ring-slate-200"} ${!email.available && m.value !== "off" ? "opacity-50" : ""}`}>
            <input type="radio" name="email-mode" className="mt-1" checked={email.mode === m.value} disabled={!email.available && m.value !== "off"} onChange={() => save.mutate(m.value)} />
            <span><span className="font-medium">{m.label}</span><br /><span className="text-sm text-slate-600">{m.help}</span></span>
          </label>
        ))}
      </div>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </fieldset>
  );
}

function HelpCard() {
  const { onboarding } = useAuth();
  const { wid = "" } = useParams();
  const { workspaces } = useAuth();
  const qc = useQueryClient();
  const guest = workspaces.find((w) => w.id === wid)?.role === "guest";
  const show = useMutation({ mutationFn: () => api.setOnboarding({ checklistHidden: false }), onSuccess: () => qc.invalidateQueries({ queryKey: ["me"] }) });
  return (
    <div className="space-y-2 rounded-panel border border-outline-variant bg-surface-container-lowest p-4 ">
      <h2 className="font-medium">Help</h2>
      <p className="text-sm text-slate-600">New here, or need a reminder of how things fit together?</p>
      <div className="flex flex-wrap gap-2">
        <button className="btn-ghost ring-1 ring-slate-300" onClick={() => window.dispatchEvent(new Event("teampm:tour"))}>Replay the welcome tour</button>
        {!guest && onboarding.checklistHidden && <button className="btn-ghost ring-1 ring-slate-300" disabled={show.isPending} onClick={() => show.mutate()}>Show the getting-started checklist</button>}
      </div>
    </div>
  );
}

export default function AccountPage() {
  const { user, signOut, signIn } = useAuth();
  const [form, setForm] = useState({ currentPassword: "", newPassword: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      const r = await api.changePassword(form);
      await signIn(r.token); // the old session ended when the password changed; this device carries on with the new one
      setForm({ currentPassword: "", newPassword: "" });
      setMsg({ ok: true, text: "Password updated. You were signed out of every other device." });
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally { setBusy(false); }
  }

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title="Account" />
      <div className="max-w-md space-y-4 p-3 sm:p-5">
        <div className="flex items-center gap-3 rounded-panel border border-outline-variant bg-surface-container-lowest p-4">
          <Avatar name={user?.name ?? "?"} size="md" />
          <div className="min-w-0"><div className="truncate text-sm font-medium">{user?.name}</div><div className="truncate text-xs text-on-surface-variant">{user?.email}</div></div>
        </div>
        <EmailSettings />
        <HelpCard />
        <form onSubmit={submit} className="space-y-3 rounded-panel border border-outline-variant bg-surface-container-lowest p-4 ">
          <h2 className="font-medium">Change password</h2>
          <label className="block text-sm">Current password
            <input className="input mt-1" type="password" required autoComplete="current-password" value={form.currentPassword}
              onChange={(e) => setForm({ ...form, currentPassword: e.target.value })} />
          </label>
          <label className="block text-sm">New password
            <input className="input mt-1" type="password" required minLength={8} autoComplete="new-password" value={form.newPassword}
              onChange={(e) => setForm({ ...form, newPassword: e.target.value })} />
            <span className="text-xs text-slate-500">At least 8 characters</span>
          </label>
          {msg && <p role={msg.ok ? "status" : "alert"} className={`text-sm ${msg.ok ? "text-green-700" : "text-red-600"}`}>{msg.text}</p>}
          <button className="btn-primary" disabled={busy}>Update password</button>
        </form>
        <div className="flex items-center gap-4 text-sm">
          <a className="font-medium text-secondary hover:underline" href={FEEDBACK_URL} target="_blank" rel="noreferrer noopener">Send feedback or report a bug</a>
          <button className="btn-ghost" onClick={signOut}>Sign out</button>
          <button className="btn-ghost" onClick={async () => { if (confirm("Sign out of every device, including this one?")) { try { await api.signOutEverywhere(); } finally { signOut(); } } }}>Sign out of all devices</button>
        </div>
      </div>
    </div>
  );
}
