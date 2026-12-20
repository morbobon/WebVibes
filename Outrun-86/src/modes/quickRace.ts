import type { TrackSpine } from '../world/track';
import type { RapierVehicle } from '../physics/vehicle';
import type { TrafficPlayer, CivvySnap } from '../ai/traffic';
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
// PHYSICS-AI batch (operator: "at least all the opponents and the cops should
// drive in a simulated car like the user"): rivals carry real dynamic chassis
// now — contact between field and player is the solver's job, so the
// MOTION-era setPlayerKick kick-lending is retired (the fleet still receives
// the player contact snapshot structurally; remote fleets keep rendering from
// the network buffer during the countdown exactly as before).

/** What QuickRace needs from a field of rivals, AI or human. */
export interface RaceFleet {
  readonly rivals: { name: string; s: number }[];
  reset(playerArc: number): void;
  /** MOTION: the optional 5th param carries the player contact snapshot the
   *  AI rivals' contact pass reads; remote fleets ignore it. The optional 6th
   *  carries the live civvy snapshots (traffic.civilians — structural, zero
   *  copies) the AI fleet's CIVVY-AWARE avoidance scan reads; remote fleets
   *  ignore it (fewer params stay assignable). The optional 7th is the camera
   *  position (player-pool light unification): the AI fleet's rear-lens cull
   *  hides each rival's front lens card when the camera sits behind its tail
   *  plane; remote fleets ignore it. */
  update(dt: number, playerArc: number, playerSpeed: number, racing: boolean, player?: TrafficPlayer, civvies?: readonly CivvySnap[],
         cam?: { x: number; y: number; z: number }): void;
  /** Round 5 mood gate (AI fleets only): nose headlight point lights follow
   *  the same night/twilight gate as the hero's; remote fleets ignore it. */
  setLightsOn?(on: boolean): void;
  /** Jitter fix (operator 2026-12-15): render-phase pass — AI fleets compose
   *  their visuals from the INTERPOLATED pose at the loop's alpha; remote
   *  fleets render from the network buffer and skip it. */
  render?(alpha: number): void;
  dispose(): void;
  /** Phase-4 (AI fleets only): logged pace mistakes + band stats. */
  evidence?(): { name: string; skill: number; band: number; bandPeak: number;
                 errors: { t: number; kind: string; mag: number }[] }[];
  /** S25 (D14, AI fleets only): per-rival wheel spin state (debug hook —
   *  allocates, never per-frame); remote fleets ignore it. */
  wheelSpinProbe?(): { spin: number; speed: number; radius: number }[];
  /** Goal batch 10 (AI fleets only): the head-pool placement audit (mirror
   *  of TrafficFleet.poolPlacementProbe); remote fleets ignore it. */
  poolPlacementProbe?(): { i: number; name: string; fwd: number; rim: number; gap: number }[];
}

export class QuickRace {
  readonly director: RaceDirector;
  private readonly fleet: RaceFleet;
  private readonly rivalStates: RacerState[] = [];
  private playerState: RacerState;

  constructor(
    spine: TrackSpine, _vehicle: RapierVehicle,
    fleet: RaceFleet, config: RaceConfig,
  ) {
    // ROAD & CIRCUIT: a closed circuit always races laps — upgrade a sprint
    // config to LAP_CONFIG(2). Covers the main.ts MP path, which hardcodes
    // SPRINT_CONFIG (main.ts is outside this batch's edit set); the solo
    // path already passes LAP_CONFIG(2) via spineIsClosed.
    const conf = spineIsClosed(spine) && config.laps === 0 ? LAP_CONFIG(2) : config;
    this.director = new RaceDirector(spine, conf);
    this.fleet = fleet;
    // PHYSICS-AI: the MOTION-era setPlayerKick lending is gone — rivals carry
    // real dynamic chassis, so contact is the solver's job (no ghost kicks,
    // no callback). The vehicle argument stays for the call-site shape
    // (main.ts / championship) and future owner-side wiring.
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
  /** Round 5: mood-gate passthrough so main's applyMood can open/close the
   *  rival field's headlight point lights alongside the hero's. */
  setRivalLights(on: boolean): void { this.fleet.setLightsOn?.(on); }

  /** Jitter-fix passthrough: main's render callback drives the fleet's
   *  interpolated visual pass here (remote fleets → no-op). */
  renderRivals(alpha: number): void { this.fleet.render?.(alpha); }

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

  /** S25 (D14) wheel-spin passthrough (AI fleets only; RemoteFleet → null). */
  get rivalWheelSpin() { return this.fleet.wheelSpinProbe?.() ?? null; }

  /** Goal batch 10 head-pool placement passthrough (AI fleets only;
   *  RemoteFleet → null). */
  get rivalPoolPlacement() { return this.fleet.poolPlacementProbe?.() ?? null; }

  /** M3 (metro soak): worst rival |lateral| (measured racing line); -1 for
   *  remote fleets (no local rivals to census). */
  get rivalLateralMax(): number {
    const f = this.fleet as { maxLateralAbs?: () => number };
    return f.maxLateralAbs?.() ?? -1;
  }

  /**
   * Advance the race. `playerArc` is the player's arc-length position (m);
   * `playerSpeed` feeds the AI rubber band (ignored by remote fleets);
   * `player` is the contact snapshot — PHYSICS-AI: the AI fleet no longer
   * reads it (chassis colliders own contact), remote fleets ignore it too.
   * Fleets update even during the countdown (remote cars must render from the
   * network buffer while everyone is held; the AI field holds its brakes on
   * the grid); feeding happens once racing.
   */
  update(dt: number, playerArc: number, playerSpeed: number, player?: TrafficPlayer, civvies?: readonly CivvySnap[],
         cam?: { x: number; y: number; z: number }): void {
    this.director.update(dt);
    this.syncRivals();
    const racing = this.director.phase === 'racing';
    this.fleet.update(dt, playerArc, playerSpeed, racing, player, civvies, cam);
    if (!racing) return;
    this.director.feed(this.playerState, playerArc);
    this.fleet.rivals.forEach((r, i) => this.director.feed(this.rivalStates[i], r.s));
  }

  dispose(): void {
    this.fleet.dispose();
  }
}