import * as THREE from 'three';

// TDD §6 (Week 8 — Time Trial) — "Ghosts (Time Trial): record
// {t, x, y, z, yaw, speed} quantized at 10 Hz (~60 B/s → ~11 KB per 3-min
// run) → localStorage top-5 per track+car; playback = interpolated ghost
// mesh."
//
// Quantization table (applied in GhostRecorder.sample; idempotent, so
// finish() re-applies it safely):
//
//   field  | unit | quantization
//   -------+------+---------------------------------------------
//   t      |  s   | stored as-is (caller samples at ≤10 Hz)
//   x, y, z|  m   | round to 0.01 m   (Math.round(v * 100) / 100)
//   yaw    | rad  | round to 0.01 rad, wrapped into −π..π
//   speed  | m/s  | round to 0.1 m/s  (Math.round(v * 10) / 10)
//
// A 3-min run at 10 Hz = 1800 samples ≈ 11 KB — kept in a plain array.
//
// Persistence: localStorage key `outrun86:ghosts:v1:<trackId>` holds a JSON
// array of up to 5 runs sorted by time (best first); carTag is stored on each
// run and used to filter boards. ALL localStorage access is try/catch-wrapped
// (private-mode / quota safety).
//
// Playback: ONE translucent ghost car mesh (shared geometries, module-level,
// flagged userData.shared). update() brackets the time-ordered samples with a
// hinted binary search (O(1) amortized for monotonic race time), lerps
// position + shortest-arc yaw + speed into PRE-ALLOCATED fields and moves the
// mesh — zero per-frame allocations, same house style as net/client.ts.

/** Shortest-arc angular lerp (yaw wraps at ±π) — mirrors net/client.ts. */
function lerpAngle(a: number, b: number, t: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

/** Wrap an angle into −π..π. */
function wrapAngle(a: number): number {
  const twoPi = Math.PI * 2;
  let w = (a + Math.PI) % twoPi;
  if (w < 0) w += twoPi;
  return w - Math.PI;
}

export interface GhostSample { t: number; x: number; y: number; z: number; yaw: number; speed: number }
export interface GhostRun { trackId: string; carTag: string; time: number; samples: GhostSample[] }

// ── recording ────────────────────────────────────────────────────────────────

/**
 * Accumulates quantized ghost samples for one run. The caller decides the
 * sampling cadence (≤10 Hz); sample() quantizes + appends.
 */
export class GhostRecorder {
  private readonly trackId: string;
  private readonly carTag: string;
  private readonly samples: GhostSample[] = [];

  constructor(trackId: string, carTag: string) {
    this.trackId = trackId;
    this.carTag = carTag;
  }

  /** Call at most 10 Hz (the caller accumulates); quantizes + appends. */
  sample(tSec: number, x: number, y: number, z: number, yaw: number, speed: number): void {
    this.samples.push({
      t: tSec,
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,
      z: Math.round(z * 100) / 100,
      yaw: wrapAngle(Math.round(yaw * 100) / 100),
      speed: Math.round(speed * 10) / 10,
    });
  }

  /** Race-time of the most recent sample (0 before the first one). */
  get elapsed(): number {
    return this.samples.length === 0 ? 0 : this.samples[this.samples.length - 1].t;
  }

  /** Quantize + return the finished run, or null if too short/empty. */
  finish(): GhostRun | null {
    if (this.samples.length < 2) return null;
    // Re-apply quantization (idempotent) so the contract holds even if a
    // caller mutated raw values in between.
    for (const s of this.samples) {
      s.x = Math.round(s.x * 100) / 100;
      s.y = Math.round(s.y * 100) / 100;
      s.z = Math.round(s.z * 100) / 100;
      // t is stored as-is (seconds)
      s.yaw = wrapAngle(Math.round(s.yaw * 100) / 100);
      s.speed = Math.round(s.speed * 10) / 10;
    }
    return {
      trackId: this.trackId,
      carTag: this.carTag,
      time: this.samples[this.samples.length - 1].t,
      samples: this.samples.slice(),
    };
  }
}

// ── persistence ──────────────────────────────────────────────────────────────

const GHOST_KEY_PREFIX = 'outrun86:ghosts:v1:';
const BOARD_SIZE = 5;

/**
 * Top-5 ghost leaderboard per track+car in localStorage. All storage access
 * is try/catch-wrapped: private mode, disabled storage or quota errors must
 * never crash the game — they just mean "no ghosts".
 */
export class GhostStore {
  private static key(trackId: string): string {
    return GHOST_KEY_PREFIX + trackId;
  }

  private static read(trackId: string): GhostRun[] {
    try {
      const raw = localStorage.getItem(GhostStore.key(trackId));
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed as GhostRun[];
    } catch {
      return [];
    }
  }

  private static write(trackId: string, runs: GhostRun[]): void {
    try {
      localStorage.setItem(GhostStore.key(trackId), JSON.stringify(runs));
    } catch {
      // private mode / quota: silently drop the board update
    }
  }

  /** Best (lowest time) stored run for track+car, or null. */
  static loadBest(trackId: string, carTag: string): GhostRun | null {
    let best: GhostRun | null = null;
    for (const run of GhostStore.read(trackId)) {
      if (!run || run.carTag !== carTag || !Array.isArray(run.samples) || run.samples.length === 0) continue;
      if (!best || run.time < best.time) best = run;
    }
    return best;
  }

  /** Insert into the top-5 (by time) for track+car; returns true if it made the board. */
  static submit(run: GhostRun): boolean {
    const runs = GhostStore.read(run.trackId);
    runs.push(run);
    runs.sort((a, b) => a.time - b.time);
    while (runs.length > BOARD_SIZE) runs.pop();
    GhostStore.write(run.trackId, runs);
    return runs.includes(run);
  }

  static clear(trackId: string): void {
    try {
      localStorage.removeItem(GhostStore.key(trackId));
    } catch {
      // nothing to do — storage unavailable
    }
  }
}

// ── playback ─────────────────────────────────────────────────────────────────

// Shared ghost-car geometry + material (house rule: userData.shared). One
// ghost exists at a time, so the material is shared too and never disposed.
let ghostBodyGeo: THREE.BufferGeometry | null = null;
let ghostCabinGeo: THREE.BufferGeometry | null = null;
let ghostWheelGeo: THREE.BufferGeometry | null = null;
let ghostMat: THREE.MeshStandardMaterial | null = null;

function ghostAssets() {
  if (!ghostBodyGeo) {
    ghostBodyGeo = new THREE.BoxGeometry(1.8, 0.46, 4.2);
    ghostCabinGeo = new THREE.BoxGeometry(1.5, 0.4, 1.9);
    ghostWheelGeo = new THREE.CylinderGeometry(0.33, 0.33, 0.26, 12).rotateZ(Math.PI / 2);
    ghostMat = new THREE.MeshStandardMaterial({
      color: 0x9fd4ff,           // pale blue
      metalness: 0.1,
      roughness: 0.6,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,         // never occlude the real cars / track
    });
    for (const g of [ghostBodyGeo, ghostCabinGeo, ghostWheelGeo]) g.userData.shared = true;
    ghostMat.userData.shared = true;
  }
  return { body: ghostBodyGeo!, cabin: ghostCabinGeo!, wheel: ghostWheelGeo!, mat: ghostMat! };
}

function buildGhostMesh(): THREE.Group {
  const g = ghostAssets();
  const group = new THREE.Group();
  const body = new THREE.Mesh(g.body, g.mat);
  body.position.y = 0.5;
  const cabin = new THREE.Mesh(g.cabin, g.mat);
  cabin.position.set(0, 0.92, 0.2);
  group.add(body, cabin);
  for (const [x, z] of [[-0.82, -1.3], [0.82, -1.3], [-0.82, 1.3], [0.82, 1.3]] as const) {
    const w = new THREE.Mesh(g.wheel, g.mat);
    w.position.set(x, 0.33, z);
    group.add(w);
  }
  group.visible = false; // until update() lands inside the run's span
  return group;
}

/**
 * Renders one recorded run as an interpolated translucent ghost car.
 * update() is allocation-free: bracket search is hinted (O(1) amortized for
 * monotonic race time), all interpolated values land in pre-allocated fields.
 */
export class GhostPlayer {
  private readonly scene: THREE.Scene;
  private readonly mesh: THREE.Group;
  private samples: GhostSample[] = [];
  /** Moving index hint: largest i with samples[i].t <= last queried t. */
  private hint = 0;
  /** Pre-allocated interpolated pose — mutated per frame, never re-allocated. */
  private px = 0; private py = 0; private pz = 0; private pyaw = 0; private pSpeed = 0;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.mesh = buildGhostMesh();
    this.scene.add(this.mesh);
  }

  /** Interpolated ghost speed (m/s) at the last update() — for HUD/debug. */
  get speed(): number { return this.pSpeed; }

  /** Attach a run; ghost mesh appears from t=0 of the run. */
  load(run: GhostRun | null): void {
    this.samples = run && Array.isArray(run.samples) ? run.samples : [];
    this.hint = 0;
    this.mesh.visible = false;
  }

  /**
   * Largest i with samples[i].t <= tSec (tSec is guaranteed inside the span).
   * Fast path: if the previous hint still brackets tSec (monotonic race time)
   * we're done in O(1); otherwise fall back to a binary search.
   */
  private bracket(tSec: number): number {
    const s = this.samples;
    const n = s.length;
    if (this.hint < n && s[this.hint].t <= tSec && (this.hint === n - 1 || s[this.hint + 1].t > tSec)) {
      return this.hint;
    }
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (s[mid].t <= tSec) lo = mid;
      else hi = mid - 1;
    }
    this.hint = lo;
    return lo;
  }

  /** Interpolated pose at race-time `tSec`; moves the mesh; returns false outside the run's span. */
  update(tSec: number): boolean {
    const s = this.samples;
    const n = s.length;
    if (n < 2 || tSec < s[0].t || tSec > s[n - 1].t) {
      this.mesh.visible = false;
      return false;
    }
    const i = this.bracket(tSec);
    const j = i + 1 < n ? i + 1 : i;
    const a = s[i];
    const b = s[j];
    const span = b.t - a.t;
    const alpha = span <= 1e-6 ? 0 : (tSec - a.t) / span;
    this.px = a.x + (b.x - a.x) * alpha;
    this.py = a.y + (b.y - a.y) * alpha;
    this.pz = a.z + (b.z - a.z) * alpha;
    this.pyaw = lerpAngle(a.yaw, b.yaw, alpha);
    this.pSpeed = a.speed + (b.speed - a.speed) * alpha;

    this.mesh.visible = true;
    this.mesh.position.set(this.px, this.py, this.pz);
    this.mesh.rotation.y = this.pyaw;
    return true;
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    this.mesh.traverse((o) => {
      const m = o as THREE.Mesh;
      const mat = m.material;
      const kill = (mm: THREE.Material): void => { if (!mm.userData.shared) mm.dispose(); };
      if (Array.isArray(mat)) mat.forEach(kill);
      else if (mat) kill(mat);
    });
    this.samples = [];
  }
}
