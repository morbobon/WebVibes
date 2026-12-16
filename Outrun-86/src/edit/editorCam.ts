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
//
// S8 (§3.15) adds the non-free modes: followRandom/followPick chase the
// edit fleet's followed civvy (title FOLLOW_S cadence; pickByRay on click),
// freeDrive hands the view to main's ChaseCam (canvas click → nearest-sample
// seat + WASD via Input). The fly cam owns the view in 'free' only.
import * as THREE from 'three';
import type { TrackSpine } from '../world/track';
import { heightAt } from '../world/terrain';

export type EditorControlMode = 'free' | 'followRandom' | 'followPick' | 'freeDrive';

/** S8 (§3.15): the followed-civvy source main wires (editTraffic). Every
 *  method is event/frame-time; main's wrappers keep the fleet optional. */
export interface EditorFollowSource {
  pickRandom(): void;
  /** Travel yaw of the followed civvy into outPos; NaN = no cars. */
  pose(outPos: THREE.Vector3): number;
  /** Sample index of the followed civvy (−1 = none): the ring rides it. */
  sampleIndex(): number;
  setIndex(i: number): void;
  /** Civvy index under the ray (−1 = miss). */
  pickByRay(raycaster: THREE.Raycaster): number;
}

const RAD = Math.PI / 180;
const CLAMP = THREE.MathUtils.clamp;
// S8 follow cam: the titleScreen FOLLOW_S re-pick cadence + a chase offset
// behind/above the followed car (direct placement — the car itself moves
// smoothly; re-picks hard-cut exactly like the title attract cam).
const FOLLOW_S = 7;
const FOLLOW_BACK = 8;  // m behind the car along its travel line
const FOLLOW_UP = 4;    // m above it

export class EditorCam {
  private _mode: EditorControlMode = 'free';
  get controlMode(): EditorControlMode { return this._mode; }
  /** Setting the mode resets stale fly keys, arms the follow re-pick clock
   *  and fires onModeChange (main: car visibility + ChaseCam handoff). */
  set controlMode(v: EditorControlMode) {
    if (v === this._mode) return;
    this._mode = v;
    this.held.clear();
    this.followT = 0;
    if (v === 'followRandom') this.followSource?.pickRandom();
    this.onModeChange?.(v);
  }

  /** Drag-look state for the PointerViz diagnostic readout: idle | LMB | RMB. */
  get dragLook(): string {
    if (!this.dragging) return 'idle';
    return this.dragBtn === 2 ? 'RMB' : 'LMB';
  }

  /** S8: follow source + mode side effects + freeDrive click → map point. */
  followSource: EditorFollowSource | null = null;
  onModeChange: ((mode: EditorControlMode) => void) | null = null;
  onDriveClick: ((x: number, z: number) => void) | null = null;
  /** Base fly speed (m/s); Shift multiplies by 3 (S8 slider: setSpeed). */
  speed = 40;
  /** Mouse-look sensitivity, degrees per pixel of movement (S8: setSensitivity). */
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
  private followT = 0;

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
    // S8: followPick picking + freeDrive click-to-drive ride the canvas.
    this.canvas.addEventListener('pointerdown', this.onCanvasPointerDown);
    // Drag-look (operator 2026-12-16: "mouse input doesn't register in edit
    // mode"): mouse-look behind a hidden X key felt dead, so holding LMB/RMB
    // and moving steers the view. Window-level move/up so the drag survives
    // leaving the canvas; the canvas contextmenu dies in edit mode (the right
    // button is a control here — cancel lives in itemLayer, §3.11).
    window.addEventListener('pointermove', this.onDragMove);
    window.addEventListener('pointerup', this.onDragUp);
    this.canvas.addEventListener('contextmenu', this.onCanvasContextMenu);
  }

  exit(): void {
    if (!this.attachedFlag) return;
    this.attachedFlag = false;
    this.held.clear();
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    document.removeEventListener('mousemove', this.onMouseMove);
    this.canvas.removeEventListener('pointerdown', this.onCanvasPointerDown);
    window.removeEventListener('pointermove', this.onDragMove);
    window.removeEventListener('pointerup', this.onDragUp);
    this.canvas.removeEventListener('contextmenu', this.onCanvasContextMenu);
    this.dragBtn = -1;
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
    if (!this.attachedFlag) return;
    if (this._mode === 'followRandom' || this._mode === 'followPick') {
      this.followTick(dt);
      return;
    }
    if (this._mode !== 'free') return; // freeDrive: main's ChaseCam owns the view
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

  /** S8 follow modes (§3.15): chase the followed civvy. followRandom
   *  re-picks on the title FOLLOW_S cadence; followPick keeps the pinned
   *  car until the next click. NaN pose = no cars: keep the last pose.
   *  The chase offset is placed directly (hard cut on re-pick, exactly
   *  like the title attract cam) — the car itself moves smoothly. */
  private readonly _followPos = new THREE.Vector3();

  private followTick(dt: number): void {
    const src = this.followSource;
    if (!src) return;
    if (this._mode === 'followRandom') {
      this.followT += dt;
      if (this.followT >= FOLLOW_S) { this.followT = 0; src.pickRandom(); }
    }
    const yaw = src.pose(this._followPos);
    if (!Number.isFinite(yaw)) return; // no cars: freeze on the last pose
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw); // travel dir (placeAt conv.)
    this.pos.set(
      this._followPos.x - fx * FOLLOW_BACK,
      this._followPos.y + FOLLOW_UP,
      this._followPos.z - fz * FOLLOW_BACK,
    );
    // Face the car: forward = (−sin yaw, 0, −cos yaw) must point (fx, fz);
    // pitch down by the chase triangle (positive = looking down).
    this.yaw = Math.atan2(-fx, -fz) / RAD;
    this.pitch = Math.atan2(FOLLOW_UP, FOLLOW_BACK) / RAD;
    this.applyToCamera();
  }

  /** §3.19 slider fields (clamped — a NaN/0 speed would wedge the fly cam). */
  setSpeed(f: number): void { this.speed = CLAMP(f, 1, 500); }
  setSensitivity(f: number): void { this.sensitivity = CLAMP(f, 0.005, 1); }

  /** S8 canvas input: followPick picks the civvy under the cursor;
   *  freeDrive clicks a map point (ray → y=0 plane; nearestIndex lands the
   *  car on the road anyway — placeAt re-seats along the nearest sample).
   *  Free mode belongs to the item layer; locked cursors to mouse-look. */
  private readonly _ray = new THREE.Raycaster();
  private readonly _ndc = new THREE.Vector2();

  // ── drag-look state (operator 2026-12-16) ─────────────────────────────────
  private dragBtn = -1;
  private dragX = 0;
  private dragY = 0;
  private dragging = false;
  /** Movement below this stays a click (pick/place/commit); above it, look. */
  private static readonly DRAG_PX = 4;

  /** Hold LMB/RMB and move to steer the view — the mouse registers without
   *  the hidden X key. Click semantics are untouched: the canvas handlers act
   *  on pointerDOWN, so a press that never crosses the threshold is still a
   *  plain click, and a drag starts only after the threshold. Touch drags are
   *  left to the touch controls; pointer lock (X) owns the mouse meanwhile. */
  private readonly onDragMove = (e: PointerEvent): void => {
    if (!this.attachedFlag || this.dragBtn === -1) return;
    if (document.pointerLockElement) return; // locked: onMouseMove owns look
    const dx = e.clientX - this.dragX;
    const dy = e.clientY - this.dragY;
    this.dragX = e.clientX;
    this.dragY = e.clientY;
    if (!this.dragging) {
      if (Math.abs(dx) + Math.abs(dy) < EditorCam.DRAG_PX) return;
      this.dragging = true;
    }
    // Same convention as the locked mousemove: right → turn right, up → look up.
    this.yaw -= dx * this.sensitivity;
    this.pitch = CLAMP(this.pitch + dy * this.sensitivity, -89, 89);
    this.applyToCamera();
  };

  private readonly onDragUp = (e: PointerEvent): void => {
    if (e.button === this.dragBtn) { this.dragBtn = -1; this.dragging = false; }
  };

  /** Edit mode owns the right button (cancel = itemLayer §3.11, drag-look =
   *  here): the browser context menu never belongs on the edit canvas. */
  private readonly onCanvasContextMenu = (e: MouseEvent): void => {
    if (this.attachedFlag) e.preventDefault();
  };

  private readonly onCanvasPointerDown = (e: PointerEvent): void => {
    if (!this.attachedFlag) return;
    if (e.pointerType !== 'touch' && !document.pointerLockElement
      && (e.button === 0 || e.button === 2)) {
      this.dragBtn = e.button;
      this.dragX = e.clientX;
      this.dragY = e.clientY;
      this.dragging = false;
    }
    if (e.button !== 0) return;
    if (document.pointerLockElement) return;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this._ndc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    if (this._mode === 'followPick') {
      const src = this.followSource;
      if (!src) return;
      this._ray.setFromCamera(this._ndc, this.camera);
      const i = src.pickByRay(this._ray);
      if (i >= 0) { src.setIndex(i); this.followT = 0; }
      return;
    }
    if (this._mode === 'freeDrive' && this.onDriveClick) {
      this._ray.setFromCamera(this._ndc, this.camera);
      const o = this._ray.ray.origin;
      const d = this._ray.ray.direction;
      if (d.y >= -0.02) return; // skyward click: nothing to drive to
      const t = -o.y / d.y;
      this.onDriveClick(o.x + d.x * t, o.z + d.z * t);
    }
  };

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
