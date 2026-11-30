import { describe, expect, it } from "vitest";
import { CHUNK_BYTES, contentDisposition, fromChunks, isBlockedName, safeName, sniffKind, toChunks } from "../src/attachments";

const bytes = (...n: number[]) => Uint8Array.from(n);

describe("safeName", () => {
  it("removes paths and control characters", () => {
    expect(safeName("..\\..\\windows\\system32\\evil.txt")).toBe("evil.txt");
    expect(safeName("/etc/passwd")).toBe("passwd");
    expect(safeName("a\r\nb\u0000.txt")).toBe("ab.txt");
    expect(safeName('we<ir>d:"name".pdf')).toBe("weirdname.pdf");
  });
  it("falls back for empty or dot-only names", () => {
    expect(safeName("")).toBe("file");
    expect(safeName("...")).toBe("file");
    expect(safeName(".hidden")).toBe("hidden");
  });
  it("shortens long names but keeps the extension", () => {
    const n = safeName("x".repeat(300) + ".pdf");
    expect(n.length).toBe(120);
    expect(n.endsWith(".pdf")).toBe(true);
  });
});

describe("isBlockedName", () => {
  it("blocks executables and scripts, allows documents", () => {
    for (const n of ["setup.exe", "RUN.BAT", "a.ps1", "x.js", "y.jar"]) expect(isBlockedName(n)).toBe(true);
    for (const n of ["notes.pdf", "photo.png", "data.csv", "readme", "archive.tar.gz"]) expect(isBlockedName(n)).toBe(false);
  });
});

describe("sniffKind", () => {
  it("recognises real images by signature", () => {
    expect(sniffKind(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)).mime).toBe("image/png");
    expect(sniffKind(bytes(0xff, 0xd8, 0xff, 0xe0)).mime).toBe("image/jpeg");
    expect(sniffKind(new TextEncoder().encode("GIF89a....")).mime).toBe("image/gif");
    expect(sniffKind(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ")).mime).toBe("image/webp");
  });
  it("never treats SVG, HTML or unknown bytes as an image", () => {
    for (const s of ['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "<html><script>x</script></html>", "hello"]) {
      expect(sniffKind(new TextEncoder().encode(s))).toEqual({ kind: "file", mime: "application/octet-stream" });
    }
  });
});

describe("contentDisposition", () => {
  it("forces download and escapes the name", () => {
    const h = contentDisposition('résumé "final".pdf');
    expect(h.startsWith("attachment;")).toBe(true);
    expect(h).toContain('filename="r_sum_ _final_.pdf"');
    expect(h).toContain("filename*=UTF-8''r%C3%A9sum%C3%A9%20%22final%22.pdf");
    expect(h).not.toMatch(/[\r\n]/);
  });
});

describe("chunking", () => {
  it("round-trips bytes across several chunks", () => {
    const data = new Uint8Array(CHUNK_BYTES * 2 + 1234).map((_, i) => (i * 31 + 7) & 255);
    const chunks = toChunks(data);
    expect(chunks.length).toBe(3);
    expect(Buffer.from(fromChunks(chunks)).equals(Buffer.from(data))).toBe(true);
  });
  it("handles tiny and empty input", () => {
    expect(Array.from(fromChunks(toChunks(bytes(1, 2, 3))))).toEqual([1, 2, 3]);
    expect(fromChunks(toChunks(new Uint8Array(0))).length).toBe(0);
  });
});
