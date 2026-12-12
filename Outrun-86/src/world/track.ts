import * as THREE from 'three';
import type { SurfaceId, TrackDef } from './trackDef';
import { makeTileableNormalMap } from '../render/normals';

export interface SpineSample {
  x: number; z: number;      // spline point
  tx: number; tz: number;    // unit tangent (XZ)
  sx: number; sz: number;    // unit side (XZ, perpendicular)
  bank: number;              // superelevation, rad (TDD §4.1: curvature-driven, ±12°)
  curvature: number;         // 1/m, signed (+ = left)
  t: number;                 // arc parameter 0..1
  s: number;                 // arc length from start
}

export interface ColliderBox {
  /** Half extents (x, y, z) in local space. */
  he: [number, number, number];
  /** World translation. */
  t: [number, number, number];
  /** Yaw (rad) about +Y; local +Z aligned to the segment. */
  yaw: number;
}

export interface ColliderSpec {
  geo?: THREE.BufferGeometry;
  /** Static cuboid chain (barrier walls); mutually exclusive with geo. */
  boxes?: ColliderBox[];
  surface: SurfaceId;
}

export interface ChunkAssets {
  group: THREE.Group;
  colliders: ColliderSpec[];
  /** Spline-space center of the chunk, for the behind-camera hide test. */
  centerIndex: number;
}

export type ChunkBuilder = (def: TrackDef, spine: TrackSpine, chunkIndex: number) => ChunkAssets;

// Module scratch for ChunkRing.update's cull test (zero per-frame allocations).
const ringFwd = new THREE.Vector3();

/**
 * The spline spine: resampled Catmull-Rom with arc-length table, frames and
 * curvature-driven banking (TDD §4.1). Owns surface lookup + poses; geometry
 * generation lives in the chunk builders (track/terrain/props).
 */
export class TrackSpine {
  readonly samples: SpineSample[] = [];
  readonly curve: THREE.CatmullRomCurve3;
  readonly length: number;
  readonly chunkCount: number;

  constructor(readonly def: TrackDef) {
    const pts = def.points.map(([x, z]) => new THREE.Vector3(x, 0, z));
    this.curve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.5);
    this.length = this.curve.getLength();
    const n = Math.max(64, Math.round(this.length / def.sampleSpacing));
    const p = new THREE.Vector3();
    const tan = new THREE.Vector3();
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      this.curve.getPointAt(t, p);
      this.curve.getTangentAt(t, tan);
      const len = Math.hypot(tan.x, tan.z) || 1;
      this.samples.push({
        x: p.x, z: p.z,
        tx: tan.x / len, tz: tan.z / len,
        sx: tan.z / len, sz: -tan.x / len, // perpendicular in XZ
        bank: 0, curvature: 0, t, s: t * this.length,
      });
    }
    this.computeBanking();
    this.chunkCount = Math.max(1, Math.ceil(n / Math.round(def.chunkLength / def.sampleSpacing)));
  }

  /** Signed curvature from tangent deltas, then superelevation (clamped ±maxBank). */
  private computeBanking(): void {
    const n = this.samples.length;
    const k: number[] = new Array(n).fill(0);
    for (let i = 1; i < n - 1; i++) {
      const b = this.samples[i], c = this.samples[i + 1];
      const cross = b.tx * c.tz - b.tz * c.tx;      // 2D tangent cross
      const dot = b.tx * c.tx + b.tz * c.tz;
      const seg = Math.hypot(c.x - b.x, c.z - b.z) || 1;
      k[i] = Math.atan2(cross, dot) / seg;
    }
    for (let i = 0; i < n; i++) {
      const lo = Math.max(0, i - 8), hi = Math.min(n - 1, i + 8);
      let sum = 0;
      for (let j = lo; j <= hi; j++) sum += k[j];
      const curv = sum / (hi - lo + 1);
      this.samples[i].curvature = curv;
      this.samples[i].bank = THREE.MathUtils.clamp(
        Math.atan(curv * this.def.bankK), -this.def.maxBank, this.def.maxBank,
      );
    }
  }

  get roadWidth(): number { return this.def.roadWidth; }

  /** Nearest sample index, moving-hint window with full-scan fallback. */
  nearestIndex(x: number, z: number, hint: number): number {
    const n = this.samples.length;
    const scan = (from: number, to: number): { index: number; dist: number } => {
      let best = from, bestD = Infinity;
      for (let q = from; q <= to; q++) {
        const i = THREE.MathUtils.clamp(q, 0, n - 1);
        const s = this.samples[i];
        const d = (s.x - x) * (s.x - x) + (s.z - z) * (s.z - z);
        if (d < bestD) { bestD = d; best = i; }
      }
      return { index: best, dist: bestD };
    };
    let found = scan(hint - 16, hint + 16);
    if (found.dist > 120 * 120) found = scan(0, n - 1);
    return found.index;
  }

  /** Surface + lateral offset at a world position (off-ribbon = gravel shoulder). */
  surfaceAt(x: number, z: number, hint: number): { surface: SurfaceId; lateral: number; index: number } {
    const index = this.nearestIndex(x, z, hint);
    const s = this.samples[index];
    const lateral = Math.abs((s.x - x) * s.sx + (s.z - z) * s.sz);
    let surface: SurfaceId = lateral > this.def.roadWidth / 2 + 0.6 ? 'gravel' : 'asphalt';
    for (const p of this.def.surfaces) {
      if (s.t >= p.t0 && s.t <= p.t1) { surface = p.surface; break; }
    }
    return { surface, lateral, index };
  }

  /** Pose (position + yaw) at a sample index; y is the road surface. */
  poseAt(index: number, out?: THREE.Vector3): { pos: THREE.Vector3; yaw: number } {
    const s = this.samples[THREE.MathUtils.clamp(index, 0, this.samples.length - 1)];
    const pos = out ?? new THREE.Vector3();
    pos.set(s.x, 1.0, s.z);
    return { pos, yaw: Math.atan2(-s.tx, -s.tz) };
  }

  chunkOf(index: number): number {
    const per = Math.round(this.def.chunkLength / this.def.sampleSpacing);
    return Math.floor(index / per);
  }
  samplesPerChunk(): number {
    return Math.round(this.def.chunkLength / this.def.sampleSpacing);
  }
}

// Phase 5: per-surface road BASE colours, not tints over asphalt — phase 3's
// tint multiply over the dark #3f4551 base left snow/ice/dirt reading as
// asphalt (BACKLOG #12). Each surface gets its own tiled procedural strip
// (base + speckle + edge lines + centre dashes), 0 bytes downloaded.
const ROAD_BASE: Record<SurfaceId, string> = {
  asphalt: '#4a505c', // phase 7: mid-grey albedo — #3f4551 read as a black
                      // hole ribbon against lit terrain in the operator shot
  wet: '#343b47',     // rain-slicked, darker
  gravel: '#6b5f4c',
  dirt: '#6d563e',
  snow: '#c9d3dd',    // packed snow
  ice: '#a9c8da',     // frozen-lake blue
};
/** Tiled procedural road strip per surface: dashed centre line + solid edges. */
function makeRoadTexture(surf: SurfaceId): THREE.CanvasTexture {
  // Phase 7: 256×512 (2× the old tile) with patch variation, denser aggregate
  // and wheel-path wear — the old 128×256 read as chunky billboards at speed.
  // The tile still spans ~24 m of road (vScale in buildRoadChunk); the dash
  // cycle is now 12 m (3.2 m dash / 8.8 m gap), real highway proportion.
  // Operator screenshot (2026-12-12): at 256×512 the strip carried ~21 px/m and
  // the night-rain city road read as a blurry mess. 512×1024 doubles texel
  // density; drawing happens in the old coordinate space via g.scale.
  const c = document.createElement('canvas');
  c.width = 512; c.height = 1024;
  const g = c.getContext('2d')!;
  g.scale(2, 2);
  g.fillStyle = ROAD_BASE[surf];
  g.fillRect(0, 0, 256, 512);
  const light = surf === 'snow' || surf === 'ice';
  // large-scale patch variation (repaved panels, sun fade)
  for (let i = 0; i < 26; i++) {
    const px = Math.random() * 256, py = Math.random() * 512;
    const pr = 20 + Math.random() * 60;
    const grad = g.createRadialGradient(px, py, 0, px, py, pr);
    grad.addColorStop(0, Math.random() < 0.5 ? 'rgba(0,0,0,0.10)' : 'rgba(255,255,255,0.07)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(px - pr, py - pr, pr * 2, pr * 2);
  }
  // aggregate speckle; snow/ice get light grains, asphalt-family dark ones
  for (let i = 0; i < 2600; i++) {
    const v = Math.round(light ? 200 + Math.random() * 55 : 55 + Math.random() * 70);
    const a = light ? 0.16 : 0.2;
    g.fillStyle = light ? `rgba(${v},${v + 4},${v + 8},${a})` : `rgba(${v},${v + 5},${v + 12},${a})`;
    g.fillRect(Math.random() * 256, Math.random() * 512, 2, 2);
  }
  // wheel-path wear: two darker bands under the tyre tracks (±0.85 m ≈ ±18 px
  // at 21.3 px/m across the 12 m ribbon)
  if (!light) {
    for (const wx of [110, 146]) {
      const grad = g.createLinearGradient(wx - 13, 0, wx + 13, 0);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(0.5, 'rgba(0,0,0,0.10)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grad;
      g.fillRect(wx - 13, 0, 26, 512);
    }
  }
  g.fillStyle = light ? '#eef2f6' : '#d3d8e0'; // edge lines (8 px = 0.37 m)
  g.fillRect(8, 0, 8, 512);
  g.fillRect(240, 0, 8, 512);
  g.fillStyle = light ? '#b9a24a' : '#cfa93c'; // centre dashes, 2 per 24 m tile
  for (let y = 0; y < 512; y += 256) g.fillRect(122, y, 12, 68);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8; // grazing-angle night shots were mip-blurring at 4
  return tex;
}

// Phase 3: per-surface road materials. Textures + materials cached
// module-wide and flagged `userData.shared` so chunk teardown never disposes
// them (geometry stays per-chunk, disposed normally). `def.surfaces` t-ranges
// reach both the wheel friction path (collider split in buildRoadChunk) and
// the visible ribbon.
// Phase 11 realism: 'wet' is rain-slick asphalt, not damp tarmac — 0.16 lets
// the PMREM sky env streak across the road the way a water film does (city
// neon windows read in the reflection at grazing angles). Ice keeps its own
// lower roughness; everything else stays matte.
const SURFACE_ROUGH: Record<SurfaceId, number> = {
  asphalt: 0.95, wet: 0.16, gravel: 0.98, dirt: 0.98, snow: 0.85, ice: 0.3,
};
const surfaceTexs = new Map<SurfaceId, THREE.CanvasTexture>();
const surfaceMats = new Map<SurfaceId, THREE.MeshStandardMaterial>();
const SURFACE_SEED: Record<SurfaceId, number> = {
  asphalt: 11, wet: 12, gravel: 13, dirt: 14, snow: 15, ice: 16,
};
// Phase 14: planar-reflection uniforms shared by every slick road material.
// The kit renders a half-res mirrored scene into its reflection RT; the wet
// ribbon mixes it in at grazing angles (fresnel × distance fade) so neon
// towers and lamps streak across rain-slick asphalt the way a water film
// would. Strength 0 on non-flat tracks skips the pass entirely.
export const reflectUniforms = {
  tReflect: { value: null as THREE.Texture | null },
  uReflectStrength: { value: 0 },
  // Phase 17: screen-space reflection target + strength (SSR replaces the
  // mirror pass while active; RenderKit gates the mirror accordingly).
  tSsr: { value: null as THREE.Texture | null },
  uSsrStrength: { value: 0 },
  uResolution: { value: new THREE.Vector2(1, 1) },
};
function roadMaterial(surf: SurfaceId): THREE.MeshStandardMaterial {
  let m = surfaceMats.get(surf);
  if (!m) {
    let t = surfaceTexs.get(surf);
    if (!t) { t = makeRoadTexture(surf); surfaceTexs.set(surf, t); }
    // Phase 8: tiled normal map gives the strip aggregate relief under the
    // key light (flat matte plastic was part of the "junior dev" read).
    // Phase 11: a water film flattens the aggregate (normalScale down on the
    // slick surfaces) and reflects the env (wet picks up sky/neon streaks).
    const slick = surf === 'wet' || surf === 'ice';
    const ns = slick ? 0.22 : 0.55;
    m = new THREE.MeshStandardMaterial({
      map: t, roughness: SURFACE_ROUGH[surf],
      normalMap: makeTileableNormalMap(SURFACE_SEED[surf], 256, 1.1),
      normalScale: new THREE.Vector2(ns, ns),
      envMapIntensity: surf === 'wet' ? 1.15 : 1,
    });
    if (slick) {
      // Phase 14: mirror-plan reflection mix (see reflectUniforms above).
      // Mixed before tonemapping so both sides of the mix are linear HDR:
      // the RT pass and the composer render to targets, where three skips
      // in-shader tonemapping (OutputPass owns it).
      m.onBeforeCompile = (shader) => {
        shader.uniforms.tReflect = reflectUniforms.tReflect;
        shader.uniforms.uReflectStrength = reflectUniforms.uReflectStrength;
        shader.uniforms.tSsr = reflectUniforms.tSsr;
        shader.uniforms.uSsrStrength = reflectUniforms.uSsrStrength;
        shader.uniforms.uResolution = reflectUniforms.uResolution;
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `#include <common>
varying vec3 vWPos;
uniform sampler2D tReflect;
uniform sampler2D tSsr;
uniform float uReflectStrength;
uniform float uSsrStrength;
uniform vec2 uResolution;`)
          .replace('#include <tonemapping_fragment>', `
      vec3 vdir = normalize(cameraPosition - vWPos);
      float fres = pow(1.0 - clamp(vdir.y, 0.0, 1.0), 2.0);
      float fade = 1.0 - clamp(distance(vWPos, cameraPosition) / 80.0, 0.0, 1.0);
      if (uReflectStrength > 0.001) {
        vec3 refl = texture2D(tReflect, gl_FragCoord.xy / uResolution).rgb;
        gl_FragColor.rgb = mix(gl_FragColor.rgb, refl, uReflectStrength * fade * (0.3 + 0.7 * fres));
      }
      if (uSsrStrength > 0.001) {
        // 2×2 diffusion: raw SSR hits are sharper than a microfacet water
        // film allows, so average four half-res taps (offset in SSR texel
        // space) into a soft specular before mixing.
        vec2 base = gl_FragCoord.xy / uResolution;
        vec2 so = (2.0 / uResolution);
        vec4 s0 = texture2D(tSsr, base + vec2(-so.x, -so.y));
        vec4 s1 = texture2D(tSsr, base + vec2(so.x, -so.y));
        vec4 s2 = texture2D(tSsr, base + vec2(-so.x, so.y));
        vec4 s3 = texture2D(tSsr, base + vec2(so.x, so.y));
        vec4 ssr = (s0 + s1 + s2 + s3) * 0.25;
        gl_FragColor.rgb = mix(gl_FragColor.rgb, ssr.rgb, uSsrStrength * fade * (0.3 + 0.7 * fres) * ssr.a);
      }
      #include <tonemapping_fragment>`);
      };
    }
    m.userData.shared = true;
    surfaceMats.set(surf, m);
  }
  return m;
}

// ── phase 10: roadside delineators (shared geometry/materials) ──────────────
let delineatorGeo: THREE.BufferGeometry | null = null;
function getDelineatorGeometry(): THREE.BufferGeometry {
  if (!delineatorGeo) {
    delineatorGeo = new THREE.CylinderGeometry(0.05, 0.07, 0.9, 5);
    delineatorGeo.translate(0, 0.45, 0); // base at y = 0
    delineatorGeo.userData.shared = true;
  }
  return delineatorGeo;
}
let delineatorMat: THREE.MeshStandardMaterial | null = null;
function getDelineatorMat(): THREE.MeshStandardMaterial {
  if (!delineatorMat) {
    delineatorMat = new THREE.MeshStandardMaterial({ color: 0xd9d9d2, roughness: 0.9 });
    delineatorMat.userData.shared = true;
  }
  return delineatorMat;
}
let reflectorGeo: THREE.BufferGeometry | null = null;
function getReflectorGeometry(): THREE.BufferGeometry {
  if (!reflectorGeo) {
    reflectorGeo = new THREE.BoxGeometry(0.14, 0.12, 0.08);
    reflectorGeo.userData.shared = true;
  }
  return reflectorGeo;
}
let reflectorMat: THREE.MeshStandardMaterial | null = null;
function getReflectorMat(): THREE.MeshStandardMaterial {
  if (!reflectorMat) {
    // Reflector glint: a touch over the bloom threshold so the posts twinkle
    // at night like real delineators; the threshold itself stays pinned at 1.
    reflectorMat = new THREE.MeshStandardMaterial({
      color: 0x330a06, emissive: 0xff4433, emissiveIntensity: 1.05,
    });
    reflectorMat.userData.shared = true;
  }
  return reflectorMat;
}
function instancedShared(
  group: THREE.Group, geo: THREE.BufferGeometry, mat: THREE.Material,
  mats: THREE.Matrix4[],
): void {
  if (mats.length === 0) return;
  const inst = new THREE.InstancedMesh(geo, mat, mats.length);
  mats.forEach((mm, i) => inst.setMatrixAt(i, mm));
  inst.instanceMatrix.needsUpdate = true;
  group.add(inst);
}

// Edge barrier per mood (operator, 2026-12-12: "there should be no way to
// reach an edge in a AAA game"). Shared materials, DoubleSide because the
// rail band is a bare quad strip and the camera sees it from both sides.
const BARRIER_COLORS: Record<string, number> = {
  mountains: 0x9aa0a8, highland: 0xa89f92, desert: 0xc2a678,
  nordic: 0xe8eef4, city: 0x767c86, bay: 0x8fa8b0,
};
const barrierMats = new Map<string, THREE.MeshStandardMaterial>();
function barrierMat(trackId: string): THREE.MeshStandardMaterial {
  let m = barrierMats.get(trackId);
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      color: BARRIER_COLORS[trackId] ?? 0x9aa0a8,
      roughness: 0.55, metalness: 0.35, side: THREE.DoubleSide,
    });
    m.userData.shared = true;
    barrierMats.set(trackId, m);
  }
  return m;
}

/**
 * Road ribbon chunk: banked ribbon along the spine between two samples, with
 * start/finish strips and a physics trimesh collider (TDD §4.1).
 */
export function buildRoadChunk(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
): { group: THREE.Group; colliders: ColliderSpec[] } {
  const per = spine.samplesPerChunk();
  const i0 = chunkIndex * per;
  const i1 = Math.min(spine.samples.length - 1, i0 + per);
  const group = new THREE.Group();
  if (i1 <= i0) return { group, colliders: [] };

  const segs = i1 - i0;
  const vScale = spine.length / 24; // texture tile ~every 24 m

  // Zone surface of sample i (mirrors surfaceAt's t-range scan; the ribbon is
  // on-road by definition, so no gravel-shoulder override here).
  const zoneOf = (i: number): SurfaceId => {
    const t = spine.samples[i].t;
    for (const p of def.surfaces) if (t >= p.t0 && t <= p.t1) return p.surface;
    return 'asphalt';
  };

  // Banked cross-section: side rolled around the tangent by the bank angle,
  // so the outer edge lifts (superelevation, TDD §4.1).
  const pushFrame = (arr: number[], i: number, half: number, yOff: number): void => {
    const s = spine.samples[i];
    const cb = Math.cos(s.bank), sb = Math.sin(s.bank);
    const bx = s.sx * cb, by = sb, bz = s.sz * cb;
    arr.push(
      s.x + bx * half, yOff + by * half, s.z + bz * half,
      s.x - bx * half, yOff - by * half, s.z - bz * half,
    );
  };

  // Phase 3: split the ribbon into contiguous runs of equal surface zone.
  // Each run gets its own tinted mesh + collider spec, so def.surfaces
  // reaches the wheel friction path (before: the whole chunk was one
  // 'asphalt' trimesh — snow/ice/wet/dirt zones never touched the physics).
  // Runs share the boundary frame (vertices duplicated, positions coincident);
  // UVs stay in chunk coordinates so texture phase is continuous across runs.
  // A single-zone chunk (mountains, drag, city) produces exactly the old
  // geometry — same positions, UVs, winding, one asphalt collider.
  const colliders: ColliderSpec[] = [];
  let runStart = i0;
  while (runStart < i1) {
    const surf = zoneOf(runStart);
    let runEnd = runStart + 1;
    while (runEnd < i1 && zoneOf(runEnd) === surf) runEnd++;

    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    for (let i = runStart; i <= runEnd; i++) {
      pushFrame(positions, i, def.roadWidth / 2, 0.02);
      const v = ((i - i0) / segs) * vScale;
      uvs.push(0, v, 1, v);
    }
    // Winding: L_j, R_j, L_{j+1} / R_j, R_{j+1}, L_{j+1} — normals up
    // (tangent × side = +Y; the reverse order faces down and gets culled).
    for (let j = 0; j < runEnd - runStart; j++) {
      const a = j * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, roadMaterial(surf));
    mesh.name = 'road'; // phase 14: the mirror pass hides the road itself
    mesh.receiveShadow = true;
    group.add(mesh);
    colliders.push({ geo, surface: surf });
    runStart = runEnd;
  }

  // Edge barrier: visible rail band on both road edges + a taller invisible
  // collider wall behind it, so the car can neither drive off nor jump the
  // boundary (operator, 2026-12-12). Rails follow the banking like the ribbon.
  const railPos: number[] = [];
  const railIdx: number[] = [];
  const half = def.roadWidth / 2 + 0.25;
  for (const side of [1, -1]) {
    const railBase = railPos.length / 3;
    for (let i = i0; i <= i1; i++) {
      const s = spine.samples[i];
      const cb = Math.cos(s.bank), sb = Math.sin(s.bank);
      const x = s.x + s.sx * cb * half * side;
      const z = s.z + s.sz * cb * half * side;
      const lift = sb * half * side;
      railPos.push(x, 0.35 + lift, z, x, 0.75 + lift, z);
    }
    for (let i = i0; i < i1; i++) {
      const r0 = railBase + (i - i0) * 2;
      railIdx.push(r0, r0 + 1, r0 + 2, r0 + 1, r0 + 3, r0 + 2);
    }
  }
  const railGeo = new THREE.BufferGeometry();
  railGeo.setAttribute('position', new THREE.Float32BufferAttribute(railPos, 3));
  railGeo.setIndex(railIdx);
  railGeo.computeVertexNormals();
  group.add(new THREE.Mesh(railGeo, barrierMat(def.id)));

  // Phase 10 roadside density: delineator posts with reflector caps every
  // ~24 m just outside the rail band — the classic OutRun edge cue, and the
  // density the camera lingers on at speed. Two instanced draws per chunk,
  // shared module-level geometry/materials (userData.shared).
  const postStep = Math.max(1, Math.round(24 / def.sampleSpacing));
  const postLat = half + 0.65;
  const posts: THREE.Matrix4[] = [];
  const caps: THREE.Matrix4[] = [];
  const pm = new THREE.Matrix4();
  const pq = new THREE.Quaternion();
  const ppos = new THREE.Vector3();
  const punit = new THREE.Vector3(1, 1, 1);
  const pUp = new THREE.Vector3(0, 1, 0);
  for (const side of [1, -1]) {
    for (let i = i0; i <= i1; i += postStep) {
      const s = spine.samples[i];
      const cb = Math.cos(s.bank), sb = Math.sin(s.bank);
      const lift = sb * postLat * side;
      ppos.set(s.x + s.sx * cb * postLat * side, lift, s.z + s.sz * cb * postLat * side);
      pq.setFromAxisAngle(pUp, Math.atan2(s.tx, s.tz));
      posts.push(pm.clone().compose(ppos, pq, punit));
      ppos.y = lift + 0.86;
      caps.push(pm.clone().compose(ppos, pq, punit));
    }
  }
  instancedShared(group, getDelineatorGeometry(), getDelineatorMat(), posts);
  instancedShared(group, getReflectorGeometry(), getReflectorMat(), caps);
  // Invisible wall: a chain of static cuboids, one per sample segment, NOT a
  // trimesh. Probe (2026-12-12): the trimesh wall raycast-visible but the
  // chassis cuboid slid straight through at 18 m/s — the car only rests on
  // the road because the wheel raycasts hold it; convex-vs-trimesh narrow
  // phase never caught the vertical quads. Cuboid-vs-cuboid is solid.
  const boxes: ColliderBox[] = [];
  for (const side of [1, -1]) {
    for (let i = i0; i < i1; i++) {
      const a = spine.samples[i];
      const b = spine.samples[i + 1];
      const ax = a.x + a.sx * half * side, az = a.z + a.sz * half * side;
      const bx = b.x + b.sx * half * side, bz = b.z + b.sz * half * side;
      const dx = bx - ax, dz = bz - az;
      boxes.push({
        he: [0.15, 1.05, Math.hypot(dx, dz) / 2 + 0.05],
        t: [(ax + bx) / 2, 0.55 + Math.sin(a.bank) * half * side, (az + bz) / 2],
        yaw: Math.atan2(dx, dz),
      });
    }
  }
  colliders.push({ boxes, surface: 'asphalt' });

  // start / finish strips
  const stripMat = new THREE.MeshStandardMaterial({ color: 0xd8dce4, roughness: 0.8 });
  const addStrip = (from: number, to: number): void => {
    const sp: number[] = [], su: number[] = [], si: number[] = [];
    const steps = 4;
    for (let i = 0; i <= steps; i++) {
      const idx = Math.round(THREE.MathUtils.lerp(from, to, i / steps));
      const s = spine.samples[THREE.MathUtils.clamp(idx, 0, spine.samples.length - 1)];
      const bx = s.sx * Math.cos(s.bank), by = Math.sin(s.bank), bz = s.sz * Math.cos(s.bank);
      const w = def.roadWidth / 2 - 0.8;
      sp.push(s.x + bx * w, 0.04 + by * w, s.z + bz * w, s.x - bx * w, 0.04 - by * w, s.z - bz * w);
      su.push(0, 0, 1, 0);
      if (i < steps) { const a = i * 2; si.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(su, 2));
    g.setIndex(si);
    g.computeVertexNormals();
    group.add(new THREE.Mesh(g, stripMat));
  };
  if (chunkIndex === 0) addStrip(0, 3);
  if (chunkIndex === spine.chunkCount - 1) addStrip(spine.samples.length - 4, spine.samples.length - 1);

  return { group, colliders };
}

/**
 * Chunk ring: active window of 1 behind / 5 ahead along the spline, builds
 * time-sliced (≤1 chunk per frame), tears down outside the window and hides
 * chunks behind the camera plane (TDD §4.4).
 */
export class ChunkRing<A = unknown> {
  private readonly groups = new Map<number, THREE.Group>();
  private readonly assets = new Map<number, A>();
  private queue: number[] = [];
  private carChunk = 0;

  constructor(
    private readonly spine: TrackSpine,
    private readonly scene: THREE.Scene,
    private readonly builder: ChunkBuilder,
    private readonly onAdd: (colliders: ColliderSpec[]) => A,
    private readonly onRemove: (asset: A) => void,
    private readonly camera: THREE.Camera,
  ) {}

  get activeCount(): number { return this.groups.size; }
  get queuedCount(): number { return this.queue.length; }

  update(): void {
    // Window sized to fog, not to a draw budget: fog far is 900 m and a chunk
    // is 256 m, so chunks past ~768 m ahead are invisible anyway — ahead 3 plus
    // the car's own chunk covers everything the fog reveals. The earlier ≤90
    // draw-call cap that motivated this trim was retired 2026-12-12 (TDD §3.9,
    // mid-range PC band); the window stays because the extra margin was
    // visually dead, not because of budget.
    const back = 1, ahead = 3;
    const lo = Math.max(0, this.carChunk - back);
    const hi = Math.min(this.spine.chunkCount - 1, this.carChunk + ahead);

    // queue missing chunks in distance order
    const wanted: number[] = [];
    for (let c = lo; c <= hi; c++) if (!this.groups.has(c) && !this.queue.includes(c)) wanted.push(c);
    wanted.sort((a, b) => Math.abs(a - this.carChunk) - Math.abs(b - this.carChunk));
    this.queue.push(...wanted);

    // teardown outside the window
    for (const c of [...this.groups.keys()]) {
      if (c < lo || c > hi) this.dispose(c);
    }
    this.queue = this.queue.filter(c => c >= lo && c <= hi);

    // build one chunk per frame (amortised ≤ 8 ms/frame, TDD §4.4)
    const next = this.queue.shift();
    if (next !== undefined) {
      const assets = this.builder(this.spine.def, this.spine, next);
      this.groups.set(next, assets.group);
      this.assets.set(next, this.onAdd(assets.colliders));
      this.scene.add(assets.group);
    }

    // Explicit hide for chunks fully behind the camera plane. Two guards:
    //  - test the chunk's FAR edge, not its start: a chunk spans 256 m, so
    //    keying off the start hides the whole chunk (road + ground under the
    //    car) once the car is ~56 m into it — invisible asphalt;
    //  - never hide a chunk at or ahead of the car's chunk, so a forward
    //    ribbon whose far edge wraps behind the camera plane on a hairpin
    //    can't blank out while still in view. Only the trailing chunk culls.
    const camPos = this.camera.position;
    this.camera.getWorldDirection(ringFwd);
    for (const [c, group] of this.groups) {
      if (c >= this.carChunk) { group.visible = true; continue; }
      const endIdx = Math.min(this.spine.samples.length - 1, (c + 1) * this.spine.samplesPerChunk());
      const s = this.spine.samples[endIdx];
      const dx = s.x - camPos.x, dz = s.z - camPos.z;
      group.visible = dx * ringFwd.x + dz * ringFwd.z > -40;
    }
  }

  setCarIndex(index: number): void {
    this.carChunk = this.spine.chunkOf(index);
  }

  /** Tear down every chunk + collider (track switch / mode teardown). */
  disposeAll(): void {
    for (const c of [...this.groups.keys()]) this.dispose(c);
    this.queue.length = 0;
  }

  private dispose(c: number): void {
    const group = this.groups.get(c);
    if (!group) return;
    const asset = this.assets.get(c);
    if (asset !== undefined) this.onRemove(asset);
    this.assets.delete(c);
    this.groups.delete(c);
    this.scene.remove(group);
    group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry && !m.geometry.userData.shared) m.geometry.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      const kill = (mm: THREE.Material): void => { if (!mm.userData.shared) mm.dispose(); };
      if (Array.isArray(mat)) mat.forEach(kill);
      else if (mat) kill(mat);
    });
  }
}