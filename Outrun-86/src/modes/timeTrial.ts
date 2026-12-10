import * as THREE from 'three';
import type { TrackSpine } from '../world/track';
import type { RapierVehicle } from '../physics/vehicle';
import { GhostPlayer, GhostRecorder, GhostStore, type GhostRun } from '../game/ghost';

// TDD §6 — Time Trial: solo vs the clock on the selected track, with 10 Hz
// quantized ghost record/playback (top-5 per track+car in localStorage) and
// three sector splits per run. The best stored ghost drives alongside as a
// translucent interpolated mesh, so the player always races somebody.
//
// Thin orchestrator: the clock, the recorder feed rate and the split gates
// live here; the ghost mesh, quantization and persistence live in ghost.ts.

const SAMPLE_HZ = 10;          // ghost sample rate (TDD §6)
const FINISH_MARGIN = 6;       // m before the last sample that count as "line"

export class TimeTrial {
  readonly recorder: GhostRecorder;
  readonly player: GhostPlayer;
  /** Race clock (seconds since GO). */
  clock = 0;
  finished = false;
  finishTime: number | null = null;
  /** Split time at each sector boundary this run (null = not crossed yet). */
  readonly splits: (number | null)[] = [null, null, null];
  /** Time delta vs the stored best at each sector (+ = losing). */
  readonly deltas: (number | null)[] = [null, null, null];
  madeBoard = false;

  private readonly best: GhostRun | null;
  private sampleAcc = 0;
  private readonly sectorArc: number[];

  constructor(scene: THREE.Scene, spine: TrackSpine, _vehicle: RapierVehicle, trackId: string) {
    void _vehicle;
    this.recorder = new GhostRecorder(trackId, 'hero');
    this.player = new GhostPlayer(scene);
    this.best = GhostStore.loadBest(trackId, 'hero');
    this.player.load(this.best);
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

    // 10 Hz quantized ghost feed
    this.sampleAcc += dt;
    if (this.sampleAcc >= 1 / SAMPLE_HZ) {
      this.sampleAcc -= 1 / SAMPLE_HZ;
      this.recorder.sample(this.clock, pos.x, pos.y, pos.z, yaw, speed);
    }

    // sector splits (arc-exact) + delta vs best (time-fraction approximation)
    for (let i = 0; i < 3; i++) {
      if (this.splits[i] === null && arc >= this.sectorArc[i]) {
        this.splits[i] = this.clock;
        const bestAt = this.best ? (this.sectorArc[i] / this.sectorArc[2]) * this.best.time : 0;
        this.deltas[i] = this.best ? this.clock - bestAt : null;
      }
    }

    // ghost playback runs alongside
    this.player.update(this.clock);

    // finish line
    if (arc >= this.sectorArc[2]) {
      this.finished = true;
      this.finishTime = this.clock;
      const run = this.recorder.finish();
      if (run) this.madeBoard = GhostStore.submit(run);
      this.player.load(null);
    }
  }

  dispose(): void {
    this.player.dispose();
  }
}