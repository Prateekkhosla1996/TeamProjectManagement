import { useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { EmailMode } from "@team-pm/shared";
import { api } from "../api";
import { pushState, turnOff, turnOn } from "../push";
import { Avatar, Icon, PageHeader, timeAgo, SectionTitle } from "../components/shared";
import { setThemePref, useTheme, type ThemePref } from "../theme";
import type { IconName } from "../icons";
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
    <fieldset className="space-y-3 card p-4 " disabled={save.isPending}>
      <legend className="sr-only">Email notifications</legend>
      <SectionTitle icon="mail" title="Email notifications" />
      <p className="text-sm text-slate-600">Sent to <strong>{user?.email}</strong>. Only updates after you turn this on are emailed.</p>
      {!email.available && <p role="status" className="rounded-md bg-warning-container p-2 text-sm text-on-warning-container">Email is not set up on this server yet, so it cannot be turned on. An admin can enable it (see the operations guide).</p>}
      <div className="space-y-2" role="radiogroup" aria-label="Email notification mode">
        {MODES.map((m) => (
          <label key={m.value} className={`flex cursor-pointer items-start gap-3 rounded-md p-2 ring-1 transition-colors ${email.mode === m.value ? "bg-secondary-container/60 ring-secondary/30" : "ring-outline-variant hover:bg-surface-container-low"} ${!email.available && m.value !== "off" ? "opacity-50" : ""}`}>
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
    <div className="space-y-2 card p-4 ">
      <SectionTitle icon="help" title="Help" />
      <p className="text-sm text-slate-600">New here, or need a reminder of how things fit together?</p>
      <div className="flex flex-wrap gap-2">
        <button className="btn-secondary" onClick={() => window.dispatchEvent(new Event("teampm:tour"))}>Replay the welcome tour</button>
        {!guest && onboarding.checklistHidden && <button className="btn-secondary" disabled={show.isPending} onClick={() => show.mutate()}>Show the getting-started checklist</button>}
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
      <PageHeader title="Account" icon="person" />
      <div className="max-w-md space-y-4 p-3 sm:p-5">
        <div className="flex items-center gap-3 card p-4">
          <Avatar name={user?.name ?? "?"} size="md" />
          <div className="min-w-0"><div className="truncate text-sm font-medium">{user?.name}</div><div className="truncate text-xs text-on-surface-variant">{user?.email}</div></div>
        </div>
        <Appearance />
        <PushSettings />
        <EmailSettings />
        <HelpCard />
        <ConnectedApps />
        <form onSubmit={submit} className="space-y-3 card p-4 ">
          <SectionTitle icon="key" title="Change password" />
          <label className="block text-sm">Current password
            <input className="input mt-1" type="password" required autoComplete="current-password" value={form.currentPassword}
              onChange={(e) => setForm({ ...form, currentPassword: e.target.value })} />
          </label>
          <label className="block text-sm">New password
            <input className="input mt-1" type="password" required minLength={8} autoComplete="new-password" value={form.newPassword}
              onChange={(e) => setForm({ ...form, newPassword: e.target.value })} />
            <span className="text-xs text-slate-500">At least 8 characters</span>
          </label>
          {msg && <p role={msg.ok ? "status" : "alert"} className={`text-sm ${msg.ok ? "text-on-success-container" : "text-red-600"}`}>{msg.text}</p>}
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

/** Apps connected through the Claude connector (OAuth), with a way to end each one. */
function ConnectedApps() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["connections"], queryFn: api.connections, retry: false });
  const end = useMutation({ mutationFn: api.disconnect, onSuccess: () => qc.invalidateQueries({ queryKey: ["connections"] }) });
  const mcpUrl = `${location.origin}/mcp`;
  return (
    <section className="card p-4">
      <SectionTitle icon="link" title="Connected apps" />
      <p className="mt-1 text-sm text-on-surface-variant">
        Use Team PM from Claude: in Claude, open Settings, Connectors, choose <strong className="font-medium text-on-surface">Add custom connector</strong> and paste this address, then sign in here and choose what it may do.
      </p>
      <div className="mt-2 flex gap-2">
        <input className="input font-mono text-xs" readOnly value={mcpUrl} onFocus={(e) => e.target.select()} aria-label="Connector address" />
        <button className="btn-secondary" onClick={() => navigator.clipboard.writeText(mcpUrl)}><Icon name="content_copy" />Copy</button>
      </div>
      {q.isError && <p className="mt-3 text-sm text-on-surface-variant">{(q.error as Error).message}</p>}
      {q.data && (q.data.connections.length === 0
        ? <p className="mt-3 text-sm text-on-surface-variant">No apps are connected.</p>
        : <ul className="mt-3 divide-y divide-outline-variant rounded-panel border border-outline-variant">
            {q.data.connections.map((c) => (
              <li key={c.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <Icon name="link" className="text-on-surface-variant" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-on-surface">{c.name}</span>
                  <span className="block text-xs text-on-surface-variant">{c.canChange ? "Read and change" : "Read only"} · connected {timeAgo(c.connectedAt)}</span>
                </span>
                <button className="btn-ghost" disabled={end.isPending} onClick={() => confirm(`Disconnect ${c.name}? It will stop working at once.`) && end.mutate(c.id)}><Icon name="link_off" />Disconnect</button>
              </li>
            ))}
          </ul>)}
    </section>
  );
}

/** Push notifications on this device: assignments, mentions and deadline reminders. */
function PushSettings() {
  const qc = useQueryClient();
  const state = useQuery({ queryKey: ["push-state"], queryFn: pushState, retry: false });
  const devices = useQuery({ queryKey: ["push-devices"], queryFn: api.pushDevices, retry: false });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["push-state"] }); qc.invalidateQueries({ queryKey: ["push-devices"] }); };
  async function run(fn: () => Promise<unknown>, ok?: string) {
    setBusy(true); setMsg(null);
    try { await fn(); if (ok) setMsg({ ok: true, text: ok }); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } finally { setBusy(false); refresh(); }
  }
  const s = state.data;
  return (
    <section className="card p-4">
      <SectionTitle icon="notifications_active" title="Push notifications" />
      <p className="mt-1 text-sm text-on-surface-variant">
        Get a notification on this device when a task is assigned to you or someone mentions you, and a reminder the day before a task is due, on the day, and if it becomes overdue.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {state.isLoading && <span className="text-sm text-on-surface-variant">Checking this device…</span>}
        {s === "on" && <>
          <span className="inline-flex items-center gap-1 text-sm font-medium text-on-success-container"><Icon name="check_circle" />On for this device</span>
          <button className="btn-secondary" disabled={busy} onClick={() => run(async () => { const r = await api.pushTest(); if (!r.sent) throw new Error("The test could not be delivered. Turn push off and on again."); }, "Test sent. It should appear in a few seconds.")}>Send a test</button>
          <button className="btn-ghost" disabled={busy} onClick={() => run(turnOff, "Push notifications are off for this device.")}>Turn off</button>
        </>}
        {s === "off" && <button className="btn-primary" disabled={busy} onClick={() => run(turnOn, "Push notifications are on for this device.")}><Icon name="notifications" />Turn on for this device</button>}
        {s === "denied" && <p className="text-sm text-on-surface-variant">Notifications are blocked for this site. Allow them in your browser's site settings (the icon left of the address), then reload this page.</p>}
        {s === "needs-install" && <p className="text-sm text-on-surface-variant">On iPhone and iPad, add Team PM to your Home Screen first: tap Share, then <strong className="font-medium text-on-surface">Add to Home Screen</strong>. Open it from there and turn push on here.</p>}
        {s === "unsupported" && <p className="text-sm text-on-surface-variant">This browser does not support push notifications.</p>}
        {s === "off-server" && <p className="text-sm text-on-surface-variant">Push notifications are not set up on this server yet.</p>}
        {state.isError && <p className="text-sm text-on-surface-variant">{(state.error as Error).message}</p>}
      </div>
      {msg && <p role={msg.ok ? "status" : "alert"} className={`mt-2 text-sm ${msg.ok ? "text-on-success-container" : "text-red-600"}`}>{msg.text}</p>}
      {!!devices.data?.devices.length && (
        <>
          <h3 className="mt-4 flex items-center gap-1.5 text-label-sm uppercase tracking-[0.08em] text-slate-500"><Icon name="devices" size={14} />Your devices with push on</h3>
          <ul className="mt-1 divide-y divide-outline-variant rounded-panel border border-outline-variant">
            {devices.data.devices.map((d) => (
              <li key={d.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <Icon name="notifications" className="text-on-surface-variant" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-on-surface">{d.device || "Device"}</span>
                  <span className="block text-xs text-on-surface-variant">turned on {timeAgo(d.createdAt)}{d.lastSentAt ? ` · last notified ${timeAgo(d.lastSentAt)}` : ""}</span>
                </span>
                <button className="btn-ghost" disabled={busy} onClick={() => run(() => api.pushUnsubscribe({ id: d.id }))}>Remove</button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function Appearance() {
  const { pref } = useTheme();
  const opts: { value: ThemePref; label: string; icon: IconName }[] = [
    { value: "light", label: "Light", icon: "light_mode" },
    { value: "dark", label: "Dark", icon: "dark_mode" },
    { value: "system", label: "Match device", icon: "contrast" },
  ];
  return (
    <section className="card p-4">
      <SectionTitle icon="palette" title="Appearance" hint="Saved on this device. Match device follows your computer or phone's light/dark setting." />
      <div role="radiogroup" aria-label="Theme" className="mt-3 grid grid-cols-3 gap-2">
        {opts.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={pref === o.value} onClick={() => setThemePref(o.value)}
            className={`flex flex-col items-center gap-1.5 rounded-lg px-2 py-3 text-sm ring-1 transition-colors ${pref === o.value ? "bg-secondary-container/60 font-medium text-on-surface ring-secondary/40" : "text-on-surface-variant ring-outline-variant hover:bg-surface-container-low hover:text-on-surface"}`}>
            <Icon name={o.icon} size={20} className={pref === o.value ? "text-secondary" : ""} />{o.label}
          </button>
        ))}
      </div>
    </section>
  );
}
