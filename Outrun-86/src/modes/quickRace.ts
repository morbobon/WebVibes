import type { TrackSpine } from '../world/track';
import type { RapierVehicle } from '../physics/vehicle';
import type { TrafficPlayer } from '../ai/traffic';
import { CAR_MASS, RIVAL_BUMP_LAT } from '../ai/rivals';
import { RaceDirector, LAP_CONFIG, spineIsClosed, type RaceConfig, type RaceResultRow, type RacerState } from '../race/race';

// TDD §6 — Quick Race: the player against AI rivals (solo) or remote players
// (MP). ROAD & CIRCUIT batch: the six stage tracks are closed lap circuits —
// 2 laps per race (the constructor upgrades a sprint config on a closed
// spine); point-to-point strips keep the sprint semantics. Thin
// orchestrator: it owns the race clock, the rival fleet contract and the live
// ordering; rendering, audio and the results banner stay in main's loop.
//
// The fleet is pluggable: RivalFleet (kinematic AI) or RemoteFleet (network
// interpolation) both satisfy RaceFleet, so the director, countdown and
// results flow are shared verbatim between solo and multiplayer.
//
// MOTION batch (operator: "all traffic and opponents are moving in a very
// unnatural fashion, and drive through everything including the players
// car"): the AI rivals get a contact pass — update() forwards the player
// contact snapshot (structural twin of traffic's TrafficPlayer) to the fleet,
// and QuickRace lends its chassis to the fleet via setPlayerKick so a rival
// bump kicks the player horizontally (y: 0, never a pop).

/** What QuickRace needs from a field of rivals, AI or human. */
export interface RaceFleet {
  readonly rivals: { name: string; s: number }[];
  reset(playerArc: number): void;
  /** MOTION: the optional 5th param carries the player contact snapshot the
   *  AI rivals' contact pass reads; remote fleets ignore it. */
  update(dt: number, playerArc: number, playerSpeed: number, racing: boolean, player?: TrafficPlayer): void;
  dispose(): void;
  /** Optional (AI fleets): QuickRace registers the horizontal player-kick
   *  callback here — RivalFleet is built without the chassis, so the fleet
   *  asks its owner to apply the contact impulse. */
  setPlayerKick?(kick: (nx: number, nz: number) => void): void;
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
    // ROAD & CIRCUIT: a closed circuit always races laps — upgrade a sprint
    // config to LAP_CONFIG(2). Covers the main.ts MP path, which hardcodes
    // SPRINT_CONFIG (main.ts is outside this batch's edit set); the solo
    // path already passes LAP_CONFIG(2) via spineIsClosed.
    const conf = spineIsClosed(spine) && config.laps === 0 ? LAP_CONFIG(2) : config;
    this.director = new RaceDirector(spine, conf);
    this.fleet = fleet;
    // MOTION: rivals are ghosts without a chassis to kick — RivalFleet is
    // built without the vehicle (main.ts / championship.makeFleet), so
    // QuickRace lends its own to the fleet's contact pass. The impulse
    // mirrors traffic's contactPass verbatim: bleed 5 % of the current
    // momentum, add RIVAL_BUMP_LAT × CAR_MASS along the contact normal,
    // y: 0 — never vertical (the operator's "car jump" complaint: no AI kick
    // may ever pop the chassis). RemoteFleet never registers the callback.
    fleet.setPlayerKick?.((nx, nz) => {
      const lv = vehicle.chassis.linvel();
      vehicle.chassis.applyImpulse({
        x: lv.x * -0.05 + nx * RIVAL_BUMP_LAT * CAR_MASS,
        y: 0,
        z: lv.z * -0.05 + nz * RIVAL_BUMP_LAT * CAR_MASS,
      }, true);
    });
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
   * `playerSpeed` feeds the AI rubber band (ignored by remote fleets);
   * `player` (MOTION) is the contact snapshot the AI rivals' contact pass
   * reads — main.ts fills the preallocated TrafficPlayer every frame and the
   * integrator forwards it here. Fleets update even during the countdown
   * (remote cars must render from the network buffer while everyone is
   * held); feeding happens once racing.
   */
  update(dt: number, playerArc: number, playerSpeed: number, player?: TrafficPlayer): void {
    this.director.update(dt);
    this.syncRivals();
    const racing = this.director.phase === 'racing';
    this.fleet.update(dt, playerArc, playerSpeed, racing, player);
    if (!racing) return;
    this.director.feed(this.playerState, playerArc);
    this.fleet.rivals.forEach((r, i) => this.director.feed(this.rivalStates[i], r.s));
  }

  dispose(): void {
    this.fleet.dispose();
  }
}