// Metropol crossing traffic (operator 2026-12-15: "The streets should follow
// the street pack and have crossing traffic and different paths around"):
// the modular-roads pack's elevated deck (Road1High, with its piers) carries
// an expressway ACROSS the downtown grid; this fleet puts cars on those
// decks so traffic crosses the player's path overhead — the city's second
// level, an alternate route around the blocks.
//
// House contract (mirrors traffic.ts): sim step advances kinematic poses at
// fixed dt; render(alpha) interpolates prev→cur into the instance matrices
// (the jitter fix's split pass), so a throttled render never tears the cars.
// Everything instanced: body / glass / wheels / headlights / taillights =
// five draws for the whole fleet. Zero per-frame allocations: the scratch
// matrices/vectors live on the instance.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export interface CrossLane {
  /** Lane midpoint on the deck (x, z); y comes from the lane. */
  ox: number;
  oz: number;
  /** Unit horizontal travel axis. */
  dx: number;
  dz: number;
  /** Deck surface height the wheels ride. */
  y: number;
  /** Half-length of the run along the axis (metres). */
  range: number;
  /** Cruise speed (m/s). */
  speed: number;
  /** Lateral offset from the axis centre (two-way deck split). */
  offset: number;
  /** Start phase 0..1 along the run. */
  phase: number;
}

const MAX_CARS = 16;
const CAR_LEN = 4.0;
// wheel slots (local x/z) — module consts: render() must not allocate
const WHEEL_X = [-0.8, 0.8, -0.8, 0.8];
const WHEEL_Z = [1.35, 1.35, -1.35, -1.35];

/** Warm head tint + dim/bright tail pair, copied from traffic.ts's civvy
 *  optics so the crossing fleet reads as the same city at night. */
function makeLensMat(color: number, intensity: number): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({
    color: 0x1a2028, metalness: 0.2, roughness: 0.12,
    emissive: color, emissiveIntensity: intensity,
  });
  m.userData.shared = true;
  return m;
}

export class CrossTrafficFleet {
  private readonly group = new THREE.Group();
  private readonly bodyInst: THREE.InstancedMesh;
  private readonly glassInst: THREE.InstancedMesh;
  private readonly wheelInst: THREE.InstancedMesh;
  private readonly headInst: THREE.InstancedMesh;
  private readonly tailInst: THREE.InstancedMesh;

  private lanes: CrossLane[] = [];
  private simT = 0;

  // per-car kinematic state (prev/cur for the render interpolation)
  private readonly prevX = new Float32Array(MAX_CARS);
  private readonly prevZ = new Float32Array(MAX_CARS);
  private readonly curX = new Float32Array(MAX_CARS);
  private readonly curZ = new Float32Array(MAX_CARS);
  private readonly yaw = new Float32Array(MAX_CARS);
  /** S25 (D14): per-car wheel spin (rad). The nose rides local +Z here
   *  (yaw = atan2(dx, dz)), so forward rolling is POSITIVE rotation about
   *  the local axle X — the civvy/rival fleets' −Z noses run negative. */
  private readonly spin = new Float32Array(MAX_CARS);

  // scratch (zero per-frame allocation)
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly qs = new THREE.Quaternion();
  private readonly qw = new THREE.Quaternion();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly xAxis = new THREE.Vector3(1, 0, 0);
  private readonly pos = new THREE.Vector3();
  private readonly one = new THREE.Vector3(1, 1, 1);

  constructor(scene: THREE.Scene) {
    const bodyGeo = new THREE.BoxGeometry(1.7, 0.5, CAR_LEN);
    bodyGeo.translate(0, 0.55, 0);
    const glassGeo = new THREE.BoxGeometry(1.5, 0.45, 1.9);
    glassGeo.translate(0, 1.0, -0.15);
    const wheelGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.24, 10);
    wheelGeo.rotateZ(Math.PI / 2);
    const lensBox = (z: number): THREE.BufferGeometry => {
      const a = new THREE.BoxGeometry(0.34, 0.12, 0.08); a.translate(-0.55, 0.62, z);
      const b = new THREE.BoxGeometry(0.34, 0.12, 0.08); b.translate(0.55, 0.62, z);
      return mergeGeometries([a, b], false)!;
    };
    const headGeo = lensBox(CAR_LEN / 2);
    const tailGeo = lensBox(-CAR_LEN / 2);

    const mk = (geo: THREE.BufferGeometry, mat: THREE.Material, count: number): THREE.InstancedMesh => {
      const inst = new THREE.InstancedMesh(geo, mat, count);
      inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      inst.frustumCulled = false;
      return inst;
    };
    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0x30363f, metalness: 0.35, roughness: 0.38,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x0e141c, metalness: 0.1, roughness: 0.12,
    });
    const wheelMat = new THREE.MeshStandardMaterial({ color: 0x14161a, roughness: 0.9 });
    for (const mat of [bodyMat, glassMat, wheelMat]) mat.userData.shared = true;
    this.bodyInst = mk(bodyGeo, bodyMat, MAX_CARS);
    this.glassInst = mk(glassGeo, glassMat, MAX_CARS);
    this.wheelInst = mk(wheelGeo, wheelMat, MAX_CARS * 4);
    this.headInst = mk(headGeo, makeLensMat(0xffeecf, 0.7), MAX_CARS);
    this.tailInst = mk(tailGeo, makeLensMat(0xff3b30, 0.55), MAX_CARS);
    for (const geo of [bodyGeo, glassGeo, wheelGeo, headGeo, tailGeo]) geo.userData.shared = true;
    for (const i of [this.bodyInst, this.glassInst, this.wheelInst, this.headInst, this.tailInst]) {
      this.group.add(i);
    }
    this.group.visible = false;
    this.group.name = 'crossTraffic';
    scene.add(this.group);
  }

  /** (Re)bind the fleet to a set of lanes; empty lanes hide the fleet. */
  setLanes(lanes: CrossLane[]): void {
    this.lanes = lanes.slice(0, MAX_CARS);
    this.group.visible = this.lanes.length > 0;
    const n = this.lanes.length;
    this.bodyInst.count = n;
    this.glassInst.count = n;
    this.headInst.count = n;
    this.tailInst.count = n;
    this.wheelInst.count = n * 4;
    // seed prev/cur at t=0 so the first render frame has a valid pose
    for (let i = 0; i < n; i++) this.advance(i, 0);
    for (let i = 0; i < n; i++) { this.prevX[i] = this.curX[i]; this.prevZ[i] = this.curZ[i]; }
    this.spin.fill(0); // fresh lanes → fresh wheel state
  }

  /** SIM pass: advance every car along its lane (fixed-dt kinematic). */
  update(dt: number): void {
    this.simT += dt;
    for (let i = 0; i < this.lanes.length; i++) {
      this.prevX[i] = this.curX[i];
      this.prevZ[i] = this.curZ[i];
      this.advance(i, this.simT);
      // S25 (D14): spin rate = speed / radius (the 0.32 m wheel geo).
      this.spin[i] += (this.lanes[i].speed * dt) / 0.32;
    }
  }

  /** Lane position at sim time t into curX/curZ/yaw. */
  private advance(i: number, t: number): void {
    const ln = this.lanes[i];
    const run = ln.range * 2;
    const u = (ln.phase + (ln.speed * t) / run) % 1;
    const s = (u * 2 - 1) * ln.range;
    // lateral axis = perpendicular of travel, right-hand side of travel dir
    const px = -ln.dz, pz = ln.dx;
    this.curX[i] = ln.ox + ln.dx * s + px * ln.offset;
    this.curZ[i] = ln.oz + ln.dz * s + pz * ln.offset;
    this.yaw[i] = Math.atan2(ln.dx, ln.dz);
  }

  /** RENDER pass: interpolate prev→cur at the loop alpha into the matrices. */
  render(alpha: number): void {
    const n = this.lanes.length;
    if (n === 0) return;
    for (let i = 0; i < n; i++) {
      const x = this.prevX[i] + (this.curX[i] - this.prevX[i]) * alpha;
      const z = this.prevZ[i] + (this.curZ[i] - this.prevZ[i]) * alpha;
      const ln = this.lanes[i];
      this.q.setFromAxisAngle(this.up, this.yaw[i]);
      this.pos.set(x, ln.y, z);
      this.m.compose(this.pos, this.q, this.one);
      this.bodyInst.setMatrixAt(i, this.m);
      this.glassInst.setMatrixAt(i, this.m);
      this.headInst.setMatrixAt(i, this.m);
      this.tailInst.setMatrixAt(i, this.m);
      // wheels: local (±0.8, 0.32, ±1.35) rotated by the car yaw, S25 spin
      // baked (yaw × spin about the local axle X — the discs read the roll)
      const c = Math.cos(this.yaw[i]), sn = Math.sin(this.yaw[i]);
      this.qs.setFromAxisAngle(this.xAxis, this.spin[i]);
      this.qw.copy(this.q).multiply(this.qs);
      for (let w = 0; w < 4; w++) {
        const ox = WHEEL_X[w] * c + WHEEL_Z[w] * sn;
        const oz = -WHEEL_X[w] * sn + WHEEL_Z[w] * c;
        this.pos.set(x + ox, ln.y + 0.32, z + oz);
        this.m.compose(this.pos, this.qw, this.one);
        this.wheelInst.setMatrixAt(i * 4 + w, this.m);
      }
    }
    this.bodyInst.instanceMatrix.needsUpdate = true;
    this.glassInst.instanceMatrix.needsUpdate = true;
    this.wheelInst.instanceMatrix.needsUpdate = true;
    this.headInst.instanceMatrix.needsUpdate = true;
    this.tailInst.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const i of [this.bodyInst, this.glassInst, this.wheelInst, this.headInst, this.tailInst]) {
      i.geometry.dispose();
      (i.material as THREE.Material).dispose();
    }
  }
}
