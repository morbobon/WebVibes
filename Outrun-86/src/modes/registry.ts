// TDD §6 — the mode roster. The title screen cycles this list; main branches on
// the id. Weeks 6–8 unlock entries in order (Quick Race → Time Trial → Drag).
export type ModeId = 'mostWanted' | 'quickRace' | 'multiplayer' | 'timeTrial' | 'drag' | 'championship';

export interface ModeInfo {
  id: ModeId;
  name: string;
  hint: string;
  /** Rival cars for race modes (0 = solo vs clock / police). */
  rivals: number;
}

export const MODES: ModeInfo[] = [
  { id: 'mostWanted', name: 'MOST WANTED', hint: 'Outrun the HeatDirector', rivals: 0 },
  { id: 'quickRace', name: 'QUICK RACE', hint: '3 rivals · sprint to the line', rivals: 3 },
  { id: 'multiplayer', name: 'MULTIPLAYER', hint: 'ws relay · 20 Hz snapshots', rivals: 0 },
  { id: 'timeTrial', name: 'TIME TRIAL', hint: 'Solo vs the clock + ghosts', rivals: 0 },
  { id: 'drag', name: 'DRAG RACE', hint: '400 m · launch window', rivals: 0 },
  { id: 'championship', name: 'CHAMPIONSHIP', hint: '5-event season · 10-8-6-4-2 pts', rivals: 3 },
];

export function modeInfo(id: ModeId): ModeInfo {
  return MODES.find(m => m.id === id) ?? MODES[0];
}