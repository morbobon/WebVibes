import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { TrackDef } from './trackDef';
import type { TrackSpine } from './track';
import { heightAt, mulberry32 } from './terrain';
import { getProp } from './propAssets';
import { buildOceanChunk } from '../render/shaders/ocean';
import { makePoolMaterial } from './lightPool';

// Week 8 — seaside dressing for "The Bay" (TDD §4.2): the animated ocean slice
// on the +lateral side, painted cross-card palms on the land side and the
// sea-side promenade strip, warm boardwalk light pools along the promenade
// edge, and a few dune-grass clumps. Parallels cityProps: seeded mulberry32
// per chunk, scatter in (along, lateral) spline space, module-level shared
// geometries/materials/textures flagged userData.shared so chunk teardown
// never disposes them. Zero per-frame cost — the ocean's only animation is
// the shared material's uTime, ticked by updateOcean() in main.
//
// Bloom rule (TDD §3.1): the pools are additive radial-falloff quads (shared
// lightPool FX) — they tint the promenade without crossing the pinned 1.0
// threshold; nothing else on this track exceeds 1.

// ── shared palm assets ───────────────────────────────────────────────────────
// ONE 128×128 canvas paints trunk + fronds for every palm; the cross-card is
// two intersecting quads sharing it, alpha-tested (cheap, no sort needed).
let palmTex: THREE.CanvasTexture | null = null;
function getPalmTexture(): THREE.CanvasTexture {
  if (palmTex) return palmTex;
  const c = document.createElement('canvas');
  c.width = 128; c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 128);
  const rnd = mulberry32(90210); // fixed seed: every palm card is identical

  // trunk: tapered, slightly leaning, banded
  ctx.strokeStyle = '#6d4c33';
  ctx.lineWidth = 9;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(64, 126);
  ctx.quadraticCurveTo(60, 84, 66, 46);
  ctx.stroke();
  ctx.strokeStyle = '#57402a';
  ctx.lineWidth = 2;
  for (let i = 0; i < 7; i++) { // trunk rings
    const y = 118 - i * 11;
    ctx.beginPath();
    ctx.moveTo(58 - i * 0.4, y);
    ctx.lineTo(70 - i * 0.4, y - 2);
    ctx.stroke();
  }

  // fronds: eight drooping arcs fanning from the crown
  const cx = 66, cy = 44;
  for (let i = 0; i < 8; i++) {
    const ang = -Math.PI * 0.95 + (i / 7) * Math.PI * 0.9; // fan upward/outward
    const len = 40 + rnd() * 14;
    const ex = cx + Math.cos(ang) * len;
    const ey = cy + Math.sin(ang) * len * 0.55 + 14; // droop
    ctx.strokeStyle = i % 2 === 0 ? '#2e6b34' : '#3d7d3a';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.quadraticCurveTo(
      cx + Math.cos(ang) * len * 0.5,
      cy + Math.sin(ang) * len * 0.4 - 8,
      ex, ey,
    );
    ctx.stroke();
    // leaflets: short strokes along the frond
    ctx.lineWidth = 2;
    for (let j = 1; j <= 5; j++) {
      const t = j / 6;
      const px = cx + (ex - cx) * t;
      const py = cy + (ey - cy) * t - Math.sin(t * Math.PI) * 6;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + Math.cos(ang + 1.2) * 7, py + Math.sin(ang + 1.2) * 7 + 3);
      ctx.moveTo(px, py);
      ctx.lineTo(px + Math.cos(ang - 1.2) * 7, py + Math.sin(ang - 1.2) * 7 + 3);
      ctx.stroke();
    }
  }

  palmTex = new THREE.CanvasTexture(c);
  palmTex.colorSpace = THREE.SRGBColorSpace;
  palmTex.userData.shared = true; // module-level: chunk teardown must not dispose
  return palmTex;
}

// Cross-card: two quads at 90°, base at y = 0, ~7 m tall, ~5 m wide.
let palmCardGeo: THREE.BufferGeometry | null = null;
function getPalmCardGeometry(): THREE.BufferGeometry {
  if (palmCardGeo) return palmCardGeo;
  const H = 7, W = 5;
  const a = new THREE.PlaneGeometry(W, H);
  a.translate(0, H / 2, 0);
  const b = a.clone();
  b.rotateY(Math.PI / 2);
  palmCardGeo = mergeGeometries([a, b])!;
  palmCardGeo.userData.shared = true;
  return palmCardGeo;
}

// Separate instanced trunk cylinder (brown), base at y = 0.
let palmTrunkGeo: THREE.BufferGeometry | null = null;
function getPalmTrunkGeometry(): THREE.BufferGeometry {
  if (palmTrunkGeo) return palmTrunkGeo;
  palmTrunkGeo = new THREE.CylinderGeometry(0.14, 0.24, 6.4, 6);
  palmTrunkGeo.translate(0, 3.2, 0); // base at y = 0
  palmTrunkGeo.userData.shared = true;
  return palmTrunkGeo;
}

let palmCardMat: THREE.MeshStandardMaterial | null = null;
function getPalmCardMaterial(): THREE.MeshStandardMaterial {
  if (palmCardMat) return palmCardMat;
  palmCardMat = new THREE.MeshStandardMaterial({
    map: getPalmTexture(),
    alphaTest: 0.5, // cheap cutout — no transparency sort, no depthWrite fight
    side: THREE.DoubleSide,
    roughness: 1,
  });
  palmCardMat.userData.shared = true;
  return palmCardMat;
}

const palmTrunkMat = new THREE.MeshStandardMaterial({ color: 0x6d4c33, roughness: 1 });
palmTrunkMat.userData.shared = true;

// ── shared boardwalk light-pool assets ───────────────────────────────────────
let poolGeo: THREE.BufferGeometry | null = null;
function getPoolGeometry(): THREE.BufferGeometry {
  if (poolGeo) return poolGeo;
  poolGeo = new THREE.CircleGeometry(1.6, 20);
  poolGeo.rotateX(-Math.PI / 2); // lie flat, normal up
  poolGeo.userData.shared = true;
  return poolGeo;
}

// Phase 11: radial additive falloff from the shared light-pool FX — the
// opaque emissive disc read as a flat cream sticker in screenshot review.
const poolMat = makePoolMaterial(0xffb46b, 0.6);

// ── shared dune-grass assets ─────────────────────────────────────────────────
let grassGeo: THREE.BufferGeometry | null = null;
function getGrassGeometry(): THREE.BufferGeometry {
  if (grassGeo) return grassGeo;
  grassGeo = new THREE.ConeGeometry(0.5, 0.9, 5);
  grassGeo.translate(0, 0.45, 0);
  grassGeo.userData.shared = true;
  return grassGeo;
}

const grassMat = new THREE.MeshStandardMaterial({ color: 0xb9a06a, roughness: 1 });
grassMat.userData.shared = true;

/**
 * One 256 m chunk of seaside dressing in (along, lateral) spline space: the
 * ocean slice on the +lateral side, palms on the land side and the promenade
 * strip, boardwalk light pools at ~30 m spacing, dune grass on the beach
 * shoulder (TDD §4.2). Build-time only; zero per-frame cost.
 */
export function buildBayPropsChunk(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
): { group: THREE.Group } {
  const group = new THREE.Group();
  const per = spine.samplesPerChunk();
  const i0 = chunkIndex * per;
  const i1 = Math.min(spine.samples.length - 1, i0 + per);
  if (i1 <= i0) return { group };

  // 1 — ocean slice (+lateral side; shared material, per-chunk geometry)
  group.add(buildOceanChunk(def, spine, chunkIndex).group);

  const rnd = mulberry32(def.seed + chunkIndex * 7919);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();

  const instanced = (
    geo: THREE.BufferGeometry, mat: THREE.Material, mats: THREE.Matrix4[],
    castShadow: boolean,
  ): void => {
    if (mats.length === 0) return;
    const inst = new THREE.InstancedMesh(geo, mat, mats.length);
    mats.forEach((mm, i) => inst.setMatrixAt(i, mm));
    inst.castShadow = castShadow;
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  };

  // 2 — palms: land side (−lateral, outside corridor) + sea-side promenade
  const cards: THREE.Matrix4[] = [];
  const trunks: THREE.Matrix4[] = [];
  const PALMS = 10 + Math.floor(rnd() * 5); // 10–14 per chunk
  for (let k = 0; k < PALMS; k++) {
    const onPromenade = rnd() < 0.3; // a few straggle onto the sea-side strip
    const idx = Math.floor(THREE.MathUtils.lerp(i0, i1, rnd()));
    const sm = spine.samples[idx];
    const lat = onPromenade
      ? THREE.MathUtils.lerp(def.roadWidth / 2 + 4, def.terrainHalfWidth - 10, rnd())
      : -THREE.MathUtils.lerp(
          def.corridorHalf + 5,
          Math.max(def.corridorHalf + 6, def.terrainHalfWidth - 8),
          rnd(),
        );
    const x = sm.x + sm.sx * lat;
    const z = sm.z + sm.sz * lat;
    const y = heightAt(x, z, def, lat, sm.bank) - 0.1;
    const scale = 0.8 + rnd() * 0.5;
    q.setFromAxisAngle(up, rnd() * Math.PI * 2);
    pos.set(x, y, z);
    scl.set(scale, scale * (0.9 + rnd() * 0.3), scale);
    cards.push(m.clone().compose(pos, q, scl));
    trunks.push(m.clone().compose(pos, q, scl));
  }
  instanced(getPalmCardGeometry(), getPalmCardMaterial(), cards, true);
  instanced(getPalmTrunkGeometry(), palmTrunkMat, trunks, true);

  // 3 — boardwalk light pools: warm emissive discs on the promenade edge,
  //     ~30 m spacing, seeded subset (some slots skipped)
  const poolStep = Math.max(1, Math.round(30 / def.sampleSpacing));
  const poolLat = def.roadWidth / 2 + 3; // promenade edge, sea side
  const pools: THREE.Matrix4[] = [];
  for (let i = i0; i <= i1; i += poolStep) {
    if (rnd() < 0.25) continue; // seeded subset — gaps read as lamp spacing
    const sm = spine.samples[i];
    const x = sm.x + sm.sx * poolLat;
    const z = sm.z + sm.sz * poolLat;
    const y = heightAt(x, z, def, poolLat, sm.bank) + 0.06; // just above ground
    pos.set(x, y, z);
    q.setFromAxisAngle(up, Math.atan2(sm.tx, sm.tz));
    const s = 0.85 + rnd() * 0.3;
    scl.set(s, 1, s);
    pools.push(m.clone().compose(pos, q, scl));
  }
  instanced(getPoolGeometry(), poolMat, pools, false);

  // 4 — dune grass: small sandy cones on the beach shoulder (sea side,
  //     between promenade and water edge)
  const clumps: THREE.Matrix4[] = [];
  const CLUMPS = 14;
  for (let k = 0; k < CLUMPS; k++) {
    const idx = Math.floor(THREE.MathUtils.lerp(i0, i1, rnd()));
    const sm = spine.samples[idx];
    const lat = THREE.MathUtils.lerp(def.terrainHalfWidth - 14, def.terrainHalfWidth - 2, rnd());
    const x = sm.x + sm.sx * lat;
    const z = sm.z + sm.sz * lat;
    const y = heightAt(x, z, def, lat, sm.bank) - 0.05;
    q.setFromAxisAngle(up, rnd() * Math.PI * 2);
    pos.set(x, y, z);
    const s = 0.6 + rnd() * 0.8;
    scl.set(s, s * (0.7 + rnd() * 0.6), s);
    clumps.push(m.clone().compose(pos, q, scl));
  }
  const grass = getProp('grass');
  instanced(grass?.geo ?? getGrassGeometry(), grass?.mat ?? grassMat, clumps, false);

  return { group };
}
