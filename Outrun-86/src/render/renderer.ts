import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { createCRTPass } from './post/crtPass';
import { createGradePass } from './post/gradePass';
import { createHdrClampPass } from './post/hdrClampPass';

// TDD §3.1 — the whole post chain:
//   RenderPass → UnrealBloom (threshold 1.0 on the HalfFloat HDR buffer, so only
//   emissives with intensity > 1 glow — "selective" without the two-pass layer trick)
//   → OutputPass (applies renderer.toneMapping = ACES + sRGB conversion)
//   → [CRT ShaderPass, disabled until C64/Synth mode toggles it on (§3.8 #1):
//      appended AFTER OutputPass so it scans the final sRGB image, not linear HDR).
// Antialiasing comes from MSAA on the composer target (samples: 4), not a pass.
const RES_STEPS = [1, 0.85, 0.75]; // dynamic-resolution tiers (TDD §3.9)
const HOT_FRAMES = 120;            // ~2 s above 15 ms → step down
const COOL_FRAMES = 240;           // ~4 s below 12 ms → step back up
const WARMUP_FRAMES = 240;         // ignore the first ~4 s: boot hitches
                                   // (PMREM bakes, chunk builds) would
                                   // otherwise step the ladder down at once

export class RenderKit {
  readonly renderer: THREE.WebGLRenderer;
  readonly composer: EffectComposer;

  private readonly camera: THREE.PerspectiveCamera;
  private readonly crt = createCRTPass(); // §3.8 #1 — disabled until Synth mode
  private resStep = 0;
  private warmup = WARMUP_FRAMES;
  private frameMsEma = 16.7;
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

  resize(): void {
    this.applySize();
  }

  /** Feed the raw frame dt for the dynamic-resolution controller (TDD §3.9). */
  tick(frameDt: number): void {
    if (this.warmup > 0) { this.warmup--; return; } // boot grace: measure nothing yet
    const ms = frameDt * 1000;
    this.frameMsEma += (ms - this.frameMsEma) * 0.05;
    if (this.frameMsEma > 15) { this.hotFrames++; this.coolFrames = 0; }
    else if (this.frameMsEma < 12) { this.coolFrames++; this.hotFrames = 0; }
    else { this.hotFrames = 0; this.coolFrames = 0; }

    if (this.hotFrames > HOT_FRAMES && this.resStep < RES_STEPS.length - 1) {
      this.resStep++; this.hotFrames = 0; this.applySize();
    } else if (this.coolFrames > COOL_FRAMES && this.resStep > 0) {
      this.resStep--; this.coolFrames = 0; this.applySize();
    }
  }

  render(): void {
    if (this.crt.enabled) {
      const u = this.crt.material.uniforms;
      u.uTime.value += 1 / 60; // grain shimmer; wall-clock drift is irrelevant
    }
    this.composer.render();
  }

  private applySize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5) * RES_STEPS[this.resStep];
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(w, h);
    (this.crt.material.uniforms.uResolution.value as THREE.Vector2).set(w * dpr, h * dpr);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
}
