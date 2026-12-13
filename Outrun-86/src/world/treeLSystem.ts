// PHASE 21 NATURE BATCH — deterministic branch-skeleton generator (L-system /
// recursive turtle) for the treeModels.ts LOD0 variants.
//
// OPERATOR BRIEF (phase 21): "Trees look like someting from a cartoon... make
// it realistic and beautiful." Phase 20 gave the stands photo-range colour,
// needle/leaf canvas textures and canopy AO, but the crowns are still blob
// masses (skirt-cone stacks / icosahedron lobes) with cards glued ON the
// surfaces — at near range the read is procedural, not arboricultural. This
// module supplies the missing structure: a real branching skeleton of tapered
// branch segments (CROSSED low-poly quad strips, 4 tris per 1-segment branch,
// 8 per 2-segment) with leaf/needle-card clusters RIDING THE BRANCH ENDS
// (treeTextures canvas kits), merged into the variant geometry at build time
// by treeModels.ts.
//
// WHY CROSSED QUADS, NOT ONE RIBBON: a single-sided quad is culled from its
// back side — radiating branches would pop in/out with camera yaw. Two quads
// at 90° around the branch axis cover every view direction; the tree solid
// materials go DoubleSide to match (they also stop the open-ended trunk tubes
// showing through their own interiors — the old trunks were openEnded with
// FrontSide, so the bore was visible at oblique near angles).
//
// TWO GROWTH MODES, ONE TURTLE CORE:
//  • growWhorledBranches — conifer whorled branching: N branches radiate from
//    one trunk node at a per-family pitch/droop, each a tapered crossed strip
//    with a needle-spray card at the tip. Depth 1 on purpose: the whorl IS
//    the hierarchy the near-range eye reads (trunk → whorl branch → needle
//    spray), and the Krkonoše stand photo shows spruce structure as whorls,
//    not forked candelabras. Also emits the bare dead-spike twigs
//    (card: null) — the dead spruce standing in the reference photo.
//  • growBranchSystem — broadleaf recursive scaffolds: a primary branch arcs
//    out of the trunk crown (2-segment walk: rise, then gravity sweep), splits
//    into `children` secondaries at golden-angle divergence (1-segment walks),
//    and every terminal carries a leaf-cluster card (treeModels adds midpoint
//    gap-fillers). Depth 2 keeps the phase-21 triangle budget.
//
// TURTLE CORE: each branch walks `segs` steps; the direction bends toward
// gravity (`droop`) plus seeded jitter per step, so no two branches are
// parallel and nothing is pencil-straight (photo: branch spacing/diameter
// variance, Holma spruce interior). The strip cross-axes are the vertical and
// horizontal perpendiculars of each step direction.
//
// DETERMINISM (house rule): every random draw comes from the CALLER's seeded
// mulberry32 stream (treeModels seeds one per variant) — never Math.random,
// never Date.now. Identical inputs → identical geometry, byte-for-byte.
// Build-time only: all geometry is merged + cached once per variant and
// flagged userData.shared by treeModels; zero per-frame cost.

import * as THREE from 'three';

/** Plain 3-point (module keeps THREE.Vector3 scratch for the maths). */
export interface P3 { x: number; y: number; z: number }

/** One growth call's output: bark strips (solid group) + card clusters
 *  (alpha-tested group). Both arrays are raw geometries ready for merging. */
export interface BranchGrowth {
  strips: THREE.BufferGeometry[];
  cards: THREE.BufferGeometry[];
}

// ── module scratch (build-time reuse; zero allocation per segment) ───────────
const _dir = new THREE.Vector3();
const _perp = new THREE.Vector3();   // horizontal perpendicular of _dir
const _vert = new THREE.Vector3();   // vertical perpendicular of _dir
const _up = new THREE.Vector3(0, 1, 0);

/** Horizontal perpendicular of `d` (degenerate when d ∥ up → x-axis). */
function perpHorizontal(d: THREE.Vector3): THREE.Vector3 {
  _perp.crossVectors(d, _up);
  if (_perp.lengthSq() < 1e-8) _perp.set(1, 0, 0);
  return _perp.normalize();
}

/** Vertical perpendicular of `d` (⊥ d, ⊥ horizontal-perp). */
function perpVertical(d: THREE.Vector3): THREE.Vector3 {
  return _vert.crossVectors(_perp, d).normalize();
}

/** Walk one branch path: `segs` steps of gravity bend + seeded jitter,
 *  collecting segs+1 points (base → tip). */
function turtlePath(
  out: P3[], p: P3, d: THREE.Vector3, len: number, segs: number,
  droop: number, jitter: number, rnd: () => number,
): void {
  const step = len / segs;
  out.push({ x: p.x, y: p.y, z: p.z });
  for (let s = 0; s < segs; s++) {
    d.y -= droop * step; // gravity pull ∝ step (drooping fir rims, oak sweep)
    d.x += (rnd() - 0.5) * jitter;
    d.z += (rnd() - 0.5) * jitter;
    d.normalize();
    p.x += d.x * step; p.y += d.y * step; p.z += d.z * step;
    out.push({ x: p.x, y: p.y, z: p.z });
  }
}

/** Tapered CROSSED quad strips along an n-point path (n−1 segments).
 *  Each segment emits two quads at 90° (vertical + horizontal cross-axes),
 *  4 tris per segment. Widths taper base→tip with seeded wobble. UVs: U
 *  across the ribbon, V along the length — the needle-streak texture's
 *  high-frequency U axis then reads as grain running along the branch. */
function branchStrip(pts: P3[], rad: number, rnd: () => number): THREE.BufferGeometry {
  const n = pts.length;
  const w: number[] = [];
  for (let i = 0; i < n; i++) {
    const f = i / (n - 1); // 0 base → 1 tip
    w.push(rad * (1 - f * 0.55) * (0.85 + rnd() * 0.3)); // taper + wobble
  }
  const pos: number[] = [];
  const uv: number[] = [];
  // One quad = 2 tris (6 verts, non-indexed). U runs across the ribbon
  // (+axis → 0, −axis → 1), V along the length (a → v0, b → v1).
  const quad = (
    a: P3, b: P3, ax: number, ay: number, az: number,
    wa: number, wb: number, v0: number, v1: number,
  ) => {
    pos.push(
      a.x + ax * wa, a.y + ay * wa, a.z + az * wa,
      b.x + ax * wb, b.y + ay * wb, b.z + az * wb,
      b.x - ax * wb, b.y - ay * wb, b.z - az * wb,
      a.x + ax * wa, a.y + ay * wa, a.z + az * wa,
      b.x - ax * wb, b.y - ay * wb, b.z - az * wb,
      a.x - ax * wa, a.y - ay * wa, a.z - az * wa,
    );
    uv.push(0, v0, 0, v1, 1, v1, 0, v0, 1, v1, 1, v0);
  };
  for (let s = 0; s < n - 1; s++) {
    _dir.set(
      pts[s + 1].x - pts[s].x, pts[s + 1].y - pts[s].y, pts[s + 1].z - pts[s].z,
    ).normalize();
    perpHorizontal(_dir);
    const vert = perpVertical(_dir);
    const v0 = s * 0.75, v1 = (s + 1) * 0.75;
    // Copy the axes out before the next segment overwrites the scratch.
    const cx = vert.x, cy = vert.y, cz = vert.z;
    const px = _perp.x, py = _perp.y, pz = _perp.z;
    quad(pts[s], pts[s + 1], cx, cy, cz, w[s], w[s + 1], v0, v1);
    quad(pts[s], pts[s + 1], px, py, pz, w[s], w[s + 1], v0, v1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
  geo.computeVertexNormals(); // non-indexed → flat facets (twig read)
  return geo;
}

/** One leaf/needle-card cluster quad at `pos`, normal along `face`, random
 *  roll + scale. The treeTextures canvas kit supplies the cluster silhouette.
 *  Exported for treeModels' hand-placed cards (broadleaf apical crown closure). */
export function clusterCard(
  pos: P3, face: THREE.Vector3, size: number, hFrac: number,
  roll: number, rnd: () => number,
): THREE.BufferGeometry {
  const sc = size * (0.8 + rnd() * 0.45);
  const q = new THREE.PlaneGeometry(sc, sc * hFrac);
  q.rotateZ(roll);
  q.rotateX(-Math.asin(THREE.MathUtils.clamp(face.y, -1, 1)));
  q.rotateY(Math.atan2(face.x, face.z));
  q.translate(pos.x, pos.y, pos.z);
  return q.index ? q.toNonIndexed() : q;
}

/** Outward-facing direction for a tip card: radial from the growth origin,
 *  tilted slightly down (canopy undersides read dark — photo AO ramp). */
function faceOutward(tip: P3, root: P3): THREE.Vector3 {
  _dir.set(tip.x - root.x, -0.35, tip.z - root.z);
  if (_dir.lengthSq() < 1e-8) _dir.set(0, -1, 0);
  return _dir.normalize();
}

// ── conifer whorls ────────────────────────────────────────────────────────────
export interface WhorlOptions {
  /** Trunk-axis offset at the node (baked trunk bend). */
  axisX: number; axisZ: number;
  /** Node height on the trunk. */
  y: number;
  /** Branches per whorl (3 = the phase-21 hierarchy read). */
  count: number;
  /** Branch length / base half-width. */
  len: number; rad: number;
  /** Pitch above horizontal (rad, negative = droop) + per-branch jitter. */
  pitch: number; pitchJit: number;
  /** Per-step gravity droop + direction jitter of the turtle walk. */
  droop: number; jitter: number;
  /** Whorl start azimuth (radians). */
  yaw0: number;
  /** Needle/leaf card at every branch tip: [size, heightFrac], or null for
   *  bare twigs (the dead spike). */
  card: [number, number] | null;
  /** Seeded stream (treeModels per-variant mulberry32). */
  rnd: () => number;
}

/** One whorl of conifer branches radiating from a trunk node: 1-segment
 *  crossed strips, optional needle-spray card at each tip. */
export function growWhorledBranches(o: WhorlOptions): BranchGrowth {
  const out: BranchGrowth = { strips: [], cards: [] };
  for (let k = 0; k < o.count; k++) {
    const az = o.yaw0 + (k / o.count) * Math.PI * 2 + (o.rnd() - 0.5) * 0.7;
    const pitch = o.pitch + (o.rnd() - 0.5) * 2 * o.pitchJit;
    const len = o.len * (0.82 + o.rnd() * 0.36);
    const cosP = Math.cos(pitch);
    _dir.set(Math.cos(az) * cosP, Math.sin(pitch), Math.sin(az) * cosP).normalize();
    const root: P3 = {
      x: o.axisX + Math.cos(az) * 0.16, y: o.y, z: o.axisZ + Math.sin(az) * 0.16,
    };
    const pts: P3[] = [];
    turtlePath(pts, root, _dir, len, 1, o.droop, o.jitter, o.rnd);
    out.strips.push(branchStrip(pts, o.rad * (0.85 + o.rnd() * 0.3), o.rnd));
    if (o.card) {
      const tip = pts[pts.length - 1];
      out.cards.push(clusterCard(
        tip, faceOutward(tip, { x: o.axisX, y: tip.y, z: o.axisZ }),
        o.card[0], o.card[1], (o.rnd() - 0.5) * Math.PI, o.rnd,
      ));
    }
  }
  return out;
}

// ── broadleaf recursive scaffolds ─────────────────────────────────────────────
export interface BranchSystemOptions {
  /** Recursion levels below the primary (1 = primary → secondaries → cards). */
  depth: number;
  /** Child branches per node (2 = the forked broadleaf read). */
  children: number;
  /** Child divergence half-angle (rad) from the parent direction. */
  spread: number;
  /** Per-step gravity droop + direction jitter. */
  droop: number; jitter: number;
  /** Primary segments (2 = arc) vs secondary segments (1 = stick). */
  primSegs: number; secSegs: number;
  /** Primary length / base half-width; child factors multiply per level. */
  len0: number; rad0: number; lenFactor: number; radFactor: number;
  /** Tip leaf-cluster card: [size, heightFrac]. */
  card: [number, number];
  /** Midpoint card on every primary (gap-filling, Heart Lake photo). */
  midCards: boolean;
  /** Seeded stream. */
  rnd: () => number;
}

function growRecursive(
  o: BranchSystemOptions, out: BranchGrowth, root: P3, depth: number,
  len: number, rad: number, segs: number, origin: P3,
): void {
  const pts: P3[] = [];
  turtlePath(pts, root, _dir, len, segs, o.droop, o.jitter, o.rnd);
  out.strips.push(branchStrip(pts, rad, o.rnd));
  const tip = pts[pts.length - 1];
  if (depth > 0) {
    // Golden-angle divergence around the parent (tip) direction: _dir still
    // holds it after turtlePath. c1 horizontal-perp, c2 vertical-perp;
    // child = dir·cos a + (c1·cos φ + c2·sin φ)·sin a.
    perpHorizontal(_dir);
    const c1x = _perp.x, c1y = _perp.y, c1z = _perp.z;
    const vert = perpVertical(_dir);
    const c2x = vert.x, c2y = vert.y, c2z = vert.z;
    const dx = _dir.x, dy = _dir.y, dz = _dir.z;
    for (let k = 0; k < o.children; k++) {
      const phi = k * 2.399963 + (o.rnd() - 0.5) * 0.9; // golden angle spread
      const a = o.spread * (0.7 + o.rnd() * 0.6);
      const sinA = Math.sin(a), cosA = Math.cos(a);
      const cp = Math.cos(phi), sp = Math.sin(phi);
      _dir.set(
        dx * cosA + (c1x * cp + c2x * sp) * sinA,
        dy * cosA + (c1y * cp + c2y * sp) * sinA,
        dz * cosA + (c1z * cp + c2z * sp) * sinA,
      ).normalize();
      growRecursive(
        o, out, tip, depth - 1,
        len * o.lenFactor * (0.85 + o.rnd() * 0.3), rad * o.radFactor,
        o.secSegs, origin,
      );
    }
    return;
  }
  // Terminal: leaf-cluster card at the tip, facing outward from the crown.
  const face = faceOutward(tip, origin);
  out.cards.push(clusterCard(tip, face, o.card[0], o.card[1], (o.rnd() - 0.5) * Math.PI * 2, o.rnd));
  if (o.midCards && pts.length > 2) {
    const mid = pts[1];
    out.cards.push(clusterCard(
      mid, faceOutward(mid, origin), o.card[0] * 0.8, o.card[1],
      (o.rnd() - 0.5) * Math.PI * 2, o.rnd,
    ));
  }
}

/** Recursive broadleaf scaffold system grown from ONE root (a trunk-top
 *  scaffold point). Call once per primary branch; treeModels stacks the
 *  primaries around the crown. Terminals (+ primary midpoints) carry
 *  leaf-cluster cards. */
export function growBranchSystem(
  o: BranchSystemOptions, root: P3, dir: P3,
): BranchGrowth {
  const out: BranchGrowth = { strips: [], cards: [] };
  _dir.set(dir.x, dir.y, dir.z).normalize();
  growRecursive(o, out, root, o.depth, o.len0, o.rad0, o.primSegs, root);
  return out;
}
