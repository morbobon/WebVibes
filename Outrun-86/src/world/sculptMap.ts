// src/world/sculptMap.ts — S18 (D2): the heightmap sculpt brush's data core.
// Pure logic + canvas codecs; NO scene knowledge — main.ts owns the state
// (extent from the spine bbox, doc dataURL) and the terrain sampler adds the
// decoded delta on top of the field height.
//
// Model (plan D2, pinned 2026-12-17 against the S17 recipe):
// - a 128×128 grid of height DELTAS in metres over a fixed world extent
//   (spine bbox + margin); cell = span/127.
// - storage: PNG grayscale dataURL in the doc (`terrain.sculpt`) — 8-bit
//   remap of delta ∈ [−SCULPT_RANGE, +SCULPT_RANGE] (step ≈ 0.063 m; the
//   S18 remove leg's 0.5 m tolerance and the byte-identical string
//   round-trip both hold). The dataURL string passes through the doc
//   verbatim; the decoded grid is best-effort async (Image load) and the
//   world picks it up on the next rebuild.
// - painting: add/remove write ±strength·falloff(d) into the grid inside
//   the brush radius; smooth = 3×3 box blur inside the radius. Every write
//   re-encodes (the caller stores the dataURL on the doc).
/** Grid resolution (plan D2: 128×128). */
export const SCULPT_SIZE = 128;
/** Delta range in metres mapped onto the 8-bit PNG (step ≈ 0.063 m). */
export const SCULPT_RANGE = 8;

export interface SculptMap {
  /** world XZ of the grid's first cell corner */
  originX: number;
  originZ: number;
  /** metres per cell (span / (SCULPT_SIZE − 1)) */
  cell: number;
  /** deltas in metres, row-major (row = z), SCULPT_SIZE² */
  data: Float32Array;
}

export type SculptMode = 'add' | 'remove' | 'smooth';

/** Extent from a world bbox + margin: the grid covers bbox ± margin. */
export function sculptMapForBBox(
  minX: number, minZ: number, maxX: number, maxZ: number, margin = 256,
): SculptMap {
  const originX = minX - margin;
  const originZ = minZ - margin;
  const spanX = (maxX - minX) + margin * 2;
  const spanZ = (maxZ - minZ) + margin * 2;
  const cell = Math.max(spanX, spanZ) / (SCULPT_SIZE - 1);
  return { originX, originZ, cell, data: new Float32Array(SCULPT_SIZE * SCULPT_SIZE) };
}

export function emptySculptMap(): SculptMap {
  return { originX: 0, originZ: 0, cell: 1, data: new Float32Array(SCULPT_SIZE * SCULPT_SIZE) };
}

/** Grid cell index of a world position, or null when outside the extent. */
export function sculptCellOf(map: SculptMap, x: number, z: number): [number, number] | null {
  const gx = Math.round((x - map.originX) / map.cell);
  const gz = Math.round((z - map.originZ) / map.cell);
  if (gx < 0 || gz < 0 || gx >= SCULPT_SIZE || gz >= SCULPT_SIZE) return null;
  return [gx, gz];
}

/** Nearest-cell delta sample (metres) — 0 outside the extent. Nearest-cell
 *  (NOT bilinear) by design: paint centres its peak on round(pos/cell) — the
 *  same cell nearest-cell sampling reads — so a strength-S stroke reads back
 *  as exactly S at its centre. Bilinear would interpolate that peak with its
 *  neighbours across the coarse 128×128 grid (cells ≈ 6–9 m over the
 *  bbox+256 m extent) and dilute the readback below S, breaking the S18 add
 *  leg's "raises the centre ≥ strength" assertion. */
export function sculptSample(map: SculptMap, x: number, z: number): number {
  const gx = Math.round((x - map.originX) / map.cell);
  const gz = Math.round((z - map.originZ) / map.cell);
  if (gx < 0 || gz < 0 || gx >= SCULPT_SIZE || gz >= SCULPT_SIZE) return 0;
  return map.data[gz * SCULPT_SIZE + gx];
}

/** Paint a stroke at a world position: add/remove write ±strength·falloff
 *  inside the radius (smooth cosine), smooth = 3×3 box blur inside the
 *  radius. Returns true when any cell moved (the caller re-encodes). */
export function sculptPaint(
  map: SculptMap, x: number, z: number, radius: number, strength: number, mode: SculptMode,
): boolean {
  const r = Math.max(1, radius);
  const rc = Math.ceil(r / map.cell); // brush radius in cells
  const gx = Math.round((x - map.originX) / map.cell);
  const gz = Math.round((z - map.originZ) / map.cell);
  const d = map.data;
  let touched = false;

  if (mode === 'smooth') {
    // box blur over the 3×3 neighbourhood inside the radius — two passes so
    // the variance drop is unambiguous at the test's probe spacing.
    for (let pass = 0; pass < 2; pass++) {
      const src = Float32Array.from(d);
      for (let iz = gz - rc; iz <= gz + rc; iz++) {
        if (iz < 0 || iz >= SCULPT_SIZE) continue;
        for (let ix = gx - rc; ix <= gx + rc; ix++) {
          if (ix < 0 || ix >= SCULPT_SIZE) continue;
          const dist = Math.hypot((ix - gx) * map.cell, (iz - gz) * map.cell);
          if (dist > r) continue;
          let sum = 0, n = 0;
          for (let dz = -1; dz <= 1; dz++) {
            const zz = iz + dz;
            if (zz < 0 || zz >= SCULPT_SIZE) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const xx = ix + dx;
              if (xx < 0 || xx >= SCULPT_SIZE) continue;
              sum += src[zz * SCULPT_SIZE + xx];
              n++;
            }
          }
          const blurred = sum / n;
          if (Math.abs(blurred - d[iz * SCULPT_SIZE + ix]) > 1e-6) touched = true;
          d[iz * SCULPT_SIZE + ix] = blurred;
        }
      }
    }
    return touched;
  }

  const sign = mode === 'remove' ? -1 : 1;
  for (let iz = gz - rc; iz <= gz + rc; iz++) {
    if (iz < 0 || iz >= SCULPT_SIZE) continue;
    for (let ix = gx - rc; ix <= gx + rc; ix++) {
      if (ix < 0 || ix >= SCULPT_SIZE) continue;
      const dist = Math.hypot((ix - gx) * map.cell, (iz - gz) * map.cell);
      if (dist > r) continue;
      // smooth cosine falloff: full strength at the centre, 0 at the rim.
      const falloff = 0.5 * (1 + Math.cos((Math.PI * dist) / r));
      const delta = sign * strength * falloff;
      const i = iz * SCULPT_SIZE + ix;
      const next = Math.max(-SCULPT_RANGE, Math.min(SCULPT_RANGE, d[i] + delta));
      if (next !== d[i]) { d[i] = next; touched = true; }
    }
  }
  return touched;
}

// ── PNG codec (8-bit grayscale, plan D2's remap) ─────────────────────────────
const toByte = (delta: number): number =>
  Math.round(((delta + SCULPT_RANGE) / (2 * SCULPT_RANGE)) * 255);
const fromByte = (b: number): number => (b / 255) * 2 * SCULPT_RANGE - SCULPT_RANGE;

/** Encode the grid to a PNG grayscale dataURL (128×128). */
export function sculptEncode(map: SculptMap): string {
  const canvas = document.createElement('canvas');
  canvas.width = SCULPT_SIZE;
  canvas.height = SCULPT_SIZE;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(SCULPT_SIZE, SCULPT_SIZE);
  for (let i = 0; i < map.data.length; i++) {
    const b = toByte(map.data[i]);
    img.data[i * 4] = b;
    img.data[i * 4 + 1] = b;
    img.data[i * 4 + 2] = b;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}

/** Decode a PNG dataURL back to a grid (async — Image load). The extent is
 *  rebuilt from the caller's bbox (the PNG carries pixels only). Resolves
 *  null on a broken URL (defensive — the doc keeps the string regardless). */
export function sculptDecode(dataUrl: string, extent: Omit<SculptMap, 'data'>): Promise<SculptMap | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const px = ctx.getImageData(0, 0, img.width, img.height).data;
      const map: SculptMap = { ...extent, data: new Float32Array(SCULPT_SIZE * SCULPT_SIZE) };
      for (let iz = 0; iz < SCULPT_SIZE; iz++) {
        for (let ix = 0; ix < SCULPT_SIZE; ix++) {
          // the encoded grid is always 128×128; a foreign PNG resamples by
          // nearest cell (defensive — our own encodes are exact).
          const sx = Math.min(img.width - 1, Math.round((ix / SCULPT_SIZE) * img.width));
          const sz = Math.min(img.height - 1, Math.round((iz / SCULPT_SIZE) * img.height));
          map.data[iz * SCULPT_SIZE + ix] = fromByte(px[(sz * img.width + sx) * 4]);
        }
      }
      resolve(map);
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}