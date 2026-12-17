// src/world/terrainLayers.ts — S24 (D13): multi-layer terrain texturing.
//
// The doc carries a list of texture layers; each layer blends its ground
// texture over the base terrain albedo with a per-fragment in-shader weight
// (no extra draws, no extra materials — terrain.ts's onBeforeCompile grows
// the weights from height band + variation noise + blend distance + mask).
// This module owns the three pieces the rest of the stack shares:
//   1. the layer RECORD (TextureLayer) + normalize/parse discipline — the
//      doc's byte-stability rule lives here (fixed key order, clamped +
//      rounded values, catalog-validated texture id);
//   2. the ground-texture CATALOG — procedural canvas albedos in the house
//      style (tileable value-noise fbm mottle, sRGB-encoded, 8 m tile scale,
//      userData.shared so chunk teardown never disposes them). The family
//      detail kits in terrain.ts are MULTIPLIERS (they only darken), so the
//      layers get their own tinted albedo set;
//   3. the SHARED UNIFORM HOLDER — one set of {value} objects that every
//      terrain chunk material links in its onBeforeCompile (the vegetation.ts
//      shared-uniform idiom): applyLayers() writes values, all programs read
//      them on the next frame, no material rebuild.
//
// Datum: band heights are metres above the sea-level datum, which is the
// road plane (y = 0 at the spine) — D13's strip rule; the hydrology mask
// gates on the same datum through the uTexDatum uniform so a field datum
// can ride it later without a shader change.
import * as THREE from 'three';
import { valueNoise2D, fbm as tileFbm } from '../render/textures';

export type TextureMask = 'none' | 'noise' | 'hydrology';

/** One layer record — plain JSON, fixed key order (the doc's serialize rule). */
export interface TextureLayer {
  /** Catalogue id (ground:*). */
  texture: string;
  /** 0..1 — the blend weight ceiling inside the band. */
  opacity: number;
  /** Metres above the datum — the band's lower edge. */
  bandLow: number;
  /** Metres above the datum — the band's upper edge. */
  bandHigh: number;
  /** 0..1 — smooth-noise wobble on the band edges (perlin-style). */
  variation: number;
  /** Metres — how softly the opacity falls to 0 outside the range. */
  blend: number;
  /** Optional alpha mask: patchy fbm noise, or hydrology (below datum only). */
  mask: TextureMask;
}

/** Hard cap — the shader's uniform arrays are sized to this. */
export const TEX_LAYER_MAX = 8;

export interface TextureCatalogEntry {
  id: string;
  name: string;
  /** Representative sRGB tint (0..1) — the UI swatch and the S24 test's
   *  luminance pick read these. */
  r: number;
  g: number;
  b: number;
}

// Tints as sRGB floats (the canvas bytes' own space); the texture build
// converts to linear for the mottle math and back for storage.
const CATALOG: TextureCatalogEntry[] = [
  { id: 'ground:grass', name: 'Grass', r: 0.38, g: 0.50, b: 0.31 },
  { id: 'ground:sand', name: 'Sand', r: 0.80, g: 0.71, b: 0.50 },
  { id: 'ground:rock', name: 'Rock', r: 0.55, g: 0.53, b: 0.49 },
  { id: 'ground:snow', name: 'Snow', r: 0.92, g: 0.94, b: 0.96 },
  { id: 'ground:soil', name: 'Soil', r: 0.42, g: 0.32, b: 0.24 },
];
const CATALOG_IDS = new Set(CATALOG.map((e) => e.id));

/** The catalogue (copies — callers never mutate the source list). */
export function textureCatalog(): TextureCatalogEntry[] {
  return CATALOG.map((e) => ({ ...e }));
}

// ── record discipline ───────────────────────────────────────────────────────

const r2 = (v: number): number => Math.round(v * 100) / 100;
const clamp = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, v));
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const MASKS: TextureMask[] = ['none', 'noise', 'hydrology'];
const BAND_RANGE: [number, number] = [-500, 500];

/** Clamp + round + catalog-validate one record into the canonical shape.
 *  The KEY ORDER of the returned literal IS the serialised order — every
 *  write path (add/set/parse) routes through here, so save→load is
 *  byte-stable and the S24 round-trip leg compares equal strings. */
export function normalizeLayer(raw: Partial<TextureLayer>): TextureLayer {
  const texture = isStr(raw.texture) && CATALOG_IDS.has(raw.texture)
    ? raw.texture : CATALOG[0].id;
  let bandLow = isNum(raw.bandLow) ? clamp(raw.bandLow, ...BAND_RANGE) : -50;
  let bandHigh = isNum(raw.bandHigh) ? clamp(raw.bandHigh, ...BAND_RANGE) : 50;
  if (bandLow > bandHigh) { const t = bandLow; bandLow = bandHigh; bandHigh = t; }
  const mask = isStr(raw.mask) && (MASKS as string[]).includes(raw.mask)
    ? (raw.mask as TextureMask) : 'none';
  return {
    texture,
    opacity: isNum(raw.opacity) ? clamp(raw.opacity, 0, 1) : 1,
    bandLow: r2(bandLow),
    bandHigh: r2(bandHigh),
    variation: isNum(raw.variation) ? clamp(raw.variation, 0, 1) : 0,
    blend: isNum(raw.blend) ? clamp(raw.blend, 0, 50) : 2,
    mask,
  };
}

/** The Add button's default record: full opacity, a ±50 m band around the
 *  datum, no wobble, a soft 2 m edge, no mask. */
export function defaultLayer(): TextureLayer {
  return normalizeLayer({ texture: CATALOG[0].id, opacity: 1, bandLow: -50, bandHigh: 50 });
}

/** Defensive parse (mapDoc's discipline): a non-array or an all-invalid list
 *  is ABSENT (undefined) — pre-S24 docs round-trip byte-stable because the
 *  serializer omits the empty key. */
export function parseTextureLayers(raw: unknown): TextureLayer[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const layers = raw.filter(isObj).map((rec) => normalizeLayer(rec as Partial<TextureLayer>));
  return layers.length ? layers.slice(0, TEX_LAYER_MAX) : undefined;
}

// ── catalogue textures (lazy, seeded, shared) ───────────────────────────────

const texCache = new Map<string, THREE.CanvasTexture>();
const s2l = (v: number): number =>
  (v /= 1) <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
const l2s = (v: number): number =>
  v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;

function buildTexture(entry: TextureCatalogEntry, idx: number): THREE.CanvasTexture {
  const size = 256;
  const inv = 1 / size;
  const seed = 0x5442 + idx * 7919; // "TB" tag + per-entry stride
  const nA = valueNoise2D(seed, 64);
  const nB = valueNoise2D(seed + 101, 64);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;
  // Linear tint × the house mottle window (same blotch+grain recipe as
  // makeGroundTexture: ≈ [0.85, 1.0]), sRGB-encoded for storage — the sampler
  // decodes back to linear, so the shader mixes in linear albedo.
  const tl = s2l(entry.r), tg = s2l(entry.g), tb = s2l(entry.b);
  for (let y = 0; y < size; y++) {
    const v = y * inv;
    for (let x = 0; x < size; x++) {
      const u = x * inv;
      const blotch = tileFbm(nA, u * 3, v * 3, 3) - 0.5;
      const grain = tileFbm(nB, u * 14, v * 14, 2) - 0.5;
      const m = 0.92 + blotch * 0.09 + grain * 0.05;
      const o = (y * size + x) * 4;
      d[o] = Math.round(clamp(l2s(tl * m), 0, 1) * 255);
      d[o + 1] = Math.round(clamp(l2s(tg * m), 0, 1) * 255);
      d[o + 2] = Math.round(clamp(l2s(tb * m), 0, 1) * 255);
      d[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.userData.shared = true; // chunk teardown never disposes it
  return tex;
}

/** The layer's albedo texture (built on first use, shared after). */
export function layerTexture(id: string): THREE.Texture {
  let tex = texCache.get(id);
  if (!tex) {
    const idx = CATALOG.findIndex((e) => e.id === id);
    tex = buildTexture(CATALOG[idx >= 0 ? idx : 0], idx >= 0 ? idx : 0);
    texCache.set(id, tex);
  }
  return tex;
}

// ── shared uniform holder (the vegetation.ts idiom) ─────────────────────────

/** White 2×2 for the unused array slots — the shader's loop breaks before
 *  sampling them, but three still binds the whole array. */
const whiteTex = (() => {
  const t = new THREE.DataTexture(
    new Uint8Array([255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255]),
    2, 2,
  );
  t.colorSpace = THREE.NoColorSpace;
  t.needsUpdate = true;
  t.userData.shared = true;
  return t;
})();

const v4 = (): THREE.Vector4 => new THREE.Vector4(0, 0, 0, 0);

export const layerUniforms = {
  count: { value: 0 },
  datum: { value: 0 }, // metres above which the hydrology mask hides
  // THREE.Texture[] (not the white placeholder's DataTexture): applyLayers
  // writes CanvasTextures into the same slots.
  albedo: { value: Array.from({ length: TEX_LAYER_MAX }, (): THREE.Texture => whiteTex) },
  /** x opacity · y bandLow · z bandHigh · w variation */
  a: { value: Array.from({ length: TEX_LAYER_MAX }, v4) },
  /** x blend · y mask mode (0 none / 1 noise / 2 hydrology) · z,w spare */
  b: { value: Array.from({ length: TEX_LAYER_MAX }, v4) },
};

const MASK_MODE: Record<TextureMask, number> = { none: 0, noise: 1, hydrology: 2 };

/** Write one layer list into the shared uniforms — every linked program reads
 *  the new values on the next frame; no material rebuild, no recompile. */
export function applyLayers(layers: TextureLayer[]): void {
  const n = Math.min(layers.length, TEX_LAYER_MAX);
  for (let i = 0; i < TEX_LAYER_MAX; i++) {
    const l = i < n ? layers[i] : null;
    layerUniforms.albedo.value[i] = l ? layerTexture(l.texture) : whiteTex;
    if (l) {
      layerUniforms.a.value[i].set(l.opacity, l.bandLow, l.bandHigh, l.variation);
      layerUniforms.b.value[i].set(l.blend, MASK_MODE[l.mask], 0, 0);
    } else {
      layerUniforms.a.value[i].set(0, 0, 0, 0);
      layerUniforms.b.value[i].set(0, 0, 0, 0);
    }
  }
  layerUniforms.count.value = n;
}