import * as THREE from 'three';
import { mulberry32 } from './terrain';

// Weather particles (TDD §3.4), phase 13 upgrade: rain is ONE instanced draw
// of stretched streak quads whose fall + wind drift + camera-wrap all run in
// the vertex shader off a uTime uniform — a frame of rain costs three uniform
// writes instead of 1,500 CPU integrates (the old LineSegments version wrote
// 9,000 floats per frame and read as plain 1 px lines). Splash decals ride the
// slick road under the car as a second instanced draw, pulse-animated in the
// shader and gated on rain intensity. Snow stays a Points draw (~1200
// sine-drifting flakes). Systems hide at zero intensity to skip draw cost.
//
// Usage:
//   const weather = new WeatherSystem(scene);
//   weather.setWeather('rain', 0.8);          // ramp in
//   weather.update(dt, camera.position, carPos); // every render frame

export type WeatherMode = 'none' | 'rain' | 'snow';

/** Camera-anchored particle box (metres): wide × tall × deep. The rain shader
 *  hardcodes the same numbers (HALF_W/HALF_D × 2, HALF_H × 2). */
const BOX_W = 70;
const BOX_H = 45;
const BOX_D = 70;
const HALF_W = BOX_W / 2;
const HALF_H = BOX_H / 2;
const HALF_D = BOX_D / 2;

const RAIN_COUNT = 1500;
const SPLASH_COUNT = 160;
const SNOW_COUNT = 1200;

/** Global wind drift (m/s) applied to rain streaks (baked into the shader). */
const WIND_X = 2.4;
const WIND_Z = 1.2;

// ── rain shaders ─────────────────────────────────────────────────────────────
// Vertex: integrate fall + wind off uTime, wrap the box around uCam (mod per
// axis, same rule as the old CPU wrap), then stretch the quad along the
// projected velocity in view space so streaks stay camera-facing from any
// chase angle. Fragment: bluish-white with an end fade; NORMAL blending (not
// additive) so the streaks read against both dark asphalt and bright skies.
const RAIN_VERT = /* glsl */ `
uniform float uTime;
uniform vec3 uCam;
attribute vec3 aHead;
attribute float aSpeed;
attribute float aLen;
varying float vFade;
void main() {
  vec3 p = aHead;
  p.y -= aSpeed * uTime;
  p.x += ${WIND_X} * uTime;
  p.z += ${WIND_Z} * uTime;
  p.x = uCam.x + mod(p.x - uCam.x + ${HALF_W.toFixed(1)}, ${BOX_W.toFixed(1)}) - ${HALF_W.toFixed(1)};
  p.y = uCam.y + mod(p.y - uCam.y + ${HALF_H.toFixed(1)}, ${BOX_H.toFixed(1)}) - ${HALF_H.toFixed(1)};
  p.z = uCam.z + mod(p.z - uCam.z + ${HALF_D.toFixed(1)}, ${BOX_D.toFixed(1)}) - ${HALF_D.toFixed(1)};
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vec3 vel = normalize(vec3(${WIND_X}, -aSpeed, ${WIND_Z}));
  vec2 dir = (mat3(modelViewMatrix) * vel).xy;
  float dl = length(dir);
  dir = dl > 0.0001 ? dir / dl : vec2(0.0, 1.0);
  mv.xy += dir * (position.y * aLen) + vec2(-dir.y, dir.x) * (position.x * 0.06);
  // Soft but never zero: a linear fade to 0 at the tips averaged the streak
  // down below the old 1 px line's presence in first A/B review.
  vFade = 0.35 + 0.65 * (1.0 - abs(position.y) * 2.0);
  gl_Position = projectionMatrix * mv;
}
`;
const RAIN_FRAG = /* glsl */ `
uniform float uOpacity;
varying float vFade;
void main() {
  gl_FragColor = vec4(0.50, 0.66, 0.79, uOpacity * vFade);
}
`;

// Splash: a pulse ring per instance — radius grows and alpha decays over a
// ~0.9 s period off uTime + aPhase, so the CPU never touches splash state.
// Additive on dark wet asphalt reads as droplet impact sparkle.
const SPLASH_VERT = /* glsl */ `
uniform float uTime;
attribute vec3 aPos;
attribute float aPhase;
varying float vD;
varying float vA;
void main() {
  float t = fract(uTime * 1.15 + aPhase);
  float r = 0.12 + t * 0.30;
  vec3 p = aPos;
  p.xz += position.xz * (r * 2.0);
  p.y += 0.03;
  vD = length(position.xz) * 2.0;
  vA = (1.0 - t) * (1.0 - t);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`;
const SPLASH_FRAG = /* glsl */ `
uniform float uOpacity;
varying float vD;
varying float vA;
void main() {
  float ring = smoothstep(0.30, 0.04, abs(vD - 0.80));
  gl_FragColor = vec4(0.62, 0.74, 0.85, ring * vA * uOpacity);
}
`;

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
 * Rain + snow particle systems. Every typed array is pre-allocated in the
 * constructor; rain and splash animate in the shaders, so `update` writes
 * uniforms and one mesh position — zero per-frame allocations, zero CPU
 * integration.
 */
export class WeatherSystem {
  private readonly scene: THREE.Scene;

  // Rain: instanced streak quads; per-drop anchor / speed / length live in
  // instance attributes, motion runs in the vertex shader.
  private readonly rainCam = new THREE.Vector3();
  private readonly rainGeo: THREE.PlaneGeometry;
  private readonly rainMat: THREE.ShaderMaterial;
  private readonly rain: THREE.InstancedMesh;

  // Splash decals on the slick road under the car.
  private readonly splashGeo: THREE.PlaneGeometry;
  private readonly splashMat: THREE.ShaderMaterial;
  private readonly splash: THREE.InstancedMesh;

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
  // that are simulated + drawn. Count shrink keeps the buffers untouched, so
  // a tier change is instant and allocation-free.
  private activeRain = RAIN_COUNT;
  private activeSplash = SPLASH_COUNT;
  private activeSnow = SNOW_COUNT;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    const rnd = mulberry32(0x86ee); // fixed seed: weather is decorative, not gameplay
    const ident = new THREE.Matrix4(); // all instance transforms are identity; the shaders place everything

    // ── Rain ────────────────────────────────────────────────────────────────
    this.rainGeo = new THREE.PlaneGeometry(1, 1);
    const head = new Float32Array(RAIN_COUNT * 3);
    const speed = new Float32Array(RAIN_COUNT);
    const len = new Float32Array(RAIN_COUNT);
    for (let i = 0; i < RAIN_COUNT; i++) {
      const i3 = i * 3;
      head[i3] = (rnd() * 2 - 1) * HALF_W;
      head[i3 + 1] = (rnd() * 2 - 1) * HALF_H;
      head[i3 + 2] = (rnd() * 2 - 1) * HALF_D;
      speed[i] = 18 + rnd() * 7; // 18–25 m/s
      len[i] = 0.6 + rnd() * 0.6; // 0.6–1.2 m streak
    }
    this.rainGeo.setAttribute('aHead', new THREE.InstancedBufferAttribute(head, 3));
    this.rainGeo.setAttribute('aSpeed', new THREE.InstancedBufferAttribute(speed, 1));
    this.rainGeo.setAttribute('aLen', new THREE.InstancedBufferAttribute(len, 1));
    this.rainMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uCam: { value: this.rainCam },
        uOpacity: { value: 0 },
      },
      vertexShader: RAIN_VERT,
      fragmentShader: RAIN_FRAG,
      transparent: true,
      depthWrite: false,
      // DoubleSide is load-bearing: the view-space stretch matrix (columns
      // perp, dir) has determinant -1, so triangle winding flips and FrontSide
      // culls every streak (caught by bisection: opacity 3 still drew nothing).
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
    });
    this.rainMat.userData.shared = false; // per-instance: dispose() owns it
    this.rain = new THREE.InstancedMesh(this.rainGeo, this.rainMat, RAIN_COUNT);
    for (let i = 0; i < RAIN_COUNT; i++) this.rain.setMatrixAt(i, ident);
    this.rain.instanceMatrix.needsUpdate = true;
    this.rain.frustumCulled = false; // wraps with the camera; bounding sphere is meaningless
    this.rain.visible = false;
    this.rain.renderOrder = 10;

    // ── Splash decals ───────────────────────────────────────────────────────
    this.splashGeo = new THREE.PlaneGeometry(1, 1);
    this.splashGeo.rotateX(-Math.PI / 2); // lie flat on the road
    const sPos = new Float32Array(SPLASH_COUNT * 3);
    const sPhase = new Float32Array(SPLASH_COUNT);
    for (let i = 0; i < SPLASH_COUNT; i++) {
      const i3 = i * 3;
      sPos[i3] = (rnd() * 2 - 1) * 6; // ring of impacts around the car
      sPos[i3 + 1] = 0;
      sPos[i3 + 2] = (rnd() * 2 - 1) * 6;
      sPhase[i] = rnd();
    }
    this.splashGeo.setAttribute('aPos', new THREE.InstancedBufferAttribute(sPos, 3));
    this.splashGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(sPhase, 1));
    this.splashMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uOpacity: { value: 0 } },
      vertexShader: SPLASH_VERT,
      fragmentShader: SPLASH_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide, // same winding-flip guard as rain
      blending: THREE.AdditiveBlending,
    });
    this.splashMat.userData.shared = false; // per-instance: dispose() owns it
    this.splash = new THREE.InstancedMesh(this.splashGeo, this.splashMat, SPLASH_COUNT);
    for (let i = 0; i < SPLASH_COUNT; i++) this.splash.setMatrixAt(i, ident);
    this.splash.instanceMatrix.needsUpdate = true;
    this.splash.frustumCulled = false;
    this.splash.visible = false;
    this.splash.renderOrder = 10;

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
    scene.add(this.splash);
    scene.add(this.snow);
  }

  /** Ramped rain intensity 0..1. The wet-road reflection kit gates on this
   * (operator 2026-12-14: reflections only under actual precipitation). */
  get rainLevel(): number { return this.rainIntensity; }

  /** Set the weather mode; intensity 0..1 (default 1) is ramped toward in update. */
  setWeather(mode: WeatherMode, intensity = 1): void {
    const t = THREE.MathUtils.clamp(intensity, 0, 1);
    this.rainTarget = mode === 'rain' ? t : 0;
    this.snowTarget = mode === 'snow' ? t : 0;
  }

  /**
   * Quality-tier particle density (§3.9 W10): `mult` 0..1 scales how many of
   * the pre-allocated particles are drawn (Low tier runs ½). The buffers stay
   * full-size; only the instance counts shrink, so this is allocation-free
   * and can be called at boot or on a tier change.
   */
  setDensity(mult: number): void {
    const m = THREE.MathUtils.clamp(mult, 0, 1);
    this.activeRain = Math.round(RAIN_COUNT * m);
    this.activeSplash = Math.round(SPLASH_COUNT * m);
    this.activeSnow = Math.round(SNOW_COUNT * m);
    this.rain.count = this.activeRain;
    this.splash.count = this.activeSplash;
    this.snowGeo.setDrawRange(0, this.activeSnow);
  }

  /** Advance uniforms + snow. Call every frame; no allocations. */
  update(dt: number, cameraPos: THREE.Vector3, carPos?: THREE.Vector3): void {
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
      const ru = this.rainMat.uniforms;
      ru.uTime.value = this.time;
      this.rainCam.set(cx, cy, cz);
      ru.uOpacity.value = 0.55 * this.rainIntensity;
      // Splash decals ride the slick road just under the car.
      this.splash.visible = true;
      const su = this.splashMat.uniforms;
      su.uTime.value = this.time;
      su.uOpacity.value = 1.0 * this.rainIntensity;
      // Chassis origin rides ~0.65 m above the road; drop the ring plane onto it.
      if (carPos) this.splash.position.set(carPos.x, carPos.y - 0.62, carPos.z);
      else this.splash.position.set(cx, cy - 3.4, cz);
    } else {
      this.rain.visible = false;
      this.splash.visible = false;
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
    this.scene.remove(this.splash);
    this.scene.remove(this.snow);
    this.rainGeo.dispose();
    this.rainMat.dispose();
    this.splashGeo.dispose();
    this.splashMat.dispose();
    this.snowGeo.dispose();
    this.snowMat.dispose();
  }
}