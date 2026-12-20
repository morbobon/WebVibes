// src/edit/nodeEditor.ts — S21 (D7): spline node handles + real-mouse drag.
//
// The doc's control points ARE the spine's nodes (D6: doc = source of
// world). This module draws a handle per node and turns a canvas drag on
// a handle into a node move: pointerdown grabs the nearest handle inside
// a screen-space radius, the drag rides a horizontal plane at the node's
// height, and the release commits through main's writer (doc write →
// re-spline → rebuild).
//
// Gating discipline (the sculptInput pattern): the canvas pointerdown
// listener attaches at CONSTRUCTION (module init in main, BEFORE
// editorCam.enter()/itemLayer.enter() attach on edit entry; at-target
// listeners run in registration order) and the handler gates on
// `enabled`, so an armed node grab fires FIRST. stopImmediatePropagation
// (plain stopPropagation cannot cut same-target siblings) keeps
// editorCam's drag-look and itemLayer's pick blind to the stroke;
// dragBtn never sets, so editorCam's window drag handlers no-op.
import * as THREE from 'three';

export interface NodeEditorHooks {
  /** Live point list (the doc's — mutated in place during a drag). */
  getPoints: () => [number, number][];
  /** Handle height for node i (the spine's elev at the nearest sample). */
  getNodeY: (i: number) => number;
  /** Goal batch 7 (operator 2026-12-20): the doc's per-control-point Y
   *  offset (0 when absent) + writer — the ctrl+left-click vertical drag
   *  mode reads/writes these (the spine rides them through TrackSpine's
   *  raw-t CR spline on commit). */
  getPointElev: (i: number) => number;
  setPointElev: (i: number, y: number) => void;
  /** Release commit: main writes the doc + re-splines + rebuilds. */
  onDragCommit: (i: number) => void;
}

const HANDLE_R = 3.0; // legible from the evidence vantages (still modest up close)

export class NodeEditor {
  readonly root = new THREE.Group();
  /** main flips this with edit entry/exit + kit placement mode. */
  enabled = false;
  private readonly handles: THREE.Mesh[] = [];
  private readonly geo = new THREE.SphereGeometry(HANDLE_R, 12, 10);
  private readonly mat = new THREE.MeshBasicMaterial({
    color: 0x35d0ff, depthTest: false, transparent: true, opacity: 0.9,
  });
  private dragIdx = -1;
  private readonly ray = new THREE.Raycaster();
  private readonly plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly v = new THREE.Vector3();

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly camera: THREE.Camera,
    private readonly hooks: NodeEditorHooks,
  ) {
    this.root.name = 'node-edit';
    this.root.renderOrder = 999;
    this.root.visible = false; // main flips it with edit entry/exit
    this.canvas.addEventListener('pointerdown', (e) => this.onDown(e));
  }

  /** Sync the handle meshes to the current point list. */
  refresh(): void {
    const pts = this.hooks.getPoints();
    while (this.handles.length < pts.length) {
      const m = new THREE.Mesh(this.geo, this.mat);
      m.renderOrder = 999;
      this.handles.push(m);
      this.root.add(m);
    }
    while (this.handles.length > pts.length) {
      const m = this.handles.pop()!;
      this.root.remove(m);
    }
    for (let i = 0; i < pts.length; i++) {
      this.handles[i].position.set(pts[i][0], this.hooks.getNodeY(i), pts[i][1]);
    }
  }

  /** Goal batch 12: the live handle positions — the diag readout that proves
   *  a track switch re-syncs them (rebuildWorld's refresh used to read the
   *  PREVIOUS doc's points, parking the handles at the old track's nodes). */
  positions(): [number, number, number][] {
    return this.handles.map((m) => [m.position.x, m.position.y, m.position.z]);
  }

  private onDown(e: PointerEvent): void {
    if (!this.enabled || e.button !== 0) return;
    // Grab ONLY when the pointer ray actually hits a handle mesh: a screen-
    // radius band would steal clicks that belong to the item layer (the S16
    // pick-a-placed-item regression). The sphere is the handle's true
    // footprint, so a click on a handle grabs and any other click passes
    // through to the layers below.
    const rect = this.canvas.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    ), this.camera);
    const hits = this.ray.intersectObjects(this.handles, false);
    if (hits.length === 0) return; // not on a handle: the click belongs below
    const best = this.handles.indexOf(hits[0].object as THREE.Mesh);
    if (best < 0) return;
    this.dragIdx = best;
    // Goal batch 7: ctrl+left-click drags the node VERTICALLY — the screen
    // dy scales to world metres at the node's camera distance (the same
    // perspective factor three's own sizeAttenuation uses), so the handle
    // tracks the cursor 1:1 at any zoom. The XZ plane drag stays the
    // plain-left mode; XZ never moves while vertical.
    const vertical = e.ctrlKey;
    let worldPerPx = 0, startClientY = 0, startOffset = 0, startFinalY = 0;
    if (vertical) {
      const fov = (this.camera as THREE.PerspectiveCamera).fov ?? 50;
      const dist = this.camera.position.distanceTo(this.handles[best].position);
      const rect0 = this.canvas.getBoundingClientRect();
      worldPerPx = (2 * dist * Math.tan((fov * Math.PI) / 360)) / Math.max(1, rect0.height);
      startClientY = e.clientY;
      startOffset = this.hooks.getPointElev(best);
      startFinalY = this.hooks.getNodeY(best);
    } else {
      this.plane.constant = -this.hooks.getNodeY(best);
    }
    e.stopImmediatePropagation();
    e.preventDefault();
    const move = (ev: PointerEvent): void => {
      if (this.dragIdx < 0) return;
      if (vertical) {
        const dy = (startClientY - ev.clientY) * worldPerPx; // screen-up = +Y
        this.hooks.setPointElev(this.dragIdx, startOffset + dy);
        this.handles[this.dragIdx].position.setY(startFinalY + dy);
        return;
      }
      const rect = this.canvas.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((ev.clientX - rect.left) / rect.width) * 2 - 1,
        -((ev.clientY - rect.top) / rect.height) * 2 + 1,
      );
      this.ray.setFromCamera(ndc, this.camera);
      const hit = this.ray.ray.intersectPlane(this.plane, this.v);
      if (!hit) return;
      const p = this.hooks.getPoints();
      if (this.dragIdx >= p.length) return;
      p[this.dragIdx] = [hit.x, hit.z];
      this.handles[this.dragIdx].position.set(hit.x, this.hooks.getNodeY(this.dragIdx), hit.z);
    };
    const up = (): void => {
      const i = this.dragIdx;
      this.dragIdx = -1;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (i >= 0) this.hooks.onDragCommit(i);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }
}