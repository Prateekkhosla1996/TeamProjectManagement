import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { Brand } from "../components/shared";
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
  // An emailed invite knows who it was sent to: show whose workspace it is and fill in their details.
  const preview = useQuery({ queryKey: ["invite-preview", invite], queryFn: () => api.invitePreview(invite!), enabled: mode === "register" && !!invite, retry: false });
  const lockedEmail = preview.data?.email ?? null;
  useEffect(() => {
    const d = preview.data;
    if (d) setForm((f) => ({ ...f, email: d.email ?? f.email, name: f.name || d.name || "" }));
  }, [preview.data]);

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
      <div className="auth-bg flex min-h-dvh flex-col items-center justify-center gap-6 p-4 sm:p-6"><Brand />
        <form onSubmit={verify} className="card w-full max-w-sm space-y-4 p-6">
          <div className="space-y-1"><span className="block text-label-sm uppercase tracking-wider text-secondary">Step 2 of 2</span><h1 className="text-headline-lg text-on-surface">Check your email</h1></div>
          <p className="text-sm text-on-surface-variant">
            We sent a 6-digit code to <strong>{step.email}</strong>. It expires in {step.expiresInMinutes} minutes.
            {mode === "register" && " Your account is created once you enter it."}
          </p>
          <label className="block text-xs font-medium text-on-surface">Code
            <input className="input mt-1 text-center font-mono !text-2xl font-semibold tracking-[0.5em] tabular-nums pointer-coarse:min-h-12" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}"
              maxLength={6} required autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} aria-label="6-digit code" />
          </label>
          {error && <p role="alert" className="rounded-md bg-error-container px-2 py-1.5 text-sm text-on-error-container">{error}</p>}
          {note && <p role="status" className="rounded-md bg-success-container px-2 py-1.5 text-sm text-on-success-container">{note}</p>}
          <button className="btn-primary w-full" disabled={busy || code.length !== 6}>{busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}</button>
          <div className="flex items-center justify-between text-sm">
            <button type="button" className="font-medium text-secondary hover:underline disabled:font-normal disabled:text-on-surface-variant disabled:no-underline tabular-nums pointer-coarse:min-h-11" disabled={busy || cooldown > 0} onClick={resend}>
              {cooldown > 0 ? `Send a new code (${cooldown}s)` : "Send a new code"}
            </button>
            <button type="button" className="font-medium text-on-surface hover:underline pointer-coarse:min-h-11" onClick={() => { setStep(null); setError(""); setNote(""); }}>Start again</button>
          </div>
          <p className="text-xs text-slate-500">Check your spam folder if it does not arrive. Never share this code with anyone.</p>
        </form>
      </div>
    );
  }

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  return (
    <div className="auth-bg flex min-h-dvh flex-col items-center justify-center gap-6 p-4 sm:p-6"><Brand />
      <form onSubmit={submit} className="card w-full max-w-sm space-y-4 p-6">
        {cfg.data?.otp && <span className="block text-label-sm uppercase tracking-wider text-secondary">Step 1 of 2</span>}
        <h1 className="!mt-1 text-headline-lg text-on-surface">{mode === "login" ? "Sign in" : invite ? (preview.data ? `Join ${preview.data.workspaceName}` : "Join your team") : "Create your workspace"}</h1>
        {preview.data && (
          <p className="text-sm text-on-surface-variant">{preview.data.invitedBy} added you as {preview.data.role === "admin" ? "an admin" : `a ${preview.data.role}`}. Set a password to finish creating your account.</p>
        )}
        {preview.isError && <p role="alert" className="rounded-md bg-error-container px-2 py-1.5 text-sm text-on-error-container">{(preview.error as Error).message}. Ask whoever invited you for a new one.</p>}
        {mode === "register" && (
          <label className="block text-xs font-medium text-on-surface">Name
            <input className="input mt-1" required value={form.name} onChange={set("name")} autoComplete="name" />
          </label>
        )}
        <label className="block text-xs font-medium text-on-surface">Email
          <input className="input mt-1 read-only:bg-surface-container-low read-only:text-on-surface-variant" type="email" required value={form.email} onChange={set("email")} autoComplete="email"
            readOnly={mode === "register" && !!lockedEmail} placeholder={domains.length ? `you@${domains[0]}` : undefined} />
          {mode === "register" && lockedEmail ? <span className="text-xs text-slate-500">This invite is for this address.</span> : domains.length > 0 && <span className="text-xs text-slate-500">Use your {domains.map((d) => `@${d}`).join(" or ")} email address</span>}
        </label>
        <label className="block text-xs font-medium text-on-surface">Password
          <input className="input mt-1" type="password" required minLength={mode === "register" ? 8 : 1} value={form.password}
            onChange={set("password")} autoComplete={mode === "login" ? "current-password" : "new-password"} />
          {mode === "register" && <span className="text-xs text-slate-500">At least 8 characters</span>}
        </label>
        {mode === "login" && <div className="-mt-2 text-right text-sm"><Link className="font-medium text-secondary hover:underline" to="/forgot-password">Forgot your password?</Link></div>}
        {error && <p role="alert" className="rounded-md bg-error-container px-2 py-1.5 text-sm text-on-error-container">{error}</p>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}</button>
        <p className="text-center text-sm text-slate-500">
          {mode === "login"
            ? <>New here? <Link className="font-medium text-secondary hover:underline" to={invite ? `/register?invite=${invite}` : "/register"}>Create an account</Link></>
            : <>Already have an account? <Link className="font-medium text-secondary hover:underline" to="/login">Sign in</Link></>}
        </p>
      </form>
    </div>
  );
}
