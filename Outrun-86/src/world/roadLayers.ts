// src/world/roadLayers.ts — S26 (D14): multi-layer road texturing.
//
// The terrain-layer kit (S24/S25, terrainLayers.ts) blends ground textures by
// HEIGHT band; this is the road analogue — the same record/uniform discipline,
// but the band axis is the ARC LENGTH along the spine (metres of track), so a
// map can run concrete paving over a bridge section, gravel through a tunnel
// approach, etc., with soft blended edges and the same Perlin-style wobble.
//
//   1. the layer RECORD (RoadLayer) + normalize/parse discipline — fixed key
//      order, clamped + rounded values, catalog-validated texture id;
//   2. the road-texture CATALOG — the six SurfaceId tints as procedural
//      mottles (the ROAD_BASE recipe) plus the road-friendly scanned tiles
//      (the SAME baked ground tiles the terrain layers use — no new assets);
//   3. the SHARED UNIFORM HOLDER — track.ts's roadMaterial wraps its
//      onBeforeCompile to link these (the terrain.ts idiom); applyRoadLayers()
//      writes values, every road program reads them next frame.
//
// Blend inputs ride the ribbon UVs: uv.y spans the tile phase (v = s/length ×
// tileCount), so the arc length is uv.y × uRoadSPerV and the lateral metres
// are uv.x × uRoadWidth — no custom attributes, no extra draws. ROUGHNESS
// rides the packed NR tiles' alpha like the terrain layers; NORMAL relief is
// deliberately left to the base strip's normalMap (the ribbon is a flat
// banked plane — a layer TBN frame would fight the bake).
//
// Physics is untouched: wheel friction still reads the surface ZONES
// (def.surfaces t-ranges) — these layers are the visual layer only.
import * as THREE from 'three';
import { buildMottle, whiteTex } from './terrainLayers';

/** One layer record — plain JSON, fixed key order (the doc's serialize rule). */
export interface RoadLayer {
  /** Catalogue id (road:*). */
  texture: string;
  /** 0..1 — the blend weight ceiling inside the band. */
  opacity: number;
  /** Metres of arc length — the band's lower edge (0 = spine start). */
  sLow: number;
  /** Metres of arc length — the band's upper edge. */
  sHigh: number;
  /** 0..4 — smooth-noise wobble on the band edges (perlin-style), as a
   *  fraction of the FULL band width. Goal batch 5: the ceiling widened from
   *  1 to 4 ("variation should allow much higher values") — above 1 the edge
   *  wanders further than the band is wide, which is the point. */
  variation: number;
  /** Metres — how softly the opacity falls to 0 outside the range. */
  blend: number;
  /** Goal batch 5: the alpha mask, mirroring the terrain kit's noise mask
   *  (roads have no sea level, so hydrology is deliberately absent). */
  mask: 'none' | 'noise';
  /** 0..1 — the noise mask's patch scale: 0 ≈ 3 m cells, 1 ≈ 30 m. */
  maskScale: number;
  /** 0..1 — the noise mask's alpha gain: 0 = all black (masked out),
   *  1 = the full patchiness. */
  maskOpacity: number;
  /** Goal batch 10: the layer's texture SCALE — a multiplier on the shared
   *  6 m photo tile (0.25 = 24 m per tile, coarse; 4 = 1.5 m, fine grain).
   *  The shader divides the ribbon metres by 6 × scale per layer. */
  scale: number;
}

/** Goal batch 11 (operator: "the road doesn't have any texture that can be
 *  edited - but there's clearly a texture on it"): the BASE STRIP record —
 *  the generator's surface texture the ribbon carries under the painted
 *  layers. The kit's layers paint OVER the base strip, so a track whose doc
 *  lists no layers still shows its base texture with nothing to edit; this
 *  record makes that visible texture editable in place:
 *    scale  — tiling multiplier on the base strip's uv (grain size);
 *    relief — normalScale multiplier (bump strength);
 *    rough  — roughnessFactor multiplier (gloss).
 *  Neutral (all 1) = the shipped look; the doc serializer omits the record
 *  while it stays neutral (the roadLayers omit-when-empty discipline). */
export interface RoadBase {
  /** 0.25..4 — multiplier on the base strip's texture tiling. */
  scale: number;
  /** 0..2 — multiplier on the base normal map's strength. */
  relief: number;
  /** 0.1..2 — multiplier on the base roughness (higher = rougher). */
  rough: number;
}

export const ROAD_BASE_DEFAULT: RoadBase = { scale: 1, relief: 1, rough: 1 };

const rbClamp = (v: number, lo: number, hi: number, d: number): number =>
  isNum(v) ? Math.round(Math.min(hi, Math.max(lo, v)) * 100) / 100 : d;

/** Clamp + round one record into the canonical shape (fixed key order =
 *  serialised order, the layer discipline). */
export function normalizeRoadBase(raw: Partial<RoadBase>): RoadBase {
  return {
    scale: rbClamp(raw.scale as number, 0.25, 4, ROAD_BASE_DEFAULT.scale),
    relief: rbClamp(raw.relief as number, 0, 2, ROAD_BASE_DEFAULT.relief),
    rough: rbClamp(raw.rough as number, 0.1, 2, ROAD_BASE_DEFAULT.rough),
  };
}

/** Is the record at the shipped look? (the serializer omits it then.) */
export function isDefaultRoadBase(b: RoadBase): boolean {
  return b.scale === ROAD_BASE_DEFAULT.scale
    && b.relief === ROAD_BASE_DEFAULT.relief
    && b.rough === ROAD_BASE_DEFAULT.rough;
}

/** Defensive parse: absent/invalid = undefined (pre-batch-11 docs round-trip
 *  byte-stable; the serializer omits the neutral record anyway). */
export function parseRoadBase(raw: unknown): RoadBase | undefined {
  if (!isObj(raw)) return undefined;
  const b = normalizeRoadBase(raw as Partial<RoadBase>);
  return isDefaultRoadBase(b) ? undefined : b;
}

/** Goal batch 5: the mask mode id packed into the B uniform's y slot (the
 *  terrain kit's MASK_MODE, minus hydrology — a road ribbon has no datum). */
const MASK_MODE: Record<RoadLayer['mask'], number> = { none: 0, noise: 1 };

/** Hard cap — the shader's uniform arrays are sized to this.
 *  BUDGET (S26k, operator 2026-12-19: "the road disappears once in a while,
 *  when switching between tracks" — the WET road program on 16-unit GPUs):
 *  the wet reflect kit adds tReflect + tSsr + tPuddle (3) on top of map +
 *  normalMap + roughnessMap + the scene IBL (envMap + dfgLUT) + the shadow
 *  sampler (6) = 9 fixed units, so 9 + 2×cap ≤ 16 caps the layers at 3
 *  (wet lands at 15). The census gate (tools/probe-units.mjs) now runs per
 *  track — city/bay carry the wet kit. */
export const ROAD_LAYER_MAX = 3;

export interface RoadCatalogEntry {
  id: string;
  name: string;
  /** Representative sRGB tint (0..1) — the UI swatch + test luminance pick. */
  r: number;
  g: number;
  b: number;
  /** Optional real scanned albedo (public-relative path). */
  src?: string;
  /** Optional packed RGBA (RGB normal, A roughness — one sampler per layer). */
  nsrc?: string;
  /** 1 = the normal file is DirectX-oriented: the shader flips its G. */
  nflip?: 0 | 1;
}

const CATALOG: RoadCatalogEntry[] = [
  // The six SurfaceId tints (ROAD_BASE's sRGB hexes as floats) — procedural
  // mottles in the house recipe. CATALOG[0] is the default layer.
  { id: 'road:asphalt', name: 'Asphalt', r: 0.29, g: 0.31, b: 0.36 },
  { id: 'road:wet', name: 'Wet Asphalt', r: 0.20, g: 0.23, b: 0.28 },
  { id: 'road:gravel', name: 'Gravel', r: 0.42, g: 0.37, b: 0.30 },
  { id: 'road:dirt', name: 'Dirt', r: 0.43, g: 0.34, b: 0.24 },
  { id: 'road:snow', name: 'Snow', r: 0.53, g: 0.58, b: 0.63 },
  { id: 'road:ice', name: 'Ice', r: 0.46, g: 0.53, b: 0.60 },
  // Road-friendly scanned sets (CC0 Poly Haven / ambientCG — the SAME baked
  // 512² tiles the terrain layers use; library records under
  // C:\git\Assets\materials\<folder>).
  { id: 'road:asphalt_02', name: 'Asphalt 02 (scan)', r: 0.37, g: 0.37, b: 0.34, src: 'textures/ground/asphalt_02.jpg', nsrc: 'textures/ground/asphalt_02_nr.png' },
  { id: 'road:hex_concrete', name: 'Hex Concrete Paving', r: 0.69, g: 0.63, b: 0.54, src: 'textures/ground/hexagonal_concrete_paving.jpg', nsrc: 'textures/ground/hexagonal_concrete_paving_nr.png', nflip: 1 },
  { id: 'road:gravelly_sand', name: 'Gravelly Sand', r: 0.59, g: 0.45, b: 0.31, src: 'textures/ground/gravelly_sand.jpg', nsrc: 'textures/ground/gravelly_sand_nr.png', nflip: 1 },
  { id: 'road:coast_sand', name: 'Coast Sand', r: 0.53, g: 0.47, b: 0.37, src: 'textures/ground/coast_sand_01.jpg', nsrc: 'textures/ground/coast_sand_01_nr.png', nflip: 1 },
  { id: 'road:aerial_rocks', name: 'Aerial Rocks', r: 0.45, g: 0.38, b: 0.21, src: 'textures/ground/aerial_rocks_02.jpg', nsrc: 'textures/ground/aerial_rocks_02_nr.png', nflip: 1 },
  { id: 'road:snow_02', name: 'Snow 02 (scan)', r: 0.67, g: 0.67, b: 0.68, src: 'textures/ground/snow_02.jpg', nsrc: 'textures/ground/snow_02_nr.png', nflip: 1 },
];
const CATALOG_IDS = new Set(CATALOG.map((e) => e.id));

/** The catalogue (copies — callers never mutate the source list). */
export function roadCatalog(): RoadCatalogEntry[] {
  return CATALOG.map((e) => ({ ...e }));
}

// ── record discipline ───────────────────────────────────────────────────────

const r2 = (v: number): number => Math.round(v * 100) / 100;
const clamp = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, v));
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The longest spine the generator can emit (length knob max 4000) + slack —
 *  bands clamp into this so a stale doc never parks an edge past infinity. */
const S_RANGE: [number, number] = [-50, 4200];

/** Clamp + round + catalog-validate one record into the canonical shape.
 *  The KEY ORDER of the returned literal IS the serialised order — every
 *  write path (add/set/parse) routes through here, so save→load is
 *  byte-stable (the terrainLayers discipline). */
export function normalizeRoadLayer(raw: Partial<RoadLayer>): RoadLayer {
  const texture = isStr(raw.texture) && CATALOG_IDS.has(raw.texture)
    ? raw.texture : CATALOG[0].id;
  let sLow = isNum(raw.sLow) ? clamp(raw.sLow, ...S_RANGE) : 0;
  let sHigh = isNum(raw.sHigh) ? clamp(raw.sHigh, ...S_RANGE) : 150;
  if (sLow > sHigh) { const t = sLow; sLow = sHigh; sHigh = t; }
  const mask = raw.mask === 'noise' ? 'noise' : 'none';
  return {
    texture,
    opacity: isNum(raw.opacity) ? clamp(raw.opacity, 0, 1) : 1,
    sLow: r2(sLow),
    sHigh: r2(sHigh),
    variation: isNum(raw.variation) ? clamp(raw.variation, 0, 4) : 0,
    blend: isNum(raw.blend) ? clamp(raw.blend, 0, 50) : 2,
    // Goal batch 5: the terrain kit's mask trio (key order = serialised order).
    mask,
    maskScale: isNum(raw.maskScale) ? clamp(raw.maskScale, 0, 1) : 0.25,
    maskOpacity: isNum(raw.maskOpacity) ? clamp(raw.maskOpacity, 0, 1) : 1,
    // Goal batch 10: the per-layer texture scale (multiplier on the 6 m tile).
    scale: isNum(raw.scale) ? clamp(raw.scale, 0.25, 4) : 1,
  };
}

/** The Add button's default record: full opacity, a 0..150 m band at the
 *  spine start, no wobble, a soft 2 m edge. */
export function defaultRoadLayer(): RoadLayer {
  return normalizeRoadLayer({ texture: CATALOG[0].id, opacity: 1, sLow: 0, sHigh: 150 });
}

/** Defensive parse (mapDoc's discipline): a non-array or an all-invalid list
 *  is ABSENT (undefined) — pre-S26 docs round-trip byte-stable because the
 *  serializer omits the empty key. */
export function parseRoadLayers(raw: unknown): RoadLayer[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const layers = raw.filter(isObj).map((rec) => normalizeRoadLayer(rec as Partial<RoadLayer>));
  return layers.length ? layers.slice(0, ROAD_LAYER_MAX) : undefined;
}

// ── catalogue textures (lazy, seeded, shared) ───────────────────────────────

const texCache = new Map<string, THREE.Texture>();

function loadScannedRoad(
  id: string, src: string, colorSpace: THREE.ColorSpace,
  fallback: () => THREE.Texture,
): THREE.Texture {
  const tex = new THREE.TextureLoader().load(src, undefined, undefined, () => {
    const fb = fallback();
    texCache.set(id, fb);
    for (const arr of [roadLayerUniforms.albedo.value, roadLayerUniforms.nr.value]) {
      for (let i = 0; i < arr.length; i++) if (arr[i] === tex) arr[i] = fb;
    }
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = colorSpace;
  tex.anisotropy = 8;
  tex.userData.shared = true; // chunk teardown never disposes it
  return tex;
}

/** The layer's albedo texture (built or loaded on first use, shared after). */
export function roadLayerTexture(id: string): THREE.Texture {
  const hit = texCache.get(id);
  if (hit) return hit;
  const idx = Math.max(0, CATALOG.findIndex((e) => e.id === id));
  const entry = CATALOG[idx];
  const tex = entry.src
    ? loadScannedRoad(id, entry.src, THREE.SRGBColorSpace,
      () => buildMottle(entry.r, entry.g, entry.b, 0x520A + idx * 7919))
    : buildMottle(entry.r, entry.g, entry.b, 0x520A + idx * 7919);
  texCache.set(id, tex);
  return tex;
}

/** The layer's packed normal+rough (white placeholder when absent — the
 *  shader's count guard never samples unused slots). */
export function roadLayerNR(id: string): THREE.Texture {
  const key = `${id}|nr`;
  const hit = texCache.get(key);
  if (hit) return hit;
  const entry = CATALOG.find((e) => e.id === id);
  const tex = entry?.nsrc
    ? loadScannedRoad(key, entry.nsrc, THREE.NoColorSpace, () => whiteTex)
    : whiteTex;
  texCache.set(key, tex);
  return tex;
}

/** S26 test readout: has an entry's albedo (+ packed NR) settled? */
export function roadLayerMapsLoaded(id: string): { albedo: boolean; nr: boolean } {
  const entry = CATALOG.find((e) => e.id === id);
  if (!entry) return { albedo: false, nr: false };
  const settled = (key: string, src: string | undefined): boolean =>
    !src ? true : !!texCache.get(key)?.image;
  return {
    albedo: settled(id, entry.src),
    nr: settled(`${id}|nr`, entry.nsrc),
  };
}

// ── shared uniform holder (the terrainLayers idiom) ─────────────────────────

const v4 = (): THREE.Vector4 => new THREE.Vector4(0, 0, 0, 0);

export const roadLayerUniforms = {
  count: { value: 0 },
  albedo: { value: Array.from({ length: ROAD_LAYER_MAX }, (): THREE.Texture => whiteTex) },
  /** The packed normal+rough per layer (white placeholder slots). */
  nr: { value: Array.from({ length: ROAD_LAYER_MAX }, (): THREE.Texture => whiteTex) },
  /** x opacity · y sLow · z sHigh · w variation */
  a: { value: Array.from({ length: ROAD_LAYER_MAX }, v4) },
  /** x blend · y mask mode (0 none / 1 noise) · z normal G flip (1 = DirectX) · w spare */
  b: { value: Array.from({ length: ROAD_LAYER_MAX }, v4) },
  /** x maskScale · y maskOpacity · z texture-scale multiplier (goal batch 10)
   *  · w spare — the terrain kit's c packing. A uniform vec4 array costs no
   *  texture unit, so the 16-unit fragment budget (ROAD_LAYER_MAX's cap) is
   *  untouched. */
  c: { value: Array.from({ length: ROAD_LAYER_MAX }, v4) },
  /** Metres of arc length per ribbon-uv.y unit (length / tileCount). */
  sPerV: { value: 24 },
  /** Ribbon width in metres (uv.x spans it). */
  width: { value: 12 },
  /** Metres of scan per layer tile (the ROAD_PHOTO_M recipe). */
  tileM: { value: 6 },
  /** Goal batch 9 (BACKLOG: "all road textures react to rain and snow"):
   *  x = rain 0..1, y = snow 0..1 — the ramped weather intensities main.ts
   *  writes per frame. The shader-side weather term tints/roughens EVERY road
   *  material (base strip + painted layers) with them. Uniform vec2 — zero
   *  texture samplers, the 16-unit fragment budget is untouched. */
  wx: { value: new THREE.Vector2(0, 0) },
  /** Goal batch 10: the material-intensity knobs — x gloss·dry, y gloss·wet,
   *  z diffuse·dry, w diffuse·wet (bump rides normalScale on the CPU side).
   *  main.ts writes these from the saved settings; the shader blends dry→wet
   *  by the live rain level (gWRain), so a dry ribbon never wears the wet
   *  numbers. Gloss divides roughness (higher = glossier); diffuse multiplies
   *  the albedo. Neutral = 1. */
  mat: { value: new THREE.Vector4(1, 1, 1, 1) },
  /** Goal batch 11: the BASE STRIP knobs (the doc's roadBase record) —
   *  tiling multiplier (the shader scales the base uv varyings) and the
   *  roughness multiplier. Relief rides normalScale on the CPU side
   *  (track.ts setRoadBaseRelief); baseRelief echoes the applied multiplier
   *  for the readouts (never sampled). Floats/vec — zero samplers, the
   *  16-unit fragment budget is untouched. */
  baseScale: { value: 1 },
  baseRough: { value: 1 },
  baseRelief: { value: 1 },
};

/** Write the doc's base-strip record into the shared uniforms + echo the
 *  relief for the readouts. The relief's normalScale walk lives in
 *  track.ts (setRoadBaseRelief) — main.ts mirrors both on every doc mutation
 *  and swap, the same contract as applyRoadLayers. */
export function applyRoadBase(base: RoadBase): void {
  roadLayerUniforms.baseScale.value = base.scale;
  roadLayerUniforms.baseRough.value = base.rough;
  roadLayerUniforms.baseRelief.value = base.relief;
}

/** Write one layer list into the shared uniforms — every linked road program
 *  reads the new values on the next frame; no material rebuild. */
export function applyRoadLayers(layers: RoadLayer[]): void {
  const n = Math.min(layers.length, ROAD_LAYER_MAX);
  for (let i = 0; i < ROAD_LAYER_MAX; i++) {
    const l = i < n ? layers[i] : null;
    const entry = l ? CATALOG.find((e) => e.id === l.texture) : null;
    roadLayerUniforms.albedo.value[i] = l ? roadLayerTexture(l.texture) : whiteTex;
    roadLayerUniforms.nr.value[i] = l ? roadLayerNR(l.texture) : whiteTex;
    if (l) {
      roadLayerUniforms.a.value[i].set(l.opacity, l.sLow, l.sHigh, l.variation);
      roadLayerUniforms.b.value[i].set(l.blend, MASK_MODE[l.mask], entry?.nflip ?? 0, 0);
      // Goal batch 10: C.z carries the per-layer texture-scale multiplier.
      roadLayerUniforms.c.value[i].set(l.maskScale, l.maskOpacity, l.scale, 0);
    } else {
      roadLayerUniforms.a.value[i].set(0, 0, 0, 0);
      roadLayerUniforms.b.value[i].set(0, 0, 0, 0);
      roadLayerUniforms.c.value[i].set(0, 0, 0, 0);
    }
  }
  roadLayerUniforms.count.value = n;
}

/** Per-world-build scale: the ribbon v spans tileCount tiles over the whole
 *  spine (buildRoadChunk), so metres-per-v = length / tileCount. main.ts
 *  calls this in rebuildWorld (the setTerrainModel pattern). */
export function setRoadLayerScale(spineLength: number, roadWidth: number): void {
  const tileCount = Math.max(1, Math.round(spineLength / 24));
  roadLayerUniforms.sPerV.value = spineLength / tileCount;
  roadLayerUniforms.width.value = roadWidth;
}
