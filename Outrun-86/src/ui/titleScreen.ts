import * as THREE from 'three';
import { PAINT_SWATCHES, HERO_CAR_IDS, HERO_CAR_NAMES, type HeroCarId } from '../cars/heroModel';
import { MODES, type ModeId } from '../modes/registry';
import { TRACKS } from '../world/trackDef';

// TDD §3.7 — the menu *is* the game: a bounded live scene, same 8 ms budget.
// Phase 24 attract pass (operator: "make the start screen a view of the city
// at sunset clear sky. Lots of traffic, camera follows a random car. Then
// after 10sec of no input, show just the title of the game while starting to
// cycle each track. On user input show the menu again"): the title rides a
// live camera behind the menu — the dense civvy flow on the current track,
// the camera chasing a random car (hard cut every FOLLOW_S s, exponential
// smoothing between). After ATTRACT_AFTER s without input the menu folds to
// the bare logo while the world cycles through TRACK_ORDER; ANY input brings
// the menu back (and that first input never launches). Launching belongs to
// the START button (or Enter/Space on the keyboard) — clicking anywhere used
// to start a race and no longer does. The parked cruisers that used to strobe
// behind the hero are gone (operator 2026-12-14: no cops on the title), and
// the hero-idle orbit stays as the fallback camera when no follow source is
// wired. Two selectors: A/D picks the mode,
// W/S picks the track (which live rebuilds the world behind the menu).
const ORBIT_SECONDS = 40;    // fallback orbit when the follow source is idle
const ATTRACT_AFTER = 10;    // s without input → menu folds to logo + cycling
// Operator 2026-12-14 round 3: "stay a bit longer on each track" — 6 s read
// as a strobe behind the world rebuild; 12 s lets the stage actually land.
const TRACK_CYCLE_S = 12;    // s each attract track is displayed
const FOLLOW_S = 7;          // s before the camera cuts to the next random car
// Slow orbit around the car in focus (operator round 3: "let the camera
// slowly orbit the car in focus") — rad/s; a full circle in ~57 s.
const FOLLOW_ORBIT_SPEED = 0.11;
const FOLLOW_ORBIT_R = 8.5;
const FOLLOW_ORBIT_H = 3.0;
// insertion order, minus the drag strip (a mode-only world, not a menu track)
const TRACK_ORDER = Object.keys(TRACKS).filter((id) => id !== 'drag');
// Operator batch 2026-12-14 ("cool subtitle at the bottom with the name of
// the track"): a per-stage flourish pairs with the track name in the bottom
// strip; the attract cycler refreshes it on every stage switch.
const TRACK_TAGLINES: Record<string, string> = {
  mountains: 'ALPINE SWITCHBACKS',
  city: 'NEON GRID AFTER DARK',
  bay: 'COASTLINE RUN',
  highland: 'MOORLAND CANYONS',
  nordic: 'FROZEN PASS',
  desert: 'SANDSEA ROUTE',
  drag: 'QUARTER MILE',
};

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
  /** CAR row batch: hero car selector index into HERO_CAR_IDS (0 = Porsche,
   *  the operator default). The mount itself lives in Car.setCar. */
  private carIndex = 0;
  /** Fires on every CAR pick (arrows, keys, sync): main swaps the mount and
   *  persists the choice. */
  onCarChange: ((id: HeroCarId) => void) | null = null;
  // Phase 24 attract state machine: idle accrues while the menu is up; at
  // ATTRACT_AFTER it folds to the bare logo and cycles the tracks; any input
  // wakes the menu (syncing the selector to the world the cycler landed on).
  private idle = 0;
  private attract = false;
  private attractIdx = 0;
  private attractT = 0;
  // Follow camera: main.ts wires pick/pose writers backed by the title
  // traffic fleet. camPos/camLook smooth toward a pose behind the followed
  // car; camCut snaps on target switches (cinematic cut).
  private readonly camPos = new THREE.Vector3();
  private readonly camLook = new THREE.Vector3();
  private readonly desiredPos = new THREE.Vector3();
  private readonly desiredLook = new THREE.Vector3();
  private readonly tmpPos = new THREE.Vector3();
  private camCut = true;
  private followT = 0;
  // Operator 2026-12-14 ("add this perspective once every 5 camera changes for
  // the screensaver mode"): every 5th cut flies the LOW ROAD CAM from the crop
  // — camera ~0.4 m over the asphalt a few car-lengths behind the followed
  // civvy, four metres to its left so the car rides in frame on the right.
  private cutCount = 0;
  private roadCam = false;
  /** Continuous orbit angle around the followed car (rad). */
  private orbitA = 0;
  /** Fires when the menu folds to / wakes from the screensaver (main.ts dips
   *  the screen fade over it — operator round 3: smooth screen changes). */
  onScreenDip: (() => void) | null = null;
  private camPick: (() => void) | null = null;
  private camPose: ((outPos: THREE.Vector3) => number) | null = null;
  /** Host-dependent mode filter — e.g. an unreachable MP relay hides its entry. */
  private modeOk: (id: ModeId) => boolean = () => true;
  /** Paint swatch strip (operator: "let's add color selection to the car"):
   *  one chip per PAINT_SWATCHES entry; the .sel ring follows car.paintHex. */
  private readonly paintChips: { el: HTMLButtonElement; hex: number }[] = [];
  private getPaintHex: (() => number) | null = null;
  private setPaintHex: ((hex: number) => void) | null = null;
  private readonly overlay: HTMLElement;
  private readonly camera: THREE.PerspectiveCamera;
  private orbit = new THREE.CatmullRomCurve3();
  private readonly lookAt = new THREE.Vector3();

  constructor(
    _scene: THREE.Scene, camera: THREE.PerspectiveCamera,
    private readonly onStart: (mode: ModeId) => void,
    private readonly onTrackChange: (trackId: string) => void,
    private readonly onCredits?: () => void,
  ) {
    this.camera = camera;
    this.overlay = document.createElement('div');
    this.overlay.className = 'title-overlay';
    this.overlay.innerHTML = `
      <div class="title-logo">OUTRUN&thinsp;//&thinsp;86</div>
      <div class="title-sel">
        <div class="sel-row"><span class="sel-label">MODE</span><span class="arrow" data-act="m-1">&#9666;</span><span class="sel-val" id="mode-name"></span><span class="arrow" data-act="m1">&#9656;</span></div>
        <div class="sel-row"><span class="sel-label">TRACK</span><span class="arrow" data-act="t-1">&#9666;</span><span class="sel-val" id="track-name"></span><span class="arrow" data-act="t1">&#9656;</span></div>
        <div class="sel-row"><span class="sel-label">CAR</span><span class="arrow" data-act="c-1">&#9666;</span><span class="sel-val" id="car-name"></span><span class="arrow" data-act="c1">&#9656;</span></div>
        <div class="sel-row" data-paint-row><span class="sel-label">PAINT</span><span class="title-paint-row" data-paint></span></div>
      </div>
      <button type="button" class="title-start" data-act="start">START</button>
      <div class="title-hint" id="mode-hint"></div>
      <div class="title-prompt">A/D mode &nbsp;·&nbsp; W/S track &nbsp;·&nbsp; Q/E car &nbsp;·&nbsp; ENTER</div>
      <div class="title-credits" data-act="credits">CREDITS &nbsp;·&nbsp; C</div>
      <div class="title-track-sub"><span class="sub-name" id="sub-name"></span><span class="sub-tag" id="sub-tag"></span></div>`;
    // Swatch chip styles ride in a scoped <style> block next to the DOM that
    // builds them: index.html owns the menu chrome and stays untouched, so
    // the paint strip carries its own CSS in the house language (#3a4152 chip
    // border, #59ffc2 hover + selection ring/glow; font/size inherited from
    // .title-overlay).
    const css = document.createElement('style');
    css.textContent = `
      .title-overlay .title-paint-row {
        display: inline-flex; flex-wrap: wrap; gap: 5px; vertical-align: middle;
        margin-left: 8px; pointer-events: auto; /* overlay itself is pointer-events: none */
      }
      .title-overlay .paint-chip {
        width: 16px; height: 16px; padding: 0; cursor: pointer;
        border: 1px solid #3a4152; border-radius: 3px;
      }
      .title-overlay .paint-chip:hover { border-color: #59ffc2; }
      .title-overlay .paint-chip.sel {
        border-color: #59ffc2; box-shadow: 0 0 8px rgba(89, 255, 194, 0.45);
      }
      /* CAR row batch: the PAINT strip repaints the Audi only — while the
         Porsche (factory livery) is mounted the row dims and stops eating
         clicks instead of silently doing nothing. */
      .title-overlay [data-paint-row].muted .paint-chip {
        opacity: 0.3; pointer-events: none;
      }`;
    document.head.appendChild(css);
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
    bind('c-1', () => this.cycleCar(-1));
    bind('c1', () => this.cycleCar(1));
    bind('credits', () => this.onCredits?.());
    // Phase 24: START owns the launch. 'click' (not just pointerdown) so the
    // native Enter/Space activation on the focused button also starts — the
    // window-level key handler defers to it (see onKey's button guard).
    this.overlay.querySelector('[data-act="start"]')!
      .addEventListener('click', (e) => { e.stopPropagation(); this.begin(); });

    // PAINT strip (operator: "let's add color selection to the car"): one
    // chip per PAINT_SWATCHES entry. pointerdown only swallows the tap (it
    // must not reach window-level handlers); selection rides 'click' so
    // Enter/Space on a focused chip behaves like every other button in the UI.
    const row = this.overlay.querySelector('[data-paint]')!;
    for (const sw of PAINT_SWATCHES) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'paint-chip';
      chip.style.background = `#${sw.hex.toString(16).padStart(6, '0')}`;
      chip.title = sw.name.toUpperCase();
      chip.setAttribute('aria-label', `paint ${sw.name}`);
      chip.addEventListener('pointerdown', (e) => e.stopPropagation());
      chip.addEventListener('click', () => this.pick(sw.hex));
      row.appendChild(chip);
      this.paintChips.push({ el: chip, hex: sw.hex });
    }
  }

  /**
   * Paint swatch wiring (operator: "let's add color selection to the car"):
   * getHex reads the car's body color (the ring syncs on open and after the
   * L scheme cycle), setHex fires when a chip is activated. main.ts calls
   * this once at boot.
   */
  setPaintControls(getHex: () => number, setHex: (hex: number) => void): void {
    this.getPaintHex = getHex;
    this.setPaintHex = setHex;
    this.refreshPaint();
  }

  /** Re-read the car's color and re-ring the chips (enter() + main.ts L key). */
  refreshPaint(): void {
    if (!this.getPaintHex) return;
    const hex = this.getPaintHex();
    for (const { el, hex: h } of this.paintChips) el.classList.toggle('sel', h === hex);
  }

  private pick(hex: number): void {
    this.idle = 0; // a chip click is input too (its pointerdown stops there)
    // The Porsche keeps its factory livery: the strip is dimmed/inert then,
    // this gate is the belt behind the CSS.
    if (this.carId === 'porsche') return;
    this.setPaintHex?.(hex);
    this.refreshPaint();
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    if (!this.active || this.blocked || this.reactivated()) return;
    // The PAINT chips and the START button are real buttons: Space/Enter on
    // a focused control activates it natively — the window-level launch keys
    // must not double-fire on it.
    if ((e.code === 'Space' || e.code === 'Enter' || e.code === 'NumpadEnter')
      && e.target instanceof HTMLButtonElement
      && (e.target.classList.contains('paint-chip') || e.target.classList.contains('title-start'))) return;
    // Phase 24: the FIRST input while the menu is folded only restores it —
    // it must never launch a race the user did not explicitly ask for.
    if (this.attract) { this.wake(); return; }
    this.idle = 0;
    switch (e.code) {
      case 'Enter': case 'NumpadEnter': case 'Space': this.begin(); break;
      case 'KeyA': case 'ArrowLeft': this.cycleMode(-1); e.preventDefault(); break;
      case 'KeyD': case 'ArrowRight': this.cycleMode(1); e.preventDefault(); break;
      case 'KeyW': case 'ArrowUp': this.cycleTrack(-1); e.preventDefault(); break;
      case 'KeyS': case 'ArrowDown': this.cycleTrack(1); e.preventDefault(); break;
      case 'KeyQ': this.cycleCar(-1); e.preventDefault(); break;
      case 'KeyE': this.cycleCar(1); e.preventDefault(); break;
      case 'KeyC': this.onCredits?.(); break;
    }
  };

  /** Phase 24: a tap/click no longer launches the race — it only (re-)shows
   *  the menu. Launching belongs to the START button (or Enter/Space). */
  private readonly onPointer = (): void => {
    if (!this.active || this.blocked || this.reactivated()) return;
    this.wake();
  };

  /** Reset the idle clock; if the menu was folded (attract), bring it back
   *  and sync the track selector to the world the cycler landed on. */
  private wake(): void {
    this.idle = 0;
    if (!this.attract) return;
    this.attract = false;
    this.overlay.classList.remove('attract');
    this.trackIndex = this.attractIdx;
    this.refresh();
    this.onScreenDip?.();
  }

  private enterAttract(): void {
    this.attract = true;
    this.attractIdx = this.trackIndex;
    this.attractT = 0;
    this.overlay.classList.add('attract');
    this.onScreenDip?.();
  }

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
    this.wake(); // an arrow click is input too (its pointerdown stops there)
    // Skip host-disabled modes — the selector must never land on one.
    for (let step = 0; step < MODES.length; step++) {
      this.modeIndex = (this.modeIndex + delta + MODES.length) % MODES.length;
      if (this.modeOk(MODES[this.modeIndex].id)) break;
    }
    this.refresh();
  }

  private cycleTrack(delta: number): void {
    this.wake();
    this.trackIndex = (this.trackIndex + delta + TRACK_ORDER.length) % TRACK_ORDER.length;
    this.refresh();
    this.onTrackChange(TRACK_ORDER[this.trackIndex]);
  }

  private refresh(): void {
    const m = MODES[this.modeIndex];
    this.overlay.querySelector('#mode-name')!.textContent = m.name;
    this.overlay.querySelector('#mode-hint')!.textContent = m.hint;
    // The attract cycler advances attractIdx, NOT trackIndex — reading the
    // latter froze the bottom strip on the boot track while the world cycled
    // past it (operator 2026-12-14 round 4: "the subtitle is wrong" over a
    // desert stage that read CITY LIGHTS · NEON GRID AFTER DARK).
    const tdef = TRACKS[TRACK_ORDER[this.attract ? this.attractIdx : this.trackIndex]];
    this.overlay.querySelector('#track-name')!.textContent = tdef.name;
    // Bottom subtitle: track name + per-stage flourish (also rides the attract
    // cycler — update() refreshes on every cycle step).
    this.overlay.querySelector('#sub-name')!.textContent = tdef.name;
    this.overlay.querySelector('#sub-tag')!.textContent = TRACK_TAGLINES[tdef.id] ?? '';
    this.overlay.querySelector('#car-name')!.textContent = HERO_CAR_NAMES[HERO_CAR_IDS[this.carIndex]];
    // PAINT repaints the Audi only: dim + inert the strip while the Porsche
    // (factory livery) is mounted.
    this.overlay.querySelector('[data-paint-row]')!
      .classList.toggle('muted', HERO_CAR_IDS[this.carIndex] === 'porsche');
  }

  /** CAR row batch: cycle the hero selector and fire the swap. */
  private cycleCar(delta: number): void {
    this.wake();
    this.carIndex = (this.carIndex + delta + HERO_CAR_IDS.length) % HERO_CAR_IDS.length;
    this.refresh();
    this.onCarChange?.(HERO_CAR_IDS[this.carIndex]);
  }

  /** Boot/save sync: point the selector at the persisted car without firing. */
  setCarIndex(id: HeroCarId): void {
    const i = HERO_CAR_IDS.indexOf(id);
    if (i >= 0) this.carIndex = i;
    this.refresh();
  }

  get carId(): HeroCarId { return HERO_CAR_IDS[this.carIndex]; }

  /** Rebuild the camera orbit around the (possibly moved) car. The parked
   *  cruisers that used to strobe here are gone (operator 2026-12-14: "don't
   *  show the cops and the player's car during [the title]") — the attract
   *  world is traffic-only now, so no deco fleet is staged. */
  private buildScene(carPos: THREE.Vector3, _carYaw: number): void {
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
  }

  /** Re-seat the live scene after a track rebuild (no guard reset). */
  rebuildScene(carPos: THREE.Vector3, carYaw: number): void {
    this.buildScene(carPos, carYaw);
    this.resetFollow(); // the world moved — re-pick a car and cut to it
  }

  /** Phase 24 camera source: main.ts wires the title traffic fleet — pick()
   *  chooses a random civvy, pose(out) writes its world position and returns
   *  its travel yaw (NaN = unavailable → the hero-orbit fallback rides). */
  setFollowSource(pick: () => void, pose: (outPos: THREE.Vector3) => number): void {
    this.camPick = pick;
    this.camPose = pose;
    this.resetFollow();
  }

  /** Public re-pick for track rebuilds outside enter() (main.ts loadTrack). */
  refollow(): void { this.resetFollow(); }

  /** Re-pick the followed car and snap the camera to it (cut, not a lerp
   *  across the map). Called on enter, on track rebuilds, and by the source. */
  private resetFollow(): void {
    this.followT = 0;
    this.camCut = true;
    this.noteCut();
    this.camPick?.();
  }

  /** One camera change happened: every 5th gets the low road-cam shot. */
  private noteCut(): void {
    this.cutCount++;
    this.roadCam = this.cutCount % 5 === 0;
  }

  enter(carPos: THREE.Vector3, carYaw: number, trackId: string): void {
    this.active = true;
    this.enteredAt = performance.now();
    this.elapsed = 0;
    this.idle = 0;
    this.attract = false;
    this.attractT = 0;
    this.overlay.classList.remove('attract');
    this.overlay.classList.add('show');
    // Sync the selector to the world behind the menu (boot = city; after a
    // race the selector already matches; post-attract the cycler's track).
    const ti = TRACK_ORDER.indexOf(trackId);
    if (ti >= 0) this.trackIndex = ti;
    this.refresh();
    this.refreshPaint(); // ring the car's current color the moment the menu is up
    this.buildScene(carPos, carYaw);
    this.resetFollow();
  }

  exit(): void {
    this.active = false;
    this.attract = false;
    this.overlay.classList.remove('show', 'attract');
  }

  update(dt: number): void {
    if (!this.active) return;
    this.elapsed += dt;
    // Phase 24 attract machine — frozen while the pause/credits overlay covers
    // the menu (blocked): no idle accrual, no track cycling behind a modal.
    if (!this.blocked) {
      this.idle += dt;
      if (!this.attract && this.idle >= ATTRACT_AFTER) this.enterAttract();
      if (this.attract) {
        this.attractT += dt;
        if (this.attractT >= TRACK_CYCLE_S) {
          this.attractT = 0;
          this.attractIdx = (this.attractIdx + 1) % TRACK_ORDER.length;
          this.refresh(); // the bottom subtitle follows the cycled stage
          this.onTrackChange(TRACK_ORDER[this.attractIdx]);
        }
      }
    }
    this.followTick(dt);
  }

  /** Chase the random civvy: hard cut every FOLLOW_S s, exponential smoothing
   *  between. Falls back to the slow hero orbit when no follow source is wired
   *  or the fleet has no cars (headless audits, pre-boot frames). */
  private followTick(dt: number): void {
    if (this.camPick && this.camPose) {
      this.followT += dt;
      if (this.followT >= FOLLOW_S) {
        this.followT = 0;
        this.camPick();
        this.camCut = true;
        this.noteCut();
      }
      const yaw = this.camPose(this.tmpPos);
      if (!Number.isNaN(yaw)) {
        if (this.roadCam) {
          // Low road cam: placeAt's yaw convention is atan2(−tx, −tz), so the
          // travel direction is (−sin yaw, −cos yaw) and the side vector is
          // (tz, −tx) = (−cos yaw, sin yaw). The lens sits ON the pavement —
          // round 1 put it 4 m left (off the road on any banked shoulder) and
          // car.y − 0.3 (BELOW the asphalt once the course elevation lifts the
          // ribbon), so the frame filled with unlit void (operator: "too low").
          // Now: 1.4 m left of the followed car (keeps it in frame right, still
          // inside the edge line) and ~1.2 m over the road surface.
          const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
          const rx = -Math.cos(yaw), rz = Math.sin(yaw);
          this.desiredPos.set(
            this.tmpPos.x - rx * 1.4 - fx * 7,
            this.tmpPos.y + 0.55,
            this.tmpPos.z - rz * 1.4 - fz * 7,
          );
          this.desiredLook.set(
            this.tmpPos.x + fx * 26,
            this.tmpPos.y + 1.5,
            this.tmpPos.z + fz * 26,
          );
        } else {
        // Slow orbit around the car in focus (operator 2026-12-14 round 3):
        // the angle drifts continuously and the pose chases it with the
        // existing smoothing; a follow re-pick cuts to the new car at the
        // CURRENT angle, so cuts never jump the orbit. (yaw kept for the
        // NaN gate above — the orbit is yaw-independent by design.)
        this.orbitA += FOLLOW_ORBIT_SPEED * dt;
        this.desiredPos.set(
          this.tmpPos.x + Math.sin(this.orbitA) * FOLLOW_ORBIT_R,
          this.tmpPos.y + FOLLOW_ORBIT_H,
          this.tmpPos.z + Math.cos(this.orbitA) * FOLLOW_ORBIT_R,
        );
        this.desiredLook.set(this.tmpPos.x, this.tmpPos.y + 1.1, this.tmpPos.z);
        }
        if (this.camCut) {
          this.camCut = false;
          this.camPos.copy(this.desiredPos);
          this.camLook.copy(this.desiredLook);
        } else {
          const k = 1 - Math.exp(-3 * dt);
          this.camPos.lerp(this.desiredPos, k);
          this.camLook.lerp(this.desiredLook, k);
        }
        this.camera.position.copy(this.camPos);
        this.camera.lookAt(this.camLook);
        return;
      }
    }
    const t = (this.elapsed % ORBIT_SECONDS) / ORBIT_SECONDS;
    this.camera.position.copy(this.orbit.getPointAt(t));
    this.camera.lookAt(this.lookAt);
  }

  private begin(): void {
    if (!this.active || !this.modeOk(MODES[this.modeIndex].id)) return;
    // Belt-and-braces: the folded menu never shows START, and onKey wakes on
    // the first attract input — a launch always takes a deliberate second act.
    if (this.attract) { this.wake(); return; }
    this.exit();
    this.onStart(MODES[this.modeIndex].id);
  }
}