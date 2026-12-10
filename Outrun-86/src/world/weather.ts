import * as THREE from 'three';
import { mulberry32 } from './terrain';

// Weather particles (TDD §3.4): rain as one LineSegments draw (~1500 wind-tilted
// streaks) and snow as one Points draw (~1200 sine-drifting flakes), both living
// in a camera-anchored box that wraps particles across the opposite face, so the
// field always surrounds the player. Opacity is driven by the weather state and
// the systems are hidden at zero intensity to skip draw cost.
//
// Usage:
//   const weather = new WeatherSystem(scene);
//   weather.setWeather('rain', 0.8);          // ramp in
//   weather.update(dt, camera.position);      // every render frame

export type WeatherMode = 'none' | 'rain' | 'snow';

/** Camera-anchored particle box (metres): wide × tall × deep. */
const BOX_W = 70;
const BOX_H = 45;
const BOX_D = 70;
const HALF_W = BOX_W / 2;
const HALF_H = BOX_H / 2;
const HALF_D = BOX_D / 2;

const RAIN_COUNT = 1500;
const SNOW_COUNT = 1200;

/** Global wind drift (m/s) applied to rain streaks. */
const WIND_X = 2.4;
const WIND_Z = 1.2;

// Soft round flake sprite: small radial-gradient canvas, shared module-level
// (userData.shared) so chunk teardown never disposes it — same rule as props.ts.
let flakeTex: THREE.CanvasTexture | null = null;
function getFlakeTexture(): THREE.CanvasTexture {
  if (flakeTex) return flakeTex;
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.7)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 32, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.userData.shared = true;
  flakeTex = tex;
  return tex;
}

/**
 * Rain + snow particle systems. Pre-allocates every typed array in the
 * constructor; `update` integrates in place and flags the position attributes
 * for upload — zero per-frame allocations.
 */
export class WeatherSystem {
  private readonly scene: THREE.Scene;

  // Rain: per-drop head position, fall speed, streak length, precomputed tail
  // offset (velocity direction × length, so the tilt is constant per drop).
  private readonly rainHead = new Float32Array(RAIN_COUNT * 3);
  private readonly rainSpeed = new Float32Array(RAIN_COUNT);
  private readonly rainTail = new Float32Array(RAIN_COUNT * 3);
  private readonly rainGeo: THREE.BufferGeometry;
  private readonly rainMat: THREE.LineBasicMaterial;
  private readonly rain: THREE.LineSegments;

  // Snow: per-flake anchor position (drift is a sine offset added at write
  // time, so wrapping only ever touches the anchor), fall speed, phase,
  // amplitude, frequency.
  private readonly snowAnchor = new Float32Array(SNOW_COUNT * 3);
  private readonly snowSpeed = new Float32Array(SNOW_COUNT);
  private readonly snowPhase = new Float32Array(SNOW_COUNT);
  private readonly snowAmp = new Float32Array(SNOW_COUNT);
  private readonly snowFreq = new Float32Array(SNOW_COUNT);
  private readonly snowGeo: THREE.BufferGeometry;
  private readonly snowMat: THREE.PointsMaterial;
  private readonly snow: THREE.Points;

  private rainTarget = 0;
  private snowTarget = 0;
  private rainIntensity = 0;
  private snowIntensity = 0;
  private time = 0;
  // Quality-tier density (§3.9 W10): fraction of the pre-allocated particles
  // that are integrated + drawn. setDrawRange keeps the buffers untouched, so
  // a tier change is instant and allocation-free.
  private activeRain = RAIN_COUNT;
  private activeSnow = SNOW_COUNT;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    const rnd = mulberry32(0x86ee); // fixed seed: weather is decorative, not gameplay

    // ── Rain ────────────────────────────────────────────────────────────────
    // NormalBlending (not additive): additive streaks blow out to white against
    // bright sunset skies and vanish; normal blending keeps the bluish-white
    // streaks readable against both dark asphalt and the pink horizon.
    this.rainMat = new THREE.LineBasicMaterial({
      color: 0xbcd4e6,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    this.rainMat.userData.shared = false; // per-instance: dispose() owns it
    const rainPos = new Float32Array(RAIN_COUNT * 6); // 2 vertices per streak
    this.rainGeo = new THREE.BufferGeometry();
    const rainAttr = new THREE.BufferAttribute(rainPos, 3);
    rainAttr.setUsage(THREE.DynamicDrawUsage);
    this.rainGeo.setAttribute('position', rainAttr);
    this.rain = new THREE.LineSegments(this.rainGeo, this.rainMat);
    this.rain.frustumCulled = false; // wraps with the camera; bounding sphere is meaningless
    this.rain.visible = false;
    this.rain.renderOrder = 10;

    for (let i = 0; i < RAIN_COUNT; i++) {
      const i3 = i * 3;
      this.rainHead[i3] = (rnd() * 2 - 1) * HALF_W;
      this.rainHead[i3 + 1] = (rnd() * 2 - 1) * HALF_H;
      this.rainHead[i3 + 2] = (rnd() * 2 - 1) * HALF_D;
      this.rainSpeed[i] = 18 + rnd() * 7; // 18–25 m/s
      const len = 0.6 + rnd() * 0.6; // 0.6–1.2 m streak
      // Streak direction = normalised velocity (wind drift + fall), × length.
      const inv = len / Math.hypot(WIND_X, this.rainSpeed[i], WIND_Z);
      this.rainTail[i3] = WIND_X * inv;
      this.rainTail[i3 + 1] = -this.rainSpeed[i] * inv;
      this.rainTail[i3 + 2] = WIND_Z * inv;
    }

    // ── Snow ────────────────────────────────────────────────────────────────
    this.snowMat = new THREE.PointsMaterial({
      color: 0xffffff,
      size: 0.28,
      map: getFlakeTexture(),
      transparent: true,
      opacity: 0,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.snowMat.userData.shared = false; // per-instance: dispose() owns it
    const snowPos = new Float32Array(SNOW_COUNT * 3);
    this.snowGeo = new THREE.BufferGeometry();
    const snowAttr = new THREE.BufferAttribute(snowPos, 3);
    snowAttr.setUsage(THREE.DynamicDrawUsage);
    this.snowGeo.setAttribute('position', snowAttr);
    this.snow = new THREE.Points(this.snowGeo, this.snowMat);
    this.snow.frustumCulled = false; // same reason as rain
    this.snow.visible = false;
    this.snow.renderOrder = 10;

    for (let i = 0; i < SNOW_COUNT; i++) {
      const i3 = i * 3;
      this.snowAnchor[i3] = (rnd() * 2 - 1) * HALF_W;
      this.snowAnchor[i3 + 1] = (rnd() * 2 - 1) * HALF_H;
      this.snowAnchor[i3 + 2] = (rnd() * 2 - 1) * HALF_D;
      this.snowSpeed[i] = 1.5 + rnd() * 1.5; // 1.5–3 m/s
      this.snowPhase[i] = rnd() * Math.PI * 2;
      this.snowAmp[i] = 0.4 + rnd() * 1.1; // sway amplitude (m)
      this.snowFreq[i] = 0.6 + rnd() * 1.2; // sway frequency (rad/s)
    }

    scene.add(this.rain);
    scene.add(this.snow);
  }

  /** Set the weather mode; intensity 0..1 (default 1) is ramped toward in update. */
  setWeather(mode: WeatherMode, intensity = 1): void {
    const t = THREE.MathUtils.clamp(intensity, 0, 1);
    this.rainTarget = mode === 'rain' ? t : 0;
    this.snowTarget = mode === 'snow' ? t : 0;
  }

  /**
   * Quality-tier particle density (§3.9 W10): `mult` 0..1 scales how many of
   * the pre-allocated particles are simulated + drawn (Low tier runs ½). The
   * buffers stay full-size; only the draw range and loop bound shrink, so this
   * is allocation-free and can be called at boot or on a tier change.
   */
  setDensity(mult: number): void {
    const m = THREE.MathUtils.clamp(mult, 0, 1);
    this.activeRain = Math.round(RAIN_COUNT * m);
    this.activeSnow = Math.round(SNOW_COUNT * m);
    this.rainGeo.setDrawRange(0, this.activeRain * 2); // 2 verts per streak
    this.snowGeo.setDrawRange(0, this.activeSnow);
  }

  /** Integrate + wrap both systems around `cameraPos`. Call every frame; no allocations. */
  update(dt: number, cameraPos: THREE.Vector3): void {
    // Ramp intensities (~0.7 s to converge) so setWeather fades in/out smoothly.
    const k = Math.min(1, dt * 3);
    this.rainIntensity += (this.rainTarget - this.rainIntensity) * k;
    this.snowIntensity += (this.snowTarget - this.snowIntensity) * k;
    if (this.rainIntensity < 0.005) this.rainIntensity = this.rainTarget;
    if (this.snowIntensity < 0.005) this.snowIntensity = this.snowTarget;
    this.time += dt;

    const cx = cameraPos.x;
    const cy = cameraPos.y;
    const cz = cameraPos.z;

    if (this.rainIntensity > 0) {
      this.rain.visible = true;
      this.rainMat.opacity = 0.38 * this.rainIntensity;
      const pos = this.rainGeo.attributes.position.array as Float32Array;
      const head = this.rainHead;
      const tail = this.rainTail;
      for (let i = 0; i < this.activeRain; i++) {
        const i3 = i * 3;
        // Integrate: fall + lateral wind drift.
        let x = head[i3] + WIND_X * dt;
        let y = head[i3 + 1] - this.rainSpeed[i] * dt;
        let z = head[i3 + 2] + WIND_Z * dt;
        // Wrap relative to the camera: leaving one face re-enters the opposite.
        if (x - cx > HALF_W) x -= BOX_W; else if (x - cx < -HALF_W) x += BOX_W;
        if (y - cy > HALF_H) y -= BOX_H; else if (y - cy < -HALF_H) y += BOX_H;
        if (z - cz > HALF_D) z -= BOX_D; else if (z - cz < -HALF_D) z += BOX_D;
        head[i3] = x; head[i3 + 1] = y; head[i3 + 2] = z;
        // Streak: head vertex + tail vertex (head + constant velocity-direction offset).
        const i6 = i * 6;
        pos[i6] = x;
        pos[i6 + 1] = y;
        pos[i6 + 2] = z;
        pos[i6 + 3] = x + tail[i3];
        pos[i6 + 4] = y + tail[i3 + 1];
        pos[i6 + 5] = z + tail[i3 + 2];
      }
      this.rainGeo.attributes.position.needsUpdate = true;
    } else {
      this.rain.visible = false;
    }

    if (this.snowIntensity > 0) {
      this.snow.visible = true;
      this.snowMat.opacity = 0.9 * this.snowIntensity;
      const pos = this.snowGeo.attributes.position.array as Float32Array;
      const anchor = this.snowAnchor;
      const t = this.time;
      for (let i = 0; i < this.activeSnow; i++) {
        const i3 = i * 3;
        // Integrate the anchor (fall); drift is a sine offset applied at write
        // time so wrapping only ever moves the anchor.
        let x = anchor[i3];
        let y = anchor[i3 + 1] - this.snowSpeed[i] * dt;
        let z = anchor[i3 + 2];
        if (x - cx > HALF_W) x -= BOX_W; else if (x - cx < -HALF_W) x += BOX_W;
        if (y - cy > HALF_H) y -= BOX_H; else if (y - cy < -HALF_H) y += BOX_H;
        if (z - cz > HALF_D) z -= BOX_D; else if (z - cz < -HALF_D) z += BOX_D;
        anchor[i3] = x; anchor[i3 + 1] = y; anchor[i3 + 2] = z;
        // Sine-wave sway: phase + amplitude per flake, gentler on z.
        const sway = Math.sin(t * this.snowFreq[i] + this.snowPhase[i]) * this.snowAmp[i];
        pos[i3] = x + sway;
        pos[i3 + 1] = y;
        pos[i3 + 2] = z + Math.cos(t * this.snowFreq[i] * 0.8 + this.snowPhase[i]) * this.snowAmp[i] * 0.6;
      }
      this.snowGeo.attributes.position.needsUpdate = true;
    } else {
      this.snow.visible = false;
    }
  }

  /** Remove from the scene and dispose per-instance geo/materials. The flake
   *  texture is module-level shared (userData.shared) and intentionally kept. */
  dispose(): void {
    this.scene.remove(this.rain);
    this.scene.remove(this.snow);
    this.rainGeo.dispose();
    this.rainMat.dispose();
    this.snowGeo.dispose();
    this.snowMat.dispose();
  }
}
