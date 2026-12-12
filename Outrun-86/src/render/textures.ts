import * as THREE from 'three';

// Realism pass — procedural texture toolkit (multilayer surfaces). Everything
// here is generated ONCE at load from a seeded PRNG (no image files, no
// Math.random): the road/prop materials mix these layers for the realism
// upgrade —
//   • makeGrainTexture      fine film grain / speckle (surface break-up)
//   • makeAsphaltDetail     dark asphalt albedo + matching height (→ normal)
//   • makeDirtGrime         streaky dirt overlay with alpha (decal-ish grime)
//   • makeWeatheringMask    ridged-fbm crevice mask (dirt accumulation)
//   • makeNormalFromHeight  Sobel height → tangent-space normal map
//   • makeRoadPatchTexture  mid-frequency patchy multiplier for road variety
// All noise lattices wrap on the unit square and every random walk wraps its
// positions, so each texture tiles seamlessly under RepeatWrapping.
// Generation is one-shot: loops stay tight (target < ~30 ms per 512² map).

/** Deterministic PRNG — same mulberry32 as world/terrain.ts, duplicated here
 *  so the render layer stays independent of world (see render/normals.ts). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Tileable 2D value noise: noise(x, y) → 0..1, period 1 on both axes
 *  (the lattice wraps, so noise(x + 1, y) === noise(x, y)). */
export type Noise2D = (x: number, y: number) => number;

/** Build a seeded, unit-square-tileable value noise from a `period`×`period`
 *  lattice of random values (default 64 — fine enough for fbm detail). */
export function valueNoise2D(seed: number, period = 64): Noise2D {
  const rnd = mulberry32(seed);
  const table = new Float32Array(period * period);
  for (let i = 0; i < table.length; i++) table[i] = rnd();
  return (x: number, y: number): number => {
    const fx = x * period;
    const fy = y * period;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const u = tx * tx * (3 - 2 * tx);
    const v = ty * ty * (3 - 2 * ty);
    // Wrap lattice indices so the noise is periodic on the unit square.
    const lx0 = ((x0 % period) + period) % period;
    const lx1 = (lx0 + 1) % period;
    const ly0 = ((y0 % period) + period) % period;
    const ly1 = (ly0 + 1) % period;
    const n00 = table[ly0 * period + lx0];
    const n10 = table[ly0 * period + lx1];
    const n01 = table[ly1 * period + lx0];
    const n11 = table[ly1 * period + lx1];
    const top = n00 + (n10 - n00) * u;
    const bot = n01 + (n11 - n01) * u;
    return top + (bot - top) * v;
  };
}

/** Fractal Brownian motion over a tileable noise. Use an integer `lacunarity`
 *  (2 is the safe default) so the result stays periodic with the base noise
 *  and the texture keeps tiling seamlessly. Returns ~0..1. */
export function fbm(
  noise: Noise2D, x: number, y: number,
  octaves = 4, lacunarity = 2, gain = 0.5,
): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let fx = x;
  let fy = y;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise(fx, fy);
    norm += amp;
    amp *= gain;
    fx *= lacunarity;
    fy *= lacunarity;
  }
  return sum / norm;
}

// ── shared texture setup ─────────────────────────────────────────────────────

/** Tiling + mip configuration shared by every generated texture. */
function configure(tex: THREE.Texture, colorSpace: THREE.ColorSpace): void {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = colorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
}

function makeCanvas(size: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  return { canvas, ctx };
}

// ── 1. film grain ────────────────────────────────────────────────────────────

export interface GrainTextureOptions {
  /** Edge length in px (default 256). */
  size?: number;
  /** PRNG seed. */
  seed?: number;
  /** Speckle amplitude around mid-gray, 0..1 (default 0.35). */
  contrast?: number;
}

/** Tileable fine film-grain / speckle grayscale (RGBA DataTexture, linear
 *  data — NoColorSpace). White noise, so it tiles trivially; mipmaps average
 *  it to flat gray at distance, which is exactly the desired behaviour. */
export function makeGrainTexture(options: GrainTextureOptions = {}): THREE.DataTexture {
  const { size = 256, seed = 0x6a31, contrast = 0.35 } = options;
  const rnd = mulberry32(seed);
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const v = Math.round((0.5 + (rnd() - 0.5) * contrast) * 255);
    const j = i * 4;
    data[j] = v; data[j + 1] = v; data[j + 2] = v; data[j + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  configure(tex, THREE.NoColorSpace);
  tex.needsUpdate = true;
  return tex;
}

// ── 2. asphalt detail + height ───────────────────────────────────────────────

export interface AsphaltDetailOptions {
  /** Edge length in px (default 512). */
  size?: number;
  /** PRNG seed. */
  seed?: number;
}

export interface AsphaltDetail {
  /** Grayscale albedo detail (base gray ~0.35): fine aggregate speckle,
   *  sparse lighter pebbles, faint darker cracks. Multiply/lerp over the
   *  asphalt base color. */
  map: THREE.CanvasTexture;
  /** Blurred (wrapping box blur) version of the same features — feed to
   *  makeNormalFromHeight for the relief pass. Linear data. */
  height: THREE.CanvasTexture;
}

/** Tileable dark asphalt: one shared height field carries aggregate fbm +
 *  pebble bumps + crack grooves; the albedo canvas is derived from it and the
 *  height canvas is its blurred copy, so both layers stay perfectly aligned. */
export function makeAsphaltDetail(options: AsphaltDetailOptions = {}): AsphaltDetail {
  const { size = 512, seed = 0xa5fa17 } = options;
  const noise = valueNoise2D(seed, 64);
  const inv = 1 / size;
  const h = new Float32Array(size * size);

  // Aggregate: fine fbm speckle (base octave ≈ 2 px cells at 512²).
  for (let y = 0; y < size; y++) {
    const row = y * size;
    const v = y * inv * 4; // 4 lattice periods across the tile
    for (let x = 0; x < size; x++) {
      h[row + x] = fbm(noise, x * inv * 4, v, 3);
    }
  }

  const rnd = mulberry32(seed ^ 0x51ed);

  // Sparse lighter pebble specks: small soft bumps in the height field.
  const pebbles = Math.round(size * size * 0.0016); // ~420 at 512²
  for (let i = 0; i < pebbles; i++) {
    const px = Math.floor(rnd() * size);
    const py = Math.floor(rnd() * size);
    const r = rnd() < 0.75 ? 1 : 2;
    const lift = 0.10 + rnd() * 0.12;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const xi = (((px + dx) % size) + size) % size;
        const yi = (((py + dy) % size) + size) % size;
        h[yi * size + xi] += lift * (1 - (Math.abs(dx) + Math.abs(dy)) / (r + 1));
      }
    }
  }

  // A few faint crack polylines: seeded random walks, thin, low contrast.
  // Positions wrap mod size, so a crack leaving one edge re-enters opposite.
  const cracks = 5;
  for (let c = 0; c < cracks; c++) {
    let cx = rnd() * size;
    let cy = rnd() * size;
    let ang = rnd() * Math.PI * 2;
    const steps = 24 + Math.floor(rnd() * 32);
    for (let s = 0; s < steps; s++) {
      ang += (rnd() - 0.5) * 1.1;
      cx += Math.cos(ang) * 2.2;
      cy += Math.sin(ang) * 2.2;
      const wx = Math.floor(cx);
      const wy = Math.floor(cy);
      // Soft plus-shaped groove stamp (wraps at the seams).
      const stamp = (x: number, y: number, d: number): void => {
        const xi = ((x % size) + size) % size;
        const yi = ((y % size) + size) % size;
        h[yi * size + xi] -= d;
      };
      stamp(wx, wy, 0.14);
      stamp(wx + 1, wy, 0.07);
      stamp(wx - 1, wy, 0.07);
      stamp(wx, wy + 1, 0.07);
      stamp(wx, wy - 1, 0.07);
    }
  }

  // Albedo canvas: base gray ~0.35 modulated by the height field.
  const { canvas: mapCanvas, ctx: mapCtx } = makeCanvas(size);
  const mapImg = mapCtx.createImageData(size, size);
  const md = mapImg.data;
  for (let i = 0; i < size * size; i++) {
    const v = Math.max(0, Math.min(255, Math.round((0.35 + (h[i] - 0.5) * 0.5) * 255)));
    const o = i * 4;
    md[o] = v; md[o + 1] = v; md[o + 2] = v; md[o + 3] = 255;
  }
  mapCtx.putImageData(mapImg, 0, 0);

  // Height canvas: two separable wrapping box-blur passes (radius 2) over the
  // same features, so the normal map reads as soft relief, not pixel noise.
  const tmp = new Float32Array(size * size);
  const R = 2;
  const w = 1 / (2 * R + 1);
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < size; y++) {
      const row = y * size;
      for (let x = 0; x < size; x++) {
        let s = 0;
        for (let k = -R; k <= R; k++) {
          s += h[row + (((x + k) % size) + size) % size];
        }
        tmp[row + x] = s * w;
      }
    }
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        let s = 0;
        for (let k = -R; k <= R; k++) {
          s += tmp[(((y + k) % size) + size) % size * size + x];
        }
        h[y * size + x] = s * w;
      }
    }
  }
  const { canvas: hCanvas, ctx: hCtx } = makeCanvas(size);
  const hImg = hCtx.createImageData(size, size);
  const hd = hImg.data;
  for (let i = 0; i < size * size; i++) {
    const v = Math.max(0, Math.min(255, Math.round(h[i] * 255)));
    const o = i * 4;
    hd[o] = v; hd[o + 1] = v; hd[o + 2] = v; hd[o + 3] = 255;
  }
  hCtx.putImageData(hImg, 0, 0);

  const map = new THREE.CanvasTexture(mapCanvas);
  configure(map, THREE.SRGBColorSpace); // albedo detail → sRGB
  map.needsUpdate = true;
  const height = new THREE.CanvasTexture(hCanvas);
  configure(height, THREE.NoColorSpace); // height data → linear
  height.needsUpdate = true;
  return { map, height };
}

// ── 3. dirt / grime overlay ──────────────────────────────────────────────────

export interface DirtGrimeOptions {
  /** Edge length in px (default 512). */
  size?: number;
  /** PRNG seed. */
  seed?: number;
  /** Grime tint (default 0x6b5a45 — brownish road dust). */
  tint?: number;
}

/** Streaky dirt/grime overlay with ALPHA (0..0.5): vertical-ish streaks over
 *  patchy fbm blotches, tinted. Mix over surfaces as a decal-ish layer. */
export function makeDirtGrime(options: DirtGrimeOptions = {}): THREE.CanvasTexture {
  const { size = 512, seed = 0x9e4d, tint = 0x6b5a45 } = options;
  const noise = valueNoise2D(seed, 64);
  const tr = (tint >> 16) & 0xff;
  const tg = (tint >> 8) & 0xff;
  const tb = tint & 0xff;

  const { canvas, ctx } = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const inv = 1 / size;

  // Patchy blotches: smoothstep-ramped fbm, alpha up to ~0.38.
  for (let y = 0; y < size; y++) {
    const row = y * size;
    const v = y * inv * 3; // 3 lattice periods across the tile
    for (let x = 0; x < size; x++) {
      const n = fbm(noise, x * inv * 3, v, 4);
      const t = Math.max(0, Math.min(1, (n - 0.52) / 0.28));
      const a = t * t * (3 - 2 * t) * 0.38;
      const o = (row + x) * 4;
      d[o] = tr; d[o + 1] = tg; d[o + 2] = tb;
      d[o + 3] = Math.round(a * 255);
    }
  }
  ctx.putImageData(img, 0, 0);

  // Vertical-ish streaks: thin drifting lines. Every segment is drawn at
  // (x, y), (x−size, y), (x, y−size) and (x−size, y−size) so streaks wrap
  // seamlessly across both seams.
  const rnd = mulberry32(seed ^ 0x57ea);
  const streaks = Math.round(size / 5);
  for (let i = 0; i < streaks; i++) {
    const x0 = rnd() * size;
    const y0 = rnd() * size;
    const len = size * (0.25 + rnd() * 0.6);
    const slope = (rnd() - 0.5) * 0.5;
    const alpha = 0.05 + rnd() * 0.09;
    ctx.strokeStyle = `rgba(${tr},${tg},${tb},${alpha.toFixed(3)})`;
    ctx.beginPath();
    for (let s = 0; s <= len; s += 3) {
      const x = x0 + slope * s;
      const y = y0 + s;
      ctx.moveTo(x, y); ctx.lineTo(x, y + 3);
      ctx.moveTo(x - size, y); ctx.lineTo(x - size, y + 3);
      ctx.moveTo(x, y - size); ctx.lineTo(x, y - size + 3);
      ctx.moveTo(x - size, y - size); ctx.lineTo(x - size, y - size + 3);
    }
    ctx.stroke();
  }

  // Guarantee the 0..0.5 alpha budget after compositing blotches + streaks.
  const out = ctx.getImageData(0, 0, size, size);
  const od = out.data;
  for (let i = 3; i < od.length; i += 4) {
    if (od[i] > 127) od[i] = 127;
  }
  ctx.putImageData(out, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  configure(tex, THREE.SRGBColorSpace); // tinted color overlay → sRGB
  tex.needsUpdate = true;
  return tex;
}

// ── 4. weathering mask ───────────────────────────────────────────────────────

export interface WeatheringMaskOptions {
  /** Edge length in px (default 512). */
  size?: number;
  /** Seed. */
  seed?: number;
}

/** Tileable ridged-fbm mask (1 − |2n − 1| per octave) emphasizing crevice-ish
 *  high-frequency content for dirt accumulation in cracks. The mask lives in
 *  the R channel (G/B mirror it so the texture also reads as grayscale).
 *  Linear data — NoColorSpace. */
export function makeWeatheringMask(options: WeatheringMaskOptions = {}): THREE.DataTexture {
  const { size = 512, seed = 0x1f1ce } = options;
  const base = valueNoise2D(seed, 64);
  const ridged: Noise2D = (x, y) => 1 - Math.abs(2 * base(x, y) - 1);
  const data = new Uint8Array(size * size * 4);
  const inv = 1 / size;
  for (let y = 0; y < size; y++) {
    const row = y * size;
    const v = y * inv * 4; // 4 lattice periods across the tile
    for (let x = 0; x < size; x++) {
      const n = fbm(ridged, x * inv * 4, v, 4);
      const m = Math.round(Math.max(0, Math.min(1, n)) * 255);
      const o = (row + x) * 4;
      data[o] = m; data[o + 1] = m; data[o + 2] = m; data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  configure(tex, THREE.NoColorSpace);
  tex.needsUpdate = true;
  return tex;
}

// ── 5. height → normal ───────────────────────────────────────────────────────

/** Sobel derivative of a height canvas → tangent-space normal map (RGB,
 *  linear — normal maps must NOT be sRGB-decoded). The source is read as its
 *  R channel; sampling wraps at the edges so the result tiles. */
export function makeNormalFromHeight(heightCanvas: HTMLCanvasElement, strength = 1.0): THREE.CanvasTexture {
  const w = heightCanvas.width;
  const h = heightCanvas.height;
  const src = heightCanvas.getContext('2d')!.getImageData(0, 0, w, h).data;
  const at = (x: number, y: number): number =>
    src[((((y % h) + h) % h) * w + (((x % w) + w) % w)) * 4] / 255;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Sobel gradients (same convention as render/normals.ts).
      const dx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1)
               - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
      const dy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1)
               - (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1));
      const nx = (-dx * strength) / 8;
      const ny = (-dy * strength) / 8;
      const nz = 1;
      const il = 1 / Math.hypot(nx, ny, nz);
      const i = (y * w + x) * 4;
      d[i] = (nx * il * 0.5 + 0.5) * 255;
      d[i + 1] = (ny * il * 0.5 + 0.5) * 255;
      d[i + 2] = (nz * il * 0.5 + 0.5) * 255;
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  configure(tex, THREE.NoColorSpace);
  tex.needsUpdate = true;
  return tex;
}

// ── 6. road patch variation ──────────────────────────────────────────────────

export interface RoadPatchOptions {
  /** Edge length in px (default 512). */
  size?: number;
  /** Seed. */
  seed?: number;
  /** Tint of the patch variation (default white → neutral luminance map). */
  baseColor?: number;
}

// ── 7. city façade canvas kit (phase 20 CITY BATCH) ───────────────────────────
// Photo-target-driven generators for the city skyline (cityProps.ts). Targets
// measured on Wikimedia Commons reference photos (see cityProps.ts header for
// citations): Manhattan skyline 2026 (façade albedo spread + roofline/window-
// grid variance between neighbours), 40 Wall Street (stone piers, punched
// windows with spandrel bands, mid-tone grey stone ≈ RGB (125,138,146)),
// Willemstad Handelskade (adjacent hue spread + street-level colour bands —
// applied restrained). Everything here is tileable: the city batch maps ONE
// tile over a fixed metre patch (patchW × patchH) and scales UV per instance
// via an instanced attribute, so window bays stay metre-true on every lot and
// neighbours never phase-lock.
//
// BLOOM HOUSE RULE (pinned threshold 1.0; white ≤ 0.85 / coloured ≤ 1.1):
// lit-window texels below peak at sRGB L ≤ 0.88 with α ≤ 0.85 over black;
// after the sRGB→linear decode and the material's emissiveIntensity 1.5 the
// peak linear channel lands ≤ ~1.05 (coloured cap 1.1), cool-white peaks
// ≤ ~0.89. Ranges are chosen conservatively inside makeWindowGridTexture.

/** HSL (h deg, s/l 0..1) → sRGB byte triplet. Plain math: keeps this module
 *  independent of three's colour management for canvas painting. */
export function hslToRgbBytes(h: number, s: number, l: number): [number, number, number] {
  const hh = (((h % 360) + 360) % 360) / 60;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs((hh % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (hh < 1) { r = c; g = x; } else if (hh < 2) { r = x; g = c; }
  else if (hh < 3) { g = c; b = x; } else if (hh < 4) { g = x; b = c; }
  else if (hh < 5) { r = x; b = c; } else { r = c; b = x; }
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

export interface FacadeGridSpec {
  /** Cells across / down the tile. */
  cols: number;
  rows: number;
  /** Tile footprint in metres (UV repeat per instance = faceSize / patch). */
  patchW: number;
  patchH: number;
  /** Window rect in metres (aspect = winW / winH must stay 0.55–1.4). */
  winW: number;
  winH: number;
  /** Pier margin in metres either side of a window (ribbon/mullion styles). */
  pierM: number;
  style: 'punched' | 'ribbon' | 'mullion';
  /** Per-cell lit probability and warm-vs-cool mix of lit cells. */
  litP: number;
  warmP: number;
  /** Lit colour temperature spread (hue deg, sat, light 0..1). */
  warmHue: [number, number]; warmSat: [number, number]; warmLight: [number, number];
  coolHue: [number, number]; coolSat: [number, number]; coolLight: [number, number];
  /** Per-cell emissive alpha band (cap 0.85 = house rule). */
  alpha: [number, number];
  seed: number;
}

export interface FacadePanelSpec extends FacadeGridSpec {
  /** Albedo base HSL (photo-derived family palette). */
  hsl: [number, number, number];
  /** Banding weights 0..1: horizontal spandrel strip, vertical piers, slab line. */
  spandrel: number;
  pier: number;
  slabLine: number;
  /** Concrete/stone grain amplitude + grime streak count. */
  grain: number;
  streaks: number;
}

/** Lit-cell peak-channel budget: sRGB max channel after α-over-black, so the
 *  caller can reason about the bloom caps without decoding sRGB here. */
function litCellAlpha(spec: FacadeGridSpec, rnd: () => number): number {
  return spec.alpha[0] + rnd() * (spec.alpha[1] - spec.alpha[0]);
}

/** Tileable emissive window grid (ONE tile = patchW × patchH metres).
 *  Style picks punched / ribbon (contiguous office band per floor) / mullion
 *  (curtain-wall glass with thin mullions). Lit cells spread across warm
 *  (30–45°) and cool-white (50–62°) colour temperatures; unlit cells stay
 *  black so the façade albedo shows through. */
export function makeWindowGridTexture(spec: FacadeGridSpec): THREE.CanvasTexture {
  const cellPx = 24;
  const W = spec.cols * cellPx;
  const H = spec.rows * cellPx;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#000000'; // unlit = no emissive, albedo shows through
  ctx.fillRect(0, 0, W, H);
  const rnd = mulberry32(spec.seed);
  const pxM = cellPx / spec.patchW * spec.cols; // px per metre along X (uniform)
  const pyM = cellPx / spec.patchH * spec.rows; // px per metre along Y
  const winWpx = spec.winW * pxM;
  const winHpx = spec.winH * pyM;
  const pierPx = spec.pierM * pxM;
  for (let r = 0; r < spec.rows; r++) {
    for (let col = 0; col < spec.cols; col++) {
      if (rnd() >= spec.litP) continue; // mostly dark: points, not slabs
      const warm = rnd() < spec.warmP;
      const h = warm
        ? spec.warmHue[0] + rnd() * (spec.warmHue[1] - spec.warmHue[0])
        : spec.coolHue[0] + rnd() * (spec.coolHue[1] - spec.coolHue[0]);
      const s = warm
        ? spec.warmSat[0] + rnd() * (spec.warmSat[1] - spec.warmSat[0])
        : spec.coolSat[0] + rnd() * (spec.coolSat[1] - spec.coolSat[0]);
      const l = warm
        ? spec.warmLight[0] + rnd() * (spec.warmLight[1] - spec.warmLight[0])
        : spec.coolLight[0] + rnd() * (spec.coolLight[1] - spec.coolLight[0]);
      const [rr, gg, bb] = hslToRgbBytes(h, s, l);
      const x0 = col * cellPx, y0 = r * cellPx;
      let rx = x0, ry = y0, rw = cellPx, rh = cellPx;
      if (spec.style === 'punched') {
        rx = x0 + (cellPx - winWpx) / 2;
        ry = y0 + (cellPx - winHpx) / 2;
        rw = winWpx; rh = winHpx;
      } else if (spec.style === 'ribbon') {
        rx = x0 + pierPx; rw = cellPx - 2 * pierPx;
        ry = y0 + (cellPx - winHpx) / 2; rh = winHpx;
      } // mullion: near-full cell minus a 1 px mullion each side (below)
      ctx.fillStyle = `rgb(${rr},${gg},${bb})`;
      ctx.globalAlpha = Math.min(0.85, litCellAlpha(spec, rnd));
      if (spec.style === 'mullion') {
        ctx.fillRect(rx + 1, ry + 1, rw - 2, rh - 2);
      } else {
        ctx.fillRect(rx, ry, rw, rh);
      }
      ctx.globalAlpha = 1;
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter; // crisp window cells
  tex.userData.shared = true; // module-level: chunk teardown must not dispose
  return tex;
}

/** Tileable façade ALBEDO panel for one family: base HSL × fbm grain + fine
 *  speckle + broad weathering mottle, slab lines / spandrel strips / pier
 *  bands aligned to the window grid, and seeded grime streaks. Mean luminance
 *  tracks the family albedo (mid-tone, NOT baked black — night mood darkens
 *  albedo through lighting, per the phase 20 directive). Diffuse only: the
 *  emissive window grid keeps its bloom punch untouched. */
export function makeFacadePanelTexture(spec: FacadePanelSpec): THREE.CanvasTexture {
  const cellPx = 24;
  const W = spec.cols * cellPx;
  const H = spec.rows * cellPx;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d')!;
  const [bh, bs, bl] = spec.hsl;
  const noise = valueNoise2D(spec.seed, 64);
  const img = ctx.createImageData(W, H);
  const px = img.data;
  const rowH = H / spec.rows;
  const colW = W / spec.cols;
  const pyM = cellPx / spec.patchH * spec.rows;
  const winHpx = spec.winH * pyM;
  const spandrelPx = Math.max(1, (rowH - winHpx) / 2 * spec.spandrel);
  const pierWpx = Math.max(1, colW * 0.16 * spec.pier);
  for (let y = 0; y < H; y++) {
    const fy = (y / H) * 6;
    const inSpandrel = spandrelPx > 0 && (
      (y % rowH) < spandrelPx || (rowH - (y % rowH)) < spandrelPx);
    for (let x = 0; x < W; x++) {
      const fx = (x / W) * 3;
      const grain = fbm(noise, fx, fy, 3);
      const speck = noise(fx * 5, fy * 5);
      const mottle = fbm(noise, fx * 0.35 + 3.1, fy * 0.35 + 7.7, 2);
      let m = 1 - spec.grain * 0.5 + spec.grain * grain + 0.05 * (speck - 0.5);
      m *= 0.94 + 0.12 * mottle;
      let band = 1;
      if (inSpandrel) band = 1 - 0.22 * spec.spandrel;
      // Pier bands: vertical strips at the cell seams (bay rhythm).
      const cx = x % colW;
      if (cx < pierWpx || cx > colW - pierWpx) band *= 1 - 0.16 * spec.pier;
      const [br, bg, bb] = hslToRgbBytes(bh, bs, bl);
      const o = (y * W + x) * 4;
      px[o] = Math.min(255, br * m * band);
      px[o + 1] = Math.min(255, bg * m * band);
      px[o + 2] = Math.min(255, bb * m * band);
      px[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Slab lines (floor divisions) + a lighter bevel under each, aligned with
  // the window rows (same tile ⇒ same UV transform ⇒ they stay registered).
  ctx.fillStyle = `rgba(10,12,16,${(0.30 * spec.slabLine).toFixed(3)})`;
  for (let r = 1; r < spec.rows; r++) ctx.fillRect(0, Math.round(r * rowH), W, 1);
  ctx.fillStyle = `rgba(255,255,255,${(0.10 * spec.slabLine).toFixed(3)})`;
  for (let r = 1; r < spec.rows; r++) ctx.fillRect(0, Math.round(r * rowH) + 1, W, 1);

  // Grime streaks: seeded drains running down from slab lines.
  const rnd = mulberry32(spec.seed ^ 0x77aa31);
  ctx.strokeStyle = '#241e16';
  for (let i = 0; i < spec.streaks; i++) {
    const x0 = rnd() * W;
    const y0 = Math.round(rnd() * spec.rows) * rowH;
    const len = 10 + rnd() * 40;
    ctx.globalAlpha = 0.05 + rnd() * 0.07;
    ctx.lineWidth = 1 + rnd() * 1.5;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x0 + (rnd() - 0.5) * 4, Math.min(H, y0 + len));
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.userData.shared = true; // module-level: chunk teardown must not dispose
  return tex;
}

/** Tileable mid-frequency patchy variation — subtle lighter/darker patches,
 *  isotropic (no directional tire-worn lanes) — meant to be multiplied over a
 *  base road color for multilayer variety. With the default white baseColor
 *  the map is a neutral multiplier in ~[0.85, 1.0]; pass a tint to warm or
 *  cool the patches. */
export function makeRoadPatchTexture(options: RoadPatchOptions = {}): THREE.CanvasTexture {
  const { size = 512, seed = 0x8853, baseColor = 0xffffff } = options;
  const noise = valueNoise2D(seed, 64);
  const br = (baseColor >> 16) & 0xff;
  const bg = (baseColor >> 8) & 0xff;
  const bb = baseColor & 0xff;

  const { canvas, ctx } = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const inv = 1 / size;
  for (let y = 0; y < size; y++) {
    const v = y * inv * 3; // 3 lattice periods across the tile
    for (let x = 0; x < size; x++) {
      const p = fbm(noise, x * inv * 3, v, 3);
      const lum = 0.85 + 0.15 * p;
      const o = (y * size + x) * 4;
      d[o] = Math.round(br * lum);
      d[o + 1] = Math.round(bg * lum);
      d[o + 2] = Math.round(bb * lum);
      d[o + 3] = 255;
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  configure(tex, THREE.SRGBColorSpace); // color-ish multiplier → sRGB
  tex.needsUpdate = true;
  return tex;
}