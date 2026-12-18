import * as THREE from 'three';
// S17 (D1/D2): the field terrain model — the chunk grid samples either the
// strip heightAt below or the world-space field. The import cycle (fieldTerrain
// imports fbm from here) is fn-level-use only: both modules' top-level code is
// declarations/constants, safe under any load order.
import {
  fieldSlopeAt, fieldTerrainHeight, getGradingGap, getTerrainModel,
  gradedTerrainHeight, roadPlane,
} from './fieldTerrain';
import type { TrackDef } from './trackDef';
import { TrackSpine, type ColliderSpec } from './track';
import { makeTileableNormalMap } from '../render/normals';
import {
  valueNoise2D, fbm as tileFbm, makeGrainTexture, makeNormalFromHeight,
} from '../render/textures';
import type { Noise2D } from '../render/textures';
import {
  zoneMixAt, zonesForTrack, blendLandform, buildZoneField, sampleZoneField,
  type ZoneField, type ZoneKind,
} from './zones';
// S24 (D13): terrain texture layers — the shared uniform holder + catalogue
// live in terrainLayers; this module links the uniforms and blends the weights.
import { layerUniforms, TEX_LAYER_MAX } from './terrainLayers';

// ── simplex-style value noise + fBm (TDD §4.1: fBm heightmap, 8 m grid) ─────
// Compact seeded gradient noise; periodic in the arguments where callers need
// seam-free tiling (impostor ridge uses circular sampling).
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PERM = (() => {
  const rnd = mulberry32(1337);
  const p = new Uint8Array(512);
  const base = [...Array(256).keys()];
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [base[i], base[j]] = [base[j], base[i]];
  }
  for (let i = 0; i < 512; i++) p[i] = base[i & 255];
  return p;
})();

const GRAD = [[1, 1], [-1, 1], [1, -1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]];

function noise2(x: number, y: number): number {
  const X = Math.floor(x) & 255, Y = Math.floor(y) & 255;
  const xf = x - Math.floor(x), yf = y - Math.floor(y);
  const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
  const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
  const g = (ix: number, iy: number, dx: number, dy: number): number => {
    const gr = GRAD[PERM[PERM[ix] + iy] & 7];
    return gr[0] * dx + gr[1] * dy;
  };
  const n00 = g(X, Y, xf, yf);
  const n10 = g(X + 1, Y, xf - 1, yf);
  const n01 = g(X, Y + 1, xf, yf - 1);
  const n11 = g(X + 1, Y + 1, xf - 1, yf - 1);
  return THREE.MathUtils.lerp(
    THREE.MathUtils.lerp(n00, n10, u), THREE.MathUtils.lerp(n01, n11, u), v,
  ); // ≈ −1..1
}

export function fbm(x: number, y: number, seed: number, octaves = 4): number {
  let sum = 0, amp = 1, freq = 1, norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += noise2(x * freq + seed * 101.7 + o * 31.3, y * freq - seed * 57.1 + o * 17.9) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

// ── zone field cache (LANDSCAPE batch) ────────────────────────────────────────
// heightAt callers (props/vegetation/main) carry no spine sample, so the world
// zone field (zones.ts) is built lazily per track id: buildTerrainChunk primes
// it from the live spine; a heightAt call that happens first falls back to a
// one-off TrackSpine bake (deterministic → identical samples, once per track).
const zoneFields = new Map<string, ZoneField | null>();

function primeZoneField(def: TrackDef, spine: TrackSpine): void {
  if (zoneFields.has(def.id)) return;
  zoneFields.set(def.id, zonesForTrack(def.id).length === 0
    ? null
    : buildZoneField(def.id, spine.samples, def.terrainHalfWidth));
}

function getZoneField(def: TrackDef): ZoneField | null {
  let f = zoneFields.get(def.id);
  if (f === undefined) {
    f = zonesForTrack(def.id).length === 0
      ? null
      : buildZoneField(def.id, new TrackSpine(def).samples, def.terrainHalfWidth);
    zoneFields.set(def.id, f);
  }
  return f;
}

// Module scratch — heightAt stays allocation-free (pure math, any call rate).
const KW_SCRATCH = new Float32Array(16); // zone kind weights (≤ 5 per table)
const LF_SCRATCH = new Float32Array(6);  // blended landform profile

// ── landform features (LANDSCAPE batch) ───────────────────────────────────────
// Six world-space features, each gated by its blended zone weight so only the
// active ones pay the noise cost. All deterministic (seeded), allocation-free.

/** Wind direction of the dune ripple field (radians, per track seed). */
function duneAxis(seed: number): number {
  return ((seed % 97) / 97) * Math.PI;
}

/** Ridged fBm creases (1 − |n| per octave): sharp ridge lines / escarpments. */
function ridgeLine(x: number, z: number, seed: number): number {
  let sum = 0, amp = 1, freq = 1 / 150, norm = 0;
  for (let o = 0; o < 3; o++) {
    const n = noise2(x * freq + seed * 37.1 + o * 13.7, z * freq - seed * 23.9 + o * 29.3);
    sum += Math.max(0, 1 - Math.abs(n)) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm; // 0..1, peaks along the crease set
}

/** Directional dune ripples + larger dune undulation (−1..1), meandering crests. */
function duneField(x: number, z: number, seed: number): number {
  const ang = duneAxis(seed);
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const u = x * ca + z * sa;
  const v = -x * sa + z * ca;
  const wob = fbm(v / 85, u / 260, seed + 41, 2) * 7; // crest meander (m)
  const rip = Math.sin((u + wob) * (2 * Math.PI / 34));
  const big = Math.sin((u + wob * 1.7) * (2 * Math.PI / 82) + 1.3);
  return rip * 0.42 + big * 0.58;
}

/** Incised wash channel / cut bank centreline mask (0..1, 1 = channel floor). */
function washMask(x: number, z: number, seed: number): number {
  const n = fbm(x / 210 + 5.5, z / 210 + 7.7, seed + 53, 3);
  const c = Math.max(0, 1 - Math.abs(n) / 0.42);
  return c * c;
}

/** Smooth hollow / drift bowl mask (0..1, 1 = deepest). */
function bowlMask(x: number, z: number, seed: number): number {
  const n = fbm(x / 175 - 6.1, z / 175 + 4.8, seed + 67, 2);
  const b = Math.min(1, Math.max(0, -(n + 0.22) / 0.68));
  return b * b;
}

/** Sparse sharp rock outcrop bumps (0..1). */
function outcropMask(x: number, z: number, seed: number): number {
  const n = fbm(x / 34 + 1.9, z / 34 - 3.3, seed + 83, 2);
  const o = Math.min(1, Math.max(0, n - 0.3) / 0.5);
  return o * o;
}

/** Contour-locked terrace quantisation: 5.5 m benches with smoothed risers.
 *  Risers stay wide on gentle ground (the riser window is 1.4 m of height, so
 *  a 0.1 slope spreads it over ~14 m) — bench-and-bank farmland / mesa reads. */
function terraceOf(h: number): number {
  const f = h / 5.5;
  const q = Math.floor(f);
  const u = f - q; // 0..1 within the band
  const p = u < 0.62 ? 0 : u > 0.88 ? 1 : (u - 0.62) / 0.26;
  const s = p * p * (3 - 2 * p);
  return (q + s) * 5.5;
}

/** Backbone height + zone-modulated landform kit (metres, PRE-terrainAmp). */
function zoneShapedHeight(def: TrackDef, x: number, z: number, hBack: number): number {
  const field = getZoneField(def);
  if (field === null) return hBack;
  const k = sampleZoneField(field, x, z, KW_SCRATCH);
  if (k === 0) return hBack;
  blendLandform(field.kinds, KW_SCRATCH, LF_SCRATCH);
  let h = hBack;
  if (LF_SCRATCH[3] > 0.004) h += (terraceOf(h) - h) * (LF_SCRATCH[3] * 0.85);
  if (LF_SCRATCH[0] > 0.004) h += LF_SCRATCH[0] * 19 * ridgeLine(x, z, def.seed);
  if (LF_SCRATCH[1] > 0.004) h += LF_SCRATCH[1] * 5 * duneField(x, z, def.seed);
  if (LF_SCRATCH[2] > 0.004) h -= LF_SCRATCH[2] * 6.5 * washMask(x, z, def.seed);
  if (LF_SCRATCH[4] > 0.004) h -= LF_SCRATCH[4] * 6 * bowlMask(x, z, def.seed);
  if (LF_SCRATCH[5] > 0.004) h += LF_SCRATCH[5] * 4.2 * outcropMask(x, z, def.seed);
  return h;
}

/**
 * Mountain height field (metres) at a world position, corridor-flattened.
 * `lateral` is the SIGNED offset from the spline (m); `bank` is the sample's
 * superelevation (rad). Inside the corridor the terrain follows the banked
 * road plane — parallel to the ribbon, 5 cm under the asphalt — so the road
 * never floats and its edges never become cliffs a car can wedge under
 * (TDD §4.1). Beyond corridorHalf it blends into the fBm ranges.
 *
 * LANDSCAPE batch: on top of the unchanged backbone ranges, the zone-modulated
 * landform kit (ridge lines, dune fields, washes, terraces, bowls, outcrops —
 * zones.ts LANDFORM, blended through the world zone field) shapes the relief
 * per zone. Features live entirely in the `h` term, so the corridor flatten +
 * flat² apron blend are untouched, and they scale with terrainAmp (0 → flat
 * city ground, features skipped; the drag strip and downtown stay exactly as
 * before). The field is a pure function of WORLD position, so overlapping
 * strips and the loop seam stay consistent (zones.ts world-field convention).
 */
export function heightAt(
  x: number, z: number, def: TrackDef, lateral: number, bank = 0, elev = 0,
): number {
  const base = fbm(x / 420, z / 420, def.seed, 4);          // broad ranges
  const ridge = Math.abs(fbm(x / 160 + 9.2, z / 160 - 4.4, def.seed + 7, 3)); // ridged detail
  // Operator 2026-12-14 ("variation of the terrain - both geometry, shadows,
  // bumpmaps, textures"): the 420/160 m octaves leave everything inside the
  // corridor apron as a featureless plane — the visible roadside read flat in
  // every crop. A 48 m / 2-octave mid-scale undulation (±1.1 m) plus an apron
  // blend that starts +4 m out (was corridorHalf → +100) puts relief under
  // the low sun where the eye actually reads it; the 8 m grid samples it six
  // times per wave, and slopeAt/props follow the same field.
  const micro = fbm(x / 48 + 31.7, z / 48 - 12.3, def.seed + 21, 2);
  // terrainAmp 0 flattens to city ground; 1 (default) is the full mountain field
  const amp = def.terrainAmp ?? 1;
  let h = (base * 0.65 + 0.55) * 55 + ridge * 26 + micro * 1.1;
  if (amp > 0) h = zoneShapedHeight(def, x, z, h);
  h *= amp;
  // Course elevation (spine sample's `elev`) rides the plane so the corridor
  // terrain climbs and dips WITH the ribbon instead of staying at y = 0 under
  // it (operator 2026-12-14). Constant across lateral: the plane never shears
  // against the ribbon edge at the corridor blend.
  // S17: the plane expression lives in fieldTerrain.roadPlane — ONE formula
  // shared by the strip and field paths (byte-identical here; the deep -0.25
  // skin was A/B-tested in phase 2 and REVERTED: it regressed the drag sweep
  // roll 19.4°→44.3°; the ±8 curvature filter was the actual cluster fix —
  // SOAK.md "Phase 2").
  const plane = roadPlane(lateral, bank, elev);
  const flat = THREE.MathUtils.smoothstep(
    Math.abs(lateral), def.corridorHalf + 4, def.corridorHalf + 46,
  );
  // flat² keeps the near-roadside apron flat (gravel trap, not ramp): the fBm
  // ranges only rise far out, past the off-road reset boundary. S19 (D3):
  // the shared grading blend routes through gradedTerrainHeight — gap 0 is
  // the plain lerp above (byte-identical), 0 < gap ≤ 0.5 grades the band,
  // above it the corridor flatten is off (the viaduct stands over nature).
  return gradedTerrainHeight(plane, h, flat, getGradingGap(), lateral);
}

/** Slope magnitude (0..~1) via central differences — prop scatter rejection. */
export function slopeAt(
  x: number, z: number, def: TrackDef, lateral: number, bank = 0, elev = 0,
): number {
  const e = 6;
  const dx = heightAt(x + e, z, def, lateral, bank, elev) - heightAt(x - e, z, def, lateral, bank, elev);
  const dz = heightAt(x, z + e, def, lateral, bank, elev) - heightAt(x, z - e, def, lateral, bank, elev);
  return Math.hypot(dx, dz) / (2 * e);
}

let groundTex: THREE.CanvasTexture | null = null;
let groundNormal: THREE.CanvasTexture | null = null; // phase 8: shared tiled normal

// GREEN & GROUND realism: two-scale macro patchiness + subtle roughness grain.
// A pure height/slope gradient reads clay-flat from any lingering camera; the
// textures.ts tileable value noise at ~40 m and ~120 m scales gives the ground
// large-scale blotch the 8 m grid texture cannot carry. World-space (not
// chunk-local) so patches stay stable across chunks and across the loop seam.
let patch40: Noise2D | null = null;   // ~40 m features
let patch120: Noise2D | null = null;  // ~120 m features
let patch12: Noise2D | null = null;   // ~12 m features (operator: "bland and
                                      // sterile" — the 40/120 m blotch alone
                                      // reads flat at road speed)

/** Three octaves of patchiness (12 m + 40 m + 120 m), ±26% value multiplier.
 *  Operator batch: "the landscape needs some love — bland and sterile". The
 *  old two-octave ±12% blotch read as flat paint at road speed; the mid
 *  octave breaks the shoulder into dirt patches and the amplitude lift makes
 *  the variation readable without touching the zone tints. */
function macroPatch(x: number, z: number): number {
  patch40 ??= valueNoise2D(4011, 64);
  patch120 ??= valueNoise2D(8612, 64);
  patch12 ??= valueNoise2D(5331, 64);
  // 64 lattice cells per unit: sampling at x/768 → ~12 m cells, x/2560 → ~40 m,
  // x/7680 → ~120 m. The fine octave rides an 8 m vertex grid, so 12 m cells
  // sat at the Nyquist limit and aliased into cloudy ground blotches (operator
  // 2026-12-16); 16 m cells keep the breaking-up role without the moire.
  const a = tileFbm(patch40, x / 2560, z / 2560, 2) - 0.5; // ≈ ±0.5
  const b = tileFbm(patch120, x / 7680, z / 7680, 2) - 0.5;
  const c = tileFbm(patch12, x / 1024, z / 1024, 2) - 0.5;
  // Round 5 ("they're too bland" — all terrains): ±20% → ±26% macro blotch.
  // 2026-12-16: fine-octave weight trimmed 0.28 → 0.22 as its cell size grew.
  return (a * 0.5 + b * 0.24 + c * 0.22) * 0.52;
}

let groundRough: THREE.DataTexture | null = null;
/** makeGrainTexture lifted into [0.84, 0.94] — the roughnessMap multiplies
 *  material.roughness, so raw mid-gray grain would turn the ground glossy;
 *  this keeps the speckle subtle and matte. Shared module-level texture. */
function getGroundRoughness(): THREE.DataTexture {
  if (groundRough) return groundRough;
  const tex = makeGrainTexture({ size: 256, seed: 0x9a21, contrast: 0.3 });
  const d = tex.image.data as Uint8Array;
  for (let i = 0; i < d.length; i += 4) {
    const v = Math.round(255 * (0.89 + (d[i] / 255 - 0.5) * 0.34));
    d[i] = v; d[i + 1] = v; d[i + 2] = v;
  }
  tex.needsUpdate = true;
  groundRough = tex;
  return tex;
}

function makeGroundTexture(): THREE.CanvasTexture {
  // LANDSCAPE batch: the old random 2 px dot speckle read as harsh noise once
  // tiled; smooth fbm blotches + fine grain at the same 8 m tile scale stay
  // neutral under the per-family detail blend (family kits do the character).
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const nA = valueNoise2D(777, 64);
  const nB = valueNoise2D(1777, 64);
  const inv = 1 / size;
  for (let y = 0; y < size; y++) {
    const v = y * inv;
    for (let x = 0; x < size; x++) {
      const u = x * inv;
      const blotch = tileFbm(nA, u * 3, v * 3, 3) - 0.5;
      const grain = tileFbm(nB, u * 14, v * 14, 2) - 0.5;
      const m = 0.92 + blotch * 0.09 + grain * 0.05; // ≈ [0.85, 1.0] linear
      // sRGB-encode the linear multiplier (the map is sampled sRGB-decoded).
      const s = m <= 0.0031308 ? 12.92 * m : 1.055 * Math.pow(m, 1 / 2.4) - 0.055;
      const b = Math.round(Math.min(1, Math.max(0, s)) * 255);
      const o = (y * size + x) * 4;
      d[o] = b; d[o + 1] = b; d[o + 2] = b; d[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.userData.shared = true;
  return tex;
}

// ── per-family ground detail kit (LANDSCAPE batch: zone-varied textures) ──────
// One detail set per ground FAMILY (4): RGB = linear albedo multiplier
// (NoColorSpace — a multiplier map is data, not colour; the detail only
// darkens, values clip at 1.0), A = roughness multiplier. Per-family normal
// maps carry the relief character (cracks vs ripples vs drifts vs clods).
// Built lazily per family on first use, module-level shared (userData.shared —
// chunk teardown never disposes them). The terrain material stays
// single-mesh-per-chunk: buildTerrainChunk's onBeforeCompile blends the sets by
// a per-vertex family-weight attribute (aFamW) — no extra draws, no extra
// materials. Families group the zone kinds by ground character:
//   organic (forest/meadow/field/bog) · rock (urban/rock/scree/mesa)
//   snow (snowfield/tundra) · arid (coast/drywash/dunes)
const FAM_ORGANIC = 0, FAM_ROCK = 1, FAM_SNOW = 2, FAM_ARID = 3;
const FAM_COUNT = 4;
const FAM_SIZE = 256;

const FAMILY_OF_KIND: Record<ZoneKind, number> = {
  forest: FAM_ORGANIC, meadow: FAM_ORGANIC, field: FAM_ORGANIC, bog: FAM_ORGANIC,
  coast: FAM_ARID, urban: FAM_ROCK,
  snowfield: FAM_SNOW, tundra: FAM_SNOW,
  drywash: FAM_ARID, dunes: FAM_ARID,
  rock: FAM_ROCK, scree: FAM_ROCK, mesa: FAM_ROCK,
};

interface FamilyTextures {
  det: THREE.CanvasTexture; // RGBA: rgb albedo multiplier (linear), a roughness
  nrm: THREE.CanvasTexture; // tangent-space relief
}
const famTexCache: (FamilyTextures | null)[] = [null, null, null, null];

/** Neutral 2×2 placeholder for families a track never uses (weights stay 0). */
let neutralTex: { det: THREE.DataTexture; nrm: THREE.DataTexture } | null = null;
function getNeutralTex(): { det: THREE.DataTexture; nrm: THREE.DataTexture } {
  if (neutralTex) return neutralTex;
  const mk = (bytes: number[]): THREE.DataTexture => {
    const t = new THREE.DataTexture(new Uint8Array(bytes), 2, 2);
    t.colorSpace = THREE.NoColorSpace;
    t.needsUpdate = true;
    t.userData.shared = true;
    return t;
  };
  neutralTex = {
    det: mk([255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255]),
    nrm: mk([128, 128, 255, 255, 128, 128, 255, 255, 128, 128, 255, 255, 128, 128, 255, 255]),
  };
  return neutralTex;
}

/** Wrapping random-walk crack polylines stamped into a height field (tileable,
 *  same convention as the asphalt cracks in render/textures.ts). */
function makeCrackField(size: number, seed: number, walks: number): Float32Array {
  const rnd = mulberry32(seed);
  const f = new Float32Array(size * size);
  for (let c = 0; c < walks; c++) {
    let cx = rnd() * size, cy = rnd() * size;
    let a = rnd() * Math.PI * 2;
    const steps = 26 + Math.floor(rnd() * 38);
    for (let s = 0; s < steps; s++) {
      a += (rnd() - 0.5) * 1.2;
      cx += Math.cos(a) * 2.4;
      cy += Math.sin(a) * 2.4;
      const wx = Math.floor(cx), wy = Math.floor(cy);
      const stamp = (px: number, py: number, d: number): void => {
        const xi = ((px % size) + size) % size;
        const yi = ((py % size) + size) % size;
        f[yi * size + xi] = Math.min(1, f[yi * size + xi] + d);
      };
      stamp(wx, wy, 0.4);
      stamp(wx + 1, wy, 0.18); stamp(wx - 1, wy, 0.18);
      stamp(wx, wy + 1, 0.18); stamp(wx, wy - 1, 0.18);
    }
  }
  return f;
}

/** Build one family's detail + normal pair (256², one-shot, seeded). */
function makeFamilyTextures(fam: number): FamilyTextures {
  const size = FAM_SIZE;
  const inv = 1 / size;
  const seed = 0x31f0 + fam * 7919;
  const nMacro = valueNoise2D(seed, 64);
  const nGrain = valueNoise2D(seed + 101, 64);
  const nMid = valueNoise2D(seed + 211, 64);
  const ang = duneAxis(seed);
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const cracks = fam === FAM_ROCK ? makeCrackField(size, seed + 313, 14) : null;

  const detCanvas = document.createElement('canvas');
  detCanvas.width = detCanvas.height = size;
  const detCtx = detCanvas.getContext('2d')!;
  const detImg = detCtx.createImageData(size, size);
  const dd = detImg.data;
  const hCanvas = document.createElement('canvas');
  hCanvas.width = hCanvas.height = size;
  const hCtx = hCanvas.getContext('2d')!;
  const hImg = hCtx.createImageData(size, size);
  const hd = hImg.data;

  for (let y = 0; y < size; y++) {
    const v = y * inv;
    for (let x = 0; x < size; x++) {
      const u = x * inv;
      const macro = tileFbm(nMacro, u * 3, v * 3, 3) - 0.5;   // blotches
      const grain = tileFbm(nGrain, u * 16, v * 16, 2) - 0.5; // fine grain
      let m = 1, rough = 0.9, height = 0.5;
      // Round 5 ("they're too bland" — ALL terrains): every family's albedo
      // window widened ~×1.5 off the old near-flat multipliers, so each ground
      // character carries visible patchwork instead of one flat tint.
      if (fam === FAM_ORGANIC) {
        // soil clods + patchy moss: mid-freq clump mask, matte roughness.
        const clump = tileFbm(nMid, u * 5, v * 5, 3);
        const cs = Math.min(1, Math.max(0, (clump - 0.42) / 0.34));
        m = (0.90 + macro * 0.11 + grain * 0.07) * (0.92 + cs * 0.10);
        rough = 0.87 + macro * 0.05 + grain * 0.05 - cs * 0.05;
        height = tileFbm(nMid, u * 6, v * 6, 3);
      } else if (fam === FAM_ROCK) {
        // cracked pavement / rock: wrapping crack grooves darken + roughen.
        const cr = cracks![y * size + x];
        m = 0.895 + macro * 0.10 + grain * 0.07 - cr * 0.32;
        rough = 0.885 + grain * 0.05 + cr * 0.09;
        height = tileFbm(nMid, u * 7, v * 7, 3) * 0.5 + (1 - cr) * 0.45;
      } else if (fam === FAM_SNOW) {
        // wind-scoured drifts: patchy low roughness (ice); round 5 lifts the
        // albedo window off the old near-flat 0.985 ±1.5%.
        const scour = tileFbm(nMid, u * 2.5, v * 2.5, 2);
        m = 0.965 + macro * 0.06 + grain * 0.045;
        rough = 0.56 + scour * 0.26 + grain * 0.05;
        height = tileFbm(nMid, u * 3, v * 3, 2) * 0.7 + grain * 0.15;
      } else {
        // arid: fine ripple banding in phase with the seed's wind axis.
        // Round 5 ("clinical and artificial… variation in the textures on the
        // terrain"): the old ±6% albedo window vanished under desert exposure —
        // widened to ~±11% macro + 11% ripple banding so the dunes carry
        // visible sun-facing/shadowed patchwork instead of one flat cream.
        const wob = tileFbm(nMid, u * 4, v * 4, 2) * 5;
        // Round 5: 14 cycles/tile ≈ 0.6 m bands mip-blur away at road distance
        // (the "flat cream" read); 5 cycles ≈ 1.6 m survives to ~80 m.
        const rip = 0.5 + 0.5 * Math.sin((u * ca + v * sa) * Math.PI * 5 + wob);
        m = 0.87 + macro * 0.11 + grain * 0.06 + rip * 0.13;
        rough = 0.885 + rip * 0.045 + grain * 0.03;
        height = rip * 0.55 + tileFbm(nGrain, u * 8, v * 8, 2) * 0.35;
      }
      m = Math.min(1, Math.max(0.62, m)); // operator: widen the detail range
      rough = Math.min(1, Math.max(0.45, rough));
      const o = (y * size + x) * 4;
      const mb = Math.round(m * 255);
      dd[o] = mb; dd[o + 1] = mb; dd[o + 2] = mb;
      dd[o + 3] = Math.round(rough * 255);
      const hb = Math.round(Math.min(1, Math.max(0, height)) * 255);
      hd[o] = hb; hd[o + 1] = hb; hd[o + 2] = hb; hd[o + 3] = 255;
    }
  }
  detCtx.putImageData(detImg, 0, 0);
  hCtx.putImageData(hImg, 0, 0);

  const det = new THREE.CanvasTexture(detCanvas);
  det.wrapS = det.wrapT = THREE.RepeatWrapping;
  det.colorSpace = THREE.NoColorSpace; // linear multiplier data, NOT colour
  det.generateMipmaps = true;
  det.minFilter = THREE.LinearMipmapLinearFilter;
  det.magFilter = THREE.LinearFilter;
  det.userData.shared = true;
  // Round 5: every family's relief lifted a notch with the albedo widening.
  const strength = fam === FAM_SNOW ? 0.8 : fam === FAM_ROCK ? 1.25
    : fam === FAM_ARID ? 1.2 : 1.2;
  const nrm = makeNormalFromHeight(hCanvas, strength); // wrap/mips/NoColorSpace
  nrm.userData.shared = true;
  return { det, nrm };
}

/** Lazily build every family this track's zone table can reach. */
function ensureFamilyTextures(fams: readonly number[]): void {
  for (const fam of fams) {
    if (famTexCache[fam] === null) famTexCache[fam] = makeFamilyTextures(fam);
  }
}

/**
 * Terrain strip chunk: a ribbon-parallel heightfield patch in (along, lateral)
 * space — 8 m grid, corridor-flattened, vertex-coloured by height/slope/zone
 * accents, per-zone ground detail blended in-shader (aFamW family weights),
 * trimesh collider tagged gravel (TDD §4.1/§4.4). One mesh, one material, no
 * extra draws per chunk.
 */
/** S24 (D13): the per-layer blend blocks, UNROLLED at build time with
 *  literal array indices — GLSL ES sampler arrays only accept constant
 *  integral expressions as indices (SwiftShader/ANGLE enforce it; a loop
 *  index does not qualify), so the runtime loop becomes TEX_LAYER_MAX
 *  literal-index blocks, each gated by a uniform compare on the live count. */
function textureLayerBlendGLSL(): string {
  const blocks: string[] = [];
  for (let li = 0; li < TEX_LAYER_MAX; li++) {
    blocks.push(`
  if (uTexLayerCount > ${li}) {
    vec4 A = uTexLayerA[${li}];
    vec4 B = uTexLayerB[${li}];
    // The wobble shifts BOTH edges together (the band keeps its width and
    // wanders): ±variation × FULL band width, one noise cell per ~12 m,
    // de-phased per layer so stacked layers don't wobble in lockstep. The
    // full-width amplitude is deliberate: a half-width one can never carry
    // an edge past a point near the band centre (|wobble| < half-width),
    // which made the Variation slider inert for centred bands (S24 leg 4).
    float wob = (tNoise(vWPos.xz / 12.0 + ${(li * 7.31).toFixed(2)}) - 0.5)
              * 2.0 * A.w * (A.z - A.y);
    float lo = A.y + wob;
    float hi = A.z + wob;
    float e = B.x > 0.001
      ? smoothstep(lo - B.x, lo, vWPos.y) * (1.0 - smoothstep(hi, hi + B.x, vWPos.y))
      : step(lo, vWPos.y) * step(vWPos.y, hi);
    float m = 1.0;
    int mask = int(B.y + 0.5);
    if (mask == 1) {
      // The two Perlin sliders: C.x scales the patch period (~3..30 m, the
      // second octave keeps the 0.41 ratio), C.y gains the mask alpha —
      // 0 = all black (the layer is masked out), 1 = full patchiness.
      float ps = mix(3.0, 30.0, uTexLayerC[${li}].x);
      float fb = tNoise(vWPos.xz / ps) * 0.62
               + tNoise(vWPos.xz / (ps * 0.41) + 11.1) * 0.38;
      m = smoothstep(0.38, 0.62, fb) * uTexLayerC[${li}].y;
    } else if (mask == 2) {
      m = 1.0 - smoothstep(uTexDatum, uTexDatum + 0.25, vWPos.y);
    }
    float w = clamp(A.x * e * m, 0.0, 1.0);
    gTexW[${li}] = w; // the roughness / normal blocks read these later
    if (w > 0.001) {
      diffuseColor.rgb = mix(diffuseColor.rgb, texture2D(uTexLayerAlbedo[${li}], lu).rgb, w);
    }
  }`);
  }
  return blocks.join('');
}

/** The unrolled per-layer roughness accumulate — gTexW-weighted; roughness
 *  rides the packed normal's alpha channel. */
function textureLayerRoughGLSL(): string {
  const blocks: string[] = [];
  for (let li = 0; li < TEX_LAYER_MAX; li++) {
    blocks.push(`
  if (uTexLayerCount > ${li} && gTexW[${li}] > 0.001) {
    lrAcc += texture2D(uTexLayerNormal[${li}], lru).a * gTexW[${li}];
    lrW += gTexW[${li}];
  }`);
  }
  return blocks.join('');
}

/** The unrolled per-layer tangent-normal accumulate — gTexW-weighted, the
 *  DirectX G flip per layer flag (B.z). */
function textureLayerNrmGLSL(): string {
  const blocks: string[] = [];
  for (let li = 0; li < TEX_LAYER_MAX; li++) {
    blocks.push(`
  if (uTexLayerCount > ${li} && gTexW[${li}] > 0.001) {
    vec3 nt = texture2D(uTexLayerNormal[${li}], lnu).xyz * 2.0 - 1.0;
    nt.g *= mix(1.0, -1.0, uTexLayerB[${li}].z);
    lnAcc += nt * gTexW[${li}];
    lnW += gTexW[${li}];
  }`);
  }
  return blocks.join('');
}

export function buildTerrainChunk(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
): { group: THREE.Group; colliders: ColliderSpec[] } {
  const group = new THREE.Group();
  const per = spine.samplesPerChunk();
  const i0 = chunkIndex * per;
  const i1 = Math.min(spine.samples.length - 1, i0 + per);
  if (i1 <= i0) return { group, colliders: [] };

  // LANDSCAPE batch: world zone field for this track (primed from the live
  // spine) + the family detail kits its zone table can reach.
  primeZoneField(def, spine);
  const field = getZoneField(def);
  const fams = new Set<number>();
  if (field) for (const k of field.kinds) fams.add(FAMILY_OF_KIND[k]);
  else fams.add(FAM_ORGANIC); // no zones (drag strip): neutral organic ground
  ensureFamilyTextures([...fams]);
  const vKw = new Float32Array(16); // per-vertex zone kind weights (build-time)

  groundTex ??= makeGroundTexture();
  const ALONG = Math.max(8, Math.round((i1 - i0) * def.sampleSpacing / 8));
  const HALF = def.terrainHalfWidth;
  const ACROSS = Math.round(HALF * 2 / 8);

  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  // Zone tint strength over the base h/slope palette (zones.ts groundTint).
  const ZONE_TINT = 0.48;
  // Kind indices for the LANDSCAPE-batch accents (−1 = track has no such zone).
  const iMesa = field ? field.kinds.indexOf('mesa') : -1;
  const iDunes = field ? field.kinds.indexOf('dunes') : -1;
  const iTundra = field ? field.kinds.indexOf('tundra') : -1;
  const iScree = field ? field.kinds.indexOf('scree') : -1;
  const iBog = field ? field.kinds.indexOf('bog') : -1;
  const iDry = field ? field.kinds.indexOf('drywash') : -1;
  const colorFor = (
    h: number, slope: number, x: number, z: number, t: number,
    kw: Float32Array, kN: number,
  ): void => {
    // valley scrub → rock → snow, modulated by slope (steep = rock), then the
    // zone palette crossfade (GREEN & GROUND: zones.ts blends groundTint along
    // the route with ±0.04 windows, loop-seam safe), macro patches (±12%) and
    // a wet-ish dirt-grime shoulder within corridorHalf + 6 m of the ribbon.
    const th = THREE.MathUtils.clamp(h / 70, 0, 1);
    const steep = THREE.MathUtils.clamp(slope * 1.6, 0, 1);
    const k = 1 + macroPatch(x, z);
    const zp = zoneMixAt(def.id, t);
    // Round 6: the shoulder grime band moved to the fragment shader (evaluated
    // per fragment from vLat). Baked here it ramped across the 8 m vertex grid
    // and folded into a sharp tonal line outside the ribbon (operator crop:
    // "this line is unnaturally sharp").
    let r: number, g: number, b: number;
    if (def.id === 'desert') {
      // Week 13 — sand flats grading into red-rock mesas; no snow line here.
      r = THREE.MathUtils.lerp(0.72, 0.56, th);
      g = THREE.MathUtils.lerp(0.62, 0.4, th);
      b = THREE.MathUtils.lerp(0.42, 0.28, th);
    } else {
      r = THREE.MathUtils.lerp(0.16, 0.34, th);
      g = THREE.MathUtils.lerp(0.22, 0.34, th);
      b = THREE.MathUtils.lerp(0.14, 0.36, th);
      if (th > 0.82) { // snow line
        const sn = (th - 0.82) / 0.18;
        r = THREE.MathUtils.lerp(r, 0.72, sn);
        g = THREE.MathUtils.lerp(g, 0.75, sn);
        b = THREE.MathUtils.lerp(b, 0.8, sn);
      }
    }
    // Zone tint over the base palette — snow line and steep-rock still win.
    r = THREE.MathUtils.lerp(r, zp.groundTint[0], ZONE_TINT);
    g = THREE.MathUtils.lerp(g, zp.groundTint[1], ZONE_TINT);
    b = THREE.MathUtils.lerp(b, zp.groundTint[2], ZONE_TINT);
    // ── LANDSCAPE batch: per-zone character accents, driven by the WORLD-space
    // zone field weights (continuous across strip overlaps AND the loop seam —
    // the field accumulates stamps from both sides of t = 1→0, zones.ts header).
    if (kN > 0) {
      if (iMesa >= 0 && kw[iMesa] > 0.01) {
        // red-rock strata banding locked to height contours.
        const w = kw[iMesa];
        const st = 0.5 + 0.5 * Math.sin(h * 1.15 + macroPatch(x, z) * 2.5);
        const m = 1 - w * 0.11 * st;
        r *= m; g *= m; b *= m * 0.985;
      }
      if (iDunes >= 0 && kw[iDunes] > 0.01) {
        // Ripple shading in phase with the dune geometry (duneField).
        // Operator crop 2026-12-14 (desert shoulder): the sand read as one
        // flat cream wedge — ripple amplitude doubled, plus a macro-patch
        // crust mottle (warm sand ↔ pale crust) so the slope carries colour
        // variation at every distance, not just the near-field texture.
        // Round 5 ("clinical and artificial"): ripple shading and the crust
        // hue shift both deepened so the dunes carry sun-facing/shadowed
        // patchwork at every distance, not just the near-field texture.
        const w = kw[iDunes];
        const m = 1 - w * 0.22 * (0.5 + 0.5 * duneField(x, z, def.seed));
        r *= m; g *= m; b *= m * 0.98;
        const cp = 0.5 + 0.5 * macroPatch(x * 0.35 + 7.7, z * 0.35 - 4.2);
        const cw = w * cp * 0.45;
        r *= 1 + cw * 0.14; g *= 1 - cw * 0.08; b *= 1 - cw * 0.24;
      }
      if (iTundra >= 0 && kw[iTundra] > 0.01) {
        // patchy early snow on the tundra band.
        const w = kw[iTundra];
        const n = fbm(x / 48 + 3.3, z / 48 - 1.1, def.seed + 21, 2);
        const s = w * Math.min(1, Math.max(0, (n - 0.16) / 0.4)) * 0.5;
        r += (0.7 - r) * s; g += (0.73 - g) * s; b += (0.78 - b) * s;
      }
      if (iScree >= 0 && kw[iScree] > 0.01) {
        // loose rubble speckle.
        const w = kw[iScree];
        const m = 1 - w * 0.13 * (0.5 + 0.5 * noise2(x * 0.3 + 5.1, z * 0.3 - 2.7));
        r *= m; g *= m; b *= m;
      }
      if (iBog >= 0 && kw[iBog] > 0.01) {
        // wet dark mottle with a cool cast.
        const w = kw[iBog];
        const m = 1 - w * 0.12 * (0.5 + macroPatch(x * 0.6 + 9.1, z * 0.6 - 3.3) * 4);
        r *= m; g *= m; b *= m * 1.02;
      }
      if (iDry >= 0 && kw[iDry] > 0.01) {
        // damp dark channel floor in the washes.
        const w = kw[iDry];
        const m = 1 - w * 0.15 * washMask(x, z, def.seed);
        r *= m; g *= m; b *= m;
      }
    }
    // steep = exposed rock (desert mesas stay red-rock, others go grey)
    const kr = def.id === 'desert' ? 0.48 : 0.3;
    const kg = def.id === 'desert' ? 0.34 : 0.29;
    const kb = def.id === 'desert' ? 0.26 : 0.28;
    r = THREE.MathUtils.lerp(r, kr, steep);
    g = THREE.MathUtils.lerp(g, kg, steep);
    b = THREE.MathUtils.lerp(b, kb, steep);
    // BACKLOG #16(a) seam fringe + the grime band both live in the fragment
    // shader now (round 6): per-fragment ramps from vLat never fold on the 8 m
    // vertex grid, and the world-space noise patches mottle the shoulder.
    colors.push(r * k, g * k * 0.99, b * k * 0.95);
  };

  // Miter-joined cross-sections (metro-rebuild M2 wedge hunt, 2026-12-16):
  // the strip rows follow the spine frames, and at a SHARP kink — metropol's
  // 45° miter-chord corners turn the tangent ~45° over ~4 m of arc — the
  // frames of adjacent rows (8 m apart) swing far apart, and the fan of quads
  // between them leaves a wedge-shaped HOLE on the outside of the bend: the
  // y=−1 skirt disc showed through as a black band (evidence/metro/m2-corner
  // .jpeg, corner 0 outer miter). The classic ribbon-offset fix is the miter
  // join: each row's cross-section points along the bisector of the incoming
  // and outgoing segment normals, scaled 1/cos(half-angle), so the outer edge
  // runs through the offset-contour vertices and stays continuous. Straight
  // rows: bisector = the frame side, cos = 1 → geometry unchanged.
  const MITER_MAX = 3; // hairpin-ish curves get a truncated fan, not a spike
  const nSamp = spine.samples.length;
  const miterSide = (idx: number): { mx: number; mz: number } => {
    const sm = spine.samples[idx];
    // Neighbouring POSITIONS (not frames): the seam sample duplicates sample 0
    // with an identical frame, so a frame-based bisector at the kink would
    // miss half the turn. Closed spine wraps modulo uniqueCount.
    const ip = idx === 0 ? (def.closed ? spine.uniqueCount - 1 : 0) : idx - 1;
    const iq = idx === nSamp - 1 ? (def.closed ? 1 : nSamp - 1) : idx + 1;
    let ax = sm.x - spine.samples[ip].x;
    let az = sm.z - spine.samples[ip].z;
    let bx2 = spine.samples[iq].x - sm.x;
    let bz2 = spine.samples[iq].z - sm.z;
    const al = Math.hypot(ax, az), bl = Math.hypot(bx2, bz2);
    if (al < 1e-6 || bl < 1e-6) return { mx: sm.sx, mz: sm.sz };
    ax /= al; az /= al; bx2 /= bl; bz2 /= bl;
    // Segment normals, same handedness as the frames: (tz, −tx).
    const px = az, pz = -ax, qx = bz2, qz = -bx2;
    let mx = px + qx, mz = pz + qz;
    const ml = Math.hypot(mx, mz);
    if (ml < 1e-6) return { mx: sm.sx, mz: sm.sz }; // 180° reversal: frame
    mx /= ml; mz /= ml;
    const ca = mx * qx + mz * qz; // cos(half-angle) between the normals
    const k = ca > 1 / MITER_MAX ? 1 / ca : MITER_MAX;
    return { mx: mx * k, mz: mz * k };
  };

  const famsArr: number[] = [];
  // S17 (D1): the doc picked the terrain model before the ring built — the
  // whole chunk samples strip heightAt or the world-space field; the
  // corridor mask + road plane are shared (fieldTerrain.roadPlane).
  const fieldMode = getTerrainModel().mode === 'field';
  for (let a = 0; a <= ALONG; a++) {
    const idx = Math.round(THREE.MathUtils.lerp(i0, i1, a / ALONG));
    const sm = spine.samples[idx];
    const mt = miterSide(idx);
    for (let c = 0; c <= ACROSS; c++) {
      const lat = -HALF + (c / ACROSS) * HALF * 2;
      const x = sm.x + mt.mx * lat;
      const z = sm.z + mt.mz * lat;
      const h = fieldMode
        ? fieldTerrainHeight(x, z, def, lat, sm.bank, sm.elev)
        : heightAt(x, z, def, lat, sm.bank, sm.elev);
      positions.push(x, h, z);
      // World-stable 8 m tiles (LANDSCAPE batch fix): the old along-UV spanned
      // spine.length/8 tiles per CHUNK (~19× too dense → speckle aliasing).
      uvs.push(lat / 8, sm.s / 8);
      // Zone field at the vertex → kind weights (colorFor accents) + family
      // weights (shader detail blend). No zones / off-support → organic.
      let kN = 0;
      let f0 = 0, f1 = 0, f2 = 0, f3 = 0;
      if (field) {
        kN = sampleZoneField(field, x, z, vKw);
        for (let i = 0; i < kN; i++) {
          const fam = FAMILY_OF_KIND[field.kinds[i]];
          if (fam === FAM_ROCK) f1 += vKw[i];
          else if (fam === FAM_SNOW) f2 += vKw[i];
          else if (fam === FAM_ARID) f3 += vKw[i];
          else f0 += vKw[i];
        }
      }
      if (kN === 0) f0 = 1;
      famsArr.push(f0, f1, f2, f3);
      colorFor(
        h,
        fieldMode
          ? fieldSlopeAt(x, z, def, lat, sm.bank, sm.elev)
          : slopeAt(x, z, def, lat, sm.bank, sm.elev),
        x, z, sm.t, vKw, kN,
      );
    }
  }
  const row = ACROSS + 1;
  for (let a = 0; a < ALONG; a++) {
    for (let c = 0; c < ACROSS; c++) {
      const v0 = a * row + c;
      indices.push(v0, v0 + row, v0 + 1, v0 + 1, v0 + row, v0 + row + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  // Per-vertex ground-family weights (organic/rock/snow/arid) for the shader
  // detail blend — single mesh, single material, no extra draws.
  geo.setAttribute('aFamW', new THREE.Float32BufferAttribute(famsArr, 4));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  // The strip is a heightfield: every face must wind UP. Metro-rebuild M2
  // evidence (2026-12-16, tools/test-metro-step2 corner shot) caught
  // rectangular patches per chunk winding inverted — on the flat metropol
  // map the unlit down-facing normals read as black wedges on the ground.
  // Negating a down-facing vertex normal is exact for a flat inverted quad
  // (it IS the winding-correct up-normal), and cannot hurt a heightfield:
  // nothing here ever legitimately faces down.
  {
    const nor = geo.getAttribute('normal') as THREE.BufferAttribute;
    for (let i = 0; i < nor.count; i++) {
      if (nor.getY(i) < 0) nor.setXYZ(i, -nor.getX(i), -nor.getY(i), -nor.getZ(i));
    }
    nor.needsUpdate = true;
  }
  // Phase 8: shared tiled normal map (lazy, module-level) — ground relief
  // under the key light; the texture survives chunk teardown (materials are
  // per-chunk, textures are not disposed with them).
  if (!groundNormal) groundNormal = makeTileableNormalMap(8611, 256, 1.0);
  const neutral = getNeutralTex();
  const famDet: THREE.Texture[] = [];
  const famNrm: THREE.Texture[] = [];
  for (let f = 0; f < FAM_COUNT; f++) {
    const kit = famTexCache[f];
    famDet.push(kit ? kit.det : neutral.det);
    famNrm.push(kit ? kit.nrm : neutral.nrm);
  }
  const mat = new THREE.MeshStandardMaterial({
    map: groundTex, vertexColors: true, roughness: 1,
    // GREEN & GROUND: subtle grain roughness break-up (lifted to [0.84, 0.94]
    // so the ground stays matte); shared module-level texture.
    roughnessMap: getGroundRoughness(),
    // Bump depth up with the new mid-scale relief (operator: terrain
    // "bumpmaps" variation) — the tiled normal carries the close-up read.
    normalMap: groundNormal, normalScale: new THREE.Vector2(0.8, 0.8),
  });
  // LANDSCAPE batch: per-zone ground detail blend — single mesh, single
  // material, no extra draws. The per-vertex aFamW weights mix the four family
  // detail sets (RGB albedo multiplier + A roughness) and the four family
  // normal maps (added to the shared sine relief through the tangent frame).
  // Same onBeforeCompile source on every terrain material → one shared program.
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.tFamDet0 = { value: famDet[0] };
    shader.uniforms.tFamDet1 = { value: famDet[1] };
    shader.uniforms.tFamDet2 = { value: famDet[2] };
    shader.uniforms.tFamDet3 = { value: famDet[3] };
    shader.uniforms.tFamNrm0 = { value: famNrm[0] };
    shader.uniforms.tFamNrm1 = { value: famNrm[1] };
    shader.uniforms.tFamNrm2 = { value: famNrm[2] };
    shader.uniforms.tFamNrm3 = { value: famNrm[3] };
    shader.uniforms.uFamNrmScale = { value: 0.75 }; // operator: "shading" —
    // stronger per-family relief so the detail normals read on the shoulders
    shader.uniforms.uCorridorHalf = { value: def.corridorHalf };
    shader.uniforms.uRoadHalf = { value: def.roadWidth / 2 };
    // S24 (D13): the layer uniforms are ONE shared set of {value} objects
    // linked into every chunk material (the vegetation.ts idiom) —
    // terrainLayers.applyLayers() writes, all linked programs read on the
    // next frame; no material rebuild, no recompile.
    shader.uniforms.uTexLayerCount = layerUniforms.count;
    shader.uniforms.uTexDatum = layerUniforms.datum;
    shader.uniforms.uTexLayerAlbedo = layerUniforms.albedo;
    shader.uniforms.uTexLayerA = layerUniforms.a;
    shader.uniforms.uTexLayerB = layerUniforms.b;
    // S25: the packed normal+rough per layer + the Perlin mask sliders.
    shader.uniforms.uTexLayerNormal = layerUniforms.normal;
    shader.uniforms.uTexLayerC = layerUniforms.c;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec4 aFamW;
varying vec4 vFamW;
varying vec3 vWPos;
varying float vLat;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vFamW = aFamW;
vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
vLat = uv.x * 8.0; // uv.x = lat / 8 (world-stable 8 m tiles)
`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec4 vFamW;
varying vec3 vWPos;
varying float vLat;
uniform float uCorridorHalf;
uniform float uRoadHalf;
float tHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float tNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = tHash(i); float b = tHash(i + vec2(1.0, 0.0));
  float c = tHash(i + vec2(0.0, 1.0)); float d = tHash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
uniform sampler2D tFamDet0;
uniform sampler2D tFamDet1;
uniform sampler2D tFamDet2;
uniform sampler2D tFamDet3;
uniform sampler2D tFamNrm0;
uniform sampler2D tFamNrm1;
uniform sampler2D tFamNrm2;
uniform sampler2D tFamNrm3;
uniform float uFamNrmScale;
// S24 (D13): terrain texture layers — shared arrays sized to the cap.
uniform int uTexLayerCount;
uniform float uTexDatum;
uniform sampler2D uTexLayerAlbedo[${TEX_LAYER_MAX}];
// Packed per layer: RGB = tangent-space normal, A = roughness (one sampler
// per layer — a separate rough array would blow MAX_TEXTURE_IMAGE_UNITS).
uniform sampler2D uTexLayerNormal[${TEX_LAYER_MAX}];
uniform vec4 uTexLayerA[${TEX_LAYER_MAX}];
uniform vec4 uTexLayerB[${TEX_LAYER_MAX}];
uniform vec4 uTexLayerC[${TEX_LAYER_MAX}];
// The per-layer band weights: written by the unrolled map_fragment blocks,
// read by the roughness / normal blocks later in main().
float gTexW[${TEX_LAYER_MAX}];`)
      .replace('#include <map_fragment>', `#include <map_fragment>
{
  vec4 famDet = vec4(0.0);
  famDet += texture2D(tFamDet0, vMapUv) * vFamW.r;
  famDet += texture2D(tFamDet1, vMapUv) * vFamW.g;
  famDet += texture2D(tFamDet2, vMapUv) * vFamW.b;
  famDet += texture2D(tFamDet3, vMapUv) * vFamW.a;
  // Distance-aware detail: the family multiplier carries character up close
  // but goes sub-pixel past ~80 m, where a 0.45-floor multiplier aliases into
  // dense dark blotches (operator 2026-12-16: "cloudy noise layer at ground
  // level ... inside the terrain"). Fade the albedo multiplier to neutral with
  // distance; the world-space shoulder mottle below keeps far fields alive.
  float md = distance(vWPos, cameraPosition);
  float detFade = 1.0 - smoothstep(80.0, 180.0, md);
  diffuseColor.rgb *= mix(vec3(1.0), clamp(famDet.rgb, 0.45, 1.0), detFade);
  // Operator round 6 ("more blending along the edges and sides of the roads in
  // all tracks — this line is unnaturally sharp — plus Perlin-like noise for
  // darkening for variation"): the grime/seam shoulder bands live here now.
  // Per fragment from vLat the ramps stay smooth at every distance (the old
  // vertex-baked versions folded on the 8 m grid into a sharp tonal line
  // outside the ribbon), and two octaves of world-space value noise mottle
  // the shoulder so the edges/sides carry organic darkening patches instead
  // of a clean gradient.
  float alat = abs(vLat);
  float shoulder = 1.0 - smoothstep(uCorridorHalf, uCorridorHalf + 10.0, alat);
  float roadBand = 1.0 - smoothstep(uRoadHalf, uRoadHalf + 10.0, alat);
  float edgeBand = 1.0 - smoothstep(uRoadHalf, uRoadHalf + 18.0, alat);
  // NB: "patch" is a GLSL ES 3.00 reserved word (tessellation era) — three
  // compiles to #version 300 es on WebGL2, hence the mott name.
  float mott = tNoise(vWPos.xz / 26.0) * 0.62
             + tNoise(vWPos.xz / 9.0 + 31.7) * 0.38;
  float grime = 1.0 - shoulder * (0.06 + 0.13 * mott);
  float seam = 1.0 - roadBand * (0.10 + 0.24 * mott);
  float edgeDark = 1.0 - edgeBand * max(0.0, mott - 0.42) * 0.5;
  diffuseColor.rgb *= grime * seam * edgeDark;
  // S24 (D13): terrain texture layers — per-fragment weights from the height
  // band above the sea-level datum (uTexDatum; y = 0 is the road plane on the
  // strip rule), a variation-noise wobble on the band edges, the blend
  // distance's edge falloff, and the optional masks (patchy fbm alpha, or
  // hydrology: shown below the datum only). Mixed into the albedo — no extra
  // draws, no extra materials (the aFamW family blend above is untouched).
  // The per-layer blocks are unrolled with literal indices (textureLayer-
  // BlendGLSL — sampler arrays need constant indices).
  {
    vec2 lu = vWPos.xz / 8.0; // the base map's world-stable 8 m tile scale
${textureLayerBlendGLSL()}
  }
}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
{
  float famRough = texture2D(tFamDet0, vMapUv).a * vFamW.r
                  + texture2D(tFamDet1, vMapUv).a * vFamW.g
                  + texture2D(tFamDet2, vMapUv).a * vFamW.b
                  + texture2D(tFamDet3, vMapUv).a * vFamW.a;
  // Same distance fade as the albedo multiplier: sub-pixel roughness grain
  // aliases into specular speckle at range.
  float rFade = 1.0 - smoothstep(80.0, 180.0, distance(vWPos, cameraPosition));
  roughnessFactor = clamp(roughnessFactor * mix(1.0, famRough, rFade), 0.06, 1.0);
  // S25: the texture layers' scanned roughness, weighted by the same band
  // weights the albedo mix used (gTexW, written in map_fragment above).
  float lrAcc = 0.0; float lrW = 0.0;
  {
    vec2 lru = vWPos.xz / 8.0;
${textureLayerRoughGLSL()}
  }
  if (lrW > 0.0) {
    roughnessFactor = clamp(
      mix(roughnessFactor, lrAcc / lrW, clamp(lrW, 0.0, 1.0)), 0.06, 1.0);
  }
}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
#ifdef USE_NORMALMAP_TANGENTSPACE
{
  vec3 fnEnc = vec3(0.0);
  fnEnc += texture2D(tFamNrm0, vMapUv).rgb * vFamW.r;
  fnEnc += texture2D(tFamNrm1, vMapUv).rgb * vFamW.g;
  fnEnc += texture2D(tFamNrm2, vMapUv).rgb * vFamW.b;
  fnEnc += texture2D(tFamNrm3, vMapUv).rgb * vFamW.a;
  vec3 fn = normalize(fnEnc * 2.0 - 1.0);
  normal = normalize(normal + tbn * vec3(fn.xy * uFamNrmScale, 0.0));
  // S25: the texture layers' scanned normals — the gTexW-weighted average
  // in tangent space, mixed over the base relief by the band weights
  // (the family block's tbn frame carries the transform).
  float lnW = 0.0; vec3 lnAcc = vec3(0.0, 0.0, 1.0);
  {
    vec2 lnu = vWPos.xz / 8.0;
${textureLayerNrmGLSL()}
  }
  if (lnW > 0.0) {
    normal = normalize(mix(normal, tbn * normalize(lnAcc / lnW), clamp(lnW, 0.0, 1.0)));
  }
}
#endif`);
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.userData.viewTag = 'terrain'; // S22 (D9): visibility-registry root
  group.add(mesh);

  // Outer boundary wall: the strip ends at ±terrainHalfWidth and beyond it is
  // void, so an invisible tall quad pair seals it (operator: no way to reach
  // an edge). Buried in the rising outer slope wherever the terrain climbs.
  const wallPos: number[] = [];
  const wallIdx: number[] = [];
  for (const side of [1, -1]) {
    const base = wallPos.length / 3;
    for (let a = 0; a <= ALONG; a++) {
      const idx = Math.round(THREE.MathUtils.lerp(i0, i1, a / ALONG));
      const sm = spine.samples[idx];
      const lat = side * (HALF - 2);
      wallPos.push(sm.x + sm.sx * lat, -20, sm.z + sm.sz * lat,
                   sm.x + sm.sx * lat, 60, sm.z + sm.sz * lat);
    }
    for (let a = 0; a < ALONG; a++) {
      const v0 = base + a * 2;
      wallIdx.push(v0, v0 + 1, v0 + 2, v0 + 1, v0 + 3, v0 + 2);
    }
  }
  const wallGeo = new THREE.BufferGeometry();
  wallGeo.setAttribute('position', new THREE.Float32BufferAttribute(wallPos, 3));
  wallGeo.setIndex(wallIdx);

  return { group, colliders: [{ geo, surface: 'gravel' }, { geo: wallGeo, surface: 'gravel' }] };
}