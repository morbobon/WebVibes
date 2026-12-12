import * as THREE from 'three';
import type { TrackDef } from './trackDef';
import type { TrackSpine } from './track';
import { heightAt, mulberry32 } from './terrain';
import { weatherSurface } from './props';

// Highland Rally roadside dressing for the "Highland Rally" track (TDD §4.2):
// hay bales, hedgerow cards, wooden fences, barn-ish farm props and crates —
// overcast-gold farmland scatter. Parallels cityProps.ts/props.ts: seeded
// mulberry32 per chunk, scatter in (along, lateral) spline space, rejection
// sampling outside the road corridor, module-level shared geometries/materials
// flagged userData.shared so chunk teardown never disposes them. Nothing is
// emissive here (all ≤ 1, TDD §3.1); drift dust sheets are intentionally
// skipped — the dust haze lives in the fog/mood pass, not geometry.

// ── shared hay-bale asset (cylinder lying on its side) ──────────────────────
let baleGeo: THREE.BufferGeometry | null = null;
function getBaleGeometry(): THREE.BufferGeometry {
  if (baleGeo) return baleGeo;
  // axis along +X so yaw-rotated instances read as bales rolled across fields
  baleGeo = new THREE.CylinderGeometry(0.9, 0.9, 1.6, 10);
  baleGeo.rotateZ(Math.PI / 2);
  baleGeo.userData.shared = true; // module-level: chunk teardown must not dispose
  return baleGeo;
}

const baleMat = new THREE.MeshStandardMaterial({ color: 0xc9a24a, roughness: 1 });

// ── shared hedgerow asset (long thin card, base at y = 0) ───────────────────
let hedgeGeo: THREE.BufferGeometry | null = null;
function getHedgeGeometry(): THREE.BufferGeometry {
  if (hedgeGeo) return hedgeGeo;
  hedgeGeo = new THREE.BoxGeometry(1, 1, 1);
  hedgeGeo.translate(0, 0.5, 0); // scale = (thickness, height, length)
  hedgeGeo.userData.shared = true;
  return hedgeGeo;
}

const hedgeMat = new THREE.MeshStandardMaterial({ color: 0x24401f, roughness: 1 });

// ── shared fence assets (post base at y = 0; rail centred) ──────────────────
let postGeo: THREE.BufferGeometry | null = null;
function getPostGeometry(): THREE.BufferGeometry {
  if (postGeo) return postGeo;
  postGeo = new THREE.BoxGeometry(0.12, 1.1, 0.12);
  postGeo.translate(0, 0.55, 0);
  postGeo.userData.shared = true;
  return postGeo;
}

let railGeo: THREE.BufferGeometry | null = null;
function getRailGeometry(): THREE.BufferGeometry {
  if (railGeo) return railGeo;
  railGeo = new THREE.BoxGeometry(1, 1, 1); // scaled to (0.08, 0.14, run length)
  railGeo.userData.shared = true;
  return railGeo;
}

const woodMat = new THREE.MeshStandardMaterial({ color: 0x6b4a2f, roughness: 0.95 });
woodMat.userData.shared = true;

// ── shared farm-prop assets (barn walls + roof, crate) ──────────────────────
let wallGeo: THREE.BufferGeometry | null = null;
function getWallGeometry(): THREE.BufferGeometry {
  if (wallGeo) return wallGeo;
  wallGeo = new THREE.BoxGeometry(1, 1, 1);
  wallGeo.translate(0, 0.5, 0); // base at y = 0, scale = (w, h, d)
  wallGeo.userData.shared = true;
  return wallGeo;
}

let roofGeo: THREE.BufferGeometry | null = null;
function getRoofGeometry(): THREE.BufferGeometry {
  if (roofGeo) return roofGeo;
  // 4-sided cone = pyramid roof; base radius 1 so scale (w, h, d) spans the walls
  roofGeo = new THREE.ConeGeometry(1, 1, 4);
  roofGeo.rotateY(Math.PI / 4); // edges align with the wall box
  roofGeo.userData.shared = true;
  return roofGeo;
}

let crateGeo: THREE.BufferGeometry | null = null;
function getCrateGeometry(): THREE.BufferGeometry {
  if (crateGeo) return crateGeo;
  crateGeo = new THREE.BoxGeometry(0.8, 0.8, 0.8);
  crateGeo.translate(0, 0.4, 0);
  crateGeo.userData.shared = true;
  return crateGeo;
}

const wallMat = new THREE.MeshStandardMaterial({ color: 0xb9a58a, roughness: 0.95 });
const roofMat = new THREE.MeshStandardMaterial({ color: 0x7a2e2e, roughness: 0.9 });
const crateMat = new THREE.MeshStandardMaterial({ color: 0x8a6a42, roughness: 0.95 });
wallMat.userData.shared = true;
roofMat.userData.shared = true;
crateMat.userData.shared = true;
// GREEN & GROUND: weathering kit on the farm buildings/props — wall grime on
// the lower ~60% (local y 0.3–0.6 of the unit box), roof dirt at the eaves
// only (cone local y −0.5–0.5, band −0.5–0.05), crates and fence wood lightly.
weatherSurface(wallMat, { repeat: [2, 2], strength: 0.5, tint: 0x6b5a45, dirtBand: [0.3, 0.6] });
weatherSurface(roofMat, { repeat: [2, 2], strength: 0.4, tint: 0x4a4038, dirtBand: [-0.5, 0.05] });
weatherSurface(crateMat, { repeat: [1, 1], strength: 0.45, tint: 0x5f4c33, dirtBand: [0.08, 0.45] });
weatherSurface(woodMat, { repeat: [1, 1], strength: 0.4, tint: 0x57452e, dirtBand: [0.15, 0.55] });

/**
 * One 256 m chunk of Highland Rally farmland dressing in (along, lateral)
 * spline space: hay bales, hedgerow runs, fence lines, barns + crates (TDD
 * §4.2). Build-time only; zero per-frame cost; nothing inside the corridor.
 */
export function buildHighlandPropsChunk(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
): { group: THREE.Group } {
  const group = new THREE.Group();
  const i0 = chunkIndex * spine.samplesPerChunk();
  const i1 = Math.min(spine.samples.length - 1, i0 + spine.samplesPerChunk());
  if (i1 <= i0) return { group };

  const rnd = mulberry32(def.seed + chunkIndex * 7919);
  const up = new THREE.Vector3(0, 1, 0);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const eul = new THREE.Euler();

  const instanced = (
    geo: THREE.BufferGeometry, mat: THREE.Material, mats: THREE.Matrix4[],
  ): void => {
    if (mats.length === 0) return;
    const inst = new THREE.InstancedMesh(geo, mat, mats.length);
    mats.forEach((mm, i) => inst.setMatrixAt(i, mm));
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  };

  // ── hay bales: rolled cylinders scattered outside the corridor ────────────
  const bales: THREE.Matrix4[] = [];
  // GREEN & GROUND: count raised ×2.3 (one instanced draw, unchanged).
  const baleCount = 14 + Math.floor(rnd() * 9); // 14–22 per chunk
  for (let k = 0; k < baleCount; k++) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const idx = Math.floor(THREE.MathUtils.lerp(i0, i1, rnd()));
      const side = rnd() < 0.5 ? -1 : 1;
      const lat = side * THREE.MathUtils.lerp(def.corridorHalf + 4, def.terrainHalfWidth - 6, rnd());
      const sm = spine.samples[idx];
      const x = sm.x + sm.sx * lat;
      const z = sm.z + sm.sz * lat;
      pos.set(x, heightAt(x, z, def, lat, sm.bank) + 0.75, z); // r 0.9, sunk a touch
      eul.set(0, Math.atan2(sm.tx, sm.tz) + (rnd() - 0.5) * 0.6, 0);
      q.setFromEuler(eul);
      const s = THREE.MathUtils.lerp(0.85, 1.15, rnd());
      scl.set(s, s, s);
      bales.push(m.clone().compose(pos, q, scl));
      break;
    }
  }
  instanced(getBaleGeometry(), baleMat, bales);

  // ── hedgerow cards: seeded runs parallel to the road at ~corridorHalf + 6 ─
  // GREEN & GROUND: runs start earlier and gap tighter (denser hedgerow
  // country; still one instanced draw).
  const hedges: THREE.Matrix4[] = [];
  for (const side of [1, -1]) {
    let i = i0 + Math.floor(rnd() * 8);
    while (i < i1) {
      const len = THREE.MathUtils.lerp(12, 30, rnd());
      const endIdx = Math.min(i1, i + Math.max(1, Math.round(len / def.sampleSpacing)));
      const midIdx = Math.floor((i + endIdx) / 2);
      const sm = spine.samples[midIdx];
      const lat = side * (def.corridorHalf + 6);
      const x = sm.x + sm.sx * lat;
      const z = sm.z + sm.sz * lat;
      pos.set(x, heightAt(x, z, def, lat, sm.bank) - 0.1, z);
      q.setFromAxisAngle(up, Math.atan2(sm.tx, sm.tz));
      scl.set(0.8, 1.6, (endIdx - i) * def.sampleSpacing);
      hedges.push(m.clone().compose(pos, q, scl));
      i = endIdx + 1 + Math.floor(rnd() * 4); // gap between runs
    }
  }
  instanced(getHedgeGeometry(), hedgeMat, hedges);

  // ── wooden fences: posts every ~3 m + one long rail per seeded run ────────
  const posts: THREE.Matrix4[] = [];
  const rails: THREE.Matrix4[] = [];
  for (const side of [1, -1]) {
    if (rnd() < 0.35) continue; // not every chunk gets a fence on both sides
    const lat = side * THREE.MathUtils.lerp(def.corridorHalf + 10, def.corridorHalf + 20, rnd());
    const startIdx = i0 + Math.floor(rnd() * 20);
    const endIdx = Math.min(i1, startIdx + Math.round(THREE.MathUtils.lerp(60, 160, rnd()) / def.sampleSpacing));
    const step = Math.max(1, Math.round(3 / def.sampleSpacing));
    let prev: { x: number; z: number } | null = null;
    for (let i = startIdx; i <= endIdx; i += step) {
      const sm = spine.samples[i];
      const x = sm.x + sm.sx * lat;
      const z = sm.z + sm.sz * lat;
      const y = heightAt(x, z, def, lat, sm.bank);
      const prevSm = spine.samples[Math.max(i0, i - step)];
      q.setFromAxisAngle(up, Math.atan2(sm.x - prevSm.x, sm.z - prevSm.z));
      pos.set(x, y - 0.05, z);
      scl.set(1, 1, 1);
      posts.push(m.clone().compose(pos, q, scl));
      if (prev) {
        // rail spans the previous post → this post
        const mx = (prev.x + x) / 2, mz = (prev.z + z) / 2;
        const my = (heightAt(prev.x, prev.z, def, lat, sm.bank) + y) / 2;
        const segLen = Math.hypot(x - prev.x, z - prev.z);
        pos.set(mx, my + 0.75, mz);
        q.setFromAxisAngle(up, Math.atan2(x - prev.x, z - prev.z));
        scl.set(0.08, 0.14, segLen);
        rails.push(m.clone().compose(pos, q, scl));
      }
      prev = { x, z };
    }
  }
  instanced(getPostGeometry(), woodMat, posts);
  instanced(getRailGeometry(), woodMat, rails);

  // ── farm props: 1–2 barns well outside the corridor + crates by the doors ─
  const barnCount = 1 + (rnd() < 0.5 ? 1 : 0);
  for (let k = 0; k < barnCount; k++) {
    const side = rnd() < 0.5 ? -1 : 1;
    const w = THREE.MathUtils.lerp(9, 14, rnd());
    const d = THREE.MathUtils.lerp(7, 11, rnd());
    const h = THREE.MathUtils.lerp(4, 6, rnd());
    const halfDiag = Math.hypot(w, d) / 2;
    const minLat = def.corridorHalf + 25 + halfDiag;
    const maxLat = Math.max(minLat + 1, def.terrainHalfWidth - 12);
    const lat = side * THREE.MathUtils.lerp(minLat, maxLat, rnd());
    const idx = Math.floor(THREE.MathUtils.lerp(i0, i1, rnd()));
    const sm = spine.samples[idx];
    const x = sm.x + sm.sx * lat;
    const z = sm.z + sm.sz * lat;
    const yaw = Math.atan2(sm.tx, sm.tz) + THREE.MathUtils.lerp(-0.3, 0.3, rnd());
    const y = heightAt(x, z, def, lat, sm.bank) - 0.2;
    // walls
    const wall = new THREE.Mesh(getWallGeometry(), wallMat);
    wall.position.set(x, y, z);
    wall.rotation.y = yaw;
    wall.scale.set(w, h, d);
    group.add(wall);
    // pyramid roof, overhanging the walls a touch
    const roof = new THREE.Mesh(getRoofGeometry(), roofMat);
    roof.position.set(x, y + h, z);
    roof.rotation.y = yaw;
    roof.scale.set(w * 0.75, THREE.MathUtils.lerp(2.5, 4, rnd()), d * 0.75);
    group.add(roof);
    // crates scattered near the barn door side
    const crateCount = 2 + Math.floor(rnd() * 3);
    for (let c = 0; c < crateCount; c++) {
      const cx = x + (rnd() - 0.5) * (w + 6);
      const cz = z + (rnd() - 0.5) * (d + 6);
      const crate = new THREE.Mesh(getCrateGeometry(), crateMat);
      crate.position.set(cx, heightAt(cx, cz, def, lat, sm.bank) - 0.05, cz);
      crate.rotation.y = rnd() * Math.PI * 2;
      group.add(crate);
    }
  }

  return { group };
}
