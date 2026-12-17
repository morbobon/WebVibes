// S15 (D5) — the dressing override layer: stable keys over the procedural
// scatter + delta application. The scatter builders (vegetation.ts today)
// register EVERY placed instance under a stable key at build time; the map
// doc stores deltas over that scatter (`dressingEdits {removed, moved}`);
// this module rewrites instance matrices post-scatter so a delta is the only
// difference between the procedural world and the edited one.
//
// Key contract (D5): `${builder}:${chunkIdx}:${slotIdx}` — the slot ordinal
// runs over the builder's instance placement order, which is seeded and
// therefore deterministic: the same def + seed yields the same keys and the
// same transforms on every reload (test-edit-step15 asserts both).
//
// Lifecycle: registerChunkKeys() runs right after a chunk's scatter groups
// are built (the builder wrapper in main.ts); unregisterChunk() runs from
// ChunkRing's dispose path so a streamed-out chunk cannot leave stale
// registry entries behind. applyDeltas() is idempotent and global: it walks
// the live registry and rewrites the matrices of every affected instance,
// so it is safe to call after every chunk build and after every delta edit.
import * as THREE from 'three';

/** Doc-side schema (mapDoc.ts imports this type for parse/serialize). */
export interface DressingMoved {
  key: string;
  /** World-space position override (translation replaces the base one). */
  position?: [number, number, number];
  /** World-Y rotation override in rad (D12 wheel-rotate; absent = base). */
  rotY?: number;
}
export interface DressingEdits {
  removed: string[];
  moved: DressingMoved[];
}
export const emptyDressingEdits = (): DressingEdits => ({ removed: [], moved: [] });

interface Entry {
  mesh: THREE.InstancedMesh;
  iid: number;
  /** The scatter's own matrix (what the seed produced). */
  base: THREE.Matrix4;
  /** The effective matrix after deltas (base unless moved). */
  cur: THREE.Matrix4;
  chunk: number;
}

const registry = new Map<string, Entry>();
const degenerate = new THREE.Matrix4().makeScale(0, 0, 0);

/** Register one placed instance. `base` is read by the caller from the mesh
 *  AFTER placement (getMatrixAt) so this stays placement-loop agnostic. */
export function registerDressingKey(
  key: string, chunk: number, mesh: THREE.InstancedMesh, iid: number, base: THREE.Matrix4,
): void {
  registry.set(key, { mesh, iid, base: base.clone(), cur: base.clone(), chunk });
}

/** Drop every key of a chunk (ChunkRing dispose path). */
export function unregisterChunk(chunk: number): void {
  for (const [key, e] of registry) if (e.chunk === chunk) registry.delete(key);
}

/** Register every placed instance of a freshly built scatter group under
 *  `${builder}:${chunkIdx}:${slotIdx}` (D5). The slot ordinal runs over the
 *  group's InstancedMesh children in add order and their instance slots —
 *  the builder's seeded placement order, so the same def + seed yields the
 *  same keys and matrices on every reload. Base matrices are read back from
 *  the meshes AFTER placement, keeping this placement-loop agnostic. */
export function registerChunkKeys(builder: string, chunkIndex: number, group: THREE.Object3D): void {
  const m = new THREE.Matrix4();
  let ordinal = 0;
  for (const child of group.children) {
    if (!(child instanceof THREE.InstancedMesh)) continue;
    for (let iid = 0; iid < child.count; iid++) {
      child.getMatrixAt(iid, m);
      registerDressingKey(`${builder}:${chunkIndex}:${ordinal}`, chunkIndex, child, iid, m);
    }
    ordinal += child.count;
  }
}

export function dressingKeyCount(): number { return registry.size; }
export function dressingKeys(): string[] { return [...registry.keys()]; }

/** True while the entry's effective matrix still draws (not removed). */
const isLive = (e: Entry): boolean =>
  e.cur.elements[0] !== 0 || e.cur.elements[5] !== 0 || e.cur.elements[10] !== 0;

/** Live scatter instance count (removed keys excluded). */
export function dressingCensus(): number {
  let n = 0;
  for (const e of registry.values()) if (isLive(e)) n += 1;
  return n;
}

/** Reverse lookup: the key registered for one instance of one mesh
 *  (the S16 dressing pick maps a ray hit back to its key). null = unkeyed. */
export function dressingKeyOf(mesh: THREE.InstancedMesh, iid: number): string | null {
  for (const [key, e] of registry) {
    if (e.mesh === mesh && e.iid === iid) return key;
  }
  return null;
}

/** Ghost source for a live key: the instance's SHARED geometry + material
 *  (the ghost clones the materials, never the geometry — §3.11 rule) and the
 *  current world matrix (chunk groups carry no transform, so instance
 *  matrices are world). null = unknown or removed. */
export function dressingGhostSource(
  key: string,
): { geometry: THREE.BufferGeometry; material: THREE.Material | THREE.Material[]; matrix: THREE.Matrix4 } | null {
  const e = registry.get(key);
  if (!e || !isLive(e)) return null;
  return { geometry: e.mesh.geometry, material: e.mesh.material, matrix: e.cur.clone() };
}

/** Effective world position of a key; null when unknown or removed. */
export function dressingPosition(key: string): [number, number, number] | null {
  const e = registry.get(key);
  if (!e || !isLive(e)) return null;
  const el = e.cur.elements;
  return [el[12], el[13], el[14]];
}

/** FNV-1a over the effective translations in sorted-key order — the
 *  "scatter identical to today" hash (no delta = same hash). */
export function dressingPositionHash(): string {
  const keys = [...registry.keys()].sort();
  let h = 0x811c9dc5;
  const push = (s: string): void => {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
  };
  for (const k of keys) {
    const p = dressingPosition(k);
    push(k);
    push(p ? `${p[0].toFixed(3)},${p[1].toFixed(3)},${p[2].toFixed(3)}` : '-');
  }
  return (h >>> 0).toString(16);
}

/** Rewrite every live entry's matrix per the deltas: removed → degenerate
 *  (instance draws nothing), moved → base with the translation replaced.
 *  Idempotent; safe to call after every chunk build and every delta edit. */
export function applyDressingDeltas(edits: DressingEdits | null | undefined): void {
  const removed = new Set(edits?.removed ?? []);
  const moved = new Map<string, DressingMoved>();
  for (const m of edits?.moved ?? []) moved.set(m.key, m);
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const spin = new THREE.Quaternion();
  const Y = new THREE.Vector3(0, 1, 0);
  for (const [key, e] of registry) {
    if (removed.has(key)) {
      e.cur.copy(degenerate);
    } else {
      const mv = moved.get(key);
      e.base.decompose(pos, quat, scale);
      if (mv?.rotY !== undefined) {
        // D12: the wheel spins around WORLD Y — pre-multiply the yaw onto the
        // base orientation so the instance keeps its lean/tint but turns.
        spin.setFromAxisAngle(Y, mv.rotY);
        quat.premultiply(spin);
      }
      if (mv?.position) pos.set(mv.position[0], mv.position[1], mv.position[2]);
      e.cur.compose(pos, quat, scale);
    }
    e.mesh.setMatrixAt(e.iid, e.cur);
    e.mesh.instanceMatrix.needsUpdate = true;
  }
}

/** Effective world-Y rotation (rad) of a key — the wheel-rotate readout for
 *  dressing (base yaw when no rotY override). */
export function dressingRotY(key: string): number | null {
  const e = registry.get(key);
  if (!e || !isLive(e)) return null;
  const q = new THREE.Quaternion().setFromRotationMatrix(e.cur);
  const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
  return Math.atan2(fwd.x, fwd.z);
}