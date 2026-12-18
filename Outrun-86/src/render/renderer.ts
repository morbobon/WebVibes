import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { createCRTPass } from './post/crtPass';
import { createGradePass, GRADE_GRAIN } from './post/gradePass';
import { createHdrClampPass } from './post/hdrClampPass';
import { createLensFlarePass } from './post/lensFlarePass';
import { Skidmarks } from './effects/skidmarks';
import { Smoke } from './effects/smoke';
import { HazeBands, type MoodId } from './sky';
import type { RapierVehicle } from '../physics/vehicle';
import { SsaoSystem } from './ssao';
import { SsrPass } from './ssr';

// TDD §3.1 — the whole post chain:
//   RenderPass → [AO composite → SSR] → HdrClamp(1.35) → UnrealBloom
//   (threshold 1.0 on the HalfFloat HDR buffer, so only emissives with
//   intensity > 1 glow — "selective" without the two-pass layer trick)
//   → LensFlare (phase 21 rebuild: ONE anchored sun source — ghosts/streak/
//     halo composited from a single uv the kit projects per frame; +1
//     fullscreen draw, auto-disabled at the res-ladder floor)
//   → OutputPass (applies renderer.toneMapping = ACES + sRGB conversion)
//   → [CRT ShaderPass, disabled until C64/Synth mode toggles it on (§3.8 #1):
//      appended AFTER OutputPass so it scans the final sRGB image, not linear HDR).
// Antialiasing comes from MSAA on the composer target (samples: 4), not a pass.
//
// Realism pass — ATMOSPHERE & FX batch: RenderKit owns three scene systems,
// installed at construction (it is their only per-frame driver):
//   • HazeBands (sky.ts): 3 camera-following fbm haze rings — ≤3 draws.
//   • Skidmarks: one pooled ribbon draw (400 quads worst case) — +1 draw.
//   • Smoke: one instanced billboard draw (200 quads) — +1 draw.
// Combined GPU estimate ≤ ~0.8 ms worst case against the ≤1.5 ms batch budget
// (audit box: ~4 ms frame inside the 8 ms band). Worst-case added draws: +6.
//
// INTEGRATOR CONTRACT (main.ts) — per-frame call order:
//   1. (sim)    vehicle.step(...)                — unchanged
//   2. (render) car.applyRenderPose(alpha)       — unchanged
//   3. (render) kit.updateFx(frameDt, vehicle, camera.position, car.renderYaw)
//      — after cam.update, beside sky.update; ticks flare gate → haze →
//      skidmarks → smoke; allocates nothing; safe on the title screen
//      (parked car → all systems idle-hidden).
//   4. (render) kit.renderAO / renderReflection / kit.render() — unchanged.
// Event hooks: kit.setMoodHaze(id) beside sky.setMood(id) (haze palette);
// kit.setHazeStrength(0..1) / kit.setLensFlare(bool) / kit.clearSkidmarks().
const RES_STEPS = [1, 0.85, 0.75]; // dynamic-resolution tiers (TDD §3.9)
const HOT_FRAMES = 120;            // ~2 s above the vsync period +15% → step down
const COOL_FRAMES = 240;           // ~4 s at/below the vsync period → step back up
const WARMUP_FRAMES = 240;         // ignore the first ~4 s: boot hitches
                                   // (PMREM bakes, chunk builds) would
                                   // otherwise step the ladder down at once

export class RenderKit {
  readonly renderer: THREE.WebGLRenderer;
  readonly composer: EffectComposer;
  /** Edit mode (build S9, R1-2): the bloom pass, named so the graphics
   *  setters (and the S9 test) can reach it — the chain used to addPass an
   *  anonymous instance. */
  readonly bloomPass: UnrealBloomPass;

  private readonly camera: THREE.PerspectiveCamera;
  private readonly crt = createCRTPass(); // §3.8 #1 — disabled until Synth mode
  private readonly grade = createGradePass(); // phase 21: speed-FX uniforms live here
  // Realism pass — ATMOSPHERE & FX batch: lens flare (post-bloom, pre-Output)
  // + the three scene systems owned and ticked by updateFx().
  private readonly flare = createLensFlarePass();
  private flareUserOn = true;
  /** S26 (D16): last master haze strength written through setHazeStrength
   *  (the mood palette re-tints inside HazeBands; the echo is the knob). */
  private hazeStrengthV = 1;
  // Phase 21 — anchored-flare wiring: the sky rig's live sun direction (main
  // passes sky.sunWorld by reference), the projected sun uv, smoothed
  // visibility and the aspect for circular ghosts. All pre-allocated.
  private sunWorld: THREE.Vector3 | null = null;
  private readonly _sunPos = new THREE.Vector3();
  private readonly _fwd = new THREE.Vector3();
  private readonly _sunUv = new THREE.Vector2(0.5, 0.5);
  private sunVis = 0;
  private readonly haze = new HazeBands();
  private readonly skidmarks = new Skidmarks();
  private readonly smoke = new Smoke();
  // Realism pass — FX lighting: SkyRig's live sun + hemisphere lights, stored
  // by reference (kit.setFxLights, called once from main.ts beside
  // setSunWorld). updateFx derives the view-space sun dir + linear sun /
  // ambient colors for the smoke shader every frame; the rig mutates the
  // lights in place on setMood/prewarm, never reallocates (zero-alloc rule).
  // All scratch objects preallocated.
  private sunLight: THREE.DirectionalLight | null = null;
  private hemiLight: THREE.HemisphereLight | null = null;
  private readonly _sunView = new THREE.Vector3();
  private readonly _camInv = new THREE.Matrix4();
  private readonly _sunLin = new THREE.Color();
  private readonly _ambLin = new THREE.Color();
  // Preallocated FX snapshot: updateFx reads the vehicle getters into this
  // (zero per-frame allocation) and hands it to skidmarks/smoke. The four
  // wheelPos vectors are the contact-point scratch the getters fill.
  private readonly fxSnap = {
    speed: 0,
    slip: 0,
    burnout: 0,
    surface: 'asphalt' as string,
    handbrake: false,
    yaw: 0,
    wheelSlip: [0, 0, 0, 0],
    // Per-wheel normalized LATERAL slip (FEEL batch) — mirrors wheelSlip so a
    // high-speed sideways slide lays rubber even while the wheels keep rolling.
    wheelLatSlip: [0, 0, 0, 0],
    wheelPos: [
      new THREE.Vector3(), new THREE.Vector3(),
      new THREE.Vector3(), new THREE.Vector3(),
    ],
    wheelGround: [true, true, true, true],
  };
  // Phase 14 — half-res mirrored planar reflection for wet roads.
  private reflectRT: THREE.WebGLRenderTarget | null = null;
  private readonly reflectCam = new THREE.PerspectiveCamera();
  private readonly _size = new THREE.Vector2();
  private readonly _t1 = new THREE.Matrix4();
  private readonly _s1 = new THREE.Matrix4();
  private readonly _t2 = new THREE.Matrix4();
  // Pooled side-restore entries: the traverse callback must not allocate per
  // frame (zero per-frame allocation rule), so entries are recycled by index
  // and sideCount marks how many are live this pass.
  private readonly sidePool: { m: THREE.Material; side: THREE.Side }[] = [];
  private sideCount = 0;
  private readonly hidden: THREE.Object3D[] = [];
  // Mirror flips triangle winding, so the pass renders double-sided and
  // hides the road ribbon (its backface would cover what the reflection
  // must show).
  private readonly flipAndHide = (obj: THREE.Object3D): void => {
    if (obj.name === 'road') { this.hidden.push(obj); obj.visible = false; return; }
    const mat = (obj as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    if (mat && !Array.isArray(mat) && mat.side !== THREE.DoubleSide) {
      let e = this.sidePool[this.sideCount];
      if (!e) { e = { m: mat, side: 0 }; this.sidePool[this.sideCount] = e; }
      e.m = mat; e.side = mat.side;
      this.sideCount++;
      mat.side = THREE.DoubleSide;
    }
  };
  private resStep = 0;
  private warmup = WARMUP_FRAMES;
  private frameMsEma = 16.7;
  private minMs = Infinity;   // fastest frame seen: estimates the vsync period
  // Phase 15 — SSAO gate state: user switch, shed flag (ladder at floor =
  // honest GPU overload after the vsync fix), and the hysteresis counters.
  private readonly ssao = new SsaoSystem();
  private readonly ssr = new SsrPass();
  private aoUserOn = true;
  private aoScale = 1;   // phase 16 audit: full-res AO cost +0.10 ms mean vs
                         // half-res (3.92 vs 3.82 ms GPU, 49% of the 8 ms
                         // band) — adopted; knob stays for weaker tiers.
  private aoShed = false;
  private floorFrames = 0;
  private headroomFrames = 0;
  private hotFrames = 0;
  private coolFrames = 0;

  constructor(host: HTMLElement, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.camera = camera;

    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping; // read by OutputPass
    this.renderer.toneMappingExposure = 1.27; // +10% batch; applyMood overrides per mood
    this.renderer.shadowMap.enabled = true;
    // r187 removed PCFSoftShadowMap (it silently falls back to PCF) — TDD §3 note.
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    host.appendChild(this.renderer.domElement);

    const w = window.innerWidth;
    const h = window.innerHeight;
    const rt = new THREE.WebGLRenderTarget(w, h, { samples: 4, type: THREE.HalfFloatType }); // MSAA + HDR
    this.composer = new EffectComposer(this.renderer, rt);
    this.composer.addPass(new RenderPass(scene, camera));
    // Phase 15: AO composite right after the beauty pass — before the 1.35
    // clamp and the threshold-1.0 bloom, so its emissive mask reads pre-clamp
    // HDR luminance and neon keeps glowing through occlusion.
    this.composer.insertPass(this.ssao.composite, 1);
    // Phase 17: SSR raymarch after the AO composite (hits reflect the AO'd
    // beauty). needsSwap=false: writes only its own half-res RT.
    this.ssr.setDepthTexture(this.ssao.depthTexture);
    this.composer.insertPass(this.ssr, 2);
    // Clamp linear HDR before bloom so nothing can whiteout the frame through
    // the threshold-1.0 bloom (operator, 2026-12-12). 2.0 still let a sunlit
    // white car (albedo × sun × sky-env legitimately > 1) halo whole; 1.35 caps
    // every bloom source's excess at 0.35 — neon (emissive 4) still glows, the
    // white R8 stays white instead of becoming a light source.
    // Operator batch ("the sun (bloom?) is way too much"): the clamp used to
    // sit at 1.35, so the whole sky plateau near the sun lived inside the
    // bloom band (1.0-1.35) and UnrealBloom sheeted it to white. 1.15 narrows
    // the band to a sliver — lamps (1.02-1.1) keep their faint halo, the sun
    // stops blowing out. Threshold stays pinned at 1.0.
    this.composer.addPass(createHdrClampPass(1.15));
    // Strength 0.35, not 0.55: with the clamp at 1.35 a sunlit white car still
    // carries ~0.3 excess over threshold across its whole silhouette; 0.55
    // spread that into a halo. Neon (emissive 4) keeps a visible bloom.
    // strength 0.35→0.24, radius 0.4→0.3: the sun sheet is gone with the
    // tighter clamp; lamps keep a faint halo at the reduced strength.
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), 0.24, 0.3, 1.0); // strength, radius, HDR threshold
    this.composer.addPass(this.bloomPass);
    // Realism pass: lens flare AFTER bloom, BEFORE OutputPass — reads the
    // post-clamp/post-bloom linear HDR and additively composites base+flare
    // (needsSwap = true, the ShaderPass default). Never touches the bloom
    // threshold or the AO/SSR chain.
    this.composer.addPass(this.flare);
    this.composer.addPass(new OutputPass());
    // Phase 8: grade + vignette in the sRGB domain, then CRT (Synth mode).
    this.composer.addPass(this.grade);
    this.crt.enabled = false; // appended last; Synth mode (§3.8) enables it
    this.composer.addPass(this.crt);

    // Realism pass — FX batch: install the scene systems at construction
    // (scene is in hand here); updateFx() is their only per-frame driver.
    this.haze.install(scene);
    this.haze.setMoodPalette('night'); // until main wires kit.setMoodHaze per mood
    this.skidmarks.install(scene);
    this.smoke.install(scene);

    this.applySize();
  }

  /** C64 / Synth mode (§3.8 #1): CRT pass on/off; instant, physics untouched. */
  setSynth(on: boolean): void {
    this.crt.enabled = on;
    // Operator 2026-12-14: the grade pass carries a bit of the radio-mode
    // grain in the normal look; Synth mode must not stack the two, so the
    // CRT pass owns the noise role while it is enabled.
    this.grade.uniforms.uGrain.value = on ? 0 : GRADE_GRAIN;
  }

  /**
   * Quality-tier baseline resolution (§3.9 W10): the RES_STEPS index the
   * dynamic controller starts at. Low starts at the 0.75 floor, Medium at
   * 0.85, High at full 1.0; the controller still walks the ladder around it
   * (hot → step down, cool → step back up), so a slow frame never sticks.
   */
  setResStart(step: number): void {
    this.resStep = THREE.MathUtils.clamp(Math.floor(step), 0, RES_STEPS.length - 1);
    this.applySize();
  }

  /** Current pixel-ratio multiplier, for the perf audit (§3.9 / W10). */
  get resScale(): number { return RES_STEPS[this.resStep]; }

  /** Phase 14: mirror RT texture for the wet-road shader. */
  get reflectTexture(): THREE.Texture { return this.reflectRT!.texture; }

  /** Phase 15: depth prepass + AO compute; call before render(). */
  renderAO(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    if (!this.aoUserOn || this.aoShed) return;
    this.ssao.render(this.renderer, scene, camera);
  }

  /** Phase 15: user switch for the AO composite (A/B audits use it). */
  setAOEnabled(on: boolean): void {
    this.aoUserOn = on;
    this.ssao.composite.enabled = on && !this.aoShed;
  }

  /** Phase 16: AO buffer scale vs the drawing buffer (audit knob). */
  setAoScale(s: number): void {
    this.aoScale = s;
    this.applySize();
  }

  /** Phase 17: gate the SSR pass (main sets it per frame from the slick gate). */
  setSsrActive(on: boolean): void { this.ssr.enabled = on; }

  /** Phase 17: res-ladder shed state — main falls SSR back to the mirror. */
  get shedActive(): boolean { return this.aoShed; }

  /** Phase 15 A/B hook: current gate state. */
  get aoActive(): boolean { return this.aoUserOn && !this.aoShed; }

  /** Drawing-buffer size in device pixels (reflection UV space). */
  get drawSize(): THREE.Vector2 { return this.renderer.getDrawingBufferSize(this._size); }

  // ── Realism pass — ATMOSPHERE & FX batch ──────────────────────────────────

  /**
   * Tick every FX system. ONE call per render frame, after
   * car.applyRenderPose + cam.update and before kit.render (see the header
   * comment for the exact slot beside sky.update):
   *   • dt        — frameDt (render clock; hitches are capped downstream)
   *   • vehicle   — the live RapierVehicle; its FX getters are snapshotted
   *                 into fxSnap (zero allocation — no THREE object churn)
   *   • cameraPos — camera.position (haze bands are camera-following)
   *   • yaw       — car.renderYaw (the render-pose yaw; API-compat for FX)
   * Ticks in order: flare anchor (phase 21) → gate → FX lighting → haze →
   * skidmarks → smoke.
   */
  updateFx(dt: number, vehicle: RapierVehicle, cameraPos: THREE.Vector3, yaw: number): void {
    // Flare gate: user switch AND the res-ladder shed state — the pass is the
    // first thing to go when the ladder floors (phase 21 made it cheap anyway:
    // 2 taps worst case, was up to 22).
    this.flare.enabled = this.flareUserOn && !this.aoShed;
    // Snapshot the vehicle FX telemetry into the preallocated state.
    const s = this.fxSnap;
    s.speed = vehicle.forwardSpeed;
    s.burnout = vehicle.getBurnout();
    s.surface = vehicle.getSurfaceUnder();
    s.handbrake = vehicle.isHandbrake();
    s.yaw = yaw;
    let maxSlip = 0;
    for (let i = 0; i < 4; i++) {
      const sl = vehicle.getWheelSlip(i);
      s.wheelSlip[i] = sl;
      s.wheelLatSlip[i] = vehicle.getWheelLatSlip(i);
      const a = Math.abs(sl);
      if (a > maxSlip) maxSlip = a;
      s.wheelGround[i] = vehicle.getWheelContact(i, s.wheelPos[i]);
    }
    s.slip = maxSlip;
    // Phase 21 — anchored flare: project the sun into screen space once per
    // frame (zero allocation) and hand the pass a uv + smoothed visibility;
    // the pass no longer extracts bright pixels screen-wide ("flares are
    // multiplied somehow" — every bright pixel used to spawn a ghost train).
    const fu = this.flare.uniforms;
    if (this.sunWorld) {
      this.camera.updateMatrixWorld();
      this._sunPos.copy(this.camera.position).addScaledVector(this.sunWorld, 900);
      this._sunPos.project(this.camera);
      this._sunUv.set(this._sunPos.x * 0.5 + 0.5, this._sunPos.y * 0.5 + 0.5);
      this.camera.getWorldDirection(this._fwd);
      const onScreen = this._sunUv.x > -0.3 && this._sunUv.x < 1.3 &&
        this._sunUv.y > -0.3 && this._sunUv.y < 1.3;
      const want = this._fwd.dot(this.sunWorld) > 0.02 && onScreen ? 1 : 0;
      this.sunVis += THREE.MathUtils.clamp(want - this.sunVis, -dt * 5, dt * 5);
      (fu.uSunUv.value as THREE.Vector2).copy(this._sunUv);
      fu.uSunVisible.value = this.sunVis;
    }
    const dsize = this.renderer.getDrawingBufferSize(this._size);
    fu.uAspect.value = dsize.x / Math.max(1, dsize.y);
    // Phase 21 — speed grade: vignette deepening + micro chromatic aberration
    // ride uSpeed01 in the sRGB-domain grade pass.
    this.grade.uniforms.uSpeed01.value =
      THREE.MathUtils.clamp(Math.abs(s.speed) / 70, 0, 1);
    // Realism pass — FX lighting: view-space sun dir + linear sun/ambient
    // colors from the live rig, pushed into the smoke shader once per frame.
    // Operator: "same color and brightness regardless of TOD or environment"
    // — dusk smoke now warms and dims with the key, night falls to ambient.
    // Zero allocation: invert/transformDirection/setRGB never allocate and
    // every scratch object is a preallocated field.
    if (this.sunLight && this.hemiLight) {
      this.camera.updateMatrixWorld();
      this._camInv.copy(this.camera.matrixWorld).invert();
      // Direction TOWARD the light: sunWorld is the rig's live unit vector
      // (SkyRig.update mutates it in place); fall back to the light itself
      // when the flare wiring never ran.
      if (this.sunWorld && this.sunWorld.lengthSq() > 0) {
        this._sunView.copy(this.sunWorld);
      } else {
        this._sunView.copy(this.sunLight.position)
          .sub(this.sunLight.target.position);
      }
      this._sunView.transformDirection(this._camInv);
      // Sun key: linear color × Reinhard-scaled intensity (I/(I+1.2)) — a
      // 3.1 noon rig lights the plume without blowing past the 1.0 bloom
      // threshold, while hue + relative brightness still track the mood.
      const sc = this.sunLight.color;
      const si = this.sunLight.intensity;
      const kk = si / (si + 1.2);
      this._sunLin.setRGB(sc.r * kk, sc.g * kk, sc.b * kk);
      // Ambient floor: sky/ground hemisphere mix — the shaded side of a puff
      // never goes black, and night smoke drops to a dim blue.
      const hc = this.hemiLight.color;
      const gc = this.hemiLight.groundColor;
      const hi = this.hemiLight.intensity;
      this._ambLin.setRGB(
        (hc.r + gc.r) * 0.5 * hi,
        (hc.g + gc.g) * 0.5 * hi,
        (hc.b + gc.b) * 0.5 * hi,
      );
      this.smoke.setLighting(this._sunView, this._sunLin, this._ambLin);
    }
    this.haze.update(dt, cameraPos);
    this.skidmarks.update(dt, s);
    this.smoke.update(dt, s);
  }

  /** Haze-band palette (tint + strength) — call beside sky.setMood(id). */
  setMoodHaze(id: MoodId): void { this.haze.setMoodPalette(id); }

  /** Master haze strength knob 0..1 (multiplies the mood base; 0 hides all). */
  setHazeStrength(s: number): void {
    this.hazeStrengthV = s; // S26 (D16): echo for the gfx readback hook
    this.haze.setStrength(s);
  }

  /** Lens flare user switch (the shed gate still applies per frame). */
  setLensFlare(on: boolean): void { this.flareUserOn = on; }

  /** S26 (D16): the gfx readback getters — the main-menu panel's test legs
   *  assert live state through these (no behaviour, pure observation). */
  get flareOn(): boolean { return this.flareUserOn; }
  get hazeStrength(): number { return this.hazeStrengthV; }
  get aoScaleNow(): number { return this.aoScale; }
  /** The USER switch (the shed ladder can gate the composite independently —
   *  the panel's test legs assert the switch, not the gated output). */
  get aoOn(): boolean { return this.aoUserOn; }

  // ── Edit mode (build S9, R1-2): bloom setters over the named pass ─────────
  // Thin writes to UnrealBloomPass's public fields; the graphics panel drives
  // them through editor.setGraphics. No clamping beyond what the pass itself
  // does — the panel sliders bound the ranges.

  /** Bloom strength (default 0.24 — the anti-sun-sheet value above). */
  setBloomStrength(v: number): void { this.bloomPass.strength = v; }

  /** S26 (D16): live bloom strength (the gfx panel's test readback). */
  get bloomStrength(): number { return this.bloomPass.strength; }

  /** Bloom HDR threshold (default 1.0 — pinned; emissives > 1 glow). */
  setBloomThreshold(v: number): void { this.bloomPass.threshold = v; }

  /** Bloom radius (default 0.3). */
  setBloomRadius(v: number): void { this.bloomPass.radius = v; }

  /** Phase 21: anchor the lens flare on the rig's sun. main passes the live
   *  sky.sunWorld vector; stored by reference (SkyRig mutates it in place,
   *  never reallocates — zero-alloc house rule). */
  setSunWorld(v: THREE.Vector3): void { this.sunWorld = v; }

  /** Realism pass — FX lighting: store SkyRig's live sun + hemisphere lights
   *  by reference (main.ts calls once, beside kit.setSunWorld). updateFx
   *  reads their live color/intensity every frame to light the smoke. */
  setFxLights(sun: THREE.DirectionalLight, hemi: THREE.HemisphereLight): void {
    this.sunLight = sun;
    this.hemiLight = hemi;
  }

  /** Wipe every skid mark (track swap / respawn hook). Allocation-free. */
  clearSkidmarks(): void { this.skidmarks.clear(); }

  /**
   * Phase 14 — half-res mirrored planar reflection. The mirror camera is
   * S(1,-1,1) about y=planeH times the main camera matrix; strength 0 skips
   * the pass entirely (non-flat tracks never pay for it).
   */
  renderReflection(scene: THREE.Scene, camera: THREE.PerspectiveCamera, planeH: number, strength: number): void {
    if (strength <= 0.001 || !this.reflectRT) return;
    this._t1.makeTranslation(0, planeH, 0);
    this._s1.makeScale(1, -1, 1);
    this._t2.makeTranslation(0, -planeH, 0);
    const rc = this.reflectCam;
    rc.matrixWorldAutoUpdate = false;
    rc.matrixWorld.copy(this._t1).multiply(this._s1).multiply(this._t2).multiply(camera.matrixWorld);
    rc.matrixWorldInverse.copy(rc.matrixWorld).invert();
    rc.projectionMatrix.copy(camera.projectionMatrix);
    this.sideCount = 0;
    this.hidden.length = 0;
    scene.traverse(this.flipAndHide);
    const prevShadow = this.renderer.shadowMap.autoUpdate;
    this.renderer.shadowMap.autoUpdate = false; // shadows update on the main pass only
    this.renderer.setRenderTarget(this.reflectRT);
    this.renderer.render(scene, rc);
    this.renderer.setRenderTarget(null);
    this.renderer.shadowMap.autoUpdate = prevShadow;
    for (let i = 0; i < this.sideCount; i++) { const e = this.sidePool[i]; e.m.side = e.side; }
    for (let i = 0; i < this.hidden.length; i++) this.hidden[i].visible = true;
  }

  resize(): void {
    this.applySize();
  }

  /** Feed the raw frame dt for the dynamic-resolution controller (TDD §3.9). */
  tick(frameDt: number): void {
    const ms = frameDt * 1000;
    // Ratchet the display period: rAF intervals can never be shorter than the
    // vsync period, so the fastest frame ever seen estimates it cleanly. Fed
    // during warmup too — a minimum only improves with fast frames. (Limit:
    // a mid-session refresh-rate change needs a reload; the old ladder had no
    // period awareness at all.)
    if (ms < this.minMs) this.minMs = ms;
    if (this.warmup > 0) { this.warmup--; return; } // boot grace: measure nothing yet
    // Tab-switch / GC gaps are not GPU load — skip them outright, or one 500 ms
    // stall would poison the EMA and trip the hot ladder on recovery frames.
    if (ms > 100) return;
    this.frameMsEma += (ms - this.frameMsEma) * 0.05;
    // Vsync-aware hysteresis (audit fix 2026-12-12): on a 60 Hz panel the rAF
    // interval sits AT the period (16.67 ms) whenever the GPU finishes in
    // time — that is headroom, not overload. The old "EMA > 15 ms = hot" rule
    // flagged every 60 Hz frame hot and pinned the ladder at the 0.75 floor
    // forever (EMA never fell below the old cool bound of 12 ms). Now: EMA
    // clearly above the period (missed vsyncs) = hot; at/below it = cool.
    // Absolute floor/ceiling guards a poisoned minimum (vsync-off env, tab
    // resync spike): with a bogus period the rules degrade to the old
    // 18/12 ms bands instead of misfiring.
    const period = this.minMs;
    const hotMs = Math.max(period * 1.15 + 1, 18);
    const coolMs = Math.max(period * 1.05, 12);
    if (this.frameMsEma > hotMs) { this.hotFrames++; this.coolFrames = 0; }
    else if (this.frameMsEma < coolMs) { this.coolFrames++; this.hotFrames = 0; }
    else { this.hotFrames = 0; this.coolFrames = 0; }

    if (this.hotFrames > HOT_FRAMES && this.resStep < RES_STEPS.length - 1) {
      this.resStep++; this.hotFrames = 0; this.applySize();
    } else if (this.coolFrames > COOL_FRAMES && this.resStep > 0) {
      this.resStep--; this.coolFrames = 0; this.applySize();
    }

    // Phase 15: shed AO first when the ladder parks at its floor (with the
    // vsync-aware hysteresis that means honest, sustained GPU overload);
    // re-arm only after sustained headroom, so the pair cannot oscillate.
    if (this.resStep === RES_STEPS.length - 1) { this.floorFrames++; this.headroomFrames = 0; }
    else { this.headroomFrames++; this.floorFrames = 0; }
    if (this.floorFrames > 240 && !this.aoShed) {
      this.aoShed = true; this.ssao.composite.enabled = false;
    } else if (this.headroomFrames > 600 && this.aoShed) {
      this.aoShed = false; this.ssao.composite.enabled = this.aoUserOn;
    }
  }

  render(): void {
    if (this.crt.enabled) {
      const u = this.crt.material.uniforms;
      u.uTime.value += 1 / 60; // grain shimmer; wall-clock drift is irrelevant
    }
    // Grade grain shimmer rides the same cadence (zero-alloc uniform write).
    this.grade.uniforms.uTime.value += 1 / 60;
    // Phase 17: SSR march matrices follow the live camera.
    this.ssr.updateMatrices(this.camera.projectionMatrixInverse, this.camera.projectionMatrix);
    this.composer.render();
  }

  /** Phase 17: SSR target for the wet-road shader. */
  get ssrTexture(): THREE.Texture { return this.ssr.texture; }

  private applySize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5) * RES_STEPS[this.resStep];
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(w, h);
    (this.crt.material.uniforms.uResolution.value as THREE.Vector2).set(w * dpr, h * dpr);
    (this.grade.material.uniforms.uResolution.value as THREE.Vector2).set(w * dpr, h * dpr);
    // Phase 14 reflection target: half the drawing buffer, linear HDR.
    const bw = Math.max(2, Math.floor((w * dpr) / 2));
    const bh = Math.max(2, Math.floor((h * dpr) / 2));
    if (!this.reflectRT) this.reflectRT = new THREE.WebGLRenderTarget(bw, bh, { type: THREE.HalfFloatType });
    else this.reflectRT.setSize(bw, bh);
    // Phase 15: AO depth + occlusion buffers. aoScale picks their size
    // relative to the drawing buffer (0.5 = half res; the phase-16 GPU
    // budget audit drives this knob, default ships at the audited value).
    const abw = Math.max(2, Math.floor((w * dpr) * this.aoScale));
    const abh = Math.max(2, Math.floor((h * dpr) * this.aoScale));
    this.ssao.setSize(abw, abh);
    // Phase 17: SSR march buffer at half the drawing buffer.
    this.ssr.setSize(w * dpr, h * dpr);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
}
