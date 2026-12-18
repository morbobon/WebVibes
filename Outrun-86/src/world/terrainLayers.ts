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
  /** 0..1 — the noise mask's patch scale: 0 ≈ 3 m cells, 1 ≈ 30 m. */
  maskScale: number;
  /** 0..1 — the noise mask's alpha gain: 0 = all black (the layer is masked
   *  out entirely), 1 = the full Perlin patchiness at full strength. */
  maskOpacity: number;
}

/** Hard cap — the shader's uniform arrays are sized to this.
 *  BUDGET (operator 2026-12-18, real-GPU Firefox: "FRAGMENT shader texture
 *  image units count exceeds MAX_TEXTURE_IMAGE_UNITS(16)"): the terrain
 *  fragment program ALSO samples map + normalMap + the scene-environment IBL
 *  (envMap + dfgLUT) + the shadow sampler (5) and the four family detail
 *  albedos (tFamDet0..3) = 9 fixed units; each layer costs two samplers
 *  (packed albedo + normal/rough). 9 + 2×3 = 15 ≤ 16 (the GLES3 floor), so
 *  the cap is 3. The shared base roughnessMap AND the per-family normal maps
 *  were cut to stay under the floor (S26k). Raising the cap re-breaks every
 *  16-unit GPU — SwiftShader's higher limit hides the overflow in headless
 *  probes, so the preprocessor-aware census in tools/probe-units.mjs is the
 *  gate. */
export const TEX_LAYER_MAX = 3;

export interface TextureCatalogEntry {
  id: string;
  name: string;
  /** Representative sRGB tint (0..1) — the UI swatch and the S24 test's
   *  luminance pick read these. */
  r: number;
  g: number;
  b: number;
  /** Optional real scanned albedo (public-relative path — the asphalt_02
   *  precedent): layerTexture() loads the JPG instead of baking a
   *  procedural mottle. 512² tile on the shader's 8 m lu grid. */
  src?: string;
  /** Optional real scanned normal, packed RGBA (RGB = tangent-space normal,
   *  A = roughness — one sampler per layer keeps the fragment program under
   *  MAX_TEXTURE_IMAGE_UNITS). NoColorSpace at runtime. */
  nsrc?: string;
  /** 1 = the normal file is DirectX-oriented: the shader flips its G. */
  nflip?: 0 | 1;
}

// Tints as sRGB floats (the canvas bytes' own space); the texture build
// converts to linear for the mottle math and back for storage.
const CATALOG: TextureCatalogEntry[] = [
  { id: 'ground:grass', name: 'Grass', r: 0.38, g: 0.50, b: 0.31 },
  { id: 'ground:sand', name: 'Sand', r: 0.80, g: 0.71, b: 0.50 },
  { id: 'ground:rock', name: 'Rock', r: 0.55, g: 0.53, b: 0.49 },
  { id: 'ground:snow', name: 'Snow', r: 0.92, g: 0.94, b: 0.96 },
  { id: 'ground:soil', name: 'Soil', r: 0.42, g: 0.32, b: 0.24 },
  // Scanned materials (CC0 — Poly Haven / ambientCG; library records live
  // under C:\git\Assets\materials\<folder>). Tiles baked from the 2k sets
  // into public/textures/ground/: 512² albedo JPG + 512² packed RGBA PNG
  // (RGB normal, A roughness — one sampler per layer).
  // Tints are the mean sRGB color — the UI swatch and the S24 luminance
  // pick. Procedural entries stay first: CATALOG[0] is the default layer.
  { id: 'ground:gravelly_sand', name: 'Gravelly Sand', r: 0.59, g: 0.45, b: 0.31, src: 'textures/ground/gravelly_sand.jpg', nsrc: 'textures/ground/gravelly_sand_nr.png', nflip: 1 },
  { id: 'ground:hexagonal_concrete_paving', name: 'Hex Concrete Paving', r: 0.69, g: 0.63, b: 0.54, src: 'textures/ground/hexagonal_concrete_paving.jpg', nsrc: 'textures/ground/hexagonal_concrete_paving_nr.png', nflip: 1 },
  { id: 'ground:leafy_grass', name: 'Leafy Grass', r: 0.61, g: 0.53, b: 0.36, src: 'textures/ground/leafy_grass.jpg', nsrc: 'textures/ground/leafy_grass_nr.png', nflip: 1 },
  { id: 'ground:red_sand', name: 'Red Sand', r: 0.52, g: 0.36, b: 0.28, src: 'textures/ground/red_sand.jpg', nsrc: 'textures/ground/red_sand_nr.png', nflip: 1 },
  { id: 'ground:rock_boulder_dry', name: 'Dry Boulder Rock', r: 0.68, g: 0.63, b: 0.57, src: 'textures/ground/rock_boulder_dry.jpg', nsrc: 'textures/ground/rock_boulder_dry_nr.png', nflip: 1 },
  { id: 'ground:shell_floor_01', name: 'Shell Floor', r: 0.59, g: 0.54, b: 0.47, src: 'textures/ground/shell_floor_01.jpg', nsrc: 'textures/ground/shell_floor_01_nr.png', nflip: 1 },
  { id: 'ground:snow_02', name: 'Snow 02', r: 0.67, g: 0.67, b: 0.68, src: 'textures/ground/snow_02.jpg', nsrc: 'textures/ground/snow_02_nr.png', nflip: 1 },
  { id: 'ground:grass004', name: 'Grass 004 (ambientCG)', r: 0.39, g: 0.44, b: 0.2, src: 'textures/ground/grass004.jpg', nsrc: 'textures/ground/grass004_nr.png' },
  { id: 'ground:aerial_grass_rock', name: 'Aerial Grass Rock', r: 0.46, g: 0.4, b: 0.15, src: 'textures/ground/aerial_grass_rock.jpg', nsrc: 'textures/ground/aerial_grass_rock_nr.png', nflip: 1 },
  { id: 'ground:aerial_rocks_02', name: 'Aerial Rocks 02', r: 0.45, g: 0.38, b: 0.21, src: 'textures/ground/aerial_rocks_02.jpg', nsrc: 'textures/ground/aerial_rocks_02_nr.png', nflip: 1 },
  { id: 'ground:asphalt_02', name: 'Asphalt 02', r: 0.37, g: 0.37, b: 0.34, src: 'textures/ground/asphalt_02.jpg', nsrc: 'textures/ground/asphalt_02_nr.png' },
  { id: 'ground:coast_sand_01', name: 'Coast Sand', r: 0.53, g: 0.47, b: 0.37, src: 'textures/ground/coast_sand_01.jpg', nsrc: 'textures/ground/coast_sand_01_nr.png', nflip: 1 },
  { id: 'ground:damp_beach_sand', name: 'Damp Beach Sand', r: 0.44, g: 0.39, b: 0.31, src: 'textures/ground/damp_beach_sand.jpg', nsrc: 'textures/ground/damp_beach_sand_nr.png', nflip: 1 },
  { id: 'ground:forest_floor', name: 'Forest Floor', r: 0.65, g: 0.52, b: 0.36, src: 'textures/ground/forest_floor.jpg', nsrc: 'textures/ground/forest_floor_nr.png', nflip: 1 },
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
    maskScale: isNum(raw.maskScale) ? clamp(raw.maskScale, 0, 1) : 0.25,
    maskOpacity: isNum(raw.maskOpacity) ? clamp(raw.maskOpacity, 0, 1) : 1,
  };
}

/** The Add button's default record: full opacity, a ±50 m band around the
 *  datum, no wobble, a soft 2 m edge, no mask. */
export function defaultLayer(): TextureLayer {
  return normalizeLayer({ texture: CATALOG[0].id, opacity: 1, bandLow: -50, bandHigh: 50 });
}

// ── S26h (H1): the per-track DEFAULT ground-texture seed ─────────────────────
// Operator 2026-12-18: "fix textures on terrain (I still don't see any
// textures on the terrain)". The layer system was sound but every doc started
// EMPTY (the starter carried no layers; legacy slots predate the key) and the
// race/title mirror cleared the uniforms — so the terrain only ever showed the
// base tint until someone manually added layers in the editor. The seed below
// gives every track a biome-appropriate starter set (keyed off the track id /
// zone table: mountains meadow+rock, city paving+park patches, bay coast sand,
// nordic snow+tundra+rock, desert dunes+gravel, drag gravel+dust). Opacities
// sit just under 1 so the zone-family tints still read through; the bands
// blend by height above the datum like every hand-made layer. The generic
// fallback covers custom maps (and the flat starter).
const DEFAULT_LAYERS: Record<string, Partial<TextureLayer>[]> = {
  mountains: [
    { texture: 'ground:leafy_grass', opacity: 0.88, bandLow: -50, bandHigh: 35, variation: 0.3, blend: 5 },
    { texture: 'ground:rock_boulder_dry', opacity: 0.85, bandLow: 25, bandHigh: 110, variation: 0.25, blend: 6 },
  ],
  city: [
    { texture: 'ground:hexagonal_concrete_paving', opacity: 0.92, bandLow: -50, bandHigh: 60, variation: 0.15, blend: 4 },
    // The park strip: patchy grass inside the paving (noise mask = parks).
    { texture: 'ground:leafy_grass', opacity: 0.6, bandLow: -20, bandHigh: 40, variation: 0.3, blend: 4, mask: 'noise', maskScale: 0.55, maskOpacity: 0.8 },
  ],
  metropol: [
    { texture: 'ground:hexagonal_concrete_paving', opacity: 0.95, bandLow: -50, bandHigh: 60, variation: 0.12, blend: 4 },
  ],
  bay: [
    { texture: 'ground:coast_sand_01', opacity: 0.9, bandLow: -50, bandHigh: 60, variation: 0.25, blend: 5 },
    { texture: 'ground:damp_beach_sand', opacity: 0.75, bandLow: -8, bandHigh: 3, variation: 0.3, blend: 3 },
  ],
  highland: [
    { texture: 'ground:leafy_grass', opacity: 0.85, bandLow: -50, bandHigh: 30, variation: 0.3, blend: 5 },
    { texture: 'ground:forest_floor', opacity: 0.7, bandLow: 20, bandHigh: 75, variation: 0.3, blend: 5 },
    { texture: 'ground:rock_boulder_dry', opacity: 0.8, bandLow: 65, bandHigh: 130, variation: 0.25, blend: 6 },
  ],
  nordic: [
    { texture: 'ground:soil', opacity: 0.6, bandLow: -50, bandHigh: 8, variation: 0.3, blend: 4 },
    { texture: 'ground:snow_02', opacity: 0.88, bandLow: 5, bandHigh: 200, variation: 0.2, blend: 6 },
    { texture: 'ground:rock_boulder_dry', opacity: 0.55, bandLow: 40, bandHigh: 120, variation: 0.3, blend: 5 },
  ],
  desert: [
    { texture: 'ground:red_sand', opacity: 0.9, bandLow: -50, bandHigh: 60, variation: 0.25, blend: 5 },
    { texture: 'ground:gravelly_sand', opacity: 0.7, bandLow: 15, bandHigh: 80, variation: 0.3, blend: 5 },
  ],
  drag: [
    { texture: 'ground:gravelly_sand', opacity: 0.92, bandLow: -50, bandHigh: 60, variation: 0.2, blend: 4 },
    { texture: 'ground:red_sand', opacity: 0.5, bandLow: 0, bandHigh: 40, variation: 0.3, blend: 5 },
  ],
};
const GENERIC_LAYERS: Partial<TextureLayer>[] = [
  { texture: 'ground:leafy_grass', opacity: 0.9, bandLow: -50, bandHigh: 40, variation: 0.3, blend: 5 },
  { texture: 'ground:forest_floor', opacity: 0.7, bandLow: 30, bandHigh: 100, variation: 0.25, blend: 5 },
];

/** The starter ground-texture set for a track id (built-in biome table, else
 *  the generic grass/forest fallback). Custom maps and the flat starter take
 *  the generic set. Every record rides normalizeLayer (fixed key order — the
 *  doc's byte-stability rule). */
export function defaultLayersFor(trackId: string): TextureLayer[] {
  const slug = trackId.startsWith('custom:') ? trackId.slice('custom:'.length) : trackId;
  const recs = DEFAULT_LAYERS[slug] ?? GENERIC_LAYERS;
  return recs.map((r) => normalizeLayer(r));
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

const texCache = new Map<string, THREE.Texture>(); // procedural, scanned, or placeholder

// ── S26h (H5): the texture-quality tier gate ─────────────────────────────────
// The live tier scales the COST of sampling: scanned maps drop anisotropy on
// low/medium (fewer GPU taps at grazing angles), and the procedural mottle
// builds at half resolution there (¼ the VRAM + generate cost). main's
// applyTier calls setTextureQuality. Anisotropy refreshes in place on cached
// textures; the mottle size applies to textures built afterwards — boot sets
// the tier before the first build, so the gate is live from frame 1 (a
// mid-session tier change picks the new size up on the next world rebuild;
// the mottle is a subtle ±0.08 window, so the delta is invisible).
let texAniso = 8;
let mottleRes = 256;
export function setTextureQuality(tier: 'low' | 'medium' | 'high' | 'ultra'): void {
  texAniso = tier === 'low' ? 2 : tier === 'medium' ? 4 : 8;
  mottleRes = tier === 'low' || tier === 'medium' ? 128 : 256;
  for (const tex of texCache.values()) {
    if (tex.userData.scanned) { tex.anisotropy = texAniso; tex.needsUpdate = true; }
  }
}

const s2l = (v: number): number =>
  (v /= 1) <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
const l2s = (v: number): number =>
  v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;

/** The house mottle albedo (linear tint × blotch+grain window, sRGB-encoded
 *  for storage). Shared with the road-layer catalogue (S26) — one recipe. */
export function buildMottle(
  r: number, g: number, b: number, seed: number,
): THREE.CanvasTexture {
  const size = mottleRes; // S26h (H5): 128² on low/medium, 256² on high/ultra
  const inv = 1 / size;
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
  const tl = s2l(r), tg = s2l(g), tb = s2l(b);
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

function buildTexture(entry: TextureCatalogEntry, idx: number): THREE.CanvasTexture {
  return buildMottle(entry.r, entry.g, entry.b, 0x5442 + idx * 7919); // "TB" tag + stride
}

/** Shared scanned-map loader: TextureLoader fills asynchronously; on a
 *  failed fetch the no-throw rule kicks in — the cache and every uniform
 *  slot still holding the dead object are swapped to the fallback (the
 *  procedural mottle for albedo, the white placeholder for normal/rough),
 *  so the shader never samples a texture that never arrived. */
function loadScanned(
  id: string, src: string, colorSpace: THREE.ColorSpace,
  fallback: () => THREE.Texture,
): THREE.Texture {
  const tex = new THREE.TextureLoader().load(src, undefined, undefined, () => {
    const fb = fallback();
    texCache.set(id, fb);
    const arrays = [layerUniforms.albedo.value, layerUniforms.normal.value];
    for (const arr of arrays) {
      for (let i = 0; i < arr.length; i++) if (arr[i] === tex) arr[i] = fb;
    }
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = colorSpace;
  tex.anisotropy = texAniso; // S26h (H5): 8 high/ultra, 4 medium, 2 low
  tex.userData.shared = true; // chunk teardown never disposes it
  tex.userData.scanned = true; // setTextureQuality refreshes anisotropy in place
  return tex;
}

/** The layer's albedo texture (built or loaded on first use, shared after). */
export function layerTexture(id: string): THREE.Texture {
  const hit = texCache.get(id);
  if (hit) return hit;
  const idx = Math.max(0, CATALOG.findIndex((e) => e.id === id));
  const entry = CATALOG[idx];
  const tex = entry.src
    ? loadScanned(id, entry.src, THREE.SRGBColorSpace, () => buildTexture(entry, idx))
    : buildTexture(entry, idx);
  texCache.set(id, tex);
  return tex;
}

/** The layer's scanned tangent-space normal (white placeholder when the
 *  entry carries none — the loop guard never samples unused slots). */
export function layerNormalTexture(id: string): THREE.Texture {
  const key = `${id}|n`;
  const hit = texCache.get(key);
  if (hit) return hit;
  const entry = CATALOG.find((e) => e.id === id);
  const tex = entry?.nsrc
    ? loadScanned(key, entry.nsrc, THREE.NoColorSpace, () => whiteTex)
    : whiteTex;
  texCache.set(key, tex);
  return tex;
}

/** S25 leg-11 readout: has each of an entry's maps settled (image != null)?
 *  Roughness rides the packed normal's alpha, so `rough` mirrors `normal`;
 *  entries without a scanned map of a kind are trivially settled. */
export function layerMapsLoaded(id: string): { albedo: boolean; normal: boolean; rough: boolean } {
  const entry = CATALOG.find((e) => e.id === id);
  if (!entry) return { albedo: false, normal: false, rough: false };
  const settled = (key: string, src: string | undefined): boolean =>
    !src ? true : !!texCache.get(key)?.image;
  return {
    albedo: settled(id, entry.src),
    normal: settled(`${id}|n`, entry.nsrc),
    rough: settled(`${id}|n`, entry.nsrc),
  };
}

// ── shared uniform holder (the vegetation.ts idiom) ─────────────────────────

/** White 2×2 for the unused array slots — the shader's loop breaks before
 *  sampling them, but three still binds the whole array. Shared with the
 *  road-layer catalogue (S26). */
export const whiteTex = (() => {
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
  /** The packed normal+rough per layer (white placeholder slots — the
   *  shader's loop guard never samples unused ones). */
  normal: { value: Array.from({ length: TEX_LAYER_MAX }, (): THREE.Texture => whiteTex) },
  /** x opacity · y bandLow · z bandHigh · w variation */
  a: { value: Array.from({ length: TEX_LAYER_MAX }, v4) },
  /** x blend · y mask mode (0 none / 1 noise / 2 hydrology) ·
   *  z normal G flip (1 = DirectX file) · w spare */
  b: { value: Array.from({ length: TEX_LAYER_MAX }, v4) },
  /** x maskScale · y maskOpacity (the Perlin mask's two sliders) · z,w spare */
  c: { value: Array.from({ length: TEX_LAYER_MAX }, v4) },
};

const MASK_MODE: Record<TextureMask, number> = { none: 0, noise: 1, hydrology: 2 };

/** Write one layer list into the shared uniforms — every linked program reads
 *  the new values on the next frame; no material rebuild, no recompile. */
export function applyLayers(layers: TextureLayer[]): void {
  const n = Math.min(layers.length, TEX_LAYER_MAX);
  for (let i = 0; i < TEX_LAYER_MAX; i++) {
    const l = i < n ? layers[i] : null;
    const entry = l ? CATALOG.find((e) => e.id === l.texture) : null;
    layerUniforms.albedo.value[i] = l ? layerTexture(l.texture) : whiteTex;
    layerUniforms.normal.value[i] = l ? layerNormalTexture(l.texture) : whiteTex;
    if (l) {
      layerUniforms.a.value[i].set(l.opacity, l.bandLow, l.bandHigh, l.variation);
      layerUniforms.b.value[i].set(
        l.blend, MASK_MODE[l.mask], entry?.nflip ?? 0, 0);
      layerUniforms.c.value[i].set(l.maskScale, l.maskOpacity, 0, 0);
    } else {
      layerUniforms.a.value[i].set(0, 0, 0, 0);
      layerUniforms.b.value[i].set(0, 0, 0, 0);
      layerUniforms.c.value[i].set(0, 0, 0, 0);
    }
  }
  layerUniforms.count.value = n;
}