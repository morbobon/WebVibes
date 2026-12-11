import * as THREE from 'three';
import { applyStrobePalette, buildCruiserMesh, createCruiserMats, type CruiserMats } from '../cars/cruiserMesh';
import { MODES, type ModeId } from '../modes/registry';
import { TRACKS } from '../world/trackDef';

// TDD §3.7 — the menu *is* the game: a bounded live scene, same 8 ms budget.
// Hero car idles on the spawn ribbon (suspension breathing lives in
// Car.idleBob), two parked cruisers strobe behind it on a shared phase
// (fog + bloom radius fake the out-of-focus blur — no DoF pass), and the
// camera rides a slow closed Catmull-Rom orbit (~40 s loop) looking at the
// car. Two selectors: A/D picks the mode, W/S picks the track (which live
// rebuilds the world behind the menu); Enter launches.
const ORBIT_SECONDS = 40;
// insertion order, minus the drag strip (a mode-only world, not a menu track)
const TRACK_ORDER = Object.keys(TRACKS).filter((id) => id !== 'drag');

interface Cruiser {
  group: THREE.Group;
}

export class TitleScreen {
  /** Elapsed title time in seconds (drives the idle bob + strobes). */
  elapsed = 0;
  /** Set while the credits overlay is up: swallow every key/click. */
  blocked = false;
  private active = false;
  /** When enter() last ran — swallows the result-screen Enter that re-activates us. */
  private enteredAt = 0;
  private modeIndex = 0;
  private trackIndex = 0;
  /** Host-dependent mode filter — e.g. an unreachable MP relay hides its entry. */
  private modeOk: (id: ModeId) => boolean = () => true;
  private readonly overlay: HTMLElement;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly cruisers: Cruiser[] = [];
  private readonly mats: CruiserMats = createCruiserMats();
  private orbit = new THREE.CatmullRomCurve3();
  private readonly lookAt = new THREE.Vector3();

  constructor(
    scene: THREE.Scene, camera: THREE.PerspectiveCamera,
    private readonly onStart: (mode: ModeId) => void,
    private readonly onTrackChange: (trackId: string) => void,
    private readonly onCredits?: () => void,
  ) {
    this.scene = scene;
    this.camera = camera;
    this.overlay = document.createElement('div');
    this.overlay.className = 'title-overlay';
    this.overlay.innerHTML = `
      <div class="title-logo">OUTRUN&thinsp;//&thinsp;86</div>
      <div class="title-sel">
        <div class="sel-row"><span class="sel-label">MODE</span><span class="arrow" data-act="m-1">&#9666;</span><span class="sel-val" id="mode-name"></span><span class="arrow" data-act="m1">&#9656;</span></div>
        <div class="sel-row"><span class="sel-label">TRACK</span><span class="arrow" data-act="t-1">&#9666;</span><span class="sel-val" id="track-name"></span><span class="arrow" data-act="t1">&#9656;</span></div>
      </div>
      <div class="title-hint" id="mode-hint"></div>
      <div class="title-prompt">A/D mode &nbsp;·&nbsp; W/S track &nbsp;·&nbsp; ENTER</div>
      <div class="title-credits" data-act="credits">CREDITS &nbsp;·&nbsp; C</div>`;
    document.body.appendChild(this.overlay);

    window.addEventListener('keydown', this.onKey);
    window.addEventListener('pointerdown', this.onPointer);
    const bind = (act: string, fn: () => void): void => {
      this.overlay.querySelector(`[data-act="${act}"]`)!.addEventListener('pointerdown', (e) => { e.stopPropagation(); fn(); });
    };
    bind('m-1', () => this.cycleMode(-1));
    bind('m1', () => this.cycleMode(1));
    bind('t-1', () => this.cycleTrack(-1));
    bind('t1', () => this.cycleTrack(1));
    bind('credits', () => this.onCredits?.());
  }

  /** Week 11 accessibility: CVD-safe strobe hues on the title cruisers too. */
  setStrobePalette(colorblind: boolean): void { applyStrobePalette(this.mats, colorblind); }

  private readonly onKey = (e: KeyboardEvent): void => {
    if (!this.active || this.blocked || this.reactivated()) return;
    switch (e.code) {
      case 'Enter': case 'NumpadEnter': case 'Space': this.begin(); break;
      case 'KeyA': case 'ArrowLeft': this.cycleMode(-1); e.preventDefault(); break;
      case 'KeyD': case 'ArrowRight': this.cycleMode(1); e.preventDefault(); break;
      case 'KeyW': case 'ArrowUp': this.cycleTrack(-1); e.preventDefault(); break;
      case 'KeyS': case 'ArrowDown': this.cycleTrack(1); e.preventDefault(); break;
      case 'KeyC': this.onCredits?.(); break;
    }
  };

  private readonly onPointer = (): void => {
    if (this.active && !this.blocked && !this.reactivated()) this.begin();
  };

  /**
   * True for a brief window after enter(): the result-screen Enter that calls
   * backToTitle() → enter() is the SAME event that would otherwise hit us here
   * (both listeners sit on window), instantly relaunching a run. Swallow it.
   */
  private reactivated(): boolean {
    return performance.now() - this.enteredAt < 400;
  }

  /**
   * Single-build hosting contract: main.ts probes the derived relay endpoint
   * once and disables MULTIPLAYER on hosts without it (static GitHub Pages
   * serves no /ws). Re-clamps the selection so a just-disabled mode can't
   * stay highlighted; cycleMode skips disabled entries entirely.
   */
  setModeOk(fn: (id: ModeId) => boolean): void {
    this.modeOk = fn;
    if (!this.modeOk(MODES[this.modeIndex].id)) {
      for (let step = 1; step < MODES.length; step++) {
        const j = (this.modeIndex + step) % MODES.length;
        if (this.modeOk(MODES[j].id)) { this.modeIndex = j; break; }
      }
    }
    if (this.active) this.refresh();
  }

  private cycleMode(delta: number): void {
    // Skip host-disabled modes — the selector must never land on one.
    for (let step = 0; step < MODES.length; step++) {
      this.modeIndex = (this.modeIndex + delta + MODES.length) % MODES.length;
      if (this.modeOk(MODES[this.modeIndex].id)) break;
    }
    this.refresh();
  }

  private cycleTrack(delta: number): void {
    this.trackIndex = (this.trackIndex + delta + TRACK_ORDER.length) % TRACK_ORDER.length;
    this.refresh();
    this.onTrackChange(TRACK_ORDER[this.trackIndex]);
  }

  private refresh(): void {
    const m = MODES[this.modeIndex];
    this.overlay.querySelector('#mode-name')!.textContent = m.name;
    this.overlay.querySelector('#mode-hint')!.textContent = m.hint;
    this.overlay.querySelector('#track-name')!.textContent = TRACKS[TRACK_ORDER[this.trackIndex]].name;
  }

  /** Rebuild the orbit + parked cruisers around the (possibly moved) car. */
  private buildScene(carPos: THREE.Vector3, carYaw: number): void {
    for (const c of this.cruisers) this.scene.remove(c.group);
    this.cruisers.length = 0;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const r = 9.5 + (i % 3) * 1.7;
      pts.push(new THREE.Vector3(
        carPos.x + Math.sin(a) * r,
        carPos.y + 1.7 + (i % 2) * 2.3,
        carPos.z + Math.cos(a) * r,
      ));
    }
    this.orbit = new THREE.CatmullRomCurve3(pts, true, 'catmullrom', 0.6);
    this.lookAt.set(carPos.x, carPos.y + 1.0, carPos.z);
    const fx = -Math.sin(carYaw), fz = -Math.cos(carYaw);
    const rx = Math.cos(carYaw), rz = -Math.sin(carYaw);
    const spots: [number, number][] = [[30, 9], [35, -8]];
    for (const [back, side] of spots) {
      const c: Cruiser = { group: buildCruiserMesh(this.mats) };
      const px = carPos.x - fx * back + rx * side;
      const pz = carPos.z - fz * back + rz * side;
      c.group.position.set(px, 0, pz);
      c.group.rotation.y = Math.atan2(-(carPos.x - px), -(carPos.z - pz));
      this.cruisers.push(c);
      this.scene.add(c.group);
    }
  }

  /** Re-seat the live scene after a track rebuild (no guard reset). */
  rebuildScene(carPos: THREE.Vector3, carYaw: number): void {
    this.buildScene(carPos, carYaw);
  }

  enter(carPos: THREE.Vector3, carYaw: number, _trackName: string): void {
    this.active = true;
    this.enteredAt = performance.now();
    this.elapsed = 0;
    this.overlay.classList.add('show');
    this.refresh();
    this.buildScene(carPos, carYaw);
  }

  exit(): void {
    this.active = false;
    this.overlay.classList.remove('show');
    // Mesh/materials are module-shared (cruiserMesh.ts) — never dispose here.
    for (const c of this.cruisers) this.scene.remove(c.group);
    this.cruisers.length = 0;
  }

  update(dt: number): void {
    if (!this.active) return;
    this.elapsed += dt;
    const t = (this.elapsed % ORBIT_SECONDS) / ORBIT_SECONDS;
    this.camera.position.copy(this.orbit.getPointAt(t));
    this.camera.lookAt(this.lookAt);
    const phase = this.elapsed * 6.5;
    this.mats.red.emissiveIntensity = 1.2 + 5.5 * Math.max(0, Math.sin(phase));
    this.mats.blue.emissiveIntensity = 1.2 + 5.5 * Math.max(0, Math.sin(phase + Math.PI));
  }

  private begin(): void {
    if (!this.active || !this.modeOk(MODES[this.modeIndex].id)) return;
    this.exit();
    this.onStart(MODES[this.modeIndex].id);
  }
}