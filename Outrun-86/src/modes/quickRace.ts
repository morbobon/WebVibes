import type { TrackSpine } from '../world/track';
import type { RapierVehicle } from '../physics/vehicle';
import { RaceDirector, type RaceConfig, type RaceResultRow, type RacerState } from '../race/race';

// TDD §6 — Quick Race: the player against AI rivals (solo) or remote players
// (MP) over a point-to-point sprint (or laps on a loop). Thin orchestrator: it
// owns the race clock, the rival fleet contract and the live ordering;
// rendering, audio and the results banner stay in main's loop.
//
// The fleet is pluggable: RivalFleet (kinematic AI) or RemoteFleet (network
// interpolation) both satisfy RaceFleet, so the director, countdown and
// results flow are shared verbatim between solo and multiplayer.

/** What QuickRace needs from a field of rivals, AI or human. */
export interface RaceFleet {
  readonly rivals: { name: string; s: number }[];
  reset(playerArc: number): void;
  update(dt: number, playerArc: number, playerSpeed: number, racing: boolean): void;
  dispose(): void;
  /** Phase-4 (AI fleets only): logged pace mistakes + band stats. */
  evidence?(): { name: string; skill: number; band: number; bandPeak: number;
                 errors: { t: number; kind: string; mag: number }[] }[];
}

export class QuickRace {
  readonly director: RaceDirector;
  private readonly fleet: RaceFleet;
  private readonly rivalStates: RacerState[] = [];
  private playerState: RacerState;

  constructor(
    spine: TrackSpine, vehicle: RapierVehicle,
    fleet: RaceFleet, config: RaceConfig,
  ) {
    void vehicle;
    this.director = new RaceDirector(spine, config);
    this.fleet = fleet;
    this.playerState = this.director.addRacer('YOU', true, 0);
    for (const r of this.fleet.rivals) {
      this.rivalStates.push(this.director.addRacer(r.name, false, 0));
    }
  }

  /** Line up the grid and start the countdown. */
  start(playerArc: number): void {
    this.fleet.reset(playerArc);
    // Seed each rival's last-arc so the first feed doesn't spike distance.
    this.fleet.rivals.forEach((r, i) => { this.rivalStates[i].private_lastArc = r.s; });
    this.playerState.private_lastArc = playerArc;
    this.playerState.distance = 0;
  }

  /** Adopt late-joining rivals (MP roster growth mid-race). */
  syncRivals(): void {
    while (this.rivalStates.length < this.fleet.rivals.length) {
      const r = this.fleet.rivals[this.rivalStates.length];
      const st = this.director.addRacer(r.name, false, r.s);
      st.distance = r.s; // arc-seeded so mid-race joiners order correctly
      this.rivalStates.push(st);
    }
  }

  get phase() { return this.director.phase; }
  get countdownLeft() { return this.director.countdownLeft; }
  get clock() { return this.director.clock; }
  get position() { return this.director.playerPosition; }
  get results(): RaceResultRow[] | null { return this.director.results; }
  get finished() { return this.director.phase === 'finished'; }
  /** True once the player has crossed the line (race still settling). */
  get playerFinished() { return this.director.player?.finished ?? false; }

  /** Phase-4 evidence passthrough (AI fleets only; RemoteFleet → null). */
  get rivalEvidence() { return this.fleet.evidence?.() ?? null; }

  /**
   * Advance the race. `playerArc` is the player's arc-length position (m);
   * `playerSpeed` feeds the AI rubber band (ignored by remote fleets).
   * Fleets update even during the countdown (remote cars must render from the
   * network buffer while everyone is held); feeding happens once racing.
   */
  update(dt: number, playerArc: number, playerSpeed: number): void {
    this.director.update(dt);
    this.syncRivals();
    const racing = this.director.phase === 'racing';
    this.fleet.update(dt, playerArc, playerSpeed, racing);
    if (!racing) return;
    this.director.feed(this.playerState, playerArc);
    this.fleet.rivals.forEach((r, i) => this.director.feed(this.rivalStates[i], r.s));
  }

  dispose(): void {
    this.fleet.dispose();
  }
}