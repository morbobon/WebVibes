// TDD §6.2/§7 (Week 9) — meta-save: one persisted bag for the easter-egg
// toggle (§3.8), the quality-tier preference (§3.9) and an in-progress
// championship season. House contract mirrors game/ghost.ts's store: every
// localStorage touch try/catch-wrapped (private mode / quota safety) and the
// key prefix carries the schema version so a shape change can never read
// garbage back.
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

export interface SaveData {
  /** C64 / Synth-mode easter egg (§3.8); persisted, physics untouched. */
  c64: boolean;
  /** Quality-tier preference (§3.9); 'auto' detects on boot. */
  tier: TierPref;
  /** In-progress championship season, or null between seasons. */
  championship: ChampionshipSave | null;
}

const DEFAULTS: SaveData = { c64: false, tier: 'auto', championship: null };

export function loadSave(): SaveData {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<SaveData>;
    const champ = parsed.championship;
    return {
      c64: typeof parsed.c64 === 'boolean' ? parsed.c64 : DEFAULTS.c64,
      tier: parsed.tier === 'low' || parsed.tier === 'medium' || parsed.tier === 'high'
        ? parsed.tier : 'auto',
      championship: champ && typeof champ.round === 'number' && champ.points
        ? champ : null,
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