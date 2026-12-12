// PHASE 20 TREES BATCH — procedural tree geometry for vegetation.ts.
//
// OPERATOR DIRECTIVE (phase 20): "trees and buildings are way too similar.
// They should vary in size textures etc. And they don't look real. Look up
// fotos and use as a target." The phase-20 BEFORE evidence (evidence/
// phase20/before/{highland,mountains,nordic}.jpeg) shows exactly that: every
// broadleaf the same green blob on a stick trunk, every conifer the same
// stacked cone, one hue, solid silhouettes. This pass replaces the single
// per-species geometry with SHAPE VARIANTS per species, all inside the
// existing per-species tri budgets so the worst-chunk line never moves.
//
// PHOTO TARGETS (7 Wikimedia Commons reference photos measured in-page):
//  • conifer stand (Krkonoše Mts spruce): foliage HSL(71°,33%,34%)
//    RGB(105,115,58); lum p10/p50/p90 = 30/109/191 (deep shadow → sun tips in
//    one frame); trees differ in height >2× within one frame; crowns
//    irregular — broken tops, bare dead spires, missing branches.
//  • spruce interior (Holma): pale grey-brown straight trunks, diameter
//    variation, visible branch spacing.
//  • broadleaf canopy (Heart Lake Ontario): HSL(76°,52%,27%) RGB(84,103,33),
//    lum p10/50/90 = 22/81/188 — canopy reads as CLUSTERS OF LEAVES WITH
//    GAPS, not a solid mass.
//  • broadleaf canopy 2 (Centennial Park): HSL(82°,33%,29%), lum 16/75/191.
//  • autumn canopy shot: per-tree hue spread within one frame (green vs
//    yellow vs orange coexist) → wide per-instance hue spread + a warm
//    minority (vegetation.ts), NOT baked here.
//
// VARIANT FAMILIES (chosen per instance by vegetation.ts's hash stream):
//  conifer LOD0 (≤216 tris each, ~10 m): (a) tall narrow spruce — height:width
//    ≈ 6.0–6.5 (photo spruce stand), (b) broader fir with drooping/wavy tier
//    rims ≈ 4.7, (c) broken-top spire (ragged apex, missing top tier) ≈ 5.4,
//    plus a rare bare dead-spike silhouette (≤60 tris) like the dead spruce in
//    the reference photo. Conifer height:width target range 4.5–7.5.
//  conifer LOD1 (≤46 tris): the same three silhouette families simplified
//    (narrow skirts / wide drooping skirts / two skirts + broken spire).
//  broadleaf LOD0 (≤328 tris each, ~9.3–9.8 m): (a) round multi-lobe canopy
//    ≈ 1.1–1.25, (b) oval/vertical birch-poplar with 2 bare branch cards
//    below the canopy ≈ 1.5, (c) wide irregular oak (3 offset lobes) ≈ 1.0.
//    Broadleaf height:width target range 0.9–1.6. Nominal ratios above are
//    baked-geometry measurements: (2 × (max lobe offset + lobe radius) × 1.2
//    displacement) vs baked height — instance anisotropy jitter (±10–12%
//    per axis in vegetation.ts) spreads each family ±~14% around nominal.
//  broadleaf LOD1 (≤50 tris): round / stacked-oval / offset-wide blobs.
//
// BUDGETS (unchanged from phase 19b, so the worst chunk cannot move):
//  conifer LOD0 216 = trunk 56 (7-sided 4-seg open) + 5×10-sided closed cones
//  (20 each) + 15 tetra tufts (4 each); LOD1 46; dead spike 50 (≤60).
//  broadleaf LOD0 328 = trunk 24 + 2 branch stubs 16 + 3 detail-1 icosahedron
//  lobes (80 each) + leaf cards; LOD1 50. FAR tier geometry is UNTOUCHED.
//
// CANOPY VERTEX AO (treeTextures): bottom of canopy ×0.55, top ×1.12 baked
// into the vertex-colour band — photos show canopy undersides near-black
// (lum p10 ≈ 22/255 of mid) and blown sun tips (p90 ≈ 188–191/255).
//
// BARK PALETTES (per variant, sRGB hexes inside the photo range hue 15–40°,
// sat 8–22%, light 18–38% — Holma spruce-interior trunks sit at the pale
// grey-brown end): conifer 0x453c30 / 0x55483a / 0x665847 / dead 0x6e6152;
// broadleaf 0x4a4034 / 0x6a5c48 / 0x574c3e. Per-instance bark spread is the
// variant palette × the per-instance multiplier around white in vegetation.ts
// (house constraint: ONE instanceColor per instance multiplies trunk AND
// canopy; the palette spread across neighbouring variants is what reads as
// bark variation in a stand).
//
// FOLIAGE VERTEX CANVAS: hue ≈ 88–92° yellow-green (NOT 120° pure green) so
// the per-instance hue multiplier (65–85° conifer, 70–95° broadleaf, 25–50°
// warm minority) rotates effective albedo INTO the photo ranges multiplicatively.
//
// Noise: valueNoise2D/fbm from render/textures.ts (tileable, seeded) — rim
// noise is sampled on the cone ANGLE (u = angle/2π ∈ [0,1)), which wraps
// tileably, so skirt seams stay watertight; every displacement is a pure
// function of position, so coincident seam vertices stay matched.
// All geometry rooted at y = 0 with zero displacement at the base → the wind
// sway contract (displacement ∝ height above base) stays planted.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { fbm, valueNoise2D } from '../render/textures';
import type { Noise2D } from '../render/textures';
import { AO_CANOPY_BOTTOM, AO_CANOPY_TOP } from './treeTextures';

// ── shared noise instances (build-time only, never per-frame) ────────────────
const rimNoise: Noise2D = valueNoise2D(0x74e3, 64);   // skirt rims + tufts
const lobeNoise: Noise2D = valueNoise2D(0x2b9c, 64);  // canopy lobe displacement
const leafNoise: Noise2D = valueNoise2D(0x3f8a, 64);  // leaf-card scatter
const bendNoise: Noise2D = valueNoise2D(0x58d1, 32);  // trunk bend / tier offsets

const _cA = new THREE.Color();
const _cB = new THREE.Color();

// ── variant bookkeeping ───────────────────────────────────────────────────────
export type TreeSpecies = 'conifer' | 'broadleaf';
/** Per species, per LOD band: number of variant meshes the build loop offers.
 *  Conifer LOD0 = 3 families + the rare dead spike (index 3); conifer LOD1 =
 *  3 (the dead spike is a near-band silhouette read only); broadleaf = 3. */
export const TREE_VARIANT_COUNTS: Record<TreeSpecies, [number, number]> = {
  conifer: [4, 3],
  broadleaf: [3, 3],
};

// ── vertex-colour bake (bark band + foliage band + canopy AO + mottle) ───────
/** Bake bark→foliage vertex-colour bands: bark gradient below `splitY`,
 *  foliage gradient above with the photo-AO ramp (AO_CANOPY_BOTTOM at the
 *  canopy base → AO_CANOPY_TOP at the tips) and ±`mottleAmp` fbm mottle on the
 *  foliage band (leaf cards ride the same bake → per-card tonal variation for
 *  free). Hexes go through Color.set (sRGB → linear), house convention. */
function bakeBarkCanopy(
  geo: THREE.BufferGeometry, splitY: number, topY: number,
  barkHex: number, folBase: number, folTip: number, mottleAmp: number,
  applyAO = true,
): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const n = pos.count;
  const arr = new Float32Array(n * 3);
  _cA.set(barkHex);
  const br = _cA.r, bg = _cA.g, bb = _cA.b;
  const barkTipR = br * 1.35, barkTipG = bg * 1.35, barkTipB = bb * 1.35;
  _cA.set(folBase); _cB.set(folTip);
  const fr = _cA.r, fg = _cA.g, fb = _cA.b;
  const tr2 = _cB.r, tg2 = _cB.g, tb2 = _cB.b;
  const folSpan = Math.max(topY - splitY, 1e-4);
  for (let i = 0; i < n; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    let r: number, g: number, b: number;
    if (y < splitY) {
      const f = THREE.MathUtils.clamp(y / splitY, 0, 1);
      r = THREE.MathUtils.lerp(br, barkTipR, f);
      g = THREE.MathUtils.lerp(bg, barkTipG, f);
      b = THREE.MathUtils.lerp(bb, barkTipB, f);
    } else {
      const f = THREE.MathUtils.clamp((y - splitY) / folSpan, 0, 1);
      r = THREE.MathUtils.lerp(fr, tr2, f);
      g = THREE.MathUtils.lerp(fg, tg2, f);
      b = THREE.MathUtils.lerp(fb, tb2, f);
      const m = 1 + mottleAmp * (fbm(rimNoise, (x + z) * 0.21 + 4.1, y * 0.33 - 2.6, 2) - 0.5) * 2;
      // Photo AO: canopy undersides near-black (×0.55), sun tips blown (×1.12).
      // Skipped for the FAR tier (applyAO = false): its baked tint is the
      // committed ≤0.114-linear bloom-safe ceiling, phase-19b byte-identical.
      const ao = applyAO
        ? THREE.MathUtils.lerp(AO_CANOPY_BOTTOM, AO_CANOPY_TOP, f)
        : 1;
      r *= m * ao; g *= m * ao; b *= m * ao;
    }
    arr[i * 3] = r; arr[i * 3 + 1] = g; arr[i * 3 + 2] = b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
}

/** Displace a cone skirt's rim + apex: broad fbm lobes, high-frequency
 *  per-vertex spikes (jagged foliage edge), zig-zag hemline, apex lean, and
 *  an optional droop/waviness on the tier rim (fir variant b: drooping
 *  branch rims droop DOWN and flare OUT at the hem). `h` is the cone height
 *  (local, base at y = 0). */
function displaceSkirt(
  cone: THREE.BufferGeometry, h: number, seedX: number, seedY: number,
  radialAmp: number, spikeAmp: number, rimYJit: number, zigJit: number,
  apexJit: number, droop = 0,
): void {
  const p = cone.getAttribute('position') as THREE.BufferAttribute;
  for (let v = 0; v < p.count; v++) {
    let x = p.getX(v), y = p.getY(v), z = p.getZ(v);
    const r = Math.hypot(x, z);
    if (r > 1e-4) {
      const u = Math.atan2(z, x) / (Math.PI * 2) + 0.5; // ∈ [0,1), tileable wrap
      const nr = fbm(rimNoise, u * 3 + seedX, y * 0.55 + seedY, 2);
      const spike = rimNoise(u * 13 + seedX * 1.31, y * 2.2 + seedY * 0.7);
      let k = 1 + radialAmp * (nr - 0.5) * 2 + spikeAmp * (spike - 0.5) * 2;
      if (droop > 0) k *= 1 + droop * 0.30; // drooping rims flare outward
      x *= k; z *= k;
      const zig = rimNoise(u * 9.7 - seedY * 1.13, y * 3.1 + seedX * 0.61);
      y += (fbm(rimNoise, u * 2.3 - seedY, y * 0.8 + seedX, 2) - 0.5) * rimYJit
         + (zig - 0.5) * zigJit;
      if (droop > 0) {
        // Hem droop: wavy downward pull on the rim ring (fir's soft tier rims).
        y -= droop * (0.55 + 0.9 * fbm(rimNoise, u * 4.7 + seedX * 1.7, seedY + 2.2, 2));
      }
    } else if (y > h * 0.5) {
      // apex vertex: lean the tip slightly (all apex copies share position)
      x += (fbm(rimNoise, seedX + 11.3, seedY - 7.1, 2) - 0.5) * 2 * apexJit;
      z += (fbm(rimNoise, seedY + 13.7, seedX + 5.9, 2) - 0.5) * 2 * apexJit;
    }
    p.setXYZ(v, x, y, z);
  }
}

/** Quadratic bend of a trunk (base fixed at y = 0, tip leans) — natural,
 *  not pencil-straight. `h` is the trunk height (base-relative). */
function bendTrunk(cyl: THREE.BufferGeometry, h: number, bendX: number, bendZ: number): void {
  const p = cyl.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    const f = THREE.MathUtils.clamp(y / h, 0, 1);
    const q = f * f; // 0 at base → 1 at tip
    p.setX(i, p.getX(i) + bendX * q);
    p.setZ(i, p.getZ(i) + bendZ * q);
  }
}

/** De-index for mergeGeometries (consistent indexing), KEEPING the analytic
 *  normals: displacement is small, and re-normalling the displaced indexed
 *  primitive would crease the UV seam. */
function prepSmooth(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  return geo.toNonIndexed();
}

/** De-index an already-faceted (flat) geometry for merging (no-op if
 *  non-indexed — Icosahedron/Tetra/Plane ship indexless or get de-indexed). */
function prepFlat(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  return geo.index ? geo.toNonIndexed() : geo;
}

interface V3 { x: number; y: number; z: number }
/** One leaf card: a small plane, optionally size-scaled, oriented so
 *  its normal points along `dir` (roll randomised), placed at `pos`. */
function leafCard(
  w: number, hgt: number, pos: V3, dir: V3, roll: number, scale: number,
): THREE.BufferGeometry {
  const q = new THREE.PlaneGeometry(w * scale, hgt * scale);
  q.rotateZ(roll);
  q.rotateX(-Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1)));
  q.rotateY(Math.atan2(dir.x, dir.z));
  q.translate(pos.x, pos.y, pos.z);
  return prepFlat(q);
}

/** One bare branch card (birch-poplar variant b): a thin vertical quad below
 *  the canopy — the "visible bare branch" read of the Holma spruce-interior
 *  photo, at 2 tris. Bark-baked by y (below splitY). */
function branchCard(x: number, y: number, z: number, tilt: number): THREE.BufferGeometry {
  const q = new THREE.PlaneGeometry(0.55, 1.7);
  q.rotateZ(tilt);
  q.rotateY(0.5);
  q.translate(x, y, z);
  return prepFlat(q);
}

// ── conifer builders ─────────────────────────────────────────────────────────
interface ConiferTier { by: number; th: number; r: number; yaw: number }

/** Shared conifer LOD0 skeleton: trunk + tiers + per-tier rim tufts.
 *  Tri budget: trunk 56 + tiers×20 + tufts×4 ≤ 216. */
function buildConiferLod0(
  tiers: ConiferTier[], tuftsPerTier: number, tuftR: number, droop: number,
  spire: boolean, barkHex: number, splitY: number, topY: number,
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // Trunk: 7-sided, 4 height segments, open-ended (56 tris). Base at y = 0,
  // top hidden inside the tier stack; THICK + slightly curved (Holma: diameter
  // variation, not pencil-straight).
  const trunk = new THREE.CylinderGeometry(0.21, 0.55, 4.2, 7, 4, true);
  trunk.translate(0, 2.1, 0);
  bendTrunk(trunk, 4.2, 0.26, -0.16);
  parts.push(prepSmooth(trunk));

  for (let i = 0; i < tiers.length; i++) {
    const { by, th, r, yaw } = tiers[i];
    const cone = new THREE.ConeGeometry(r, th, 10, 1, false);
    cone.translate(0, th / 2, 0); // base at y = 0
    displaceSkirt(cone, th, i * 7.31, i * 3.97 + 1.7, 0.12, 0.07, 0.20, 0.14, 0.10, droop);
    cone.rotateY(yaw + i * 0.37);
    // per-tier centre offset + lean (branch asymmetry, baked)
    const ox = (fbm(bendNoise, i * 5.7 + 2.3, 8.1, 2) - 0.5) * 0.2;
    const oz = (fbm(bendNoise, i * 5.7 - 4.9, 12.7, 2) - 0.5) * 0.2;
    cone.translate(ox, by, oz);
    parts.push(prepSmooth(cone));

    // Leaf-cluster tufts per tier (4 tris each): displaced tetrahedra sitting
    // ON the skirt surface. Placement replicates the skirt's own rim
    // displacement at the tuft's angle so tufts stay half-embedded on every
    // jagged rim variant.
    const rotY = yaw + i * 0.37;
    const seedX = i * 7.31, seedY = i * 3.97 + 1.7;
    for (let k = 0; k < tuftsPerTier; k++) {
      const tet = new THREE.TetrahedronGeometry(tuftR);
      const tp = tet.getAttribute('position') as THREE.BufferAttribute;
      for (let v = 0; v < tp.count; v++) {
        const x = tp.getX(v), y = tp.getY(v), z = tp.getZ(v);
        const len = Math.hypot(x, y, z) || 1;
        const d = (rimNoise(x * 2.1 + i * 3.3 + k * 7.7, z * 2.3 - y * 1.9 + k * 5.1) - 0.5) * len * 0.5;
        const kk = (len + d) / len;
        tp.setXYZ(v, x * kk, y * kk, z * kk);
      }
      tet.computeVertexNormals(); // non-indexed → flat facets
      const a = rotY + (fbm(rimNoise, i * 3.3 + k * 7.7, k * 5.13, 2) - 0.5) * 2.2;
      const f = 0.20 + fbm(rimNoise, i * 6.61, k * 8.83, 2) * 0.24; // height fraction
      const u = (a - rotY) / (Math.PI * 2) + 0.5;
      const yLocal = th * f;
      const nr = fbm(rimNoise, u * 3 + seedX, seedY, 2); // rim vertices sit at y = 0
      const spike = rimNoise(u * 13 + seedX * 1.31, seedY * 0.7);
      const kSurf = 1 + 0.12 * (nr - 0.5) * 2 + 0.07 * (spike - 0.5) * 2;
      const rr = r * (1 - f) * kSurf * 0.85; // half-embedded in the skirt
      const yy = by + yLocal;
      tet.rotateX((fbm(rimNoise, k * 4.7, i * 2.9, 2) - 0.5) * 1.6);
      tet.rotateZ((fbm(rimNoise, i * 5.3, k * 6.1, 2) - 0.5) * 1.6);
      tet.rotateY(a);
      tet.translate(ox + Math.cos(a) * rr, yy, oz + Math.sin(a) * rr);
      parts.push(prepFlat(tet));
    }
  }

  if (spire) {
    // Broken-top spire (variant c): a ragged cluster of tetrahedra where the
    // missing top tier should be — the "broken tops / bare dead spires" read
    // of the Krkonoše photo. 3 tetra = 12 tris.
    for (let k = 0; k < 3; k++) {
      const tet = new THREE.TetrahedronGeometry(0.24);
      const tp = tet.getAttribute('position') as THREE.BufferAttribute;
      for (let v = 0; v < tp.count; v++) {
        const x = tp.getX(v), y = tp.getY(v), z = tp.getZ(v);
        const len = Math.hypot(x, y, z) || 1;
        const d = (rimNoise(x * 2.6 + k * 9.1, z * 2.8 - y * 2.2 + k * 4.3) - 0.5) * len * 0.6;
        const kk = (len + d) / len;
        tp.setXYZ(v, x * kk, y * kk * 1.5, z * kk); // stretch: dead-spike shard
      }
      tet.computeVertexNormals();
      const a = k * 2.1 + 0.7;
      tet.rotateY(a);
      tet.translate(Math.cos(a) * 0.14, 8.7 + k * 0.42, Math.sin(a) * 0.14);
      parts.push(prepFlat(tet));
    }
  }

  const geo = mergeGeometries(parts)!;
  bakeBarkCanopy(geo, splitY, topY, barkHex, 0x324620, 0x4f742f, 0.18);
  return geo;
}

/** Rare bare dead-spike silhouette (conifer LOD0 variant 3): trunk + 2 bare
 *  branch stubs + tip shard, NO foliage — 50 tris (≤ the 60 budget), like the
 *  dead spruce standing in the reference photo's stand. ~8.6 m. */
function buildDeadSpike(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const trunk = new THREE.CylinderGeometry(0.09, 0.24, 8.5, 5, 3, true); // 30 tris
  trunk.translate(0, 4.25, 0);
  bendTrunk(trunk, 8.5, 0.34, -0.2);
  parts.push(prepSmooth(trunk));
  for (let b = 0; b < 2; b++) {
    const br = new THREE.CylinderGeometry(0.035, 0.07, 1.5, 4, 1, true); // 8 tris
    const sign = b === 0 ? 1 : -1;
    br.rotateZ(-sign * 0.9);
    br.translate(sign * 0.55, 5.6 + b * 1.1, sign * 0.12);
    parts.push(prepSmooth(br));
  }
  const tip = new THREE.TetrahedronGeometry(0.16); // 4 tris
  const tp = tip.getAttribute('position') as THREE.BufferAttribute;
  for (let v = 0; v < tp.count; v++) {
    const y = tp.getY(v);
    tp.setY(v, y * 2.2);
  }
  tip.computeVertexNormals();
  tip.translate(0.1, 8.6, 0.05);
  parts.push(prepFlat(tip));
  const geo = mergeGeometries(parts)!;
  // All-bark bake (split above the tip): pale grey-brown deadwood.
  bakeBarkCanopy(geo, 99, 99, 0x6e6152, 0x6e6152, 0x6e6152, 0.1);
  return geo;
}

/** Conifer LOD1 (mid tier, ≤46 tris): the same three silhouette families
 *  simplified — narrow skirts / wide drooping skirts / two skirts + spire. */
function buildConiferLod1(variant: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const trunk = new THREE.CylinderGeometry(0.24, 0.44, 3.0, 5, 1, true); // 10 tris
  trunk.translate(0, 1.5, 0);
  bendTrunk(trunk, 3.0, 0.19, -0.12);
  parts.push(prepSmooth(trunk));
  const sets: ConiferTier[][] = [
    // (a) tall narrow
    [
      { by: 1.40, th: 3.70, r: 0.52, yaw: 0.6 },
      { by: 3.55, th: 3.35, r: 0.42, yaw: 2.5 },
      { by: 5.80, th: 2.95, r: 0.32, yaw: 4.4 },
    ],
    // (b) broader fir, drooping rims
    [
      { by: 1.40, th: 3.70, r: 0.70, yaw: 0.6 },
      { by: 3.55, th: 3.35, r: 0.56, yaw: 2.5 },
      { by: 5.80, th: 2.95, r: 0.42, yaw: 4.4 },
    ],
    // (c) broken top: two skirts + spire shards
    [
      { by: 1.40, th: 3.70, r: 0.56, yaw: 0.6 },
      { by: 3.55, th: 3.35, r: 0.44, yaw: 2.5 },
    ],
  ];
  const tiers = sets[Math.min(variant, 2)];
  const droop = variant === 1 ? 0.22 : 0;
  for (let i = 0; i < tiers.length; i++) {
    const { by, th, r, yaw } = tiers[i];
    const cone = new THREE.ConeGeometry(r, th, 6, 1, false);
    cone.translate(0, th / 2, 0);
    displaceSkirt(cone, th, i * 3.13 + 21.7, i * 5.71 - 8.3, 0.15, 0.06, 0.12, 0.08, 0.06, droop);
    cone.rotateY(yaw + i * 0.37);
    cone.translate(0, by, 0);
    parts.push(prepSmooth(cone));
  }
  if (variant === 2) {
    for (let k = 0; k < 2; k++) { // 8 tris → 42 total
      const tet = new THREE.TetrahedronGeometry(0.2);
      const tp = tet.getAttribute('position') as THREE.BufferAttribute;
      for (let v = 0; v < tp.count; v++) tp.setY(v, tp.getY(v) * 1.6);
      tet.computeVertexNormals();
      tet.rotateY(k * 2.4);
      tet.translate(k === 0 ? 0.08 : -0.06, 7.0 + k * 0.4, 0.05);
      parts.push(prepFlat(tet));
    }
  }
  const geo = mergeGeometries(parts)!;
  bakeBarkCanopy(geo, 1.35, 8.9, CONIFER_BARK[Math.min(variant, 2)], 0x324620, 0x4f742f, 0.16);
  return geo;
}

// ── broadleaf builders ───────────────────────────────────────────────────────
interface Lobe { r: number; lx: number; ly: number; lz: number; squash: number }

const BROADLEAF_BARK = [0x4a4034, 0x6a5c48, 0x574c3e];
const CONIFER_BARK = [0x453c30, 0x55483a, 0x665847];

/** Strong fbm displacement + per-vertex jitter on one canopy lobe (flat
 *  facets = leaf-cluster read). */
function displaceLobe(g: THREE.BufferGeometry, r: number, i: number, squash: number): void {
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  for (let v = 0; v < p.count; v++) {
    const x = p.getX(v), y = p.getY(v), z = p.getZ(v);
    const len = Math.hypot(x, y, z) || 1;
    const d = (fbm(lobeNoise, (x + z) * 0.5 + i * 9.13 + 3.7, (y - x) * 0.42 - i * 4.31, 3) - 0.5) * r * 0.40
            + (rimNoise((x + z) * 1.9 + i * 5.5, (y - x) * 1.7 - i * 2.9) - 0.5) * r * 0.12;
    const k = (len + d) / len;
    p.setXYZ(v, x * k, y * k * squash, z * k);
  }
}

/** Scatter `count` leaf cards over the lobe surfaces, half-embedded ON them
 *  (placement replicates each lobe's own radial displacement along the card
 *  direction). Returns the card geometries. */
function scatterLeafCards(lobes: Lobe[], count: number, w: number, hgt: number): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [];
  const pos = new THREE.Vector3();
  const dir = new THREE.Vector3();
  for (let q = 0; q < count; q++) {
    let li = 0, acc = 0;
    for (let i = 0; i < lobes.length; i++) { acc += lobes[i].r; if (q / count < acc / lobes.reduce((s, l) => s + l.r, 0)) { li = i; break; } }
    const { r, lx, ly, lz, squash } = lobes[li];
    const theta = fbm(leafNoise, q * 7.31 + 1.7, 3.3, 2) * Math.PI * 2;
    const cosPhi = fbm(leafNoise, q * 5.17 - 2.9, 8.8, 2) * 2 - 1;
    const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
    dir.set(sinPhi * Math.cos(theta), cosPhi, sinPhi * Math.sin(theta));
    const px = dir.x * r, py = dir.y * r, pz = dir.z * r;
    const dLobe = (fbm(lobeNoise, (px + pz) * 0.5 + li * 9.13 + 3.7,
                       (py - px) * 0.42 - li * 4.31, 3) - 0.5) * r * 0.40
              + (rimNoise((px + pz) * 1.9 + li * 5.5,
                          (py - px) * 1.7 - li * 2.9) - 0.5) * r * 0.12;
    const ext = (r + dLobe) * (0.90 + fbm(leafNoise, q * 3.71, q * 9.23, 2) * 0.10);
    pos.set(lx + dir.x * ext, ly + dir.y * ext * squash, lz + dir.z * ext);
    const roll = (fbm(leafNoise, q * 8.41 + 5.5, q * 2.17 - 7.3, 2) - 0.5) * Math.PI * 2;
    const sc = 0.75 + fbm(leafNoise, q * 6.13 - 1.1, q * 4.79 + 2.9, 2) * 0.55;
    out.push(leafCard(w, hgt, pos, dir, roll, sc));
  }
  return out;
}

/** Join two merged halves into ONE geometry with two material groups: group 0
 *  = solid half (trunk/lobes/branch cards), group 1 = alpha-tested leaf
 *  cards. The broadleaf LOD0 material array is [solid, cards]; every other
 *  tree geometry ships a single group / single material. */
function mergeTwoGroups(a: THREE.BufferGeometry, b: THREE.BufferGeometry): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'color', 'uv'] as const) {
    const aa = a.getAttribute(name) as THREE.BufferAttribute | undefined;
    const bb = b.getAttribute(name) as THREE.BufferAttribute | undefined;
    if (!aa || !bb) continue;
    const arr = new Float32Array(aa.array.length + bb.array.length);
    arr.set(aa.array as Float32Array, 0);
    arr.set(bb.array as Float32Array, aa.array.length);
    geo.setAttribute(name, new THREE.BufferAttribute(arr, aa.itemSize));
  }
  const an = a.getAttribute('position').count;
  geo.addGroup(0, an, 0);
  geo.addGroup(an, b.getAttribute('position').count, 1);
  return geo;
}

function buildBroadleafLod0(variant: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];   // solid group (0)
  const cardParts: THREE.BufferGeometry[] = []; // leaf-card group (1)
  // Main trunk (24 tris), bent + THICK, base at y = 0.
  const trunk = new THREE.CylinderGeometry(0.22, 0.40, 3.1, 6, 2, true);
  trunk.translate(0, 1.55, 0);
  bendTrunk(trunk, 3.1, 0.15, -0.10);
  parts.push(prepSmooth(trunk));
  // Two angled branch stubs (8 tris each): base ends inside the trunk, tips at
  // the main lobe's lower surface.
  for (let b = 0; b < 2; b++) {
    const branch = new THREE.CylinderGeometry(0.055, 0.11, 2.0, 4, 1, true);
    const sign = b === 0 ? 1 : -1;
    branch.rotateZ(-sign * 0.25);
    branch.translate(sign * 0.36, 3.90, sign * 0.07);
    parts.push(prepSmooth(branch));
  }

  let lobes: Lobe[];
  let splitY: number, topY: number, cards: number;
  if (variant === 1) {
    // (b) oval / vertical birch-poplar: stacked lobes + 2 bare branch cards
    // below the canopy (Holma interior photo: visible bare branches).
    lobes = [
      { r: 2.00, lx: 0, ly: 5.90, lz: 0, squash: 0.90 },
      { r: 1.70, lx: 0.90, ly: 7.60, lz: 0.35, squash: 0.92 },
      { r: 1.00, lx: 0.35, ly: 8.80, lz: 0.10, squash: 0.95 },
    ];
    splitY = 5.4; topY = 9.9; cards = 20;
  } else if (variant === 2) {
    // (c) wide irregular oak: three offset lobes, asymmetric spread.
    lobes = [
      { r: 2.30, lx: 0, ly: 6.60, lz: 0, squash: 0.88 },
      { r: 1.70, lx: 2.20, ly: 7.20, lz: -0.50, squash: 0.92 },
      { r: 1.60, lx: -1.90, ly: 7.00, lz: 0.60, squash: 0.92 },
    ];
    splitY = 5.8; topY = 9.4; cards = 24;
  } else {
    // (a) round multi-lobe canopy (phase-19 character, widened to the photo
    // height:width ≤1.6 band).
    lobes = [
      { r: 2.40, lx: 0, ly: 6.50, lz: 0, squash: 0.88 },
      { r: 1.60, lx: 1.50, ly: 7.40, lz: -0.65, squash: 0.92 },
      { r: 1.55, lx: -1.40, ly: 7.50, lz: 0.70, squash: 0.92 },
    ];
    splitY = 5.6; topY = 9.4; cards = 24;
  }

  for (let i = 0; i < lobes.length; i++) {
    const { r, lx, ly, lz, squash } = lobes[i];
    const g = new THREE.IcosahedronGeometry(r, 1);
    displaceLobe(g, r, i, squash);
    g.computeVertexNormals(); // non-indexed → flat leaf-cluster facets
    g.translate(lx, ly, lz);
    parts.push(prepFlat(g));
  }

  // Leaf cards → group 1 (alpha-tested clumps); bare branch cards stay in the
  // solid group (opaque bark quads, no alpha map).
  cardParts.push(...scatterLeafCards(lobes, cards, 0.30, 0.44));
  if (variant === 1) {
    // 2 bare branch cards below the canopy (4 tris): bark-baked by y; tops
    // just reach the lobe underside so the branches read attached, not floating.
    parts.push(branchCard(0.62, 3.45, 0.10, 0.16));
    parts.push(branchCard(-0.58, 3.05, -0.12, -0.22));
  }

  const geo = mergeTwoGroups(
    mergeGeometries(parts)!, mergeGeometries(cardParts)!,
  );
  bakeBarkCanopy(geo, splitY, topY, BROADLEAF_BARK[Math.min(variant, 2)], 0x2f441d, 0x4a6f2a, 0.2);
  return geo;
}

/** Broadleaf LOD1 (mid tier, ≤50 tris): round / stacked-oval / offset-wide. */
function buildBroadleafLod1(variant: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const trunk = new THREE.CylinderGeometry(0.23, 0.36, 2.6, 5, 1, true); // 10 tris
  trunk.translate(0, 1.3, 0);
  bendTrunk(trunk, 2.6, 0.13, 0.08);
  parts.push(prepSmooth(trunk));
  const sets: Lobe[][] = [
    // (a) round
    [
      { r: 1.85, lx: 0, ly: 6.05, lz: 0, squash: 0.93 },
      { r: 1.10, lx: 1.00, ly: 6.80, lz: 0.52, squash: 0.93 },
    ],
    // (b) stacked oval
    [
      { r: 1.60, lx: 0.30, ly: 5.90, lz: 0.15, squash: 0.93 },
      { r: 1.00, lx: 0.55, ly: 7.50, lz: 0.30, squash: 0.93 },
    ],
    // (c) offset wide
    [
      { r: 1.70, lx: 0.70, ly: 6.10, lz: -0.20, squash: 0.93 },
      { r: 1.05, lx: -1.10, ly: 6.60, lz: 0.45, squash: 0.93 },
    ],
  ];
  for (let i = 0; i < sets[variant].length; i++) {
    const { r, lx, ly, lz, squash } = sets[variant][i];
    const g = new THREE.IcosahedronGeometry(r, 0);
    const p = g.getAttribute('position') as THREE.BufferAttribute;
    for (let v = 0; v < p.count; v++) {
      const x = p.getX(v), y = p.getY(v), z = p.getZ(v);
      const len = Math.hypot(x, y, z) || 1;
      const d = (fbm(lobeNoise, (x + z) * 0.55 + i * 6.7 + 15.3, (y - x) * 0.5 - 5.1, 2) - 0.5) * r * 0.36
              + (rimNoise((x + z) * 2.1 + i * 3.3, (y - x) * 1.8 + 4.7) - 0.5) * r * 0.1;
      const k = (len + d) / len;
      p.setXYZ(v, x * k, y * k * squash, z * k);
    }
    g.computeVertexNormals();
    g.translate(lx, ly, lz);
    parts.push(prepFlat(g));
  }
  const geo = mergeGeometries(parts)!;
  bakeBarkCanopy(geo, 2.35, 8.2, BROADLEAF_BARK[Math.min(variant, 2)], 0x2f441d, 0x4a6f2a, 0.18);
  return geo;
}

// ── variant cache (module-level, userData.shared; ChunkRing-safe) ─────────────
const geoCache = new Map<string, THREE.BufferGeometry>();

/** One tree geometry: species × LOD band × silhouette variant. LOD0 conifer
 *  variant 3 = the rare bare dead spike. Tri budgets per variant documented
 *  in the header; every geometry is rooted at y = 0. */
export function getTreeGeometry(
  species: TreeSpecies, lod: 0 | 1, variant: number,
): THREE.BufferGeometry {
  const key = `${species}${lod}${variant}`;
  const hit = geoCache.get(key);
  if (hit) return hit;
  let geo: THREE.BufferGeometry;
  if (species === 'conifer') {
    if (lod === 1) geo = buildConiferLod1(variant);
    else if (variant === 3) geo = buildDeadSpike();
    else if (variant === 1) {
      // (b) broader fir, drooping/wavy tier rims, h:w ≈ 4.7
      geo = buildConiferLod0(
        [
          { by: 1.50, th: 3.50, r: 0.72, yaw: 0.0 },
          { by: 3.10, th: 3.20, r: 0.61, yaw: 2.4 },
          { by: 4.70, th: 2.80, r: 0.50, yaw: 4.8 },
          { by: 6.30, th: 2.40, r: 0.39, yaw: 1.2 },
          { by: 7.90, th: 2.20, r: 0.28, yaw: 3.6 },
        ], 3, 0.26, 0.22, false, CONIFER_BARK[1], 1.5, 10.1);
    } else if (variant === 2) {
      // (c) broken-top spire, h:w ≈ 5.4 — missing top tier + ragged apex
      geo = buildConiferLod0(
        [
          { by: 1.60, th: 3.60, r: 0.56, yaw: 0.0 },
          { by: 3.30, th: 3.20, r: 0.47, yaw: 2.4 },
          { by: 5.00, th: 2.80, r: 0.38, yaw: 4.8 },
          { by: 6.60, th: 2.30, r: 0.30, yaw: 1.2 },
        ], 3, 0.26, 0, true, CONIFER_BARK[2], 1.6, 9.8);
    } else {
      // (a) tall narrow spruce, h:w ≈ 6.0–6.5 (Krkonoše photo character)
      geo = buildConiferLod0(
        [
          { by: 1.60, th: 3.60, r: 0.50, yaw: 0.0 },
          { by: 3.20, th: 3.30, r: 0.43, yaw: 2.4 },
          { by: 4.80, th: 2.90, r: 0.36, yaw: 4.8 },
          { by: 6.40, th: 2.40, r: 0.29, yaw: 1.2 },
          { by: 8.00, th: 2.00, r: 0.22, yaw: 3.6 },
        ], 3, 0.26, 0, false, CONIFER_BARK[0], 1.5, 10.2);
    }
  } else {
    geo = lod === 1 ? buildBroadleafLod1(variant) : buildBroadleafLod0(variant);
  }
  geo.userData.shared = true;
  geoCache.set(key, geo);
  return geo;
}

/** The rare bare dead-spike conifer variant (≤60 tris; replaces a conifer's
 *  slot — see TREE_VARIANT_COUNTS.conifer = [4, 3]). */
export function getDeadSpikeGeometry(): THREE.BufferGeometry {
  return getTreeGeometry('conifer', 0, 3);
}

// ── FAR silhouette tier: ONE shared 4-tri jagged spike for both species ──────
// UNTOUCHED by phase 20 (the ×60 far density + 4-tri geometry are committed;
// the worst chunk sits at 884,634 tris with this tier exactly as below).
// (follow-up #2: the 12-tri cone could not carry ×60 inside the 900k/chunk
// line — at 4 tris the far band fits with ~24k headroom on the worst chunk.
// ONE extra instanced draw per chunk covers the whole far band: species read
// via instance tint + shape jitter, not geometry. Opaque, no leaf cards, no
// decals, no wind sway (sub-pixel at 70–100 m; the spec marks it optional).
// Same jagged-rim character as the LOD0 skirts, stronger amplitudes, on a
// 3-sided frame: radial rim ±16%+, zig-zag hem (3 rim verts), apex lean,
// darker/cooler baked tint (fog starts at 180 m — the far band gets none).

const FAR_H = 9.0;   // m — silhouette height (continuity with the 12-tri cone)
const FAR_R = 1.55;  // m — base radius
const _farNoise = valueNoise2D(0x5c27, 32); // rim jitter (tileable, seeded)

let farSilGeo: THREE.BufferGeometry | null = null;
export function getFarSilhouetteGeometry(): THREE.BufferGeometry {
  if (farSilGeo) return farSilGeo;
  // Apex + 3 rim verts; rim jitter is a pure function of (angle, seed) so the
  // duplicated non-indexed verts stay matched → watertight sides + cap.
  const seed = 11.47;
  const A = new THREE.Vector3(
    (fbm(_farNoise, seed + 3.3, 7.7, 2) - 0.5) * 0.30,  // apex lean
    FAR_H,
    (fbm(_farNoise, seed - 5.1, 2.9, 2) - 0.5) * 0.30,
  );
  const rim: THREE.Vector3[] = [];
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2 + 0.4;
    const nr = fbm(_farNoise, a * 1.9 + seed, k * 4.7 + seed, 2);
    const kRad = 1 + 0.16 * (nr - 0.5) * 2 + 0.09 * (_farNoise(a * 5.3 + seed, k * 3.1 - seed) - 0.5) * 2;
    const yJit = (fbm(_farNoise, a * 2.7 - seed, k * 6.1 + seed, 2) - 0.5) * 0.44; // zig-zag hem
    rim.push(new THREE.Vector3(Math.cos(a) * FAR_R * kRad, yJit, Math.sin(a) * FAR_R * kRad));
  }
  // 3 side tris (CCW outward) + 1 down-facing cap tri = 4 tris, 12 verts.
  // (Winding verified empirically: reversed from the naive angle-order —
  // with Y-up XZ, angle-increasing rim order winds sides INWARD.)
  const pos = new Float32Array(36);
  const put = (i: number, v: THREE.Vector3) => { pos[i * 3] = v.x; pos[i * 3 + 1] = v.y; pos[i * 3 + 2] = v.z; };
  put(0, A); put(1, rim[1]); put(2, rim[0]);
  put(3, A); put(4, rim[2]); put(5, rim[1]);
  put(6, A); put(7, rim[0]); put(8, rim[2]);
  put(9, rim[0]); put(10, rim[1]); put(11, rim[2]); // cap: reversed → faces down
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.computeVertexNormals(); // non-indexed → flat facets (jagged character)
  // All-foliage bake (split below the lowest rim jitter); darker + cooler
  // than LOD0 — baked darkening + instance tint are the only depth cues.
  // Bloom rule: far tint stays ≤0.114 linear (baked dark, instance multiplier
  // capped in vegetation.placeFar) — UNTOUCHED by phase 20: the far bake keeps
  // its phase-19b hexes and skips the canopy AO ramp (ao = false), so the far
  // vertex colours are byte-identical to the committed tier.
  bakeBarkCanopy(geo, -0.5, FAR_H + 0.3, 0x14231a, 0x18291b, 0x3d6136, 0.16, false);
  farSilGeo = geo;
  farSilGeo.userData.shared = true;
  return farSilGeo;
}
