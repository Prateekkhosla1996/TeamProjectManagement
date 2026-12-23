import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getToken } from "./api";
import { createRefreshQueue } from "./refreshQueue";

export type LiveStatus = "connecting" | "live" | "offline";
type Group = "content" | "tree" | "members" | "docs" | "inbox" | "tags";

/** Which cached queries each kind of change makes stale. Only the ones currently on screen actually refetch. */
const QUERY_KEYS: Record<Group, string[]> = {
  // The inbox and tag list are not reloaded on every edit: the server says separately when they change.
  content: ["list", "task", "comments", "time", "activity", "my-tasks", "dashboard", "timer"],
  inbox: ["notifications"],
  tags: ["tags"],
  tree: ["tree"],
  members: ["members", "guest-access", "invites", "me"],
  docs: ["docs", "doc"],
};
const ALL: Group[] = ["content", "tree", "members", "docs", "inbox", "tags"];
const LIVE_KEYS = new Set(Object.values(QUERY_KEYS).flat());
/** Queries kept current by live updates, so they need no reload just because the tab was opened again. */
export const isLiveQuery = (key: readonly unknown[]) => LIVE_KEYS.has(String(key[0]));
/** Opening the tab again reloads everything at most this often, for the few changes no hint is sent for (such as reminders). */
const FULL_REFRESH_MS = 5 * 60_000;
const PING_EVERY_MS = 25_000;
const PONG_WITHIN_MS = 10_000;
const FALLBACK_POLL_MS = 30_000;

/**
 * Keeps this workspace's screens up to date. The server sends tiny "something changed" hints over a WebSocket; we mark the
 * matching queries stale and the screen refetches through the normal permission-checked API. If the connection drops we
 * reconnect with backoff, catch up on reconnect, and poll gently in the meantime, so the app always works without it.
 */
export function useLiveUpdates(workspaceId: string | undefined, enabled: boolean): LiveStatus {
  const qc = useQueryClient();
  const [status, setStatus] = useState<LiveStatus>("connecting");

  useEffect(() => {
    if (!workspaceId || !enabled || typeof WebSocket === "undefined") return;
    let ws: WebSocket | null = null;
    let stopped = false;
    let attempt = 0;
    let everConnected = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let ping: ReturnType<typeof setInterval> | undefined;
    let pong: ReturnType<typeof setTimeout> | undefined;
    let fallback: ReturnType<typeof setInterval> | undefined;
    let lastFull = Date.now(); // the page has just loaded everything

    // Changes arrive in bursts: refresh once per burst, and not at all while nobody is looking at this tab.
    const queue = createRefreshQueue<Group>({
      isVisible: () => document.visibilityState === "visible",
      run: (groups) => {
        if (ALL.every((g) => groups.includes(g))) lastFull = Date.now();
        new Set(groups.flatMap((g) => QUERY_KEYS[g])).forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      },
    });
    const refresh = queue.add;
    const clearBeat = () => { clearInterval(ping); clearTimeout(pong); ping = undefined; pong = undefined; };
    const stopFallback = () => { clearInterval(fallback); fallback = undefined; };

    const beat = (socket: WebSocket) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      socket.send("ping");
      clearTimeout(pong);
      pong = setTimeout(() => socket.close(), PONG_WITHIN_MS); // no answer: assume the connection is dead
    };

    const connect = () => {
      const token = getToken();
      if (stopped || !token) return;
      setStatus(everConnected ? "offline" : "connecting");
      const scheme = location.protocol === "https:" ? "wss" : "ws";
      const socket = new WebSocket(`${scheme}://${location.host}/api/workspaces/${workspaceId}/live`, ["bearer", token]);
      ws = socket;
      socket.onopen = () => {
        attempt = 0;
        setStatus("live");
        stopFallback();
        if (everConnected) refresh(ALL); // catch up on anything missed while disconnected
        everConnected = true;
        clearBeat();
        ping = setInterval(() => beat(socket), PING_EVERY_MS);
      };
      socket.onmessage = (e) => {
        if (e.data === "pong") { clearTimeout(pong); return; }
        try {
          const msg = JSON.parse(e.data as string);
          if (Array.isArray(msg.g)) refresh(msg.g.filter((g: string): g is Group => g in QUERY_KEYS));
        } catch { /* ignore anything we do not understand */ }
      };
      socket.onerror = () => socket.close();
      socket.onclose = () => {
        clearBeat();
        if (stopped || ws !== socket) return;
        setStatus("offline");
        if (!fallback) fallback = setInterval(() => refresh(ALL), FALLBACK_POLL_MS);
        const delay = Math.min(30_000, 1000 * 2 ** attempt) + Math.random() * 500;
        attempt++;
        retry = setTimeout(connect, delay);
      };
    };

    // The tab is visible again: load what changed meanwhile. Everything is reloaded only if hints may have been missed
    // (not connected) or it has been a while. A connection that died unnoticed (sleep) fails the ping and catches up on reconnect.
    const onVisible = () => {
      if (document.visibilityState !== "visible" || stopped) return;
      const connected = ws?.readyState === WebSocket.OPEN;
      if (!connected || Date.now() - lastFull > FULL_REFRESH_MS) refresh(ALL);
      queue.flush();
      if (connected) beat(ws!);
      if (!ws || ws.readyState === WebSocket.CLOSED) { clearTimeout(retry); attempt = 0; connect(); }
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);

    connect();
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
      clearTimeout(retry); queue.stop(); clearBeat(); stopFallback();
      const s = ws; ws = null;
      if (s) { s.onclose = null; s.onerror = null; s.onmessage = null; try { s.close(); } catch { /* already closed */ } }
      // Nothing keeps this workspace's data current from here on, so it must reload the next time it is shown.
      LIVE_KEYS.forEach((k) => qc.invalidateQueries({ queryKey: [k], refetchType: "none" }));
    };
  }, [workspaceId, enabled, qc]);

  return status;
}
