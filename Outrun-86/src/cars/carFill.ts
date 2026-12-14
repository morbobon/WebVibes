// carFill.ts — mood-linked night response for car paint.
//
// Operator crop 2026-12-14 (night city, v2): "the colors look washed out at
// night time like you just turned up for ambient - not good". The first
// readability attempt was a flat body-tinted EMISSIVE fill; flat emissive
// adds no shading and desaturates the livery, so it is gone for good. The
// night response now rides the two levers that keep the paint read:
//   • the load-time albedo floor (heroModel.ts / glbCars.ts, lum ≥ 0.06),
//   • a mood-scaled envMapIntensity bump on registered paint (this module):
//     the night IBL bake is dark, so the bump adds a cool SHADED sheen on
//     the body — directional, hue-preserving — without flooding the frame
//     with ambient light.
// Registration rules: metallic paint + accent trim only — metalness ≥ 0.3,
// opaque, no authored emissive (lamps keep their own look). Tires
// (metalness 0) and glass (transparent) never register.
//
// Zero per-frame cost: applyCarNightResponse runs on mood change only; the
// registry is a Set of shared template materials (a handful of entries).

import type * as THREE from 'three';

const registry = new Set<THREE.MeshStandardMaterial>();

/** Live reflection map (reflectionProbe.ts PMREM output), shared by every
 * registered car material — set once at boot, swapped on each probe sweep. */
let envTex: THREE.Texture | null = null;

/** Bind (or clear) the car reflection map on the whole registry. */
export function setCarReflectionMap(tex: THREE.Texture | null): void {
  envTex = tex;
  for (const m of registry) {
    m.envMap = tex;
    m.needsUpdate = true;
  }
}

/** Register a car material for the night response (idempotent; load-time only). */
export function registerCarPaint(m: THREE.MeshStandardMaterial): void {
  if (!m || !m.isMeshStandardMaterial) return;
  if ((m.metalness ?? 0) < 0.3) return;          // tires, matte trim
  if (m.transparent) return;                      // glass
  if (m.emissive) {
    const e = m.emissive;
    const lum = 0.2126 * e.r + 0.7152 * e.g + 0.0722 * e.b;
    if (lum > 0.02 && (m.emissiveIntensity ?? 0) > 0.01) return; // authored lamp
  }
  if (m.userData.carBaseEnv === undefined) {
    m.userData.carBaseEnv = m.envMapIntensity ?? 1;
  }
  if (envTex) {
    m.envMap = envTex;
    m.needsUpdate = true;
  }
  registry.add(m);
}

/**
 * Mood-scaled env response. dark01: 0 = day moods (base env untouched),
 * 1 = night (env ×1.5), twilight in between. Called from main.ts applyMood;
 * never per frame.
 */
export function applyCarNightResponse(dark01: number): void {
  for (const m of registry) {
    const base = (m.userData.carBaseEnv as number) ?? 1;
    m.envMapIntensity = base * (1 + 0.5 * dark01);
  }
}

/** Registry size — dev/test hook (evidence the response covers cars). */
export function carFillCount(): number {
  return registry.size;
}