import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Brand } from "../components/shared";
import { api } from "../api";
import { useAuth } from "../auth";

export default function ResetPasswordPage() {
  const { signIn } = useAuth();
  const nav = useNavigate();
  const [token, setToken] = useState("");
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // Take the token out of the address bar straight away so it is not left in history or shared by accident.
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("token") ?? "";
    setToken(t);
    if (t) window.history.replaceState({}, "", window.location.pathname);
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (pw !== again) { setError("The two passwords do not match."); return; }
    setBusy(true);
    try {
      const r = await api.reset(token, pw);
      await signIn(r.token);
      nav("/", { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally { setBusy(false); }
  }

  return (
    <div className="auth-bg flex min-h-dvh flex-col items-center justify-center gap-6 p-4 sm:p-6"><Brand />
      <div className="card w-full max-w-sm space-y-4 p-6">
        <h1 className="text-headline-lg text-on-surface">Choose a new password</h1>
        {!token ? (
          <div role="alert" className="space-y-3 text-sm text-slate-700">
            <p>This page needs a reset link. Open the link from your email, or ask an admin for a new one.</p>
            <p><Link className="font-medium text-secondary hover:underline" to="/forgot-password">Request a reset link</Link></p>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <label className="block text-sm">New password
              <input className="input mt-1" type="password" required minLength={8} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
              <span className="text-xs text-slate-500">At least 8 characters</span>
            </label>
            <label className="block text-sm">Type it again
              <input className="input mt-1" type="password" required minLength={8} autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
            </label>
            {error && (
              <p role="alert" className="rounded-md bg-error-container px-2 py-1.5 text-sm text-on-error-container">
                {error} {/invalid or has expired/i.test(error) && <Link className="underline" to="/forgot-password">Request a new link</Link>}
              </p>
            )}
            <button className="btn-primary w-full" disabled={busy}>{busy ? "Saving…" : "Set password and sign in"}</button>
            <p className="text-xs text-slate-500">Setting a new password signs you out everywhere else.</p>
          </form>
        )}
      </div>
    </div>
  );
}
