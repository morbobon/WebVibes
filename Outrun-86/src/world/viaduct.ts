// src/world/viaduct.ts — S19 (D3): road-to-ground interaction geometry.
//
// D3: the map carries a `groundGap` (m). Inside the grading threshold
// (0 < gap ≤ GRADING_MAX_GAP) the terrain grades up to the road — a slope
// band (embankment) the samplers apply (fieldTerrain.gradedTerrainHeight);
// past it the road stands on a VIADUCT: a concrete deck slab with edge
// parapets and equidistant pillar shafts seated on the terrain surface.
//
// Always-generate rule (operator, plan D3): deck + pillars build whenever
// gap > threshold, even where the ground covers the structure ("just not
// seen because the rest of the road's model is hidden under the terrain") —
// the geometry is cheap and the transition stays consistent.
//
// This module is pure geometry + registry: track.ts's buildRoadChunk calls
// buildViaductChunk and merges the group; main.ts mirrors the gap in at every
// world build (the setTerrainModel/setSculptOverlay pattern) and reads the
// pillar census / deck clearance for the editor hooks.
import * as THREE from 'three';
import type { TrackSpine } from './track'; // type-only — no runtime cycle
import type { TrackDef } from './trackDef';
import { heightAt } from './terrain';
// GRADING_MAX_GAP lives in fieldTerrain (the sampler owns the threshold);
// viaduct imports it — no new runtime cycle (track → viaduct → fieldTerrain).
import { fieldTerrainHeight, getTerrainModel, GRADING_MAX_GAP } from './fieldTerrain';

/** Deck slab depth (m) — the shaft cap head hangs at its underside. */
export const DECK_THICKNESS = 0.6;
/** Deck top sits this far below the spine elev (the ribbon rides +0.02). */
export const DECK_TOP_OFFSET = 0.05;
export const PARAPET_HEIGHT = 0.9;
export const PARAPET_WIDTH = 0.3;
/** Equidistant pillar spacing knob (m of arc length). */
export const PILLAR_SPACING = 24;
/** Rectangular shaft footprint (m) — plan D3's "rectangular shafts". */
export const PILLAR_WIDTH = 2.6;
/** Shaft seats this deep into the terrain (no floating caps). */
const PILLAR_SEAT = 0.5;

let activeGap = 0;

/** Mirror the doc's groundGap into the build state (main.ts, every world
 *  build — the setTerrainModel pattern). */
export function setGroundGap(g: number): void { activeGap = g; }
export function getGroundGap(): number { return activeGap; }

// ── pillar registry (census) ────────────────────────────────────────────────
// chunkIndex → arc-length positions (m) of that chunk's pillars. Rebuilds
// overwrite their chunk; ChunkRing's onDispose hook drops streamed-out
// chunks (the unregisterChunk pattern), so the census never goes stale.
const pillarArcs = new Map<number, number[]>();

export function viaductDropChunk(chunkIndex: number): void { pillarArcs.delete(chunkIndex); }

export interface ViaductCensus {
  count: number;
  /** consecutive arc gaps between pillars (seam wrap filtered out). */
  spacings: number[];
  spacingKnob: number;
}

export function viaductCensus(): ViaductCensus {
  const all: number[] = [];
  for (const arr of pillarArcs.values()) all.push(...arr);
  all.sort((a, b) => a - b);
  const spacings: number[] = [];
  for (let i = 1; i < all.length; i++) {
    const d = all[i] - all[i - 1];
    if (d < PILLAR_SPACING * 1.5) spacings.push(d); // seam wrap: not a spacing
  }
  return { count: all.length, spacings, spacingKnob: PILLAR_SPACING };
}

/** Terrain height under a pillar at (x, z): the ACTIVE model (field or
 *  strip), lateral 0 — the shaft seats on the surface the eye sees. */
function groundUnder(x: number, z: number, def: TrackDef, bank: number, elev: number): number {
  return getTerrainModel().mode === 'field'
    ? fieldTerrainHeight(x, z, def, 0, bank, elev)
    : heightAt(x, z, def, 0, bank, elev);
}

// ── concrete ────────────────────────────────────────────────────────────────
let concrete: THREE.MeshStandardMaterial | null = null;
function concreteMat(): THREE.MeshStandardMaterial {
  if (!concrete) {
    // DoubleSide: the slab is a quad soup, not a closed manifold — winding
    // discipline is not worth it on ~10 pillars + a deck per chunk.
    concrete = new THREE.MeshStandardMaterial({
      color: 0xb9b4aa, roughness: 0.92, metalness: 0.0, side: THREE.DoubleSide,
    });
  }
  return concrete;
}

type Vec3 = [number, number, number];

/** One quad (a-b-c-d) into the chunk buffers. */
function quad(out: number[], idx: number[], a: Vec3, b: Vec3, c: Vec3, d: Vec3): void {
  const base = out.length / 3;
  out.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]);
  idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

/** One box (shaft / cap head) as 6 quads. Buried shafts (top ≤ bottom +
 *  0.05) still emit their census entry — the caller registers the arc
 *  regardless — but skip the geometry (a zero-height shaft is invisible). */
function box(
  out: number[], idx: number[],
  cx: number, cz: number, yTop: number, yBottom: number, w: number, d: number,
): void {
  if (yTop - yBottom < 0.05) return;
  const hw = w / 2, hd = d / 2;
  const c0: Vec3 = [cx - hw, yBottom, cz - hd];
  const c1: Vec3 = [cx + hw, yBottom, cz - hd];
  const c2: Vec3 = [cx + hw, yBottom, cz + hd];
  const c3: Vec3 = [cx - hw, yBottom, cz + hd];
  const t0: Vec3 = [cx - hw, yTop, cz - hd];
  const t1: Vec3 = [cx + hw, yTop, cz - hd];
  const t2: Vec3 = [cx + hw, yTop, cz + hd];
  const t3: Vec3 = [cx - hw, yTop, cz + hd];
  quad(out, idx, c0, c1, c2, c3);       // bottom
  quad(out, idx, t3, t2, t1, t0);       // top
  quad(out, idx, c0, t0, t1, c1);       // sides
  quad(out, idx, c1, t1, t2, c2);
  quad(out, idx, c2, t2, t3, c3);
  quad(out, idx, c3, t3, t0, c0);
}

/** Build one chunk's viaduct (deck slab + parapets + pillar shafts), or null
 *  when the gap is inside the grading band (or zero). The caller merges the
 *  group into the road chunk; the pillar arcs register for the census. */
export function buildViaductChunk(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
): { group: THREE.Group; arcs: number[] } | null {
  if (activeGap <= GRADING_MAX_GAP) return null;
  const per = spine.samplesPerChunk();
  const i0 = chunkIndex * per;
  const i1 = Math.min(spine.samples.length - 1, i0 + per);
  if (i1 <= i0) return null;

  const half = def.roadWidth / 2 + PARAPET_WIDTH;
  const positions: number[] = [];
  const indices: number[] = [];
  const arcs: number[] = [];

  // Section point at lateral `lat`, height offset `yOff` — the bank roll
  // mirrors the ribbon's pushFrame (the deck stays parallel to the road).
  const pt = (s: { x: number; z: number; sx: number; sz: number; bank: number; elev: number },
    lat: number, yOff: number): Vec3 => {
    const cb = Math.cos(s.bank);
    return [s.x + s.sx * cb * lat, s.elev + Math.sin(s.bank) * lat + yOff, s.z + s.sz * cb * lat];
  };

  let nextPillar = spine.samples[i0].s + PILLAR_SPACING;
  for (let i = i0; i < i1; i++) {
    const s = spine.samples[i];
    const n = spine.samples[i + 1];
    const topY = -DECK_TOP_OFFSET;
    const botY = topY - DECK_THICKNESS;
    // Bottom face + outer skirts + deck top, segment by segment.
    quad(positions, indices,
      pt(s, -half, botY), pt(s, half, botY), pt(n, half, botY), pt(n, -half, botY));
    quad(positions, indices,
      pt(s, -half, botY), pt(s, -half, topY), pt(n, -half, topY), pt(n, -half, botY));
    quad(positions, indices,
      pt(s, half, botY), pt(s, half, topY), pt(n, half, topY), pt(n, half, botY));
    quad(positions, indices,
      pt(s, -half, topY), pt(s, half, topY), pt(n, half, topY), pt(n, -half, topY));
    // Parapets: inner + outer wall + cap, both sides.
    for (const sgn of [-1, 1]) {
      const inr = sgn * (half - PARAPET_WIDTH);
      const cap = topY + PARAPET_HEIGHT;
      quad(positions, indices, // wall inboard face
        pt(s, inr, topY), pt(s, inr, cap), pt(n, inr, cap), pt(n, inr, topY));
      quad(positions, indices, // cap
        pt(s, inr, cap), pt(s, sgn * half, cap), pt(n, sgn * half, cap), pt(n, inr, cap));
      quad(positions, indices, // wall outboard face (deck edge)
        pt(s, sgn * half, topY), pt(s, sgn * half, cap), pt(n, sgn * half, cap), pt(n, sgn * half, topY));
    }
    // Pillar at the arc-spacing crossing (always-generate: the arc registers
    // even when the terrain buries the shaft).
    if (s.s >= nextPillar) {
      const g = groundUnder(s.x, s.z, def, s.bank, s.elev);
      const shaftTop = s.elev - DECK_TOP_OFFSET - DECK_THICKNESS;
      const shaftBottom = Math.min(g - PILLAR_SEAT, shaftTop - 0.3);
      box(positions, indices, s.x, s.z, shaftTop, shaftBottom, PILLAR_WIDTH, PILLAR_WIDTH);
      box(positions, indices, s.x, s.z, shaftTop, shaftTop - 0.4, PILLAR_WIDTH + 0.6, PILLAR_WIDTH + 0.6);
      arcs.push(s.s);
      nextPillar += PILLAR_SPACING;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const group = new THREE.Group();
  group.name = `viaduct:${chunkIndex}`;
  const mesh = new THREE.Mesh(geo, concreteMat());
  mesh.receiveShadow = true;
  group.add(mesh);
  pillarArcs.set(chunkIndex, arcs);
  return { group, arcs };
}