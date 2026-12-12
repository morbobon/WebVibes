// TREES-REALISM batch — procedural tree geometry for vegetation.ts.
//
// Two species × two LOD tiers, all module-cached + userData.shared (chunk
// teardown never disposes what the next chunk reuses). Built from three.js
// primitives, then noise-displaced for irregular silhouettes + leaf detail:
//
//  • Conifer LOD0 (216 tris, ~10.3 m): thick tapered curved 7-sided trunk
//    (56 tris, open-ended — base sinks into the ground, top hides inside the
//    tiers) + FIVE overlapping 10-sided cone skirts with per-tier radius
//    falloff, per-tier yaw/centre offset (branch asymmetry), JAGGED foliage
//    rims (broad fbm lobes + high-frequency per-vertex spikes + zig-zag
//    hemline) + 3 displaced tetrahedron leaf-cluster tufts per tier sitting
//    ON the skirt surfaces (60 tris, noise-correlated placement) so the
//    outline reads foliage, not cones.
//  • Conifer LOD1 (46 tris, ~8.7 m): 5-sided trunk + THREE 6-sided skirts,
//    light rim noise — the mid-distance tier.
//  • Broadleaf LOD0 (328 tris, ~9.2 m): bent thick trunk + two angled branch
//    stubs, topped by THREE clustered icosahedron lobes with STRONG noise
//    displacement (±20%) + per-vertex high-frequency jitter (±6%),
//    flat-shaded facets, plus 24 opaque leaf cards (48 tris) placed ON the
//    lobe surfaces (noise-correlated, outward-facing, random roll/size —
//    alpha-free, no transparency sort cost).
//  • Broadleaf LOD1 (50 tris, ~8.0 m): 5-sided trunk + TWO detail-0 blobs.
//
// Bark/foliage vertex-colour bands (base→tip gradients + fbm mottle on the
// foliage band, which also tints the leaf cards by height) are baked here,
// same palette family as phase 18, so the shared instanceColor tint path
// keeps trunks readable. All geometry is rooted at y = 0 with zero
// displacement at the base, keeping the wind-sway contract (displacement ∝
// height above base) planted.
//
// Noise: valueNoise2D/fbm from render/textures.ts (tileable, seeded) — rim
// noise is sampled on the cone ANGLE (u = angle/2π ∈ [0,1)), which wraps
// tileably, so skirt seams stay watertight; every displacement is a pure
// function of position, so coincident seam vertices stay matched.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { fbm, valueNoise2D } from '../render/textures';
import type { Noise2D } from '../render/textures';

// ── shared noise instances (build-time only, never per-frame) ────────────────
const rimNoise: Noise2D = valueNoise2D(0x74e3, 64);   // skirt rims + tufts
const lobeNoise: Noise2D = valueNoise2D(0x2b9c, 64);  // canopy lobe displacement
const leafNoise: Noise2D = valueNoise2D(0x3f8a, 64);  // leaf-card scatter
const bendNoise: Noise2D = valueNoise2D(0x58d1, 32);  // trunk bend / tier offsets

const _cA = new THREE.Color();
const _cB = new THREE.Color();

/** Bake bark→foliage vertex-colour bands: bark gradient below `splitY`,
 *  foliage gradient above, ±`mottleAmp` fbm mottle on the foliage band
 *  (leaf cards ride the same bake → per-card tonal variation for free). */
function bakeBarkCanopy(
  geo: THREE.BufferGeometry, splitY: number, topY: number,
  barkBase: number, barkTip: number, folBase: number, folTip: number,
  mottleAmp: number,
): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const n = pos.count;
  const arr = new Float32Array(n * 3);
  _cA.set(barkBase); _cB.set(barkTip);
  const br = _cA.r, bg = _cA.g, bb = _cA.b;
  const tr = _cB.r, tg = _cB.g, tb = _cB.b;
  _cA.set(folBase); _cB.set(folTip);
  const fr = _cA.r, fg = _cA.g, fb = _cA.b;
  const tr2 = _cB.r, tg2 = _cB.g, tb2 = _cB.b;
  const folSpan = Math.max(topY - splitY, 1e-4);
  for (let i = 0; i < n; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    let r: number, g: number, b: number;
    if (y < splitY) {
      const f = THREE.MathUtils.clamp(y / splitY, 0, 1);
      r = THREE.MathUtils.lerp(br, tr, f);
      g = THREE.MathUtils.lerp(bg, tg, f);
      b = THREE.MathUtils.lerp(bb, tb, f);
    } else {
      const f = THREE.MathUtils.clamp((y - splitY) / folSpan, 0, 1);
      r = THREE.MathUtils.lerp(fr, tr2, f);
      g = THREE.MathUtils.lerp(fg, tg2, f);
      b = THREE.MathUtils.lerp(fb, tb2, f);
      const m = 1 + mottleAmp * (fbm(rimNoise, (x + z) * 0.21 + 4.1, y * 0.33 - 2.6, 2) - 0.5) * 2;
      r *= m; g *= m; b *= m;
    }
    arr[i * 3] = r; arr[i * 3 + 1] = g; arr[i * 3 + 2] = b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
}

/** Displace a cone skirt's rim + apex: broad fbm lobes, high-frequency
 *  per-vertex spikes (jagged foliage edge), zig-zag hemline, apex lean.
 *  `h` is the cone height (local, base at y = 0). */
function displaceSkirt(
  cone: THREE.BufferGeometry, h: number, seedX: number, seedY: number,
  radialAmp: number, spikeAmp: number, rimYJit: number, zigJit: number,
  apexJit: number,
): void {
  const p = cone.getAttribute('position') as THREE.BufferAttribute;
  for (let v = 0; v < p.count; v++) {
    let x = p.getX(v), y = p.getY(v), z = p.getZ(v);
    const r = Math.hypot(x, z);
    if (r > 1e-4) {
      const u = Math.atan2(z, x) / (Math.PI * 2) + 0.5; // ∈ [0,1), tileable wrap
      const nr = fbm(rimNoise, u * 3 + seedX, y * 0.55 + seedY, 2);
      const spike = rimNoise(u * 13 + seedX * 1.31, y * 2.2 + seedY * 0.7);
      const k = 1 + radialAmp * (nr - 0.5) * 2 + spikeAmp * (spike - 0.5) * 2;
      x *= k; z *= k;
      const zig = rimNoise(u * 9.7 - seedY * 1.13, y * 3.1 + seedX * 0.61);
      y += (fbm(rimNoise, u * 2.3 - seedY, y * 0.8 + seedX, 2) - 0.5) * rimYJit
         + (zig - 0.5) * zigJit;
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

/** One opaque leaf card: a small plane, optionally size-scaled, oriented so
 *  its normal points along `dir` (roll randomised), placed at `pos`. */
interface V3 { x: number; y: number; z: number }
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

// ── conifer LOD0: trunk + five jagged skirts + tufts (216 tris, ~10.3 m) ─────

let coniferGeo: THREE.BufferGeometry | null = null;
export function getConiferGeometry(): THREE.BufferGeometry {
  if (coniferGeo) return coniferGeo;
  const parts: THREE.BufferGeometry[] = [];

  // Trunk: 7-sided, 4 height segments, open-ended (56 tris). Base at y = 0,
  // top 4.2 m hidden inside the tier stack; THICK (base r 0.55 — readable at
  // 10–16 m instance scale, grown super-proportionally to the height, not a
  // uniform-scale pencil) + slightly curved.
  const trunk = new THREE.CylinderGeometry(0.21, 0.55, 4.2, 7, 4, true);
  trunk.translate(0, 2.1, 0);
  bendTrunk(trunk, 4.2, 0.26, -0.16);
  parts.push(prepSmooth(trunk));

  // Five tiers: [base y, height, radius, yaw] — radius falloff top-down,
  // generous overlap; jagged rims (broad + spike + zig) read as foliage.
  const tiers: [number, number, number, number][] = [
    [1.55, 3.80, 2.80, 0.0],
    [3.20, 3.45, 2.40, 2.4],
    [4.85, 3.00, 1.95, 4.8],
    [6.50, 2.50, 1.50, 1.2],
    [8.10, 2.15, 1.02, 3.6],
  ];
  for (let i = 0; i < tiers.length; i++) {
    const [by, th, r, yaw] = tiers[i];
    const cone = new THREE.ConeGeometry(r, th, 10, 1, false);
    cone.translate(0, th / 2, 0); // base at y = 0
    displaceSkirt(cone, th, i * 7.31, i * 3.97 + 1.7, 0.12, 0.07, 0.20, 0.14, 0.10);
    cone.rotateY(yaw + i * 0.37);
    // per-tier centre offset + lean (branch asymmetry, baked)
    const ox = (fbm(bendNoise, i * 5.7 + 2.3, 8.1, 2) - 0.5) * 0.2;
    const oz = (fbm(bendNoise, i * 5.7 - 4.9, 12.7, 2) - 0.5) * 0.2;
    cone.translate(ox, by, oz);
    parts.push(prepSmooth(cone));

    // Three leaf-cluster tufts per tier (4 tris each): displaced tetrahedra
    // sitting ON the skirt surface. Placement replicates the skirt's own rim
    // displacement at the tuft's angle — the rim noise is sampled at y = 0,
    // exactly where displaceSkirt's rim vertices live — so tufts stay
    // half-embedded (never floating) on every jagged rim variant.
    const rotY = yaw + i * 0.37;
    const seedX = i * 7.31, seedY = i * 3.97 + 1.7;
    for (let k = 0; k < 3; k++) {
      const tet = new THREE.TetrahedronGeometry(0.38);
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

  coniferGeo = mergeGeometries(parts)!;
  bakeBarkCanopy(coniferGeo, 1.5, 10.4, 0x3a2b1c, 0x55402c, 0x1c3322, 0x41703a, 0.18);
  coniferGeo.userData.shared = true;
  return coniferGeo;
}

// ── conifer LOD1: trunk + three skirts (46 tris, ~8.7 m) — mid tier ──────────

let coniferSimpleGeo: THREE.BufferGeometry | null = null;
export function getConiferSimpleGeometry(): THREE.BufferGeometry {
  if (coniferSimpleGeo) return coniferSimpleGeo;
  const parts: THREE.BufferGeometry[] = [];
  const trunk = new THREE.CylinderGeometry(0.24, 0.44, 3.0, 5, 1, true);
  trunk.translate(0, 1.5, 0);
  bendTrunk(trunk, 3.0, 0.19, -0.12);
  parts.push(prepSmooth(trunk));
  const tiers: [number, number, number][] = [
    [1.40, 3.70, 2.35],
    [3.55, 3.35, 1.85],
    [5.80, 2.95, 1.22],
  ];
  for (let i = 0; i < tiers.length; i++) {
    const [by, th, r] = tiers[i];
    const cone = new THREE.ConeGeometry(r, th, 6, 1, false);
    cone.translate(0, th / 2, 0);
    displaceSkirt(cone, th, i * 3.13 + 21.7, i * 5.71 - 8.3, 0.15, 0.06, 0.12, 0.08, 0.06);
    cone.rotateY(i * 1.9 + 0.6);
    cone.translate(0, by, 0);
    parts.push(prepSmooth(cone));
  }
  coniferSimpleGeo = mergeGeometries(parts)!;
  bakeBarkCanopy(coniferSimpleGeo, 1.35, 8.9, 0x3a2b1c, 0x55402c, 0x1c3322, 0x41703a, 0.16);
  coniferSimpleGeo.userData.shared = true;
  return coniferSimpleGeo;
}

// ── broadleaf LOD0: branching trunk + 3 lobes + leaf cards (328 tris, ~9.2 m) ─

let broadleafGeo: THREE.BufferGeometry | null = null;
export function getBroadleafGeometry(): THREE.BufferGeometry {
  if (broadleafGeo) return broadleafGeo;
  const parts: THREE.BufferGeometry[] = [];

  // Main trunk (24 tris), bent + THICK (base r 0.40 — readable at 8–14 m
  // instance scale), base at y = 0.
  const trunk = new THREE.CylinderGeometry(0.22, 0.40, 3.1, 6, 2, true);
  trunk.translate(0, 1.55, 0);
  bendTrunk(trunk, 3.1, 0.15, -0.10);
  parts.push(prepSmooth(trunk));

  // Two angled branch stubs (8 tris each): base ends inside the trunk, tips
  // at/inside the main lobe's lower surface — a twig poking the canopy edge
  // reads natural; the "short branching trunk hint".
  for (let b = 0; b < 2; b++) {
    const branch = new THREE.CylinderGeometry(0.055, 0.11, 2.0, 4, 1, true);
    const sign = b === 0 ? 1 : -1;
    branch.rotateZ(-sign * 0.25);
    branch.translate(sign * 0.36, 3.90, sign * 0.07);
    parts.push(prepSmooth(branch));
  }

  // Three clustered canopy lobes (80 tris each): STRONG fbm displacement
  // (±20%) + per-vertex high-frequency jitter (±6%), y-squashed, flat facets.
  const lobes: [number, number, number, number, number][] = [
    [2.15, 0, 6.70, 0, 0.88],
    [1.35, 1.25, 7.45, -0.70, 0.92],
    [1.25, -0.95, 7.70, 0.80, 0.92],
  ];
  for (let i = 0; i < lobes.length; i++) {
    const [r, lx, ly, lz, squash] = lobes[i];
    const g = new THREE.IcosahedronGeometry(r, 1);
    const p = g.getAttribute('position') as THREE.BufferAttribute;
    for (let v = 0; v < p.count; v++) {
      const x = p.getX(v), y = p.getY(v), z = p.getZ(v);
      const len = Math.hypot(x, y, z) || 1;
      const d = (fbm(lobeNoise, (x + z) * 0.5 + i * 9.13 + 3.7, (y - x) * 0.42 - i * 4.31, 3) - 0.5) * r * 0.40
              + (rimNoise((x + z) * 1.9 + i * 5.5, (y - x) * 1.7 - i * 2.9) - 0.5) * r * 0.12;
      const k = (len + d) / len;
      p.setXYZ(v, x * k, y * k * squash, z * k);
    }
    g.computeVertexNormals(); // non-indexed → flat leaf-cluster facets
    g.translate(lx, ly, lz);
    parts.push(prepFlat(g));
  }

  // 24 opaque leaf cards (2 tris each): scattered over the lobe surfaces,
  // outward-facing with random roll + size — visible leaf detail without any
  // transparency. Placement replicates each lobe's own radial displacement
  // along the card direction (sampled at the unit-sphere point × r, exactly
  // where the lobe bake samples it), so cards sit half-embedded ON the
  // surface — never floating. Deterministic scatter (no rnd stream).
  const pos = new THREE.Vector3();
  const dir = new THREE.Vector3();
  for (let q = 0; q < 24; q++) {
    const li = q < 13 ? 0 : q < 19 ? 1 : 2; // weight by lobe size
    const [r, lx, ly, lz, squash] = lobes[li];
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
    parts.push(leafCard(0.30, 0.44, pos, dir, roll, sc));
  }

  broadleafGeo = mergeGeometries(parts)!;
  bakeBarkCanopy(broadleafGeo, 2.6, 9.3, 0x4a3626, 0x5d4834, 0x2a4526, 0x568a44, 0.2);
  broadleafGeo.userData.shared = true;
  return broadleafGeo;
}

// ── broadleaf LOD1: trunk + two blobs (50 tris, ~8.0 m) — mid tier ───────────

let broadleafSimpleGeo: THREE.BufferGeometry | null = null;
export function getBroadleafSimpleGeometry(): THREE.BufferGeometry {
  if (broadleafSimpleGeo) return broadleafSimpleGeo;
  const parts: THREE.BufferGeometry[] = [];
  const trunk = new THREE.CylinderGeometry(0.23, 0.36, 2.6, 5, 1, true);
  trunk.translate(0, 1.3, 0);
  bendTrunk(trunk, 2.6, 0.13, 0.08);
  parts.push(prepSmooth(trunk));
  const lobes: [number, number, number, number][] = [
    [1.85, 0, 6.05, 0],
    [1.10, 1.00, 6.80, 0.52],
  ];
  for (let i = 0; i < lobes.length; i++) {
    const [r, lx, ly, lz] = lobes[i];
    const g = new THREE.IcosahedronGeometry(r, 0);
    const p = g.getAttribute('position') as THREE.BufferAttribute;
    for (let v = 0; v < p.count; v++) {
      const x = p.getX(v), y = p.getY(v), z = p.getZ(v);
      const len = Math.hypot(x, y, z) || 1;
      const d = (fbm(lobeNoise, (x + z) * 0.55 + i * 6.7 + 15.3, (y - x) * 0.5 - 5.1, 2) - 0.5) * r * 0.36
              + (rimNoise((x + z) * 2.1 + i * 3.3, (y - x) * 1.8 + 4.7) - 0.5) * r * 0.1;
      const k = (len + d) / len;
      p.setXYZ(v, x * k, y * k * 0.93, z * k);
    }
    g.computeVertexNormals();
    g.translate(lx, ly, lz);
    parts.push(prepFlat(g));
  }
  broadleafSimpleGeo = mergeGeometries(parts)!;
  bakeBarkCanopy(broadleafSimpleGeo, 2.35, 8.2, 0x4a3626, 0x5d4834, 0x2a4526, 0x568a44, 0.18);
  broadleafSimpleGeo.userData.shared = true;
  return broadleafSimpleGeo;
}

// ── FAR silhouette tier: ONE shared 4-tri jagged spike for both species ──────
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
  bakeBarkCanopy(geo, -0.5, FAR_H + 0.3, 0x14231a, 0x14231a, 0x18291b, 0x3d6136, 0.16);
  farSilGeo = geo;
  farSilGeo.userData.shared = true;
  return farSilGeo;
}
