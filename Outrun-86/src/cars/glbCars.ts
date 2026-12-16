import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { registerCarPaint } from './carFill';
import { applyLensShade, bakeClusterShade } from '../render/lensShade';

// Phase 23 — operator-provided Sketchfab car GLBs (public/models/cars/):
//   generic-pack.glb   10 civvy bodies (Comrade1280, CC-BY-4.0)
//   generic-kit.glb     6 civvy cars   (Jungle Jim, CC-BY-4.0)
//   gallo-99.glb        police interceptor (Zhabotinsky, CC-BY-4.0)
//   porsche-gt3rs.glb   rival          (007/tangwang920, CC-BY-4.0)
//   delorean-alpha5.glb rival          (Ddiaz Design, CC-BY-NC-SA-4.0)
//   asphalt8-traffic.glb 11 traffic bodies (amogusstrikesback2; the glTF
//                         extras state CC-BY-4.0, Sketchfab licence itself
//                         unverified per the asset manifest — operator-provided)
// Provenance lives in public/manifest.json (uploader-declared licences, the
// manifest-driven Credits overlay credits them in-game).
//
// LOADER CONTRACT (house rules kept):
//   • loaded ONCE at boot (main.ts races it against a timeout) into a
//     module-level bank; fleets READ it in their constructors — zero
//     allocation per frame anywhere on this path.
//   • every car unit is BAKED to world space, merged per ORIGINAL material
//     (textures / emissive lamps survive the merge; draw cost per car = its
//     material count, not its mesh count), then normalized: uniform scale to
//     a target length, ground minY → 0, XZ recentre, yaw so the model front
//     faces the game front (−Z).
//   • orientation is RESOLVED FROM NODE NAMES, never hardcoded: the pack's
//     unsuffixed-wheel axle (probe-verified on all ten bodies), the kit's
//     Wheel FL/FR vs RL/RR, gallo's Headlights vs Brakelights, porsche's
//     3DWheel Front vs Rear, delorean's headlights vs taillights. three's
//     GLTFLoader sanitizes node names (spaces → underscores), so every
//     regex below is separator-tolerant.
//   • KHR_materials_transmission (kit / porsche / delorean glass) is folded
//     to an opacity blend at load — the house bans transmission passes on
//     fleet cars (cruiserMesh precedent).
//   • a failed / timed-out load yields null: fleets fall back to their
//     procedural variants untouched.
//
// Orientation maths: a yaw θ about +Y maps the model front dir d to (0,0,−1)
// iff d = (sin θ, 0, −cos θ), i.e. θ = atan2(d.x, −d.z). Verified against
// the probe contact sheet: gallo d=(1,0)→θ=π/2, porsche/delorean d=(0,1)→θ=π.

export interface CarUnitMesh {
  geo: THREE.BufferGeometry;
  mat: THREE.Material;
  /** True when this merged bucket is the model's own lens GLASS — stripped
   *  from the body and re-instanced as a bright emissive card by the fleets
   *  (player-pool light unification). Set at load by isLightLensNode. */
  lens?: boolean;
}

/** S25 (D14): one wheel entry = one (wheel group × material) bucket. The
 *  fleet spins these around local X at the group centre — spin rate =
 *  distance / radius, the hero rig's attitude × steer × spin composition.
 *  A "wheel group" is the nearest /wheel/i ancestor-or-self of the mesh
 *  (see wheelOwnerOf): usually ONE wheel node, but a8's `WheelsPair*`
 *  meshes are whole axle PAIRS — one group whose bbox centre sits ON the
 *  axle line, so spinning it about X rolls both wheels correctly. */
export interface CarUnitWheel {
  /** Template-space geo centred on the group centre (front −Z, ground y=0
   *  frame) — the spin instance rotates about this origin. */
  geo: THREE.BufferGeometry;
  mat: THREE.Material;
  /** Group centre in template space (metres). Entries of one group SHARE
   *  the same Vector3 instance (zero-copy for the fleets' matrix writes). */
  center: THREE.Vector3;
  /** Spin radius (m) = half the group bbox's vertical extent. */
  radius: number;
  /** Front-axle group (steer candidate — hero convention turns the fronts). */
  front: boolean;
  /** Single-wheel group: a merged axle-pair mesh (wide X extent) can't yaw
   *  per wheel, so it rides spin-only (a8 trucks/buses/cars). */
  steer: boolean;
}

export interface CarUnit {
  /** Merged-per-material meshes in template space (front −Z, ground y=0).
   *  S25: wheel buckets are STRIPPED here — they ride `wheels`. */
  meshes: CarUnitMesh[];
  /** Lightbar centre in template space (gallo only; strobe rig anchor). */
  lightbar: THREE.Vector3 | null;
  /** Source pack name when the fleet needs it (S8 §3.14 type grouping:
   *  traffic.ts trafficGroupOf). Optional — rivals/police never ride it. */
  name?: string;
  /** S25 (D14): spin-wheel entries (empty when the model carries no
   *  wheel-named geometry — the fleet then rides the body buckets alone). */
  wheels: CarUnitWheel[];
  /** Mean wheel radius (m) — the fleets' spin-rate denominator
   *  (speed / radius). Undefined when there are no wheel groups. */
  wheelRadius?: number;
}

/** S26 (D15): visual XZ half-extents (m) of a bank unit in template space —
 *  the union of every body-bucket bbox and every wheel bbox translated to
 *  its group centre. Spawn sites feed this into chassisShapeFor() so the
 *  collider hull covers the model's footprint (plan band: 0.15 m). Allocates
 *  one Box3 + one scratch; call at spawn time per variant, never per frame. */
export function unitExtents(u: CarUnit): { halfX: number; halfZ: number } {
  const box = new THREE.Box3();
  const scratch = new THREE.Box3();
  const off = new THREE.Vector3();
  for (const m of u.meshes) {
    m.geo.computeBoundingBox();
    if (m.geo.boundingBox) box.union(m.geo.boundingBox);
  }
  for (const w of u.wheels) {
    w.geo.computeBoundingBox();
    if (!w.geo.boundingBox) continue;
    scratch.copy(w.geo.boundingBox);
    scratch.translate(off.set(w.center.x, w.center.y, w.center.z));
    box.union(scratch);
  }
  if (!Number.isFinite(box.min.x)) return { halfX: 0, halfZ: 0 };
  return {
    halfX: (box.max.x - box.min.x) / 2,
    halfZ: (box.max.z - box.min.z) / 2,
  };
}

export interface CarBank {
  traffic: CarUnit[];
  rivals: CarUnit[];
  police: CarUnit | null;
}

// Target lengths (m): traffic matches the procedural silhouette span (4.4),
// rivals a touch longer (4.5), the cruiser keeps gallo's real 4.74.
const LEN_TRAFFIC = 4.4;
const LEN_RIVAL = 4.5;
const LEN_POLICE = 4.7;

// Traffic variant picks from the pack bodies (name-filtered, deterministic);
// kit cars fill in when the pack yields fewer than four.
const TRAFFIC_PICK = /sedan|wagon|pickup|minivan|suv|coupe|hatch/i;
// Orientation history: the unsuffixed wheel name — the pack's only front
// hint — put the digit-less wheel on the front axle for ALL TEN bodies
// (phase-23 side-view probe). A flip table ('SUV Body'/'Wagon Body') was
// added as a band-aid during the side-split bug and RETIRED after the
// operator crop of 2026-12-14 ("suv is backwards"): with the table applied
// the SUV's head bars rode its rear end — the table was inverting bodies
// the base heuristic already had right. Do not re-add name exceptions
// without a fresh live crop per body.

let bank: CarBank | null = null;

/** The loaded bank, or null when the GLB pass failed / timed out / never ran. */
export function getCarBank(): CarBank | null {
  return bank;
}

const _up = new THREE.Vector3(0, 1, 0);

function centroidOf(nodes: THREE.Object3D[]): THREE.Vector3 | null {
  const c = new THREE.Vector3();
  let n = 0;
  const box = new THREE.Box3();
  for (const o of nodes) {
    box.setFromObject(o);
    if (box.isEmpty()) continue;
    c.add(box.getCenter(new THREE.Vector3()));
    n++;
  }
  return n ? c.multiplyScalar(1 / n) : null;
}

function findNodes(root: THREE.Object3D, re: RegExp, wantMesh: boolean | 'any' = false): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  root.traverse((o) => {
    if (!re.test(o.name || '')) return;
    if (wantMesh === true && !(o as THREE.Mesh).isMesh) return;
    if (wantMesh === 'any' && (o as THREE.Mesh).isMesh) return;
    out.push(o);
  });
  return out;
}

/** Bake every mesh under `nodes` to world space (deduped by uuid). */
function bake(nodes: THREE.Object3D[]): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  const seen = new Set<string>();
  const push = (o: THREE.Object3D) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || seen.has(m.uuid)) return;
    seen.add(m.uuid);
    out.push(m);
  };
  for (const n of nodes) {
    if ((n as THREE.Mesh).isMesh) push(n);
    n.traverse((o) => { if ((o as THREE.Mesh).isMesh) push(o); });
  }
  return out;
}

/** Fold transmission glass to the house opacity blend (no transmission pass).
 *  Exported for the generic hero path (heroModel.ts): the house bans
 *  transmission passes on cars, cruiserMesh precedent. */
export function foldGlass(mat: THREE.Material): THREE.Material {
  const pm = mat as THREE.MeshPhysicalMaterial;
  if ((pm.isMeshPhysicalMaterial || (mat as THREE.MeshStandardMaterial).isMeshStandardMaterial)
    && 'transmission' in pm && pm.transmission > 0) {
    pm.transmission = 0;
    pm.transparent = true;
    pm.opacity = 0.62;
    pm.roughness = Math.min(pm.roughness, 0.15);
    pm.depthWrite = false;
  }
  mat.userData.shared = true; // bank-owned; fleet dispose() must not kill it
  return mat;
}

// Player-pool light unification (operator: "always strip that headlight mesh
// out of the body and re-instance the extracted triangles as a bright emissive
// card"). Merged units lose node identity, so lens classification is captured
// HERE at load: walk each mesh's ancestor chain — the semantic group names
// (M_LightGlass_OuterRed / M_LightGlassNormal_OuterClear) survive GLTFLoader
// sanitisation even when the material names are opaque (the Porsche 991 phong
// export). Conservative by design: additive glow cards (alphaadd) and the
// structural light bucket (LightBucket) are housing/volumes, not lens glass —
// excluded. Probe-verified 2026-12-14 (glb-lensscan): porsche 3 LENS + 1
// BLOCK; delorean 8 BLOCK (alphaadd glow); traffic packs + gallo 0 hits (the
// material-name regex path in the fleets is untouched for those).
const LENS_NODE_RE = /light_?glass|outer_?clear|outer_?red/i;
const LENS_BLOCK_RE = /light_?bucket|alpha_?add/i;

/** True when `o` (or an ancestor) is a lens-GROUP node — the triangles under
 *  it are the car's own lens glass, destined for the emissive card path. */
export function isLightLensNode(o: THREE.Object3D): boolean {
  for (let n: THREE.Object3D | null = o; n; n = n.parent) {
    const name = n.name || '';
    if (!name) continue;
    if (LENS_BLOCK_RE.test(name)) return false;
    if (LENS_NODE_RE.test(name)) return true;
  }
  return false;
}

// ── S25 (D14): wheel-subtree resolution ─────────────────────────────────────
// The fleets ANIMATE the wheels now, so the loader must know which merged
// triangles are wheel geometry. Identity is name-driven, probed against all
// six bank GLBs (2026-12-16): the nearest ancestor-or-self whose name carries
// "wheel" owns the mesh — generic-pack `Wheel_C…`/`Wheel_F001…` (one mesh
// each), kit `Wheel FL.001…` (tyre+rim meshes), gallo `Gallo99_WheelStock_FL…`,
// porsche `3DWheel Front L…` (tyre + 2 rim materials), delorean
// `wheel_FL_mesh_wheel_tire/rim…`, a8 `WheelsPairF…` axle-pair meshes under
// `bone_wheel_axis_*`. Exclusions are the bodywork/interior impostors the
// same probe found: delorean's `mesh_*_wheel_arch_*` fenders and gallo's
// interior `Gallo99_Steering_Wheel` never own a road wheel (an excluded node
// does not stop the walk — a real wheel group may sit above it).
const WHEEL_NODE_RE = /wheel/i;
const WHEEL_IMPOSTOR_RE = /arch|steering|hubcap|fender|well/i;

function wheelOwnerOf(m: THREE.Object3D): THREE.Object3D | null {
  for (let n: THREE.Object3D | null = m; n; n = n.parent) {
    const name = n.name || '';
    if (!name || !WHEEL_NODE_RE.test(name)) continue;
    if (!WHEEL_IMPOSTOR_RE.test(name)) return n;
  }
  return null;
}

interface UnitSpec {
  nodes: THREE.Object3D[];      // meshes to bake
  front: THREE.Vector3 | null;  // resolved world-space front dir (XZ)
  lightbar?: THREE.Object3D | null;
}

/** Merge baked (world-space) meshes per original material, with the
 *  attribute-key filter. S25 (D14): shared by the body pass and the wheel
 *  pass — `lensMats` is null for wheels (a lens never sits under a wheel). */
function mergeByMaterial(
  meshes: THREE.Mesh[],
  lensMats: Set<THREE.Material> | null,
): { geo: THREE.BufferGeometry; mat: THREE.Material; lens: boolean }[] {
  // group by material uuid → one merged geo per material
  const groups = new Map<THREE.Material, THREE.BufferGeometry[]>();
  for (const m of meshes) {
    const mat = foldGlass(m.material as THREE.Material);
    if (lensMats && isLightLensNode(m)) lensMats.add(mat);
    const g = m.geometry.clone();
    g.applyMatrix4(m.matrixWorld);
    const ng = g.index ? g.toNonIndexed() : g;
    if (ng !== g) g.dispose();
    let list = groups.get(mat);
    if (!list) { list = []; groups.set(mat, list); }
    list.push(ng);
  }
  const out: { geo: THREE.BufferGeometry; mat: THREE.Material; lens: boolean }[] = [];
  for (const [mat, geos] of groups) {
    // mergeGeometries requires identical attribute sets — keep the subset
    // matching the first geo's keys (a stray uv-less part must not kill the
    // whole material group).
    const keys = Object.keys(geos[0].attributes).sort().join(',');
    const same = geos.filter((g) => Object.keys(g.attributes).sort().join(',') === keys);
    for (const g of geos) if (!same.includes(g)) g.dispose();
    const merged = same.length === 1 ? same[0] : mergeGeometries(same, false);
    if (!merged) { for (const g of same) g.dispose(); continue; }
    out.push({ geo: merged, mat, lens: lensMats ? lensMats.has(mat) : false });
  }
  return out;
}

/** Merge baked meshes per original material, normalize to template space.
 *  S25 (D14): wheel subtrees are SPLIT OUT here (wheelOwnerOf) — the fleets
 *  spin them, so they can't ride the body matrix. */
function buildUnit(spec: UnitSpec, targetLen: number): CarUnit {
  const meshes = bake(spec.nodes);
  const wheelOf = new Map<string, THREE.Mesh[]>();
  const bodyMeshes: THREE.Mesh[] = [];
  for (const m of meshes) {
    const owner = wheelOwnerOf(m);
    if (!owner) { bodyMeshes.push(m); continue; }
    const list = wheelOf.get(owner.uuid);
    if (list) list.push(m); else wheelOf.set(owner.uuid, [m]);
  }
  // lens-tag pass (isLightLensNode): a material whose source mesh sat under a
  // lens group IS the car's lens glass — the fleets strip it from the body and
  // re-instance the triangles as a bright emissive card (player-pool rule).
  const lensMats = new Set<THREE.Material>();
  const entries: CarUnitMesh[] = mergeByMaterial(bodyMeshes, lensMats);
  // S25: wheel entries — one merged geo per (wheel group × material), world
  // space at this point (the unit transform below applies to BOTH passes).
  const wheelEntries: { geo: THREE.BufferGeometry; mat: THREE.Material; owner: string }[] = [];
  for (const [ownerUuid, wmeshes] of wheelOf) {
    for (const e of mergeByMaterial(wmeshes, null)) {
      wheelEntries.push({ geo: e.geo, mat: e.mat, owner: ownerUuid });
    }
  }
  // scale by the extent along the resolved front axis, yaw to −Z, ground, centre
  const dir = spec.front ?? new THREE.Vector3(0, 0, -1);
  // Wheel geos join the extent/recenter exactly as they rode the merged
  // entries pre-split — the scale `s` and recenter stay byte-identical, so
  // body placement (and the shared lamp bars' z ±2.2 fit) cannot shift.
  const allGeos: THREE.BufferGeometry[] = [];
  for (const e of entries) allGeos.push(e.geo);
  for (const e of wheelEntries) allGeos.push(e.geo);
  const box = new THREE.Box3();
  for (const g of allGeos) { g.computeBoundingBox(); box.union(g.boundingBox!); }
  if (box.isEmpty()) return { meshes: [], lightbar: null, wheels: [] };
  // Scale by the TRUE extent along the front axis, measured from the actual
  // vertices. The old AABB support (sz.x·|dx| + sz.z·|dz|) overestimates for
  // diagonal fronts — the empty AABB corners aren't body — so bodies landed
  // SHORT of targetLen (3.6–3.9 m measured vs the 4.4 contract) while the
  // shared traffic lamp bars sit at z ±2.2: the lamps hung in open air off
  // the bumpers (operator crop 2026-12-14: "lights hanging in mid air").
  const dirX = dir.x, dirZ = dir.z;
  let lo = Infinity, hi = -Infinity;
  for (const g of allGeos) {
    const pos = g.attributes.position;
    for (let v = 0; v < pos.count; v++) {
      const p = pos.getX(v) * dirX + pos.getZ(v) * dirZ;
      if (p < lo) lo = p;
      if (p > hi) hi = p;
    }
  }
  const extent = Number.isFinite(lo) ? hi - lo : 0;
  const s = targetLen / Math.max(extent, 0.001);
  const theta = Math.atan2(dir.x, -dir.z);
  // lightbar anchor: world position through the SAME scale + yaw + recenter
  const lb = spec.lightbar ? new THREE.Vector3().setFromMatrixPosition(spec.lightbar.matrixWorld) : null;
  for (const g of allGeos) {
    g.scale(s, s, s);
    g.rotateY(theta);
  }
  // recenter: minY → 0, XZ centre → 0
  const nb = new THREE.Box3();
  for (const g of allGeos) { g.computeBoundingBox(); nb.union(g.boundingBox!); }
  const c = nb.getCenter(new THREE.Vector3());
  for (const g of allGeos) {
    g.translate(-c.x, -nb.min.y, -c.z);
    g.computeBoundingSphere();
  }
  if (lb) {
    lb.multiplyScalar(s).applyAxisAngle(_up, theta);
    lb.sub(new THREE.Vector3(c.x, nb.min.y, c.z));
  }
  // S25 (D14): per-wheel-group spin metadata in template space. A group is
  // one wheel NODE (single-wheel packs) or one merged axle-pair mesh (a8):
  // the pair's bbox centre sits ON the axle line, so spinning the group
  // about local X rolls both wheels correctly. Geos are then translated to
  // their group centre — the fleet's spin instance rotates about the origin.
  const ownerIdx = new Map<string, number>();
  const groupGeos: THREE.BufferGeometry[][] = [];
  for (const e of wheelEntries) {
    let gi = ownerIdx.get(e.owner);
    if (gi === undefined) { gi = groupGeos.length; ownerIdx.set(e.owner, gi); groupGeos.push([]); }
    groupGeos[gi].push(e.geo);
  }
  const groupInfo = groupGeos.map((geos) => {
    const bb = new THREE.Box3();
    for (const g of geos) bb.union(g.boundingBox!);
    return {
      center: bb.getCenter(new THREE.Vector3()),
      radius: (bb.max.y - bb.min.y) / 2,
      xExt: bb.max.x - bb.min.x,
    };
  });
  // Front flag: template front = −Z. The front quarter of the axle span is
  // the front axle — four single-wheel groups mark both front wheels; a8's
  // pair groups mark the front pair only (mid/rear axles never qualify).
  let minZ = Infinity, maxZ = -Infinity;
  for (const gi of groupInfo) {
    minZ = Math.min(minZ, gi.center.z);
    maxZ = Math.max(maxZ, gi.center.z);
  }
  const frontZ = minZ + 0.25 * (maxZ - minZ);
  const wheels: CarUnitWheel[] = [];
  for (const e of wheelEntries) {
    const gi = groupInfo[ownerIdx.get(e.owner)!];
    e.geo.translate(-gi.center.x, -gi.center.y, -gi.center.z);
    e.geo.computeBoundingSphere();
    wheels.push({
      geo: e.geo, mat: e.mat, center: gi.center, radius: gi.radius,
      front: gi.center.z < frontZ,
      // A merged axle pair spans the track (>0.8 m in X) and cannot yaw per
      // wheel — it rides spin-only; single-wheel groups keep the hero steer.
      steer: gi.xExt < 0.8,
    });
  }
  const wheelRadius = groupInfo.length
    ? groupInfo.reduce((acc, gi) => acc + gi.radius, 0) / groupInfo.length
    : undefined;
  for (const g of allGeos) g.userData.shared = true;
  // House bloom rule AT LOAD (threshold pinned 1.0: white ≤ 0.85, coloured
  // ≤ 1.1): the BlendSwap GLBs ship emissive strengths far past the cap —
  // measured on the bank: the Porsche's `alphaadd` glow cards at white ×10 /
  // ×6.02 and the 991 glass at white ×1.0. Left as-is every one of them
  // blooms into a white box around the car's lights at night (the floating-
  // lamp complaint family). Clamp once per unit; idempotent on shared mats.
  // S25: wheel entries join the pass — pre-split their materials rode the
  // merged entries, so rim envMap floor / emissive caps behave identically.
  for (const e of [...entries, ...wheelEntries]) {
    const m = e.mat as THREE.MeshStandardMaterial;
    // Operator crop 2026-12-14 (nordic/sunset): "the cars too dark" — the bank
    // ships near-black metallic liveries that silhouette against a bright
    // ribbon under low-sun moods. Response floor at load (idempotent, zero
    // per-frame cost): envMapIntensity ≥ 1.3 so the IBL bake carries the body
    // at dusk/night, and metallic paint below lum 0.06 is lifted toward a
    // readable dark grey. Tires (metalness ~0) and glass keep their look;
    // emissive caps below stay untouched.
    if (m.isMeshStandardMaterial) {
      if ((m.envMapIntensity ?? 1) < 1.3) m.envMapIntensity = 1.3;
      if (m.metalness >= 0.3) {
        const lum = 0.2126 * m.color.r + 0.7152 * m.color.g + 0.0722 * m.color.b;
        if (lum < 0.06) {
          m.color.setRGB(
            m.color.r * 0.4 + 0.06, m.color.g * 0.4 + 0.06, m.color.b * 0.4 + 0.06,
          );
        }
        registerCarPaint(m); // night-fill registry (carFill.ts)
      }
    }
    if (!m.emissive) continue;
    const spread = Math.max(m.emissive.r, m.emissive.g, m.emissive.b)
      - Math.min(m.emissive.r, m.emissive.g, m.emissive.b);
    const cap = spread < 0.12 ? 0.85 : 1.1;
    if (m.emissiveIntensity > cap) m.emissiveIntensity = cap;
    // Operator 2026-12-14 ("fix the porche lights"): the bank's emissive
    // lamps read as flat saturated slabs at night — the round-7 lens
    // falloff kit (centre 100% → corners 75%) was only ever baked into the
    // procedural/traffic optics. Merge is per ORIGINAL material, so every
    // geometry riding an emissive material is a lamp mesh: bake the cluster
    // shade here and inject the multiply. (The injector requires the
    // attribute on every geo riding the mat — that holds by the merge
    // contract above.)
    if (m.emissive.r + m.emissive.g + m.emissive.b > 0.04) {
      bakeClusterShade(e.geo);
      applyLensShade(m);
    }
  }
  return { meshes: entries, lightbar: lb, wheels, wheelRadius };
}

// ── per-family unit extraction ───────────────────────────────────────────────

/** Pack: one unit per body group; front = the axle whose wheel name carries
 *  no digit suffix (probe-verified on all ten bodies: the unsuffixed wheel
 *  sits at the front corners, windshield end). */
function packUnits(gltf: THREE.Group): (UnitSpec & { name: string })[] {
  const root = gltf;
  root.updateMatrixWorld(true);
  const bodies = findNodes(root, /body/i).filter((o) => !(o as THREE.Mesh).isMesh && o.children.length > 0);
  const wheelParents = findNodes(root, /wheel/i)
    .filter((o) => !(o as THREE.Mesh).isMesh && o.children.some((c) => (c as THREE.Mesh).isMesh));
  const specs: (UnitSpec & { name: string })[] = [];
  for (const b of bodies) {
    const bb = new THREE.Box3().setFromObject(b);
    if (bb.isEmpty()) continue;
    const bc = bb.getCenter(new THREE.Vector3());
    const wheels: { c: THREE.Vector3; uns: boolean; node: THREE.Object3D }[] = [];
    const seen = new Set<string>();
    for (const w of wheelParents) {
      const wb = new THREE.Box3().setFromObject(w);
      if (wb.isEmpty()) continue;
      const wc = wb.getCenter(new THREE.Vector3());
      if (Math.hypot(wc.x - bc.x, wc.z - bc.z) > 2.2) continue;
      const key = `${Math.round(wc.x * 12)},${Math.round(wc.z * 12)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // GLTFLoader de-duplicates repeated node names by appending "_N"
      // (the pack reuses Wheel_E… across Pickup AND SUV, Wheel_G001 twice
      // inside Offroad), so the SUV's digit-less front wheel loads as
      // "Wheel_E_1" — the appended "1" is a digit, and the old test read it
      // as SUFFIXED, leaving the SUV with no front hint at all: its axle
      // pairing resolved front = midB−midA (pairing order, not the wheel),
      // i.e. tailgate-first (operator crop 2026-12-14, round 2: "suv still
      // being backwards"). Strip the loader's "_N" tail before the digit
      // test; legit pack suffixes are letter+NNN ("E001", no underscore),
      // so "_\d+$" can only ever match the loader's counter.
      const baseName = w.name.replace(/_\d+$/, '');
      wheels.push({ c: wc, uns: !/[0-9]/.test(baseName.replace(/^wheel_?/i, '')), node: w });
    }
    let front: THREE.Vector3 | null = null;
    if (wheels.length === 4) {
      // Axle-vs-side discriminator (probe-verified on all ten bodies): BOTH the
      // axle split (FL,FR)+(RL,RR) and the side split (FL,RL)+(FR,RR) pass the
      // parallel/equal-length geometry check — the side split's pair vectors
      // (wheelbase 2.4-3.2) are as parallel and equal as the axle split's
      // (track 1.15-1.47). The old first-valid loop therefore baked a SIDE
      // split whenever traversal order put the unsuffixed wheel next to a
      // rear wheel — 9 of 10 bodies resolved sideways/diagonal (operator:
      // "some cars are sideways"). Pick the valid pairing with the SHORTEST
      // pair vectors instead: wheelbase/track ≈ 1.6-2.2 across the pack, so
      // the min-length pairing is the axle split at any model scale. The uns
      // wheel's pair is then the front axle (probe: the digit-less wheel sits
      // at the front corners), and front = mid(front pair) − mid(rear pair).
      const pairings: [number, number][][] = [[[0, 1], [2, 3]], [[0, 2], [1, 3]], [[0, 3], [1, 2]]];
      let best: { p1: [number, number]; p2: [number, number]; len: number } | null = null;
      for (const [p1, p2] of pairings) {
        const v1 = wheels[p1[1]].c.clone().sub(wheels[p1[0]].c);
        const v2 = wheels[p2[1]].c.clone().sub(wheels[p2[0]].c);
        const l1 = v1.length(), l2 = v2.length();
        if (Math.abs(l1 - l2) > 0.05) continue;
        if (Math.abs(v1.x * v2.z - v1.z * v2.x) / (l1 * l2 || 1) > 0.02) continue;
        const len = Math.min(l1, l2);
        if (!best || len < best.len) best = { p1, p2, len };
      }
      if (best) {
        const { p1, p2 } = best;
        const midA = wheels[p1[0]].c.clone().add(wheels[p1[1]].c).multiplyScalar(0.5);
        const midB = wheels[p2[0]].c.clone().add(wheels[p2[1]].c).multiplyScalar(0.5);
        const frontA = wheels[p1[0]].uns || wheels[p1[1]].uns;
        const f = (frontA ? midA.clone().sub(midB) : midB.clone().sub(midA)).setY(0);
        if (f.lengthSq() >= 1e-8) front = f.normalize();
      }
    }
    const nodes: THREE.Object3D[] = [b];
    for (const w of wheels) nodes.push(w.node);
    specs.push({ nodes, front, name: b.name });
  }
  return specs;
}

/** Kit: one unit per car node; front = (FL+FR) − (RL+RR) wheel centres. */
function kitUnits(gltf: THREE.Group): (UnitSpec & { name: string })[] {
  const root = gltf;
  root.updateMatrixWorld(true);
  const cars = findNodes(root, /^car/i).filter((o) => o.children.length > 0);
  const wheels: { c: THREE.Vector3; pos: string; node: THREE.Object3D }[] = [];
  root.traverse((o) => {
    const m = (o.name || '').match(/wheel[_\s.]*(fl|fr|rl|rr)/i);
    if (!m) return;
    const b = new THREE.Box3().setFromObject(o);
    if (b.isEmpty()) return;
    wheels.push({ c: b.getCenter(new THREE.Vector3()), pos: m[1].toUpperCase(), node: o });
  });
  const specs: (UnitSpec & { name: string })[] = [];
  for (const car of cars) {
    const cb = new THREE.Box3().setFromObject(car);
    if (cb.isEmpty()) continue;
    const cc = cb.getCenter(new THREE.Vector3());
    const near = wheels.filter((w) => Math.hypot(w.c.x - cc.x, w.c.z - cc.z) < 4);
    const get = (p: string) => near.find((w) => w.pos === p)?.c ?? null;
    const fl = get('FL'), fr = get('FR'), rl = get('RL'), rr = get('RR');
    let front: THREE.Vector3 | null = null;
    if (fl && fr && rl && rr) {
      front = fl.add(fr).multiplyScalar(0.5).sub(rl.add(rr).multiplyScalar(0.5)).setY(0);
      if (front.lengthSq() < 1e-8) front = null; else front.normalize();
    }
    specs.push({ nodes: [car], front, name: car.name });
  }
  return specs;
}

/** Asphalt-8 traffic pack (operator 2026-12-14: "include these"): one unit per
 *  `traffic_*` group under the fbx root; front = front-axle centroid − rear-
 *  axle centroid off the `bone_wheel_axis_F` / `_B` name pair (pickup2 has no
 *  axle groups — its wheels hang off WheelsPairBF directly — so axle-less
 *  bodies fall back to headlight−rear-glow centroids, probe-verified on all
 *  eleven bodies: the head card rides the FRONT axle side).
 *  The pack's `lights_*` glow cards are OPAQUE WHITE quads (Material.001, no
 *  emissive, full car width) — the artist's night-sprite hack. Riding them as
 *  optics geometry stamped glowing slabs over every car (operator crop:
 *  "the lights are messing up"), and riding them as body stamped white boxes
 *  by day, so the subtrees are stripped at load: the fleet's procedural lamp
 *  bars (traffic.ts `headGeo ?? civHeadGeo` fallback, z-scaled per unit for
 *  the long bodies) carry the lights instead. */
const A8_LEN: readonly (readonly [RegExp, number])[] = [
  [/^traffic_bus/i, 10.5],
  [/^traffic_big_truck/i, 8.6],
  [/^traffic_truck/i, 7.2],
  [/^traffic_limo/i, 6.8],
  [/^traffic_pickup/i, 4.9],
  [/^traffic_(suv|police)/i, 4.6],
];
function a8Units(gltf: THREE.Group): (UnitSpec & { name: string; len: number })[] {
  const root = gltf;
  root.updateMatrixWorld(true);
  const specs: (UnitSpec & { name: string; len: number })[] = [];
  for (const car of findNodes(root, /^traffic_/)) {
    const cb = new THREE.Box3().setFromObject(car);
    if (cb.isEmpty()) continue;
    const axes = findNodes(car, /bone_wheel_axis_/);
    const f = centroidOf(axes.filter((a) => /axis_F/i.test(a.name)));
    const b = centroidOf(axes.filter((a) => /axis_B/i.test(a.name)));
    let front: THREE.Vector3 | null = null;
    if (f && b) {
      front = f.sub(b).setY(0);
      if (front.lengthSq() < 1e-8) front = null; else front.normalize();
    }
    // pickup2 has no bone_wheel_axis_* groups (wheels hang off WheelsPairBF
    // directly), so the axle pair misses — fall back to the light cards:
    // probe-verified on all eleven bodies that the headlight centroid rides
    // the FRONT axle side (frac 0.0-0.1 vs rear 0.35-0.5), so head−rear is
    // the forward axis for axle-less bodies.
    if (!front) {
      const hl = centroidOf(findNodes(car, /lights_headlights/i));
      const rl = centroidOf(findNodes(car, /glows_rear/i));
      if (hl && rl) {
        front = hl.sub(rl).setY(0);
        if (front.lengthSq() < 1e-8) front = null; else front.normalize();
      }
    }
    // Strip the glow-card subtrees (see the header note) and give long bodies
    // their true length — the 4.4 m car cap made every bus and truck a toy.
    let len = LEN_TRAFFIC;
    for (const [re, l] of A8_LEN) if (re.test(car.name)) { len = l; break; }
    specs.push({
      nodes: car.children.filter((c) => !/^lights_/i.test(c.name)),
      front, name: car.name, len,
    });
  }
  return specs;
}

/** Singles: gallo / porsche / delorean — whole scene, name-driven front. */
function singleSpec(gltf: THREE.Group, frontRe: RegExp, rearRe: RegExp, lightbarRe?: RegExp): UnitSpec {
  const root = gltf;
  root.updateMatrixWorld(true);
  const front = centroidOf(findNodes(root, frontRe));
  const rear = centroidOf(findNodes(root, rearRe));
  let dir: THREE.Vector3 | null = null;
  if (front && rear) {
    dir = front.sub(rear).setY(0);
    if (dir.lengthSq() < 1e-8) dir = null; else dir.normalize();
  }
  const lightbar = lightbarRe ? findNodes(root, lightbarRe)[0] ?? null : null;
  return { nodes: [root], front: dir, lightbar };
}

async function loadOne(url: string): Promise<THREE.Group> {
  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync(url);
  return gltf.scene;
}

/** Load-time livery mute. Operator crop 2026-12-14 (nordic twilight): "the
 *  yellow car stands out as too bright and saturated" — the bank's painted
 *  liveries (taxi yellow et al.) ship at full artist saturation in the
 *  albedo MAPS, and the GLB traffic path has no per-instance tint (the
 *  procedural fleet caps CIV_COLORS near-white; the GLB path had no
 *  equivalent), so a neon livery pops out of the muted fleet under low-light
 *  moods. One pass per body map: saturated pixels mix halfway toward their
 *  luminance grey and value-cap at 0.65; near-grey/white/dark pixels (sat <
 *  0.35) are untouched, so white and dark liveries keep their look. */
function muteLivery(m: THREE.MeshStandardMaterial): void {
  const map = m.map;
  const img = map?.image as (CanvasImageSource & { width: number; height: number }) | undefined;
  if (!map || !img || !img.width || !img.height) return;
  const cv = document.createElement('canvas');
  cv.width = img.width; cv.height = img.height;
  const ctx = cv.getContext('2d');
  if (!ctx) return;
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, cv.width, cv.height);
  const p = d.data;
  for (let i = 0; i < p.length; i += 4) {
    const r = p[i] / 255, g = p[i + 1] / 255, b = p[i + 2] / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx <= 0.001 || (mx - mn) / mx < 0.35) continue;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    let nr = lum + (r - lum) * 0.5;
    let ng = lum + (g - lum) * 0.5;
    let nb = lum + (b - lum) * 0.5;
    const nl = 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
    if (nl > 0.65) { const s = 0.65 / nl; nr *= s; ng *= s; nb *= s; }
    p[i] = nr * 255; p[i + 1] = ng * 255; p[i + 2] = nb * 255;
  }
  ctx.putImageData(d, 0, 0);
  map.image = cv;
  map.needsUpdate = true;
}

/** Boot pass. Never throws: a dead model degrades to "absent", a dead pass
 *  degrades to null (procedural fleets). */
export async function loadCarBank(): Promise<CarBank | null> {
  try {
    const [pack, kit, gallo, porsche, delorean, a8] = await Promise.all([
      loadOne('models/cars/generic-pack.glb'),
      loadOne('models/cars/generic-kit.glb'),
      loadOne('models/cars/gallo-99.glb'),
      loadOne('models/cars/porsche-gt3rs.glb'),
      loadOne('models/cars/delorean-alpha5.glb'),
      loadOne('models/cars/asphalt8-traffic.glb'),
    ]);

    const traffic: CarUnit[] = [];
    const names: string[] = [];
    const packSpecs = packUnits(pack);
    for (const s of packSpecs) {
      if (traffic.length >= 6) break;
      if (!TRAFFIC_PICK.test(s.name)) continue;
      const u = buildUnit(s, LEN_TRAFFIC);
      u.name = s.name; // S8 §3.14: the fleet groups variants by pack name
      traffic.push(u);
      names.push(s.name);
    }
    if (traffic.length < 4) {
      for (const s of kitUnits(kit)) {
        if (traffic.length >= 6) break;
        const u = buildUnit(s, LEN_TRAFFIC);
        u.name = s.name; // S8 §3.14
        traffic.push(u);
        names.push(s.name);
      }
    }
    // Operator 2026-12-14 ("include these"): the Asphalt-8 traffic pack joins
    // the fleet as its own variants — every `traffic_*` body rides, uncapped
    // (11 bodies ≈ +40 instanced draws against the 2000 house line; measured
    // in the round-6 verification).
    for (const s of a8Units(a8)) {
      const u = buildUnit(s, s.len);
      u.name = s.name; // S8 §3.14 (traffic_pickup/suv → countryside, …)
      traffic.push(u);
      names.push(s.name);
    }
    for (const u of traffic) {
      // S25: wheel materials left u.meshes with the split — walk them too so
      // the mute behaviour is unchanged (a8 wheels ride the SHARED carpaint,
      // which the body pass still mutes; `Wheel*`-named pack materials stay
      // skipped by the regex either way). The seen-set keeps a material that
      // rides several buckets muted exactly once.
      const seen = new Set<THREE.Material>();
      for (const e of [...u.meshes, ...u.wheels]) {
        const m = e.mat as THREE.MeshStandardMaterial;
        if (seen.has(m)) continue;
        seen.add(m);
        if (!m.map || /glass|optics|wheel/i.test(m.name)) continue;
        muteLivery(m);
      }
    }
    const rivals: CarUnit[] = [
      buildUnit(singleSpec(porsche, /wheel[_\s]?front/i, /wheel[_\s]?rear/i), LEN_RIVAL),
      buildUnit(singleSpec(delorean, /headlight/i, /taillight|brakelight/i), LEN_RIVAL),
    ];
    const police = buildUnit(
      singleSpec(gallo, /headlight/i, /brakelight|reverse/i, /lightbar/i), LEN_POLICE,
    );
    bank = { traffic, rivals, police };
    return bank;
  } catch {
    bank = null;
    return null;
  }
}
