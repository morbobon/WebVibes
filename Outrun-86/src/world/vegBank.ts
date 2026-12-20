import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// PHASE 25 VEG BANK — library-derived scatter geometry + textures for
// vegetation.ts (operator: replace the procedural tree/shrub/grass shapes
// with models trimmed from C:\git\Assets\models; offline pass:
// tools/prepare-veg-models.mjs).
//
// veg-bank.glb carries ONE named node per scatter variant:
//   conifer   LOD0  veg_conifer0/1/2 + veg_conifer_dead (treeModels slot 3)
//   conifer   LOD1  veg_coniferL1_0/1/2
//   broadleaf LOD0  veg_broad0/1/2  ·  LOD1  veg_broadL1_0/1/2
//   veg_bush · veg_grass
// Slot order matches treeModels.TREE_VARIANT_COUNTS (conifer [4,3],
// broadleaf [3,3]) one-for-one, and every variant is height-normalised to
// its procedural counterpart (placeOne's size distribution is unchanged).
//
// GLTFLoader emits ONE Mesh per glTF primitive (wrapped in a Group when a
// variant has several), so each variant's primitives are merged here into a
// GROUPED geometry + matching material ARRAY — the same contract the
// procedural treeModels LOD0 variants use (2 draws: bark + cards). Single-
// primitive variants (the dead spike, the grass tuft) stay BARE, which is
// exactly what r187's groupless-material-array trap needs.
//
// Materials: vertexColors FALSE — the library albedo lives in the texture
// map, and instanceColor still tints it: r187 defines USE_COLOR in the
// FRAGMENT prefix for instancingColor even without vertexColors
// (WebGLProgram prefixFragment; house precedent highlandProps.ts). Wind
// sway duplicates vegetation.ts's injection against the bank's OWN uniform
// (vegWindTime — updateWind ticks both clocks; zero per-frame allocations).
//
// Never throws: a missing/broken bank degrades every slot to the procedural
// geometry in vegetation.ts (same discipline as glbCars.loadCarBank).

export interface VegVariant {
  geo: THREE.BufferGeometry;
  mats: THREE.Material | THREE.Material[];
}

// Variant node names per species × LOD tier (index = treeModels variant).
const TREE_SLOTS: Record<'conifer' | 'broadleaf', [string[], string[]]> = {
  conifer: [
    // slot 4: the operator-linked rally pine (2026-12-15 batch 2)
    ['veg_conifer0', 'veg_conifer1', 'veg_conifer2', 'veg_conifer_dead', 'veg_conifer4'],
    ['veg_coniferL1_0', 'veg_coniferL1_1', 'veg_coniferL1_2'],
  ],
  broadleaf: [
    // slots 3-5: the operator-linked birch, free-pack tree and rally oak
    ['veg_broad0', 'veg_broad1', 'veg_broad2', 'veg_broad3', 'veg_broad4', 'veg_broad5'],
    ['veg_broadL1_0', 'veg_broadL1_1', 'veg_broadL1_2'],
  ],
};

// Per-material treatment, keyed by the glTF material name written by
// tools/prepare-veg-models.mjs. Sway strengths mirror the procedural
// materials they replace (trees 0.011, bush 0.075, grass 0.15); cutout
// values mirror the card/grass alpha tests (0.45 / 0.5).
interface MatConfig { sway: number; alphaTest?: number; doubleSide?: boolean }
const MAT_CONFIG: Record<string, MatConfig> = {
  vegPineBark: { sway: 0.011 },
  vegPineClusters: { sway: 0.011, alphaTest: 0.45, doubleSide: true },
  vegFirBark: { sway: 0.011 },
  vegFirBrunches: { sway: 0.011, alphaTest: 0.45, doubleSide: true },
  vegAcerBark: { sway: 0.011 },
  vegAcerCluster: { sway: 0.011, alphaTest: 0.45, doubleSide: true },
  vegLilacBark: { sway: 0.075 },
  vegLilacBrunches: { sway: 0.075, alphaTest: 0.45, doubleSide: true },
  vegGrassBlade: { sway: 0.15, alphaTest: 0.5, doubleSide: true },
  // operator-linked packs (2026-12-15): birch + free-pack tree materials
  vegBirchBark: { sway: 0.011 },
  vegBirchClusters: { sway: 0.011, alphaTest: 0.45, doubleSide: true },
  vegLptBark: { sway: 0.011 },
  vegLptLeaf: { sway: 0.011, alphaTest: 0.45, doubleSide: true },
  // operator-linked batch 2 (2026-12-15): rally pine/oak + vegetation-patch
  // bush (canopy cards mirror the lilac treatment; bark follows the trees)
  vegRallyPineBark: { sway: 0.011 },
  vegRallyPineNeedles: { sway: 0.011, alphaTest: 0.45, doubleSide: true },
  vegRallyOakBark: { sway: 0.011 },
  vegRallyOakLeaves: { sway: 0.011, alphaTest: 0.45, doubleSide: true },
  vegPatchBush: { sway: 0.075, alphaTest: 0.45, doubleSide: true },
};

// ── wind clock (the bank's copy; vegetation.ts updateWind ticks it too) ──────
export const vegWindTime = { value: 0 };

/** Same injection as vegetation.ts addWindSway (kept verbatim so the bank
 *  module stays dependency-free — no circular import with vegetation.ts). */
function addWindSway(mat: THREE.MeshStandardMaterial, strength: number): void {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = vegWindTime; // shared object — one write hits all
    shader.uniforms.uWindStrength = { value: strength };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
uniform float uWindTime;
uniform float uWindStrength;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
  vec3 wOrigin = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
#else
  vec3 wOrigin = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
#endif
  float hAbove = max(transformed.y, 0.0);
  float sway = sin(uWindTime * 1.3 + wOrigin.x * 0.7) * hAbove * uWindStrength;
  transformed.x += sway;
  transformed.z += sway * 0.55;`);
  };
}

// ── bank state ───────────────────────────────────────────────────────────────
let variants: Map<string, VegVariant> | null = null;

/** True when the veg bank loaded (every slot then resolves to library geo). */
export function isVegBankReady(): boolean {
  return variants !== null;
}

/** Library variant for one tree slot, or null → caller keeps procedural. */
export function getVegTree(
  key: 'conifer' | 'broadleaf', tier: number, variant: number,
): VegVariant | null {
  if (!variants) return null;
  const slot = TREE_SLOTS[key][tier === 0 ? 0 : 1][variant];
  return slot ? variants.get(slot) ?? null : null;
}

export function getVegGrass(): VegVariant | null {
  return variants?.get('veg_grass') ?? null;
}

export function getVegBush(): VegVariant | null {
  return variants?.get('veg_bush') ?? null;
}

/** Bush variants in draw order: the lilac bank bush plus the operator-linked
 *  vegetation-patch bush (veg_bush2) when present. vegetation.ts splits the
 *  scatter ~50/50 across them; a single entry keeps the old one-draw path. */
export function getVegBushVariants(): VegVariant[] {
  if (!variants) return [];
  const out: VegVariant[] = [];
  const b = variants.get('veg_bush');
  if (b) out.push(b);
  const b2 = variants.get('veg_bush2');
  if (b2) out.push(b2);
  return out;
}

// ── load ─────────────────────────────────────────────────────────────────────

/** Configure one loader material in place (idempotent via userData flag). */
function configureMaterial(src: THREE.Material): THREE.MeshStandardMaterial {
  const m = src as THREE.MeshStandardMaterial;
  if (m.userData.vegConfigured) return m;
  m.userData.vegConfigured = true;
  // instanceColor tints the map albedo in-shader (r187 prefixFragment);
  // the geometries carry NO color attribute, so vertexColors stays false.
  m.vertexColors = false;
  m.roughness = 0.9;
  m.metalness = 0;
  const cfg = MAT_CONFIG[m.name];
  if (cfg) {
    if (cfg.alphaTest !== undefined) m.alphaTest = cfg.alphaTest;
    if (cfg.doubleSide) m.side = THREE.DoubleSide;
    addWindSway(m, cfg.sway);
  }
  m.userData.shared = true; // bank-owned; chunk teardown must not dispose
  if (m.map) m.map.userData.shared = true;
  return m;
}

/** Boot pass (piggybacked by propAssets.loadWorldProps). Never throws: a
 *  dead file degrades to "absent" and every slot stays procedural.
 *  Memoised: main.ts re-arms the boot cap's miss path (blob-tree guard) by
 *  calling this again after the ring exists — the SAME in-flight promise
 *  answers, no second fetch. */
let bankPromise: Promise<boolean> | null = null;
export function loadVegBank(): Promise<boolean> {
  bankPromise ??= doLoadVegBank();
  return bankPromise;
}

async function doLoadVegBank(): Promise<boolean> {
  try {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync('models/props/veg-bank.glb');
    const root = gltf.scene;
    root.updateMatrixWorld(true);
    const map = new Map<string, VegVariant>();
    for (const node of root.children) {
      // GLTFLoader emits ONE Mesh per glTF primitive, wrapped in a Group when
      // a variant has several (bark + cards), children in primitive order.
      const meshes: THREE.Mesh[] = [];
      node.traverse((c) => { if ((c as THREE.Mesh).isMesh) meshes.push(c as THREE.Mesh); });
      if (meshes.length === 0) continue;
      // Bake each primitive into the variant node's space (identity in the
      // bank file, correct by construction) — clones keep loader-owned
      // geometry (shared via the primitive cache) untouched.
      const inv = new THREE.Matrix4().copy(node.matrixWorld).invert();
      const parts = meshes.map((m) => {
        const g = m.geometry.clone();
        g.applyMatrix4(new THREE.Matrix4().copy(inv).multiply(m.matrixWorld));
        return g;
      });
      // Single primitive (dead spike, grass tuft): geometry as-is, NO groups,
      // BARE material — the r187 groupless-material-array contract. Two or
      // more: merge into ONE grouped geometry (group i ↔ material i, the
      // treeModels LOD0 contract) + matching material array.
      const geo = parts.length === 1 ? parts[0] : mergeGeometries(parts, true);
      if (!geo) continue; // attribute mismatch — slot stays procedural
      geo.userData.shared = true;
      const mats = meshes.length === 1
        ? configureMaterial(meshes[0].material as THREE.Material)
        : meshes.map((m) => configureMaterial(m.material as THREE.Material));
      map.set(node.name, { geo, mats });
    }
    if (map.size === 0) {
      variants = null;
      return false;
    }
    variants = map;
    return true;
  } catch {
    variants = null; // missing/broken file: procedural fallback stays
    return false;
  }
}
