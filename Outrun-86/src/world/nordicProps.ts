import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { TrackDef } from './trackDef';
import type { TrackSpine } from './track';
import { heightAt, mulberry32 } from './terrain';
import { getProp } from './propAssets';
import { weatherSurface } from './props';

// Nordic Winter Pass roadside dressing for the "Nordic Winter Pass" track
// (TDD §4.2): snow-laden pines, an ice-crack frozen-lake plane on the
// +lateral side, frozen-harbor dock posts + beached boats, and rock outcrops
// poking through the snow. Parallels props.ts/cityProps.ts: seeded mulberry32
// per chunk, scatter in (along, lateral) spline space, ONE shared geometry /
// material / canvas texture per asset flagged userData.shared so chunk
// teardown never disposes them. Nothing is emissive (all ≤ 1, TDD §3.1) — the
// ice sheen comes from low roughness, not glow.

// ── shared snow-pine assets (trunk + two cones, props.ts silhouette) ────────
let pineGeo: THREE.BufferGeometry | null = null;
function getPineGeometry(): THREE.BufferGeometry {
  if (pineGeo) return pineGeo;
  const trunk = new THREE.CylinderGeometry(0.22, 0.3, 1.6, 6);
  trunk.translate(0, 0.8, 0);
  const cone1 = new THREE.ConeGeometry(1.7, 3.4, 7);
  cone1.translate(0, 2.9, 0);
  const cone2 = new THREE.ConeGeometry(1.15, 2.6, 7);
  cone2.translate(0, 4.4, 0);
  pineGeo = mergeGeometries([trunk, cone1, cone2])!;
  pineGeo.userData.shared = true; // module-level: chunk teardown must not dispose
  return pineGeo;
}

let trunkGeo: THREE.BufferGeometry | null = null;
function getTrunkGeometry(): THREE.BufferGeometry {
  if (trunkGeo) return trunkGeo;
  trunkGeo = new THREE.CylinderGeometry(0.22, 0.3, 1.6, 6);
  trunkGeo.translate(0, 0.8, 0);
  trunkGeo.userData.shared = true;
  return trunkGeo;
}

const snowPineMat = new THREE.MeshStandardMaterial({ color: 0xdfe9f4, roughness: 1 });
const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4a3626, roughness: 1 });
snowPineMat.userData.shared = true;
trunkMat.userData.shared = true;

// ── shared ice-crack lake texture (ONE canvas for every chunk slice) ────────
let iceTex: THREE.CanvasTexture | null = null;
function getIceTexture(): THREE.CanvasTexture {
  if (iceTex) return iceTex;
  const c = document.createElement('canvas');
  c.width = 256; c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#b8c8d6'; // pale blue-grey ice
  g.fillRect(0, 0, 256, 256);
  const rnd = mulberry32(9111); // fixed seed: identical ice everywhere
  // mottled patches for depth
  for (let i = 0; i < 260; i++) {
    const v = 165 + Math.floor(rnd() * 45);
    g.fillStyle = `rgba(${v},${v + 8},${v + 16},0.35)`;
    g.beginPath();
    g.arc(rnd() * 256, rnd() * 256, 4 + rnd() * 18, 0, Math.PI * 2);
    g.fill();
  }
  // darker crack polylines
  g.strokeStyle = '#5d7285';
  for (let i = 0; i < 26; i++) {
    g.lineWidth = 0.6 + rnd() * 1.4;
    g.globalAlpha = 0.5 + rnd() * 0.5;
    let x = rnd() * 256, y = rnd() * 256;
    g.beginPath();
    g.moveTo(x, y);
    const segs = 3 + Math.floor(rnd() * 5);
    for (let s = 0; s < segs; s++) {
      x += (rnd() - 0.5) * 90;
      y += (rnd() - 0.5) * 90;
      g.lineTo(x, y);
    }
    g.stroke();
  }
  g.globalAlpha = 1;
  iceTex = new THREE.CanvasTexture(c);
  iceTex.wrapS = iceTex.wrapT = THREE.RepeatWrapping;
  iceTex.colorSpace = THREE.SRGBColorSpace;
  iceTex.userData.shared = true; // module-level: chunk teardown must not dispose
  return iceTex;
}

let iceMat: THREE.MeshStandardMaterial | null = null;
function getIceMaterial(): THREE.MeshStandardMaterial {
  if (iceMat) return iceMat;
  // slick sheen from low roughness — NO emissive (TDD §3.1)
  iceMat = new THREE.MeshStandardMaterial({
    map: getIceTexture(),
    color: 0xcfdce8,
    roughness: 0.25,
    metalness: 0.1,
  });
  iceMat.userData.shared = true;
  return iceMat;
}

// ── shared frozen-harbor assets (dock post, beached boat hull) ──────────────
let dockPostGeo: THREE.BufferGeometry | null = null;
function getDockPostGeometry(): THREE.BufferGeometry {
  if (dockPostGeo) return dockPostGeo;
  dockPostGeo = new THREE.CylinderGeometry(0.14, 0.18, 2.2, 6);
  dockPostGeo.translate(0, 1.1, 0); // base at y = 0
  dockPostGeo.userData.shared = true;
  return dockPostGeo;
}

let boatGeo: THREE.BufferGeometry | null = null;
function getBoatGeometry(): THREE.BufferGeometry {
  if (boatGeo) return boatGeo;
  // tapered box hull: narrow the bow (+Z) and lift the keel slightly
  const hull = new THREE.BoxGeometry(1, 1, 1, 1, 1, 2);
  const p = hull.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const z = p.getZ(i);
    if (z > 0) { // bow half: taper toward the tip
      p.setX(i, p.getX(i) * 0.35);
      p.setY(i, p.getY(i) * 0.55 + 0.15);
    }
  }
  hull.computeVertexNormals();
  hull.userData.shared = true;
  return hull;
}

const dockPostMat = new THREE.MeshStandardMaterial({ color: 0x4d3b2a, roughness: 1 });
const boatMat = new THREE.MeshStandardMaterial({ color: 0x3f6666, roughness: 0.9 });
dockPostMat.userData.shared = true;
boatMat.userData.shared = true;
// GREEN & GROUND: salt/water grime on the frozen-harbor woodwork — posts take
// a waterline band (local y 0.4–1.1 of the 2.2 m cylinder), hulls the lower
// half (local y −0.15–0.30). Diffuse-only mix; nothing on nordic is emissive.
weatherSurface(dockPostMat, { repeat: [1, 1], strength: 0.55, tint: 0x5c6a62, dirtBand: [0.4, 1.1] });
weatherSurface(boatMat, { repeat: [1, 1], strength: 0.5, tint: 0x4f5a52, dirtBand: [-0.15, 0.3] });

// ── shared rock outcrop ──────────────────────────────────────────────────────
let rockGeo: THREE.BufferGeometry | null = null;
function getRockGeometry(): THREE.BufferGeometry {
  if (rockGeo) return rockGeo;
  rockGeo = new THREE.DodecahedronGeometry(1, 0);
  rockGeo.scale(1, 0.62, 0.85);
  rockGeo.userData.shared = true;
  return rockGeo;
}

const rockMat = new THREE.MeshStandardMaterial({ color: 0x5a5f66, roughness: 1 });
rockMat.userData.shared = true;

/**
 * Frozen-lake slice: ONE shared 256×260 m plane on the +lateral side of the
 * chunk, from `def.terrainHalfWidth - 4` outward ~180 m, sunk to y ≈ −0.8.
 * Slight per-chunk y jitter hides the seams under the polar twilight fog.
 */
function addLakeSlice(
  group: THREE.Group, def: TrackDef, spine: TrackSpine,
  i0: number, i1: number, rnd: () => number,
): void {
  const along = (i1 - i0) * def.sampleSpacing; // ≈ 256 m
  const across = 180;
  const geo = new THREE.PlaneGeometry(across, along);
  geo.rotateX(-Math.PI / 2); // lie flat, +Z along the chunk
  const mat = getIceMaterial();
  const mesh = new THREE.Mesh(geo, mat);
  const midIdx = Math.floor((i0 + i1) / 2);
  const sm = spine.samples[midIdx];
  const lat = def.terrainHalfWidth - 4 + across / 2;
  mesh.position.set(
    sm.x + sm.sx * lat,
    -0.8 + (rnd() - 0.5) * 0.15, // seam jitter — night/fog hides it
    sm.z + sm.sz * lat,
  );
  mesh.rotation.y = Math.atan2(sm.tx, sm.tz);
  mesh.receiveShadow = true;
  group.add(mesh);
}

/**
 * One 256 m chunk of Nordic Winter Pass dressing in (along, lateral) spline
 * space: snow-laden pines (mostly −lateral), the ice-crack lake on +lateral,
 * frozen-harbor dock posts + beached boats at the lake edge, and rock
 * outcrops (TDD §4.2). Build-time only; zero per-frame cost; nothing inside
 * the drivable corridor.
 */
export function buildNordicPropsChunk(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
): { group: THREE.Group } {
  const group = new THREE.Group();
  const i0 = chunkIndex * spine.samplesPerChunk();
  const i1 = Math.min(spine.samples.length - 1, i0 + spine.samplesPerChunk());
  if (i1 <= i0) return { group };

  const rnd = mulberry32(def.seed + chunkIndex * 7919);
  const up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const eul = new THREE.Euler();

  const instanced = (
    geo: THREE.BufferGeometry, mat: THREE.Material, mats: THREE.Matrix4[],
  ): void => {
    if (mats.length === 0) return;
    const inst = new THREE.InstancedMesh(geo, mat, mats.length);
    mats.forEach((mm, i) => inst.setMatrixAt(i, mm));
    inst.castShadow = true;
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  };

  // ── snow-laden pines: outside the corridor, mostly −lateral ───────────────
  const crowns: THREE.Matrix4[] = [];
  const trunks: THREE.Matrix4[] = [];
  // GREEN & GROUND: count raised ×3.5 (draw budget unchanged — the snow-pine
  // prop bakes trunk+foliage into one geometry); vegetation.ts layers zone
  // conifers/grass/boulders on top per the nordic zone table.
  const pineCount = 70 + Math.floor(rnd() * 41); // 70–110 per chunk
  for (let k = 0; k < pineCount; k++) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const idx = Math.floor(THREE.MathUtils.lerp(i0, i1, rnd()));
      // −lateral side mostly (75%), the lake side gets the odd sentinel
      const side = rnd() < 0.75 ? -1 : 1;
      const lat = side * THREE.MathUtils.lerp(def.corridorHalf + 4, def.terrainHalfWidth - 6, rnd());
      const sm = spine.samples[idx];
      const x = sm.x + sm.sx * lat;
      const z = sm.z + sm.sz * lat;
      const y = heightAt(x, z, def, lat, sm.bank, sm.elev) - 0.15;
      const scale = THREE.MathUtils.lerp(0.7, 1.5, rnd());
      eul.set(0, rnd() * Math.PI * 2, 0);
      const q = new THREE.Quaternion().setFromEuler(eul);
      pos.set(x, y, z);
      scl.set(scale, scale * THREE.MathUtils.lerp(0.85, 1.25, rnd()), scale);
      const mm = new THREE.Matrix4().compose(pos, q, scl);
      crowns.push(mm);
      trunks.push(mm);
      break;
    }
  }
  const snow = getProp('snowpine');
  if (snow) {
    instanced(snow.geo, snow.mat, crowns); // baked trunk+foliage in one draw
  } else {
    instanced(getPineGeometry(), snowPineMat, crowns);
    instanced(getTrunkGeometry(), trunkMat, trunks);
  }

  // ── ice-crack lake plane on the +lateral side ─────────────────────────────
  addLakeSlice(group, def, spine, i0, i1, mulberry32(def.seed + chunkIndex * 7919 + 1));

  // ── frozen-harbor props: dock posts + beached boats at the lake edge ──────
  if (rnd() < 0.6) { // a seeded subset of chunks gets a working harbor
    const edgeLat = def.terrainHalfWidth - 2; // just inside the lake edge
    // Clamp to i1: on the last partial chunk i0+40 can pass the spine end, and
    // the boat lerp(startIdx, endIdx) below would read samples[>end] → crash
    // (lab repro: nordic seam@30 dur 40, chunk 6, TypeError undefined.x).
    const startIdx = Math.min(i1, i0 + Math.floor(rnd() * 40));
    const endIdx = Math.min(i1, startIdx + Math.round(THREE.MathUtils.lerp(30, 90, rnd()) / 2));
    const step = Math.max(1, Math.round(4 / def.sampleSpacing)); // posts every ~4 m
    const posts: THREE.Matrix4[] = [];
    for (let i = startIdx; i <= endIdx; i += step) {
      const sm = spine.samples[i];
      const x = sm.x + sm.sx * edgeLat;
      const z = sm.z + sm.sz * edgeLat;
      pos.set(x, -0.9, z); // sunk into the ice sheet
      const q = new THREE.Quaternion().setFromAxisAngle(up, Math.atan2(sm.tx, sm.tz));
      posts.push(new THREE.Matrix4().compose(pos, q, scl.set(1, 1, 1)));
    }
    instanced(getDockPostGeometry(), dockPostMat, posts);

    // a couple of beached boats hauled out on the ice
    const boatCount = 1 + Math.floor(rnd() * 2);
    for (let b = 0; b < boatCount; b++) {
      const idx = Math.floor(THREE.MathUtils.lerp(startIdx, endIdx, rnd()));
      const sm = spine.samples[idx];
      const lat = edgeLat + THREE.MathUtils.lerp(4, 20, rnd());
      const x = sm.x + sm.sx * lat;
      const z = sm.z + sm.sz * lat;
      const boat = new THREE.Mesh(getBoatGeometry(), boatMat);
      boat.position.set(x, -0.55, z); // keel resting on the ice
      boat.rotation.y = Math.atan2(sm.tx, sm.tz) + (rnd() - 0.5) * 1.2;
      boat.rotation.z = (rnd() - 0.5) * 0.25; // slight list, hauled askew
      const s = THREE.MathUtils.lerp(3.5, 5.5, rnd());
      boat.scale.set(s * 0.45, s * 0.35, s);
      boat.castShadow = true;
      group.add(boat);
    }
  }

  // ── rock outcrops poking through the snow ─────────────────────────────────
  const rocks: THREE.Matrix4[] = [];
  // GREEN & GROUND: outcrop count raised ×4 (one instanced draw, unchanged).
  const rockCount = 16 + Math.floor(rnd() * 11); // 16–26 per chunk
  for (let k = 0; k < rockCount; k++) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const idx = Math.floor(THREE.MathUtils.lerp(i0, i1, rnd()));
      const side = rnd() < 0.5 ? -1 : 1;
      const lat = side * THREE.MathUtils.lerp(def.corridorHalf + 2, def.terrainHalfWidth - 4, rnd());
      const sm = spine.samples[idx];
      const x = sm.x + sm.sx * lat;
      const z = sm.z + sm.sz * lat;
      const scale = THREE.MathUtils.lerp(0.6, 2.4, rnd());
      pos.set(x, heightAt(x, z, def, lat, sm.bank, sm.elev) - scale * 0.25, z); // mostly buried
      eul.set(rnd() * 0.4, rnd() * Math.PI * 2, rnd() * 0.4);
      const q = new THREE.Quaternion().setFromEuler(eul);
      scl.set(scale, scale * THREE.MathUtils.lerp(0.6, 1, rnd()), scale);
      rocks.push(new THREE.Matrix4().compose(pos, q, scl));
      break;
    }
  }
  instanced(getRockGeometry(), rockMat, rocks);

  return { group };
}
