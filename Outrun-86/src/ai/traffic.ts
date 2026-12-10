import * as THREE from 'three';
import type { TrackSpine } from '../world/track';

// TDD §5.2 / Week 6 — civilian traffic + light phases for City Lights.
// Civvies are kinematic visual cars riding spline lanes at city speed; a
// synchronized light grid (green → yellow → red) sits along the route and
// civvies brake to a stop before a red. Kinematic-only (no rigid bodies):
// they are atmosphere + obstacle-flavour, not physics actors, which keeps the
// sim stable and the cost trivial. A soft car-follow gap stops pile-ups.
//
// Week 10 (TDD §3.9 instancing audit): the fleet used to be ~6 meshes per
// civvy + 5 per intersection (~130 draw calls on City Lights). Everything now
// draws as eight InstancedMeshes — civvy body/cabin/wheels plus pole/housing
// and one per lamp colour — with per-instance colours on the bodies and light
// phase driven by swapping which lamp instanced-mesh is visible… actually the
// phase rides emissiveIntensity on three shared materials, so the lamp
// instances stay put and only material intensity changes. Matrix math runs
// through module-level scratch objects: zero per-frame allocations.

const CIV_COLORS = [0x8395a7, 0x576574, 0xc8d6e5, 0x62748a, 0xa4b0be, 0x4a6572];
const LANES = [-4.8, -1.7, 1.7, 4.8];     // two lanes each way on a 14 m street
const CRUISE_MIN = 11, CRUISE_MAX = 16;   // m/s (~40–58 km/h)
const LIGHT_SPACING = 360;                // m between intersections
const STOP_DIST = 55;                     // m at which a civvy starts braking for a red
const GREEN_T = 5.0, YELLOW_T = 1.2, RED_T = 4.0;
const CYCLE = GREEN_T + YELLOW_T + RED_T;

type LightState = 'green' | 'yellow' | 'red';

interface Civilian {
  s: number;
  lateral: number;
  speed: number;
  cruise: number;
  wheelSpin: number; // rad, baked into wheel instance matrices
}

// Shared assets — one set, module-level, flagged so chunk/scene teardown never
// disposes them (house rule from props.ts / terrain.ts).
const lampGeo = new THREE.SphereGeometry(0.22, 10, 8);
const poleGeo = new THREE.CylinderGeometry(0.12, 0.14, 6.4, 8);
const housingGeo = new THREE.BoxGeometry(0.5, 1.5, 0.4);
const civBodyGeo = new THREE.BoxGeometry(1.8, 0.5, 4.3);
const civCabinGeo = new THREE.BoxGeometry(1.5, 0.42, 2.0);
const civWheelGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.26, 10).rotateZ(Math.PI / 2);
for (const g of [lampGeo, poleGeo, housingGeo, civBodyGeo, civCabinGeo, civWheelGeo]) {
  g.userData.shared = true;
}
const poleMat = new THREE.MeshStandardMaterial({ color: 0x2b3038, metalness: 0.5, roughness: 0.6 });
const housingMat = new THREE.MeshStandardMaterial({ color: 0x14181e, roughness: 0.9 });
const darkMat = new THREE.MeshStandardMaterial({ color: 0x10131a, roughness: 0.85 });
poleMat.userData.shared = true;
housingMat.userData.shared = true;
darkMat.userData.shared = true;
// One synchronized phase per material so every intersection reads the same
// colour at the same instant (a city grid). Off-state intensity stays ≤ 1 so
// unlit lamps never catch bloom; lit lamps jump past the 1.0 threshold.
const redMat = new THREE.MeshStandardMaterial({ color: 0x33060a, emissive: 0xff2233, emissiveIntensity: 0.12 });
const yellowMat = new THREE.MeshStandardMaterial({ color: 0x332a06, emissive: 0xffcc00, emissiveIntensity: 0.12 });
const greenMat = new THREE.MeshStandardMaterial({ color: 0x06331a, emissive: 0x33ff66, emissiveIntensity: 0.12 });
for (const m of [redMat, yellowMat, greenMat]) m.userData.shared = true;

// Per-frame scratch (house rule: no allocation in the render path).
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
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
const IDENTITY_Q = new THREE.Quaternion();

export class TrafficFleet {
  private readonly scene: THREE.Scene;
  private readonly spine: TrackSpine;
  private readonly civilians: Civilian[] = [];
  private readonly lightIdx: number[] = [];   // sample index of each intersection
  private phaseT = 0;

  private readonly bodyInst: THREE.InstancedMesh;
  private readonly cabinInst: THREE.InstancedMesh;
  private readonly wheelInst: THREE.InstancedMesh;
  private readonly bodyMat: THREE.MeshStandardMaterial;
  private readonly lightInsts: THREE.InstancedMesh[] = [];

  constructor(scene: THREE.Scene, spine: TrackSpine, civvyCount = 16) {
    this.scene = scene;
    this.spine = spine;

    // ── civvies: three instanced meshes for the whole fleet ─────────────────
    this.bodyMat = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.4, roughness: 0.45 });
    this.bodyMat.userData.shared = false; // fleet-owned; dispose() owns it
    this.bodyInst = new THREE.InstancedMesh(civBodyGeo, this.bodyMat, civvyCount);
    this.cabinInst = new THREE.InstancedMesh(civCabinGeo, darkMat, civvyCount);
    this.wheelInst = new THREE.InstancedMesh(civWheelGeo, darkMat, civvyCount * 4);
    for (const inst of [this.bodyInst, this.cabinInst, this.wheelInst]) {
      inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      inst.frustumCulled = false; // instances move every frame
    }
    this.bodyInst.castShadow = true;
    for (let i = 0; i < civvyCount; i++) this.bodyInst.setColorAt(i, _col.setHex(CIV_COLORS[i % CIV_COLORS.length]));
    if (this.bodyInst.instanceColor) this.bodyInst.instanceColor.needsUpdate = true;
    scene.add(this.bodyInst, this.cabinInst, this.wheelInst);

    // ── intersections: static matrices written once per light part ──────────
    const spacing = LIGHT_SPACING / spine.def.sampleSpacing;
    const xs: number[] = [], zs: number[] = [], ys: number[] = [];
    for (let s = spacing; s < spine.samples.length - spacing * 0.5; s += spacing) {
      const idx = Math.round(s);
      this.lightIdx.push(idx);
      const sm = spine.samples[idx];
      const lat = spine.def.roadWidth / 2 + 1.2;
      xs.push(sm.x + sm.sx * lat);
      zs.push(sm.z + sm.sz * lat);
      ys.push(0.02 + Math.sin(sm.bank) * lat);
    }
    const n = this.lightIdx.length;
    if (n > 0) {
      const mk = (geo: THREE.BufferGeometry, mat: THREE.Material, dy: number): THREE.InstancedMesh => {
        const inst = new THREE.InstancedMesh(geo, mat, n);
        for (let i = 0; i < n; i++) {
          _p.set(xs[i], ys[i] + dy, zs[i]);
          _m.compose(_p, IDENTITY_Q, _one);
          inst.setMatrixAt(i, _m);
        }
        inst.instanceMatrix.needsUpdate = true;
        inst.frustumCulled = false;
        this.lightInsts.push(inst);
        scene.add(inst);
        return inst;
      };
      mk(poleGeo, poleMat, 3.2);
      mk(housingGeo, housingMat, 5.4);
      mk(lampGeo, redMat, 5.9);
      mk(lampGeo, yellowMat, 5.4);
      mk(lampGeo, greenMat, 4.9);
    }

    // Civvies spread along the track, wrapped on the fly.
    for (let i = 0; i < civvyCount; i++) {
      this.civilians.push({
        s: (i / civvyCount) * spine.length,
        lateral: LANES[i % LANES.length],
        speed: 0,
        cruise: THREE.MathUtils.lerp(CRUISE_MIN, CRUISE_MAX, (i * 0.618) % 1),
        wheelSpin: 0,
      });
      this.place(i);
    }
    this.flush();
  }

  private state(): LightState {
    const t = this.phaseT % CYCLE;
    if (t < GREEN_T) return 'green';
    if (t < GREEN_T + YELLOW_T) return 'yellow';
    return 'red';
  }

  update(dt: number): void {
    this.phaseT += dt;
    const st = this.state();
    redMat.emissiveIntensity = st === 'red' ? 4 : 0.12;
    yellowMat.emissiveIntensity = st === 'yellow' ? 4 : 0.12;
    greenMat.emissiveIntensity = st === 'green' ? 4 : 0.12;

    const trackLength = this.spine.length;
    const spacing = this.spine.def.sampleSpacing;
    for (let i = 0; i < this.civilians.length; i++) {
      const c = this.civilians[i];
      let target = c.cruise;
      // brake for a red/yellow light ahead within STOP_DIST
      for (const li of this.lightIdx) {
        const ls = li * spacing;
        let d = ls - c.s;
        if (d < -trackLength / 2) d += trackLength; // wrap-aware
        if (d > 0 && d < STOP_DIST && st !== 'green') {
          target = d < 12 ? 0 : Math.min(target, (d / STOP_DIST) * c.cruise);
          break;
        }
      }
      // soft car-follow: don't rear into the civvy directly ahead in-lane
      for (const o of this.civilians) {
        if (o === c) continue;
        let d = o.s - c.s;
        if (d < -trackLength / 2) d += trackLength;
        if (d > 0 && d < 9 && Math.abs(o.lateral - c.lateral) < 1.4) {
          target = Math.min(target, o.speed * 0.9);
        }
      }
      c.speed += THREE.MathUtils.clamp(target - c.speed, -14 * dt, 7 * dt);
      c.s += c.speed * dt;
      if (c.s >= trackLength) c.s -= trackLength;
      if (c.s < 0) c.s += trackLength;
      c.wheelSpin -= (c.speed * dt) / 0.32;
      this.place(i);
    }
    this.flush();
  }

  /** Write civvy #i's instance matrices onto the ribbon at its arc + lane. */
  private place(i: number): void {
    const c = this.civilians[i];
    const idx = THREE.MathUtils.clamp(Math.round(c.s / this.spine.def.sampleSpacing), 0, this.spine.samples.length - 1);
    const s = this.spine.samples[idx];
    const x = s.x + s.sx * c.lateral;
    const z = s.z + s.sz * c.lateral;
    const y = 0.02 + Math.sin(s.bank) * c.lateral;
    _q.setFromAxisAngle(_up, Math.atan2(-s.tx, -s.tz)); // face travel direction

    _p.set(x, y, z);
    _m.compose(_p, _q, _one);
    this.bodyInst.setMatrixAt(i, _m);

    _off.copy(CABIN_OFFSET).applyQuaternion(_q);
    _p.set(x + _off.x, y + _off.y, z + _off.z);
    _m.compose(_p, _q, _one);
    this.cabinInst.setMatrixAt(i, _m);

    _qSpin.setFromAxisAngle(_xAxis, c.wheelSpin);
    _qSpin.premultiply(_q); // yaw, then spin about the (yawed) axle
    for (let w = 0; w < 4; w++) {
      const [wx, wz] = WHEEL_OFFSETS[w];
      _off.set(wx, 0.32, wz).applyQuaternion(_q);
      _p.set(x + _off.x, y + _off.y, z + _off.z);
      _m.compose(_p, _qSpin, _one);
      this.wheelInst.setMatrixAt(i * 4 + w, _m);
    }
  }

  private flush(): void {
    this.bodyInst.instanceMatrix.needsUpdate = true;
    this.cabinInst.instanceMatrix.needsUpdate = true;
    this.wheelInst.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.scene.remove(this.bodyInst, this.cabinInst, this.wheelInst);
    for (const inst of this.lightInsts) { this.scene.remove(inst); inst.dispose(); }
    this.lightInsts.length = 0;
    this.bodyInst.dispose();
    this.cabinInst.dispose();
    this.wheelInst.dispose();
    this.bodyMat.dispose(); // fleet-owned; geo + dark/lamp materials are shared
    this.civilians.length = 0;
    this.lightIdx.length = 0;
  }
}
