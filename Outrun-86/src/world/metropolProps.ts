// Metropol building packs (operator 2026-12-15: "create a new city ... that
// uses the new building attached instead of the old homemade ones"): the
// operator-supplied packs staged under public/models/props/city/ —
//  • skyscrapers/skyscrapers.glb — the operator's Skyscrapers.fbx converted
//    in Blender 5.3 (tools/convert_fbx_glb.py, 0.35 decimate): 7 towers,
//    133-238 m, real-world metres.
//  • low-poly-buildings/low-poly-city-buildings.glb — smooth998 CC-BY-4.0:
//    22 mid-rise buildings at ~1 unit ≈ 10 m; normalised into an 8-34 m band.
//  • background-buildings/super-lowpoly-background-buildings.glb — Jungle
//    Jim CC-BY-4.0 (decimated + 512 px textures for the 24 MB asset cap):
//    10 named backdrop buildings, 29-180 m; the 233 m-wide city block is
//    scaled 0.45 to fit the band.
//  • modular-roads/modular-roads.glb — Mexnikt CC-BY-4.0: the Road1 junction
//    layouts (crossings) + the Road1High deck segment.
//
// Metro rebuild 2026-12-15 (docs/metro-rebuild-build-plan.md): the per-chunk
// dressing builder is GONE — the rebuilt map is the flat kit-road circuit
// with "nothing in it" (the kitRoads gate stands down ribbon/props/signs/
// vegetation in main.ts). What stays is the LOADER half: the templates feed
// the editor catalog (itemCatalog's City + Roads entries) and, from M2 on,
// the kit-road extraction (Road1 straight + Road1_45deg corner) that draws
// the map's surface. loadMetropolProps() rides the boot world-asset race; a
// slow/failed fetch degrades gracefully (catalog entries missing, map loads).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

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
  // Metro rebuild M2 (docs/metro-rebuild-build-plan.md §1.9): the kit-road
  // pieces that DRAW the map's surface — Road1 straight + Road1_45deg corner,
  // native scale (cm → ×0.01), guardrails kept, origin kept (see keepOrigin).
  kit: { straight: BuildingTemplate | null; corner45: BuildingTemplate | null };
}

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
  /** Kit-road pieces (Metro rebuild M2): keep the authored node-local
   *  coordinates — skip the bbox-centring translate so the template space
   *  IS the space tools/gen-metro-layout.mjs solves the ring in (the
   *  placement math + the joint verifier depend on that equality). */
  keepOrigin?: boolean;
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
  if (!opts.keepOrigin) {
    for (const child of meshes) child.geometry.translate(-cx, -ground, -cz);
  }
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

// Metro rebuild M2: the kit-road pieces (Road1 straight + Road1_45deg corner).
// groundOverride 0 + keepOrigin: the template space IS the authored node-local
// space (all node transforms in the GLB are identity — probe-piece-tree
// 2026-12-15), which is the space the layout generator solves in. Guardrails
// stay (they are the road's look; the isSliver filter keeps them: minDim
// ≥ 20 cm, measured). cm → ×0.01 like every other road kit piece.
async function loadKitPieces(out: MetropolTemplates): Promise<void> {
  try {
    const root = await loadGLB('models/props/city/modular-roads/modular-roads.glb');
    const rootNode = findNode(root, 'RootNode');
    if (!rootNode) return;
    const straight = findNode(rootNode, 'Road1');
    const corner = findNode(rootNode, 'Road1_45deg');
    if (straight) {
      const tpl = makeTemplate(straight, { groundOverride: 0, keepOrigin: true });
      if (tpl) { scaleTemplate(tpl, 0.01); out.kit.straight = tpl; }
    }
    if (corner) {
      const tpl = makeTemplate(corner, { groundOverride: 0, keepOrigin: true });
      if (tpl) { scaleTemplate(tpl, 0.01); out.kit.corner45 = tpl; }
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
      kit: { straight: null, corner45: null },
    };
    await Promise.allSettled([
      loadLowpoly(out), loadTowers(out), loadBackdrop(out),
      loadCrossings(out), loadDeck(out), loadKitPieces(out),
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
