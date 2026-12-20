// src/cars/lampSpike.ts — GOAL BATCH 10 SPIKE: the lamp-mark census + the
// front-view contact sheet.
//
// Operator ask (batch 10, item 6): "add front/back lights to cars whose
// meshes don't mark lamps, render all from the front, identify positions,
// mark with a white sphere visible only in edit mode, and evaluate."
//
// This module is the EVALUATION half: it classifies every bank unit by
// whether its mesh MARKS the lamps the way the fleets' splitLightGeo()
// expects (a lens-tagged bucket OR a light-named material — traffic
// `*_Body_Optics_*`, rivals `headlight_*`/`taillight_*`), infers where the
// head/tail lamps WOULD sit on the units that mark nothing, and builds a
// detached inspection scene — every car in a row, front-on, white spheres
// on the inferred positions — that main.ts renders offscreen to a JPEG.
//
// The spheres are diagnostic overlays for the evaluation; they never ride
// the live game scene (the "edit-mode only" read is satisfied by the sheet
// being a throwaway render, not a world object). Nothing here mutates the
// bank or the fleet.
import * as THREE from 'three';
import { getCarBank, type CarUnit } from './glbCars';

// The fleets' light-name classification, mirrored so the census agrees with
// what splitLightGeo() actually picks up: traffic PACK_LIGHT_RE /optics/i,
// rivals /optics|headlight/i + /optics|taillight/i, plus the lens-NODE tag
// (e.lens, set at load by isLightLensNode). The additive glow cards
// (alphaadd) are housing volumes, never lens glass — excluded, exactly as
// isLightMesh() does.
const LIGHT_NAME_RE = /optics|headlight|taillight/i;
const ALPHAADD_RE = /alphaadd/i;
// splitLightGeo's head/tail split plane (template space, nose −Z).
const SPLIT_Z = 0.8;

export interface LampPos { x: number; y: number; z: number; }

export interface LampCensusRow {
  name: string;
  kind: 'traffic' | 'rival' | 'police';
  /** Any light-marked geometry at all (lens tag or light-named material). */
  marked: boolean;
  /** Marked triangles forward of the split (the headlight half). */
  hasHead: boolean;
  /** Marked triangles behind the split (the taillight half). */
  hasTail: boolean;
  /** Inferred headlight positions — populated when the head is unmarked. */
  inferHead: LampPos[];
  /** Inferred taillight positions — populated when the tail is unmarked. */
  inferTail: LampPos[];
}

/** Full template-space bbox (ground y=0 frame) across body + wheel buckets —
 *  unitExtents() only returns half-extents; the inference needs the faces. */
function unitBox(u: CarUnit): THREE.Box3 {
  const box = new THREE.Box3();
  const scratch = new THREE.Box3();
  const off = new THREE.Vector3();
  for (const m of u.meshes) {
    if (!m.geo.boundingBox) m.geo.computeBoundingBox();
    if (m.geo.boundingBox) box.union(m.geo.boundingBox);
  }
  for (const w of u.wheels) {
    if (!w.geo.boundingBox) w.geo.computeBoundingBox();
    if (!w.geo.boundingBox) continue;
    scratch.copy(w.geo.boundingBox).translate(off.set(w.center.x, w.center.y, w.center.z));
    box.union(scratch);
  }
  return box;
}

/** Does this bucket carry the car's own lens glass? (isLightMesh mirror.) */
function isLightBucket(e: CarUnit['meshes'][number]): boolean {
  if (e.lens) return true;
  const n = e.mat.name || '';
  return LIGHT_NAME_RE.test(n) && !ALPHAADD_RE.test(n);
}

/** Split the marked triangles head/tail at the split plane, mirroring
 *  splitLightGeo(): head keeps zc < −SPLIT_Z, tail keeps zc > +SPLIT_Z. */
function markedHalves(u: CarUnit): { head: boolean; tail: boolean } {
  let head = false, tail = false;
  for (const e of u.meshes) {
    if (!isLightBucket(e)) continue;
    const p = e.geo.attributes.position;
    if (!p) continue;
    const idx = e.geo.getIndex();
    const count = idx ? idx.count : p.count;
    for (let t = 0; t + 2 < count; t += 3) {
      const a = idx ? idx.getX(t) : t;
      const b = idx ? idx.getX(t + 1) : t + 1;
      const c = idx ? idx.getX(t + 2) : t + 2;
      const zc = (p.getZ(a) + p.getZ(b) + p.getZ(c)) / 3;
      if (zc < -SPLIT_Z) head = true;
      else if (zc > SPLIT_Z) tail = true;
    }
  }
  return { head, tail };
}

/** Infer a head/tail lamp pair on a unit that marks none. Heuristic (this is
 *  the SPIKE's "identify positions" — candidate spots for the operator to
 *  judge, not art-accurate): the lamps sit just inside the nose/tail face at
 *  ~beltline height, split to either side of the centreline. Heights scale
 *  with the body so a bus's lamps ride higher than a coupe's. */
function inferLamps(u: CarUnit, tail: boolean): LampPos[] {
  const box = unitBox(u);
  if (!Number.isFinite(box.min.x)) return [];
  const halfX = (box.max.x - box.min.x) / 2;
  const bodyH = Math.max(box.max.y, 0.5);
  // Beltline: ~45% of body height, clamped to a plausible lamp band.
  const y = THREE.MathUtils.clamp(bodyH * 0.45, 0.45, 0.85);
  const xOut = halfX * 0.62;
  // Just inside the face so the sphere reads as seated in the bumper, not
  // floating off the tip.
  const z = tail ? box.max.z - 0.18 : box.min.z + 0.18;
  return [{ x: -xOut, y, z }, { x: xOut, y, z }];
}

/** The census over the whole bank — the evaluation's data table. */
interface UnitRef { u: CarUnit; kind: LampCensusRow['kind']; name: string; }

/** The bank's units in census order (traffic → rivals → police), shared by
 *  lampCensus() and buildLampSheet() so row i ↔ unit i. */
function collectUnits(): UnitRef[] {
  const bank = getCarBank();
  const out: UnitRef[] = [];
  if (!bank) return out;
  bank.traffic.forEach((u, i) => out.push({ u, kind: 'traffic', name: u.name ?? `traffic[${i}]` }));
  bank.rivals.forEach((u, i) => out.push({ u, kind: 'rival', name: u.name ?? `rival[${i}]` }));
  if (bank.police) out.push({ u: bank.police, kind: 'police', name: 'police' });
  return out;
}

export function lampCensus(): LampCensusRow[] {
  return collectUnits().map(({ u, kind, name }) => {
    const { head, tail } = markedHalves(u);
    const marked = head || tail;
    return {
      name, kind, marked, hasHead: head, hasTail: tail,
      inferHead: head ? [] : inferLamps(u, false),
      inferTail: tail ? [] : inferLamps(u, true),
    };
  });
}

export interface LampSheet {
  scene: THREE.Scene;
  /** One group per bank unit, in census order (the tile order). */
  groups: THREE.Group[];
  /** Per-unit body height (m) — the tile camera's framing input. */
  heights: number[];
  /** Per-unit centre-to-nose distance (m, |bbox min.z|) — a bus's front face
   *  sits metres ahead of its centre, so the tile camera must stand off by
   *  that much or the nose overflows the frame. */
  frontZs: number[];
  census: LampCensusRow[];
}

const TILE_W = 480, TILE_H = 360, TILE_COLS = 5;

/** Build the detached front-view inspection scene: one group per bank car
 *  (nose −Z, toward the tile camera), white spheres on the inferred lamp spots
 *  of the units that mark none. Caller owns the scene (it is NEVER added to
 *  the live world) and renders it offscreen — one framed tile per car. */
export function buildLampSheet(): LampSheet {
  const census = lampCensus();
  const refs = collectUnits();
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x101318);

  // Flat key + fill so the Standard-material bodywork reads against the dark
  // backdrop (the sheet is a diagnostic, not a mood shot).
  scene.add(new THREE.AmbientLight(0x8090a8, 1.1));
  const key = new THREE.DirectionalLight(0xffffff, 1.6);
  key.position.set(-6, 10, -8);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xaab4c8, 0.7);
  fill.position.set(8, 6, -6);
  scene.add(fill);

  // Ground slab — a neutral plane so the spheres' height reads against it.
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(400, 60),
    new THREE.MeshStandardMaterial({ color: 0x2a2e36, roughness: 0.95 }),
  );
  ground.rotation.x = -Math.PI / 2;
  scene.add(ground);

  // One group per unit, spaced along X, centred on 0. Geo/mat are bank-
  // shared — the sheet renders them and disposes nothing. census[i] ↔
  // refs[i] (collectUnits() orders both), so the marker lookup is by index.
  const SPACING = 4.6;
  const n = refs.length;
  const sphereGeo = new THREE.SphereGeometry(0.17, 14, 11);
  const sphereMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const groups: THREE.Group[] = [];
  const heights: number[] = [];
  const frontZs: number[] = [];
  for (let i = 0; i < n; i++) {
    const u = refs[i].u;
    const row = census[i];
    const g = new THREE.Group();
    g.position.x = (i - (n - 1) / 2) * SPACING;
    for (const e of u.meshes) g.add(new THREE.Mesh(e.geo, e.mat));
    for (const w of u.wheels) {
      const wm = new THREE.Mesh(w.geo, w.mat);
      wm.position.copy(w.center);
      g.add(wm);
    }
    // White spheres on the inferred spots — the units that mark none (both
    // halves), OR mark only one half (sphere on the missing side).
    if (row && (!row.marked || !row.hasHead || !row.hasTail)) {
      for (const p of row.inferHead) g.add(meshSphere(sphereGeo, sphereMat, p));
      for (const p of row.inferTail) g.add(meshSphere(sphereGeo, sphereMat, p));
    }
    scene.add(g);
    groups.push(g);
    const box = unitBox(u);
    heights.push(Number.isFinite(box.max.y) ? box.max.y : 1.5);
    frontZs.push(Number.isFinite(box.min.z) ? Math.abs(box.min.z) : 2.2);
  }
  return { scene, groups, heights, frontZs, census };
}

function meshSphere(geo: THREE.SphereGeometry, mat: THREE.Material, p: LampPos): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(p.x, p.y, p.z);
  return m;
}

/** Render the sheet offscreen to a JPEG data URL: one framed front-on tile
 *  per car (5 across), composited on a 2D canvas with a label band per tile
 *  (name, kind, marked/unmarked, inferred coordinates). Uses the LIVE
 *  renderer's context (no second WebGL context): render each tile to a target,
 *  read the pixels back, flip (WebGL rows are bottom-up) into the composite.
 *  The caller must not be mid-frame — main.ts invokes this from a __outrun
 *  hook. */
export function renderSheetToDataURL(
  renderer: THREE.WebGLRenderer, sheet: LampSheet,
): string {
  const { scene, groups, heights, frontZs, census } = sheet;
  const n = groups.length;
  const rows = Math.max(1, Math.ceil(n / TILE_COLS));
  const cv = document.createElement('canvas');
  cv.width = TILE_COLS * TILE_W; cv.height = rows * TILE_H;
  const ctx = cv.getContext('2d')!;
  ctx.fillStyle = '#0b0d10';
  ctx.fillRect(0, 0, cv.width, cv.height);

  const rt = new THREE.WebGLRenderTarget(TILE_W, TILE_H);
  // sRGB-encoded readback so the JPEG isn't a dark linear-space dump.
  rt.texture.colorSpace = THREE.SRGBColorSpace;
  const camera = new THREE.PerspectiveCamera(30, TILE_W / TILE_H, 0.5, 200);
  const prevTarget = renderer.getRenderTarget();
  const buf = new Uint8Array(TILE_W * TILE_H * 4);
  const img = ctx.createImageData(TILE_W, TILE_H);
  const rowBytes = TILE_W * 4;
  for (let i = 0; i < n; i++) {
    // One car on stage at a time — neighbours would clip the tile frame.
    for (let gi = 0; gi < n; gi++) groups[gi].visible = gi === i;
    const g = groups[i];
    // Frame from the front (−Z side — the nose faces the camera). The
    // standoff is nose-aware: the framing constraint lands on the FRONT
    // PLANE (visible height = 2·d·tan(15°) ≥ bodyH × 1.3, floor 2.2 m), so
    // the camera stands frontZs off the centre first — otherwise a bus's
    // nose overflows the tile.
    const bodyH = Math.max(heights[i], 1);
    const visF = Math.max(bodyH * 1.3, 2.2);
    const dist = frontZs[i] + visF / (2 * Math.tan(THREE.MathUtils.degToRad(15)));
    camera.position.set(g.position.x, bodyH * 0.55, -dist);
    camera.lookAt(g.position.x, bodyH * 0.5, 0);
    renderer.setRenderTarget(rt);
    renderer.render(scene, camera);
    renderer.setRenderTarget(prevTarget);
    renderer.readRenderTargetPixels(rt, 0, 0, TILE_W, TILE_H, buf);
    // Flip bottom-up → top-down into the tile's ImageData.
    for (let y = 0; y < TILE_H; y++) {
      const src = (TILE_H - 1 - y) * rowBytes;
      img.data.set(buf.subarray(src, src + rowBytes), y * rowBytes);
    }
    const col = i % TILE_COLS, row = Math.floor(i / TILE_COLS);
    const ox = col * TILE_W, oy = row * TILE_H;
    ctx.putImageData(img, ox, oy);
    // Label band: name + marked state + inferred coordinates.
    const r = census[i];
    ctx.fillStyle = 'rgba(6, 8, 10, 0.72)';
    ctx.fillRect(ox, oy + TILE_H - 52, TILE_W, 52);
    ctx.fillStyle = r.marked ? '#9fd8a8' : '#ffb46a';
    ctx.font = 'bold 15px monospace';
    ctx.fillText(`${r.name}  [${r.kind}]`, ox + 8, oy + TILE_H - 36);
    ctx.fillStyle = '#c8cdd6';
    ctx.font = '12px monospace';
    const head = r.inferHead[0], tail = r.inferTail[0];
    const f = (p?: LampPos) => (p ? `(±${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)})` : '—');
    ctx.fillText(
      r.marked
        ? `lamps marked: head ${r.hasHead ? 'Y' : 'N'} · tail ${r.hasTail ? 'Y' : 'N'}`
        : `UNMARKED — head ${f(head)} · tail ${f(tail)}`,
      ox + 8, oy + TILE_H - 18,
    );
  }
  rt.dispose();
  for (const g of groups) g.visible = true;
  return cv.toDataURL('image/jpeg', 0.92);
}
