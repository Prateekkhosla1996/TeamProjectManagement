// Cloudflare entry point: the HTTP app plus the scheduled job (from ./index) and the live-updates Durable Object.
//
// The OAuth provider sits in front of the app for the Claude connector. It answers the OAuth endpoints itself
// (discovery, client registration, token, revocation), lets only requests with a valid access token through to /mcp,
// and hands everything else, including the /authorize page, to the normal app unchanged.
import { WorkerEntrypoint } from "cloudflare:workers";
import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { appFile } from "./appFiles";
import app, { type Env } from "./index";
import { mcpHandler, SCOPE_READ, SCOPE_WRITE } from "./mcp";

// The resource is this deployment's own /mcp address, so the provider is built on the first request, once it is known.
let provider: OAuthProvider<Env> | undefined;
const providerFor = (request: Request) => (provider ??= new OAuthProvider<Env>({
  apiRoute: "/mcp",
  apiHandler: mcpHandler(app.fetch),
  defaultHandler: { fetch: app.fetch as any },
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/oauth/token",
  clientRegistrationEndpoint: "/oauth/register",
  // Clients may identify themselves by a metadata document at an https URL they control (newer MCP clients do) or by
  // registering (older ones).
  clientIdMetadataDocumentEnabled: true,
  scopesSupported: [SCOPE_READ, SCOPE_WRITE, "offline_access"],
  requiredScopes: [SCOPE_READ],
  // Access tokens last an hour; the client refreshes them. A connection that is not used for 30 days ends,
  // and every connection ends after 90 days, when the person approves it again.
  accessTokenTTL: 3600,
  refreshTokenTTL: 90 * 86400,
  refreshTokenIdleTTL: 30 * 86400,
  resourceMetadata: { resource: `${new URL(request.url).origin}/mcp`, resource_name: "Team PM" },
}));

/** The API itself. The relay in ../near-db calls this from next to the database, and it runs where its caller runs. */
export class Api extends WorkerEntrypoint<Env> {
  fetch(request: Request) { return providerFor(request).fetch(request, this.env, this.ctx); }
}

// Requests arrive near the person. The app's files are answered there. Everything else goes to the API next to the
// database; without that binding (local development, or to undo the split) the API runs right here.
export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    if (env.ASSETS && new URL(request.url).pathname.startsWith("/assets/")) return appFile(request, env.ASSETS);
    return env.NEAR_DB ? env.NEAR_DB.fetch(request) : providerFor(request).fetch(request, env, ctx);
  },
  scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    app.scheduled(event, env, ctx);
    // Tidy expired connector tokens and grants out of KV (it only removes what has already expired).
    if (env.OAUTH_KV && env.APP_URL) ctx.waitUntil(providerFor(new Request(env.APP_URL)).purgeExpiredData(env).catch((e) => console.error("oauth purge failed:", (e as Error).message)));
  },
};
export { WorkspaceHub } from "./hub";
