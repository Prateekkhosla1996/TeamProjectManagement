// Claude connector: approving and managing connections.
// Split out of index.ts; see index.ts for the order the parts are registered in.
import { param, rateLimit, parse, one } from "../core";
import type { AppCtx, Env, App } from "../core";
import { HTTPException } from "hono/http-exception";
import { sha256Hex } from "../reset";
import { connectConsentSchema } from "@team-pm/shared";

// ---------- Claude connector: approving and managing connections ----------
// Claude (or another MCP client) sends the person's browser to /authorize. The page that asks "Allow Claude to …?" is
// part of the web app (/connect), so it can use the person's normal sign-in, the emailed code included. The OAuth
// request itself never leaves the server: the browser carries only a one-time handle that is bound to it by a cookie.
/** The library's errors, recognised by name (see the type-only import above). */
export const isAuthorizationError = (e: unknown): e is { description: string; redirectTo?: string } => (e as Error)?.name === "AuthorizationError";
export const isCimdError = (e: unknown) => (e as Error)?.name === "CimdFetchError";

export function connectorHelpers(c: AppCtx) {
  if (!c.env.OAUTH_PROVIDER || !c.env.OAUTH_KV) throw new HTTPException(503, { message: "Connecting apps is not set up on this server." });
  return c.env.OAUTH_PROVIDER;
}
export const consentKey = async (handle: string) => `teampm-consent:${await sha256Hex(handle)}`;
export const CONNECT_EXPIRED = "This request has expired or was already used. Start connecting again from Claude.";

export async function revokeAllConnections(env: Env, userId: string) {
  if (!env.OAUTH_PROVIDER) return;
  try {
    const { items } = await env.OAUTH_PROVIDER.listUserGrants(userId, { limit: 100 });
    await Promise.all(items.map((g) => env.OAUTH_PROVIDER!.revokeGrant(g.id, userId)));
  } catch (e) {
    console.error("could not revoke connections:", (e as Error).message); // they still stop working: see mcp.ts
  }
}

export function registerConnector(app: App) {

  app.get("/authorize", async (c: AppCtx) => {
    const oauth = connectorHelpers(c);
    try {
      const request = await oauth.parseAuthRequest(c.req.raw);
      const d = await oauth.describeConsent(request);
      const consent = await oauth.beginConsent(request);
      await c.env.OAUTH_KV!.put(await consentKey(consent.handle), JSON.stringify({
        clientName: d.clientName.slice(0, 100), clientDomain: d.clientDomain ?? null, redirectHost: d.redirectHost.slice(0, 200),
        loopback: d.redirectIsLoopback, scope: d.scope,
      }), { expirationTtl: 600 });
      const headers = new Headers(consent.headers);
      headers.set("Location", `/connect#${encodeURIComponent(consent.handle)}`);
      headers.set("Cache-Control", "no-store");
      return new Response(null, { status: 302, headers });
    } catch (e) {
      if (isAuthorizationError(e) && e.redirectTo) return Response.redirect(e.redirectTo, 302);
      if (isAuthorizationError(e) || isCimdError(e)) {
        return new Response(`Team PM could not start connecting this app: ${isAuthorizationError(e) ? e.description : "the app could not be verified"}.`,
          { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
      }
      throw e;
    }
  });

  // What the approval page shows: which app, where the access goes, what it asked for. Every string came from the app.
  app.get("/api/oauth/consent/:handle", async (c: AppCtx) => {
    connectorHelpers(c);
    const v = await c.env.OAUTH_KV!.get(await consentKey(param(c, "handle")));
    if (!v) throw new HTTPException(404, { message: CONNECT_EXPIRED });
    return c.json(JSON.parse(v));
  });

  app.post("/api/oauth/consent", async (c: AppCtx) => {
    const oauth = connectorHelpers(c);
    const me = c.get("userId");
    await rateLimit(c, `consent:${me}`, 30, 3600);
    const b = await parse(c, connectConsentSchema);
    const key = await consentKey(b.handle);
    const saved = await c.env.OAUTH_KV!.get(key);
    if (!saved) throw new HTTPException(400, { message: CONNECT_EXPIRED });
    const info = JSON.parse(saved) as { clientName: string; scope: string[] };
    const out = (redirectTo: string, headers: Headers) => {
      for (const cookie of headers.getSetCookie()) c.header("Set-Cookie", cookie, { append: true });
      c.header("Cache-Control", "no-store");
      return c.json({ redirectTo });
    };
    try {
      if (!b.allow) {
        const denied = await oauth.denyConsent(c.req.raw, b.handle);
        await c.env.OAUTH_KV!.delete(key);
        return out(denied.redirectTo, denied.headers);
      }
      const u = await one<{ session_epoch: number; placeholder: number }>(c, "SELECT session_epoch, placeholder FROM users WHERE id = ?", me);
      const scope = ["read", ...(b.write ? ["write"] : []), ...(info.scope.includes("offline_access") ? ["offline_access"] : [])];
      const approved = await oauth.approveConsent(c.req.raw, b.handle, { scope });
      const { redirectTo } = await oauth.completeAuthorization({
        request: approved.request, userId: me, scope,
        metadata: { label: info.clientName, access: b.write ? "write" : "read" },
        props: { userId: me, se: u.session_epoch },
      });
      await c.env.OAUTH_KV!.delete(key);
      return out(redirectTo, approved.headers);
    } catch (e) {
      if (isAuthorizationError(e)) throw new HTTPException(400, { message: CONNECT_EXPIRED });
      throw e;
    }
  });
}
