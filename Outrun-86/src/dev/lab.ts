// ─────────────────────────────────────────────────────────────────────────────
// Handling lab — AAA_PLAN.md phase 0. Deterministic manual stepping + telemetry
// for feel tuning ("steering horrible", "jumps and rolls at speed", "no drift").
//
// Inert by design: the main sim loop only reads `hold` (one bool per step).
// Scenarios run synchronously inside the harness — no rAF, no window focus —
// so every number is reproducible. Entry point: window.__outrun.lab.
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three';
import { STEP } from '../core/loop';
import type { RapierVehicle, Controls } from '../physics/vehicle';
import { KNOBS } from '../physics/vehicle';
import type { TrackSpine } from '../world/track';

/** Structural ring view — ChunkRing satisfies it; avoids generic variance pain. */
interface RingView { setCarIndex(index: number): void; update(): void }

export interface LabDeps {
  vehicle: RapierVehicle;
  getSpine: () => TrackSpine;
  getRing: () => RingView;
}

export interface LabControls {
  throttle?: number;
  brake?: number;
  /** −1..1 (+ = right), or a function of stage-local time (sweeps). */
  steer?: number | ((t: number) => number);
  handbrake?: boolean;
  /** Pure-pursuit steering assist (holds the ribbon; diagnostics only). */
  follow?: boolean;
  /** Added to the follow steer (+ = right bias) — grip-ladder probe. */
  bias?: number;
}

export interface LabStage {
  c: LabControls;
  /** Stage ends once |forward speed| reaches this (m/s). */
  speed?: number;
  /** Stage ends after this many seconds. */
  t?: number;
  /** Hard cap in seconds (default 30). */
  max?: number;
}

export interface LabSample {
  t: number; v: number; vLat: number; yaw: number; beta: number; latG: number;
  vyAcc: number; roll: number; pitch: number; upY: number; y: number;
  x: number; z: number; idx: number; lat: number; contacts: number;
  susp: number[]; force: number[]; surf: string;
  thr: number; brk: number; str: number; strA: number; hb: number;
}

export interface LabEvent {
  kind: string; t: number; v: number;
  extra: Record<string, number | string>;
}

export interface LabResult {
  label: string;
  knobs: Record<string, number>;
  simTime: number;
  steps: number;
  summary: Record<string, number | string | null>;
  events: LabEvent[];
  samples: LabSample[];
}

// Module scratch — the lab is not the render path, but keep it clean anyway.
const _q = new THREE.Quaternion();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();

const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;

/** Preset maneuver builders. `speed` targets are m/s unless noted. */
function presetStages(name: string, o: {
  speed?: number; hz?: number; dur?: number; hold?: number; steer?: number; follow?: boolean;
  cs?: number; // handbrake counter-steer value (sign test: −0.4 vs +0.4)
}): LabStage[] {
  const sp = o.speed ?? 45;
  switch (name) {
    case 'accel':
      return [{ c: { throttle: 1, follow: o.follow }, speed: o.speed ?? 60, max: 25 }];
    case 'sweep':
      return [
        { c: { throttle: 1 }, speed: sp, max: 20 },
        { c: { throttle: 0.6, steer: (t) => Math.sin(2 * Math.PI * (o.hz ?? 0.5) * t) }, t: o.dur ?? 8, max: (o.dur ?? 8) + 2 },
      ];
    case 'stepsteer':
      return [
        { c: { throttle: 1 }, speed: sp, max: 20 },
        { c: { throttle: 0.3, steer: o.steer ?? 1 }, t: o.hold ?? 0.6, max: 2 },
        { c: { steer: 0 }, t: 2, max: 3 },
      ];
    case 'handbrake':
      // Phase-3 drift test (DoD: "handbrake entry → catchable counter-steer
      // drift, not spin → reset"): straight-line accel → handbrake entry
      // (right turn-in) → counter-steer catch (opposite lock, partial
      // throttle) → settle with a decaying corrective steer. Entry speed sp
      // is m/s; the whole maneuver spans ~180 m so run it on the drag strip's
      // clean early zone (speed 22-28) or an open valley.
      return [
        { c: { throttle: 1 }, speed: sp, max: 20 },
        { c: { throttle: 0.15, steer: 1, handbrake: true }, t: 0.8, max: 1.2 },
        // Catch steer: + = into the rotation (lab A/B: both signs recover β,
        // but +0.4 kept the car in bounds on the 12 m strip; −0.4 exited).
        { c: { throttle: 0.5, steer: o.cs ?? 0.4 }, t: 1.2, max: 1.6 },
        { c: { throttle: 0.6, steer: (t) => (o.cs ?? 0.4) * 0.75 * Math.max(0, 1 - t / 1.5) }, t: 2, max: 2.4 },
      ];
    case 'seam':
      return [
        { c: { throttle: 1, follow: o.follow }, speed: sp, max: 20 },
        { c: { throttle: 1, follow: o.follow }, t: o.dur ?? 8, max: (o.dur ?? 8) + 2 },
      ];
    case 'hold':
      // follow-steered cruise: clean on-road stability + line-keeping baseline
      return [
        { c: { throttle: 1, follow: true }, speed: sp, max: 20 },
        { c: { throttle: 1, follow: true }, t: o.dur ?? 8, max: (o.dur ?? 8) + 2 },
      ];
    case 'grip':
      // grip ladder: follow-steer + increasing right bias, surfaces logged
      return [
        { c: { throttle: 1, follow: true }, speed: 35, max: 15 },
        { c: { throttle: 0.6, follow: true, bias: 0.25 }, t: 2.5, max: 3 },
        { c: { throttle: 0.6, follow: true, bias: 0.5 }, t: 2.5, max: 3 },
        { c: { throttle: 0.6, follow: true, bias: 0.75 }, t: 2.5, max: 3 },
        { c: { throttle: 0.6, follow: true, bias: 1 }, t: 2.5, max: 3 },
      ];
    case 'skidpad':
      return [{ c: { throttle: 0.5, steer: o.steer ?? 0.7 }, t: o.dur ?? 8, max: 10 }];
    case 'brake':
      return [
        { c: { throttle: 1 }, speed: sp, max: 20 },
        { c: { brake: 1 }, t: o.dur ?? 6, max: 8 },
      ];
    default:
      throw new Error(`unknown lab scenario '${name}' (accel|sweep|stepsteer|handbrake|seam|hold|grip|skidpad|brake)`);
  }
}

export class HandlingLab {
  /** True while the main-loop sim must stand down (manual runs own it). */
  hold = false;

  constructor(private readonly deps: LabDeps) {}

  /**
   * Pure-pursuit line keeper (diagnostics only): looks ahead along the spine,
   * steers toward the target point + tangent. Keeps scripted maneuvers on the
   * ribbon so vehicle numbers aren't contaminated by off-road terrain.
   * Sign check: steer +1 = right; latErr > 0 = target right of the body;
   * yawErr > 0 = road tangent left of the nose ⇒ steer must go negative.
   */
  private followSteer(): number {
    const v = this.deps.vehicle;
    const spine = this.deps.getSpine();
    const idx = v.sampleIndex;
    const n = spine.samples.length;
    const lv = v.chassis.linvel();
    const speed = Math.hypot(lv.x, lv.z);
    const la = Math.min(n - 1, idx + Math.round((12 + speed * 0.35) / spine.def.sampleSpacing));
    const s = spine.samples[la];
    const tr = v.chassis.translation();
    const q = v.chassis.rotation();
    _q.set(q.x, q.y, q.z, q.w);
    _fwd.set(0, 0, -1).applyQuaternion(_q);
    const yaw = Math.atan2(-_fwd.x, -_fwd.z);
    const dx = s.x - tr.x, dz = s.z - tr.z;
    const latErr = dx * Math.cos(yaw) - dz * Math.sin(yaw);
    const yawT = Math.atan2(-s.tx, -s.tz);
    let yawErr = yawT - yaw;
    while (yawErr > Math.PI) yawErr -= 2 * Math.PI;
    while (yawErr < -Math.PI) yawErr += 2 * Math.PI;
    return clamp(latErr * 0.06 - yawErr * 0.9, -1, 1);
  }

  /** Run a scripted preset synchronously; returns summary + events + trace. */
  go(
    name: string,
    opts: {
      speed?: number; hz?: number; dur?: number; hold?: number; steer?: number; cs?: number;
      follow?: boolean; knobs?: Partial<typeof KNOBS>; label?: string; full?: boolean;
    } = {},
  ): LabResult {
    const stages = presetStages(name, opts);
    const v = this.deps.vehicle;
    const body = v.chassis;
    const ctrl = v.controller;

    // A/B knob patch — restored in finally.
    const saved: [keyof typeof KNOBS, number][] = [];
    if (opts.knobs) {
      for (const k of Object.keys(opts.knobs) as (keyof typeof KNOBS)[]) {
        const val = opts.knobs[k];
        if (val === undefined) continue;
        saved.push([k, KNOBS[k]]);
        KNOBS[k] = val;
      }
    }

    this.hold = true;
    try {
      const spine = this.deps.getSpine();
      const ring = this.deps.getRing();
      v.reset(spine.def.spawnIndex);
      ring.setCarIndex(v.sampleIndex);
      for (let k = 0; k < 12; k++) ring.update(); // stream the spawn window
      const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: false };
      for (let i = 0; i < 90; i++) v.step(STEP, idle); // settle suspension

      const samples: LabSample[] = [];
      const events: LabEvent[] = [];
      const per = spine.samplesPerChunk();
      let prevVy = 0, prevX = 0, prevZ = 0, lastChunk = -1;
      let total = 0;
      let stripEnded = false; // BACKLOG #11: open spine finished at the boundary
      const t0 = body.translation();
      prevX = t0.x; prevZ = t0.z;

      for (const st of stages) {
        if (stripEnded) break; // BACKLOG #11: boundary reached — no further stages
        const capSteps = Math.ceil((st.max ?? 30) / STEP);
        let stT = 0;
        for (let i = 0; i < capSteps; i++) {
          let steer: number;
          if (st.c.follow) steer = clamp(this.followSteer() + (st.c.bias ?? 0), -1, 1);
          else if (typeof st.c.steer === 'function') steer = st.c.steer(stT);
          else steer = st.c.steer ?? 0;
          const c: Controls = {
            throttle: st.c.throttle ?? 0,
            brake: st.c.brake ?? 0,
            steer,
            handbrake: st.c.handbrake ?? false,
          };
          v.step(STEP, c);
          ring.setCarIndex(v.sampleIndex);
          ring.update();
          total += STEP; stT += STEP;

          // ── sample ──
          const tr = body.translation();
          const q = body.rotation();
          _q.set(q.x, q.y, q.z, q.w);
          _fwd.set(0, 0, -1).applyQuaternion(_q);
          _right.set(1, 0, 0).applyQuaternion(_q);
          _up.set(0, 1, 0).applyQuaternion(_q);
          const lv = body.linvel();
          const av = body.angvel();
          const vLong = lv.x * _fwd.x + lv.y * _fwd.y + lv.z * _fwd.z;
          const vLat = lv.x * _right.x + lv.z * _right.z;
          const vyAcc = (lv.y - prevVy) / STEP;
          const beta = Math.atan2(vLat, Math.max(Math.abs(vLong), 0.5));
          const latG = (vLong * av.y) / 9.81;
          const roll = Math.asin(clamp(_right.y, -1, 1));
          const pitch = Math.asin(clamp(_fwd.y, -1, 1));
          let contacts = 0;
          const susp: number[] = [], force: number[] = [];
          for (let wi = 0; wi < 4; wi++) {
            if (ctrl.wheelIsInContact(wi)) contacts++;
            susp.push(ctrl.wheelSuspensionLength(wi) ?? KNOBS.rest);
            force.push(ctrl.wheelSuspensionForce(wi) ?? 0);
          }
          const idx = v.sampleIndex;
          const chunk = Math.floor(idx / per);
          const smp = spine.samples[Math.min(idx, spine.samples.length - 1)];
          const lat = (tr.x - smp.x) * smp.sx + (tr.z - smp.z) * smp.sz;

          // BACKLOG #11: on an OPEN spine (drag strip) the open-loop sweep
          // leaves the 12 m ribbon at pace and can run past the last built
          // sample into the void (free-fall + reset event — lab hygiene, not
          // gameplay: drag races end at the strip). End the stage at the
          // boundary instead, with a 15 m margin so the chassis never
          // overhangs the last chunk.
          if (!spine.def.closed
            && idx >= spine.samples.length - 1 - Math.round(15 / spine.def.sampleSpacing)) {
            if (!stripEnded) {
              stripEnded = true;
              events.push({
                kind: 'stripEnd', t: +total.toFixed(2), v: +vLong.toFixed(1),
                extra: { idx, lat: +lat.toFixed(2) },
              });
            }
            prevVy = lv.y; prevX = tr.x; prevZ = tr.z;
            break;
          }

          samples.push({
            t: +total.toFixed(3), v: +vLong.toFixed(2), vLat: +vLat.toFixed(2),
            yaw: +av.y.toFixed(3), beta: +beta.toFixed(3), latG: +latG.toFixed(3),
            vyAcc: +vyAcc.toFixed(1), roll: +roll.toFixed(3), pitch: +pitch.toFixed(3),
            upY: +_up.y.toFixed(3), y: +tr.y.toFixed(2),
            x: +tr.x.toFixed(1), z: +tr.z.toFixed(1), idx, lat: +lat.toFixed(2), contacts,
            susp: susp.map((s) => +s.toFixed(3)), force: force.map((f) => Math.round(f)),
            surf: v.wheelSurface.join(','),
            thr: c.throttle, brk: c.brake, str: c.steer,
            strA: +(ctrl.wheelSteering(0) ?? 0).toFixed(3), hb: c.handbrake ? 1 : 0,
          });

          // ── events ──
          const jump = Math.hypot(tr.x - prevX, tr.z - prevZ);
          if (jump > 4) {
            events.push({ kind: 'reset', t: +total.toFixed(2), v: +vLong.toFixed(1), extra: { jump } });
          }
          if (events.length < 200) {
            if (_up.y < 0.1 && samples.length > 1) {
              const prev = samples[samples.length - 2];
              if (prev.upY >= 0.1) {
                events.push({ kind: 'flip', t: +total.toFixed(2), v: +vLong.toFixed(1), extra: {} });
              }
            }
            if (Math.abs(vyAcc) > 12) {
              events.push({
                kind: 'kick', t: +total.toFixed(2), v: +vLong.toFixed(1),
                extra: { vyAcc: +vyAcc.toFixed(1), chunkOff: idx % per, y: +tr.y.toFixed(2) },
              });
            }
            if (chunk !== lastChunk) {
              if (lastChunk >= 0) {
                events.push({
                  kind: 'boundary', t: +total.toFixed(2), v: +vLong.toFixed(1),
                  extra: { chunk, vyAcc: +vyAcc.toFixed(1) },
                });
              }
              lastChunk = chunk;
            }
          }

          prevVy = lv.y; prevX = tr.x; prevZ = tr.z;

          if (st.t !== undefined && stT >= st.t - 1e-9) break;
          if (st.speed !== undefined && Math.abs(vLong) >= st.speed) break;
          if (i === capSteps - 1) break;
        }
      }

      return {
        label: opts.label ?? name,
        knobs: { ...KNOBS },
        simTime: +total.toFixed(2),
        steps: samples.length,
        summary: summarize(samples, events),
        events: events.slice(0, 80),
        samples: opts.full ? samples : samples.filter((_, i) => i % 6 === 0),
      };
    } finally {
      for (const [k, val] of saved) KNOBS[k] = val;
      this.hold = false;
    }
  }
}

function summarize(samples: LabSample[], events: LabEvent[]): Record<string, number | string | null> {
  let vMax = 0, t100: number | null = null, t200: number | null = null;
  let latGPeak = 0, betaPeak = 0, rollPeak = 0, pitchPeak = 0, vyPeak = 0;
  let airSteps = 0, airMax = 0, airRun = 0;
  let suspMin = Infinity, suspMax = -Infinity;
  let brakeDist = 0, brakeStartV = 0, braking = false, everBraked = false;
  let firstFailT: number | null = null;
  let gripCeiling = 0, latGPeakSurf = '';
  let latPeak = 0, latSum = 0, latN = 0;
  const resets = events.filter((e) => e.kind === 'reset').length;
  const flips = events.filter((e) => e.kind === 'flip').length;
  const kicks = events.filter((e) => e.kind === 'kick').length;
  for (const e of events) {
    if (e.kind === 'reset' || e.kind === 'flip') { firstFailT = e.t; break; }
  }
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const sp = Math.abs(s.v);
    if (sp > vMax) vMax = sp;
    if (t100 === null && sp * 3.6 >= 100) t100 = s.t;
    if (t200 === null && sp * 3.6 >= 200) t200 = s.t;
    if (Math.abs(s.latG) > Math.abs(latGPeak)) { latGPeak = s.latG; latGPeakSurf = s.surf; }
    if (s.t >= 3) { const a = Math.abs(s.lat); if (a > latPeak) latPeak = a; latSum += a; latN++; }
    if (Math.abs(s.beta) > Math.abs(betaPeak)) betaPeak = Math.abs(s.beta);
    if (Math.abs(s.roll) > Math.abs(rollPeak)) rollPeak = Math.abs(s.roll);
    if (Math.abs(s.pitch) > Math.abs(pitchPeak)) pitchPeak = Math.abs(s.pitch);
    if (Math.abs(s.vyAcc) > vyPeak) vyPeak = Math.abs(s.vyAcc);
    if (s.contacts === 0) { airSteps++; airRun += STEP; if (airRun > airMax) airMax = airRun; }
    else airRun = 0;
    for (const sl of s.susp) { if (sl < suspMin) suspMin = sl; if (sl > suspMax) suspMax = sl; }
    // grip ceiling: lateral g while planted and before the first failure
    if (s.contacts === 4 && s.upY > 0.9 && (firstFailT === null || s.t < firstFailT)) {
      if (Math.abs(s.latG) > gripCeiling) gripCeiling = Math.abs(s.latG);
    }
    // brake distance from first hard brake above 10 m/s
    if (!braking && s.brk > 0.5 && sp > 10) { braking = true; everBraked = true; brakeDist = 0; brakeStartV = sp; }
    if (braking) {
      brakeDist += sp * STEP;
      if (sp < 1) braking = false;
    }
  }
  const end = samples.length ? samples[samples.length - 1] : null;
  return {
    vMaxKmh: +(vMax * 3.6).toFixed(1),
    t0to100: t100 === null ? null : +t100.toFixed(2),
    t0to200: t200 === null ? null : +t200.toFixed(2),
    latGPeak: +Math.abs(latGPeak).toFixed(2),
    betaPeakDeg: +(Math.abs(betaPeak) * 180 / Math.PI).toFixed(1),
    rollPeakDeg: +(Math.abs(rollPeak) * 180 / Math.PI).toFixed(1),
    pitchPeakDeg: +(Math.abs(pitchPeak) * 180 / Math.PI).toFixed(1),
    vyAccPeak: +vyPeak.toFixed(1),
    airSteps, airMaxS: +airMax.toFixed(2),
    suspMin: suspMin === Infinity ? null : +suspMin.toFixed(3),
    suspMax: suspMax === -Infinity ? null : +suspMax.toFixed(3),
    gripCeilingLatG: +gripCeiling.toFixed(2),
    latGPeakSurf,
    latPeakM: +latPeak.toFixed(2),
    latMeanM: latN ? +(latSum / latN).toFixed(2) : null,
    brakeDistM: !everBraked || braking ? null : +brakeDist.toFixed(1),
    brakeFromKmh: !everBraked ? null : +(brakeStartV * 3.6).toFixed(1),
    resets, flips, kicks,
    endV: end ? +end.v.toFixed(1) : null,
  };
}
