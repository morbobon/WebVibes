import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeGrainTexture } from '../render/textures';
import { applyLensShade, bakeBoxLampShade, bakeClusterShade } from '../render/lensShade';
import { foldGlass, isLightLensNode, type CarUnitMesh } from './glbCars';
import { registerCarPaint } from './carFill';

// Phase 8 / direction (b): the hero car is a real asset (BlendSwap Audi R8 LMS,
// CC0 — provenance in public/manifest.json). This module turns the source GLB
// into game-ready pieces inside a small draw-call budget:
//   - body parts (Audi/Spoiler/Text/Windows under Car rig/…/Body) merged per
//     material (≤ ~4 calls),
//   - each wheel baked into ONE geometry with vertex colours carrying the
//     per-prim colours, so four spinning wheels cost four draw calls,
//   - wheel centres + axle axes measured from the rig nodes; the vehicle
//     controller binds spin/steer to those centres.
// Everything outside `Car rig` in the source file is studio junk, ignored.
//
// Realism pass (CARS batch) — material + detail upgrade on the same pipeline:
//   • paint: MeshPhysicalMaterial, clearcoat 1.0 / clearcoatRoughness 0.05,
//     metalness 0.7, roughness 0.3 with a subtle grain roughnessMap (±8 %),
//     envMapIntensity 1.2. Source palette kept; capNearWhite still pins
//     sunlit albedo under the 1.0 bloom threshold. NOTE: this deliberately
//     reverses the Phase-8 "mirror killer" clamp (metalness ≤0.1 / env ≤0.3 /
//     clearcoat 0) — the realism pass owns the glint now; emissive lamp clamps
//     and capNearWhite stay.
//   • glass: dark tinted MeshPhysicalMaterial (opacity 0.55, NO transmission
//     pass — the cheap blend), env reflections on.
//   • chrome/trim: metalness 1.0 / roughness 0.16.
//   • wheels: baked prims split by luminance into tyre (rubber, roughness
//     0.95) + rim (metallic) geometries; the controller parents the rim mesh
//     to the tyre mesh, so the spin/steer hooks are unchanged. Un-splittable
//     assets fall back to the old single vertex-coloured wheel mesh.
//   • detail (3 extra meshes — aero kit merged into one): front splitter,
//     side skirts, rear diffuser, hood vents (merged, aeroMat), exhaust tips
//     (setExhaustHeat gate), headlight lenses (setLightsOn gate). Placement
//     is measured from the normalised shell bounds + one vertex pass over the
//     body (nose deck, centreline hood, sills, rear).
//
// Livery system (Phase 21 CARS batch) — operator brief verbatim: "let's try
// and make the cars cooler looking - instead of pastel pee-mustard, maybe
// metallic, reflective paints for example: all red paint job with black
// spoiler and details - and a dark gray metallic reflective and a carbon
// spoiler - white+blue." Three curated schemes (rosso / gunmetal / bianco)
// over ONE metallic clearcoat paint finish; the GLB's Spoiler node is split
// off the body's glossy-black trim merge into its own mesh (+1 draw, inside
// the +1 budget) so the livery accent slot (black / carbon weave / blue) can
// dress spoiler + aero kit without touching the grille trim. Restyle is
// in-place material mutation on demand — zero per-frame allocation, no GLB
// reload per livery. Paint identification fix: the source asset tags its body
// panels 'White' but the black grille trim out-votes them by vertex count,
// so a name-preference picks the paint (the mis-pick is what made the panels
// read as the "pastel pee-mustard" the operator complained about).
//
// DRAW-CALL TABLE (hero, GLB path): body ≤4 + spoiler 1 + wheels 4→8
// (tyre+rim split) + 3 detail meshes = ≤16, i.e. +9 vs Phase 8. Un-
// splittable wheels fall back to 4 calls → +5. The procedural fallback lives
// in controller.ts (+3: aero kit, exhaust tips, hood scoop; wheels stay 4×2).
// ENV: scene reflections come from cars/environment.ts — one 256² PMREM bake
// per mood, cached, never per frame.

export interface HeroWheel {
  /** Axle centre in car-shell space. */
  center: THREE.Vector3;
  /** Tyre prims (dark side of the luminance split): axle along X, centred
   *  on the origin. When the split failed (all prims one tone) this is the
   *  full wheel geometry and rimGeometry is undefined. Undefined when
   *  `mats` carries factory-material meshes instead (generic hero path). */
  geometry?: THREE.BufferGeometry;
  /** Rim/hub/disc prims (metallic side), same pivot space. Undefined →
   *  controller falls back to the single vertex-coloured wheel mesh. */
  rimGeometry?: THREE.BufferGeometry;
  /** CAR row batch: factory-material wheel meshes (merged per material under
   *  the wheel root, pivot-local). When present the controller parents them
   *  onto a spin node instead of the tyre/rim split — the Porsche keeps its
   *  authored wheel artwork. */
  mats?: CarUnitMesh[];
  /** Tyre outer radius in shell space. The wheel contract (controller.ts)
   *  stands each wheel on its contact ray + THIS radius — per wheel, because
   *  front/rear tyres of the source asset are not the same size (probe: 0.312
   *  vs the 0.335 max the old shell hang used). */
  radius: number;
  front: boolean;
}

export interface HeroCar {
  /** Merged body meshes in car-shell space (ground at y=0, front -Z). */
  body: THREE.Mesh[];
  wheels: HeroWheel[];
  /** -1 when the source forward had to be rotated onto -Z (flip steer/spin). */
  forwardFlip: number;
  /** Realism-pass detail meshes (shell space) + light/heat setters. */
  extras: HeroExtras;
  /** Phase 21 livery binding — restyles the loaded hero in place, on demand. */
  livery: HeroLivery;
}

export interface HeroExtras {
  /** Detail meshes in car-shell space — add to the body shell group. */
  readonly group: THREE.Group;
  /** Player-pool light unification: the extracted head-lens card (generic
   *  GLB path only) — the controller's rear-cull hides it when the camera
   *  sits behind the tail plane. Undefined on rigs without lens cards. */
  readonly headLens?: THREE.Object3D;
  /** Headlight gate: added lenses + the GLB's own front lamps. */
  setLightsOn(on: boolean): void;
  /** Exhaust-tip heat glow, 0..1 (emissive only — no particles). */
  setExhaustHeat(v: number): void;
}

/** One primitive group of a geometry as a standalone non-indexed geometry. */
function primGeometry(geo: THREE.BufferGeometry, start: number, count: number): THREE.BufferGeometry {
  const ni = geo.index ? geo.toNonIndexed() : geo;
  const out = new THREE.BufferGeometry();
  for (const name of ['position', 'normal']) {
    const a = ni.getAttribute(name) as THREE.BufferAttribute;
    const arr = new Float32Array(
      a.array.buffer.slice(
        a.array.byteOffset + start * a.itemSize * 4,
        a.array.byteOffset + (start + count) * a.itemSize * 4,
      ),
    );
    out.setAttribute(name, new THREE.BufferAttribute(arr, a.itemSize));
  }
  if (ni !== geo) ni.dispose();
  return out;
}

function paint(geo: THREE.BufferGeometry, color: THREE.Color): THREE.BufferGeometry {
  const n = geo.getAttribute('position').count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = color.r; col[i * 3 + 1] = color.g; col[i * 3 + 2] = color.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

const avg = (v: number[]): number => v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);

// three's GLTFLoader runs node names through PropertyBinding.sanitizeNodeName,
// which turns spaces into underscores ('Car rig' → 'Car_rig'). Match on a
// normalised form so the lookups survive either spelling.
const dn = (s?: string): string => (s ?? '').replace(/_/g, ' ').toLowerCase();

/** Shared luminance → near-white clamp (bloom threshold is pinned at 1.0). */
export function capNearWhite(c: THREE.Color): void {
  const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  if (lum > 0.55) c.multiplyScalar(0.55 / lum);
}

// ── paint roughness map (built once, shared by every hero paint material) ──
let roughTex: THREE.DataTexture | null = null;
/**
 * Fine grain remapped into a narrow band just under 1.0. roughnessMap
 * MULTIPLIES the base roughness, so the map modulates ±8 % around it —
 * paint imperfection / orange-peel, not visible noise (roughness 0.3 →
 * ~0.25..0.30 effective). Built from the render toolkit's grain.
 */
export function paintRoughnessTexture(): THREE.DataTexture {
  if (roughTex) return roughTex;
  const grain = makeGrainTexture({ size: 256, seed: 0xc4a17, contrast: 0.9 });
  const d = grain.image.data as Uint8Array;
  for (let i = 0; i < d.length; i += 4) {
    const v = Math.round(THREE.MathUtils.clamp(0.92 + (d[i] / 255 - 0.5) * 0.16, 0, 1) * 255);
    d[i] = v; d[i + 1] = v; d[i + 2] = v;
  }
  grain.needsUpdate = true;
  grain.userData.shared = true;
  roughTex = grain;
  return grain;
}

// ── livery system (Phase 21 CARS batch) ────────────────────────────────────
// Operator brief: "instead of pastel pee-mustard, maybe metallic, reflective
// paints for example: all red paint job with black spoiler and details - and
// a dark gray metallic reflective and a carbon spoiler - white+blue."
export type HeroLiveryId = 'rosso' | 'gunmetal' | 'bianco';

/** Cycle order; controller.cycleLivery() walks this list. */
export const HERO_LIVERY_ORDER: readonly HeroLiveryId[] = ['rosso', 'gunmetal', 'bianco'];

interface LiverySpec {
  /** Body paint: metallic flake base under a clearcoat, grain-modulated. */
  paint: { color: number; metalness: number; roughness: number };
  /** Spoiler + aero kit accent: satin black / carbon weave / racing blue. */
  accent: { color: number; metalness: number; roughness: number; clearcoat: number; carbon?: boolean };
  /** Rim tint (controller's shared rim material; brake-heat emissive stays). */
  rim: { color: number; metalness: number; roughness: number };
}

// Paint finish is one language across liveries (operator: "metallic,
// reflective"): metalness 0.9 / roughness ~0.22-0.3 (the shared grain map
// multiplies ±8 %) / clearcoat 1.0 @ 0.04 / env 1.4 so the per-mood PMREM
// (environment.ts) actually reflects. Bianco's albedo goes through
// capNearWhite (sunlit luminance ≤0.55, bloom threshold pinned at 1.0).
export const LIVERY_SPECS: Record<HeroLiveryId, LiverySpec> = {
  // Rim tints (wheel-definition follow-up to "the wheels ... are all messed
  // up"): the old near-black rims vanished into the tyre at chase distance.
  // Lifted to anthracite gunmetal / blue-steel so the metal face reads
  // against the rubber; rimMat.vertexColors then multiplies the GLB's baked
  // disc-vs-barrel prim contrast on top (see controller.ts).
  rosso: {
    paint: { color: 0xc1121f, metalness: 0.9, roughness: 0.24 },
    accent: { color: 0x0c0d10, metalness: 0.4, roughness: 0.45, clearcoat: 0.5 },
    rim: { color: 0x4a4f57, metalness: 0.95, roughness: 0.3 },
  },
  gunmetal: {
    paint: { color: 0x3a3e44, metalness: 0.92, roughness: 0.22 },
    // Carbon fibre: the weave map carries the 2×2 twill luminance (it
    // MULTIPLIES the color), so the accent color is a neutral multiplier
    // that capNearWhite pins under the bloom cap; clearcoat 1.0 @ 0.08 gives
    // the glossy coat over the fibre.
    accent: { color: 0xf2f4f6, metalness: 0.5, roughness: 0.38, clearcoat: 1.0, carbon: true },
    rim: { color: 0x383d44, metalness: 0.95, roughness: 0.28 },
  },
  bianco: {
    paint: { color: 0xf1f4f8, metalness: 0.88, roughness: 0.26 }, // capped → satin white
    accent: { color: 0x1e5ad0, metalness: 0.75, roughness: 0.3, clearcoat: 0.9 },
    rim: { color: 0x4a5f85, metalness: 0.9, roughness: 0.3 },
  },
};

// ── free color selection (operator: "let's add color selection to the car") ─
// Twelve curated body colors spanning the OutRun palette. The three livery
// scheme paints stay reachable (rosso / gunmetal / bianco double as swatches,
// so the menu ring lands on them after an L cycle); a free pick mutates the
// paint slots ON TOP of the dressed scheme — accent + rim keep their scheme
// dressing. Hexes feed both menus' swatch strips; capNearWhite (the same cap
// every livery paint takes) keeps sunlit bianco/argento under the pinned 1.0
// bloom threshold.
export const PAINT_SWATCHES: readonly { name: string; hex: number }[] = [
  { name: 'rosso', hex: 0xc1121f },
  { name: 'arancio', hex: 0xd9640a },
  { name: 'giallo', hex: 0xe8b708 },
  { name: 'verde', hex: 0x1f7a3e },
  { name: 'petrolio', hex: 0x0f5c66 },
  { name: 'azzurro', hex: 0x1e5ad0 },
  { name: 'viola', hex: 0x5b2a86 },
  { name: 'rosa', hex: 0xc2478e },
  { name: 'argento', hex: 0xb9c0c7 },
  { name: 'bianco', hex: 0xf1f4f8 },
  { name: 'gunmetal', hex: 0x3a3e44 },
  { name: 'nero', hex: 0x101216 },
];

// ── carbon weave map (module-shared; built on first gunmetal apply) ────────
// Plain-weave fake: per cell, alternating warp/weft strands drawn as dark →
// light → dark gradients, so the 2×2 checker reads as over-under fibre at
// spoiler scale. Canvas 2D at load-time only; repeat keeps the weave fine.
let carbonTex: THREE.CanvasTexture | null = null;
export function carbonWeaveTexture(): THREE.CanvasTexture {
  if (carbonTex) return carbonTex;
  const S = 128;
  const cell = 16; // 8×8 cells per tile
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d')!;
  g.fillStyle = '#0a0b0d'; // gaps between strands
  g.fillRect(0, 0, S, S);
  for (let y = 0; y < S; y += cell) {
    for (let x = 0; x < S; x += cell) {
      const horiz = ((x + y) / cell) % 2 === 0;
      // deterministic per-cell sheen jitter — a perfect weave reads plastic
      const jitter = 0.85 + (((x * 7 + y * 13) % 5) / 5) * 0.3;
      const grad = horiz
        ? g.createLinearGradient(x, y, x, y + cell)
        : g.createLinearGradient(x, y, x + cell, y);
      // Strand luminance lives HERE (the map multiplies the material color,
      // which the carbon livery sets to a capNearWhite'd neutral): the 2×2
      // over-under checker only reads if strand-to-gap contrast survives.
      const base = Math.round(120 * jitter);
      grad.addColorStop(0, `rgb(${Math.round(base * 0.55)},${Math.round(base * 0.55)},${Math.round(base * 0.62)})`);
      grad.addColorStop(0.5, `rgb(${base},${base},${Math.round(base * 1.1)})`);
      grad.addColorStop(1, `rgb(${Math.round(base * 0.55)},${Math.round(base * 0.55)},${Math.round(base * 0.62)})`);
      g.fillStyle = grad;
      // 1 px inset each side leaves the gap lines visible between strands
      g.fillRect(x + 1, y + 1, cell - 2, cell - 2);
    }
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(10, 10);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.userData.shared = true;
  carbonTex = tex;
  return tex;
}

/**
 * In-place livery restyle of the loaded hero (no GLB reload, no new meshes,
 * zero per-frame cost — every call site is on demand). Paint scalars are
 * plain property writes; only the carbon map swap touches the shader key
 * (needsUpdate), and that happens at most once per livery change.
 */
export interface HeroLivery {
  readonly id: HeroLiveryId;
  set(id: HeroLiveryId): void;
  cycle(): HeroLiveryId;
  /** Free body color (operator: "let's add color selection to the car"):
   *  mutates the paint slot colors in place under capNearWhite — accent +
   *  rim keep their scheme dressing. On-demand call only (menu click),
   *  never per-frame. */
  setPaint(hex: number): void;
}

// Module scratch Color for setPaint: the pick is a menu click, but the
// mutation still stays allocation-free (copy into each paint slot, no new
// Color per material — same discipline as the per-frame zero-alloc rule).
const paintScratch = new THREE.Color();

function makeHeroLivery(
  paintMats: THREE.MeshPhysicalMaterial[],
  accentMats: THREE.MeshPhysicalMaterial[],
): HeroLivery {
  let id: HeroLiveryId = 'rosso';
  const apply = (next: HeroLiveryId): void => {
    id = next;
    const spec = LIVERY_SPECS[next];
    for (const m of paintMats) {
      m.color.set(spec.paint.color);
      capNearWhite(m.color); // bianco white stays under the pinned bloom cap
      m.metalness = spec.paint.metalness;
      m.roughness = spec.paint.roughness;
      m.clearcoat = 1.0;
      m.clearcoatRoughness = 0.04;
      m.envMapIntensity = 1.4;
    }
    for (const m of accentMats) {
      m.color.set(spec.accent.color);
      capNearWhite(m.color);
      m.metalness = spec.accent.metalness;
      m.roughness = spec.accent.roughness;
      m.clearcoat = spec.accent.clearcoat;
      m.clearcoatRoughness = spec.accent.carbon ? 0.08 : 0.15;
      const map = spec.accent.carbon ? carbonWeaveTexture() : null;
      if (m.map !== map) { m.map = map; m.needsUpdate = true; }
    }
  };
  return {
    get id() { return id; },
    set(next: HeroLiveryId): void { apply(next); },
    cycle(): HeroLiveryId {
      const i = HERO_LIVERY_ORDER.indexOf(id);
      const next = HERO_LIVERY_ORDER[(i + 1) % HERO_LIVERY_ORDER.length];
      apply(next);
      return next;
    },
    setPaint(hex: number): void {
      paintScratch.set(hex);
      capNearWhite(paintScratch); // bianco/argento stay under the bloom cap
      for (const m of paintMats) m.color.copy(paintScratch);
    },
  };
}

// ── material classification / restyle (realism pass) ───────────────────────
interface BodyClass { count: number; lamp: boolean; glass: boolean; }
interface LampInfo { mat: THREE.MeshStandardMaterial; base: number; }

function classifyBody(body: THREE.Mesh[]): {
  cls: Map<THREE.Material, BodyClass>;
  paintMat: THREE.Material | null;
  box: THREE.Box3;
} {
  const box = new THREE.Box3();
  const cls = new Map<THREE.Material, BodyClass>();
  for (const m of body) {
    m.geometry.computeBoundingBox();
    box.union(m.geometry.boundingBox!);
    const mat = m.material as THREE.Material;
    let c = cls.get(mat);
    if (!c) { c = { count: 0, lamp: false, glass: false }; cls.set(mat, c); }
    c.count += m.geometry.getAttribute('position').count;
    const std = mat as THREE.MeshStandardMaterial;
    if (!std.isMeshStandardMaterial) continue;
    if (std.emissive && std.emissive.getHex() !== 0) c.lamp = true;
    if (std.transparent || std.opacity < 0.95 || /window|glass/i.test(mat.name)) c.glass = true;
  }
  // The dominant non-lamp, non-glass material is the paint. (The source
  // asset ships mirror-chrome PAINT — metalness ~1 — so paint is picked by
  // vertex count first, chrome by metalness only among the leftovers.)
  // Phase 21 fix: vertex count alone picks the WRONG material here — the
  // glossy-black grille trim ('Black', ~6.2k tris) out-votes the body
  // panels ('White', ~3.4k), so the panels landed in the dark-trim branch
  // and the clearcoat paint went to the grille: the "pastel pee-mustard"
  // misread the operator brief calls out. The asset's own name tag wins
  // when present; vertex count stays the fallback for nameless assets.
  let paintMat: THREE.Material | null = null;
  let best = 0;
  let named: THREE.Material | null = null;
  for (const [mat, c] of cls) {
    if (c.lamp || c.glass) continue;
    if (!named && /white|body|paint|audi/i.test(mat.name)) named = mat;
    if (c.count > best) { best = c.count; paintMat = mat; }
  }
  if (named) paintMat = named;
  return { cls, paintMat, box };
}

function restyleBody(
  body: THREE.Mesh[],
  cls: Map<THREE.Material, BodyClass>,
  paintMat: THREE.Material | null,
  box: THREE.Box3,
): { headLamps: LampInfo[]; tailLamps: LampInfo[]; paintMats: THREE.MeshPhysicalMaterial[]; accentMats: THREE.MeshPhysicalMaterial[] } {
  const midZ = (box.min.z + box.max.z) / 2; // shell space: front is -Z
  const headLamps: LampInfo[] = [];
  const tailLamps: LampInfo[] = [];
  // Livery slots (Phase 21): the body paint + the accent (spoiler) material,
  // both mutated in place by makeHeroLivery — the GLB is never reloaded.
  const paintMats: THREE.MeshPhysicalMaterial[] = [];
  const accentMats: THREE.MeshPhysicalMaterial[] = [];
  // roughnessMap needs UVs on every paint mesh; skip the map if any lacks them.
  let roughMap: THREE.Texture | null = null;
  if (paintMat) {
    let uvOk = true;
    for (const m of body) {
      if ((m.material as THREE.Material) === paintMat && !m.geometry.getAttribute('uv')) { uvOk = false; break; }
    }
    if (uvOk) roughMap = paintRoughnessTexture();
  }
  const swap = new Map<THREE.Material, THREE.Material>();
  const center = new THREE.Vector3();
  for (const m of body) {
    const src = m.material as THREE.MeshStandardMaterial;
    if (!src.isMeshStandardMaterial) continue;
    const c = cls.get(src)!;
    if (c.lamp) {
      // House clamp (unchanged from Phase 8): the asset ships light bars at
      // emissiveIntensity > 1 — above the pinned 1.0 bloom threshold — so
      // white lamps stay at 0.85 (bright surface, no halo) and coloured at
      // 1.1 (faint excess, taillights still halo at night).
      const e = src.emissive!;
      const lum = 0.2126 * e.r + 0.7152 * e.g + 0.0722 * e.b;
      const base = Math.min(src.emissiveIntensity, lum > 0.5 ? 0.85 : 1.1);
      src.emissiveIntensity = base;
      if (src.color) capNearWhite(src.color);
      m.geometry.boundingBox!.getCenter(center);
      (center.z < midZ ? headLamps : tailLamps).push({ mat: src, base });
      continue;
    }
    let out: THREE.Material;
    if (m.name === 'heroSpoiler') {
      // Accent slot (Phase 21 livery): the split-off Spoiler node gets its
      // own physical material — rosso satin black / carbon weave / racing
      // blue — dressed in place by makeHeroLivery. The body's glossy-black
      // trim keeps its dark-trim treatment across every livery. src disposal
      // stays with whichever branch owns the source material first.
      const ac = new THREE.MeshPhysicalMaterial({
        color: 0x0c0d10, metalness: 0.4, roughness: 0.45,
        clearcoat: 0.5, clearcoatRoughness: 0.15, envMapIntensity: 1.0,
        side: src.side,
      });
      registerCarPaint(ac); // dark accent trim joins the night-fill registry
      accentMats.push(ac);
      m.material = ac;
      continue;
    }
    if (src === paintMat) {
      const p = new THREE.MeshPhysicalMaterial({
        color: src.color ? src.color.clone() : new THREE.Color(0xbfc3c9),
        map: src.map ?? null,
        metalness: 0.7, roughness: 0.3, roughnessMap: roughMap,
        clearcoat: 1.0, clearcoatRoughness: 0.05,
        envMapIntensity: 1.2, side: src.side,
      });
      if (p.color) capNearWhite(p.color);
      // Operator crop 2026-12-14 (night city): factory-dark paint (lum < 0.06)
      // silhouetted to pure black under the night rig — the same floor the
      // bank carries (glbCars.ts). Livery swatches dress the slot in place
      // AFTER restyle, so the picker's pick stays authoritative over this
      // load-time lift.
      if (p.color) {
        const lum = 0.2126 * p.color.r + 0.7152 * p.color.g + 0.0722 * p.color.b;
        if (lum < 0.06) {
          p.color.setRGB(
            p.color.r * 0.4 + 0.06, p.color.g * 0.4 + 0.06, p.color.b * 0.4 + 0.06,
          );
        }
      }
      registerCarPaint(p);
      paintMats.push(p);
      out = p;
    } else if (c.glass) {
      // Cheap dark glass: opacity blend, NO transmission pass (transmission
      // would force an extra scene render per frame).
      out = new THREE.MeshPhysicalMaterial({
        color: 0x121a28, metalness: 0, roughness: 0.08,
        transparent: true, opacity: 0.55, envMapIntensity: 1.2, side: src.side,
      });
    } else if (/transparent/i.test(src.name) && !c.lamp) {
      // Head/tail lens covers (source material 'Transparent'): the chrome
      // branch below turned them into mirror chrome, which at night reads as
      // dead purple plastic (operator: "the wheels and headlights are all
      // messed up"). Dark glossy glass instead — the seated extras lens
      // carries the glow at the night gate, so the covers stay unlit.
      out = new THREE.MeshStandardMaterial({
        color: 0x0b0e13, metalness: 0.3, roughness: 0.08,
        envMapIntensity: 1.1, side: src.side,
      });
    } else if (src.metalness >= 0.55) {
      // chrome / polished trim: mirrors, surrounds, exhaust hardware.
      const ch = new THREE.MeshStandardMaterial({
        color: src.color ? src.color.clone() : new THREE.Color(0x84898f),
        map: src.map ?? null,
        metalness: 1.0, roughness: 0.16, envMapIntensity: 1.2, side: src.side,
      });
      if (ch.color) capNearWhite(ch.color);
      out = ch;
    } else {
      // dark trim / carbon: keeps its source colour, satin finish.
      const dk = new THREE.MeshStandardMaterial({
        color: src.color ? src.color.clone() : new THREE.Color(0x14161c),
        map: src.map ?? null,
        metalness: 0.25, roughness: 0.5, envMapIntensity: 0.8, side: src.side,
      });
      if (dk.color) capNearWhite(dk.color);
      out = dk;
    }
    const prev = swap.get(src);
    if (prev) m.material = prev;
    else { m.material = out; swap.set(src, out); src.dispose(); }
  }
  return { headLamps, tailLamps, paintMats, accentMats };
}

// ── detail extras (splitter / skirts / diffuser / exhaust / lenses / vents) ─
function buildHeroExtras(
  body: THREE.Mesh[], wheels: HeroWheel[], box: THREE.Box3, headLamps: LampInfo[],
  paintMats: THREE.MeshPhysicalMaterial[],
): HeroExtras & { readonly accentMat: THREE.MeshPhysicalMaterial } {
  const group = new THREE.Group();
  group.name = 'heroExtras';
  const lenZ = box.max.z - box.min.z;
  const noseZ = box.min.z;
  const tailZ = box.max.z;
  const wBox = box.max.x - box.min.x;

  // Axle positions from the wheel nodes (front = -Z after forwardFlip).
  const fronts = wheels.filter((w) => w.front);
  const rears = wheels.filter((w) => !w.front);
  const frontAxleZ = avg(fronts.map((w) => w.center.z));
  const rearAxleZ = avg(rears.map((w) => w.center.z));

  // ONE vertex pass over the body anchors every detail: nose deck height +
  // width (headlights/splitter), centreline hood height (vents — the centre
  // filter keeps fender crowns out), sill width (skirts), rear width
  // (diffuser/exhaust). Load-time only; zero per-frame cost.
  const noseCut = noseZ + lenZ * 0.22;
  const hoodCut = frontAxleZ + 0.55;
  const sillLo = frontAxleZ - 0.3;
  const sillHi = rearAxleZ + 0.3;
  const tailCut = tailZ - 0.7;
  const centreFilter = wBox * 0.18;
  // Defect pass (operator: "the wheels and headlights are all messed up"):
  // the old lens quads floated ~0.45 m proud of the housing, laterally
  // detached off the tapered nose, because noseW/noseY were measured over
  // the WHOLE nose band — the mirror caps (x out to 1.065) inflated noseW
  // and the nose-deck height put the lenses above the lamp shelf. The first
  // fix attempt still floated them: a vertex-band scan cannot see the lamp
  // housing (it picks up fender crowns and windshield glass instead), and
  // the hood/sill scans caught the roof rake and the mirror line. Anchor
  // every detail to the feature it belongs to instead:
  //  - lenses seat on the PAINTED lamp shoulder (z ~-1.78, half-width from
  //    the paint merge): the GLB's lamp-pod prim sits outside the nose taper
  //    and never reads as a housing on screen (color-coded scene probes),
  //    and a raw vertex-band scan picks up fender crowns instead;
  //  - hood vents scan the PAINT merge only, under y 0.85 (glass lives above);
  //  - splitter width = nose half-width AT splitter height (the nose tapers);
  //  - skirts inset from the sill line and shortened between the axles.
  let noseLowW = -Infinity;
  let shoulderW = -Infinity;
  let hoodY = -Infinity;
  let sillW = -Infinity, rearW = -Infinity;
  let noseUnderY = Infinity;
  for (const m of body) {
    const pos = m.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const isPaint = paintMats.includes(m.material as THREE.MeshPhysicalMaterial);
    for (let i = 0; i < pos.count; i++) {
      const x = arr[i * 3], y = arr[i * 3 + 1], z = arr[i * 3 + 2];
      const ax = Math.abs(x);
      if (z < noseZ + 0.4 && y >= 0.05 && y <= 0.3 && ax > noseLowW) noseLowW = ax;
      // lamp shoulder: painted fascia where the body is still wide enough to
      // seat a lens (z ~-1.8, y 0.4-0.55 => half-width ~0.72-0.78). The GLB's
      // lamp-pod prim (645e5e) sits OUTSIDE this taper and never reads as a
      // housing on screen (color-coded probe), so the lens seats on paint.
      if (isPaint && z >= -1.85 && z <= -1.7 && y >= 0.4 && y <= 0.55 && ax > shoulderW) shoulderW = ax;
      if (isPaint && z >= noseCut && z < hoodCut && ax < centreFilter && y < 0.85 && y > hoodY) hoodY = y;
      if (z >= sillLo && z <= sillHi && y >= 0.08 && y <= 0.3 && ax > sillW) sillW = ax;
      if (z > tailCut && ax > rearW) rearW = ax;
      // Nose underside for the splitter hug (no ground-level floating plate).
      if (z < -1.9 && ax < 0.7 && y < noseUnderY) noseUnderY = y;
    }
  }
  if (!Number.isFinite(hoodY)) hoodY = box.max.y * 0.5;
  if (!Number.isFinite(sillW)) sillW = wBox / 2;
  if (!Number.isFinite(rearW)) rearW = wBox / 2;
  if (!Number.isFinite(noseLowW)) noseLowW = wBox / 2;
  if (!Number.isFinite(shoulderW)) shoulderW = noseLowW;
  if (!Number.isFinite(noseUnderY)) noseUnderY = 0.12;

  const mark = <T extends { userData: unknown }>(g: T): T => { (g.userData as Record<string, unknown>).shared = true; return g; };
  // Aero kit material doubles as a livery accent slot (Phase 21): physical so
  // the carbon weave's clearcoat reads; default = the satin black it ships as.
  const aeroMat = mark(new THREE.MeshPhysicalMaterial({
    color: 0x14161c, metalness: 0.3, roughness: 0.65, clearcoat: 0.25,
    clearcoatRoughness: 0.15, envMapIntensity: 0.5,
  }));
  const exhaustMat = mark(new THREE.MeshStandardMaterial({
    color: 0x84898f, metalness: 1.0, roughness: 0.22, envMapIntensity: 1.1,
    emissive: 0xff5a1e, emissiveIntensity: 0,
  }));
  const lensMat = mark(new THREE.MeshStandardMaterial({
    color: 0x1a2028, metalness: 0.2, roughness: 0.12, envMapIntensity: 1.0,
    // Warm amber, not the old cool cyan: the operator wants the lamps to
    // read as headlamps at the night gate. Round 5 ("a bit of bloom to ALL
    // cars lights"): the warm tint is coloured under the house rule
    // (threshold pinned 1.0, coloured ≤1.1), so setLightsOn lifts it just
    // past the threshold instead of the old white cap 0.85.
    emissive: 0xffd9a0, emissiveIntensity: 0,
  }));

  // Aero kit — splitter, skirts, diffuser, hood vents: ONE merged mesh (one
  // draw call). All parts are static in shell space, so placement is baked
  // into the geometry instead of per-mesh transforms.
  const aeroParts: THREE.BufferGeometry[] = [
    // Front splitter — hugs the measured nose UNDERFACE (the old ground-
    // level plate at y 0.05 stuck out ahead/below the nose silhouette as a
    // floating khaki slab; operator: "the wheels and headlights are all
    // messed up"). Kept well INSIDE the nose tip in Z (span -1.96..-1.72,
    // tip is -2.2) so the corners stay within the taper, and width = 1.7x the
    // nose half-width AT splitter height: the nose tapers to ~0.35 m at the
    // tip, so a full-width plate hangs its corners off the taper (silhouette
    // probe: 0.12-0.16 m proud at the front corners; 1.7x keeps <=0.05).
    new THREE.BoxGeometry(noseLowW * 1.7, 0.035, 0.24).translate(0, noseUnderY + 0.04, noseZ + 0.32),
  ];
  // side skirts — pair between the axles, inset from the sill line so the
  // taper at the axle ends cannot leave them hanging outside the silhouette.
  const skirtLen = Math.abs(rearAxleZ - frontAxleZ) - 0.4;
  const skirtMidZ = (frontAxleZ + rearAxleZ) / 2;
  const skirtX = sillW - 0.1;
  aeroParts.push(
    new THREE.BoxGeometry(0.07, 0.11, skirtLen).translate(-skirtX, 0.12, skirtMidZ),
    new THREE.BoxGeometry(0.07, 0.11, skirtLen).translate(skirtX, 0.12, skirtMidZ),
  );
  // rear diffuser — plate + fins.
  aeroParts.push(
    new THREE.BoxGeometry(rearW * 1.4, 0.03, 0.34).translate(0, 0.05, tailZ - 0.16),
  );
  for (const fx of [-0.3, -0.1, 0.1, 0.3]) {
    aeroParts.push(
      new THREE.BoxGeometry(0.045, 0.13, 0.3).translate(rearW * 2 * fx, 0.11, tailZ - 0.14),
    );
  }
  // hood vents — slats sunk into the measured centreline hood.
  const ventZ = THREE.MathUtils.clamp(frontAxleZ + 0.25, noseCut + 0.1, hoodCut - 0.1);
  aeroParts.push(
    new THREE.BoxGeometry(0.14, 0.03, 0.4).translate(-0.17, hoodY - 0.005, ventZ),
    new THREE.BoxGeometry(0.14, 0.03, 0.4).translate(0.17, hoodY - 0.005, ventZ),
  );
  group.add(new THREE.Mesh(mark(mergeGeometries(aeroParts, false)!), aeroMat));

  // Exhaust tips — merged pair; emissive heat comes from setExhaustHeat.
  const tipX = rearW * 0.22;
  group.add(new THREE.Mesh(mark(mergeGeometries([
    new THREE.CylinderGeometry(0.05, 0.055, 0.16, 10).rotateX(Math.PI / 2).translate(-tipX, 0.24, tailZ - 0.02),
    new THREE.CylinderGeometry(0.05, 0.055, 0.16, 10).rotateX(Math.PI / 2).translate(tipX, 0.24, tailZ - 0.02),
  ], false)!), exhaustMat));

  // Headlight lenses — merged pair seated on the painted lamp shoulder
  // (old placement floated at the nose tip, 0.45 m proud of the housing and
  // laterally off the tapered nose — operator: "the wheels and headlights
  // are all messed up"). Flush with the shoulder surface so the lit lens
  // reads as the lamp; setLightsOn owns emissiveIntensity.
  const lensWid = 0.24;
  const lensX = shoulderW - lensWid / 2 - 0.01;
  const lensY = 0.47;
  const lensZ = -1.78;
  // Round 7 lens falloff: baked lensShade per lens box (centre 1.0 → corners
  // 0.75), centred before the per-side translate.
  const lensBox = (sx: number): THREE.BufferGeometry => {
    const g = new THREE.BoxGeometry(lensWid, 0.07, 0.06);
    bakeBoxLampShade(g, lensWid / 2, 0.035);
    return g.translate(sx * lensX, lensY, lensZ);
  };
  group.add(new THREE.Mesh(mark(mergeGeometries([lensBox(-1), lensBox(1)], false)!), lensMat));
  applyLensShade(lensMat);

  const extras: HeroExtras & { readonly accentMat: THREE.MeshPhysicalMaterial } = {
    group,
    accentMat: aeroMat,
    setLightsOn(on: boolean): void {
      lensMat.emissiveIntensity = on ? 1.05 : 0;
      // GLB's own lamp materials: clamp into the faint-bloom band (coloured
      // ≤1.1, round 5) whatever the pack shipped.
      for (const l of headLamps) {
        l.mat.emissiveIntensity = on ? THREE.MathUtils.clamp(l.base, 1.02, 1.05) : l.base * 0.12;
      }
    },
    setExhaustHeat(v: number): void {
      exhaustMat.emissiveIntensity = THREE.MathUtils.clamp(v, 0, 1) * 0.9;
    },
  };
  // Baseline: lamps dark until the integrator gates them on for night moods.
  extras.setLightsOn(false);
  return extras;
}

export async function loadHeroCar(url: string): Promise<HeroCar> {
  // The processed asset is Draco-compressed (public/draco carries three's
  // decoder, copied from node_modules — offline-safe, lazy: boot payload
  // unchanged because the hero load only happens after first frame).
  const draco = new DRACOLoader();
  draco.setDecoderPath('draco/');
  const loader = new GLTFLoader();
  loader.setDRACOLoader(draco);
  const gltf = await loader.loadAsync(url);
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const rig = root.getObjectByName('Car rig') ?? root.getObjectByName('Car_rig');
  if (!rig) throw new Error('hero model: no Car rig node');
  rig.updateMatrixWorld(true);

  // ── body: every mesh under …/Body, merged per material ────────────────────
  const bodyMeshes: THREE.Object3D[] = [];
  const bodyRoot = rig.getObjectByName('Body');
  (bodyRoot ?? rig).traverse((o) => { if ((o as THREE.Mesh).isMesh) bodyMeshes.push(o); });
  const rigInv = new THREE.Matrix4().copy(rig.matrixWorld).invert();
  const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
  // The Spoiler node shares the body's glossy 'Black' material. Folding it
  // into the trim merge would tie the livery accent to the grille honeycomb,
  // so spoiler prims get their own bucket → own merged mesh (+1 draw call,
  // inside the +1 budget) → own accent material.
  const bySpoiler = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const underSpoiler = (o: THREE.Object3D): boolean => {
    for (let p: THREE.Object3D | null = o; p && p !== root; p = p.parent) {
      if (/spoiler/i.test(p.name)) return true;
    }
    return false;
  };
  for (const m of bodyMeshes) {
    const mesh = m as THREE.Mesh;
    const rel = new THREE.Matrix4().multiplyMatrices(rigInv, mesh.matrixWorld);
    const geo = mesh.geometry.clone().applyMatrix4(rel);
    const mat = mesh.material as THREE.Material;
    const bucket = underSpoiler(mesh) ? bySpoiler : byMat;
    if (!bucket.has(mat)) bucket.set(mat, []);
    bucket.get(mat)!.push(geo);
  }
  const body: THREE.Mesh[] = [];
  for (const [mat, geos] of byMat) {
    const merged = mergeGeometries(geos, false);
    if (merged) body.push(new THREE.Mesh(merged, mat));
  }
  for (const [mat, geos] of bySpoiler) {
    const merged = mergeGeometries(geos, false);
    if (merged) {
      const m = new THREE.Mesh(merged, mat);
      m.name = 'heroSpoiler'; // restyleBody routes this mesh to the accent slot
      body.push(m);
    }
  }

  // ── wheels: the "Circle*" rig meshes, clustered into 4 corners ────────────
  // The source rig's naming can't pick wheels: names get sanitised (spaces →
  // underscores), duplicates get "_1" suffixes, and whole wheel assemblies sit
  // under the wrong corner's pivot ("Wheel back R" is nested inside
  // "Wheel back L"). Position can: each wheel is three concentric circle
  // meshes (tyre, rim, hub) at one corner, so cluster the circle meshes by the
  // quadrant of their centre. Names only settle front-vs-rear, via the owning
  // ancestor (steer pivots for the front pair, a back pivot for the rear).
  // Brake discs live beside the wheels and stay out — they hide in the well.
  //
  // Realism pass: prims are additionally split by luminance — dark prims bake
  // to the tyre geometry (rubber material), bright prims to the rim geometry
  // (metallic material, parented to the tyre mesh by the controller). If the
  // asset's wheels can't be split (one tone), rimGeometry stays undefined and
  // the old single vertex-coloured wheel path is used.
  const underBody = (o: THREE.Object3D): boolean => {
    for (let p = o.parent; p && p !== root; p = p.parent) if (p === bodyRoot) return true;
    return false;
  };
  const circles: THREE.Mesh[] = [];
  rig.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !/^circle/i.test(m.name)) return;
    if (bodyRoot && underBody(m)) return;
    circles.push(m);
  });
  const centres = circles.map(
    (m) => new THREE.Box3().setFromObject(m).getCenter(new THREE.Vector3()),
  );
  const cx = avg(centres.map((c) => c.x));
  const cz = avg(centres.map((c) => c.z));
  const corners = new Map<string, THREE.Mesh[]>();
  circles.forEach((m, i) => {
    const key = `${centres[i].x > cx ? 'R' : 'L'}${centres[i].z > cz ? 'B' : 'F'}`;
    const list = corners.get(key);
    if (list) list.push(m);
    else corners.set(key, [m]);
  });
  const frontOf = (m: THREE.Mesh): boolean => {
    for (let p = m.parent; p && p !== root; p = p.parent) {
      const n = dn(p.name);
      if (/steer|front/.test(n)) return true;
      if (/back/.test(n)) return false;
    }
    return false;
  };
  const wheels: HeroWheel[] = [];
  for (const meshes of corners.values()) {

    const box = new THREE.Box3();
    const tyrePrims: { geo: THREE.BufferGeometry; color: THREE.Color }[] = [];
    const rimPrims: { geo: THREE.BufferGeometry; color: THREE.Color }[] = [];
    for (const mesh of meshes) {
      const W = new THREE.Matrix4().copy(mesh.matrixWorld);
      const geo = mesh.geometry;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const groups = geo.groups.length ? geo.groups : [{ start: 0, count: Infinity, materialIndex: 0 }];
      for (const g of groups) {
        const posCount = geo.getAttribute('position').count;
        const count = Math.min(g.count, posCount - g.start);
        if (count <= 0) continue;
        const pg = primGeometry(geo, g.start, count).applyMatrix4(W);
        const mat = mats[g.materialIndex ?? 0] as THREE.MeshStandardMaterial | undefined;
        // Wheel prims bake to vertex colours, so the shell restyle never sees
        // them — cap here too (white rims bloomed at every wheel arch).
        const col = mat?.color ? mat.color.clone() : new THREE.Color(0x222222);
        capNearWhite(col);
        const lum = 0.2126 * col.r + 0.7152 * col.g + 0.0722 * col.b;
        (lum < 0.2 ? tyrePrims : rimPrims).push({ geo: pg, color: col });
        const pa = pg.getAttribute('position') as THREE.BufferAttribute;
        for (let i = 0; i < pa.count; i++) box.expandByPoint(new THREE.Vector3(pa.getX(i), pa.getY(i), pa.getZ(i)));
      }
    }
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const axle = size.x <= size.y && size.x <= size.z ? 'x' : size.y <= size.z ? 'y' : 'z';
    const fix = new THREE.Matrix4();
    if (axle === 'y') fix.makeRotationZ(Math.PI / 2);
    else if (axle === 'z') fix.makeRotationY(Math.PI / 2);
    const toPivot = fix.clone().multiply(new THREE.Matrix4().makeTranslation(-center.x, -center.y, -center.z));
    for (const p of tyrePrims) paint(p.geo.applyMatrix4(toPivot), p.color);
    for (const p of rimPrims) paint(p.geo.applyMatrix4(toPivot), p.color);
    const split = tyrePrims.length > 0 && rimPrims.length > 0;
    const geometry = split
      ? mergeGeometries(tyrePrims.map((p) => p.geo), false)!
      : mergeGeometries([...tyrePrims, ...rimPrims].map((p) => p.geo), false)!;
    const rimGeometry = split
      ? mergeGeometries(rimPrims.map((p) => p.geo), false)!
      : undefined;
    wheels.push({
      center,
      geometry,
      rimGeometry,
      radius: 0, // filled after shell-space normalisation (scale/flip/lift)
      front: frontOf(meshes[0]),
    });
  }
  if (wheels.length !== 4) {
    throw new Error(
      `hero model: ${wheels.length} clusters from ${circles.length} circles: ` +
      [...corners.entries()].map(([k, v]) => `${k}:${v.length}`).join(', '),
    );
  }

  // ── normalise into car-shell space: length on Z, ground y=0, centred on X ─
  const carBox = new THREE.Box3();
  for (const m of body) carBox.expandByObject(m);
  for (const w of wheels) carBox.expandByPoint(w.center);
  const size = carBox.getSize(new THREE.Vector3());
  const scale = 4.4 / Math.max(size.z, size.y);
  const pre = new THREE.Matrix4().makeScale(scale, scale, scale);
  const centre = carBox.getCenter(new THREE.Vector3()).applyMatrix4(pre);
  const flip = size.y > size.z ? new THREE.Matrix4().makeRotationX(Math.PI / 2) : new THREE.Matrix4();
  const toShell = flip.clone().multiply(pre)
    .multiply(new THREE.Matrix4().makeTranslation(-centre.x, -centre.y, -centre.z));
  for (const m of body) m.geometry.applyMatrix4(toShell);
  // Wheel geometry is centred on its own origin but still in model units: it
  // needs the same scale as the body (flip * pre), else wheels render ~40 %
  // oversized and punch through the bodywork.
  const geomFix = flip.clone().multiply(pre);
  for (const w of wheels) { w.center.applyMatrix4(toShell); w.geometry!.applyMatrix4(geomFix); if (w.rimGeometry) w.rimGeometry.applyMatrix4(geomFix); }

  // front must face -Z (car forward): steer/rear z ordering decides the flip
  const frontZ = avg(wheels.filter((w) => w.front).map((w) => w.center.z));
  const rearZ = avg(wheels.filter((w) => !w.front).map((w) => w.center.z));
  let forwardFlip = 1;
  if (frontZ > rearZ) {
    const rot = new THREE.Matrix4().makeRotationY(Math.PI);
    for (const m of body) m.geometry.applyMatrix4(rot);
    for (const w of wheels) w.center.applyMatrix4(rot);
    forwardFlip = -1;
  }

  // ground contact: lowest wheel bottom sits on y=0
  let lowest = Infinity;
  for (const w of wheels) {
    const b = new THREE.Box3().setFromBufferAttribute(w.geometry!.getAttribute('position') as THREE.BufferAttribute);
    lowest = Math.min(lowest, w.center.y + b.min.y);
  }
  const lift = new THREE.Matrix4().makeTranslation(0, -lowest, 0);
  for (const m of body) m.geometry.applyMatrix4(lift);
  for (const w of wheels) w.center.applyMatrix4(lift);
  // Per-wheel tyre radius in shell space: the wheel contract (controller.ts)
  // stands each wheel on its contact ray + this radius. Front/rear tyres of
  // the source asset differ (probe: 0.312 vs the 0.335 max the old shell
  // hang used), so one global radius floated the front pair 2 cm.
  for (const w of wheels) {
    w.geometry!.computeBoundingBox();
    w.radius = w.geometry!.boundingBox!.max.y;
  }

  // ── realism pass: restyle materials in shell space, then hang the details ─
  const { cls, paintMat, box } = classifyBody(body);
  const { headLamps, paintMats, accentMats } = restyleBody(body, cls, paintMat, box);
  const extras = buildHeroExtras(body, wheels, box, headLamps, paintMats);
  // Phase 21 livery: accent slots = the split-off spoiler mesh + the merged
  // aero kit (splitter/skirts/diffuser/vents); paint slots = body panels.
  const livery = makeHeroLivery(paintMats, [...accentMats, extras.accentMat]);
  livery.set('rosso'); // default scheme; the controller re-applies its own id
  return { body, wheels, forwardFlip, extras, livery };
}

// ── CAR row batch: the generic hero path ─────────────────────────────────────
// The Audi loader above is rig-specific (Car rig / Body / Circle* nodes of the
// BlendSwap LMS asset). The operator's default car — the Porsche GT3RS — ships
// in the bank already (models/cars/porsche-gt3rs.glb, the rival template's own
// GLB, provenance in public/manifest.json), authored by a different pipeline:
// no rig, wheels named "3DWheel Front L"-style. This loader reads that
// convention instead: wheel roots picked by name (front/rear), every other
// mesh is body, the front axis resolves from the wheel names, and one shared
// normalize-to-shell pipeline runs over both groups (scale 4.4 m on the front
// axis, yaw onto −Z, ground minY → 0, XZ recentre — same contract as the bank
// builder in glbCars.ts). Factory materials stay as authored: the Porsche
// keeps its livery (the PAINT strip is Audi-only by operator order), so the
// livery binding is a no-op and the wheels carry their factory meshes
// (HeroWheel.mats) on a spin node instead of the tyre/rim luminance split.
// Caliper/badge nodes never match the wheel regex (no "wheel" in the name),
// so calipers stay with the body — real ones don't spin either.

export type HeroCarId = 'porsche' | 'audi';
/** CAR row order: the operator's default player car first. */
export const HERO_CAR_IDS: readonly HeroCarId[] = ['porsche', 'audi'];
export const HERO_CAR_NAMES: Record<HeroCarId, string> = {
  porsche: 'PORSCHE GT3RS',
  audi: 'AUDI R8',
};
export const HERO_CAR_URLS: Record<HeroCarId, string> = {
  porsche: 'models/cars/porsche-gt3rs.glb',
  audi: 'models/audi-r8-lms.glb',
};

/** Merge baked world-space meshes per material (attribute-key guarded, like
 *  the bank builder: a stray uv-less part must not kill the whole group). */
function mergeByMaterial(meshes: THREE.Mesh[]): CarUnitMesh[] {
  const groups = new Map<THREE.Material, THREE.BufferGeometry[]>();
  for (const m of meshes) {
    const mat = foldGlass(m.material as THREE.Material);
    const g = m.geometry.clone().applyMatrix4(m.matrixWorld);
    const ng = g.index ? g.toNonIndexed() : g;
    if (ng !== g) g.dispose();
    let list = groups.get(mat);
    if (!list) { list = []; groups.set(mat, list); }
    list.push(ng);
  }
  const out: CarUnitMesh[] = [];
  for (const [mat, geos] of groups) {
    const keys = Object.keys(geos[0].attributes).sort().join(',');
    const same = geos.filter((g) => Object.keys(g.attributes).sort().join(',') === keys);
    for (const g of geos) if (!same.includes(g)) g.dispose();
    const merged = same.length === 1 ? same[0] : mergeGeometries(same, false);
    if (!merged) { for (const g of same) g.dispose(); continue; }
    out.push({ geo: merged, mat });
  }
  return out;
}

/** Split normalized lens geos head/tail at z = ±0.8 (template space, front
 *  −Z) — the fleets' splitLightGeo thresholds — and bake the round-7 lens
 *  falloff (centre 100% → corners 75%) into the card triangles. Merge output
 *  is non-indexed: triangles are sequential, no index lookup needed. */
function splitLensTris(entries: CarUnitMesh[], tail: boolean): THREE.BufferGeometry | null {
  const pos: number[] = [];
  const nor: number[] = [];
  for (const e of entries) {
    const g = e.geo;
    const p = g.attributes.position;
    const n = g.attributes.normal;
    const count = p.count;
    for (let t = 0; t + 2 < count; t += 3) {
      const zc = (p.getZ(t) + p.getZ(t + 1) + p.getZ(t + 2)) / 3;
      if (tail ? zc <= 0.8 : zc >= -0.8) continue;
      for (const v of [t, t + 1, t + 2]) {
        pos.push(p.getX(v), p.getY(v), p.getZ(v));
        if (n) nor.push(n.getX(v), n.getY(v), n.getZ(v));
      }
    }
  }
  if (pos.length === 0) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  if (nor.length === pos.length) g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  else g.computeVertexNormals();
  bakeClusterShade(g);
  return g;
}

export async function loadHeroCarGeneric(url: string): Promise<HeroCar> {
  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync(url);
  const root = gltf.scene;
  root.updateMatrixWorld(true);

  // ── wheel roots: non-mesh nodes whose sanitised name carries wheel AND
  // front/rear (dn() restores the underscores GLTFLoader writes). "Wheel1A"
  // assembly parents and caliper/badge nodes fail one side of the test. ──
  const wheelRoots: { node: THREE.Object3D; front: boolean }[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) return;
    const n = dn(o.name);
    if (!n.includes('wheel') || !/front|rear/.test(n)) return;
    let hasMesh = false;
    o.traverse((c) => { if ((c as THREE.Mesh).isMesh) hasMesh = true; });
    if (!hasMesh) return;
    wheelRoots.push({ node: o, front: /front/.test(n) });
  });
  if (wheelRoots.length !== 4) {
    throw new Error(`hero generic: ${wheelRoots.length} wheel roots (want 4)`);
  }
  const wheelMeshes = new Set<THREE.Object3D>();
  for (const w of wheelRoots) w.node.traverse((o) => wheelMeshes.add(o));
  const bodyMeshes: THREE.Mesh[] = [];
  // Player-pool light unification (operator: "always strip that headlight
  // mesh out of the body and re-instance the extracted triangles as a bright
  // emissive card"): lens glass rides OUT of the body merge into its own card
  // path below. The ancestor-name walk (isLightLensNode) is the bank builder's
  // exact detector — the Porsche's phong SG material names carry no light
  // semantics; the M_LightGlass_* group names do.
  const lensMeshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || wheelMeshes.has(m)) return;
    (isLightLensNode(m) ? lensMeshes : bodyMeshes).push(m);
  });

  // ── bake + merge per group, in world space ──
  const body = mergeByMaterial(bodyMeshes).map((e) => new THREE.Mesh(e.geo, e.mat));
  interface WheelEntry {
    front: boolean;
    mats: CarUnitMesh[];
    box: THREE.Box3;
    center?: THREE.Vector3;
    radius?: number;
  }
  const wheelEntries: WheelEntry[] = [];
  for (const w of wheelRoots) {
    const meshes: THREE.Mesh[] = [];
    w.node.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
    const mats = mergeByMaterial(meshes);
    const box = new THREE.Box3();
    for (const e of mats) { e.geo.computeBoundingBox(); box.union(e.geo.boundingBox!); }
    if (box.isEmpty()) throw new Error('hero generic: empty wheel cluster');
    wheelEntries.push({ front: w.front, mats, box });
  }

  // ── normalize into car-shell space: 4.4 m on the front axis, yaw −Z,
  // ground minY 0, XZ recentre (the bank builder's contract, hero-sized). ──
  const frontCentres: THREE.Vector3[] = [];
  const rearCentres: THREE.Vector3[] = [];
  for (const w of wheelEntries) {
    (w.front ? frontCentres : rearCentres).push(w.box.getCenter(new THREE.Vector3()));
  }
  const mid = (vs: THREE.Vector3[]): THREE.Vector3 => {
    const c = new THREE.Vector3();
    for (const v of vs) c.add(v);
    return c.multiplyScalar(1 / vs.length);
  };
  const dir = mid(frontCentres).sub(mid(rearCentres)).setY(0);
  if (dir.lengthSq() < 1e-8) throw new Error('hero generic: degenerate front axis');
  dir.normalize();
  const all = new THREE.Box3();
  for (const e of body) { e.geometry.computeBoundingBox(); all.union(e.geometry.boundingBox!); }
  for (const w of wheelEntries) all.union(w.box);
  const sz = all.getSize(new THREE.Vector3());
  const extent = sz.x * Math.abs(dir.x) + sz.z * Math.abs(dir.z);
  const s = 4.4 / Math.max(extent, 0.001);
  const theta = Math.atan2(dir.x, -dir.z);
  // scale first, then yaw onto −Z (rotation × scale, applied left-to-right).
  const step = new THREE.Matrix4().makeRotationY(theta)
    .multiply(new THREE.Matrix4().makeScale(s, s, s));
  for (const m of body) m.geometry.applyMatrix4(step);
  for (const w of wheelEntries) {
    const nb = new THREE.Box3();
    for (const e of w.mats) { e.geo.applyMatrix4(step); e.geo.computeBoundingBox(); nb.union(e.geo.boundingBox!); }
    w.box.copy(nb);
  }

  // XZ recentre on the combined box, ground on the lowest wheel bottom.
  const combined = new THREE.Box3();
  for (const e of body) { e.geometry.computeBoundingBox(); combined.union(e.geometry.boundingBox!); }
  for (const w of wheelEntries) combined.union(w.box);
  const c = combined.getCenter(new THREE.Vector3());
  let lowest = Infinity;
  for (const w of wheelEntries) lowest = Math.min(lowest, w.box.min.y);
  const shift = new THREE.Matrix4().makeTranslation(-c.x, -lowest, -c.z);
  for (const m of body) m.geometry.applyMatrix4(shift);
  for (const w of wheelEntries) {
    const wc = w.box.getCenter(new THREE.Vector3()).applyMatrix4(shift);
    // Radius: axle centre → tyre contact span, NOT the cluster box top (which
    // may be a fender flare) — the bank builder's convention.
    let bottom = Infinity;
    for (const e of w.mats) {
      e.geo.applyMatrix4(shift);
      e.geo.translate(-wc.x, -wc.y, -wc.z); // pivot-local: spin about the axle
      e.geo.computeBoundingBox();
      bottom = Math.min(bottom, e.geo.boundingBox!.min.y);
      e.geo.userData.shared = true;
    }
    w.center = wc;
    w.radius = -bottom;
  }

  // ── player-pool light unification: the extracted lens glass rides the
  // IDENTICAL step+shift matrices as the body (one normalisation contract —
  // the cards can never drift off the bodywork), then the z-split at ±0.8
  // separates head from tail exactly like the fleets' splitLightGeo. Card
  // materials mirror rivals.ts rivalHeadMat / rivalTailMat — KEEP IN SYNC:
  // the player pool speaks one light language (cool-white head tint / red
  // tail, 1.05 emissive = the faint-bloom band under the pinned 1.0
  // threshold, round-7 lens falloff baked above + injected here). +2 draws
  // to the hero budget (head + tail cards); assets without lens-named
  // groups ride the old body-merge path untouched (no cards).
  const lensEntries = lensMeshes.length > 0 ? mergeByMaterial(lensMeshes) : [];
  for (const e of lensEntries) {
    e.geo.applyMatrix4(step);
    e.geo.applyMatrix4(shift);
  }
  const headLensGeo = splitLensTris(lensEntries, false);
  const tailLensGeo = splitLensTris(lensEntries, true);
  let headLensMesh: THREE.Mesh | null = null;
  if (headLensGeo) {
    const m = new THREE.MeshStandardMaterial({
      color: 0x1a2028, metalness: 0.2, roughness: 0.12,
      emissive: 0xcfe6ff, emissiveIntensity: 1.05,
    });
    applyLensShade(m);
    m.userData.shared = true;
    headLensMesh = new THREE.Mesh(headLensGeo, m);
    headLensMesh.userData.shared = true;
  }
  let tailLensMesh: THREE.Mesh | null = null;
  if (tailLensGeo) {
    const m = new THREE.MeshStandardMaterial({
      color: 0x33060a, metalness: 0.2, roughness: 0.3,
      emissive: 0xff2233, emissiveIntensity: 1.05,
    });
    applyLensShade(m);
    m.userData.shared = true;
    tailLensMesh = new THREE.Mesh(tailLensGeo, m);
    tailLensMesh.userData.shared = true;
  }

  // Factory livery: a no-op binding (id/cycle track, set/setPaint inert) so
  // the controller's livery contract holds without restyling the asset.
  const livery: HeroLivery = {
    id: 'rosso',
    set(): void { /* factory livery — the Porsche keeps its own paint */ },
    cycle(): HeroLiveryId { return this.id; },
    setPaint(): void { /* Audi-only by operator order; UI gates the strip */ },
  };
  const extras: HeroExtras = {
    group: new THREE.Group(),
    headLens: headLensMesh ?? undefined,
    setLightsOn(): void {
      // The lens cards ride ALWAYS-ON, mirroring the rival fleet's lamp
      // insts (setLightsOn there gates the nose cones + ground pools only) —
      // the player pool shares one light language. The rear-cull owns the
      // head card's visibility per frame (controller.applyRenderPose).
    },
    setExhaustHeat(): void { /* no added tips on the factory asset */ },
  };
  if (headLensMesh) extras.group.add(headLensMesh);
  if (tailLensMesh) extras.group.add(tailLensMesh);
  const wheels: HeroWheel[] = wheelEntries.map((w) => ({
    center: w.center!,
    mats: w.mats,
    radius: w.radius!,
    front: w.front,
  }));
  for (const m of body) m.userData.shared = true;
  return { body, wheels, forwardFlip: 1, extras, livery };
}
