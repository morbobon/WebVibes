import * as THREE from 'three';
import type { TrackDef } from './trackDef';
import type { TrackSpine, ColliderSpec, ColliderBox } from './track';
import { makeTileableNormalMap } from '../render/normals';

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

// Phase 11 realism: macro colour patches. A pure height/slope gradient reads
// clay-flat from any lingering camera; world-space value noise at ~60 m scale
// gives the ground large-scale blotch the 8 m grid texture cannot carry.
// World-space hash (not chunk-local) so patches stay stable across chunks.
function hash2(ix: number, iz: number): number {
  let n = (ix * 374761329 + iz * 668265263) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  n ^= n >>> 16;
  return (n >>> 0) / 4294967295;
}
function macroPatch(x: number, z: number): number {
  const fx = x / 60, fz = z / 60;
  const ix = Math.floor(fx), iz = Math.floor(fz);
  const tx = fx - ix, tz = fz - iz;
  const sx = tx * tx * (3 - 2 * tx), sz = tz * tz * (3 - 2 * tz);
  const h00 = hash2(ix, iz), h10 = hash2(ix + 1, iz);
  const h01 = hash2(ix, iz + 1), h11 = hash2(ix + 1, iz + 1);
  const a = h00 + (h10 - h00) * sx;
  const b = h01 + (h11 - h01) * sx;
  return a + (b - a) * sz; // 0..1
}
function makeGroundTexture(): THREE.CanvasTexture {
  // Phase 10: 256 px (was 128) at the same 8 m UV tile = 32 px/m, matching
  // the road's grain density; dot count scales with area so the grain reads
  // identical, just finer (the 128 px canvas was the terrain's blurry tell).
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 256, 256);
  const rnd = mulberry32(777);
  for (let i = 0; i < 5600; i++) {
    const v = 150 + Math.floor(rnd() * 105);
    g.fillStyle = `rgba(${v},${v},${v},0.5)`;
    g.fillRect(rnd() * 256, rnd() * 256, 2, 2);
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

  const colorFor = (h: number, slope: number, x: number, z: number): void => {
    // valley scrub → rock → snow, modulated by slope (steep = rock), then
    // macro patches (phase 11): the raw gradient reads clay-flat on camera.
    const t = THREE.MathUtils.clamp(h / 70, 0, 1);
    const steep = THREE.MathUtils.clamp(slope * 1.6, 0, 1);
    const k = 0.88 + macroPatch(x, z) * 0.24;
    if (def.id === 'desert') {
      // Week 13 — sand flats grading into red-rock mesas; no snow line here.
      const sr = THREE.MathUtils.lerp(0.72, 0.56, t);
      const sg = THREE.MathUtils.lerp(0.62, 0.4, t);
      const sb = THREE.MathUtils.lerp(0.42, 0.28, t);
      colors.push(
        THREE.MathUtils.lerp(sr, 0.48, steep) * k,
        THREE.MathUtils.lerp(sg, 0.34, steep) * k * 0.99,
        THREE.MathUtils.lerp(sb, 0.26, steep) * k * 0.95,
      );
      return;
    }
    let r = THREE.MathUtils.lerp(0.16, 0.34, t);
    let g = THREE.MathUtils.lerp(0.22, 0.34, t);
    let b = THREE.MathUtils.lerp(0.14, 0.36, t);
    if (t > 0.82) { // snow line
      const sn = (t - 0.82) / 0.18;
      r = THREE.MathUtils.lerp(r, 0.72, sn);
      g = THREE.MathUtils.lerp(g, 0.75, sn);
      b = THREE.MathUtils.lerp(b, 0.8, sn);
    }
    r = THREE.MathUtils.lerp(r, 0.3, steep);
    g = THREE.MathUtils.lerp(g, 0.29, steep);
    b = THREE.MathUtils.lerp(b, 0.28, steep);
    colors.push(r * k, g * k * 0.99, b * k * 0.95);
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
      colorFor(h, slopeAt(x, z, def, lat, sm.bank), x, z);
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
    normalMap: groundNormal, normalScale: new THREE.Vector2(0.6, 0.6),
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  group.add(mesh);

  // Outer boundary wall: the strip ends at ±terrainHalfWidth and beyond it is
  // void, so an invisible tall cuboid chain seals it (operator: no way to
  // reach an edge). Cuboids, not trimesh — same narrow-phase lesson as the
  // road rails. Buried in the rising outer slope wherever terrain climbs.
  const boxes: ColliderBox[] = [];
  for (const side of [1, -1]) {
    let prev: { x: number; z: number } | null = null;
    for (let a = 0; a <= ALONG; a++) {
      const idx = Math.round(THREE.MathUtils.lerp(i0, i1, a / ALONG));
      const sm = spine.samples[idx];
      const lat = side * (HALF - 2);
      const x = sm.x + sm.sx * lat;
      const z = sm.z + sm.sz * lat;
      if (prev) {
        const dx = x - prev.x, dz = z - prev.z;
        boxes.push({
          he: [0.2, 40, Math.hypot(dx, dz) / 2 + 0.05],
          t: [(x + prev.x) / 2, 20, (z + prev.z) / 2],
          yaw: Math.atan2(dx, dz),
        });
      }
      prev = { x, z };
    }
  }

  return { group, colliders: [{ geo, surface: 'gravel' }, { boxes, surface: 'gravel' }] };
}