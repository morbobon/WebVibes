// GREEN & GROUND realism batch — per-track zone tables + seam-safe zone lookup.
//
// A Zone is a t-range [t0, t1) along the spine arc parameter (0..1) carrying a
// narrative kind. The per-kind ZoneParams (ground tint, per-species vegetation
// density per 100 m², tree scale range, grass/foliage tints) are consumed by:
//   • terrain.ts    — colorFor blends groundTint over the h/slope palette
//   • vegetation.ts — scatter densities + instance tints per chunk
//
// ── LOOP-SEAM CONVENTION (all six stage tracks are closed circuits) ──────────
// t lives on the UNIT CIRCLE. A zone with t0 > t1 STRADDLES the seam: it covers
// t0 → 1.0 → 0.0 → t1 (nordic snowfield { t0: 0.86, t1: 0.14 } is one continuous
// snowfield through the loop start/end). Every boundary lookup uses circular
// distance, so blend windows cross the 1→0 wrap smoothly — no hard snap at
// t = 0/1. Numeric check (nordic, blend half-width W = 0.04):
//   t = 0.99 → nearest boundary 0.86 is 0.13 away (> W); boundary 0.14 is
//              0.15 away via the wrap (|0.99 − 0.14| = 0.85 → −0.15 circular).
//              → pure snowfield params.
//   t = 0.01 → boundary 0.86 is 0.15 away via the wrap; boundary 0.14 is 0.13.
//              → pure snowfield params. IDENTICAL on both sides of the seam.
//   t = 0.12 (snowfield, 0.02 BEFORE the 0.14 boundary): weight toward forest =
//              smooth((−0.02 + 0.04) / 0.08) = smooth(0.25) = 0.156.
//   t = 0.16 (forest, 0.02 AFTER): weight toward snowfield = 1 − smooth(0.75)
//              = 1 − 0.844 = 0.156. At t = 0.14 itself both sides meet at the
//              same 50/50 mix → the crossfade is continuous across the boundary.
//
// ── Integrator API ────────────────────────────────────────────────────────────
//   zonesForTrack(id)         → Zone[] (empty for unknown ids / the drag strip)
//   zoneAt(id, t)             → dominant Zone containing t (no blending)
//   zoneMixAt(id, t)          → ZoneParams crossfaded across ±0.04 boundary
//                               windows; loop-seam safe. Returns a FRESH object
//                               per call (build-time only — never per frame).
//   paramsFor(kind)           → fresh ZoneParams for a single kind
//   type ZoneResolver         → (t) => ZoneParams; vegetation.ts defaults to
//                               zoneMixAt bound to def.id.

export type ZoneKind =
  | 'forest' | 'field' | 'rock' | 'urban' | 'coast'
  | 'snowfield' | 'drywash' | 'meadow' | 'bog';

export interface Zone {
  /** Range start (unit-circle t). t0 > t1 declares a seam-straddling range. */
  t0: number;
  /** Range end (exclusive). */
  t1: number;
  kind: ZoneKind;
}

/** Per-species scatter density, instances per 100 m² of plantable ground. */
export interface VegMix {
  grass: number;
  bush: number;
  conifer: number;
  broadleaf: number;
  rock: number;
}

export interface ZoneParams {
  /** Ground albedo tint (linear 0..1) blended over the terrain h/slope palette. */
  groundTint: [number, number, number];
  /** Species densities per 100 m² (see VegMix). */
  vegMix: VegMix;
  /** Tree instance scale range [min, max] applied to conifer/broadleaf. */
  treeScale: [number, number];
  /** Grass instance tint (linear 0..1) — the zone's grass hue. */
  grassTint: [number, number, number];
  /** Foliage tint (bush/conifer/broadleaf canopy) — vegetation.ts normalises
   *  it around white before use so trunks stay readable. */
  foliageTint: [number, number, number];
}

export type ZoneResolver = (t: number) => ZoneParams;

/** Boundary crossfade half-width in t units (±0.04 → 0.08 total window). */
const W = 0.04;

// ── per-kind parameter tables ────────────────────────────────────────────────
// Densities are calibrated so a dense-zone 256 m chunk lands ~3,000–4,000
// instances (grass/conifer individually inside the 600–1,400 band) and a sparse
// zone ~400–700 (vegetation-only 150–400). See the batch report for the
// per-track × chunks table.
const PARAMS: Record<ZoneKind, ZoneParams> = {
  forest: {
    groundTint: [0.30, 0.38, 0.26],
    vegMix: { grass: 3.2, bush: 1.6, conifer: 3.0, broadleaf: 0.7, rock: 0.2 },
    treeScale: [0.8, 1.7],
    grassTint: [0.34, 0.46, 0.26],
    foliageTint: [0.22, 0.36, 0.22],
  },
  meadow: {
    groundTint: [0.42, 0.50, 0.30],
    vegMix: { grass: 3.2, bush: 0.7, conifer: 0.16, broadleaf: 0.18, rock: 0.06 },
    treeScale: [0.6, 1.2],
    grassTint: [0.44, 0.54, 0.28],
    foliageTint: [0.30, 0.44, 0.24],
  },
  field: {
    groundTint: [0.46, 0.50, 0.30],
    vegMix: { grass: 3.4, bush: 0.7, conifer: 0.08, broadleaf: 0.12, rock: 0.05 },
    treeScale: [0.6, 1.1],
    grassTint: [0.56, 0.54, 0.30],
    foliageTint: [0.36, 0.46, 0.24],
  },
  bog: {
    groundTint: [0.30, 0.35, 0.26],
    vegMix: { grass: 3.0, bush: 1.2, conifer: 0.5, broadleaf: 0.08, rock: 0.05 },
    treeScale: [0.5, 0.9],
    grassTint: [0.38, 0.44, 0.26],
    foliageTint: [0.26, 0.34, 0.22],
  },
  coast: {
    groundTint: [0.62, 0.58, 0.46],
    vegMix: { grass: 2.8, bush: 0.5, conifer: 0, broadleaf: 0.24, rock: 0.2 },
    treeScale: [0.5, 0.9],
    grassTint: [0.62, 0.58, 0.38],
    foliageTint: [0.34, 0.48, 0.30],
  },
  urban: {
    groundTint: [0.38, 0.39, 0.41],
    vegMix: { grass: 1.3, bush: 0.7, conifer: 0.18, broadleaf: 0.55, rock: 0.05 },
    treeScale: [0.7, 1.2],
    grassTint: [0.40, 0.48, 0.30],
    foliageTint: [0.28, 0.40, 0.26],
  },
  snowfield: {
    groundTint: [0.80, 0.84, 0.90],
    vegMix: { grass: 0.25, bush: 0.18, conifer: 0.55, broadleaf: 0, rock: 0.35 },
    treeScale: [0.6, 1.2],
    grassTint: [0.62, 0.68, 0.66],
    foliageTint: [0.42, 0.52, 0.48],
  },
  drywash: {
    groundTint: [0.64, 0.54, 0.40],
    vegMix: { grass: 0.55, bush: 0.65, conifer: 0, broadleaf: 0, rock: 0.26 },
    treeScale: [0.4, 0.8],
    grassTint: [0.62, 0.54, 0.34],
    foliageTint: [0.48, 0.44, 0.26],
  },
  rock: {
    groundTint: [0.44, 0.42, 0.40],
    vegMix: { grass: 0.2, bush: 0.14, conifer: 0.08, broadleaf: 0, rock: 1.0 },
    treeScale: [0.5, 0.9],
    grassTint: [0.44, 0.46, 0.36],
    foliageTint: [0.34, 0.40, 0.30],
  },
};

// ── per-track zone tables (3–5 zones each, contiguous on the unit circle) ────
const TABLES: Record<string, Zone[]> = {
  // Valley meadow → pine forest → ridge rock, back to meadow at the loop seam.
  mountains: [
    { t0: 0.00, t1: 0.32, kind: 'meadow' },
    { t0: 0.32, t1: 0.66, kind: 'forest' },
    { t0: 0.66, t1: 1.00, kind: 'rock' },
  ],
  // Downtown → park strip → downtown again.
  city: [
    { t0: 0.00, t1: 0.40, kind: 'urban' },
    { t0: 0.40, t1: 0.58, kind: 'meadow' }, // the park strip
    { t0: 0.58, t1: 1.00, kind: 'urban' },
  ],
  // Sea front → dune field behind the point → sea front again.
  bay: [
    { t0: 0.00, t1: 0.42, kind: 'coast' },
    { t0: 0.42, t1: 0.62, kind: 'field' },
    { t0: 0.62, t1: 1.00, kind: 'coast' },
  ],
  // Pasture → woodland → boggy hollow → pasture (gravel→dirt road split ~0.5).
  highland: [
    { t0: 0.00, t1: 0.30, kind: 'meadow' },
    { t0: 0.30, t1: 0.55, kind: 'forest' },
    { t0: 0.55, t1: 0.78, kind: 'bog' },
    { t0: 0.78, t1: 1.00, kind: 'meadow' },
  ],
  // Snowfield start → pine forest → rock ridge → snowfield, and the seam snow
  // (0.86 → 0.14) STRADDLES the loop wrap: start and end are one snowfield.
  nordic: [
    { t0: 0.86, t1: 0.14, kind: 'snowfield' }, // seam-straddling
    { t0: 0.14, t1: 0.46, kind: 'forest' },
    { t0: 0.46, t1: 0.68, kind: 'rock' },
    { t0: 0.68, t1: 0.86, kind: 'snowfield' },
  ],
  // Dry wash → red-rock mesas → dry wash again.
  desert: [
    { t0: 0.00, t1: 0.35, kind: 'drywash' },
    { t0: 0.35, t1: 0.65, kind: 'rock' },
    { t0: 0.65, t1: 1.00, kind: 'drywash' },
  ],
  // drag: bare strip — no zones, no vegetation (the builder skips it).
};

const EMPTY: Zone[] = [];

/** Zone table for a track id; empty array for unknown ids / the drag strip. */
export function zonesForTrack(id: string): Zone[] {
  return TABLES[id] ?? EMPTY;
}

/** Fresh ZoneParams for one kind (callers may mutate the result). */
export function paramsFor(kind: ZoneKind): ZoneParams {
  const p = PARAMS[kind];
  return {
    groundTint: [...p.groundTint] as [number, number, number],
    vegMix: { ...p.vegMix },
    treeScale: [...p.treeScale] as [number, number],
    grassTint: [...p.grassTint] as [number, number, number],
    foliageTint: [...p.foliageTint] as [number, number, number],
  };
}

/** Circular signed distance t − b wrapped to [−0.5, 0.5). */
function circDelta(t: number, b: number): number {
  let d = t - b;
  if (d > 0.5) d -= 1;
  else if (d < -0.5) d += 1;
  return d;
}

/** smoothstep on u ∈ [0,1] (no THREE dependency — zones.ts stays pure data). */
function smooth01(u: number): number {
  const c = u < 0 ? 0 : u > 1 ? 1 : u;
  return c * c * (3 - 2 * c);
}

function contains(z: Zone, t: number): boolean {
  return z.t0 <= z.t1
    ? t >= z.t0 && t < z.t1          // plain range
    : t >= z.t0 || t < z.t1;          // seam-straddling range
}

/** Index of the zone containing t (0 when the table is empty / no hit). */
function zoneIndexOf(zones: Zone[], t: number): number {
  for (let i = 0; i < zones.length; i++) if (contains(zones[i], t)) return i;
  return 0;
}

/** Dominant zone at t (no blending). Fallback: the first zone of the table. */
export function zoneAt(id: string, t: number): Zone {
  const zones = zonesForTrack(id);
  if (zones.length === 0) return { t0: 0, t1: 1, kind: 'meadow' };
  const tt = t - Math.floor(t); // normalise into [0, 1)
  return zones[zoneIndexOf(zones, tt)];
}

function lerpInto(out: ZoneParams, src: ZoneParams, w: number): void {
  if (w <= 0) return;
  const g = out.groundTint, s = src.groundTint;
  g[0] += (s[0] - g[0]) * w; g[1] += (s[1] - g[1]) * w; g[2] += (s[2] - g[2]) * w;
  const gt = out.grassTint, st = src.grassTint;
  gt[0] += (st[0] - gt[0]) * w; gt[1] += (st[1] - gt[1]) * w; gt[2] += (st[2] - gt[2]) * w;
  const f = out.foliageTint, sf = src.foliageTint;
  f[0] += (sf[0] - f[0]) * w; f[1] += (sf[1] - f[1]) * w; f[2] += (sf[2] - f[2]) * w;
  const ts = out.treeScale, stt = src.treeScale;
  ts[0] += (stt[0] - ts[0]) * w; ts[1] += (stt[1] - ts[1]) * w;
  const m = out.vegMix, sm = src.vegMix;
  m.grass += (sm.grass - m.grass) * w;
  m.bush += (sm.bush - m.bush) * w;
  m.conifer += (sm.conifer - m.conifer) * w;
  m.broadleaf += (sm.broadleaf - m.broadleaf) * w;
  m.rock += (sm.rock - m.rock) * w;
}

/**
 * Blended zone parameters at t: the dominant zone's params crossfaded toward
 * the neighbouring zones inside ±W of either boundary (circular distance, so
 * the windows wrap across the 1→0 seam — see the header for the numeric walk).
 * Build-time only: returns a fresh object per call.
 */
export function zoneMixAt(id: string, t: number): ZoneParams {
  const zones = zonesForTrack(id);
  const n = zones.length;
  if (n === 0) return paramsFor('meadow'); // neutral default for unknown ids
  const tt = t - Math.floor(t);
  const i = zoneIndexOf(zones, tt);
  const z = zones[i];
  const r = paramsFor(z.kind);
  if (n === 1) return r;
  // Left boundary (t0): neighbour is the previous zone (wraps around the table).
  const dL = circDelta(tt, z.t0);
  if (Math.abs(dL) < W) {
    lerpInto(r, paramsFor(zones[(i - 1 + n) % n].kind), 1 - smooth01((dL + W) / (2 * W)));
  }
  // Right boundary (t1): neighbour is the next zone.
  const dR = circDelta(tt, z.t1);
  if (Math.abs(dR) < W) {
    lerpInto(r, paramsFor(zones[(i + 1) % n].kind), smooth01((dR + W) / (2 * W)));
  }
  return r;
}
