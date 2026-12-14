import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { mulberry32, heightAt } from './terrain';
import type { TrackDef } from './trackDef';
import type { TrackSpine } from './track';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// STREET OBJECTS dressing (operator 2026-12-14: "Add these to the sides of
// the roads"): the operator-supplied "Street Objects Pack 2 [Revamped]"
// (Paul Cheeseburger, Sketchfab; glTF extras state CC-BY-4.0, licence
// unverified — flagged in asset.json + manifest.json) staged under
// public/models/props/street/.
//
// Pack facts (probed 2026-12-14):
//  • 22 top-level nodes under one wrapper chain
//    (Sketchfab_Scene > Sketchfab_model > root > GLTF_SceneRootNode > RootNode).
//  • ALL node names are U+FFFD replacement characters (encoding loss in the
//    source file) — nodes are identified by MATERIAL INDEX, not name.
//  • Mats 0–17: 18 grounded street props (bins, hydrants, bollards, benches,
//    planters, barriers...), y=0 bases, 0.07–4 m dims.
//  • Mats 8–11 live on ONE node (4 meshes, all d=[0.75,1.2,0.7]) and mats
//    16–17 on ONE node (2 meshes, d=[0.55,1,0.55]) — merged per node.
//  • Mats 18–25: 8 tiny floating items (0.01–0.45 m, y≈1.15–1.6) — pack
//    debris/decals; DROPPED (too small to read at road scale, floating).
//
// Loader discipline (vegBank/stripProps precedent):
//  • Per-node bbox normalisation: grounded at y=0, footprint centred.
//  • Shared materials + geometries carry userData.shared so chunk teardown
//    never disposes them.
//  • loadStreetObjects() rides the boot world-asset race with the 3.5 s cap;
//    a slow/failed fetch leaves T null and the builder returns the bare group.
//
// Placement: street furniture on the shoulder (lateral = corridorHalf +
// ~1 m), deterministic mulberry32 per chunk (house seed pattern).

/** One street prop template: merged geometry + material array. */
interface StreetTemplate {
  geo: THREE.BufferGeometry;
  mats: THREE.Material | THREE.Material[];
}

let T: StreetTemplate[] | null = null;
let loading: Promise<void> | null = null;

let draco: DRACOLoader | null = null;
function loadGLB(url: string): Promise<THREE.Group> {
  if (!draco) {
    draco = new DRACOLoader();
    draco.setDecoderPath('draco/');
  }
  const loader = new GLTFLoader();
  loader.setDRACOLoader(draco);
  return loader.loadAsync(url).then((g) => g.scene);
}

/** Descend the wrapper chain to the node layer (single-child groups). */
function nodeLayer(root: THREE.Object3D): THREE.Object3D {
  let layer = root;
  while (layer.children.length === 1) layer = layer.children[0];
  return layer;
}

/** Material index of a mesh's first material (street nodes are mat-identified). */
function firstMatIndex(mesh: THREE.Mesh): number {
  const m = mesh.material;
  if (Array.isArray(m)) return 0;
  // GLTFLoader names materials material_N; extract N when present.
  const match = /material_(\d+)/.exec((m as THREE.Material).name ?? '');
  return match ? parseInt(match[1], 10) : -1;
}

/** Bake a node's meshes into node-local space, grounded at y=0, centred. */
function bakeNode(node: THREE.Object3D): StreetTemplate | null {
  node.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(node.matrixWorld).invert();
  const parts: { geo: THREE.BufferGeometry; mat: THREE.Material }[] = [];
  node.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const geo = mesh.geometry.clone();
    geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, mesh.matrixWorld));
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    parts.push({ geo, mat: mats[0] });
  });
  if (parts.length === 0) return null;
  // Ground + centre on the merged bbox.
  const box = new THREE.Box3();
  for (const p of parts) {
    p.geo.computeBoundingBox();
    box.union(p.geo.boundingBox!);
  }
  const cx = (box.min.x + box.max.x) / 2;
  const cz = (box.min.z + box.max.z) / 2;
  for (const p of parts) p.geo.translate(-cx, -box.min.y, -cz);
  // Merge: single material → bare geometry; multi → grouped + material array
  // (the vegBank contract: group i ↔ material i).
  const single = parts.length === 1;
  const geo = single
    ? parts[0].geo
    : mergeGeometries(parts.map((p) => p.geo), true);
  if (!geo) return null;
  geo.userData.shared = true;
  const mats = single ? parts[0].mat : parts.map((p) => p.mat);
  if (Array.isArray(mats)) {
    for (const mm of mats) mm.userData.shared = true;
  } else {
    mats.userData.shared = true;
  }
  return { geo, mats };
}

async function loadStreet(): Promise<StreetTemplate[] | null> {
  try {
    const root = await loadGLB('models/props/street/street-objects.glb');
    const layer = nodeLayer(root);
    const out: StreetTemplate[] = [];
    for (const node of layer.children) {
      // Identify by material index: skip the floating tiny debris (mats
      // 18–25, y≈1.15–1.6, dims ≤ 0.45 m).
      let minMat = Infinity;
      let maxY = -Infinity;
      node.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const mi = firstMatIndex(mesh);
        if (mi >= 0) minMat = Math.min(minMat, mi);
        mesh.geometry.computeBoundingBox();
        maxY = Math.max(maxY, mesh.geometry.boundingBox!.max.y);
      });
      if (minMat >= 18) continue; // debris band
      // Floating check: the whole node above y=1 with tiny dims → debris.
      node.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(node);
      const d = box.getSize(new THREE.Vector3());
      if (box.min.y > 1 && Math.max(d.x, d.y, d.z) < 0.6) continue;
      const tpl = bakeNode(node);
      if (tpl) out.push(tpl);
    }
    if (out.length === 0) return null;
    return out;
  } catch {
    return null; // missing/broken file: dressing skipped
  }
}

/** Boot-time load; never rejects. Rides the 3.5 s world-asset cap in main.ts. */
export function loadStreetObjects(): Promise<void> {
  loading ??= (async () => {
    T = await loadStreet();
  })();
  return loading;
}

/**
 * One chunk of street furniture: props on the shoulder, ~24 m spacing,
  alternating sides. Build-time only; zero per-frame cost. Falls back to the
 * bare group when the asset pass has not arrived.
 */
export function buildStreetObjectsChunk(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
): { group: THREE.Group } {
  const group = new THREE.Group();
  if (!T) return { group };
  const per = spine.samplesPerChunk();
  const i0 = chunkIndex * per;
  const i1 = Math.min(spine.samples.length - 1, i0 + per);
  if (i1 <= i0) return { group };

  const rnd = mulberry32(def.seed + chunkIndex * 15485863);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const one = new THREE.Vector3(1, 1, 1);

  const byTpl: THREE.Matrix4[][] = T.map(() => []);
  const spacingSamples = Math.max(6, Math.round(24 / Math.max(0.5, def.sampleSpacing)));
  let side = rnd() < 0.5 ? 1 : -1;
  let i = i0 + Math.round((6 + rnd() * 12) / Math.max(0.5, def.sampleSpacing));
  while (i <= i1) {
    const sm = spine.samples[i];
    const lat = def.corridorHalf + 1.0 + rnd() * 0.8;
    const x = sm.x + sm.sx * side * lat;
    const z = sm.z + sm.sz * side * lat;
    const y = heightAt(x, z, def, side * lat, sm.bank, sm.elev);
    const yaw = rnd() * Math.PI * 2; // furniture orientation is arbitrary
    const ti = Math.floor(rnd() * T.length);
    byTpl[ti].push(m.clone().compose(pos.set(x, y, z), q.setFromAxisAngle(up, yaw), one));
    side = -side;
    i += spacingSamples + Math.round((rnd() - 0.5) * 6);
  }
  T.forEach((tpl, ti) => {
    const mats = byTpl[ti];
    if (mats.length === 0) return;
    const inst = new THREE.InstancedMesh(tpl.geo, tpl.mats, mats.length);
    mats.forEach((mm, k) => inst.setMatrixAt(k, mm));
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  });

  return { group };
}
