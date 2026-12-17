// src/edit/kitPlace.ts — S21 (D7): modular kit-segment placement (D7).
//
// A port-snap chain in the editor: every placed piece mates with the
// previous piece's free port (center coincident, normals opposed), so the
// joint verification the metro rebuild runs on its generated network
// (kitRoads' jointReport: < 1 cm worst centre Δ) holds here by
// construction — the editor reads the same numbers through kitPlaceProbe.
// Straights are template clones (the boot asset race loads the metropol
// kit on EVERY track); corners are the procedural band build
// (buildCornerStandalone, corner k = rot k·90°).
//
// Frame math mirrors kitRoads: rotXZ is the same plan rotation the
// instances carry (rotation.y = yawDeg), and the corner's port frames are
// the analytic canonical frames rotated by the instance yaw on top of the
// variant's baked 90k turn.
import * as THREE from 'three';
import { getMetropolTemplates } from '../world/metropolProps';
import { buildCornerStandalone } from '../world/kitRoads';
import { CORNER_REF, CORNER_P } from '../world/metroLayout';

/** Road1 port frames in template space (local −z / +z faces, 10 m wide). */
const PORTS = [
  { cz: -5, nx: 0, nz: -1 },
  { cz: 5, nx: 0, nz: 1 },
] as const;

interface Piece {
  kind: 'straight' | 'corner';
  k: number;
  x: number;
  z: number;
  yawDeg: number;
  obj: THREE.Object3D;
}

/** Plan rotation about the origin (kitRoads' rotXZ — same convention as
 *  THREE rotation.y on an instance). */
function rotXZ(x: number, z: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  const ca = Math.cos(a), sa = Math.sin(a);
  return [x * ca + z * sa, -x * sa + z * ca];
}

/** Local port frame of a piece (template/canonical space → world). */
function portWorld(p: Piece, port: 0 | 1): { cx: number; cz: number; nx: number; nz: number } {
  if (p.kind === 'straight') {
    const [cx, cz] = rotXZ(0, PORTS[port].cz, p.yawDeg);
    const [nx, nz] = rotXZ(PORTS[port].nx, PORTS[port].nz, p.yawDeg);
    return { cx: p.x + cx, cz: p.z + cz, nx, nz };
  }
  // Corner: the variant's baked 90k turn puts port A at (rx−P, rz) with
  // normal (−1, 0) (canonical SE, kitRoads.cornerPortWorld).
  const k = p.k;
  const a: [number, number] = port === 0
    ? rotXZ(CORNER_REF[0] - CORNER_P, CORNER_REF[1], 90 * k)
    : rotXZ(CORNER_REF[0], CORNER_REF[1] + CORNER_P, 90 * k);
  const n: [number, number] = port === 0
    ? rotXZ(-1, 0, 90 * k)
    : rotXZ(0, 1, 90 * k);
  const [cx, cz] = rotXZ(a[0], a[1], p.yawDeg);
  const [nx, nz] = rotXZ(n[0], n[1], p.yawDeg);
  return { cx: p.x + cx, cz: p.z + cz, nx, nz };
}

/** Solve a piece so its port A lands on (c, −n) — the mating frame. */
function attachFrame(last: Piece, kind: 'straight' | 'corner', k: number):
  { x: number; z: number; yawDeg: number } | null {
  const b = portWorld(last, 1);
  const mx = -b.nx, mz = -b.nz; // the new piece's port-A normal target
  // Port A local (canonical, variant k): straight (0,−5)/(0,−1); corner as
  // above with the variant's 90k turn.
  const la: [number, number] = kind === 'straight'
    ? [0, PORTS[0].cz]
    : rotXZ(CORNER_REF[0] - CORNER_P, CORNER_REF[1], 90 * k);
  const ln: [number, number] = kind === 'straight'
    ? [PORTS[0].nx, PORTS[0].nz]
    : rotXZ(-1, 0, 90 * k);
  // yaw: rotXZ(ln, ψ) = m  →  ψ = atan2(ln.z·mx − ln.x·mz, ln·m)
  const yawDeg = (Math.atan2(ln[1] * mx - ln[0] * mz, ln[0] * mx + ln[1] * mz) * 180) / Math.PI;
  // pos: c − rotXZ(la, ψ)
  const [ox, oz] = rotXZ(la[0], la[1], yawDeg);
  return { x: b.cx - ox, z: b.cz - oz, yawDeg };
}

let pieces: Piece[] = [];
let root: THREE.Group | null = null;

/** The chain's scene root (main adds it to the scene once). */
export function kitPlaceRoot(): THREE.Group {
  if (!root) {
    root = new THREE.Group();
    root.name = 'kit-place';
    root.visible = false;
  }
  return root;
}

export function kitPlaceVisible(on: boolean): void { kitPlaceRoot().visible = on; }

/** Place one piece mated to the chain's last port (kind + corner variant).
 *  False when the kit templates never arrived (boot degrade). */
export function kitPlace(kind: 'straight' | 'corner', k = 0): boolean {
  const t = getMetropolTemplates()?.kit ?? null;
  if (!t?.straight) return false;
  const kk = Math.max(0, Math.min(3, Math.round(k)));
  let frame: { x: number; z: number; yawDeg: number };
  let obj: THREE.Object3D;
  if (pieces.length === 0) {
    frame = { x: 0, z: 0, yawDeg: 0 };
  } else {
    const f = attachFrame(pieces[pieces.length - 1], kind, kk);
    if (!f) return false;
    frame = f;
  }
  if (kind === 'straight') {
    obj = t.straight.group.clone(); // shares geometry + materials
    obj.name = 'kit-placed-straight';
  } else {
    const c = buildCornerStandalone(kk);
    if (!c) return false;
    obj = c;
  }
  obj.position.set(frame.x, 0, frame.z);
  obj.rotation.y = (frame.yawDeg * Math.PI) / 180;
  pieces.push({ kind, k: kk, x: frame.x, z: frame.z, yawDeg: frame.yawDeg, obj });
  kitPlaceRoot().add(obj);
  return true;
}

/** Chain census + joint verification (the editor reads the metro
 *  report's numbers: worst centre Δ, unpaired pieces, bad joints). */
export function kitPlaceProbe(): {
  pieces: number; straights: number; corners: number;
  worst: number; unpaired: number;
  bad: { edge: number; dc: number; dot: number }[];
} {
  let straights = 0, corners = 0, worst = 0, unpaired = 0;
  const bad: { edge: number; dc: number; dot: number }[] = [];
  for (const p of pieces) {
    if (p.kind === 'straight') straights++; else corners++;
  }
  for (let i = 1; i < pieces.length; i++) {
    const a = portWorld(pieces[i - 1], 1);
    const b = portWorld(pieces[i], 0);
    const dc = Math.hypot(a.cx - b.cx, a.cz - b.cz);
    const dot = a.nx * b.nx + a.nz * b.nz;
    worst = Math.max(worst, dc);
    // Metro convention (kitRoads.jointReport): mated ports have OPPOSING
    // outward normals, so a good joint has dot ≈ −1; anything above −0.99
    // (not opposing) is a bad joint.
    if (dc > 0.01 || dot > -0.99) bad.push({ edge: i, dc, dot });
  }
  unpaired = pieces.length === 0 ? 0 : (pieces.length === 1 ? 1 : 0);
  return { pieces: pieces.length, straights, corners, worst, unpaired, bad };
}

/** Drop the chain (exit-edit teardown / fresh session). */
export function kitPlaceReset(): void {
  for (const p of pieces) kitPlaceRoot().remove(p.obj);
  pieces = [];
}