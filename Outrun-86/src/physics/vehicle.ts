import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { PhysicsWorld } from './world';
import { SURFACE_FRICTION } from './world';
import type { SurfaceId } from '../world/trackDef';
import type { RibbonFrame, TrackSpine } from '../world/track';

// Feel knobs (TDD §5.1) — data, not code: Week-2 tuning happens here, in the
// browser, with telemetry. Exposed on window.__outrun for live poking.
export const KNOBS = {
  engineForce: 4200,   // N per rear wheel at full throttle, low speed (RWD)
  vmax: 80,            // m/s (~288 km/h) where the force taper bottoms out
  dragQuad: 0.22,      // quadratic drag coefficient
  dragRoll: 200,       // constant rolling resistance (N)
  // Rapier's brake is a velocity damper whose impulse is capped per step; these
  // are impulse caps in N·s, not newtons. ~60 ≈ 1 g of speed-independent decel.
  brakeForce: 60,
  // Reverse (brake-when-stopped) — operator ask 2026-12-14: "add reverse."
  // Player-only opt-in (Controls.allowReverse); holding brake with no throttle
  // at a near-stop turns the pedal into a capped backward drive so the car can
  // back out of a spin or off a wall. Weaker than the forward engine and
  // speed-capped — a manoeuvre gear, not a racing one. AI/traffic/countdown
  // never set allowReverse, so their brake behaviour is byte-for-byte unchanged.
  reverseForce: 1800,  // N per rear wheel at full reverse (vs engineForce 4200)
  reverseVmax: 5,      // m/s (~18 km/h) reverse speed cap
  reverseEnter: 0.5,   // m/s: at/below this (or already backing) the pedal flips to reverse
  revRampK: 4,         // 1/s reverse ease-in (~0.25 s); ramp-out runs 2× faster
  // Phase 3 — catchable handbrake drift (lab-tuned, r2 set @ 25 m/s entry).
  // Baseline 120 N·s + mul 0.55: either no rotation (β 1.3°) or, with the
  // reduction flat, a spin (β 88°, yaw −380°/s — same snap as the old
  // 435°/s baseline). Fix: 80 N·s, reduction ramped in over ~1/hbRampK s (a
  // human pull, not a step) and blended back toward 1 as |β| passes
  // driftBeta1, so rotation self-limits around driftBeta2. Lab result:
  // entry β 31°, counter-steer + throttle catches it (β → −4° → 0), net
  // heading +11°, 0 resets / 0 flips / 0 kicks.
  handbrakeForce: 80,
  handbrakeSlipMul: 0.35,
  driftBeta1: 0.17,   // rad (~10°): reduction starts blending back
  driftBeta2: 0.52,   // rad (~30°): rear μ fully restored — spin governor
  hbRampK: 3,         // 1/s: handbrake pull-in ramp (~0.33 s to full effect)
  // Power-slide drift induction — no handbrake needed. Operator: "the car
  // would and should be drifting when turned a lot at high speeds." The old
  // slip model was longitudinal-only, so hard steering at speed understeered /
  // planted instead of sliding. Same self-limiting shape as hbMul: rear
  // frictionSlip is cut toward this floor as β climbs past driftBeta1 and is
  // fully restored by driftBeta2, so a big slide stays catchable (countersteer
  // + throttle) instead of spinning out. speedFactor ramps the effect in over
  // 10→30 m/s so parking-lot manoeuvres are untouched. Lab: 0.55 left rear |lat|
  // slip at 0.31 (under the 0.35 skid gate, no ribbon) and burnout at 0.04; 0.4
  // breaks traction into a sustained slide (β peaks 1.43 rad, rear |lat| 4.0,
  // burnout 0.47) that counter-steer + throttle still catches (β settles ≈ −0.2,
  // no spin reset).
  powerSlideMul: 0.4,
  // Kinematic guardrail scrape rate, PER SECOND. Operator: "even touching the
  // barrier will sent the car flying because of insane friction." The old code
  // multiplied tangent speed by 0.88 EVERY step (60 Hz) — ~12%/step, i.e. all
  // speed gone in a 1 m scrape — and the resulting solver fight read as a
  // launch. Now tangent keeps (1 − scrapeK·dt) per step, so over t seconds of
  // contact it decays like e^(−scrapeK·t): a human-rate scrape, not a wall.
  // Lab (drag strip, 40 m/s entry, 1 s tangential ride in the rail band): 0.25
  // retains 0.84 of entry speed (≥ 0.70 floor), 0 flips / 0 launches / con ≥ 2.
  // The 2.2 first-guess retained only 0.15 (e^−2.2 ≈ 0.11) — still a wall.
  scrapeK: 0.25,
  maxSteer: 0.5,       // rad at a standstill
  steerSpeedK: 0.075,  // steering falloff with speed (understeer feel)
  // AAA phase 1 — real tire band. frictionSlip 8 measured μ_eff ≈ 4–7 g (lab
  // baseline: β never passed 5°, an 8 g sweep tripped the chassis instead of
  // sliding), so the car could not drift and hard steering was a roll hazard.
  // 3.4 lands dry asphalt at μ_eff ≈ 1.7–2.0 (lab-calibrated: μ_eff scales
  // roughly linearly with frictionSlip in the linear band); through the
  // SURFACE_FRICTION table that gives per-surface μ_eff ≈ wet 1.2, gravel 0.9,
  // dirt 0.8, snow 0.6, ice 0.2 — real drift regimes instead of rail grip.
  baseSlip: 3.4,
  // Steering demand cap: δ_max(v) = min(speed falloff, wheelbase·aCap/v²) with
  // aCap = latGCapK·μ·g — the car can never demand more turn than the tires
  // can give, so the limit failure mode is progressive front slip, not a trip.
  latGCapK: 0.9,       // fraction of available grip the steering may demand
  muScale: 0.5,        // frictionSlip → μ_eff calibration (lab-measured)
  stiffness: 60,
  compression: 7,
  relaxation: 9,
  rest: 0.35,          // suspension rest length
  radius: 0.34,
  density: 180,        // chassis collider density → ~1.4 t car
  linearDamping: 0.01,
};

export interface Controls {
  throttle: number; // 0..1
  brake: number;    // 0..1
  steer: number;    // −1..1 (+ = right)
  handbrake: boolean;
  // Player-only opt-in: when true, holding brake with no throttle at a near-stop
  // engages reverse (brake-when-stopped). The countdown/result hold and the
  // AI/traffic fleets omit it, so their brake is unchanged.
  allowReverse?: boolean;
}

const UP = new THREE.Vector3(0, 1, 0);
const DOWN = { x: 0, y: -1, z: 0 };   // suspension ray direction
// Axle along +X: Rapier's rolling direction is normal × axle = (0,1,0)×(1,0,0)
// = (0,0,−1) = local −Z = the car's nose. (An axle of −1,0,0 rolls the car
// BACKWARD; the three.js example masks this by feeding negative engine force.)
const AXLE = { x: 1, y: 0, z: 0 };
const FORWARD_LOCAL = new THREE.Vector3(0, 0, -1);
// Right-hand axis of the chassis (local +X) — spike pull + pit knock direction.
const RIGHT_LOCAL = new THREE.Vector3(1, 0, 0);
// placeAt() ribbon-frame scratch (zero-alloc house rule).
const _placeFrame: RibbonFrame = { x: 0, z: 0, tx: 0, tz: 0, sx: 0, sz: 0, bank: 0, elev: 0 };

export class RapierVehicle {
  readonly chassis: RAPIER.RigidBody;
  readonly controller: RAPIER.DynamicRayCastVehicleController;

  /** Per-wheel surface, refreshed each tick from the wheel ray's hit collider. */
  readonly wheelSurface: SurfaceId[] = ['asphalt', 'asphalt', 'asphalt', 'asphalt'];
  readonly debug = { speed: 0, yawRate: 0, contacts: 0, flipped: false, surface: 'asphalt' as SurfaceId };

  private hint = 0;
  private flipTimer = 0;
  private readonly lvScratch = { x: 0, y: 0, z: 0 }; // guardrail linvel scratch (zero-alloc)
  private hbRamp = 0;   // handbrake pull-in ramp 0..1 (phase 3 drift)
  private revRamp = 0;  // reverse ease-in ramp 0..1 (brake-when-stopped)
  private readonly prevPos = new THREE.Vector3();
  private readonly prevQuat = new THREE.Quaternion();
  private readonly curPos = new THREE.Vector3();
  private readonly curQuat = new THREE.Quaternion();
  private readonly forward = new THREE.Vector3();
  private readonly rightVec = new THREE.Vector3();
  // ── Realism pass: FX-batch telemetry (READ-ONLY exports; zero physics
  // behavior change — nothing below feeds back into the solver) ─────────────
  // Per-wheel normalized longitudinal slip: wheel surface speed (Rapier
  // integrates `wheelRotation` unbounded — probe-verified 2026-12-12, so a
  // plain finite difference is wrap-free) vs the contact-patch speed along
  // the wheel's rolling direction. <0 = sliding/locked, >0 = spinning.
  private readonly wheelSlip = new Float32Array(4);
  // Per-wheel normalized LATERAL slip at the contact patch (FEEL batch): the
  // wheel-frame sideways velocity — incl. the ω × r term so yaw at the wheel
  // offsets doesn't fake slide — divided by max(|vLong|, 3). A drifting rear
  // lays rubber sideways while its wheels keep rolling, so the longitudinal
  // slip stays ~0 and skidmarks/smoke stayed silent mid-drift; this is the
  // signal that says "the tyre is sliding across its tread." Same −4..4 clamp.
  private readonly wheelLatSlip = new Float32Array(4);
  private readonly prevWheelRot = new Float32Array(4);
  private readonly cpScratch = { x: 0, y: 0, z: 0 }; // wheelContactPoint target (zero-alloc)
  private hbHeld = false;  // isHandbrake() snapshot of the last sim step
  private burnout = 0;     // 0..1 sustained-slip intensity (EMA, getBurnout)
  // ── Step-split scalars: applyControls saves these for postStep so the
  // post-step half runs without the owner's Controls object (AI fleets call
  // postStep after the shared world.step, when their input is stale).
  private pThrottle = 0;
  private pSteerAngle = 0;
  private pTraction = 1;
  private pSpeed = 0;

  constructor(private readonly physics: PhysicsWorld, private track: TrackSpine) {
    this.hint = track.def.spawnIndex;
    const start = track.poseAt(this.hint);
    const q = new THREE.Quaternion().setFromAxisAngle(UP, start.yaw);

    this.chassis = physics.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(start.pos.x, 1.0 + track.samples[this.hint].elev, start.pos.z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
        .setLinearDamping(KNOBS.linearDamping),
    );
    // 2–3 cuboids, not one box: less pole penetration, better feel (TDD §5.1).
    physics.world.createCollider(
      RAPIER.ColliderDesc.cuboid(0.95, 0.35, 2.1).setTranslation(0, 0.1, 0).setDensity(KNOBS.density),
      this.chassis,
    );
    physics.world.createCollider(
      RAPIER.ColliderDesc.cuboid(0.8, 0.3, 1.1).setTranslation(0, 0.55, -0.2).setDensity(KNOBS.density),
      this.chassis,
    );

    this.controller = physics.world.createVehicleController(this.chassis);
    const wx = 0.85;
    const wz = 1.35;
    // Front pair at −Z (three.js forward convention): 0 = FL, 1 = FR (steered); 2 = RL, 3 = RR (drive).
    this.controller.addWheel({ x: -wx, y: 0, z: -wz }, DOWN, AXLE, KNOBS.rest, KNOBS.radius);
    this.controller.addWheel({ x: wx, y: 0, z: -wz }, DOWN, AXLE, KNOBS.rest, KNOBS.radius);
    this.controller.addWheel({ x: -wx, y: 0, z: wz }, DOWN, AXLE, KNOBS.rest, KNOBS.radius);
    this.controller.addWheel({ x: wx, y: 0, z: wz }, DOWN, AXLE, KNOBS.rest, KNOBS.radius);
    for (let i = 0; i < 4; i++) {
      this.controller.setWheelSuspensionStiffness(i, KNOBS.stiffness);
      this.controller.setWheelSuspensionCompression(i, KNOBS.compression);
      this.controller.setWheelSuspensionRelaxation(i, KNOBS.relaxation);
      // Rapier's default cap (6 kN/wheel) clips under braking weight transfer.
      this.controller.setWheelMaxSuspensionForce(i, 15000);
    }

    this.capturePose();
    this.prevPos.copy(this.curPos);
    this.prevQuat.copy(this.curQuat);
  }

  get pos(): THREE.Vector3 {
    const t = this.chassis.translation();
    return this.tmp.set(t.x, t.y, t.z);
  }
  private readonly tmp = new THREE.Vector3();

  /** Signed forward speed (m/s) — what the FOV curve and HUD want. */
  get forwardSpeed(): number {
    const lv = this.chassis.linvel();
    return lv.x * this.forward.x + lv.z * this.forward.z;
  }

  /** Vertical offset (m) from the chassis origin to the ground plane: mean
   *  suspension extension + wheel radius. Renderers hang ground-referenced
   *  templates (GLB bank units, procedural silhouettes, cruisers) this far
   *  below the chassis pose so the body sits on its wheels at any suspension
   *  state (the hero shell hangs the same way — controller.ts applyShellHang).
   *  Airborne wheels extend toward the rest length so the body drops with
   *  them; clamped against solver spikes. */
  get rideDrop(): number {
    let sum = 0;
    for (let i = 0; i < 4; i++) sum += this.controller.wheelSuspensionLength(i) ?? KNOBS.rest;
    return THREE.MathUtils.clamp(sum / 4 + KNOBS.radius, KNOBS.radius * 0.8, KNOBS.rest * 2 + KNOBS.radius);
  }

  // ── Realism pass: FX-batch getters (READ-ONLY — the FX layer never writes
  // physics state; renderer.ts updateFx() is the only consumer) ─────────────
  // Integrator contract: call these from the render frame (not the sim step)
  // via kit.updateFx(dt, vehicle, cameraPos, yaw), which snapshots them into
  // preallocated scratch and ticks haze/skidmarks/smoke. Zero allocation.

  /**
   * Normalized longitudinal slip of wheel i (0..3 = FL, FR, RL, RR):
   * (wheel surface speed − contact-patch speed) / max(|v|, 3). <0 = sliding/
   * locked (handbrake drift, brake slide), >0 = spinning. Skidmarks gate on
   * |slip| ≥ 0.35.
   */
  getWheelSlip(i: number): number {
    return i >= 0 && i < 4 ? this.wheelSlip[i] : 0;
  }

  /**
   * Normalized lateral slip of wheel i (0..3 = FL, FR, RL, RR): contact-patch
   * velocity along the wheel's axle (sideways), incl. the ω × r term, over
   * max(|vLong|, 3). Sign = slide direction across the tread. A power-drifting
   * rear shows a big |lat| while its longitudinal slip stays ~0 (wheels still
   * rolling) — skidmarks gate on max(|lon|, |lat|) ≥ 0.35 so a high-speed
   * lateral slide lays rubber.
   */
  getWheelLatSlip(i: number): number {
    return i >= 0 && i < 4 ? this.wheelLatSlip[i] : 0;
  }

  /** Sustained-slip intensity 0..1 (lock slides + low-traction throttle
   *  deficit, ~0.33 s EMA) — drives tire smoke / surface dust. */
  getBurnout(): number { return this.burnout; }

  /** Surface id under the car (spine surface at the chassis position). */
  getSurfaceUnder(): SurfaceId { return this.debug.surface; }

  /** Handbrake state of the last sim step. */
  isHandbrake(): boolean { return this.hbHeld; }

  /**
   * World-space contact point of wheel i (FX spawn anchor: skid quads and
   * smoke puffs lay here). Returns false when the wheel is airborne — the
   * caller must then skip spawning. `out` is filled, never allocated by us.
   */
  getWheelContact(i: number, out: THREE.Vector3): boolean {
    if (i < 0 || i > 3) return false;
    const cp = this.controller.wheelContactPoint(i, this.cpScratch);
    if (!cp) return false;
    out.set(cp.x, cp.y, cp.z);
    return true;
  }

  /** Spike-strip debuff (§5.2 heat 5): rear grip ×0.3, vmax ×0.45, pull-to-side. */
  spikeT = 0;
  spikeSide = 0;

  applySpike(side: number, seconds = 4): void {
    this.spikeT = Math.max(this.spikeT, seconds);
    this.spikeSide = side === 0 ? 1 : Math.sign(side);
  }

  /** Full single-vehicle frame (player / lab / soak): controls → suspension
   *  → the ONE world.step → post-step bookkeeping. Multi-vehicle frames
   *  (rivals + police sharing this world) never call this: the owner runs
   *  applyControls + syncSuspension for every vehicle, then ONE world.step,
   *  then postStep for every vehicle. */
  step(dt: number, c: Controls): void {
    this.applyControls(dt, c);
    this.syncSuspension(dt);
    this.physics.world.step();
    this.postStep(dt);
  }

  /** Suspension pass for this vehicle's wheels (raycasts + forces). Must run
   *  after applyControls and before the shared world.step. */
  syncSuspension(dt: number): void {
    this.controller.updateVehicle(dt, RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC);
  }

  /** Pre-step controls: wheel steering / engine / brake / friction setup +
   *  drag and spike impulses. The owner follows with syncSuspension +
   *  world.step + postStep. Saves the scalars the post-step half reads. */
  applyControls(dt: number, c: Controls): void {
    const body = this.chassis;
    const lv = body.linvel();
    this.quatToForward(body.rotation());
    this.rightVec.copy(RIGHT_LOCAL).applyQuaternion(this.tmpQuat);
    const speed = lv.x * this.forward.x + lv.z * this.forward.z;

    const spike = this.spikeT > 0;
    const taper = Math.max(0, 1 - Math.abs(speed) / (KNOBS.vmax * (spike ? 0.45 : 1)));
    // Arcade traction layer: Rapier's frictionSlip only bounds the traction
    // circle, so a 4 kN engine force never saturates it — even on ice. Scale
    // drive/brake by the driven axle's surface friction (floored so ice stays
    // playable). The physical frictionSlip multipliers below still shape the
    // circle dynamics (wheel spin, drift clipping). TDD §5.1.
    const traction = Math.max(0.25,
      (SURFACE_FRICTION[this.wheelSurface[2]] + SURFACE_FRICTION[this.wheelSurface[3]]) / 2,
    );
    const drive = c.throttle * KNOBS.engineForce * taper * traction;
    // Rapier steering: positive angle turns the wheels toward −X (left).
    // Input +1 = right ⇒ negate. AAA phase 1: the demand envelope is the min
    // of the speed falloff and a grip cap (δ ≤ wheelbase·latGCapK·μ·g / v²),
    // so full lock at speed asks for progressive front slip (~1.5 g on dry)
    // instead of the old 8–10 g demand that tripped the chassis (lab: sweep
    // @45 m/s → roll 27.5°, contacts 4→2, off-ribbon reset).
    const wheelbase = 2.7; // m — 2 × the wheel z-offset in the constructor
    const muFront = KNOBS.baseSlip * KNOBS.muScale * 0.5 *
      (SURFACE_FRICTION[this.wheelSurface[0]] + SURFACE_FRICTION[this.wheelSurface[1]]);
    const aCap = KNOBS.latGCapK * muFront * 9.81;
    const deltaGrip = (wheelbase * aCap) / Math.max(speed * speed, 4);
    const deltaSpeed = KNOBS.maxSteer / (1 + Math.abs(speed) * KNOBS.steerSpeedK);
    const steerAngle = -c.steer * Math.min(deltaSpeed, deltaGrip);
    // ── Reverse (brake-when-stopped) — player-only opt-in (Controls.allowReverse).
    // Holding brake with no throttle at a near-stop (or while already easing back)
    // turns the pedal into the reverse pedal: a capped backward drive for backing
    // out of a spin or off a wall. revTaper caps reverse speed at reverseVmax and
    // reverts the pedal to a brake beyond that cap (a backward roll can always be
    // braked, never coast); revRamp eases the drive in/out so the car doesn't jerk.
    // allowReverse is unset for AI/traffic/countdown, so their brake is untouched.
    const wantReverse = !!c.allowReverse && c.throttle === 0 && c.brake > 0
      && speed <= KNOBS.reverseEnter;
    const revTaper = wantReverse
      ? Math.max(0, 1 - Math.max(0, -speed) / KNOBS.reverseVmax) : 0;
    this.revRamp = THREE.MathUtils.clamp(
      this.revRamp + (revTaper > 0 ? dt * KNOBS.revRampK : -dt * KNOBS.revRampK * 2), 0, 1,
    );
    const reversing = revTaper > 0;
    const engine = reversing ? -KNOBS.reverseForce * this.revRamp * revTaper * traction : drive;
    // Stop-guard: fade brake out near zero speed so the per-step impulse can't
    // overshoot. Moot while reversing (the brake is zeroed there).
    const stopGuard = c.throttle === 0 && c.brake > 0 && Math.abs(speed) < 1
      ? Math.abs(speed) : 1;
    const brake = reversing ? 0 : c.brake * KNOBS.brakeForce * traction * stopGuard;

    // ── phase 3: catchable handbrake drift — see KNOBS comments ──────────
    this.hbHeld = c.handbrake; // FX-batch snapshot (isHandbrake)
    const vLat = lv.x * this.rightVec.x + lv.z * this.rightVec.z;
    const betaAbs = Math.abs(Math.atan2(vLat, Math.max(Math.abs(speed), 0.5)));
    this.hbRamp = THREE.MathUtils.clamp(
      this.hbRamp + (c.handbrake ? dt * KNOBS.hbRampK : -dt * KNOBS.hbRampK * 2), 0, 1,
    );
    const betaLim = THREE.MathUtils.clamp(
      (betaAbs - KNOBS.driftBeta1) / (KNOBS.driftBeta2 - KNOBS.driftBeta1), 0, 1,
    );
    const hbMul = 1 - (1 - KNOBS.handbrakeSlipMul) * this.hbRamp * (1 - betaLim);
    // Power-slide drift induction (non-handbrake rear cut) — same self-limiting
    // shape as hbMul. speedFactor ramps the effect in over 10→30 m/s so slow
    // manoeuvres are untouched; (1 − betaLim) restores rear grip as β climbs
    // past driftBeta1 and is fully back by driftBeta2, so a big slide stays
    // catchable (countersteer + throttle) instead of spinning out. Without this
    // the slip model was longitudinal-only and hard steering at speed planted /
    // understeered — operator: "the car would and should be drifting when
    // turned a lot at high speeds."
    const speedFactor = THREE.MathUtils.clamp((speed - 10) / 20, 0, 1);
    const slideMul = 1 - (1 - KNOBS.powerSlideMul) * speedFactor * (1 - betaLim);

    for (let i = 0; i < 4; i++) {
      const rear = i >= 2;
      this.controller.setWheelSteering(i, rear ? 0 : steerAngle);
      this.controller.setWheelEngineForce(i, rear ? engine : 0);
      this.controller.setWheelBrake(i, rear && c.handbrake ? KNOBS.handbrakeForce : brake);
      // Rear: handbrake mul while pulling it, else the power-slide cut; spikes
      // always bite the driven axle. Fronts keep full grip (they steer, not drift).
      const slipMul = (rear ? (c.handbrake ? hbMul : slideMul) : 1)
        * (rear && spike ? 0.3 : 1);
      this.controller.setWheelFrictionSlip(i, KNOBS.baseSlip * SURFACE_FRICTION[this.wheelSurface[i]] * slipMul);
    }

    // drag + rolling resistance as impulses along the forward axis
    const drag = -(KNOBS.dragQuad * speed * Math.abs(speed))
      - (Math.abs(speed) > 0.5 ? KNOBS.dragRoll * Math.sign(speed) : 0);
    body.applyImpulse(
      { x: this.forward.x * drag * dt, y: 0, z: this.forward.z * drag * dt },
      true,
    );
    // spike strips pull the car toward the shoulder (§5.2 heat 5)
    if (spike) {
      body.applyImpulse({
        x: this.rightVec.x * this.spikeSide * 1400 * dt,
        y: 0,
        z: this.rightVec.z * this.spikeSide * 1400 * dt,
      }, true);
      this.spikeT = Math.max(0, this.spikeT - dt);
    }

    // Save the scalars the post-step half reads (telemetry + debug).
    this.pThrottle = c.throttle;
    this.pSteerAngle = steerAngle;
    this.pTraction = traction;
    this.pSpeed = speed;
  }

  /** Post-step bookkeeping (surfaces, auto-net, guardrail scrape, telemetry,
   *  pose capture). Reads the control scalars applyControls saved — no `c`
   *  needed, so post-step can run after the owner's input object is stale. */
  postStep(dt: number): void {
    const body = this.chassis;
    const steerAngle = this.pSteerAngle;
    const traction = this.pTraction;
    const speed = this.pSpeed;

    // ── post-step: surfaces, flip / off-track auto-reset, telemetry ──
    let contacts = 0;
    for (let i = 0; i < 4; i++) {
      if (this.controller.wheelIsInContact(i)) contacts++;
      this.wheelSurface[i] = this.physics.surfaceOf(
        this.controller.wheelGroundObject(i),
        this.wheelSurface[i],
      );
    }

    const t = body.translation();
    const r = body.rotation();
    this.quatToForward(r);
    const upY = 1 - 2 * (r.x * r.x + r.z * r.z); // up-vector Y from quaternion
    this.flipTimer = upY < 0.1 ? this.flipTimer + dt : 0;

    const surf = this.track.surfaceAt(t.x, t.z, this.hint);
    this.hint = surf.index;

    // Third leg of the edge safety net (operator: no way to reach an edge):
    // the rails + walls stop normal driving, this catches solver NaN (a NaN
    // chassis makes the chase camera NaN and the whole frame renders black)
    // and tunneling below the road plane — the spine is flat at y≈0, so −6 is
    // unambiguously "fell out of the world".
    const fell = !Number.isFinite(t.x + t.y + t.z) || t.y < -6;
    if (this.flipTimer > 2 || surf.lateral > this.track.roadWidth / 2 + 15 || fell) {
      this.reset(); // respawn at a standstill — carrying speed into a respawn
                   // reads as a bug and re-launches the car into the next corner
    }

    // Kinematic guardrail (operator: no way to reach an edge in a AAA game).
    // Probe: Rapier's narrow phase never generated lateral contact between
    // the chassis and the static wall chain — the car slid through a 24 m
    // cuboid slab at 18 m/s (it rests on the road via wheel raycasts only).
    // So the bound is enforced in code, arcade-racer style: past the rail,
    // cancel outward lateral speed (slight bounce) and scrape friction on the
    // tangent. The visible rail + cuboid chain stay as visual/secondary.
    const smp = this.track.samples[surf.index];
    const lat = (t.x - smp.x) * smp.sx + (t.z - smp.z) * smp.sz;
    // Phase 23: the bound gates on the spine's padded corner mask — rails +
    // wall only exist at corners now (operator: barriers except at corners),
    // so the code-side bound must follow the visible geometry. Straights stay
    // open; the +15 m auto-reset net above still catches a runaway.
    if (this.track.cornerMask()[surf.index] !== 0
      && Math.abs(lat) - (this.track.roadWidth / 2 - 1) > 0) {
      const lv = body.linvel();
      const sideV = lv.x * smp.sx + lv.z * smp.sz;
      const tanV = lv.x * smp.tx + lv.z * smp.tz;
      const sideNew = Math.sign(lat) * sideV > 0 ? -0.12 * sideV : sideV;
      // Rate-based scrub (KNOBS.scrapeK), not a per-step multiplier: the old
      // ×0.88/step bled ~12% of the tangent EVERY frame, so a 1 m scrape inside
      // the rail scrubbed all speed and the solver fight read as a launch —
      // operator: "insane friction ... sent the car flying." As a per-second
      // rate the tangent only decays e^(−scrapeK·t), a human-rate scrape. The
      // outward-only side bounce (−0.12·sideV) and the lateral clamp are kept.
      const tanKeep = 1 - Math.min(1, KNOBS.scrapeK * dt);
      this.lvScratch.x = smp.tx * tanV * tanKeep + smp.sx * sideNew;
      this.lvScratch.y = lv.y;
      this.lvScratch.z = smp.tz * tanV * tanKeep + smp.sz * sideNew;
      body.setLinvel(this.lvScratch, true);
    }

    const av = body.angvel();

    // ── FX-batch telemetry (read-only; zero physics behavior change) ───────
    // Per-wheel normalized LONGITUDINAL slip = (wheel surface speed − contact-
    // patch speed along the rolling direction) / max(|v|, 3), and per-wheel
    // normalized LATERAL slip = contact-patch sideways (axle-direction) speed /
    // the same denominator. Surface speed comes from Rapier's integrated
    // wheelRotation (finite difference — the value accumulates unbounded,
    // probe-verified, so no wrap handling); the patch speed adds the ω × r term
    // so yaw at the wheel offsets doesn't fake slip. NOTE: if the auto-reset
    // above fired this frame, t/forward/cp are one step stale — a single-frame
    // slip blip the FX layer smooths.
    {
      const plv = body.linvel();
      // Post-step right axis (tmpQuat holds the post-step rotation).
      this.rightVec.copy(RIGHT_LOCAL).applyQuaternion(this.tmpQuat);
      for (let i = 0; i < 4; i++) {
        const rot = this.controller.wheelRotation(i);
        if (rot === null) continue;
        let dRot = rot - this.prevWheelRot[i];
        this.prevWheelRot[i] = rot;
        if (!Number.isFinite(dRot)) dRot = 0;
        const surfSpeed = dt > 0 ? (dRot / dt) * KNOBS.radius : 0;
        const cp = this.controller.wheelContactPoint(i, this.cpScratch);
        let vx = plv.x;
        let vy = plv.y;
        let vz = plv.z;
        if (cp) {
          const rx = cp.x - t.x;
          const ry = cp.y - t.y;
          const rz = cp.z - t.z;
          vx += av.y * rz - av.z * ry;
          vy += av.z * rx - av.x * rz;
          vz += av.x * ry - av.y * rx;
        }
        // Rolling direction: forward rotated by the steer angle (front pair);
        // positive steer tips toward −X (left), matching setWheelSteering.
        const delta = i < 2 ? steerAngle : 0;
        const cd = Math.cos(delta);
        const sd = Math.sin(delta);
        const rdx = this.forward.x * cd - this.rightVec.x * sd;
        const rdy = this.forward.y * cd - this.rightVec.y * sd;
        const rdz = this.forward.z * cd - this.rightVec.z * sd;
        const vLong = vx * rdx + vy * rdy + vz * rdz;
        // Wheel-frame LATERAL (axle) direction: right rotated by the same steer
        // delta, i.e. the rolling direction turned −90° in the horizontal plane.
        // Perpendicular to (rdx,rdy,rdz) by construction, so vLatW is pure
        // sideways slide across the tread (the ω × r term is already in vx/vy/vz).
        const ltx = this.rightVec.x * cd + this.forward.x * sd;
        const lty = this.rightVec.y * cd + this.forward.y * sd;
        const ltz = this.rightVec.z * cd + this.forward.z * sd;
        const vLatW = vx * ltx + vy * lty + vz * ltz;
        const denom = Math.max(Math.abs(vLong), 3);
        this.wheelSlip[i] = THREE.MathUtils.clamp((surfSpeed - vLong) / denom, -4, 4);
        this.wheelLatSlip[i] = THREE.MathUtils.clamp(vLatW / denom, -4, 4);
      }
      // Burnout = sustained-slip intensity: lock slides (rear |slip| over the
      // skid threshold) OR throttle-on-low-traction deficit — the arcade
      // traction layer floors traction at 0.25, so ice/snow/gravel leave a
      // deficit Rapier's near-rolling wheel integration would never show.
      const lockRear = Math.max(Math.abs(this.wheelSlip[2]), Math.abs(this.wheelSlip[3]));
      const lockI = THREE.MathUtils.clamp((lockRear - 0.35) / 1.1, 0, 1);
      // Lateral slide (power drift) feeds the smoke alongside the lock term: a
      // drifting rear lays rubber sideways while its wheels keep rolling, so
      // lockI stays ~0 and the tyre stayed silent mid-drift. Rear max |lat|;
      // threshold sits just under the skid gate so smoke leads the ribbon.
      const latRear = Math.max(Math.abs(this.wheelLatSlip[2]), Math.abs(this.wheelLatSlip[3]));
      const latI = THREE.MathUtils.clamp((latRear - 0.20) / 0.65, 0, 1);
      const spin = Math.max(0, this.pThrottle)
        * THREE.MathUtils.clamp((0.8 - traction) / 0.55, 0, 1);
      const target = Math.max(lockI, spin, latI);
      this.burnout += (target - this.burnout) * Math.min(1, dt * 3); // ~0.33 s EMA
    }

    this.debug.speed = speed;
    this.debug.yawRate = av.y;
    this.debug.contacts = contacts;
    this.debug.flipped = upY < 0.1;
    this.debug.surface = surf.surface;

    this.prevPos.copy(this.curPos);
    this.prevQuat.copy(this.curQuat);
    this.capturePose();
  }

  /** Current spine sample index — drives the chunk ring and respawns. */
  get sampleIndex(): number { return this.hint; }

  /** Swap the spine (track change) and re-seat the car on the new spawn. */
  setTrack(track: TrackSpine): void {
    this.track = track;
    this.reset(track.def.spawnIndex);
  }

  /**
   * Respawn at a standstill on the spline. Defaults to the sample the car was
   * nearest (progress-keeping); carries no speed into the new pose. Clamped to
   * spawnIndex — behind the start line there is no road under the rear axle.
   */
  reset(index = this.hint): void {
    const idx = Math.max(index, this.track.def.spawnIndex);
    const { pos, yaw } = this.track.poseAt(idx);
    const q = new THREE.Quaternion().setFromAxisAngle(UP, yaw);
    // Course elevation: the ribbon climbs and dips now (operator 2026-12-14),
    // so a respawn at flat y=1.0 would start INSIDE the trimesh on any crest
    // and tunnel straight through the world.
    this.chassis.setTranslation({ x: pos.x, y: 1.0 + this.track.samples[idx].elev, z: pos.z }, true);
    this.chassis.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    this.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.flipTimer = 0;
    this.hint = idx;
    // FX telemetry: a teleport is a discontinuity — resync the wheel-rotation
    // baselines and zero slip/burnout so the respawn leaves no spike behind.
    this.burnout = 0;
    this.wheelSlip.fill(0);
    this.wheelLatSlip.fill(0);
    for (let i = 0; i < 4; i++) {
      this.prevWheelRot[i] = this.controller.wheelRotation(i) ?? 0;
    }
    this.capturePose();
    this.prevPos.copy(this.curPos);
    this.prevQuat.copy(this.curQuat);
  }

  /**
   * Teleport onto the ribbon at arc length `arc` (m) + signed lateral offset
   * (m), zeroing every velocity and re-syncing the FX baselines. No spawn
   * clamp — AI fleets stage behind the line (grid stagger, police restage,
   * catch-up re-seeds); the player-facing reset() keeps its clamp.
   * `flip` points the chassis against the tangent: opposing-direction fleets
   * (traffic's oncoming flow) must FACE their travel dir, or pure pursuit
   * steers them away from it (operator 2026-12-14: oncoming civvies drove
   * off backwards in the oncoming lane, tails first).
   */
  placeAt(arc: number, lateral: number, flip = false): void {
    this.track.sampleAt(arc, _placeFrame);
    const x = _placeFrame.x + _placeFrame.sx * lateral;
    const z = _placeFrame.z + _placeFrame.sz * lateral;
    const yaw = Math.atan2(-_placeFrame.tx, -_placeFrame.tz) + (flip ? Math.PI : 0);
    const q = this.tmpQuat.setFromAxisAngle(UP, yaw);
    // Slightly above ride height: the grid settles the last ~10 cm instead of
    // dropping from the player's 1.0 m spawn (a visible bob on the line).
    // BANK-AWARE: the ribbon surface rides sin(bank)·lateral above the
    // centreline (pushFrame rolls the cross-section), so a flat 0.75 seats
    // outer-lane cars BELOW the superelevated surface on banked corners —
    // they fall through the trimesh (suspension rays point down; the ribbon
    // is ABOVE them) and ride under the road with the roof poking through,
    // where queued cars climb onto it (operator 2026-12-14: civvies sunk in
    // the road / stacked under the ribbon on the bay's banked edge lanes).
    const y = 0.75 + Math.sin(_placeFrame.bank) * lateral + _placeFrame.elev;
    this.chassis.setTranslation({ x, y, z }, true);
    this.chassis.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    this.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.flipTimer = 0;
    this.hint = this.track.nearestIndex(x, z, this.hint);
    // FX telemetry: a teleport is a discontinuity — resync the wheel-rotation
    // baselines and zero slip/burnout so the stage leaves no spike behind.
    this.burnout = 0;
    this.wheelSlip.fill(0);
    this.wheelLatSlip.fill(0);
    for (let i = 0; i < 4; i++) {
      this.prevWheelRot[i] = this.controller.wheelRotation(i) ?? 0;
    }
    this.capturePose();
    this.prevPos.copy(this.curPos);
    this.prevQuat.copy(this.curQuat);
  }

  /** Remove chassis + vehicle controller from the shared world (AI fleet
   *  teardown: rivals, police cruisers). The player's vehicle lives for the
   *  app lifetime and is never disposed. */
  dispose(): void {
    this.physics.world.removeVehicleController(this.controller);
    this.physics.world.removeRigidBody(this.chassis);
  }

  /** Interpolated render pose between the last two sim states (TDD §1). */
  renderPose(alpha: number, outPos: THREE.Vector3, outQuat: THREE.Quaternion): void {
    outPos.lerpVectors(this.prevPos, this.curPos, alpha);
    outQuat.copy(this.prevQuat).slerp(this.curQuat, alpha);
  }

  private quatToForward(r: { x: number; y: number; z: number; w: number }): void {
    this.forward.copy(FORWARD_LOCAL).applyQuaternion(
      this.tmpQuat.set(r.x, r.y, r.z, r.w),
    );
  }
  private readonly tmpQuat = new THREE.Quaternion();

  private capturePose(): void {
    const t = this.chassis.translation();
    const r = this.chassis.rotation();
    this.curPos.set(t.x, t.y, t.z);
    this.curQuat.set(r.x, r.y, r.z, r.w);
  }
}
