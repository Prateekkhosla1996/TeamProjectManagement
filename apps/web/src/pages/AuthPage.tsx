import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { domainPolicyMessage, emailDomainAllowed, type OtpChallenge } from "@team-pm/shared";
import { api, needsCode } from "../api";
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

  // Set once the server has emailed a code; the screen then asks for it instead of the form.
  const [step, setStep] = useState<OtpChallenge | null>(null);
  const [code, setCode] = useState("");
  const [note, setNote] = useState("");
  const [cooldown, setCooldown] = useState(0);
  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  async function finish(res: { token: string }) {
    await signIn(res.token);
    nav("/", { replace: true });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (!emailDomainAllowed(form.email.trim().toLowerCase(), domains)) { setError(domainPolicyMessage(domains)); return; }
    setBusy(true);
    try {
      const res = mode === "register"
        ? await api.register({ ...form, inviteToken: invite })
        : await api.login({ email: form.email, password: form.password });
      if (needsCode(res)) { setStep(res); setCode(""); setNote(""); setCooldown(30); return; }
      await finish(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    if (!step) return;
    setError(""); setNote(""); setBusy(true);
    try {
      await finish(await api.verifyCode(step.challenge, code.trim()));
    } catch (err) {
      setError((err as Error).message);
      setCode("");
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    if (!step) return;
    setError(""); setNote(""); setBusy(true);
    try {
      await api.resendCode(step.challenge);
      setNote("A new code is on its way."); setCooldown(30); setCode("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (signedIn) return <Navigate to="/" replace />;

  if (step) {
    return (
      <div className="grid min-h-screen place-items-center p-4">
        <form onSubmit={verify} className="w-full max-w-sm space-y-4 rounded-xl bg-white p-6 shadow-sm ring-1 ring-slate-200">
          <h1 className="text-xl font-semibold">Check your email</h1>
          <p className="text-sm text-slate-600">
            We sent a 6-digit code to <strong>{step.email}</strong>. It expires in {step.expiresInMinutes} minutes.
            {mode === "register" && " Your account is created once you enter it."}
          </p>
          <label className="block text-sm">Code
            <input className="input mt-1 text-center text-2xl font-semibold tracking-[0.5em] pointer-coarse:min-h-12" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}"
              maxLength={6} required autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} aria-label="6-digit code" />
          </label>
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
          {note && <p role="status" className="text-sm text-emerald-700">{note}</p>}
          <button className="btn-primary w-full" disabled={busy || code.length !== 6}>{busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}</button>
          <div className="flex items-center justify-between text-sm">
            <button type="button" className="text-indigo-600 disabled:text-slate-400 pointer-coarse:min-h-11" disabled={busy || cooldown > 0} onClick={resend}>
              {cooldown > 0 ? `Send a new code (${cooldown}s)` : "Send a new code"}
            </button>
            <button type="button" className="text-slate-500 pointer-coarse:min-h-11" onClick={() => { setStep(null); setError(""); setNote(""); }}>Start again</button>
          </div>
          <p className="text-xs text-slate-500">Check your spam folder if it does not arrive. Never share this code with anyone.</p>
        </form>
      </div>
    );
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
