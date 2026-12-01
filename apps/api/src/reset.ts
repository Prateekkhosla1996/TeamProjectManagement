// Password-reset tokens: unguessable, single-use, short-lived, and stored only as a hash.

export const RESET_TTL_MINUTES = 60;

/** 32 random bytes (256 bits) as URL-safe text. */
export function newResetToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function resetExpiry(from = Date.now()): string {
  return new Date(from + RESET_TTL_MINUTES * 60_000).toISOString();
}

/** Tokens are long random strings; anything else is rejected before touching the database. */
export function plausibleToken(t: unknown): t is string {
  return typeof t === "string" && /^[A-Za-z0-9_-]{40,64}$/.test(t);
}
