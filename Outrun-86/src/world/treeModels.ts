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
//  conifer LOD0 (≤252 tris each, ~10 m): (a) tall narrow spruce — height:width
//    ≈ 7.6 (photo spruce stand), (b) broader fir with drooping/wavy tier rims
//    ≈ 5.8, (c) broken-top spire (ragged apex, missing top tier) ≈ 7.0, plus a
//    rare bare dead-spike silhouette (54 tris) like the dead spruce in the
//    reference photo (≈ 4.5). Conifer height:width target range 4.5–8.0.
//    PHASE 21: ratios are audit bbox measurements (h / max(x-span, z-span));
//    the families keep their phase-20 order — fir widest < spire < spruce
//    narrowest (phase-20 measured 6.81 / 8.51 / 9.15, all OUTSIDE the old
//    4.5–7.5 doc range; the whorl tuning brings them inside it).
//  conifer LOD1 (≤46 tris): the same three silhouette families simplified
//    (narrow skirts / wide drooping skirts / two skirts + broken spire).
//  broadleaf LOD0 (≤284 tris each, ~8.8–9.6 m): (a) round multi-lobe canopy
//    ≈ 1.18, (b) oval/vertical birch-poplar with 2 bare branch cards below
//    the canopy ≈ 1.53, (c) wide irregular oak (2 offset lobes) ≈ 0.98.
//    Broadleaf height:width target range 0.9–1.6. PHASE 21: audit bbox
//    measurements (the L-system crowns replaced the phase-20 analytical
//    estimates 1.1–1.25 / 1.5 / 1.0, which measured 1.49 / 2.00 / 1.17);
//    instance anisotropy jitter (±10–12% per axis in vegetation.ts) spreads
//    each family ±~14% around nominal.
//  broadleaf LOD1 (≤50 tris): round / stacked-oval / offset-wide blobs.
//
// BUDGETS (phase 21 NATURE batch — L-system LOD0 rebuild; the worst-chunk
// ≤900k line is re-proved by the batch audit: the FAR tier DONATES 2 tris ×
// every far instance, which funds the LOD0 branch skeletons):
//  conifer LOD0 252 = trunk 42 (7-sided 3-seg open) + 5×10-sided closed cones
//  (20 each, families preserved) + 15 whorl-branch strips (4 each, treeLSystem
//  crossed quads) + 15 needle-spray cards at branch tips (2 each) + 5 tetra
//  tufts (4 each); variant c (4 tiers) = 222. LOD1 46/46/42 UNCHANGED.
//  Dead spike 54 (≤60) = trunk 30 (5-sided 3-seg) + 5 bare whorl strips +
//  tip shard 4 — the bare twigs replace the old 2 cylinder stubs.
//  broadleaf LOD0 204/208/284 = trunk 24 + 6 primary scaffolds (16 each:
//  primary strip 4 + 2 secondary strips 8 + 2 tip leaf cards 4, treeLSystem;
//  midCards stay off — a 1-segment primary has no midpoint) + 2 apical cards
//  (4) + 1–2 detail-1 icosahedron under-lobes (80 each; the old 3-lobe
//  240-tri mass is cut to the dark core the branch crown rings) + variant-b
//  bare branch cards (4). Audit-verified. LOD1 50 UNCHANGED.
//  FAR tier: ONE 2-tri billboard card per instance (was the 4-tri spike) —
//  species via the canopy atlas half (treeTextures.getFarCanopyAtlas), see
//  getFarBillboardGeometry.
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
import { fbm, valueNoise2D, mulberry32 } from '../render/textures';
import type { Noise2D } from '../render/textures';
import { AO_CANOPY_BOTTOM, AO_CANOPY_TOP } from './treeTextures';
import { growWhorledBranches, growBranchSystem, clusterCard } from './treeLSystem';
import type { P3 } from './treeLSystem';

// ── shared noise instances (build-time only, never per-frame) ────────────────
const rimNoise: Noise2D = valueNoise2D(0x74e3, 64);   // skirt rims + tufts
const lobeNoise: Noise2D = valueNoise2D(0x2b9c, 64);  // canopy lobe displacement
const bendNoise: Noise2D = valueNoise2D(0x58d1, 32);  // trunk bend / tier offsets

const _cA = new THREE.Color();
const _cB = new THREE.Color();

// ── variant bookkeeping ───────────────────────────────────────────────────────
export type TreeSpecies = 'conifer' | 'broadleaf';
/** Per species, per LOD band: number of variant meshes the build loop offers.
 *  Conifer LOD0 = 3 families + the rare dead spike (index 3) + the
 *  operator-linked rally pine (index 4); conifer LOD1 = 3 (the dead spike is
 *  a near-band silhouette read only); broadleaf = the 3 acer families + the
 *  operator-linked birch (3), free-pack tree (4) and rally oak (5) from the
 *  2026-12-15 veg batches — the procedural builders fall through to the base
 *  family for indices ≥3, so a missing bank never crashes. */
export const TREE_VARIANT_COUNTS: Record<TreeSpecies, [number, number]> = {
  conifer: [5, 3],
  broadleaf: [6, 3],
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

/** PHASE 21: one whorl node's branch spec (treeLSystem whorled growth). The
 *  skirt cones stay the family silhouette; the whorl strips + needle-spray
 *  cards ride just OUTSIDE the skirt rim so the outline breaks from smooth
 *  cone into organic branch fringe (the cartoon-read fix, operator brief). */
interface WhorlSpec {
  /** Node height as a fraction of the tier's height. */
  f: number;
  /** Branch reach from the trunk axis (m) — keeps the family h:w band. */
  len: number;
  /** Branch base half-width (m). */
  rad: number;
  /** Pitch above horizontal (rad, negative = droop) + 0.22 rad jitter. */
  pitch: number;
  /** Per-step gravity droop of the turtle walk. */
  droop: number;
  /** Needle card [size, heightFrac] at every branch tip. */
  card: [number, number];
}

/** Shared conifer LOD0 skeleton: trunk + tiers + whorl branches + rim tufts.
 *  Tri budget: trunk 42 + tiers×20 + whorls (3×4 strips + 3×2 cards)/tier +
 *  tufts×4 → 252 (5 tiers) / 222 (4 tiers + spire). Solid parts merge into
 *  group 0; needle cards into group 1 (alpha-tested spray material). */
function buildConiferLod0(
  tiers: ConiferTier[], whorls: WhorlSpec[], tuftsPerTier: number, tuftR: number,
  droop: number, spire: boolean, barkHex: number, splitY: number, topY: number,
  seed: number,
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const cardParts: THREE.BufferGeometry[] = [];
  // Build-time seeded stream (treeLSystem draws): deterministic per variant,
  // isolated from every placement stream (house rule: never Math.random).
  const rnd = mulberry32(seed);
  // Trunk: 7-sided, 3 height segments, open-ended (42 tris). Base at y = 0,
  // top hidden inside the tier stack; THICK + slightly curved (Holma: diameter
  // variation, not pencil-straight).
  const trunk = new THREE.CylinderGeometry(0.21, 0.55, 4.2, 7, 3, true);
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

    // PHASE 21: whorl node on the BENT trunk axis (same quadratic bend as the
    // trunk geometry, so branches sit on the bark, not on the old straight
    // axis). Golden-angle stagger per tier; needle cards ride the tips.
    const w = whorls[i];
    const ny = by + th * w.f;
    const bf = THREE.MathUtils.clamp(ny / 4.2, 0, 1);
    const growth = growWhorledBranches({
      axisX: 0.26 * bf * bf, axisZ: -0.16 * bf * bf,
      y: ny, count: 3, len: w.len, rad: w.rad,
      pitch: w.pitch, pitchJit: 0.22, droop: w.droop, jitter: 0.5,
      yaw0: i * 2.399963, card: w.card, rnd,
    });
    parts.push(...growth.strips);
    cardParts.push(...growth.cards);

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

  // Solid group 0 (trunk/skirts/whorl strips/tufts) + alpha-tested needle-
  // spray card group 1 (PHASE 21). Variants without cards (none among 0–2,
  // but defensively) stay single-group.
  const solid = mergeGeometries(parts)!;
  const geo = cardParts.length > 0
    ? mergeTwoGroups(solid, mergeGeometries(cardParts)!)
    : solid;
  bakeBarkCanopy(geo, splitY, topY, barkHex, 0x324620, 0x4f742f, 0.18);
  return geo;
}

/** Rare bare dead-spike silhouette (conifer LOD0 variant 3): trunk + 5 bare
 *  whorl-branch strips + tip shard, NO foliage — 54 tris (≤ the 60 budget),
 *  like the dead spruce standing in the reference photo's stand. ~8.6 m.
 *  PHASE 21: the old 2 cylinder stubs (16 tris, pencil-straight) became
 *  treeLSystem bare whorls — gravity-drooped tapered strips at real branch
 *  heights, the bare-twig read of the photo's dead tree. */
function buildDeadSpike(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const rnd = mulberry32(0x6d31); // build-time stream: deterministic twigs
  const trunk = new THREE.CylinderGeometry(0.09, 0.24, 8.5, 5, 3, true); // 30 tris
  trunk.translate(0, 4.25, 0);
  bendTrunk(trunk, 8.5, 0.34, -0.2);
  parts.push(prepSmooth(trunk));
  // Bare whorls: one tapered strip per node (4 tris each = 20), alternating
  // reach, upper nodes lifting then drooping under gravity (turtle walk).
  const heights = [4.4, 5.3, 6.2, 7.0, 7.8];
  for (let b = 0; b < heights.length; b++) {
    const ny = heights[b];
    const bf = ny / 8.5;
    const growth = growWhorledBranches({
      axisX: 0.34 * bf * bf, axisZ: -0.2 * bf * bf, // on the bent trunk axis
      y: ny, count: 1,
      len: 1.15 + (b % 2) * 0.40 + b * 0.09, rad: 0.032,
      pitch: b < 3 ? 0.14 : -0.2, pitchJit: 0.16,
      droop: 0.85, jitter: 0.4,
      yaw0: b * 2.4 + 0.8, card: null, rnd, // bare twigs — no needle cards
    });
    parts.push(...growth.strips);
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

/** PHASE 21 broadleaf LOD0: the old 3-lobe icosahedron mass (240 tris of
 *  smooth blob) became a real branch crown — 6 primary scaffolds grown by
 *  treeLSystem (primary → 2 secondaries at golden-angle divergence → leaf-
 *  cluster cards at every terminal + primary midpoint), ringed around a cut
 *  1–2-lobe dark under-mass. The FAMILY shapes (round / oval-birch / wide oak)
 *  now live in the scaffold reach + lobe envelope + card spread, measured
 *  against the phase-20 h:w bands by the batch audit. */
function buildBroadleafLod0(variant: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];   // solid group (0)
  const cardParts: THREE.BufferGeometry[] = []; // leaf-card group (1)
  // Build-time seeded stream: deterministic per variant (house rule: seeded
  // RNG only, never Math.random), isolated from every placement stream.
  const rnd = mulberry32(0x5c0d + variant * 101);
  // Main trunk (24 tris), bent + THICK, base at y = 0.
  const trunk = new THREE.CylinderGeometry(0.22, 0.40, 3.1, 6, 2, true);
  trunk.translate(0, 1.55, 0);
  bendTrunk(trunk, 3.1, 0.15, -0.10);
  parts.push(prepSmooth(trunk));

  interface BroadCfg {
    len0: number; droop: number; card: [number, number];
    primPitch: [number, number]; apexY: number;
  }
  let cfg: BroadCfg;
  let lobes: Lobe[];
  let splitY: number, topY: number;
  if (variant === 1) {
    // (b) oval / vertical birch-poplar: UPRIGHT scaffolds (steep pitch, short
    // reach), one tall under-lobe, 2 bare branch cards below the canopy
    // (Holma interior photo: visible bare branches).
    // PHASE 21 tuning (audit h:w): steeper scaffolds + narrower/taller
    // under-lobe keep the vertical birch-poplar read (target ≈ 1.4–1.6;
    // phase-20 measured 2.00, first L-system pass measured 1.24).
    cfg = { len0: 1.45, droop: 0.55, card: [0.44, 0.85], primPitch: [0.92, 1.22], apexY: 8.45 };
    lobes = [{ r: 1.50, lx: 0.16, ly: 6.85, lz: 0.08, squash: 1.0 }];
    splitY = 5.4; topY = 9.6;
  } else if (variant === 2) {
    // (c) wide irregular oak: long SWEEPING scaffolds (low pitch, long reach)
    // + 2 offset lobes — the asymmetric wide spread of the photo's old oaks.
    cfg = { len0: 2.30, droop: 0.34, card: [0.60, 0.75], primPitch: [0.42, 0.78], apexY: 8.30 };
    lobes = [
      { r: 1.95, lx: 0, ly: 6.55, lz: 0, squash: 0.88 },
      { r: 1.35, lx: 1.85, ly: 7.05, lz: -0.45, squash: 0.92 },
    ];
    splitY = 5.8; topY = 9.4;
  } else {
    // (a) round multi-lobe canopy: balanced scaffolds + central lobe mass.
    cfg = { len0: 1.95, droop: 0.45, card: [0.55, 0.80], primPitch: [0.55, 0.92], apexY: 8.20 };
    lobes = [{ r: 1.95, lx: 0, ly: 6.45, lz: 0, squash: 0.90 }];
    splitY = 5.6; topY = 9.4;
  }

  // 6 primary scaffolds from the trunk crown (roots on the BENT trunk axis at
  // the trunk top): each = 1-segment primary (4 tris) + 2 one-segment
  // secondaries (8 tris) + 3 leaf cards (2 tips + 1 primary midpoint, 6 tris).
  // Totals: strips 6×12 = 72, tip cards 6×2×2 = 24 tris (audit-verified).
  for (let k = 0; k < 6; k++) {
    const az = k * 1.0472 + (rnd() - 0.5) * 0.55; // ~60° apart + jitter
    const pitch = cfg.primPitch[0] + rnd() * (cfg.primPitch[1] - cfg.primPitch[0]);
    const rootY = 2.75 + rnd() * 0.4;
    const bf = THREE.MathUtils.clamp(rootY / 3.1, 0, 1);
    const root: P3 = {
      x: Math.cos(az) * 0.17 + 0.15 * bf * bf,
      y: rootY,
      z: Math.sin(az) * 0.17 - 0.10 * bf * bf,
    };
    const dir: P3 = {
      x: Math.cos(az) * Math.cos(pitch),
      y: Math.sin(pitch),
      z: Math.sin(az) * Math.cos(pitch),
    };
    const growth = growBranchSystem({
      depth: 1, children: 2, spread: 0.78,
      droop: cfg.droop, jitter: 0.55,
      primSegs: 1, secSegs: 1,
      len0: cfg.len0 * (0.85 + rnd() * 0.3), rad0: 0.062,
      lenFactor: 0.72, radFactor: 0.55,
      // midCards needs a 2-segment primary (its midpoint IS the tip at
      // primSegs 1) — the tip cards + under-lobe already close the canopy.
      card: cfg.card, midCards: false, rnd,
    }, root, dir);
    parts.push(...growth.strips);
    cardParts.push(...growth.cards);
  }

  // Apical closure (2 cards, 4 tris): the crown top must not read as a bare
  // lobe ball floating above the branch crown — cards cap the mass.
  for (let k = 0; k < 2; k++) {
    const a = k * 2.7 + 0.9;
    cardParts.push(clusterCard(
      { x: Math.cos(a) * 0.42, y: cfg.apexY + k * 0.32, z: Math.sin(a) * 0.42 },
      new THREE.Vector3(Math.cos(a), 0.4, Math.sin(a)).normalize(),
      cfg.card[0] * 1.1, cfg.card[1], (rnd() - 0.5) * Math.PI, rnd,
    ));
  }

  // Under-mass lobes (1–2 × 80 tris): the dark faceted core the branch crown
  // rings — cut from the old 3-lobe 240-tri mass (phase 21 donation).
  for (let i = 0; i < lobes.length; i++) {
    const { r, lx, ly, lz, squash } = lobes[i];
    const g = new THREE.IcosahedronGeometry(r, 1);
    displaceLobe(g, r, i, squash);
    g.computeVertexNormals(); // non-indexed → flat leaf-cluster facets
    g.translate(lx, ly, lz);
    parts.push(prepFlat(g));
  }

  // Bare branch cards stay in the solid group (opaque bark quads, no alpha
  // map); leaf cards ride group 1 (alpha-tested clumps).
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

/** Whorl-spec list from per-tier branch reach; the other fields are family
 *  constants (node fraction, base width tapering up the tiers, pitch, turtle
 *  droop, needle-card size). Keeps the getTreeGeometry call sites readable. */
function whorlSpecs(
  lens: number[], f: number, rad: number, pitch: number, droop: number,
  card: [number, number],
): WhorlSpec[] {
  return lens.map((len, i) => ({
    f, len, rad: rad * (1 - i * 0.06), pitch, droop, card,
  }));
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
      // (b) broader fir, drooping/wavy tier rims, audit h:w ≈ 5.8
      geo = buildConiferLod0(
        [
          { by: 1.50, th: 3.50, r: 0.72, yaw: 0.0 },
          { by: 3.10, th: 3.20, r: 0.61, yaw: 2.4 },
          { by: 4.70, th: 2.80, r: 0.50, yaw: 4.8 },
          { by: 6.30, th: 2.40, r: 0.39, yaw: 1.2 },
          { by: 7.90, th: 2.20, r: 0.28, yaw: 3.6 },
        ],
        // PHASE 21: drooping whorls (pitch −0.38, strong turtle droop) ring
        // the wide fir skirts; needle-spray cards break the rim outline.
        // Reach rides WELL OUTSIDE the skirts — the fir is the broad family
        // (audit h:w ≈ 5.8 vs spruce ≈ 7.6), the whorls carry that read.
        whorlSpecs([0.92, 0.80, 0.70, 0.58, 0.46], 0.28, 0.040, -0.38, 0.95, [0.46, 0.70]),
        1, 0.26, 0.22, false, CONIFER_BARK[1], 1.5, 10.1, 0x3b29);
    } else if (variant === 2) {
      // (c) broken-top spire, audit h:w ≈ 7.0 — missing top tier + ragged apex
      geo = buildConiferLod0(
        [
          { by: 1.60, th: 3.60, r: 0.56, yaw: 0.0 },
          { by: 3.30, th: 3.20, r: 0.47, yaw: 2.4 },
          { by: 5.00, th: 2.80, r: 0.38, yaw: 4.8 },
          { by: 6.60, th: 2.30, r: 0.30, yaw: 1.2 },
        ],
        // PHASE 21: whorls tucked INSIDE the skirt rims — the spire keeps the
        // phase-20 tall silhouette (audit h:w ≈ 7.5–8.5, between fir and
        // spruce); only the needle fringe breaks the outline.
        whorlSpecs([0.42, 0.36, 0.31, 0.25], 0.25, 0.035, -0.10, 0.55, [0.26, 0.75]),
        1, 0.26, 0, true, CONIFER_BARK[2], 1.6, 9.8, 0x4c31);
    } else {
      // (a) tall narrow spruce, h:w ≈ 6.0–6.5 (Krkonoše photo character)
      geo = buildConiferLod0(
        [
          { by: 1.60, th: 3.60, r: 0.50, yaw: 0.0 },
          { by: 3.20, th: 3.30, r: 0.43, yaw: 2.4 },
          { by: 4.80, th: 2.90, r: 0.36, yaw: 4.8 },
          { by: 6.40, th: 2.40, r: 0.29, yaw: 1.2 },
          { by: 8.00, th: 2.00, r: 0.22, yaw: 3.6 },
        ],
        // PHASE 21: spruce whorls — near-horizontal pitch, moderate droop,
        // reach trimmed INSIDE the skirt rims (audit h:w ≈ 8–9, the narrowest
        // family, phase-20 measured 9.15): the needle cards peek through the
        // wavy rim gaps instead of widening the silhouette.
        whorlSpecs([0.42, 0.37, 0.32, 0.27, 0.21], 0.25, 0.032, -0.12, 0.55, [0.26, 0.75]),
        1, 0.26, 0, false, CONIFER_BARK[0], 1.5, 10.2, 0x2a17);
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

// ── FAR billboard tier: ONE 2-tri canopy card per instance, both species ──────
// PHASE 21 NATURE BATCH (task 2): the phase-19b opaque 4-tri jagged spike is
// replaced by billboard impostor cards — 2-tri vertical quads with an
// alpha-cutout canopy atlas (treeTextures.getFarCanopyAtlas: left half =
// conifer, right half = broadleaf), species picked per instance by the SAME
// rnd coin-flip stream as before, half selected in-shader by the per-instance
// 'aHalf' attribute. The camera-facing billboard transform + headlight normal
// live in vegetation.getFarMaterial's vertex injection — zero per-frame CPU
// (everything derives from the baked instance matrices). The 4→2-tri swap
// DONATES 2 tris × every far instance of the chunk (mountains worst chunk:
// 34,684 × 2 = 69,368 tris) — that donation funds the LOD0 branch skeletons
// inside the ≤900k/chunk line. FAR_FLAT per-track instance COUNTS stay
// byte-identical (placement stream untouched); the far band remains ONE
// instanced draw per chunk; no decals, no wind sway (sub-pixel at 70–100 m).

const FAR_H = 9.0;   // m — card height (continuity with the 12-tri cone / 4-tri spike)
const FAR_R = 1.55;  // m — card half-width

/** FRESH (non-shared) far billboard card geometry for ONE chunk: 2-tri
 *  vertical quad, base at y = 0 (instance origin = ground contact), CCW
 *  winding seen from +Z. Deliberately NOT userData.shared: the per-instance
 *  'aHalf' attribute rides ON this geometry and chunk instance counts
 *  differ, so it cannot be shared — ChunkRing disposes it on eviction. The
 *  vegetation build loop fills aHalf per instance (species coin-flip from
 *  the committed far stream, so placements stay byte-identical). */
export function getFarBillboardGeometry(): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const w = FAR_R, h = FAR_H;
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
    -w, 0, 0,  w, 0, 0,  w, h, 0,    // tri 1 (CCW from +Z)
    -w, 0, 0,  w, h, 0,  -w, h, 0,   // tri 2
  ]), 3));
  // uv: v = 0 at the base (ground) → 1 at the top (crown); the atlas draws
  // crowns at the canvas top (flipY maps v = 1 → canvas row 0).
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([
    0, 0,  1, 0,  1, 1,
    0, 0,  1, 1,  0, 1,
  ]), 2));
  // +Z object-space normals: the far material's vertex injection overrides
  // them with the view-space headlight normal (impostor convention); these
  // exist so the attribute stays bound.
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([
    0, 0, 1,  0, 0, 1,  0, 0, 1,
    0, 0, 1,  0, 0, 1,  0, 0, 1,
  ]), 3));
  // All-foliage bake: base→crown gradient (dark base, brighter sun-lit top).
  // Phase 21 LIFT: the old 0x14231a/0x18291b/0x3d6136 bake read near-black
  // under instance tints — the brief demands "nothing pure black in day
  // moods". Mid-dark yellow-greens stay far below the bloom threshold at
  // peak instance tint; the canopy AO ramp is skipped (applyAO = false) —
  // the far band's depth cue is the shader haze grade (vegetation
  // getFarMaterial), not vertex AO.
  bakeBarkCanopy(geo, -0.5, FAR_H + 0.3, 0x2a3d22, 0x2a3d22, 0x4a6b30, 0.14, false);
  return geo;
}
