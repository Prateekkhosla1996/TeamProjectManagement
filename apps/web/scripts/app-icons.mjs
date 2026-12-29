// Draws the app icons (no image tools needed): the Team PM folded bird, whose raised wing makes a check mark.
//   favicon.svg                  browser tab, and the logo on the sign-in screens
//   icon-192.png, icon-512.png   home screen and notification icon (Android, iPhone "Add to Home Screen", desktop)
//   badge-96.png                 the small monochrome icon Android shows in the status bar (white on transparent)
//   apple-touch-icon.png         180px, what iPhones use for the Home Screen
// Usage: node apps/web/scripts/app-icons.mjs
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
// The one drawing every icon comes from, on a 64 x 64 square.
const BG = "#3A1A10";
const SHAPES = [
  { fill: "#E07A48", pts: [[15.5, 21], [4.5, 28.5], [17.5, 31]] }, // beak
  { fill: "#FFFFFF", pts: [[15, 21], [24, 21.5], [32, 37], [29, 54], [15.5, 31]] }, // body
  { fill: "#FFB877", pts: [[29, 54], [32, 37], [58, 9]], curve: [56, 38] }, // wing; the edge from its tip back to the start is curved
  { fill: "#E07A48", pts: [[32, 37], [58, 9], [38, 19]] }, // far wing
];
const EYE = { x: 19.5, y: 26, r: 2 };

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

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
// The curved edge as short straight lines, so that every shape is a polygon.
const outline = ({ pts, curve }) => {
  if (!curve) return pts;
  const [a, b] = [pts.at(-1), pts[0]];
  return [...pts, ...Array.from({ length: 31 }, (_, i) => { const t = (i + 1) / 32; return [0, 1].map((k) => (1 - t) ** 2 * a[k] + 2 * t * (1 - t) * curve[k] + t * t * b[k]); })];
};
const polys = SHAPES.map((s) => ({ color: rgb(s.fill), pts: outline(s) }));
const inside = (pts, x, y) => {
  let hit = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[j];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) hit = !hit;
  }
  return hit;
};
// The colour of the bird at a point of the drawing, or null outside it (and in its eye).
const birdAt = (x, y, eye = EYE.r) => (Math.hypot(x - EYE.x, y - EYE.y) < eye ? null : polys.findLast((p) => inside(p.pts, x, y))?.color ?? null);
// Averages 8 x 8 points per pixel, for smooth edges. `scale` shrinks the bird towards the middle.
const N = 8;
const sample = (x, y, size, scale, fn) => {
  for (let i = 0; i < N * N; i++) {
    const u = (v, k) => (((v - 0.5 + (k + 0.5) / N) / size) * 64 - 32) / scale + 32;
    fn(u(x, i % N), u(y, Math.floor(i / N)));
  }
};
const roundedCoverage = (x, y, s, r) => {
  const cx = Math.max(r, Math.min(s - r, x)), cy = Math.max(r, Math.min(s - r, y));
  return Math.max(0, Math.min(1, r - Math.hypot(x - cx, y - cy) + 0.5));
};
function appIcon(size, { rounded, scale = 1 }) {
  return png(size, (x, y) => {
    const sum = [0, 0, 0];
    sample(x, y, size, scale, (px, py) => (birdAt(px, py) ?? rgb(BG)).forEach((v, i) => { sum[i] += v; }));
    const alpha = rounded ? roundedCoverage(x, y, size, size * (15 / 64)) : 1;
    return [...sum.map((v) => Math.round(v / (N * N))), Math.round(alpha * 255)];
  });
}

const d = ({ pts, curve }) => `M${pts.map((p) => p.join(" ")).join("L")}${curve ? `Q${curve.join(" ")} ${pts[0].join(" ")}` : ""}Z`;
fs.writeFileSync(path.join(out, "favicon.svg"), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="15" fill="${BG}"/>${SHAPES.map((s) => `<path d="${d(s)}" fill="${s.fill}"/>`).join("")}<circle cx="${EYE.x}" cy="${EYE.y}" r="${EYE.r}" fill="${BG}"/></svg>\n`);
fs.writeFileSync(path.join(out, "icon-192.png"), appIcon(192, { rounded: true }));
fs.writeFileSync(path.join(out, "icon-512.png"), appIcon(512, { rounded: true }));
// iPhones round the corners themselves and show transparency as black, so this one is a full square.
fs.writeFileSync(path.join(out, "apple-touch-icon.png"), appIcon(180, { rounded: false, scale: 0.88 }));
fs.writeFileSync(path.join(out, "badge-96.png"), png(96, (x, y) => {
  let hits = 0;
  sample(x, y, 96, 1.1, (px, py) => { if (birdAt(px, py, 2.8)) hits++; });
  return [255, 255, 255, Math.round((hits / (N * N)) * 255)];
}));
console.log("wrote favicon.svg, icon-192.png, icon-512.png, apple-touch-icon.png, badge-96.png");
