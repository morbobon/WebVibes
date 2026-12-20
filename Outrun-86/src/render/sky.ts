import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { valueNoise2D, fbm } from './textures';

// TDD §3.4 — mood presets. Sunset/day moods use the Sky addon tuned for the
// red-pink OutRun look; night moods use the custom dome shader (§3.6 #1 — the
// addon has no stars). §3.3: one PMREM bake per preset, cached, never per
// frame. SkyRig also owns the two real lights (§3.2: moon/sun + hemisphere).
//
// Realism pass — ATMOSPHERE & FX batch (2026-12-12):
//   • fog colors/near/far re-tuned per mood to match each sky's horizon (the
//     fog band IS the horizon blend — a mismatched fog color reads as a gray
//     wall). Linear Fog stays the default; `fogExp2` is an optional per-mood
//     knob (density form) for moods that want distance-proportional haze.
//   • NEW ground-haze layer: HazeBands (below) — 3 camera-following horizontal
//     rings at y ≈ 2–11 m with tileable fbm alpha (baked once from
//     textures.ts valueNoise2D/fbm), slowly drifting, tinted per mood
//     (`haze` palette). ≤3 draws, depthWrite false, transparent → renders
//     after opaque automatically. RenderKit owns the instance and ticks it
//     from updateFx(); the grade pass deliberately got NO distance-desat
//     term — it runs post-OutputPass in sRGB with no depth available, and
//     the haze bands already carry the distance cue (spec escape clause).
export type MoodId = 'night' | 'sunset' | 'overcast' | 'twilight' | 'day' | 'neutral';

export interface Mood {
  sky: 'dome' | 'addon';
  fog: { color: number; near: number; far: number };
  /** Optional FogExp2 knob — when set, setMood builds FogExp2 instead of Fog. */
  fogExp2?: { color: number; density: number };
  background: number;
  /** renderer.toneMappingExposure for this mood (the Sky addon runs hot). */
  exposure: number;
  hemi: { sky: number; ground: number; intensity: number };
  /** Key light; elevation/azimuth (deg) drive the shadow direction. */
  sun: { color: number; intensity: number; elevationDeg: number; azimuthDeg: number };
  /** Ground-haze palette (HazeBands): horizon-matched tint + base strength. */
  haze?: { color: number; strength: number };
  /** Operator 2026-12-14 ("clouds"): drifting fbm band above the horizon.
   *  cover = noise threshold (low = overcast, high = few clouds), top/under
   *  tint the lit/shaded cloud body, opacity = master alpha. Omitted = hidden. */
  clouds?: { cover: number; top: number; under: number; opacity: number };
  dome?: {
    zenith: number; horizon: number; ground: number;
    auroraColor: number; starAmount: number; auroraAmount: number;
    /** xz direction the aurora curtain favours (default -Z). */
    auroraDir?: [number, number];
  };
  addon?: {
    elevation: number; azimuth: number; turbidity: number;
    rayleigh: number; mieCoefficient: number; mieDirectionalG: number;
  };
}

export const MOODS: Record<MoodId, Mood> = {
  night: {
    sky: 'dome',
    // Fog matched to the dome horizon (0x1b2542), pulled toward the ground
    // black so the near band stays dark but the far band melts into the sky.
    fog: { color: 0x131b2e, near: 150, far: 850 },
    background: 0x05070c,
    exposure: 1.27, // operator batch: +10% across the moods (was 1.15)
    hemi: { sky: 0x35405e, ground: 0x0b0d12, intensity: 0.45 },
    sun: { color: 0xcfd8ff, intensity: 1.2, elevationDeg: 58, azimuthDeg: 56 },
    haze: { color: 0x1b2542, strength: 0.30 },
    // Sparse dark cloud shelves underlit by the city glow. Round 5 cover lift:
    // the planar-projection fBm sits at a similar mean, but the old cylinder
    // geometry made even 0.62 read as one slab — higher threshold = shelves.
    clouds: { cover: 0.66, top: 0x2a3348, under: 0x0b0f18, opacity: 0.55 },
    dome: {
      zenith: 0x070b22, horizon: 0x1b2542, ground: 0x05070c,
      auroraColor: 0x2effa2, starAmount: 1.0, auroraAmount: 0.45,
    },
  },
  sunset: {
    sky: 'addon',
    // Addon-sky horizon at rayleigh 2.2 sits warm rose-violet; the old
    // 0x3d1e2a read as a purple wall against it. Lifted toward the horizon.
    fog: { color: 0x46242f, near: 150, far: 850 },
    background: 0x3d1e2a,
    exposure: 0.61, // +10% (was 0.55)
    hemi: { sky: 0x8a5560, ground: 0x24161c, intensity: 0.42 },
    // Light elevation is a deliberate compromise: the sky sun sits at 4°
    // (OutRun horizon), the key light at 26° so shadows stay readable.
    // Intensity 1.7 (was 2.4): white hero paint at 2.4 pushed linear radiance
    // past the HDR clamp into the bloom halo on the title orbit ("blinded on
    // start" complaint). Threshold stays 1.0 — the light rig is the fix.
    sun: { color: 0xffa263, intensity: 1.7, elevationDeg: 26, azimuthDeg: 205 },
    haze: { color: 0x71404a, strength: 0.45 },
    // Peach-lit tops, rose-shaded undersides — the sunset cloud shelf.
    // Round 5: higher cover so the shelf breaks into discrete lit puffs.
    clouds: { cover: 0.64, top: 0xf2c8a6, under: 0x6a4048, opacity: 0.8 },
    addon: {
      elevation: 4, azimuth: 205, turbidity: 6,
      rayleigh: 2.2, mieCoefficient: 0.005, mieDirectionalG: 0.85,
    },
  },
  // Week 8 — Highland Rally: overcast gold under a dust-haze fog (TDD §3.4).
  // Dome, not the addon sky: the Sky addon at overcast turbidity renders a
  // white haze that doubles as a white PMREM env and washes the frame out;
  // the dome gradient is controllable and stays under the bloom threshold.
  overcast: {
    sky: 'dome',
    // Already horizon-matched (dome horizon 0x8f7f5e) — kept as tuned.
    fog: { color: 0x77694f, near: 50, far: 360 },
    background: 0x77694f,
    exposure: 0.88, // +10% (was 0.8)
    hemi: { sky: 0x8f8468, ground: 0x3a332a, intensity: 0.6 },
    sun: { color: 0xffd9a0, intensity: 1.3, elevationDeg: 30, azimuthDeg: 230 },
    // Dust-haze mood: the strongest haze bands of the five.
    haze: { color: 0x8f7f5e, strength: 0.60 },
    // The overcast deck the mood name promises — but operator crops
    // 2026-12-14 (four arrows at the highland sky) showed round 1 reading as
    // a glaring WHITE SLAB against the dust-olive dome: cool pure-white tops
    // at 0.95 opacity with cover 0.22 = one solid deck. Now warm-tinted into
    // the dust palette, broken up (higher cover = shelves with sky gaps) and
    // semi-transparent so the dome gradient shows through the gaps.
    clouds: { cover: 0.42, top: 0xcfc0a4, under: 0x8a7f6a, opacity: 0.62 },
    dome: {
      zenith: 0x4a4a52, horizon: 0x8f7f5e, ground: 0x3a332a,
      auroraColor: 0x000000, starAmount: 0, auroraAmount: 0,
    },
  },
  // Week 8 — Nordic Winter Pass: polar twilight with a strong aurora band.
  twilight: {
    sky: 'dome',
    // Dome horizon is violet (0x40305e); the old blue 0x1a2438 fought it.
    // Midway between the two keeps the aurora's green the coolest hue left.
    fog: { color: 0x2a2c4c, near: 110, far: 620 },
    background: 0x1a2438,
    exposure: 1.16, // +10% (was 1.05)
    hemi: { sky: 0x5a6a92, ground: 0x2a3040, intensity: 0.55 },
    sun: { color: 0x9fb8ff, intensity: 0.9, elevationDeg: 12, azimuthDeg: 300 },
    haze: { color: 0x33305a, strength: 0.42 },
    clouds: { cover: 0.64, top: 0xe6b4c2, under: 0x40364c, opacity: 0.75 },
    dome: {
      zenith: 0x101a3a, horizon: 0x40305e, ground: 0x1a2438,
      auroraColor: 0x59ffc2, starAmount: 0.8, auroraAmount: 0.8,
    },
  },
  // Week 13 — Desert Highway: clear noon, hazy warm horizon, high white sun.
  day: {
    sky: 'dome',
    // Fog color IS the dome horizon (0xd9c9a6) — exact match, kept.
    fog: { color: 0xd9c9a6, near: 200, far: 1300 },
    background: 0xd9c9a6,
    exposure: 0.79, // +10% (was 0.72)
    // Operator crop 2026-12-14 (desert shoulder): "more texture/shadow/terrain
    // variation" — the noon rig at 62° cast pool shadows that the 0.7 hemi +
    // heat haze washed out. Sun down to 47° (longer, directional shadows),
    // hemi 0.7 → 0.6 so the shadow side keeps contrast against lit sand.
    // Round 5 ("more dramatic lighting… slight darkening of unlit areas"):
    // hemi 0.6 → 0.42 drops the ambient floor so unlit sand falls away from
    // the key, sun 2.8 → 3.1 widens the lit/shadow split. Lit-sand radiance
    // stays ≈0.75 linear — under the pinned 1.0 bloom threshold.
    hemi: { sky: 0xbfd4e6, ground: 0xc9b489, intensity: 0.42 },
    sun: { color: 0xfff2d0, intensity: 3.1, elevationDeg: 47, azimuthDeg: 140 },
    // Heat shimmer: warm sand haze hugging the road.
    haze: { color: 0xd9c9a6, strength: 0.50 },
    // Round 5: cover 0.48 veiled the whole dome in thin alpha (the grey wash
    // over the blue zenith); 0.62 = discrete puffs, sky shows through.
    clouds: { cover: 0.62, top: 0xffffff, under: 0xbcc6d4, opacity: 0.78 },
    dome: {
      zenith: 0x1e5fa8, horizon: 0xd9c9a6, ground: 0xc9b489,
      auroraColor: 0x000000, starAmount: 0, auroraAmount: 0,
    },
  },
  // S23 (D11) — the editor's "white room": flat white key + neutral hemi,
  // light-grey fog, no colour cast. Dome, not the addon sky: the physical Sky
  // shader carries its own hot sun + Rayleigh tint (the overcast lesson
  // above); the dome gradient is the controllable one. Every channel is an
  // equal-RGB grey — nothing tints placed items while editing.
  neutral: {
    sky: 'dome',
    // Fog color IS the dome horizon (day/night idiom) — the horizon band
    // reads as one flat grey sheet. Near/far sit between day's open corridor
    // and overcast's tight one: the editor flies both ground and aerial.
    fog: { color: 0xb8b8b8, near: 160, far: 950 },
    background: 0xb8b8b8,
    exposure: 1.0, // the reference exposure — the other moods are tuned off it
    hemi: { sky: 0xffffff, ground: 0x8f8f8f, intensity: 0.8 },
    // Flat white key: high but not straight overhead, so placement shadows
    // stay readable without any colour cast.
    sun: { color: 0xffffff, intensity: 2.4, elevationDeg: 55, azimuthDeg: 150 },
    // Faint grey haze — a depth cue, never a tint.
    haze: { color: 0xb8b8b8, strength: 0.22 },
    // Whisper of cloud shelves (S23's scope names the clouds field):
    // near-white at low opacity — sky texture without the cast.
    clouds: { cover: 0.68, top: 0xf2f2f2, under: 0xcfcfcf, opacity: 0.3 },
    dome: {
      zenith: 0x969696, horizon: 0xb8b8b8, ground: 0x8f8f8f,
      auroraColor: 0x000000, starAmount: 0, auroraAmount: 0,
    },
  },
};

// ── §3.6 #1 NightDome — gradient + hash stars + aurora band (qvox draft) ──
// Aurora FBM is sampled on the 3D direction vector (seam-free at the azimuth
// wrap) and the striation frequency 40·az is a multiple of 2π so even the
// sin() term stays continuous across the atan() discontinuity.
const DOME_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vDir = normalize(worldPos.xyz - cameraPosition);
}
`;

const DOME_FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uGround;
uniform vec3 uAuroraColor;
uniform float uStarAmount;
uniform float uAuroraAmount;
uniform vec2 uAuroraDir; // sector the curtain favours (xz, normalised)
uniform vec3 uSunDir;    // key-light direction (the visible sun/moon)
uniform vec3 uSunTint;
uniform float uSunCore;  // disc angular radius
uniform float uSunGlow;  // disc+halo peak (stays under the bloom threshold)
varying vec3 vDir;

float hash21(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float hash31(vec3 p) {
  return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453);
}

float vnoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash31(i);
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
  float x0 = mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y);
  float x1 = mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y);
  return mix(x0, x1, f.z);
}

float fbm(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  for (int k = 0; k < 3; k++) {
    v += a * vnoise(p);
    p = p * 2.02 + vec3(11.3);
    a *= 0.5;
  }
  return v;
}

// Sparse twinkling stars in one cell layer; density in [0,1] thins the field.
float starLayer(vec3 dir, float scale, float density) {
  vec2 sp = vec2(atan(dir.z, dir.x), asin(clamp(dir.y, -1.0, 1.0)));
  vec2 cell = floor(sp * scale);
  vec2 f = fract(sp * scale);
  float h = hash21(cell);
  vec2 pt = vec2(hash21(cell + 17.13), hash21(cell + 31.71));
  float d = length(f - pt);
  float star = smoothstep(0.10, 0.0, d);
  float twinkle = 0.75 + 0.25 * sin(uTime * (2.0 + 3.0 * hash21(cell + 3.7)) + h * 6.2831);
  return star * smoothstep(density, density + 0.15, h) * twinkle;
}

void main() {
  vec3 dir = normalize(vDir);
  float t = dir.y;

  // Gradient: horizon -> zenith above, ground fade below the horizon line.
  vec3 color = mix(uHorizon, uZenith, pow(smoothstep(0.0, 1.0, t), 0.55));
  color = mix(color, uGround, 1.0 - smoothstep(-0.12, 0.0, t));

  // Stars: two cell scales, masked above the horizon, faded below ~5°.
  float starMask = pow(max(t, 0.0), 0.7) * smoothstep(0.02, 0.09, t) * uStarAmount;
  float stars = starLayer(dir, 14.3, 0.86) + 0.6 * starLayer(dir, 35.0, 0.90);
  color += vec3(0.85, 0.90, 1.0) * stars * starMask;

  // Aurora: curtain band ~8-45° elevation, favoured sector, 3D FBM folds.
  float el = asin(clamp(t, -1.0, 1.0));
  float band = smoothstep(0.14, 0.32, el) * (1.0 - smoothstep(0.55, 0.79, el));
  float north = smoothstep(0.05, 0.85, dot(dir.xz, uAuroraDir));
  float f = fbm(vec3(dir.x * 3.0 + uTime * 0.015, dir.y * 2.5, dir.z * 3.0));
  float rays = 0.55 + 0.45 * sin(atan(dir.z, dir.x) * 40.0 + f * 6.0);
  color += uAuroraColor * uAuroraAmount * band * north * f * rays;

  // Operator batch ("where is the light source? it should be by the sun"):
  // dome moods now SHOW their key light — a tight disc plus a soft glow at
  // uSunDir — so every lit surface has a visible source in the sky. Peaks are
  // tuned under the pinned 1.0 bloom threshold: no sun-sheet regression.
  float sd = distance(dir, uSunDir);
  float sunDisc = 1.0 - smoothstep(uSunCore * 0.55, uSunCore, sd);
  float sunHalo = exp(-sd * sd * 18.0);
  color += uSunTint * (sunDisc * uSunGlow * 0.85 + sunHalo * uSunGlow * 0.35);

  gl_FragColor = vec4(color, 1.0); // linear; OutputPass tone-maps at the end
}
`;

export function createNightDomeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: DOME_VERT,
    fragmentShader: DOME_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      uZenith: { value: new THREE.Color(0x070b22) },
      uHorizon: { value: new THREE.Color(0x1b2542) },
      uGround: { value: new THREE.Color(0x05070c) },
      uAuroraColor: { value: new THREE.Color(0x2effa2) },
      uStarAmount: { value: 1.0 },
      uAuroraAmount: { value: 0.45 },
      uAuroraDir: { value: new THREE.Vector2(0, -1) },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunTint: { value: new THREE.Color(0xffffff) },
      uSunCore: { value: 0.05 },
      uSunGlow: { value: 0.4 },
    },
  });
}

/** Per-mood dome sun: disc radius + glow peak (night = pale moon, overcast =
 *  broad diffuse glow, day = warm disc). Peaks ×1.2 (disc+halo) stay under
 *  the pinned 1.0 bloom threshold against each mood's sky base. */
const DOME_SUN: Record<MoodId, { core: number; glow: number }> = {
  night: { core: 0.035, glow: 0.5 },
  sunset: { core: 0, glow: 0 }, // addon sky owns its sun
  overcast: { core: 0.1, glow: 0.3 },
  twilight: { core: 0.05, glow: 0.4 },
  day: { core: 0.03, glow: 0.55 },
  // S23: a faint white disc — the key's direction reads, no colour, peak
  // (0.485 grey base + 0.33) stays under the pinned 1.0 bloom threshold.
  neutral: { core: 0.03, glow: 0.3 },
};

const _domeSun = new THREE.Vector3();

/** Push the mood's key-light direction + size into the dome sun uniforms.
 *  Called beside applyDomeUniforms in prewarm AND setMood so the PMREM bake
 *  and the visible sky agree. */
function setDomeSun(mat: THREE.ShaderMaterial, id: MoodId): void {
  const mood = MOODS[id];
  sunDir(mood.sun.elevationDeg, mood.sun.azimuthDeg, _domeSun);
  (mat.uniforms.uSunDir.value as THREE.Vector3).copy(_domeSun);
  (mat.uniforms.uSunTint.value as THREE.Color).setHex(mood.sun.color);
  const s = DOME_SUN[id];
  mat.uniforms.uSunCore.value = s.core;
  mat.uniforms.uSunGlow.value = s.glow;
}

/** Push a mood's dome palette into the shared shader uniforms. */
function applyDomeUniforms(mat: THREE.ShaderMaterial, d: NonNullable<Mood['dome']>): void {
  (mat.uniforms.uZenith.value as THREE.Color).setHex(d.zenith);
  (mat.uniforms.uHorizon.value as THREE.Color).setHex(d.horizon);
  (mat.uniforms.uGround.value as THREE.Color).setHex(d.ground);
  (mat.uniforms.uAuroraColor.value as THREE.Color).setHex(d.auroraColor);
  mat.uniforms.uStarAmount.value = d.starAmount;
  mat.uniforms.uAuroraAmount.value = d.auroraAmount;
  (mat.uniforms.uAuroraDir.value as THREE.Vector2).set(
    d.auroraDir?.[0] ?? 0, d.auroraDir?.[1] ?? -1,
  );
}

/** Elevation/azimuth (deg) → unit direction, three's Sky-addon convention.
 *  Exported (goal batch 12): the ocean grades its glint direction off the
 *  same helper, so the water's sun and the sky's sun can never disagree. */
export function sunDir(elevationDeg: number, azimuthDeg: number, out: THREE.Vector3): THREE.Vector3 {
  const phi = THREE.MathUtils.degToRad(90 - elevationDeg);
  const theta = THREE.MathUtils.degToRad(azimuthDeg);
  return out.setFromSphericalCoords(1, phi, theta);
}

// ── Operator 2026-12-14 round 5 ("your attempt at clouds? not working —
// simpler approach like perlin clouds") ───────────────────────────────────────
// Round 1-4 sampled noise on a CIRCLE of radius 1.7 around an 880 m cylinder:
// the circumference is ~10 noise units, so the whole 360° sky got ~10 giant
// blobs, and the vertical fade squeezed them into one blurry slab (operator
// crop: "what is this?!"). Round 5 drops the cylinder for a camera-centred
// sky shell with a planar-projected 4-octave value-noise fBm (Perlin-style):
//   • dir.xz / dir.y projects onto a virtual cloud deck — real perspective
//     convergence toward the horizon, cloud shapes read from any angle;
//   • +0.12 in the denominator caps the stretch so the horizon never smears;
//   • elevation fades hide the horizon streak AND the zenith convergence;
//   • no uv seam at all (sampled on the direction sphere), one draw, one
//     uTime uniform per frame (zero-alloc house rule).
const CLOUD_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vDir = normalize(worldPos.xyz - cameraPosition);
}`;
const CLOUD_FRAG = /* glsl */ `
uniform float uTime;
uniform float uCover;
uniform float uOpacity;
uniform vec3 uTop;
uniform vec3 uUnder;
// S26f: the ULTRA volumetric deck gate + the live sun direction (the silver
// lining). Both cloud branches compile together — a GLSL error in either
// lands in every suite's zero-error leg.
uniform float uVol;
uniform vec3 uSunDir;
varying vec3 vDir;
float chash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float cnoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = chash(i); float b = chash(i + vec2(1.0, 0.0));
  float c = chash(i + vec2(0.0, 1.0)); float d = chash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float cfbm(vec2 p) {
  float v = 0.0;
  float a = 0.55;
  for (int k = 0; k < 4; k++) {
    v += a * cnoise(p);
    p = p * 2.13 + vec2(17.3, 9.1);
    a *= 0.5;
  }
  return v;
}
void main() {
  vec3 dir = normalize(vDir);
  // S26f — ULTRA volumetric deck: raymarch the world-space cloud slab
  // (y 180..460 m) from the camera along the view ray. 16 jittered steps
  // (per-pixel hash dither kills the banding), Beer-Lambert transmittance,
  // sun-facing silver lining. Grazing rays fade at the horizon; the march
  // clamps at 2600 m so the slab never bleeds into the terrain ring.
  if (uVol > 0.5) {
    vec3 ro = cameraPosition;
    if (dir.y > 0.015) {
      float t0 = max((180.0 - ro.y) / dir.y, 0.0);
      float t1 = min((460.0 - ro.y) / dir.y, 2600.0);
      if (t1 > t0) {
        float dt = (t1 - t0) / 16.0;
        float jitter = chash(gl_FragCoord.xy);
        float trans = 1.0;
        vec3 acc = vec3(0.0);
        float lining = pow(max(dot(dir, uSunDir), 0.0), 6.0);
        for (int i = 0; i < 16; i++) {
          vec3 p = ro + dir * (t0 + (float(i) + jitter) * dt);
          vec2 suv = p.xz * 0.0016 + uTime * vec2(0.0075, 0.0030);
          float n = cfbm(suv);
          float prof = smoothstep(180.0, 265.0, p.y)
                     * (1.0 - smoothstep(370.0, 460.0, p.y));
          float dens = smoothstep(uCover, uCover + 0.30, n) * prof;
          if (dens > 0.002) {
            vec3 c = mix(uUnder, uTop, clamp(n * 1.15, 0.0, 1.0));
            c += uTop * lining * 1.5;
            float a = dens * dt * 0.0030;
            acc += c * a * trans;
            trans *= 1.0 - a;
            if (trans < 0.02) break;
          }
        }
        float fade = smoothstep(0.015, 0.10, dir.y) * uOpacity;
        float alpha = (1.0 - trans) * fade;
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(acc / max(1.0 - trans, 0.001), alpha);
        return;
      }
    }
    discard; // the ray never enters the slab (below-horizon or above the deck)
  }
  // Planar projection onto the cloud deck; the drift slides the sample point
  // (seam-free — there is no uv wrap to tear).
  // Denominator floor 0.25 (was 0.12): the planar projection stretches noise
  // ~8x near the horizon; with the old floor the stretched band sat INSIDE the
  // fade ramp, so a drifting smear band hovered exactly where distant terrain
  // meets the sky (operator 2026-12-16: "cloudy noise layer at ground level,
  // moving, inside the terrain"). Higher floor + later fade keep the stretch
  // above the horizon line, in sky only.
  vec2 uv = dir.xz / (max(dir.y, 0.0) + 0.25) * 0.85;
  uv += uTime * vec2(0.0075, 0.0030);
  float n = cfbm(uv);
  float alpha = smoothstep(uCover, uCover + 0.26, n);
  alpha *= smoothstep(0.05, 0.22, dir.y);          // horizon: no smear band
  alpha *= 1.0 - smoothstep(0.60, 0.90, dir.y);    // zenith: no convergence blob
  alpha *= uOpacity;
  if (alpha < 0.004) discard;
  vec3 col = mix(uUnder, uTop, smoothstep(0.15, 0.75, n));
  gl_FragColor = vec4(col, alpha);
}`;

export class SkyRig {
  readonly sun: THREE.DirectionalLight;
  private readonly fill: THREE.DirectionalLight; // phase 8: shadowless rim/fill
  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  // Realism pass — FX lighting: RenderKit lights the smoke puffs with the
  // rig's live hemisphere (kit.setFxLights, wired once in main.ts).
  readonly hemi: THREE.HemisphereLight;
  private readonly domeMat: THREE.ShaderMaterial;
  private readonly dome: THREE.Mesh;
  private readonly addon: Sky;
  private readonly pmrem: THREE.PMREMGenerator;
  private readonly envCache = new Map<MoodId, THREE.Texture>();
  /** S26f: the volumetric deck gate (setCloudMode; uVol mirrors it). */
  private cloudVol = false;
  private readonly tmpDir = new THREE.Vector3();
  /** Phase 21 — live sun direction in world space, updated IN PLACE every
   *  frame by update(). RenderKit stores this by reference (kit.setSunWorld)
   *  to anchor the lens flare; never reallocated (zero-alloc house rule). */
  readonly sunWorld = new THREE.Vector3();
  private mood: Mood = MOODS.night;
  // Edit mode (build S9, §6 footprint): light-intensity multipliers over the
  // active mood's base values. The graphics panel drives them through
  // editor.setGraphics; setMood re-applies them so a mood switch never
  // silently resets the user's knobs. 1 = untouched mood base.
  private sunMul = 1;
  private hemiMul = 1;
  private envMul = 1;
  private elapsed = 0;
  private readonly cloudMat: THREE.ShaderMaterial;
  private readonly clouds: THREE.Mesh;

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
    this.scene = scene;
    this.renderer = renderer;

    // §3.2 light budget: one shadow-casting key + one hemisphere. Phase 8
    // look leap adds a shadowless fill opposite the key (silhouette
    // separation against lit skies); the "nothing else" clause predates the
    // operator's fidelity verdict — three lights keeps per-fragment cost
    // trivial and the budget comment updated rather than silently broken.
    this.hemi = new THREE.HemisphereLight(0x35405e, 0x0b0d12, 0.45);
    this.sun = new THREE.DirectionalLight(0xcfd8ff, 1.2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1024, 1024);
    const sc = this.sun.shadow.camera;
    // Phase 11: ±26 m not ±40 — the key follows the car, so a tighter frustum
    // buys texel density where the eye reads shadow. Operator 2026-12-14
    // (sunset title): "there should be shadows from those buildings" — at a
    // low key elevation a 25 m facade 25 m out sits ~33 m off the light axis,
    // OUTSIDE the ±26 light-space box: tall buildings never reached the shadow
    // map and the road stayed uniformly lit. Then "increase draw distance for
    // shadows": ±64 keeps tree/dune shadows alive across the visible dune
    // field; at 2048 that is ~16 texels/m — softer per-metre than the phase-11
    // 19.7, but PCF-blurred tree shadows don't read texel edges, and the
    // coverage win is the operator's ask.
    sc.left = -64; sc.right = 64; sc.top = 64; sc.bottom = -64;
    sc.near = 1; sc.far = 400;
    this.sun.shadow.normalBias = 0.025; // PCF acne guard (Week-4 look pass)
    this.fill = new THREE.DirectionalLight(0x8a95b8, 0.35);
    this.fill.castShadow = false;
    scene.add(this.hemi, this.sun, this.sun.target, this.fill, this.fill.target);

    // Both skies are camera-centred each frame; exactly one is visible.
    this.domeMat = createNightDomeMaterial();
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1200, 32, 16), this.domeMat);
    this.dome.renderOrder = -2;
    this.dome.frustumCulled = false;
    this.addon = new Sky();
    this.addon.scale.setScalar(1600); // box corners stay inside the 1400 far plane
    this.addon.renderOrder = -2;
    this.addon.frustumCulled = false;
    scene.add(this.dome, this.addon);
    // S22 (D9): the sky layer's roots — dome + addon sky (+ the cloud shelf
    // tagged at its own creation below).
    this.dome.userData.viewTag = 'sky';
    this.addon.userData.viewTag = 'sky';

    // Round 5 cloud shell: a full sky sphere (the old horizon cylinder is what
    // smeared the noise into one slab). Radius inside the ridge ring (1100) and
    // the far plane; camera-centred each frame so the planar projection in
    // CLOUD_FRAG keeps a stable origin. renderOrder -1: after both skies (-2),
    // before the near FX queue.
    this.cloudMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uCover: { value: 0.55 },
        uOpacity: { value: 0.8 },
        uTop: { value: new THREE.Color(0xffffff) },
        uUnder: { value: new THREE.Color(0xbcc6d4) },
        // S26f: the volumetric deck gate (0 = shell, 1 = raymarch) + the sun
        // direction for the silver lining (update() copies the live key).
        uVol: { value: 0 },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      },
      vertexShader: CLOUD_VERT,
      fragmentShader: CLOUD_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
    });
    this.clouds = new THREE.Mesh(
      new THREE.SphereGeometry(1000, 32, 16), this.cloudMat,
    );
    this.clouds.renderOrder = -1;
    this.clouds.frustumCulled = false;
    this.clouds.userData.viewTag = 'sky'; // S22 (D9): rides the sky layer
    scene.add(this.clouds);

    this.pmrem = new THREE.PMREMGenerator(renderer);
  }

  /**
   * Quality tier (§3.9 W10): shadow-map resolution — 1024² on Low, 2048² on
   * Medium/High. Disposes the old map so three reallocates at the new size.
   */
  setShadowRes(size: number): void {
    if (this.sun.shadow.mapSize.width === size) return;
    this.sun.shadow.mapSize.set(size, size);
    this.sun.shadow.map?.dispose();
    this.sun.shadow.map = null;
  }

  /**
   * S26f: the PCF penumbra radius, in shadow-map texels. r187 removed
   * PCFSoftShadowMap (it silently falls back to PCF), but the PCF kernel
   * consumes light.shadow.radius — ULTRA widens it for a soft edge on the
   * 4096² map; every lower tier keeps the sharp 1.
   */
  setShadowSoftness(r: number): void {
    this.sun.shadow.radius = r;
  }

  /**
   * Goal batch 10: the shadow RANGE — the key's ortho frustum half-extent in
   * metres (the coverage box every item/car/traffic shadow must land in).
   * Larger = wider coverage at the same map size = coarser texels per metre;
   * the ±64 default is the phase-11/draw-distance compromise the operator
   * signed off on 2026-12-14.
   */
  setShadowRange(halfM: number): void {
    const h = THREE.MathUtils.clamp(halfM, 8, 200);
    const sc = this.sun.shadow.camera;
    if (sc.left === -h) return;
    sc.left = -h; sc.right = h; sc.top = h; sc.bottom = -h;
    sc.updateProjectionMatrix();
  }

  /** S26f: the live PCF radius (test readback). */
  get shadowRadius(): number { return this.sun.shadow.radius; }

  /** S26f: the cloud deck mode — 'shell' = the planar fbm sphere (every tier
   *  but ULTRA), 'volumetric' = the raymarched slab (ULTRA only). */
  setCloudMode(mode: 'shell' | 'volumetric'): void {
    this.cloudVol = mode === 'volumetric';
    this.cloudMat.uniforms.uVol.value = this.cloudVol ? 1 : 0;
  }

  /** S26f: the active cloud deck mode (test readback). */
  get cloudMode(): 'shell' | 'volumetric' {
    return this.cloudVol ? 'volumetric' : 'shell';
  }

  /** Bake (once) and cache the PMREM env for a mood (§3.3 — never per frame). */
  prewarm(id: MoodId): void {
    if (this.envCache.has(id)) return;
    const mood = MOODS[id];
    const envScene = new THREE.Scene();
    if (mood.sky === 'addon' && mood.addon) {
      const s = new Sky();
      s.scale.setScalar(600);
      this.applyAddon(s, mood.addon);
      envScene.add(s);
    } else if (mood.dome) {
      applyDomeUniforms(this.domeMat, mood.dome);
      setDomeSun(this.domeMat, id); // the baked env must see the same sun
      envScene.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), this.domeMat));
    }
    const rt = this.pmrem.fromScene(envScene, 0, 0.1, 2000);
    this.envCache.set(id, rt.texture);
  }

  setMood(id: MoodId): void {
    const mood = MOODS[id];
    this.mood = mood;
    this.prewarm(id);

    this.scene.background = new THREE.Color(mood.background);
    // Realism pass: linear Fog stays the default; a mood may opt into the
    // FogExp2 density knob instead (distance-proportional haze, no near/far).
    if (mood.fogExp2) {
      this.scene.fog = new THREE.FogExp2(mood.fogExp2.color, mood.fogExp2.density);
    } else {
      this.scene.fog = new THREE.Fog(mood.fog.color, mood.fog.near, mood.fog.far);
    }
    this.renderer.toneMappingExposure = mood.exposure;

    this.hemi.color.setHex(mood.hemi.sky);
    this.hemi.groundColor.setHex(mood.hemi.ground);
    this.hemi.intensity = mood.hemi.intensity * this.hemiMul;
    this.sun.color.setHex(mood.sun.color);
    this.sun.intensity = mood.sun.intensity * this.sunMul;
    this.fill.color.setHex(mood.hemi.sky);
    // Fill rides the SCALED hemi base (S9): the multiplier is a lighting
    // balance knob, so the weak fill follows it instead of drifting from the
    // mood base the hemi no longer matches.
    this.fill.intensity = 0.25 + mood.hemi.intensity * this.hemiMul * 0.35;

    this.dome.visible = mood.sky === 'dome';
    this.addon.visible = mood.sky === 'addon';
    if (mood.dome) {
      applyDomeUniforms(this.domeMat, mood.dome);
      setDomeSun(this.domeMat, id); // visible sky and PMREM bake agree
    }
    if (mood.addon) this.applyAddon(this.addon, mood.addon);

    // Cloud band grade: every mood carries its own shelf (cover/tint/opacity);
    // a mood without the field hides the band instead of stacking the old one.
    const cu = mood.clouds;
    if (cu) {
      const u = this.cloudMat.uniforms;
      u.uCover.value = cu.cover;
      u.uOpacity.value = cu.opacity;
      (u.uTop.value as THREE.Color).setHex(cu.top);
      (u.uUnder.value as THREE.Color).setHex(cu.under);
    } else {
      this.cloudMat.uniforms.uOpacity.value = 0;
    }
    this.scene.environment = this.envCache.get(id) ?? null;
    // S9: the env multiplier survives mood switches (three ≥ 0.163 has
    // Scene.environmentIntensity; the guard keeps older builds honest).
    if ('environmentIntensity' in this.scene) {
      this.scene.environmentIntensity = this.envMul;
    }
  }

  // ── Edit mode (build S9): light-intensity setters (§6 footprint) ──────────
  // Multipliers over the ACTIVE mood's base; stored and re-applied inside
  // setMood so the knobs outlive a mood switch. The graphics panel is the
  // only caller (via editor.setGraphics); f = 1 restores the mood base.

  /** Sun key multiplier (default 1). */
  setSunIntensity(f: number): void {
    this.sunMul = f;
    this.sun.intensity = this.mood.sun.intensity * f;
  }

  /** Hemisphere multiplier (default 1). The derived fill light follows the
   *  scaled hemi term so the pair stays balanced (see setMood). */
  setHemiIntensity(f: number): void {
    this.hemiMul = f;
    this.hemi.intensity = this.mood.hemi.intensity * f;
    this.fill.intensity = 0.25 + this.mood.hemi.intensity * f * 0.35;
  }

  /** Environment-map intensity multiplier (default 1; no-op without
   *  Scene.environmentIntensity). */
  setEnvIntensity(f: number): void {
    this.envMul = f;
    if ('environmentIntensity' in this.scene) {
      this.scene.environmentIntensity = f;
    }
  }

  /** Per-frame: camera-centre the skies, follow the car with the key light. */
  update(dt: number, carPos: THREE.Vector3, cameraPos: THREE.Vector3): void {
    this.elapsed += dt;
    this.domeMat.uniforms.uTime.value = this.elapsed;
    this.cloudMat.uniforms.uTime.value = this.elapsed; // cloud drift
    this.dome.position.copy(cameraPos);
    this.addon.position.copy(cameraPos);
    this.clouds.position.copy(cameraPos); // round 5: shell origin follows the cam
    sunDir(this.mood.sun.elevationDeg, this.mood.sun.azimuthDeg, this.tmpDir);
    this.sunWorld.copy(this.tmpDir); // phase 21: flare anchor (see field doc)
    this.cloudMat.uniforms.uSunDir.value.copy(this.tmpDir); // S26f: silver lining
    this.sun.position.copy(carPos).addScaledVector(this.tmpDir, 200);
    this.sun.target.position.copy(carPos);
    // Phase 8 fill: opposite azimuth, lifted — rims silhouettes off the sky.
    this.fill.position.copy(carPos).addScaledVector(this.tmpDir, -180);
    this.fill.position.y += 70;
    // The opposite-azimuth direction can dip below the horizon (probe saw
    // y = −8), which lit the car's sills from underneath and pooled a bloom
    // halo under the car on the title orbit. A fill belongs above the horizon.
    this.fill.position.y = Math.max(this.fill.position.y, 60);
    this.fill.target.position.copy(carPos);
  }

  private applyAddon(sky: Sky, a: NonNullable<Mood['addon']>): void {
    const u = sky.material.uniforms;
    u.turbidity.value = a.turbidity;
    u.rayleigh.value = a.rayleigh;
    u.mieCoefficient.value = a.mieCoefficient;
    u.mieDirectionalG.value = a.mieDirectionalG;
    const phi = THREE.MathUtils.degToRad(90 - a.elevation);
    const theta = THREE.MathUtils.degToRad(a.azimuth);
    (u.sunPosition.value as THREE.Vector3).setFromSphericalCoords(1, phi, theta);
  }
}

// ── Realism pass — ground haze bands (ATMOSPHERE & FX batch) ────────────────
// Three camera-following horizontal rings at y ≈ 2 / 6 / 11 m with a tileable
// fbm alpha (baked ONCE at load from textures.ts valueNoise2D/fbm — module-
// level shared, userData.shared, never disposed by chunk teardown), drifting
// slowly in opposite directions per band so the layers parallax against each
// other. Tinted per mood from MOODS[id].haze; alpha = radial band profile ×
// fbm × strength. depthWrite false + transparent → three sorts them after the
// opaque pass automatically; depthTest stays ON so hills/props occlude them.
//
// COST: ≤3 draws (192 tris each), one texture fetch + ALU per fragment; the
// bands cover a horizon strip, not the full screen — ~0.10–0.20 ms combined
// at 1080p–1440p dpr 1.5. Hidden entirely at strength ≤ 0.004.
//
// INTEGRATOR CONTRACT: RenderKit owns the instance (install at construction,
// update(dt, cameraPos) inside kit.updateFx). Mood palette via
// kit.setMoodHaze(id) next to sky.setMood(id); master knob kit.setHazeStrength(0..1).

interface HazeBandSpec {
  inner: number;
  outer: number;
  y: number;
  drift: [number, number]; // uv/s of the noise scroll
  repeat: [number, number];
}

// 2026-12-16 operator report ("weird layer of cloudy noise at ground level
// that is moving … inside the terrain"): two defects in the old spec.
//  • inner radii 45-190 m put the band planes ACROSS the near view: from a
//    ground camera the bands sheeted over the road ahead, from an elevated
//    (edit/aerial) camera they projected their noise straight onto the
//    terrain. The bands are a horizon cue — they start 150+ m out now, where
//    from a car eye they sit in the horizon strip instead of on the road.
//  • repeats 5-9 tiled the 128² fbm so the finest octave landed at ~0.5-2 m
//    world scale = per-pixel salt at horizon range. Repeats 2-3 keep the
//    billows at 10-30 m. The elevation gate in update() hides the whole set
//    once the camera flies above the ground viewpoint class.
const HAZE_BANDS: readonly HazeBandSpec[] = [
  { inner: 150, outer: 420, y: 2.0, drift: [0.0060, 0.0035], repeat: [2, 2] },
  { inner: 220, outer: 700, y: 6.0, drift: [-0.0050, 0.0060], repeat: [2.5, 2.5] },
  { inner: 320, outer: 950, y: 11.0, drift: [0.0040, -0.0055], repeat: [3, 3] },
];

const HAZE_VERT = /* glsl */ `
varying vec2 vUv;
varying float vR;
void main() {
  vUv = uv;
  vR = length(position.xz); // geometry is pre-rotated flat: radius in xz
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const HAZE_FRAG = /* glsl */ `
uniform sampler2D uNoise;
uniform vec3 uColor;
uniform float uStrength;
uniform float uTime;
uniform vec2 uDrift;
uniform vec2 uRepeat;
uniform float uInner;
uniform float uOuter;
varying vec2 vUv;
varying float vR;
void main() {
  float span = uOuter - uInner;
  // Radial band profile: fade in over the inner 55%, out over the outer 45%.
  // BACKLOG #16(c): the old 35% fade-in reached peak alpha right across the
  // tree-line distance band and washed the tree line into white against a
  // blown horizon; the longer ramp keeps the depth cue but lets the foliage
  // keep its contrast.
  float band = smoothstep(uInner, uInner + span * 0.55, vR)
             * (1.0 - smoothstep(uOuter - span * 0.45, uOuter, vR));
  vec2 nuv = vUv * uRepeat + uTime * uDrift;
  float n = texture2D(uNoise, nuv).r;
  n = smoothstep(0.20, 0.80, n); // soften the fbm into billowy patches
  float a = band * n * uStrength;
  if (a < 0.004) discard;
  gl_FragColor = vec4(uColor, a);
}
`;

/** Tileable soft-cloud alpha (baked once; 2 unit-square spans → seamless). */
let hazeNoiseTex: THREE.DataTexture | null = null;
function getHazeNoise(): THREE.DataTexture {
  if (hazeNoiseTex) return hazeNoiseTex;
  const size = 128;
  const noise = valueNoise2D(0x4a2e5, 16);
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const n = fbm(noise, (x / size) * 2, (y / size) * 2, 4);
      const v = Math.round(THREE.MathUtils.clamp(n, 0, 1) * 255);
      const o = (y * size + x) * 4;
      data[o] = v; data[o + 1] = v; data[o + 2] = v; data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace; // alpha modulation data, not color
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true; // 128² is power-of-two
  tex.needsUpdate = true;
  tex.userData.shared = true;
  hazeNoiseTex = tex;
  return tex;
}

export class HazeBands {
  private readonly meshes: THREE.Mesh[] = [];
  private readonly mats: THREE.ShaderMaterial[] = [];
  private readonly geos: THREE.RingGeometry[] = [];
  private elapsed = 0;
  private moodStrength = 0.4;
  private master = 1;
  /** Camera-elevation gate 0..1 (see update): 1 at ground viewpoint heights,
   *  0 once the camera flies — the bands are a horizon cue for ground views. */
  private elev = 1;

  constructor() {
    const noise = getHazeNoise();
    for (const b of HAZE_BANDS) {
      const geo = new THREE.RingGeometry(b.inner, b.outer, 96, 1);
      geo.rotateX(-Math.PI / 2); // lie flat, face up
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uNoise: { value: noise },
          uColor: { value: new THREE.Color(0x808080) }, // replaced by setMoodPalette
          uStrength: { value: 0 },
          uTime: { value: 0 },
          uDrift: { value: new THREE.Vector2(b.drift[0], b.drift[1]) },
          uRepeat: { value: new THREE.Vector2(b.repeat[0], b.repeat[1]) },
          uInner: { value: b.inner },
          uOuter: { value: b.outer },
        },
        vertexShader: HAZE_VERT,
        fragmentShader: HAZE_FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: THREE.DoubleSide, // camera can sit below the upper bands
        blending: THREE.NormalBlending,
      });
      mat.userData.shared = false; // per-instance: dispose() owns it
      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false; // camera-following: bounds are meaningless
      mesh.renderOrder = 2;       // after opaque, before skids(3)/smoke(6)/weather(10)
      mesh.userData.viewTag = 'haze'; // S22 (D9): visibility-registry root
      mesh.visible = false;
      this.geos.push(geo);
      this.mats.push(mat);
      this.meshes.push(mesh);
    }
    this.applyStrength();
  }

  install(scene: THREE.Scene): void {
    for (const m of this.meshes) scene.add(m);
  }

  /** Mood palette: tint + base strength from MOODS[id].haze. */
  setMoodPalette(id: MoodId): void {
    const h = MOODS[id].haze;
    if (!h) return;
    this.moodStrength = h.strength;
    for (const mat of this.mats) (mat.uniforms.uColor.value as THREE.Color).setHex(h.color);
    this.applyStrength();
  }

  /** Master strength knob 0..1 (multiplies the mood base). */
  setStrength(s: number): void {
    this.master = THREE.MathUtils.clamp(s, 0, 1);
    this.applyStrength();
  }

  private applyStrength(): void {
    const s = this.moodStrength * this.master * this.elev;
    for (let i = 0; i < this.mats.length; i++) {
      this.mats[i].uniforms.uStrength.value = s;
      this.meshes[i].visible = s > 0.004; // skip all draws when off
    }
  }

  /** Per-frame: drift the noise + camera-follow + elevation gate.
   *  Call from RenderKit.updateFx. */
  update(dt: number, cameraPos: THREE.Vector3): void {
    if (this.master <= 0.004 || this.moodStrength <= 0.004) return; // hidden: no work
    // Elevation gate: the bands veil the horizon STRIP from ground viewpoint
    // heights; above ~55 m the camera looks down on their planes and they
    // project as a drifting noise sheet over the terrain (operator 2026-12-16).
    // Fade 1 → 0 across 22-55 m so a climbing fly-cam loses them smoothly.
    const e = 1 - THREE.MathUtils.smoothstep(cameraPos.y, 22, 55);
    if (e !== this.elev) {
      this.elev = e;
      this.applyStrength();
    }
    this.elapsed += dt;
    const cx = cameraPos.x;
    const cz = cameraPos.z;
    for (let i = 0; i < this.mats.length; i++) {
      this.mats[i].uniforms.uTime.value = this.elapsed;
      this.meshes[i].position.set(cx, HAZE_BANDS[i].y, cz);
    }
  }

  dispose(): void {
    for (const m of this.meshes) m.parent?.remove(m);
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
    // uNoise texture is module-level shared (userData.shared) — intentionally kept.
  }
}