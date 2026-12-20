// Track definitions: seed → reproducible bakes (TDD §4.1). Week 3 ships The
// Mountains (valley→pass serpentine); the Bay / City Lights / Highland /
// Nordic defs land with their look passes (Weeks 4-8).
//
// ROAD & CIRCUIT BATCH — closed-circuit pass: all six stage tracks are now
// CLOSED lap circuits (`closed: true`) with much wider roads (16–18 m, was
// 12–14 m) carrying OPPOSING traffic: two lanes per direction split by a
// centre double line. Civvy traffic is atmosphere only (no player
// collision). Every width-derived constant — corridorHalf, texture markings,
// AI lane offsets — derives from `roadWidth` / `lanes`; nothing width-
// related stays hardcoded. The drag strip remains a point-to-point sprint
// (`closed: false`, 2 lanes).

import type { MoodId } from '../render/sky';
import { SPINE_POINTS, SPAWN_INDEX } from './metroLayout';

export type SurfaceId = 'asphalt' | 'wet' | 'gravel' | 'dirt' | 'snow' | 'ice';

export interface TrackDef {
  id: string;
  name: string;
  seed: number;
  /** Sky/light mood the track renders in (TDD §3.4 preset table). */
  mood: MoodId;
  /**
   * Spline control points (x, z). `closed: false` → point-to-point sprint
   * (start → finish). `closed: true` → lap circuit: the curve wraps (the
   * last point flows back into the first) and samples 0..3 carry the single
   * start/finish strip; one lap = one trip around the loop.
   */
  points: [number, number][];
  sampleSpacing: number;   // m between spine samples (arc-length table)
  chunkLength: number;     // m per chunk (road ribbon + terrain strip + props)
  /**
   * Closed lap circuit (true) vs point-to-point sprint (false). A closed
   * spine carries a DUPLICATED seam sample (sample n ≡ sample 0: identical
   * position and tangent — closed Catmull-Rom is C1), so every existing
   * `min(samples.length - 1, i0 + per)` chunk window keeps working across
   * the seam untouched; unique sample count = samples.length − 1.
   */
  closed: boolean;
  /**
   * Lanes across the ribbon. Stage circuits are 4 (two per direction,
   * opposing flow split by the centre double line); the drag strip is 2.
   * AI lane offsets (traffic/rivals/police) and the road texture derive
   * their markings from this + roadWidth.
   */
  lanes: number;
  /**
   * First spine sample the car may occupy. Point-to-point tracks have no
   * geometry behind sample 0, and the rear axle sits ~1.4 m behind the
   * chassis centre — spawning at sample 0 leaves the rear wheels ray-casting
   * into the void (on closed circuits it would straddle the start/finish
   * strip). Respawns clamp to this index for the same reason.
   */
  spawnIndex: number;
  /**
   * Arc (m) at which an open sprint track's RACE ends (finish line, result
   * clock). Omitted → the last sample is the line. The drag strip carries the
   * ribbon past this as runoff (operator 2026-12-14: "end of the strip is the
   * end of the world - make it larger in all directions") — the line stays
   * pinned mid-spine while road, terrain and dressing run on into the fog.
   */
  runLength?: number;
  /**
   * Inner lateral bound of the vegetation lattice (m either side of the
   * spline). Default corridorHalf + 4.2. The drag strip lifts it past its
   * roadside-dressing footprint (buildings centre ~30 m, outer edge ~45 m) so
   * trees never grow through walls (operator 2026-12-14 vegetation pass).
   */
  vegInnerLat?: number;
  roadWidth: number;
  terrainHalfWidth: number; // m either side of the spline the terrain strip covers
  corridorHalf: number;    // m — terrain flattened to road height inside (= roadWidth/2 + 2.5)
  bankK: number;           // superelevation gain: bank = atan(curvature · bankK)
  maxBank: number;         // rad clamp on banking
  pinesPerChunk: number;
  rocksPerChunk: number;
  /**
   * fBm amplitude scale for the terrain strip (TDD §4.1): 1 = full mountain
   * ranges, 0 = flat city ground at road level. Default 1 when omitted.
   */
  terrainAmp?: number;
  /** Operator 2026-12-14 ("terrain and track need to VARY also in height over
   *  the courses - limited in the city, but still"): course elevation amplitude
   *  in metres. Integer-cycle harmonics of the loop parameter ride the spine,
   *  the ribbon, the colliders and the corridor terrain plane together. */
  elevAmp?: number;
  /**
   * S20 (D7): the generator's elevation profile. Omitted (every built-in) =
   * the integer-cycle harmonics above. 'flat' zeroes the field; 'rolling' =
   * the harmonics (elevAmp); 'climb' = one hump (rise then ease, sin^1.5 of
   * the loop parameter — zero slope at both ends, so closed spines seam C1).
   */
  elevProfile?: 'flat' | 'rolling' | 'climb';
  /**
   * Goal batch 7 (operator 2026-12-20): per-control-point Y offsets (m) —
   * the node editor's ctrl+left-click vertical drag writes them, and
   * TrackSpine rides a Catmull-Rom spline through them on top of the
   * harmonics/climb field (same "one field" invariant: ribbon, corridor
   * plane and every heightAt consumer follow). Same length as `points`;
   * absent/all-zero = the plain harmonic field (byte-identical spine).
   */
  elevs?: number[];
  /**
   * Kit-road map (Metro rebuild, docs/metro-rebuild-build-plan.md §1.7): the
   * ribbon, props, signs and vegetation builders all stand down — the drive
   * surface IS the modular-road kit network placed by the layout generator
   * (kitRoads.ts attaches it once per load). Omitted → every built-in track
   * keeps its full dressing.
   */
  kitRoads?: boolean;
  /** t-ranges overriding the default asphalt→gravel shoulder split. */
  surfaces: { t0: number; t1: number; surface: SurfaceId }[];
}

// Valley start → three switchbacks → ridge pass, closed into a lap circuit.
// Hairpin radii stay ≥ ~45 m so the terrain strip (±100 m) never folds into
// itself. The return leg loops the SOUTH end of the first traverse: the
// middle band is topologically sealed from the pass side (traverse → leg A
// → leg B → second traverse meet at the (495,90)/(548,225)/(480,345)
// vertices), so a simple closure must swing wide — +82% length / 15 chunks
// is the search-verified floor (1908-candidate optimizer run, relaxed joint
// tier), not a tuning miss. Return metrics: A=0.7° B=19 cP0=38 rSeam=122
// rAll=54, ribbon clearance 39 m.
export const MOUNTAINS: TrackDef = {
  id: 'mountains',
  name: 'THE MOUNTAINS',
  seed: 8601,
  mood: 'night',
  points: [
    [0, 0], [180, -15], [360, 0], [495, 90], [548, 225],
    [480, 345], [345, 398], [210, 435], [128, 540], [188, 668],
    [338, 728], [495, 720], [608, 638], [645, 510],
    // return leg (search-verified): around the traverse's south end, home
    // to the start line arriving east-north-east
    [600, 60], [180, -120], [-120, -240], [-180, -120],
  ],
  sampleSpacing: 2,
  chunkLength: 256,
  spawnIndex: 10, // 20 m in — whole chassis + rear axle on the ribbon
  closed: true,   // lap circuit: the pass loops home to the valley start
  lanes: 4,
  roadWidth: 16,
  terrainHalfWidth: 100,
  corridorHalf: 10.5, // roadWidth/2 + 2.5
  bankK: 30,
  maxBank: (12 * Math.PI) / 180,
  pinesPerChunk: 55,
  rocksPerChunk: 25,
  elevAmp: 9, // alpine climbs: crests and dips across the lap
  surfaces: [],
};

// Week 6 — City Lights: a night downtown CIRCUIT. Wide wet streets, gentle
// grid-like sweeps (no mountain hairpins), skyscraper/neon dressing lands via
// the city prop builder. The start/finish line sits on the main straight;
// loop ribbons stay ≥ 30 m clear of each other (rails at roadWidth/2 + 0.25)
// — overlapping ±90 m terrain strips blend because the fBm is world-space.
export const CITY_LIGHTS: TrackDef = {
  id: 'city',
  name: 'CITY LIGHTS',
  seed: 8602,
  mood: 'night',
  points: [
    [0, 0], [320, 10], [560, 130], [650, 340],
    [570, 560], [330, 660], [90, 610], [10, 430],
    // return leg: the west bulge brings the loop home arriving eastward —
    // the straight close kinked 93° at the start line (naive-closure A/B
    // sweep). Return metrics: A=0.0° B=3 cP0=28 rSeam=645 rAll=48, sep 134.
    [-60, 300], [-120, 60],
  ],
  sampleSpacing: 2,
  chunkLength: 256,
  spawnIndex: 10,
  closed: true,   // lap circuit: downtown loops home to the start line
  lanes: 4,
  roadWidth: 18,
  terrainHalfWidth: 90,
  corridorHalf: 11.5, // roadWidth/2 + 2.5
  bankK: 16,                 // city streets barely bank
  maxBank: (6 * Math.PI) / 180,
  pinesPerChunk: 0,          // no alpine scatter — the city builder takes over
  rocksPerChunk: 0,
  terrainAmp: 0,             // flat downtown ground at road level
  elevAmp: 1.2,              // "limited in the city, but still": gentle crests
  surfaces: [{ t0: 0, t1: 1, surface: 'wet' }], // rain-slicked downtown
};

// Week 8 — The Bay: coast-hugging sunset CIRCUIT. Ocean lives on the
// +lateral side (bayProps lays the water slice + palms); the seaward half of
// the road is wet with sea spray. Dunes keep the terrain amp low. The loop
// closes inland and back to the start line.
export const THE_BAY: TrackDef = {
  id: 'bay',
  name: 'THE BAY',
  seed: 8603,
  mood: 'sunset',
  points: [
    [0, 0], [260, -40], [520, -20], [740, 120], [820, 360],
    [760, 600], [560, 740], [300, 760], [80, 660], [-40, 460],
    [-60, 240],
    // return leg: inland swing around the west side back to the start —
    // the straight close kinked 67° at P0. Return metrics: A=1.0° B=16
    // cP0=27 rSeam=127 rAll=52, sep 190.
    [-240, 180], [-300, 60], [-180, -60],
  ],
  sampleSpacing: 2,
  chunkLength: 256,
  spawnIndex: 10,
  closed: true,   // lap circuit: the coast sweep loops home to the start
  lanes: 4,
  roadWidth: 17,
  terrainHalfWidth: 70,
  corridorHalf: 11, // roadWidth/2 + 2.5
  bankK: 22,
  maxBank: (8 * Math.PI) / 180,
  pinesPerChunk: 0,
  rocksPerChunk: 0,
  terrainAmp: 0.3,              // coastal dunes, not ranges
  elevAmp: 3,                    // coastal rollers along the shore road
  surfaces: [{ t0: 0.5, t1: 1, surface: 'wet' }], // sea spray over the coast half
};

// Week 8 — Highland Rally: rolling farmland drift stage, gravel→dirt split.
// Closed into a lap circuit — the surface split follows arc fraction, so
// every lap runs the gravel half then the dirt half.
export const HIGHLAND: TrackDef = {
  id: 'highland',
  name: 'HIGHLAND RALLY',
  seed: 8604,
  mood: 'overcast',
  points: [
    [0, 0], [260, 20], [480, 140], [560, 340], [460, 520],
    [220, 560], [60, 440], [20, 240],
    // the old tail (120, 80) is replaced by the return leg: due west of the
    // stage, diving south, arriving due east at the line. Return metrics:
    // A=0.1° B=2 cP0=4 rSeam=946 rAll=51, sep 204.
    [-240, 120], [-240, 0],
  ],
  sampleSpacing: 2,
  chunkLength: 256,
  spawnIndex: 10,
  closed: true,   // lap circuit: the farmland stage loops home to the start
  lanes: 4,
  roadWidth: 16,
  terrainHalfWidth: 100,
  corridorHalf: 10.5, // roadWidth/2 + 2.5
  bankK: 24,
  maxBank: (10 * Math.PI) / 180,
  pinesPerChunk: 0,
  rocksPerChunk: 0,
  terrainAmp: 0.7,              // rolling hills, hedgerow country
  elevAmp: 5.5,                  // farm-country crests over the lap
  surfaces: [
    { t0: 0, t1: 0.5, surface: 'gravel' },
    { t0: 0.5, t1: 1, surface: 'dirt' },
  ],
};

// Week 8 — Nordic Winter Pass: snow road, frozen-lake ice section, aurora
// sky. Closed into a lap circuit — the ice crossing recurs every lap at the
// same arc fractions.
export const NORDIC: TrackDef = {
  id: 'nordic',
  name: 'NORDIC WINTER PASS',
  seed: 8605,
  mood: 'twilight',
  points: [
    [0, 0], [200, 60], [400, 40], [560, 160], [580, 360],
    [440, 480], [240, 460],
    // the old tail ((120,340), (140,180)) is replaced by the return leg:
    // west of the pass, diving south-east, arriving east at the line.
    // Return metrics: A=0.0° B=9 cP0=17 rSeam=175 rAll=51, sep 120.
    [-60, 240], [-180, 120], [-120, 0],
  ],
  sampleSpacing: 2,
  chunkLength: 256,
  spawnIndex: 10,
  closed: true,   // lap circuit: the pass loops home to the start line
  lanes: 4,
  roadWidth: 16,
  terrainHalfWidth: 90,
  corridorHalf: 10.5, // roadWidth/2 + 2.5
  bankK: 20,
  maxBank: (9 * Math.PI) / 180,
  pinesPerChunk: 0,
  rocksPerChunk: 0,
  terrainAmp: 0.9,              // the pass climbs
  elevAmp: 4.5,                  // pass climbs and valley dips
  surfaces: [
    { t0: 0, t1: 0.55, surface: 'snow' },
    { t0: 0.55, t1: 0.72, surface: 'ice' },   // frozen lake crossing
    { t0: 0.72, t1: 1, surface: 'snow' },
  ],
};

// Week 13 — Desert Highway: fast noon sweepers over red-rock mesas with dirt
// shoulders under a clear dome. Wide radii keep the ±110 m terrain strips
// clear; closed into a lap circuit (the dirt-shoulder section recurs each
// lap at the same arc fractions).
export const DESERT: TrackDef = {
  id: 'desert',
  name: 'DESERT HIGHWAY',
  seed: 8607,
  mood: 'day',
  points: [
    [0, 0], [280, 30], [560, 140], [760, 340], [740, 580],
    [540, 720], [280, 700], [90, 540],
    // the old tail ((40,300), (120,120)) is replaced by the return leg —
    // the tightest closure of the six (+9.6%): west, then east to the line.
    // Return metrics: A=0.2° B=6 cP0=33 rSeam=319 rAll=54, sep 134.
    [-60, 240], [-120, 60],
  ],
  sampleSpacing: 2,
  chunkLength: 256,
  spawnIndex: 10,
  closed: true,   // lap circuit: the highway loops home to the start line
  lanes: 4,
  roadWidth: 17,
  terrainHalfWidth: 110,
  corridorHalf: 11, // roadWidth/2 + 2.5
  bankK: 18,
  maxBank: (8 * Math.PI) / 180,
  pinesPerChunk: 0,
  rocksPerChunk: 0,
  terrainAmp: 0.45,              // mesas and dunes, not ranges
  elevAmp: 2.5,                  // long dune rollers along the course
  surfaces: [
    { t0: 0, t1: 0.82, surface: 'asphalt' },
    { t0: 0.82, t1: 1, surface: 'dirt' },  // sandy shoulder
  ],
};

// Week 8 — Drag Race: a flat straight. Not offered in the title track
// selector — drag is a mode with its own strip. Stays point-to-point
// (`closed: false`), 2 lanes, no laps.
// Operator 2026-12-14 (finish-line crop): "end of the strip is the end of the
// world - make it larger in all directions and add some vegetation and fog or
// whatever etc." → the ribbon runs past the pinned finish line as runoff, the
// terrain band widens 40 → 110 m so the vegetation system has room on both
// sides, and the skirt disc/wall ride a distance haze (impostors.
// addSkirtHaze) so the horizon closes in fog colour.
// Operator 2026-12-15 ("extend the Strip by 40% and add many more buildings"):
// the RACE grows 450 → 630 m (+40%); the ribbon endpoint follows to 990 so the
// runoff past the finish line survives while the end STILL stops short of the
// phase-7 skirt/valley-wall band at r=1000 (main.ts wallGeo rises from r=1000,
// so the ribbon must never enter it). The roadside-dressing row also deepens
// (stripProps), so vegInnerLat lifts 48 → 56 to keep trees clear of the outer
// footprint.
export const DRAG_STRIP: TrackDef = {
  id: 'drag',
  name: 'DRAG STRIP',
  seed: 8606,
  mood: 'night',
  points: [[0, 0], [630, 0], [990, 0]],
  sampleSpacing: 2,
  chunkLength: 256,
  spawnIndex: 20,
  closed: false,  // point-to-point sprint strip — no laps
  runLength: 630, // race + finish line at 630; the ribbon runs on as runoff
  vegInnerLat: 56, // clear of the strip-dressing buildings' outer footprint
  lanes: 2,
  roadWidth: 12,
  terrainHalfWidth: 110,
  corridorHalf: 14,
  bankK: 0,
  maxBank: 0,
  pinesPerChunk: 0,
  rocksPerChunk: 0,
  terrainAmp: 0,
  surfaces: [],
};

// Metro rebuild 2026-12-15 (operator: "start over completely — remove it all
// and create a new map with nothing in it. Rules: 1. we will use the modular
// roads exclusively and there should be no gaps 2. map should be completely
// flat — at least where the roads are"; build plan
// docs/metro-rebuild-build-plan.md): the old METROPOL CITY STREETS world
// (building rows, overpasses, wet ribbon) is GONE. The map is the flat ring
// circuit: modular-road kit pieces exclusively (kitRoads.ts places them, no
// gaps — the generator verifies every joint), nothing else in it (the
// kitRoads gate stands down ribbon/props/signs/vegetation), completely flat
// (terrainAmp/elevAmp/bank all zero). The id stays `metropol`: the committed
// S10 test + gen-maps-index hardcode the built-in id list.
//
// points: the layout generator's densely-sampled ring centreline
// (src/world/metroLayout.ts, generated by tools/gen-metro-layout.mjs —
// straights + corner chords at 2 m steps; regenerate, never hand-edit).
export const METROPOL: TrackDef = {
  id: 'metropol',
  name: 'METRO GRID',
  seed: 8608,
  mood: 'night',
  // The generator's densely-sampled ring centreline (straights + corner
  // chords, 2 m steps) — Catmull-Rom through it follows the kit geometry.
  points: SPINE_POINTS.map(([x, z]) => [x, z]),
  sampleSpacing: 2,
  chunkLength: 256,
  spawnIndex: SPAWN_INDEX,
  closed: true,   // the ring loops home to the start line
  lanes: 4,
  roadWidth: 10,  // the kit drive width — AI lanes stay ON the road
  // Wide band: flat ground under everything; the ring (~250 m circumradius)
  // + margin fits well inside the r=1000 valley-wall band.
  terrainHalfWidth: 260,
  corridorHalf: 7.5, // roadWidth/2 + 2.5
  bankK: 0,                 // completely flat — no banking
  maxBank: 0,
  pinesPerChunk: 0,
  rocksPerChunk: 0,
  terrainAmp: 0,            // flat ground at road level
  elevAmp: 0,               // no crests
  vegInnerLat: 90,          // unused: vegetation is gated off (kitRoads)
  kitRoads: true,           // the kit network draws the surface; no dressing
  surfaces: [],             // dry — the wet gimmick is gone with the old map
};

// Operator 2026-12-18 (5th "no textures on the terrain in production" report):
// a deliberately MINIMAL stage — a flat rounded-rectangle loop with near-zero
// relief — so a clean world (no saved slot, no terrain relief masking the
// height bands) proves the biome ground-texture seeding reaches the shader.
// Selectable from the TRACK / map dropdowns; deep-linkable via ?track=minimal.
export const MINIMAL: TrackDef = {
  id: 'minimal',
  name: 'MINIMAL TESTBED',
  seed: 1,
  mood: 'day',
  points: [
    [0, 0], [220, 0], [320, 100], [320, 300], [220, 400], [0, 400], [-100, 300], [-100, 100],
  ],
  sampleSpacing: 2,
  chunkLength: 256,
  spawnIndex: 4,
  closed: true,
  lanes: 2,
  roadWidth: 12,
  terrainHalfWidth: 80,
  corridorHalf: 8.5, // roadWidth/2 + 2.5
  bankK: 10,
  maxBank: (4 * Math.PI) / 180,
  pinesPerChunk: 0,
  rocksPerChunk: 0,
  terrainAmp: 0.12, // near-flat: the ground texture, not relief, is the subject
  elevAmp: 0.4,
  surfaces: [{ t0: 0, t1: 1, surface: 'asphalt' }],
};

export const TRACKS: Record<string, TrackDef> = {
  mountains: MOUNTAINS,
  city: CITY_LIGHTS,
  metropol: METROPOL,
  bay: THE_BAY,
  highland: HIGHLAND,
  nordic: NORDIC,
  desert: DESERT,
  drag: DRAG_STRIP,
  minimal: MINIMAL,
};

// Edit mode (build S10; §3.12 / R1-5): the built-in ids snapshotted at module
// load — registerCustomMap refuses to overwrite these.
const BUILTIN_TRACK_IDS = new Set(Object.keys(TRACKS));

/** Register a custom map's def into the static TRACKS record — this is what
 *  makes `loadTrack(id)` (and every other TRACKS lookup: title list, zone
 *  table fallback, prop dispatch) find it. Idempotent per id: re-registering
 *  replaces the entry. Built-in ids are REFUSED with a console.warn (house
 *  "console clean" rule — a refusal warns, never throws); the `custom:` slug
 *  prefix means the editor's registration path can never collide by design. */
export function registerCustomMap(def: TrackDef): void {
  if (BUILTIN_TRACK_IDS.has(def.id)) {
    console.warn(`registerCustomMap: refusing to overwrite built-in track "${def.id}"`);
    return;
  }
  TRACKS[def.id] = def;
}
