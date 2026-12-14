import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { RibbonFrame, TrackSpine } from '../world/track';
import type { RapierVehicle } from '../physics/vehicle';

// TDD §5.2 / Week 6 — civilian traffic + light phases; the ROAD & CIRCUIT
// batch extends the fleet to OPPOSING FLOW on all six stage circuits. Civvies
// are kinematic visual cars riding half the lanes each way, RIGHT-HAND
// TRAFFIC (phase 21 operator fix: "traffic is on the wrong side"): the spine
// side vector (tz, −tx) is the LEFT normal of travel (track.ts), so the
// player-side flow (dir +1) rides NEGATIVE laterals and the opposing flow
// (dir −1) positive ones — oncoming cars pass on the player's left, keeping
// to their own right (±W/8, ±3W/8 on a 4-lane street, derived from
// roadWidth/lanes, nothing width-specific stays hardcoded). Phase 21 also
// ends the drive-through era: still no rigid bodies (sim stability stays),
// but a world-space contact pass gives the player a cooldown-gated bump
// impulse while the civvy startle-brakes and gets nudged out of the lane,
// and a stopped player reads as an obstacle in car-follow. A soft car-follow
// gap stops pile-ups.
//
// Deviation (2026-12-12): the original design had opposing traffic ignore the
// light phases; the direction-aware mirrored scan below supersedes that —
// opposing civvies brake for the same synchronized grid read from the other
// side. The light GRID itself (pole/housing/lamp meshes) stays City Lights-
// only; rural stages get flow without intersections.
//
// Week 10 (TDD §3.9 instancing audit): the fleet used to be ~6 meshes per
// civvy + 5 per intersection (~130 draw calls on City Lights). Everything now
// draws as eight InstancedMeshes — civvy body/cabin/wheels plus pole/housing
// and one per lamp colour — with per-instance colours on the bodies and light
// phase driven by swapping which lamp instanced-mesh is visible… actually the
// phase rides emissiveIntensity on three shared materials, so the lamp
// instances stay put and only material intensity changes. Matrix math runs
// through module-level scratch objects: zero per-frame allocations.
//
// Realism pass (CARS batch): the civvy boxes became a parametric side-profile
// silhouette — extruded + bevelled hood slope / raked windshield / deck,
// merged fender flares + side skirts — in THREE body variants (sedan / wagon /
// pickup) assigned per fleet slot so the flow never reads as clones. Same
// material language as the rivals at instanced cost: clearcoat metallic
// paint (per-instance tint, capped near-white), dark tinted glass canopy,
// chrome bumpers, rubber tyres + metallic rims, emissive head/tail lamps
// (bloom house rule: white ≤0.85, coloured ≤1.1). Draws stay flat in car
// count: 3 body + 3 glass (per variant) + wheels + rims + trim + head + tail
// = 11 instanced draws (was 3), never per-civvy.

const CIV_COLORS = [0x8395a7, 0x576574, 0xc8d6e5, 0x62748a, 0xa4b0be, 0x4a6572];
// Cruise bands: downtown keeps the old 11–16 m/s (~40–58 km/h); rural stages
// run 9–13 m/s — slower readers on open road, same atmosphere budget.
const CRUISE_CITY: readonly [number, number] = [11, 16];
const CRUISE_RURAL: readonly [number, number] = [9, 13];
const LIGHT_SPACING = 360;                // m between intersections (city only)
const STOP_DIST = 55;                     // m at which a civvy starts braking for a red
const GREEN_T = 5.0, YELLOW_T = 1.2, RED_T = 4.0;
const CYCLE = GREEN_T + YELLOW_T + RED_T;
const COUNT_PER_M = 110;                  // ~1 civvy per 110 m of spine
const COUNT_MIN = 12, COUNT_MAX = 24;
// Phase 21 — player contact (world-space, cooldown-gated, no rigid bodies):
// centre distance that reads as a bump, per-civvy cooldown, lateral impulse
// scale (m/s × mass — gentler than the police PIT's 1.8), startle-brake
// duration. CAR_MASS matches the police PIT constant (same chassis).
// MOTION batch (operator: "all traffic and opponents are moving in a very
// unnatural fashion, and drive through everything including the players
// car"): the old 3.0 m gate sat INSIDE the 4.4 m car length — the shells
// interpenetrated before the bump ever fired, which read as ghosting. 4.0 m
// fires at first shell contact; the kick rises 0.5 → 0.9 m/s-equivalent so
// the response is visible, the yield scrub 0.45 → 0.35 and the startle
// window 0.9 → 1.2 s so the brake reads. Impulse stays y: 0 — never
// vertical (the operator's "car jump" complaint is about pops, not bumps).
const BUMP_DIST = 4.0;                    // m between car centres
const BUMP_CD = 0.9;                      // s between bumps per civvy
const BUMP_LAT = 0.9;                     // lateral kick, m/s-equivalent
const STUN_T = 1.2;                       // s the bumped civvy brakes for
const CAR_MASS = 1400;                    // kg — the dynamic chassis mass

/** Lane centre for direction `dir` (+1 = player side, −1 = opposing), lane k.
 *  Derived from roadWidth/lanes: a 4-lane 18 m street → ±2.25 / ±6.75
 *  (±W/8, ±3W/8); the 2-lane drag strip would get ±W/4.
 *  Phase 21 SIGN FLIP (right-hand traffic): the spine side vector is the LEFT
 *  normal of travel, so the player-side flow (dir +1) must sit at NEGATIVE
 *  laterals (the driver's right) and the opposing flow at positive ones.
 *  Before the flip, same-way civvies drove on the player's left while the
 *  opposing stream ran up the player's own side (operator photo evidence). */
function laneOffset(def: { roadWidth: number; lanes: number }, dir: 1 | -1, k: number): number {
  return -dir * (def.roadWidth / def.lanes) * (k + 0.5);
}

type LightState = 'green' | 'yellow' | 'red';

interface Civilian {
  s: number;
  lateral: number;
  dir: 1 | -1;         // +1 rides with the player's flow, −1 opposes
  speed: number;
  cruise: number;
  wheelSpin: number; // rad, baked into wheel instance matrices
  stun: number;      // s of startle-brake left after a player bump (phase 21)
}

/** Per-frame player snapshot for the contact/obstacle logic. main.ts owns the
 *  preallocated instance and mutates it in place — zero per-frame allocation
 *  on this side (house rule). */
export interface TrafficPlayer {
  pos: THREE.Vector3;   // chassis world position
  arc: number;          // spine arc length (m)
  lateral: number;      // signed lateral offset (m, + = left of travel)
  speed: number;        // m/s, signed forward
}

// Shared assets — one set, module-level, flagged so chunk/scene teardown never
// disposes them (house rule from props.ts / terrain.ts).
const lampGeo = new THREE.SphereGeometry(0.22, 10, 8);
const poleGeo = new THREE.CylinderGeometry(0.12, 0.14, 6.4, 8);
const housingGeo = new THREE.BoxGeometry(0.5, 1.5, 0.4);
for (const g of [lampGeo, poleGeo, housingGeo]) {
  g.userData.shared = true;
}
const poleMat = new THREE.MeshStandardMaterial({ color: 0x2b3038, metalness: 0.5, roughness: 0.6 });
const housingMat = new THREE.MeshStandardMaterial({ color: 0x14181e, roughness: 0.9 });
poleMat.userData.shared = true;
housingMat.userData.shared = true;

// ── parametric car silhouette (realism pass, CARS batch) ────────────────────
// Side profile in (length, height): front at −x, ground at y=0 — the instance
// origin rides the ribbon, so the sill sits at clearance height in geo space.
// THREE body variants assigned per fleet slot (i % VARIANTS.length) so the
// flow never reads as clones; every variant spans the same overall length so
// the shared trim/lamp geometries fit all of them.
const BEVEL = 0.03;

interface CarVariant {
  width: number;
  pts: readonly (readonly [number, number])[];
  ws: readonly [number, number, number, number];   // windshield band segment
  rg: readonly [number, number, number, number];   // backlight band segment
  sideZ: readonly [number, number];                // side-window z span
  beltY: number;
  roofY: number;
}

const VARIANTS: readonly CarVariant[] = [
  // sedan — upright greenhouse, trunk deck.
  {
    width: 1.76, beltY: 0.78, roofY: 1.26,
    pts: [[-2.20, 0.30], [-2.14, 0.58], [-1.90, 0.66], [-1.00, 0.78], [-0.32, 1.26],
          [0.62, 1.26], [1.45, 0.96], [2.20, 0.90], [2.20, 0.30]],
    ws: [-1.00, 0.78, -0.32, 1.26], rg: [0.62, 1.26, 1.40, 0.98], sideZ: [-0.88, 0.60],
  },
  // wagon — long roof, vertical tailgate.
  {
    width: 1.78, beltY: 0.78, roofY: 1.24,
    pts: [[-2.20, 0.30], [-2.14, 0.56], [-1.90, 0.66], [-1.00, 0.78], [-0.32, 1.24],
          [1.60, 1.24], [2.20, 1.18], [2.20, 0.30]],
    ws: [-1.00, 0.78, -0.32, 1.24], rg: [1.60, 1.24, 2.18, 1.00], sideZ: [-0.88, 1.58],
  },
  // pickup — cab-forward, open bed rail to the tailgate.
  {
    width: 1.86, beltY: 0.82, roofY: 1.30,
    pts: [[-2.20, 0.32], [-2.14, 0.60], [-1.80, 0.70], [-0.90, 0.82], [-0.32, 1.30],
          [0.40, 1.28], [0.62, 0.95], [2.20, 0.95], [2.20, 0.32]],
    ws: [-0.90, 0.82, -0.32, 1.30], rg: [0.40, 1.28, 0.60, 0.98], sideZ: [-0.78, 0.38],
  },
];

/** Extruded + bevelled side profile: shape-x → car Z (front −Z), extrude
 *  depth → car X; the bevel rounds the side-panel edges. */
function silhouette(pts: readonly (readonly [number, number])[], width: number): THREE.BufferGeometry {
  const shape = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
  const depth = width - 2 * BEVEL;
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: true, bevelThickness: BEVEL, bevelSize: BEVEL, bevelSegments: 2, steps: 1,
  });
  geo.rotateY(-Math.PI / 2);
  geo.translate(width / 2 - BEVEL, 0, 0);
  return geo;
}

/** Thin slab laid along a profile segment, pushed `off` along its outward
 *  normal (rotateX tilts the slab's Z onto the segment slope). The segment is
 *  inset at both ends so the slab stops short of the profile corners — no
 *  fin over the roof / cowl edges, and the painted corner band reads as a
 *  pillar. */
function slab(w: number, t: number, seg: readonly [number, number, number, number], off: number): THREE.BufferGeometry {
  const [x0, y0, x1, y1] = seg;
  const dz = x1 - x0, dy = y1 - y0;
  const L = Math.hypot(dy, dz);
  const INSET = 0.06;
  const th = Math.atan2(-dy, dz);
  const g = new THREE.BoxGeometry(w, t, L - 2 * INSET).toNonIndexed();
  g.rotateX(th);
  g.translate(0, (y0 + y1) / 2 + Math.cos(th) * off, (x0 + x1) / 2 + Math.sin(th) * off);
  return g;
}

/** Body paint geo per variant: silhouette + flared arches + side skirts. */
function bodyGeoFor(v: CarVariant): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [silhouette(v.pts, v.width)];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      parts.push(new THREE.BoxGeometry(0.16, 0.46, 1.02).toNonIndexed()
        .translate(sx * (v.width / 2 - 0.02), 0.49, sz * 1.3));
    }
    parts.push(new THREE.BoxGeometry(0.10, 0.16, 1.5).toNonIndexed()
      .translate(sx * (v.width / 2 - 0.03), 0.22, 0));
  }
  return mergeGeometries(parts, false)!;
}

/** Dark tinted canopy per variant: windshield + backlight + side quads. */
function glassGeoFor(v: CarVariant): THREE.BufferGeometry {
  const sideLen = v.sideZ[1] - v.sideZ[0];
  const sideH = v.roofY - v.beltY - 0.12;
  return mergeGeometries([
    slab(v.width - 0.26, 0.05, v.ws, 0.02),
    slab(v.width - 0.26, 0.05, v.rg, 0.02),
    new THREE.BoxGeometry(0.06, sideH, sideLen).toNonIndexed()
      .translate(-(v.width / 2 - 0.02), (v.beltY + v.roofY) / 2 - 0.02, (v.sideZ[0] + v.sideZ[1]) / 2),
    new THREE.BoxGeometry(0.06, sideH, sideLen).toNonIndexed()
      .translate(v.width / 2 - 0.02, (v.beltY + v.roofY) / 2 - 0.02, (v.sideZ[0] + v.sideZ[1]) / 2),
  ], false)!;
}

// Variant body/glass geos built once per module (shared, teardown-safe).
const variantGeos = VARIANTS.map((v) => ({ body: bodyGeoFor(v), glass: glassGeoFor(v) }));
for (const g of variantGeos) { g.body.userData.shared = true; g.glass.userData.shared = true; }

// Shared wheels / trim / lamps: one geometry set for every variant (all
// variants span the same length), so these stay single InstancedMeshes.
const civWheelGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.26, 10).rotateZ(Math.PI / 2);
const civRimGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.30, 10).rotateZ(Math.PI / 2);
const civTrimGeo = (() => {
  const bar = (w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry =>
    new THREE.BoxGeometry(w, h, d).toNonIndexed().translate(x, y, z);
  return mergeGeometries([
    bar(1.70, 0.22, 0.12, 0, 0.40, -2.24), bar(1.70, 0.22, 0.12, 0, 0.40, 2.24),
    bar(1.30, 0.14, 0.10, 0, 0.46, -2.18),
  ], false)!;
})();
const civHeadGeo = (() => {
  const lamp = (sx: number): THREE.BufferGeometry =>
    new THREE.BoxGeometry(0.40, 0.10, 0.10).toNonIndexed().translate(sx * 0.60, 0.48, -2.16);
  return mergeGeometries([lamp(-1), lamp(1)], false)!;
})();
const civTailGeo = (() => {
  const lamp = (sx: number): THREE.BufferGeometry =>
    new THREE.BoxGeometry(0.40, 0.10, 0.10).toNonIndexed().translate(sx * 0.60, 0.62, 2.20);
  return mergeGeometries([lamp(-1), lamp(1)], false)!;
})();
const civRubberMat = new THREE.MeshStandardMaterial({ color: 0x0e0f12, metalness: 0, roughness: 0.95 });
const civRimMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a8, metalness: 0.95, roughness: 0.22, envMapIntensity: 1.1 });
const civChromeMat = new THREE.MeshStandardMaterial({ color: 0x84898f, metalness: 1.0, roughness: 0.16, envMapIntensity: 1.2 });
const civGlassMat = new THREE.MeshPhysicalMaterial({
  color: 0x0c1220, metalness: 0, roughness: 0.1,
  transparent: true, opacity: 0.72, envMapIntensity: 1.1,
});
// Bloom house rule (threshold pinned 1.0): white lamps ≤0.85 (bright surface,
// no halo), coloured ≤1.1 (faint excess — the night taillight glow).
const civHeadMat = new THREE.MeshStandardMaterial({ color: 0x1a2028, metalness: 0.2, roughness: 0.12, emissive: 0xcfe6ff, emissiveIntensity: 0.85 });
const civTailMat = new THREE.MeshStandardMaterial({ color: 0x33060a, metalness: 0.2, roughness: 0.3, emissive: 0xff2233, emissiveIntensity: 1.05 });
for (const g of [civWheelGeo, civRimGeo, civTrimGeo, civHeadGeo, civTailGeo]) g.userData.shared = true;
for (const m of [civRubberMat, civRimMat, civChromeMat, civGlassMat, civHeadMat, civTailMat]) m.userData.shared = true;
// One synchronized phase per material so every intersection reads the same
// colour at the same instant (a city grid). Off-state intensity stays ≤ 1 so
// unlit lamps never catch bloom; lit lamps jump past the 1.0 threshold.
const redMat = new THREE.MeshStandardMaterial({ color: 0x33060a, emissive: 0xff2233, emissiveIntensity: 0.12 });
const yellowMat = new THREE.MeshStandardMaterial({ color: 0x332a06, emissive: 0xffcc00, emissiveIntensity: 0.12 });
const greenMat = new THREE.MeshStandardMaterial({ color: 0x06331a, emissive: 0x33ff66, emissiveIntensity: 0.12 });
for (const m of [redMat, yellowMat, greenMat]) m.userData.shared = true;

// Per-frame scratch (house rule: no allocation in the render path).
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _qSpin = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _off = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);
const _xAxis = new THREE.Vector3(1, 0, 0);
const _col = new THREE.Color();
// MOTION batch: continuous ribbon frame scratch — spine.sampleAt() writes
// into it (zero-alloc contract: no per-frame RibbonFrame allocation).
const _frame: RibbonFrame = { x: 0, z: 0, tx: 0, tz: 0, sx: 0, sz: 0, bank: 0 };
const WHEEL_OFFSETS: readonly (readonly [number, number])[] =
  [[-0.82, -1.3], [0.82, -1.3], [-0.82, 1.3], [0.82, 1.3]];
const IDENTITY_Q = new THREE.Quaternion();

export interface TrafficOpts {
  /** Override the derived fleet size (~1 civvy per 110 m, clamped 12–24). */
  civvyCount?: number;
  /** Live player vehicle — enables the phase-21 bump contacts. Optional:
   *  headless audits and the handling lab build fleets without one. */
  vehicle?: RapierVehicle;
}

export class TrafficFleet {
  private readonly scene: THREE.Scene;
  private readonly spine: TrackSpine;
  private readonly civilians: Civilian[] = [];
  private readonly lightIdx: number[] = [];   // sample index of each intersection
  private phaseT = 0;
  private readonly vehicle: RapierVehicle | undefined;
  /** Phase 21 contact state, allocated once per fleet: civvy world positions
   *  (place() writes them every frame) + per-civvy bump cooldowns. */
  private civPos: Float32Array = new Float32Array(0);
  private bumpCd: Float32Array = new Float32Array(0);

  private readonly paintMat: THREE.MeshPhysicalMaterial;
  /** One body + glass InstancedMesh per body variant (slot i → i % 3). */
  private readonly bodyInsts: THREE.InstancedMesh[] = [];
  private readonly glassInsts: THREE.InstancedMesh[] = [];
  private readonly wheelInst: THREE.InstancedMesh;
  private readonly rimInst: THREE.InstancedMesh;
  private readonly trimInst: THREE.InstancedMesh;
  private readonly headInst: THREE.InstancedMesh;
  private readonly tailInst: THREE.InstancedMesh;
  /** Per-car variant + slot index into that variant's instanced meshes. */
  private readonly variantOf: Uint8Array;
  private readonly slotOf: Int32Array;
  private readonly lightInsts: THREE.InstancedMesh[] = [];

  constructor(scene: THREE.Scene, spine: TrackSpine, opts: TrafficOpts = {}) {
    this.scene = scene;
    this.spine = spine;
    this.vehicle = opts.vehicle;
    const isCity = spine.def.id === 'city';
    const [cruiseMin, cruiseMax] = isCity ? CRUISE_CITY : CRUISE_RURAL;
    // ~1 civvy per 110 m of spine, clamped: short strips floor at 12, the
    // longest circuits cap at 24 (city 2323 m → 21).
    const civvyCount = opts.civvyCount ??
      THREE.MathUtils.clamp(Math.round(spine.length / COUNT_PER_M), COUNT_MIN, COUNT_MAX);

    // ── civvies: instanced meshes for the whole fleet ───────────────────────
    // Slot → variant mapping (deterministic: the flow never re-shuffles).
    this.variantOf = new Uint8Array(civvyCount);
    this.slotOf = new Int32Array(civvyCount);
    const perVariant = new Array<number>(VARIANTS.length).fill(0);
    for (let i = 0; i < civvyCount; i++) {
      this.variantOf[i] = i % VARIANTS.length;
      this.slotOf[i] = perVariant[this.variantOf[i]]++;
    }

    // White base + per-instance colour: one paint material per fleet. Tints
    // capped near-white (heroModel capNearWhite) so sunlit albedo stays under
    // the pinned bloom threshold.
    this.paintMat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff, metalness: 0.6, roughness: 0.3,
      clearcoat: 0.8, clearcoatRoughness: 0.1, envMapIntensity: 1.0,
    });
    this.paintMat.userData.shared = false; // fleet-owned; dispose() owns it
    VARIANTS.forEach((_, vi) => {
      const body = new THREE.InstancedMesh(variantGeos[vi].body, this.paintMat, perVariant[vi]);
      const glass = new THREE.InstancedMesh(variantGeos[vi].glass, civGlassMat, perVariant[vi]);
      for (const inst of [body, glass]) {
        inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        inst.frustumCulled = false; // instances move every frame
      }
      body.castShadow = true;
      this.bodyInsts.push(body);
      this.glassInsts.push(glass);
    });
    this.wheelInst = new THREE.InstancedMesh(civWheelGeo, civRubberMat, civvyCount * 4);
    this.rimInst = new THREE.InstancedMesh(civRimGeo, civRimMat, civvyCount * 4);
    this.trimInst = new THREE.InstancedMesh(civTrimGeo, civChromeMat, civvyCount);
    this.headInst = new THREE.InstancedMesh(civHeadGeo, civHeadMat, civvyCount);
    this.tailInst = new THREE.InstancedMesh(civTailGeo, civTailMat, civvyCount);
    for (const inst of [this.wheelInst, this.rimInst, this.trimInst, this.headInst, this.tailInst]) {
      inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      inst.frustumCulled = false; // instances move every frame
    }
    for (let i = 0; i < civvyCount; i++) {
      _col.setHex(CIV_COLORS[i % CIV_COLORS.length]);
      const lum = 0.2126 * _col.r + 0.7152 * _col.g + 0.0722 * _col.b;
      if (lum > 0.55) _col.multiplyScalar(0.55 / lum);
      this.bodyInsts[this.variantOf[i]].setColorAt(this.slotOf[i], _col);
    }
    for (const inst of this.bodyInsts) {
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    }
    scene.add(
      ...this.bodyInsts, ...this.glassInsts,
      this.wheelInst, this.rimInst, this.trimInst, this.headInst, this.tailInst,
    );

    // ── intersections (CITY ONLY): static matrices written once per part ────
    if (isCity) {
      const spacing = LIGHT_SPACING / spine.def.sampleSpacing;
      const xs: number[] = [], zs: number[] = [], ys: number[] = [];
      for (let s = spacing; s < spine.samples.length - spacing * 0.5; s += spacing) {
        const idx = Math.round(s);
        this.lightIdx.push(idx);
        const sm = spine.samples[idx];
        const lat = spine.def.roadWidth / 2 + 1.2;
        xs.push(sm.x + sm.sx * lat);
        zs.push(sm.z + sm.sz * lat);
        ys.push(0.02 + Math.sin(sm.bank) * lat);
      }
      const n = this.lightIdx.length;
      if (n > 0) {
        const mk = (geo: THREE.BufferGeometry, mat: THREE.Material, dy: number): THREE.InstancedMesh => {
          const inst = new THREE.InstancedMesh(geo, mat, n);
          for (let i = 0; i < n; i++) {
            _p.set(xs[i], ys[i] + dy, zs[i]);
            _m.compose(_p, IDENTITY_Q, _one);
            inst.setMatrixAt(i, _m);
          }
          inst.instanceMatrix.needsUpdate = true;
          inst.frustumCulled = false;
          this.lightInsts.push(inst);
          scene.add(inst);
          return inst;
        };
        mk(poleGeo, poleMat, 3.2);
        mk(housingGeo, housingMat, 5.4);
        mk(lampGeo, redMat, 5.9);
        mk(lampGeo, yellowMat, 5.4);
        mk(lampGeo, greenMat, 4.9);
      }
    }

    // Civvies spread along the track, half each direction, wrapped on the fly.
    this.civPos = new Float32Array(civvyCount * 3);
    this.bumpCd = new Float32Array(civvyCount);
    for (let i = 0; i < civvyCount; i++) {
      const dir: 1 | -1 = i % 2 === 0 ? 1 : -1;
      this.civilians.push({
        s: (i / civvyCount) * spine.length,
        lateral: laneOffset(spine.def, dir, (i >> 1) % 2),
        dir,
        speed: 0,
        cruise: THREE.MathUtils.lerp(cruiseMin, cruiseMax, (i * 0.618) % 1),
        wheelSpin: 0,
        stun: 0,
      });
      this.place(i);
    }
    this.flush();
  }

  private state(): LightState {
    const t = this.phaseT % CYCLE;
    if (t < GREEN_T) return 'green';
    if (t < GREEN_T + YELLOW_T) return 'yellow';
    return 'red';
  }

  /** Signed arc distance from a to b, wrapped to (−L/2, L/2]. */
  private gap(a: number, b: number): number {
    const L = this.spine.length;
    let d = b - a;
    if (d <= -L / 2) d += L;
    else if (d > L / 2) d -= L;
    return d;
  }

  update(dt: number, player?: TrafficPlayer): void {
    this.phaseT += dt;
    const st = this.state();
    redMat.emissiveIntensity = st === 'red' ? 4 : 0.12;
    yellowMat.emissiveIntensity = st === 'yellow' ? 4 : 0.12;
    greenMat.emissiveIntensity = st === 'green' ? 4 : 0.12;

    const spacing = this.spine.def.sampleSpacing;
    for (let i = 0; i < this.civilians.length; i++) {
      const c = this.civilians[i];
      let target = c.cruise;
      // Brake for a red/yellow light ahead within STOP_DIST. Direction-aware:
      // opposing civvies (dir −1) scan the same synchronized grid MIRRORED —
      // they read the phase from the other side (supersedes the original
      // "opposing ignores phases" rule; see header deviation note).
      for (const li of this.lightIdx) {
        const ls = li * spacing;
        const d = c.dir > 0 ? this.gap(c.s, ls) : this.gap(ls, c.s);
        if (d > 0 && d < STOP_DIST && st !== 'green') {
          target = d < 12 ? 0 : Math.min(target, (d / STOP_DIST) * c.cruise);
          break;
        }
      }
      // Soft car-follow: don't rear into the civvy directly ahead in-lane
      // (same direction only — opposing lanes sit ≥ W/4 apart anyway).
      for (const o of this.civilians) {
        if (o === c || o.dir !== c.dir) continue;
        const d = c.dir > 0 ? this.gap(c.s, o.s) : this.gap(o.s, c.s);
        if (d > 0 && d < 9 && Math.abs(o.lateral - c.lateral) < 1.4) {
          target = Math.min(target, o.speed * 0.9);
        }
      }
      // Phase 21: the player reads as an obstacle in-lane — a stopped or slow
      // car must not be run into (the old fleet drove through the chassis).
      if (player) {
        const d = c.dir > 0 ? this.gap(c.s, player.arc) : this.gap(player.arc, c.s);
        if (d > 0 && d < 10 && Math.abs(player.lateral - c.lateral) < 1.6) {
          target = Math.min(target, Math.max(0, player.speed) * 0.85);
        }
      }
      // Phase 21: a bumped civvy brakes hard for the stun window (startle).
      if (c.stun > 0) { c.stun -= dt; target = Math.min(target, 0); }
      c.speed += THREE.MathUtils.clamp(target - c.speed, -14 * dt, 7 * dt);
      c.s += c.dir * c.speed * dt;
      const L = this.spine.length;
      if (c.s >= L) c.s -= L;
      if (c.s < 0) c.s += L;
      c.wheelSpin -= (c.speed * dt) / 0.32;
      if (this.bumpCd[i] > 0) this.bumpCd[i] -= dt;
      this.place(i);
    }
    // Phase 21 — player contact pass (world-space distance, cooldown-gated).
    if (player && this.vehicle) this.contactPass(player);
    this.flush();
  }

  /** One cooldown-gated bump per civvy: shove the player chassis laterally
   *  away from the contact, kill some civvy speed, startle-brake it and nudge
   *  it out of the player's lane. Impulse maths follows the police PIT
   *  precedent (N·s = m/s × CAR_MASS); the impulse literal is event-gated by
   *  BUMP_CD, not allocated per frame. */
  private contactPass(player: TrafficPlayer): void {
    const px = player.pos.x, pz = player.pos.z;
    const chassis = this.vehicle!.chassis;
    for (let i = 0; i < this.civilians.length; i++) {
      if (this.bumpCd[i] > 0) continue;
      const dx = px - this.civPos[i * 3];
      const dz = pz - this.civPos[i * 3 + 2];
      const d2 = dx * dx + dz * dz;
      if (d2 > BUMP_DIST * BUMP_DIST || d2 < 1e-6) continue;
      this.bumpCd[i] = BUMP_CD;
      const c = this.civilians[i];
      const d = Math.sqrt(d2);
      const nx = dx / d, nz = dz / d;            // civvy → player, XZ
      const lv = chassis.linvel();
      chassis.applyImpulse({
        x: lv.x * -0.05 + nx * BUMP_LAT * CAR_MASS,
        y: 0,
        z: lv.z * -0.05 + nz * BUMP_LAT * CAR_MASS,
      }, true);
      c.speed *= 0.35;   // MOTION: 0.45 → 0.35 — the yield has to read at speed
      c.stun = STUN_T;
      // Nudge the civvy away from the player's line, kept on the ribbon.
      const half = this.spine.def.roadWidth / 2 - 1.2;
      const away = Math.sign(c.lateral - player.lateral) || 1;
      c.lateral = THREE.MathUtils.clamp(c.lateral + away * 0.45, -half, half);
    }
  }

  /** Write civvy #i's instance matrices onto the ribbon at its arc + lane. */
  private place(i: number): void {
    const c = this.civilians[i];
    // MOTION fix (operator: "stop motion and jumping/jagged/glitching choppy
    // movements"): the old Math.round(c.s / spacing) lookup snapped every
    // civvy to an integer sample each frame — at 12–30 m/s on 2 m samples
    // that's a 0.2–0.5 m hop per frame. sampleAt() linearly interpolates the
    // enclosing samples (closed spines wrap across the seam internally, open
    // spines clamp), so placement is continuous in s.
    this.spine.sampleAt(c.s, _frame);
    const x = _frame.x + _frame.sx * c.lateral;
    const z = _frame.z + _frame.sz * c.lateral;
    const y = 0.02 + Math.sin(_frame.bank) * c.lateral;
    // Phase 21: the contact pass reads world positions from here (no
    // re-derivation); place() runs for every civvy every frame.
    this.civPos[i * 3] = x;
    this.civPos[i * 3 + 1] = y;
    this.civPos[i * 3 + 2] = z;
    // Face the direction of travel: +s civvies read −tangent, opposing read +tangent.
    _q.setFromAxisAngle(_up, c.dir > 0 ? Math.atan2(-_frame.tx, -_frame.tz) : Math.atan2(_frame.tx, _frame.tz));

    _p.set(x, y, z);
    _m.compose(_p, _q, _one);
    // Body-space parts share the car matrix: variant body + glass, plus the
    // canonical trim / lamp geos (all variants span the same length).
    const v = this.variantOf[i], slot = this.slotOf[i];
    this.bodyInsts[v].setMatrixAt(slot, _m);
    this.glassInsts[v].setMatrixAt(slot, _m);
    this.trimInst.setMatrixAt(i, _m);
    this.headInst.setMatrixAt(i, _m);
    this.tailInst.setMatrixAt(i, _m);

    _qSpin.setFromAxisAngle(_xAxis, c.wheelSpin);
    _qSpin.premultiply(_q); // yaw, then spin about the (yawed) axle
    for (let w = 0; w < 4; w++) {
      const [wx, wz] = WHEEL_OFFSETS[w];
      _off.set(wx, 0.32, wz).applyQuaternion(_q);
      _p.set(x + _off.x, y + _off.y, z + _off.z);
      _m.compose(_p, _qSpin, _one);
      this.wheelInst.setMatrixAt(i * 4 + w, _m);
      this.rimInst.setMatrixAt(i * 4 + w, _m);
    }
  }

  private flush(): void {
    for (const inst of this.bodyInsts) inst.instanceMatrix.needsUpdate = true;
    for (const inst of this.glassInsts) inst.instanceMatrix.needsUpdate = true;
    this.wheelInst.instanceMatrix.needsUpdate = true;
    this.rimInst.instanceMatrix.needsUpdate = true;
    this.trimInst.instanceMatrix.needsUpdate = true;
    this.headInst.instanceMatrix.needsUpdate = true;
    this.tailInst.instanceMatrix.needsUpdate = true;
  }

  /** Instanced draws the fleet contributes: 3 body + 3 glass (per variant) +
   *  wheels + rims + trim + head + tail always, plus the five light-grid
   *  meshes on City Lights (empty elsewhere). */
  getDrawCount(): number {
    return 11 + this.lightInsts.length;
  }

  dispose(): void {
    const all = [...this.bodyInsts, ...this.glassInsts,
      this.wheelInst, this.rimInst, this.trimInst, this.headInst, this.tailInst];
    this.scene.remove(...all);
    for (const inst of all) inst.dispose();
    for (const inst of this.lightInsts) { this.scene.remove(inst); inst.dispose(); }
    this.lightInsts.length = 0;
    this.paintMat.dispose(); // fleet-owned; geo + shared materials are module-level
    this.civilians.length = 0;
    this.lightIdx.length = 0;
  }
}
