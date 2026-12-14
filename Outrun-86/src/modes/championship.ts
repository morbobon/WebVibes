import * as THREE from 'three';
import type { TrackSpine } from '../world/track';
import type { PhysicsWorld } from '../physics/world';
import type { RaceFleet } from './quickRace';
import { RivalFleet, type RivalPersonality } from '../ai/rivals';
import {
  LAP_CONFIG, SPRINT_CONFIG, spineIsClosed,
  type RaceConfig, type RaceResultRow, type RacerState,
} from '../race/race';

import type { ChampionshipSave } from '../game/save';

// TDD §6.2 — Championship: a five-event season over the five title tracks (the
// drag strip is a mode world, not a season venue), points 10-8-6-4-2 plus +1
// fastest lap, three rival personalities (aggressive / steady / erratic) and a
// per-round difficulty ramp. Season state lives in the meta-save (§7 W9) so a
// season can be picked up across reloads; the race itself is a plain QuickRace
// sprint (open track) or two laps (loop track) over the shared foundation.

export const CHAMP_POINTS = [10, 8, 6, 4, 2];
/** Season venues: title track order, drag strip excluded (same rule as §3.7). */
// Week 13 decision: the classic five-event season stays as it is — the new
// Desert Highway is a standalone stage (quick race / time trial / pursuit),
// not a championship round, so saved seasons keep their round indices.
export const CHAMP_ROUNDS: string[] = ['mountains', 'city', 'bay', 'highland', 'nordic'];
const PERSONALITIES: RivalPersonality[] = ['aggressive', 'steady', 'erratic'];

export interface RoundAward {
  /** 0-based round that was just run. */
  round: number;
  trackId: string;
  /** Points handed out this round, per racer name. */
  points: Record<string, number>;
  fastestLap: string | null;
  /** Season standings after this round, best first. */
  standings: { name: string; points: number }[];
}

export class Championship {
  readonly save: ChampionshipSave;

  constructor(save: ChampionshipSave) {
    this.save = save;
  }

  get round(): number { return this.save.round; }
  get roundCount(): number { return CHAMP_ROUNDS.length; }
  get trackId(): string { return CHAMP_ROUNDS[Math.min(this.save.round, CHAMP_ROUNDS.length - 1)]; }
  /** True once every round has been awarded. */
  get seasonOver(): boolean { return this.save.round >= CHAMP_ROUNDS.length; }

  /** Difficulty ramp (TDD §6.2): round 0 baseline, +6% rival pace per round. */
  private get difficulty(): number { return 0.94 + this.save.round * 0.06; }

  /** Open tracks run as sprints, loops as two laps (fastest lap needs laps). */
  raceConfig(spine: TrackSpine): RaceConfig {
    return spineIsClosed(spine) ? LAP_CONFIG(2) : SPRINT_CONFIG;
  }

  /** The three-personality rival field, scaled to this round. PHYSICS-AI:
   *  the fleet builds dynamic RapierVehicle chassis per rival — it needs the
   *  shared physics world. */
  makeFleet(scene: THREE.Scene, physics: PhysicsWorld, spine: TrackSpine): RaceFleet {
    return new RivalFleet(scene, physics, spine, PERSONALITIES.length, PERSONALITIES, this.difficulty);
  }

  /**
   * Fold a finished round into the season: finishing positions score
   * 10-8-6-4-2, the best completed lap takes +1, totals persist into the save
   * and the round pointer advances. Returns the round award + standings.
   */
  award(rows: RaceResultRow[], racers: RacerState[]): RoundAward {
    const points: Record<string, number> = {};
    for (const r of racers) points[r.name] = 0;
    rows.forEach((row, i) => {
      if (row.finished) points[row.name] = (points[row.name] ?? 0) + (CHAMP_POINTS[i] ?? 0);
    });
    let fastest: RacerState | null = null;
    for (const r of racers) {
      if (r.bestLap > 0 && (!fastest || r.bestLap < fastest.bestLap)) fastest = r;
    }
    if (fastest) points[fastest.name] += 1;
    for (const [name, pts] of Object.entries(points)) {
      this.save.points[name] = (this.save.points[name] ?? 0) + pts;
    }
    const round = this.save.round;
    if (fastest) this.save.fastestLap[round] = fastest.name;
    this.save.round = round + 1;
    if (this.save.round >= CHAMP_ROUNDS.length) this.save.seasons += 1;
    const standings = Object.entries(this.save.points)
      .map(([name, p]) => ({ name, points: p }))
      .sort((a, b) => b.points - a.points);
    return { round, trackId: CHAMP_ROUNDS[round], points, fastestLap: fastest?.name ?? null, standings };
  }
}

/** One-line season summary for the HUD split line after a round. */
export function standingsLine(award: RoundAward): string {
  const pts = award.standings.map((s) => `${s.name} ${s.points}`).join(' · ');
  const fl = award.fastestLap ? ` · FL ${award.fastestLap}` : '';
  return `ROUND ${award.round + 1}/${award.trackId.toUpperCase()} · ${pts}${fl}`;
}