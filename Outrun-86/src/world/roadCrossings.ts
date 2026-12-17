// src/world/roadCrossings.ts — D8: hybrid spline↔modular placement + the
// procedural-crossing solver.
//
// Two pure, headless-testable pieces:
//
//  1. kitCenterline(piece) — the road centerline of a modular kit piece as an
//     XZ polyline (two port centres; the corner's arc is approximated by its
//     port chord, which is tight enough for intersection detection). This is
//     the same port math kitPlace uses to mate pieces, so a placed piece's
//     centreline is exactly the road it paints.
//
//  2. detectCrossings(samples, pieces, snap) — the "snap-to-edge auto-creates
//     a cross" rule: for every kit centreline segment, test it against every
//     spine segment; a hit (centreline crossing, or the two roads' edges coming
//     within `snap` of each other) yields a crossing at the intersection point.
//     Crossings are deduped by proximity so one joint reports once.
//
// The module is geometry-only (no THREE, no scene): main.ts feeds it the live
// spine + the doc's kit pieces and writes the returned crossings into the doc.
import { CORNER_REF, CORNER_P } from './metroLayout';

/** A placed modular kit piece (doc shape — mirrors kitPlace's Piece minus obj). */
export interface KitPiece {
  kind: 'straight' | 'corner';
  k: number;          // corner variant 0..3 (rot k·90°); 0 for straights
  x: number;
  z: number;
  yawDeg: number;     // plan rotation about +Y (rotation.y convention)
}

/** A procedural crossing: where two roads meet. `rotDeg` is the crossing
 *  road's plan orientation (the kit piece that triggered it). */
export interface Crossing {
  x: number;
  z: number;
  rotDeg: number;
}

/** Plan rotation about the origin — kitPlace/kitRoads' rotXZ (same convention
 *  as THREE rotation.y on an instance). */
function rotXZ(x: number, z: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  const ca = Math.cos(a), sa = Math.sin(a);
  return [x * ca + z * sa, -x * sa + z * ca];
}

/** Road1 port local centres (kitPlace.PORTS): ±5 m along local z. */
const PORT_CZ = [-5, 5] as const;

/** The two port world centres of a piece, in placement order. */
export function kitPorts(p: KitPiece): [[number, number], [number, number]] {
  if (p.kind === 'straight') {
    return [
      [p.x + rotXZ(0, PORT_CZ[0], p.yawDeg)[0], p.z + rotXZ(0, PORT_CZ[0], p.yawDeg)[1]],
      [p.x + rotXZ(0, PORT_CZ[1], p.yawDeg)[0], p.z + rotXZ(0, PORT_CZ[1], p.yawDeg)[1]],
    ];
  }
  const k = Math.max(0, Math.min(3, Math.round(p.k)));
  const a0 = rotXZ(CORNER_REF[0] - CORNER_P, CORNER_REF[1], 90 * k);
  const a1 = rotXZ(CORNER_REF[0], CORNER_REF[1] + CORNER_P, 90 * k);
  const w0 = rotXZ(a0[0], a0[1], p.yawDeg);
  const w1 = rotXZ(a1[0], a1[1], p.yawDeg);
  return [[p.x + w0[0], p.z + w0[1]], [p.x + w1[0], p.z + w1[1]]];
}

/** Centreline polyline of a piece (port chord). */
export function kitCenterline(p: KitPiece): [number, number][] {
  const [a, b] = kitPorts(p);
  return [a, b];
}

/** Proper segment–segment intersection in XZ; null when parallel/disjoint. */
function segIntersect(
  p1: [number, number], p2: [number, number],
  q1: [number, number], q2: [number, number],
): [number, number] | null {
  const r: [number, number] = [p2[0] - p1[0], p2[1] - p1[1]];
  const s: [number, number] = [q2[0] - q1[0], q2[1] - q1[1]];
  const denom = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(denom) < 1e-12) return null; // parallel / collinear
  const t = ((q1[0] - p1[0]) * s[1] - (q1[1] - p1[1]) * s[0]) / denom;
  const u = ((q1[0] - p1[0]) * r[1] - (q1[1] - p1[1]) * r[0]) / denom;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return [p1[0] + t * r[0], p1[1] + t * r[1]];
}

/** Shortest distance between two XZ segments (for the snap-to-edge tolerance). */
function segPointDist(
  p1: [number, number], p2: [number, number],
  q1: [number, number], q2: [number, number],
): number {
  // Sample the q segment against p and vice versa (coarse but adequate: the
  // snap band is metres, segments are ≤ tens of metres).
  const d = (a: [number, number], c: [number, number], e: [number, number]): number => {
    const vx = e[0] - c[0], vz = e[1] - c[1];
    const wx = a[0] - c[0], wz = a[1] - c[1];
    const len2 = vx * vx + vz * vz;
    const t = len2 > 0 ? Math.max(0, Math.min(1, (wx * vx + wz * vz) / len2)) : 0;
    return Math.hypot(a[0] - (c[0] + t * vx), a[1] - (c[1] + t * vz));
  };
  let m = Infinity;
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    const pp: [number, number] = [p1[0] + (p2[0] - p1[0]) * t, p1[1] + (p2[1] - p1[1]) * t];
    const qp: [number, number] = [q1[0] + (q2[0] - q1[0]) * t, q1[1] + (q2[1] - q1[1]) * t];
    m = Math.min(m, d(pp, q1, q2), d(qp, p1, p2));
  }
  return m;
}

/** The spine centreline as an XZ polyline (closed spines wrap the seam). */
function spineCenterline(samples: { x: number; z: number }[], closed: boolean): [number, number][] {
  const pts: [number, number][] = samples.map((s) => [s.x, s.z]);
  if (closed && pts.length > 1) pts.push(pts[0]);
  return pts;
}

/** D8: snap-to-edge auto-cross. Returns one Crossing per kit↔spine road hit
 *  (centreline intersection, or edges within `snap`), deduped by proximity. */
export function detectCrossings(
  samples: { x: number; z: number }[],
  pieces: KitPiece[],
  closed: boolean,
  snap = 0,
): Crossing[] {
  const spine = spineCenterline(samples, closed);
  const out: Crossing[] = [];
  const push = (x: number, z: number, rotDeg: number): void => {
    if (out.some((c) => Math.hypot(c.x - x, c.z - z) < 1)) return; // dedupe < 1 m
    out.push({ x: Math.round(x * 100) / 100, z: Math.round(z * 100) / 100, rotDeg: Math.round(rotDeg * 100) / 100 });
  };
  for (const piece of pieces) {
    const kl = kitCenterline(piece);
    for (let i = 1; i < spine.length; i++) {
      const hit = segIntersect(kl[0], kl[1], spine[i - 1], spine[i]);
      if (hit) { push(hit[0], hit[1], piece.yawDeg); continue; }
      if (snap > 0 && segPointDist(kl[0], kl[1], spine[i - 1], spine[i]) <= snap) {
        push((kl[0][0] + kl[1][0]) / 2, (kl[0][1] + kl[1][1]) / 2, piece.yawDeg);
      }
    }
  }
  return out;
}