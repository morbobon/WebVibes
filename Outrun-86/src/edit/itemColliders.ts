// src/edit/itemColliders.ts — per-item physics bodies (expansion plan S13,
// D4). Every placed item may carry a static Rapier body so the PLAYER
// VEHICLE collides with placed scenery (drive into a tree and it holds).
// AI fleets keep lane-following and ignore these bodies in v1 — documented,
// not a bug (D4).
//
// Shape auto-derivation (D4): the built mesh's world-space Box3 decides —
// a box by default, a cylinder (Rapier's Y-axis cylinder, matching the
// item's upright frame + tilt) when the item is tall-and-thin (height ≥ 3×
// the larger horizontal extent: poles, trunks). Buildings and wide scenery
// ride boxes; the plan's trimesh option stays parked (boxes are cheaper and
// the vehicle never rides an item).
//
// Diff discipline (plan §2: "item collider changes rebuild just that
// body"): sync() keys each item on an effective-state signature
// (collider flag + position + rotation + scale + normal); unchanged items
// keep their collider handle untouched.
//
// Ghost exclusion (plan §2): the move-drag ghost is a scene-level clone
// that never enters the item ledger — sync() only ever sees ledger
// entries, so ghosts own no bodies. The ORIGINAL keeps its body at its
// original spot during a drag; commitMove() moves it (the record changed).
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { PhysicsWorld } from '../physics/world';
import type { ItemRecord } from './mapDoc';
import { colliderDefault } from './itemCatalog';

/** What the sync diffs over: one ledger entry's view. rec/obj are passed by
 *  reference — sync only reads (the layer owns the records). */
export interface ColliderItemView {
  id: string;
  rec: ItemRecord;
  obj: THREE.Object3D | null;
}

type Shape =
  | { kind: 'box'; half: THREE.Vector3; center: THREE.Vector3 }
  | { kind: 'cyl'; halfH: number; radius: number; center: THREE.Vector3 };

// Tall-and-thin threshold (D4 "capsule / cylinder for poles and trunks").
const TALL_RATIO = 3;
// Contacts should scrape, not trampoline: the 2026-12-13 edge-wall lesson
// was about GRAB (friction); items should push the chassis aside instead of
// bouncing it, so restitution stays near zero.
const FRICTION = 0.45;
const RESTITUTION = 0.05;
// Probe ray: the tallest legitimate template is ~15 m and the scale cap is
// 4× — 80 m of headroom + 160 m of reach covers any seated placement.
const PROBE_FROM = 80;
const PROBE_TOI = 160;

export class ItemColliderSync {
  private readonly physics: PhysicsWorld;
  private readonly handles = new Map<string, RAPIER.Collider>();
  /** Collider.handle mirror of `handles` — the probe predicate needs the
   *  number-keyed set (the map is item-id keyed). */
  private readonly handleIds = new Set<number>();
  private readonly sigs = new Map<string, string>();
  /** Collider-set mutation since the last world.step() — the query-pipeline
   *  staleness guard (probeDown). */
  private queryStale = false;

  // Scratch — zero-alloc discipline on the (rare) mutation paths.
  private readonly box = new THREE.Box3();
  private readonly size = new THREE.Vector3();
  private readonly center = new THREE.Vector3();
  private readonly quat = new THREE.Quaternion();

  constructor(physics: PhysicsWorld) {
    this.physics = physics;
  }

  /** Live body count (the editor's `colliderCount` hook). */
  get count(): number { return this.handles.size; }

  /** Diff-sync one mutation's worth of ledger entries. Only items whose
   *  effective state changed rebuild; everything else keeps its handle. */
  sync(items: ColliderItemView[]): void {
    const seen = new Set<string>();
    for (const it of items) {
      seen.add(it.id);
      const on = it.rec.collider ?? colliderDefault(it.rec.catalog);
      const live = on && it.obj !== null;
      // '' for off/no-object items: the short-circuit below still fires on
      // the next sync (the sig map remembers "nothing to build").
      const sig = live
        ? `${it.rec.position.join(',')}|${it.rec.rotation.join(',')}` +
          `|${it.rec.scale.join(',')}|${it.rec.normal}|${on}`
        : '';
      if (this.sigs.get(it.id) === sig) continue; // unchanged: body stays
      this.drop(it.id);
      this.sigs.set(it.id, sig);
      if (!live) continue;
      const shape = this.shapeOf(it.obj!);
      // Empty bounds (degenerate template): no body — the sig is set, so the
      // next sync does not rebuild; a late bank repair goes through
      // setItems() (clear → resync), which clears the sigs with it.
      if (shape) this.handles.set(it.id, this.create(shape, it.obj!));
    }
    for (const id of [...this.handles.keys()]) {
      if (!seen.has(id)) this.drop(id);
    }
  }

  /** Drop every body (session exit / setItems reset). */
  clear(): void {
    for (const id of [...this.handles.keys()]) this.drop(id);
    this.sigs.clear();
  }

  /** Downward ray at (x, z), filtered to ITEM bodies only — terrain, road
   *  and chunk colliders never answer, so the hit is unambiguously "this
   *  spot has an item body" (the S13 contract's probe). */
  probeDown(x: number, z: number): { hit: boolean; toi: number } {
    // Rapier scene queries ride the query pipeline (QBVH), which only
    // refreshes inside world.step() — a body created since the last frame
    // is invisible to castRay (verified against rapier3d-compat 0.21:
    // create→cast MISSes, create→step→cast HITs). The S13 witness toggles
    // a collider and probes within consecutive evaluates; under swiftshader
    // suite load no frame elapsed between the two round-trips and the fresh
    // body read as absent (S21 gate run 2, step 13 — reproduced same-tick,
    // tools log: hit:false/toi:-1 → hit:true one frame later). Step once
    // when the ledger has mutated since the last query: one extra tick per
    // mutation burst — the render loop steps every frame anyway, so the
    // probe's view is the world's true state, never a stale one.
    if (this.queryStale) {
      this.physics.step();
      this.queryStale = false;
    }
    const ray = new RAPIER.Ray({ x, y: PROBE_FROM, z }, { x: 0, y: -1, z: 0 });
    const hit = this.physics.world.castRay(
      ray, PROBE_TOI, true, undefined, undefined, undefined, undefined,
      (c) => this.handleIds.has(c.handle),
    );
    return hit ? { hit: true, toi: hit.timeOfImpact } : { hit: false, toi: -1 };
  }

  private drop(id: string): void {
    const c = this.handles.get(id);
    if (!c) return;
    this.handles.delete(id);
    this.handleIds.delete(c.handle);
    this.physics.world.removeCollider(c, false); // wakeUp false — house pattern
    this.queryStale = true; // the QBVH still remembers the removed body
  }

  /** Auto shape from the mesh bounds (D4). The item root is identity, so
   *  world space IS the placement frame; matrixWorld folds scale + tilt in.
   *  Clones on the return path: shapeOf's scratch vectors are reused by the
   *  next call — create() must not alias them. (Mutation paths are user
   *  events, not per-frame; a few Vector3 clones are free.) */
  private shapeOf(obj: THREE.Object3D): Shape | null {
    obj.updateWorldMatrix(true, true);
    this.box.setFromObject(obj);
    if (this.box.isEmpty()) return null;
    this.box.getSize(this.size);
    this.box.getCenter(this.center);
    if (this.size.y >= TALL_RATIO * Math.max(this.size.x, this.size.z)) {
      return {
        kind: 'cyl',
        halfH: this.size.y / 2,
        radius: Math.max(this.size.x, this.size.z) / 2,
        center: this.center.clone(),
      };
    }
    return {
      kind: 'box',
      half: this.size.clone().multiplyScalar(0.5),
      center: this.center.clone(),
    };
  }

  private create(shape: Shape, obj: THREE.Object3D): RAPIER.Collider {
    obj.getWorldQuaternion(this.quat);
    const desc = shape.kind === 'box'
      ? RAPIER.ColliderDesc.cuboid(shape.half.x, shape.half.y, shape.half.z)
      : RAPIER.ColliderDesc.cylinder(shape.halfH, shape.radius);
    desc.setTranslation(shape.center.x, shape.center.y, shape.center.z);
    desc.setRotation({ x: this.quat.x, y: this.quat.y, z: this.quat.z, w: this.quat.w });
    desc.setFriction(FRICTION);
    desc.setRestitution(RESTITUTION);
    // No parent body: a collider without one is static at the given pose —
    // exactly what a planted item is. (PhysicsWorld.addColliderSpecs stays
    // the chunk path; these ride the same world directly.)
    const col = this.physics.world.createCollider(desc);
    this.handleIds.add(col.handle);
    this.queryStale = true; // the QBVH does not know the new body yet
    return col;
  }
}
