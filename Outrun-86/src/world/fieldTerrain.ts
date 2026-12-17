// src/world/fieldTerrain.ts — S17 (D1/D2): the FIELD terrain model.
//
// D1: spline maps keep the ribbon strip (terrain.ts heightAt — lateral
// extrusion along the spine); maps that ask for the field model get a
// WORLD-SPACE height field — a pure function of (x, z, seed, knobs),
// track-independent, sampled by the same 8 m chunk grid. The map doc picks
// the model (doc.terrain.mode); main.ts mirrors the doc into the module
// state below at every world build (the S15 activeDressingEdits pattern).
//
// D2 knobs: global amplitude (amp), noise scale (wavelength m), hill count
// (hills — the second band's density), corridor flatten radius (corridor m)
// + blend extension (offset m). Preset packs fill the whole knob set.
//
// The corridor mask is SHARED with the strip: inside the corridor the field
// follows the same banked road plane (roadPlane — the exact heightAt plane
// expression, owned here so both paths read one formula), blending into the
// field with the strip's flat² apron over [corridor+4, corridor+46+offset].
// Field mode ignores def.terrainAmp: the knob amp IS the field amplitude.
import * as THREE from 'three';
import { fbm } from './terrain'; // fn-level use only — the import cycle is safe
import type { TrackDef } from './trackDef';
import { sculptSample, type SculptMap } from './sculptMap'; // S18 (D2) overlay

// ── knobs ────────────────────────────────────────────────────────────────────
export interface FieldKnobs {
  /** global amplitude multiplier (0 = dead flat field) */
  amp: number;
  /** base noise wavelength (m) — bigger = broader ranges */
  wavelength: number;
  /** hill count 0..12 — the hill band's density (0 = band off) */
  hills: number;
  /** corridor flatten radius (m): the plane is honoured out to |lat| = R */
  corridor: number;
  /** blend extension (m): the apron runs R+4 .. R+46+offset */
  offset: number;
}

export type TerrainMode = 'strip' | 'field';

/** Inclusive knob ranges — the panel sliders and the preset gate. */
export const KNOB_RANGE: Record<keyof FieldKnobs, [number, number]> = {
  amp: [0, 2],
  wavelength: [60, 600],
  hills: [0, 12],
  corridor: [8, 60],
  offset: [0, 60],
};

/** Fixed key order — terrainKnobs() JSON round-trips byte-stably. */
const KNOB_KEYS = ['amp', 'wavelength', 'hills', 'corridor', 'offset'] as const;

/** Defaults: a hills-flavoured field, corridor matched to the common
 *  corridorHalf band (11.5–16), offset kept ≤ 4 so the blend ends before the
 *  64 m test probes (the amp-0 leg reads the pure plane there). */
export const DEFAULT_KNOBS: FieldKnobs = {
  amp: 1, wavelength: 240, hills: 4, corridor: 12, offset: 4,
};

/** Preset packs (plan D2): each fills the WHOLE knob set, all in range. */
export const TERRAIN_PRESETS: Record<string, FieldKnobs> = {
  flat: { amp: 0, wavelength: 220, hills: 0, corridor: 12, offset: 0 },
  city: { amp: 0.15, wavelength: 300, hills: 0, corridor: 14, offset: 4 },
  hills: { amp: 0.55, wavelength: 240, hills: 4, corridor: 12, offset: 4 },
  mountains: { amp: 1.2, wavelength: 320, hills: 8, corridor: 12, offset: 10 },
  alpine: { amp: 1.8, wavelength: 420, hills: 11, corridor: 16, offset: 16 },
};

const r2 = (v: number): number => Math.round(v * 100) / 100;

/** Clamp into range, round to the knob's grain, fixed key order. Every knob
 *  write (patch / preset / doc parse) routes through here, so the doc and the
 *  panel can never hold an out-of-range or unordered knob set. */
export function normalizeKnobs(k: Partial<FieldKnobs>, base: FieldKnobs = DEFAULT_KNOBS): FieldKnobs {
  const out = {} as FieldKnobs;
  for (const key of KNOB_KEYS) {
    const [lo, hi] = KNOB_RANGE[key];
    const raw = k[key] ?? base[key];
    const v = Number.isFinite(raw) ? THREE.MathUtils.clamp(raw, lo, hi) : base[key];
    out[key] = key === 'amp' ? r2(v) : Math.round(v);
  }
  return out;
}

// ── S18 (D2) sculpt overlay state ───────────────────────────────────────────
let activeSculpt: SculptMap | null = null;

/** Set the live sculpt overlay (null = no sculpt). main.ts decodes the doc's
 *  terrain.sculpt dataURL into a grid and mirrors it in at every world build —
 *  the same mirror pattern as the terrain model below. */
export function setSculptOverlay(map: SculptMap | null): void { activeSculpt = map; }

// ── S19 (D3) grading gap state ───────────────────────────────────────────────
/** Plan D3 threshold: gap ≤ this = grading (the terrain grades up to the
 *  road — cut/fill with a slope band); above it the road stands on a viaduct
 *  (deck + parapets + pillars). ONE constant: the sampler and the builder
 *  (viaduct.ts) both read it — the sampler's grading band spans both ranges
 *  (gradedTerrainHeight), the threshold gates only the viaduct geometry. */
export const GRADING_MAX_GAP = 0.5;

let activeGap = 0;

/** Mirror the doc's terrain.groundGap into the sampler state (main.ts, every
 *  world build — the setTerrainModel pattern). */
export function setGradingGap(g: number): void { activeGap = g; }
export function getGradingGap(): number { return activeGap; }

/** The corridor blend with the S19 grading band applied — the SHARED seam
 *  both samplers route through (heightAt strip + fieldTerrainHeight field).
 *  `flat` is the caller's apron mask (0 at the road, 1 in the natural field).
 *  The corridor mask HONOURS the gap (plan D3): any gap > 0 pulls the
 *  near-road terrain toward plane − gap, fading out with the apron so the
 *  natural field survives past the band —
 *  - gap 0 / inert: the plain S17 blend (byte-identical strip output).
 *  - 0 < gap ≤ threshold: the pull reads as a cut/fill embankment, slope
 *    band and all (the road sits in its grade).
 *  - gap > threshold: the same pull puts the ground under the deck at
 *    road − gap, so the viaduct deck + pillars keep real clearance (the
 *    threshold gates only the deck/pillar GEOMETRY, in viaduct.ts).
 *  The pull band is NARROW (full inside 14 m, faded out by 34 m): the
 *  apron-wide pull would trench the whole block and leave no valley for
 *  the viaduct to bridge (D3's reference is a deck over natural relief —
 *  the embankment/grade band hugs the road, the field survives past it). */
export function gradedTerrainHeight(
  plane: number, h: number, flat: number, gap: number, lateral: number,
): number {
  const natural = THREE.MathUtils.lerp(plane, h, flat * flat);
  if (gap <= 0) return natural;
  const pull = 1 - THREE.MathUtils.smoothstep(Math.abs(lateral), 14, 34);
  return THREE.MathUtils.lerp(natural, plane - gap, pull);
}

// ── the field sampler ────────────────────────────────────────────────────────
/** Pure world-space field relief (metres, PRE-corridor, PRE-amp is inside):
 *  broad fBm at the knob wavelength + an optional hill band whose wavelength
 *  tightens with the hill count + the strip's 48 m mid-scale undulation so
 *  the low sun always reads relief. */
export function fieldHeightAt(x: number, z: number, seed: number, knobs: FieldKnobs): number {
  const wl = THREE.MathUtils.clamp(knobs.wavelength, KNOB_RANGE.wavelength[0], KNOB_RANGE.wavelength[1]);
  let h = fbm(x / wl, z / wl, seed, 4) * 40; // broad ranges
  const hills = Math.round(THREE.MathUtils.clamp(knobs.hills, 0, 12));
  if (hills > 0) {
    const hwl = 640 / (hills + 1); // hills 1 → 320 m … 12 → ~49 m spacing
    h += fbm(x / hwl + 17.3, z / hwl - 9.1, seed + 31, 3) * (14 + hills);
  }
  h += fbm(x / 48 + 31.7, z / 48 - 12.3, seed + 21, 2) * 3; // mid-scale undulation
  return h * THREE.MathUtils.clamp(knobs.amp, 0, 2);
}

/** The banked road plane — the EXACT heightAt plane expression (0.02 +
 *  sin(bank)·lateral − 0.05 + elev). Owned here so the strip and field paths
 *  share one formula; terrain.ts heightAt routes through it (byte-identical
 *  strip output — the plan's "corridor mask shared with strip"). */
export function roadPlane(lateral: number, bank: number, elev: number): number {
  return 0.02 + Math.sin(bank) * lateral - 0.05 + elev;
}

/** Field-mode height at a world position: the plane inside the corridor
 *  (flatten radius R = knob corridor), the field beyond, blended with the
 *  strip's flat² apron over [R+4, R+46+offset]. `lateral` is the SIGNED
 *  offset from the spine (same convention as heightAt) — the caller gets it
 *  from the nearest-sample projection (the chunk vertex loop carries it per
 *  row; the editor probe hook projects). */
export function fieldTerrainHeight(
  x: number, z: number, def: TrackDef, lateral: number, bank = 0, elev = 0,
): number {
  const { knobs } = getTerrainModel();
  const h = fieldHeightAt(x, z, def.seed, knobs);
  const plane = roadPlane(lateral, bank, elev);
  const R = THREE.MathUtils.clamp(knobs.corridor, KNOB_RANGE.corridor[0], KNOB_RANGE.corridor[1]);
  const flat = THREE.MathUtils.smoothstep(
    Math.abs(lateral), R + 4, R + 46 + THREE.MathUtils.clamp(knobs.offset, 0, 60),
  );
  const blended = gradedTerrainHeight(plane, h, flat, activeGap, lateral);
  // S18 (D2): the sculpt overlay rides ON TOP of the blended field (world-space
  // delta, nearest-cell sample). Adding it pre-blend would be attenuated by
  // flat² in the apron; the strip path (heightAt) never calls this, so strip
  // mode ignores the map entirely (the S18 no-op leg).
  return activeSculpt ? blended + sculptSample(activeSculpt, x, z) : blended;
}

/** Slope magnitude (0..~1) via central differences — the field twin of
 *  slopeAt (same 6 m epsilon), for the chunk vertex-colour ramp. */
export function fieldSlopeAt(
  x: number, z: number, def: TrackDef, lateral: number, bank = 0, elev = 0,
): number {
  const e = 6;
  const dx = fieldTerrainHeight(x + e, z, def, lateral, bank, elev)
    - fieldTerrainHeight(x - e, z, def, lateral, bank, elev);
  const dz = fieldTerrainHeight(x, z + e, def, lateral, bank, elev)
    - fieldTerrainHeight(x, z - e, def, lateral, bank, elev);
  return Math.hypot(dx, dz) / (2 * e);
}

// ── active model (main.ts mirrors the doc in at every world build) ──────────
let activeMode: TerrainMode = 'strip';
let activeKnobs: FieldKnobs = { ...DEFAULT_KNOBS };

/** Set the live terrain model. `knobs` optional — a mode-only switch keeps
 *  the current knob set (the panel's mode toggle); knob writes pass the full
 *  normalized set. */
export function setTerrainModel(mode: TerrainMode, knobs?: FieldKnobs): void {
  activeMode = mode;
  if (knobs) activeKnobs = normalizeKnobs(knobs);
}

export function getTerrainModel(): { mode: TerrainMode; knobs: FieldKnobs } {
  return { mode: activeMode, knobs: { ...activeKnobs } };
}