// GREEN & GROUND realism batch — instanced vegetation scatter (grass, bush,
// conifer, broadleaf, rock), zone-driven via zones.ts.
// TREES-REALISM batch: the two tree species get procedural multi-tier
// geometry from treeModels.ts, a density multiplier, and static distance
// LOD/culling — see the LOD block below the scatter-grid constants.
// PHASE 20 TREES BATCH (this pass): shape variants per species (treeModels),
// outlier size distribution + independent width/height anisotropy, photo-range
// per-instance colour variance (setPhotoTint below; photo measurements cited
// there and in treeModels/treeTextures), foliage needle-streak + leaf-cluster
// alpha textures and canopy vertex AO (treeTextures.ts). Densities, FAR_FLAT,
// the far tier, corridor clearance and the grass/bush/rock look are UNTOUCHED;
// per-species instance counts are byte-parity with phase 19b (audit-verified).
//
// ── Integrator wiring (this module NEVER self-schedules) ─────────────────────
// 1. BUILD — inside the ChunkBuilder (main.ts), for every non-drag track:
//      const veg = def.id === 'drag' ? null : buildVegetationChunk(def, sp, chunkIndex);
//      ... group.add(road.group, terrain.group, props.group);
//      if (veg) group.add(veg);
//    buildVegetationChunk returns ONE THREE.Group holding the scatter as
//    InstancedMeshes: grass/bush/rock one each + ONE far-silhouette mesh +
//    1 contact-decal mesh + tree variant meshes (PHASE 20: each species×band
//    offers its silhouette variants as separate instanced meshes sharing ONE
//    material per species per band — broadleaf LOD0 meshes carry TWO material
//    groups (solid lobes + alpha-tested leaf cards), i.e. 2 draws each).
//    Worst forest chunk ≈ 21 draws (see the phase-20 batch report); the
//    2,000-draw cap is nowhere near. Every geometry/material/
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
import { getContactGeometry, makeContactMaterial } from './lightPool';
import { zoneMixAt, zoneAt } from './zones';
import type { VegMix, ZoneParams, ZoneResolver } from './zones';
import {
  getTreeGeometry, TREE_VARIANT_COUNTS, getFarSilhouetteGeometry,
} from './treeModels';
import type { TreeSpecies } from './treeModels';
import { getNeedleStreakTexture, getLeafClusterTexture } from './treeTextures';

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
//   FAR   beyond MID_LAT_MAX    → silhouette tier (follow-up #2): ONE shared
//                                 4-tri jagged spike mesh (both species in a
//                                 single draw, tinted apart) at the per-track
//                                 FAR_FLAT density — the horizon reads as a
//                                 solid forest wall out to the terrain edge.
//                                 Opaque only (no alpha), no leaf cards, no
//                                 decals, no sway.
// Mid trees skip contact decals (subtle at 40 m+, saves ~18 tris each).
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
};
const FAR_RATE_FALLBACK = 46; // zone-proportional multiplier, unknown tracks
const FAR_SINK = 0.3;      // m — deeper sink than LOD0: hides rim jitter +
                           // base gaps on the sloped far band

interface Candidate {
  x: number; y: number; z: number;
  lat: number;   // signed lateral of the cell (for heightAt's corridor blend)
  bank: number;  // superelevation of the cell's spine sample
  params: ZoneParams;
  // PHASE 20: zone-field gate for the ~6% warm-tinted broadleaf minority —
  // false inside snowfield/tundra bands so autumn hues never break the snow
  // tracks' believability (zoneAt = the dominant zone kind at the cell's t).
  warmOk: boolean;
}

// ── shared wind uniform (the ONE object updateWind ticks) ────────────────────
const windTime = { value: 0 };

/** Tick the shared vegetation wind clock. Call once per render frame with the
 *  elapsed seconds (integrator-owned; never self-scheduled). */
export function updateWind(elapsedSeconds: number): void {
  windTime.value = elapsedSeconds;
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

/** Grass tuft: 3 crossed tapered blade planes (DoubleSide, no alpha), base at
 *  y = 0, near-white luminance gradient so instanceColor (zone grass tint)
 *  dominates the hue. ~18 tris. */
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

// ── tree geometry + materials (PHASE 20 variant meshes) ──────────────────────
// The conifer/broadleaf builds live in treeModels.ts: per species×band the
// silhouette VARIANTS (treeModels.TREE_VARIANT_COUNTS) are separate
// geometries inside the same per-species tri budgets; the band is chosen per
// distance at build time (see the LOD block above). One material per species
// per band (bark normal + weathering + wind sway) is shared by every variant
// mesh of that band — variant splitting costs draws, never shader programs.
// Broadleaf LOD0 additionally splits its merged geometry into TWO groups:
// solid lobes/trunk/branch-cards (group 0) and alpha-tested leaf-cluster
// cards (group 1, treeTextures.getLeafClusterTexture) → 2 draws per variant.
function treeGeometry(key: TreeSpecies, tier: number, variant: number): THREE.BufferGeometry {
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

/** Material(s) for one tree variant mesh: [solid] for conifer (any tier) and
 *  broadleaf LOD1; [solid, cards] for broadleaf LOD0 (geometry groups). */
function treeMaterials(key: TreeSpecies, tier: number): THREE.Material | THREE.Material[] {
  if (key === 'conifer') return getConiferMaterial();
  return tier === 0
    ? [getBroadleafMaterial(), getBroadleafCardMaterial()]
    : [getBroadleafMaterial()];
}

let farMatV: THREE.MeshStandardMaterial | null = null;
/** FAR silhouette material: vertex colours only — no normal/roughness maps
 *  (thousands of horizon instances earn cheaper fragments), no wind sway
 *  (sub-pixel at 70–100 m; the spec marks sway optional). Opaque, fog-aware. */
function getFarMaterial(): THREE.MeshStandardMaterial {
  if (!farMatV) {
    farMatV = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
    farMatV.userData.shared = true;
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

let vegContactMat: THREE.MeshBasicMaterial | null = null;
function getVegContactMaterial(): THREE.MeshBasicMaterial {
  if (!vegContactMat) vegContactMat = makeContactMaterial(0.38);
  return vegContactMat;
}

/** Non-tree species asset (trees resolve geometry per LOD tier in the build
 *  loop + treeModels.ts, material per species). */
type NontreeSpecies = Exclude<SpeciesKey, 'conifer' | 'broadleaf'>;
function speciesAsset(key: NontreeSpecies): { geo: THREE.BufferGeometry; mat: THREE.Material } {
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
): Candidate[] {
  const out: Candidate[] = [];
  const len = spine.samples.length;
  const latMin = def.corridorHalf + 4.2;
  const latMax = def.terrainHalfWidth - 3;
  if (latMax <= latMin) return out;
  const alongM = (i1 - i0) * def.sampleSpacing;
  for (let a = 0; a < alongM; a += ALONG_STEP) {
    const raw = i0 + Math.round(a / def.sampleSpacing);
    const idx = ((raw % len) + len) % len; // seam-safe wrap
    const sm = spine.samples[idx];
    const params = resolve(sm.t);
    const jA = (rnd() - 0.5) * ALONG_STEP * 0.7;
    for (const side of [1, -1]) {
      for (let lat0 = latMin; lat0 <= latMax; lat0 += LAT_STEP) {
        const lat = side * THREE.MathUtils.clamp(
          lat0 + (rnd() - 0.5) * LAT_STEP * 0.7, latMin, latMax,
        );
        const x = sm.x + sm.sx * lat + jA * sm.tx;
        const z = sm.z + sm.sz * lat + jA * sm.tz;
        if (slopeAt(x, z, def, lat, sm.bank) > SLOPE_MAX) continue;
        out.push({
          x, z,
          y: heightAt(x, z, def, lat, sm.bank),
          lat, bank: sm.bank,
          params,
          warmOk: zoneAt(def.id, sm.t).kind !== 'snowfield'
                 && zoneAt(def.id, sm.t).kind !== 'tundra',
        });
      }
    }
  }
  return out;
}

/** Cumulative expected-count weights per candidate for one species. Tree
 *  species scatter at TREE_DENSITY_MULT× the zone density (TREES-REALISM;
 *  zones.ts VegMix itself is untouched). `farMult` scales the tree densities
 *  again for the FAR silhouette band (zone-proportional fallback path,
 *  ×FAR_RATE_FALLBACK the mid per-cell rate); non-tree species ignore it.
 *  Known tracks use cumWeightsFlat instead (flat per-cell FAR_FLAT rates). */
function cumWeights(
  cands: Candidate[], key: SpeciesKey, farMult = 1,
): { cum: Float64Array; total: number } {
  const cum = new Float64Array(cands.length);
  const cellPer100 = CELL_AREA / 100;
  const mult = farMult * (key === 'conifer' || key === 'broadleaf' ? TREE_DENSITY_MULT : 1);
  let acc = 0;
  for (let j = 0; j < cands.length; j++) {
    acc += cands[j].params.vegMix[key] * cellPer100 * mult;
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
  const h = heightAt(x, z, def, c.lat, c.bank); // re-evaluate at the jittered spot
  const P = c.params;
  switch (key) {
    case 'grass': {
      const s = 0.7 + rnd() * 0.65;
      _p.set(x, h - 0.05, z); // grass sinks shallow — tufts stay readable
      _e.set(0, rnd() * Math.PI * 2, 0);
      _q.setFromEuler(_e);
      _s.set(s, s * (0.8 + rnd() * 0.35), s);
      inst.setMatrixAt(k, _m.compose(_p, _q, _s));
      const gt = P.grassTint; // zone tint × slight per-instance jitter
      _col.setRGB(
        gt[0] * (0.88 + rnd() * 0.24),
        gt[1] * (0.88 + rnd() * 0.24),
        gt[2] * (0.88 + rnd() * 0.24),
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
      // variant ratios (conifer 4.7–6.5, broadleaf 1.0–1.5, treeModels) sit
      // inside the photo bands (4.5–7.5 / 0.9–1.6) before this jitter.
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
      if (decals) { // MID-tier trees pass null — decals are a near-band detail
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
      break; // rock skips contact decals
    }
  }
}

/** One FAR silhouette instance (follow-up #2): shared 4-tri jagged spike,
 *  both species in one draw. Broadleaf reads lower + wider via shape
 *  factors; conifer runs darker than broadleaf (fog starts at 180 m — the
 *  far band gets none, so tint depth IS the depth cue). Module scratch set:
 *  zero allocs. */
function placeFar(
  c: Candidate, isBroad: boolean, rnd: () => number, def: TrackDef,
  inst: THREE.InstancedMesh, k: number,
): void {
  const jx = (rnd() - 0.5) * 3.0, jz = (rnd() - 0.5) * 3.0;
  const x = c.x + jx, z = c.z + jz;
  const h = heightAt(x, z, def, c.lat, c.bank);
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
  _col.multiplyScalar(isBroad ? 0.86 + rnd() * 0.14 : 0.70 + rnd() * 0.10);
  inst.setColorAt(k, _col);
}

/**
 * One chunk of zone-driven vegetation: grass/bush/rock one InstancedMesh each
 * + tree VARIANT meshes per species×band (empty variants skipped) + one
 * far-silhouette mesh + 1 contact-decal mesh. PHASE 20: worst forest chunk =
 * 21 draws (18 meshes; the three broadleaf LOD0 meshes carry two material
 * groups each) vs phase-19b's 9 — the variant split forces the extra draws;
 * the 2,000-draw cap is nowhere near (city live audit was 864 at phase 19b;
 * see the phase-20 batch report for the estimated delta). `zoneResolver`
 * defaults to zones.ts zoneMixAt bound to def.id. Build-time only; zero
 * per-frame cost (wind is a shared-uniform tick).
 */
export function buildVegetationChunk(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
  zoneResolver?: ZoneResolver,
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'vegetation';
  const per = spine.samplesPerChunk();
  const i0 = chunkIndex * per;
  const i1 = Math.min(spine.samples.length - 1, i0 + per);
  if (i1 <= i0) return group;

  const resolve = zoneResolver ?? ((t: number) => zoneMixAt(def.id, t));
  const candRnd = mulberry32(def.seed + chunkIndex * 7919 + 77); // cell jitter stream
  const cands = buildCandidates(def, spine, i0, i1, candRnd, resolve);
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

  const contacts: THREE.Matrix4[] = []; // LOD0 trees + bushes (grass/rock/MID skip)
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
            // ~4% bare dead spike (variant 3), the rest split over the three
            // silhouette families (Krkonoše photo: dead spires in the stand).
            vi = u < 0.04 ? 3 : Math.min(2, Math.floor(((u - 0.04) / 0.96) * 3));
          } else {
            vi = Math.min(nVar - 1, Math.floor(u * nVar));
          }
          variantOf[k] = vi;
          candOf[k] = pickWeighted(cum, rndA() * total);
        }
        const perVar = new Int32Array(nVar);
        for (let k = 0; k < count; k++) perVar[variantOf[k]]++;
        const rndB = mulberry32(def.seed + chunkIndex * 7919 + sp.salt + tier * 131 + 7);
        const decals = tier === 0 ? contacts : null; // mid trees: no contact discs
        const slot = new Int32Array(nVar);
        for (let v = 0; v < nVar; v++) {
          if (perVar[v] === 0) continue; // empty variant → no instanced draw
          const inst = new THREE.InstancedMesh(
            treeGeometry(sp.key, tier, v), treeMaterials(sp.key, tier), perVar[v],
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
    const { cum, total } = cumWeights(cands, sp.key);
    const count = Math.round(total);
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

  // FAR-FOLLOW-UP #2: silhouette tier — ONE instanced draw for BOTH species
  // (shared 4-tri jagged spike; species read via tint + shape jitter).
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
      const inst = new THREE.InstancedMesh(getFarSilhouetteGeometry(), getFarMaterial(), count);
      inst.castShadow = false;
      for (let k = 0; k < count; k++) {
        const isConifer = rnd() * total < cumC.total; // species weighted pick
        const cum = isConifer ? cumC.cum : cumB.cum;
        const tot = isConifer ? cumC.total : cumB.total;
        placeFar(farCands[pickWeighted(cum, rnd() * tot)], !isConifer, rnd, def, inst, k);
      }
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      group.add(inst);
    }
  }

  if (contacts.length > 0) {
    const cm = new THREE.InstancedMesh(getContactGeometry(), getVegContactMaterial(), contacts.length);
    contacts.forEach((mm, i) => cm.setMatrixAt(i, mm));
    cm.instanceMatrix.needsUpdate = true;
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
      out[sp.key] = Math.round(cumWeights(cands, sp.key).total);
    }
  }
  return out;
}
