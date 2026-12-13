// PHASE 20 TREES BATCH — foliage texture kit for vegetation.ts / treeModels.ts.
// Canvas-generated at first use (house convention: lazy canvas textures, see
// vegetation.getBarkNormal), module-cached + userData.shared so ChunkRing
// teardown never disposes what the next chunk reuses. Zero payload: nothing
// here ships as a file, it is all fbm on a 256² canvas at build time.
//
// PHOTO TARGETS (7 Wikimedia Commons reference photos measured in-page; the
// numbers below are the ones the phase-20 critique demanded we stop ignoring):
//  • conifer stand (Krkonoše Mts spruce): foliage HSL(71°,33%,34%)
//    RGB(105,115,58); luminance p10/p50/p90 = 30/109/191 — a real stand spans
//    deep shadow to bright sun tips IN ONE FRAME, and trees differ in height
//    >2× within one frame.
//  • spruce interior (Holma): pale grey-brown straight trunks, diameter
//    variation, visible branch spacing.
//  • broadleaf canopy (Heart Lake Ontario): HSL(76°,52%,27%) RGB(84,103,33),
//    lum p10/50/90 = 22/81/188 — the canopy reads as CLUSTERS OF LEAVES WITH
//    GAPS, not a solid mass.
//  • broadleaf canopy 2 (Centennial Park): HSL(82°,33%,29%), lum 16/75/191.
//  • autumn canopy shot: per-tree hue spread inside one frame (green vs yellow
//    vs orange trees coexist) → justifies the wide per-instance hue spread and
//    the ~6% warm-tinted minority in vegetation.ts.
//
// This module owns the foliage texture kit:
//  1. AO_CANOPY_BOTTOM / AO_CANOPY_TOP — the vertex-AO constants baked into
//     canopy vertex colours by treeModels.bakeBarkCanopy (photos: canopy
//     undersides near-black, sun tips blown). The single biggest cheap realism
//     lever in the brief.
//  2. getNeedleStreakTexture() — 256² vertical fbm streak albedo multiplied
//     into the conifer skirt-tier UVs (and, harmlessly, the trunk UVs where it
//     reads as bark fibre). Linear data (NoColorSpace): it is a pure multiplier
//     around white, never an absolute albedo.
//  3. getLeafClusterTexture() — 256² RGBA alpha map for the broadleaf leaf
//     cards: soft leaf-blob clusters with alpha gaps so each card reads as a
//     foliage clump (alpha-tested), NOT a solid quad (Heart Lake photo: the
//     canopy silhouette is built from clustered leaves with sky gaps).
//
// PHASE 21 NATURE BATCH additions (operator: "make it realistic and
// beautiful" — the L-system branches need card kits to ride their ends):
//  4. getNeedleSprayTexture() — 256² RGBA alpha map for the CONIFER needle-
//     spray cards at the whorl-branch tips: radial needle streaks around
//     cluster centres with gaps between sprays, so a card reads as a spray of
//     needles, not a green quad (the Krkonoše stand photo's sun-tips read).
//  5. getGrassBladeTexture() — 128² RGBA alpha map for the grass tuft blades:
//     vertical blade slits + tip erosion so a tuft reads as individual blades
//     at 60 m/s instead of three solid tapered planes.
//  6. getFarCanopyAtlas() — 512² RGBA two-in-one canopy atlas for the FAR-
//     band billboard impostors (task 2): left half = tall jagged conifer
//     crown, right half = round broadleaf crown; ONE instanced draw covers
//     both species (the shader shifts U by a per-instance aHalf attribute —
//     vegetation.ts). Alpha-cutout, near-white-green RGB (vertex + instance
//     colours keep hue authority), transparent gutters at the half boundary
//     so bilinear/mip filtering never bleeds one species into the other.

import * as THREE from 'three';
import { fbm, valueNoise2D, mulberry32 } from '../render/textures';

// ── vertex AO constants (canopy band of treeModels.bakeBarkCanopy) ───────────
// Photos: canopy undersides sit near-black (lum p10 ≈ 22/255 of the mid tone),
// sun-facing tips blow out (p90 ≈ 188–191/255). Baking a bottom→top luminance
// ramp into the canopy vertex colour gives that spread for free — no extra
// draw, no shader cost, and it multiplies with the per-instance tint.
export const AO_CANOPY_BOTTOM = 0.55; // canopy base multiplier (near-black)
export const AO_CANOPY_TOP = 1.12;    // canopy tip multiplier (sun tips)

const _streakNoise = valueNoise2D(0x2d71, 64); // needle streak fbm (tileable)
const _clusterNoise = valueNoise2D(0x6b3f, 64); // leaf-blob gap noise
const _sprayNoise = valueNoise2D(0x1f83, 64);   // needle-spray radial streaks
const _bladeNoise = valueNoise2D(0x55c1, 64);   // grass blade tip erosion
const _atlasNoise = valueNoise2D(0x62d9, 64);   // far canopy atlas rim raggedness

// ── 1. conifer needle-streak albedo (256², vertical fbm streaks) ─────────────
let needleTex: THREE.CanvasTexture | null = null;
/** Vertical needle streaks: high frequency across U, low along V → streaks run
 *  UP the cone skirts (and up the trunk, where they read as bark fibre).
 *  Multiplier band ≈ 0.78–1.0 linear around white so the vertex/instance
 *  colours keep full hue authority. NoColorSpace: pure linear multiplier. */
export function getNeedleStreakTexture(): THREE.CanvasTexture {
  if (needleTex) return needleTex;
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const inv = 1 / size;
  for (let y = 0; y < size; y++) {
    const v = y * inv;
    for (let x = 0; x < size; x++) {
      const u = x * inv;
      // Streaks: fbm stretched ×34 across U but only ×2.2 along V → vertical
      // needles. Second octave adds the fine needle tip glitter.
      const streak = fbm(_streakNoise, u * 34, v * 2.2, 3);
      const fine = fbm(_streakNoise, u * 90 + 11.7, v * 6.3 - 4.1, 2);
      const lum = 0.80 + 0.20 * THREE.MathUtils.clamp(streak * 0.8 + fine * 0.2, 0, 1);
      const o = (y * size + x) * 4;
      img.data[o] = Math.round(lum * 255);
      img.data[o + 1] = Math.round(lum * 246); // hair cooler: needle shade
      img.data[o + 2] = Math.round(lum * 236);
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  needleTex = new THREE.CanvasTexture(c);
  needleTex.colorSpace = THREE.NoColorSpace; // linear multiplier, not albedo
  needleTex.wrapS = needleTex.wrapT = THREE.RepeatWrapping;
  needleTex.userData.shared = true; // module-level cache: never chunk-disposed
  return needleTex;
}

// ── 2. broadleaf leaf-cluster alpha map (256², alpha-tested clumps) ──────────
let clusterTex: THREE.CanvasTexture | null = null;
/** Six soft leaf-blob clusters on a jittered grid; each clump is a radial
 *  falloff broken by high-frequency gap noise, and the gaps BETWEEN clumps eat
 *  into the card edge too (Heart Lake: canopy = clusters of leaves with gaps,
 *  sky reads through). RGB stays near-white-green so the baked canopy vertex
 *  colour + per-instance tint keep full hue authority; the ALPHA channel is
 *  the silhouette (material alphaTest cuts it). Seeded: deterministic. */
export function getLeafClusterTexture(): THREE.CanvasTexture {
  if (clusterTex) return clusterTex;
  const size = 256;
  const rnd = mulberry32(0x51e7);
  const blobs: { x: number; y: number; r: number }[] = [];
  for (let i = 0; i < 6; i++) {
    blobs.push({
      x: 0.18 + ((i % 3) + rnd() * 0.64) * 0.22,
      y: 0.20 + (Math.floor(i / 3) + rnd() * 0.64) * 0.30,
      r: 0.16 + rnd() * 0.10,
    });
  }
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const inv = 1 / size;
  for (let y = 0; y < size; y++) {
    const v = y * inv;
    for (let x = 0; x < size; x++) {
      const u = x * inv;
      let a = 0;
      for (let i = 0; i < blobs.length; i++) {
        const b = blobs[i];
        const d = Math.hypot(u - b.x, v - b.y) / b.r;
        if (d >= 1) continue;
        // Soft leaf-blob falloff, broken by leaf-gap noise (the "cluster of
        // leaves" texture, not a smooth disc).
        const gap = 0.45 + 0.55 * _clusterNoise(u * 22 + i * 7.3, v * 22 - i * 3.1);
        const f = (1 - d * d) * gap;
        if (f > a) a = f;
      }
      // Gaps between clumps: eat the mid-field so neighbouring blobs never
      // fuse into a solid quad.
      a *= 0.55 + 0.45 * _clusterNoise(u * 7 + 2.9, v * 7 - 5.3);
      const o = (y * size + x) * 4;
      img.data[o] = 232; img.data[o + 1] = 244; img.data[o + 2] = 214; // near-white-green
      img.data[o + 3] = Math.round(THREE.MathUtils.clamp(a * 1.25, 0, 1) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  clusterTex = new THREE.CanvasTexture(c);
  clusterTex.colorSpace = THREE.NoColorSpace; // RGB multiplier + linear alpha
  clusterTex.wrapS = clusterTex.wrapT = THREE.RepeatWrapping;
  clusterTex.userData.shared = true;
  return clusterTex;
}

// ── 4. conifer needle-spray card alpha (256², radial needle streaks) ──────────
let sprayTex: THREE.CanvasTexture | null = null;
/** Five needle-spray clusters on a jittered grid; each sprays RADIAL needle
 *  streaks out of its centre (noise sampled along the radius → streaks run
 *  outward like a real spruce tip spray), broken by the between-spray gap
 *  field so a card reads as separate needle tufts with sky gaps, not a green
 *  quad. This is the card kit riding the treeLSystem whorl-branch tips
 *  (phase 21): the Krkonoše stand photo's sun-tips are needle sprays, the
 *  phase-20 skirt cones alone read cartoon-smooth at near range. RGB stays
 *  near-white-green (vertex + instance colours keep hue authority); ALPHA is
 *  the silhouette (material alphaTest cuts it). Seeded: deterministic. */
export function getNeedleSprayTexture(): THREE.CanvasTexture {
  if (sprayTex) return sprayTex;
  const size = 256;
  const rnd = mulberry32(0x7a13);
  const sprays: { x: number; y: number; r: number }[] = [];
  for (let i = 0; i < 5; i++) {
    sprays.push({
      x: 0.20 + rnd() * 0.60,
      y: 0.20 + rnd() * 0.60,
      r: 0.20 + rnd() * 0.13,
    });
  }
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const inv = 1 / size;
  for (let y = 0; y < size; y++) {
    const v = y * inv;
    for (let x = 0; x < size; x++) {
      const u = x * inv;
      let a = 0;
      for (let i = 0; i < sprays.length; i++) {
        const b = sprays[i];
        const dx = u - b.x, dy = v - b.y;
        const d = Math.hypot(dx, dy) / b.r;
        if (d >= 1) continue;
        // Radial needles: sample noise around the angular circle, sliding
        // outward with d → streaks radiate from the spray centre. The cos/sin
        // parameterisation stays continuous across the ang ±π seam.
        const ang = Math.atan2(dy, dx);
        const needle = fbm(
          _sprayNoise,
          Math.cos(ang) * 2.6 + i * 5.7, Math.sin(ang) * 2.6 + d * 5.2 - i * 3.1, 2,
        );
        const f = Math.pow(1 - d * d, 0.65) * (0.30 + 0.70 * needle);
        if (f > a) a = f;
      }
      // Gaps between sprays: the clump never fuses into a solid quad.
      a *= 0.45 + 0.55 * _clusterNoise(u * 6.4 + 3.3, v * 6.4 - 1.7);
      const o = (y * size + x) * 4;
      img.data[o] = 226; img.data[o + 1] = 238; img.data[o + 2] = 206; // near-white-green
      img.data[o + 3] = Math.round(THREE.MathUtils.clamp(a * 1.3, 0, 1) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  sprayTex = new THREE.CanvasTexture(c);
  sprayTex.colorSpace = THREE.NoColorSpace; // RGB multiplier + linear alpha
  sprayTex.wrapS = sprayTex.wrapT = THREE.RepeatWrapping;
  sprayTex.userData.shared = true;
  return sprayTex;
}

// ── 5. grass blade-clump alpha (128², vertical slits) ─────────────────────────
let grassTex: THREE.CanvasTexture | null = null;
/** Five vertical blade slits per tuft plane: each slit has its own centre,
 *  lean, taper and noise-eroded tip, so the 3-plane tuft reads as individual
 *  blades swashing in the wind instead of three solid tapered planes (phase 21
 *  brief: "some grass rendering ... readable at 60 m/s"). The tuft geometry's
 *  own taper narrows the UV span toward the tip, compounding the read. RGB is
 *  near-white-green (the tuft's tintByHeight bake + instanceColor keep hue
 *  authority); ALPHA is the silhouette (grass material alphaTest cuts it).
 *  Canvas y runs top-down; blade tips live at the canvas top (flipY maps it to
 *  uv v = 1, the tuft's tip). Seeded: deterministic. */
export function getGrassBladeTexture(): THREE.CanvasTexture {
  if (grassTex) return grassTex;
  const size = 128;
  const rnd = mulberry32(0x39ab);
  const blades: { x: number; w: number; lean: number; er: number }[] = [];
  for (let i = 0; i < 5; i++) {
    blades.push({
      x: 0.10 + (i + 0.5) * 0.16 + (rnd() - 0.5) * 0.07, // slit centre
      w: 0.030 + rnd() * 0.028,                          // half-width
      lean: (rnd() - 0.5) * 0.24,                        // quadratic tip drift
      er: rnd() * 9.7,                                   // tip-erosion phase
    });
  }
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const inv = 1 / size;
  for (let y = 0; y < size; y++) {
    const t = 1 - y * inv; // height fraction: 0 at base (canvas bottom) → 1 tip (top)
    for (let x = 0; x < size; x++) {
      const u = x * inv;
      let a = 0;
      for (let i = 0; i < blades.length; i++) {
        const b = blades[i];
        const cx = b.x + b.lean * t * t;          // lean grows toward the tip
        const hw = b.w * (1 - t * 0.72);          // taper to a needle tip
        const du = Math.abs(u - cx);
        if (du >= hw) continue;
        // Rounded slit cross-section, noise-eroded above 70% height (jagged
        // blade tips — photo grass never ends in a clean line).
        let e = Math.sqrt(1 - (du / hw) * (du / hw));
        if (t > 0.70) {
          e *= 0.45 + 0.55 * _bladeNoise(t * 26 + b.er, u * 9 - b.er);
        }
        if (e > a) a = e;
      }
      const o = (y * size + x) * 4;
      img.data[o] = 232; img.data[o + 1] = 240; img.data[o + 2] = 214; // near-white-green
      img.data[o + 3] = Math.round(THREE.MathUtils.clamp(a * 1.15, 0, 1) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  grassTex = new THREE.CanvasTexture(c);
  grassTex.colorSpace = THREE.NoColorSpace; // RGB multiplier + linear alpha
  grassTex.wrapS = grassTex.wrapT = THREE.RepeatWrapping;
  grassTex.userData.shared = true;
  return grassTex;
}

// ── 6. FAR-band canopy atlas (512², conifer | broadleaf in ONE draw) ──────────
// Phase 21 task 2: the FAR tier (70–100 m+, thousands of instances/chunk) swaps
// the old opaque 4-tri spike for 2-tri billboard cards. One atlas, one material,
// ONE instanced draw for both species: left half = tall jagged conifer crown,
// right half = round broadleaf crown on a short trunk. The shader shifts U by
// the per-instance aHalf attribute (vegetation.ts getFarMaterial); transparent
// gutters at the half boundary (x ∈ [0,8] ∪ [248,264] ∪ [504,512]) keep
// bilinear/mip filtering from bleeding one species into the other. RGB stays
// near-white-green (the raised far bake + instance tint keep hue/luma
// authority); ALPHA is the silhouette (alphaTest cuts it). Canvas y runs
// top-down; tree tops live at the canvas top (flipY → uv v = 1).
let atlasTex: THREE.CanvasTexture | null = null;
export function getFarCanopyAtlas(): THREE.CanvasTexture {
  if (atlasTex) return atlasTex;
  const size = 512;
  const rnd = mulberry32(0x4f2b);
  // Broadleaf crown blob cluster (right half): union of soft blobs with
  // leaf-gap noise — the Heart Lake "clusters of leaves with gaps" read at
  // horizon scale. Centres/radii seeded; kept inside x ∈ [272,496].
  const blobs: { x: number; y: number; r: number }[] = [];
  for (let i = 0; i < 9; i++) {
    blobs.push({
      // Centres + radii kept so the union stays inside x ∈ [264,504]:
      // reach = [332-62, 436+62] = [270, 498]. ✓ gutter-safe.
      x: 332 + rnd() * 104,
      y: 70 + rnd() * 240,
      r: 38 + rnd() * 24,
    });
  }
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const inv = 1 / size;
  // Leaf vs bark RGB (multipliers — vertex/instance colour keeps authority).
  const LEAF = [230, 242, 212], BARK = [168, 150, 126];
  for (let y = 0; y < size; y++) {
    const v = 1 - y * inv; // height fraction 0 (ground) → 1 (top)
    for (let x = 0; x < size; x++) {
      const u = x * inv;
      let a = 0;
      let leaf = true;
      if (u < 0.5) {
        // ── LEFT HALF: conifer — narrow jagged spruce, tier-sawtooth rim ──
        const cx = 0.25;                     // crown axis (canvas x = 128)
        const crownTop = 0.94, crownBot = 0.10;
        if (v >= crownBot && v <= crownTop) {
          // f: 0 at the crown BASE → 1 at the apex. The profile tapers with
          // height (1-f)^0.82 — a spruce is widest at its skirt, never at its
          // tip. Whorl sawtooth: each 1/9 tier SPIKES wide at its node
          // (tier phase 0, the branch whorl) and narrows up-internode — the
          // jagged far-spike character the phase-19b 4-tri geometry carried,
          // now as a cutout silhouette. Raggedness breaks the rim per pixel.
          const f = (v - crownBot) / (crownTop - crownBot);
          const tier = ((v - crownBot) * 9) % 1;
          const saw = 0.72 + 0.50 * (1 - tier);
          const rag = 0.86 + 0.28 * _atlasNoise(v * 34.7, x * 0.11 + 3.1);
          const wHalf = 0.135 * Math.pow(1 - f, 0.82) * saw * rag;
          const du = Math.abs(u - cx);
          if (du < wHalf) {
            a = THREE.MathUtils.clamp((1 - du / wHalf) * 3.2, 0, 1); // ~1px soft edge
            // Interior needle grain: streaks run along the rim, not flat fill.
            a *= 0.82 + 0.18 * fbm(_atlasNoise, u * 90, v * 7.5, 2);
          }
        }
        // Trunk column below the crown (bare stem read at the band base).
        if (v < crownBot + 0.02 && v > 0.0) {
          const tw = 0.014 * (0.7 + 0.3 * v * 8);
          if (Math.abs(u - cx) < tw) { a = 1; leaf = false; }
        }
      } else {
        // ── RIGHT HALF: broadleaf — blob-cluster crown + short trunk ──────
        let ba = 0;
        for (let i = 0; i < blobs.length; i++) {
          const b = blobs[i];
          const bx = b.x * inv, by = 1 - b.y * inv;
          const d = Math.hypot(u - bx, v - by) / (b.r * inv);
          if (d >= 1) continue;
          const gap = 0.5 + 0.5 * _atlasNoise(u * 15 + i * 7.3, v * 15 - i * 3.1);
          const f = (1 - d * d) * gap;
          if (f > ba) ba = f;
        }
        // Between-blob gaps: the crown never fuses into a solid disc.
        ba *= 0.55 + 0.45 * _atlasNoise(u * 6 + 2.9, v * 6 - 5.3);
        if (ba > 0.30) a = THREE.MathUtils.clamp((ba - 0.30) * 3.4, 0, 1);
        // Trunk: short, slightly curved, from the ground into the crown base.
        const tcx = 0.75 + Math.sin(v * 5.0) * 0.012;
        if (v < 0.42 && Math.abs(u - tcx) < 0.020) { a = 1; leaf = false; }
      }
      const o = (y * size + x) * 4;
      const rgb = leaf ? LEAF : BARK;
      img.data[o] = rgb[0]; img.data[o + 1] = rgb[1]; img.data[o + 2] = rgb[2];
      img.data[o + 3] = Math.round(a * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  atlasTex = new THREE.CanvasTexture(c);
  atlasTex.colorSpace = THREE.NoColorSpace; // RGB multiplier + linear alpha
  // ClampToEdge (default) + mipmaps on: the far band minifies hard (512 → ~60
  // px on screen); mips keep the cutout rim stable, the gutters + alphaTest
  // absorb any residual half-boundary bleed at deep mips.
  atlasTex.userData.shared = true;
  return atlasTex;
}
