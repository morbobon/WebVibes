// Metropol City Streets dressing (operator 2026-12-15: "create a new city
// ... Metropol City Streets ... that uses the new building attached instead
// of the old homemade ones"): the operator-supplied building packs staged
// under public/models/props/city/ —
//  • skyscrapers/skyscrapers.glb — the operator's Skyscrapers.fbx converted
//    in Blender 5.3 (tools/convert_fbx_glb.py, 0.35 decimate): 7 towers,
//    133-238 m, real-world metres. Skyline row.
//  • low-poly-buildings/low-poly-city-buildings.glb — smooth998 CC-BY-4.0:
//    22 mid-rise buildings at ~1 unit ≈ 10 m; normalised into an 8-34 m band.
//  • background-buildings/super-lowpoly-background-buildings.glb — Jungle
//    Jim CC-BY-4.0 (decimated + 512 px textures for the 24 MB asset cap):
//    10 named backdrop buildings, 29-180 m; the 233 m-wide city block is
//    scaled 0.45 to fit the band.
//  • modular-roads/modular-roads.glb — Mexnikt CC-BY-4.0: the Road1
//    intersection junction layouts (cm scale) become one CROSSING per chunk,
//    centred on the spine and yawed across it (×0.01133 → 13.6 m wide
//    streets, 34 m cross): the stubs protrude ~8 m past the ribbon edges on
//    both sides, so the downtown grid reads as streets crossing at ~90°.
//
// Draw strategy (parallels stripProps.ts): everything instanced per chunk —
// one InstancedMesh per (template, mesh-child), zero per-frame cost. The
// fallback discipline matches the strip: loadMetropolProps() rides the boot
// world-asset race; a slow/failed fetch leaves the track with its bare road.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import type { TrackDef } from './trackDef';
import type { TrackSpine } from './track';
import { heightAt, mulberry32 } from './terrain';
import type { CrossLane } from '../ai/crossTraffic';

interface BuildingTemplate {
  group: THREE.Group;   // meshes baked relative to the node, grounded at y=0
  halfW: number;        // footprint half-extents (post-scale)
  halfD: number;
  h: number;            // height above ground (post-scale)
}

interface MetropolTemplates {
  lowpoly: BuildingTemplate[];  // 8-34 m mid-rises (near + mid rows)
  towers: BuildingTemplate[];   // 133-238 m skyscrapers (mid + far rows)
  backdrop: BuildingTemplate[]; // 29-180 m silhouettes (far row)
  crossings: BuildingTemplate[]; // modular-road intersections (cm → ×0.008)
  deck: BuildingTemplate | null; // Road1High viaduct segment (cm → ×0.01)
}

// The elevated deck (operator 2026-12-15: "different paths around"): the
// pack's Road1High viaduct — 12 m wide, piers to the ground, guardrails and
// piers baked in — crosses the downtown grid at these loop fractions, one
// 130 m span each (13 × 10 m segments). CrossTrafficFleet puts cars on them.
const OVERPASS_FRACS = [0.16, 0.5, 0.83] as const;
const DECK_SEGS = 13;      // segments per span
const DECK_SEG_LEN = 10;   // metres (Road1High is a 10 m piece)
const DECK_RANGE = 55;     // half-span the crossing cars run (metres)

let T: MetropolTemplates | null = null;
let loading: Promise<void> | null = null;

// Crossing pieces ship in centimetres (junction cross-street = 1200 units
// wide × 3000 long). ×0.0113333 ( = 1.1333 m per m ) puts the cross-street
// at ~13.6 m wide and ~34 m long: centred on the spine its stubs reach
// ±17 m = the 9 m ribbon half-width + ~8 m protrusion, so the side street
// reads ACROSS the boulevard at ~90° instead of parked beside it (operator
// 2026-12-15: "there are no crosssings - the streets should be mainly
// 90 deg"). The junction's tangent-direction pads ride under the ribbon.
const CROSS_SCALE = 0.0113333;
// The 233 m-wide "Low-poly city block1_8" overhangs any band it lands in;
// 0.45 brings its half-diagonal inside the far-row clamp.
const BLOCK_SCALE = 0.45;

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
  // GLTFLoader sanitises node names (spaces → `_`, dots stripped), so match
  // on the alphanumeric skeleton instead of the raw string (stripProps).
  const want = name.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  let found: THREE.Object3D | undefined;
  root.traverse((o) => {
    if (found || !o.name) return;
    if (o.name.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() === want) found = o;
  });
  return found;
}

/** Lowest ground y across a template's meshes (stripProps precedent: PS1-era
 *  rips carry lone low vertices that would lift the template off the ground
 *  via a plain bbox min). Lowest 1 m bin holding >= 4 vertices wins. */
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
    for (const mesh of meshes) {
      mesh.geometry.computeBoundingBox();
      const mn = mesh.geometry.boundingBox!.min.y;
      if (mn < ground) ground = mn;
    }
  }
  return Number.isFinite(ground) ? ground : 0;
}

/** Decimated-pack sliver filter: a ground-level mesh flat in one axis is a
 *  rip artefact (the backdrop pack's zero-depth fins), and a tiny flat plane
 *  anywhere is a stray cap. Both would read as floating scraps. */
function isSliver(mesh: THREE.Mesh): boolean {
  mesh.geometry.computeBoundingBox();
  const bb = mesh.geometry.boundingBox!;
  const sx = bb.max.x - bb.min.x;
  const sy = bb.max.y - bb.min.y;
  const sz = bb.max.z - bb.min.z;
  const minDim = Math.min(sx, sy, sz);
  if (minDim < 0.05 && bb.min.y < 1.0) return true;      // ground-level fin
  if (sx * sz < 0.05 && sy < 0.1) return true;           // tiny stray plane
  return false;
}

interface TemplateOpts {
  /** Ground plane in node space. Default: robustGroundY (lowest populated
   *  bin). Road kits carry the drive surface at y=0 with the slab hanging
   *  below, so robust grounding would lift the template into the air —
   *  pass 0 for those. */
  groundOverride?: number;
  /** Drop meshes by name (kit artefacts that must not ride the template). */
  meshFilter?: (mesh: THREE.Mesh) => boolean;
}

/** Building template from any subtree: bake child meshes relative to the
 *  node's world matrix, drop slivers, ground at y=0, footprint centred. */
function makeTemplate(node: THREE.Object3D, opts: TemplateOpts = {}): BuildingTemplate | null {
  node.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(node.matrixWorld).invert();
  const group = new THREE.Group();
  node.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    if (isSliver(mesh)) return;
    if (opts.meshFilter && !opts.meshFilter(mesh)) return;
    const geo = mesh.geometry.clone();
    geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, mesh.matrixWorld));
    geo.userData.shared = true; // template source: instanced meshes share it
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mm of mats) if (mm) mm.userData.shared = true;
    group.add(new THREE.Mesh(geo, mesh.material));
  });
  if (group.children.length === 0) return null;
  const meshes = group.children as THREE.Mesh[];
  const ground = opts.groundOverride ?? robustGroundY(meshes);
  group.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(group);
  const cx = (box.min.x + box.max.x) / 2;
  const cz = (box.min.z + box.max.z) / 2;
  for (const child of meshes) child.geometry.translate(-cx, -ground, -cz);
  return {
    group,
    halfW: (box.max.x - box.min.x) / 2,
    halfD: (box.max.z - box.min.z) / 2,
    h: box.max.y - ground,
  };
}

function scaleTemplate(tpl: BuildingTemplate, s: number): void {
  for (const child of tpl.group.children) {
    (child as THREE.Mesh).geometry.scale(s, s, s);
  }
  tpl.halfW *= s; tpl.halfD *= s; tpl.h *= s;
}

async function loadLowpoly(out: MetropolTemplates): Promise<void> {
  try {
    const root = await loadGLB('models/props/city/low-poly-buildings/low-poly-city-buildings.glb');
    const container = findNode(root, 'GLTF_SceneRootNode') ?? root;
    // 22 top-level groups (one building each; ~1 unit ≈ 10 m). Normalise into
    // a deterministic 8-34 m band so the near row reads as mid-rises.
    for (const child of container.children) {
      const tpl = makeTemplate(child);
      if (!tpl || tpl.h < 0.1) continue;
      const target = 8 + ((out.lowpoly.length * 7) % 27);
      scaleTemplate(tpl, target / tpl.h);
      out.lowpoly.push(tpl);
    }
  } catch { /* missing/broken file: category skipped */ }
}

async function loadTowers(out: MetropolTemplates): Promise<void> {
  try {
    const root = await loadGLB('models/props/city/skyscrapers/skyscrapers.glb');
    // 7 towers at real-world metres (133-238 m): native scale, skyline row.
    for (let i = 1; i <= 7; i++) {
      const node = findNode(root, 'Skyscraper' + i);
      if (!node) continue;
      const tpl = makeTemplate(node);
      if (tpl) out.towers.push(tpl);
    }
  } catch { /* missing/broken file: category skipped */ }
}

async function loadBackdrop(out: MetropolTemplates): Promise<void> {
  try {
    const root = await loadGLB('models/props/city/background-buildings/super-lowpoly-background-buildings.glb');
    // Named building groups ("Low-poly Building N by JJ", "Low-poly city
    // block1_8") — traverse-collect them instead of taking container
    // children (the Sketchfab chain nests GLTF_SceneRootNode twice).
    const groups: THREE.Object3D[] = [];
    root.traverse((o) => {
      if (/^(low-poly building|low-poly city block)/i.test(o.name)) groups.push(o);
    });
    for (const g of groups) {
      const tpl = makeTemplate(g);
      if (!tpl) continue;
      if (tpl.halfW > 90) scaleTemplate(tpl, BLOCK_SCALE); // the 233 m block
      out.backdrop.push(tpl);
    }
  } catch { /* missing/broken file: category skipped */ }
}

async function loadCrossings(out: MetropolTemplates): Promise<void> {
  try {
    const root = await loadGLB('models/props/city/modular-roads/modular-roads.glb');
    const rootNode = findNode(root, 'RootNode');
    if (!rootNode) return;
    for (const name of [
      'Road1Intersection1', 'Road1Intersection2', 'Road1Intersection3',
      'Road1Intersection4', 'Road1Intersection5',
    ]) {
      const node = findNode(rootNode, name);
      if (!node) continue;
      // Each intersection node is a full junction layout: cross surface +
      // nested Road1_1 arm strips + Guardrail* meshes whose geometry carries
      // baked world-space y (24-44 m — probe 2026-12-15) + occasionally a
      // sign piece. Keep the road meshes only (y band ±2 m in raw cm units),
      // grounded at the drive surface (node y=0); the plaza square piece
      // (Intersection5) keeps a single mesh and is rejected below.
      const tpl = makeTemplate(node, {
        groundOverride: 0,
        meshFilter: (mesh) => {
          if (/guardrail/i.test(mesh.name)) return false;
          mesh.geometry.computeBoundingBox();
          const bb = mesh.geometry.boundingBox!;
          return bb.min.y > -200 && bb.max.y < 200;
        },
      });
      if (!tpl) continue;
      if (tpl.group.children.length < 2) continue; // single-mesh plaza: not a cross
      scaleTemplate(tpl, CROSS_SCALE); // cm → 13.6 m streets / 34 m cross
      out.crossings.push(tpl);
    }
  } catch { /* missing/broken file: category skipped */ }
}

async function loadDeck(out: MetropolTemplates): Promise<void> {
  try {
    const root = await loadGLB('models/props/city/modular-roads/modular-roads.glb');
    const node = findNode(root, 'Road1High');
    if (!node) return;
    const tpl = makeTemplate(node);
    if (!tpl) return;
    scaleTemplate(tpl, 0.01); // cm → m: 12 m wide, 10 m segment, 8.4 m piers
    out.deck = tpl;
  } catch { /* missing/broken file: category skipped */ }
}

/** Boot-time load; never rejects (partial/missing files degrade gracefully).
 *  Rides the existing 3.5 s world-asset cap in main.ts. */
export function loadMetropolProps(): Promise<void> {
  loading ??= (async () => {
    const out: MetropolTemplates = {
      lowpoly: [], towers: [], backdrop: [], crossings: [], deck: null,
    };
    await Promise.allSettled([
      loadLowpoly(out), loadTowers(out), loadBackdrop(out),
      loadCrossings(out), loadDeck(out),
    ]);
    T = out;
  })();
  return loading;
}

/** Edit-mode catalog accessor (build plan S5 footprint deviation, documented
 *  in the plan): the template cache is module-private and the item catalog
 *  cannot exist without read access. Read-only — no behaviour change. */
export function getMetropolTemplates(): MetropolTemplates | null {
  return T;
}

/** World pose of each overpass anchor: centre on the spine + the unit
 *  perpendicular axis the deck (and its crossing traffic) runs along. */
interface OverpassAnchor { x: number; z: number; px: number; pz: number; idx: number; }

export function metropolOverpassAnchors(spine: TrackSpine): OverpassAnchor[] {
  const out: OverpassAnchor[] = [];
  const n = spine.samples.length;
  for (const f of OVERPASS_FRACS) {
    const idx = THREE.MathUtils.clamp(Math.floor(f * n), 0, n - 1);
    const sm = spine.samples[idx];
    // the deck crosses the grid along the spine's SIDE vector (left normal)
    out.push({ x: sm.x, z: sm.z, px: sm.sx, pz: sm.sz, idx });
  }
  return out;
}

/** Crossing-traffic lanes on the decks: two ways per overpass, offset apart,
 *  looping over the span. Rides the same anchors the builder instanced. */
export function metropolCrossLanes(def: TrackDef, spine: TrackSpine): CrossLane[] {
  const lanes: CrossLane[] = [];
  const anchors = metropolOverpassAnchors(spine);
  for (let a = 0; a < anchors.length; a++) {
    const an = anchors[a];
    const deckY = 8.55; // Road1High deck top after grounding (8.4 m piers)
    for (const dir of [1, -1] as const) {
      lanes.push({
        ox: an.x, oz: an.z,
        dx: an.px * dir, dz: an.pz * dir,
        y: deckY,
        range: DECK_RANGE,
        speed: 12 + (a % 3) * 1.5,
        offset: 3.2,
        phase: (a * 0.37 + (dir === 1 ? 0 : 0.5)) % 1,
      });
    }
  }
  void def;
  return lanes;
}

// Placement bands (lat = metres off the spine centreline; terrain ±140):
//   near 16-28   mid-rises fronting the boulevard (keep-out at the crossing)
//   mid  60-80   mid-rise / tower mix (keep-out around the crossing)
//   far  100-130 skyline towers + backdrop silhouettes. Operator 2026-12-15:
//                "keep heights, widen setbacks" — the native 133-238 m towers
//                move off the spine; placeSide's clamp lifts them inside
//                terrainHalfWidth − halfDiag − 2 where the band overruns.
//   cross  the modular-road strip is CENTRED on the spine at uInt (stubs
//          protrude ~8 m past the ribbon edges at ~90°); the near/mid rows
//          keep out of its u-window so nothing grows through the side street.
const ROW_NEAR: readonly [number, number] = [16, 28];
const ROW_MID: readonly [number, number] = [60, 80];
const ROW_FAR: readonly [number, number] = [100, 130];

/**
 * One 256 m chunk of Metropol dressing: mid-rises fronting the road, a
 * skyline row behind, and one modular-road crossing reading as a side
 * street. Build-time only; zero per-frame cost. Falls back to the bare
 * group when the asset pass has not arrived.
 */
export function buildMetropolPropsChunk(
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

  // The crossing owns a u-window along the chunk; mid-row slots keep out of
  // it so no tower grows through the intersection.
  const uInt = 0.3 + rnd() * 0.4;
  const CROSS_KEEPOUT = 0.09;

  // ── overpasses: the pack's Road1High viaduct crossing the grid where an
  //    anchor sample lands in this chunk (13 × 10 m segments per span) ──────
  if (t.deck) {
    const anchors = metropolOverpassAnchors(spine);
    for (let a = 0; a < anchors.length; a++) {
      const an = anchors[a];
      if (an.idx < i0 || an.idx > i1) continue;
      const sm = spine.samples[an.idx];
      const yaw = Math.atan2(an.px, an.pz); // segment local Z along the deck
      const mats: THREE.Matrix4[] = [];
      for (let k = 0; k < DECK_SEGS; k++) {
        const s = (k - (DECK_SEGS - 1) / 2) * DECK_SEG_LEN;
        const x = an.x + an.px * s;
        const z = an.z + an.pz * s;
        const y = heightAt(x, z, def, s, sm.bank, sm.elev) - 0.05;
        mats.push(m.clone().compose(pos.set(x, y, z), q.setFromAxisAngle(up, yaw), one));
      }
      t.deck.group.children.forEach((child) => {
        const mesh = child as THREE.Mesh;
        addInst(mesh.geometry, mesh.material as THREE.Material, mats);
      });
    }
  }

  // ── crossing: one per chunk, CENTRED on the spine and yawed across it so
  //    the strip's stubs protrude past both ribbon edges at ~90° (operator
  //    2026-12-15: "there are no crosssings - the streets should be mainly
  //    90 deg"). No ribbon skip-window: the strip's drive surface is grounded
  //    at terrain −0.05 while the ribbon top rides +0.02 above it, so the
  //    surfaces are 7 cm apart — non-coplanar, the ribbon wins the ±9 m
  //    overlap cleanly and the stubs read out of its edges. ─────────────────
  if (t.crossings.length > 0) {
    const tpl = t.crossings[chunkIndex % t.crossings.length];
    const idx = THREE.MathUtils.clamp(
      Math.floor(THREE.MathUtils.lerp(i0, i1, uInt)), 0, spine.samples.length - 1,
    );
    const sm = spine.samples[idx];
    const x = sm.x;
    const z = sm.z;
    // −0.16 (not −0.05): the cross's curb lip tops out ~0.17 m above its drive
    // surface at CROSS_SCALE; sunk 16 cm the lip stays under the +0.02 ribbon
    // top instead of poking a raised line through the boulevard.
    const y = heightAt(x, z, def, 0, sm.bank, sm.elev) - 0.16;
    const yaw = Math.atan2(sm.sx, sm.sz); // one arm pair along the side axis
    const mats: THREE.Matrix4[] = [
      m.clone().compose(pos.set(x, y, z), q.setFromAxisAngle(up, yaw), one),
    ];
    tpl.group.children.forEach((child) => {
      const mesh = child as THREE.Mesh;
      addInst(mesh.geometry, mesh.material as THREE.Material, mats);
    });
  }

  // ── near row: 5 mid-rises per side fronting the boulevard (crossing
  //    keep-out: no mid-rise may grow through the side-street stubs) ────────
  if (t.lowpoly.length > 0) {
    for (const side of [1, -1]) {
      for (let k = 0; k < 5; k++) {
        const u = (k + 0.15 + rnd() * 0.7) / 5;
        if (Math.abs(u - uInt) < CROSS_KEEPOUT) continue;
        const tpl = t.lowpoly[Math.floor(rnd() * t.lowpoly.length)];
        placeSide(tpl, u, ROW_NEAR, 0.6, side);
      }
    }
  }

  // ── mid row: 3 per side, low-poly / tower mix, crossing keep-out ─────────
  for (const side of [1, -1]) {
    for (let k = 0; k < 3; k++) {
      const u = (k + 0.2 + rnd() * 0.6) / 3;
      if (Math.abs(u - uInt) < CROSS_KEEPOUT) continue; // plaza gap
      const tpl = rnd() < 0.7 && t.lowpoly.length > 0
        ? t.lowpoly[Math.floor(rnd() * t.lowpoly.length)]
        : t.towers.length > 0
          ? t.towers[Math.floor(rnd() * t.towers.length)]
          : null;
      if (!tpl) continue;
      placeSide(tpl, u, ROW_MID, 0.4, side);
    }
  }

  // ── far row: 4 per side, skyline towers + backdrop silhouettes ───────────
  for (const side of [1, -1]) {
    for (let k = 0; k < 4; k++) {
      const u = (k + 0.1 + rnd() * 0.8) / 4;
      if (Math.abs(u - uInt) < CROSS_KEEPOUT * 0.5) continue;
      const useTower = t.towers.length > 0 && (rnd() < 0.55 || t.backdrop.length === 0);
      const tpl = useTower
        ? t.towers[Math.floor(rnd() * t.towers.length)]
        : t.backdrop[Math.floor(rnd() * t.backdrop.length)];
      placeSide(tpl, u, ROW_FAR, 0.8, side);
    }
  }

  /** Place one template on `side` at (u, latBand), grounded on the terrain,
   *  yawed roughly along the street with a little jitter. */
  function placeSide(tpl: BuildingTemplate, u: number, band: readonly [number, number], yawJitter: number, side: number): void {
    const idx = THREE.MathUtils.clamp(
      Math.floor(THREE.MathUtils.lerp(i0, i1, u)), 0, spine.samples.length - 1,
    );
    const sm = spine.samples[idx];
    const halfDiag = Math.hypot(tpl.halfW, tpl.halfD);
    let lat = band[0] + rnd() * (band[1] - band[0]);
    lat = Math.max(lat, def.corridorHalf + 1.5 + halfDiag);
    lat = Math.min(lat, def.terrainHalfWidth - halfDiag - 2);
    if (lat < def.corridorHalf + 1.5 + halfDiag) return; // no room: skip
    const x = sm.x + sm.sx * side * lat;
    const z = sm.z + sm.sz * side * lat;
    const y = heightAt(x, z, def, side * lat, sm.bank, sm.elev) - 0.15;
    // street-parallel: local +Z along the spine tangent, plus a little jitter
    const yaw = Math.atan2(sm.tx, sm.tz) + yawJitter * (rnd() - 0.5);
    const mats: THREE.Matrix4[] = [
      m.clone().compose(pos.set(x, y, z), q.setFromAxisAngle(up, yaw), one),
    ];
    tpl.group.children.forEach((child) => {
      const mesh = child as THREE.Mesh;
      addInst(mesh.geometry, mesh.material as THREE.Material, mats);
    });
  }

  return { group };
}
