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