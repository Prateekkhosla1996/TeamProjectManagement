import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { domainPolicyMessage, emailDomainAllowed } from "@team-pm/shared";
import { api } from "../api";
import { useAuth } from "../auth";

export default function AuthPage({ mode }: { mode: "login" | "register" }) {
  const { signIn, signedIn } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const invite = params.get("invite") ?? undefined;
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const cfg = useQuery({ queryKey: ["auth-config"], queryFn: api.authConfig, staleTime: 5 * 60_000 });
  const domains = cfg.data?.allowedDomains ?? [];

  if (signedIn) return <Navigate to="/" replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (!emailDomainAllowed(form.email.trim().toLowerCase(), domains)) { setError(domainPolicyMessage(domains)); return; }
    setBusy(true);
    try {
      const res = mode === "register"
        ? await api.register({ ...form, inviteToken: invite })
        : await api.login({ email: form.email, password: form.password });
      await signIn(res.token);
      nav("/", { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  return (
    <div className="grid min-h-screen place-items-center p-4">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-xl bg-white p-6 shadow-sm ring-1 ring-slate-200">
        <h1 className="text-xl font-semibold">{mode === "login" ? "Sign in" : invite ? "Join your team" : "Create your workspace"}</h1>
        {mode === "register" && (
          <label className="block text-sm">Name
            <input className="input mt-1" required value={form.name} onChange={set("name")} autoComplete="name" />
          </label>
        )}
        <label className="block text-sm">Email
          <input className="input mt-1" type="email" required value={form.email} onChange={set("email")} autoComplete="email"
            placeholder={domains.length ? `you@${domains[0]}` : undefined} />
          {domains.length > 0 && <span className="text-xs text-slate-500">Use your {domains.map((d) => `@${d}`).join(" or ")} email address</span>}
        </label>
        <label className="block text-sm">Password
          <input className="input mt-1" type="password" required minLength={mode === "register" ? 8 : 1} value={form.password}
            onChange={set("password")} autoComplete={mode === "login" ? "current-password" : "new-password"} />
          {mode === "register" && <span className="text-xs text-slate-500">At least 8 characters</span>}
        </label>
        {mode === "login" && <div className="-mt-2 text-right text-sm"><Link className="text-indigo-600" to="/forgot-password">Forgot your password?</Link></div>}
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}</button>
        <p className="text-center text-sm text-slate-500">
          {mode === "login"
            ? <>New here? <Link className="text-indigo-600" to={invite ? `/register?invite=${invite}` : "/register"}>Create an account</Link></>
            : <>Already have an account? <Link className="text-indigo-600" to="/login">Sign in</Link></>}
        </p>
      </form>
    </div>
  );
}
