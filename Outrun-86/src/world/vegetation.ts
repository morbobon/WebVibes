// GREEN & GROUND realism batch — instanced vegetation scatter (grass, bush,
// conifer, broadleaf, rock), zone-driven via zones.ts.
//
// ── Integrator wiring (this module NEVER self-schedules) ─────────────────────
// 1. BUILD — inside the ChunkBuilder (main.ts), for every non-drag track:
//      const veg = def.id === 'drag' ? null : buildVegetationChunk(def, sp, chunkIndex);
//      ... group.add(road.group, terrain.group, props.group);
//      if (veg) group.add(veg);
//    buildVegetationChunk returns ONE THREE.Group holding ≤ 5 InstancedMeshes
//    (one per species present in the chunk's zones) + 1 contact-decal mesh for
//    trees/bushes → ≤ 6 draw calls per chunk. Every geometry/material/texture
//    is module-cached and flagged userData.shared, so ChunkRing teardown never
//    disposes what the next chunk reuses.
// 2. FRAME — call updateWind(elapsedSeconds) ONCE per render frame, next to
//    updateOcean(oceanT) in the render tick. It ticks the ONE module-level
//    shared uniform { value } that every vegetation material's onBeforeCompile
//    reads (vertex sway). One float write per frame, zero allocations.
//
// Densities come from zones.ts (per 100 m², crossfaded ±0.04 t across zone
// boundaries, loop-seam safe). Placement: rejection-sampled candidate cells
// outside the road corridor (|lateral| ≥ corridorHalf + 3), slope ≤ 0.5, sunk
// into the ground via heightAt; deterministic per
// mulberry32(def.seed + chunkIndex·7919 + speciesSalt). Spine indices wrap
// modulo the sample count and densities scale by the chunk's ACTUAL sample
// span, so looped spines with a partial tail chunk stay correct.
//
// Wind: bend ∝ height above base × sin(time·1.3 + worldX·0.7) × strength,
// strength per species (grass 0.15 strongest, trees 0.011 least). Tip
// amplitudes incl. max instance scale: grass ≤ 0.22 m, bush ≤ 0.10,
// conifer ≤ 0.14, broadleaf ≤ 0.11 — all ≤ 0.25 m, bases stay planted
// (displacement is zero at y = 0).

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { TrackDef } from './trackDef';
import type { TrackSpine } from './track';
import { heightAt, slopeAt, mulberry32 } from './terrain';
import { fbm, valueNoise2D, makeWeatheringMask, makeNormalFromHeight } from '../render/textures';
import type { Noise2D } from '../render/textures';
import { getContactGeometry, makeContactMaterial } from './lightPool';
import { zoneMixAt } from './zones';
import type { VegMix, ZoneParams, ZoneResolver } from './zones';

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

interface Candidate {
  x: number; y: number; z: number;
  lat: number;   // signed lateral of the cell (for heightAt's corridor blend)
  bank: number;  // superelevation of the cell's spine sample
  params: ZoneParams;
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

/** Two-band tint (bark below `splitY`, foliage gradient above) for the
 *  trunk+canopy species, so ONE vertex-coloured material covers both. */
function tintTrunkAndCanopy(
  geo: THREE.BufferGeometry, splitY: number, topY: number,
  barkBase: number, barkTip: number, folBase: number, folTip: number,
): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const n = pos.count;
  const arr = new Float32Array(n * 3);
  _tcA.set(barkBase); _tcB.set(barkTip);
  const br = _tcA.r, bg = _tcA.g, bb = _tcA.b;
  const tr = _tcB.r, tg = _tcB.g, tb = _tcB.b;
  _tcA.set(folBase); _tcB.set(folTip);
  const fr = _tcA.r, fg = _tcA.g, fb = _tcA.b;
  const tr2 = _tcB.r, tg2 = _tcB.g, tb2 = _tcB.b;
  const folSpan = topY - splitY * 0.9;
  for (let i = 0; i < n; i++) {
    const y = pos.getY(i);
    let r: number, g: number, b: number;
    if (y < splitY) {
      const f = THREE.MathUtils.clamp(y / splitY, 0, 1);
      r = THREE.MathUtils.lerp(br, tr, f);
      g = THREE.MathUtils.lerp(bg, tg, f);
      b = THREE.MathUtils.lerp(bb, tb, f);
    } else {
      const f = THREE.MathUtils.clamp((y - splitY * 0.9) / folSpan, 0, 1);
      r = THREE.MathUtils.lerp(fr, tr2, f);
      g = THREE.MathUtils.lerp(fg, tg2, f);
      b = THREE.MathUtils.lerp(fb, tb2, f);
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

/** Bush: noise-displaced icosahedron, squashed, base at y ≈ 0. ~80 tris. */
let bushGeo: THREE.BufferGeometry | null = null;
function getBushGeometry(): THREE.BufferGeometry {
  if (bushGeo) return bushGeo;
  const geo = new THREE.IcosahedronGeometry(0.55, 1);
  const p = geo.getAttribute('position') as THREE.BufferAttribute;
  const n = valueNoise2D(0x515e, 32);
  for (let v = 0; v < p.count; v++) {
    const x = p.getX(v), y = p.getY(v), z = p.getZ(v);
    const len = Math.hypot(x, y, z) || 1;
    const d = (n((x + z) * 0.8 + 3.1, (y - x) * 0.6 - 1.7) - 0.5) * 0.26;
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

/** Conifer: the props.ts pine family (trunk + two cones, tip at y = 5.9) with
 *  baked bark/foliage bands. ~110 tris. */
let coniferGeo: THREE.BufferGeometry | null = null;
function getConiferGeometry(): THREE.BufferGeometry {
  if (coniferGeo) return coniferGeo;
  const trunk = new THREE.CylinderGeometry(0.20, 0.30, 1.7, 6);
  trunk.translate(0, 0.85, 0);
  const cone1 = new THREE.ConeGeometry(1.75, 3.4, 7);
  cone1.translate(0, 2.95, 0);
  const cone2 = new THREE.ConeGeometry(1.15, 2.6, 7);
  cone2.translate(0, 4.6, 0);
  coniferGeo = mergeGeometries([trunk, cone1, cone2])!;
  tintTrunkAndCanopy(coniferGeo, 1.6, 5.9, 0x3a2b1c, 0x55402c, 0x1c3322, 0x41703a);
  coniferGeo.userData.shared = true;
  return coniferGeo;
}

/** Broadleaf: trunk + two noise-displaced sphere canopies, tip at y ≈ 5.0. */
let broadleafGeo: THREE.BufferGeometry | null = null;
function getBroadleafGeometry(): THREE.BufferGeometry {
  if (broadleafGeo) return broadleafGeo;
  const trunk = new THREE.CylinderGeometry(0.17, 0.27, 2.5, 6);
  trunk.translate(0, 1.25, 0);
  const n = valueNoise2D(0x7d1e, 32);
  const canopy = (radius: number, detail: number, tx: number, ty: number, tz: number): THREE.BufferGeometry => {
    const g = new THREE.IcosahedronGeometry(radius, detail);
    const p = g.getAttribute('position') as THREE.BufferAttribute;
    for (let v = 0; v < p.count; v++) {
      const x = p.getX(v), y = p.getY(v), z = p.getZ(v);
      const len = Math.hypot(x, y, z) || 1;
      const d = (n((x + z) * 0.55 + 7.7, (y - x) * 0.45 - 3.3) - 0.5) * radius * 0.24;
      const k = (len + d) / len;
      p.setXYZ(v, x * k, y * k, z * k);
    }
    g.computeVertexNormals();
    g.translate(tx, ty, tz);
    return g;
  };
  // trunk is indexed (Cylinder), icosahedron canopies are NOT — mergeGeometries
  // requires a consistent index attribute, so de-index the trunk first.
  broadleafGeo = mergeGeometries([
    trunk.toNonIndexed(),
    canopy(1.5, 1, 0, 3.3, 0),
    canopy(0.95, 1, 0.72, 4.05, 0.3),
  ])!;
  tintTrunkAndCanopy(broadleafGeo, 2.3, 5.0, 0x4a3626, 0x5d4834, 0x2a4526, 0x568a44);
  broadleafGeo.userData.shared = true;
  return broadleafGeo;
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

function makeTreeMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.9,
    roughnessMap: getVegWeathering(), // crevice-ish roughness break-up
    normalMap: getBarkNormal(),       // bark grain relief
    normalScale: new THREE.Vector2(0.5, 0.5),
  });
  m.userData.shared = true;
  addWindSway(m, 0.011); // trees sway least
  return m;
}

let coniferMatV: THREE.MeshStandardMaterial | null = null;
function getConiferMaterial(): THREE.MeshStandardMaterial {
  if (!coniferMatV) coniferMatV = makeTreeMaterial();
  return coniferMatV;
}

let broadleafMatV: THREE.MeshStandardMaterial | null = null;
function getBroadleafMaterial(): THREE.MeshStandardMaterial {
  if (!broadleafMatV) broadleafMatV = makeTreeMaterial();
  return broadleafMatV;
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

function speciesAsset(key: SpeciesKey): { geo: THREE.BufferGeometry; mat: THREE.Material } {
  switch (key) {
    case 'grass': return { geo: getGrassTuftGeometry(), mat: getGrassMaterial() };
    case 'bush': return { geo: getBushGeometry(), mat: getBushMaterial() };
    case 'conifer': return { geo: getConiferGeometry(), mat: getConiferMaterial() };
    case 'broadleaf': return { geo: getBroadleafGeometry(), mat: getBroadleafMaterial() };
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
        });
      }
    }
  }
  return out;
}

/** Cumulative expected-count weights per candidate for one species. */
function cumWeights(cands: Candidate[], key: SpeciesKey): { cum: Float64Array; total: number } {
  const cum = new Float64Array(cands.length);
  const cellPer100 = CELL_AREA / 100;
  let acc = 0;
  for (let j = 0; j < cands.length; j++) {
    acc += cands[j].params.vegMix[key] * cellPer100;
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
  inst: THREE.InstancedMesh, k: number, contacts: THREE.Matrix4[],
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
      _e.set(0, rnd() * Math.PI * 2, 0);
      _q.setFromEuler(_e);
      _s.set(s, s * (0.75 + rnd() * 0.4), s);
      inst.setMatrixAt(k, _m.compose(_p, _q, _s));
      setTintAroundWhite(_col, P.foliageTint, 0.62);
      _col.multiplyScalar(0.9 + rnd() * 0.2);
      inst.setColorAt(k, _col);
      _p.set(x, h + 0.02, z);
      _s.set(0.9 * s, 1, 0.9 * s);
      contacts.push(_m.clone().compose(_p, _q.identity(), _s));
      break;
    }
    case 'conifer':
    case 'broadleaf': {
      const isBroad = key === 'broadleaf';
      const [t0, t1] = P.treeScale;
      const s = THREE.MathUtils.lerp(t0, t1, rnd()) * (isBroad ? 0.95 : 1);
      _p.set(x, h - 0.15, z); // sink 0.15 — trunks stay planted through sway
      _e.set(0, rnd() * Math.PI * 2, 0);
      _q.setFromEuler(_e);
      _s.set(s, s * (0.85 + rnd() * 0.4), s);
      inst.setMatrixAt(k, _m.compose(_p, _q, _s));
      setTintAroundWhite(_col, P.foliageTint, 0.62);
      _col.multiplyScalar(0.9 + rnd() * 0.2);
      inst.setColorAt(k, _col);
      _p.set(x, h + 0.02, z);
      _s.set(1.5 * s, 1, 1.5 * s);
      contacts.push(_m.clone().compose(_p, _q.identity(), _s));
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

/**
 * One chunk of zone-driven vegetation: ≤ 5 species InstancedMeshes + 1 contact
 * decal mesh. `zoneResolver` defaults to zones.ts zoneMixAt bound to def.id.
 * Build-time only; zero per-frame cost (wind is a shared-uniform tick).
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

  const contacts: THREE.Matrix4[] = []; // trees + bushes only (grass/rock skip)
  for (const sp of SPECIES) {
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
 * densities as buildVegetationChunk. Used by the batch count table; safe to
 * call from node-driven checks.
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
  for (const sp of SPECIES) out[sp.key] = Math.round(cumWeights(cands, sp.key).total);
  return out;
}
