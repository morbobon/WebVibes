import * as THREE from 'three';
import type { TrackSpine } from '../world/track';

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

const RIVAL_COLORS = [0x2e86de, 0xf6b93b, 0x00cec9, 0xe17055, 0xa29bfe];
export const RIVAL_NAMES = ['VIPSER', 'HORNET', 'KESTREL', 'BANSHI', 'RAZOR'];

export type RivalPersonality = 'aggressive' | 'steady' | 'erratic';

// Feel: rivals corner-brake to ~half pace and stretch on straights; the
// rubber band (±RUBBER) keeps a 3–7 car field within a couple of seconds.
const BASE_SPEED = 46;      // m/s target on the straight (~165 km/h)
const MIN_SPEED = 20;       // m/s through the tightest corner
const CURV_K = 900;         // speed loss per |curvature|
const LOOKAHEAD = 26;       // m of spline scanned for the binding curvature
const ACCEL = 14;           // m/s² toward target
const RUBBER = 0.10;        // ±10% speed band vs the player gap
const RUBBER_RANGE = 120;   // m over which the band saturates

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
      this.rivals.push({
        name: RIVAL_NAMES[i % RIVAL_NAMES.length],
        color: RIVAL_COLORS[i % RIVAL_COLORS.length],
        personality: personalities?.[i % personalities.length] ?? 'steady',
        phase: i * 2.13,
        s: 0, lateral: 0, lateralTarget: 0, speed: 0, wheelSpin: 0,
        finished: false,
      });
    }
  }

  /** Standing grid: everyone on the start line, lateral stagger (fair sprint). */
  reset(startArc: number): void {
    const stagger = [2.6, -2.6, 4.8, -4.8, 6.0];
    this.rivals.forEach((r, i) => {
      r.s = startArc;
      r.lateral = stagger[i % stagger.length];
      r.lateralTarget = r.lateral;
      r.speed = 0;
      r.wheelSpin = 0;
      r.finished = false;
      this.place(r, i);
    });
    this.flush();
  }

  /** Binding |curvature| over the lookahead window, from the arc position. */
  private curvatureAhead(s: number): number {
    const idx = this.arcToIndex(s);
    const n = this.spine.samples.length;
    let maxK = 0;
    const steps = 5;
    for (let k = 0; k <= steps; k++) {
      const i = Math.min(n - 1, idx + Math.round((LOOKAHEAD * k / steps) / this.spine.def.sampleSpacing));
      maxK = Math.max(maxK, Math.abs(this.spine.samples[i].curvature));
    }
    return maxK;
  }

  private arcToIndex(s: number): number {
    const n = this.spine.samples.length;
    return THREE.MathUtils.clamp(Math.round(s / this.spine.def.sampleSpacing), 0, n - 1);
  }

  update(dt: number, playerArc: number, playerSpeed: number, racing: boolean): void {
    if (!racing) return; // standing grid until GO (reset() already placed us)
    const trackLength = this.spine.length;
    const accel = ACCEL * this.difficulty;
    for (let idx = 0; idx < this.rivals.length; idx++) {
      const r = this.rivals[idx];
      if (r.finished) { r.speed *= 0.96; r.s = Math.min(trackLength, r.s + r.speed * dt); this.place(r, idx); continue; }

      // Target speed from the corner ahead, rubber-banded toward the player.
      const k = this.curvatureAhead(r.s);
      let target = THREE.MathUtils.clamp(BASE_SPEED - k * CURV_K, MIN_SPEED, BASE_SPEED);
      const gap = playerArc - r.s; // + = rival behind the player
      let band = THREE.MathUtils.clamp(gap / RUBBER_RANGE, -1, 1) * RUBBER;
      // Personalities (TDD §6.2): aggressive presses the band hard from behind;
      // erratic adds a deterministic speed wobble and wanders wider; steady is
      // the plain rubber band.
      if (r.personality === 'aggressive') {
        if (gap > 0) band *= 1.7;
        target *= 1.05;
      } else if (r.personality === 'erratic') {
        r.phase += dt * 1.9;
        target *= 1 + 0.13 * Math.sin(r.phase * 2.3);
      }
      target = THREE.MathUtils.clamp(target * (1 + band) * this.difficulty, MIN_SPEED, BASE_SPEED * 1.15);
      // A rival well ahead eases so the pack bunches; one behind presses.
      r.speed += THREE.MathUtils.clamp(target - r.speed, -accel * dt, accel * dt);
      r.s += r.speed * dt;

      // Gentle lane changes to avoid stacking; bias away from other rivals.
      const wander = r.personality === 'aggressive' ? 0.30 : r.personality === 'erratic' ? 0.22 : 0.15;
      const span = r.personality === 'erratic' ? 4.5 : 3.0;
      if (Math.random() < dt * wander) {
        r.lateralTarget = THREE.MathUtils.clamp(r.lateralTarget + (Math.random() - 0.5) * span, -3.4, 3.4);
      }
      for (const o of this.rivals) {
        if (o === r) continue;
        const dS = o.s - r.s;
        if (Math.abs(dS) < 6 && Math.abs(o.lateral - r.lateral) < 1.6) {
          r.lateralTarget = THREE.MathUtils.clamp(
            r.lateral + (r.lateral <= o.lateral ? -1.8 : 1.8), -3.6, 3.6);
        }
      }
      r.lateral += THREE.MathUtils.clamp(r.lateralTarget - r.lateral, -2.2 * dt, 2.2 * dt);

      if (r.s >= trackLength - 6) { r.finished = true; r.s = trackLength - 6; }
      r.wheelSpin -= (r.speed * dt) / 0.33;
      this.place(r, idx);
    }
    this.flush();
    void playerSpeed;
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
