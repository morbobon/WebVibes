import * as THREE from 'three';
import { mulberry32 } from './terrain';

// Weather particles (TDD §3.4). The rain system was torn out and rebuilt
// from scratch on operator order 2026-12-14 ("the rain is still vertical
// lines — remove rain entirely and start over"), after two patch rounds
// (wind slant, speed-blended arcade slant) failed to make it read as rain.
//
// Research behind the rebuild:
//  • EA GDC 2006, "Artist-Directable Real-Time Rain Rendering" — depth
//    variation + velocity-aligned scrolling; the parallax layer trick is
//    folded into one volume here because a forward-driving chase cam gets
//    its depth cue from perspective + radial streaming, not strafe layers.
//  • Peter Adams, "Cheap, Beautiful Rain in Three.js" (via the adrian-dev
//    scene log) — ONE frozen geometry, every drop animated in the vertex
//    shader off uniforms (bounded sawtooth fall + frozen phase so drops
//    never synchronise), intensity as a per-drop constant threshold.
//  • The look fix the old code lacked: streak direction is the SCREEN-SPACE
//    motion of the drop relative to the moving camera (two samples along
//    the relative velocity, perspective-divided). At speed that radiates
//    from the vanishing point like real speed-rain; parked, the wind tilt
//    carries it. The old fixed-slant blend was a band-aid over the wrong
//    orientation math plus drops that were too sparse, short, thin and
//    faded to register (verified in evidence/vrain before_* captures).
//
// Two bugs the rebuild also removes:
//  • the old uDrift integral (∫−carVel dt) double-counted the car: drops
//    streamed past the camera at 2× car speed while streaks were oriented
//    at 1×, and the integral grew unbounded (−190 m after one session).
//    A static world anchor + the camera-relative mod wrap already streams
//    drops at exactly car speed.
//  • aSpeed*uTime grew unbounded (float precision risk over long
//    sessions); the sawtooth keeps every coordinate bounded.
//
// Cost per frame: four uniform writes + the snow loop. Zero allocations,
// one instanced draw for rain, one for splash decals, one Points draw for
// snow; systems hide at zero intensity.
//
// Usage:
//   const weather = new WeatherSystem(scene);
//   weather.setWeather('rain', 0.8);          // ramp in
//   weather.update(dt, camera.position, carPos); // every render frame

export type WeatherMode = 'none' | 'rain' | 'snow';

/** Camera-anchored particle box (metres): wide × tall × deep. The rain
 *  shader hardcodes the same numbers (HALF_W/HALF_D × 2, HALF_H × 2). */
const BOX_W = 56;
const BOX_H = 36;
const BOX_D = 56;
const HALF_W = BOX_W / 2;
const HALF_H = BOX_H / 2;
const HALF_D = BOX_D / 2;

// Goal batch 8 (operator: "smaller/denser while more transparent"): the base
// field is denser than the old 2200 so a full-intensity downpour actually
// reads heavy — but every drop is SMALLER (thinner/shorter streak) and MORE
// TRANSPARENT (lower uOpacity) than the whiteout-prone 2026-12 rounds, so the
// denser field doesn't stack into a stick-storm. Intensity scales the drawn
// count (update()), so 0..1 spans "almost none" → "VERY heavy". Still one
// instanced draw call; setDensity() halves .count on Low.
const RAIN_COUNT = 3000;
const SPLASH_COUNT = 160;
const SNOW_COUNT = 1200;

// Global wind drift (m/s) baked into the rain shader. Parked, the streaks
// tilt ~18° off vertical against the 16-24 m/s fall — enough to never read
// as hanging vertical dashes, weak enough to stay subtle.
const WIND_X = 6.0;
const WIND_Z = 3.0;
/** Base snow wind (m/s) + the car-relative coupling: flakes are light, so
 *  they ride the relative wind at 0.75× the car's velocity — at speed the
 *  snowstream visibly whips past (operator: weather "changes with speed"). */
const SNOW_WIND_X = 1.6;
const SNOW_Z = 0.9;
const SNOW_COUPLING = 0.75;

// ── rain shaders ─────────────────────────────────────────────────────────────
// Vertex: bounded sawtooth fall (per-drop speed + frozen phase), sideways
// wind, camera-relative mod wrap, then the quad is stretched along the
// screen-space direction of the drop's motion relative to the camera.
// Fragment: cool white with a head-bright trail fade and ADDITIVE blending
// (glows on dark asphalt, saturates on bright skies — reads on both).
const RAIN_VERT = /* glsl */ `
uniform float uTime;
uniform vec3 uCam;
uniform vec3 uVel;
attribute vec3 aHead;
attribute float aSpeed;
attribute float aLen;
attribute float aRand;
varying float vFade;
varying float vTrail;
varying float vRnd;
varying float vShade;
varying vec2 vQuad;
void main() {
  // Bounded sawtooth fall: each drop cycles the box height at its own
  // speed with a frozen phase offset, so the column never synchronises and
  // no coordinate ever grows with uTime.
  float fall = mod(aSpeed * uTime + aRand * ${BOX_H.toFixed(1)}, ${BOX_H.toFixed(1)});
  vec3 p = aHead;
  p.y -= fall;
  // Sideways wind + camera-relative recycle. A static world anchor inside
  // this wrap streams past the moving camera at exactly car speed — no
  // drift integral needed (the old one double-counted the car).
  p.x = uCam.x + mod(aHead.x + ${WIND_X.toFixed(1)} * uTime - uCam.x + ${HALF_W.toFixed(1)}, ${BOX_W.toFixed(1)}) - ${HALF_W.toFixed(1)};
  p.z = uCam.z + mod(aHead.z + ${WIND_Z.toFixed(1)} * uTime - uCam.z + ${HALF_D.toFixed(1)}, ${BOX_D.toFixed(1)}) - ${HALF_D.toFixed(1)};
  p.y = uCam.y + mod(p.y - uCam.y + ${HALF_H.toFixed(1)}, ${BOX_H.toFixed(1)}) - ${HALF_H.toFixed(1)};
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  // Streak direction = screen-space motion relative to the camera. Two
  // samples along the relative velocity (wind − car speed, plus fall);
  // mv.xy*mv1.z − mv1.xy*mv.z is the perspective-divided screen
  // displacement up to a positive scale, so normalising it gives the true
  // on-screen streak direction. Driving forward this radiates from the
  // vanishing point; parked, the wind tilt carries it.
  vec3 vRel = vec3(${WIND_X.toFixed(1)} - uVel.x, -aSpeed, ${WIND_Z.toFixed(1)} - uVel.z);
  vec4 mv1 = modelViewMatrix * vec4(p + vRel * 0.06, 1.0);
  vec2 dir = mv.xy * mv1.z - mv1.xy * mv.z;
  float dl = length(dir);
  dir = dl > 0.0001 ? dir / dl : vec2(0.0, -1.0);
  // Per-drop jitter (+-10°) so the field never reads as a stamped grid.
  float ja = (aRand - 0.5) * 0.35;
  float jc = cos(ja);
  float js = sin(ja);
  dir = vec2(dir.x * jc - dir.y * js, dir.x * js + dir.y * jc);
  // Motion-blur stretch (~1× parked → ~2.3× at 45 m/s) and a SCREEN-CONSTANT
  // width: wid scales with the drop's view depth, so a drop 2 m from the lens
  // stays a thin 1.7–3.7 px slash instead of blooming into a world-space
  // ribbon (constant-width quads are sub-pixel far away and huge up close —
  // the "lightsabre" look). The speed term smears the width a touch at speed.
  float spd = length(uVel);
  float stretch = 1.0 + min(spd, 45.0) * 0.014;
  float zc = max(0.5, -mv.z);
  // Goal batch 8: finer streaks (thinner width) — the denser field carries
  // the volume, each drop stays a fine slash.
  float wid = (0.0024 + aRand * 0.0020) * zc * (1.0 + min(spd, 45.0) * 0.005);
  // Screen-constant streak length: a world-space quad projects longer the
  // closer it is, so near drops became 20%-of-screen slashes (operator crop
  // 2026-12-15). Scaling world length by view depth (ref 8 m) keeps every
  // streak a few percent of screen height at any distance — same trick the
  // width already uses, applied to the streak axis.
  float lenScale = clamp(zc / 8.0, 0.35, 2.2);
  mv.xy += dir * (position.y * aLen * stretch * lenScale)
          + vec2(-dir.y, dir.x) * (position.x * wid);
  // Head-bright trail (the streak streams tail-first). The near gate starts
  // at 0.9 m and dissolves by 2.8 m: the innermost drops project to giant
  // slashes (operator crop 2026-12-15: "that looks awful"), and film rain
  // never shows drops closer than a few metres anyway. Far dissolve keeps
  // the distant field off sub-pixel shimmer.
  vTrail = 0.22 + 0.78 * smoothstep(-0.5, 0.45, position.y);
  vFade = smoothstep(0.9, 2.8, -mv.z) * (1.0 - smoothstep(36.0, 52.0, -mv.z));
  // Per-drop alpha variation so the field never reads as stamped confetti.
  vRnd = 0.7 + 0.6 * aRand;
  // Goal batch 8 (operator: "toned with shading and have more depth"):
  // aerial-perspective shade — far drops dim toward ~55% so the field has a
  // depth gradient instead of a flat sheet of equal-brightness streaks.
  vShade = 1.0 - 0.45 * smoothstep(6.0, 44.0, -mv.z);
  // Quad-local coords for the fragment-side soft profile. The soft fade
  // MUST be per-fragment: a quad has only 4 corner vertices, all sitting
  // at |x| = 0.5 where the width fade is exactly 0 — a per-vertex vSoft
  // interpolated four zeros into zero and made every streak invisible
  // (found by bisection, 2026-12-15).
  vQuad = position.xy;
  gl_Position = projectionMatrix * mv;
}
`;
const RAIN_FRAG = /* glsl */ `
uniform float uOpacity;
varying float vFade;
varying float vTrail;
varying float vRnd;
varying float vShade;
varying vec2 vQuad;
void main() {
  // Soft smear profile, per-fragment: fade across the width (hard quad
  // edges read as paper bars) and round off just the tip so no streak has
  // a hard cap.
  float soft = (1.0 - smoothstep(0.18, 0.5, abs(vQuad.x)))
             * (1.0 - smoothstep(0.44, 0.5, vQuad.y));
  // vShade (aerial perspective) rides the alpha: far drops contribute less
  // added luminance, giving the field depth. Additive blending keeps the
  // night read (the 2026-12-15 lesson) — "more transparent" here means a
  // lower added-luminance ceiling, which the batch-8 base opacity drops.
  gl_FragColor = vec4(0.62, 0.72, 0.86, uOpacity * vFade * vTrail * vRnd * vShade * soft);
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

  // Rain: instanced streak quads; per-drop anchor / speed / length / random
  // live in instance attributes, motion + streak orientation run in the
  // vertex shader.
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
  // the carPos finite difference. Pre-allocated — zero per-frame
  // allocations. Feeds the rain streak orientation/stretch and the snow
  // coupling.
  private readonly prevCar = new THREE.Vector3();
  private readonly velInst = new THREE.Vector3();
  private readonly carVel = new THREE.Vector3();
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
    const rand = new Float32Array(RAIN_COUNT);
    for (let i = 0; i < RAIN_COUNT; i++) {
      const i3 = i * 3;
      head[i3] = (rnd() * 2 - 1) * HALF_W;
      head[i3 + 1] = (rnd() * 2 - 1) * HALF_H;
      head[i3 + 2] = (rnd() * 2 - 1) * HALF_D;
      speed[i] = 16 + rnd() * 8; // 16–24 m/s fall
      // Goal batch 8: finer drops — the streak is shorter at the 8 m
      // reference depth (lenScale below keeps on-screen length ~constant;
      // world-constant streaks read as white slashes up close). Smaller +
      // denser + more transparent is the operator's rain read.
      len[i] = 0.18 + rnd() * 0.20;
      rand[i] = rnd(); // phase, jitter, width variation — all frozen
    }
    this.rainGeo.setAttribute('aHead', new THREE.InstancedBufferAttribute(head, 3));
    this.rainGeo.setAttribute('aSpeed', new THREE.InstancedBufferAttribute(speed, 1));
    this.rainGeo.setAttribute('aLen', new THREE.InstancedBufferAttribute(len, 1));
    this.rainGeo.setAttribute('aRand', new THREE.InstancedBufferAttribute(rand, 1));
    this.rainMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uCam: { value: this.rainCam },
        uOpacity: { value: 0 },
        uVel: { value: this.carVel },
      },
      vertexShader: RAIN_VERT,
      fragmentShader: RAIN_FRAG,
      transparent: true,
      depthWrite: false,
      // DoubleSide is load-bearing: the view-space stretch matrix (columns
      // perp, dir) has determinant -1, so triangle winding flips and
      // FrontSide culls every streak (caught by bisection in the old round).
      side: THREE.DoubleSide,
      // Additive, not normal: a 2–4 px streak at normal-blend alpha ~0.15 is
      // invisible against night asphalt (the 2026-12-15 "looks awful" round
      // chased this — the geometry was fine, the alpha math was not).
      // Additive streaks GLOW against dark surfaces and saturate toward
      // white against bright skies, so they read on both; peak added
      // luminance stays well under the 1.0 bloom threshold.
      blending: THREE.AdditiveBlending,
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

  /** Ramped snow intensity 0..1 — goal batch 9: the road weather term's snow
   * driver (every road texture whitens + roughens under snowfall). */
  get snowLevel(): number { return this.snowIntensity; }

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

    // Smoothed car velocity from the carPos finite difference (clamped ±80
    // m/s so a reset teleport can't spike it; the lerp settles any residual
    // over ~0.2 s). Feeds rain streak orientation/stretch, snow drift and
    // the splash rate — the operator's "changes with speed".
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
      // Additive base, so this is added luminance, not coverage: ~0.42 ×
      // intensity 0.5 × the ~0.6–0.9 trail/rnd/soft product puts streak
      // cores at ~0.13–0.19 added — a readable shimmer on dark wet road
      // that never approaches the 1.0 bloom threshold. The 2026-12-15
      // "that looks awful" confetti was geometry (1–2 m world-space
      // slashes), fixed by screen-constant length/width + near gate; the
      // invisible-dots round that followed was the per-vertex soft profile
      // (four corner vertices, all zeros), fixed per-fragment; the
      // whiteout-stick rounds were too much alpha+count on top of additive
      // over an already-lit city.
      // Goal batch 8 (operator: "slider for intensity from 0..1 almost none
      // to VERY heavy"): intensity drives DENSITY (drawn count) as well as
      // per-drop alpha. The count floor keeps light rain from reading empty;
      // a full downpour draws the whole (smaller, finer) field. The opacity
      // base is lower than the old 0.42 ("more transparent") with a floor so
      // a light shower still registers on night asphalt.
      const densK = 0.15 + 0.85 * this.rainIntensity;
      this.rain.count = Math.max(1, Math.round(this.activeRain * densK));
      ru.uOpacity.value = 0.30 * (0.45 + 0.55 * this.rainIntensity);
      // Splash decals ride the slick road just under the car; tire spray
      // scales with speed (0.5× parked → full at ~35 m/s). Goal batch 8:
      // "subtle rain drop splash/rings" — the ring alpha base is trimmed so
      // they read as impact sparkle, not strobes.
      this.splash.visible = true;
      this.splash.count = Math.max(1, Math.round(this.activeSplash * (0.35 + 0.65 * this.rainIntensity)));
      const su = this.splashMat.uniforms;
      su.uTime.value = this.time;
      su.uOpacity.value = 0.75 * this.rainIntensity * (0.5 + 0.5 * Math.min(1, speed / 35));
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
        z += (SNOW_Z - gust * 0.6 - this.carVel.z * SNOW_COUPLING) * dt;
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
