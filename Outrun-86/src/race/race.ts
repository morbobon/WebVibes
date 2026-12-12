import type { TrackSpine } from '../world/track';

// TDD §6 — race foundation shared by Quick Race / Time Trial / Drag: a race
// clock, per-racer lap + total-distance tracking, live position ordering and a
// results table. Deliberately decoupled from rendering and physics: modes feed
// each racer's arc-length progress every frame and read back position/results.
//
// Progress model: each racer carries `distance` = total arc metres travelled
// (monotonic, never wraps) and `lap`. On an open (point-to-point) track the
// race is a sprint — finish at the last sample. On a closed (loop) track the
// arc wraps and laps accrue until `laps` are done.

export type RacePhase = 'countdown' | 'racing' | 'finished';

/**
 * Closed-loop heuristic: a spine built from a closed spline returns to its
 * start, so first/last sample proximity flags it. Shared by the director
 * (wrap detection) and the Championship (lap config per round).
 *
 * Fix (2026-12-12): the old 12%-of-length threshold misclassified
 * point-to-point courses whose ends merely pass near each other — highland
 * (8.0%), desert (7.3%) and bay (9.9%) were flagged "closed", so the
 * director's lap rule (`lap >= laps`) fired instantly under SPRINT_CONFIG's
 * laps: 0 and every race ended at the grid. A genuinely closed spline closes
 * to within a sample spacing or two; require that, with a small absolute
 * floor. ROAD & CIRCUIT batch (2026-12-12): the six stage tracks are now
 * closed lap circuits — their duplicated seam sample (n ≡ 0) makes the gap
 * ≈ 0, so this flags them automatically; the drag strip stays the only
 * point-to-point sprint.
 */
export function spineIsClosed(spine: TrackSpine): boolean {
  const a = spine.samples[0], b = spine.samples[spine.samples.length - 1];
  const gap = Math.hypot(a.x - b.x, a.z - b.z);
  return gap < Math.max(4, spine.length * 0.005);
}

export interface RacerState {
  id: number;
  name: string;
  isPlayer: boolean;
  /** Total arc metres travelled this race (monotonic). */
  distance: number;
  /** Completed laps (0 on a sprint / open track). */
  lap: number;
  finished: boolean;
  /** Race-clock seconds when they crossed the line; -1 until then. */
  finishTime: number;
  /** Live ordering (1 = leading). */
  position: number;
  /** Best completed-lap time in race-clock seconds; -1 until a lap lands. */
  bestLap: number;
  /** Last arc-length sample position, for wrap detection. */
  private_lastArc: number;
}

export interface RaceResultRow {
  position: number;
  name: string;
  isPlayer: boolean;
  /** Total time; null if DNF (did not finish within the horizon). */
  time: number | null;
  /** Gap to the winner in seconds (0 for P1). */
  gap: number;
  finished: boolean;
}

export interface RaceConfig {
  /** 0 = sprint (open track, finish at the end); N>0 = loop track, N laps. */
  laps: number;
  /** Countdown length in seconds before GO. */
  countdown: number;
  /** Arc-metres from the track end that count as "crossed the line". */
  finishMargin: number;
}

export const SPRINT_CONFIG: RaceConfig = { laps: 0, countdown: 3.0, finishMargin: 6 };
export const LAP_CONFIG = (laps: number): RaceConfig => ({ laps, countdown: 3.0, finishMargin: 6 });

export class RaceDirector {
  phase: RacePhase = 'countdown';
  /** Seconds since GO (0 during countdown). */
  clock = 0;
  /** Seconds remaining in the countdown (for the 3-2-1-GO HUD). */
  countdownLeft = 0;
  readonly racers: RacerState[] = [];
  /** Populated once phase === 'finished'. */
  results: RaceResultRow[] | null = null;

  private laps: number;
  private finishMargin: number;
  private trackLength: number;
  private closed: boolean;
  private nextId = 0;
  private playerFinishedAt = -1;
  /** Stop the clock this long after the player finishes (lets AI cross). */
  private settleTimer = 0;
  /** Per-racer clock stamp of the last lap crossing (fastest-lap bonus). */
  private lapClocks: number[] = [];

  constructor(spine: TrackSpine, config: RaceConfig = SPRINT_CONFIG) {
    this.countdownLeft = config.countdown;
    this.laps = config.laps;
    this.finishMargin = config.finishMargin;
    this.trackLength = spine.length;
    this.closed = spineIsClosed(spine);
  }

  get isLoop(): boolean { return this.closed; }
  get player(): RacerState | undefined { return this.racers.find(r => r.isPlayer); }

  addRacer(name: string, isPlayer: boolean, startArc = 0): RacerState {
    const r: RacerState = {
      id: this.nextId++, name, isPlayer,
      distance: 0, lap: 0, finished: false, finishTime: -1, position: 0,
      bestLap: -1, private_lastArc: startArc,
    };
    this.racers.push(r);
    this.lapClocks.push(0);
    r.position = this.racers.length; // grid order until the first live reorder
    return r;
  }

  /**
   * Feed a racer's current arc-length position (m along the spine). Handles
   * wrap detection on loop tracks and finish detection on both. Call once per
   * racer per fixed step, in any order.
   */
  feed(r: RacerState, arc: number): void {
    if (this.phase !== 'racing' || r.finished) return;
    const prev = r.private_lastArc;
    let delta = arc - prev;
    // Wrap: on a loop the arc jumps from ~trackLength back to ~0.
    if (this.closed && delta < -this.trackLength * 0.5) {
      r.lap++;
      delta += this.trackLength;
      // Fastest-lap bonus source (TDD §6.2 Championship): time this lap.
      const lapTime = this.clock - this.lapClocks[r.id];
      if (lapTime > 0 && (r.bestLap < 0 || lapTime < r.bestLap)) r.bestLap = lapTime;
      this.lapClocks[r.id] = this.clock;
    } else if (!this.closed && delta < -this.trackLength * 0.5) {
      delta = 0; // open-track respawn jitter; ignore
    }
    r.distance += Math.max(0, delta);
    r.private_lastArc = arc;

    // Finish check.
    const done = this.closed
      ? r.lap >= this.laps
      : arc >= this.trackLength - this.finishMargin;
    if (done) {
      r.finished = true;
      r.finishTime = this.clock;
      if (r.isPlayer && this.playerFinishedAt < 0) this.playerFinishedAt = this.clock;
    }
  }

  update(dt: number): void {
    if (this.phase === 'countdown') {
      this.countdownLeft -= dt;
      if (this.countdownLeft <= 0) { this.phase = 'racing'; this.clock = 0; }
      return;
    }
    if (this.phase === 'racing') {
      this.clock += dt;
      this.reorder();
      // Once the player finishes, give AI a short settle window then close.
      if (this.playerFinishedAt >= 0) {
        this.settleTimer += dt;
        const allDone = this.racers.every(r => r.finished);
        if (allDone || this.settleTimer > 2.5) this.closeResults();
      } else if (this.racers.every(r => r.finished)) {
        this.closeResults();
      }
    }
  }

  /** Sort by (finished first by time, then total distance desc). */
  private reorder(): void {
    const sorted = [...this.racers].sort((a, b) => {
      if (a.finished && b.finished) return a.finishTime - b.finishTime;
      if (a.finished) return -1;
      if (b.finished) return 1;
      return b.distance - a.distance;
    });
    sorted.forEach((r, i) => { r.position = i + 1; });
  }

  private closeResults(): void {
    this.phase = 'finished';
    this.reorder();
    const winner = this.racers.reduce((p, c) =>
      (c.finished && (!p.finished || c.finishTime < p.finishTime)) ? c : p,
      this.racers[0]);
    const winTime = winner.finished ? winner.finishTime : this.clock;
    this.results = [...this.racers]
      .sort((a, b) => a.position - b.position)
      .map(r => ({
        position: r.position,
        name: r.name,
        isPlayer: r.isPlayer,
        time: r.finished ? r.finishTime : null,
        gap: r.finished ? Math.max(0, r.finishTime - winTime) : 0,
        finished: r.finished,
      }));
  }

  /** Player's live position (1-based), or 0 before GO. */
  get playerPosition(): number { return this.player?.position ?? 0; }
  /** Leader's total distance, for the progress bar / lap HUD. */
  get leaderDistance(): number {
    return this.racers.reduce((m, r) => Math.max(m, r.distance), 0);
  }
}