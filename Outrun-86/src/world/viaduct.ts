// src/world/viaduct.ts — S19 (D3): road-to-ground interaction geometry.
//
// D3: the map carries a `groundGap` (m). GOAL BATCH 7 rework (operator
// 2026-12-20): the gap ELEVATES THE TRACK — the road frame (ribbon, rails,
// deck) rides + gap while the terrain stays natural (the S19 grading pull
// that trenching the ground away is gone; it also sheeted the y = −1 skirt
// disc over the corridor as a white/grey layer). Past GRADING_MAX_GAP the
// road stands on a VIADUCT: a concrete deck slab with edge parapets and
// equidistant pillar shafts seated on the NATURAL terrain surface — the
// shaft length IS the clearance the gap opens. Below the threshold the lift
// is small (the barrier walls skirt the void on corners; straights read as
// a slight causeway).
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
import type { PillarStyle, ViaductDeckStyle } from '../edit/mapDoc';
import { PILLAR_SPACING_DEFAULT } from '../edit/mapDoc';

/** Deck slab depth (m) — the shaft cap head hangs at its underside. */
export const DECK_THICKNESS = 0.6;
/** Deck top sits this far below the spine elev (the ribbon rides +0.02). */
export const DECK_TOP_OFFSET = 0.05;
export const PARAPET_HEIGHT = 0.9;
export const PARAPET_WIDTH = 0.3;
/** Default equidistant pillar spacing (m of arc length) — the doc's
 *  terrain.pillarSpacing overrides it via setViaductOptions. */
export const PILLAR_SPACING = PILLAR_SPACING_DEFAULT;
/** Rectangular shaft footprint (m) — plan D3's "rectangular shafts". */
export const PILLAR_WIDTH = 2.6;
/** Shaft seats this deep into the terrain (no floating caps). */
const PILLAR_SEAT = 0.5;
/** S26 girder deck: extra depth + side girders hanging under the edges. */
const GIRDER_DEPTH = 1.0;
const GIRDER_HANG = 0.7;
const GIRDER_W = 0.8;
/** S26 rail deck: a thin guard rail instead of the parapet wall. */
const RAIL_HEIGHT = 0.45;
const RAIL_WIDTH = 0.12;

let activeGap = 0;
let activeStyle: ViaductDeckStyle = 'slab';
let activePillar: PillarStyle = 'box';
let activeSpacing = PILLAR_SPACING_DEFAULT;

/** Mirror the doc's groundGap into the build state (main.ts, every world
 *  build — the setTerrainModel pattern). */
export function setGroundGap(g: number): void { activeGap = g; }
export function getGroundGap(): number { return activeGap; }

/** S26: mirror the doc's viaduct options (fully resolved by the caller). */
export function setViaductOptions(o: {
  style: ViaductDeckStyle; pillar: PillarStyle; spacing: number;
}): void {
  activeStyle = o.style; activePillar = o.pillar; activeSpacing = o.spacing;
}
export function getViaductOptions(): { style: ViaductDeckStyle; pillar: PillarStyle; spacing: number } {
  return { style: activeStyle, pillar: activePillar, spacing: activeSpacing };
}

// ── pillar registry (census) ────────────────────────────────────────────────
// chunkIndex → arc-length positions (m) of that chunk's pillars. Rebuilds
// overwrite their chunk; ChunkRing's onDispose hook drops streamed-out
// chunks (the unregisterChunk pattern), so the census never goes stale.
const pillarArcs = new Map<number, number[]>();

export function viaductDropChunk(chunkIndex: number): void { pillarArcs.delete(chunkIndex); }

export interface ViaductCensus {
  count: number;
  /** consecutive WITHIN-CHUNK arc gaps between pillars (see viaductCensus). */
  spacings: number[];
  spacingKnob: number;
}

export function viaductCensus(): ViaductCensus {
  // Goal batch 7 — pre-existing fragility fix surfaced by the S19 gate re-run.
  // The spacing statistic is per-chunk. Each viaduct chunk restarts its pillar
  // grid (buildViaductChunk: `nextPillar = chunk-start arc + spacing`), so the
  // arc gap ACROSS a chunk boundary is a chunking artifact — not the spacing
  // the knob drives. The old pooled version let those boundary gaps into the
  // mean whenever they slipped under the seam filter (`d < spacing×1.5`): at
  // the 24 m default the 40 m boundary gap was filtered (40 ≥ 36), but at the
  // 40 m knob the 56 m boundary gap was not (56 < 60) and skewed the mean to
  // 42.4 — the S19 spacing leg failed on a diagnostic artifact, not on the
  // geometry. Counting consecutive gaps WITHIN each chunk's arc list keeps the
  // statistic honest at any knob. (Per-chunk arcs are already ascending —
  // buildViaductChunk walks the samples in order and pushes s.s.)
  let count = 0;
  const spacings: number[] = [];
  for (const arr of pillarArcs.values()) {
    count += arr.length;
    for (let i = 1; i < arr.length; i++) spacings.push(arr[i] - arr[i - 1]);
  }
  return { count, spacings, spacingKnob: activeSpacing };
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
  boxT(out, idx, cx, cz, yTop, yBottom, w, d, w, d);
}

/** One tapered box (S26 'taper' pillars): the top and bottom footprints may
 *  differ (wBot/dBot at the seated end, wTop/dTop at the cap). */
function boxT(
  out: number[], idx: number[],
  cx: number, cz: number, yTop: number, yBottom: number,
  wTop: number, dTop: number, wBot: number, dBot: number,
): void {
  if (yTop - yBottom < 0.05) return;
  const hwT = wTop / 2, hdT = dTop / 2, hwB = wBot / 2, hdB = dBot / 2;
  const c0: Vec3 = [cx - hwB, yBottom, cz - hdB];
  const c1: Vec3 = [cx + hwB, yBottom, cz - hdB];
  const c2: Vec3 = [cx + hwB, yBottom, cz + hdB];
  const c3: Vec3 = [cx - hwB, yBottom, cz + hdB];
  const t0: Vec3 = [cx - hwT, yTop, cz - hdT];
  const t1: Vec3 = [cx + hwT, yTop, cz - hdT];
  const t2: Vec3 = [cx + hwT, yTop, cz + hdT];
  const t3: Vec3 = [cx - hwT, yTop, cz + hdT];
  quad(out, idx, c0, c1, c2, c3);       // bottom
  quad(out, idx, t3, t2, t1, t0);       // top
  quad(out, idx, c0, t0, t1, c1);       // sides
  quad(out, idx, c1, t1, t2, c2);
  quad(out, idx, c2, t2, t3, c3);
  quad(out, idx, c3, t3, t0, c0);
}

/** One vertical N-gon prism (S26 'round' pillars): `sides` quads around the
 *  rim, flat caps top and bottom. */
function prism(
  out: number[], idx: number[],
  cx: number, cz: number, yTop: number, yBottom: number,
  radius: number, sides: number, rot = 0,
): void {
  if (yTop - yBottom < 0.05) return;
  const ring = (y: number): Vec3[] => {
    const r: Vec3[] = [];
    for (let k = 0; k < sides; k++) {
      const a = rot + (k / sides) * Math.PI * 2;
      r.push([cx + Math.cos(a) * radius, y, cz + Math.sin(a) * radius]);
    }
    return r;
  };
  const lo = ring(yBottom);
  const hi = ring(yTop);
  for (let k = 0; k < sides; k++) {
    const k2 = (k + 1) % sides;
    quad(out, idx, lo[k], lo[k2], hi[k2], hi[k]);
  }
  // No caps: the top is covered by the cap head, the bottom seats in terrain.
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
  // Goal batch 7: the deck rides the LIFTED road frame — the gap IS the road
  // lift now (the terrain stays natural; the pillars span the clearance).
  const pt = (s: { x: number; z: number; sx: number; sz: number; bank: number; elev: number },
    lat: number, yOff: number): Vec3 => {
    const cb = Math.cos(s.bank);
    return [s.x + s.sx * cb * lat, s.elev + activeGap + Math.sin(s.bank) * lat + yOff, s.z + s.sz * cb * lat];
  };

  // S26: the deck + pillar variations ride the doc's options.
  const deckT = activeStyle === 'girder' ? GIRDER_DEPTH : DECK_THICKNESS;
  const parH = activeStyle === 'rail' ? RAIL_HEIGHT : PARAPET_HEIGHT;
  const parW = activeStyle === 'rail' ? RAIL_WIDTH : PARAPET_WIDTH;
  let nextPillar = spine.samples[i0].s + activeSpacing;
  for (let i = i0; i < i1; i++) {
    const s = spine.samples[i];
    const n = spine.samples[i + 1];
    const topY = -DECK_TOP_OFFSET;
    const botY = topY - deckT;
    // Bottom face + outer skirts + deck top, segment by segment.
    quad(positions, indices,
      pt(s, -half, botY), pt(s, half, botY), pt(n, half, botY), pt(n, -half, botY));
    quad(positions, indices,
      pt(s, -half, botY), pt(s, -half, topY), pt(n, -half, topY), pt(n, -half, botY));
    quad(positions, indices,
      pt(s, half, botY), pt(s, half, topY), pt(n, half, topY), pt(n, half, botY));
    quad(positions, indices,
      pt(s, -half, topY), pt(s, half, topY), pt(n, half, topY), pt(n, -half, topY));
    // S26 girder deck: side girders hanging under the edges.
    if (activeStyle === 'girder') {
      for (const sgn of [-1, 1]) {
        const inr = sgn * (half - 0.2);
        const out = inr + sgn * GIRDER_W;
        const gy = botY - GIRDER_HANG;
        quad(positions, indices, pt(s, inr, botY), pt(s, out, botY), pt(n, out, botY), pt(n, inr, botY));
        quad(positions, indices, pt(s, out, botY), pt(s, out, gy), pt(n, out, gy), pt(n, out, botY));
        quad(positions, indices, pt(s, inr, gy), pt(s, inr, botY), pt(n, inr, botY), pt(n, inr, gy));
      }
    }
    // Parapets (or the S26 rail): inner + outer wall + cap, both sides.
    for (const sgn of [-1, 1]) {
      const inr = sgn * (half - parW);
      const cap = topY + parH;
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
      // The shaft hangs at the LIFTED deck underside and seats on the
      // NATURAL ground (groundUnder never saw the gap) — the pillar length
      // is the clearance the gap opens (goal batch 7).
      const g = groundUnder(s.x, s.z, def, s.bank, s.elev);
      const shaftTop = s.elev + activeGap - DECK_TOP_OFFSET - deckT;
      const shaftBottom = Math.min(g - PILLAR_SEAT, shaftTop - 0.3);
      if (activePillar === 'round') {
        const r = PILLAR_WIDTH * 0.55;
        prism(positions, indices, s.x, s.z, shaftTop, shaftBottom, r, 10);
        prism(positions, indices, s.x, s.z, shaftTop, shaftTop - 0.4, r + 0.35, 10);
      } else if (activePillar === 'taper') {
        boxT(positions, indices, s.x, s.z, shaftTop, shaftBottom,
          PILLAR_WIDTH, PILLAR_WIDTH, PILLAR_WIDTH * 1.7, PILLAR_WIDTH * 1.7);
        box(positions, indices, s.x, s.z, shaftTop, shaftTop - 0.4, PILLAR_WIDTH + 0.6, PILLAR_WIDTH + 0.6);
      } else if (activePillar === 'twin') {
        // Two shafts straddling the road direction; the deck underside is
        // the cap (no cross beam — it would fight the bank roll).
        for (const sgn of [-1, 1]) {
          box(positions, indices, s.x + s.sx * sgn * 1.2, s.z + s.sz * sgn * 1.2,
            shaftTop, shaftBottom, 1.2, 1.2);
        }
      } else {
        box(positions, indices, s.x, s.z, shaftTop, shaftBottom, PILLAR_WIDTH, PILLAR_WIDTH);
        box(positions, indices, s.x, s.z, shaftTop, shaftTop - 0.4, PILLAR_WIDTH + 0.6, PILLAR_WIDTH + 0.6);
      }
      arcs.push(s.s);
      nextPillar += activeSpacing;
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