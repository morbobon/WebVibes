// src/world/sceneryStyles.ts — Goal batch 6 (operator 2026-12-20): the
// per-segment scenery STYLE bands.
//
// "I cant chose the scenery style anywhere — It's always just some trees —
// so add a section to scenery and make it like for the terrain — so user can
// add a new style for a certain part (percentage) of the track and/or
// elevation (again, in percentage: (city-assets, city-procedural, suburban
// (lower, smaller houses/villas, forrest, beach/bay, countryside etc...)"
//
// The terrain kit bands GROUND TEXTURE by height; the road kit bands the road
// strip by arc length. This is the third band axis: a scenery STYLE band picks
// WHAT DRESSES a slice of the track —
//
//   1. the vegetation belt mix (species densities, tree scale, grass/foliage/
//      ground tints — the ZoneParams the vegetation spawner already reads per
//      cell), blended over the track's zone params with the same ±0.04-t
//      crossfade zones.ts uses at zone boundaries;
//   2. the roadside dressing FAMILY the chunk's prop builder dispatches to
//      (the city skyline kit, the countryside farm kit, the beach kit, the
//      desert kit, or nothing — 'track' = the track's own default builder).
//
// DISCIPLINE (the roadLayers/terrainLayers kit's rules):
//   • the band RECORD is fixed-key-order plain JSON — normalize/parse route
//     every write path through it, so save→load is byte-stable; the doc
//     serializer omits the list when empty (pre-batch-6 docs round-trip);
//   • the doc keeps METRES (arc length + elevation); the STYLES rows speak
//     percent (main.ts's BandCtx converts, the goal-batch-3 idiom);
//   • NO bands = 'track' family + base zone params = the world is
//     byte-identical to before this module existed (every gate stays green).
//
// Style → family mapping (what each name actually builds today):
//   city        → the procedural night skyline (cityProps: facade-kit
//                 buildings + street lamps + neon + storefronts). The kit is
//                 fully procedural (canvas facade textures), so it covers the
//                 operator's "city-assets / city-procedural" ask as one family.
//   suburban    → the same skyline family (the only building kit) over a
//                 greener, lower-density belt (smaller trees, more grass +
//                 broadleaf). A dedicated low-rise house kit is future work.
//   forest      → no roadside props at all; dense conifer belt (forest zone
//                 params) carries the band.
//   countryside → the highland farm kit (hay bales, fences, barn-ish props).
//   beach-bay   → the bay kit (ocean slice + palms + promenade).
//   desert      → the desert kit (rocks + dry brush).
import { paramsFor, type ZoneParams } from './zones';

/** The style ids the catalog accepts (doc-validated; unknown → first). */
export type SceneryStyleId =
  | 'city' | 'suburban' | 'forest' | 'countryside' | 'beach-bay' | 'desert';

export const SCENERY_STYLE_IDS: SceneryStyleId[] =
  ['city', 'suburban', 'forest', 'countryside', 'beach-bay', 'desert'];

/** UI labels (the rows + the select options). */
export const SCENERY_STYLE_NAMES: Record<SceneryStyleId, string> = {
  city: 'City skyline',
  suburban: 'Suburban',
  forest: 'Forest',
  countryside: 'Countryside',
  'beach-bay': 'Beach / Bay',
  desert: 'Desert',
};

/** The roadside dressing family a style dispatches to. 'track' = the track's
 *  own default builder (no style over the chunk); 'none' = empty group. */
export type SceneryPropFamily =
  'track' | 'city' | 'countryside' | 'beach-bay' | 'desert' | 'none';

/** One band record — plain JSON, fixed key order (the doc's serialize rule).
 *  The elevation slice is OPTIONAL: both keys present = the band is restricted
 *  to that elevation range; absent = any elevation. The elevation axis is the
 *  TERRAIN height at the track centre (metres above datum) — the same axis
 *  family main.ts's bandCtxNow maps the UI's "Band low/high %" onto, NOT the
 *  ribbon's elevation harmonic. */
export interface SceneryStyleBand {
  style: SceneryStyleId;
  /** Metres of arc length — the band's lower edge (0 = spine start). */
  sLow: number;
  /** Metres of arc length — the band's upper edge. */
  sHigh: number;
  /** Terrain metres at the track centre — the slice's lower edge (with elevHi). */
  elevLo?: number;
  /** Terrain metres at the track centre — the slice's upper edge. */
  elevHi?: number;
}

/** Hard cap on the band list (UI Add button + parse slice). Generous — bands
 *  are cheap (a resolver lookup + one prop-builder dispatch per chunk). */
export const SCENERY_STYLE_MAX = 8;

interface SceneryStyleSpec {
  /** The vegetation-belt override (ZoneParams — read-only; the overlay blends
   *  copies, never mutates a spec). */
  params: ZoneParams;
  /** The roadside dressing family the chunk dispatches to. */
  props: SceneryPropFamily;
}

const SPECS: Record<SceneryStyleId, SceneryStyleSpec> = {
  // Urban belt + the skyline kit. paramsFor shares the zone table (read-only
  // use — the overlay lerps copies).
  city: { params: paramsFor('urban'), props: 'city' },
  // Suburban: the skyline family over a greener, sparser, smaller belt — the
  // street-wall micro lots (8-14 m) read as low-rise up close.
  suburban: {
    params: {
      groundTint: [0.40, 0.46, 0.32],
      vegMix: { grass: 2.6, bush: 1.1, conifer: 0.10, broadleaf: 0.75, rock: 0.04 },
      treeScale: [0.5, 0.9],
      grassTint: [0.46, 0.54, 0.30],
      foliageTint: [0.30, 0.44, 0.26],
    },
    props: 'city',
  },
  // Forest: no roadside props — the dense conifer belt carries the band.
  forest: { params: paramsFor('forest'), props: 'none' },
  // Countryside: the field belt + the highland farm kit (bales/fences/barns).
  countryside: { params: paramsFor('field'), props: 'countryside' },
  // Beach/bay: the coastal belt + the bay kit (ocean + palms + promenade).
  'beach-bay': { params: paramsFor('coast'), props: 'beach-bay' },
  // Desert: the dune belt + the desert kit (rocks + dry brush).
  desert: { params: paramsFor('dunes'), props: 'desert' },
};

// ── record discipline (the roadLayers kit's rules) ───────────────────────────

const r2 = (v: number): number => Math.round(v * 100) / 100;
const clamp = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, v));
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The longest spine the generator can emit (length knob max 4000) + slack —
 *  bands clamp into this so a stale doc never parks an edge past infinity
 *  (the roadLayers S_RANGE). */
const S_RANGE: [number, number] = [-50, 4200];
/** The elevation clamp — terrain spans stay well inside ±500 m on every track. */
const E_RANGE: [number, number] = [-500, 500];

/** Clamp + round + catalog-validate one record into the canonical shape.
 *  The KEY ORDER of the returned literal IS the serialised order — every
 *  write path (add/set/parse) routes through here, so save→load is
 *  byte-stable. The elevation pair rides only when BOTH edges are valid (a
 *  half-slice drops the pair — the band goes elevation-agnostic). */
export function normalizeSceneryStyleBand(raw: Partial<SceneryStyleBand>): SceneryStyleBand {
  const style = isStr(raw.style) && (SCENERY_STYLE_IDS as string[]).includes(raw.style)
    ? raw.style as SceneryStyleId : SCENERY_STYLE_IDS[0];
  let sLow = isNum(raw.sLow) ? clamp(raw.sLow, ...S_RANGE) : 0;
  let sHigh = isNum(raw.sHigh) ? clamp(raw.sHigh, ...S_RANGE) : 150;
  if (sLow > sHigh) { const t = sLow; sLow = sHigh; sHigh = t; }
  const band: SceneryStyleBand = { style, sLow: r2(sLow), sHigh: r2(sHigh) };
  if (isNum(raw.elevLo) && isNum(raw.elevHi)) {
    let lo = clamp(raw.elevLo, ...E_RANGE);
    let hi = clamp(raw.elevHi, ...E_RANGE);
    if (lo > hi) { const t = lo; lo = hi; hi = t; }
    band.elevLo = r2(lo);
    band.elevHi = r2(hi);
  }
  return band;
}

/** The Add button's default record: a city band over the quarter-to-half
 *  window of the live spine (main.ts passes spine.length). */
export function defaultSceneryStyleBand(spineLength: number): SceneryStyleBand {
  return normalizeSceneryStyleBand({
    style: 'city', sLow: spineLength * 0.25, sHigh: spineLength * 0.5,
  });
}

/** Defensive parse (mapDoc's discipline): a non-array or an all-invalid list
 *  is ABSENT (undefined) — pre-batch-6 docs round-trip byte-stable because the
 *  serializer omits the empty key. */
export function parseSceneryStyles(raw: unknown): SceneryStyleBand[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const bands = raw.filter(isObj)
    .map((rec) => normalizeSceneryStyleBand(rec as Partial<SceneryStyleBand>));
  return bands.length ? bands.slice(0, SCENERY_STYLE_MAX) : undefined;
}

// ── resolution (the band → params/family maths) ──────────────────────────────

/** Boundary crossfade half-width in t units — zones.ts's W, so style edges
 *  fade over the same track fraction zone boundaries do. */
const W = 0.04;

/** The r2 doc grain's rounding slack: band edges serialize at the doc's
 *  2-decimal metre grain, so an edge can sit up to half a centimetre off the
 *  exact value. Without the slack a full-span band's rounded upper edge
 *  (2323.42) falls 2.5 mm SHORT of the closed spine's seam sample (t = 1,
 *  s = 2323.4224…) — the seam chunk would miss its own band. */
const EPS = 0.01;

const smooth = (x: number, a: number, b: number): number => {
  const d = b - a;
  const t = d === 0 ? 0 : clamp((x - a) / d, 0, 1);
  return t * t * (3 - 2 * t);
};

/** The band's blend weight at spine fraction t + elevation (metres): 0 outside
 *  the band (or outside its elevation slice), fading in/out over ±W at the
 *  track edges, 1 through the body. A zero-width band (or one narrower than
 *  the fade window) reads fully — the row stepped to a single percent. */
export function styleBandWeight(
  band: SceneryStyleBand, t: number, elev: number, spineLength: number,
): number {
  if (spineLength <= 0) return 0;
  const s = t * spineLength;
  if (s < band.sLow - EPS || s > band.sHigh + EPS) return 0;
  if (band.elevLo !== undefined && band.elevHi !== undefined
    && (elev < band.elevLo - EPS || elev > band.elevHi + EPS)) return 0;
  const tLo = band.sLow / spineLength;
  const tHi = band.sHigh / spineLength;
  if (tHi - tLo < 2 * W) return 1;
  return Math.min(smooth(t, tLo - W, tLo + W), 1 - smooth(t, tHi - W, tHi + W));
}

/** The vegetation overlay's signature (vegetation.ts): blend the style's belt
 *  params over the zone-resolved base at (t, elev). */
export type SceneryVegOverlay = (t: number, elev: number, base: ZoneParams) => ZoneParams;

function lerpParams(a: ZoneParams, b: ZoneParams, w: number): ZoneParams {
  const lv = (p: number, q: number): number => p + (q - p) * w;
  const lerp3 = (p: [number, number, number], q: [number, number, number]): [number, number, number] =>
    [lv(p[0], q[0]), lv(p[1], q[1]), lv(p[2], q[2])];
  return {
    groundTint: lerp3(a.groundTint, b.groundTint),
    vegMix: {
      grass: lv(a.vegMix.grass, b.vegMix.grass),
      bush: lv(a.vegMix.bush, b.vegMix.bush),
      conifer: lv(a.vegMix.conifer, b.vegMix.conifer),
      broadleaf: lv(a.vegMix.broadleaf, b.vegMix.broadleaf),
      rock: lv(a.vegMix.rock, b.vegMix.rock),
    },
    treeScale: [lv(a.treeScale[0], b.treeScale[0]), lv(a.treeScale[1], b.treeScale[1])],
    grassTint: lerp3(a.grassTint, b.grassTint),
    foliageTint: lerp3(a.foliageTint, b.foliageTint),
  };
}

/** Build the belt overlay for a band list. Bands compose in order (a later
 *  band blends over an earlier band's result at full overlap); no band
 *  covering the point = the base passes through untouched. */
export function makeSceneryVegOverlay(
  bands: SceneryStyleBand[], spineLength: number,
): SceneryVegOverlay {
  return (t, elev, base) => {
    let out = base;
    for (const band of bands) {
      const w = styleBandWeight(band, t, elev, spineLength);
      if (w <= 0) continue;
      const spec = SPECS[band.style];
      out = w >= 1 ? spec.params : lerpParams(out, spec.params, w);
    }
    return out;
  };
}

/** The dominant style at (t, elev): the highest band weight wins (ties → the
 *  later band); null when no band covers the point. */
export function sceneryStyleAt(
  bands: SceneryStyleBand[], t: number, elev: number, spineLength: number,
): SceneryStyleId | null {
  let best: SceneryStyleBand | null = null;
  let bestW = 0;
  for (const band of bands) {
    const w = styleBandWeight(band, t, elev, spineLength);
    if (w > bestW) { bestW = w; best = band; }
  }
  return best ? best.style : null;
}

/** The style's dressing family. */
export function sceneryPropFamily(style: SceneryStyleId): SceneryPropFamily {
  return SPECS[style].props;
}

/** Prop-family dispatch for a point: the dominant style's family, 'track'
 *  when no band covers it (the chunk builder's default chain). */
export function propFamilyAt(
  bands: SceneryStyleBand[], t: number, elev: number, spineLength: number,
): SceneryPropFamily {
  const style = sceneryStyleAt(bands, t, elev, spineLength);
  return style ? SPECS[style].props : 'track';
}
