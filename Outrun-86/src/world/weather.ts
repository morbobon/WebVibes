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

// Global wind drift (m/s) applied to rain streaks (baked into the shader).
// Operator 2026-12-14 ("fix the vertical rain", round 2): the old 2.4/1.2
// gust tilted parked rain ~7° off vertical — against a pale sky it read as
// hanging vertical dashes. A stronger gust keeps every streak visibly
// slanted even at standstill (~16° against the 18-25 m/s fall).
const WIND_X = 5.5;
const WIND_Z = 2.8;
/** Base snow wind (m/s) + the car-relative coupling: flakes are light, so
 *  they ride the relative wind at 0.75× the car's velocity — at speed the
 *  snowstream visibly whips past (operator: weather "changes with speed"). */
const SNOW_WIND_X = 1.6;
const SNOW_WIND_Z = 0.9;
const SNOW_COUPLING = 0.75;

// ── rain shaders ─────────────────────────────────────────────────────────────
// Vertex: integrate fall + wind off uTime, wrap the box around uCam (mod per
// axis, same rule as the old CPU wrap), then stretch the quad along the
// projected velocity in view space so streaks stay camera-facing from any
// chase angle. Fragment: bluish-white with an end fade; NORMAL blending (not
// additive) so the streaks read against both dark asphalt and bright skies.
// Operator 2026-12-14: "rain and snow effects should be significantly
// improved and should change according to speed." Rain answers speed three
// ways: uDrift streams the drops past the car (integrated car-relative
// offset — smooth through acceleration, no uTime×Δvel pops), uSpeed
// stretches the streaks (~3.5× at 200 km/h), and the streak direction tilts
// with the relative wind (horizontal component capped so they stay legible
// at top speed).
const RAIN_VERT = /* glsl */ `
uniform float uTime;
uniform vec3 uCam;
uniform vec3 uDrift;
uniform vec3 uVel;
uniform float uSpeed;
attribute vec3 aHead;
attribute float aSpeed;
attribute float aLen;
varying float vFade;
void main() {
  vec3 p = aHead;
  p.y -= aSpeed * uTime;
  p.x += ${WIND_X} * uTime;
  p.z += ${WIND_Z} * uTime;
  p += uDrift;
  p.x = uCam.x + mod(p.x - uCam.x + ${HALF_W.toFixed(1)}, ${BOX_W.toFixed(1)}) - ${HALF_W.toFixed(1)};
  p.y = uCam.y + mod(p.y - uCam.y + ${HALF_H.toFixed(1)}, ${BOX_H.toFixed(1)}) - ${HALF_H.toFixed(1)};
  p.z = uCam.z + mod(p.z - uCam.z + ${HALF_D.toFixed(1)}, ${BOX_D.toFixed(1)}) - ${HALF_D.toFixed(1)};
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vec2 hv = vec2(${WIND_X} - uVel.x, ${WIND_Z} - uVel.z);
  float hl = length(hv);
  if (hl > 20.0) hv *= 20.0 / hl;
  vec3 vel = normalize(vec3(hv, -aSpeed));
  // Operator 2026-12-14 ("fix the vertical rain"): projecting the world
  // velocity into view XY leaves the streaks VERTICAL at speed — driving
  // forward, the car-relative horizontal component lies along the view
  // axis, so its screen projection is ~0. The true screen-space streak
  // direction needs the perspective term: the displacement between two
  // sample points crossed with the view depth (mv0.xy*mv1.z − mv1.xy*mv0.z),
  // which folds in the radial streaming of drops past the chase camera.
  vec4 mv1 = modelViewMatrix * vec4(p + vel * 0.06, 1.0);
  vec2 dir = mv.xy * mv1.z - mv1.xy * mv.z;
  float dl = length(dir);
  dir = dl > 0.0001 ? dir / dl : vec2(0.0, -1.0);
  // Operator 2026-12-14 ("fix the vertical rain", round 2): the exact screen
  // projection is STILL vertical in the sky ahead — there the fall (~21 m/s)
  // and the radial approach of drops past the chase camera cancel into a
  // steep screen angle exactly where the eye reads the sky, so speed-rain
  // hung as vertical dashes (operator crop). Blend the physical dir toward
  // a fixed arcade slant as speed rises: streaks tilt with the drive like
  // classic outrain, and the 20% physical residue keeps per-drop variation.
  vec2 slant = normalize(vec2(-0.5, -1.0));
  dir = normalize(mix(dir, slant, smoothstep(3.0, 22.0, uSpeed) * 0.8));
  float stretch = 1.0 + uSpeed * 0.05;
  mv.xy += dir * (position.y * aLen * stretch) + vec2(-dir.y, dir.x) * (position.x * 0.05);
  // Operator 2026-12-14 ("weird rain"): the 0.35 tip floor + no near-field
  // gate turned every drop into a hard white scratch — the camera box puts
  // drops 1–3 m from the lens where a 1 m streak fills a third of the
  // screen. Tips now fade to near-zero and the nearest few metres fade out
  // entirely, so rain reads as falling streaks, not confetti.
  vFade = (0.10 + 0.90 * (1.0 - abs(position.y) * 2.0))
        * smoothstep(1.2, 4.5, -mv.z);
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

// Snow: per-flake size + soft sprite via a tiny shader (PointsMaterial's
// uniform size read every flake identical; the operator asked for the
// weather to be "significantly improved"). uScale converts world-space
// flake size to pixels the same way three's sizeAttenuation does
// (scale / -mvZ), driven from the window size each frame.
const SNOW_VERT = /* glsl */ `
attribute float aSize;
uniform float uScale;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * (uScale / max(0.1, -mv.z));
  gl_Position = projectionMatrix * mv;
}
`;
const SNOW_FRAG = /* glsl */ `
uniform sampler2D uMap;
uniform float uOpacity;
void main() {
  vec4 t = texture2D(uMap, gl_PointCoord);
  gl_FragColor = vec4(1.0, 1.0, 1.0, t.a * uOpacity);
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
  private readonly snowMat: THREE.ShaderMaterial;
  private readonly snow: THREE.Points;

  private rainTarget = 0;
  private snowTarget = 0;
  private rainIntensity = 0;
  private snowIntensity = 0;
  private time = 0;
  // Speed-reactive state (operator 2026-12-14): smoothed car velocity from
  // the carPos finite difference, the integrated rain drift offset, and the
  // previous car position. All pre-allocated — zero per-frame allocations.
  private readonly prevCar = new THREE.Vector3();
  private readonly velInst = new THREE.Vector3();
  private readonly carVel = new THREE.Vector3();
  private readonly rainDrift = new THREE.Vector3();
  private hasPrevCar = false;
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
        uDrift: { value: this.rainDrift },
        uVel: { value: this.carVel },
        uSpeed: { value: 0 },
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
    this.snowMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: getFlakeTexture() },
        uOpacity: { value: 0 },
        uScale: { value: 300 },
      },
      vertexShader: SNOW_VERT,
      fragmentShader: SNOW_FRAG,
      transparent: true,
      depthWrite: false,
    });
    this.snowMat.userData.shared = false; // per-instance: dispose() owns it
    const snowPos = new Float32Array(SNOW_COUNT * 3);
    this.snowGeo = new THREE.BufferGeometry();
    const snowAttr = new THREE.BufferAttribute(snowPos, 3);
    snowAttr.setUsage(THREE.DynamicDrawUsage);
    this.snowGeo.setAttribute('position', snowAttr);
    // Per-flake size variation (0.14–0.40 m): the old PointsMaterial drew
    // every flake at one size — a wall of identical dots.
    const snowSize = new Float32Array(SNOW_COUNT);
    for (let i = 0; i < SNOW_COUNT; i++) snowSize[i] = 0.14 + rnd() * 0.26;
    this.snowGeo.setAttribute('aSize', new THREE.BufferAttribute(snowSize, 1));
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

    // Speed-reactive state: smoothed car velocity from the carPos finite
    // difference (clamped ±80 m/s so a reset teleport can't spike it; the
    // lerp settles any residual over ~0.2 s). Feeds rain stretch/stream,
    // snow drift and the splash rate — the operator's "changes with speed".
    let speed = 0;
    if (carPos) {
      if (!this.hasPrevCar) { this.prevCar.copy(carPos); this.hasPrevCar = true; }
      const invDt = dt > 1e-4 ? 1 / dt : 0;
      this.velInst.set(
        THREE.MathUtils.clamp((carPos.x - this.prevCar.x) * invDt, -80, 80),
        THREE.MathUtils.clamp((carPos.y - this.prevCar.y) * invDt, -80, 80),
        THREE.MathUtils.clamp((carPos.z - this.prevCar.z) * invDt, -80, 80),
      );
      this.carVel.lerp(this.velInst, Math.min(1, dt * 5));
      this.prevCar.copy(carPos);
      speed = this.carVel.length();
    }

    const cx = cameraPos.x;
    const cy = cameraPos.y;
    const cz = cameraPos.z;

    if (this.rainIntensity > 0) {
      this.rain.visible = true;
      const ru = this.rainMat.uniforms;
      ru.uTime.value = this.time;
      this.rainCam.set(cx, cy, cz);
      // 0.72 read as white confetti against the night skyline (operator:
      // "weird rain") — back to the 0.55 base; the speed stretch/stream and
      // the softened tips carry the improvement, not raw alpha.
      ru.uOpacity.value = 0.55 * this.rainIntensity;
      ru.uSpeed.value = speed;
      // Stream the drops past the car (integrated, so acceleration is smooth).
      this.rainDrift.addScaledVector(this.carVel, -dt);
      // Splash decals ride the slick road just under the car; tire spray
      // scales with speed (0.5× parked → full at ~35 m/s).
      this.splash.visible = true;
      const su = this.splashMat.uniforms;
      su.uTime.value = this.time;
      su.uOpacity.value = this.rainIntensity * (0.5 + 0.5 * Math.min(1, speed / 35));
      // Chassis origin rides ~0.65 m above the road; drop the ring plane onto it.
      if (carPos) this.splash.position.set(carPos.x, carPos.y - 0.62, carPos.z);
      else this.splash.position.set(cx, cy - 3.4, cz);
    } else {
      this.rain.visible = false;
      this.splash.visible = false;
    }

    if (this.snowIntensity > 0) {
      this.snow.visible = true;
      this.snowMat.uniforms.uOpacity.value = 0.9 * this.snowIntensity;
      // Pixel scale for the size-attenuated point sprite (three's own
      // formula: 0.5 × buffer height; DPR capped like the renderer's).
      this.snowMat.uniforms.uScale.value =
        0.5 * window.innerHeight * Math.min(window.devicePixelRatio || 1, 2);
      // Speed gusts: sway amplitude + frequency ride the car speed, and the
      // flakes drift with wind − 0.75× car velocity (light flakes ride the
      // relative wind — at speed the snowstream whips past the car).
      const speedN = Math.min(1, speed / 40);
      const swayK = 1 + speedN * 0.9;
      const gustK = 1 + speedN * 1.6;
      const pos = this.snowGeo.attributes.position.array as Float32Array;
      const anchor = this.snowAnchor;
      const t = this.time;
      for (let i = 0; i < this.activeSnow; i++) {
        const i3 = i * 3;
        // Integrate the anchor (fall + wind drift); sway is a sine offset
        // applied at write time so wrapping only ever moves the anchor.
        let x = anchor[i3];
        let y = anchor[i3 + 1] - this.snowSpeed[i] * dt;
        let z = anchor[i3 + 2];
        const gust = Math.sin(t * 0.31 + this.snowPhase[i]) * 0.8;
        x += (SNOW_WIND_X + gust - this.carVel.x * SNOW_COUPLING) * dt;
        z += (SNOW_WIND_Z - gust * 0.6 - this.carVel.z * SNOW_COUPLING) * dt;
        if (x - cx > HALF_W) x -= BOX_W; else if (x - cx < -HALF_W) x += BOX_W;
        if (y - cy > HALF_H) y -= BOX_H; else if (y - cy < -HALF_H) y += BOX_H;
        if (z - cz > HALF_D) z -= BOX_D; else if (z - cz < -HALF_D) z += BOX_D;
        anchor[i3] = x; anchor[i3 + 1] = y; anchor[i3 + 2] = z;
        // Sine-wave sway: phase + amplitude per flake, gentler on z.
        const sway = Math.sin(t * this.snowFreq[i] * gustK + this.snowPhase[i]) * this.snowAmp[i] * swayK;
        pos[i3] = x + sway;
        pos[i3 + 1] = y;
        pos[i3 + 2] = z + Math.cos(t * this.snowFreq[i] * 0.8 * gustK + this.snowPhase[i]) * this.snowAmp[i] * 0.6 * swayK;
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