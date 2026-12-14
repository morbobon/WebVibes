// TDD §6.2/§7 (Week 9) — meta-save: one persisted bag for the easter-egg
// toggle (§3.8), the quality-tier preference (§3.9) and an in-progress
// championship season. House contract mirrors game/ghost.ts's store: every
// localStorage touch try/catch-wrapped (private mode / quota safety) and the
// key prefix carries the schema version so a shape change can never read
// garbage back.
import type { HeroCarId } from '../cars/heroModel';
import type { HandlingId } from '../physics/vehicle';

const SAVE_KEY = 'outrun86:save:v1';

export type TierPref = 'auto' | 'low' | 'medium' | 'high';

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
   *  'theme86' = the O//86 theme, 'mss' = the Magical Sound Shower cover.
   *  Cycled by the M hotkey or the pause-menu MUSIC SOURCE row. */
  song: 'theme86' | 'mss';
  /** CAR row batch: the mounted hero car (operator default: the Porsche
   *  GT3RS; the Audi R8 is the alternative). Paint swatches repaint the
   *  Audi only — the Porsche keeps its factory livery. */
  car: HeroCarId;
  /** Handling profile (operator 2026-12-15): Arcade = fun/unrealistic/
   *  ultra-fast (planted grip, TC, yaw assist); Simulation = challenging/
   *  realistic/fast (slip-angle tire curve, load transfer, no assists). */
  handling: HandlingId;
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
};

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
        ? parsed.tier : 'auto',
      championship: champ && typeof champ.round === 'number' && champ.points
        ? champ : null,
      settings: {
        master: num(s?.master, DEFAULT_SETTINGS.master),
        music: num(s?.music, DEFAULT_SETTINGS.music),
        sfx: num(s?.sfx, DEFAULT_SETTINGS.sfx),
        reducedMotion: s?.reducedMotion === true,
        colorblind: s?.colorblind === true,
        song: s?.song === 'mss' ? 'mss' : 'theme86',
        car: s?.car === 'audi' ? 'audi' : 'porsche',
        handling: s?.handling === 'simulation' ? 'simulation' : 'arcade',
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