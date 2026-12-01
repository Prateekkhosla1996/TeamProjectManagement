import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { domainPolicyMessage, emailDomainAllowed } from "@team-pm/shared";
import { api } from "../api";

export default function ForgotPasswordPage() {
  const cfg = useQuery({ queryKey: ["auth-config"], queryFn: api.authConfig, staleTime: 5 * 60_000 });
  const domains = cfg.data?.allowedDomains ?? [];
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    const addr = email.trim().toLowerCase();
    if (!emailDomainAllowed(addr, domains)) { setError(domainPolicyMessage(domains)); return; }
    setState("sending");
    try { await api.forgot(addr); setState("sent"); }
    catch (err) { setError((err as Error).message); setState("idle"); }
  }

  const emailOff = cfg.data && !cfg.data.passwordResetByEmail;
  return (
    <div className="grid min-h-screen place-items-center p-4">
      <div className="w-full max-w-sm space-y-4 rounded-xl bg-white p-6 shadow-sm ring-1 ring-slate-200">
        <h1 className="text-xl font-semibold">Reset your password</h1>
        {state === "sent" ? (
          <div role="status" className="space-y-3 text-sm text-slate-700">
            <p>If an account exists for <strong>{email.trim()}</strong>, we have sent it a link to choose a new password. The link works once and expires in 1 hour.</p>
            <p className="text-slate-500">Nothing arrived? Check your spam folder, or ask a workspace admin for a reset link.</p>
          </div>
        ) : emailOff ? (
          <div role="status" className="space-y-3 text-sm text-slate-700">
            <p>Resetting by email is not set up on this server yet.</p>
            <p>Ask a workspace admin to create a one-time reset link for you (Members, then Reset password). They send it to you, and you choose a new password with it.</p>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <p className="text-sm text-slate-600">Enter your work email and we will send you a link to choose a new password.</p>
            <label className="block text-sm">Email
              <input className="input mt-1" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)}
                placeholder={domains.length ? `you@${domains[0]}` : undefined} />
            </label>
            {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
            <button className="btn-primary w-full" disabled={state === "sending"}>{state === "sending" ? "Sending…" : "Send reset link"}</button>
          </form>
        )}
        <p className="text-center text-sm"><Link className="text-indigo-600" to="/login">Back to sign in</Link></p>
      </div>
    </div>
  );
}
