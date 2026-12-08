// Draws the app icons as PNG files (no image tools needed): the Team PM check mark on the brand colour.
//   icon-192.png, icon-512.png   home screen and notification icon (Android, iPhone "Add to Home Screen", desktop)
//   badge-96.png                 the small monochrome icon Android shows in the status bar (white on transparent)
//   apple-touch-icon.png         180px, what iPhones use for the Home Screen
// Usage: node apps/web/scripts/app-icons.mjs
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const BRAND = [0x97, 0x33, 0x19];

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
function png(size, pixel) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) raw.set(pixel(x + 0.5, y + 0.5), y * (size * 4 + 1) + 1 + x * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

// Distance from a point to a segment, for an anti-aliased stroke.
const segDist = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};
// The favicon's check mark (viewBox 32): M9 16.5 l4.5 4.5 L23 11, stroke 3.
const checkCoverage = (x, y, s, scale = 1) => {
  const u = (v) => ((v / s) * 32 - 16) / scale + 16;
  const px = u(x), py = u(y);
  const d = Math.min(segDist(px, py, 9, 16.5, 13.5, 21), segDist(px, py, 13.5, 21, 23, 11));
  const half = 1.5 / scale, aa = (32 / s) / scale;
  return Math.max(0, Math.min(1, (half - d) / aa + 0.5));
};
const roundedCoverage = (x, y, s, r) => {
  const cx = Math.max(r, Math.min(s - r, x)), cy = Math.max(r, Math.min(s - r, y));
  return Math.max(0, Math.min(1, r - Math.hypot(x - cx, y - cy) + 0.5));
};
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));

function appIcon(size, { rounded }) {
  return png(size, (x, y) => {
    const bg = rounded ? roundedCoverage(x, y, size, size * 0.22) : 1;
    const c = mix(BRAND, [255, 255, 255], checkCoverage(x, y, size, 1.25));
    return [...c, Math.round(bg * 255)];
  });
}

fs.writeFileSync(path.join(out, "icon-192.png"), appIcon(192, { rounded: true }));
fs.writeFileSync(path.join(out, "icon-512.png"), appIcon(512, { rounded: true }));
// iPhones round the corners themselves and show transparency as black, so this one is a full square.
fs.writeFileSync(path.join(out, "apple-touch-icon.png"), appIcon(180, { rounded: false }));
fs.writeFileSync(path.join(out, "badge-96.png"), png(96, (x, y) => [255, 255, 255, Math.round(checkCoverage(x, y, 96, 1.6) * 255)]));
console.log("wrote icon-192.png, icon-512.png, apple-touch-icon.png, badge-96.png");
