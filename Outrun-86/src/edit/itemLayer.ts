// src/edit/itemLayer.ts — the placed-item layer (build plan S6; plan §3.6 item
// model + rotation frames, §3.9 auto/manual place, §3.10 clone/delete, §3.11
// ghost-move). Records are plain JSON (mapDoc.ItemRecord); scene objects are
// per-item template clones sharing geo/mat (userData.shared house rule — this
// layer NEVER disposes shared resources; only ghost-local material clones).
//
// Writes round to 2 decimals (§3.12 item-size note), so getItems() JSON
// round-trips byte-stably and the serialised doc stays ~90 B/item.
//
// Rotation frames (§3.6, verbatim): sliders are world-frame XYZ around world
// up by default; for normal 'terrain' the tilt is applied FIRST and the Y
// slider rotates around the item's local up (= the terrain normal). Composition:
// q = qTilt * qEuler(XYZ deg). 'up' and 'default' both align to identity in
// v1 — every catalog template is authored upright, so "re-level to world up"
// and "keep the catalog orientation" coincide; the distinction only bites for
// future tilted templates (the Metro-rebuild kit pieces).
//
// Interaction gating (build plan S6): clicks fire only while attached (edit
// mode), the gate callback says free-fly, and the event reaches the CANVAS —
// the panels are DOM siblings over the canvas, so panel clicks never arrive
// here (that IS the "cursor not over a panel" condition). Pointer lock
// (mouse-look, X key) suppresses clicks: X releases the lock before clicking
// (§3.2). Ghost follow ignores locked pointers (no cursor position exists).
import * as THREE from 'three';
import type { TrackSpine } from '../world/track';
import { heightAt, slopeAt } from '../world/terrain';
import type { PhysicsWorld } from '../physics/world';
import type { CatalogTemplate, ItemCatalog } from './itemCatalog';
import type { ItemNormal, ItemRecord } from './mapDoc';
import { ItemColliderSync, type ColliderItemView } from './itemColliders';
import { dressingGhostSource, dressingKeyOf } from '../world/dressing'; // S16 (D5)

const r2 = (v: number): number => Math.round(v * 100) / 100; // §3.12 write-time rounding
const RAD = Math.PI / 180;
const GHOST_OPACITY = 0.5; // §3.11 "half-transparent ghost copy"
const SLOPE_E = 6;         // central-difference epsilon — mirrors terrain.ts slopeAt L235
// §3.9 / build-plan S7 rejection sampler:
const RING_MARGIN = 2;       // candidate radius = footprintA + footprintB + 2 m
const RING_CANDIDATES = 48;  // golden-angle spread per spiral ring
const RING_STEP = 3;         // spiral expansion per fully-rejected ring
const RING_RINGS = 8;        // cap: base .. base + 21 m
const SLOPE_MAX = 0.35;      // steep-slope rejection (§3.9c)
const CORRIDOR_PAD = 0.5;    // corridor rejection margin past corridorHalf + footprint

export type GhostState = 'idle' | 'moving';

/** §7 transformItem patch — plain JSON in, runtime-validated at the boundary
 *  (automation callers can send anything). */
export interface ItemPatch {
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: [number, number, number];
  normal?: ItemNormal;
  snapTerrain?: boolean;
  /** S13 (D4): physics-body override — true/false forces the body; leaving
   *  it undefined keeps whatever the record carries (catalog default when
   *  never toggled). */
  collider?: boolean;
}

interface Entry { rec: ItemRecord; obj: THREE.Object3D | null; }

const isVec3 = (v: unknown): v is [number, number, number] =>
  Array.isArray(v) && v.length === 3 &&
  v.every((n) => typeof n === 'number' && Number.isFinite(n));

export class ItemLayer {
  /** Item group — added to the scene once. The name is the headless leak
   *  probe's handle (test-edit-step6 traverses the scene for it). */
  readonly root: THREE.Group;

  /** Selection changed (null = deselected). main.ts syncs the panel. */
  onSelectionChange: ((id: string | null) => void) | null = null;
  /** Operator 2026-12-17: a canvas click that missed items AND dressing —
   *  main's world-pick router takes it (kit / road / terrain selection). */
  onEmptyPick: ((e: PointerEvent) => void) | null = null;
  /** Any record/scene mutation (add/remove/transform/clone/commit/setItems). */
  onChange: (() => void) | null = null;
  /** S16 (D5): dressing selection changed (null = deselected) — main.ts
   *  syncs the compact bar. */
  onDressingChange: ((key: string | null) => void) | null = null;
  /** S16 (D12): wheel-rotate step for the selected dressing (rad, world Y) —
   *  main.ts writes the delta over the scatter. */
  onDressingRotate: ((key: string, deltaRad: number) => void) | null = null;
  /** S16 (D5): ghost-move commit for the selected dressing (world position). */
  onDressingMoveCommit: ((key: string, pos: [number, number, number]) => void) | null = null;

  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly canvas: HTMLElement;
  private readonly catalog: ItemCatalog;
  private readonly getSpine: () => TrackSpine;
  /** main.ts gate: edit mode AND free-fly control (§3.2/§3.3). */
  private readonly gate: () => boolean;

  private readonly entries = new Map<string, Entry>();
  private readonly order: string[] = [];
  private nextId = 1;
  private selectedId: string | null = null;
  /** S16 (D5): the selected dressing key — mutually exclusive with the item
   *  selection; the compact bar and the D12 wheel-rotate read it. */
  private dressingSel: string | null = null;
  private attachedFlag = false;
  private hint = 0; // spine window hint for seating (moving-window discipline)
  /** S13 (D4): static Rapier bodies for the placed items. Attached once via
   *  setPhysics (main.ts, after the world exists); null until then — the
   *  edit session cannot place items before boot finishes, so nothing is
   *  missed between construction and attachment. */
  private colliders: ItemColliderSync | null = null;

  // Ghost-move state (§3.11).
  private state: GhostState = 'idle';
  /** Operator 2026-12-17: origin of a pending empty-canvas world pick —
   *  pointerdown records it; pointerup fires main's router only for a
   *  stationary press (4 px = editorCam's click/drag line), so a drag-look
   *  never changes the selection or opens panels mid-drag. */
  private worldPickAt: { x: number; y: number } | null = null;
  private ghostId: string | null = null;
  /** S16 (D5): which selection the ghost drags — dressing ghosts ride the
   *  same state machine (commit/cancel paths shared). */
  private ghostKind: 'item' | 'dressing' = 'item';
  private ghostObj: THREE.Object3D | null = null;
  private readonly ghostPos = new THREE.Vector3();

  // Click-to-place state (§3.9 manual path).
  private placingCatalog: string | null = null;
  private placingNormal: ItemNormal = 'up';

  // Scratch — zero-alloc house rule on event paths.
  private readonly ray = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly v3 = new THREE.Vector3();
  private readonly qTilt = new THREE.Quaternion();
  private readonly qEuler = new THREE.Quaternion();
  private readonly eul = new THREE.Euler();
  private readonly UP = new THREE.Vector3(0, 1, 0);

  constructor(
    scene: THREE.Scene, camera: THREE.PerspectiveCamera, canvas: HTMLElement,
    catalog: ItemCatalog, getSpine: () => TrackSpine, gate: () => boolean,
  ) {
    this.scene = scene;
    this.camera = camera;
    this.canvas = canvas;
    this.catalog = catalog;
    this.getSpine = getSpine;
    this.gate = gate;
    this.root = new THREE.Group();
    this.root.name = 'edit-items';
    this.root.visible = false; // items ride the edit state only
    scene.add(this.root);
  }

  get selected(): string | null { return this.selectedId; }
  /** Operator 2026-12-17: the dressing pick (main clears the world selection
   *  when the click lands on scatter instead of a kit/road/terrain kind). */
  get dressingSelected(): string | null { return this.dressingSel; }
  get ghostState(): GhostState { return this.state; }
  get placing(): string | null { return this.placingCatalog; }
  /** Listener-attach observable (EditorCam pattern — S2 review finding 1). */
  get attached(): boolean { return this.attachedFlag; }
  /** S13 (D4): live item-body count (the editor's `colliderCount` hook). */
  get colliderCount(): number { return this.colliders?.count ?? 0; }

  /** S13 (D4): attach the physics sync. main.ts calls this once, right
   *  after the PhysicsWorld exists; the initial sync is a no-op on an
   *  empty ledger. */
  setPhysics(physics: PhysicsWorld): void {
    this.colliders = new ItemColliderSync(physics);
    this.syncColliders();
  }

  /** S13 test hook: downward ray at (x, z) against ITEM bodies only
   *  (terrain/road never answer — itemColliders.probeDown). */
  probeCollider(x: number, z: number): { hit: boolean; toi: number } {
    return this.colliders?.probeDown(x, z) ?? { hit: false, toi: -1 };
  }

  /** Mutation notify (S13): bodies match the records FIRST, then the panel
   *  hook. Ghost drags do NOT route here — the ghost owns no body (plan §2
   *  ghost exclusion); its commit does, through the same changed() as any
   *  other record mutation. */
  private changed(): void {
    this.syncColliders();
    this.onChange?.();
  }

  private syncColliders(): void {
    if (!this.colliders) return;
    const items: ColliderItemView[] = this.order.map((id) => {
      const e = this.entries.get(id)!;
      return { id, rec: e.rec, obj: e.obj }; // by reference — sync only reads
    });
    this.colliders.sync(items);
  }

  // ── lifecycle ──────────────────────────────────────────────────────────────
  enter(): void {
    if (this.attachedFlag) return;
    this.attachedFlag = true;
    this.root.visible = true;
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('contextmenu', this.onContextMenu);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false }); // S16 (D12)
  }

  exit(): void {
    if (!this.attachedFlag) return;
    this.attachedFlag = false;
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('contextmenu', this.onContextMenu);
    this.canvas.removeEventListener('wheel', this.onWheel); // S16 (D12)
    window.removeEventListener('pointerup', this.onWorldPickUp); // operator 2026-12-17
    this.worldPickAt = null;
    this.discardGhost();
    this.placingCatalog = null;
    this.dressingSel = null; // S16: dressing selection dies with the state
    this.onDressingChange?.(null); // the bar hides with it
    this.select(null);
    this.clearItems(); // session items die with the state (same rule as editDoc)
    this.root.visible = false;
  }

  // ── records ────────────────────────────────────────────────────────────────
  getItems(): ItemRecord[] {
    return this.order.map((id) => structuredClone(this.entries.get(id)!.rec));
  }

  getSelectedRecord(): ItemRecord | null {
    return this.selectedId ? structuredClone(this.entries.get(this.selectedId)!.rec) : null;
  }

  getRecord(id: string): ItemRecord | null {
    const e = this.entries.get(id);
    return e ? structuredClone(e.rec) : null;
  }

  private template(catalogId: string): CatalogTemplate | null {
    return this.catalog.entries().find((t) => t.id === catalogId) ?? null;
  }

  /** Seated y at (x, z): surfaceAt gives the sample frame; heightAt takes the
   *  SIGNED lateral in the vegetation.ts L774-782 convention (lat scales the
   *  side vector) — surfaceAt only returns |lat|, so recompute it here. */
  private seatY(x: number, z: number): number {
    const spine = this.getSpine();
    const hit = spine.surfaceAt(x, z, this.hint);
    this.hint = hit.index;
    const sm = spine.samples[hit.index];
    const lat = (x - sm.x) * sm.sx + (z - sm.z) * sm.sz;
    return r2(heightAt(x, z, spine.def, lat, sm.bank, sm.elev));
  }

  private makeRecord(
    catalogId: string, x: number, z: number,
    opts?: { normal?: ItemNormal; snapTerrain?: boolean },
  ): ItemRecord {
    const rec: ItemRecord = {
      id: `i${this.nextId++}`,
      catalog: catalogId,
      position: [r2(x), 0, r2(z)],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      normal: opts?.normal ?? 'up',
      snapTerrain: opts?.snapTerrain ?? true,
      settings: {},
    };
    if (rec.snapTerrain) rec.position[1] = this.seatY(x, z);
    return rec;
  }

  private spawn(rec: ItemRecord): void {
    const t = this.template(rec.catalog);
    // A missing bank keeps the record with obj = null — data survives a late
    // (or absent) pack; the object appears on the next setItems.
    const obj = t ? t.build() : null;
    if (obj) {
      obj.name = `item:${rec.id}`;
      this.applyTransform(obj, rec);
      this.root.add(obj);
    }
    this.entries.set(rec.id, { rec, obj });
    this.order.push(rec.id);
  }

  add(
    catalogId: string, pos: [number, number, number],
    opts?: { normal?: ItemNormal; snapTerrain?: boolean },
  ): ItemRecord {
    if (!this.template(catalogId)) throw new Error(`unknown catalog id: ${catalogId}`);
    const rec = this.makeRecord(catalogId, pos[0], pos[2], opts);
    if (!rec.snapTerrain) rec.position[1] = r2(pos[1]); // free placement: the caller's y
    this.spawn(rec);
    this.changed();
    return structuredClone(rec);
  }

  remove(id: string): void {
    const e = this.entries.get(id);
    if (!e) throw new Error(`unknown item: ${id}`);
    if (this.ghostId === id) this.discardGhost(); // no dangling ghost
    if (e.obj) this.root.remove(e.obj);
    this.entries.delete(id);
    this.order.splice(this.order.indexOf(id), 1);
    if (this.selectedId === id) this.select(null);
    this.changed();
  }

  private clearItems(): void {
    this.discardGhost();
    for (const id of this.order) {
      const e = this.entries.get(id);
      if (e?.obj) this.root.remove(e.obj); // shared geo/mat stay (house rule)
    }
    this.entries.clear();
    this.order.length = 0;
    this.nextId = 1;
    this.selectedId = null; // silent: exit/reset path, no callback storm
    this.colliders?.clear(); // S13 (D4): bodies die with the records
  }

  /** doc→layer (enterEdit resume / loadDoc live reload). Unresolvable catalog
   *  ids keep their record (obj = null) — a late bank repairs on next load. */
  setItems(records: ItemRecord[]): void {
    this.clearItems();
    for (const r of records) {
      const rec = structuredClone(r);
      this.spawn(rec);
      const m = /^i(\d+)$/.exec(rec.id);
      if (m) this.nextId = Math.max(this.nextId, parseInt(m[1], 10) + 1);
    }
    this.changed();
  }

  // ── transform (§3.6) ───────────────────────────────────────────────────────
  transform(id: string, patch: ItemPatch): void {
    const e = this.entries.get(id);
    if (!e) throw new Error(`unknown item: ${id}`);
    const rec = e.rec;
    if (patch.position !== undefined) {
      if (!isVec3(patch.position)) throw new Error('position must be [x, y, z]');
      rec.position = [r2(patch.position[0]), r2(patch.position[1]), r2(patch.position[2])];
      if (rec.snapTerrain) rec.position[1] = this.seatY(rec.position[0], rec.position[2]);
    }
    if (patch.rotation !== undefined) {
      if (!isVec3(patch.rotation)) throw new Error('rotation must be [x, y, z] degrees');
      rec.rotation = [r2(patch.rotation[0]), r2(patch.rotation[1]), r2(patch.rotation[2])];
    }
    if (patch.scale !== undefined) {
      if (!isVec3(patch.scale) || patch.scale.some((s) => s <= 0)) {
        throw new Error('scale must be 3 positive numbers');
      }
      rec.scale = [r2(patch.scale[0]), r2(patch.scale[1]), r2(patch.scale[2])];
    }
    if (patch.normal !== undefined) {
      const n = patch.normal;
      if (n !== 'up' && n !== 'terrain' && n !== 'default') {
        throw new Error(`unknown normal: ${String(n)}`);
      }
      rec.normal = n;
    }
    if (patch.snapTerrain !== undefined) {
      rec.snapTerrain = patch.snapTerrain;
      if (rec.snapTerrain) rec.position[1] = this.seatY(rec.position[0], rec.position[2]);
    }
    // S13 (D4): the physics-body override. Runtime-validated at the
    // boundary like every other patch field (§7 — automation sends anything).
    if (patch.collider !== undefined) {
      if (typeof patch.collider !== 'boolean') {
        throw new Error('collider must be a boolean');
      }
      rec.collider = patch.collider;
    }
    if (e.obj) this.applyTransform(e.obj, rec);
    this.changed();
  }

  private applyTransform(obj: THREE.Object3D, rec: ItemRecord): void {
    obj.position.set(rec.position[0], rec.position[1], rec.position[2]);
    this.eul.set(rec.rotation[0] * RAD, rec.rotation[1] * RAD, rec.rotation[2] * RAD, 'XYZ');
    this.qEuler.setFromEuler(this.eul);
    if (rec.normal === 'terrain') {
      this.slopeQuat(rec.position[0], rec.position[2], this.qTilt);
    } else {
      this.qTilt.identity(); // 'up' / 'default' — see the header (§3.6 frames)
    }
    // Tilt first, then the local-frame XYZ rotation (§3.6: with the tilt,
    // the Y slider spins around the item's local up = the terrain normal).
    obj.quaternion.copy(this.qTilt).multiply(this.qEuler);
    obj.scale.set(rec.scale[0], rec.scale[1], rec.scale[2]);
  }

  /** Rotation taking world up onto the terrain normal at (x, z) — central
   *  differences mirroring terrain.ts slopeAt (L232-239, e = 6). */
  private slopeQuat(x: number, z: number, out: THREE.Quaternion): void {
    const spine = this.getSpine();
    const hit = spine.surfaceAt(x, z, this.hint);
    this.hint = hit.index;
    const sm = spine.samples[hit.index];
    const lat = (x - sm.x) * sm.sx + (z - sm.z) * sm.sz;
    const h = (dx: number, dz: number): number =>
      heightAt(x + dx, z + dz, spine.def, lat, sm.bank, sm.elev);
    const dhx = (h(SLOPE_E, 0) - h(-SLOPE_E, 0)) / (2 * SLOPE_E);
    const dhz = (h(0, SLOPE_E) - h(0, -SLOPE_E)) / (2 * SLOPE_E);
    this.v3.set(-dhx, 1, -dhz).normalize(); // y = 1 always ⇒ never anti-parallel to UP
    out.setFromUnitVectors(this.UP, this.v3);
  }

  // ── selection / clone / ring place (§3.9, §3.10) ──────────────────────────
  select(id: string | null): void {
    if (id !== null && !this.entries.has(id)) throw new Error(`unknown item: ${id}`);
    if (this.selectedId === id) return;
    this.selectedId = id;
    // S16 (D5): item and dressing selection are mutually exclusive.
    if (id !== null && this.dressingSel !== null) {
      this.dressingSel = null;
      this.onDressingChange?.(null);
    }
    this.onSelectionChange?.(id);
  }

  /** S16 (D5): dressing selection (key from the scatter registry). Mutually
   *  exclusive with the item selection; null deselects. */
  selectDressing(key: string | null): void {
    if (this.dressingSel === key) return;
    this.dressingSel = key;
    if (key !== null && this.selectedId !== null) this.select(null);
    this.onDressingChange?.(key);
  }

  getSelectedDressing(): string | null { return this.dressingSel; }

  /** §3.9 rejection sampler: golden-angle candidate ring at
   *  footprintA + footprintB + 2 m, expanding spiral while every candidate
   *  is rejected on (a) the other items' footprint circles, (b) the road
   *  corridor (surfaceAt lateral < corridorHalf + footprint + 0.5), (c) steep
   *  slope (slopeAt > 0.35). First clean candidate wins; null = no space (the
   *  UI hints "No space found near the selection"). Clone + autoplace paths
   *  both route through here — S6's naive ring is replaced (build-plan S7). */
  autoPlaceNear(
    near: ItemRecord, catalogId: string,
    opts?: { normal?: ItemNormal; snapTerrain?: boolean; inheritHost?: boolean },
  ): ItemRecord | null {
    const nt = this.template(catalogId);
    const ht = this.template(near.catalog);
    if (!nt || !ht) return null;
    const base = ht.footprint + nt.footprint + RING_MARGIN;
    for (let ring = 0; ring < RING_RINGS; ring++) {
      const radius = base + ring * RING_STEP;
      for (let k = 0; k < RING_CANDIDATES; k++) {
        // Golden-angle spread (~137.5°) + a per-ring phase so no two rings
        // repeat an angle; deterministic by construction (no RNG in the loop).
        const a = k * 2.399963229728653 + ring * 0.6180339887498949;
        const x = near.position[0] + Math.cos(a) * radius;
        const z = near.position[2] + Math.sin(a) * radius;
        if (this.accepts(x, z, nt.footprint, near.id)) {
          const rec = this.makeRecord(catalogId, x, z, opts);
          if (!rec.snapTerrain) rec.position[1] = near.position[1];
          if (opts?.inheritHost) {
            rec.rotation = [near.rotation[0], near.rotation[1], near.rotation[2]];
            rec.scale = [near.scale[0], near.scale[1], near.scale[2]];
            rec.settings = structuredClone(near.settings);
          }
          this.spawn(rec);
          this.changed();
          // Boundary contract: callers get a clone (S6 review NIT 1).
          return structuredClone(rec);
        }
      }
    }
    return null;
  }

  /** One candidate's three rejections (§3.9 a/b/c). */
  private accepts(x: number, z: number, foot: number, exceptId: string): boolean {
    if (this.clashes(x, z, foot, exceptId)) return false; // (a) footprints
    const spine = this.getSpine();
    const hit = spine.surfaceAt(x, z, this.hint);
    this.hint = hit.index;
    const sm = spine.samples[hit.index];
    if (hit.lateral < spine.def.corridorHalf + foot + CORRIDOR_PAD) return false; // (b)
    const lat = (x - sm.x) * sm.sx + (z - sm.z) * sm.sz; // signed, seat convention
    return slopeAt(x, z, spine.def, lat, sm.bank, sm.elev) <= SLOPE_MAX; // (c)
  }

  /** Ledger probe (S7): seated height + slope magnitude at (x, z) — the
   *  headless handle for the sampler's assertions. */
  probe(x: number, z: number): { height: number; slope: number } {
    const spine = this.getSpine();
    const hit = spine.surfaceAt(x, z, this.hint);
    this.hint = hit.index;
    const sm = spine.samples[hit.index];
    const lat = (x - sm.x) * sm.sx + (z - sm.z) * sm.sz;
    return {
      height: heightAt(x, z, spine.def, lat, sm.bank, sm.elev),
      slope: slopeAt(x, z, spine.def, lat, sm.bank, sm.elev),
    };
  }

  private clashes(x: number, z: number, foot: number, exceptId: string): boolean {
    for (const id of this.order) {
      if (id === exceptId) continue;
      const e = this.entries.get(id)!;
      const other = this.template(e.rec.catalog);
      const minD = (other?.footprint ?? 1) + foot;
      const dx = e.rec.position[0] - x;
      const dz = e.rec.position[2] - z;
      if (dx * dx + dz * dz < minD * minD) return true;
    }
    return false;
  }

  /** §3.10: clone the selected item, auto-place it through the §3.9 sampler,
   *  and make the clone the selection. null = nothing selected OR no space
   *  (main distinguishes the two hints). */
  cloneSelected(): ItemRecord | null {
    if (!this.selectedId) return null;
    const host = this.entries.get(this.selectedId)!.rec;
    const rec = this.autoPlaceNear(host, host.catalog, {
      normal: host.normal, snapTerrain: host.snapTerrain, inheritHost: true,
    });
    if (rec) this.select(rec.id);
    return rec;
  }

  /** §3.9 autoplace: ring the new catalog item around the current selection
   *  through the same sampler. null = nothing selected OR no space. */
  addAroundSelection(catalogId: string, normal: ItemNormal): ItemRecord | null {
    if (!this.selectedId) return null;
    const host = this.entries.get(this.selectedId)!.rec;
    return this.autoPlaceNear(host, catalogId, { normal, snapTerrain: true });
  }

  // ── ghost-move (§3.11) ─────────────────────────────────────────────────────
  /** Start (or continue) the ghost move. With `pos`, the ghost jumps there
   *  immediately — the headless test seam (no mouse needed). false = nothing
   *  selected. */
  moveSelected(pos?: [number, number]): boolean {
    if (this.state === 'moving') {
      if (pos) this.ghostTo(pos[0], pos[1]);
      return true;
    }
    if (!this.selectedId) return false;
    const e = this.entries.get(this.selectedId)!;
    if (!e.obj) return false; // bank absent: nothing to ghost
    this.discardGhost();
    // Clone shares the geo (clone(true)); materials are cloned below — §3.11
    // "clone materials, never touch the shared ones".
    const g = e.obj.clone(true);
    g.name = 'ghost';
    g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const fix = (mat: THREE.Material): THREE.Material => {
        const gm = mat.clone();
        gm.transparent = true;
        gm.opacity = GHOST_OPACITY;
        return gm;
      };
      m.material = Array.isArray(m.material) ? m.material.map(fix) : fix(m.material);
    });
    this.ghostPos.set(e.rec.position[0], e.rec.position[1], e.rec.position[2]);
    g.position.copy(this.ghostPos);
    g.quaternion.copy(e.obj.quaternion);
    g.scale.copy(e.obj.scale);
    this.ghostObj = g;
    this.ghostId = e.rec.id;
    this.ghostKind = 'item';
    this.state = 'moving';
    this.scene.add(g); // NOT root: root.children stays the item set (leak probe)
    // The test seam: with `pos`, the ghost jumps there immediately — in BOTH
    // branches (spawn + continue), or a fresh move would commit the original.
    if (pos) this.ghostTo(pos[0], pos[1]);
    return true;
  }

  /** S16 (D5): drag the selected dressing instance with the ghost — a plain
   *  mesh clone of the instance geometry at the instance's world transform
   *  (chunk groups carry no transform, so instance matrices are world). The
   *  commit writes a moved delta through main's doc writer. */
  moveDressingSelected(): boolean {
    if (!this.dressingSel) return false;
    if (this.state === 'moving' && this.ghostKind === 'dressing') {
      this.ghostTo(this.ghostPos.x, this.ghostPos.z);
      return true;
    }
    const src = dressingGhostSource(this.dressingSel);
    if (!src) return false;
    this.discardGhost();
    const fix = (mat: THREE.Material): THREE.Material => {
      const gm = mat.clone();
      gm.transparent = true;
      gm.opacity = GHOST_OPACITY;
      return gm;
    };
    const g = new THREE.Mesh(
      src.geometry,
      Array.isArray(src.material) ? src.material.map(fix) : fix(src.material),
    );
    g.name = 'ghost';
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    src.matrix.decompose(pos, quat, scale);
    g.position.copy(pos);
    g.quaternion.copy(quat);
    g.scale.copy(scale);
    this.ghostObj = g;
    this.ghostId = this.dressingSel;
    this.ghostKind = 'dressing';
    this.ghostPos.copy(pos);
    this.state = 'moving';
    this.scene.add(g); // NOT root: root.children stays the item set (leak probe)
    return true;
  }

  private ghostTo(x: number, z: number): void {
    if (!this.ghostObj || !this.ghostId) return;
    if (this.ghostKind === 'dressing') {
      // horizontal drag at the instance's own seated height
      this.ghostPos.set(r2(x), this.ghostPos.y, r2(z));
      this.ghostObj.position.copy(this.ghostPos);
      return;
    }
    const e = this.entries.get(this.ghostId);
    if (!e) return;
    // Snap-terrain items ride the seated surface; free items keep their y
    // (horizontal move only).
    const y = e.rec.snapTerrain ? this.seatY(x, z) : this.ghostPos.y;
    this.ghostPos.set(r2(x), y, r2(z));
    this.ghostObj.position.copy(this.ghostPos);
  }

  /** Left-click commit (§3.11): the original moves to the ghost pos. */
  commitMove(): void {
    if (this.state !== 'moving' || !this.ghostId) return;
    if (this.ghostKind === 'dressing') {
      // S16 (D5): the ghost pos becomes a moved delta over the scatter.
      const key = this.ghostId;
      const pos: [number, number, number] = [this.ghostPos.x, this.ghostPos.y, this.ghostPos.z];
      this.discardGhost();
      this.onDressingMoveCommit?.(key, pos);
      return;
    }
    const e = this.entries.get(this.ghostId);
    if (e) {
      e.rec.position = [this.ghostPos.x, this.ghostPos.y, this.ghostPos.z];
      if (e.rec.snapTerrain) {
        e.rec.position[1] = this.seatY(e.rec.position[0], e.rec.position[2]);
      }
      if (e.obj) this.applyTransform(e.obj, e.rec);
    }
    this.discardGhost();
    this.changed(); // S13: the body rebuilds at the committed position
  }

  /** Right-click cancel (§3.11): ghost discarded, original untouched. */
  cancelMove(): void {
    if (this.state !== 'moving') return;
    this.discardGhost();
  }

  private discardGhost(): void {
    if (this.ghostObj) {
      this.scene.remove(this.ghostObj);
      // Ghost-local material clones are ours to dispose; the shared geo/mat
      // are NOT (userData.shared rule).
      this.ghostObj.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh || !m.material) return;
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of mats) mat.dispose();
      });
      this.ghostObj = null;
    }
    this.ghostId = null;
    this.state = 'idle';
  }

  // ── click-to-place (§3.9 manual path) ──────────────────────────────────────
  armPlace(catalogId: string, normal: ItemNormal): void {
    if (!this.template(catalogId)) throw new Error(`unknown catalog id: ${catalogId}`);
    this.discardGhost(); // placement and ghost-move are mutually exclusive
    this.placingCatalog = catalogId;
    this.placingNormal = normal;
  }

  disarmPlace(): void { this.placingCatalog = null; }

  // ── pointer plumbing (canvas-targeted; see the header for the gating) ─────
  private rayAt(e: { clientX: number; clientY: number }): boolean {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    this.ndc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.ray.setFromCamera(this.ndc, this.camera);
    return true;
  }

  /** Raycast the items only (root.children, recursive). The ghost lives on
   *  the scene, terrain can never occlude a pick. null = miss → deselect. */
  private pickItem(e: PointerEvent): string | null {
    if (!this.rayAt(e)) return null;
    const hits = this.ray.intersectObjects(this.root.children, true);
    for (const h of hits) {
      for (let o: THREE.Object3D | null = h.object; o; o = o.parent) {
        if (o.name.startsWith('item:')) return o.name.slice('item:'.length);
      }
    }
    return null;
  }

  /** World (x, z) under the cursor: raycast the scene with the item layer and
   *  the ghost excluded; on a miss, fall back to the §3.11 spine-surface
   *  projection (nearest sample frame + lateral, seated through heightAt by
   *  the caller). null = skyward ray with no ground crossing. */
  private surfacePoint(e: PointerEvent): [number, number] | null {
    if (!this.rayAt(e)) return null;
    const hits = this.ray.intersectObjects(this.scene.children, true);
    for (const h of hits) {
      if (!h.object.visible) continue;
      let skip = false;
      for (let o: THREE.Object3D | null = h.object; o; o = o.parent) {
        if (o === this.root || o === this.ghostObj) { skip = true; break; }
      }
      if (!skip) return [h.point.x, h.point.z];
    }
    const o = this.ray.ray.origin;
    const d = this.ray.ray.direction;
    if (d.y >= -0.02) return null; // no ground crossing: keep the last pos
    let t = (0 - o.y) / d.y; // first pass: the y = 0 plane
    let px = o.x + d.x * t;
    let pz = o.z + d.z * t;
    const spine = this.getSpine();
    // Two refinement passes against the terrain field, then the spine-frame
    // projection: keep the lateral, re-seat along the nearest sample.
    for (let k = 0; k < 2; k++) {
      const hit = spine.surfaceAt(px, pz, this.hint);
      this.hint = hit.index;
      const sm = spine.samples[hit.index];
      const lat = (px - sm.x) * sm.sx + (pz - sm.z) * sm.sz;
      const h = heightAt(px, pz, spine.def, lat, sm.bank, sm.elev);
      t = (h - o.y) / d.y;
      px = o.x + d.x * t;
      pz = o.z + d.z * t;
    }
    const hit = spine.surfaceAt(px, pz, this.hint);
    this.hint = hit.index;
    const sm = spine.samples[hit.index];
    const lat = (px - sm.x) * sm.sx + (pz - sm.z) * sm.sz;
    return [sm.x + sm.sx * lat, sm.z + sm.sz * lat];
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (!this.attachedFlag || !this.gate()) return;
    if (document.pointerLockElement) return; // mouse-look: X releases first (§3.2)
    if (e.button !== 0) return;
    if (this.placingCatalog) {
      const p = this.surfacePoint(e);
      if (p) {
        const cat = this.placingCatalog;
        const normal = this.placingNormal;
        this.disarmPlace();
        const rec = this.add(cat, [p[0], 0, p[1]], { normal });
        this.select(rec.id);
      }
      return;
    }
    if (this.state === 'moving') { this.commitMove(); return; } // left-click commits
    const hitItem = this.pickItem(e);
    if (hitItem !== null) { this.select(hitItem); return; } // select() clears dressing
    this.select(null); // miss → deselect both (§3.10)
    this.selectDressing(this.pickDressing(e)); // S16: second ray pass over scatter
    // Operator 2026-12-17: a press that misses items AND dressing may hand the
    // event to main's world-pick router (kit pieces / road / terrain) — but
    // DEFERRED to pointerup: a drag-look that STARTS on empty canvas must not
    // fire the router (it would open panels mid-drag and shift the columns
    // under the next click). The 4 px line is editorCam's click/drag split.
    if (!this.dressingSel) {
      this.worldPickAt = { x: e.clientX, y: e.clientY };
      window.removeEventListener('pointerup', this.onWorldPickUp);
      window.addEventListener('pointerup', this.onWorldPickUp);
    }
  };

  /** Operator 2026-12-17: the deferred world-pick fire — a stationary press
   *  only (≤ 4 px of travel); drag-look, state changes and detach silently
   *  drop the pending pick. */
  private readonly onWorldPickUp = (e: PointerEvent): void => {
    const at = this.worldPickAt;
    this.worldPickAt = null;
    if (!at) return;
    if (!this.attachedFlag || !this.gate()) return;
    if (this.state !== 'idle' || this.placingCatalog) return;
    if (Math.hypot(e.clientX - at.x, e.clientY - at.y) > 4) return;
    this.onEmptyPick?.(e);
  };

  /** S16 (D5): second ray pass — the scatter InstancedMeshes (children of the
   *  'vegetation' groups). Removed instances carry degenerate matrices, so
   *  the ray cannot hit them: deleted dressing stays deleted. */
  private pickDressing(e: PointerEvent): string | null {
    if (!this.rayAt(e)) return null;
    const meshes: THREE.InstancedMesh[] = [];
    this.scene.traverse((o) => {
      if (o.name !== 'vegetation') return;
      for (const c of o.children) if (c instanceof THREE.InstancedMesh) meshes.push(c);
    });
    if (meshes.length === 0) return null;
    const hits = this.ray.intersectObjects(meshes, false);
    for (const h of hits) {
      if (h.instanceId === undefined || h.instanceId === null) continue;
      const key = dressingKeyOf(h.object as THREE.InstancedMesh, h.instanceId);
      if (key) return key;
    }
    return null;
  }

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!this.attachedFlag || this.state !== 'moving') return;
    if (document.pointerLockElement) return; // locked: no cursor position to follow
    const p = this.surfacePoint(e);
    if (p) this.ghostTo(p[0], p[1]);
  };

  private readonly onContextMenu = (e: MouseEvent): void => {
    if (!this.attachedFlag) return;
    if (this.state === 'moving' || this.placingCatalog) {
      e.preventDefault(); // the browser menu loses to the interaction (§3.11)
      if (this.state === 'moving') this.cancelMove();
      this.disarmPlace();
    }
  };

  /** S16 (D12): wheel over the canvas with a selection rotates it around
   *  world Y — 5°/notch, Shift = 1° fine. Items rotate through transform()
   *  (degrees); dressing routes through main's delta writer (radians). */
  private readonly onWheel = (e: WheelEvent): void => {
    if (!this.attachedFlag || !this.gate()) return;
    if (this.state === 'moving') return; // ghost drag owns the pointer
    const deg = (e.deltaY < 0 ? WHEEL_STEP_DEG : -WHEEL_STEP_DEG) * (e.shiftKey ? WHEEL_FINE_DEG / WHEEL_STEP_DEG : 1);
    if (this.selectedId) {
      const rec = this.entries.get(this.selectedId)!.rec;
      this.transform(this.selectedId, {
        rotation: [rec.rotation[0], rec.rotation[1] + deg, rec.rotation[2]],
      });
    } else if (this.dressingSel) {
      this.onDressingRotate?.(this.dressingSel, deg * Math.PI / 180);
    } else {
      return; // nothing selected: the wheel keeps scrolling
    }
    e.preventDefault();
  };
}

// D12 wheel-rotate steps (degrees per notch).
const WHEEL_STEP_DEG = 5;
const WHEEL_FINE_DEG = 1;
