// tools/makeIcons.mjs — PWA icon generator (TDD §7 W14). Synthwave sun +
// grid pixel art drawn at 64×64 and nearest-neighbour upscaled to 192/512 —
// chunky on purpose, it matches the C64/Synth mode palette work. Zero deps:
// raw PNG encoding over Node core zlib, fully deterministic. Re-run after
// art tweaks: `node tools/makeIcons.mjs`.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ART = 64;
const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
mkdirSync(outDir, { recursive: true });

// ── 64×64 art: sky gradient, banded sun, perspective ground grid ──────────
const px = new Uint8Array(ART * ART * 4);
const set = (x, y, r, g, b, a = 255) => {
  if (x < 0 || y < 0 || x >= ART || y >= ART) return;
  const i = (y * ART + x) * 4;
  px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a;
};
const HORIZON = 40;
for (let y = 0; y < ART; y++) {
  const t = Math.min(1, y / HORIZON);
  for (let x = 0; x < ART; x++) {
    if (y < HORIZON) set(x, y, Math.round(16 + 60 * t), Math.round(10 + 16 * t), Math.round(40 + 10 * t));
    else set(x, y, 10, 6, 24); // ground base
  }
}
// sun: banded disc, gaps thicken toward the bottom (classic synthwave)
const cx = 32, cy = 26, R = 15;
for (let y = cy - R; y <= cy + R; y++) {
  for (let x = cx - R; x <= cx + R; x++) {
    if (Math.hypot(x - cx, y - cy) > R) continue;
    if (y > cy && (y - cy) % 4 === 3) continue; // gap rows
    const t = (y - (cy - R)) / (2 * R);
    set(x, y, 255, Math.round(220 - 160 * t), Math.round(90 + 30 * t));
  }
}
// ground grid: rays converging on the vanishing point + horizontal lines
for (let y = HORIZON; y < ART; y++) {
  const depth = y - HORIZON + 1;
  for (let x = 0; x < ART; x++) {
    const u = (x - cx) / (depth * 2.2);
    if (Math.abs(u - Math.round(u)) < 0.10) set(x, y, 255, 60, 160);
  }
  if (depth === 2 || depth === 4 || depth === 7 || depth === 11 || depth === 16 || depth === 22) {
    for (let x = 0; x < ART; x++) set(x, y, 255, 60, 160, 200);
  }
}

// ── raw PNG encoding (8-bit RGBA, filter 0) ────────────────────────────────
const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
const png = (size, scale) => {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  let o = 0;
  for (let y = 0; y < size; y++) {
    raw[o++] = 0; // filter: none
    const sy = Math.floor(y / scale) * ART;
    for (let x = 0; x < size; x++) {
      const i = sy + Math.floor(x / scale) * 4;
      raw[o++] = px[i]; raw[o++] = px[i + 1]; raw[o++] = px[i + 2]; raw[o++] = px[i + 3];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};

writeFileSync(join(outDir, 'icon-192.png'), png(192, 3));
writeFileSync(join(outDir, 'icon-512.png'), png(512, 8));
console.log('icons written: public/icons/icon-192.png, public/icons/icon-512.png');