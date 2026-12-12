import * as THREE from 'three';
import type { TrackDef } from './trackDef';
import type { TrackSpine, ColliderSpec } from './track';
import { makeTileableNormalMap } from '../render/normals';
import { valueNoise2D, fbm as tileFbm, makeGrainTexture } from '../render/textures';
import type { Noise2D } from '../render/textures';
import { zoneMixAt } from './zones';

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

/**
 * Mountain height field (metres) at a world position, corridor-flattened.
 * `lateral` is the SIGNED offset from the spline (m); `bank` is the sample's
 * superelevation (rad). Inside the corridor the terrain follows the banked
 * road plane — parallel to the ribbon, 5 cm under the asphalt — so the road
 * never floats and its edges never become cliffs a car can wedge under
 * (TDD §4.1). Beyond corridorHalf it blends into the fBm ranges.
 */
export function heightAt(
  x: number, z: number, def: TrackDef, lateral: number, bank = 0,
): number {
  const base = fbm(x / 420, z / 420, def.seed, 4);          // broad ranges
  const ridge = Math.abs(fbm(x / 160 + 9.2, z / 160 - 4.4, def.seed + 7, 3)); // ridged detail
  // terrainAmp 0 flattens to city ground; 1 (default) is the full mountain field
  const h = ((base * 0.65 + 0.55) * 55 + ridge * 26) * (def.terrainAmp ?? 1);
  const plane = 0.02 + Math.sin(bank) * lateral - 0.05;      // road plane, skinned (deep -0.25 skin A/B-tested in phase 2 and REVERTED: it regressed the drag sweep roll 19.4°→44.3°; the ±8 curvature filter was the actual cluster fix — SOAK.md "Phase 2")
  const flat = THREE.MathUtils.smoothstep(
    Math.abs(lateral), def.corridorHalf, def.corridorHalf + 100,
  );
  // flat² keeps the near-roadside apron flat (gravel trap, not ramp): the fBm
  // ranges only rise far out, past the off-road reset boundary.
  return THREE.MathUtils.lerp(plane, h, flat * flat);
}

/** Slope magnitude (0..~1) via central differences — prop scatter rejection. */
export function slopeAt(
  x: number, z: number, def: TrackDef, lateral: number, bank = 0,
): number {
  const e = 6;
  const dx = heightAt(x + e, z, def, lateral, bank) - heightAt(x - e, z, def, lateral, bank);
  const dz = heightAt(x, z + e, def, lateral, bank) - heightAt(x, z - e, def, lateral, bank);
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

/** Two octaves of patchiness (40 m + 120 m), ±12% value multiplier. */
function macroPatch(x: number, z: number): number {
  patch40 ??= valueNoise2D(4011, 64);
  patch120 ??= valueNoise2D(8612, 64);
  // 64 lattice cells per unit: sampling at x/2560 → ~40 m cells, x/7680 → ~120 m.
  const a = tileFbm(patch40, x / 2560, z / 2560, 2) - 0.5; // ≈ ±0.5
  const b = tileFbm(patch120, x / 7680, z / 7680, 2) - 0.5;
  return (a * 0.65 + b * 0.35) * 0.24; // ≈ ±12%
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
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 128, 128);
  const rnd = mulberry32(777);
  for (let i = 0; i < 1400; i++) {
    const v = 150 + Math.floor(rnd() * 105);
    g.fillStyle = `rgba(${v},${v},${v},0.5)`;
    g.fillRect(rnd() * 128, rnd() * 128, 2, 2);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Terrain strip chunk: a ribbon-parallel heightfield patch in (along, lateral)
 * space — 8 m grid, corridor-flattened, vertex-coloured by height/slope, one
 * tiled ground texture, trimesh collider tagged gravel (TDD §4.1/§4.4).
 */
export function buildTerrainChunk(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
): { group: THREE.Group; colliders: ColliderSpec[] } {
  const group = new THREE.Group();
  const per = spine.samplesPerChunk();
  const i0 = chunkIndex * per;
  const i1 = Math.min(spine.samples.length - 1, i0 + per);
  if (i1 <= i0) return { group, colliders: [] };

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
  const colorFor = (
    h: number, slope: number, x: number, z: number, t: number, lat: number,
  ): void => {
    // valley scrub → rock → snow, modulated by slope (steep = rock), then the
    // zone palette crossfade (GREEN & GROUND: zones.ts blends groundTint along
    // the route with ±0.04 windows, loop-seam safe), macro patches (±12%) and
    // a wet-ish dirt-grime shoulder within corridorHalf + 6 m of the ribbon.
    const th = THREE.MathUtils.clamp(h / 70, 0, 1);
    const steep = THREE.MathUtils.clamp(slope * 1.6, 0, 1);
    const k = 1 + macroPatch(x, z);
    const zp = zoneMixAt(def.id, t);
    const shoulder = 1 - THREE.MathUtils.smoothstep(
      Math.abs(lat), def.corridorHalf, def.corridorHalf + 6,
    );
    const grime = 1 - 0.16 * shoulder
      * (0.72 + 0.28 * macroPatch(x * 0.5 + 31.7, z * 0.5 - 12.3));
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
    // steep = exposed rock (desert mesas stay red-rock, others go grey)
    const kr = def.id === 'desert' ? 0.48 : 0.3;
    const kg = def.id === 'desert' ? 0.34 : 0.29;
    const kb = def.id === 'desert' ? 0.26 : 0.28;
    r = THREE.MathUtils.lerp(r, kr, steep);
    g = THREE.MathUtils.lerp(g, kg, steep);
    b = THREE.MathUtils.lerp(b, kb, steep);
    colors.push(r * k * grime, g * k * 0.99 * grime, b * k * 0.95 * grime);
  };

  for (let a = 0; a <= ALONG; a++) {
    const idx = Math.round(THREE.MathUtils.lerp(i0, i1, a / ALONG));
    const sm = spine.samples[idx];
    for (let c = 0; c <= ACROSS; c++) {
      const lat = -HALF + (c / ACROSS) * HALF * 2;
      const x = sm.x + sm.sx * lat;
      const z = sm.z + sm.sz * lat;
      const h = heightAt(x, z, def, lat, sm.bank);
      positions.push(x, h, z);
      uvs.push(lat / 8, (a / ALONG) * (spine.length / 8));
      colorFor(h, slopeAt(x, z, def, lat, sm.bank), x, z, sm.t, lat);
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
  geo.setIndex(indices);
  geo.computeVertexNormals();
  // Phase 8: shared tiled normal map (lazy, module-level) — ground relief
  // under the key light; the texture survives chunk teardown (materials are
  // per-chunk, textures are not disposed with them).
  if (!groundNormal) groundNormal = makeTileableNormalMap(8611, 256, 1.0);
  const mat = new THREE.MeshStandardMaterial({
    map: groundTex, vertexColors: true, roughness: 1,
    // GREEN & GROUND: subtle grain roughness break-up (lifted to [0.84, 0.94]
    // so the ground stays matte); shared module-level texture.
    roughnessMap: getGroundRoughness(),
    normalMap: groundNormal, normalScale: new THREE.Vector2(0.6, 0.6),
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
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