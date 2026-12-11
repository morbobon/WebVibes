// Track definitions: seed → reproducible bakes (TDD §4.1). Week 3 ships The
// Mountains (point-to-point valley→pass serpentine); the Bay / City Lights /
// Highland / Nordic defs land with their look passes (Weeks 4-8).

import type { MoodId } from '../render/sky';

export type SurfaceId = 'asphalt' | 'wet' | 'gravel' | 'dirt' | 'snow' | 'ice';

export interface TrackDef {
  id: string;
  name: string;
  seed: number;
  /** Sky/light mood the track renders in (TDD §3.4 preset table). */
  mood: MoodId;
  /** Open spline control points (x, z) — point-to-point, start → finish. */
  points: [number, number][];
  sampleSpacing: number;   // m between spine samples (arc-length table)
  chunkLength: number;     // m per chunk (road ribbon + terrain strip + props)
  /**
   * First spine sample the car may occupy. Point-to-point tracks have no
   * geometry behind sample 0, and the rear axle sits ~1.4 m behind the chassis
   * centre — spawning at sample 0 leaves the rear wheels ray-casting into the
   * void. Respawns clamp to this index for the same reason.
   */
  spawnIndex: number;
  roadWidth: number;
  terrainHalfWidth: number; // m either side of the spline the terrain strip covers
  corridorHalf: number;    // m — terrain is flattened to road height inside this
  bankK: number;           // superelevation gain: bank = atan(curvature · bankK)
  maxBank: number;         // rad clamp on banking
  pinesPerChunk: number;
  rocksPerChunk: number;
  /**
   * fBm amplitude scale for the terrain strip (TDD §4.1): 1 = full mountain
   * ranges, 0 = flat city ground at road level. Default 1 when omitted.
   */
  terrainAmp?: number;
  /** t-ranges overriding the default asphalt→gravel shoulder split. */
  surfaces: { t0: number; t1: number; surface: SurfaceId }[];
}

export const MOUNTAINS: TrackDef = {
  id: 'mountains',
  name: 'THE MOUNTAINS',
  seed: 8601,
  mood: 'night',
  // Valley start → three switchbacks → ridge pass. Hairpin radii stay ≥ ~45 m
  // so the terrain strip (±100 m) never folds into itself.
  points: [
    [0, 0], [180, -15], [360, 0], [495, 90], [548, 225],
    [480, 345], [345, 398], [210, 435], [128, 540], [188, 668],
    [338, 728], [495, 720], [608, 638], [645, 510],
  ],
  sampleSpacing: 2,
  chunkLength: 256,
  spawnIndex: 10, // 20 m in — whole chassis + rear axle on the ribbon
  roadWidth: 12,
  terrainHalfWidth: 100,
  corridorHalf: 14,
  bankK: 30,
  maxBank: (12 * Math.PI) / 180,
  pinesPerChunk: 55,
  rocksPerChunk: 25,
  surfaces: [],
};

// Week 6 — City Lights: a night downtown sprint. Wide wet streets, gentle
// grid-like sweeps (no mountain hairpins), skyscraper/neon dressing lands via
// the city prop builder. A clean horseshoe — every pass stays ≥ 230 m from any
// other, so the ±90 m terrain strips never fold into each other. Point-to-
// point for now; a loop variant brings laps.
export const CITY_LIGHTS: TrackDef = {
  id: 'city',
  name: 'CITY LIGHTS',
  seed: 8602,
  mood: 'night',
  points: [
    [0, 0], [320, 10], [560, 130], [650, 340],
    [570, 560], [330, 660], [90, 610], [10, 430],
  ],
  sampleSpacing: 2,
  chunkLength: 256,
  spawnIndex: 10,
  roadWidth: 14,
  terrainHalfWidth: 90,
  corridorHalf: 16,
  bankK: 16,                 // city streets barely bank
  maxBank: (6 * Math.PI) / 180,
  pinesPerChunk: 0,          // no alpine scatter — the city builder takes over
  rocksPerChunk: 0,
  terrainAmp: 0,             // flat downtown ground at road level
  surfaces: [{ t0: 0, t1: 1, surface: 'wet' }], // rain-slicked downtown
};

// Week 8 — The Bay: coast-hugging sunset sweep. Ocean lives on the +lateral
// side (bayProps lays the water slice + palms); the seaward half of the road
// is wet with sea spray. Dunes keep the terrain amp low.
export const THE_BAY: TrackDef = {
  id: 'bay',
  name: 'THE BAY',
  seed: 8603,
  mood: 'sunset',
  points: [
    [0, 0], [260, -40], [520, -20], [740, 120], [820, 360],
    [760, 600], [560, 740], [300, 760], [80, 660], [-40, 460],
    [-60, 240],
  ],
  sampleSpacing: 2,
  chunkLength: 256,
  spawnIndex: 10,
  roadWidth: 13,
  terrainHalfWidth: 70,
  corridorHalf: 16,
  bankK: 22,
  maxBank: (8 * Math.PI) / 180,
  pinesPerChunk: 0,
  rocksPerChunk: 0,
  terrainAmp: 0.3,              // coastal dunes, not ranges
  surfaces: [{ t0: 0.5, t1: 1, surface: 'wet' }], // sea spray over the coast half
};

// Week 8 — Highland Rally: rolling farmland drift stage, gravel→dirt split.
export const HIGHLAND: TrackDef = {
  id: 'highland',
  name: 'HIGHLAND RALLY',
  seed: 8604,
  mood: 'overcast',
  points: [
    [0, 0], [260, 20], [480, 140], [560, 340], [460, 520],
    [220, 560], [60, 440], [20, 240], [120, 80],
  ],
  sampleSpacing: 2,
  chunkLength: 256,
  spawnIndex: 10,
  roadWidth: 12,
  terrainHalfWidth: 100,
  corridorHalf: 14,
  bankK: 24,
  maxBank: (10 * Math.PI) / 180,
  pinesPerChunk: 0,
  rocksPerChunk: 0,
  terrainAmp: 0.7,              // rolling hills, hedgerow country
  surfaces: [
    { t0: 0, t1: 0.5, surface: 'gravel' },
    { t0: 0.5, t1: 1, surface: 'dirt' },
  ],
};

// Week 8 — Nordic Winter Pass: snow road, frozen-lake ice section, aurora sky.
export const NORDIC: TrackDef = {
  id: 'nordic',
  name: 'NORDIC WINTER PASS',
  seed: 8605,
  mood: 'twilight',
  points: [
    [0, 0], [200, 60], [400, 40], [560, 160], [580, 360],
    [440, 480], [240, 460], [120, 340], [140, 180],
  ],
  sampleSpacing: 2,
  chunkLength: 256,
  spawnIndex: 10,
  roadWidth: 12,
  terrainHalfWidth: 90,
  corridorHalf: 14,
  bankK: 20,
  maxBank: (9 * Math.PI) / 180,
  pinesPerChunk: 0,
  rocksPerChunk: 0,
  terrainAmp: 0.9,              // the pass climbs
  surfaces: [
    { t0: 0, t1: 0.55, surface: 'snow' },
    { t0: 0.55, t1: 0.72, surface: 'ice' },   // frozen lake crossing
    { t0: 0.72, t1: 1, surface: 'snow' },
  ],
};

// Week 13 — Desert Highway: fast noon sweepers over red-rock mesas with dirt
// shoulders under a clear dome. Wide radii keep the ±110 m terrain strips
// clear of each other; point-to-point start → finish.
export const DESERT: TrackDef = {
  id: 'desert',
  name: 'DESERT HIGHWAY',
  seed: 8607,
  mood: 'day',
  points: [
    [0, 0], [280, 30], [560, 140], [760, 340], [740, 580],
    [540, 720], [280, 700], [90, 540], [40, 300], [120, 120],
  ],
  sampleSpacing: 2,
  chunkLength: 256,
  spawnIndex: 10,
  roadWidth: 13,
  terrainHalfWidth: 110,
  corridorHalf: 16,
  bankK: 18,
  maxBank: (8 * Math.PI) / 180,
  pinesPerChunk: 0,
  rocksPerChunk: 0,
  terrainAmp: 0.45,              // mesas and dunes, not ranges
  surfaces: [
    { t0: 0, t1: 0.82, surface: 'asphalt' },
    { t0: 0.82, t1: 1, surface: 'dirt' },  // sandy shoulder
  ],
};

// Week 8 — Drag Race: a flat 450 m straight (≈400 m running from the grid).
// Not offered in the title track selector — drag is a mode with its own strip.
export const DRAG_STRIP: TrackDef = {
  id: 'drag',
  name: 'DRAG STRIP',
  seed: 8606,
  mood: 'night',
  points: [[0, 0], [450, 0]],
  sampleSpacing: 2,
  chunkLength: 256,
  spawnIndex: 20,
  roadWidth: 12,
  terrainHalfWidth: 40,
  corridorHalf: 14,
  bankK: 0,
  maxBank: 0,
  pinesPerChunk: 0,
  rocksPerChunk: 0,
  terrainAmp: 0,
  surfaces: [],
};

export const TRACKS: Record<string, TrackDef> = {
  mountains: MOUNTAINS,
  city: CITY_LIGHTS,
  bay: THE_BAY,
  highland: HIGHLAND,
  nordic: NORDIC,
  desert: DESERT,
  drag: DRAG_STRIP,
};