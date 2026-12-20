// src/edit/mapDoc.ts — the map document model (build plan S4; plan §5 format,
// §3.12 save/load mechanics, §3.4 starter factory). Pure logic — no scene
// changes, no DOM beyond localStorage.
//
// Slug rule (§3.12): slug = lowercased meta.name mapped to [a-z0-9-_]
// (runs of other characters collapse to a single '-', trimmed, capped 32);
// a slug colliding with a built-in id (city, nordic, drag, …) or another
// taken slug gets -2, -3, … counter suffixes (the suffix keeps the total
// ≤ 32 chars). The slug is ALWAYS derived from the name + the taken set —
// a file's own meta.slug is never trusted (parse re-derives it).
//
// Self-exclusion: a slot carrying the incoming doc's name (case-insensitive)
// is the doc's OWN slot — re-saving updates it, it never counts as a
// collision, and findDuplicateName skips it (duplicate rejection is about
// OTHER slugs claiming the same name). Callers compute the taken set with
// this rule (main.ts loadDoc); loadSlots applies the same per entry.
import { TRACKS } from '../world/trackDef';
import type { SurfaceId, TrackDef } from '../world/trackDef';
import type { KitPiece, Crossing } from '../world/roadCrossings';
import type { MoodId } from '../render/sky';
import { emptyDressingEdits, type DressingMoved, type DressingEdits } from '../world/dressing';
import {
  normalizeKnobs, type FieldKnobs, type TerrainMode,
} from '../world/fieldTerrain'; // S17 (D1/D2): terrain model + field knobs
import {
  clampKnobs, DEFAULT_GEN_KNOBS, type GeneratorKnobs,
} from '../world/roadGenerator'; // S20 (D7): the road generator's knob set
import {
  parseTextureLayers, type TextureLayer,
} from '../world/terrainLayers'; // S24 (D13): the ground-texture layer list
import {
  parseRoadLayers, parseRoadBase, isDefaultRoadBase, type RoadLayer, type RoadBase,
} from '../world/roadLayers'; // S26 (D14): the road-texture layer list (arc-length bands); goal batch 11: the base-strip record
import {
  parseSceneryStyles, type SceneryStyleBand,
} from '../world/sceneryStyles'; // Goal batch 6: the scenery style band list (arc-length + optional elevation slices)

export const MAP_FORMAT = 'outrun86.map';
export const MAP_VERSION = 1;
export const SLOTS_KEY = 'outrun86:editmaps:v1';
/** S26: viaduct deck + pillar variations (doc vocabulary — world/viaduct.ts
 *  imports the types; absent doc fields mean the defaults). */
export type ViaductDeckStyle = 'slab' | 'girder' | 'rail';
export type PillarStyle = 'box' | 'round' | 'taper' | 'twin';
export const VIADUCT_STYLES: readonly ViaductDeckStyle[] = ['slab', 'girder', 'rail'];
export const PILLAR_STYLES: readonly PillarStyle[] = ['box', 'round', 'taper', 'twin'];
export const PILLAR_SPACING_DEFAULT = 24;

const SURFACE_IDS: SurfaceId[] = ['asphalt', 'wet', 'gravel', 'dirt', 'snow', 'ice'];
const MOOD_IDS: MoodId[] = ['night', 'sunset', 'overcast', 'twilight', 'day'];
const NORMALS = ['up', 'terrain', 'default'] as const;

export type ItemNormal = (typeof NORMALS)[number];
export type VehicleType = 'city' | 'countryside';

/** §3.6 placed-item record: plain JSON, no scene graphs cross the boundary. */
export interface ItemRecord {
  id: string;
  catalog: string;
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
  normal: ItemNormal;
  snapTerrain: boolean;
  settings: Record<string, unknown>;
  /** Expansion plan S13 (D4): physics-body override. undefined = the
   *  catalog default (itemCatalog.colliderDefault); true/false forces the
   *  body on/off for THIS item. Serialised only when present — old docs
   *  round-trip byte-stable (no key appears that wasn't set). */
  collider?: boolean;
}

/** Full plain TrackDef as JSON (§5): every field, optional fields only when
 *  present, no functions. Key order here is insertion order; serialize()
 *  rebuilds the canonical order regardless. */
export interface TrackDefJson {
  id: string;
  name: string;
  seed: number;
  mood: MoodId | string;
  points: [number, number][];
  /** Goal batch 7 (operator 2026-12-20): per-control-point Y offsets (m) —
   *  ctrl+left-click drags a node handle vertically, and the offsets ride a
   *  Catmull-Rom spline over the control points on top of the elevation
   *  harmonics (TrackSpine). Same length as `points`; absent/all-zero = the
   *  spine is the plain harmonic field (byte-identical). */
  elevs?: number[];
  sampleSpacing: number;
  chunkLength: number;
  closed: boolean;
  lanes: number;
  spawnIndex: number;
  runLength?: number;
  vegInnerLat?: number;
  roadWidth: number;
  terrainHalfWidth: number;
  corridorHalf: number;
  bankK: number;
  maxBank: number;
  pinesPerChunk: number;
  rocksPerChunk: number;
  terrainAmp?: number;
  elevAmp?: number;
  surfaces: { t0: number; t1: number; surface: SurfaceId | string }[];
}

export interface MapDoc {
  format: string;
  version: number;
  meta: { name: string; slug: string; title: string; subtitle: string };
  track: TrackDefJson;
  items: ItemRecord[];
  /** S15 (D5): deltas over the procedural scatter (removed keys + moved
   *  transforms). Empty = scatter identical to the seed. */
  dressingEdits: DressingEdits;
  /** S17 (D1/D2): the terrain model — 'strip' (ribbon extrusion along the
   *  spline, the legacy path) or 'field' (world-space height sampler) + the
   *  field knob set. S18's sculpt PNG dataURL rides this block. S19 (D3):
   *  groundGap — metres of road-to-ground separation (0 = inert; ≤ 0.5 grades
   *  the terrain to the road; above, a viaduct deck + pillars). */
  terrain: {
    mode: TerrainMode; knobs: FieldKnobs; sculpt?: string; groundGap?: number;
    /** S26: the viaduct deck + pillar variations and their spacing (absent =
     *  the defaults: slab deck, box pillars, 24 m). */
    viaductStyle?: ViaductDeckStyle; pillarStyle?: PillarStyle; pillarSpacing?: number;
  };
  /** S24 (D13): the ground-texture layer list — empty/absent = base tint
    *  only (pre-S24 docs round-trip byte-stable: the serializer omits the
    *  key when the list is empty, and parse maps a missing/garbage list to
    *  absent). Every record is normalizeLayer-shaped (fixed key order). */
  textureLayers?: TextureLayer[];
  /** S26 (D14): the road-texture layer list — the terrain-layer kit's road
   *  analogue, but the band axis is the ARC LENGTH along the spine (metres of
   *  track), not height. Same omit-when-empty discipline: absent/empty = no
   *  road layers (pre-S26 docs round-trip byte-stable). */
  roadLayers?: RoadLayer[];
  /** Goal batch 11: the BASE STRIP record — the generator's surface texture
   *  under the painted layers, editable in place (scale / relief / rough).
   *  Same omit-when-neutral discipline: absent (or serializer-omitted at the
   *  shipped look) = the base strip keeps its recipe. */
  roadBase?: RoadBase;
  /** Goal batch 6: the scenery style band list — each band dresses a slice of
   *  the track (arc-length metres + optional elevation metres) in a scenery
   *  style (vegetation belt + roadside dressing family). Same omit-when-empty
   *  discipline: absent/empty = no style bands (pre-batch-6 docs round-trip
   *  byte-stable). Every record is normalizeSceneryStyleBand-shaped. */
  sceneryStyles?: SceneryStyleBand[];
  /** S20 (D7): the road generator's knobs — present = the spine came from
   *  the generator (the track block carries the generated def's points).
   *  Absent = the built-in track def untouched (pre-S20 docs round-trip). */
  road?: GeneratorKnobs;
  /** D8 (hybrid spline↔modular): placed modular kit pieces that coexist with
    *  the spline spine. Empty/absent = pure spline (pre-D8 docs round-trip
    *  byte-stable: the serializer omits the key when the list is empty). */
  kitPieces?: KitPiece[];
  /** D8 (procedural crossings): snap-to-edge auto-created crosses. Same
    *  omit-when-empty discipline as kitPieces. */
  crossings?: Crossing[];
  mapSettings: {
    /** Empty modes/weather arrays = no restriction (all allowed); the title
     *  gating (S10) and applyWeather surgery interpret them. */
    traffic: { enabled: boolean; density: number; variation: number; types: VehicleType[] };
    modes: string[];
    weather: string[];
  };
  graphics: Record<string, number | boolean>;
}

export type ParseResult = { ok: true; doc: MapDoc } | { ok: false; error: string };

// ── helpers ────────────────────────────────────────────────────────────────

const r2 = (v: number): number => Math.round(v * 100) / 100; // §3.12 size note

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';

/** S17 (D1): the default terrain block — strip model (the legacy path),
 *  default field knobs. Both doc factories route through here. */
export function defaultTerrain(): MapDoc['terrain'] {
  return { mode: 'strip', knobs: normalizeKnobs({}) };
}
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const vec3 = (v: unknown, d: [number, number, number]): [number, number, number] =>
  Array.isArray(v) && v.length === 3 && v.every(isNum)
    ? [v[0], v[1], v[2]]
    : d;

export function defaultMapSettings(): MapDoc['mapSettings'] {
  return {
    traffic: { enabled: true, density: 0.6, variation: 0.5, types: ['city', 'countryside'] },
    modes: [],
    weather: [],
  };
}

/** Slug rule (§3.12): lowercase → [a-z0-9-_], collapse/trim '-', cap 32,
 *  collision → -2, -3, … suffix (total stays ≤ 32). */
export function slugify(name: string, taken: Set<string>): string {
  let base = name.toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/g, '');
  if (base === '') base = 'map';
  let candidate = base;
  for (let n = 2; taken.has(candidate); n++) {
    const suffix = `-${n}`;
    candidate = base.slice(0, 32 - suffix.length) + suffix;
  }
  return candidate;
}

// ── track (de)serialisation ────────────────────────────────────────────────

/** Canonical key order (§5 comment): required fields first, optionals in
 *  their §5 slot, surfaces last. Optional keys appear only when present. */
function trackToJson(t: TrackDefJson): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: t.id,
    name: t.name,
    seed: r2(t.seed),
    mood: t.mood,
    points: t.points.map((p) => [r2(p[0]), r2(p[1])]),
    sampleSpacing: r2(t.sampleSpacing),
    chunkLength: r2(t.chunkLength),
    closed: t.closed,
    lanes: t.lanes,
    spawnIndex: t.spawnIndex,
    roadWidth: r2(t.roadWidth),
    terrainHalfWidth: r2(t.terrainHalfWidth),
    corridorHalf: r2(t.corridorHalf),
    bankK: r2(t.bankK),
    maxBank: r2(t.maxBank),
    pinesPerChunk: t.pinesPerChunk,
    rocksPerChunk: t.rocksPerChunk,
  };
  if (t.runLength !== undefined) out.runLength = r2(t.runLength);
  if (t.terrainAmp !== undefined) out.terrainAmp = r2(t.terrainAmp);
  if (t.elevAmp !== undefined) out.elevAmp = r2(t.elevAmp);
  if (t.vegInnerLat !== undefined) out.vegInnerLat = r2(t.vegInnerLat);
  // Goal batch 7: the per-point Y offsets — omit-when-empty (absent, all
  // zero, or a length mismatch all serialize to no key), r2 grain.
  const elevs = normalizeElevs(t.elevs, t.points.length);
  if (elevs !== undefined) out.elevs = elevs;
  out.surfaces = t.surfaces.map((s) => ({ t0: r2(s.t0), t1: r2(s.t1), surface: s.surface }));
  return out;
}

/** Goal batch 7: the elevs discipline — a valid list is finite numbers with
 *  one entry per control point; anything else (absent, all-zero AFTER the
 *  r2 grain, wrong length, non-finite entry) normalizes to undefined so the
 *  serializer omits the key and the spine keeps the plain harmonic field.
 *  Rounding BEFORE the empty check keeps save→load→save byte-stable: a list
 *  of sub-grain values serializes to the omitted key, never to a zero list
 *  that would re-serialize differently. */
export function normalizeElevs(elevs: number[] | undefined, pointCount: number): number[] | undefined {
  if (!elevs || !Array.isArray(elevs) || elevs.length !== pointCount) return undefined;
  if (!elevs.every(isNum)) return undefined;
  const rounded = elevs.map((y) => r2(y));
  if (rounded.every((y) => y === 0)) return undefined;
  return rounded;
}

export function trackToDocDef(def: TrackDef): TrackDefJson {
  const j: TrackDefJson = {
    id: def.id,
    name: def.name,
    seed: def.seed,
    mood: def.mood,
    points: def.points.map(([x, z]) => [x, z] as [number, number]),
    sampleSpacing: def.sampleSpacing,
    chunkLength: def.chunkLength,
    closed: def.closed,
    lanes: def.lanes,
    spawnIndex: def.spawnIndex,
    roadWidth: def.roadWidth,
    terrainHalfWidth: def.terrainHalfWidth,
    corridorHalf: def.corridorHalf,
    bankK: def.bankK,
    maxBank: def.maxBank,
    pinesPerChunk: def.pinesPerChunk,
    rocksPerChunk: def.rocksPerChunk,
    surfaces: def.surfaces.map((s) => ({ t0: s.t0, t1: s.t1, surface: s.surface })),
  };
  if (def.runLength !== undefined) j.runLength = def.runLength;
  if (def.vegInnerLat !== undefined) j.vegInnerLat = def.vegInnerLat;
  if (def.terrainAmp !== undefined) j.terrainAmp = def.terrainAmp;
  if (def.elevAmp !== undefined) j.elevAmp = def.elevAmp;
  if (def.elevs !== undefined) j.elevs = def.elevs;
  return j;
}

/** JSON → TrackDef. parse() has already validated field-by-field; this cast
 *  re-narrows the string unions. Later steps (track application) use it. */
export function docDefToTrack(j: TrackDefJson): TrackDef {
  const t: TrackDef = {
    id: j.id,
    name: j.name,
    seed: j.seed,
    mood: j.mood as MoodId,
    points: j.points.map(([x, z]) => [x, z] as [number, number]),
    sampleSpacing: j.sampleSpacing,
    chunkLength: j.chunkLength,
    closed: j.closed,
    lanes: j.lanes,
    spawnIndex: j.spawnIndex,
    roadWidth: j.roadWidth,
    terrainHalfWidth: j.terrainHalfWidth,
    corridorHalf: j.corridorHalf,
    bankK: j.bankK,
    maxBank: j.maxBank,
    pinesPerChunk: j.pinesPerChunk,
    rocksPerChunk: j.rocksPerChunk,
    surfaces: j.surfaces.map((s) => ({ t0: s.t0, t1: s.t1, surface: s.surface as SurfaceId })),
  };
  if (j.runLength !== undefined) t.runLength = j.runLength;
  if (j.vegInnerLat !== undefined) t.vegInnerLat = j.vegInnerLat;
  if (j.terrainAmp !== undefined) t.terrainAmp = j.terrainAmp;
  if (j.elevAmp !== undefined) t.elevAmp = j.elevAmp;
  if (j.elevs !== undefined) t.elevs = j.elevs;
  return t;
}

// ── serialisation ──────────────────────────────────────────────────────────

export function serialize(doc: MapDoc): string {
  const gfx: Record<string, number | boolean> = {};
  for (const [k, v] of Object.entries(doc.graphics)) {
    gfx[k] = typeof v === 'number' ? r2(v) : v;
  }
  return JSON.stringify({
    format: MAP_FORMAT,
    version: MAP_VERSION,
    meta: {
      name: doc.meta.name,
      slug: doc.meta.slug,
      title: doc.meta.title,
      subtitle: doc.meta.subtitle,
    },
    track: trackToJson(doc.track),
    items: doc.items.map((it) => ({
      id: it.id,
      catalog: it.catalog,
      position: it.position.map(r2),
      rotation: it.rotation.map(r2),
      scale: it.scale.map(r2),
      normal: it.normal,
      snapTerrain: it.snapTerrain,
      settings: it.settings,
      // S13 (D4): the override key appears only when set — trailing, so the
      // byte-stable order of unset records is untouched.
      ...(typeof it.collider === 'boolean' ? { collider: it.collider } : {}),
    })),
    dressingEdits: {
      removed: [...doc.dressingEdits.removed],
      moved: doc.dressingEdits.moved.map((m) => ({
        key: m.key,
        ...(m.position
          ? { position: [r2(m.position[0]), r2(m.position[1]), r2(m.position[2])] as [number, number, number] }
          : {}),
        ...(m.rotY !== undefined ? { rotY: m.rotY } : {}),
      })),
    },
    // S17 (D1/D2): normalized knobs, fixed key order — byte-stable.
    // S18 (D2): the sculpt PNG dataURL passes through VERBATIM (byte-identical
    // round-trip — the encode is deterministic, so save→load returns the same
    // string). Absent = no sculpt (pre-S18 docs round-trip clean).
    terrain: {
      mode: doc.terrain.mode === 'field' ? 'field' : 'strip',
      knobs: normalizeKnobs(doc.terrain.knobs),
      ...(doc.terrain.sculpt ? { sculpt: doc.terrain.sculpt } : {}),
      // S19 (D3): the gap rides the block clamped + rounded (byte-stable);
      // absent = 0 (pre-S19 docs round-trip clean).
      ...(doc.terrain.groundGap !== undefined
        ? { groundGap: r2(Math.min(20, Math.max(0, doc.terrain.groundGap))) } : {}),
      ...(doc.terrain.viaductStyle ? { viaductStyle: doc.terrain.viaductStyle } : {}),
      ...(doc.terrain.pillarStyle ? { pillarStyle: doc.terrain.pillarStyle } : {}),
      ...(doc.terrain.pillarSpacing !== undefined
        ? { pillarSpacing: r2(Math.min(60, Math.max(8, doc.terrain.pillarSpacing))) } : {}),
    },
    // S24 (D13): the layer list serializes only when non-empty — the
    // records are already normalizeLayer-shaped (every write path routes
    // through it), so the key order is the canonical one and save→load is
    // byte-stable. Absent/empty = pre-S24 docs round-trip clean.
    ...(doc.textureLayers && doc.textureLayers.length
      ? { textureLayers: doc.textureLayers } : {}),
    // S26 (D14): same omit-when-empty discipline; records are already
    // normalizeRoadLayer-shaped, so the key order is canonical.
    ...(doc.roadLayers && doc.roadLayers.length
      ? { roadLayers: doc.roadLayers } : {}),
    // Goal batch 11: the base-strip record omits at the shipped look — a doc
    // that never touched the base strip round-trips byte-stable.
    ...(doc.roadBase && !isDefaultRoadBase(doc.roadBase)
      ? { roadBase: doc.roadBase } : {}),
    // Goal batch 6: same omit-when-empty discipline; records are already
    // normalizeSceneryStyleBand-shaped, so the key order is canonical.
    ...(doc.sceneryStyles && doc.sceneryStyles.length
      ? { sceneryStyles: doc.sceneryStyles } : {}),
    // S20 (D7): the generator knobs serialize through clampKnobs — a fixed
    // key order + clamped values, so save→load is byte-stable.
    ...(doc.road ? { road: clampKnobs(doc.road) } : {}),
    // D8: hybrid kit pieces + procedural crossings serialize only when
    // non-empty, with a fixed key order + rounded values — byte-stable, and
    // pre-D8 docs (no keys) round-trip clean.
    ...(doc.kitPieces && doc.kitPieces.length
      ? {
        kitPieces: doc.kitPieces.map((p) => ({
          kind: p.kind, k: p.k, x: r2(p.x), z: r2(p.z), yawDeg: r2(p.yawDeg),
        })),
      } : {}),
    ...(doc.crossings && doc.crossings.length
      ? {
        crossings: doc.crossings.map((c) => ({ x: r2(c.x), z: r2(c.z), rotDeg: r2(c.rotDeg) })),
      } : {}),
    mapSettings: {
      traffic: {
        enabled: doc.mapSettings.traffic.enabled,
        density: r2(doc.mapSettings.traffic.density),
        variation: r2(doc.mapSettings.traffic.variation),
        types: [...doc.mapSettings.traffic.types],
      },
      modes: [...doc.mapSettings.modes],
      weather: [...doc.mapSettings.weather],
    },
    graphics: gfx,
  });
}

// ── defensive parsing (save.ts discipline: try/catch, per-field checks,
//    unknown fields ignored) ────────────────────────────────────────────────

function parseTrack(raw: unknown): { ok: true; track: TrackDefJson } | { ok: false; error: string } {
  if (!isObj(raw)) return { ok: false, error: "track: missing object" };
  const err = (field: string, what: string): { ok: false; error: string } =>
    ({ ok: false, error: `track.${field}: ${what}` });
  if (!isStr(raw.id) || raw.id === '') return err('id', 'must be a non-empty string');
  if (!isStr(raw.name)) return err('name', 'must be a string');
  if (!isNum(raw.seed)) return err('seed', 'must be a finite number');
  if (!isStr(raw.mood) || !(MOOD_IDS as string[]).includes(raw.mood)) {
    return err('mood', `must be one of ${MOOD_IDS.join('|')}`);
  }
  if (!Array.isArray(raw.points) || raw.points.length < 2 ||
      !raw.points.every((p) => Array.isArray(p) && p.length === 2 && p.every(isNum))) {
    return err('points', 'must be ≥ 2 [x, z] number pairs');
  }
  const numField = (field: string): number | null =>
    isNum(raw[field]) ? (raw[field] as number) : null;
  const required: [string, number | null][] = [
    ['sampleSpacing', numField('sampleSpacing')],
    ['chunkLength', numField('chunkLength')],
    ['lanes', numField('lanes')],
    ['spawnIndex', numField('spawnIndex')],
    ['roadWidth', numField('roadWidth')],
    ['terrainHalfWidth', numField('terrainHalfWidth')],
    ['corridorHalf', numField('corridorHalf')],
    ['bankK', numField('bankK')],
    ['maxBank', numField('maxBank')],
    ['pinesPerChunk', numField('pinesPerChunk')],
    ['rocksPerChunk', numField('rocksPerChunk')],
  ];
  for (const [field, v] of required) if (v === null) return err(field, 'must be a finite number');
  if (typeof raw.closed !== 'boolean') return err('closed', 'must be a boolean');
  if (!Array.isArray(raw.surfaces)) return err('surfaces', 'must be an array');
  for (const s of raw.surfaces) {
    if (!isObj(s) || !isNum(s.t0) || !isNum(s.t1) ||
        !isStr(s.surface) || !(SURFACE_IDS as string[]).includes(s.surface)) {
      return err('surfaces', 'entries need finite t0/t1 and a known surface id');
    }
  }
  // Optional numeric fields: present → must be finite; absent → omitted.
  for (const field of ['runLength', 'vegInnerLat', 'terrainAmp', 'elevAmp']) {
    if (raw[field] !== undefined && !isNum(raw[field])) return err(field, 'must be a finite number');
  }
  const v = (field: string): number => raw[field] as number;
  const track: TrackDefJson = {
    id: raw.id,
    name: raw.name,
    seed: v('seed'),
    mood: raw.mood as MoodId,
    points: (raw.points as [number, number][]).map(([x, z]) => [x, z] as [number, number]),
    sampleSpacing: v('sampleSpacing'),
    chunkLength: v('chunkLength'),
    closed: raw.closed as boolean,
    lanes: v('lanes'),
    spawnIndex: v('spawnIndex'),
    roadWidth: v('roadWidth'),
    terrainHalfWidth: v('terrainHalfWidth'),
    corridorHalf: v('corridorHalf'),
    bankK: v('bankK'),
    maxBank: v('maxBank'),
    pinesPerChunk: v('pinesPerChunk'),
    rocksPerChunk: v('rocksPerChunk'),
    surfaces: (raw.surfaces as { t0: number; t1: number; surface: SurfaceId }[])
      .map((s) => ({ t0: s.t0, t1: s.t1, surface: s.surface })),
  };
  for (const field of ['runLength', 'vegInnerLat', 'terrainAmp', 'elevAmp'] as const) {
    if (isNum(raw[field])) track[field] = raw[field] as number;
  }
  // Goal batch 7: the per-point Y offsets — lenient (one corrupt list must
  // not kill the map): garbage/length-mismatch/all-zero parses to absent.
  const elevs = normalizeElevs(
    Array.isArray(raw.elevs) ? (raw.elevs as number[]) : undefined,
    track.points.length,
  );
  if (elevs !== undefined) track.elevs = elevs;
  return { ok: true, track };
}

function parseItems(raw: unknown): ItemRecord[] {
  // Lenient per item: one corrupt record must not kill a 2000-item map —
  // invalid entries are skipped (serialize-side round-trips stay exact for
  // every valid item).
  if (!Array.isArray(raw)) return [];
  const out: ItemRecord[] = [];
  for (const it of raw) {
    if (!isObj(it) || !isStr(it.id) || it.id === '' || !isStr(it.catalog)) continue;
    const normal = isStr(it.normal) && (NORMALS as readonly string[]).includes(it.normal)
      ? (it.normal as ItemNormal)
      : 'up';
    const rec: ItemRecord = {
      id: it.id,
      catalog: it.catalog,
      position: vec3(it.position, [0, 0, 0]),
      rotation: vec3(it.rotation, [0, 0, 0]),
      scale: vec3(it.scale, [1, 1, 1]),
      normal,
      snapTerrain: typeof it.snapTerrain === 'boolean' ? it.snapTerrain : true,
      settings: isObj(it.settings) ? { ...it.settings } : {},
    };
    // S13 (D4): unknown/absent collider → undefined (catalog default governs).
    if (typeof it.collider === 'boolean') rec.collider = it.collider;
    out.push(rec);
  }
  return out;
}

function parseMapSettings(raw: unknown): MapDoc['mapSettings'] {
  const d = defaultMapSettings();
  if (!isObj(raw)) return d;
  const t = isObj(raw.traffic) ? raw.traffic : {};
  const types = Array.isArray(t.types)
    ? (t.types as unknown[]).filter((x): x is VehicleType => x === 'city' || x === 'countryside')
    : [];
  return {
    traffic: {
      enabled: typeof t.enabled === 'boolean' ? t.enabled : d.traffic.enabled,
      density: isNum(t.density) ? Math.min(1, Math.max(0, t.density)) : d.traffic.density,
      variation: isNum(t.variation) ? Math.min(1, Math.max(0, t.variation)) : d.traffic.variation,
      types: types.length > 0 ? types : d.traffic.types,
    },
    modes: Array.isArray(raw.modes) ? (raw.modes as unknown[]).filter(isStr) : [],
    weather: Array.isArray(raw.weather) ? (raw.weather as unknown[]).filter(isStr) : [],
  };
}

function parseGraphics(raw: unknown): Record<string, number | boolean> {
  if (!isObj(raw)) return {};
  const out: Record<string, number | boolean> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (isNum(v) || typeof v === 'boolean') out[k] = v;
  }
  return out;
}

/** D8: defensive kit-piece list. Absent/garbage/empty → undefined (the
 *  serializer re-omits the key, so pre-D8 docs stay byte-stable). Invalid
 *  entries are skipped, like items. */
function parseKitPieces(raw: unknown): KitPiece[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: KitPiece[] = [];
  for (const p of raw) {
    if (!isObj(p)) continue;
    const kind = p.kind === 'corner' ? 'corner' : p.kind === 'straight' ? 'straight' : null;
    if (!kind || !isNum(p.x) || !isNum(p.z) || !isNum(p.yawDeg)) continue;
    const k = isNum(p.k) ? Math.max(0, Math.min(3, Math.round(p.k))) : 0;
    out.push({ kind, k, x: p.x, z: p.z, yawDeg: p.yawDeg });
  }
  return out.length ? out : undefined;
}

/** D8: defensive crossing list (same omit-when-empty discipline). */
function parseCrossings(raw: unknown): Crossing[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: Crossing[] = [];
  for (const c of raw) {
    if (!isObj(c) || !isNum(c.x) || !isNum(c.z) || !isNum(c.rotDeg)) continue;
    out.push({ x: c.x, z: c.z, rotDeg: c.rotDeg });
  }
  return out.length ? out : undefined;
}

/** Parse + validate a map document. `takenSlugs` = built-in ids + known slot
 *  keys (minus the doc's own slot — caller computes; see header). The slug is
 *  re-derived from meta.name; a file's meta.slug is ignored. */
export function parse(json: string, takenSlugs: Set<string>): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { ok: false, error: 'invalid JSON' };
  }
  if (!isObj(raw)) return { ok: false, error: 'map document is not an object' };
  if (raw.format !== MAP_FORMAT) {
    return { ok: false, error: `not an outrun86 map document (format: ${String(raw.format)})` };
  }
  if (raw.version !== MAP_VERSION) {
    return isNum(raw.version) && raw.version > MAP_VERSION
      ? { ok: false, error: 'future format: this map was saved by a newer game version' }
      : { ok: false, error: `unsupported map version ${String(raw.version)}` };
  }
  if (!isObj(raw.meta) || !isStr(raw.meta.name) || raw.meta.name.trim() === '') {
    return { ok: false, error: 'meta.name: must be a non-empty string' };
  }
  const trackRes = parseTrack(raw.track);
  if (!trackRes.ok) return trackRes;
  const doc: MapDoc = {
    format: MAP_FORMAT,
    version: MAP_VERSION,
    meta: {
      name: raw.meta.name,
      slug: slugify(raw.meta.name, takenSlugs), // §3.12: always derived, never trusted
      title: isStr(raw.meta.title) ? raw.meta.title : '',
      subtitle: isStr(raw.meta.subtitle) ? raw.meta.subtitle : '',
    },
    track: trackRes.track,
    items: parseItems(raw.items),
    dressingEdits: parseDressingEdits(raw.dressingEdits),
    terrain: parseTerrain(raw.terrain),
    textureLayers: parseTextureLayers(raw.textureLayers),
    roadLayers: parseRoadLayers(raw.roadLayers),
    roadBase: parseRoadBase(raw.roadBase),
    sceneryStyles: parseSceneryStyles(raw.sceneryStyles),
    road: parseRoad(raw.road),
    kitPieces: parseKitPieces(raw.kitPieces),
    crossings: parseCrossings(raw.crossings),
    mapSettings: parseMapSettings(raw.mapSettings),
    graphics: parseGraphics(raw.graphics),
  };
  return { ok: true, doc };
}

/** S17 (D1/D2): defensive terrain block — a missing/garbage field falls back
 *  to the strip model with default knobs (docs saved before S17 round-trip
 *  clean; normalizeKnobs clamps + rounds whatever arrived). */
function parseTerrain(raw: unknown): MapDoc['terrain'] {
  const mode: TerrainMode = isObj(raw) && raw.mode === 'field' ? 'field' : 'strip';
  const knobs = isObj(raw) && isObj(raw.knobs) ? raw.knobs : {};
  // S18 (D2): the sculpt dataURL is kept as-is (a non-string drops to absent).
  const sculpt = isObj(raw) && isStr(raw.sculpt) ? raw.sculpt : undefined;
  // S19 (D3): the gap clamps into 0..20 (a non-finite drops to absent = 0).
  const gapRaw = isObj(raw) && typeof raw.groundGap === 'number'
    && Number.isFinite(raw.groundGap) ? raw.groundGap : undefined;
  const gap = gapRaw !== undefined ? Math.min(20, Math.max(0, gapRaw)) : undefined;
  // S26: the viaduct variations — unknown ids drop to absent (defaults).
  const style = isObj(raw) && VIADUCT_STYLES.includes(raw.viaductStyle as ViaductDeckStyle)
    ? (raw.viaductStyle as ViaductDeckStyle) : undefined;
  const pillar = isObj(raw) && PILLAR_STYLES.includes(raw.pillarStyle as PillarStyle)
    ? (raw.pillarStyle as PillarStyle) : undefined;
  const spRaw = isObj(raw) && typeof raw.pillarSpacing === 'number'
    && Number.isFinite(raw.pillarSpacing) ? raw.pillarSpacing : undefined;
  const spacing = spRaw !== undefined
    ? Math.min(60, Math.max(8, Math.round(spRaw))) : undefined;
  return {
    mode, knobs: normalizeKnobs(knobs as Partial<FieldKnobs>),
    ...(sculpt ? { sculpt } : {}),
    ...(gap !== undefined ? { groundGap: gap } : {}),
    ...(style ? { viaductStyle: style } : {}),
    ...(pillar ? { pillarStyle: pillar } : {}),
    ...(spacing !== undefined ? { pillarSpacing: spacing } : {}),
  };
}

/** S20 (D7): defensive road block — missing/garbage drops to absent (the
 *  built-in track def); anything that arrives merges over the defaults and
 *  clamps through the generator's ranges. */
function parseRoad(raw: unknown): GeneratorKnobs | undefined {
  if (!isObj(raw)) return undefined;
  return clampKnobs({ ...DEFAULT_GEN_KNOBS, ...(raw as Partial<GeneratorKnobs>) });
}

/** S15 (D5): dressing deltas — defensive per entry (save.ts discipline):
 *  garbage entries drop, a missing field means no deltas, so docs saved
 *  before S15 round-trip clean. */
function parseDressingEdits(raw: unknown): DressingEdits {
  const out: DressingEdits = { removed: [], moved: [] };
  if (!isObj(raw)) return out;
  if (Array.isArray(raw.removed)) {
    for (const k of raw.removed) if (isStr(k)) out.removed.push(k);
  }
  if (Array.isArray(raw.moved)) {
    for (const m of raw.moved) {
      if (!isObj(m) || !isStr(m.key)) continue;
      const entry: DressingMoved = { key: m.key };
      if (Array.isArray(m.position) && m.position.length === 3 && m.position.every(isNum)) {
        entry.position = [m.position[0], m.position[1], m.position[2]];
      }
      if (isNum(m.rotY)) entry.rotY = m.rotY;
      out.moved.push(entry);
    }
  }
  return out;
}

/** Case-insensitive meta.name match against stored slots — OTHER slugs only
 *  (the doc's own slug is an update, not a duplicate). Rejection happens at
 *  save time (§3.12); the panel shows the message (S11). */
export function findDuplicateName(doc: MapDoc, slots: Record<string, MapDoc>): string | null {
  const name = doc.meta.name.toLowerCase();
  for (const [slug, other] of Object.entries(slots)) {
    if (slug === doc.meta.slug) continue;
    if (isObj(other) && isObj(other.meta) && isStr(other.meta.name) &&
        other.meta.name.toLowerCase() === name) {
      return other.meta.name;
    }
  }
  return null;
}

/** Session doc for a track: resume the track's own saved slot (case-
 *  insensitive name match — it also doesn't count as a collision for its own
 *  derivation), else build fresh from the def (§3.4 shape: name = def id so
 *  the built-in collision suffix kicks in, title = the track's display name). */
export function docForTrack(def: TrackDef, slots: Record<string, MapDoc>): MapDoc {
  const lname = def.id.toLowerCase();
  // storeDoc's one-slot-per-name sweep (S4 review finding 1) keeps this match
  // unique — the first hit IS the canonical own slot.
  let own: MapDoc | null = null;
  for (const d of Object.values(slots)) {
    if (isObj(d) && isObj(d.meta) && isStr(d.meta.name) && d.meta.name.toLowerCase() === lname) {
      own = d;
      break;
    }
  }
  if (own) return structuredClone(own); // session edits must not mutate the slot store
  // No own slot: every existing slot key counts as a collision candidate.
  const taken = new Set<string>(Object.keys(TRACKS));
  for (const slug of Object.keys(slots)) taken.add(slug);
  return {
    format: MAP_FORMAT,
    version: MAP_VERSION,
    meta: { name: def.id, slug: slugify(def.id, taken), title: def.name, subtitle: '' },
    track: trackToDocDef(def),
    items: [],
    dressingEdits: emptyDressingEdits(),
    terrain: defaultTerrain(), // S17 (D1): strip model, default knobs
    mapSettings: defaultMapSettings(),
    graphics: {},
  };
}

/** §3.4 "New": a flat plain starter — zero terrain/elevation/banking amps,
 *  a simple closed rectangular spine — instantly drivable/testable. */
export function starterMapDoc(name: string): MapDoc {
  return {
    format: MAP_FORMAT,
    version: MAP_VERSION,
    meta: {
      name,
      slug: slugify(name, new Set(Object.keys(TRACKS))),
      title: name,
      subtitle: 'flat starter map',
    },
    track: {
      id: name,
      name,
      seed: 8642,
      mood: 'day',
      points: [[0, 0], [400, 0], [400, 300], [0, 300]],
      sampleSpacing: 2,
      chunkLength: 256,
      closed: true,
      lanes: 2,
      spawnIndex: 5,
      roadWidth: 12,
      terrainHalfWidth: 100,
      corridorHalf: 8.5, // roadWidth/2 + 2.5
      bankK: 0,
      maxBank: 0,
      pinesPerChunk: 0,
      rocksPerChunk: 0,
      terrainAmp: 0,
      elevAmp: 0,
      surfaces: [],
    },
    items: [],
    dressingEdits: emptyDressingEdits(),
    terrain: defaultTerrain(), // S17 (D1): strip model, default knobs
    mapSettings: defaultMapSettings(),
    graphics: {},
  };
}

// ── localStorage slots (every touch try/catch-wrapped: private mode / quota
//    safety — save.ts house rule) ───────────────────────────────────────────

/** Parse every stored slot; invalid entries are skipped. Each doc's slug is
 *  re-derived (self-excluded) and then FORCED to its slot key — the key is
 *  canonical, so key and doc.meta.slug can never drift apart. */
export function loadSlots(): Record<string, MapDoc> {
  try {
    const raw = localStorage.getItem(SLOTS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isObj(parsed)) return {};
    const keys = Object.keys(parsed);
    const out: Record<string, MapDoc> = {};
    for (const k of keys) {
      const taken = new Set<string>(Object.keys(TRACKS));
      for (const o of keys) if (o !== k) taken.add(o);
      const res = parse(JSON.stringify(parsed[k]), taken);
      if (res.ok) {
        res.doc.meta.slug = k;
        out[k] = res.doc;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Store (upsert) a doc, normalised through serialize → the slot JSON is
 *  always in canonical form (2-decimal rounding, stable key order).
 *  Also enforces the one-slot-per-name invariant (S4 review finding 1):
 *  any OTHER slot sharing doc.meta.name (case-insensitive) is swept before
 *  the upsert. Without the sweep, taken-set drift — e.g. dropDoc() of a
 *  blocking slot between two loadDoc calls re-derives the slug to the old
 *  key while the stale same-name slot sits under it — leaves two slots
 *  carrying one name, and findDuplicateName then false-throws against the
 *  doc's own ghost. The saveDoc path runs findDuplicateName first, so the
 *  sweep is a no-op there; loadDoc (which stores without save-time
 *  rejection) is where the drift gets repaired. */
export function storeDoc(doc: MapDoc): void {
  try {
    const slots = loadSlots();
    const name = doc.meta.name.toLowerCase();
    for (const k of Object.keys(slots)) {
      if (k !== doc.meta.slug && slots[k]?.meta?.name?.toLowerCase() === name) delete slots[k];
    }
    slots[doc.meta.slug] = JSON.parse(serialize(doc)) as MapDoc;
    localStorage.setItem(SLOTS_KEY, JSON.stringify(slots));
  } catch {
    // private mode / quota: the session simply runs unsaved
  }
}

export function dropDoc(slug: string): void {
  try {
    const raw = localStorage.getItem(SLOTS_KEY);
    if (!raw) return;
    const slots: unknown = JSON.parse(raw);
    if (!isObj(slots) || !(slug in slots)) return;
    delete slots[slug];
    localStorage.setItem(SLOTS_KEY, JSON.stringify(slots));
  } catch {
    // private mode / quota: nothing to drop
  }
}