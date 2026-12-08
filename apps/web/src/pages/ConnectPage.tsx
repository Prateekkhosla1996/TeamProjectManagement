import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { useAuth } from "../auth";
import { Brand, Icon } from "../components/shared";

/** Where a half-finished connection waits while the person signs in. Session storage: this tab only. */
export const PENDING_CONNECT = "teampm.connect";

/**
 * "Allow Claude to use Team PM?" — the approval step of the Claude connector (OAuth).
 * The server sends the browser here as /connect#<handle>; the handle is bound to this browser by a cookie and works once.
 */
export default function ConnectPage() {
  const { signedIn, user } = useAuth();
  const [handle] = useState(() => {
    const fromHash = decodeURIComponent(location.hash.slice(1));
    if (fromHash) {
      sessionStorage.setItem(PENDING_CONNECT, fromHash);
      history.replaceState(null, "", "/connect"); // keep the handle out of history and screenshots
    }
    return fromHash || sessionStorage.getItem(PENDING_CONNECT) || "";
  });
  const [write, setWrite] = useState(false);
  const details = useQuery({ queryKey: ["connect", handle], queryFn: () => api.connectDetails(handle), enabled: signedIn && !!handle, retry: false });
  const decide = useMutation({
    mutationFn: (allow: boolean) => api.connectDecide({ handle, allow, write }),
    onSuccess: (r) => { sessionStorage.removeItem(PENDING_CONNECT); location.assign(r.redirectTo); },
  });
  useEffect(() => { if (details.isError) sessionStorage.removeItem(PENDING_CONNECT); }, [details.isError]);

  if (!signedIn) return <Navigate to="/login" replace />;
  const d = details.data;
  const error = (details.error as Error | null)?.message ?? (decide.error as Error | null)?.message ?? (!handle ? "There is nothing to connect. Start connecting from Claude." : "");

  return (
    <div className="grid min-h-screen place-items-center bg-surface p-4">
      <div className="w-full max-w-md">
        <div className="mb-4 flex justify-center"><Brand /></div>
        <div className="card p-5">
          {error ? (
            <>
              <h1 className="mb-2 text-headline-md text-on-surface">Can't connect</h1>
              <p role="alert" className="text-sm text-on-surface-variant">{error}</p>
              <a className="btn-secondary mt-4" href="/">Go to Team PM</a>
            </>
          ) : !d ? <p className="text-on-surface-variant">Loading…</p> : (
            <>
              <h1 className="text-headline-md text-on-surface">Allow <span className="break-words">{d.clientName}</span> to use Team PM?</h1>
              <p className="mt-1 text-sm text-on-surface-variant">It will act as <strong className="font-medium text-on-surface">{user?.name}</strong>, with your permissions in every workspace you belong to.</p>
              <dl className="mt-4 space-y-2 rounded-panel bg-surface-container-low p-3 text-sm">
                <div><dt className="inline text-on-surface-variant">Access goes to: </dt><dd className="inline font-medium text-on-surface break-all">{d.redirectHost}</dd></div>
                <div className="text-on-surface-variant">{d.clientDomain
                  ? <>Published by <strong className="font-medium text-on-surface">{d.clientDomain}</strong>.</>
                  : "This app gave its own name; Team PM cannot verify it. Continue only if you just started connecting from it."}</div>
              </dl>
              {d.loopback && (
                <p className="mt-3 flex gap-2 rounded-panel bg-warning-container p-3 text-sm text-on-warning-container">
                  <Icon name="warning" className="mt-0.5 shrink-0" /><span>This sends access to an app on your own computer. Continue only if you just started connecting from it.</span>
                </p>
              )}
              <fieldset className="mt-4">
                <legend className="mb-2 text-label-md text-on-surface-variant">What may it do?</legend>
                <label className="mb-2 flex gap-2 rounded-panel border border-outline-variant p-3 text-sm has-[:checked]:border-secondary">
                  <input type="radio" name="access" className="mt-0.5 accent-secondary" checked={!write} onChange={() => setWrite(false)} />
                  <span><strong className="font-medium text-on-surface">Read only</strong><br /><span className="text-on-surface-variant">See workspaces, lists, tasks, comments, members and the dashboard.</span></span>
                </label>
                <label className="flex gap-2 rounded-panel border border-outline-variant p-3 text-sm has-[:checked]:border-secondary">
                  <input type="radio" name="access" className="mt-0.5 accent-secondary" checked={write} onChange={() => setWrite(true)} />
                  <span><strong className="font-medium text-on-surface">Read and change</strong><br /><span className="text-on-surface-variant">Also create and update tasks and add comments, as you. It cannot delete anything or change settings.</span></span>
                </label>
              </fieldset>
              <div className="mt-5 flex gap-2">
                <button className="btn-primary" disabled={decide.isPending} onClick={() => decide.mutate(true)}>Allow</button>
                <button className="btn-secondary" disabled={decide.isPending} onClick={() => decide.mutate(false)}>Deny</button>
              </div>
              <p className="mt-4 text-xs text-on-surface-variant">You can disconnect it at any time under Account, Connected apps. Signing out of all devices or changing your password also disconnects it.</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
