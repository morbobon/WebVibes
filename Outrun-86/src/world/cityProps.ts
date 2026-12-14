import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { TrackDef } from './trackDef';
import type { TrackSpine } from './track';
import { heightAt, slopeAt, mulberry32 } from './terrain';
import { getContactGeometry, makeContactMaterial, makePoolMaterial } from './lightPool';
import { weatherSurface } from './props';
import {
  makeWindowGridTexture, makeFacadePanelTexture, hslToRgbBytes,
} from '../render/textures';
import type { FacadePanelSpec } from '../render/textures';

// Night-city roadside dressing for the "City Lights" track (TDD §4.2):
// skyscrapers with emissive window grids, street lamps along both road edges,
// and neon signs facing the road. Parallels props.ts: seeded mulberry32 per
// chunk, scatter in (along, lateral) spline space, rejection sampling outside
// the road corridor, module-level shared geometries/materials flagged
// userData.shared so chunk teardown never disposes them.
//
// CITY REALISM PASS (operator: "10× more buildings" + "improve quality and
// realism of the 3d models" + "better textures"):
//  • DENSITY: 16 → 160 lots per chunk, all InstancedMesh. Lot rejection keeps
//    the corridor clear (footprint-diagonal rule), honours the props.ts slope
//    cap (0.42) and spaces neighbours so a dense block never melts into one
//    solid mass.
//
// PHASE 20 CITY BATCH (operator: "trees and buildings are way too similar…
// they don't look real. Look up fotos and use as a target." BEFORE evidence:
// evidence/phase20/before/city.jpeg — every tower a near-black box with the
// same punched-window grid; the only variation was height). Photo targets
// measured on Wikimedia Commons reference photos:
//  • Manhattan skyline 2026 — façade albedo spread ACROSS neighbours (tan/
//    beige stone, blue-green glass, dark bronze, cream concrete, brick red),
//    rooflines differ (spire, tapered crown, stepped setbacks, flat+parapet),
//    window grids differ per building (pier spacing, ribbon vs punched).
//  • 40 Wall Street — stone vertical piers, detailed crown/spire, punched
//    windows with spandrel bands; façade mid-tone RGB ≈ (125,138,146) =
//    low-sat grey stone under sky light (≈ HSL 201°, sat 8%, light 53%).
//  • Willemstad Handelskade — ADJACENT saturated hues + varied rooflines +
//    street-level signage/awning bands. Lesson: hue/sat spread between
//    neighbours and street-level colour; applied RESTRAINED here (synthwave
//    outrun city — a minority of lots carry colour).
//  • Measured city façade bucket (sky-contaminated, used as sky-vs-building
//    contrast sanity): HSL ≈ 203–214°, sat 9–18%, light 53–56%; lit windows
//    HSL ≈ 46–59°, sat 16–29%, light 79–87% (warm-white).
//
//  • FAÇADE ALBEDO FAMILIES: five photo-derived palettes (stone/tan, grey
//    concrete, blue-green glass, brick, cream) assigned per lot by height
//    band + seeded hash — the albedo spread the BEFORE shot lacked. Night
//    mood still reads: the moods darken albedo THROUGH LIGHTING, the canvases
//    bake mid-tone albedo, never black.
//  • WINDOW GRID VARIANCE PER FAMILY: punched / ribbon / mullion styles, bay
//    spacing 2.4–4.6 m nominal (per-family cells 3.0–3.4 m; lot footprint
//    jitter ±6% and depth wobble ±5% keep every face inside the band), window
//    aspect 0.79–1.23 (spec 0.55–1.4), per-family spandrel/pier banding,
//    per-family lit probability, lit colour-temp spread warm 30–45° vs cool-
//    white 50–62°.
//  • ROOFLINE VARIETY: crown classes per lot — spire/mast (40 Wall / One WTC
//    taper), stepped setback crowns (2–3 tiers), pyramidal/hip roofs on
//    low-rise, flat+parapet with a restrained emissive signage band on ~15%
//    of mid-rise (Willemstad lesson); water towers/antennas kept.
//  • STREET LEVEL: podium lots keep the storefront glow band (dark glass +
//    warm interior strip under the bloom cap) and ~20% of street-wall lots
//    get a restrained awning colour accent at sidewalk height.
//  • PER-INSTANCE DE-REPEAT: every window/panel tile maps a fixed metre
//    patch (patchW × patchH) and each instance carries an instanced UV
//    attribute (repeat + offset jitter) so window grids never phase-lock
//    across neighbours; ±4% lightness / ±6° hue tint jitter per lot on top.
//  • SIZE VARIANCE: 15–130 m bulk kept; rare landmark outliers 160–220 m
//    (≤3 per track, lateral-biased to the skyline, deterministic chunk set);
//    micro lots 8–14 m ≈10% of lots; footprint width ±15% on top of the lot
//    classes (depth follows width with a ±5% wobble so the metre-true window
//    grid keeps bay spacing on BOTH faces inside 2.4–4.6 m — independent
//    ±15% per axis would push narrow-face spacing to 1.6–6.6 m).
//  • BLOOM HOUSE RULE: threshold pinned at 1.0; white ≤ 0.85 / coloured
//    ≤ 1.1. Lit-window texels peak at sRGB L ≤ 0.88 with α ≤ 0.85 over
//    black; after sRGB→linear and emissiveIntensity 1.5 (the phase-19
//    re-clamp precedent) peak linear channel ≈ 0.88 warm / 0.79 cool — both
//    caps clear. Signage bands: warm 0xffb066 × 1.0 (peak 1.0 ≤ 1.1),
//    cool-white 0xdde8ff × 0.82 (peak 0.82 ≤ 0.85). Neon accent blades:
//    hue × 1.05 (peak 1.05 ≤ 1.1) on ≤2% of lots. Storefront strip re-clamped
//    1.3 → 1.05 (peak 1.05 ≤ 1.1). Lamps (3) / wall neon (4) keep TDD §3.1
//    tuning — bloom is reserved for those.
//  • DRAWS: ≤23 instanced draws per chunk (was 17 max): 5 façade families +
//    trim + antenna + water tower + storefront + awnings + 2 signage + hip
//    roofs + accent blades + lamps(3) + contacts + wall neon(≤4) + streaks.

// ── façade albedo families (photo-derived, see header citations) ──────────────
interface FacadeFamily {
  label: string;
  /** Albedo base HSL (deg, 0..1, 0..1) — mid-tone, never baked black. */
  hsl: [number, number, number];
  rough: number;
  metal: number;
  spec: FacadePanelSpec;
}

// Lit colour-temperature spread: warm office light 30–45° vs cool-white
// 50–62° (measured lit-window bucket HSL 46–59°, sat 16–29%, light 79–87%).
const LIT_ALPHA: [number, number] = [0.30, 0.85]; // cap 0.85 = house rule

/** Families pair a lot-class-independent albedo HSL with its window/panel
 *  grid spec (the spec carries the same hsl so one canvas kit paints both). */
function makeFamily(
  label: string, hsl: [number, number, number], rough: number, metal: number,
  grid: Omit<FacadePanelSpec, 'hsl'>,
): FacadeFamily {
  return { label, hsl, rough, metal, spec: { ...grid, hsl } };
}

const FAMILIES: FacadeFamily[] = [
  // (a) stone/tan — Manhattan tan-beige stone + 40 Wall Street pier rhythm.
  makeFamily('stone', [36, 0.20, 0.51], 0.92, 0, {
    cols: 4, rows: 4, patchW: 12.8, patchH: 14.0, winW: 2.0, winH: 2.4, pierM: 0.5,
    style: 'punched', litP: 0.34, warmP: 0.62,
    warmHue: [30, 45], warmSat: [0.50, 0.72], warmLight: [0.60, 0.75],
    coolHue: [50, 62], coolSat: [0.06, 0.20], coolLight: [0.75, 0.88],
    alpha: LIT_ALPHA, spandrel: 0.85, pier: 0.9, slabLine: 0.80,
    grain: 0.30, streaks: 26, seed: 4242,
  }),
  // (b) grey concrete — 40 Wall Street mid-tone grey stone (125,138,146).
  makeFamily('concrete', [205, 0.09, 0.55], 0.90, 0, {
    cols: 4, rows: 4, patchW: 12.0, patchH: 12.8, winW: 2.7, winH: 2.2, pierM: 0.15,
    style: 'ribbon', litP: 0.26, warmP: 0.50,
    warmHue: [30, 45], warmSat: [0.50, 0.72], warmLight: [0.60, 0.75],
    coolHue: [50, 62], coolSat: [0.06, 0.20], coolLight: [0.75, 0.88],
    alpha: LIT_ALPHA, spandrel: 0.50, pier: 0.35, slabLine: 0.70,
    grain: 0.34, streaks: 22, seed: 5353,
  }),
  // (c) blue-green glass curtain — Manhattan glass towers; favors tall lots.
  makeFamily('glass', [196, 0.20, 0.50], 0.38, 0.45, {
    cols: 6, rows: 6, patchW: 18.0, patchH: 19.2, winW: 2.8, winH: 3.0, pierM: 0.1,
    style: 'mullion', litP: 0.40, warmP: 0.45,
    warmHue: [30, 45], warmSat: [0.50, 0.72], warmLight: [0.60, 0.75],
    coolHue: [50, 62], coolSat: [0.06, 0.20], coolLight: [0.75, 0.88],
    alpha: LIT_ALPHA, spandrel: 0.25, pier: 0.25, slabLine: 0.50,
    grain: 0.18, streaks: 12, seed: 6464,
  }),
  // (d) brick — favors mid/low rise; restrained saturation (outrun city).
  makeFamily('brick', [14, 0.36, 0.40], 0.94, 0, {
    cols: 4, rows: 4, patchW: 12.0, patchH: 12.8, winW: 1.9, winH: 2.4, pierM: 0.45,
    style: 'punched', litP: 0.30, warmP: 0.66,
    warmHue: [30, 45], warmSat: [0.50, 0.72], warmLight: [0.60, 0.75],
    coolHue: [50, 62], coolSat: [0.06, 0.20], coolLight: [0.75, 0.88],
    alpha: LIT_ALPHA, spandrel: 0.70, pier: 0.70, slabLine: 0.75,
    grain: 0.38, streaks: 26, seed: 7575,
  }),
  // (e) cream/white — favors low/mid rise; cream concrete.
  makeFamily('cream', [44, 0.13, 0.66], 0.88, 0, {
    cols: 5, rows: 4, patchW: 17.0, patchH: 12.8, winW: 2.2, winH: 2.6, pierM: 0.5,
    style: 'punched', litP: 0.28, warmP: 0.58,
    warmHue: [30, 45], warmSat: [0.50, 0.72], warmLight: [0.60, 0.75],
    coolHue: [50, 62], coolSat: [0.06, 0.20], coolLight: [0.75, 0.88],
    alpha: LIT_ALPHA, spandrel: 0.60, pier: 0.60, slabLine: 0.65,
    grain: 0.26, streaks: 20, seed: 8686,
  }),
];

// Family weights per height band [stone, concrete, glass, brick, cream] —
// glass favors tall lots, brick/cream favor mid/low, stone rides mid.
function familyWeights(h: number): [number, number, number, number, number] {
  if (h < 20) return [0.22, 0.10, 0.00, 0.34, 0.34];
  if (h < 40) return [0.24, 0.14, 0.06, 0.30, 0.26];
  if (h < 85) return [0.24, 0.22, 0.14, 0.22, 0.18];
  if (h < 140) return [0.18, 0.24, 0.36, 0.10, 0.12];
  return [0.16, 0.26, 0.48, 0.00, 0.10]; // landmark outliers
}
function pickFamily(h: number, r: number): number {
  const w = familyWeights(h);
  let acc = 0;
  for (let i = 0; i < 5; i++) { acc += w[i]; if (r < acc) return i; }
  return 4;
}

// Crown classes: flat+parapet / stepped setbacks / spire+mast / hip roof.
const CROWN_FLAT = 0, CROWN_STEPPED = 1, CROWN_SPIRE = 2, CROWN_HIP = 3;
function pickCrown(h: number, r: number): number {
  if (h < 26) return r < 0.5 ? CROWN_HIP : CROWN_FLAT;
  if (h < 85) return r < 0.42 ? CROWN_FLAT : r < 0.80 ? CROWN_STEPPED : CROWN_SPIRE;
  return r < 0.45 ? CROWN_STEPPED : CROWN_SPIRE;
}

// ── shared façade materials (one per family: albedo panel + window grid) ─────
let facadeMats: THREE.MeshStandardMaterial[] | null = null;

/** Per-instance UV jitter shader patch: aUvJit = (repeatX, repeatY, offX,
 *  offY) instanced attribute applied to the diffuse AND emissive UVs so the
 *  metre-true window tile de-phases per lot. Wraps whatever onBeforeCompile
 *  is already on the material (weatherSurface's grime patch) and pins a
 *  customProgramCacheKey so the patched program never collides with an
 *  unpatched material of the same define set. */
function patchFacadeUvJitter(mat: THREE.MeshStandardMaterial): void {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev?.(shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aUvJit;')
      .replace('#include <uv_vertex>', `#include <uv_vertex>
#ifdef USE_MAP
	vMapUv = vMapUv * aUvJit.xy + aUvJit.zw;
#endif
#ifdef USE_EMISSIVEMAP
	vEmissiveMapUv = vEmissiveMapUv * aUvJit.xy + aUvJit.zw;
#endif`);
  };
  mat.customProgramCacheKey = () => 'city-facade-uvjitter';
}

function getFacadeMaterials(): THREE.MeshStandardMaterial[] {
  if (facadeMats) return facadeMats;
  // created lazily: the canvases need a DOM (browser only)
  facadeMats = FAMILIES.map((f) => makeFacadeMaterial(f));
  // GREEN & GROUND: weathering pass — crevice roughness break-up + dirt grime
  // on the lower ~60% of each slab (splash/streak read). The grime mix touches
  // diffuse only: the emissive window grid keeps its bloom punch untouched.
  for (const m of facadeMats) {
    weatherSurface(m, { repeat: [2, 3], strength: 0.5, tint: 0x5a5348, dirtBand: [0.30, 0.58] });
  }
  for (const m of facadeMats) patchFacadeUvJitter(m);
  return facadeMats;
}

function makeFacadeMaterial(f: FacadeFamily): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,               // albedo lives in the panel map (per family)
    roughness: f.rough,
    metalness: f.metal,
    map: makeFacadePanelTexture(f.spec),
    emissiveMap: makeWindowGridTexture(f.spec),
    emissive: 0xffffff,
    emissiveIntensity: 1.5,        // house-rule cap: see header bloom math
    vertexColors: true,            // base AO gradient (diffuse only) + lot tint
  });
  mat.userData.shared = true;
  return mat;
}

// ── phase 10 facade detail materials (trim / storefront) ────────────────────
const trimMat = new THREE.MeshStandardMaterial({ color: 0x0a0c10, roughness: 0.9 });
// Storefront glow band: warm interior strip under the bloom cap (peak channel
// 1.05 ≤ 1.1 coloured cap; re-clamped from 1.3 in the phase 20 batch).
const storeMat = new THREE.MeshStandardMaterial({
  color: 0x241505,
  emissive: 0xffc46b,
  emissiveIntensity: 1.05,
});
// Parapet signage bands (Willemstad lesson, restrained): warm amber and cool
// white variants — two instanced draws. Peaks: 0xffb066 × 1.0 → 1.0 ≤ 1.1;
// 0xdde8ff × 0.82 → 0.82 ≤ 0.85 white cap.
const signWarmMat = new THREE.MeshStandardMaterial({
  color: 0x140d06, emissive: 0xffb066, emissiveIntensity: 1.0,
});
const signCoolMat = new THREE.MeshStandardMaterial({
  color: 0x0a0d12, emissive: 0xdde8ff, emissiveIntensity: 0.82,
});
// Rare neon accent blades (≤2% of lots): single synthwave hue, peak 1.05.
const accentMat = new THREE.MeshStandardMaterial({
  color: 0x0a0a0a, emissive: 0xff2d95, emissiveIntensity: 1.05,
});
// Awnings: diffuse-only colour accents (no emissive — no bloom risk).
const awningMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8 });
trimMat.userData.shared = true;
storeMat.userData.shared = true;
signWarmMat.userData.shared = true;
signCoolMat.userData.shared = true;
accentMat.userData.shared = true;
awningMat.userData.shared = true;
// GREEN & GROUND: parapets/roof clutter share the building weathering kit
// (storefront glow band intentionally stays clean — it is a lit sign, not wall).
weatherSurface(trimMat, { repeat: [2, 2], strength: 0.45, tint: 0x4a463e, dirtBand: [0.30, 0.60] });

// Restrained awning palette (Willemstad hue spread, dialled down for outrun).
const AWNING_COLORS = [0x8f3b2c, 0x2e6f6a, 0xb98a2e, 0x31506e, 0x40693c];

let antennaGeo: THREE.BufferGeometry | null = null;
function getAntennaGeometry(): THREE.BufferGeometry {
  if (!antennaGeo) {
    antennaGeo = new THREE.CylinderGeometry(0.05, 0.09, 1, 5);
    antennaGeo.translate(0, 0.5, 0); // base at y = 0, scale = height
    antennaGeo.userData.shared = true;
  }
  return antennaGeo;
}

// CITY REALISM PASS: rooftop water towers (legs + tank + conical roof merged
// into ONE geometry → one instanced draw for every tower on the chunk).
let waterTowerGeo: THREE.BufferGeometry | null = null;
function getWaterTowerGeometry(): THREE.BufferGeometry {
  if (waterTowerGeo) return waterTowerGeo;
  const parts: THREE.BufferGeometry[] = [];
  const leg = new THREE.BoxGeometry(0.14, 0.55, 0.14);
  const LEG_OFFSETS: [number, number][] = [[-0.62, -0.62], [0.62, -0.62], [-0.62, 0.62], [0.62, 0.62]];
  for (const [lx, lz] of LEG_OFFSETS) {
    const g = leg.clone();
    g.translate(lx, 0.275, lz);
    parts.push(g);
  }
  leg.dispose();
  const body = new THREE.CylinderGeometry(0.95, 0.95, 1.25, 8);
  body.translate(0, 0.55 + 0.625, 0);
  const roof = new THREE.ConeGeometry(1.05, 0.5, 8);
  roof.translate(0, 0.55 + 1.25 + 0.25, 0);
  parts.push(body, roof);
  waterTowerGeo = mergeGeometries(parts)!;
  waterTowerGeo.userData.shared = true;
  return waterTowerGeo;
}
const towerMat = new THREE.MeshStandardMaterial({ color: 0x28211a, roughness: 0.95 });
towerMat.userData.shared = true;

let buildingGeo: THREE.BufferGeometry | null = null;
function getBuildingGeometry(): THREE.BufferGeometry {
  if (buildingGeo) return buildingGeo;
  // Phase 13: height segments so the base-AO gradient below has rows to
  // interpolate across (a plain box only has verts at y = 0 and y = 1).
  buildingGeo = new THREE.BoxGeometry(1, 1, 1, 1, 4, 1);
  buildingGeo.translate(0, 0.5, 0); // base at y = 0, scale = (w, h, d)
  // Base AO: vertex-colour gradient darkening the bottom ~18 % of the slab.
  // The ±26 m sun frustum can't shade distant towers, so without this their
  // feet read as floating cutouts at distance (screenshot review).
  const pa = buildingGeo.getAttribute('position') as THREE.BufferAttribute;
  const ao = new Float32Array(pa.count * 3);
  for (let i = 0; i < pa.count; i++) {
    const v = 0.55 + 0.45 * THREE.MathUtils.smoothstep(pa.getY(i), 0, 0.18);
    ao[i * 3] = v; ao[i * 3 + 1] = v; ao[i * 3 + 2] = v;
  }
  buildingGeo.setAttribute('color', new THREE.BufferAttribute(ao, 3));
  buildingGeo.userData.shared = true;
  return buildingGeo;
}

// Phase 20: low-rise pyramidal/hip roof (4-gon cone, edges aligned to the
// slab corners). ONE merged draw for every hip roof on the chunk.
let hipRoofGeo: THREE.BufferGeometry | null = null;
function getHipRoofGeometry(): THREE.BufferGeometry {
  if (!hipRoofGeo) {
    hipRoofGeo = new THREE.ConeGeometry(0.72, 1, 4);
    hipRoofGeo.rotateY(Math.PI / 4); // pyramid edges onto the footprint corners
    hipRoofGeo.translate(0, 0.5, 0); // base at y = 0, scale = height
    hipRoofGeo.userData.shared = true;
  }
  return hipRoofGeo;
}

// ── shared street-lamp assets ────────────────────────────────────────────────
let poleGeo: THREE.BufferGeometry | null = null;
function getPoleGeometry(): THREE.BufferGeometry {
  if (!poleGeo) {
    poleGeo = new THREE.CylinderGeometry(0.12, 0.15, 7, 6);
    poleGeo.translate(0, 3.5, 0); // base at y = 0
    poleGeo.userData.shared = true;
  }
  return poleGeo;
}

let headGeo: THREE.BufferGeometry | null = null;
function getHeadGeometry(): THREE.BufferGeometry {
  if (!headGeo) {
    headGeo = new THREE.BoxGeometry(0.7, 0.25, 0.25); // centred; instanced at pole top
    headGeo.userData.shared = true;
  }
  return headGeo;
}

const poleMat = new THREE.MeshStandardMaterial({ color: 0x1a1d22, roughness: 0.8 });
const lampMat = new THREE.MeshStandardMaterial({
  color: 0x222222,
  emissive: 0xffd9a0,
  emissiveIntensity: 3, // warm lamp heads bloom (TDD §3.1)
});
poleMat.userData.shared = true;
lampMat.userData.shared = true;

// ── phase 11 realism: street-lamp light pools + wet-road streaks ─────────────
// An emissive head with nothing under it reads as a stuck-on sticker; a real
// lamp spills a warm pool onto the shoulder. First attempt (opaque emissive
// disc) read as a flat paper cutout, so the pool is a radial-alpha additive
// quad: light falls off toward the rim and accumulates on the dark ground
// instead of painting over it. A second instanced quad — the same radial
// texture stretched along the track — lies on the slick asphalt: with the
// chase camera always behind, an elongated additive streak reads as the
// window/lamp reflection a wet road would carry. Additive + depthWrite off:
// no z-fight with the heightfield, no sort artefacts, peak radiance stays
// under the pinned bloom threshold (the heads bloom, the pools do not).
let streetPoolGeo: THREE.BufferGeometry | null = null;
function getStreetPoolGeometry(): THREE.BufferGeometry {
  if (!streetPoolGeo) {
    streetPoolGeo = new THREE.CircleGeometry(3.2, 22);
    streetPoolGeo.rotateX(-Math.PI / 2); // lie flat, normal up
    streetPoolGeo.userData.shared = true;
  }
  return streetPoolGeo;
}
let streakGeo: THREE.BufferGeometry | null = null;
function getStreakGeometry(): THREE.BufferGeometry {
  if (!streakGeo) {
    // 1.8 m wide, 10 m along the track: the wet-asphalt reflection streak.
    streakGeo = new THREE.PlaneGeometry(1.8, 10);
    streakGeo.rotateX(-Math.PI / 2);
    streakGeo.userData.shared = true;
  }
  return streakGeo;
}
const streetPoolMat = makePoolMaterial(0xffc078, 0.55);
// Phase 12: streaks carry per-instance colour (instanceColor) — lamp warm,
// neon hue, window dim — so ONE instanced draw covers every wet-road
// reflection source instead of one draw per source.
export const streetStreakMat = makePoolMaterial(0xffffff, 1);
const lampStreakCol = new THREE.Color(0xffb46b).multiplyScalar(0.3);
const windowStreakCol = new THREE.Color(0.32, 0.26, 0.17);

/** Operator 2026-12-14 ("fix the street light on the road", sunset crop):
 *  the wet-asphalt streaks were baked at full strength in every mood, so dry
 *  dusk put bright washes on the road edge line. Standing wet-road rule: the
 *  kit rides rain only — main.ts ramps this per frame from weather.rainLevel
 *  (already ramped); 0 = additive black = invisible, 1 = full tint. */
export function setStreetStreakRain(level: number): void {
  streetStreakMat.color.setScalar(THREE.MathUtils.clamp(level, 0, 1));
}
const contactMat = makeContactMaterial(0.55);
const facadeJitterCol = new THREE.Color(); // phase 13: reused for setColorAt jitter

// ── shared neon-sign assets ──────────────────────────────────────────────────
// Four neon colours, instanced per material (one InstancedMesh per material
// per chunk). The mid-range PC draw budget (TDD §3.9, ≤2,000 calls) makes the
// extra two colours free; the two-colour limit was a relic of the retired
// ≤90 cap.
const NEON_COLORS = [0xff2d95, 0x00e5ff, 0xff6b00, 0x39ff14];
let neonMats: THREE.MeshStandardMaterial[] | null = null;
function getNeonMaterials(): THREE.MeshStandardMaterial[] {
  if (neonMats) return neonMats;
  neonMats = NEON_COLORS.map((c) => {
    const mat = new THREE.MeshStandardMaterial({
      color: 0x0a0a0a,
      emissive: c,
      emissiveIntensity: 4, // neon blooms hard (TDD §3.1)
    });
    mat.userData.shared = true;
    return mat;
  });
  return neonMats;
}

let signGeo: THREE.BufferGeometry | null = null;
function getSignGeometry(): THREE.BufferGeometry {
  if (!signGeo) {
    signGeo = new THREE.BoxGeometry(1, 1, 1); // scaled per use
    signGeo.userData.shared = true;
  }
  return signGeo;
}

// ── phase 20 audit stats (build-time only; zero per-frame cost) ───────────────
export interface CityBuildStats {
  families: [number, number, number, number, number];
  crowns: [number, number, number, number];
  lots: number;
  micro: number;
  landmarks: number;
  podiums: number;
  storeBands: number;
  awnings: number;
  signBands: number;
  accents: number;
}
const cityStats: CityBuildStats = {
  families: [0, 0, 0, 0, 0], crowns: [0, 0, 0, 0],
  lots: 0, micro: 0, landmarks: 0, podiums: 0,
  storeBands: 0, awnings: 0, signBands: 0, accents: 0,
};
/** Cumulative stats since module load (audit harness reads per build pass). */
export function getCityBuildStats(): CityBuildStats {
  return {
    families: [...cityStats.families] as CityBuildStats['families'],
    crowns: [...cityStats.crowns] as CityBuildStats['crowns'],
    lots: cityStats.lots, micro: cityStats.micro, landmarks: cityStats.landmarks,
    podiums: cityStats.podiums, storeBands: cityStats.storeBands,
    awnings: cityStats.awnings, signBands: cityStats.signBands,
    accents: cityStats.accents,
  };
}

// Landmark outliers: ≤3 per track, deterministic regardless of chunk build
// order (the chunk ring rebuilds out of order): seeded pick over the track's
// chunk indices, cached per track id.
const landmarkCache = new Map<string, Set<number>>();
function getLandmarkChunks(def: TrackDef, spine: TrackSpine): Set<number> {
  const hit = landmarkCache.get(def.id);
  if (hit) return hit;
  const n = Math.max(1, spine.chunkCount);
  const rnd = mulberry32(def.seed ^ 0x51ee7);
  const pool: number[] = [];
  for (let i = 0; i < n; i++) pool.push(i);
  const set = new Set<number>();
  for (let i = 0; i < 3 && pool.length > 0; i++) {
    const j = i + Math.floor(rnd() * (pool.length - i));
    const t = pool[i]; pool[i] = pool[j]; pool[j] = t;
    set.add(pool[i]);
  }
  landmarkCache.set(def.id, set);
  return set;
}

interface Building {
  x: number; z: number; y: number;   // world base position
  sx: number; sz: number;            // spline side vector at the building
  tx: number; tz: number;            // spline tangent (for streak yaw)
  lat: number; side: number;         // signed lateral + road side
  w: number; d: number; h: number;
  elev: number;                      // course elevation at the lot (m)
}

/**
 * One 256 m chunk of night-city roadside dressing in (along, lateral) spline
 * space: a dense skyline flanking the road (outside the corridor), street
 * lamps on both edges, neon signs on a subset of the street-wall buildings
 * (TDD §4.2). Build-time only; zero per-frame cost.
 */
export function buildCityPropsChunk(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
): { group: THREE.Group } {
  const group = new THREE.Group();
  const per = spine.samplesPerChunk();
  const i0 = chunkIndex * per;
  const i1 = Math.min(spine.samples.length - 1, i0 + per);
  if (i1 <= i0) return { group };

  const rnd = mulberry32(def.seed + chunkIndex * 7919);
  const facades = getFacadeMaterials();
  const neons = getNeonMaterials();
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();

  // ── skyline: 160 lots per chunk, instanced ────────────────────────────────
  const BUILDINGS = 160;
  const byMat: THREE.Matrix4[][] = facades.map(() => []);
  const byJit: number[][] = facades.map(() => []);   // [repX, repY, offX, offY] ×4 per lot
  const byTint: number[][] = facades.map(() => []);  // [r, g, b] linear multiplier ×3 per lot
  const buildings: Building[] = [];
  const placed: { x: number; z: number; r: number }[] = [];
  // Detail lists: roof trim (parapets + clutter share one material), antennas,
  // rooftop water towers, hip roofs, storefront bands, awnings, signage bands,
  // accent blades.
  const trim: THREE.Matrix4[] = [];
  const antennas: THREE.Matrix4[] = [];
  const towers: THREE.Matrix4[] = [];
  const hips: THREE.Matrix4[] = [];
  const stores: THREE.Matrix4[] = [];
  const awnings: THREE.Matrix4[] = [];
  const awningCols: THREE.Color[] = [];
  const signWarm: THREE.Matrix4[] = [];
  const signCool: THREE.Matrix4[] = [];
  const accents: THREE.Matrix4[] = [];
  // Phase 12 grounding + wet-road reflection: contact decals under footprints
  // + per-instance-coloured wet-road reflection streaks (one draw).
  const contacts: THREE.Matrix4[] = [];
  const streaks: { mm: THREE.Matrix4; col: THREE.Color }[] = [];
  const landmarkChunks = getLandmarkChunks(def, spine);
  let landmarkUsed = false;

  // Per-lot scratch: UV jitter + tint multiplier computed at placement.
  let jitRepX = 1, jitRepY = 1, jitOffX = 0, jitOffY = 0;
  const tint = new THREE.Color();

  for (let k = 0; k < BUILDINGS; k++) {
    let w = 10, d = 10, h = 30, lat = 0, side = 1;
    let sm = spine.samples[i0];
    let ok = false;
    // Size classes (phase 20): micro lots ≈10%, towers 10%, bulk the rest;
    // landmark outliers only on landmark chunks, lateral-biased to skyline.
    const micro = rnd() < 0.10;
    const isTower = !micro && rnd() < 0.10;
    const wantLandmark = !landmarkUsed && landmarkChunks.has(chunkIndex) && rnd() < 0.06;
    for (let attempt = 0; attempt < 8 && !ok; attempt++) {
      // Footprint class first — the corridor clearance below needs its
      // half-diagonal. Width jitters ±15% on top of the class; depth follows
      // width with a ±5% wobble (header: keeps bay spacing on both faces).
      if (micro) {
        w = THREE.MathUtils.lerp(6, 10, rnd());
      } else if (isTower) {
        w = THREE.MathUtils.lerp(11, 18, rnd());
      } else if (wantLandmark) {
        w = THREE.MathUtils.lerp(16, 22, rnd());
      } else {
        w = THREE.MathUtils.lerp(7, 15, rnd());
      }
      w *= 0.85 + rnd() * 0.30;
      d = w * (0.95 + rnd() * 0.10);
      // keep the rotated footprint clear of the drivable corridor
      const halfDiag = Math.hypot(w, d) / 2;
      const minLat = def.corridorHalf + 6 + halfDiag;
      const maxLat = Math.max(minLat + 1, def.terrainHalfWidth - 10);
      // Street-wall bias: blocks concentrate in the near half of the band,
      // the far half fills in (towers bias outward on top of that; landmarks
      // hug the far band = skyline).
      const u = rnd();
      let tBand: number;
      if (wantLandmark) tBand = 0.75 + u * 0.25;
      else if (isTower) tBand = 0.30 + u * 0.70;
      else tBand = u < 0.62 ? (u / 0.62) * 0.5 : 0.5 + ((u - 0.62) / 0.38) * 0.5;
      lat = THREE.MathUtils.lerp(minLat, maxLat, tBand);
      side = rnd() < 0.5 ? 1 : -1;
      sm = spine.samples[Math.floor(THREE.MathUtils.lerp(i0, i1, rnd()))];
      const tx2 = sm.x + sm.sx * side * lat;
      const tz2 = sm.z + sm.sz * side * lat;
      if (slopeAt(tx2, tz2, def, side * lat, sm.bank, sm.elev) > 0.42) continue; // props.ts cliff rule
      // Spacing rejection: neighbours may touch (attached-block read) but
      // never interpenetrate into a solid mass.
      let clash = false;
      for (const p of placed) {
        const minDist = 0.60 * (halfDiag + p.r);
        const ddx = tx2 - p.x, ddz = tz2 - p.z;
        if (ddx * ddx + ddz * ddz < minDist * minDist) { clash = true; break; }
      }
      if (clash) continue;
      // Height: skyline gradient — low street-wall blocks near the road,
      // taller mid-band, 80-130 m towers; micro 8-14 m; landmark 160-220 m.
      const tt = (lat - minLat) / Math.max(1, maxLat - minLat);
      if (wantLandmark) h = THREE.MathUtils.lerp(160, 220, rnd());
      else if (micro) h = THREE.MathUtils.lerp(8, 14, rnd());
      else h = isTower
        ? THREE.MathUtils.lerp(80, 130, rnd())
        : THREE.MathUtils.lerp(15, 42, rnd()) + tt * THREE.MathUtils.lerp(0, 30, rnd());
      ok = true;
    }
    if (!ok) continue; // rejection sampling exhausted — skip the lot

    const x = sm.x + sm.sx * side * lat;
    const z = sm.z + sm.sz * side * lat;
    const yaw = Math.atan2(sm.tx, sm.tz) + (rnd() - 0.5) * 0.3; // slight random yaw
    const y = heightAt(x, z, def, lat, sm.bank, sm.elev) - 0.3; // sink slightly into ground
    // Façade family by height band + seeded hash (photo-derived palettes).
    const fam = pickFamily(h, rnd());
    cityStats.families[fam]++;
    cityStats.lots++;
    if (micro) cityStats.micro++;
    if (wantLandmark) { cityStats.landmarks++; landmarkUsed = true; }

    // Per-instance de-repeat: metre-true repeat (face / tile patch) + ±6%/±4%
    // repeat jitter + random cell phase; tint = family albedo jittered ±6°
    // hue / ±4% lightness, expressed as a linear multiplier over the map.
    const spec = FAMILIES[fam].spec;
    jitRepX = (w / spec.patchW) * (0.94 + rnd() * 0.12);
    jitRepY = (h / spec.patchH) * (0.96 + rnd() * 0.08);
    jitOffX = rnd();
    jitOffY = rnd();
    const [fh, fs, fl] = FAMILIES[fam].hsl;
    const hj = fh + (rnd() - 0.5) * 12; // ±6° hue
    const lj = THREE.MathUtils.clamp(fl * (1 + (rnd() - 0.5) * 0.08), 0.05, 0.95); // ±4% light
    const [jr, jg, jb] = hslToRgbBytes(hj, fs, lj);
    const [ar, ag, ab] = hslToRgbBytes(fh, fs, fl);
    tint.setRGB(
      THREE.MathUtils.clamp(jr / Math.max(1, ar), 0.8, 1.2),
      THREE.MathUtils.clamp(jg / Math.max(1, ag), 0.8, 1.2),
      THREE.MathUtils.clamp(jb / Math.max(1, ab), 0.8, 1.2),
    );
    const pushLot = (ww: number, hh: number, px: number, py: number, pz: number,
      qy: number, sx: number, sz: number): void => {
      byMat[fam].push(m.clone().compose(pos.set(px, py, pz), q.setFromAxisAngle(up, qy), scl.set(sx, hh, sz)));
      byJit[fam].push(
        (ww / spec.patchW) * (0.94 + rnd() * 0.12),
        hh / spec.patchH * (0.96 + rnd() * 0.08),
        rnd(), rnd(),
      );
      byTint[fam].push(tint.r, tint.g, tint.b);
    };
    pos.set(x, y, z);
    q.setFromAxisAngle(up, yaw);
    scl.set(w, h, d);
    byMat[fam].push(m.clone().compose(pos, q, scl));
    byJit[fam].push(jitRepX, jitRepY, jitOffX, jitOffY);
    byTint[fam].push(tint.r, tint.g, tint.b);
    buildings.push({ x, z, y, sx: sm.sx, sz: sm.sz, tx: sm.tx, tz: sm.tz, lat, side, w, d, h, elev: sm.elev });
    placed.push({ x, z, r: Math.hypot(w, d) / 2 }); // feeds the next lot's spacing check

    // ── crown class (phase 20 roofline variety) ─────────────────────────────
    const crown = wantLandmark ? CROWN_SPIRE : pickCrown(h, rnd());
    cityStats.crowns[crown]++;
    pos.set(x, y + h, z);
    scl.set(w + 0.4, 0.9, d + 0.4);
    trim.push(m.clone().compose(pos, q, scl)); // parapet rim
    let topY = y + h;
    let topW = w;
    let topD = d;
    if (crown === CROWN_STEPPED) {
      const nTiers = h >= 85 ? (rnd() < 0.5 ? 3 : 2) : (rnd() < 0.4 ? 2 : 1);
      for (let ti = 0; ti < nTiers; ti++) {
        const tierH = h * THREE.MathUtils.lerp(ti === 0 ? 0.26 : 0.20, ti === 0 ? 0.42 : 0.32, rnd());
        const s = THREE.MathUtils.lerp(ti === 0 ? 0.60 : 0.58, ti === 0 ? 0.80 : 0.78, rnd());
        const tw = topW * s;
        const td = topD * s;
        pushLot(tw, tierH, x, topY, z, yaw, tw, td);
        pos.set(x, topY + tierH, z); // tier parapet
        scl.set(tw + 0.35, 0.8, td + 0.35);
        trim.push(m.clone().compose(pos, q, scl));
        topY += tierH;
        topW = tw;
        topD = td;
      }
    } else if (crown === CROWN_SPIRE) {
      // Tapered crown (40 Wall / One WTC): shrinking tiers then a mast.
      const nTiers = h >= 85 ? 2 : 1;
      for (let ti = 0; ti < nTiers; ti++) {
        const tierH = h * THREE.MathUtils.lerp(0.10, 0.18, rnd());
        const s = THREE.MathUtils.lerp(0.48, 0.68, rnd());
        const tw = topW * s;
        const td = topD * s;
        pushLot(tw, tierH, x, topY, z, yaw, tw, td);
        topY += tierH;
        topW = tw;
        topD = td;
      }
      const mastH = h >= 85 ? THREE.MathUtils.lerp(14, 30, rnd()) : THREE.MathUtils.lerp(6, 12, rnd());
      const mastS = THREE.MathUtils.lerp(5, 9, rnd());
      pos.set(x, topY, z);
      scl.set(mastS, mastH, mastS);
      antennas.push(m.clone().compose(pos, q, scl));
      pos.set(x, topY + mastH, z);
      scl.set(1.4, THREE.MathUtils.lerp(3, 7, rnd()), 1.4);
      antennas.push(m.clone().compose(pos, q, scl));
      topY += mastH;
    } else if (crown === CROWN_HIP) {
      const roofH = THREE.MathUtils.lerp(2.5, 5, rnd());
      pos.set(x, topY, z);
      scl.set(w / 1.44, roofH, d / 1.44); // cone base radius 0.72 → footprint
      hips.push(m.clone().compose(pos, q, scl));
      topY += roofH;
    }
    // Rooftop clutter on the top tier (kept from the density pass).
    const clutterN = 1 + Math.floor(rnd() * 2.5);
    for (let c = 0; c < clutterN; c++) {
      const cw2 = THREE.MathUtils.lerp(1.5, 3.5, rnd());
      const ch2 = THREE.MathUtils.lerp(1, 2.6, rnd());
      const cd2 = THREE.MathUtils.lerp(1.5, 3.5, rnd());
      pos.set(
        x + (rnd() - 0.5) * Math.max(0, topW - cw2 - 1),
        topY,
        z + (rnd() - 0.5) * Math.max(0, topD - cd2 - 1),
      );
      scl.set(cw2, ch2, cd2);
      trim.push(m.clone().compose(pos, q, scl));
    }
    const antP = h > 80 ? 0.65 : h > 40 ? 0.35 : 0.12;
    if (rnd() < antP && crown !== CROWN_SPIRE) {
      pos.set(x + (rnd() - 0.5) * topW * 0.5, topY, z + (rnd() - 0.5) * topD * 0.5);
      scl.set(1, h > 80 ? THREE.MathUtils.lerp(8, 16, rnd()) : THREE.MathUtils.lerp(4, 9, rnd()), 1);
      antennas.push(m.clone().compose(pos, q, scl));
    }
    if (h > 24 && rnd() < (h > 80 ? 0.08 : 0.25)) {
      const ts = THREE.MathUtils.lerp(2.2, 3.4, rnd());
      pos.set(
        x + (rnd() - 0.5) * Math.max(0, topW - ts - 1),
        topY,
        z + (rnd() - 0.5) * Math.max(0, topD - ts - 1),
      );
      scl.set(ts, ts, ts);
      towers.push(m.clone().compose(pos, q, scl));
    }
    // Parapet signage band (Willemstad lesson): restrained emissive strip on
    // ~15% of mid-rise flat-crown lots.
    if (crown === CROWN_FLAT && h >= 25 && h <= 85 && rnd() < 0.15) {
      pos.set(x, topY + 0.9, z);
      scl.set(w * 0.92, 0.9, d * 0.92);
      if (rnd() < 0.6) signWarm.push(m.clone().compose(pos, q, scl));
      else signCool.push(m.clone().compose(pos, q, scl));
      cityStats.signBands++;
    }
    // Rare neon accent blade (≤2% of lots): vertical hue at a roof corner.
    if (rnd() < 0.016) {
      const bh = THREE.MathUtils.lerp(5, 11, rnd());
      pos.set(
        x + (rnd() < 0.5 ? 1 : -1) * sm.sx * (topW / 2 - 0.4) + (rnd() < 0.5 ? 1 : -1) * sm.sz * (topD / 2 - 0.4),
        topY,
        z + (rnd() < 0.5 ? 1 : -1) * sm.sz * (topD / 2 - 0.4) + (rnd() < 0.5 ? 1 : -1) * sm.sx * (topW / 2 - 0.4),
      );
      scl.set(0.45, bh, 0.45);
      accents.push(m.clone().compose(pos, q, scl));
      cityStats.accents++;
    }
    // Street-wall storefront: glow band on the road-facing face (podium lots
    // get the band on the podium front instead of the tower face).
    const hasPodium = Math.abs(lat) < 42 && rnd() < 0.45;
    if (Math.abs(lat) < 45) {
      const offS = (hasPodium ? d + 5 : d) / 2 + 0.25;
      pos.set(x - side * sm.sx * offS, y + 2, z - side * sm.sz * offS);
      q.setFromAxisAngle(up, Math.atan2(sm.sx, sm.sz) + (rnd() - 0.5) * 0.1);
      scl.set(w * 0.8, 1.6, 0.3);
      stores.push(m.clone().compose(pos, q, scl));
      cityStats.storeBands++;
      q.setFromAxisAngle(up, yaw); // restore building yaw
      // Awning accent at sidewalk height (~20% of street-wall lots):
      // restrained hue, diffuse only.
      if (rnd() < 0.20) {
        pos.set(x - side * sm.sx * (offS + 0.5), y + 3.2, z - side * sm.sz * (offS + 0.5));
        scl.set(w * 0.85, 0.75, 1.6);
        awnings.push(m.clone().compose(pos, q, scl));
        awningCols.push(new THREE.Color(AWNING_COLORS[Math.floor(rnd() * AWNING_COLORS.length)]));
        cityStats.awnings++;
      }
    }
    if (hasPodium) {
      cityStats.podiums++;
      const podH = THREE.MathUtils.lerp(4.5, 8.5, rnd());
      pushLot(w + 5, podH, x, y, z, yaw, w + 5, d + 5);
    }

    // Phase 12 grounding + wet-road reflection: contact decal under the
    // footprint, and a dim warm streak on the road edge below the lit facade.
    pos.set(x, y + 0.03, z);
    scl.set(w / 2 + 2.2, 1, d / 2 + 2.2); // phase 13: wider skirt reads at distance
    contacts.push(m.clone().compose(pos, q, scl));
    if (Math.abs(lat) < 55 && rnd() < 0.5) {
      const wLat = side * (def.roadWidth / 2 - 1.0);
      const wx = x - sm.sx * lat + sm.sx * wLat;
      const wz = z - sm.sz * lat + sm.sz * wLat;
      // Same coplanar fix as the lamp streaks (+0.06 over the ribbon top).
      pos.set(wx, heightAt(wx, wz, def, wLat, sm.bank, sm.elev) + 0.06, wz);
      scl.set(1, 1, 1.2);
      streaks.push({
        mm: m.clone().compose(pos, q.setFromAxisAngle(up, Math.atan2(sm.tx, sm.tz)), scl),
        col: windowStreakCol,
      });
      q.setFromAxisAngle(up, yaw); // restore
    }
  }

  const instanced = (
    geo: THREE.BufferGeometry, mat: THREE.Material, mats: THREE.Matrix4[],
    castShadow: boolean,
  ): void => {
    if (mats.length === 0) return;
    const inst = new THREE.InstancedMesh(geo, mat, mats.length);
    mats.forEach((mm, i) => inst.setMatrixAt(i, mm));
    inst.castShadow = castShadow;
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  };
  // Phase 20: façade buckets get a per-chunk geometry clone carrying the
  // instanced aUvJit attribute (metre-true window tile, de-phased per lot).
  // BufferGeometry.copy shares userData BY REFERENCE, so the clone's flag is
  // reset to per-chunk: ChunkRing.dispose then frees the clone, never the
  // shared source. Tint jitter (±6° hue / ±4% light) rides instanceColor.
  facades.forEach((mat, i) => {
    const list = byMat[i];
    if (list.length === 0) return; // instanced() would skip the add
    const geo = getBuildingGeometry().clone();
    geo.userData = {}; // per-chunk: not shared → disposed on teardown
    const jit = new Float32Array(list.length * 4);
    list.forEach((_, k) => {
      jit[k * 4] = byJit[i][k * 4];
      jit[k * 4 + 1] = byJit[i][k * 4 + 1];
      jit[k * 4 + 2] = byJit[i][k * 4 + 2];
      jit[k * 4 + 3] = byJit[i][k * 4 + 3];
    });
    geo.setAttribute('aUvJit', new THREE.InstancedBufferAttribute(jit, 4));
    const inst = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((mm, k) => inst.setMatrixAt(k, mm));
    list.forEach((_, k) => {
      facadeJitterCol.setRGB(byTint[i][k * 3], byTint[i][k * 3 + 1], byTint[i][k * 3 + 2]);
      inst.setColorAt(k, facadeJitterCol);
    });
    inst.castShadow = true;
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    group.add(inst);
  });
  instanced(getBuildingGeometry(), trimMat, trim, false);
  instanced(getAntennaGeometry(), poleMat, antennas, false);
  instanced(getWaterTowerGeometry(), towerMat, towers, false);
  instanced(getHipRoofGeometry(), trimMat, hips, false);
  // Storefront bands: plain box geo (12 tris) instead of the AO-segmented
  // building box — the band is emissive, the base-AO gradient is meaningless.
  instanced(getSignGeometry(), storeMat, stores, false);
  instanced(getSignGeometry(), signWarmMat, signWarm, false);
  instanced(getSignGeometry(), signCoolMat, signCool, false);
  instanced(getSignGeometry(), accentMat, accents, false);
  // Awnings: diffuse colour per instance (instanceColor), no emissive.
  if (awnings.length > 0) {
    const ai = new THREE.InstancedMesh(getSignGeometry(), awningMat, awnings.length);
    awnings.forEach((mm, i) => { ai.setMatrixAt(i, mm); ai.setColorAt(i, awningCols[i]); });
    ai.instanceMatrix.needsUpdate = true;
    if (ai.instanceColor) ai.instanceColor.needsUpdate = true;
    group.add(ai);
  }

  // ── street lamps: both road edges, ~22–28 m spacing ───────────────────────
  const lampStep = Math.max(1, Math.round(THREE.MathUtils.lerp(22, 28, rnd()) / def.sampleSpacing));
  const lampLat = def.roadWidth / 2 + 1.5;
  const poles: THREE.Matrix4[] = [];
  const heads: THREE.Matrix4[] = [];
  const pools: THREE.Matrix4[] = [];
  for (let i = i0; i <= i1; i += lampStep) {
    const sm = spine.samples[i];
    for (const side of [1, -1]) {
      const lat = side * lampLat;
      const x = sm.x + sm.sx * lat;
      const z = sm.z + sm.sz * lat;
      const y = heightAt(x, z, def, lat, sm.bank, sm.elev);
      q.setFromAxisAngle(up, Math.atan2(sm.tx, sm.tz));
      scl.set(1, 1, 1);
      pos.set(x, y, z);
      poles.push(m.clone().compose(pos, q, scl));
      pos.set(x, y + 7, z);
      heads.push(m.clone().compose(pos, q, scl));
      // Operator 2026-12-14 ("solve the street light issues"): the pool sat
      // +0.02 over the shoulder, where terrain undulation poked through the
      // disc and clipped it into hard-edged blades; +0.10 clears the ripple
      // (an additive pool floats invisibly at chase-cam distance).
      pos.set(x, y + 0.10, z);
      pools.push(m.clone().compose(pos, q, scl));
      // wet-asphalt streak: inside the road edge, stretched along the tangent.
      // The +0.02 placement was COPLANAR with the ribbon top (spine + 0.02) —
      // the depth test cut the additive quad into the hard parallelogram
      // blades on the edge line (operator crop). +0.06 floats it 4 cm clear
      // of the ribbon; the radial falloff then reads as soft light spill.
      const slat = side * (def.roadWidth / 2 - 1.2);
      const sx2 = sm.x + sm.sx * slat;
      const sz2 = sm.z + sm.sz * slat;
      const sy = heightAt(sx2, sz2, def, slat, sm.bank, sm.elev);
      pos.set(sx2, sy + 0.06, sz2);
      scl.set(1, 1, 1.2);
      streaks.push({ mm: m.clone().compose(pos, q, scl), col: lampStreakCol });
    }
  }
  instanced(getPoleGeometry(), poleMat, poles, false);
  instanced(getHeadGeometry(), lampMat, heads, false);
  instanced(getStreetPoolGeometry(), streetPoolMat, pools, false);
  if (contacts.length > 0) instanced(getContactGeometry(), contactMat, contacts, false);

  // ── neon signs: a handful, on road-facing street-wall buildings ───────────
  // Phase 8: was one Mesh per sign — up to 6 per chunk × 7 active chunks ≈ 42
  // draw calls, the bulk of the 95-vs-90 budget breach. Instanced per neon
  // material instead: ≤ 4 calls per chunk. Density pass: cap raised 6 → 8 and
  // candidates limited to the street wall (|lat| < 50) so signs stay readable
  // from the road instead of flickering on distant towers.
  const byNeon = neons.map(() => [] as THREE.Matrix4[]);
  let signs = 0;
  for (const b of buildings) {
    if (signs >= 8) break;
    if (Math.abs(b.lat) > 50 || b.h < 10) continue;
    if (rnd() > 0.45) continue;
    const sw = THREE.MathUtils.lerp(3, 8, rnd());
    const sh = THREE.MathUtils.lerp(1.2, 2.4, rnd());
    const sy = THREE.MathUtils.lerp(6, Math.max(7, b.h - 3), rnd());
    const off = b.d / 2 + 0.35; // just proud of the façade, toward the road
    pos.set(b.x - b.side * b.sx * off, b.y + sy, b.z - b.side * b.sz * off);
    q.setFromAxisAngle(up, Math.atan2(b.sx, b.sz) + (rnd() - 0.5) * 0.15);
    scl.set(sw, sh, 0.25);
    const bucket = Math.floor(rnd() * neons.length);
    byNeon[bucket].push(m.clone().compose(pos, q, scl));
    // Phase 12: the sign's wet-road reflection streak, in the sign's hue.
    const nLat = b.side * (def.roadWidth / 2 - 1.0);
    const nx = b.x - b.sx * b.lat + b.sx * nLat;
    const nz = b.z - b.sz * b.lat + b.sz * nLat;
    pos.set(nx, heightAt(nx, nz, def, nLat, 0, b.elev) + 0.03, nz);
    scl.set(1.2, 1, 1.6);
    streaks.push({
      mm: m.clone().compose(pos, q.setFromAxisAngle(up, Math.atan2(b.tx, b.tz)), scl),
      col: new THREE.Color(NEON_COLORS[bucket]).multiplyScalar(0.45),
    });
    signs++;
  }
  neons.forEach((mat, i) => instanced(getSignGeometry(), mat, byNeon[i], false));

  // Wet-road reflection streaks — ONE instanced draw, per-instance colour
  // (instanceColor): lamp warm under the lamps, the sign's hue under neon,
  // dim warm under the window bands. Must run AFTER the neon loop: that loop
  // pushes the last streaks, so instancing earlier would silently drop them.
  if (streaks.length > 0) {
    const si = new THREE.InstancedMesh(getStreakGeometry(), streetStreakMat, streaks.length);
    streaks.forEach((s, i) => { si.setMatrixAt(i, s.mm); si.setColorAt(i, s.col); });
    si.instanceMatrix.needsUpdate = true;
    if (si.instanceColor) si.instanceColor.needsUpdate = true;
    group.add(si);
  }

  return { group };
}
