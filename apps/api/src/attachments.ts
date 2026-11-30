// Pure helpers for file attachments: safe names, type checks, chunked base64 storage, safe download headers.

/** Raw bytes per stored chunk (about 256 KB of base64), far below D1's 2 MB row limit. */
export const CHUNK_BYTES = 192 * 1024;

const BLOCKED_EXTENSIONS = new Set([
  "exe", "bat", "cmd", "com", "scr", "msi", "msp", "dll", "jar", "vbs", "vbe", "js", "jse", "wsf", "ps1", "psm1", "lnk", "reg", "hta", "cpl", "sh", "apk",
]);

/** Keep a file name safe for storage, headers and display: no paths, no control characters, bounded length. */
export function safeName(input: string): string {
  let name = input.split(/[\\/]/).pop() ?? "";
  name = name.replace(/[\u0000-\u001f\u007f<>:"|?*]+/g, "").replace(/^\.+/, "").trim();
  if (name.length > 120) {
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 && name.length - dot <= 12 ? name.slice(dot) : "";
    name = name.slice(0, 120 - ext.length) + ext;
  }
  return name || "file";
}

export function isBlockedName(name: string): boolean {
  const ext = name.toLowerCase().split(".").slice(1).pop() ?? "";
  return BLOCKED_EXTENSIONS.has(ext);
}

/** Decide image vs file from the actual bytes, never from what the client claims. SVG is deliberately not an image. */
export function sniffKind(bytes: Uint8Array): { kind: "image" | "file"; mime: string } {
  const b = bytes;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { kind: "image", mime: "image/png" };
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { kind: "image", mime: "image/jpeg" };
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return { kind: "image", mime: "image/gif" };
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return { kind: "image", mime: "image/webp" };
  return { kind: "file", mime: "application/octet-stream" };
}

/** Content-Disposition that always forces a download, with an ASCII fallback and a UTF-8 name. */
export function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())}`;
}

export function toChunks(bytes: Uint8Array): string[] {
  const out: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK_BYTES) {
    const slice = bytes.subarray(i, i + CHUNK_BYTES);
    let bin = "";
    for (let j = 0; j < slice.length; j += 0x2000) bin += String.fromCharCode(...slice.subarray(j, j + 0x2000));
    out.push(btoa(bin));
  }
  return out.length ? out : [""];
}

export function fromChunks(chunks: string[]): Uint8Array {
  const parts = chunks.map((c) => { const bin = atob(c); const a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return a; });
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}
