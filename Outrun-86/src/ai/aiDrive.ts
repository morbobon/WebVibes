import * as THREE from 'three';
import type { RibbonFrame, TrackSpine } from '../world/track';
import type { Controls, RapierVehicle } from '../physics/vehicle';

// PHYSICS-AI batch (operator: "at least all the opponents and the cops should
// drive in a simulated car like the user") — the shared driver that turns the
// director-level pace/lane directives of RivalFleet and PoliceDirector into
// Controls for a dynamic RapierVehicle chassis. Pure pursuit on the ribbon
// (lookahead point at arc + Δ, offset by the commanded racing line) + a
// proportional longitudinal controller chasing the directed speed.
//
// Frame contract (single world.step per frame, main owns it):
//   the fleet runs driveAi → applyControls → syncSuspension per vehicle AFTER
//   the player's world.step (chassis state is fresh — integrated this frame),
//   then postStep. Forces queued here land in the NEXT frame's step: a 16 ms
//   input latency at 60 Hz, invisible in an arcade racer, and it keeps the
//   player's step() path (lab / soak / drag / title) untouched.
//
// Zero per-frame allocations: the owner allocates one AiScratch per vehicle
// at construction and reuses it forever (house rule).

/** Per-AI-vehicle scratch — allocated once by the owning fleet. */
export interface AiScratch {
  /** Lookahead ribbon frame (sampleAt writes into it). */
  frame: RibbonFrame;
  /** The computed controls — the owner feeds them straight to applyControls. */
  ctl: Controls;
  quat: THREE.Quaternion;
  fwd: THREE.Vector3;
  right: THREE.Vector3;
}

export function newAiScratch(): AiScratch {
  return {
    frame: { x: 0, z: 0, tx: 0, tz: 0, sx: 0, sz: 0, bank: 0, elev: 0 },
    ctl: { throttle: 0, brake: 0, steer: 0, handbrake: false },
    quat: new THREE.Quaternion(),
    fwd: new THREE.Vector3(),
    right: new THREE.Vector3(),
  };
}

/** Nearest-sample projection result (module-shared scratch — single-threaded,
 *  consumed immediately by the caller). */
export interface Projection { idx: number; arc: number; lateral: number }

export const newProjection = (): Projection => ({ idx: 0, arc: 0, lateral: 0 });

/**
 * Project a world position onto the spine: sample index, arc length (m —
 * wrapped to [0, L) on closed spines, clamped on open ones) and SIGNED
 * lateral (+ = the sample's side-vector side). Hint-guided: nearestIndex
 * falls back to a full scan when the hint is stale (>120 m off).
 */
export function project(spine: TrackSpine, x: number, z: number, hint: number, out: Projection): Projection {
  const idx = spine.nearestIndex(x, z, hint);
  const s = spine.samples[idx];
  const dx = x - s.x;
  const dz = z - s.z;
  out.idx = idx;
  out.lateral = dx * s.sx + dz * s.sz;
  let arc = s.s + dx * s.tx + dz * s.tz;
  if (spine.def.closed) {
    const L = spine.length;
    arc = ((arc % L) + L) % L;
  } else {
    arc = THREE.MathUtils.clamp(arc, 0, spine.length);
  }
  // THE assignment the first physics-AI cut shipped without: the local was
  // computed and dropped, so out.arc stayed 0 forever and every consumer of
  // r.s read the start line — curvature pinned, gap "180 m behind" every
  // frame (restage teleported the whole field onto one spot: the grid
  // pile-up, operator 2026-12-14), pure pursuit steering back to arc 0.
  out.arc = arc;
  return out;
}

// Tuning (browser-lab pass pending — first physics-AI cut):
// P-only steering; the vehicle's own speed falloff (steerSpeedK) + grip cap
// (latGCapK) shape the response, so the director-level gains stay mild.
const STEER_K = 1.7;      // rad of heading error → full steer command
const YAW_DAMP_K = 0.0;   // oscilloscope first: raise if the field weaves
const THROTTLE_K = 0.4;   // per (m/s) of speed deficit
const BRAKE_K = 0.5;      // per (m/s) of speed excess

/**
 * Pure-pursuit steering + proportional speed control for one AI chassis.
 * Reads the chassis pose/velocity (fresh post-step state), writes st.ctl —
 * the owner feeds it to applyControls + syncSuspension, then postStep.
 *
 * `arc` is the vehicle's projected ribbon arc (m); `latTarget` the commanded
 * racing line at the lookahead point; `targetSpeed` the directed pace (m/s,
 * ≥ 0 — the director owns rubber-banding / mistakes / personalities).
 * `dir` is the direction of travel along the arc (+1 with the tangent, −1
 * against it): the lookahead point sits AHEAD IN THE TRAVEL DIRECTION, i.e.
 * arc + dir·Δ — an opposing chassis (flipped at spawn) otherwise pursues a
 * point behind it and steers away from its own lane.
 * Lookahead scales with speed (9 m at rest → 30 m cap) so low-speed stages
 * stay precise and highway pace stays smooth.
 */
export function driveAi(
  spine: TrackSpine, veh: RapierVehicle, st: AiScratch,
  arc: number, latTarget: number, targetSpeed: number, dir: 1 | -1 = 1,
): void {
  const t = veh.chassis.translation();
  const r = veh.chassis.rotation();
  st.quat.set(r.x, r.y, r.z, r.w);
  st.fwd.set(0, 0, -1).applyQuaternion(st.quat);
  st.right.set(1, 0, 0).applyQuaternion(st.quat);

  const speed = Math.abs(veh.forwardSpeed);
  const la = THREE.MathUtils.clamp(9 + speed * 0.5, 10, 30);
  spine.sampleAt(arc + dir * la, st.frame);
  const dx = st.frame.x + st.frame.sx * latTarget - t.x;
  const dz = st.frame.z + st.frame.sz * latTarget - t.z;
  const along = dx * st.fwd.x + dz * st.fwd.z;
  const lat = dx * st.right.x + dz * st.right.z;
  const headingErr = Math.atan2(lat, Math.max(along, 1));

  const signed = veh.forwardSpeed;
  const err = targetSpeed - signed;
  const c = st.ctl;
  if (targetSpeed < 1 && Math.abs(signed) < 1) {
    // Standstill hold: a commanded stop parks the brakes — a banked corner
    // would otherwise creep a coasting chassis.
    c.throttle = 0;
    c.brake = 1;
  } else {
    c.throttle = THREE.MathUtils.clamp(err * THROTTLE_K, 0, 1);
    c.brake = THREE.MathUtils.clamp(-err * BRAKE_K, 0, 1);
  }
  c.steer = THREE.MathUtils.clamp(headingErr * STEER_K - veh.debug.yawRate * YAW_DAMP_K, -1, 1);
  c.handbrake = false;
}
