// Live updates: which kinds of change a write causes. The server only ever sends these small hints (never data);
// each open screen then refetches what it is showing through the normal, permission-checked API.

export type LiveGroup = "content" | "tree" | "members" | "docs";

export interface LiveEvent {
  /** What to refresh. */
  g: LiveGroup[];
  /** Space the change happened in, when known. Guests only receive events for spaces shared with them. */
  space?: string;
  at: number;
}

/** Map a successful write to the groups of data it affects. An empty list means nothing worth pushing. */
export function groupsFor(method: string, path: string): LiveGroup[] {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return [];
  const p = path.replace(/^\/api/, "");
  // Personal or credential endpoints never concern anyone else.
  if (/^\/(auth|me)(\/|$)/.test(p)) return [];
  if (/\/notifications\/read$/.test(p)) return [];
  if (/\/save-template$/.test(p) || /^\/templates(\/|$)/.test(p)) return [];
  if (/\/live$/.test(p)) return [];
  if (/\/(members|invites|guest-access)(\/|$)/.test(p) || /^\/invites\//.test(p)) return ["members"];
  if (/^\/docs(\/|$)/.test(p) || /^\/spaces\/[^/]+\/docs$/.test(p)) return ["docs"];
  if (/^\/tasks\/[^/]+\/docs(\/|$)/.test(p)) return ["content", "docs"];
  // New or renamed spaces and lists change the sidebar as well as list contents.
  if (/^\/spaces(\/|$)/.test(p) || /^\/workspaces\/[^/]+\/spaces$/.test(p)) return ["tree", "content"];
  if ((method === "PATCH" || method === "DELETE") && /^\/lists\/[^/]+$/.test(p)) return ["tree", "content"];
  return ["content"];
}
