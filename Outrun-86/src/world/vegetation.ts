// GREEN & GROUND realism batch — instanced vegetation scatter (grass, bush,
// conifer, broadleaf, rock), zone-driven via zones.ts.
// TREES-REALISM batch: the two tree species get procedural multi-tier
// geometry from treeModels.ts, a density multiplier, and static distance
// LOD/culling — see the LOD block below the scatter-grid constants.
// PHASE 20 TREES BATCH: shape variants per species (treeModels), outlier size
// distribution + independent width/height anisotropy, photo-range per-instance
// colour variance (setPhotoTint below; photo measurements cited there and in
// treeModels/treeTextures), foliage needle-streak + leaf-cluster alpha textures
// and canopy vertex AO (treeTextures.ts).
// PHASE 21 NATURE BATCH (this pass — operator: "Trees look like someting from
// a cartoon... add some more ground shadow details... and some grass
// rendering. use imposters for far away details make it realistic and
// beautiful go go."):
//  • L-system branch skeletons + needle-spray/leaf card kits ride the LOD0
//    trees (treeModels + treeLSystem + treeTextures) — conifer LOD0 variants
//    gain a second material group (+3 draws worst forest chunk);
//  • the FAR tier swaps its 4-tri spike for 2-tri camera-facing canopy-atlas
//    impostor cards (getFarBillboardGeometry + getFarMaterial injections);
//    the 2-tri donation funds the LOD0 upgrade inside the 900k/chunk line;
//  • grass: blade-clump alpha texture + per-instance hue/lightness jitter +
//    corridor-biased density (grassCorridorBias — readable at 60 m/s);
//  • contact decals extend to MID trees + rocks, with a softer radial
//    texture, per-instance size/alpha variation and polygon offset (task 4);
//    the soft material is exported for highlandProps roadside decals.
// FAR_FLAT per-track instance COUNTS stay byte-identical (the far placement
// stream is untouched, call-for-call); tree-stream counts were already
// weight-driven and never move (grass count shifts stay inside ±10%).
//
// PHASE 25 VEG BANK (operator: real tree models from C:\git\Assets\models,
// trimmed by tools/prepare-veg-models.mjs): the scatter GEOMETRY+TEXTURES for
// conifer/broadleaf LOD0+LOD1, bush and grass now resolve from veg-bank.glb
// (vegBank.ts) at the SAME variant slots (treeModels.TREE_VARIANT_COUNTS) —
// placement, tints, decals and the FAR impostor tier are untouched, and the
// procedural builds below stay as the fallback whenever the bank is absent
// (boot cap hit / file missing). Worst-chunk veg draws move ~24 → ~31
// (LOD1 variants gain their bark+card group split); still nowhere near the
// 2,000-draw cap (evidence/phase25-veg/NOTES.md).
//
// ── Integrator wiring (this module NEVER self-schedules) ─────────────────────
// 1. BUILD — inside the ChunkBuilder (main.ts), for EVERY track (drag joined
//    2026-12-14, operator: "add some vegetation and fog or whatever"):
//      const veg = buildVegetationChunk(def, sp, chunkIndex);
//      ... group.add(road.group, terrain.group, props.group);
//      group.add(veg);
//    buildVegetationChunk returns ONE THREE.Group holding the scatter as
//    InstancedMeshes: grass/bush/rock one each + ONE far-silhouette mesh +
//    1 contact-decal mesh + tree variant meshes (PHASE 20: each species×band
//    offers its silhouette variants as separate instanced meshes sharing ONE
//    material per species per band — broadleaf LOD0 AND conifer LOD0 meshes
//    carry TWO material groups (solid + alpha-tested cards), i.e. 2 draws
//    each; the dead spike stays single-group). Worst forest chunk ≈ 24 draws
//    (phase 20: 21; +3 conifer card groups); the 2,000-draw cap is nowhere
//    near. Every geometry/material/
//    texture is module-cached and flagged userData.shared, so ChunkRing
//    teardown never disposes what the next chunk reuses.
// 2. FRAME — call updateWind(elapsedSeconds) ONCE per render frame, next to
//    updateOcean(oceanT) in the render tick. It ticks the ONE module-level
//    shared uniform { value } that every vegetation material's onBeforeCompile
//    reads (vertex sway). One float write per frame, zero allocations.
//
// Densities come from zones.ts (per 100 m², crossfaded ±0.04 t across zone
// boundaries, loop-seam safe). Placement: rejection-sampled candidate cells
// outside the road corridor (|lateral| ≥ corridorHalf + 3), slope ≤ 0.5, sunk
// into the ground via heightAt; deterministic per
// mulberry32(def.seed + chunkIndex·7919 + speciesSalt [+ tier·131 for trees]).
// Spine indices wrap modulo the sample count and densities scale by the
// chunk's ACTUAL sample span, so looped spines with a partial tail chunk stay
// correct.
//
// Wind: bend ∝ height above base × sin(time·1.3 + worldX·0.7) × strength,
// strength per species (grass 0.15 strongest, trees 0.011 least). Tip
// amplitudes incl. max instance scale (PHASE 20 size distribution: zone mean
// × dominant 1.55 × y-anisotropy 1.10): forest zone mean 1.25 → max y-scale
// 2.13: grass ≤ 0.22 m, bush ≤ 0.11, conifer ≤ 0.24 (10.2 m geometry),
// broadleaf ≤ 0.23 (9.9 m) — all ≤ 0.25 m contract, bases stay planted
// (displacement is zero at y = 0). The FAR silhouette tier carries no sway
// at all (optional per spec; sub-pixel at 70–100 m).

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { TrackDef } from './trackDef';
import type { TrackSpine } from './track';
import { heightAt, slopeAt, mulberry32 } from './terrain';
import { fbm, valueNoise2D, makeWeatheringMask, makeNormalFromHeight } from '../render/textures';
import type { Noise2D } from '../render/textures';
import { getContactGeometry } from './lightPool';
import { zoneMixAt, zoneAt } from './zones';
import type { VegMix, ZoneParams, ZoneResolver } from './zones';
// Goal batch 6: the scenery style bands blend a style's belt params over the
// zone-resolved base per cell (sceneryStyles.ts owns the band maths).
import type { SceneryVegOverlay } from './sceneryStyles';
import {
  getTreeGeometry, TREE_VARIANT_COUNTS, getFarBillboardGeometry,
} from './treeModels';
import type { TreeSpecies } from './treeModels';
import {
  getNeedleStreakTexture, getLeafClusterTexture, getNeedleSprayTexture,
  getGrassBladeTexture, getFarCanopyAtlas,
} from './treeTextures';
import {
  vegWindTime, isVegBankReady, getVegTree, getVegGrass, getVegBush, getVegBushVariants,
} from './vegBank';

export type SpeciesKey = keyof VegMix;

const SPECIES: { key: SpeciesKey; salt: number }[] = [
  { key: 'grass', salt: 101 },
  { key: 'bush', salt: 202 },
  { key: 'conifer', salt: 303 },
  { key: 'broadleaf', salt: 404 },
  { key: 'rock', salt: 505 },
];

// ── candidate-cell scatter grid ──────────────────────────────────────────────
const ALONG_STEP = 6;              // m along the spine per candidate cell
const LAT_STEP = 7;                // m across the strip per candidate cell
const CELL_AREA = ALONG_STEP * LAT_STEP; // m² represented by one candidate
const SLOPE_MAX = 0.5;             // reject steeper ground (brief: > 0.5)

// ── TREES-REALISM: density multiplier + static distance LOD ──────────────────
// Tree species (conifer + broadleaf) scatter at TREE_DENSITY_MULT× the zone
// density; grass/bush/rock are untouched (zones.ts VegMix is never edited).
// The car always rides the ribbon, so |lateral| from the spine is a
// conservative static proxy for camera distance — bands are decided at build
// time per candidate cell (no per-frame work, no camera dependency):
//   NEAR  |lat| ≤ NEAR_LAT_MAX  → LOD0 full geometry (treeModels detailed)
//   MID   ≤ MID_LAT_MAX         → LOD1 simple geometry (reduced tiers/blobs)
//   FAR   beyond MID_LAT_MAX    → impostor tier (phase 21 task 2): ONE 2-tri
//                                 camera-facing canopy-atlas card per instance
//                                 (both species in a single draw, atlas half
//                                 picked by the same rnd coin-flip as before)
//                                 at the per-track FAR_FLAT density — the
//                                 horizon reads as a solid forest wall out to
//                                 the terrain edge, now haze-graded toward the
//                                 mood's fog colour by distance. No decals,
//                                 no sway (sub-pixel at 70–100 m).
// Mid trees get contact decals too (phase 21 task 4: ground-shadow detail is
// wanted out to the mid band; the decal stream stays ONE draw per chunk).
const TREE_DENSITY_MULT = 3.75;
const NEAR_LAT_MAX = 42;   // m — full-detail band edge
const MID_LAT_MAX = 68;    // m — simple-band edge; beyond = far silhouette
// Far-tier density (follow-up #2 — ×60 intent): per-track FLAT expected
// trees per far cell, calibrated so each track's realized far total lands at
// 60×baseline − nearmid. FLAT (not zone-proportional) because the operator's
// zone-proportional M_t multipliers (mountains ≈46.0, highland ≈45.9, nordic
// ≈56.1, city ≈56.1, desert ≈36.5 — recomputed from the audited
// baseline/nearmid/far6) would scale the zone-driven scatter by M_t/6 and
// pile ~92k far instances into PURE-FOREST chunks (12,028 × M_t/6) = 1.11M
// tris — blowing the 900k/chunk line AND the ~32.6k/chunk memory figure the
// same brief blesses. Flat density keeps every chunk at ~32.6k far instances
// (worst chunk ≈ 876k tris) while hitting the same ×60 track totals; the
// species SPLIT still follows the zone ratio (tint/shape character stays
// zone-true). Unknown tracks fall back to the zone-proportional ×46 path
// (the operator's stated fallback). BAY has NO far band (latMax 67 ≤
// MID_LAT_MAX) — it keeps its achieved ×3.76 and never reaches this code.
const FAR_FLAT: Record<string, number> = {
  // Calibrated against slope-rejection audit runs (initial target/cells →
  // realized totals; mountains −6.1%, city −9.1%, others ≤1.1% short).
  mountains: 100.826, // 488,800 far trees / 5,160 far cells, rescaled ×1.0643
  highland: 89.477,   // 274,156 / 3,096, ×1.0105
  nordic: 98.724,     // 201,597 / 2,064, ×1.0108
  city: 58.356,       // 136,899 / 2,580, ×1.0998
  desert: 0.5054,     // 2,606 / 5,160 (conifer density ≈ 0 out here anyway)
  drag: 14,           // sparse industrial fringe: silhouettes on the widened
                      // 110 m band + runoff, not a forest wall (operator
                      // 2026-12-14: "add some vegetation and fog or whatever")
};
const FAR_RATE_FALLBACK = 46; // zone-proportional multiplier, unknown tracks
const FAR_SINK = 0.3;      // m — deeper sink than LOD0: hides rim jitter +
                           // base gaps on the sloped far band

interface Candidate {
  x: number; y: number; z: number;
  lat: number;   // signed lateral of the cell (for heightAt's corridor blend)
  bank: number;  // superelevation of the cell's spine sample
  elev: number;  // course elevation of the cell's spine sample (m)
  params: ZoneParams;
  // PHASE 20: zone-field gate for the ~6% warm-tinted broadleaf minority —
  // false inside snowfield/tundra bands so autumn hues never break the snow
  // tracks' believability (zoneAt = the dominant zone kind at the cell's t).
  warmOk: boolean;
}

// ── shared wind uniform (the ONE object updateWind ticks) ────────────────────
const windTime = { value: 0 };

/** Tick the shared vegetation wind clock. Call once per render frame with the
 *  elapsed seconds (integrator-owned; never self-scheduled). BOTH clocks tick
 *  here — vegWindTime drives the phase-25 bank materials (vegBank.ts owns the
 *  injection so the module stays dependency-free). */
export function updateWind(elapsedSeconds: number): void {
  windTime.value = elapsedSeconds;
  vegWindTime.value = elapsedSeconds;
}

/** Inject the sway into a material's vertex stage. `strength` is metres of tip
 *  displacement per metre of geometry height (species-calibrated, see header). */
function addWindSway(mat: THREE.MeshStandardMaterial, strength: number): void {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = windTime; // shared object — one write hits all
    shader.uniforms.uWindStrength = { value: strength };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
uniform float uWindTime;
uniform float uWindStrength;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
  vec3 wOrigin = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
#else
  vec3 wOrigin = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
#endif
  float hAbove = max(transformed.y, 0.0);
  float sway = sin(uWindTime * 1.3 + wOrigin.x * 0.7) * hAbove * uWindStrength;
  transformed.x += sway;
  transformed.z += sway * 0.55;`);
  };
}

// ── tint helpers (build-time vertex baking) ──────────────────────────────────
const _tcA = new THREE.Color();
const _tcB = new THREE.Color();

/** Bake a base→tip height gradient (+ optional noise mottle) into `color`.
 *  Hexes go through Color.set (sRGB → linear), matching propAssets baking. */
function tintByHeight(
  geo: THREE.BufferGeometry, baseHex: number, tipHex: number, topY: number,
  mottle: Noise2D | null, mottleAmp: number,
): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const n = pos.count;
  const arr = new Float32Array(n * 3);
  _tcA.set(baseHex); _tcB.set(tipHex);
  for (let i = 0; i < n; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const f = THREE.MathUtils.clamp(y / topY, 0, 1);
    let r = THREE.MathUtils.lerp(_tcA.r, _tcB.r, f);
    let g = THREE.MathUtils.lerp(_tcA.g, _tcB.g, f);
    let b = THREE.MathUtils.lerp(_tcA.b, _tcB.b, f);
    if (mottle) {
      const m = 1 + mottleAmp * (mottle((x * 1.7 + z * 0.9) * 0.35 + 5.3, (y * 2.1 - x * 0.6) * 0.35 - 2.7) - 0.5) * 2;
      r *= m; g *= m; b *= m;
    }
    arr[i * 3] = r; arr[i * 3 + 1] = g; arr[i * 3 + 2] = b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
}

/** Zone foliage/rock tint → instance colour around white so trunk vertex
 *  colours stay readable (a raw 0.2-dark tint would crush them to black). */
function setTintAroundWhite(out: THREE.Color, rgb: readonly number[], amount: number): void {
  const mx = Math.max(rgb[0], rgb[1], rgb[2], 1e-6);
  const k = 1.06 / mx;
  out.setRGB(
    THREE.MathUtils.lerp(1, rgb[0] * k, amount),
    THREE.MathUtils.lerp(1, rgb[1] * k, amount),
    THREE.MathUtils.lerp(1, rgb[2] * k, amount),
  );
}

// ── PHASE 20 per-instance photo tint (colour variance from the photos) ───────
// House constraint: ONE instanceColor per instance multiplies BOTH the trunk
// and canopy vertex colours, so the instance tint is a multiplier AROUND
// WHITE, not an absolute albedo. The baked foliage vertex canvas sits at hue
// ≈ 88–92° (yellow-green, treeModels) so rotating it toward the photo hue
// spreads effective albedo INTO the measured ranges:
//   conifer stand (Krkonoše): hue 65–85°, sat 25–40%, light 20–40%
//     (lum p10/p50/p90 = 30/109/191 → the light range is the p10/p90 spread
//     around the p50 mid, as a ×0.67–1.33 luminance multiplier);
//   broadleaf (Heart Lake / Centennial Park): hue 70–95°, sat 30–55%,
//     light 18–38% (lum 16–191 across the frame);
//   autumn minority (~6% broadleaf, gated out of snow/tundra by Candidate
//   .warmOk): hue 25–50°, sat 40–60% — the autumn photo's per-tree green vs
//     yellow vs orange coexistence (aspen/poplar look).
// Trunk bark spread comes from the per-variant bark palettes (treeModels:
// hue 15–40°, sat 8–22%, light 18–38% — Holma's pale grey-brown at the light
// end) times this multiplier; documented approximation of per-instance
// absolute bark HSL under the single-instanceColor constraint.
const _phTint = new THREE.Color();
function setPhotoTint(
  out: THREE.Color, hueDeg: number, satAmt: number, lum: number,
  zone: readonly number[],
): void {
  // Saturated hue direction in sRGB → linear, normalised to 1 so `satAmt` is
  // a pure pull from white toward that hue (no luminance baked in).
  _phTint.setHSL(hueDeg / 360, 0.65, 0.5, THREE.SRGBColorSpace);
  const mx = Math.max(_phTint.r, _phTint.g, _phTint.b, 1e-6);
  // Zone character (snowfield pale, dune olive…) as a mild multiplicative
  // pull around white, composed with the hue pull before the luminance.
  const zmx = Math.max(zone[0], zone[1], zone[2], 1e-6);
  const zk = 1.06 / zmx;
  out.setRGB(
    THREE.MathUtils.lerp(1, _phTint.r / mx, satAmt) * THREE.MathUtils.lerp(1, zone[0] * zk, 0.22),
    THREE.MathUtils.lerp(1, _phTint.g / mx, satAmt) * THREE.MathUtils.lerp(1, zone[1] * zk, 0.22),
    THREE.MathUtils.lerp(1, _phTint.b / mx, satAmt) * THREE.MathUtils.lerp(1, zone[2] * zk, 0.22),
  );
  out.multiplyScalar(lum); // p10→p90 luminance spread of the photo frames
}

// ── species geometries (module-cached, userData.shared) ──────────────────────

/** Grass tuft: 3 crossed tapered blade planes (DoubleSide), base at y = 0,
 *  near-white luminance gradient so instanceColor (zone grass tint) dominates
 *  the hue. PHASE 21: the planes now carry the blade-clump alpha texture
 *  (treeTextures.getGrassBladeTexture) — each plane reads as a cluster of
 *  individual blades instead of a solid tapered sheet. ~18 tris (unchanged). */
let grassTuftGeo: THREE.BufferGeometry | null = null;
function getGrassTuftGeometry(): THREE.BufferGeometry {
  if (grassTuftGeo) return grassTuftGeo;
  const mottle = valueNoise2D(0x6a55, 32);
  const parts: THREE.BufferGeometry[] = [];
  for (let b = 0; b < 3; b++) {
    const blade = new THREE.PlaneGeometry(0.3, 0.95, 1, 3);
    const p = blade.getAttribute('position') as THREE.BufferAttribute;
    for (let v = 0; v < p.count; v++) {
      const y = p.getY(v) + 0.475;           // base to y = 0
      const f = y / 0.95;                     // 0 at base → 1 at tip
      p.setX(v, p.getX(v) * (1 - f * 0.85));  // taper to a point
      p.setZ(v, f * f * 0.11);                // slight outward lean
      p.setY(v, y);
    }
    blade.computeVertexNormals();
    blade.rotateZ((b - 1) * 0.17);            // fan out ±10°
    blade.rotateY((b / 3) * Math.PI * 2 + 0.41);
    parts.push(blade);
  }
  grassTuftGeo = mergeGeometries(parts)!;
  tintByHeight(grassTuftGeo, 0xb9c2a6, 0xe4ead2, 0.95, mottle, 0.16);
  grassTuftGeo.userData.shared = true;
  return grassTuftGeo;
}

/** Bush: noise-displaced icosahedron, squashed, base at y ≈ 0. ~80 tris.
 *  TREES-REALISM: same foliage treatment as the tree canopies at bush scale —
 *  broad lobes PLUS a high-frequency spike octave, so the silhouette edges
 *  read leaf clusters instead of a smooth blob. */
let bushGeo: THREE.BufferGeometry | null = null;
function getBushGeometry(): THREE.BufferGeometry {
  if (bushGeo) return bushGeo;
  const geo = new THREE.IcosahedronGeometry(0.55, 1);
  const p = geo.getAttribute('position') as THREE.BufferAttribute;
  const n = valueNoise2D(0x515e, 32);
  const spike = valueNoise2D(0x77b3, 64);
  for (let v = 0; v < p.count; v++) {
    const x = p.getX(v), y = p.getY(v), z = p.getZ(v);
    const len = Math.hypot(x, y, z) || 1;
    const d = (n((x + z) * 0.8 + 3.1, (y - x) * 0.6 - 1.7) - 0.5) * 0.26
            + (spike((x + z) * 2.6 - 5.2, (y - x) * 2.2 + 4.4) - 0.5) * 0.14;
    const k = (len + d) / len;
    p.setXYZ(v, x * k, y * k, z * k);
  }
  geo.scale(1, 0.72, 1);
  geo.translate(0, 0.40, 0); // squashed half-height 0.396 → base at ~0
  geo.computeVertexNormals();
  tintByHeight(geo, 0x33482a, 0x6f8f46, 0.8, n, 0.22);
  bushGeo = geo;
  bushGeo.userData.shared = true;
  return bushGeo;
}

// ── tree geometry + materials (PHASE 20 variant meshes; PHASE 25 bank) ───────
// The conifer/broadleaf builds live in treeModels.ts: per species×band the
// silhouette VARIANTS (treeModels.TREE_VARIANT_COUNTS) are separate
// geometries inside the same per-species tri budgets; the band is chosen per
// distance at build time (see the LOD block above). One material per species
// per band (bark normal + weathering + wind sway) is shared by every variant
// mesh of that band — variant splitting costs draws, never shader programs.
// Broadleaf LOD0 additionally splits its merged geometry into TWO groups:
// solid lobes/trunk/branch-cards (group 0) and alpha-tested leaf-cluster
// cards (group 1, treeTextures.getLeafClusterTexture) → 2 draws per variant.
//
// PHASE 25: when veg-bank.glb loaded, every slot resolves to library
// geometry instead — a bank variant carries its OWN geometry + material list
// (two-primitive bark+card variants arrive from GLTFLoader as a grouped
// geometry + material ARRAY; single-primitive variants — the dead spike, the
// grass tuft — arrive BARE, which is exactly what r187's groupless-material
// trap needs). Both resolvers below query the SAME slot, so geometry and
// materials can never disagree.
function treeGeometry(key: TreeSpecies, tier: number, variant: number): THREE.BufferGeometry {
  const bank = isVegBankReady() ? getVegTree(key, tier, variant) : null;
  if (bank) return bank.geo;
  return getTreeGeometry(key, tier === 0 ? 0 : 1, variant);
}

/** Rock: the props.ts dodecahedron silhouette (scale 1, 0.62, 0.85) with a
 *  grey gradient — same family as props.ts scatter, vertex-coloured so the
 *  shared instanceColor path works. ~36 tris. */
let vegRockGeo: THREE.BufferGeometry | null = null;
function getVegRockGeometry(): THREE.BufferGeometry {
  if (vegRockGeo) return vegRockGeo;
  const geo = new THREE.DodecahedronGeometry(1, 0);
  geo.scale(1, 0.62, 0.85);
  const n = valueNoise2D(0x2c97, 32);
  tintByHeight(geo, 0x53565c, 0x7c8087, 0.62, n, 0.14);
  vegRockGeo = geo;
  vegRockGeo.userData.shared = true;
  return geo;
}

// ── species materials (lazy: bark normal needs a canvas, house convention) ───

let barkNormal: THREE.CanvasTexture | null = null;
/** Vertical-streak bark height (128²) → tangent-space normal map. */
function getBarkNormal(): THREE.CanvasTexture {
  if (barkNormal) return barkNormal;
  const size = 128;
  const noise = valueNoise2D(0x9a25, 64);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      // Low frequency across v → streaks run vertically (bark grain).
      const h = fbm(noise, u * 2.2, v * 0.32, 3) * 0.75
              + fbm(noise, u * 9.0, v * 1.7, 2) * 0.25;
      const g = Math.round(THREE.MathUtils.clamp(h, 0, 1) * 255);
      const o = (y * size + x) * 4;
      img.data[o] = g; img.data[o + 1] = g; img.data[o + 2] = g; img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  barkNormal = makeNormalFromHeight(c, 1.15);
  barkNormal.userData.shared = true; // module-level cache: never chunk-disposed
  return barkNormal;
}

let vegWeathering: THREE.DataTexture | null = null;
function getVegWeathering(): THREE.DataTexture {
  if (!vegWeathering) {
    vegWeathering = makeWeatheringMask({ size: 256, seed: 0x1f1c });
    vegWeathering.repeat.set(2, 2);
    vegWeathering.userData.shared = true;
  }
  return vegWeathering;
}

let grassMatV: THREE.MeshStandardMaterial | null = null;
function getGrassMaterial(): THREE.MeshStandardMaterial {
  if (!grassMatV) {
    grassMatV = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.9, side: THREE.DoubleSide,
      // PHASE 21 task 3: blade-clump alpha cutout (same single draw — alpha
      // test, no transparency sort). The tuft's own tip taper narrows the UV
      // span, compounding the per-blade read at 60 m/s.
      map: getGrassBladeTexture(),
      alphaTest: 0.5,
    });
    grassMatV.userData.shared = true;
    addWindSway(grassMatV, 0.15);
  }
  return grassMatV;
}

let bushMatV: THREE.MeshStandardMaterial | null = null;
function getBushMaterial(): THREE.MeshStandardMaterial {
  if (!bushMatV) {
    bushMatV = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });
    bushMatV.userData.shared = true;
    addWindSway(bushMatV, 0.075);
  }
  return bushMatV;
}

function makeTreeMaterial(map: THREE.Texture | null = null): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.9,
    roughnessMap: getVegWeathering(), // crevice-ish roughness break-up
    normalMap: getBarkNormal(),       // bark grain relief
    normalScale: new THREE.Vector2(0.5, 0.5),
    // PHASE 20: conifer needle-streak albedo multiplier (treeTextures) —
    // vertical fbm streaks on the skirt-tier UVs (and, harmlessly, on the
    // trunk UVs where they read as bark fibre). Near-white multiplier:
    // vertex + instance colours keep full hue authority.
    map,
  });
  m.userData.shared = true;
  addWindSway(m, 0.011); // trees sway least
  return m;
}

let coniferMatV: THREE.MeshStandardMaterial | null = null;
function getConiferMaterial(): THREE.MeshStandardMaterial {
  if (!coniferMatV) coniferMatV = makeTreeMaterial(getNeedleStreakTexture());
  return coniferMatV;
}

let broadleafMatV: THREE.MeshStandardMaterial | null = null;
function getBroadleafMaterial(): THREE.MeshStandardMaterial {
  if (!broadleafMatV) broadleafMatV = makeTreeMaterial();
  return broadleafMatV;
}

let broadleafCardMatV: THREE.MeshStandardMaterial | null = null;
/** Leaf-cluster card material (broadleaf LOD0 group 1): alpha-tested clumps
 *  from treeTextures.getLeafClusterTexture — Heart Lake photo: the canopy
 *  reads as clusters of leaves WITH GAPS, sky through them, not solid quads.
 *  alphaTest (no transparency sort), DoubleSide, same wind sway as the solid
 *  half so cards and lobes move as one canopy. */
function getBroadleafCardMaterial(): THREE.MeshStandardMaterial {
  if (!broadleafCardMatV) {
    broadleafCardMatV = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.9,
      map: getLeafClusterTexture(),
      alphaTest: 0.45,
      side: THREE.DoubleSide,
    });
    broadleafCardMatV.userData.shared = true;
    addWindSway(broadleafCardMatV, 0.011);
  }
  return broadleafCardMatV;
}

let coniferCardMatV: THREE.MeshStandardMaterial | null = null;
/** PHASE 21 needle-spray card material (conifer LOD0 group 1): alpha-tested
 *  radial needle tufts (treeTextures.getNeedleSprayTexture) ride the
 *  treeLSystem whorl-branch tips — the skirt-cone rims get an organic needle
 *  fringe instead of the smooth-cone cartoon read. Same wind sway as the
 *  solid half (cards and skirts move as one crown); DoubleSide so a card
 *  never vanishes viewed from behind. */
function getConiferCardMaterial(): THREE.MeshStandardMaterial {
  if (!coniferCardMatV) {
    coniferCardMatV = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.9,
      map: getNeedleSprayTexture(),
      alphaTest: 0.45,
      side: THREE.DoubleSide,
    });
    coniferCardMatV.userData.shared = true;
    addWindSway(coniferCardMatV, 0.011);
  }
  return coniferCardMatV;
}

/** Material(s) for one tree variant mesh: [solid] for conifer LOD1 and
 *  broadleaf LOD1; [solid, cards] for the LOD0 bands (geometry groups —
 *  phase 21: conifer LOD0 joins broadleaf LOD0 with needle cards). The dead
 *  spike (conifer tier-0 variant 3) ships ONE merged geometry with NO groups,
 *  and r187's projectObject pushes NOTHING for a material array on groupless
 *  geometry (no material[0] fallback — three.module.js WebGLRenderer
 *  projectObject) — hence the variant parameter: the dead spike must get the
 *  bare solid material or it renders zero draws. */
function treeMaterials(
  key: TreeSpecies, tier: number, variant: number,
): THREE.Material | THREE.Material[] {
  // PHASE 25: bank variants carry their own material list — grouped array for
  // two-primitive variants, BARE material for single-primitive ones (the dead
  // spike rides the same r187 rule as the procedural path below).
  const bank = isVegBankReady() ? getVegTree(key, tier, variant) : null;
  if (bank) return bank.mats;
  if (key === 'conifer') {
    return tier === 0 && variant !== 3
      ? [getConiferMaterial(), getConiferCardMaterial()]
      : getConiferMaterial();
  }
  // PHASE 21 BUG FIX (pre-existing, phase 20): LOD1 returned
  // [getBroadleafMaterial()] — a ONE-element array on groupless geometry,
  // which r187 renders as ZERO draws (the audit's group-aware draw
  // accounting caught 98/127/113 invisible mid broadleaves in the worst
  // mountain chunk). A bare material goes through the material.visible
  // branch and draws.
  return tier === 0
    ? [getBroadleafMaterial(), getBroadleafCardMaterial()]
    : getBroadleafMaterial();
}

let farMatV: THREE.MeshStandardMaterial | null = null;
/** PHASE 21 FAR impostor material (task 2): the 512² canopy atlas
 *  (treeTextures.getFarCanopyAtlas) + alpha cutout on 2-tri cards. Three
 *  vertex-stage injections — all zero per-frame CPU (everything derives from
 *  the baked instance matrices):
 *   1. aHalf → atlas UV shift: vMapUv.x = vMapUv.x·0.5 + aHalf·0.5 picks the
 *      conifer (left) or broadleaf (right) half per instance.
 *   2. project_vertex → spherical billboard: the instance translation +
 *      per-axis scale survive (column lengths — rotation-invariant), the
 *      baked yaw/tilt drops out, and the quad is built in VIEW space so
 *      every card faces the camera. Random-yaw quads would vanish edge-on
 *      (~6% of instances as slivers); this never does, at zero CPU.
 *   3. defaultnormal_vertex → headlight normal (0,0,1 view): impostor
 *      convention — lighting must not depend on the discarded yaw.
 * Fragment: after <fog_fragment>, a distance haze grade mixes toward the
 * LIVE scene fogColor (sky.ts owns it per mood — never hardcoded here) with
 * smoothstep(60, 230, vFogDepth)·0.6: the band's ~68 m inner edge stays
 * clean (MID trees carry through) and by 200 m+ the card is ~54% fog
 * colour — "nothing pure black in day moods" (the day fog colours are
 * bright; night moods still darken because the Standard shading multiplies
 * by sun/ambient before the haze mix). No wind sway (sub-pixel at 70–100 m;
 * the spec marks sway optional). */
function getFarMaterial(): THREE.MeshStandardMaterial {
  if (!farMatV) {
    farMatV = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.95,
      map: getFarCanopyAtlas(),
      alphaTest: 0.45,
      side: THREE.DoubleSide,
    });
    farMatV.userData.shared = true;
    farMatV.onBeforeCompile = (shader) => {
      shader.vertexShader = 'attribute float aHalf;\n' + shader.vertexShader
        .replace('#include <uv_vertex>', `#include <uv_vertex>
        #ifdef USE_MAP
          vMapUv.x = vMapUv.x * 0.5 + aHalf * 0.5;
        #endif`)
        .replace('#include <project_vertex>', `
          // Spherical billboard: instance origin in view space, then the
          // quad offset in view-space XY scaled by the instance's per-axis
          // scale. mvPosition stays in scope for <fog_vertex> (vFogDepth).
          vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          float farSx = length((modelViewMatrix * instanceMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz);
          float farSy = length((modelViewMatrix * instanceMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
          mvPosition.xy += transformed.xy * vec2(farSx, farSy);
          gl_Position = projectionMatrix * mvPosition;`)
        .replace('#include <defaultnormal_vertex>', `
          // Headlight normal (view space): the impostor faces the camera by
          // construction; ignore objectNormal (yaw is discarded above).
          vec3 transformedNormal = vec3(0.0, 0.0, 1.0);`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <fog_fragment>', `#include <fog_fragment>
        #ifdef USE_FOG
          // Mood-haze grade: distance → horizon-haze mix (fogColor is the
          // live per-mood scene fog, refreshed by the renderer every frame).
          float farHaze = smoothstep(60.0, 230.0, vFogDepth) * 0.6;
          gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, farHaze);
        #endif`);
    };
  }
  return farMatV;
}

let rockMatV: THREE.MeshStandardMaterial | null = null;
function getRockMaterial(): THREE.MeshStandardMaterial {
  if (!rockMatV) {
    rockMatV = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 });
    rockMatV.userData.shared = true;
    // no wind: rock does not sway
  }
  return rockMatV;
}

// ── PHASE 21 soft contact-shadow kit (task 4) ─────────────────────────────────
// The old kit (lightPool.makeContactMaterial(0.38) on the 0.85/0.32/0 radial)
// read as a hard dark ellipse at close range. The new kit: a 256² softer
// radial (wide penumbra, noise-broken rim) + per-instance ALPHA via
// instanceColor (grey multiplier → diffuseColor.a, injected below) +
// polygon offset so the pool never z-fights the heightfield on slopes.
// EXPORTED for highlandProps (roadside props get the same grounding —
// vegetation never imports highlandProps, so there is no import cycle).

let softContactTex: THREE.CanvasTexture | null = null;
/** Softer radial ground-shadow texture: 0.80 core → 0.46 at r = 0.55 → 0 at
 *  the rim (lightPool's ramp drops to 0.32 by r = 0.45 — a hard stamp), with
 *  an angular noise term breaking the circular symmetry and a blotchy
 *  interior ("more ground shadow details" — a perfect ellipse reads stamped,
 *  a broken one reads cast). Seeded, deterministic, userData.shared. */
function getSoftContactTexture(): THREE.CanvasTexture {
  if (softContactTex) return softContactTex;
  const size = 256;
  const noise = valueNoise2D(0x4e93, 32);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const inv = 1 / size;
  for (let y = 0; y < size; y++) {
    const vy = (y + 0.5) * inv * 2 - 1; // −1 … 1 across the disc
    for (let x = 0; x < size; x++) {
      const vx = (x + 0.5) * inv * 2 - 1;
      const r = Math.hypot(vx, vy);
      let a = 0;
      if (r < 1) {
        // Gentler penumbra than lightPool's radial: wide soft core, long
        // mid falloff, zero only at the very rim.
        a = r < 0.55
          ? THREE.MathUtils.lerp(0.80, 0.46, r / 0.55)
          : 0.46 * (1 - (r - 0.55) / 0.45);
        // Noise-broken rim (angular) + blotchy interior (cartesian).
        const ang = Math.atan2(vy, vx);
        a *= 0.72 + 0.28 * noise(Math.cos(ang) * 3.1 + 5.2, Math.sin(ang) * 3.1 + r * 4.4);
        a *= 0.88 + 0.12 * noise(vx * 5.3 + 1.9, vy * 5.3 - 3.7);
      }
      const o = (y * size + x) * 4;
      img.data[o] = 255; img.data[o + 1] = 255; img.data[o + 2] = 255;
      img.data[o + 3] = Math.round(THREE.MathUtils.clamp(a, 0, 1) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  softContactTex = new THREE.CanvasTexture(c);
  softContactTex.userData.shared = true;
  return softContactTex;
}

let vegContactMat: THREE.MeshBasicMaterial | null = null;
/** Soft contact-shadow material (shared: vegetation decals + highlandProps
 *  roadside decals). Colour is a dark sky-bounce green-grey, NOT pure black
 *  (pure-black pools read stamped-on). instanceColor grey = per-instance
 *  alpha multiplier read into diffuseColor.a by the injected fragment line
 *  (USE_COLOR is defined in the fragment stage by instancingColor; every
 *  consumer of this material sets instanceColor). polygonOffset pulls the
 *  pool toward the camera so slope intersections never z-fight the
 *  heightfield. depthWrite off + transparent: normal blending, no sort
 *  artefacts (same contract as lightPool's kit). */
export function getVegContactMaterial(): THREE.MeshBasicMaterial {
  if (!vegContactMat) {
    vegContactMat = new THREE.MeshBasicMaterial({
      color: 0x0a0d08,
      transparent: true,
      opacity: 0.62, // operator batch: vegetation shadows read too faint
      map: getSoftContactTexture(),
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -4,
    });
    vegContactMat.userData.shared = true;
    vegContactMat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        #ifdef USE_COLOR
          // Per-instance alpha (task 4): instanceColor grey → opacity.
          diffuseColor.a *= vColor.r;
        #endif`,
      );
    };
  }
  return vegContactMat;
}

/** Non-tree species asset (trees resolve geometry per LOD tier in the build
 *  loop + treeModels.ts, material per species). PHASE 25: grass/bush prefer
 *  the veg-bank variants when loaded (the bush carries a two-material array —
 *  bark + hue-shifted lilac leaf cards); rock stays procedural. */
type NontreeSpecies = Exclude<SpeciesKey, 'conifer' | 'broadleaf'>;
function speciesAsset(
  key: NontreeSpecies,
): { geo: THREE.BufferGeometry; mat: THREE.Material | THREE.Material[] } {
  if (isVegBankReady()) {
    if (key === 'grass') { const v = getVegGrass(); if (v) return { geo: v.geo, mat: v.mats }; }
    if (key === 'bush') { const v = getVegBush(); if (v) return { geo: v.geo, mat: v.mats }; }
  }
  switch (key) {
    case 'grass': return { geo: getGrassTuftGeometry(), mat: getGrassMaterial() };
    case 'bush': return { geo: getBushGeometry(), mat: getBushMaterial() };
    case 'rock': return { geo: getVegRockGeometry(), mat: getRockMaterial() };
  }
}

// ── candidate cells ──────────────────────────────────────────────────────────

/** Rejection-sampled scatter cells along (chunk span) × lateral (both sides):
 *  cells sit at |lateral| ≥ corridorHalf + 4.2 and the per-instance jitter is
 *  ±1.5 m per axis (placeOne); the worst-case diagonal lateral shift is
 *  1.5·√2 ≈ 2.12 m, so every instance still lands ≥ corridorHalf + 2 from the
 *  ribbon — the brief's clearance rule, guaranteed. Slope ≤ 0.5; zone params
 *  resolved per cell's spine sample t. Indices wrap modulo the sample count
 *  (looped spines); the along-span uses the chunk's ACTUAL sample range, so a
 *  partial tail chunk scales its density down. */
function buildCandidates(
  def: TrackDef, spine: TrackSpine, i0: number, i1: number,
  rnd: () => number, resolve: ZoneResolver,
  // Goal batch 6: the optional scenery style overlay — blends the style's
  // belt params over the zone-resolved base at each cell's (t, elev). Absent =
  // the base passes through (the byte-identical no-band world).
  overlay?: SceneryVegOverlay,
): Candidate[] {
  const out: Candidate[] = [];
  const len = spine.samples.length;
  const latMin = def.vegInnerLat ?? def.corridorHalf + 4.2;
  const latMax = def.terrainHalfWidth - 3;
  if (latMax <= latMin) return out;
  const alongM = (i1 - i0) * def.sampleSpacing;
  for (let a = 0; a < alongM; a += ALONG_STEP) {
    const raw = i0 + Math.round(a / def.sampleSpacing);
    const idx = ((raw % len) + len) % len; // seam-safe wrap
    const sm = spine.samples[idx];
    // Goal batch 6: the zone-resolved base, then any scenery style band over
    // it at this cell's (t, elevation). The band's elevation slice reads the
    // TERRAIN height at the track centre (the bandCtxNow axis family), not the
    // ribbon harmonic. No overlay = base untouched.
    const params = overlay
      ? overlay(sm.t, heightAt(sm.x, sm.z, def, 0, sm.bank, sm.elev), resolve(sm.t))
      : resolve(sm.t);
    const jA = (rnd() - 0.5) * ALONG_STEP * 0.7;
    for (const side of [1, -1]) {
      for (let lat0 = latMin; lat0 <= latMax; lat0 += LAT_STEP) {
        const lat = side * THREE.MathUtils.clamp(
          lat0 + (rnd() - 0.5) * LAT_STEP * 0.7, latMin, latMax,
        );
        const x = sm.x + sm.sx * lat + jA * sm.tx;
        const z = sm.z + sm.sz * lat + jA * sm.tz;
        if (slopeAt(x, z, def, lat, sm.bank, sm.elev) > SLOPE_MAX) continue;
        out.push({
          x, z,
          y: heightAt(x, z, def, lat, sm.bank, sm.elev),
          lat, bank: sm.bank,
          params,
          elev: sm.elev,
          warmOk: zoneAt(def.id, sm.t).kind !== 'snowfield'
                 && zoneAt(def.id, sm.t).kind !== 'tundra',
        });
      }
    }
  }
  return out;
}

/** PHASE 21 task 3 grass corridor bias (operator: "some grass rendering ...
 *  readable at 60 m/s"): tuft density peaks beside the racing line (×1.55
 *  inside |lat| ≤ 28 m), eases to ×1.0 through the mid strip and thins to
 *  ×0.62 under the far forest wall (|lat| ≥ 70) — there tufts are sub-pixel
 *  anyway and canopy shade genuinely suppresses grass. Smoothstep blends keep
 *  the density field continuous (no banding rings around the road). Grass
 *  has its own isolated stream (salt 101) and weight-driven counts, so the
 *  redistribution never touches the tree/far parity streams. */
function grassCorridorBias(absLat: number): number {
  const near = THREE.MathUtils.smoothstep(absLat, 28, 50); // 0 → 1
  const far = THREE.MathUtils.smoothstep(absLat, 50, 70);  // 0 → 1
  return THREE.MathUtils.lerp(
    THREE.MathUtils.lerp(1.55, 1.0, near), 0.62, far,
  );
}

/** Cumulative expected-count weights per candidate for one species. Tree
 *  species scatter at TREE_DENSITY_MULT× the zone density (TREES-REALISM;
 *  zones.ts VegMix itself is untouched). `farMult` scales the tree densities
 *  again for the FAR silhouette band (zone-proportional fallback path,
 *  ×FAR_RATE_FALLBACK the mid per-cell rate); non-tree species ignore it.
 *  Known tracks use cumWeightsFlat instead (flat per-cell FAR_FLAT rates).
 *  `bias` (phase 21) re-weights per candidate by |lateral| — grass only. */
function cumWeights(
  cands: Candidate[], key: SpeciesKey, farMult = 1,
  bias: ((absLat: number) => number) | null = null,
): { cum: Float64Array; total: number } {
  const cum = new Float64Array(cands.length);
  const cellPer100 = CELL_AREA / 100;
  const mult = farMult * (key === 'conifer' || key === 'broadleaf' ? TREE_DENSITY_MULT : 1);
  let acc = 0;
  for (let j = 0; j < cands.length; j++) {
    acc += cands[j].params.vegMix[key] * cellPer100 * mult
         * (bias ? bias(Math.abs(cands[j].lat)) : 1);
    cum[j] = acc;
  }
  return { cum, total: acc };
}

/** Cumulative weights for the FAR band at a FLAT per-cell tree density
 *  (follow-up #2): every far cell gets the same expected count, so per-chunk
 *  far instances stay uniform (~32.6k worst chunk) inside the 900k line —
 *  see the FAR_FLAT block for why not zone-proportional. The species SPLIT
 *  follows the zone conifer:broadleaf ratio (0/0 cells → conifer gets the
 *  whole share), so tint/shape character stays zone-true. */
function cumWeightsFlat(
  cands: Candidate[], key: 'conifer' | 'broadleaf', flat: number,
): { cum: Float64Array; total: number } {
  const cum = new Float64Array(cands.length);
  let acc = 0;
  for (let j = 0; j < cands.length; j++) {
    const vc = cands[j].params.vegMix.conifer;
    const vb = cands[j].params.vegMix.broadleaf;
    const share = vc + vb > 0
      ? (key === 'conifer' ? vc / (vc + vb) : vb / (vc + vb))
      : (key === 'conifer' ? 1 : 0);
    acc += flat * share;
    cum[j] = acc;
  }
  return { cum, total: acc };
}

/** Weighted candidate pick (binary search on the cumulative array). */
function pickWeighted(cum: Float64Array, target: number): number {
  let lo = 0, hi = cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// ── build ────────────────────────────────────────────────────────────────────

// Module scratch for placement (build-time reuse; zero allocation per instance).
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _col = new THREE.Color();

function placeOne(
  key: SpeciesKey, c: Candidate, rnd: () => number, def: TrackDef,
  inst: THREE.InstancedMesh, k: number, decals: THREE.Matrix4[] | null,
): void {
  // ±1.5 m per-axis jitter (see buildCandidates: worst diagonal lateral shift
  // 1.5·√2 ≈ 2.12 m keeps every instance ≥ corridorHalf + 2 off the ribbon).
  const jx = (rnd() - 0.5) * 3.0, jz = (rnd() - 0.5) * 3.0;
  const x = c.x + jx, z = c.z + jz;
  const h = heightAt(x, z, def, c.lat, c.bank, c.elev); // re-evaluate at the jittered spot
  const P = c.params;
  switch (key) {
    case 'grass': {
      const s = 0.7 + rnd() * 0.65;
      _p.set(x, h - 0.05, z); // grass sinks shallow — tufts stay readable
      _e.set(0, rnd() * Math.PI * 2, 0);
      _q.setFromEuler(_e);
      _s.set(s, s * (0.8 + rnd() * 0.35), s);
      inst.setMatrixAt(k, _m.compose(_p, _q, _s));
      // PHASE 21 task 3: real hue/lightness jitter. The old per-channel
      // 0.88–1.12 wash only desaturated; now a warm↔cool axis draw rotates
      // the tuft hue (yellow-green ↔ blue-green — the autumn photo's
      // per-tuft spread at grass scale) and a separate draw carries
      // luminance 0.85–1.18. Grass stream (salt 101) is isolated: the count
      // is weight-driven and never moves.
      const gt = P.grassTint;
      const warm = rnd(); // 0 = cool blue-green … 1 = warm yellow-green
      const lum = 0.85 + rnd() * 0.33;
      _col.setRGB(
        gt[0] * lum * (0.86 + warm * 0.36),
        gt[1] * lum * (0.98 + 0.06 * (1 - Math.abs(warm - 0.5) * 2)),
        gt[2] * lum * (0.84 + (1 - warm) * 0.36),
      );
      inst.setColorAt(k, _col);
      break; // grass skips contact decals
    }
    case 'bush': {
      const s = 0.6 + rnd() * 0.8;
      _p.set(x, h - 0.06, z);
      _e.set((rnd() - 0.5) * 0.12, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.12); // slight lean
      _q.setFromEuler(_e);
      _s.set(s, s * (0.75 + rnd() * 0.4), s);
      inst.setMatrixAt(k, _m.compose(_p, _q, _s));
      setTintAroundWhite(_col, P.foliageTint, 0.62);
      _col.multiplyScalar(0.9 + rnd() * 0.2);
      inst.setColorAt(k, _col);
      if (decals) {
        _p.set(x, h + 0.02, z);
        _s.set(0.9 * s, 1, 0.9 * s);
        decals.push(_m.clone().compose(_p, _q.identity(), _s));
      }
      break;
    }
    case 'conifer':
    case 'broadleaf': {
      const isBroad = key === 'broadleaf';
      // PHASE 20 SIZE DISTRIBUTION (photos: conifer stand trees differ in
      // height >2× within one frame): replaces the old ±36% uniform spread —
      // ~82% of instances within ±22% of the zone mean, 13% emergent
      // dominants at +22…+55%, 5% stunted at 0.55–0.75×.
      const [t0, t1] = P.treeScale;
      const mean = (t0 + t1) * 0.5;
      const roll = rnd();
      let factor: number;
      if (roll < 0.05) factor = 0.55 + rnd() * 0.20;        // stunted 5%
      else if (roll < 0.18) factor = 1.22 + rnd() * 0.33;   // dominant 13%
      else factor = 0.78 + rnd() * 0.44;                    // ±22% 82%
      const s = mean * factor;
      _p.set(x, h - 0.15, z); // sink 0.15 — trunks stay planted through sway
      // slight lean (±2.6°) about the base — no tree stands pencil-straight;
      // rotation is about the instance origin, so the base stays planted.
      _e.set((rnd() - 0.5) * 0.09, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.09);
      _q.setFromEuler(_e);
      // PHASE 20 NON-UNIFORM scale: width and height jitter INDEPENDENTLY
      // (±12% per horizontal axis, ±10% vertical → width:height ratio spread
      // ±10–14%): a tree that is just uniformly scaled reads fake. Baked
      // variant ratios (conifer 5.8–7.6, broadleaf 0.98–1.53, treeModels
      // phase-21 audit bbox measurements) sit inside the photo bands
      // (4.5–8.0 / 0.9–1.6) before this jitter.
      const ax = s * (0.88 + rnd() * 0.24);
      const az = s * (0.88 + rnd() * 0.24);
      _s.set(ax, s * (0.90 + rnd() * 0.20), az);
      inst.setMatrixAt(k, _m.compose(_p, _q, _s));
      // PHASE 20 COLOUR VARIANCE (see setPhotoTint): photo-range hue/sat
      // pull + p10/p90 luminance spread + warm minority on broadleaf.
      let hueDeg: number, satAmt: number, lum: number;
      if (isBroad) {
        lum = 0.64 + rnd() * 0.72; // light 18–38% around the 28% mid
        if (c.warmOk && rnd() < 0.06) {
          hueDeg = 25 + rnd() * 25;      // 25–50° autumn
          satAmt = 0.85 + rnd() * 0.15;  // sat 40–60%, strong pull
        } else {
          hueDeg = 70 + rnd() * 25;      // 70–95°
          satAmt = 0.45 + rnd() * 0.30;  // sat 30–55%
        }
      } else {
        hueDeg = 65 + rnd() * 20;      // 65–85°
        satAmt = 0.42 + rnd() * 0.26;  // sat 25–40%
        lum = 0.67 + rnd() * 0.66;     // light 20–40% around the 30% mid
      }
      setPhotoTint(_col, hueDeg, satAmt, lum, P.foliageTint);
      inst.setColorAt(k, _col);
      if (decals) { // PHASE 21 task 4: NEAR AND MID trees both feed the pools
        _p.set(x, h + 0.02, z);
        _s.set(1.8 * s, 1, 1.8 * s); // wider canopy pool for 10 m+ trees
        decals.push(_m.clone().compose(_p, _q.identity(), _s));
      }
      break;
    }
    case 'rock': {
      const s = 0.5 + rnd() * 1.8;
      _p.set(x, h - s * 0.22, z); // mostly buried outcrop
      _e.set((rnd() - 0.5) * 0.7, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.7);
      _q.setFromEuler(_e);
      _s.set(s, s * (0.55 + rnd() * 0.45), s);
      inst.setMatrixAt(k, _m.compose(_p, _q, _s));
      setTintAroundWhite(_col, P.groundTint, 0.5); // rocks pick up zone ground hue
      _col.multiplyScalar(0.85 + rnd() * 0.3);
      inst.setColorAt(k, _col);
      if (decals) { // PHASE 21 task 4: buried outcrops get a small pool too
        // (no rnd draws — the rock placement stream stays byte-identical).
        _p.set(x, h + 0.02, z);
        _s.set(1.05 * s, 1, 1.05 * s);
        decals.push(_m.clone().compose(_p, _q.identity(), _s));
      }
      break;
    }
  }
}

/** One FAR impostor instance (phase 21 task 2): 2-tri canopy-atlas card,
 *  both species in one draw (the atlas half rides aHalf, filled by the
 *  build loop from the SAME species coin-flip). Broadleaf reads lower +
 *  wider via shape factors; conifer runs darker than broadleaf — tint depth
 *  is the depth cue next to the shader haze grade. THE RND STREAM IS
 *  BYTE-IDENTICAL to the committed far tier (12 draws per instance: 2 loop +
 *  10 here, same order) → placements and FAR_FLAT ×60 totals never move.
 *  Module scratch set: zero allocs. */
function placeFar(
  c: Candidate, isBroad: boolean, rnd: () => number, def: TrackDef,
  inst: THREE.InstancedMesh, k: number,
): void {
  const jx = (rnd() - 0.5) * 3.0, jz = (rnd() - 0.5) * 3.0;
  const x = c.x + jx, z = c.z + jz;
  const h = heightAt(x, z, def, c.lat, c.bank, c.elev);
  const P = c.params;
  const [t0, t1] = P.treeScale;
  const s = THREE.MathUtils.lerp(t0, t1, rnd()) * (isBroad ? 1.05 : 0.95);
  _p.set(x, h - FAR_SINK, z); // deeper sink hides rim jitter on slopes
  _e.set((rnd() - 0.5) * 0.09, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.09);
  _q.setFromEuler(_e);
  const wide = isBroad ? 1.18 : 0.94; // broadleaf mass: wider, lower
  const ax = s * wide * (0.94 + rnd() * 0.12);
  const az = s * wide * (0.94 + rnd() * 0.12);
  _s.set(ax, s * (isBroad ? 0.72 : 1.0) * (0.92 + rnd() * 0.16), az);
  inst.setMatrixAt(k, _m.compose(_p, _q, _s));
  setTintAroundWhite(_col, P.foliageTint, 0.62);
  // PHASE 21: lifted multipliers — the old conifer 0.70–0.80 × the near-
  // black bake read pure black against the day moods (the brief demands
  // "nothing pure black in day moods"; the bake lifted in treeModels too).
  // Same rnd call count as the committed stream: 1 draw per instance.
  _col.multiplyScalar(isBroad ? 0.92 + rnd() * 0.12 : 0.88 + rnd() * 0.12);
  inst.setColorAt(k, _col);
}

/**
 * One chunk of zone-driven vegetation: grass/bush/rock one InstancedMesh each
 * + tree VARIANT meshes per species×band (empty variants skipped) + one
 * far-impostor mesh + 1 contact-decal mesh. PHASE 21: worst forest chunk =
 * 24 draws (18 meshes; broadleaf LOD0 AND conifer LOD0 variants 0–2 carry
 * two material groups each — phase 20 was 21) vs phase-19b's 9 — the variant
 * split forces the extra draws; the 2,000-draw cap is nowhere near (city
 * live audit was 864 at phase 19b). `zoneResolver` defaults to zones.ts
 * zoneMixAt bound to def.id. Build-time only; zero per-frame cost (wind is
 * a shared-uniform tick; the far billboard transform is in-shader).
 */
export function buildVegetationChunk(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
  zoneResolver?: ZoneResolver,
  // Goal batch 6: the scenery style overlay (blends style belt params over the
  // zone base per cell). Absent = the pre-batch-6 world, byte for byte.
  styleOverlay?: SceneryVegOverlay,
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'vegetation';
  // Kit-road maps (Metro rebuild): "nothing in it" — no vegetation at all.
  if (def.kitRoads) return group;
  const per = spine.samplesPerChunk();
  const i0 = chunkIndex * per;
  const i1 = Math.min(spine.samples.length - 1, i0 + per);
  if (i1 <= i0) return group;

  const resolve = zoneResolver ?? ((t: number) => zoneMixAt(def.id, t));
  const candRnd = mulberry32(def.seed + chunkIndex * 7919 + 77); // cell jitter stream
  const cands = buildCandidates(def, spine, i0, i1, candRnd, resolve, styleOverlay);
  if (cands.length === 0) return group;

  // TREES-REALISM: static distance bands for the tree species. The car always
  // rides the ribbon, so |lateral| is a conservative camera-distance proxy —
  // no per-frame LOD work, no camera dependency. FAR candidates feed the
  // silhouette tier (one over-dense 12-tri-cone mesh, built below).
  const nearCands: Candidate[] = [];
  const midCands: Candidate[] = [];
  const farCands: Candidate[] = [];
  for (const c of cands) {
    const a = Math.abs(c.lat);
    if (a <= NEAR_LAT_MAX) nearCands.push(c);
    else if (a <= MID_LAT_MAX) midCands.push(c);
    else farCands.push(c);
  }

  // PHASE 21 task 4: near AND mid trees + bushes + rocks all feed the ONE
  // decal draw (grass skips — too numerous/delicate to ground).
  const contacts: THREE.Matrix4[] = [];
  for (const sp of SPECIES) {
    if (sp.key === 'conifer' || sp.key === 'broadleaf') {
      // Two LOD tiers: NEAR = full variant geometry, MID = simplified variant
      // geometry (same silhouette families, ≤ mid budget). PHASE 20: each
      // variant is its own InstancedMesh sharing the band's material —
      // pass 1 (stream A) assigns variant + candidate per instance, pass 2
      // (stream B) places them into the per-variant meshes. Empty variants
      // are skipped → no draw. Deterministic per species + tier:
      // seed + chunk·7919 + salt + tier·131 (+7 for stream B).
      for (let tier = 0; tier < 2; tier++) {
        const band = tier === 0 ? nearCands : midCands;
        if (band.length === 0) continue;
        const { cum, total } = cumWeights(band, sp.key);
        const count = Math.round(total);
        if (count === 0) continue;
        const nVar = TREE_VARIANT_COUNTS[sp.key][tier];
        const rndA = mulberry32(def.seed + chunkIndex * 7919 + sp.salt + tier * 131);
        const variantOf = new Int32Array(count);
        const candOf = new Int32Array(count);
        for (let k = 0; k < count; k++) {
          const u = rndA();
          let vi: number;
          if (sp.key === 'conifer' && tier === 0) {
            // ~4% bare dead spike (variant 3), ~6% the operator-linked rally
            // pine (variant 4), the rest split over the three silhouette
            // families (Krkonoše photo: dead spires in the stand).
            vi = u < 0.04 ? 3 : u < 0.1 ? 4
              : Math.min(2, Math.floor(((u - 0.1) / 0.9) * 3));
          } else {
            vi = Math.min(nVar - 1, Math.floor(u * nVar));
          }
          variantOf[k] = vi;
          candOf[k] = pickWeighted(cum, rndA() * total);
        }
        const perVar = new Int32Array(nVar);
        for (let k = 0; k < count; k++) perVar[variantOf[k]]++;
        const rndB = mulberry32(def.seed + chunkIndex * 7919 + sp.salt + tier * 131 + 7);
        // PHASE 21 task 4: MID trees feed the contact pools too (ground-
        // shadow detail out to the mid band; placeOne's decal block draws no
        // rnd, so neither placement stream shifts).
        const decals = contacts;
        const slot = new Int32Array(nVar);
        for (let v = 0; v < nVar; v++) {
          if (perVar[v] === 0) continue; // empty variant → no instanced draw
          const inst = new THREE.InstancedMesh(
            treeGeometry(sp.key, tier, v), treeMaterials(sp.key, tier, v), perVar[v],
          );
          inst.castShadow = true;
          for (let k = 0; k < count; k++) {
            if (variantOf[k] !== v) continue;
            placeOne(sp.key, band[candOf[k]], rndB, def, inst, slot[v], decals);
            slot[v]++;
          }
          inst.instanceMatrix.needsUpdate = true;
          if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
          group.add(inst);
        }
      }
      continue;
    }
    // Operator batch 2 (2026-12-15): when the bank carries a SECOND bush
    // variant (the linked vegetation-patch GREENBUSH), bushes become two
    // instanced draws — the SAME candidate pool split ~50/50 by a dedicated
    // per-variant stream, so total density is unchanged and both silhouettes
    // scatter through every bushy chunk. Deterministic; build-time only.
    if (sp.key === 'bush') {
      const bv = getVegBushVariants();
      if (bv.length > 1) {
        const { cum, total } = cumWeights(cands, sp.key, 1, null);
        const count = Math.round(total);
        if (count > 0) {
          const n0 = Math.ceil(count / 2);
          for (let vi = 0; vi < bv.length; vi++) {
            const n = vi === 0 ? n0 : count - n0;
            if (n <= 0) continue;
            const rnd = mulberry32(def.seed + chunkIndex * 7919 + sp.salt + vi * 977);
            const inst = new THREE.InstancedMesh(bv[vi].geo, bv[vi].mats, n);
            inst.castShadow = true;
            for (let k = 0; k < n; k++) {
              placeOne(sp.key, cands[pickWeighted(cum, rnd() * total)], rnd, def, inst, k, contacts);
            }
            inst.instanceMatrix.needsUpdate = true;
            if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
            group.add(inst);
          }
        }
        continue;
      }
    }
    // PHASE 21 task 3: grass density biases toward the road corridor;
    // bush/rock keep the plain zone weights.
    const { cum, total } = cumWeights(
      cands, sp.key, 1, sp.key === 'grass' ? grassCorridorBias : null,
    );
    // Operator batch: "some grass" — the corridor-biased mix read sterile off
    // the ribbon. +45% tufts; still one instanced draw per chunk.
    const count = Math.round(sp.key === 'grass' ? total * 1.45 : total);
    if (count === 0) continue;
    // Deterministic per species: seed + chunk·7919 + speciesSalt.
    const rnd = mulberry32(def.seed + chunkIndex * 7919 + sp.salt);
    const { geo, mat } = speciesAsset(sp.key);
    const inst = new THREE.InstancedMesh(geo, mat, count);
    inst.castShadow = sp.key !== 'grass'; // grass too numerous/delicate to shadow
    for (let k = 0; k < count; k++) {
      placeOne(sp.key, cands[pickWeighted(cum, rnd() * total)], rnd, def, inst, k, contacts);
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    group.add(inst);
  }

  // FAR impostor tier (phase 21 task 2): ONE instanced draw for BOTH species
  // — 2-tri camera-facing canopy-atlas cards (species read via the aHalf
  // atlas half + tint + shape jitter).
  // Density: per-track FAR_FLAT trees/far-cell (calibrated to the ×60 intent;
  // zone-proportional ×FAR_RATE_FALLBACK for unknown tracks) → a solid
  // forest wall out to terrainHalfWidth. castShadow stays false: the whole
  // band sits beyond the ±26 m shadow frustum, so casting would be pure
  // shadow-pass cost with zero visual contribution.
  if (farCands.length > 0) {
    const flat = FAR_FLAT[def.id];
    const cumC = flat !== undefined
      ? cumWeightsFlat(farCands, 'conifer', flat)
      : cumWeights(farCands, 'conifer', FAR_RATE_FALLBACK);
    const cumB = flat !== undefined
      ? cumWeightsFlat(farCands, 'broadleaf', flat)
      : cumWeights(farCands, 'broadleaf', FAR_RATE_FALLBACK);
    const total = cumC.total + cumB.total;
    const count = Math.round(total);
    if (count > 0) {
      // Deterministic dedicated far stream: seed + chunk·7919 + 606.
      const rnd = mulberry32(def.seed + chunkIndex * 7919 + 606);
      const farGeo = getFarBillboardGeometry(); // phase 21: 2-tri card, per-chunk
      const aHalf = new THREE.InstancedBufferAttribute(new Float32Array(count), 1);
      const halfArr = aHalf.array as Float32Array;
      farGeo.setAttribute('aHalf', aHalf);
      const inst = new THREE.InstancedMesh(farGeo, getFarMaterial(), count);
      inst.castShadow = false;
      for (let k = 0; k < count; k++) {
        const isConifer = rnd() * total < cumC.total; // species weighted pick
        const cum = isConifer ? cumC.cum : cumB.cum;
        const tot = isConifer ? cumC.total : cumB.total;
        placeFar(farCands[pickWeighted(cum, rnd() * tot)], !isConifer, rnd, def, inst, k);
        halfArr[k] = isConifer ? 0 : 1; // same coin-flip → same species read
      }
      aHalf.needsUpdate = true;
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      group.add(inst);
    }
  }

  if (contacts.length > 0) {
    const cm = new THREE.InstancedMesh(getContactGeometry(), getVegContactMaterial(), contacts.length);
    // PHASE 21 task 4: per-instance SIZE + ALPHA variation on a dedicated
    // decal stream (salt 607 — isolated from every placement stream, so
    // tree/bush/rock placement never shifts). Size: decompose → scale X/Z by
    // 0.85–1.15 (module scratch, build-time only, zero allocs); alpha:
    // instanceColor grey, read into diffuseColor.a by the soft-contact
    // material's injected fragment line (0.62–1.0 — some pools softer than
    // others, the photo spread of shade under a broken canopy).
    const decalRnd = mulberry32(def.seed + chunkIndex * 7919 + 607);
    for (let i = 0; i < contacts.length; i++) {
      contacts[i].decompose(_p, _q, _s);
      const sizeJit = 0.85 + decalRnd() * 0.30;
      _s.x *= sizeJit; _s.z *= sizeJit;
      contacts[i].compose(_p, _q, _s);
      cm.setMatrixAt(i, contacts[i]);
      const a = 0.62 + decalRnd() * 0.38;
      _col.setRGB(a, a, a);
      cm.setColorAt(i, _col);
    }
    cm.instanceMatrix.needsUpdate = true;
    if (cm.instanceColor) cm.instanceColor.needsUpdate = true;
    group.add(cm);
  }
  return group;
}

/**
 * Verification helper (no THREE objects created): expected per-species
 * instance counts for one chunk, using the same candidate cells + zone
 * densities + distance bands as buildVegetationChunk (tree counts are the
 * NEAR + MID + FAR tiers — FAR is the silhouette mesh). Used by the batch
 * count table; safe to call from node-driven checks.
 */
export function expectedInstanceCounts(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
  zoneResolver?: ZoneResolver,
): Record<SpeciesKey, number> {
  const out = { grass: 0, bush: 0, conifer: 0, broadleaf: 0, rock: 0 };
  const per = spine.samplesPerChunk();
  const i0 = chunkIndex * per;
  const i1 = Math.min(spine.samples.length - 1, i0 + per);
  if (i1 <= i0) return out;
  const resolve = zoneResolver ?? ((t: number) => zoneMixAt(def.id, t));
  const rnd = mulberry32(def.seed + chunkIndex * 7919 + 77);
  const cands = buildCandidates(def, spine, i0, i1, rnd, resolve);
  const nearCands: Candidate[] = [];
  const midCands: Candidate[] = [];
  const farCands: Candidate[] = [];
  for (const c of cands) {
    const a = Math.abs(c.lat);
    if (a <= NEAR_LAT_MAX) nearCands.push(c);
    else if (a <= MID_LAT_MAX) midCands.push(c);
    else farCands.push(c);
  }
  for (const sp of SPECIES) {
    if (sp.key === 'conifer' || sp.key === 'broadleaf') {
      // NEAR + MID + FAR (far = silhouette tier). The build rounds the
      // COMBINED far total for the single mesh, so the per-species far split
      // here can differ from the built instances by ±1.
      const flat = FAR_FLAT[def.id];
      const farTotal = flat !== undefined
        ? cumWeightsFlat(farCands, sp.key, flat).total
        : cumWeights(farCands, sp.key, FAR_RATE_FALLBACK).total;
      out[sp.key] = Math.round(cumWeights(nearCands, sp.key).total)
                  + Math.round(cumWeights(midCands, sp.key).total)
                  + Math.round(farTotal);
    } else {
      out[sp.key] = Math.round(cumWeights(
        cands, sp.key, 1, sp.key === 'grass' ? grassCorridorBias : null,
      ).total * (sp.key === 'grass' ? 1.45 : 1)); // mirrors the build-time boost
    }
  }
  return out;
}
