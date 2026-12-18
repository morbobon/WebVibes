// carFill.ts — mood-linked night response + S26d reflection variants for
// car paint.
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
// S26d (operator: "Add reflections to cars - a few different variants to
// chose from"): the HOW is a selectable variant —
//   matte  — no IBL response at all. The envMap STAYS assigned and the
//            intensity goes to 0: three r187 OVERRIDES envMapIntensity with
//            scene.environmentIntensity whenever the material's envMap is
//            null (WebGLRenderer setProgram), so null-map + 0 would silently
//            keep the mood bake. A non-null map makes intensity 0 honest.
//   sky    — envMap null → the mood IBL bake (scene.environment), the
//            pre-probe look.
//   live   — the reflection probe's PMREM map (the 2026-12-14 default).
//   mirror — live + the ×2.2 chrome pop.
//
// Zero per-frame cost: applyCarNightResponse runs on mood change only; the
// registry is a Set of shared template materials (a handful of entries).

import type * as THREE from 'three';

/** S26d: the selectable reflection variants (pause-menu REFLECTIONS row). */
export type CarReflectionVariant = 'matte' | 'sky' | 'live' | 'mirror';

/** The mirror variant's intensity multiplier over live. */
const MIRROR_MULT = 2.2;

const registry = new Set<THREE.MeshStandardMaterial>();

/** Live reflection map (reflectionProbe.ts PMREM output), shared by every
 *  registered car material — set once at boot, swapped on each probe sweep. */
let envTex: THREE.Texture | null = null;

/** Current variant (module state — late registrations read it at mount). */
let variant: CarReflectionVariant = 'live';

/** Last dark01 pushed through applyCarNightResponse (0 day … 1 night). */
let dark01 = 0;

/** Recompute ONE material's env answer from the variant + mood state. */
function applyOne(m: THREE.MeshStandardMaterial): void {
  const base = (m.userData.carBaseEnv as number) ?? 1;
  if (variant === 'matte') {
    m.envMapIntensity = 0; // map stays assigned — see the matte note above
    return;
  }
  const want = variant === 'sky' ? null : envTex;
  if ((m.envMap ?? null) !== want) {
    m.envMap = want;
    m.needsUpdate = true; // USE_ENVMAP define flips — program refresh
  }
  m.envMapIntensity = base * (1 + 0.5 * dark01) * (variant === 'mirror' ? MIRROR_MULT : 1);
}

/** Bind (or clear) the car reflection map on the whole registry. The
 *  unconditional needsUpdate rides the pre-S26d pattern: each sweep swaps in
 *  a NEW PMREM texture object and disposes the old one — the program refresh
 *  guarantees the uniform rebinds to the live object (a stale reference
 *  would sample a disposed GL texture). */
export function setCarReflectionMap(tex: THREE.Texture | null): void {
  envTex = tex;
  for (const m of registry) {
    m.needsUpdate = true;
    applyOne(m);
  }
}

/** S26d: swap the variant and re-answer the whole registry. Idempotent. */
export function setCarReflectionVariant(v: CarReflectionVariant): void {
  if (variant === v) return;
  variant = v;
  for (const m of registry) applyOne(m);
}

/** S26d: the active variant (test/dev readback). */
export function getCarReflectionVariant(): CarReflectionVariant {
  return variant;
}

/** S26d: does the active variant sample the probe? matte/sky never do — the
 *  caller gates ReflectionProbe.update so the 6-render sweep + PMREM is not
 *  spent on a map nothing reads. */
export function probeWanted(): boolean {
  return variant === 'live' || variant === 'mirror';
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
  registry.add(m);
  applyOne(m); // the variant + map answer rides at mount time
}

/**
 * Mood-scaled env response. dark01: 0 = day moods (base env untouched),
 * 1 = night (env ×1.5), twilight in between. Called from main.ts applyMood;
 * never per frame.
 */
export function applyCarNightResponse(d01: number): void {
  dark01 = d01;
  for (const m of registry) applyOne(m);
}

/** Registry size — dev/test hook (evidence the response covers cars). */
export function carFillCount(): number {
  return registry.size;
}

/** S26d: live registry stats — the test surface for the variant legs. */
export function carFillStats(): {
  variant: CarReflectionVariant; total: number; withMap: number;
  zero: number; avgIntensity: number;
} {
  let withMap = 0; let zero = 0; let sum = 0;
  for (const m of registry) {
    if (m.envMap) withMap++;
    if (m.envMapIntensity < 1e-3) zero++;
    sum += m.envMapIntensity;
  }
  return {
    variant, total: registry.size, withMap, zero,
    avgIntensity: registry.size ? sum / registry.size : 0,
  };
}