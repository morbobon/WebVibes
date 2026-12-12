import * as THREE from 'three';
import type { TrackSpine } from '../world/track';
import type { RapierVehicle } from '../physics/vehicle';
import { GhostPlayer, GhostRecorder, GhostStore, type GhostRun } from '../game/ghost';

// TDD §6 — Time Trial: solo vs the clock on the selected track, with 10 Hz
// quantized ghost record/playback (top-5 per track+car in localStorage) and
// three sector splits per run. The best stored ghost drives alongside as a
// translucent interpolated mesh, so the player always races somebody.
//
// ROAD & CIRCUIT batch: the six stage tracks are closed lap circuits — TT
// runs them as 2 laps (open strips keep the single-run sprint). Sector gates
// keep their arc fractions [L/3, 2L/3, L−margin]; on a circuit the third
// gate is the start/finish line zone and the sector times reset each lap, so
// the HUD always shows the CURRENT lap's splits. The stored best is the
// whole-run time (2 laps on circuits; pre-circuit single-lap ghosts read as
// a ~2× pace reference until a new run replaces them).
//
// Thin orchestrator: the clock, the recorder feed rate and the split gates
// live here; the ghost mesh, quantization and persistence live in ghost.ts.

const SAMPLE_HZ = 10;          // ghost sample rate (TDD §6)
const FINISH_MARGIN = 6;       // m before the last sample that count as "line"
const CLOSED_LAPS = 2;         // laps per run on a closed circuit

export class TimeTrial {
  readonly recorder: GhostRecorder;
  readonly player: GhostPlayer;
  /** Race clock (seconds since GO). */
  clock = 0;
  finished = false;
  finishTime: number | null = null;
  /** Split time at each sector boundary of the CURRENT lap (null = not
   *  crossed yet). Resets on every lap crossing of a closed circuit; on an
   *  open sprint it is the run clock (one lap's worth). */
  readonly splits: (number | null)[] = [null, null, null];
  /** Time delta vs the stored best at each sector (+ = losing). */
  readonly deltas: (number | null)[] = [null, null, null];
  madeBoard = false;

  private readonly best: GhostRun | null;
  private sampleAcc = 0;
  private readonly sectorArc: number[];
  private readonly trackLength: number;
  private readonly closed: boolean;
  private readonly laps: number;
  private lap = 0;
  /** Seconds since the last lap crossing (drives the per-lap splits). */
  private lapClock = 0;
  private lastArc = 0;

  constructor(scene: THREE.Scene, spine: TrackSpine, _vehicle: RapierVehicle, trackId: string) {
    void _vehicle;
    this.recorder = new GhostRecorder(trackId, 'hero');
    this.player = new GhostPlayer(scene);
    this.best = GhostStore.loadBest(trackId, 'hero');
    this.player.load(this.best);
    this.trackLength = spine.length;
    this.closed = spine.def.closed;
    this.laps = this.closed ? CLOSED_LAPS : 1;
    this.sectorArc = [spine.length / 3, (2 * spine.length) / 3, spine.length - FINISH_MARGIN];
  }

  get bestTime(): number | null { return this.best?.time ?? null; }

  start(): void {
    this.clock = 0;
    this.finished = false;
    this.finishTime = null;
    this.splits[0] = this.splits[1] = this.splits[2] = null;
    this.deltas[0] = this.deltas[1] = this.deltas[2] = null;
    this.madeBoard = false;
    this.sampleAcc = 0;
    this.lap = 0;
    this.lapClock = 0;
    this.lastArc = 0;
  }

  private closeRun(): void {
    this.finished = true;
    this.finishTime = this.clock;
    const run = this.recorder.finish();
    if (run) this.madeBoard = GhostStore.submit(run);
    this.player.load(null);
  }

  /**
   * Advance the run. `arc` is the player's arc position (m); pos/yaw/speed
   * feed the ghost recorder at 10 Hz.
   */
  update(
    dt: number, arc: number,
    pos: THREE.Vector3, yaw: number, speed: number,
  ): void {
    if (this.finished) {
      this.player.update(this.clock); // let the ghost coast to its own end
      return;
    }
    this.clock += dt;

    // Lap crossing (closed circuits): the arc jumps from ~L back to ~0.
    // Only counts when leaving from the far half, so a mid-lap respawn (R)
    // from the near half can't fake a lap. Sector times reset per lap.
    if (this.closed && this.lastArc > this.trackLength / 2
        && arc < this.lastArc - this.trackLength / 2) {
      this.lap++;
      this.lapClock = 0;
      this.splits[0] = this.splits[1] = this.splits[2] = null;
      this.deltas[0] = this.deltas[1] = this.deltas[2] = null;
      this.lastArc = arc;
      if (this.lap >= this.laps) this.closeRun();
      return;
    }
    this.lastArc = arc;
    this.lapClock += dt;

    // 10 Hz quantized ghost feed
    this.sampleAcc += dt;
    if (this.sampleAcc >= 1 / SAMPLE_HZ) {
      this.sampleAcc -= 1 / SAMPLE_HZ;
      this.recorder.sample(this.clock, pos.x, pos.y, pos.z, yaw, speed);
    }

    // sector splits (arc-exact, per lap on circuits) + delta vs best
    // (time-fraction approximation of the best's per-lap pace)
    for (let i = 0; i < 3; i++) {
      if (this.splits[i] === null && arc >= this.sectorArc[i]) {
        this.splits[i] = this.lapClock;
        const bestAt = this.best
          ? (this.sectorArc[i] / this.sectorArc[2]) * (this.best.time / this.laps) : 0;
        this.deltas[i] = this.best ? this.lapClock - bestAt : null;
      }
    }

    // ghost playback runs alongside
    this.player.update(this.clock);

    // finish line (open sprint: arc-exact at the last sample's margin;
    // closed circuits finish on the lap crossing above)
    if (!this.closed && arc >= this.sectorArc[2]) {
      this.closeRun();
    }
  }

  dispose(): void {
    this.player.dispose();
  }
}