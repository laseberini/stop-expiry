// Generates icons/icon.svg, icons/icon-192.png and icons/icon-512.png (a simple clock).
// No dependencies: rasterises the shapes itself and writes PNG with node:zlib.
//   node tools/make-icons.mjs

import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'icons');
mkdirSync(outDir, { recursive: true });

const BG = [17, 24, 39], WHITE = [255, 255, 255], ORANGE = [249, 115, 22];

// Shapes in a 100×100 box.
const distSeg = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
};
function colorAt(x, y) {
  const r = Math.hypot(x - 50, y - 50);
  if (r <= 4.5) return ORANGE;
  if (r >= 24.5 && r <= 30) return WHITE;
  if (distSeg(x, y, 50, 50, 50, 31) <= 2.5) return WHITE;
  if (distSeg(x, y, 50, 50, 63, 50) <= 2.5) return WHITE;
  return BG;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function png(size) {
  const S = 4; // 4×4 supersampling for smooth edges
  const raw = Buffer.alloc(size * (size * 3 + 1));
  let o = 0;
  for (let y = 0; y < size; y++) {
    raw[o++] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const acc = [0, 0, 0];
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const c = colorAt(((x + (sx + 0.5) / S) / size) * 100, ((y + (sy + 0.5) / S) / size) * 100);
          acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2];
        }
      }
      for (let i = 0; i < 3; i++) raw[o++] = Math.round(acc[i] / (S * S));
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const size of [192, 512]) writeFileSync(path.join(outDir, `icon-${size}.png`), png(size));
writeFileSync(
  path.join(outDir, 'icon.svg'),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="22" fill="#111827"/><circle cx="50" cy="50" r="27.25" fill="none" stroke="#fff" stroke-width="5.5"/><path d="M50 50V31M50 50h13" stroke="#fff" stroke-width="5" stroke-linecap="round"/><circle cx="50" cy="50" r="4.5" fill="#f97316"/></svg>\n`,
);
console.log('Icons written to', outDir);
