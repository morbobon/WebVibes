import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Phase 8 / direction (b): the hero car is a real asset (BlendSwap Audi R8 LMS,
// CC0 — provenance in public/manifest.json). This module turns the source GLB
// into game-ready pieces inside a small draw-call budget:
//   - body parts (Audi/Spoiler/Text/Windows under Car rig/…/Body) merged per
//     material (≤ ~4 calls),
//   - each wheel (tyre + rim + disc prims, plus the brake node) baked into ONE
//     geometry with vertex colours carrying the per-prim colours, so four
//     spinning wheels cost four calls instead of a dozen material groups,
//   - wheel centres + axle axes measured from the rig nodes; the vehicle
//     controller binds spin/steer to those centres.
// Everything outside `Car rig` in the source file is studio junk, ignored.

export interface HeroWheel {
  /** Axle centre in car-shell space. */
  center: THREE.Vector3;
  geometry: THREE.BufferGeometry; // axle along X, centred on origin
  front: boolean;
}

export interface HeroCar {
  /** Merged body meshes in car-shell space (ground at y=0, front -Z). */
  body: THREE.Mesh[];
  wheels: HeroWheel[];
  /** -1 when the source forward had to be rotated onto -Z (flip steer/spin). */
  forwardFlip: number;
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
  // Material sanity: the source asset ships mirror-chrome paint and trim
  // (metalness ~1, roughness ~0.1, clearcoat), which reflects the sky dome as
  // a nuclear white blob and throws sun-glint starbursts through the bloom
  // pass. Floor the roughness, cap metalness and env intensity, drop the
  // clearcoat — the car keeps its silhouette and colour, stops being a mirror.
  const seenMat = new Set<THREE.Material>();
  for (const m of body) {
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    for (const mat of mats) {
      if (seenMat.has(mat)) continue;
      seenMat.add(mat);
      const s = mat as THREE.MeshStandardMaterial;
      if (!s.isMeshStandardMaterial) continue;
      // 0.6 / 0.1 / 0.3: at the low mood sun (4° elevation) any metallic lobe
      // peaks far above the bloom threshold and the mirror-aligned view blobs
      // the whole car front. Real car paint is a dielectric (pigment +
      // clearcoat), so metalness ~0.1 keeps a hint of sheen and kills the
      // glint; roughness 0.6 satin; env 0.3 trims the sky reflection.
      s.roughness = Math.max(s.roughness, 0.6);
      s.metalness = Math.min(s.metalness, 0.1);
      s.envMapIntensity = Math.min(s.envMapIntensity, 0.3);
      const pc = s as THREE.MeshPhysicalMaterial;
      if (pc.clearcoat !== undefined) pc.clearcoat = 0;
      // The asset ships light bars at emissiveIntensity > 1 — above the 1.0
      // bloom threshold — so every front-facing view bloomed the headlights
      // into a white blob (operator: "I get blinded every time it starts").
      // White lamps stay under threshold (bright surface, no halo); coloured
      // lamps keep a faint 0.1 excess so taillights still halo at night.
      if (s.emissive && s.emissive.getHex() !== 0) {
        const e = s.emissive;
        const lum = 0.2126 * e.r + 0.7152 * e.g + 0.0722 * e.b;
        s.emissiveIntensity = Math.min(s.emissiveIntensity ?? 1, lum > 0.5 ? 0.85 : 1.1);
      }
      // See capNearWhite: sunlit near-white surfaces must stay under the
      // pinned 1.0 bloom threshold.
      if (s.color) capNearWhite(s.color);
    }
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
    const prims: { geo: THREE.BufferGeometry; color: THREE.Color }[] = [];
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
        // Wheel prims bake to vertex colours, so the shell clamp above never
        // sees them — cap here too (white rims bloomed at every wheel arch).
        const col = mat?.color ? mat.color.clone() : new THREE.Color(0x222222);
        capNearWhite(col);
        prims.push({ geo: pg, color: col });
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
    for (const p of prims) paint(p.geo.applyMatrix4(toPivot), p.color);
    wheels.push({
      center,
      geometry: mergeGeometries(prims.map((p) => p.geo), false)!,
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
  for (const w of wheels) { w.center.applyMatrix4(toShell); w.geometry.applyMatrix4(geomFix); }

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

  return { body, wheels, forwardFlip };
}

/**
 * House clamp helper: near-white albedo (~0.9) multiplied by sunset
 * irradiance lands above the pinned 1.0 bloom threshold, so an ordinary
 * sunlit white surface haloed (title orbit "rim glow" / "blinded on start").
 * The cap is per-channel-luminance: the sunset key's warm red channel (~1.7)
 * times a 0.65-albedo surface still crossed 1.0 and pooled warm under the
 * sills, so the cap target is 0.55 — white paint still reads white under
 * sunset light, lit radiance stays under threshold. Applied to shell
 * materials AND wheel vertex colours.
 */
function capNearWhite(c: THREE.Color): void {
  const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  if (lum > 0.55) c.multiplyScalar(0.55 / lum);
}