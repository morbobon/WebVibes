import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { createCRTPass } from './post/crtPass';
import { createGradePass } from './post/gradePass';
import { createHdrClampPass } from './post/hdrClampPass';
import { SsaoSystem } from './ssao';
import { SsrPass } from './ssr';

// TDD §3.1 — the whole post chain:
//   RenderPass → UnrealBloom (threshold 1.0 on the HalfFloat HDR buffer, so only
//   emissives with intensity > 1 glow — "selective" without the two-pass layer trick)
//   → OutputPass (applies renderer.toneMapping = ACES + sRGB conversion)
//   → [CRT ShaderPass, disabled until C64/Synth mode toggles it on (§3.8 #1):
//      appended AFTER OutputPass so it scans the final sRGB image, not linear HDR).
// Antialiasing comes from MSAA on the composer target (samples: 4), not a pass.
const RES_STEPS = [1, 0.85, 0.75]; // dynamic-resolution tiers (TDD §3.9)
const HOT_FRAMES = 120;            // ~2 s above the vsync period +15% → step down
const COOL_FRAMES = 240;           // ~4 s at/below the vsync period → step back up
const WARMUP_FRAMES = 240;         // ignore the first ~4 s: boot hitches
                                   // (PMREM bakes, chunk builds) would
                                   // otherwise step the ladder down at once

export class RenderKit {
  readonly renderer: THREE.WebGLRenderer;
  readonly composer: EffectComposer;

  private readonly camera: THREE.PerspectiveCamera;
  private readonly crt = createCRTPass(); // §3.8 #1 — disabled until Synth mode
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
    this.renderer.toneMappingExposure = 1.15;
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
    this.composer.addPass(createHdrClampPass(1.35));
    // Strength 0.35, not 0.55: with the clamp at 1.35 a sunlit white car still
    // carries ~0.3 excess over threshold across its whole silhouette; 0.55
    // spread that into a halo. Neon (emissive 4) keeps a visible bloom.
    this.composer.addPass(new UnrealBloomPass(new THREE.Vector2(w, h), 0.35, 0.4, 1.0)); // strength, radius, HDR threshold
    this.composer.addPass(new OutputPass());
    // Phase 8: grade + vignette in the sRGB domain, then CRT (Synth mode).
    this.composer.addPass(createGradePass());
    this.crt.enabled = false; // appended last; Synth mode (§3.8) enables it
    this.composer.addPass(this.crt);

    this.applySize();
  }

  /** C64 / Synth mode (§3.8 #1): CRT pass on/off; instant, physics untouched. */
  setSynth(on: boolean): void {
    this.crt.enabled = on;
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
