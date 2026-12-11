import * as THREE from 'three';

// Chase cam + FOV speed curve (TDD §3.5): fov = 62 + 20 · clamp(|v| / 70, 0, 1).
// Acceleration literally pushes the view wider. Position/look-target are exponentially
// damped so 60 Hz sim steps render glass-smooth at any refresh rate.
const FOV_BASE = 62;
const FOV_GAIN = 20;
const FOV_REF = 70; // m/s (~250 km/h) where the FOV maxes out
const DIST = 7.6;   // chase distance behind the car
const HEIGHT = 3.0; // chase height
const LOOK_AHEAD = 8;

export class ChaseCam {
  /** Week 11 accessibility: reduced motion pins the FOV instead of pumping it. */
  private reducedMotion = false;

  setReducedMotion(v: boolean): void { this.reducedMotion = v; }
  private readonly lookTarget = new THREE.Vector3();
  private readonly desiredPos = new THREE.Vector3();
  private readonly desiredLook = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private snapped = true;

  constructor(private readonly camera: THREE.PerspectiveCamera) {}

  /** Hard-cut the camera to the follow pose (used on car reset). */
  snap(): void {
    this.snapped = true;
  }

  update(dt: number, pos: THREE.Vector3, yaw: number, speed: number): void {
    // three.js forward convention: local −Z rotated by yaw.
    this.forward.set(-Math.sin(yaw), 0, -Math.cos(yaw));

    this.desiredPos.copy(pos).addScaledVector(this.forward, -DIST);
    this.desiredPos.y += HEIGHT;
    this.desiredLook.set(
      pos.x + this.forward.x * LOOK_AHEAD,
      pos.y + 1.3,
      pos.z + this.forward.z * LOOK_AHEAD,
    );

    const snap = this.snapped;
    this.snapped = false;
    const kPos = snap ? 1 : 1 - Math.exp(-9 * dt);
    const kLook = snap ? 1 : 1 - Math.exp(-11 * dt);
    this.camera.position.lerp(this.desiredPos, kPos);
    this.lookTarget.lerp(this.desiredLook, kLook);
    this.camera.lookAt(this.lookTarget);

    const fov = FOV_BASE + (this.reducedMotion
      ? 0
      : FOV_GAIN * THREE.MathUtils.clamp(Math.abs(speed) / FOV_REF, 0, 1));
    if (Math.abs(this.camera.fov - fov) > 0.01) {
      this.camera.fov += (fov - this.camera.fov) * (snap ? 1 : 1 - Math.exp(-4 * dt));
      this.camera.updateProjectionMatrix();
    }
  }
}
