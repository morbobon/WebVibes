import * as THREE from 'three';
import type { Input } from '../core/input';
import type { RapierVehicle } from '../physics/vehicle';
import { KNOBS } from '../physics/vehicle';
import { loadHeroCar } from './heroModel';

// Phase 8: vertex-coloured wheel material — the baked wheel geometries carry
// their per-prim colours (tyre/rim/disc) in vertex colours, so four spinning
// wheels share one material and cost four draw calls.
const heroWheelMat = new THREE.MeshStandardMaterial({
  // rough, near-dielectric: the source rim's mirror metal threw sun-glint
  // starbursts through bloom at every wheel; vertex colours carry the look.
  vertexColors: true, roughness: 0.9, metalness: 0.1,
});
heroWheelMat.userData.shared = true;

// Car facade: input → controls → Rapier vehicle, plus the visual shell.
// Week 1's kinematic arcade placeholder is gone; the physics now lives behind
// physics/vehicle.ts (TDD §5.1). This class owns the meshes and the wheel
// transforms read back from the vehicle controller each render frame.
const STEER_IN = 4.5; // steering-input smoothing (1/s); return-to-centre is faster
const MAX_ROLL = 0.10;  // rad — body lean at the friction limit (~5.7°)
const MAX_PITCH = 0.06; // rad — dive/squat at the friction limit (~3.4°)

const UP = new THREE.Vector3(0, 1, 0);
const FORWARD_LOCAL = new THREE.Vector3(0, 0, -1);
const AXIS_Z = new THREE.Vector3(0, 0, 1); // roll axis (car's longitudinal)
const AXIS_X = new THREE.Vector3(1, 0, 0); // pitch axis

export class Car {
  readonly group = new THREE.Group();
  readonly renderPos = new THREE.Vector3();
  renderYaw = 0;

  private readonly steerInput = { value: 0 };
  private readonly wheels: THREE.Mesh[] = [];
  private readonly pivots: THREE.Object3D[] = [];
  private readonly shell = new THREE.Group(); // body+cabin+lamps; carries attitude
  private readonly scratchQuat = new THREE.Quaternion();
  private readonly pitchQuat = new THREE.Quaternion();
  private roll = 0;
  private pitch = 0;
  private prevSpeed = 0;
  private heroHide: THREE.Object3D[] = []; // procedural shell, hidden on hero load
  private heroFlip = 1;                    // steer/spin sign when the asset was rotated
  private bob = 0;                         // idle breathing offset (title screen)
  private heroRadius = KNOBS.radius;       // tyre radius, for the shell hang
  private readonly lastRenderPos = new THREE.Vector3();

  constructor(scene: THREE.Scene, private readonly vehicle: RapierVehicle) {
    this.buildMesh();
    scene.add(this.group);
    this.vehicle.renderPose(1, this.renderPos, this.scratchQuat);
    this.syncGroup();
  }

  get speed(): number { return this.vehicle.forwardSpeed; }
  get debug() { return this.vehicle.debug; }

  reset(): void {
    this.vehicle.reset(0);
    this.roll = 0;
    this.pitch = 0;
    this.prevSpeed = 0;
  }

  step(dt: number, input: Input): void {
    const rate = input.steer !== 0 ? STEER_IN : STEER_IN * 1.6;
    this.steerInput.value += THREE.MathUtils.clamp(
      input.steer - this.steerInput.value, -rate * dt, rate * dt,
    );
    this.vehicle.step(dt, {
      throttle: input.throttle ? 1 : 0,
      brake: input.brake ? 1 : 0,
      steer: this.steerInput.value,
      handbrake: input.handbrake,
    });

    // Visual body attitude (arcade layer): Rapier hard-codes roll_influence 0.1,
    // so the chassis physically barely rolls. Tilt the body shell from the
    // accelerations instead — roll leans into the corner's outside, pitch dives
    // under braking and squats under throttle.
    const speed = this.vehicle.forwardSpeed;
    const latAcc = speed * this.vehicle.debug.yawRate; // + = left-turn centripetal
    const aLong = dt > 0 ? (speed - this.prevSpeed) / dt : 0;
    this.prevSpeed = speed;
    const k = 1 - Math.exp(-7 * dt);
    this.roll += (-THREE.MathUtils.clamp(latAcc / 9.81, -1, 1) * MAX_ROLL - this.roll) * k;
    this.pitch += (THREE.MathUtils.clamp(aLong / 9.81, -1, 1) * MAX_PITCH - this.pitch) * k;
  }

  applyRenderPose(alpha: number): void {
    this.vehicle.renderPose(alpha, this.renderPos, this.scratchQuat);
    // Teleport guard: any respawn (manual R or auto-reset) snaps attitude flat.
    if (this.lastRenderPos.lengthSq() === 0
      || this.lastRenderPos.distanceToSquared(this.renderPos) > 9) {
      this.roll = 0;
      this.pitch = 0;
      this.prevSpeed = this.vehicle.forwardSpeed;
    }
    this.lastRenderPos.copy(this.renderPos);
    this.forwardFromQuat(this.scratchQuat);
    this.renderYaw = Math.atan2(-this.tmpVec.x, -this.tmpVec.z);
    this.syncGroup();
    // Body shell carries the attitude offset; wheels stay on the physics pose.
    this.shell.quaternion.setFromAxisAngle(AXIS_Z, this.roll);
    this.shell.quaternion.multiply(this.pitchQuat.setFromAxisAngle(AXIS_X, this.pitch));

    // Wheel transforms straight off the controller (TDD §5.1).
    const vc = this.vehicle.controller;
    for (let i = 0; i < 4; i++) {
      const conn = vc.wheelChassisConnectionPointCs(i);
      if (!conn) continue;
      const susp = vc.wheelSuspensionLength(i) ?? KNOBS.rest;
      const pivot = this.pivots[i];
      pivot.position.set(conn.x, conn.y - susp, conn.z);
      // Both conventions agree: positive = counter-clockwise from above (left).
      if (i < 2) pivot.rotation.y = (vc.wheelSteering(i) ?? 0) * this.heroFlip;
      // Forward motion grows Rapier's wheelRotation, but the mesh must spin the
      // other way around +X for the tread to move toward the nose (local −Z).
      this.wheels[i].rotation.x = -(vc.wheelRotation(i) ?? -this.wheels[i].rotation.x) * this.heroFlip;
    }
    this.applyShellHang();
  }

  /**
   * Shell contents are ground-referenced (y=0 = tyre contact plane) but the
   * group origin is the physics chassis, ride-height above ground — leaving the
   * body hanging ~0.7 m above its wheels (operator screenshot, 2026-12-12).
   * Hang the shell so its ground plane lands on the wheel contact plane; the
   * idle bob rides on top.
   */
  private applyShellHang(): void {
    let lowest = Infinity;
    for (let i = 0; i < 4; i++) lowest = Math.min(lowest, this.pivots[i].position.y);
    this.shell.position.y = lowest - this.heroRadius + this.bob;
  }

  private readonly tmpVec = new THREE.Vector3();

  private forwardFromQuat(q: THREE.Quaternion): void {
    this.tmpVec.copy(FORWARD_LOCAL).applyQuaternion(q);
  }

  private syncGroup(): void {
    this.group.position.copy(this.renderPos);
    this.group.quaternion.copy(this.scratchQuat);
  }

  /** §3.7 title-screen idle: 1-DOF suspension "breathing". null = park it. */
  idleBob(t: number | null): void {
    this.bob = t === null ? 0 : 0.02 * Math.sin(t * 2.3) + 0.012 * Math.sin(t * 5.3 + 1.3);
    this.applyShellHang();
  }

  private buildMesh(): void {
    void UP;
    // §3.3 hero paint: clearcoat over metallic base — the PMREM sky bakes into
    // the clearcoat layer, which is the whole "look pass" money shot.
    // OutRun red: reads against every mood (sunset glare, moonlight).
    const bodyMat = new THREE.MeshPhysicalMaterial({
      color: 0xc22733, metalness: 0.4, roughness: 0.32,
      clearcoat: 1.0, clearcoatRoughness: 0.06,
    });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x2a2e38, metalness: 0.2, roughness: 0.8 });
    // §3.3 glass is fake: env map + opacity + sheen fresnel. NO transmission
    // (it forces an extra scene render per frame).
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x0e1420, metalness: 0.1, roughness: 0.12,
      transparent: true, opacity: 0.82,
      envMapIntensity: 1.1,
      sheen: 0.6, sheenColor: new THREE.Color(0x8fb8ff),
    });
    // House clamp (heroModel.ts mirrors it for GLB lamps): threshold 1.0 is
    // pinned, so lamps live just at it — white ≤ 0.85, coloured ≤ 1.1. The
    // old 5 / 1.8 put a bloom halo around the whole car on the title orbit
    // ("blinded on start"); the strip still reads lit, it just stops glowing.
    const tailMat = new THREE.MeshStandardMaterial({ color: 0x330008, emissive: 0xff3355, emissiveIntensity: 1.1 });
    const headMat = new THREE.MeshStandardMaterial({ color: 0x222222, emissive: 0xbfe4ff, emissiveIntensity: 0.85 });

    // Phase 7: the silhouette is an extruded side profile with bevels — wedge
    // nose, raked deck, rounded edges — instead of a cardboard box. Profile u
    // runs rear (−2.15) → nose (+2.15); rotateY(90°) maps u onto car −Z so the
    // nose lands at local −Z (front), extrusion depth onto car X (width).
    const bodyShape = new THREE.Shape();
    bodyShape.moveTo(-2.15, 0.16);
    bodyShape.lineTo(-2.12, 0.60);
    bodyShape.quadraticCurveTo(-1.80, 0.70, -1.35, 0.70); // rear deck
    bodyShape.lineTo(-0.90, 0.66);
    bodyShape.lineTo(0.50, 0.62);                          // cowl
    bodyShape.quadraticCurveTo(1.30, 0.56, 1.90, 0.46);    // hood slope
    bodyShape.lineTo(2.15, 0.40);                          // nose
    bodyShape.lineTo(2.15, 0.14);
    bodyShape.closePath();
    const bodyGeo = new THREE.ExtrudeGeometry(bodyShape, {
      depth: 1.7, steps: 1, bevelEnabled: true,
      bevelThickness: 0.05, bevelSize: 0.05, bevelSegments: 2,
    });
    bodyGeo.rotateY(Math.PI / 2);
    bodyGeo.translate(-0.85, 0, 0); // centre the width (bevel adds 0.1 → 1.8 overall)
    const body = new THREE.Mesh(bodyGeo, bodyMat);
    body.castShadow = true;

    const cabinShape = new THREE.Shape();
    cabinShape.moveTo(-1.30, 0.62);
    cabinShape.lineTo(-0.80, 1.04);  // rear glass rake
    cabinShape.lineTo(0.05, 1.06);
    cabinShape.lineTo(0.78, 0.60);   // windshield rake
    cabinShape.closePath();
    const cabinGeo = new THREE.ExtrudeGeometry(cabinShape, {
      depth: 1.5, steps: 1, bevelEnabled: true,
      bevelThickness: 0.04, bevelSize: 0.04, bevelSegments: 2,
    });
    cabinGeo.rotateY(Math.PI / 2);
    cabinGeo.translate(-0.75, 0, 0);
    const cabin = new THREE.Mesh(cabinGeo, glassMat);
    cabin.castShadow = true;

    // Front = local −Z: slim headlights in the nose, full-width tail strip
    // (bloom threshold catches the emissive), dark bumpers framing the ends.
    const lampGeo = new THREE.BoxGeometry(0.5, 0.1, 0.1);
    const hl = new THREE.Mesh(lampGeo, headMat); hl.position.set(-0.62, 0.42, -2.12);
    const hr = new THREE.Mesh(lampGeo, headMat); hr.position.set(0.62, 0.42, -2.12);
    const tailGeo = new THREE.BoxGeometry(1.5, 0.1, 0.08);
    const tail = new THREE.Mesh(tailGeo, tailMat); tail.position.set(0, 0.5, 2.12);
    const bumperGeo = new THREE.BoxGeometry(1.72, 0.14, 0.3);
    const bumperF = new THREE.Mesh(bumperGeo, darkMat); bumperF.position.set(0, 0.26, -2.02);
    const bumperR = new THREE.Mesh(bumperGeo, darkMat); bumperR.position.set(0, 0.24, 2.04);

    const wheelGeo = new THREE.CylinderGeometry(KNOBS.radius, KNOBS.radius, 0.26, 16);
    wheelGeo.rotateZ(Math.PI / 2); // axle along X → mesh.rotation.x is the spin
    const hubGeo = new THREE.CylinderGeometry(KNOBS.radius * 0.6, KNOBS.radius * 0.6, 0.3, 10);
    hubGeo.rotateZ(Math.PI / 2);
    const hubMat = new THREE.MeshStandardMaterial({ color: 0xb8bcc4, metalness: 0.9, roughness: 0.35 });
    const spots: [number, number][] = [
      [-0.85, -1.35], [0.85, -1.35],   // front pair (steered)
      [-0.85, 1.35], [0.85, 1.35],     // rear pair (drive)
    ];
    for (const [x, z] of spots) {
      const pivot = new THREE.Object3D();
      pivot.position.set(x, KNOBS.radius, z);
      const wheel = new THREE.Mesh(wheelGeo, darkMat);
      wheel.castShadow = true;
      wheel.add(new THREE.Mesh(hubGeo, hubMat)); // spins with the wheel
      pivot.add(wheel);
      this.group.add(pivot);
      this.wheels.push(wheel);
      this.pivots.push(pivot); // all four; only the front pair gets steering
    }

    this.shell.add(body, cabin, hl, hr, tail, bumperF, bumperR);
    this.group.add(this.shell);
    // Phase 8 (direction b): the procedural shell is the fallback; the real
    // asset (BlendSwap Audi R8 LMS, CC0) replaces body + wheels when loaded.
    this.heroHide = [body, cabin, hl, hr, tail, bumperF, bumperR];
    void this.mountHero();
  }

  /** Bind the hero GLB: merged body into the shell, wheels onto the pivots. */
  private async mountHero(): Promise<void> {
    try {
      const hero = await loadHeroCar('models/audi-r8-lms.glb');
      for (const m of this.heroHide) m.visible = false;
      for (const m of hero.body) { m.castShadow = true; this.shell.add(m); }
      const fronts = hero.wheels.filter((w) => w.front);
      const rears = hero.wheels.filter((w) => !w.front);
      const order = [...fronts, ...rears]; // pivots 0/1 steer → front wheels
      for (let i = 0; i < 4; i++) {
        const pivot = this.pivots[i];
        const w = order[i];
        pivot.position.set(w.center.x, w.center.y, w.center.z);
        pivot.remove(this.wheels[i]);
        const mesh = new THREE.Mesh(w.geometry, heroWheelMat);
        mesh.castShadow = true;
        pivot.add(mesh);
        this.wheels[i] = mesh;
      }
      this.heroFlip = hero.forwardFlip;
      this.heroRadius = Math.max(...hero.wheels.map((w) => {
        w.geometry.computeBoundingBox();
        return w.geometry.boundingBox!.max.y;
      }));
    } catch (err) {
      console.warn('hero model unavailable — procedural car stays', err);
    }
  }
}
