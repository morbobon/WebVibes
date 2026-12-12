import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { TrackDef } from './trackDef';
import type { TrackSpine } from './track';
import { heightAt, mulberry32 } from './terrain';
import { getProp } from './propAssets';

// Week 13 — Desert Highway roadside dressing (TDD §4.2 track table): saguaro
// cacti, red-rock outcrops and dry brush under a noon sky. Parallels
// nordicProps/cityProps: seeded mulberry32 per chunk, scatter in (along,
// lateral) spline space, ONE shared geometry / material per asset flagged
// userData.shared so chunk teardown never disposes them. Nothing is emissive
// (all ≤ 1, TDD §3.1) — the sun does the work.

// ── shared saguaro (trunk + two arms, merged) ───────────────────────────────
let cactusGeo: THREE.BufferGeometry | null = null;
function getCactusGeometry(): THREE.BufferGeometry {
  if (cactusGeo) return cactusGeo;
  const trunk = new THREE.CylinderGeometry(0.34, 0.42, 4.4, 7);
  trunk.translate(0, 2.2, 0);
  const parts: THREE.BufferGeometry[] = [trunk];
  for (const side of [-1, 1]) {
    const horiz = new THREE.CylinderGeometry(0.18, 0.18, 0.8, 6);
    horiz.rotateZ(Math.PI / 2);
    horiz.translate(side * 0.55, 1.9, 0);
    const vert = new THREE.CylinderGeometry(0.18, 0.2, 1.5, 6);
    vert.translate(side * 0.95, 2.6, 0);
    parts.push(horiz, vert);
  }
  cactusGeo = mergeGeometries(parts)!;
  cactusGeo.userData.shared = true; // module-level: chunk teardown must not dispose
  return cactusGeo;
}

let rockGeo: THREE.BufferGeometry | null = null;
function getRockGeometry(): THREE.BufferGeometry {
  if (rockGeo) return rockGeo;
  rockGeo = new THREE.DodecahedronGeometry(1, 0);
  rockGeo.scale(1.3, 0.75, 1.1);
  rockGeo.userData.shared = true;
  return rockGeo;
}

let shrubGeo: THREE.BufferGeometry | null = null;
function getShrubGeometry(): THREE.BufferGeometry {
  if (shrubGeo) return shrubGeo;
  shrubGeo = new THREE.ConeGeometry(0.55, 0.8, 5);
  shrubGeo.translate(0, 0.4, 0);
  shrubGeo.userData.shared = true;
  return shrubGeo;
}

const cactusMat = new THREE.MeshStandardMaterial({ color: 0x3f7d4e, roughness: 0.9 });
const rockMat = new THREE.MeshStandardMaterial({ color: 0x9a5f43, roughness: 1 });
const shrubMat = new THREE.MeshStandardMaterial({ color: 0xb9a06a, roughness: 1 });
for (const m of [cactusMat, rockMat, shrubMat]) m.userData.shared = true;

/**
 * One 256 m chunk of Desert Highway dressing in (along, lateral) spline space:
 * saguaro stands, red-rock outcrops and dry brush (TDD §4.2). Build-time only;
 * zero per-frame cost; nothing inside the drivable corridor.
 */
export function buildDesertPropsChunk(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
): { group: THREE.Group } {
  const group = new THREE.Group();
  const i0 = chunkIndex * spine.samplesPerChunk();
  const i1 = Math.min(spine.samples.length - 1, i0 + spine.samplesPerChunk());
  if (i1 <= i0) return { group };

  const rnd = mulberry32(def.seed + chunkIndex * 7919);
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

  const scatter = (count: number, latMin: number, scale: [number, number], squash: number): THREE.Matrix4[] => {
    const out: THREE.Matrix4[] = [];
    for (let k = 0; k < count; k++) {
      for (let attempt = 0; attempt < 6; attempt++) {
        const idx = Math.floor(THREE.MathUtils.lerp(i0, i1, rnd()));
        const side = rnd() < 0.5 ? -1 : 1;
        const lat = side * THREE.MathUtils.lerp(latMin, def.terrainHalfWidth - 6, rnd());
        const sm = spine.samples[idx];
        const x = sm.x + sm.sx * lat;
        const z = sm.z + sm.sz * lat;
        const y = heightAt(x, z, def, lat, sm.bank) - 0.1;
        eul.set(0, rnd() * Math.PI * 2, 0);
        const q = new THREE.Quaternion().setFromEuler(eul);
        const s = THREE.MathUtils.lerp(scale[0], scale[1], rnd());
        pos.set(x, y, z);
        scl.set(s, s * squash, s);
        out.push(new THREE.Matrix4().compose(pos, q, scl));
        break;
      }
    }
    return out;
  };

  // GREEN & GROUND: counts raised ×3–4 toward the ×100 vegetation goal (draw
  // budget unchanged — three instanced meshes + the vegetation.ts drywash
  // layer: dry brush + straw grass + wash pebbles per the desert zone table).
  const cactus = getProp('cactus');
  instanced(cactus?.geo ?? getCactusGeometry(), cactus?.mat ?? cactusMat,
    scatter(22 + Math.floor(rnd() * 11), def.corridorHalf + 6, [0.8, 1.4], 1));
  const rock = getProp('rock');
  instanced(rock?.geo ?? getRockGeometry(), rock?.mat ?? rockMat,
    scatter(36 + Math.floor(rnd() * 17), def.corridorHalf + 2, [0.6, 2.2], 1));
  const shrub = getProp('shrub');
  instanced(shrub?.geo ?? getShrubGeometry(), shrub?.mat ?? shrubMat,
    scatter(56 + Math.floor(rnd() * 30), def.corridorHalf + 2, [0.7, 1.5], 1));

  return { group };
}