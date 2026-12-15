import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32, heightAt } from './terrain';
import type { TrackDef } from './trackDef';
import type { TrackSpine } from './track';

// ROAD SIGNS dressing (operator 2026-12-14: "Add these to the sides of the
// roads"): the operator-supplied "Road Signs Asset Pack | Australian,
// American" (JoTrain The Aussie, Sketchfab; licence unverified — flagged in
// asset.json + manifest.json) staged under public/models/props/signs/.
//
// Pack facts (probed 2026-12-14, scripts/probe-signs-groups.mjs):
//  • 462 top-level nodes under one wrapper chain
//    (Sketchfab_Scene > Sketchfab_model > root > GLTF_SceneRootNode).
//  • 212 grounded (bbox min y < 0.05) / 250 floating (mostly small signs at
//    y ≈ 2.2–9.9 — the pack stacks sign faces without poles).
//  • 436/462 nodes are thin in X (thinX): the sign faces point ±X in model
//    space, so placement yaw must aim the face at the road.
//  • The nodes collapse to 44 dedup groups (name skeleton + rounded dims +
//    grounded/thinX flags); the loader keeps ONE template per group instead
//    of instancing all 462 nodes.
//  • Gantry bucket REMOVED (operator 2026-12-14: "street signs all over the
//    middle of the road — remove or fix"): nothing is placed on the road
//    centerline anymore. Grounded tall nodes are classified by footprint:
//    the 183× bare `Post|0.6|11.0|0.6` light-pole masts are DROPPED (they
//    duplicate the house street-lamp/delineator system); thin tall masts
//    route to shoulder placement like posts. True-span bridges are a
//    nice-to-have, not the bar — they are dropped with the bucket.
//
// Loader discipline (vegBank/stripProps precedent):
//  • Per-node bbox normalisation: every template is grounded at y=0 and
//    scaled so its height lands in the 2–3 m band.
//  • Floating nodes are re-grounded at y=0 (the pack's float is a stacking
//    artefact, not a design intent).
//  • Shared materials + geometries carry userData.shared so chunk teardown
//    never disposes them.
//  • loadRoadSigns() rides the boot world-asset race with the 3.5 s cap; a
//    slow/failed fetch leaves T null and the builder returns the bare group.
//
// Placement: roadside sign posts on the shoulder (lateral = corridorHalf +
// ~1.2 m), faces aimed at the road (−side). Nothing on the centerline.
// Deterministic mulberry32 per chunk (house seed pattern).

// Operator 2026-12-15: "roadsigns need to be hidden for now" — the shoulder
// posts are OFF. The flag skips the boot GLB fetch AND the chunk builder; the
// pack stays staged under public/models/props/signs/ so re-enabling is a
// one-line flip.
const SIGNS_ENABLED = false;

/** One dedup group's instanced template: merged geometry + material. */
interface SignTemplate {
  geo: THREE.BufferGeometry;
  mat: THREE.Material;
}

interface SignBank {
  /** Sign posts + thin masts (2–3 m band), shoulder placement only. */
  posts: SignTemplate[];
}

/**
 * Grounded tall-node test (operator 2026-12-14): the gantry bucket is gone —
 * nothing is placed on the road centerline. Bare light-pole masts (near-cubic
 * footprint, very tall — the 183× `Post|0.6|11.0|0.6` artifacts) are dropped;
 * everything else (thin tall masts included) routes to shoulder placement.
 */
function isBarePole(d: THREE.Vector3): boolean {
  const footprint = Math.max(d.x, d.z);
  const minFoot = Math.min(d.x, d.z);
  return footprint < 1.0 && minFoot / footprint > 0.8 && d.y > 8;
}

let T: SignBank | null = null;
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
  while (layer.children.length === 1 && layer.children[0].type !== 'Mesh') {
    layer = layer.children[0];
  }
  return layer;
}

/** Bake a node's meshes into node-local space, grounded at y=0, centred. */
function bakeNode(node: THREE.Object3D): {
  geo: THREE.BufferGeometry; mat: THREE.Material; h: number;
} | null {
  node.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(node.matrixWorld).invert();
  const parts: THREE.BufferGeometry[] = [];
  let mat: THREE.Material | null = null;
  node.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const geo = mesh.geometry.clone();
    geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, mesh.matrixWorld));
    parts.push(geo);
    if (!mat) mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  });
  if (parts.length === 0) return null;
  const geo = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
  if (!geo || !mat) return null;
  const material: THREE.Material = mat;
  geo.computeBoundingBox();
  const box = geo.boundingBox!;
  // Ground at y=0, centre x/z (the pack's nodes sit off-origin).
  const cx = (box.min.x + box.max.x) / 2;
  const cz = (box.min.z + box.max.z) / 2;
  geo.translate(-cx, -box.min.y, -cz);
  geo.computeBoundingBox();
  const h = geo.boundingBox!.max.y - geo.boundingBox!.min.y;
  geo.userData.shared = true;
  material.userData.shared = true;
  return { geo, mat: material, h };
}

/** Group key: name skeleton + rounded dims + grounded/thinX flags. */
function groupKey(node: THREE.Object3D, box: THREE.Box3): string {
  const skel = node.name.replace(/[_\d]+$/g, '').replace(/[^a-zA-Z0-9]/g, '') || 'Sign';
  const d = box.getSize(new THREE.Vector3());
  const grounded = box.min.y < 0.05;
  const thinX = d.x < Math.min(d.y, d.z) * 0.5;
  return `${skel}|${d.x.toFixed(1)}|${d.y.toFixed(1)}|${d.z.toFixed(1)}|${grounded ? 'g' : 'f'}|${thinX ? 'x' : '-'}`;
}

async function loadSigns(): Promise<SignBank | null> {
  try {
    const root = await loadGLB('models/props/signs/road-signs.glb');
    const layer = nodeLayer(root);
    // Dedup: one template per group key (44 groups from 462 nodes).
    const byKey = new Map<string, {
      node: THREE.Object3D; box: THREE.Box3; grounded: boolean; thinX: boolean;
    }>();
    for (const node of layer.children) {
      node.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(node);
      if (!Number.isFinite(box.min.x)) continue;
      const d = box.getSize(new THREE.Vector3());
      const grounded = box.min.y < 0.05;
      const thinX = d.x < Math.min(d.y, d.z) * 0.5;
      const key = groupKey(node, box);
      if (!byKey.has(key)) byKey.set(key, { node, box, grounded, thinX });
    }
    const posts: SignTemplate[] = [];
    for (const g of byKey.values()) {
      const baked = bakeNode(g.node);
      if (!baked) continue;
      // Grounded tall node: drop the bare light-pole masts (they duplicate the
      // house street-lamp/delineator system). Everything else — thin tall masts
      // included — routes to shoulder placement. Nothing goes on the centerline.
      if (g.grounded && baked.h > 5) {
        const d = g.box.getSize(new THREE.Vector3());
        if (isBarePole(d)) continue;
      }
      // Sign post: normalise into the 2–3 m band (the pack's small signs
      // ship at 0.7–3.5 m; the 2.8 m group is the canonical size).
      const s = 2.6 / Math.max(baked.h, 1e-6);
      baked.geo.scale(s, s, s);
      posts.push({ geo: baked.geo, mat: baked.mat });
    }
    if (posts.length === 0) return null;
    return { posts };
  } catch {
    return null; // missing/broken file: dressing skipped
  }
}

/** Boot-time load; never rejects. Rides the 3.5 s world-asset cap in main.ts. */
export function loadRoadSigns(): Promise<void> {
  if (!SIGNS_ENABLED) return Promise.resolve(); // hidden: skip the fetch entirely
  loading ??= (async () => {
    T = await loadSigns();
  })();
  return loading;
}

/**
 * One chunk of roadside sign dressing: sign posts on the shoulder, faces aimed
 * at the road. Nothing on the centerline. Build-time only; zero per-frame cost.
 * Falls back to the bare group when the asset pass has not arrived.
 */
export function buildRoadSignsChunk(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
): { group: THREE.Group } {
  const group = new THREE.Group();
  // Kit-road maps (Metro rebuild): "nothing in it" — no signs, no gantries.
  if (!SIGNS_ENABLED || !T || def.kitRoads) return { group };
  const per = spine.samplesPerChunk();
  const i0 = chunkIndex * per;
  const i1 = Math.min(spine.samples.length - 1, i0 + per);
  if (i1 <= i0) return { group };

  const rnd = mulberry32(def.seed + chunkIndex * 104729);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const one = new THREE.Vector3(1, 1, 1);

  const addInst = (
    geo: THREE.BufferGeometry, mat: THREE.Material, mats: THREE.Matrix4[],
  ): void => {
    if (mats.length === 0) return;
    const inst = new THREE.InstancedMesh(geo, mat, mats.length);
    mats.forEach((mm, i) => inst.setMatrixAt(i, mm));
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  };

  // ── sign posts: ~55 m spacing, alternating sides, faces aimed at the road ──
  const postMats: THREE.Matrix4[][] = T.posts.map(() => []);
  const spacingSamples = Math.max(8, Math.round(55 / Math.max(0.5, def.sampleSpacing)));
  let side = rnd() < 0.5 ? 1 : -1;
  let i = i0 + Math.round((8 + rnd() * 20) / Math.max(0.5, def.sampleSpacing));
  while (i <= i1) {
    const sm = spine.samples[i];
    const lat = def.corridorHalf + 1.2 + rnd() * 1.5;
    const x = sm.x + sm.sx * side * lat;
    const z = sm.z + sm.sz * side * lat;
    const y = heightAt(x, z, def, side * lat, sm.bank, sm.elev);
    // Face the road: the template's thin axis is X (face normal −X in model
    // space), so yaw aims the face at the carriageway relative to the road
    // tangent. Post at centre + side·s: road lies toward −side·s = (−tz, tx)
    // for side +1 → yaw = atan2(tx, tz); side −1 → road toward +s = (tz, −tx)
    // → yaw = atan2(−tx, −tz). (World-axis constants would mis-aim on curves.)
    const yaw = side > 0
      ? Math.atan2(sm.tx, sm.tz)
      : Math.atan2(-sm.tx, -sm.tz);
    const ti = Math.floor(rnd() * T.posts.length);
    postMats[ti].push(m.clone().compose(pos.set(x, y, z), q.setFromAxisAngle(up, yaw), one));
    side = -side;
    i += spacingSamples + Math.round((rnd() - 0.5) * 8);
  }
  T.posts.forEach((tpl, ti) => addInst(tpl.geo, tpl.mat, postMats[ti]));

  return { group };
}
