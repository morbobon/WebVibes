import * as THREE from 'three';
import type { TrackSpine } from '../world/track';
import { mulberry32 } from '../world/terrain';

// TDD §5.2 / §6 — Quick Race AI rivals. Kinematic cars that ride the spline at
// a curvature-scaled target speed with ±rubber-banding toward the player, so a
// solo race stays close without physics cheats. No rigid bodies: rivals are
// visual + progress-only (the race director orders them by distance), which
// keeps the sim stable and the draw cost tiny. A soft lateral separation keeps
// them from stacking on the same line.
//
// Week 9 (TDD §6.2 Championship): each rival carries a personality —
// aggressive / steady / erratic — and the fleet a difficulty multiplier that
// scales per round, so a season can ramp without rewriting the AI core.
//
// Week 10 (TDD §3.9 instancing audit): the whole field draws as three
// InstancedMeshes (body / cabin / wheels) instead of seven meshes per rival —
// bodies carry a per-instance colour, wheels bake yaw × spin into matrices.
// All matrix math runs through module-level scratch objects: zero per-frame
// allocations, same contract as the rest of the house.
//
// ROAD & CIRCUIT batch: on CLOSED circuits rivals never park at a finish
// line — arc positions wrap modulo trackLength, the rubber-band gap and the
// stacking probe wrap the short way round the loop, and the curvature
// lookahead wraps modulo the unique sample count (the seam is just another
// corner). Grid stagger and racing-line clamps derive from roadWidth/2
// (fractions of the old 12 m ribbon's half-width), never hardcoded metres.

const RIVAL_COLORS = [0x2e86de, 0xf6b93b, 0x00cec9, 0xe17055, 0xa29bfe];
export const RIVAL_NAMES = ['VIPSER', 'HORNET', 'KESTREL', 'BANSHI', 'RAZOR'];

export type RivalPersonality = 'aggressive' | 'steady' | 'erratic';

// Feel: rivals corner-brake to ~half pace and stretch on straights; the
// rubber band keeps a 3–7 car field within a couple of seconds.
//
// Phase 4 (Road to AAA): humanization — operator feedback "opponents are
// very unnatural and impossible to catch". Per-rival skill (personality +
// seeded jitter), logged pace mistakes (late brakes / wide lines), staggered
// launch reactions, back-off when the player closes, and an honest ±5% band
// (was ±10% with an aggressive ×1.7 = +17% snap-back: uncatchable and
// teleport-y). All randomness is seeded per rival → deterministic replays.
const BASE_SPEED = 46;      // m/s target on the straight (~165 km/h)
const MIN_SPEED = 20;       // m/s through the tightest corner
const CURV_K = 900;         // speed loss per |curvature|
const LOOKAHEAD = 26;       // m of spline scanned for the binding curvature
const ACCEL = 14;           // m/s² toward target
const RUBBER = 0.05;        // one-sided: ≤0, brake-side only (DoD ceiling ±5%)
const RUBBER_RANGE = 120;   // m over which the band saturates

/** Personality → pace + mistake profile (per-rival seeded jitter on top). */
const PERSONALITY: Record<RivalPersonality, { skill: number; errRate: number; errMag: number }> = {
  // Aggressive: fastest personality, but lab-tuned ≤ clean-ideal pace — at
  // 1.045 the top rival beat a mistake-free ideal drive by 0.07-0.13 s on
  // bay/desert/highland (DoD "a clean drive wins" failed; the old
  // uncatchable-feel complaint reborn). Even 1.015 left bay +0.12 / city
  // +0.02 against the clean reference (1.5% ≈ 0.9 s over 58 s outruns the
  // mistake+reaction payback). 1.005 keeps it quickest-per-personality with
  // its high errRate (0.18) paying the difference back.
  aggressive: { skill: 1.005, errRate: 0.18, errMag: 0.1 },
  steady: { skill: 0.99, errRate: 0.10, errMag: 0.07 },      // the reference pace
  erratic: { skill: 0.955, errRate: 0.26, errMag: 0.13 },     // slow, mistake-prone
};

/** An active human mistake (phase 4): scrubs pace for its duration. */
interface Mistake { kind: 'brakeLate' | 'wide'; t: number; mag: number; dir: number }

interface Rival {
  name: string;
  color: number;
  personality: RivalPersonality;
  /** Erratic wobble phase (per-rival offset so the field doesn't pulse in unison). */
  phase: number;
  s: number;          // arc position (m) along the spine
  lateral: number;    // signed racing-line offset (m)
  lateralTarget: number;
  speed: number;
  /** Accumulated wheel rotation (rad); baked into the wheel instance matrices. */
  wheelSpin: number;
  finished: boolean;
  // ── phase 4: humanization ──
  rnd: () => number;  // seeded per rival: mistakes + lane changes, replayable
  skill: number;      // pace multiplier (personality × seeded jitter)
  mistake: Mistake | null;
  mistakeCd: number;  // s until the next mistake roll is allowed
  reaction: number;   // launch reaction delay (s) — staggered off the line
  band: number;       // last applied band factor (evidence stats)
  bandPeak: number;   // most-negative band seen this race (DoD proof)
  errors: { t: number; kind: string; mag: number }[]; // logged pace mistakes (DoD)
}

// ── shared geometry + material (module-level, teardown-safe) ────────────────
let rivalBodyGeo: THREE.BufferGeometry | null = null;
let rivalCabinGeo: THREE.BufferGeometry | null = null;
let rivalWheelGeo: THREE.BufferGeometry | null = null;
const rivalDarkMat = new THREE.MeshStandardMaterial({ color: 0x14181f, metalness: 0.2, roughness: 0.8 });
rivalDarkMat.userData.shared = true;
function geos() {
  if (!rivalBodyGeo) {
    rivalBodyGeo = new THREE.BoxGeometry(1.8, 0.46, 4.2);
    rivalCabinGeo = new THREE.BoxGeometry(1.5, 0.4, 1.9);
    rivalWheelGeo = new THREE.CylinderGeometry(0.33, 0.33, 0.26, 12).rotateZ(Math.PI / 2);
    for (const g of [rivalBodyGeo, rivalCabinGeo, rivalWheelGeo]) g.userData.shared = true;
  }
  return { body: rivalBodyGeo!, cabin: rivalCabinGeo!, wheel: rivalWheelGeo! };
}

// Per-frame scratch: matrices/quaternures/vectors reused by place(). Never
// allocate in the render path (house rule).
const _m = new THREE.Matrix4();
const _qBase = new THREE.Quaternion();
const _qSpin = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _off = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);
const _xAxis = new THREE.Vector3(1, 0, 0);
const _col = new THREE.Color();
const WHEEL_OFFSETS: readonly (readonly [number, number])[] =
  [[-0.82, -1.3], [0.82, -1.3], [-0.82, 1.3], [0.82, 1.3]];
const CABIN_OFFSET = new THREE.Vector3(0, 0.92, 0.2);

export class RivalFleet {
  readonly rivals: Rival[] = [];
  private readonly scene: THREE.Scene;
  private readonly spine: TrackSpine;
  /** Season difficulty multiplier (TDD §6.2): scales target pace + accel. */
  private readonly difficulty: number;
  /** Race clock (s) — timestamps the mistake log. */
  private clock = 0;
  /** First racing frame seen → seed the launch reactions (phase 4). */
  private started = false;
  private readonly bodyMat: THREE.MeshStandardMaterial;
  private readonly bodyInst: THREE.InstancedMesh;
  private readonly cabinInst: THREE.InstancedMesh;
  private readonly wheelInst: THREE.InstancedMesh;

  constructor(
    scene: THREE.Scene, spine: TrackSpine, count: number,
    personalities?: RivalPersonality[], difficulty = 1,
  ) {
    this.scene = scene;
    this.spine = spine;
    this.difficulty = difficulty;
    const g = geos();

    // White base + per-instance colour: one material for every body.
    this.bodyMat = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.5, roughness: 0.35 });
    this.bodyMat.userData.shared = false; // fleet-owned; dispose() owns it
    this.bodyInst = new THREE.InstancedMesh(g.body, this.bodyMat, count);
    this.cabinInst = new THREE.InstancedMesh(g.cabin, rivalDarkMat, count);
    this.wheelInst = new THREE.InstancedMesh(g.wheel, rivalDarkMat, count * 4);
    for (const inst of [this.bodyInst, this.cabinInst, this.wheelInst]) {
      inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      inst.frustumCulled = false; // instances move every frame; bounds go stale
    }
    this.bodyInst.castShadow = true;
    for (let i = 0; i < count; i++) this.bodyInst.setColorAt(i, _col.setHex(RIVAL_COLORS[i % RIVAL_COLORS.length]));
    if (this.bodyInst.instanceColor) this.bodyInst.instanceColor.needsUpdate = true;
    scene.add(this.bodyInst, this.cabinInst, this.wheelInst);

    for (let i = 0; i < count; i++) {
      const personality = personalities?.[i % personalities.length] ?? 'steady';
      const rnd = mulberry32(this.spine.def.seed + i * 7919 + 104729);
      this.rivals.push({
        name: RIVAL_NAMES[i % RIVAL_NAMES.length],
        color: RIVAL_COLORS[i % RIVAL_COLORS.length],
        personality,
        phase: i * 2.13,
        s: 0, lateral: 0, lateralTarget: 0, speed: 0, wheelSpin: 0,
        finished: false,
        rnd,
        // Phase 4: skill capped at 1.0 — the clean-ideal drive is the pace
        // CEILING. Uncapped, jitter could push a rival to 1.020 (lab: bay
        // VIPSER 1.016 won by 0.42 s against a mistake-free reference). With
        // the cap no rival can out-pace a clean drive, so a clean drive wins
        // by at least the rivals' launch-reaction deficit (0.12-0.67 s),
        // whatever the mistake rolls do. Personality still differentiates
        // below the cap (aggressive rides it, erratic sits far under).
        skill: Math.min(1, PERSONALITY[personality].skill * (0.985 + rnd() * 0.03)),
        mistake: null, mistakeCd: 2 + rnd() * 4,
        reaction: 0, band: 0, bandPeak: 0, errors: [],
      });
    }
  }

  /** Standing grid: everyone on the start line, lateral stagger (fair sprint).
   *  Stagger fractions of roadWidth/2 — the old hardcoded metres ([2.6, −2.6,
   *  4.8, −4.8, 6.0] on the 12 m ribbon) scale with the wider circuits. */
  reset(startArc: number): void {
    const half = this.spine.def.roadWidth / 2;
    const stagger = [0.43 * half, -0.43 * half, 0.8 * half, -0.8 * half, 1.0 * half];
    this.started = false;
    this.clock = 0;
    this.rivals.forEach((r, i) => {
      r.s = startArc;
      r.lateral = stagger[i % stagger.length];
      r.lateralTarget = r.lateral;
      r.speed = 0;
      r.wheelSpin = 0;
      r.finished = false;
      r.mistake = null;
      r.mistakeCd = 2 + r.rnd() * 4;
      r.reaction = 0;
      r.band = 0;
      r.bandPeak = 0;
      r.errors.length = 0;
      this.place(r, i);
    });
    this.flush();
  }

  /** Binding |curvature| over the lookahead window, from the arc position.
   *  Closed spines wrap the window modulo the unique count (the seam is just
   *  another corner); open spines clamp at the last sample. */
  private curvatureAhead(s: number): number {
    const idx = this.arcToIndex(s);
    const closed = this.spine.def.closed;
    const nu = this.spine.uniqueCount;
    const n = this.spine.samples.length;
    let maxK = 0;
    const steps = 5;
    for (let k = 0; k <= steps; k++) {
      const step = Math.round((LOOKAHEAD * k / steps) / this.spine.def.sampleSpacing);
      const i = closed ? ((idx + step) % nu + nu) % nu : Math.min(n - 1, idx + step);
      maxK = Math.max(maxK, Math.abs(this.spine.samples[i].curvature));
    }
    return maxK;
  }

  private arcToIndex(s: number): number {
    const n = this.spine.samples.length;
    return THREE.MathUtils.clamp(Math.round(s / this.spine.def.sampleSpacing), 0, n - 1);
  }

  /** Signed arc distance a→b wrapped to (−L/2, L/2] (closed spines only). */
  private wrapGap(d: number): number {
    const L = this.spine.length;
    if (d <= -L / 2) return d + L;
    if (d > L / 2) return d - L;
    return d;
  }

  update(dt: number, playerArc: number, playerSpeed: number, racing: boolean): void {
    if (!racing) return; // standing grid until GO (reset() already placed us)
    if (!this.started) {
      // Phase 4: staggered launch reactions — humans don't all hit GO together.
      this.started = true;
      for (const r of this.rivals) r.reaction = 0.12 + r.rnd() * 0.55;
    }
    this.clock += dt;
    const trackLength = this.spine.length;
    const closed = this.spine.def.closed;
    // Racing-line clamps as fractions of roadWidth/2 (the old ±3.4/±3.6 m
    // were the 12 m ribbon's numbers; 0.567/0.6 scale them onto 16–18 m).
    const softClamp = (this.spine.def.roadWidth / 2) * 0.567;
    const hardClamp = (this.spine.def.roadWidth / 2) * 0.6;
    const accel = ACCEL * this.difficulty;
    for (let idx = 0; idx < this.rivals.length; idx++) {
      const r = this.rivals[idx];
      if (r.finished) { r.speed *= 0.96; r.s = Math.min(trackLength, r.s + r.speed * dt); this.place(r, idx); continue; }

      // Phase 4: launch-reaction countdown — the rival sits on the tacho.
      if (r.reaction > 0) { r.reaction -= dt; this.place(r, idx); continue; }

      // Target speed from the corner ahead, rubber-banded toward the player.
      const k = this.curvatureAhead(r.s);
      let target = THREE.MathUtils.clamp(BASE_SPEED - k * CURV_K, MIN_SPEED, BASE_SPEED);
      // + = rival behind the player. Closed spines measure the SHORT way round
      // the loop, so a rival half a lap ahead reads as behind (and bands).
      const gap = closed ? this.wrapGap(playerArc - r.s) : playerArc - r.s;
      // Phase 4: ONE-SIDED band. Rivals AHEAD of the player hold back
      // (negative band → the field stays catchable — the operator's
      // "impossible to catch" complaint). Rivals behind get NO boost: the
      // old symmetric ±band let a trailing rival run at ~0.99×1.05 ≈
      // clean-pace +5% and out-finish a clean drive (lab: bay/city losses
      // with the band as the only difference). DoD: "a clean drive wins;
      // band ≤ ±5%" — used range [−5%, 0].
      const band = -THREE.MathUtils.clamp(-gap / RUBBER_RANGE, 0, 1) * RUBBER;
      r.band = band;
      if (band < r.bandPeak) r.bandPeak = band;
      target *= r.skill;
      // Personalities (TDD §6.2): erratic adds a deterministic speed wobble
      // and wanders wider (zero-mean sine — averages out to its skill pace).
      if (r.personality === 'erratic') {
        r.phase += dt * 1.9;
        target *= 1 + 0.13 * Math.sin(r.phase * 2.3);
      }

      // Phase 4: mistakes. Cooldown-gated Poisson roll (seeded, replayable);
      // the active mistake scrubs pace for its duration and lands in the
      // evidence log (DoD: "rivals make logged pace mistakes").
      if (r.mistake) {
        const m = r.mistake;
        m.t -= dt;
        if (m.kind === 'brakeLate') {
          // Two phases: carries entry speed too high for 0.4 s (and drifts
          // wide), then pays for it with a correction scrub. A mistake must
          // COST pace (DoD) — the one-phase +mag version was a pure gain
          // (+mag·v·1.2 s ≈ +3.7 m) and let mistake-logged rivals
          // out-finish a clean drive (bay/city/desert/highland lab runs).
          target *= m.t > 1.0 ? 1 + m.mag : 1 - m.mag * 1.6;
          if (m.t <= 1.0 && m.dir !== 0) {
            r.lateralTarget = THREE.MathUtils.clamp(
              r.lateralTarget + m.dir * (1.2 + m.mag * 6), -hardClamp, hardClamp);
            m.dir = 0; // push once
          }
        }
        if (m.t <= 0) { r.mistake = null; r.mistakeCd = 3 + r.rnd() * 5; }
      } else if ((r.mistakeCd -= dt) <= 0 && r.rnd() < PERSONALITY[r.personality].errRate * dt) {
        const kind = r.rnd() < 0.5 ? 'brakeLate' : 'wide';
        const mag = PERSONALITY[r.personality].errMag * (0.7 + r.rnd() * 0.6);
        r.mistake = {
          kind, mag,
          t: kind === 'brakeLate' ? 1.4 : 1.8,
          dir: kind === 'brakeLate' ? (r.rnd() < 0.5 ? -1 : 1) : 0,
        };
        r.errors.push({ t: +this.clock.toFixed(2), kind, mag: +mag.toFixed(3) });
        if (kind === 'wide') {
          // Drifts wide: pushes the line out, scrubs speed, then the
          // lane-change smoothing below pulls it back. Scrub 0.45→0.85
          // (lab: at 0.45 bay's VIPSER won WITH 7 wide mistakes logged —
          // the scrub was too weak to cost real time).
          const dir = r.rnd() < 0.5 ? -1 : 1;
          r.lateralTarget = THREE.MathUtils.clamp(r.lateralTarget + dir * (1.6 + mag * 8), -hardClamp, hardClamp);
          target *= 1 - mag * 0.85;
        }
      }

      target = THREE.MathUtils.clamp(target * (1 + band) * this.difficulty, MIN_SPEED, BASE_SPEED * 1.15);
      // A rival well ahead eases so the pack bunches; one behind presses.
      r.speed += THREE.MathUtils.clamp(target - r.speed, -accel * dt, accel * dt);
      r.s += r.speed * dt;

      // Gentle lane changes to avoid stacking; bias away from other rivals.
      // Seeded (r.rnd, phase 4) so replays stay deterministic.
      const wander = r.personality === 'aggressive' ? 0.30 : r.personality === 'erratic' ? 0.22 : 0.15;
      const span = r.personality === 'erratic' ? 4.5 : 3.0;
      if (r.rnd() < dt * wander) {
        r.lateralTarget = THREE.MathUtils.clamp(r.lateralTarget + (r.rnd() - 0.5) * span, -softClamp, softClamp);
      }
      for (const o of this.rivals) {
        if (o === r) continue;
        const dS = closed ? this.wrapGap(o.s - r.s) : o.s - r.s;
        if (Math.abs(dS) < 6 && Math.abs(o.lateral - r.lateral) < 1.6) {
          r.lateralTarget = THREE.MathUtils.clamp(
            r.lateral + (r.lateral <= o.lateral ? -1.8 : 1.8), -hardClamp, hardClamp);
        }
      }
      r.lateral += THREE.MathUtils.clamp(r.lateralTarget - r.lateral, -2.2 * dt, 2.2 * dt);

      if (closed) {
        // Lap circuit: no park-at-finish — the arc wraps and the race director
        // accrues laps from total distance (race.ts).
        r.s %= trackLength;
        if (r.s < 0) r.s += trackLength;
      } else if (r.s >= trackLength - 6) { r.finished = true; r.s = trackLength - 6; }
      r.wheelSpin -= (r.speed * dt) / 0.33;
      this.place(r, idx);
    }
    this.flush();
    void playerSpeed;
  }

  /**
   * Phase-4 DoD evidence: per-rival skill, last applied band factor, and the
   * logged pace mistakes (time / kind / magnitude). Read from the console or
   * the lab after a race — "rivals make logged pace mistakes; a clean drive
   * wins; band ≤ ±5%" is verified against this, not against feel.
   */
  evidence(): { name: string; skill: number; band: number; bandPeak: number;
                errors: { t: number; kind: string; mag: number }[] }[] {
    return this.rivals.map((r) => ({
      name: r.name, skill: +r.skill.toFixed(3), band: +r.band.toFixed(3),
      bandPeak: +r.bandPeak.toFixed(3), errors: r.errors,
    }));
  }

  /**
   * Snap rival #idx onto the banked ribbon at its arc + lateral, writing the
   * three instance matrices (body, cabin, 4 wheels with yaw × spin).
   */
  private place(r: Rival, idx: number): void {
    const s = this.spine.samples[this.arcToIndex(r.s)];
    const x = s.x + s.sx * r.lateral;
    const z = s.z + s.sz * r.lateral;
    const y = 0.02 + Math.sin(s.bank) * r.lateral;
    _qBase.setFromAxisAngle(_up, Math.atan2(-s.tx, -s.tz));

    _p.set(x, y, z);
    _m.compose(_p, _qBase, _one);
    this.bodyInst.setMatrixAt(idx, _m);

    _off.copy(CABIN_OFFSET).applyQuaternion(_qBase);
    _p.set(x + _off.x, y + _off.y, z + _off.z);
    _m.compose(_p, _qBase, _one);
    this.cabinInst.setMatrixAt(idx, _m);

    _qSpin.setFromAxisAngle(_xAxis, r.wheelSpin);
    _qSpin.premultiply(_qBase); // yaw, then spin about the (yawed) axle
    for (let w = 0; w < 4; w++) {
      const [wx, wz] = WHEEL_OFFSETS[w];
      _off.set(wx, 0.33, wz).applyQuaternion(_qBase);
      _p.set(x + _off.x, y + _off.y, z + _off.z);
      _m.compose(_p, _qSpin, _one);
      this.wheelInst.setMatrixAt(idx * 4 + w, _m);
    }
  }

  /** Upload this frame's instance matrices once, after all writes. */
  private flush(): void {
    this.bodyInst.instanceMatrix.needsUpdate = true;
    this.cabinInst.instanceMatrix.needsUpdate = true;
    this.wheelInst.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.scene.remove(this.bodyInst, this.cabinInst, this.wheelInst);
    this.bodyInst.dispose();
    this.cabinInst.dispose();
    this.wheelInst.dispose();
    this.bodyMat.dispose(); // fleet-owned; geometry + dark material are shared
    this.rivals.length = 0;
  }
}
