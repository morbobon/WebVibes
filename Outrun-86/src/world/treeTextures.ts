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
// This module owns three things:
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
