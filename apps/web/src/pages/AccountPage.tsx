import { useState, type FormEvent } from "react";
import { api } from "../api";
import { useAuth } from "../auth";

export const FEEDBACK_URL = "https://github.com/Prateekkhosla1996/TeamProjectManagement/issues/new";

export default function AccountPage() {
  const { user, signOut } = useAuth();
  const [form, setForm] = useState({ currentPassword: "", newPassword: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      await api.changePassword(form);
      setForm({ currentPassword: "", newPassword: "" });
      setMsg({ ok: true, text: "Password updated." });
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally { setBusy(false); }
  }

  return (
    <div className="h-full overflow-y-auto p-6">
      <h1 className="mb-4 text-xl font-semibold">Account</h1>
      <div className="max-w-md space-y-6">
        <div className="rounded-lg bg-white p-4 ring-1 ring-slate-200">
          <div className="font-medium">{user?.name}</div>
          <div className="text-sm text-slate-500">{user?.email}</div>
        </div>
        <form onSubmit={submit} className="space-y-3 rounded-lg bg-white p-4 ring-1 ring-slate-200">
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
          <a className="text-indigo-600 hover:underline" href={FEEDBACK_URL} target="_blank" rel="noreferrer noopener">Send feedback or report a bug</a>
          <button className="btn-ghost" onClick={signOut}>Sign out</button>
        </div>
      </div>
    </div>
  );
}
