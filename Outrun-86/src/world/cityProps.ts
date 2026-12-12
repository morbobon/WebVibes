import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { TrackDef } from './trackDef';
import type { TrackSpine } from './track';
import { heightAt, slopeAt, mulberry32 } from './terrain';
import { getContactGeometry, makeContactMaterial, makePoolMaterial } from './lightPool';
import { weatherSurface } from './props';
import { valueNoise2D, fbm } from '../render/textures';

// Night-city roadside dressing for the "City Lights" track (TDD §4.2):
// skyscrapers with emissive window grids, street lamps along both road edges,
// and neon signs facing the road. Parallels props.ts: seeded mulberry32 per
// chunk, scatter in (along, lateral) spline space, rejection sampling outside
// the road corridor, module-level shared geometries/materials flagged
// userData.shared so chunk teardown never disposes them.
//
// CITY REALISM PASS (operator: "10× more buildings" + "improve quality and
// realism of the 3d models" + "better textures"):
//  • DENSITY: 16 → 160 lots per chunk, all InstancedMesh (draws stay ~flat:
//    ≤ ~17/chunk). Lot rejection keeps the corridor clear (footprint-diagonal
//    rule), honours the props.ts slope cap (0.42) and spaces neighbours so a
//    dense block never melts into one solid mass. Footprints, heights, setback
//    tiers, podiums and four façade variants vary the skyline — no clones.
//  • FAÇADES: per-height-band window-grid variants (rows scale with building
//    height so floors never stretch) + a per-variant concrete panel diffuse
//    map (grain, slab lines, mullions, corner trim, grime streaks) built with
//    the render toolkit's valueNoise2D/fbm. Base-AO vertex gradient kept.
//  • BLOOM HOUSE RULE: threshold pinned at 1.0; window texels peak at ~0.72
//    (warm) / ~0.80 (cool) luminance and ≤ 1.06 max channel at
//    emissiveIntensity 1.5 — under the white ≤ 0.85 / coloured ≤ 1.1 caps.
//    Lamps (~3) / neon (~4) / storefront bands (1.3) keep existing tuning.

// ── shared window-grid textures (ONE canvas per façade variant) ──────────────
// Phase 8: finer grid, low lit fraction — on 25-70 m façades the old cells
// stretched into checkerboard billboards and the whole slab bloomed white.
// CITY REALISM PASS: four variants; the row count scales with the building's
// height band (assigned per lot) so a floor stays ~1.5-3 m instead of being
// 24 rows stretched over 15 m or crushed over 130 m.
interface WindowVariant {
  cols: number;
  rows: number;
  litP: number;      // per-cell lit probability (grid pattern)
  warmP: number;     // warm-vs-cool mix of lit windows
  band: boolean;     // true → lit floors run in contiguous office bands
  inset: number;     // px margin around each cell
}
const WINDOW_VARIANTS: WindowVariant[] = [
  { cols: 10, rows: 16, litP: 0.38, warmP: 0.70, band: false, inset: 1.5 }, // low-rise
  { cols: 12, rows: 24, litP: 0.30, warmP: 0.55, band: false, inset: 1 },   // office grid
  { cols: 14, rows: 32, litP: 0.24, warmP: 0.40, band: true, inset: 1 },    // ribbon bands
  { cols: 16, rows: 40, litP: 0.33, warmP: 0.50, band: false, inset: 1 },   // dense tower
];
const WINDOW_SEEDS = [4242, 5353, 6464, 7575];
const PANEL_SEEDS = [8119, 9227, 10333, 11443];

function makeWindowTexture(v: WindowVariant, seed: number): THREE.CanvasTexture {
  const cell = 8;
  const c = document.createElement('canvas');
  c.width = v.cols * cell;
  c.height = v.rows * cell;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#05070c'; // unlit façade between cells
  ctx.fillRect(0, 0, c.width, c.height);
  const rnd = mulberry32(seed); // fixed seeds: grids are identical everywhere
  for (let r = 0; r < v.rows; r++) {
    // Band pattern: some floors light up as one contiguous run of offices.
    const bandOn = v.band && rnd() < v.litP * 1.8;
    const runLen = 3 + Math.floor(rnd() * 6);
    const runStart = Math.min(Math.floor(rnd() * Math.max(1, v.cols - runLen)), v.cols - runLen);
    for (let col = 0; col < v.cols; col++) {
      let lit: boolean;
      let alpha: number;
      if (v.band) {
        if (bandOn && col >= runStart && col < runStart + runLen) {
          lit = rnd() < 0.85; // the lit floor is mostly-on, slightly dimmer
          alpha = 0.28 + rnd() * 0.34;
        } else {
          lit = rnd() < v.litP * 0.35; // stragglers outside the band
          alpha = 0.30 + rnd() * 0.40;
        }
      } else {
        lit = rnd() < v.litP; // mostly dark; lit windows read as points, not slabs
        alpha = 0.32 + rnd() * 0.53; // per-window brightness; cap 0.85 = house rule
      }
      if (!lit) continue;
      const warm = rnd() < v.warmP;
      ctx.fillStyle = warm ? '#ffd27a' : '#cfe4ff'; // never pure white (house rule)
      ctx.globalAlpha = Math.min(0.85, alpha);
      ctx.fillRect(col * cell + v.inset, r * cell + v.inset,
        cell - 2 * v.inset, cell - 2 * v.inset);
      ctx.globalAlpha = 1;
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter; // crisp window cells
  tex.userData.shared = true; // module-level: chunk teardown must not dispose
  return tex;
}

// ── shared concrete panel DIFFUSE map (one canvas per variant) ───────────────
// CITY REALISM PASS: the old façades were a flat tint + grime decal — close-ups
// read dead. This canvas carries the wall material itself: concrete grain
// (fbm), a high-frequency speckle octave, vertical grime smear (noise stretched
// along Y), broad weathering mottle, slab lines + mullions aligned to the
// variant's window grid, darker corner/edge returns (corner trim) and a base
// shadow band. Mean luminance ~0.75 so the dark material tint stays in charge;
// everything here multiplies DIFFUSE only — the emissive window grid is
// untouched and keeps its bloom punch.
function makeFacadePanelTexture(v: WindowVariant, seed: number): THREE.CanvasTexture {
  const W = 256, H = 512;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d')!;
  const noise = valueNoise2D(seed, 64);
  const img = ctx.createImageData(W, H);
  const px = img.data;
  for (let y = 0; y < H; y++) {
    const fy = (y / H) * 10;
    for (let x = 0; x < W; x++) {
      const fx = (x / W) * 5;
      const grain = fbm(noise, fx, fy, 3);                   // concrete grain
      const speck = noise(fx * 5, fy * 5);                   // fine speckle octave
      const smear = noise((x / W) * 1.6, (y / H) * 0.25);    // vertical grime streaks
      const mottle = fbm(noise, fx * 0.35 + 3.1, fy * 0.35 + 7.7, 2); // weathering
      let m = 0.86 + 0.16 * grain + 0.06 * (speck - 0.5);
      m *= 1 - 0.18 * THREE.MathUtils.smoothstep(smear, 0.58, 0.92);
      m *= 0.95 + 0.10 * mottle;
      const l = Math.max(0.55, Math.min(1.1, m)) * 198;
      const o = (y * W + x) * 4;
      px[o] = Math.min(255, l * 0.985); // faintly cool concrete
      px[o + 1] = Math.min(255, l * 0.995);
      px[o + 2] = Math.min(255, l * 1.02);
      px[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Slab lines (floor divisions) + a lighter bevel line under each, aligned
  // with the variant's emissive window rows (both map 1:1 over the face UV).
  const rowH = H / v.rows;
  const colW = W / v.cols;
  ctx.fillStyle = 'rgba(14,16,20,0.32)';
  for (let r = 1; r < v.rows; r++) ctx.fillRect(0, Math.round(r * rowH), W, 1);
  ctx.fillStyle = 'rgba(255,255,255,0.09)';
  for (let r = 1; r < v.rows; r++) ctx.fillRect(0, Math.round(r * rowH) + 1, W, 1);
  // Mullions aligned with the window columns.
  ctx.fillStyle = 'rgba(14,16,20,0.20)';
  for (let cc = 1; cc < v.cols; cc++) ctx.fillRect(Math.round(cc * colW), 0, 1, H);
  // Corner/edge trim: darker returns at the U edges of every face read as
  // corner shadows where two façades meet.
  for (let i = 0; i < 5; i++) {
    ctx.fillStyle = `rgba(8,10,14,${(0.30 - i * 0.055).toFixed(3)})`;
    ctx.fillRect(i, 0, 1, H);
    ctx.fillRect(W - 1 - i, 0, 1, H);
  }
  // Base shadow band (the slab meets the ground darker).
  ctx.fillStyle = 'rgba(6,7,10,0.38)';
  ctx.fillRect(0, H - 4, W, 4);
  // Grime streaks: seeded drains running down from slab lines.
  const rnd = mulberry32(seed ^ 0x77aa31);
  ctx.strokeStyle = '#241e16';
  for (let i = 0; i < 44; i++) {
    const x0 = rnd() * W;
    const y0 = Math.round(rnd() * v.rows) * rowH;
    const len = 16 + rnd() * 90;
    ctx.globalAlpha = 0.05 + rnd() * 0.07;
    ctx.lineWidth = 1 + rnd() * 1.5;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x0 + (rnd() - 0.5) * 5, Math.min(H, y0 + len));
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.userData.shared = true; // module-level: chunk teardown must not dispose
  return tex;
}

// ── shared façade materials (dark near-black blue-grey + emissive windows) ──
// Bloom house rule: threshold pinned at 1.0, white ≤ 0.85 / coloured ≤ 1.1.
// Brightest window texel (α 0.85) at intensity 1.5: warm ≈ 0.72 luminance,
// cool ≈ 0.80 luminance / 1.06 max channel — under both caps. The old 1.6 put
// the cool blue channel at 1.13, over the coloured cap.
const FACADE_TINTS = [0x0c1018, 0x12161f, 0x171219, 0x0e141d];
function makeFacadeMaterial(color: number, panel: THREE.Texture, windows: THREE.Texture): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.9,
    map: panel,               // CITY REALISM PASS: concrete panel diffuse layer
    emissiveMap: windows,
    emissive: 0xffffff,
    emissiveIntensity: 1.5,   // house-rule cap: see comment above
    vertexColors: true,       // phase 13 base AO gradient (diffuse only — windows stay lit)
  });
  mat.userData.shared = true;
  return mat;
}
let facadeMats: THREE.MeshStandardMaterial[] | null = null;
function getFacadeMaterials(): THREE.MeshStandardMaterial[] {
  if (facadeMats) return facadeMats;
  // created lazily: the canvases need a DOM (browser only)
  facadeMats = WINDOW_VARIANTS.map((v, i) => makeFacadeMaterial(
    FACADE_TINTS[i],
    makeFacadePanelTexture(v, PANEL_SEEDS[i]),
    makeWindowTexture(v, WINDOW_SEEDS[i]),
  ));
  // GREEN & GROUND: weathering pass — crevice roughness break-up + dirt grime
  // on the lower ~60% of each slab (splash/streak read). The grime mix touches
  // diffuse only: the emissive window grid keeps its bloom punch untouched.
  for (const m of facadeMats) {
    weatherSurface(m, { repeat: [2, 3], strength: 0.5, tint: 0x5a5348, dirtBand: [0.30, 0.58] });
  }
  return facadeMats;
}

// ── phase 10 facade detail materials (trim / storefront) ────────────────────
const trimMat = new THREE.MeshStandardMaterial({ color: 0x0a0c10, roughness: 0.9 });
const storeMat = new THREE.MeshStandardMaterial({
  color: 0x241505,
  emissive: 0xffc46b,
  emissiveIntensity: 1.3, // street-level glow band; blooms like the signs
});
trimMat.userData.shared = true;
storeMat.userData.shared = true;
// GREEN & GROUND: parapets/roof clutter share the building weathering kit
// (storefront glow band intentionally stays clean — it is a lit sign, not wall).
weatherSurface(trimMat, { repeat: [2, 2], strength: 0.45, tint: 0x4a463e, dirtBand: [0.30, 0.60] });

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
const streetStreakMat = makePoolMaterial(0xffffff, 1);
const lampStreakCol = new THREE.Color(0xffb46b).multiplyScalar(0.3);
const windowStreakCol = new THREE.Color(0.32, 0.26, 0.17);
const contactMat = makeContactMaterial(0.42);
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
    signGeo = new THREE.BoxGeometry(1, 1, 1); // scaled to (width, height, 0.25)
    signGeo.userData.shared = true;
  }
  return signGeo;
}

interface Building {
  x: number; z: number; y: number;   // world base position
  sx: number; sz: number;            // spline side vector at the building
  tx: number; tz: number;            // spline tangent (for streak yaw)
  lat: number; side: number;         // signed lateral + road side
  w: number; d: number; h: number;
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

  // ── skyline: 160 lots per chunk (10× the old 16), instanced ───────────────
  // Density pass: lot rejection keeps the rotated footprint clear of the
  // drivable corridor (footprint-diagonal rule), honours the props.ts slope
  // cap, and spaces neighbours (0.60 × combined radii) so dense blocks read
  // as attached buildings instead of one solid mass. Yield is ~146/160 lots
  // (sim-verified). Skyline gradient: street-wall blocks hug the road,
  // towers rise in the far band.
  const BUILDINGS = 160;
  const byMat: THREE.Matrix4[][] = facades.map(() => []);
  const buildings: Building[] = [];
  const placed: { x: number; z: number; r: number }[] = [];
  // Phase 10 detail lists: roof trim (parapets + clutter share one material),
  // antennas, rooftop water towers, street-level storefront bands.
  const trim: THREE.Matrix4[] = [];
  const antennas: THREE.Matrix4[] = [];
  const towers: THREE.Matrix4[] = [];
  const stores: THREE.Matrix4[] = [];
  // Phase 12: contact decals under footprints + per-instance-coloured wet-road
  // reflection streaks (lamps / neon / window bands all share one draw).
  const contacts: THREE.Matrix4[] = [];
  const streaks: { mm: THREE.Matrix4; col: THREE.Color }[] = [];

  for (let k = 0; k < BUILDINGS; k++) {
    let w = 10, d = 10, h = 30, lat = 0, side = 1;
    let sm = spine.samples[i0];
    let ok = false;
    for (let attempt = 0; attempt < 8 && !ok; attempt++) {
      // Footprint class first — the corridor clearance below needs its
      // half-diagonal. Towers get a wider footprint and favour the far band.
      const isTower = rnd() < 0.10;
      if (isTower) {
        w = THREE.MathUtils.lerp(11, 18, rnd());
        d = THREE.MathUtils.lerp(11, 18, rnd());
      } else {
        w = THREE.MathUtils.lerp(7, 15, rnd());
        d = THREE.MathUtils.lerp(7, 15, rnd());
      }
      // keep the rotated footprint clear of the drivable corridor
      const halfDiag = Math.hypot(w, d) / 2;
      const minLat = def.corridorHalf + 6 + halfDiag;
      const maxLat = Math.max(minLat + 1, def.terrainHalfWidth - 10);
      // Street-wall bias: blocks concentrate in the near half of the band,
      // the far half fills in (towers bias outward on top of that).
      const u = rnd();
      const tBand = isTower
        ? 0.30 + u * 0.70
        : (u < 0.62 ? (u / 0.62) * 0.5 : 0.5 + ((u - 0.62) / 0.38) * 0.5);
      lat = THREE.MathUtils.lerp(minLat, maxLat, tBand);
      side = rnd() < 0.5 ? 1 : -1;
      sm = spine.samples[Math.floor(THREE.MathUtils.lerp(i0, i1, rnd()))];
      const tx2 = sm.x + sm.sx * side * lat;
      const tz2 = sm.z + sm.sz * side * lat;
      if (slopeAt(tx2, tz2, def, side * lat, sm.bank) > 0.42) continue; // props.ts cliff rule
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
      // taller mid-band, 80-130 m towers (far-bias applied via tBand above).
      const tt = (lat - minLat) / Math.max(1, maxLat - minLat);
      h = isTower
        ? THREE.MathUtils.lerp(80, 130, rnd())
        : THREE.MathUtils.lerp(15, 42, rnd()) + tt * THREE.MathUtils.lerp(0, 30, rnd());
      ok = true;
    }
    if (!ok) continue; // rejection sampling exhausted — skip the lot

    const x = sm.x + sm.sx * side * lat;
    const z = sm.z + sm.sz * side * lat;
    const yaw = Math.atan2(sm.tx, sm.tz) + (rnd() - 0.5) * 0.3; // slight random yaw
    const y = heightAt(x, z, def, lat, sm.bank) - 0.3; // sink slightly into ground
    // Façade variant by height band: window rows scale with the building so
    // floors stay ~1-3 m instead of stretching across the whole slab.
    const variant = h < 28 ? 0 : h < 55 ? 1 : h < 85 ? 2 : 3;
    pos.set(x, y, z);
    q.setFromAxisAngle(up, yaw);
    scl.set(w, h, d);
    byMat[variant].push(m.clone().compose(pos, q, scl));
    buildings.push({ x, z, y, sx: sm.sx, sz: sm.sz, tx: sm.tx, tz: sm.tz, lat, side, w, d, h });
    placed.push({ x, z, r: Math.hypot(w, d) / 2 }); // feeds the next lot's spacing check

    // Facade detail (phase 10 + density pass): parapet rim on the main slab
    // (reads as the setback ledge when tiers stack on it), setback tiers,
    // rooftop clutter on the top tier, antenna, water tower, street-level
    // storefront glow band, and a wide podium base on street-wall lots —
    // the silhouette breaks a slab tower into a building.
    pos.set(x, y + h, z);
    scl.set(w + 0.4, 0.9, d + 0.4);
    trim.push(m.clone().compose(pos, q, scl));
    let topY = y + h;
    let topW = w;
    let topD = d;
    if (h > 26 && rnd() < 0.55) {
      const nTiers = rnd() < 0.4 ? 2 : 1;
      for (let ti = 0; ti < nTiers; ti++) {
        const tierH = h * THREE.MathUtils.lerp(ti === 0 ? 0.30 : 0.22, ti === 0 ? 0.50 : 0.38, rnd());
        const s = THREE.MathUtils.lerp(ti === 0 ? 0.58 : 0.55, ti === 0 ? 0.78 : 0.75, rnd());
        const tw = topW * s;
        const td = topD * s;
        pos.set(x, topY, z);
        scl.set(tw, tierH, td);
        byMat[variant].push(m.clone().compose(pos, q, scl));
        pos.set(x, topY + tierH, z); // tier parapet
        scl.set(tw + 0.35, 0.8, td + 0.35);
        trim.push(m.clone().compose(pos, q, scl));
        topY += tierH;
        topW = tw;
        topD = td;
      }
    }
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
    if (rnd() < antP) {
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
    // Street-wall storefront: glow band on the road-facing face (podium lots
    // get the band on the podium front instead of the tower face).
    const hasPodium = Math.abs(lat) < 42 && rnd() < 0.45;
    if (Math.abs(lat) < 45) {
      const offS = (hasPodium ? d + 5 : d) / 2 + 0.25;
      pos.set(x - side * sm.sx * offS, y + 2, z - side * sm.sz * offS);
      q.setFromAxisAngle(up, Math.atan2(sm.sx, sm.sz) + (rnd() - 0.5) * 0.1);
      scl.set(w * 0.8, 1.6, 0.3);
      stores.push(m.clone().compose(pos, q, scl));
      q.setFromAxisAngle(up, yaw); // restore building yaw
    }
    if (hasPodium) {
      pos.set(x, y, z);
      scl.set(w + 5, THREE.MathUtils.lerp(4.5, 8.5, rnd()), d + 5);
      byMat[variant].push(m.clone().compose(pos, q, scl));
    }

    // Phase 12 grounding + wet-road reflection: contact decal under the
    // footprint, and a dim warm streak on the road edge below the lit facade.
    // Density pass: the streak thins to street-wall lots only — 160 full-
    // coverage streaks would additive-pile into a bloom band along the kerb.
    pos.set(x, y + 0.03, z);
    scl.set(w / 2 + 2.2, 1, d / 2 + 2.2); // phase 13: wider skirt reads at distance
    contacts.push(m.clone().compose(pos, q, scl));
    if (Math.abs(lat) < 55 && rnd() < 0.5) {
      const wLat = side * (def.roadWidth / 2 - 1.0);
      const wx = x - sm.sx * lat + sm.sx * wLat;
      const wz = z - sm.sz * lat + sm.sz * wLat;
      pos.set(wx, heightAt(wx, wz, def, wLat, sm.bank) + 0.02, wz);
      scl.set(1, 1, 1.6);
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
  // Phase 13 + density pass: per-instance diffuse jitter (instanceColor) on
  // top of the four tints — stronger range (0.70-1.12 base, was 0.82-1.08)
  // plus a whisper of per-channel hue drift, so a block of façades no longer
  // reads as clones of the same slab at distance. Emissive windows are
  // untouched (instance colour only scales diffuse).
  facades.forEach((mat, i) => {
    if (byMat[i].length === 0) return; // instanced() would skip the add
    instanced(getBuildingGeometry(), mat, byMat[i], true);
    const im = group.children[group.children.length - 1] as THREE.InstancedMesh;
    byMat[i].forEach((_, k) => {
      const s = 0.70 + rnd() * 0.42;
      facadeJitterCol.setRGB(
        s * (0.96 + rnd() * 0.08),
        s * (0.98 + rnd() * 0.04),
        s * (1.00 + rnd() * 0.08),
      );
      im.setColorAt(k, facadeJitterCol);
    });
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
  });
  instanced(getBuildingGeometry(), trimMat, trim, false);
  instanced(getAntennaGeometry(), poleMat, antennas, false);
  instanced(getWaterTowerGeometry(), towerMat, towers, false);
  // Storefront bands: plain box geo (12 tris) instead of the AO-segmented
  // building box — the band is emissive, the base-AO gradient is meaningless.
  instanced(getSignGeometry(), storeMat, stores, false);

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
      const y = heightAt(x, z, def, lat, sm.bank);
      q.setFromAxisAngle(up, Math.atan2(sm.tx, sm.tz));
      scl.set(1, 1, 1);
      pos.set(x, y, z);
      poles.push(m.clone().compose(pos, q, scl));
      pos.set(x, y + 7, z);
      heads.push(m.clone().compose(pos, q, scl));
      pos.set(x, y + 0.02, z);
      pools.push(m.clone().compose(pos, q, scl));
      // wet-asphalt streak: inside the road edge, stretched along the tangent
      const slat = side * (def.roadWidth / 2 - 1.2);
      const sx2 = sm.x + sm.sx * slat;
      const sz2 = sm.z + sm.sz * slat;
      const sy = heightAt(sx2, sz2, def, slat, sm.bank);
      pos.set(sx2, sy + 0.02, sz2);
      scl.set(1, 1, 1);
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
    pos.set(nx, heightAt(nx, nz, def, nLat, 0) + 0.03, nz);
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
