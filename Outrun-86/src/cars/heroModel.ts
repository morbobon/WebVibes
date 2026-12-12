import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeGrainTexture } from '../render/textures';

// Phase 8 / direction (b): the hero car is a real asset (BlendSwap Audi R8 LMS,
// CC0 — provenance in public/manifest.json). This module turns the source GLB
// into game-ready pieces inside a small draw-call budget:
//   - body parts (Audi/Spoiler/Text/Windows under Car rig/…/Body) merged per
//     material (≤ ~4 calls),
//   - each wheel baked into ONE geometry with vertex colours carrying the
//     per-prim colours, so four spinning wheels cost four draw calls,
//   - wheel centres + axle axes measured from the rig nodes; the vehicle
//     controller binds spin/steer to those centres.
// Everything outside `Car rig` in the source file is studio junk, ignored.
//
// Realism pass (CARS batch) — material + detail upgrade on the same pipeline:
//   • paint: MeshPhysicalMaterial, clearcoat 1.0 / clearcoatRoughness 0.05,
//     metalness 0.7, roughness 0.3 with a subtle grain roughnessMap (±8 %),
//     envMapIntensity 1.2. Source palette kept; capNearWhite still pins
//     sunlit albedo under the 1.0 bloom threshold. NOTE: this deliberately
//     reverses the Phase-8 "mirror killer" clamp (metalness ≤0.1 / env ≤0.3 /
//     clearcoat 0) — the realism pass owns the glint now; emissive lamp clamps
//     and capNearWhite stay.
//   • glass: dark tinted MeshPhysicalMaterial (opacity 0.55, NO transmission
//     pass — the cheap blend), env reflections on.
//   • chrome/trim: metalness 1.0 / roughness 0.16.
//   • wheels: baked prims split by luminance into tyre (rubber, roughness
//     0.95) + rim (metallic) geometries; the controller parents the rim mesh
//     to the tyre mesh, so the spin/steer hooks are unchanged. Un-splittable
//     assets fall back to the old single vertex-coloured wheel mesh.
//   • detail (3 extra meshes — aero kit merged into one): front splitter,
//     side skirts, rear diffuser, hood vents (merged, aeroMat), exhaust tips
//     (setExhaustHeat gate), headlight lenses (setLightsOn gate). Placement
//     is measured from the normalised shell bounds + one vertex pass over the
//     body (nose deck, centreline hood, sills, rear).
//
// DRAW-CALL TABLE (hero, GLB path): body ≤4 + wheels 4→8 (tyre+rim split) +
// 3 detail meshes = ≤15, i.e. +8 vs Phase 8 (budget was ~10). Un-splittable
// wheels fall back to 4 calls → +4. The procedural fallback lives in
// controller.ts (+3: aero kit, exhaust tips, hood scoop; wheels stay 4×2).
// ENV: scene reflections come from cars/environment.ts — one 256² PMREM bake
// per mood, cached, never per frame.

export interface HeroWheel {
  /** Axle centre in car-shell space. */
  center: THREE.Vector3;
  /** Tyre prims (dark side of the luminance split): axle along X, centred
   *  on the origin. When the split failed (all prims one tone) this is the
   *  full wheel geometry and rimGeometry is undefined. */
  geometry: THREE.BufferGeometry;
  /** Rim/hub/disc prims (metallic side), same pivot space. Undefined →
   *  controller falls back to the single vertex-coloured wheel mesh. */
  rimGeometry?: THREE.BufferGeometry;
  front: boolean;
}

export interface HeroCar {
  /** Merged body meshes in car-shell space (ground at y=0, front -Z). */
  body: THREE.Mesh[];
  wheels: HeroWheel[];
  /** -1 when the source forward had to be rotated onto -Z (flip steer/spin). */
  forwardFlip: number;
  /** Realism-pass detail meshes (shell space) + light/heat setters. */
  extras: HeroExtras;
}

export interface HeroExtras {
  /** Detail meshes in car-shell space — add to the body shell group. */
  readonly group: THREE.Group;
  /** Headlight gate: added lenses + the GLB's own front lamps. */
  setLightsOn(on: boolean): void;
  /** Exhaust-tip heat glow, 0..1 (emissive only — no particles). */
  setExhaustHeat(v: number): void;
}

/** One primitive group of a geometry as a standalone non-indexed geometry. */
function primGeometry(geo: THREE.BufferGeometry, start: number, count: number): THREE.BufferGeometry {
  const ni = geo.index ? geo.toNonIndexed() : geo;
  const out = new THREE.BufferGeometry();
  for (const name of ['position', 'normal']) {
    const a = ni.getAttribute(name) as THREE.BufferAttribute;
    const arr = new Float32Array(
      a.array.buffer.slice(
        a.array.byteOffset + start * a.itemSize * 4,
        a.array.byteOffset + (start + count) * a.itemSize * 4,
      ),
    );
    out.setAttribute(name, new THREE.BufferAttribute(arr, a.itemSize));
  }
  if (ni !== geo) ni.dispose();
  return out;
}

function paint(geo: THREE.BufferGeometry, color: THREE.Color): THREE.BufferGeometry {
  const n = geo.getAttribute('position').count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = color.r; col[i * 3 + 1] = color.g; col[i * 3 + 2] = color.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

const avg = (v: number[]): number => v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);

// three's GLTFLoader runs node names through PropertyBinding.sanitizeNodeName,
// which turns spaces into underscores ('Car rig' → 'Car_rig'). Match on a
// normalised form so the lookups survive either spelling.
const dn = (s?: string): string => (s ?? '').replace(/_/g, ' ').toLowerCase();

/** Shared luminance → near-white clamp (bloom threshold is pinned at 1.0). */
function capNearWhite(c: THREE.Color): void {
  const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  if (lum > 0.55) c.multiplyScalar(0.55 / lum);
}

// ── paint roughness map (built once, shared by every hero paint material) ──
let roughTex: THREE.DataTexture | null = null;
/**
 * Fine grain remapped into a narrow band just under 1.0. roughnessMap
 * MULTIPLIES the base roughness, so the map modulates ±8 % around it —
 * paint imperfection / orange-peel, not visible noise (roughness 0.3 →
 * ~0.25..0.30 effective). Built from the render toolkit's grain.
 */
export function paintRoughnessTexture(): THREE.DataTexture {
  if (roughTex) return roughTex;
  const grain = makeGrainTexture({ size: 256, seed: 0xc4a17, contrast: 0.9 });
  const d = grain.image.data as Uint8Array;
  for (let i = 0; i < d.length; i += 4) {
    const v = Math.round(THREE.MathUtils.clamp(0.92 + (d[i] / 255 - 0.5) * 0.16, 0, 1) * 255);
    d[i] = v; d[i + 1] = v; d[i + 2] = v;
  }
  grain.needsUpdate = true;
  grain.userData.shared = true;
  roughTex = grain;
  return grain;
}

// ── material classification / restyle (realism pass) ───────────────────────
interface BodyClass { count: number; lamp: boolean; glass: boolean; }
interface LampInfo { mat: THREE.MeshStandardMaterial; base: number; }

function classifyBody(body: THREE.Mesh[]): {
  cls: Map<THREE.Material, BodyClass>;
  paintMat: THREE.Material | null;
  box: THREE.Box3;
} {
  const box = new THREE.Box3();
  const cls = new Map<THREE.Material, BodyClass>();
  for (const m of body) {
    m.geometry.computeBoundingBox();
    box.union(m.geometry.boundingBox!);
    const mat = m.material as THREE.Material;
    let c = cls.get(mat);
    if (!c) { c = { count: 0, lamp: false, glass: false }; cls.set(mat, c); }
    c.count += m.geometry.getAttribute('position').count;
    const std = mat as THREE.MeshStandardMaterial;
    if (!std.isMeshStandardMaterial) continue;
    if (std.emissive && std.emissive.getHex() !== 0) c.lamp = true;
    if (std.transparent || std.opacity < 0.95 || /window|glass/i.test(mat.name)) c.glass = true;
  }
  // The dominant non-lamp, non-glass material is the paint. (The source
  // asset ships mirror-chrome PAINT — metalness ~1 — so paint is picked by
  // vertex count first, chrome by metalness only among the leftovers.)
  let paintMat: THREE.Material | null = null;
  let best = 0;
  for (const [mat, c] of cls) {
    if (c.lamp || c.glass) continue;
    if (c.count > best) { best = c.count; paintMat = mat; }
  }
  return { cls, paintMat, box };
}

function restyleBody(
  body: THREE.Mesh[],
  cls: Map<THREE.Material, BodyClass>,
  paintMat: THREE.Material | null,
  box: THREE.Box3,
): { headLamps: LampInfo[]; tailLamps: LampInfo[] } {
  const midZ = (box.min.z + box.max.z) / 2; // shell space: front is -Z
  const headLamps: LampInfo[] = [];
  const tailLamps: LampInfo[] = [];
  // roughnessMap needs UVs on every paint mesh; skip the map if any lacks them.
  let roughMap: THREE.Texture | null = null;
  if (paintMat) {
    let uvOk = true;
    for (const m of body) {
      if ((m.material as THREE.Material) === paintMat && !m.geometry.getAttribute('uv')) { uvOk = false; break; }
    }
    if (uvOk) roughMap = paintRoughnessTexture();
  }
  const swap = new Map<THREE.Material, THREE.Material>();
  const center = new THREE.Vector3();
  for (const m of body) {
    const src = m.material as THREE.MeshStandardMaterial;
    if (!src.isMeshStandardMaterial) continue;
    const c = cls.get(src)!;
    if (c.lamp) {
      // House clamp (unchanged from Phase 8): the asset ships light bars at
      // emissiveIntensity > 1 — above the pinned 1.0 bloom threshold — so
      // white lamps stay at 0.85 (bright surface, no halo) and coloured at
      // 1.1 (faint excess, taillights still halo at night).
      const e = src.emissive!;
      const lum = 0.2126 * e.r + 0.7152 * e.g + 0.0722 * e.b;
      const base = Math.min(src.emissiveIntensity, lum > 0.5 ? 0.85 : 1.1);
      src.emissiveIntensity = base;
      if (src.color) capNearWhite(src.color);
      m.geometry.boundingBox!.getCenter(center);
      (center.z < midZ ? headLamps : tailLamps).push({ mat: src, base });
      continue;
    }
    let out: THREE.Material;
    if (src === paintMat) {
      const p = new THREE.MeshPhysicalMaterial({
        color: src.color ? src.color.clone() : new THREE.Color(0xbfc3c9),
        map: src.map ?? null,
        metalness: 0.7, roughness: 0.3, roughnessMap: roughMap,
        clearcoat: 1.0, clearcoatRoughness: 0.05,
        envMapIntensity: 1.2, side: src.side,
      });
      if (p.color) capNearWhite(p.color);
      out = p;
    } else if (c.glass) {
      // Cheap dark glass: opacity blend, NO transmission pass (transmission
      // would force an extra scene render per frame).
      out = new THREE.MeshPhysicalMaterial({
        color: 0x121a28, metalness: 0, roughness: 0.08,
        transparent: true, opacity: 0.55, envMapIntensity: 1.2, side: src.side,
      });
    } else if (src.metalness >= 0.55) {
      // chrome / polished trim: mirrors, surrounds, exhaust hardware.
      const ch = new THREE.MeshStandardMaterial({
        color: src.color ? src.color.clone() : new THREE.Color(0x84898f),
        map: src.map ?? null,
        metalness: 1.0, roughness: 0.16, envMapIntensity: 1.2, side: src.side,
      });
      if (ch.color) capNearWhite(ch.color);
      out = ch;
    } else {
      // dark trim / carbon: keeps its source colour, satin finish.
      const dk = new THREE.MeshStandardMaterial({
        color: src.color ? src.color.clone() : new THREE.Color(0x14161c),
        map: src.map ?? null,
        metalness: 0.25, roughness: 0.5, envMapIntensity: 0.8, side: src.side,
      });
      if (dk.color) capNearWhite(dk.color);
      out = dk;
    }
    const prev = swap.get(src);
    if (prev) m.material = prev;
    else { m.material = out; swap.set(src, out); src.dispose(); }
  }
  return { headLamps, tailLamps };
}

// ── detail extras (splitter / skirts / diffuser / exhaust / lenses / vents) ─
function buildHeroExtras(
  body: THREE.Mesh[], wheels: HeroWheel[], box: THREE.Box3, headLamps: LampInfo[],
): HeroExtras {
  const group = new THREE.Group();
  group.name = 'heroExtras';
  const lenZ = box.max.z - box.min.z;
  const noseZ = box.min.z;
  const tailZ = box.max.z;
  const wBox = box.max.x - box.min.x;

  // Axle positions from the wheel nodes (front = -Z after forwardFlip).
  const fronts = wheels.filter((w) => w.front);
  const rears = wheels.filter((w) => !w.front);
  const frontAxleZ = avg(fronts.map((w) => w.center.z));
  const rearAxleZ = avg(rears.map((w) => w.center.z));

  // ONE vertex pass over the body anchors every detail: nose deck height +
  // width (headlights/splitter), centreline hood height (vents — the centre
  // filter keeps fender crowns out), sill width (skirts), rear width
  // (diffuser/exhaust). Load-time only; zero per-frame cost.
  const noseCut = noseZ + lenZ * 0.22;
  const hoodCut = frontAxleZ + 0.55;
  const sillLo = frontAxleZ - 0.3;
  const sillHi = rearAxleZ + 0.3;
  const tailCut = tailZ - 0.7;
  const centreFilter = wBox * 0.18;
  let noseY = -Infinity, noseW = -Infinity;
  let hoodY = -Infinity;
  let sillW = -Infinity, rearW = -Infinity;
  for (const m of body) {
    const pos = m.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    for (let i = 0; i < pos.count; i++) {
      const x = arr[i * 3], y = arr[i * 3 + 1], z = arr[i * 3 + 2];
      const ax = Math.abs(x);
      if (z < noseCut) {
        if (y > noseY) noseY = y;
        if (ax > noseW) noseW = ax;
      } else if (z < hoodCut) {
        if (ax < centreFilter && y > hoodY) hoodY = y;
      }
      if (z >= sillLo && z <= sillHi && y >= 0.08 && y <= 0.6 && ax > sillW) sillW = ax;
      if (z > tailCut && ax > rearW) rearW = ax;
    }
  }
  if (!Number.isFinite(noseY)) noseY = box.max.y * 0.62;
  if (!Number.isFinite(hoodY)) hoodY = box.max.y * 0.5;
  if (!Number.isFinite(noseW)) noseW = wBox / 2;
  if (!Number.isFinite(sillW)) sillW = wBox / 2;
  if (!Number.isFinite(rearW)) rearW = wBox / 2;

  const mark = <T extends { userData: unknown }>(g: T): T => { (g.userData as Record<string, unknown>).shared = true; return g; };
  const aeroMat = mark(new THREE.MeshStandardMaterial({
    color: 0x14161c, metalness: 0.3, roughness: 0.55, envMapIntensity: 0.7,
  }));
  const exhaustMat = mark(new THREE.MeshStandardMaterial({
    color: 0x84898f, metalness: 1.0, roughness: 0.22, envMapIntensity: 1.1,
    emissive: 0xff5a1e, emissiveIntensity: 0,
  }));
  const lensMat = mark(new THREE.MeshStandardMaterial({
    color: 0x1a2028, metalness: 0.2, roughness: 0.12, envMapIntensity: 1.0,
    emissive: 0xcfe6ff, emissiveIntensity: 0,
  }));

  // Aero kit — splitter, skirts, diffuser, hood vents: ONE merged mesh (one
  // draw call). All parts are static in shell space, so placement is baked
  // into the geometry instead of per-mesh transforms.
  const aeroParts: THREE.BufferGeometry[] = [
    // front splitter — hugs the nose underside.
    new THREE.BoxGeometry(noseW * 1.76, 0.035, 0.42).translate(0, 0.05, noseZ + 0.19),
  ];
  // side skirts — pair between the axles.
  const skirtLen = Math.abs(rearAxleZ - frontAxleZ) + 0.5;
  const skirtMidZ = (frontAxleZ + rearAxleZ) / 2;
  const skirtX = sillW - 0.03;
  aeroParts.push(
    new THREE.BoxGeometry(0.07, 0.11, skirtLen).translate(-skirtX, 0.12, skirtMidZ),
    new THREE.BoxGeometry(0.07, 0.11, skirtLen).translate(skirtX, 0.12, skirtMidZ),
  );
  // rear diffuser — plate + fins.
  aeroParts.push(
    new THREE.BoxGeometry(rearW * 1.4, 0.03, 0.34).translate(0, 0.05, tailZ - 0.16),
  );
  for (const fx of [-0.3, -0.1, 0.1, 0.3]) {
    aeroParts.push(
      new THREE.BoxGeometry(0.045, 0.13, 0.3).translate(rearW * 2 * fx, 0.11, tailZ - 0.14),
    );
  }
  // hood vents — slats sunk into the measured centreline hood.
  const ventZ = THREE.MathUtils.clamp(frontAxleZ + 0.25, noseCut + 0.1, hoodCut - 0.1);
  aeroParts.push(
    new THREE.BoxGeometry(0.14, 0.03, 0.4).translate(-0.17, hoodY - 0.005, ventZ),
    new THREE.BoxGeometry(0.14, 0.03, 0.4).translate(0.17, hoodY - 0.005, ventZ),
  );
  group.add(new THREE.Mesh(mark(mergeGeometries(aeroParts, false)!), aeroMat));

  // Exhaust tips — merged pair; emissive heat comes from setExhaustHeat.
  const tipX = rearW * 0.22;
  group.add(new THREE.Mesh(mark(mergeGeometries([
    new THREE.CylinderGeometry(0.05, 0.055, 0.16, 10).rotateX(Math.PI / 2).translate(-tipX, 0.24, tailZ - 0.02),
    new THREE.CylinderGeometry(0.05, 0.055, 0.16, 10).rotateX(Math.PI / 2).translate(tipX, 0.24, tailZ - 0.02),
  ], false)!), exhaustMat));

  // Headlight lenses — merged pair at the measured nose deck; the
  // setLightsOn gate owns their emissiveIntensity.
  const lensY = Math.max(0.3, noseY * 0.85);
  group.add(new THREE.Mesh(mark(mergeGeometries([
    new THREE.BoxGeometry(0.4, 0.07, 0.06).translate(-noseW * 0.6, lensY, noseZ + 0.02),
    new THREE.BoxGeometry(0.4, 0.07, 0.06).translate(noseW * 0.6, lensY, noseZ + 0.02),
  ], false)!), lensMat));

  const extras: HeroExtras = {
    group,
    setLightsOn(on: boolean): void {
      lensMat.emissiveIntensity = on ? 0.85 : 0;
      for (const l of headLamps) l.mat.emissiveIntensity = on ? l.base : l.base * 0.12;
    },
    setExhaustHeat(v: number): void {
      exhaustMat.emissiveIntensity = THREE.MathUtils.clamp(v, 0, 1) * 0.9;
    },
  };
  // Baseline: lamps dark until the integrator gates them on for night moods.
  extras.setLightsOn(false);
  return extras;
}

export async function loadHeroCar(url: string): Promise<HeroCar> {
  // The processed asset is Draco-compressed (public/draco carries three's
  // decoder, copied from node_modules — offline-safe, lazy: boot payload
  // unchanged because the hero load only happens after first frame).
  const draco = new DRACOLoader();
  draco.setDecoderPath('draco/');
  const loader = new GLTFLoader();
  loader.setDRACOLoader(draco);
  const gltf = await loader.loadAsync(url);
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const rig = root.getObjectByName('Car rig') ?? root.getObjectByName('Car_rig');
  if (!rig) throw new Error('hero model: no Car rig node');
  rig.updateMatrixWorld(true);

  // ── body: every mesh under …/Body, merged per material ────────────────────
  const bodyMeshes: THREE.Object3D[] = [];
  const bodyRoot = rig.getObjectByName('Body');
  (bodyRoot ?? rig).traverse((o) => { if ((o as THREE.Mesh).isMesh) bodyMeshes.push(o); });
  const rigInv = new THREE.Matrix4().copy(rig.matrixWorld).invert();
  const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
  for (const m of bodyMeshes) {
    const mesh = m as THREE.Mesh;
    const rel = new THREE.Matrix4().multiplyMatrices(rigInv, mesh.matrixWorld);
    const geo = mesh.geometry.clone().applyMatrix4(rel);
    const mat = mesh.material as THREE.Material;
    if (!byMat.has(mat)) byMat.set(mat, []);
    byMat.get(mat)!.push(geo);
  }
  const body: THREE.Mesh[] = [];
  for (const [mat, geos] of byMat) {
    const merged = mergeGeometries(geos, false);
    if (merged) body.push(new THREE.Mesh(merged, mat));
  }

  // ── wheels: the "Circle*" rig meshes, clustered into 4 corners ────────────
  // The source rig's naming can't pick wheels: names get sanitised (spaces →
  // underscores), duplicates get "_1" suffixes, and whole wheel assemblies sit
  // under the wrong corner's pivot ("Wheel back R" is nested inside
  // "Wheel back L"). Position can: each wheel is three concentric circle
  // meshes (tyre, rim, hub) at one corner, so cluster the circle meshes by the
  // quadrant of their centre. Names only settle front-vs-rear, via the owning
  // ancestor (steer pivots for the front pair, a back pivot for the rear).
  // Brake discs live beside the wheels and stay out — they hide in the well.
  //
  // Realism pass: prims are additionally split by luminance — dark prims bake
  // to the tyre geometry (rubber material), bright prims to the rim geometry
  // (metallic material, parented to the tyre mesh by the controller). If the
  // asset's wheels can't be split (one tone), rimGeometry stays undefined and
  // the old single vertex-coloured wheel path is used.
  const underBody = (o: THREE.Object3D): boolean => {
    for (let p = o.parent; p && p !== root; p = p.parent) if (p === bodyRoot) return true;
    return false;
  };
  const circles: THREE.Mesh[] = [];
  rig.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !/^circle/i.test(m.name)) return;
    if (bodyRoot && underBody(m)) return;
    circles.push(m);
  });
  const centres = circles.map(
    (m) => new THREE.Box3().setFromObject(m).getCenter(new THREE.Vector3()),
  );
  const cx = avg(centres.map((c) => c.x));
  const cz = avg(centres.map((c) => c.z));
  const corners = new Map<string, THREE.Mesh[]>();
  circles.forEach((m, i) => {
    const key = `${centres[i].x > cx ? 'R' : 'L'}${centres[i].z > cz ? 'B' : 'F'}`;
    const list = corners.get(key);
    if (list) list.push(m);
    else corners.set(key, [m]);
  });
  const frontOf = (m: THREE.Mesh): boolean => {
    for (let p = m.parent; p && p !== root; p = p.parent) {
      const n = dn(p.name);
      if (/steer|front/.test(n)) return true;
      if (/back/.test(n)) return false;
    }
    return false;
  };
  const wheels: HeroWheel[] = [];
  for (const meshes of corners.values()) {

    const box = new THREE.Box3();
    const tyrePrims: { geo: THREE.BufferGeometry; color: THREE.Color }[] = [];
    const rimPrims: { geo: THREE.BufferGeometry; color: THREE.Color }[] = [];
    for (const mesh of meshes) {
      const W = new THREE.Matrix4().copy(mesh.matrixWorld);
      const geo = mesh.geometry;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const groups = geo.groups.length ? geo.groups : [{ start: 0, count: Infinity, materialIndex: 0 }];
      for (const g of groups) {
        const posCount = geo.getAttribute('position').count;
        const count = Math.min(g.count, posCount - g.start);
        if (count <= 0) continue;
        const pg = primGeometry(geo, g.start, count).applyMatrix4(W);
        const mat = mats[g.materialIndex ?? 0] as THREE.MeshStandardMaterial | undefined;
        // Wheel prims bake to vertex colours, so the shell restyle never sees
        // them — cap here too (white rims bloomed at every wheel arch).
        const col = mat?.color ? mat.color.clone() : new THREE.Color(0x222222);
        capNearWhite(col);
        const lum = 0.2126 * col.r + 0.7152 * col.g + 0.0722 * col.b;
        (lum < 0.2 ? tyrePrims : rimPrims).push({ geo: pg, color: col });
        const pa = pg.getAttribute('position') as THREE.BufferAttribute;
        for (let i = 0; i < pa.count; i++) box.expandByPoint(new THREE.Vector3(pa.getX(i), pa.getY(i), pa.getZ(i)));
      }
    }
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const axle = size.x <= size.y && size.x <= size.z ? 'x' : size.y <= size.z ? 'y' : 'z';
    const fix = new THREE.Matrix4();
    if (axle === 'y') fix.makeRotationZ(Math.PI / 2);
    else if (axle === 'z') fix.makeRotationY(Math.PI / 2);
    const toPivot = fix.clone().multiply(new THREE.Matrix4().makeTranslation(-center.x, -center.y, -center.z));
    for (const p of tyrePrims) paint(p.geo.applyMatrix4(toPivot), p.color);
    for (const p of rimPrims) paint(p.geo.applyMatrix4(toPivot), p.color);
    const split = tyrePrims.length > 0 && rimPrims.length > 0;
    const geometry = split
      ? mergeGeometries(tyrePrims.map((p) => p.geo), false)!
      : mergeGeometries([...tyrePrims, ...rimPrims].map((p) => p.geo), false)!;
    const rimGeometry = split
      ? mergeGeometries(rimPrims.map((p) => p.geo), false)!
      : undefined;
    wheels.push({
      center,
      geometry,
      rimGeometry,
      front: frontOf(meshes[0]),
    });
  }
  if (wheels.length !== 4) {
    throw new Error(
      `hero model: ${wheels.length} clusters from ${circles.length} circles: ` +
      [...corners.entries()].map(([k, v]) => `${k}:${v.length}`).join(', '),
    );
  }

  // ── normalise into car-shell space: length on Z, ground y=0, centred on X ─
  const carBox = new THREE.Box3();
  for (const m of body) carBox.expandByObject(m);
  for (const w of wheels) carBox.expandByPoint(w.center);
  const size = carBox.getSize(new THREE.Vector3());
  const scale = 4.4 / Math.max(size.z, size.y);
  const pre = new THREE.Matrix4().makeScale(scale, scale, scale);
  const centre = carBox.getCenter(new THREE.Vector3()).applyMatrix4(pre);
  const flip = size.y > size.z ? new THREE.Matrix4().makeRotationX(Math.PI / 2) : new THREE.Matrix4();
  const toShell = flip.clone().multiply(pre)
    .multiply(new THREE.Matrix4().makeTranslation(-centre.x, -centre.y, -centre.z));
  for (const m of body) m.geometry.applyMatrix4(toShell);
  // Wheel geometry is centred on its own origin but still in model units: it
  // needs the same scale as the body (flip * pre), else wheels render ~40 %
  // oversized and punch through the bodywork.
  const geomFix = flip.clone().multiply(pre);
  for (const w of wheels) { w.center.applyMatrix4(toShell); w.geometry.applyMatrix4(geomFix); if (w.rimGeometry) w.rimGeometry.applyMatrix4(geomFix); }

  // front must face -Z (car forward): steer/rear z ordering decides the flip
  const frontZ = avg(wheels.filter((w) => w.front).map((w) => w.center.z));
  const rearZ = avg(wheels.filter((w) => !w.front).map((w) => w.center.z));
  let forwardFlip = 1;
  if (frontZ > rearZ) {
    const rot = new THREE.Matrix4().makeRotationY(Math.PI);
    for (const m of body) m.geometry.applyMatrix4(rot);
    for (const w of wheels) w.center.applyMatrix4(rot);
    forwardFlip = -1;
  }

  // ground contact: lowest wheel bottom sits on y=0
  let lowest = Infinity;
  for (const w of wheels) {
    const b = new THREE.Box3().setFromBufferAttribute(w.geometry.getAttribute('position') as THREE.BufferAttribute);
    lowest = Math.min(lowest, w.center.y + b.min.y);
  }
  const lift = new THREE.Matrix4().makeTranslation(0, -lowest, 0);
  for (const m of body) m.geometry.applyMatrix4(lift);
  for (const w of wheels) w.center.applyMatrix4(lift);

  // ── realism pass: restyle materials in shell space, then hang the details ─
  const { cls, paintMat, box } = classifyBody(body);
  const { headLamps } = restyleBody(body, cls, paintMat, box);
  const extras = buildHeroExtras(body, wheels, box, headLamps);

  return { body, wheels, forwardFlip, extras };
}
