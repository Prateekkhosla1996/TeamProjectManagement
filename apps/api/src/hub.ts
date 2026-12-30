import { DurableObject } from "cloudflare:workers";
import type { LiveEvent } from "./live";

interface Meta { userId: string; role: string; spaces: string[]; at?: number }

const MAX_SOCKETS_PER_USER = 6;

/**
 * One instance per workspace. Browsers hold a WebSocket open to it, and the API publishes a small hint after every
 * write. It uses the hibernation API, so an idle workspace costs nothing and "ping" is answered without waking it.
 * It is reachable only through the Worker's binding; every connection is authenticated and authorised before it gets here.
 */
export class WorkspaceHub extends DurableObject {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/connect") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
      const meta = JSON.parse(request.headers.get("X-Meta") ?? "null") as Meta | null;
      if (!meta?.userId) return new Response("Bad request", { status: 400 });

      // A person can have a few tabs open; beyond that the oldest connections are closed.
      // getWebSockets() makes no promise about order, so sort by the connection time we recorded.
      const mine = this.ctx.getWebSockets()
        .map((w) => ({ w, m: w.deserializeAttachment() as Meta | null }))
        .filter((x) => x.m?.userId === meta.userId)
        .sort((a, b) => (a.m?.at ?? 0) - (b.m?.at ?? 0));
      for (const old of mine.slice(0, Math.max(0, mine.length - (MAX_SOCKETS_PER_USER - 1)))) { try { old.w.close(1008, "Too many connections"); } catch { /* already closed */ } }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ ...meta, at: Date.now() });
      server.send(JSON.stringify({ hello: true }));
      return new Response(null, { status: 101, webSocket: client, headers: { "Sec-WebSocket-Protocol": "bearer" } });
    }

    // Someone's access changed or their sessions ended: close their connections (they reconnect if still allowed).
    if (url.pathname === "/drop" && request.method === "POST") {
      const { userId } = (await request.json()) as { userId: string };
      for (const ws of this.ctx.getWebSockets()) {
        if ((ws.deserializeAttachment() as Meta | null)?.userId !== userId) continue;
        ws.serializeAttachment(null); // nothing more is sent to it, even while it is closing
        try { ws.close(1008, "Access changed"); } catch { /* already closed */ }
      }
      return new Response("ok");
    }

    if (url.pathname === "/publish" && request.method === "POST") {
      const ev = (await request.json()) as LiveEvent;
      const text = JSON.stringify(ev);
      for (const ws of this.ctx.getWebSockets()) {
        const m = ws.deserializeAttachment() as Meta | null;
        if (!m) continue;
        // Guests only hear about spaces shared with them; if we do not know the space, they hear nothing.
        if (m.role === "guest" && !(ev.space && m.spaces.includes(ev.space))) continue;
        try { ws.send(text); } catch { /* the socket is closing; it will be cleaned up */ }
      }
      return new Response("ok");
    }
    return new Response("Not found", { status: 404 });
  }

  webSocketMessage(): void { /* clients only send "ping", which is auto-answered; anything else is ignored */ }
  webSocketClose(ws: WebSocket, code: number): void { try { ws.close(code === 1005 ? 1000 : code); } catch { /* already closed */ } }
  webSocketError(ws: WebSocket): void { try { ws.close(1011, "error"); } catch { /* already closed */ } }
}
