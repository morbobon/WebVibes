import * as THREE from 'three';
import { MOODS, type MoodId } from '../render/sky';

// ── Realism pass — car environment mapping (CARS batch) ─────────────────────
// A tiny gradient-sky scene (horizon + zenith + ground from the mood palette,
// plus an HDR sun/moon glow spot at the mood's key-light direction) baked
// through THREE.PMREMGenerator into a 256² cube — the cheapest env that still
// gives every MeshStandard/Physical material image-based reflections.
//
// COST ACCOUNTING
//   • Bake: once per moodId, cached module-wide. 6 cube faces × 256² + ~5
//     PMREM blur/GGX passes at ≤256² — a few ms on the target GPU, paid
//     behind the loading screen. Never per frame.
//   • Per frame: zero. The returned texture is a static PMREM; sampling it
//     costs one texture fetch per lit fragment (same as any env map).
//   • Memory: 5 moods × one 256² half-float PMREM RT (~0.8 MB each worst
//     case) — released by the handle dispose() / disposeAllCarEnvironments().
//
// INTEGRATOR CONTRACT (main.ts)
//   • Track load / mood change:  applyEnvironment(scene, renderer, moodId)
//     → sets scene.environment and returns the texture (assign it as a
//     material.envMap only if you need a per-material override).
//     NOTE: SkyRig.setMood ALSO writes scene.environment from its own bake —
//     last writer wins. Call applyEnvironment AFTER sky.setMood when you want
//     this gradient bake to be the scene env, or don't call it at all and let
//     SkyRig's dome/addon bake stand (both are valid; this module exists so
//     the car batch can own/replace the env independently of the sky rig).
//   • Track change / teardown:  call dispose() on the handle returned by
//     makeEnvironment, or disposeAllCarEnvironments() for a full sweep.
//   • Night moods pair with car.setLightsOn(true) (see controller.ts).
//
// Tone mapping note: three skips in-shader tone mapping when rendering into a
// render target (WebGLPrograms: toneMapping applies only to the default
// framebuffer), so the glow spot's HDR values (>1) land in the half-float
// PMREM source untouched — that is what feeds the clearcoat sun-glint.

const PMREM_SIZE = 256; // PMREMGenerator's floor (MIN_SIZE) — "≤256px" cap.

export interface CarEnvironment {
  /** The baked PMREM texture (scene.environment / envMap ready). */
  readonly texture: THREE.Texture;
  /** Release this lease; disposes the bake when the last lease is dropped. */
  dispose: () => void;
}

interface CacheEntry {
  rt: THREE.WebGLRenderTarget;
  refs: number;
}

const cache = new Map<MoodId, CacheEntry>();
const generators = new WeakMap<THREE.WebGLRenderer, THREE.PMREMGenerator>();
/** Lease held by the last applyEnvironment() call (released on re-apply). */
let sceneLease: CarEnvironment | null = null;
let sceneLeaseMood: MoodId | null = null;

function generatorFor(renderer: THREE.WebGLRenderer): THREE.PMREMGenerator {
  let gen = generators.get(renderer);
  if (!gen) {
    gen = new THREE.PMREMGenerator(renderer);
    generators.set(renderer, gen);
  }
  return gen;
}

/** Elevation/azimuth (deg) → unit direction — sky.ts's Sun-addon convention. */
function sunDirection(elevationDeg: number, azimuthDeg: number, out: THREE.Vector3): THREE.Vector3 {
  const phi = THREE.MathUtils.degToRad(90 - elevationDeg);
  const theta = THREE.MathUtils.degToRad(azimuthDeg);
  return out.setFromSphericalCoords(1, phi, theta);
}

/** Mood palette → gradient triple. Dome moods ship their own; the addon mood
 *  (sunset) derives: fog colour = horizon haze, hemi sky darkened = zenith,
 *  hemi ground = ground bounce. */
function gradientColors(moodId: MoodId): { zenith: THREE.Color; horizon: THREE.Color; ground: THREE.Color } {
  const mood = MOODS[moodId];
  const d = mood.dome;
  return {
    zenith: new THREE.Color(d ? d.zenith : mood.hemi.sky).multiplyScalar(d ? 1 : 0.55),
    horizon: new THREE.Color(d ? d.horizon : mood.fog.color),
    ground: new THREE.Color(d ? d.ground : mood.hemi.ground),
  };
}

function bake(renderer: THREE.WebGLRenderer, moodId: MoodId): CacheEntry {
  const mood = MOODS[moodId];
  const grad = gradientColors(moodId);
  const scene = new THREE.Scene();

  // Gradient dome (same curve as sky.ts's night dome, minus stars/aurora).
  const gradGeo = new THREE.SphereGeometry(50, 32, 16);
  const gradMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uZenith: { value: grad.zenith },
      uHorizon: { value: grad.horizon },
      uGround: { value: grad.ground },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uZenith;
      uniform vec3 uHorizon;
      uniform vec3 uGround;
      varying vec3 vDir;
      void main() {
        vec3 dir = normalize(vDir);
        float t = dir.y;
        vec3 color = mix(uHorizon, uZenith, pow(smoothstep(0.0, 1.0, t), 0.55));
        color = mix(color, uGround, 1.0 - smoothstep(-0.12, 0.0, t));
        gl_FragColor = vec4(color, 1.0); // linear HDR; PMREM target skips tonemapping
      }
    `,
  });
  scene.add(new THREE.Mesh(gradGeo, gradMat));

  // Sun/moon glow spot at the mood's key-light direction: a bright HDR core
  // plus a soft additive halo. Feeds clearcoat glints and wet-road streaks.
  const dir = sunDirection(mood.sun.elevationDeg, mood.sun.azimuthDeg, new THREE.Vector3());
  const glow = new THREE.Color(mood.sun.color).multiplyScalar(1.2 + mood.sun.intensity);
  const coreGeo = new THREE.SphereGeometry(4.5, 12, 8);
  const coreMat = new THREE.MeshBasicMaterial({ color: glow });
  const core = new THREE.Mesh(coreGeo, coreMat);
  core.position.copy(dir).multiplyScalar(42);
  scene.add(core);
  const haloGeo = new THREE.SphereGeometry(9, 12, 8);
  const haloMat = new THREE.MeshBasicMaterial({
    color: glow.clone().multiplyScalar(0.35),
    transparent: true, opacity: 0.5,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const halo = new THREE.Mesh(haloGeo, haloMat);
  halo.position.copy(dir).multiplyScalar(40);
  scene.add(halo);

  const rt = generatorFor(renderer).fromScene(scene, 0, 0.1, 200, { size: PMREM_SIZE });

  // The bake scene was throwaway — free its GPU-side resources now.
  gradGeo.dispose(); gradMat.dispose();
  coreGeo.dispose(); coreMat.dispose();
  haloGeo.dispose(); haloMat.dispose();
  return { rt, refs: 0 };
}

function makeLease(moodId: MoodId, entry: CacheEntry): CarEnvironment {
  entry.refs += 1;
  return {
    texture: entry.rt.texture,
    dispose: () => {
      entry.refs -= 1;
      if (entry.refs <= 0 && cache.get(moodId) === entry) {
        cache.delete(moodId);
        entry.rt.dispose();
      }
    },
  };
}

/** Bake (cached per moodId) and hand out a ref-counted lease. */
export function makeEnvironment(renderer: THREE.WebGLRenderer, moodId: MoodId): CarEnvironment {
  let entry = cache.get(moodId);
  if (!entry) {
    entry = bake(renderer, moodId);
    cache.set(moodId, entry);
  }
  return makeLease(moodId, entry);
}

/**
 * Bind the mood env to the scene: scene.environment = baked texture (every
 * MeshStandard/Physical material picks it up — cheap IBL, no per-material
 * envMap needed). Returns the texture for optional per-material assignment.
 * The previous scene lease is released automatically on re-apply.
 */
export function applyEnvironment(scene: THREE.Scene, renderer: THREE.WebGLRenderer, moodId: MoodId): THREE.Texture {
  // Same mood already bound: reuse the lease (no re-bake, no dispose churn).
  if (sceneLease && sceneLeaseMood === moodId) {
    scene.environment = sceneLease.texture;
    return sceneLease.texture;
  }
  if (sceneLease) {
    sceneLease.dispose();
    sceneLease = null;
  }
  const env = makeEnvironment(renderer, moodId);
  sceneLease = env;
  sceneLeaseMood = moodId;
  scene.environment = env.texture;
  return env.texture;
}

/** Full teardown (mode exit / renderer context loss): drops every lease. */
export function disposeAllCarEnvironments(): void {
  if (sceneLease) {
    sceneLease.dispose();
    sceneLease = null;
    sceneLeaseMood = null;
  }
  for (const entry of cache.values()) {
    entry.refs = 0;
    entry.rt.dispose();
  }
  cache.clear();
}
