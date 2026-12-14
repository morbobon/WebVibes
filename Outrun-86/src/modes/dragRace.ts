import * as THREE from 'three';
import type { TrackSpine } from '../world/track';
import type { RapierVehicle } from '../physics/vehicle';
import type { Input } from '../core/input';

// TDD §6 — Drag Race: 400 m strip, FCC staging tree, launch-window revs
// (RPM 2.5–4k = perfect launch, redline = bog), manual 6-speed with a 150 ms
// shift cut and a torque curve, reaction-time start, best-of-3 vs a kinematic
// rival. The player car keeps its Rapier physics; DragRace only shapes the
// controls (launch gate / shift cut / boost window) and simulates the rival.
//
// ROAD & CIRCUIT batch: the drag strip is the control case — it stays
// POINT-TO-POINT (`closed: false`, 2 lanes, 12 m ribbon): no laps, no wrap
// semantics, finish at the last sample. Every open-track code path in the
// race/rivals/police/traffic modules must keep working for it.

export type DragPhase = 'stage' | 'ammo' | 'green' | 'running' | 'runDone' | 'matchOver';

export interface DragHud {
  ambers: number;
  green: boolean;
  foul: boolean;
  gear: number;
  rpm01: number;
}

interface DragControls { throttle: number; brake: number; steer: number; handbrake: boolean }

export interface RunResult { playerTime: number | null; aiTime: number | null; playerWon: boolean; foul: boolean }

// Six speeds (m/s at redline) — stepped ratios for the gearbox feel.
const GEARS = [14, 24, 36, 50, 62, 72];
const REDLINE = 0.98;          // rpm01 where drive cuts (manual redline)
const SHIFT_TIME = 0.15;       // s of throttle cut per shift (TDD §6)
const AMBER_STEP = 0.5;        // s between FCC ambers
const PERFECT_LO = 2.5 / 8;    // launch window in revs01 (2.5k of 8k redline)
const PERFECT_HI = 4.0 / 8;    // ...and 4k
const LAUNCH_BOOST_T = 1.5;    // s of launch-boost window after green
// The player keeps Rapier physics, whose engine pulls ~4 m/s²; the kinematic
// rival below is scaled to that pace (and this gain) so a perfect launch +
// shift sequence can actually win the strip instead of losing by 4×.
const PLAYER_TORQUE_GAIN = 2.0;
const DEAD_WINDOW = 3;         // s a straggler gets to cross after the first finish
const FINISH_MARGIN = 6;

/** Torque curve: peak mid-band, soft falloff (TDD §6). */
function torque(rpm01: number): number {
  return 0.7 + 0.6 * Math.exp(-((rpm01 - 0.55) * (rpm01 - 0.55)) / 0.12);
}

let aiBodyGeo: THREE.BufferGeometry | null = null;
let aiCabinGeo: THREE.BufferGeometry | null = null;
let aiWheelGeo: THREE.BufferGeometry | null = null;
function aiAssets() {
  if (!aiBodyGeo) {
    aiBodyGeo = new THREE.BoxGeometry(1.8, 0.46, 4.2);
    aiCabinGeo = new THREE.BoxGeometry(1.5, 0.4, 1.9);
    aiWheelGeo = new THREE.CylinderGeometry(0.33, 0.33, 0.26, 12).rotateZ(Math.PI / 2);
    for (const g of [aiBodyGeo, aiCabinGeo, aiWheelGeo]) g.userData.shared = true;
  }
  return { body: aiBodyGeo!, cabin: aiCabinGeo!, wheel: aiWheelGeo! };
}

export class DragRace {
  phase: DragPhase = 'stage';
  run = 1;
  playerWins = 0;
  aiWins = 0;
  readonly results: RunResult[] = [];

  private readonly scene: THREE.Scene;
  private readonly spine: TrackSpine;
  private readonly vehicle: RapierVehicle;
  private readonly finishArc: number;
  private readonly gridArc: number;

  private phaseT = 0;
  private ambers = 0;
  private foul = false;
  private launched = false;
  private launchBoost = 1;
  private launchT = 0;
  private reaction: number | null = null;
  private revs = 0;              // synthetic clutch-in revs while staging
  private gear = 0;
  private shiftT = 0;
  private runClock = 0;
  private playerTime: number | null = null;
  private playerDone = false;
  private deadWindow = 0;

  // rival (kinematic)
  private readonly aiMesh: THREE.Group;
  private aiS = 0;
  private aiSpeed = 0;
  private aiGear = 0;
  private aiReaction = 0;
  private aiLaunch = 1;
  private aiTime: number | null = null;
  private aiDone = false;

  constructor(scene: THREE.Scene, spine: TrackSpine, vehicle: RapierVehicle) {
    this.scene = scene;
    this.spine = spine;
    this.vehicle = vehicle;
    // runLength pins the race to the 450 m surface: the drag spine now carries
    // 700 m of runoff past the line (operator 2026-12-14, "end of the strip is
    // the end of the world"), and the result clock must not chase it.
    this.finishArc = (spine.def.runLength ?? spine.length) - FINISH_MARGIN;
    this.gridArc = spine.samples[spine.def.spawnIndex].s;
    const g = aiAssets();
    const mat = new THREE.MeshStandardMaterial({ color: 0x2e86de, metalness: 0.5, roughness: 0.35 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x14181f, roughness: 0.8 });
    dark.userData.shared = true;
    this.aiMesh = new THREE.Group();
    const body = new THREE.Mesh(g.body, mat);
    body.position.y = 0.5;
    body.castShadow = true;
    const cabin = new THREE.Mesh(g.cabin, dark);
    cabin.position.set(0, 0.92, 0.2);
    this.aiMesh.add(body, cabin);
    for (const [x, z] of [[-0.82, -1.3], [0.82, -1.3], [-0.82, 1.3], [0.82, 1.3]] as const) {
      const w = new THREE.Mesh(g.wheel, dark);
      w.position.set(x, 0.33, z);
      this.aiMesh.add(w);
    }
    scene.add(this.aiMesh);
  }

  start(): void { this.beginRun(); }

  private beginRun(): void {
    this.phase = 'stage';
    this.phaseT = 0;
    this.ambers = 0;
    this.foul = false;
    this.launched = false;
    this.launchBoost = 1;
    this.launchT = 0;
    this.reaction = null;
    this.revs = 0;
    this.gear = 0;
    this.shiftT = 0;
    this.runClock = 0;
    this.playerTime = null;
    this.playerDone = false;
    this.deadWindow = 0;
    this.aiS = this.gridArc;
    this.aiSpeed = 0;
    this.aiGear = 0;
    this.aiReaction = 0.18 + Math.random() * 0.22;
    this.aiLaunch = Math.random() < 0.5 ? 1.15 : (Math.random() < 0.5 ? 0.85 : 0.55);
    this.aiTime = null;
    this.aiDone = false;
    this.placeAi();
  }

  private placeAi(): void {
    const idx = THREE.MathUtils.clamp(
      Math.round(this.aiS / this.spine.def.sampleSpacing), 0, this.spine.samples.length - 1);
    const s = this.spine.samples[idx];
    const lat = 3.2;
    this.aiMesh.position.set(s.x + s.sx * lat, 0.02, s.z + s.sz * lat);
    this.aiMesh.rotation.y = Math.atan2(-s.tx, -s.tz);
  }

  private rpm01(speed: number): number {
    return THREE.MathUtils.clamp(Math.abs(speed) / GEARS[this.gear], 0, 1.2);
  }

  get hud(): DragHud {
    return {
      ambers: this.ambers,
      green: this.phase === 'running' || this.phase === 'runDone' || this.phase === 'green',
      foul: this.foul,
      gear: this.gear + 1,
      rpm01: THREE.MathUtils.clamp(this.rpm01(this.vehicle.forwardSpeed), 0, 1),
    };
  }

  get splitText(): string {
    const react = this.reaction !== null ? `REACTION ${this.reaction.toFixed(2)}s` : 'REACTION —';
    return `Z/X SHIFT · RUN ${this.run} · ${react} · YOU ${this.playerWins} – ${this.aiWins} RIVAL`;
  }

  /**
   * Shape the player's controls this step (main calls before the car step).
   * Consumes shift edges. Throttle is gated on launch and scaled by the
   * torque curve + launch boost + redline cut.
   */
  controls(input: Input, speed: number): DragControls {
    if (input.consumeShiftUp() && this.gear < GEARS.length - 1 && this.shiftT <= 0) {
      this.gear++; this.shiftT = SHIFT_TIME;
    }
    if (input.consumeShiftDown() && this.gear > 0 && this.shiftT <= 0) {
      this.gear--; this.shiftT = SHIFT_TIME;
    }
    const heldOnLine = this.phase === 'stage' || this.phase === 'ammo'
      || (this.phase === 'green' && !this.launched);
    const throttleOn = input.throttle && !this.foul && this.launched;
    const cutting = this.shiftT > 0;
    const rpm = this.rpm01(speed);
    const boost = this.launchT < LAUNCH_BOOST_T ? this.launchBoost : 1;
    const redlineCut = rpm > REDLINE ? 0 : 1;
    return {
      throttle: throttleOn && !cutting
        ? PLAYER_TORQUE_GAIN * boost * torque(rpm) * redlineCut : 0,
      brake: heldOnLine ? 1 : (input.brake ? 1 : 0),
      steer: this.phase === 'running' ? input.steer : 0,
      handbrake: false,
    };
  }

  /**
   * Advance the run. `arc`/`speed` are the player's. Main calls
   * `requestLaunch(input.throttle)` every step so jump-starts foul and the
   * first throttle at green sets the reaction + launch quality.
   */
  update(dt: number, arc: number): void {
    this.phaseT += dt;
    if (this.shiftT > 0) this.shiftT -= dt;

    // staging revs: throttle held pre-green winds revs, release bleeds them
    const staging = this.phase === 'stage' || this.phase === 'ammo';
    if (this.throttleHeld && staging) this.revs = Math.min(1, this.revs + dt * 0.85);
    else if (staging) this.revs = Math.max(0, this.revs - dt * 1.6);

    switch (this.phase) {
      case 'stage':
        if (this.phaseT > 0.8) { this.phase = 'ammo'; this.phaseT = 0; }
        break;
      case 'ammo': {
        const want = Math.min(3, Math.floor(this.phaseT / AMBER_STEP) + 1);
        if (want > this.ambers) this.ambers = want;
        if (this.phaseT >= 3 * AMBER_STEP) {
          this.phase = 'green';
          this.phaseT = 0;
        }
        break;
      }
      case 'green':
        if (this.launched || this.phaseT > 1.2) { this.phase = 'running'; this.phaseT = 0; this.runClock = 0; }
        break;
      case 'running':
        this.runClock += dt;
        break;
      case 'runDone':
        if (this.phaseT > 2.2) {
          if (this.playerWins >= 2 || this.aiWins >= 2 || this.run >= 3) this.phase = 'matchOver';
          else { this.run++; this.beginRun(); }
        }
        break;
      case 'matchOver':
        break;
    }

    // launch boost window
    if (this.launched && this.launchT < LAUNCH_BOOST_T) this.launchT += dt;

    // rival sim
    if (this.phase === 'running' && !this.aiDone) {
      if (this.aiSpeed === 0 && this.runClock >= this.aiReaction) this.aiSpeed = 0.1;
      if (this.aiSpeed > 0) {
        const rpm = THREE.MathUtils.clamp(this.aiSpeed / GEARS[this.aiGear], 0, 1);
        if (rpm > 0.96 && this.aiGear < GEARS.length - 1) { this.aiGear++; this.aiSpeed *= 0.94; }
        const a = 6.5 * torque(rpm) * this.aiLaunch - 0.003 * this.aiSpeed * this.aiSpeed;
        this.aiSpeed = Math.max(0, this.aiSpeed + a * dt);
        this.aiS += this.aiSpeed * dt;
        if (this.aiS >= this.finishArc) { this.aiDone = true; this.aiTime = this.runClock; }
      }
      this.placeAi();
    }

    // player finish
    if (this.phase === 'running' && !this.playerDone && !this.foul && arc >= this.finishArc) {
      this.playerDone = true;
      this.playerTime = this.runClock;
    }

    // run closes when someone finishes (straggler gets the dead window)
    if (this.phase === 'running' && (this.playerDone || this.aiDone || this.foul)) {
      this.endRun(dt);
    }
  }

  private throttleHeld = false;

  /**
   * Main feeds raw throttle each step (staging revs + launch reaction).
   * Holding pre-green is the rev-building mechanic (update() winds `revs`),
   * not a foul: the car is braked on the line until green, so a jump start is
   * physically impossible — fouling there would make the perfect-launch
   * window (TDD §6) unreachable. `foul` stays for the straggler/abort paths.
   */
  setThrottleHeld(held: boolean): void {
    if (held && !this.launched && !this.foul && this.phase === 'green') {
      this.launched = true;
      this.reaction = this.phaseT; // time since green
      const r = this.revs;
      this.launchBoost = r >= PERFECT_LO && r <= PERFECT_HI ? 1.15 : r > PERFECT_HI ? 0.55 : 0.85;
      this.launchT = 0;
    }
    if (held && !this.launched && !this.foul && this.phase === 'running') {
      // missed green, launched late anyway
      this.launched = true;
      this.reaction = this.runClock;
      const r = this.revs;
      this.launchBoost = r >= PERFECT_LO && r <= PERFECT_HI ? 1.15 : r > PERFECT_HI ? 0.55 : 0.85;
      this.launchT = 0;
    }
    this.throttleHeld = held;
  }

  private endRun(dt: number): void {
    if (this.playerDone && this.aiDone) { this.closeRun(); return; }
    if (this.foul) { this.closeRun(); return; }
    this.deadWindow += dt;
    if (this.deadWindow >= DEAD_WINDOW) this.closeRun();
  }

  private closeRun(): void {
    const playerWon = !this.foul && this.playerTime !== null
      && (this.aiTime === null || this.playerTime <= this.aiTime);
    this.results.push({ playerTime: this.playerTime, aiTime: this.aiTime, playerWon, foul: this.foul });
    if (playerWon) this.playerWins++; else this.aiWins++;
    this.phase = 'runDone';
    this.phaseT = 0;
  }

  dispose(): void {
    this.scene.remove(this.aiMesh);
    this.aiMesh.traverse((o) => {
      const m = o as THREE.Mesh;
      const kill = (mat: THREE.Material): void => { if (!mat.userData.shared) mat.dispose(); };
      const mat = m.material;
      if (Array.isArray(mat)) mat.forEach(kill);
      else if (mat) kill(mat);
    });
  }
}