import * as THREE from 'three';
import type { Input } from '../core/input';
import type { RapierVehicle } from '../physics/vehicle';
import { KNOBS } from '../physics/vehicle';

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
      if (i < 2) pivot.rotation.y = vc.wheelSteering(i) ?? 0;
      // Forward motion grows Rapier's wheelRotation, but the mesh must spin the
      // other way around +X for the tread to move toward the nose (local −Z).
      this.wheels[i].rotation.x = -(vc.wheelRotation(i) ?? -this.wheels[i].rotation.x);
    }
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
    this.shell.position.y = t === null
      ? 0
      : 0.02 * Math.sin(t * 2.3) + 0.012 * Math.sin(t * 5.3 + 1.3);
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
    // Emissive intensities > 1 → the only things the bloom threshold catches
    // (TDD §3.1).
    const tailMat = new THREE.MeshStandardMaterial({ color: 0x330008, emissive: 0xff3355, emissiveIntensity: 5 });
    const headMat = new THREE.MeshStandardMaterial({ color: 0x222222, emissive: 0xbfe4ff, emissiveIntensity: 1.8 });

    const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.5, 4.3), bodyMat);
    body.position.y = 0.55;
    body.castShadow = true;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.42, 2.0), glassMat);
    cabin.position.set(0, 0.98, 0.25);
    cabin.castShadow = true;

    // Front = local −Z: headlights at z −2.16, taillights at z +2.16.
    const lampGeo = new THREE.BoxGeometry(0.42, 0.12, 0.06);
    const hl = new THREE.Mesh(lampGeo, headMat); hl.position.set(-0.6, 0.62, -2.16);
    const hr = new THREE.Mesh(lampGeo, headMat); hr.position.set(0.6, 0.62, -2.16);
    const tl = new THREE.Mesh(lampGeo, tailMat); tl.position.set(-0.6, 0.62, 2.16);
    const tr = new THREE.Mesh(lampGeo, tailMat); tr.position.set(0.6, 0.62, 2.16);

    const wheelGeo = new THREE.CylinderGeometry(KNOBS.radius, KNOBS.radius, 0.26, 16);
    wheelGeo.rotateZ(Math.PI / 2); // axle along X → mesh.rotation.x is the spin
    const spots: [number, number][] = [
      [-0.85, -1.35], [0.85, -1.35],   // front pair (steered)
      [-0.85, 1.35], [0.85, 1.35],     // rear pair (drive)
    ];
    for (const [x, z] of spots) {
      const pivot = new THREE.Object3D();
      pivot.position.set(x, KNOBS.radius, z);
      const wheel = new THREE.Mesh(wheelGeo, darkMat);
      wheel.castShadow = true;
      pivot.add(wheel);
      this.group.add(pivot);
      this.wheels.push(wheel);
      this.pivots.push(pivot); // all four; only the front pair gets steering
    }

    this.shell.add(body, cabin, hl, hr, tl, tr);
    this.group.add(this.shell);
  }
}
