import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { TrackDef } from './trackDef';
import type { TrackSpine } from './track';
import { heightAt, mulberry32 } from './terrain';

// Drag-strip roadside dressing (operator 2026-12-14: "Add these to the sides
// of the strip"): the four operator-supplied asset packs staged under
// public/models/props/strip/ —
//  • concrete/concrete-buildings.glb — Old Concrete Building Pack (CC-BY-4.0,
//    Frid.blend): 3 lowpoly buildings ~8 m tall. The pack stacks all three
//    buildings AT THE ORIGIN (no node transforms — probed 2026-12-14), so the
//    loader buckets meshes under each top-level group node and normalises each
//    bucket into its own template.
//  • warehouse/old-warehouse.glb — ps1 old Warehouse (CC-BY-NC-4.0 ⚠
//    NON-COMMERCIAL, Wardster; flagged for operator review in asset.json +
//    manifest.json). Rip artefacts (probed): the gate plane and the 3 barrels
//    float INSIDE the building footprint and the CustomMeshCollider proxy is
//    an alpha-0 physics stub — the shell mesh alone is the clean part.
//  • construction/construction-building.glb — construction site building
//    (CC-BY-4.0, 00amza): single mesh shipped at CENTIMETRE scale
//    (±3396 × 3970 × ±2337); normalised to CONSTRUCTION_TARGET_H.
//  • signals/traffic-signals.glb — Econolite 8-inch EOI traffic signals
//    (CC-BY-4.0, Signalrenders): HEADS ONLY (no poles), 8 state variants
//    (4 lens states × 2 visor styles). Model space lays the head on its back
//    (lenses face −Y, sections stack along +Z with RED at +Z): the loader
//    bakes an R_x(−90°) into every part so the head stands red-on-top facing
//    +Z. Variant-A heads only (035/037/040/041 share the 96-tri clear visor;
//    the 065+ visor variant is invisible at roadside scale).
//
// Draw strategy (parallels cityProps.ts): everything instanced per chunk —
// buildings per (template, mesh-role), poles as one InstancedMesh, signal
// heads per state. Per head: housing (textured, shared geo+mat) + one merged
// "hardware" mesh (rim + clear backing + OFF lenses, vertex-colour baked —
// the propAssets.ts precedent; lens textures are flat-colour discs at this
// scale) + the ON lens alone when the variant glows (original emissive
// material, intensity clamped under the house bloom rule: coloured ≤ 1.1).
// ~20 draws per chunk for the whole strip dressing.
//
// Placement: 4 buildings per side per 256 m chunk (industrial mix, fronting
// the road, outside the corridor apron) + traffic signals every ~38 m
// alternating sides on the shoulder (lateral 8.4 m = road half 6 + 2.4),
// heads facing −tangent so the lens face turns toward the approaching driver
// (the chase cam reads lit states head-on). Deterministic mulberry32 per
// chunk (house seed pattern). Module-level geometries/materials carry
// userData.shared so chunk teardown never disposes them.
//
// Fallback discipline: loadStripProps() rides the boot world-asset race with
// the existing 3.5 s cap; a slow/failed fetch leaves T null and the builder
// returns the bare-strip group (the pre-2026-12-14 behaviour). Partial loads
// keep whatever categories arrived.

/** Normalised building template: ground at y=0, footprint centred on x/z. */
interface BuildingTemplate {
  group: THREE.Group;   // clone-source; children share geo/mat (userData.shared)
  halfW: number;        // footprint half-width (m)
  halfD: number;        // footprint half-depth (m)
  h: number;            // height (m)
  yawFix: number;       // extra yaw so the facade faces local +Z (visual-verified)
}

interface SignalTemplate {
  housing: THREE.BufferGeometry;
  housingMat: THREE.Material;
  hardware: THREE.BufferGeometry; // rim + clear + OFF lenses merged, vertex colours
  onLens: { geo: THREE.BufferGeometry; mat: THREE.Material } | null;
}

interface StripTemplates {
  concrete: BuildingTemplate[];
  warehouse: BuildingTemplate | null;
  construction: BuildingTemplate | null;
  signals: (SignalTemplate | null)[]; // [off, red, green, amber]
}

let T: StripTemplates | null = null;
let loading: Promise<void> | null = null;

/** Construction-site building ships at cm scale; normalise to this height. */
const CONSTRUCTION_TARGET_H = 11; // m
const POLE_H = 4.3;               // signal pole height (m)
const HEAD_HALF_H = 0.4;          // baked head spans y −0.4..+0.4 (0.8 m tall)
const SIGNAL_LAT = 8.4;           // shoulder lateral: road half 6 + 2.4
const LENS_ON_EMISSIVE = 1.05;    // house bloom rule: coloured ≤ 1.1

// Unlit-hardware vertex colours (dark tinted glass / near-black plastic).
const C_RIM = new THREE.Color(0x0c0c0e);
const C_CLEAR = new THREE.Color(0x131316);
const C_LENS_RED = new THREE.Color(0x301010);
const C_LENS_AMBER = new THREE.Color(0x302610);
const C_LENS_GREEN = new THREE.Color(0x10301a);

// Head nodes → template slot [off, red, green, amber] (variant A).
const HEAD_STATES: [string, number][] = [
  ['Cube.035', 0], ['Cube.041', 1], ['Cube.037', 2], ['Cube.040', 3],
];

// Model-space head lays on its back (lenses −Y, sections along Z, red +Z);
// R_x(−90°) stands it up: face +Z, red top, green bottom (probe-verified).
const RX_NEG90 = new THREE.Matrix4().makeRotationX(-Math.PI / 2);

let poleGeo: THREE.CylinderGeometry | null = null;
function getPoleGeometry(): THREE.CylinderGeometry {
  if (!poleGeo) {
    poleGeo = new THREE.CylinderGeometry(0.07, 0.09, POLE_H, 8);
    poleGeo.translate(0, POLE_H / 2, 0); // base at y=0
    poleGeo.userData.shared = true;
  }
  return poleGeo;
}

const poleMat = new THREE.MeshStandardMaterial({ color: 0x3a3d44, roughness: 0.55, metalness:0.55 });
poleMat.userData.shared = true;

const hardwareMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.4 });
hardwareMat.userData.shared = true;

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

function findNode(root: THREE.Object3D, name: string): THREE.Object3D | undefined {
  // GLTFLoader sanitises node names (spaces → `_`, dots stripped: the probe's
  // "building 1" arrives as "building_1", "Cube.035" as "Cube035"), so match
  // on the alphanumeric skeleton instead of the raw string.
  const want = name.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  let found: THREE.Object3D | undefined;
  root.traverse((o) => {
    if (found || !o.name) return;
    if (o.name.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() === want) found = o;
  });
  return found;
}

/** Bake a flat vertex colour into a geometry and strip extras so
 *  mergeGeometries agrees on the layout (propAssets.ts precedent). */
function bakeVertexColor(geo: THREE.BufferGeometry, color: THREE.Color): THREE.BufferGeometry {
  if (!geo.getAttribute('normal')) geo.computeVertexNormals();
  const n = geo.getAttribute('position').count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    col[i * 3] = color.r; col[i * 3 + 1] = color.g; col[i * 3 + 2] = color.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  for (const name of Object.keys(geo.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'color') geo.deleteAttribute(name);
  }
  return geo;
}

/** Lowest ground y across a template's meshes, stray-vertex proof: PS1-era
 *  rips carry lone low vertices (the warehouse shell's −4.39 m strays) that
 *  would otherwise lift the whole template off the ground via a plain bbox
 *  min. Take the lowest 1 m bin holding >= 4 vertices and its lowest vertex. */
function robustGroundY(meshes: THREE.Mesh[]): number {
  const counts = new Map<number, number>();
  const binMin = new Map<number, number>();
  for (const mesh of meshes) {
    const pos = mesh.geometry.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const b = Math.floor(y);
      counts.set(b, (counts.get(b) ?? 0) + 1);
      const cur = binMin.get(b);
      if (cur === undefined || y < cur) binMin.set(b, y);
    }
  }
  let ground = Infinity;
  for (const [b, n] of counts) {
    if (n >= 4 && b < ground) ground = binMin.get(b)!;
  }
  if (!Number.isFinite(ground)) {
    // Degenerate (tiny mesh): fall back to the plain bbox min.
    for (const mesh of meshes) {
      mesh.geometry.computeBoundingBox();
      const mn = mesh.geometry.boundingBox!.min.y;
      if (mn < ground) ground = mn;
    }
  }
  return Number.isFinite(ground) ? ground : 0;
}

/** Building template from any subtree: bake child meshes relative to the
 *  node's world matrix, ground at y=0, footprint centred on x/z. */
function makeBuildingTemplate(node: THREE.Object3D, yawFix = 0): BuildingTemplate | null {
  node.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(node.matrixWorld).invert();
  const group = new THREE.Group();
  node.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const geo = mesh.geometry.clone();
    geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, mesh.matrixWorld));
    geo.userData.shared = true; // template source: instanced meshes share it
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mm of mats) if (mm) mm.userData.shared = true;
    group.add(new THREE.Mesh(geo, mesh.material));
  });
  if (group.children.length === 0) return null;
  const meshes = group.children as THREE.Mesh[];
  const ground = robustGroundY(meshes);
  group.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(group);
  const cx = (box.min.x + box.max.x) / 2;
  const cz = (box.min.z + box.max.z) / 2;
  for (const child of meshes) {
    child.geometry.translate(-cx, -ground, -cz);
  }
  return {
    group,
    halfW: (box.max.x - box.min.x) / 2,
    halfD: (box.max.z - box.min.z) / 2,
    h: box.max.y - ground,
    yawFix,
  };
}

async function loadConcrete(out: StripTemplates): Promise<void> {
  try {
    const root = await loadGLB('models/props/strip/concrete/concrete-buildings.glb');
    // All three buildings stack at the origin: bucket by top-level group.
    // yawFix −π/2: the pack's window/graffiti facades sit on the local +X
    // face (probe + close-up evidence 2026-12-14); the placement yaw aims
    // local +Z at the road, so the facades need a quarter-turn to front it.
    for (const name of ['building 1', 'building 5', 'building 4']) {
      const node = findNode(root, name);
      if (!node) continue;
      const tpl = makeBuildingTemplate(node, -Math.PI / 2);
      if (tpl) out.concrete.push(tpl);
    }
  } catch { /* missing/broken file: category skipped */ }
}

async function loadWarehouse(out: StripTemplates): Promise<void> {
  try {
    const root = await loadGLB('models/props/strip/warehouse/old-warehouse.glb');
    // Shell mesh only — gate/barrels float inside the footprint (rip
    // artefact), the collider proxy is an alpha-0 stub.
    const node = findNode(root, 'oldWarehouse_buildingnAtlas_01_0');
    if (!node) return;
    out.warehouse = makeBuildingTemplate(node);
  } catch { /* missing/broken file: category skipped */ }
}

async function loadConstruction(out: StripTemplates): Promise<void> {
  try {
    const root = await loadGLB('models/props/strip/construction/construction-building.glb');
    const node = findNode(root, 'construction building_construction building_0');
    if (!node) return;
    const tpl = makeBuildingTemplate(node);
    if (!tpl) return;
    // cm-scale source: normalise to the target height.
    const s = CONSTRUCTION_TARGET_H / Math.max(tpl.h, 1e-6);
    for (const child of tpl.group.children) {
      (child as THREE.Mesh).geometry.scale(s, s, s);
    }
    tpl.halfW *= s; tpl.halfD *= s; tpl.h *= s;
    out.construction = tpl;
  } catch { /* missing/broken file: category skipped */ }
}

async function loadSignals(out: StripTemplates): Promise<void> {
  try {
    const root = await loadGLB('models/props/strip/signals/traffic-signals.glb');
    root.updateMatrixWorld(true);
    let housingGeo: THREE.BufferGeometry | null = null;
    let housingMat: THREE.Material | null = null;
    for (const [nodeName, state] of HEAD_STATES) {
      const head = findNode(root, nodeName);
      if (!head) continue;
      head.updateMatrixWorld(true);
      const inv = new THREE.Matrix4().copy(head.matrixWorld).invert();
      const hardwareParts: THREE.BufferGeometry[] = [];
      const onLensFound: { geo: THREE.BufferGeometry; mat: THREE.Material }[] = [];
      head.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry) return;
        const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as
          THREE.MeshStandardMaterial | undefined;
        const name = (mat?.name ?? '').toUpperCase();
        const geo = mesh.geometry.clone();
        geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, mesh.matrixWorld));
        geo.applyMatrix4(RX_NEG90); // stand the head up: face +Z, red top
        if (/GROOVEBACK/.test(name)) {
          if (!housingGeo && mat) {
            geo.userData.shared = true;
            housingGeo = geo;
            housingMat = mat;
            housingMat.userData.shared = true;
          } else geo.dispose(); // identical housing across variant-A heads
        } else if (/PLASTIC_RIM|EOI_CLEAR/.test(name)) {
          hardwareParts.push(bakeVertexColor(geo, /RIM/.test(name) ? C_RIM : C_CLEAR));
        } else if (/EOI_(GREEN|RED|AMBER)/.test(name)) {
          const color = /GREEN/.test(name) ? C_LENS_GREEN
            : /RED/.test(name) ? C_LENS_RED : C_LENS_AMBER;
          if (/_ON/.test(name)) {
            if (onLensFound.length === 0 && mat) {
              const m2 = mat.clone() as THREE.MeshStandardMaterial;
              m2.emissiveIntensity = LENS_ON_EMISSIVE; // bloom rule: coloured ≤ 1.1
              m2.userData.shared = true;
              geo.userData.shared = true;
              onLensFound.push({ geo, mat: m2 });
            } else geo.dispose();
          } else {
            hardwareParts.push(bakeVertexColor(geo, color));
          }
        } else {
          geo.dispose(); // unknown part: drop
        }
      });
      if (!housingGeo) continue;
      const hardware = hardwareParts.length > 0
        ? mergeGeometries(hardwareParts, false)
        : null;
      if (!hardware) continue;
      hardware.userData.shared = true;
      out.signals[state] = {
        housing: housingGeo,
        housingMat: housingMat!,
        hardware,
        onLens: onLensFound.length > 0 ? onLensFound[0] : null,
      };
    }
  } catch { /* missing/broken file: category skipped */ }
}

/** Boot-time load; never rejects (partial/missing files degrade gracefully).
 *  Rides the existing 3.5 s world-asset cap in main.ts. */
export function loadStripProps(): Promise<void> {
  loading ??= (async () => {
    const out: StripTemplates = {
      concrete: [], warehouse: null, construction: null,
      signals: [null, null, null, null],
    };
    await Promise.allSettled([
      loadConcrete(out), loadWarehouse(out), loadConstruction(out), loadSignals(out),
    ]);
    T = out;
  })();
  return loading;
}

/** Edit-mode catalog accessor (build plan S5 footprint deviation, documented
 *  in the plan): the template cache is module-private and the item catalog
 *  cannot exist without read access. Read-only — no behaviour change.
 *  (SignalTemplate/StripTemplates stay module-private; the catalog adapter
 *  consumes them structurally.) */
export function getStripTemplates(): StripTemplates | null {
  return T;
}

/**
 * One 256 m chunk of drag-strip roadside dressing: industrial buildings
 * flanking the strip + traffic signals on the shoulder. Build-time only;
 * zero per-frame cost. Falls back to the bare strip when the asset pass has
 * not arrived (the pre-2026-12-14 behaviour).
 */
export function buildDragPropsChunk(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
): { group: THREE.Group } {
  const group = new THREE.Group();
  if (!T) return { group };
  const t = T; // capture: module-level `let` loses narrowing inside closures
  const per = spine.samplesPerChunk();
  const i0 = chunkIndex * per;
  const i1 = Math.min(spine.samples.length - 1, i0 + per);
  if (i1 <= i0) return { group };

  const rnd = mulberry32(def.seed + chunkIndex * 7919);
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

  // ── buildings: 4 per side, industrial mix, fronting the road ──────────────
  const pool: { tpl: BuildingTemplate; w: number }[] = [];
  t.concrete.forEach((bp) => pool.push({ tpl: bp, w: 0.62 / Math.max(1, t.concrete.length) }));
  if (t.warehouse) pool.push({ tpl: t.warehouse, w: 0.22 });
  if (t.construction) pool.push({ tpl: t.construction, w: 0.16 });
  const all = pool.map((p) => p.tpl);
  const totalW = pool.reduce((s, p) => s + p.w, 0);
  const pick = (): BuildingTemplate => {
    let r = rnd() * totalW;
    for (const p of pool) { r -= p.w; if (r <= 0) return p.tpl; }
    return pool[pool.length - 1].tpl;
  };

  const byTpl: THREE.Matrix4[][] = all.map(() => []);
  if (pool.length > 0) {
    // Operator 2026-12-15 ("add many more buildings"): TWO depth rows per
    // side — a near band fronting the road plus a deeper row for skyline
    // density — × 4 slots each = 8 buildings per side per chunk (was 4).
    // The rows interleave along the chunk (row 1 offset half a slot) so they
    // don't stand in pairs; the deeper row stays inside the terrain half-width
    // and clear of vegInnerLat (56) once the footprint half-diagonal is added.
    const ROWS: readonly [number, number][] = [[16, 25], [30, 42]];
    for (const side of [1, -1]) {
      for (let row = 0; row < ROWS.length; row++) {
        const [latMin, latMax] = ROWS[row];
        for (let k = 0; k < 4; k++) {
          const u = row === 0
            ? (k + 0.2 + rnd() * 0.6) / 4
            : ((k + 0.2 + rnd() * 0.6) / 4 + 0.5) % 1;
          const idx = THREE.MathUtils.clamp(
            Math.floor(THREE.MathUtils.lerp(i0, i1, u)), 0, spine.samples.length - 1,
          );
          const sm = spine.samples[idx];
          const tpl = pick();
          const ti = all.indexOf(tpl);
          const halfDiag = Math.hypot(tpl.halfW, tpl.halfD);
          // Near-roadside band first, pushed clear of the corridor apron by the
          // footprint half-diagonal; capped inside the terrain half-width.
          let lat = latMin + rnd() * (latMax - latMin);
          lat = Math.max(lat, def.corridorHalf + 1.5 + halfDiag);
          lat = Math.min(lat, def.terrainHalfWidth - 4);
          const x = sm.x + sm.sx * side * lat;
          const z = sm.z + sm.sz * side * lat;
          const y = heightAt(x, z, def, side * lat, sm.bank, sm.elev) - 0.15;
          const yaw = Math.atan2(-sm.sx * side, -sm.sz * side) + tpl.yawFix;
          byTpl[ti].push(m.clone().compose(pos.set(x, y, z), q.setFromAxisAngle(up, yaw), one));
        }
      }
    }
    all.forEach((tpl, ti) => {
      const mats = byTpl[ti];
      if (mats.length === 0) return;
      tpl.group.children.forEach((child) => {
        const mesh = child as THREE.Mesh;
        addInst(mesh.geometry, mesh.material as THREE.Material, mats);
      });
    });
  }

  // ── signals: ~38 m spacing, alternating sides, heads facing −tangent ──────
  if (t.signals.some(Boolean)) {
    const poleMats: THREE.Matrix4[] = [];
    const housingMats: THREE.Matrix4[] = [];
    const byState: THREE.Matrix4[][] = [[], [], [], []];
    const spacingSamples = Math.max(4, Math.round(38 / Math.max(0.5, def.sampleSpacing)));
    let side = rnd() < 0.5 ? 1 : -1;
    let i = i0 + Math.round((10 + rnd() * 16) / Math.max(0.5, def.sampleSpacing));
    while (i <= i1) {
      const sm = spine.samples[i];
      const x = sm.x + sm.sx * side * SIGNAL_LAT;
      const z = sm.z + sm.sz * side * SIGNAL_LAT;
      const y = heightAt(x, z, def, side * SIGNAL_LAT, sm.bank, sm.elev);
      const yaw = Math.atan2(-sm.tx, -sm.tz); // lens face toward approaching driver
      const r = rnd();
      let state = r < 0.52 ? 0 : r < 0.70 ? 1 : r < 0.88 ? 2 : 3;
      if (!t.signals[state]) state = t.signals.findIndex((s) => s !== null);
      if (state >= 0) {
        poleMats.push(m.clone().compose(pos.set(x, y, z), q.identity(), one));
        const headM = m.clone().compose(
          pos.set(x, y + POLE_H + HEAD_HALF_H, z), q.setFromAxisAngle(up, yaw), one,
        );
        housingMats.push(headM);
        byState[state].push(headM);
      }
      side = -side;
      i += spacingSamples + Math.round((rnd() - 0.5) * 5);
    }
    addInst(getPoleGeometry(), poleMat, poleMats);
    const first = t.signals.find((s) => s !== null);
    if (first) addInst(first.housing, first.housingMat, housingMats);
    t.signals.forEach((tpl, state) => {
      if (!tpl || byState[state].length === 0) return;
      addInst(tpl.hardware, hardwareMat, byState[state]);
      if (tpl.onLens) addInst(tpl.onLens.geo, tpl.onLens.mat, byState[state]);
    });
  }

  return { group };
}
