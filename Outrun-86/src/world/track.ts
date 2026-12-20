import * as THREE from 'three';
import type { SurfaceId, TrackDef } from './trackDef';
import { makeTileableNormalMap } from '../render/normals';
import { buildViaductChunk, getGroundGap } from './viaduct'; // S19 (D3): road-to-ground geometry; goal batch 7: the gap is the road lift
import { roadLayerUniforms, ROAD_LAYER_MAX } from './roadLayers'; // S26: road texture layers

export interface SpineSample {
  x: number; z: number;      // spline point
  tx: number; tz: number;    // unit tangent (XZ)
  sx: number; sz: number;    // unit side (XZ, perpendicular)
  bank: number;              // superelevation, rad (TDD §4.1: curvature-driven, ±12°)
  curvature: number;         // 1/m, signed (+ = left)
  t: number;                 // arc parameter 0..1
  s: number;                 // arc length from start
  elev: number;              // course elevation (m): crests/dips over the lap
}

export interface ColliderSpec {
  geo: THREE.BufferGeometry;
  surface: SurfaceId;
  /** Optional Rapier friction / restitution overrides for this collider.
   *  The edge-wall trimesh rides these (0.08 / 0): Rapier's default friction
   *  on the wall chain made a speed-side scrape grab and trip the chassis
   *  ("insane friction ... sent the car flying", operator 2026-12-13). */
  friction?: number;
  restitution?: number;
}

/** Continuous ribbon frame at an arc length — the AI fleets place with this
 *  instead of rounding s to a sample index. Integer-snapped sampling made
 *  every civvy / cruiser / rival hop a whole sample per frame ("stop motion
 *  and jumping/jagged/glitching choppy movements", operator 2026-12-13).
 *  sampleAt() linearly interpolates the enclosing samples (closed spines
 *  wrap across the seam) and renormalises the tangent/side pair, so frames
 *  stay unit-length between samples. */
export interface RibbonFrame {
  x: number; z: number;       // ribbon centreline
  tx: number; tz: number;     // unit tangent (XZ)
  sx: number; sz: number;     // unit side (XZ, left normal of travel)
  bank: number;               // superelevation, rad
  elev: number;               // course elevation (m) at the frame
}

export interface ChunkAssets {
  group: THREE.Group;
  colliders: ColliderSpec[];
  /** Spline-space center of the chunk, for the behind-camera hide test. */
  centerIndex: number;
}

export type ChunkBuilder = (def: TrackDef, spine: TrackSpine, chunkIndex: number) => ChunkAssets;

// Module scratch for ChunkRing.update's cull test (zero per-frame allocations).
const ringFwd = new THREE.Vector3();

/**
 * The spline spine: resampled Catmull-Rom with arc-length table, frames and
 * curvature-driven banking (TDD §4.1). Owns surface lookup + poses; geometry
 * generation lives in the chunk builders (track/terrain/props).
 *
 * CLOSED spines (def.closed) are lap circuits: the curve is a closed
 * Catmull-Rom and the sampler emits a DUPLICATED seam sample — sample n ≡
 * sample 0 (identical position AND tangent; closed CR is C1), so unique
 * samples = samples.length − 1 (TrackSpine.uniqueCount). Every index path
 * that can reach across the seam (banking windows, nearest-sample search,
 * poseAt, chunkOf, ChunkRing windows) wraps modulo uniqueCount; the chunk
 * builders keep their `min(samples.length − 1, i0 + per)` windows untouched,
 * so the seam-straddling tail chunk renders correctly (its last sample IS
 * the seam sample).
 */
export class TrackSpine {
  readonly samples: SpineSample[] = [];
  readonly curve: THREE.CatmullRomCurve3;
  readonly length: number;
  readonly chunkCount: number;
  /** Unique sample count; closed spines duplicate the seam sample (n ≡ 0). */
  readonly uniqueCount: number;

  constructor(readonly def: TrackDef) {
    const pts = def.points.map(([x, z]) => new THREE.Vector3(x, 0, z));
    this.curve = new THREE.CatmullRomCurve3(pts, def.closed, 'catmullrom', 0.5);
    this.length = this.curve.getLength();
    const n = Math.max(64, Math.round(this.length / def.sampleSpacing));
    const p = new THREE.Vector3();
    const tan = new THREE.Vector3();
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      this.curve.getPointAt(t, p);
      this.curve.getTangentAt(t, tan);
      const len = Math.hypot(tan.x, tan.z) || 1;
      this.samples.push({
        x: p.x, z: p.z,
        tx: tan.x / len, tz: tan.z / len,
        sx: tan.z / len, sz: -tan.x / len, // perpendicular in XZ
        bank: 0, curvature: 0, t, s: t * this.length, elev: 0,
      });
    }
    // Closed curves wrap: getPointAt(1)/getTangentAt(1) land exactly on
    // sample 0 → the loop above already emitted the duplicated seam sample.
    this.uniqueCount = def.closed ? this.samples.length - 1 : this.samples.length;
    this.computeBanking();
    // Operator 2026-12-14 ("terrain and track need to VARY also in height over
    // the courses - limited in the city, but still"): course elevation. Three
    // INTEGER-cycle harmonics of the loop parameter (3/5/8 cycles per lap, so
    // a closed spine seams C1 — e(0) ≡ e(1) and the slope matches); open spines
    // taper to zero in the first/last 4% so a point-to-point start never sits
    // mid-crest. The ribbon, the barrier bands and the corridor-flattened
    // terrain plane (terrain.heightAt's `elev` term) all ride this one field.
    const elevAmp = def.elevAmp ?? 0;
    // S20 (D7): 'climb' replaces the harmonics with one hump — rise then
    // ease (sin^1.5 of the loop parameter): zero slope at both ends, so a
    // closed spine seams C1 and an open one never starts mid-crest.
    if (def.elevProfile === 'climb' && elevAmp > 0) {
      for (const sm of this.samples) {
        const s = Math.sin(Math.PI * sm.t);
        sm.elev = elevAmp * s * Math.sqrt(s);
      }
    } else if (elevAmp > 0) {
      const ph = ((def.seed % 251) / 251) * Math.PI * 2;
      for (const sm of this.samples) {
        let e = 0.5 * Math.sin(2 * Math.PI * 3 * sm.t + ph)
              + 0.3 * Math.sin(2 * Math.PI * 5 * sm.t + ph * 1.7)
              + 0.2 * Math.sin(2 * Math.PI * 8 * sm.t - ph * 0.6);
        if (!def.closed) {
          const u = Math.min(1, Math.max(0, Math.min(sm.t, 1 - sm.t) / 0.04));
          e *= u * u * (3 - 2 * u);
        }
        // Re-centred on a positive baseline: the skirt disc that fills the
        // ground beyond the terrain grid sits at y = −1, so a NEGATIVE dip
        // sank the corridor plane and the ribbon UNDER it and the disc
        // occluded the road (operator crops 2026-12-14: black wedge left of
        // the desert road, "car floating in a void" on highland). The offset
        // keeps crests AND valleys (e still swings the full ±1 around 0.55)
        // but never lets elev drop below 0.10·amp.
        sm.elev = (0.55 + 0.45 * e) * elevAmp;
      }
    }
    // Goal batch 7 (operator 2026-12-20): per-control-point Y offsets —
    // ctrl+left-click on a node handle drags it vertically, and the offsets
    // ride a Catmull-Rom spline over the control points ON TOP of the
    // harmonics/climb field (same "one field" invariant: the ribbon, the
    // corridor plane and every heightAt consumer follow). Sampled in the
    // curve's RAW parameter domain — control point j sits at raw
    // t = j/(n−1) (open) or j/n (closed) — with each sample's raw t from
    // the arc→parameter map THREE already built (getUtoTmapping, the same
    // one getPointAt uses), so the spline lands exactly on the dragged
    // point. An absent / all-zero / length-mismatch list skips the whole
    // block: the spine stays byte-identical for docs without elevs.
    const pe = def.elevs;
    if (pe && pe.length === def.points.length && pe.some((y) => y !== 0)) {
      const ncp = pe.length;
      const segs = def.closed ? ncp : ncp - 1; // segments (closed wraps)
      // Tangent at control point j in segment-local u space — uniform CR
      // tension 0.5 (the curve's own), clamped-duplicate at open ends,
      // wrapped at the seam when closed.
      const tang = (j: number): number => {
        const y0 = pe[def.closed ? (j - 1 + ncp) % ncp : Math.max(0, j - 1)];
        const y1 = pe[def.closed ? (j + 1) % ncp : Math.min(ncp - 1, j + 1)];
        return 0.5 * (y1 - y0);
      };
      // The runtime defaults `distance` to null (target = u × total length —
      // the branch we want; passing a distance would be read as an ABSOLUTE
      // arc length), but @types/three declares both params required — bind
      // the method (keeps `this`) and cast to the true single-arg signature.
      const arcToRaw = this.curve.getUtoTmapping.bind(this.curve) as (u: number) => number;
      for (const sm of this.samples) {
        const raw = arcToRaw(sm.t);
        const seg = Math.min(segs - 1, Math.max(0, Math.floor(raw * segs)));
        const u = raw * segs - seg;
        const j0 = seg;
        const j1 = def.closed ? (seg + 1) % ncp : seg + 1;
        // Hermite (tension 0.5): h00·y0 + h10·m0 + h01·y1 + h11·m1.
        const u2 = u * u, u3 = u2 * u;
        sm.elev += (2 * u3 - 3 * u2 + 1) * pe[j0] + (u3 - 2 * u2 + u) * tang(j0)
          + (-2 * u3 + 3 * u2) * pe[j1] + (u3 - u2) * tang(j1);
      }
    }
    this.chunkCount = Math.max(1, Math.ceil(n / Math.round(def.chunkLength / def.sampleSpacing)));
  }

  /** Signed curvature from tangent deltas, then superelevation (clamped ±maxBank). */
  private computeBanking(): void {
    const closed = this.def.closed;
    const n = this.samples.length;
    const nu = this.uniqueCount;
    const k: number[] = new Array(n).fill(0);
    if (closed) {
      // Periodic: segment (i, i+1) for every unique sample — the duplicated
      // seam sample (index nu) closes the ring, so k[0] and k[nu−1] see the
      // seam segments too.
      for (let i = 0; i < nu; i++) {
        const b = this.samples[i], c = this.samples[i + 1];
        const cross = b.tx * c.tz - b.tz * c.tx;      // 2D tangent cross
        const dot = b.tx * c.tx + b.tz * c.tz;
        const seg = Math.hypot(c.x - b.x, c.z - b.z) || 1;
        k[i] = Math.atan2(cross, dot) / seg;
      }
    } else {
      for (let i = 1; i < n - 1; i++) {
        const b = this.samples[i], c = this.samples[i + 1];
        const cross = b.tx * c.tz - b.tz * c.tx;      // 2D tangent cross
        const dot = b.tx * c.tx + b.tz * c.tz;
        const seg = Math.hypot(c.x - b.x, c.z - b.z) || 1;
        k[i] = Math.atan2(cross, dot) / seg;
      }
    }
    for (let i = 0; i < n; i++) {
      let sum = 0, count = 0;
      if (closed) {
        // ±8 window wraps modulo the unique count (seam samples included).
        for (let d = -8; d <= 8; d++) { sum += k[((i + d) % nu + nu) % nu]; count++; }
      } else {
        const lo = Math.max(0, i - 8), hi = Math.min(n - 1, i + 8);
        for (let j = lo; j <= hi; j++) { sum += k[j]; count++; }
      }
      const curv = sum / count;
      this.samples[i].curvature = curv;
      this.samples[i].bank = THREE.MathUtils.clamp(
        Math.atan(curv * this.def.bankK), -this.def.maxBank, this.def.maxBank,
      );
    }
  }

  /** Phase 23 — corner-only barrier mask (operator: "remove the barrier in
   *  most parts of the tracks - except for corners"): a sample counts as
   *  corner when |curvature| clears the threshold; corner runs are padded by
   *  PAD samples and zero-gaps shorter than GAP are bridged, so rails and
   *  the wall collider open before the visible bend and close after it.
   *  Cached: computed once per spine, read per chunk build / per physics
   *  step. Closed spines wrap the ring modulo uniqueCount (the seam sample
   *  mirrors index 0 so chunk windows can index it directly). */
  private corner: Uint8Array | null = null;
  cornerMask(): Uint8Array {
    if (this.corner) return this.corner;
    const closed = this.def.closed;
    const n = this.samples.length;
    const nu = this.uniqueCount;
    const K = 0.0045;   // 1/m — corners tighter than ~220 m radius
    const PAD = 8;      // samples of run padding (~16 m at 2 m spacing)
    const GAP = 6;      // zero-runs shorter than this are part of the corner
    const raw = new Uint8Array(nu);
    for (let i = 0; i < nu; i++) {
      raw[i] = Math.abs(this.samples[i].curvature) > K ? 1 : 0;
    }
    const out = new Uint8Array(nu);
    const wrap = (i: number): number => (closed ? ((i % nu) + nu) % nu : THREE.MathUtils.clamp(i, 0, nu - 1));
    for (let i = 0; i < nu; i++) {
      let on = raw[i] !== 0;
      for (let d = -PAD; d <= PAD && !on; d++) on = raw[wrap(i + d)] !== 0;
      out[i] = on ? 1 : 0;
    }
    // bridge short zero gaps (a chicane reads as one corner event)
    let i = 0;
    while (i < nu) {
      if (out[i] !== 0) { i++; continue; }
      let j = i;
      while (j < nu && out[j] === 0) j++;
      const len = j - i;
      if (len < GAP) for (let q = i; q < j; q++) out[q] = 1;
      i = j;
    }
    this.corner = new Uint8Array(n);
    for (let q = 0; q < n; q++) this.corner[q] = out[q % nu];
    return this.corner;
  }

  get roadWidth(): number { return this.def.roadWidth; }

  /** TRUE arc length per sample interval. Samples are emitted at uniform arc
   *  t = i/nSeg over the real curve length, and nSeg = round(length /
   *  sampleSpacing), so the actual interval drifts from def.sampleSpacing by
   *  up to half a sample over a lap (mountains: 2.00034 m vs 2.0). Callers
   *  converting sample index ↔ arc length MUST use this, not the nominal
   *  spacing — the mismatch reads as a once-per-lap seam jump (MOTION batch
   *  finding F1). */
  get arcStep(): number {
    return this.length / (this.def.closed ? this.uniqueCount : this.samples.length - 1);
  }

  /** Nearest sample index, moving-hint window with full-scan fallback.
   *  Closed spines wrap the hint window modulo the unique count (a car just
   *  past the seam still finds its nearest sample across it). */
  nearestIndex(x: number, z: number, hint: number): number {
    const closed = this.def.closed;
    const n = this.samples.length;
    const nu = this.uniqueCount;
    const scan = (from: number, to: number): { index: number; dist: number } => {
      let best = from, bestD = Infinity;
      for (let q = from; q <= to; q++) {
        const i = closed ? ((q % nu) + nu) % nu : THREE.MathUtils.clamp(q, 0, n - 1);
        const s = this.samples[i];
        const d = (s.x - x) * (s.x - x) + (s.z - z) * (s.z - z);
        if (d < bestD) { bestD = d; best = i; }
      }
      return { index: best, dist: bestD };
    };
    let found = scan(hint - 16, hint + 16);
    // 30 m sanity bound (was 120): at a hairpin where two ribbon branches run
    // close, a stale hint locks the window onto the WRONG branch — the wrong
    // branch sits 45-67 m away (operator probe 2026-12-14: civvies projecting
    // lateral -45..-67 while physically ON the road at trueDist 2-8 m, which
    // fed the stray-rescue recycle a ping-pong of frozen cars). No chassis
    // legitimately lives >30 m from its own ribbon; past that, rescan ALL
    // samples and take the true nearest branch.
    if (found.dist > 30 * 30) found = scan(0, nu - 1);
    return found.index;
  }

  /** Surface + lateral offset at a world position (off-ribbon = gravel shoulder). */
  surfaceAt(x: number, z: number, hint: number): { surface: SurfaceId; lateral: number; index: number } {
    const index = this.nearestIndex(x, z, hint);
    const s = this.samples[index];
    const lateral = Math.abs((s.x - x) * s.sx + (s.z - z) * s.sz);
    let surface: SurfaceId = lateral > this.def.roadWidth / 2 + 0.6 ? 'gravel' : 'asphalt';
    for (const p of this.def.surfaces) {
      if (s.t >= p.t0 && s.t <= p.t1) { surface = p.surface; break; }
    }
    return { surface, lateral, index };
  }

  /** Pose (position + yaw) at a sample index; y is the road surface.
   *  Closed spines wrap the index modulo the unique count. */
  poseAt(index: number, out?: THREE.Vector3): { pos: THREE.Vector3; yaw: number } {
    const i = this.def.closed
      ? ((index % this.uniqueCount) + this.uniqueCount) % this.uniqueCount
      : THREE.MathUtils.clamp(index, 0, this.samples.length - 1);
    const s = this.samples[i];
    const pos = out ?? new THREE.Vector3();
    pos.set(s.x, 1.0, s.z);
    return { pos, yaw: Math.atan2(-s.tx, -s.tz) };
  }

  chunkOf(index: number): number {
    const per = this.samplesPerChunk();
    let i = index;
    if (this.def.closed) {
      const nu = this.uniqueCount;
      i = ((i % nu) + nu) % nu;
    }
    return Math.min(this.chunkCount - 1, Math.floor(i / per));
  }

  /** Continuous ribbon frame at arc length `s`, written into `out` (zero-alloc
   *  contract: callers pass a module-level scratch). Closed spines wrap `s`
   *  modulo the loop length and interpolate across the seam (sample nu ≡ 0);
   *  open spines clamp to the sampled span. Tangent/side are renormalised so
   *  the frame stays unit between samples. This is the ONLY place AI motion
   *  should read ribbon geometry from — rounding to a sample index hops a
   *  whole sample per frame at speed and reads as stop-motion. */
  sampleAt(s: number, out: RibbonFrame): void {
    const n = this.samples.length;
    const nu = this.uniqueCount;
    // F1 fix: wrap and divide by the TRUE arc step/length, not the nominal
    // sampleSpacing. The fleets wrap s at spine.length; wrapping here at
    // nu*sampleSpacing (which drifts from length by up to ~0.6 m per lap)
    // teleported them back to the lap start once per lap at the seam.
    const step = this.arcStep;
    let fi: number;
    if (this.def.closed) {
      const L = this.length;
      fi = (((s % L) + L) % L) / step;   // [0, nu)
    } else {
      fi = THREE.MathUtils.clamp(s / step, 0, n - 1 - 1e-6);
    }
    const i0 = this.def.closed
      ? Math.floor(fi) % nu
      : Math.min(Math.floor(fi), n - 2);
    const i1 = this.def.closed ? (i0 + 1) % nu : i0 + 1;
    const f = fi - Math.floor(fi);
    const a = this.samples[i0], b = this.samples[i1];
    out.x = a.x + (b.x - a.x) * f;
    out.z = a.z + (b.z - a.z) * f;
    let tx = a.tx + (b.tx - a.tx) * f;
    let tz = a.tz + (b.tz - a.tz) * f;
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;
    out.tx = tx; out.tz = tz;
    // side = (tz, −tx), same handedness as the samples (left normal of travel)
    out.sx = tz; out.sz = -tx;
    out.bank = a.bank + (b.bank - a.bank) * f;
    out.elev = a.elev + (b.elev - a.elev) * f;
  }
  samplesPerChunk(): number {
    return Math.round(this.def.chunkLength / this.def.sampleSpacing);
  }
}

// Phase 5: per-surface road BASE colours, not tints over asphalt — phase 3's
// tint multiply over the dark #3f4551 base left snow/ice/dirt reading as
// asphalt (BACKLOG #12). Each surface gets its own tiled procedural strip
// (base + speckle + edge lines + centre dashes), 0 bytes downloaded.
const ROAD_BASE: Record<SurfaceId, string> = {
  asphalt: '#4a505c', // phase 7: mid-grey albedo — #3f4551 read as a black
                      // hole ribbon against lit terrain in the operator shot
  wet: '#343b47',     // rain-slicked, darker
  gravel: '#6b5f4c',
  dirt: '#6d563e',
  // Operator batch (Nordic crop): the old snow/ice albedos glowed like light
  // boxes under the twilight rig — the ribbon read brighter than the sky.
  // Darkened ~35%, then another ~12% (operator crop 2026-12-14, sunset title
  // framing: "road too bright" — the ribbon was still the brightest thing in
  // frame while the cars silhouette). Still reads as packed snow / frozen ice.
  snow: '#8793a1',
  ice: '#76879a',
};
// Phase 22: Poly Haven asphalt_02 (CC0; library record polyhaven/asphalt_02 at
// C:\git\Assets\materials\asphalt_02) — real scanned grain under the asphalt
// family. The 2k diffuse is BAKED into the marking strip at bake time so the
// ribbon keeps a single albedo map (markings included); the 1k normal/rough
// ride as tiled maps with their own UV transforms (P = 6 m per photo tile).
// The loader never throws: any fetch failure leaves the procedural base in
// place (house robustness rule — first load must not die offline).
const roadPhoto = {
  diff: null as HTMLImageElement | null,
  normal: null as THREE.Texture | null,
  rough: null as THREE.Texture | null,
  gen: 0, // bumped when the set settles: texture/material caches re-bake
};
const ROAD_PHOTO_M = 6; // metres of scan per photo tile

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(url));
    img.src = url;
  });
}
function loadTexture(url: string): Promise<THREE.Texture> {
  return new Promise((resolve, reject) => {
    new THREE.TextureLoader().load(url, (t) => resolve(t), undefined,
      () => reject(new Error(url)));
  });
}
/** Awaitable at boot (main.ts): photo base on, procedural fallback off-line. */
export async function loadRoadSurfaceAssets(): Promise<void> {
  const base = 'textures/asphalt_02/';
  try {
    const [diff, normal, rough] = await Promise.all([
      loadImage(base + 'asphalt_02_diff_2k.jpg'),
      loadTexture(base + 'asphalt_02_nor_gl_1k.jpg'),
      loadTexture(base + 'asphalt_02_rough_1k.jpg'),
    ]);
    for (const t of [normal, rough]) {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = THREE.NoColorSpace;
      t.anisotropy = 8;
    }
    roadPhoto.diff = diff;
    roadPhoto.normal = normal;
    roadPhoto.rough = rough;
    roadPhoto.gen++;
    // Goal batch 9: the boot race caps this fetch at 3 s — when the scan
    // lands LATER, gen++ alone only reaches chunks built AFTER. main.ts
    // registers onRoadPhotosSettled to re-bake the meshes built in the
    // window (the operator's "open city and observe no textures").
    for (const cb of photoSettledCbs) cb();
  } catch { /* offline / missing file: the procedural base stays */ }
}
// Goal batch 9: late-arrival re-bake plumbing. The photo set settles at most
// once per page load (one boot call), so the callback list never double-fires
// in practice; registration after settling fires immediately (no meshes exist
// that early — the first chunks build after the boot race).
const photoSettledCbs: Array<() => void> = [];
/** Has the Poly Haven scan settled (gen > 0)? */
export function roadPhotosSettled(): boolean { return roadPhoto.gen > 0; }
/**
 * Goal batch 10: the bump-intensity knob (dry/wet). Three's normal chunk
 * consumes `normalScale` as a per-MATERIAL uniform, so the rain blend lives
 * on the CPU: per frame main.ts writes the dry→wet blend onto every cached
 * road material's normalScale, scaled from each bake's neutral base.
 */
export function setRoadBump(mulDry: number, mulWet: number, rain: number): void {
  const k = mulDry + (mulWet - mulDry) * rain;
  // Goal batch 11: the base strip's relief knob rides the same write — both
  // multipliers land on normalScale per frame, so neither can clobber the
  // other (three consumes normalScale as a per-MATERIAL uniform).
  const rel = roadLayerUniforms.baseRelief.value;
  for (const m of surfaceMats.values()) {
    const b = (m.userData.roadBumpBase as number | undefined) ?? 1;
    m.normalScale.set(b * k * rel, b * k * rel);
  }
}
/** Register a settle callback; fires immediately when already settled. */
export function onRoadPhotosSettled(cb: () => void): void {
  photoSettledCbs.push(cb);
  if (roadPhoto.gen > 0) cb();
}
/**
 * Goal batch 9: swap every STALE ribbon material under `root` for the current
 * bake. A mesh is stale when its material was tagged with a roadPhoto.gen
 * older than the settled one (the 3 s boot cap let chunks build on the
 * procedural bake before the scan landed). Materials are shared per
 * (surf, width, gen), so the swap is per-mesh but lands every stale mesh on
 * one freshly-cached photo material. Returns the number of meshes re-pointed.
 */
export function rebindRoadMaterials(root: THREE.Object3D): number {
  let n = 0;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.material) return;
    const swap = (m: THREE.Material): THREE.Material => {
      const ud = m.userData as {
        roadSurf?: SurfaceId; roadWidth?: number; roadGen?: number;
      };
      if (ud.roadSurf === undefined || ud.roadGen === undefined) return m;
      if (ud.roadGen >= roadPhoto.gen) return m;
      n++;
      return roadMaterial(ud.roadSurf, ud.roadWidth ?? 12);
    };
    if (Array.isArray(mesh.material)) mesh.material = mesh.material.map(swap);
    else mesh.material = swap(mesh.material);
  });
  return n;
}
/** Per-material clone of a photo map: the ribbon UV spans roadWidth across and
 *  24 m down, so the P-metre photo tile needs a width-dependent repeat. */
function clonePhotoTile(src: THREE.Texture, roadWidth: number): THREE.Texture {
  const c = src.clone();
  c.repeat.set(roadWidth / ROAD_PHOTO_M, 24 / ROAD_PHOTO_M);
  c.needsUpdate = true;
  return c;
}

/**
 * Tiled procedural road strip per surface, scaled to the ribbon width:
 * pxPerM = 256/roadWidth maps metres into the 256-px-wide drawing space, so
 * every marking lands at its real-world offset — edge lines centred
 * ±(W/2 − 0.4), centre DOUBLE solid line (two 0.12 m lines 0.3 m apart, warm
 * yellow) splitting the opposing flows, dashed white lane separators at ±W/4
 * (3 m dash / 9 m gap), and wheel-path wear ±0.85 m around EACH lane centre.
 * Lanes derive from the width (stage circuits ≥ 14 m are 4-lane, the 12 m
 * drag strip 2-lane), which is why the material cache key only needs
 * roadWidth. Vertically the tile spans 24 m of road at a fixed 21.33 px/m
 * (512 px) regardless of width; buildRoadChunk drives v from the global arc
 * length, so the tile phase is continuous across chunks — and across the
 * seam on closed spines (integer tile count ⇒ v(seam) ≡ 0 mod 1).
 */
function makeRoadTexture(surf: SurfaceId, roadWidth: number): THREE.CanvasTexture {
  // Phase 7: 512×1024 with patch variation, denser aggregate and wheel-path
  // wear — the old 128×256 read as chunky billboards at speed. Operator
  // screenshot (2026-12-12): 512×1024 doubles texel density; drawing happens
  // in the 256×512 coordinate space via g.scale.
  const pxPerM = 256 / roadWidth;   // horizontal: metres → drawing px
  const vpxPerM = 512 / 24;         // vertical: the tile spans 24 m of road
  const px = (m: number): number => m * pxPerM;
  const lanes = roadWidth >= 14 ? 4 : 2;  // stage circuits 4-lane, drag 2-lane
  const c = document.createElement('canvas');
  c.width = 512; c.height = 1024;
  const g = c.getContext('2d')!;
  g.scale(2, 2);
  g.fillStyle = ROAD_BASE[surf];
  g.fillRect(0, 0, 256, 512);
  // Phase 22: photo base for the asphalt family — the scan tiled at P metres
  // per tile in drawing space (u and v keep the strip's metric mapping, so the
  // grain stays isotropic in world); wet darkens the same scan for the
  // rain-slick read instead of shipping a second albedo.
  if (roadPhoto.diff && (surf === 'asphalt' || surf === 'wet')) {
    const w = ROAD_PHOTO_M * pxPerM, h = ROAD_PHOTO_M * vpxPerM;
    for (let ty = -h; ty < 512; ty += h) {
      for (let tx = -w; tx < 256; tx += w) g.drawImage(roadPhoto.diff, tx, ty, w, h);
    }
    if (surf === 'wet') {
      g.fillStyle = 'rgba(8, 10, 14, 0.45)';
      g.fillRect(0, 0, 256, 512);
    } else {
      // Operator batch (Bay crop): the opaque 2k scan REPLACED the dark base
      // fill, so the ribbon carried the scan's own mid-grey albedo and read
      // pale-pink under sunset/overcast light. Re-darken over the scan; the
      // grain still shows through at ~58%.
      g.fillStyle = 'rgba(7, 9, 13, 0.42)';
      g.fillRect(0, 0, 256, 512);
    }
  }
  const light = surf === 'snow' || surf === 'ice';
  // large-scale patch variation (repaved panels, sun fade)
  for (let i = 0; i < 26; i++) {
    const px0 = Math.random() * 256, py = Math.random() * 512;
    const pr = 20 + Math.random() * 60;
    const grad = g.createRadialGradient(px0, py, 0, px0, py, pr);
    grad.addColorStop(0, Math.random() < 0.5 ? 'rgba(0,0,0,0.10)' : 'rgba(255,255,255,0.07)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(px0 - pr, py - pr, pr * 2, pr * 2);
  }
  // aggregate speckle; snow/ice get light grains, asphalt-family dark ones.
  // Operator crop 2026-12-14: the snow grain read as a bright dot grid on the
  // ribbon — lifted alpha 0.16 → 0.09 and the grain range down so the snow
  // base colour carries the read.
  for (let i = 0; i < 2600; i++) {
    const v = Math.round(light ? 165 + Math.random() * 45 : 55 + Math.random() * 70);
    const a = light ? 0.09 : 0.2;
    g.fillStyle = light ? `rgba(${v},${v + 4},${v + 8},${a})` : `rgba(${v},${v + 5},${v + 12},${a})`;
    g.fillRect(Math.random() * 256, Math.random() * 512, 2, 2);
  }
  // wheel-path wear: one darker band (±0.85 m) under the tyre tracks of EACH
  // lane — the ribbon carries opposing traffic, so both directions wear it
  if (!light) {
    const hw = px(0.85);
    for (let li = 0; li < lanes; li++) {
      const wx = 128 + (-(roadWidth / 2) + ((li + 0.5) * roadWidth) / lanes) * pxPerM;
      const grad = g.createLinearGradient(wx - hw, 0, wx + hw, 0);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(0.5, 'rgba(0,0,0,0.10)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grad;
      g.fillRect(wx - hw, 0, hw * 2, 512);
    }
  }
  // edge lines: 0.375 m solid, centred ±(W/2 − 0.4)
  g.fillStyle = light ? '#eef2f6' : '#d3d8e0';
  const edgeW = px(0.375);
  for (const ex of [-(roadWidth / 2 - 0.4), roadWidth / 2 - 0.4]) {
    const cx = 128 + ex * pxPerM;
    g.fillRect(cx - edgeW / 2, 0, edgeW, 512);
  }
  const warm = light ? '#b9a24a' : '#cfa93c';
  const dashW = px(0.5);
  if (lanes === 4) {
    // centre double solid line (two 0.12 m lines, 0.3 m apart) + dashed white
    // separators at the lane boundaries ±W/4 — 3 m dash / 9 m gap, 2 per tile
    g.fillStyle = warm;
    for (const cx0 of [-0.15, 0.15]) {
      const cx = 128 + cx0 * pxPerM;
      g.fillRect(cx - px(0.06), 0, px(0.12), 512);
    }
    g.fillStyle = light ? '#eef2f6' : '#d3d8e0';
    for (const sx of [-roadWidth / 4, roadWidth / 4]) {
      const cx = 128 + sx * pxPerM;
      for (let y = 0; y < 512; y += 256) g.fillRect(cx - dashW / 2, y, dashW, 3 * vpxPerM);
    }
  } else {
    // 2-lane strip (drag): single dashed centre line, old-school proportion
    g.fillStyle = warm;
    for (let y = 0; y < 512; y += 256) g.fillRect(128 - dashW / 2, y, dashW, 3 * vpxPerM);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8; // grazing-angle night shots were mip-blurring at 4
  return tex;
}

// Phase 3: per-surface road materials. Textures + materials cached
// module-wide and flagged `userData.shared` so chunk teardown never disposes
// them (geometry stays per-chunk, disposed normally). `def.surfaces` t-ranges
// reach both the wheel friction path (collider split in buildRoadChunk) and
// the visible ribbon. ROAD & CIRCUIT BATCH: the cache key is now
// `${surf}|${roadWidth}` — the ribbon width drives the marking geometry, so
// every width gets its own baked strip + material.
// Operator batch (city crop): wet 0.55 read as a glass sheet — the ribbon
// mirrored the skyline and smeared the headlight bars to white. 0.7 keeps a
// damp sheen without the mirror read.
// Operator crop (nordic, frozen section): "why are surfaces glossy when it's
// not raining?" — ice at 0.3 plus the wet-road mirror kit read as rain-slick
// on a dry lake; snow 0.85 grazing-sheened wet too. Ice keeps a frozen
// sheen at 0.5 (and loses the mirror kit below); snow 0.9.
const SURFACE_ROUGH: Record<SurfaceId, number> = {
  asphalt: 0.95, wet: 0.7, gravel: 0.98, dirt: 0.98, snow: 0.9, ice: 0.5,
};
const surfaceTexs = new Map<string, THREE.CanvasTexture>();
const surfaceMats = new Map<string, THREE.MeshStandardMaterial>();
const SURFACE_SEED: Record<SurfaceId, number> = {
  asphalt: 11, wet: 12, gravel: 13, dirt: 14, snow: 15, ice: 16,
};
// Phase 14: planar-reflection uniforms shared by every slick road material.
// The kit renders a half-res mirrored scene into its reflection RT; the wet
// ribbon mixes it in at grazing angles (fresnel × distance fade) so neon
// towers and lamps streak across rain-slick asphalt the way a water film
// would. Strength 0 on non-flat tracks skips the pass entirely. Per-fragment
// and topology-agnostic — restored verbatim from the phase-17 build (HEAD);
// closed circuits change nothing here (the ribbon is still just triangles).
export const reflectUniforms = {
  tReflect: { value: null as THREE.Texture | null },
  uReflectStrength: { value: 0 },
  // Phase 17: screen-space reflection target + strength (SSR replaces the
  // mirror pass while active; RenderKit gates the mirror accordingly).
  tSsr: { value: null as THREE.Texture | null },
  uSsrStrength: { value: 0 },
  uResolution: { value: new THREE.Vector2(1, 1) },
  // Operator batch 2026-12-14 ("Real vs Ours — ours is too perfect … the
  // glossiness-to-bumpy ratio should vary over the texture — some places are
  // puddles, others slightly less glossy with the bumpmaps appearing"): the
  // mirror/SSR mix used to be UNIFORM across the slick ribbon — every metre
  // reflected every lamp at full strength. A world-space puddle mask (fixed
  // to the GROUND, not the ribbon UVs — real puddles do not travel with the
  // strip texture) now breaks the ribbon into puddle films (low roughness,
  // full-strength reflection) and damp patches (scan roughness kept, so the
  // normal-map aggregate relief reads, reflection damped), and the overall
  // mix is scaled 0.8 — the requested ~20% toning-down.
  tPuddle: { value: null as THREE.Texture | null },
  uPuddleScales: { value: new THREE.Vector2(1 / 14, 1 / 4.7) },
  // Operator 2026-12-14 ("add bumpmaps to the reflection"): the mirror/SSR
  // taps used to sample dead-flat screen UVs — a perfect mirror sheet. A
  // world-anchored procedural ripple now wobbles both taps (main.ts drives
  // this off the monotonic world-anim clock; one float write per frame).
  uTime: { value: 0 },
  // Goal batch 8 (operator: "high frequency bump maps on wet surfaces" +
  // "dynamic sharp bumps (at ultra) to mimic the drops hitting"): uWet is the
  // live rain wetness 0..1 (main drives it off weather.rainLevel while the
  // slick gate is open) and scales the ripple/bump amplitude so a dry ribbon
  // never wears water wobble; uImpact is the quality gate (1 on ULTRA, else
  // 0) that switches on the sharp transient drop-impact ripples.
  uWet: { value: 0 },
  uImpact: { value: 0 },
};

/** Tileable fbm value-noise puddle mask (module lazy singleton, shared).
 *  4 octaves on wrapping lattices (3/6/12/24 cells across the tile) threshold
 *  into blobby water films; the shader samples it at two world scales so the
 *  14 m tile period never reads as a repeat. */
let puddleMask: THREE.CanvasTexture | null = null;
function getPuddleMask(): THREE.CanvasTexture {
  if (puddleMask) return puddleMask;
  const N = 256;
  const c = document.createElement('canvas');
  c.width = N; c.height = N;
  const g = c.getContext('2d')!;
  const img = g.createImageData(N, N);
  const hash = (x: number, y: number, s: number): number => {
    let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  // Value noise on a `lat`-cell lattice that wraps modulo lat → seamless tile.
  const noise = (x: number, y: number, lat: number, s: number): number => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const fx = x - xi, fy = y - yi;
    const wx = fx * fx * (3 - 2 * fx), wy = fy * fy * (3 - 2 * fy);
    const x0 = ((xi % lat) + lat) % lat, x1 = (x0 + 1) % lat;
    const y0 = ((yi % lat) + lat) % lat, y1 = (y0 + 1) % lat;
    const a = hash(x0, y0, s), b = hash(x1, y0, s);
    const cc = hash(x0, y1, s), d = hash(x1, y1, s);
    return a + (b - a) * wx + (cc - a) * wy + (a - b - cc + d) * wx * wy;
  };
  const sstep = (e0: number, e1: number, x: number): number => {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  for (let py = 0; py < N; py++) {
    for (let px = 0; px < N; px++) {
      const u = px / N, v = py / N;
      let f = 0, amp = 0.5, lat = 3;
      for (let o = 0; o < 4; o++) {
        f += amp * noise(u * lat, v * lat, lat, 7 + o * 131);
        amp *= 0.5; lat *= 2;
      }
      // Threshold into films: ~a third of the ribbon reads as standing water,
      // the rest damp asphalt (soft edges — no hard puddle outlines).
      const m = sstep(0.5, 0.72, f);
      const i = (py * N + px) * 4;
      const bv = Math.round(m * 255);
      img.data[i] = bv; img.data[i + 1] = bv; img.data[i + 2] = bv; img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  puddleMask = new THREE.CanvasTexture(c);
  puddleMask.wrapS = puddleMask.wrapT = THREE.RepeatWrapping;
  puddleMask.colorSpace = THREE.NoColorSpace;
  puddleMask.minFilter = THREE.LinearMipmapLinearFilter;
  puddleMask.generateMipmaps = true;
  puddleMask.userData.shared = true; // module singleton: chunk teardown never owns it
  return puddleMask;
}
/** S26: the road-layer shader injection — links the shared uniform holder
 *  (roadLayers.ts) into EVERY road material and grows the per-layer blend
 *  blocks (the terrain.ts idiom, unrolled with literal indices because GLSL
 *  sampler arrays only accept constant expressions). The band axis is the
 *  ARC LENGTH (uv.y × uRoadSPerV = metres of track), not height: the ribbon
 *  UV already spans the tile phase over the whole spine, so no custom
 *  attribute is needed. Roughness rides the packed NR tiles' alpha; the
 *  base strip's normalMap keeps the relief (a layer TBN frame would fight
 *  the banked bake). Physics is untouched — wheel friction still reads the
 *  surface ZONES (def.surfaces). */
function injectRoadLayerShader(
  shader: { vertexShader: string; fragmentShader: string; uniforms: Record<string, { value: unknown }> },
): void {
  const U = roadLayerUniforms;
  shader.uniforms.uRoadLayerCount = U.count;
  shader.uniforms.uRoadLayerAlbedo = U.albedo;
  shader.uniforms.uRoadLayerNR = U.nr;
  shader.uniforms.uRoadLayerA = U.a;
  shader.uniforms.uRoadLayerB = U.b;
  shader.uniforms.uRoadLayerC = U.c; // goal batch 5: mask scale/opacity
  shader.uniforms.uRoadSPerV = U.sPerV;
  shader.uniforms.uRoadWidthM = U.width;
  shader.uniforms.uRoadTileM = U.tileM;
  // Goal batch 9 (BACKLOG: "all road textures react to rain and snow"): the
  // ramped weather intensities (rain, snow) — the shader-side term below.
  shader.uniforms.uRoadWeather = U.wx;
  // Goal batch 10: the material-intensity knobs (gloss dry/wet, diffuse
  // dry/wet) — blended by the live rain level in the fragment below.
  shader.uniforms.uRoadMaterial = U.mat;
  // Goal batch 11: the base-strip knobs (the doc's roadBase record) — the
  // tiling multiplier scales the base uv varyings, the roughness multiplier
  // scales the base roughness contribution.
  shader.uniforms.uRoadBaseScale = U.baseScale;
  shader.uniforms.uRoadBaseRough = U.baseRough;

  // Vertex: the ribbon UVs carry the arc length + the lateral metres.
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>
uniform float uRoadSPerV;
uniform float uRoadWidthM;
uniform float uRoadBaseScale;
varying float vRoadS;
varying float vRoadU;`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>
vRoadS = uv.y * uRoadSPerV;
vRoadU = uv.x * uRoadWidthM;`)
    // Goal batch 11: the base strip's scale knob — the base textures' uv
    // varyings scale together (albedo + normal + roughness stay in register);
    // the guards mirror uv_vertex's own declarations.
    .replace('#include <uv_vertex>', `#include <uv_vertex>
#ifdef USE_MAP
vMapUv *= uRoadBaseScale;
#endif
#ifdef USE_NORMALMAP
vNormalMapUv *= uRoadBaseScale;
#endif
#ifdef USE_ROUGHNESSMAP
vRoughnessMapUv *= uRoadBaseScale;
#endif`);

  // The unrolled per-layer blocks: band weight on vRoadS (wobble + soft
  // edges, the terrain recipe), albedo mix into diffuseColor, roughness
  // accumulate for the roughnessmap hook below.
  const blocks: string[] = [];
  for (let li = 0; li < ROAD_LAYER_MAX; li++) {
    blocks.push(`
  if (uRoadLayerCount > ${li}) {
    vec4 A = uRoadLayerA[${li}];
    vec4 B = uRoadLayerB[${li}];
    float wob = (rlNoise(vec2(vRoadS / 12.0 + ${(li * 7.31).toFixed(2)}, ${(li * 3.17).toFixed(2)})) - 0.5)
              * 2.0 * A.w * (A.z - A.y);
    float lo = A.y + wob;
    float hi = A.z + wob;
    float bl = B.x;
    float e = bl > 0.001
      ? smoothstep(lo - bl, lo, vRoadS) * (1.0 - smoothstep(hi, hi + bl, vRoadS))
      : step(lo, vRoadS) * step(vRoadS, hi);
    // Goal batch 5: the terrain kit's patchy noise mask (two octaves, the
    // second keeping the 0.41 ratio). A road ribbon has no sea level, so only
    // mode 1 (noise) exists; mode 0 leaves m at 1 (the layer unmasked).
    float m = 1.0;
    if (int(B.y + 0.5) == 1) {
      float ps = mix(3.0, 30.0, uRoadLayerC[${li}].x);
      vec2 rp = vec2(vRoadU, vRoadS);
      float fb = rlNoise(rp / ps) * 0.62
               + rlNoise(rp / (ps * 0.41) + 11.1) * 0.38;
      m = smoothstep(0.38, 0.62, fb) * uRoadLayerC[${li}].y;
    }
    float w = clamp(A.x * e * m, 0.0, 1.0);
    if (w > 0.001) {
      // Goal batch 10: the per-layer texture scale — the shared 6 m photo
      // tile multiplied by the layer's scale (C.z), so one layer can run
      // coarse paving grain while another keeps fine asphalt.
      float tileM = uRoadTileM * uRoadLayerC[${li}].z;
      vec2 luv = vec2(vRoadU, vRoadS) / tileM;
      diffuseColor.rgb = mix(diffuseColor.rgb, texture2D(uRoadLayerAlbedo[${li}], luv).rgb, w);
      gRoadRL += texture2D(uRoadLayerNR[${li}], luv).a * w;
      gRoadRW += w;
    }
  }`);
  }

  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
varying float vRoadS;
varying float vRoadU;
uniform int uRoadLayerCount;
uniform sampler2D uRoadLayerAlbedo[${ROAD_LAYER_MAX}];
uniform sampler2D uRoadLayerNR[${ROAD_LAYER_MAX}];
uniform vec4 uRoadLayerA[${ROAD_LAYER_MAX}];
uniform vec4 uRoadLayerB[${ROAD_LAYER_MAX}];
uniform vec4 uRoadLayerC[${ROAD_LAYER_MAX}]; // goal batch 5: mask scale/opacity
uniform float uRoadTileM;
uniform vec2 uRoadWeather; // goal batch 9: x rain 0..1 · y snow 0..1
uniform vec4 uRoadMaterial; // goal batch 10: gloss dry · gloss wet · diffuse dry · diffuse wet
uniform float uRoadBaseRough; // goal batch 11: base-strip roughness multiplier
float gRoadRL;
float gRoadRW;
float gWRain; // weather term scratch (map_fragment assigns, roughness reads)
float gWSnow;
float rlHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float rlNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = rlHash(i); float b = rlHash(i + vec2(1.0, 0.0));
  float c = rlHash(i + vec2(0.0, 1.0)); float d = rlHash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}`)
    .replace('#include <map_fragment>', `#include <map_fragment>
gRoadRL = 0.0;
gRoadRW = 0.0;
${blocks.join('')}
// Goal batch 9 (BACKLOG: "ensure that all road textures are reacting to rain
// and snow somehow"): the shader-side weather term — it rides EVERY road
// material (base strip + all painted layers at once), so a layer never keeps
// its dry look under a downpour. Rain: a darker, saturation-preserving wet
// read on any surface. Snow: packs toward the snow tint. Uniform-driven —
// zero texture samplers, the 16-unit fragment budget is untouched.
gWRain = uRoadWeather.x;
gWSnow = uRoadWeather.y;
if (gWRain > 0.001) {
  diffuseColor.rgb *= mix(1.0, 0.70, gWRain);
}
if (gWSnow > 0.001) {
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.80, 0.85, 0.92), gWSnow * 0.8);
}
// Goal batch 10: the diffuse knob — dry numbers when dry, wet numbers under
// rain (the same blend the weather term above rides). Neutral = 1.
diffuseColor.rgb *= mix(uRoadMaterial.z, uRoadMaterial.w, gWRain);
`)
    .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
// Goal batch 11: the base strip's roughness knob — scales the base
// contribution BEFORE the painted layers mix their own roughness over it,
// so a band always keeps the layer's look.
roughnessFactor *= uRoadBaseRough;
if (gRoadRW > 0.001) {
  roughnessFactor = mix(roughnessFactor, gRoadRL / gRoadRW, clamp(gRoadRW, 0.0, 1.0));
}
// Goal batch 9: the weather term's roughness half — rain glosses every road
// toward a water film, snowfall roughens it toward packed snow. Lands after
// the layer mix so painted layers react too; the wet kit's puddle damp (if
// any) still scales the result downstream.
if (gWRain > 0.001) {
  roughnessFactor = mix(roughnessFactor, 0.22, gWRain * 0.85);
}
if (gWSnow > 0.001) {
  roughnessFactor = mix(roughnessFactor, 0.93, gWSnow);
}
// Goal batch 10: the glossiness knob — divides roughness (higher = glossier),
// dry numbers when dry, wet numbers under rain. Neutral = 1.
roughnessFactor /= clamp(mix(uRoadMaterial.x, uRoadMaterial.y, gWRain), 0.1, 4.0);
`);
}

function roadMaterial(surf: SurfaceId, roadWidth: number): THREE.MeshStandardMaterial {
  // gen in the key: a bake that landed before the photo set settled re-bakes
  // once after (the strip carries the photo base now).
  const photo = roadPhoto.gen > 0 && (surf === 'asphalt' || surf === 'wet');
  const key = `${surf}|${roadWidth}|${roadPhoto.gen}`;
  let m = surfaceMats.get(key);
  if (!m) {
    let t = surfaceTexs.get(key);
    if (!t) { t = makeRoadTexture(surf, roadWidth); surfaceTexs.set(key, t); }
    // Phase 8: tiled normal map gives the strip aggregate relief under the
    // key light (flat matte plastic was part of the "junior dev" read).
    // Phase 22: the asphalt family swaps to the Poly Haven scan's normal +
    // roughness (tiled at P metres); the procedural normal stays as the
    // fallback and for snow/ice/dirt/gravel.
    m = new THREE.MeshStandardMaterial({
      map: t, roughness: SURFACE_ROUGH[surf],
      normalMap: photo && roadPhoto.normal
        ? clonePhotoTile(roadPhoto.normal, roadWidth)
        : makeTileableNormalMap(SURFACE_SEED[surf], 256, 1.1),
      normalScale: new THREE.Vector2(photo ? 0.8 : 0.55, photo ? 0.8 : 0.55),
      // Operator wet-road rule (2026-12-14): paved roads wear reflectivity
      // ONLY from the rain-gated mirror/SSR kit — the dry IBL sheen is cut on
      // every pave surface (asphalt + the built-wet city strip), so a dry
      // ribbon never glows like a wet one at grazing light. 0.92/1 → 0.35;
      // the kit carries the wet read when it IS raining.
      envMapIntensity: surf === 'wet' || surf === 'asphalt' ? 0.35 : 1,
    });
    if (photo && roadPhoto.rough) {
      m.roughnessMap = clonePhotoTile(roadPhoto.rough, roadWidth);
    }
    // Operator crop (nordic frozen section, 2026-12-14): "why are surfaces
    // glossy when it's not raining?" — the mirror/SSR/puddle kit was gated on
    // wet OR ice, so the dry frozen lake wore a rain-slick water film on top
    // of ice's own gloss. The kit is RAIN-only now; ice keeps its sheen from
    // roughness alone (0.5), snow from 0.9.
    if (surf === 'wet') {
      if (!reflectUniforms.tPuddle.value) reflectUniforms.tPuddle.value = getPuddleMask();
      // Phase 14: mirror-plan reflection mix (see reflectUniforms above).
      // Mixed before tonemapping so both sides of the mix are linear HDR:
      // the RT pass and the composer render to targets, where three skips
      // in-shader tonemapping (OutputPass owns it).
      m.onBeforeCompile = (shader) => {
        shader.uniforms.tReflect = reflectUniforms.tReflect;
        shader.uniforms.uReflectStrength = reflectUniforms.uReflectStrength;
        shader.uniforms.tSsr = reflectUniforms.tSsr;
        shader.uniforms.uSsrStrength = reflectUniforms.uSsrStrength;
        shader.uniforms.uResolution = reflectUniforms.uResolution;
        shader.uniforms.tPuddle = reflectUniforms.tPuddle;
        shader.uniforms.uPuddleScales = reflectUniforms.uPuddleScales;
        shader.uniforms.uTime = reflectUniforms.uTime;
        // Goal batch 8: wetness + ULTRA impact gate ride the shared uniforms
        // (main drives uWet off weather.rainLevel while the slick gate is
        // open; uImpact is the quality tier).
        shader.uniforms.uWet = reflectUniforms.uWet;
        shader.uniforms.uImpact = reflectUniforms.uImpact;
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `#include <common>
varying vec3 vWPos;
uniform sampler2D tReflect;
uniform sampler2D tSsr;
uniform sampler2D tPuddle;
uniform vec2 uPuddleScales;
uniform float uReflectStrength;
uniform float uSsrStrength;
uniform vec2 uResolution;
uniform float uTime;
uniform float uWet;
uniform float uImpact;
// Tileable value-noise pair for the reflection bump: two octaves of
// ground-anchored ripple, finite-differenced into a wobble vector that
// perturbs the mirror/SSR tap UVs ("add bumpmaps to the reflection").
float rHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float rNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = rHash(i); float b = rHash(i + vec2(1.0, 0.0));
  float c = rHash(i + vec2(0.0, 1.0)); float d = rHash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
vec2 reflectBump(vec2 wp) {
  // Wrap world coords FIRST: fract() on ~5000-metre lattice args quantises
  // in float32 and the noise bands into sharp seams (the operator's "weird
  // sharp lines" family). mod-64 keeps every hash arg small; the ripple
  // pattern repeats at ~71 m / ~24 m — invisible at ripple amplitude.
  vec2 w = mod(wp, 64.0);
  vec2 bp = w * 0.9 + vec2(uTime * 0.22, uTime * 0.13);   // slow drift
  float e = 0.42;
  float bx = rNoise(bp + vec2(e, 0.0)) - rNoise(bp - vec2(e, 0.0));
  float bz = rNoise(bp + vec2(0.0, e)) - rNoise(bp - vec2(e, 0.0));
  vec2 bp2 = w * 2.7 - vec2(uTime * 0.31, uTime * 0.17);  // finer octave
  float e2 = 0.5;
  bx += 0.5 * (rNoise(bp2 + vec2(e2, 0.0)) - rNoise(bp2 - vec2(e2, 0.0)));
  bz += 0.5 * (rNoise(bp2 + vec2(0.0, e2)) - rNoise(bp2 - vec2(0.0, e2)));
  // Goal batch 8 (operator: "high frequency bump maps on wet surfaces"): a
  // third, much finer octave (w*6.5) so the wet film carries high-frequency
  // relief instead of only the two slow undulations above.
  vec2 bp3 = w * 6.5 - vec2(uTime * 0.52, uTime * 0.41);
  float e3 = 0.40;
  bx += 0.25 * (rNoise(bp3 + vec2(e3, 0.0)) - rNoise(bp3 - vec2(e3, 0.0)));
  bz += 0.25 * (rNoise(bp3 + vec2(0.0, e3)) - rNoise(bp3 - vec2(0.0, e3)));
  // Goal batch 8 (operator: "dynamic sharp bumps (at ultra) to mimic the
  // drops hitting"): a fast-drifting fine lattice thresholded into narrow
  // spikes — individual drops striking the film. uImpact (ULTRA gate) switches
  // the whole term off below ULTRA so lower tiers keep the calm film.
  vec2 bp4 = w * 9.0 + vec2(uTime * 1.9, uTime * 1.5);
  float e4 = 0.30;
  float ix = rNoise(bp4 + vec2(e4, 0.0)) - rNoise(bp4 - vec2(e4, 0.0));
  float iz = rNoise(bp4 + vec2(0.0, e4)) - rNoise(bp4 - vec2(0.0, e4));
  float spike = uImpact * smoothstep(0.22, 0.55, abs(ix) + abs(iz));
  bx += spike * ix * 1.6;
  bz += spike * iz * 1.6;
  // Wetness scales the whole wobble: a dry ribbon never wears water ripple.
  return vec2(bx, bz) * uWet;
}
`)
          // Puddle film mask (world XZ — ground-fixed, two scales so the tile
          // period never reads): damp patches keep the scan roughness (the
          // normal-map aggregate bump reads there), puddle films drop to a
          // water-slick roughness. Feeds both the roughness and the mix below.
          .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
      float pmA = texture2D(tPuddle, vWPos.xz * uPuddleScales.x).r;
      float pmB = texture2D(tPuddle, vWPos.xz * uPuddleScales.y + 0.37).r;
      float puddle = clamp(pmA * 0.72 + pmB * 0.38, 0.0, 1.0);
      roughnessFactor *= mix(1.0, 0.62, puddle);`)
          .replace('#include <tonemapping_fragment>', `
      vec3 vdir = normalize(cameraPosition - vWPos);
      // Operator batch ("reduce the unrealistic mirror-like appearance"): the
      // old pow-2 fresnel + 0.3 base put the mirror mix near full at every
      // shallow angle — the ribbon mirrored the skyline and smeared the
      // headlight bars into white sheets. Sharper falloff, lower base,
      // shorter fade, and a luminance clamp so a bright reflected source
      // streaks instead of blowing out.
      float fres = pow(1.0 - clamp(vdir.y, 0.0, 1.0), 3.2);
      float fade = 1.0 - clamp(distance(vWPos, cameraPosition) / 55.0, 0.0, 1.0);
      // Operator wet-road rule: when the rain gate IS open the puddle film
      // reads stronger than the pre-rule 0.45/0.3 — "more visible when it IS
      // raining" (0.65 read milky in the night close-up; 0.55/0.3 lands).
      float wetVar = 0.55 * mix(0.3, 1.0, puddle);
      // Operator 2026-12-14: "increase Road reflection intensity by 15%" and
      // "add bumpmaps to the reflection" — both mixes ride a 1.15 factor
      // (clamped: mix() extrapolates past 1), and BOTH taps sample through a
      // ground-anchored ripple wobble instead of dead-flat screen UVs, so the
      // film reads as water instead of a mirror sheet.
      vec2 ruv = clamp(gl_FragCoord.xy / uResolution
        + reflectBump(vWPos.xz) * (0.006 * wetVar), vec2(0.002), vec2(0.998));
      if (uReflectStrength > 0.001) {
        vec3 refl = texture2D(tReflect, ruv).rgb;
        refl = min(refl, vec3(1.6)); // clamp: no white smear off bright taps
        float amt = clamp(1.15 * uReflectStrength * fade * (0.15 + 0.85 * fres) * wetVar, 0.0, 1.0);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, refl, amt);
      }
      if (uSsrStrength > 0.001) {
        // 2×2 diffusion: raw SSR hits are sharper than a microfacet water
        // film allows, so average four half-res taps (offset in SSR texel
        // space) into a soft specular before mixing.
        vec2 so = (2.0 / uResolution);
        vec4 s0 = texture2D(tSsr, ruv + vec2(-so.x, -so.y));
        vec4 s1 = texture2D(tSsr, ruv + vec2(so.x, -so.y));
        vec4 s2 = texture2D(tSsr, ruv + vec2(-so.x, so.y));
        vec4 s3 = texture2D(tSsr, ruv + vec2(so.x, so.y));
        vec4 ssr = (s0 + s1 + s2 + s3) * 0.25;
        float amt = clamp(1.15 * uSsrStrength * fade * (0.15 + 0.85 * fres) * ssr.a * wetVar, 0.0, 1.0);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, min(ssr.rgb, vec3(1.6)), amt);
      }
      #include <tonemapping_fragment>`);
      };
    }
    // S26: the road texture layers ride EVERY road material. The wet kit's
    // onBeforeCompile (assigned above, if any) runs first; the injection
    // composes on top. Composition is anchor-safe in EITHER order because
    // every replacement keeps its `#include <...>` line as a prefix, so the
    // second pass still matches: the layer roughness mix lands between the
    // include and the puddle damp (puddles then scale the layer roughness —
    // slush read), the layer albedo block sits in map_fragment (which the
    // wet kit never touches), and the identifier sets are disjoint
    // (rlHash/rlNoise/vRoadS/vRoadU/uRoad* vs rHash/rNoise/vWPos/tReflect).
    const prevCompile = m.onBeforeCompile;
    m.onBeforeCompile = (shader, renderer) => {
      prevCompile?.call(m, shader, renderer);
      injectRoadLayerShader(shader);
    };
    // Goal batch 9: tag the bake so rebindRoadMaterials can spot meshes stuck
    // on a pre-photo gen (the 3 s boot cap's late-arrival window).
    m.userData.roadSurf = surf;
    m.userData.roadWidth = roadWidth;
    m.userData.roadGen = roadPhoto.gen;
    // Goal batch 10: the bump knob's neutral base (photo scans carry stronger
    // relief than the procedural normal) — setRoadBump scales from here.
    m.userData.roadBumpBase = photo ? 0.8 : 0.55;
    m.userData.shared = true;
    surfaceMats.set(key, m);
  }
  return m;
}

// Edge barrier per mood (operator, 2026-12-12: "there should be no way to
// reach an edge in a AAA game"). Shared materials, DoubleSide because the
// rail band is a bare quad strip and the camera sees it from both sides.
const BARRIER_COLORS: Record<string, number> = {
  mountains: 0x9aa0a8, highland: 0xa89f92, desert: 0xc2a678,
  nordic: 0xe8eef4, city: 0x767c86, bay: 0x8fa8b0,
};
const barrierMats = new Map<string, THREE.MeshStandardMaterial>();
function barrierMat(trackId: string): THREE.MeshStandardMaterial {
  let m = barrierMats.get(trackId);
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      color: BARRIER_COLORS[trackId] ?? 0x9aa0a8,
      roughness: 0.55, metalness: 0.35, side: THREE.DoubleSide,
    });
    m.userData.shared = true;
    barrierMats.set(trackId, m);
  }
  return m;
}

// Start/finish strip: the old solid 0xd8dce4 quad read as a glaring white
// stripe at night (operator 2026-12-14 round-4 crop: a full-width pale band
// across the road). A checkered canvas texture makes it read as the finish
// line it is — half the bright albedo, and a pattern instead of an artifact.
let checkTex: THREE.CanvasTexture | null = null;
function getCheckTexture(): THREE.CanvasTexture {
  if (checkTex) return checkTex;
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const g = c.getContext('2d')!;
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < 8; col++) {
      g.fillStyle = (col + row) % 2 === 0 ? '#d8dce4' : '#16181c';
      g.fillRect(col * 32, row * 32, 32, 32);
    }
  }
  checkTex = new THREE.CanvasTexture(c);
  checkTex.colorSpace = THREE.SRGBColorSpace;
  checkTex.magFilter = THREE.NearestFilter;
  checkTex.anisotropy = 4;
  return checkTex;
}
const stripMat = new THREE.MeshStandardMaterial({ map: getCheckTexture(), roughness: 0.8 });

/**
 * Road ribbon chunk: banked ribbon along the spine between two samples, with
 * start/finish strips and a physics trimesh collider (TDD §4.1).
 */
export function buildRoadChunk(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
): { group: THREE.Group; colliders: ColliderSpec[] } {
  const per = spine.samplesPerChunk();
  const i0 = chunkIndex * per;
  const i1 = Math.min(spine.samples.length - 1, i0 + per);
  const group = new THREE.Group();
  if (i1 <= i0) return { group, colliders: [] };

  // Texture phase from the GLOBAL arc length: tileCount tiles span the whole
  // spine, so each tile covers ~24 m of road and the dash cycle is continuous
  // across chunks — and across the seam on closed spines (tileCount is an
  // integer, so v(seam) ≡ 0 mod 1). The old per-chunk `vScale = length/24`
  // made tiles ~3 m tall and phase-jumped at every chunk boundary.
  const tileCount = Math.max(1, Math.round(spine.length / 24));

  // Zone surface of sample i (mirrors surfaceAt's t-range scan; the ribbon is
  // on-road by definition, so no gravel-shoulder override here).
  const zoneOf = (i: number): SurfaceId => {
    const t = spine.samples[i].t;
    for (const p of def.surfaces) if (t >= p.t0 && t <= p.t1) return p.surface;
    return 'asphalt';
  };

  // Goal batch 7 (operator 2026-12-20): the ground gap ELEVATES THE TRACK —
  // the whole road frame (ribbon + colliders, rails, walls, start/finish
  // strips) rides + gap while the terrain stays natural (the S19 grading
  // pull that trenching the ground — and sheeting the y = −1 skirt disc over
  // the corridor — is gone). Read once per chunk build; the gap is constant
  // within a build (main mirrors it before the ring builds).
  const roadLift = getGroundGap();

  // Banked cross-section: side rolled around the tangent by the bank angle,
  // so the outer edge lifts (superelevation, TDD §4.1).
  const pushFrame = (arr: number[], i: number, half: number, yOff: number): void => {
    const s = spine.samples[i];
    const cb = Math.cos(s.bank), sb = Math.sin(s.bank);
    const bx = s.sx * cb, by = sb, bz = s.sz * cb;
    arr.push(
      s.x + bx * half, yOff + by * half + s.elev + roadLift, s.z + bz * half,
      s.x - bx * half, yOff - by * half + s.elev + roadLift, s.z - bz * half,
    );
  };

  // Phase 3: split the ribbon into contiguous runs of equal surface zone.
  // Each run gets its own tinted mesh + collider spec, so def.surfaces
  // reaches the wheel friction path (before: the whole chunk was one
  // 'asphalt' trimesh — snow/ice/wet/dirt zones never touched the physics).
  // Runs share the boundary frame (vertices duplicated, positions coincident);
  // UVs stay in chunk coordinates so texture phase is continuous across runs.
  // A single-zone chunk (mountains, drag, city) produces exactly the old
  // geometry — same positions, UVs, winding, one asphalt collider.
  const colliders: ColliderSpec[] = [];
  let runStart = i0;
  while (runStart < i1) {
    const surf = zoneOf(runStart);
    let runEnd = runStart + 1;
    while (runEnd < i1 && zoneOf(runEnd) === surf) runEnd++;

    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    for (let i = runStart; i <= runEnd; i++) {
      pushFrame(positions, i, def.roadWidth / 2, 0.02);
      const v = (spine.samples[i].s / spine.length) * tileCount;
      uvs.push(0, v, 1, v);
    }
    // Winding: L_j, R_j, L_{j+1} / R_j, R_{j+1}, L_{j+1} — normals up
    // (tangent × side = +Y; the reverse order faces down and gets culled).
    for (let j = 0; j < runEnd - runStart; j++) {
      const a = j * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, roadMaterial(surf, def.roadWidth));
    mesh.receiveShadow = true;
    group.add(mesh);
    colliders.push({ geo, surface: surf });
    runStart = runEnd;
  }

  // S19 (D3): the viaduct merges into the road chunk when the gap is past
  // the grading threshold — always-generate: even buried, the deck + pillars
  // build (the geometry is cheap; the transition stays consistent).
  const viad = buildViaductChunk(def, spine, chunkIndex);
  if (viad) group.add(viad.group);

  // Edge barrier: visible rail band on both road edges + a taller invisible
  // collider wall behind it, so the car can neither drive off nor jump the
  // boundary (operator, 2026-12-12). Rails follow the banking like the ribbon.
  //
  // Phase 23 — corner-only (operator: "remove the barrier in most parts of
  // the tracks - except for corners"): the band + wall are emitted per RUN of
  // the spine's padded corner mask (track.ts cornerMask); straights stay open
  // to the terrain and the vehicle's scrape bound gates on the same mask, so
  // what you see is what stops you. The +15 m auto-reset net still catches a
  // straight-line runaway.
  const railPos: number[] = [];
  const railIdx: number[] = [];
  const wallPos: number[] = [];
  const wallIdx: number[] = [];
  const half = def.roadWidth / 2 + 0.25;
  const mask = spine.cornerMask();
  for (const side of [1, -1]) {
    // contiguous segments where both endpoints read corner
    let segStart = -1;
    for (let i = i0; i <= i1; i++) {
      const on = i < i1 && mask[i] !== 0 && mask[i + 1] !== 0;
      if (on && segStart < 0) segStart = i;
      if ((!on || i === i1) && segStart >= 0) {
        // closing at the chunk end keeps the last segment (i1−1 → i1)
        const e = i === i1 ? i : i - 1;
        const railBase = railPos.length / 3;
        const wallBase = wallPos.length / 3;
        // Operator 2026-12-14 ("we need a better barrier", arrow at the old
        // flat band): a 2-vert vertical stripe reads as painted paint, not a
        // barrier, from any chase/high angle. Now a proper guardrail profile
        // per sample: beam bottom → tilted face → top fold (three verts, two
        // quads per segment so the face catches light on the tilt), plus a
        // post quad behind the beam every 6th sample. All merged into the
        // same per-chunk railGeo — draw count unchanged.
        for (let q = segStart; q <= e; q++) {
          const s = spine.samples[q];
          const cb = Math.cos(s.bank), sb = Math.sin(s.bank);
          const x = s.x + s.sx * cb * half * side;
          const z = s.z + s.sz * cb * half * side;
          const lift = sb * half * side;
          const y = s.elev + roadLift + lift;
          const ox = s.sx * cb * side, oz = s.sz * cb * side; // outward unit
          railPos.push(
            x, y + 0.42, z,                       // beam bottom (at edge)
            x - ox * 0.03, y + 0.62, z - oz * 0.03, // face top (tilt in)
            x - ox * 0.10, y + 0.66, z - oz * 0.10, // top fold (inward lip)
          );
          wallPos.push(x, -0.5 + lift + s.elev + roadLift, z, x, 1.6 + lift + s.elev + roadLift, z);
        }
        for (let q = segStart; q < e; q++) {
          const r0 = railBase + (q - segStart) * 3;
          railIdx.push(
            r0, r0 + 1, r0 + 3, r0 + 1, r0 + 4, r0 + 3,        // tilted face
            r0 + 1, r0 + 2, r0 + 4, r0 + 2, r0 + 5, r0 + 4,    // top fold
          );
          // post behind the beam every 6th sample (quad in the tangent plane)
          if ((q - segStart) % 6 === 0) {
            const s = spine.samples[q];
            const cb = Math.cos(s.bank), sb = Math.sin(s.bank);
            const px = s.x + s.sx * cb * (half - 0.10) * side;
            const pz = s.z + s.sz * cb * (half - 0.10) * side;
            const py = s.elev + roadLift + sb * half * side;
            const b0 = railPos.length / 3;
            railPos.push(
              px, py + 0.02, pz,
              px + s.tx * 0.14, py + 0.02, pz + s.tz * 0.14,
              px, py + 0.60, pz,
              px + s.tx * 0.14, py + 0.60, pz + s.tz * 0.14,
            );
            railIdx.push(b0, b0 + 1, b0 + 2, b0 + 1, b0 + 3, b0 + 2);
          }
          const w0 = wallBase + (q - segStart) * 2;
          wallIdx.push(w0, w0 + 1, w0 + 2, w0 + 1, w0 + 3, w0 + 2);
        }
        segStart = -1;
      }
    }
  }
  // Operator 2026-12-14 (highland crop: "the fence would work great as the
  // barrier though - use that"): highland's wooden fence runs (highlandProps)
  // line both road edges continuously, so the metal rail band is redundant
  // there — the fence is the visible barrier. The collider wall below still
  // ships on every track, corners included.
  if (railIdx.length > 0 && def.id !== 'highland') {
    const railGeo = new THREE.BufferGeometry();
    railGeo.setAttribute('position', new THREE.Float32BufferAttribute(railPos, 3));
    railGeo.setIndex(railIdx);
    railGeo.computeVertexNormals();
    group.add(new THREE.Mesh(railGeo, barrierMat(def.id)));
  }
  if (wallIdx.length > 0) {
    const wallGeo = new THREE.BufferGeometry();
    wallGeo.setAttribute('position', new THREE.Float32BufferAttribute(wallPos, 3));
    wallGeo.setIndex(wallIdx);
    // Low friction / zero restitution (operator: touching the barrier at speed
    // "sent the car flying because of insane friction"): the wall must slide the
    // chassis along its face, not grab and trip it.
    colliders.push({ geo: wallGeo, surface: 'asphalt', friction: 0.08, restitution: 0 });
  }

  // start / finish strips (checker texture: module-level, shared)
  const addStrip = (from: number, to: number): void => {
    const sp: number[] = [], su: number[] = [], si: number[] = [];
    const steps = 4;
    for (let i = 0; i <= steps; i++) {
      const idx = Math.round(THREE.MathUtils.lerp(from, to, i / steps));
      const s = spine.samples[THREE.MathUtils.clamp(idx, 0, spine.samples.length - 1)];
      const bx = s.sx * Math.cos(s.bank), by = Math.sin(s.bank), bz = s.sz * Math.cos(s.bank);
      const w = def.roadWidth / 2 - 0.8;
      sp.push(s.x + bx * w, 0.04 + by * w + s.elev + roadLift, s.z + bz * w, s.x - bx * w, 0.04 - by * w + s.elev + roadLift, s.z - bz * w);
      su.push(0, i / steps, 1, i / steps);
      if (i < steps) { const a = i * 2; si.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(su, 2));
    g.setIndex(si);
    g.computeVertexNormals();
    group.add(new THREE.Mesh(g, stripMat));
  };
  if (chunkIndex === 0) addStrip(0, 3);
  // Closed circuits carry the start/finish strip ONCE, at the seam (samples
  // 0..3 live in chunk 0) — the tail chunk must NOT repeat it, or the finish
  // line would be painted twice at the loop's end.
  // Open sprints: the line sits at runLength (drag's ribbon runs on past it as
  // runoff, operator 2026-12-14) or, without the knob, at the last sample.
  // Default path is byte-identical to the old last-sample formula: endArc =
  // spine.length → endIdx = samples.length − 1.
  const endArc = def.runLength ?? spine.length;
  const endIdx = Math.min(spine.samples.length - 1, Math.round(endArc / def.sampleSpacing));
  const endChunk = Math.min(spine.chunkCount - 1, Math.floor(endIdx / spine.samplesPerChunk()));
  if (!def.closed && chunkIndex === endChunk) addStrip(endIdx - 4, endIdx);

  return { group, colliders };
}

/**
 * Chunk ring: active window of 1 behind / 5 ahead along the spline, builds
 * time-sliced (≤1 chunk per frame), tears down outside the window and hides
 * chunks behind the camera plane (TDD §4.4).
 */
export class ChunkRing<A = unknown> {
  private readonly groups = new Map<number, THREE.Group>();
  private readonly assets = new Map<number, A>();
  private queue: number[] = [];
  private carChunk = 0;
  /** S22 (D10): view-range scale over the streaming window (1 = base
   *  back-2/ahead-3). The SETTINGS slider scales it together with fog far +
   *  camera far; rebuildWorld re-applies it (a fresh ring starts at 1). */
  private viewScale = 1;

  setViewScale(s: number): void { this.viewScale = Math.max(1, s); }

  constructor(
    private readonly spine: TrackSpine,
    private readonly scene: THREE.Scene,
    private readonly builder: ChunkBuilder,
    private readonly onAdd: (colliders: ColliderSpec[]) => A,
    private readonly onRemove: (asset: A) => void,
    private readonly camera: THREE.Camera,
    /** S15 (D5): chunk teardown hook — the dressing registry drops the
     *  chunk's keys so a streamed-out scatter leaves no stale entries. */
    private readonly onDispose?: (chunkIndex: number) => void,
  ) {}

  get activeCount(): number { return this.groups.size; }
  get queuedCount(): number { return this.queue.length; }

  /** Is this chunk built right now (visuals + colliders live)? The civvy
   *  ground guard (traffic.ts) recycles cars the instant their chunk leaves
   *  the collider window — before a free-fall can bury them in the ribbon
   *  (operator 2026-12-14 crop: sunk car, roof + bars above the surface). */
  hasChunk(c: number): boolean { return this.groups.has(c); }

  update(): void {
    // Window sized to fog, not to a draw budget: fog far is 900 m and a chunk
    // is 256 m, so chunks past ~768 m ahead are invisible anyway — ahead 3 plus
    // the car's own chunk covers everything the fog reveals. The earlier ≤90
    // draw-call cap that motivated this trim was retired 2026-12-12 (TDD §3.9,
    // mid-range PC band); the window stays because the extra margin was
    // visually dead, not because of budget.
    // Closed circuits wrap the window modulo the chunk count (the chunk one
    // behind the car across the seam is chunk count−1, not nonexistent −1).
    // PHYSICS-AI: TWO chunks behind, not one — a chunk is 256 m, so a single
    // trailing chunk only guarantees road under the car back to the start of
    // its own chunk (0 m behind when the car enters a chunk). The AI field
    // (dynamic chassis: rivals lag up to the 180 m re-stage, police spawn 76 m
    // behind and cull at 240 m) needs real colliders ≥256 m behind or the
    // chassis falls through unbuilt road. The extra chunk stays invisible: it
    // sits behind the camera plane (frustum-culled), only its colliders live.
    // S22 (D10): the view-range slider scales the window — base is back 2 /
    // ahead 3 chunks (256 m each); the scale multiplies both sides.
    const back = Math.round(2 * this.viewScale);
    const ahead = Math.round(3 * this.viewScale);
    const count = this.spine.chunkCount;
    const closed = this.spine.def.closed;
    const win = new Set<number>();
    for (let d = -back; d <= ahead; d++) {
      win.add(closed
        ? ((this.carChunk + d) % count + count) % count
        : THREE.MathUtils.clamp(this.carChunk + d, 0, count - 1));
    }

    // queue missing chunks in distance order (circular distance when closed)
    const wanted: number[] = [];
    for (const c of win) if (!this.groups.has(c) && !this.queue.includes(c)) wanted.push(c);
    const cdist = (c: number): number => {
      const d = Math.abs(c - this.carChunk);
      return closed ? Math.min(d, count - d) : d;
    };
    wanted.sort((a, b) => cdist(a) - cdist(b));
    this.queue.push(...wanted);

    // teardown outside the window
    for (const c of [...this.groups.keys()]) {
      if (!win.has(c)) this.dispose(c);
    }
    this.queue = this.queue.filter(c => win.has(c));

    // build one chunk per frame (amortised ≤ 8 ms/frame, TDD §4.4)
    const next = this.queue.shift();
    if (next !== undefined) {
      const assets = this.builder(this.spine.def, this.spine, next);
      this.groups.set(next, assets.group);
      this.assets.set(next, this.onAdd(assets.colliders));
      this.scene.add(assets.group);
    }

    // Explicit hide for chunks fully behind the camera plane. Two guards:
    //  - test the chunk's FAR edge, not its start: a chunk spans 256 m, so
    //    keying off the start hides the whole chunk (road + ground under the
    //    car) once the car is ~56 m into it — invisible asphalt;
    //  - never hide a chunk at or ahead of the car's chunk, so a forward
    //    ribbon whose far edge wraps behind the camera plane on a hairpin
    //    can't blank out while still in view. Only the trailing chunk culls
    //    (closed circuits: the one behind wraps to chunk count−1).
    const camPos = this.camera.position;
    this.camera.getWorldDirection(ringFwd);
    for (const [c, group] of this.groups) {
      const behind = closed
        ? ((c - this.carChunk + count) % count) === count - 1
        : c < this.carChunk;
      if (!behind) { group.visible = true; continue; }
      const endIdx = Math.min(this.spine.samples.length - 1, (c + 1) * this.spine.samplesPerChunk());
      const s = this.spine.samples[endIdx];
      const dx = s.x - camPos.x, dz = s.z - camPos.z;
      group.visible = dx * ringFwd.x + dz * ringFwd.z > -40;
    }
  }

  setCarIndex(index: number): void {
    this.carChunk = this.spine.chunkOf(index);
  }

  /** Tear down every chunk + collider (track switch / mode teardown). */
  disposeAll(): void {
    for (const c of [...this.groups.keys()]) this.dispose(c);
    this.queue.length = 0;
  }

  private dispose(c: number): void {
    const group = this.groups.get(c);
    if (!group) return;
    const asset = this.assets.get(c);
    if (asset !== undefined) this.onRemove(asset);
    this.assets.delete(c);
    this.groups.delete(c);
    this.scene.remove(group);
    this.onDispose?.(c); // S15 (D5): dressing registry drops the chunk's keys
    group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry && !m.geometry.userData.shared) m.geometry.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      const kill = (mm: THREE.Material): void => { if (!mm.userData.shared) mm.dispose(); };
      if (Array.isArray(mat)) mat.forEach(kill);
      else if (mat) kill(mat);
    });
  }
}