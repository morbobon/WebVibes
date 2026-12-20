// TDD §6.2/§7 (Week 9) — meta-save: one persisted bag for the easter-egg
// toggle (§3.8), the quality-tier preference (§3.9) and an in-progress
// championship season. House contract mirrors game/ghost.ts's store: every
// localStorage touch try/catch-wrapped (private mode / quota safety) and the
// key prefix carries the schema version so a shape change can never read
// garbage back.
import type { HeroCarId } from '../cars/heroModel';
import type { HandlingId } from '../physics/vehicle';
import type { CarReflectionVariant } from '../cars/carFill';
import type { SongId } from '../audio/songs'; // S26g1: the widened registry
import type { AmbienceType } from '../audio/ambience'; // S26g3: the bed types

const SAVE_KEY = 'outrun86:save:v1';

export type TierPref = 'auto' | 'low' | 'medium' | 'high' | 'ultra';

export interface ChampionshipSave {
  /** 0-based round index of the season in progress. */
  round: number;
  /** Season points per racer name ('YOU' included). */
  points: Record<string, number>;
  /** Fastest-lap bonus owner (+1 pt) keyed by round index. */
  fastestLap: Record<number, string>;
  /** Seasons completed, for the title-screen brag line. */
  seasons: number;
}

/** S26 (D16): the GLOBAL graphics block — the main-menu panel's knobs, the
 *  title/race baseline every mood switch re-applies. The per-map doc graphics
 *  (MAP panel → GRAPHICS) keep ownership inside an edit session; these are
 *  the live defaults everywhere else. Bounds mirror GFX_BOUNDS in main.ts
 *  (the apply path clamps; the save keeps what the sliders produced). */
export interface GfxSave {
  /** Tone-mapping exposure (0.2..2.5). */
  exposure: number;
  /** Bloom strength (0..1.5). */
  bloomStrength: number;
  /** Screen-space reflections strength (0..1) — the wet-road mirror kit. */
  ssr: number;
  /** Horizon haze master strength (0..1). */
  haze: number;
  /** AO buffer scale vs the drawing buffer (0.25..1). */
  aoScale: number;
  /** Ambient occlusion composite on/off. */
  ao: boolean;
  /** Lens flare on/off. */
  flare: boolean;
  /** Goal batch 10: the shadow-casting key's frustum half-extent in metres
   *  (16..128, default 64) — the coverage range of every item/car/traffic
   *  shadow. Larger = more coverage, fewer texels per metre. */
  shadowRange: number;
  /** Goal batch 10: shadow-map resolution (512..4096, step 512) — the
   *  quality knob. The tier ladder seeds it; the slider overrides. */
  shadowRes: number;
  /** Goal batch 10: PCF penumbra radius in shadow-map texels (0..8) — the
   *  softness knob. */
  shadowSoft: number;
}

/** Goal batch 10: the road-material intensity knobs — bump / glossiness /
 *  diffuse with SEPARATE dry and wet numbers (the wet pair blends in under
 *  rain). Neutral = 1; gloss divides roughness (higher = glossier),
 *  diffuse multiplies the albedo, bump scales the normal map. */
export interface RoadMatSave {
  bumpDry: number; bumpWet: number;
  glossDry: number; glossWet: number;
  diffDry: number; diffWet: number;
}

export interface SettingsSave {
  /** Bus gains 0..1 — master / music / sfx (Week 11 audio mix). */
  master: number;
  music: number;
  sfx: number;
  /** Accessibility: pins the chase-cam FOV instead of speed-pumping it
   *  (Week 11). Camera shake was never implemented; this flag is the gate
   *  a future shake pass would honour (phase-6 audit, SOAK.md). */
  reducedMotion: boolean;
  /** Accessibility: blue/orange strobes instead of red/blue (Week 11). */
  colorblind: boolean;
  /** Chiptune song selection (phase 18): which bed plays under the engine.
   *  S26g1 widened the registry — 'theme86' (the O//86 outrun theme, the
   *  default), 'mss', 'neonPulse', 'coastCruise'. Cycled by the M hotkey or
   *  the pause-menu MUSIC SOURCE row / SOUND panel SONG row. */
  song: SongId;
  /** S26g1: the music bed on/off — a first-class setting. The bed starts on
   *  the FIRST user gesture (title included); the c64 easter egg now only
   *  swaps the TIMBRE variant, it no longer gates the music itself. */
  musicOn: boolean;
  /** S26g3: the shared civvy-engine wash (traffic bed) + the horn trigger.
   *  Both default on — "the road is busy" is the operator's ask. */
  trafficOn: boolean;
  honksOn: boolean;
  /** S26g3: ambience bed type — 'auto' follows the track (city → city bed,
   *  bay → beach, inland → countryside); an explicit pick overrides. */
  ambience: 'auto' | AmbienceType;
  /** Ambience bed level 0..1 (the synth's own knob — the mix bus is fixed). */
  ambienceLevel: number;
  /** CAR row batch: the mounted hero car (operator default: the Porsche
   *  GT3RS; the Audi R8 is the alternative). Paint swatches repaint the
   *  Audi only — the Porsche keeps its factory livery. */
  car: HeroCarId;
  /** Handling profile (operator 2026-12-15): Arcade = fun/unrealistic/
   *  ultra-fast (planted grip, TC, yaw assist); Simulation = challenging/
   *  realistic/fast (slip-angle tire curve, load transfer, no assists). */
  handling: HandlingId;
  /** S26 (D16): the global graphics knobs (main-menu panel). */
  gfx: GfxSave;
  /** S26d: how the car paint answers the environment (carFill.ts) —
   *  matte / sky (mood IBL) / live (probe map) / mirror (live ×2.2). */
  reflections: CarReflectionVariant;
  /** Goal batch 10: the road-material intensity knobs (see RoadMatSave). */
  roadMat: RoadMatSave;
}

export interface SaveData {
  /** C64 / Synth-mode easter egg (§3.8); persisted, physics untouched. */
  c64: boolean;
  /** Quality-tier preference (§3.9); 'auto' detects on boot. */
  tier: TierPref;
  /** In-progress championship season, or null between seasons. */
  championship: ChampionshipSave | null;
  /** Week 11 settings: audio mix + accessibility toggles. */
  settings: SettingsSave;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const num = (v: unknown, d: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? clamp01(v) : d;

export const DEFAULT_SETTINGS: SettingsSave = {
  master: 1, music: 0.7, sfx: 0.9, reducedMotion: false, colorblind: false,
  song: 'theme86', car: 'porsche', handling: 'arcade',
  // S26g1: the bed is on by default — "defaulting to the outrun theme" is
  // the operator's ask, and a fresh save equals "what the game plays".
  musicOn: true,
  // S26g3: traffic + honks default on; ambience follows the track at 0.5.
  trafficOn: true, honksOn: true, ambience: 'auto', ambienceLevel: 0.5,
  // S26d: 'live' = the 2026-12-14 probe behaviour — a fresh save equals
  // "what the game already does".
  reflections: 'live',
  // The GLOBAL mirror of GRAPHICS_DEFAULTS (main.ts) — a fresh save's live
  // state equals "what the game already does", the same contract the doc
  // block ships under.
  gfx: {
    exposure: 1.27, bloomStrength: 0.24, ssr: 0.45, haze: 1, aoScale: 1, ao: true, flare: true,
    // Goal batch 10: the shadow knobs' neutrals — the tier ladder's Medium
    // baseline (2048², ±64 m, sharp PCF 1).
    shadowRange: 64, shadowRes: 2048, shadowSoft: 1,
  },
  // Goal batch 10: the material knobs start neutral (what the game already
  // did before the sliders existed).
  roadMat: {
    bumpDry: 1, bumpWet: 1, glossDry: 1, glossWet: 1, diffDry: 1, diffWet: 1,
  },
};

/** The gfx block's parse bounds (generous — the apply path clamps to the
 *  sliders' own ranges; the save only rejects non-finite garbage). */
const GFX_NUM_BOUNDS: Record<string, [number, number]> = {
  exposure: [0.2, 2.5], bloomStrength: [0, 1.5], ssr: [0, 1],
  haze: [0, 1], aoScale: [0.25, 1],
  // Goal batch 10: the shadow knobs (the UI's own ranges; the save only
  // rejects non-finite garbage).
  shadowRange: [16, 128], shadowRes: [512, 4096], shadowSoft: [0, 8],
};

function parseGfx(raw: unknown): GfxSave {
  const g = (raw ?? {}) as Partial<Record<keyof GfxSave, unknown>>;
  const d = DEFAULT_SETTINGS.gfx;
  const n = (k: keyof GfxSave): number => {
    const v = g[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) return d[k] as number;
    const b = GFX_NUM_BOUNDS[k];
    return b ? Math.min(b[1], Math.max(b[0], v)) : (v as number);
  };
  return {
    exposure: n('exposure'), bloomStrength: n('bloomStrength'),
    ssr: n('ssr'), haze: n('haze'), aoScale: n('aoScale'),
    ao: g.ao !== false, flare: g.flare !== false,
    shadowRange: n('shadowRange'), shadowRes: n('shadowRes'),
    shadowSoft: n('shadowSoft'),
  };
}

/** Goal batch 10: the road-material knobs' parse — every field 0..2,
 *  neutral 1; garbage falls back per field. */
function parseRoadMat(raw: unknown): RoadMatSave {
  const r = (raw ?? {}) as Partial<Record<keyof RoadMatSave, unknown>>;
  const d = DEFAULT_SETTINGS.roadMat;
  const n = (k: keyof RoadMatSave): number => {
    const v = r[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) return d[k];
    return Math.min(2, Math.max(0, v));
  };
  return {
    bumpDry: n('bumpDry'), bumpWet: n('bumpWet'),
    glossDry: n('glossDry'), glossWet: n('glossWet'),
    diffDry: n('diffDry'), diffWet: n('diffWet'),
  };
}

const DEFAULTS: SaveData = {
  c64: false, tier: 'auto', championship: null, settings: { ...DEFAULT_SETTINGS },
};

export function loadSave(): SaveData {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<SaveData>;
    const champ = parsed.championship;
    const s = parsed.settings;
    return {
      c64: typeof parsed.c64 === 'boolean' ? parsed.c64 : DEFAULTS.c64,
      tier: parsed.tier === 'low' || parsed.tier === 'medium' || parsed.tier === 'high'
        || parsed.tier === 'ultra' ? parsed.tier : 'auto',
      championship: champ && typeof champ.round === 'number' && champ.points
        ? champ : null,
      settings: {
        master: num(s?.master, DEFAULT_SETTINGS.master),
        music: num(s?.music, DEFAULT_SETTINGS.music),
        sfx: num(s?.sfx, DEFAULT_SETTINGS.sfx),
        reducedMotion: s?.reducedMotion === true,
        colorblind: s?.colorblind === true,
        song: s?.song === 'mss' || s?.song === 'neonPulse' || s?.song === 'coastCruise'
          ? s.song : 'theme86',
        musicOn: s?.musicOn !== false, // default ON (S26g1)
        trafficOn: s?.trafficOn !== false, // default ON (S26g3)
        honksOn: s?.honksOn !== false, // default ON (S26g3)
        ambience: s?.ambience === 'city' || s?.ambience === 'countryside'
          || s?.ambience === 'beach' || s?.ambience === 'night'
          ? s.ambience : 'auto',
        ambienceLevel: typeof s?.ambienceLevel === 'number'
          && Number.isFinite(s.ambienceLevel) ? clamp01(s.ambienceLevel) : 0.5,
        car: s?.car === 'audi' ? 'audi' : 'porsche',
        handling: s?.handling === 'simulation' ? 'simulation' : 'arcade',
        gfx: parseGfx(s?.gfx),
        roadMat: parseRoadMat(s?.roadMat),
        reflections: s?.reflections === 'matte' || s?.reflections === 'sky'
          || s?.reflections === 'mirror' ? s.reflections : 'live',
      },
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSave(data: SaveData): void {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(data));
  } catch {
    // private mode / quota: the game simply runs unsaved this session
  }
}

/** Shallow-merge a patch over the stored save, persist, return the result. */
export function patchSave(patch: Partial<SaveData>): SaveData {
  const next: SaveData = { ...loadSave(), ...patch };
  saveSave(next);
  return next;
}