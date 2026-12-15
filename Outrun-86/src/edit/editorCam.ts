// src/edit/editorCam.ts — the edit-mode fly camera (build plan S2; plan §3.2/§3.3).
//
// Conventions (pinned by build-plan S2, verified against titleScreen.ts L389):
//   yaw degrees; forward at pitch 0 = (-sin yaw, 0, -cos yaw) — the placeAt /
//   title follow-cam convention. Pitch degrees, POSITIVE = looking down; the
//   camera rotation is YXZ with rotation.x = -pitch. (Build-plan's literal
//   entry "pitch -60" contradicts its own positive=down sign — a top-down
//   entry needs +60; deviation noted in the S2 commit body.)
//
// Movement: W/S along the view direction (pitch included), A/D horizontal
// right, Q/E world-vertical, Shift = 3x boost. Mouse-look only while pointer
// lock is engaged; X toggles the lock in the fly/follow modes (never
// freeDrive). onPanelHover (S3) releases the lock over the panels.
import * as THREE from 'three';
import type { TrackSpine } from '../world/track';
import { heightAt } from '../world/terrain';

export type EditorControlMode = 'free' | 'followRandom' | 'followPick' | 'freeDrive';

const RAD = Math.PI / 180;
const CLAMP = THREE.MathUtils.clamp;

export class EditorCam {
  controlMode: EditorControlMode = 'free';
  /** Base fly speed (m/s); Shift multiplies by 3 (S8 adds the panel slider). */
  speed = 40;
  /** Mouse-look sensitivity, degrees per pixel of movement. */
  sensitivity = 0.12;
  /** Fired when the cursor enters a panel (S3 wires document.exitPointerLock). */
  onPanelHover: (() => void) | null = null;

  private readonly camera: THREE.PerspectiveCamera;
  private readonly canvas: HTMLElement;
  private readonly held = new Set<string>();
  private readonly pos = new THREE.Vector3();
  private yaw = 0;    // deg
  private pitch = 60; // deg, positive = looking down
  private attachedFlag = false;

  /** Listener-attach state — the only observable that proves detachment
   *  (S2 review finding 1: a leaked listener is invisible to pose checks). */
  get attached(): boolean { return this.attachedFlag; }

  constructor(camera: THREE.PerspectiveCamera, canvas: HTMLElement) {
    this.camera = camera;
    this.canvas = canvas;
  }

  // ── lifecycle: listeners live ONLY inside edit mode ───────────────────────
  enter(): void {
    if (this.attachedFlag) return;
    this.attachedFlag = true;
    this.held.clear();
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    document.addEventListener('mousemove', this.onMouseMove);
  }

  exit(): void {
    if (!this.attachedFlag) return;
    this.attachedFlag = false;
    this.held.clear();
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    document.removeEventListener('mousemove', this.onMouseMove);
    if (document.pointerLockElement) document.exitPointerLock();
  }

  // ── pose API (plan §7: synchronous round-trips for the test harness) ──────
  getPose(): { pos: [number, number, number]; yaw: number; pitch: number } {
    return { pos: [this.pos.x, this.pos.y, this.pos.z], yaw: this.yaw, pitch: this.pitch };
  }

  setPose(pos: [number, number, number], yawDeg: number, pitchDeg: number): void {
    this.pos.set(pos[0], pos[1], pos[2]);
    this.yaw = yawDeg;
    this.pitch = pitchDeg;
    this.applyToCamera();
  }

  /** Ring-tracking point: 120 m along the view direction (plan §3.18).
   *  Zero-allocation per frame (S2 review finding 2): scratch vectors. */
  focusPoint(out?: THREE.Vector3): THREE.Vector3 {
    return (out ?? new THREE.Vector3()).copy(this.pos).addScaledVector(this.forward(this._fwd), 120);
  }

  private readonly _fwd = new THREE.Vector3();

  /** Top-down entry pose (plan §3.2): above the track centre at radius*1.2
   *  (clamped 150-600 m) over the highest road point, looking down. */
  entryPose(spine: TrackSpine): void {
    const s = spine.samples;
    let cx = 0, cz = 0, topY = -Infinity, r = 0;
    for (let i = 0; i < s.length; i++) {
      cx += s[i].x; cz += s[i].z;
      const y = heightAt(s[i].x, s[i].z, spine.def, 0, s[i].bank, s[i].elev);
      if (y > topY) topY = y;
    }
    cx /= s.length; cz /= s.length;
    for (let i = 0; i < s.length; i++) {
      const d = Math.hypot(s[i].x - cx, s[i].z - cz);
      if (d > r) r = d;
    }
    this.setPose([cx, topY + CLAMP(r * 1.2, 150, 600), cz], 0, 60);
  }

  // ── per-frame integration (render loop, edit branch) ──────────────────────
  update(dt: number): void {
    if (!this.attachedFlag || this.controlMode !== 'free') return;
    let mv = 0, mr = 0, mu = 0;
    if (this.held.has('KeyW')) mv += 1;
    if (this.held.has('KeyS')) mv -= 1;
    if (this.held.has('KeyD')) mr += 1;
    if (this.held.has('KeyA')) mr -= 1;
    if (this.held.has('KeyE')) mu += 1;
    if (this.held.has('KeyQ')) mu -= 1;
    if (mv === 0 && mr === 0 && mu === 0) return;
    const boost = this.held.has('ShiftLeft') || this.held.has('ShiftRight') ? 3 : 1;
    const sp = this.speed * boost * dt;
    const yawR = this.yaw * RAD, pitchR = this.pitch * RAD;
    const fx = -Math.sin(yawR) * Math.cos(pitchR);
    const fy = -Math.sin(pitchR);
    const fz = -Math.cos(yawR) * Math.cos(pitchR);
    const rx = Math.cos(yawR), rz = -Math.sin(yawR); // horizontal right
    this.pos.x += (fx * mv + rx * mr) * sp;
    this.pos.y += (fy * mv + mu) * sp;
    this.pos.z += (fz * mv + rz * mr) * sp;
    this.applyToCamera();
  }

  private forward(out: THREE.Vector3): THREE.Vector3 {
    const yawR = this.yaw * RAD, pitchR = this.pitch * RAD;
    return out.set(
      -Math.sin(yawR) * Math.cos(pitchR),
      -Math.sin(pitchR),
      -Math.cos(yawR) * Math.cos(pitchR),
    );
  }

  private applyToCamera(): void {
    this.camera.position.copy(this.pos);
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.set(-this.pitch * RAD, this.yaw * RAD, 0);
  }

  // ── input ─────────────────────────────────────────────────────────────────
  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (!this.attachedFlag || e.repeat) return;
    if (e.code === 'KeyX') { this.toggleLock(); return; }
    this.held.add(e.code);
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.held.delete(e.code);
  };

  private readonly onMouseMove = (e: MouseEvent): void => {
    if (!this.attachedFlag || !document.pointerLockElement) return;
    // Mouse right → turn right (yaw down under this convention); mouse up →
    // look up (pitch down = positive is "looking down", so up decreases it).
    this.yaw -= e.movementX * this.sensitivity;
    this.pitch = CLAMP(this.pitch + e.movementY * this.sensitivity, -89, 89);
    this.applyToCamera();
  };

  /** X toggle: pointer lock in the fly/follow modes only, never freeDrive (§3.2).
   *  Headless has no user activation — the request rejects silently. */
  private toggleLock(): void {
    if (this.controlMode === 'freeDrive') return;
    if (document.pointerLockElement) { document.exitPointerLock(); return; }
    try {
      const p = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      if (p && typeof p.catch === 'function') p.catch(() => { /* policy */ });
    } catch { /* unsupported browser */ }
  }
}
