import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { TrackDef } from './trackDef';
import type { TrackSpine } from './track';
import { heightAt, slopeAt, mulberry32 } from './terrain';
import { getProp } from './propAssets';
import { getContactGeometry, makeContactMaterial } from './lightPool';

// Week-3 v1: near instanced props only (pines + rocks), seeded rejection
// sampling outside the road corridor with a slope limit (TDD §4.2). The far
// billboard LOD, per-type pools and collidable bollards land with later tracks;
// fog + the chunk ring keep the near set cheap enough for the < 8 ms budget.

let pineGeo: THREE.BufferGeometry | null = null;
function getPineGeometry(): THREE.BufferGeometry {
  if (pineGeo) return pineGeo;
  const trunk = new THREE.CylinderGeometry(0.22, 0.3, 1.6, 6);
  trunk.translate(0, 0.8, 0);
  const cone1 = new THREE.ConeGeometry(1.7, 3.4, 7);
  cone1.translate(0, 2.9, 0);
  const cone2 = new THREE.ConeGeometry(1.15, 2.6, 7);
  cone2.translate(0, 4.6, 0);
  pineGeo = mergeGeometries([trunk, cone1, cone2])!;
  pineGeo.userData.shared = true; // module-level: chunk teardown must not dispose
  return pineGeo;
}

let rockGeo: THREE.BufferGeometry | null = null;
function getRockGeometry(): THREE.BufferGeometry {
  if (rockGeo) return rockGeo;
  rockGeo = new THREE.DodecahedronGeometry(1, 0);
  rockGeo.scale(1, 0.62, 0.85);
  rockGeo.userData.shared = true;
  return rockGeo;
}

const pineMat = new THREE.MeshStandardMaterial({ color: 0x1d3323, roughness: 1 });
const rockMat = new THREE.MeshStandardMaterial({ color: 0x4a4d52, roughness: 1 });
pineMat.userData.shared = true;
rockMat.userData.shared = true;
const contactMat = makeContactMaterial(0.4); // module-level: never per chunk

/**
 * Scatter chunk props in (along, lateral) spline space: rejection sampling
 * outside the corridor, slope-limited, seeded per chunk (TDD §4.2).
 */
export function buildPropsChunk(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
): { group: THREE.Group } {
  const group = new THREE.Group();
  const per = spine.samplesPerChunk();
  const i0 = chunkIndex * per;
  const i1 = Math.min(spine.samples.length - 1, i0 + per);
  if (i1 <= i0) return { group };

  const rnd = mulberry32(def.seed + chunkIndex * 7919);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();

  const pines: THREE.Matrix4[] = [];
  const rocks: THREE.Matrix4[] = [];
  // Phase 12 grounding: every scatter lands with a soft contact decal so the
  // prop sits in the ground instead of hovering over it (the sun only shadows
  // props inside the ±26 m key frustum; the decal grounds all of them).
  const contacts: THREE.Matrix4[] = [];
  const scatter = (
    out: THREE.Matrix4[], count: number,
    minLat: number, maxLat: number, minScale: number, maxScale: number,
    contactR: number,
  ): void => {
    for (let k = 0; k < count; k++) {
      for (let attempt = 0; attempt < 6; attempt++) {
        const idx = Math.floor(THREE.MathUtils.lerp(i0, i1, rnd()));
        const lat = THREE.MathUtils.lerp(minLat, maxLat, rnd()) * (rnd() < 0.5 ? -1 : 1);
        const sm = spine.samples[idx];
        const x = sm.x + sm.sx * lat;
        const z = sm.z + sm.sz * lat;
        if (slopeAt(x, z, def, lat, sm.bank) > 0.42) continue; // no trees on cliffs
        const scale = THREE.MathUtils.lerp(minScale, maxScale, rnd());
        const hy = heightAt(x, z, def, lat, sm.bank);
        pos.set(x, hy - 0.15, z);
        q.setFromAxisAngle(up, rnd() * Math.PI * 2);
        scl.set(scale, scale * THREE.MathUtils.lerp(0.85, 1.25, rnd()), scale);
        out.push(m.clone().compose(pos, q, scl));
        pos.set(x, hy + 0.02, z);
        scl.set(contactR * scale, 1, contactR * scale);
        contacts.push(m.clone().compose(pos, q, scl));
        break;
      }
    }
  };

  scatter(pines, def.pinesPerChunk, def.corridorHalf + 4, def.terrainHalfWidth - 6, 0.7, 1.5, 1.6);
  scatter(rocks, def.rocksPerChunk, def.corridorHalf + 2, def.terrainHalfWidth - 4, 0.5, 2.2, 1.3);

  const instanced = (geo: THREE.BufferGeometry, mat: THREE.Material, mats: THREE.Matrix4[]): void => {
    if (mats.length === 0) return;
    const inst = new THREE.InstancedMesh(geo, mat, mats.length);
    mats.forEach((mm, i) => inst.setMatrixAt(i, mm));
    inst.castShadow = true;
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  };
  const pine = getProp('pine');
  instanced(pine?.geo ?? getPineGeometry(), pine?.mat ?? pineMat, pines);
  const rock = getProp('rock');
  instanced(rock?.geo ?? getRockGeometry(), rock?.mat ?? rockMat, rocks);

  if (contacts.length > 0) {
    const cm = new THREE.InstancedMesh(getContactGeometry(), contactMat, contacts.length);
    contacts.forEach((mm, i) => cm.setMatrixAt(i, mm));
    cm.instanceMatrix.needsUpdate = true;
    group.add(cm);
  }

  return { group };
}