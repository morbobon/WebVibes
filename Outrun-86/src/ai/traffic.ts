import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { TrackSpine } from '../world/track';
import { RapierVehicle, chassisShapeFor, type ChassisShape } from '../physics/vehicle';
import type { PhysicsWorld } from '../physics/world';
import { newAiScratch, newProjection, driveAi, project, type AiScratch, type Projection } from './aiDrive';
import { getCarBank, unitExtents, type CarUnit } from '../cars/glbCars';
import { getContactGeometry, makeCarContactMaterial, makeHeadPoolMaterial } from '../world/lightPool';
import { applyLensShade, bakeClusterShade } from '../render/lensShade';

// TDD §5.2 / Week 6 — civilian traffic + light phases; the ROAD & CIRCUIT
// batch extends the fleet to OPPOSING FLOW on all six stage circuits. Civvies
// are kinematic visual cars riding half the lanes each way, RIGHT-HAND
// TRAFFIC (phase 21 operator fix: "traffic is on the wrong side"): the spine
// side vector (tz, −tx) is the LEFT normal of travel (track.ts), so the
// player-side flow (dir +1) rides NEGATIVE laterals and the opposing flow
// (dir −1) positive ones — oncoming cars pass on the player's left, keeping
// to their own right (±W/8, ±3W/8 on a 4-lane street, derived from
// roadWidth/lanes, nothing width-specific stays hardcoded). Phase 21 also
// ends the drive-through era with a soft car-follow gap.
//
// PHYSICS-TRAFFIC batch (operator 2026-12-14: "traffic should be avoiding
// collisions and not penetrate each other. Maybe they need to be simulated
// properly instead?"): every civvy is now a dynamic RapierVehicle chassis —
// the same suspension + tyre model as the player, the rivals and the cops —
// steered by the shared pure-pursuit driver (aiDrive.ts) at the pace/lane
// directives this fleet already computed. Contacts are the solver's job: no
// shell ever penetrates another, and the scripted bump pass is retired (the
// solver's contact IS the bump). The model (light phases, car-follow, player
// obstacle, lane changes, wander) is unchanged; only the motion substrate
// moved from ribbon teleport to chassis integration.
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
// (bloom house rule: white ≤0.85, coloured ≤1.1). Operator batch 2026-12-14
// ("add lights and break lights to traffic", "add more traffic", "the traffic
// doesn't follow the angle of the road"): head bars stay lit, tail bars swap
// per civvy between a dim cruise and a bright brake instanced mesh, density
// rises to ~1 civvy / 55 m, and the car quaternion rolls with the ribbon's
// superelevation instead of staying level on banked curves. Draws stay flat
// in car count: 3 body + 3 glass (per variant) + wheels + rims + trim + head
// + tail×2 = 12 instanced draws (was 3), never per-civvy.

const CIV_COLORS = [0x8395a7, 0x576574, 0xc8d6e5, 0x62748a, 0xa4b0be, 0x4a6572];

/** S9 (§3.13): deterministic [0,1) hash of an integer — feeds the traffic
 *  variation jitter so a fleet rebuild reproduces the same tints (no
 *  Math.random: the flow must never re-shuffle across rebuilds). */
const hash01 = (n: number): number => {
  let h = (n + 0x9e3779b9) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
// Cruise bands: downtown keeps the old 11–16 m/s (~40–58 km/h); rural stages
// run 9–13 m/s — slower readers on open road, same atmosphere budget.
const CRUISE_CITY: readonly [number, number] = [11, 16];
const CRUISE_RURAL: readonly [number, number] = [9, 13];
const LIGHT_SPACING = 360;                // m between intersections (city only)
const STOP_DIST = 55;                     // m at which a civvy starts braking for a red
const GREEN_T = 5.0, YELLOW_T = 1.2, RED_T = 4.0;
const CYCLE = GREEN_T + YELLOW_T + RED_T;
// Operator batch 2026-12-14 ("add more traffic"): ~1 civvy per 35 m, floor
// 26, cap 64 — the first pass (1/55 m, cap 40) still read as empty stretches
// on the 2.3 km city loop. Draws stay flat in car count (everything is
// instanced), so density is free against the draw budget; the O(n²)
// car-follow / lane scans stay cheap at 64 civvies.
const COUNT_PER_M = 35;
const COUNT_MIN = 26, COUNT_MAX = 64;
// PHYSICS-TRAFFIC retired the phase-21 contact pass entirely: the scripted
// bump impulse / startle window existed because kinematic shells could not
// collide. With real chassis the solver's contact is the bump.
// Phase 23 — lane-change avoidance (operator: "make traffic more realistic
// behaving - e.g. avoid other cars"): a civvy stuck behind a slow leader (or
// a faster player closing from behind) slides into the adjacent lane when it
// is clear, drifts back to its home lane once settled. Smooth speeds so the
// move reads as a lane change, not a teleport; cooldowns keep the flow calm.
const LC_CD = 3.0;                        // s between lane-change decisions
const LC_RETURN_T = 5.0;                  // s in a changed lane before homing
const LC_SPEED = 1.6;                     // m/s lateral drift toward the lane
const FOLLOW_A = 7.0;                     // m/s² — car-follow braking curve

/** Lane centre for direction `dir` (+1 = player side, −1 = opposing), lane k.
 *  Derived from roadWidth/lanes: a 4-lane 18 m street → ±2.25 / ±6.75
 *  (±W/8, ±3W/8); the 2-lane drag strip would get ±W/4.
 *  Phase 21 SIGN FLIP (right-hand traffic): the spine side vector is the LEFT
 *  normal of travel, so the player-side flow (dir +1) must sit at NEGATIVE
 *  laterals (the driver's right) and the opposing flow at positive ones.
 *  Before the flip, same-way civvies drove on the player's left while the
 *  opposing stream ran up the player's own side (operator photo evidence). */
export function laneOffset(def: { roadWidth: number; lanes: number }, dir: 1 | -1, k: number): number {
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
  brake: boolean;    // brake-light swap state (dim cruise vs bright tail bar)
  // Phase 23 lane state: laneK = the lane the smoothed centre sits in,
  // laneTarget = where it is drifting to, laneHome = the spawn lane,
  // lanePos = smoothed lane centre.
  laneK: number;
  laneHome: number;
  laneTarget: number;
  lanePos: number;
  lcCd: number;
  lcT: number;
  // Per-civvy randomness (operator 2026-12-14: "add some randomness to the
  // traffic"): a slow lateral meander around the lane centre + a gentle pace
  // jitter, so the fleet doesn't crawl in lockstep. Deterministic per-slot
  // phases (golden-angle spread) — zero per-frame allocation.
  wanderPh: number;
  wanderFreq: number;
  wanderAmp: number;
  paceJit: number;
  // PHYSICS-TRAFFIC: the simulated chassis + its driver/projection scratch.
  veh: RapierVehicle;
  st: AiScratch;
  hint: number;      // projection hint (nearestIndex moving window)
  proj: Projection;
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

/** Read-only civvy view for OTHER fleets' avoidance scans (the rival fleet).
 *  TrafficFleet mutates its `Civilian` records in place, and the interface is
 *  structural — the live civilians array passes straight through, zero copies,
 *  zero per-frame allocation (house rule). Positions are one frame stale for
 *  readers that run before traffic.update() (main's ordering); the scan gates
 *  are metres-wide, so 16 ms of lag is invisible. */
export interface CivvySnap {
  s: number;          // spine arc length (m)
  lateral: number;    // signed lateral offset (m)
  speed: number;      // m/s, signed forward
  dir: 1 | -1;        // +1 rides with the player's flow, −1 opposes
  // S26g3: the brake-light state rides the same structural view (the
  // Civilian record already carries it — zero copies) so main's honk
  // trigger can read "a same-way civvy is braking" without a second pass.
  brake: boolean;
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

// Procedural silhouette names (S8 §3.14 grouping): index-parity with
// VARIANTS — the comments on each variant below name them.
const VARIANT_NAMES = ['sedan', 'wagon', 'pickup'] as const;

/** §3.14 traffic-type grouping. GLB pool names (glbCars.ts A8_LEN):
 *  traffic_bus/big_truck/truck/limo/police → city; traffic_pickup/suv →
 *  countryside. Procedural: sedan/wagon → city, pickup → countryside.
 *  UNKNOWN names default to 'city' (robust against pack renames — the
 *  plan's §3.14 list mentions coupe/hatch/minivan, which do not exist in
 *  this build; a rename must not silently empty the countryside pool). */
export function trafficGroupOf(variantName: string): 'city' | 'countryside' {
  return /pickup|suv/i.test(variantName) ? 'countryside' : 'city';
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
// Operator 2026-12-15: "remove the boxy lights from traffic" — the
// procedural lamp BARS (civHeadGeo/civTailGeo box stacks) are GONE. They
// read as floating glowing boxes on every pack body without its own optics
// (the recurring "the boxes for lights are back" crops of 2026-12-14: the
// bars hung off recessed nose pockets, saturated white at close range).
// Traffic lights now ride the MODELS' OWN lens geometry only (splitLightGeo
// below, the artist's optics triangles); a variant without optics rides
// bare — the additive head-pool disc still carries the night read.
// Operator 2026-12-14 round 4 ("if we know which parts are lights - just
// change the shading for those parts of the mesh?"): every pack body carries
// a `*_Body_Optics_*` mesh merging its emissive rows. Split those triangles
// head/tail at z = ±0.8 and let the fleet SHADE them with the emissive light
// materials — the lights land exactly where the artist put them, in the
// model's own lens shape. The earlier bar-geo attempts (round 2: measured
// clusters; round 4 first pass: y-gap cluster split) kept floating off
// recessed nose pockets and bimodal fog rows; the lens geometry itself is
// the only truth, so stop baking boxes and reuse it.
// Traffic-pack light-bucket naming (`*_Body_Optics_*`); the detailed hero/rival
// GLBs name theirs headlight_*/taillight_* (see rivals.ts).
const PACK_LIGHT_RE = /optics/i;

// Which mesh buckets count as "the car's own lights"? The traffic pack names
// them `*_Body_Optics_*`; the detailed hero/rival GLBs (Porsche 911 GT3RS)
// name theirs `headlight_*` / `taillight_*`. The `alphaadd` buckets are the
// pack's additive glow CARDS (solid volumes around the lens) — shading them
// emissive would stamp a glowing box over the body, so they stay out.
export function isLightMesh(name: string, re: RegExp): boolean {
  return re.test(name) && !/alphaadd/i.test(name);
}

export function splitLightGeo(unit: CarUnit, tail: boolean, re: RegExp): THREE.BufferGeometry | null {
  const pos: number[] = [];
  const nor: number[] = [];
  for (const e of unit.meshes) {
    // lens-tag OR material-name regex: the tag catches opaque-named lens
    // glass (the Porsche phong groups carry no light-ish material name);
    // the regex keeps the clean packs' Optics path working verbatim.
    if (!(e.lens || isLightMesh(e.mat.name, re))) continue;
    const g = e.geo;
    const p = g.attributes.position;
    const n = g.attributes.normal;
    const idx = g.getIndex();
    const count = idx ? idx.count : p.count;
    for (let t = 0; t + 2 < count; t += 3) {
      const a = idx ? idx.getX(t) : t;
      const b = idx ? idx.getX(t + 1) : t + 1;
      const c = idx ? idx.getX(t + 2) : t + 2;
      const zc = (p.getZ(a) + p.getZ(b) + p.getZ(c)) / 3;
      if (tail ? zc <= 0.8 : zc >= -0.8) continue;
      for (const v of [a, b, c]) {
        pos.push(p.getX(v), p.getY(v), p.getZ(v));
        if (n) nor.push(n.getX(v), n.getY(v), n.getZ(v));
      }
    }
  }
  if (pos.length === 0) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  if (nor.length === pos.length) g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  else g.computeVertexNormals();
  bakeClusterShade(g); // round 7: per-lens-piece falloff on the model's optics
  return g;
}
const civRubberMat = new THREE.MeshStandardMaterial({ color: 0x0e0f12, metalness: 0, roughness: 0.95 });
const civRimMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a8, metalness: 0.95, roughness: 0.22, envMapIntensity: 1.1 });
const civChromeMat = new THREE.MeshStandardMaterial({ color: 0x84898f, metalness: 1.0, roughness: 0.16, envMapIntensity: 1.2 });
// Tail bars come in two intensities so braking reads without a per-instance
// emissive channel: dim cruise vs the bright brake swap (operator: "add
// lights and break lights to traffic"). House bloom rule: coloured ≤ 1.1.
// Operator 2026-12-14 round 5 ("a bit of bloom to ALL cars lights"): cruise
// tails join the faint-bloom band (1.02 > the pinned 1.0 threshold) while the
// brake swap keeps 1.1 — the 0.08 excess ratio still reads as a brake flash.
const civTailMatDim = new THREE.MeshStandardMaterial({ color: 0x33060a, metalness: 0.2, roughness: 0.3, emissive: 0xff2233, emissiveIntensity: 1.02 });
const civTailMatBright = new THREE.MeshStandardMaterial({ color: 0x33060a, metalness: 0.2, roughness: 0.3, emissive: 0xff2233, emissiveIntensity: 1.1 });
const civGlassMat = new THREE.MeshPhysicalMaterial({
  color: 0x0c1220, metalness: 0, roughness: 0.1,
  transparent: true, opacity: 0.72, envMapIntensity: 1.1,
});
// Bloom house rule (threshold pinned 1.0): white lamps ≤0.85 (bright surface,
// no halo), coloured ≤1.1 (faint excess — the night taillight glow). The
// head tint 0xcfe6ff is a cool BLUE, i.e. coloured under the rule, so round 5
// ("a bit of bloom to ALL cars lights") lifts it past the threshold without
// touching a pure-white emissive anywhere.
// Operator crop 2026-12-14 (nordic twilight, close pack sedan): "way too
// bright — the yellow car I mean — the boxes for lights are back..?" The
// pack's optics meshes are PROTRUDING lens volumes; at round-5 bloom strength
// (1.05) the whole volume saturated to a plain white box at close range (the
// red tails stay coloured at 1.02, which is why they still read as lamps).
// Heads drop below the white-solid look — bright cool-blue lens, no halo —
// while the coloured tail/brake bloom from round 5 stays untouched.
// Head lens tint (operator 2026-12-15: "tweak the traffic headlight colour a
// bit towards yellow"): the cool 0xcfe6ff blue-white reads clinical against
// the night rigs — nudge it to a warm halogen cream (yellow lean, not amber)
// and warm the ground-pool disc to match so the two reads stay coherent.
// Operator goal 2026-12-20 ("ultra settings have these weird geometric light
// cones — remove them and drop the real lights from traffic — just add bloom
// to their headlights"): the S26f beam cones + the six-spot civvy pool are
// GONE (the pool made opposing drivers look like they switched their lights
// on at close range — only the six nearest carried a real light). The night
// read is now pure emissive: setLightsOn lifts the head lens past the
// pinned 1.0 bloom threshold (the warm 0xffeecf tint carries ~0.87
// luminance, so 1.5 → ~1.30 — centre blooms, the 0.75 lensShade corners
// sit at ~0.98 and stay crisp) and drops back to the unlit 0.7 by day.
const civHeadMat = new THREE.MeshStandardMaterial({ color: 0x1a2028, metalness: 0.2, roughness: 0.12, emissive: 0xffeecf, emissiveIntensity: 0.7 });
/** Head-lens emissive pair: unlit (day) vs the bloom-band lit value —
 *  setLightsOn swaps between them (shared material, house pattern: the
 *  traffic-light phase mats mutate the same way). */
const HEAD_LENS_OFF = 0.7;
const HEAD_LENS_ON = 1.5;
// Contact shadow under every civvy: the sun shadow-map dies at dusk/night and
// ungrounded cars read as floating (operator 2026-12-14 round 3) — car-kit
// ground shadow, one opacity for the whole fleet.
// Operator round 4: the prop radial's margin (everything outside the car
// silhouette) carried ≤0.10 alpha — invisible on lit roads, so traffic read
// ungrounded ("shadows missing here"). The car texture holds density out to
// the body edge; 0.66 grounds the fleet without stamping a black ellipse.
const civContactMat = makeCarContactMaterial(0.66);
// Operator crop 2026-12-14 (nordic twilight): "would be nice with headlights..."
// — oncoming civvies read as unlit dots at distance. The house headlight read
// is the hero/rival nose pool (layer-1 spots), but per-civvy point lights do
// not scale to 26-64 cars, so the fleet carries ONE additive head-pool disc
// per civvy (tight-core head-pool kit, cool blue tint), gated by the
// moodLightsOn mood main.ts runs for the hero + rivals. Additive peak stays
// under the pinned bloom threshold: the pools tint the ribbon, never bloom.
const civHeadPoolMat = makeHeadPoolMaterial(0xf2dcae, 0.5);
// Goal batch 10 audit (operator: "some sit under the car"): the pool's
// TRAILING RIM must clear the nose — the template's 4.4 m span puts it at
// 2.2 m, and the old hang (centre 4.5 × radius 3.6) rode the rim 1.3 m
// OVER the front bodywork (probe: uniform −1.32 gap across all 17
// variants). Centre 4.9 × radius 2.6 lands the rim at 2.3 (0.1 m clear
// of the bumper) and keeps the bright core (r ≤ 0.35 → 3.99..5.81) in
// the old beam-throw zone, 1.8..3.6 m past the nose.
const _headPoolScale = new THREE.Vector3(1.5, 1, 2.6);
for (const g of [civWheelGeo, civRimGeo, civTrimGeo]) g.userData.shared = true;
for (const m of [civRubberMat, civRimMat, civChromeMat, civGlassMat, civHeadMat, civTailMatDim, civTailMatBright]) m.userData.shared = true;
for (const m of [civHeadMat, civTailMatDim, civTailMatBright]) applyLensShade(m);
// One synchronized phase per material so every intersection reads the same
// colour at the same instant (a city grid). Off-state intensity stays ≤ 1 so
// unlit lamps never catch bloom; lit lamps jump past the 1.0 threshold.
const redMat = new THREE.MeshStandardMaterial({ color: 0x33060a, emissive: 0xff2233, emissiveIntensity: 0.12 });
const yellowMat = new THREE.MeshStandardMaterial({ color: 0x332a06, emissive: 0xffcc00, emissiveIntensity: 0.12 });
const greenMat = new THREE.MeshStandardMaterial({ color: 0x06331a, emissive: 0x33ff66, emissiveIntensity: 0.12 });
for (const m of [redMat, yellowMat, greenMat]) m.userData.shared = true;

// Per-frame scratch (house rule: no allocation in the render path).
const _m = new THREE.Matrix4();
const _qSpin = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _off = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);
const _zero = new THREE.Vector3(0, 0, 0); // hidden tail slot: degenerate scale
// Rear-lens cull (player-pool light unification): the degenerate MATRIX for a
// hidden head-lens instance — pre-built so the tail swap below keeps _m for
// its real-matrix writes (the zero-scale Vector3 pattern, one instance up).
const _mZero = new THREE.Matrix4().makeScale(0, 0, 0);
// Contact-pool scratch (operator 2026-12-14 round 3): the unit disc scaled to
// a car footprint; one Matrix4 + one scale vector, zero per-frame alloc.
const _mShadow = new THREE.Matrix4();
// Round 4: footprint widened a touch so the dark margin clears the body on
// both flanks AND the rear (the shallow chase-cam angle only ever sees the
// protruding rim — it has to be big enough to read).
const _shadowScale = new THREE.Vector3(1.45, 1, 2.75);
const _qBase = new THREE.Quaternion();
// Jitter-fix scratch: the interpolated render pose (renderPose writes here;
// place() composes every matrix off it — zero per-frame allocation).
const _poseI = new THREE.Vector3();
const _quatI = new THREE.Quaternion();
const _qSteer = new THREE.Quaternion();
const _v1 = new THREE.Vector3();
const _xAxis = new THREE.Vector3(1, 0, 0);
const _upAxis = new THREE.Vector3(0, 1, 0);
const _col = new THREE.Color();
const WHEEL_OFFSETS: readonly (readonly [number, number])[] =
  [[-0.82, -1.3], [0.82, -1.3], [-0.82, 1.3], [0.82, 1.3]];
const IDENTITY_Q = new THREE.Quaternion();

export interface TrafficOpts {
  /** Override the derived fleet size (~1 civvy per 35 m, clamped 26–64). */
  civvyCount?: number;
  /** Shared physics world — every civvy rides a dynamic chassis. */
  physics: PhysicsWorld;
  /** Ground guard: is this chunk's collider built? (ChunkRing.hasChunk via
   *  main.ts.) Civvies outside the ring's collider window are recycled the
   *  moment they leave it instead of free-falling through the unbuilt
   *  ribbon — the visible burial IS the operator's sunk-car crop. */
  groundCheck?: (chunk: number) => boolean;
  /** S9 (§3.13): colour-jitter amplitude 0..1 over the CIV_COLORS palette
   *  (procedural paint path only — GLB variants carry their own liveries,
   *  so the knob is a no-op there). Deterministic per civvy index: the same
   *  fleet rebuilds with the same tints. Default 0 = pure palette. */
  variation?: number;
  /** S9 (§3.14): allowed type groups — the variant pool is filtered through
   *  trafficGroupOf. Omitted/empty = all groups. A filter that empties the
   *  pool falls back to the full pool (a renamed pack must not spawn void —
   *  same robustness rule as the unknown-name default above). */
  types?: ('city' | 'countryside')[];
  /** Operator goal 2026-12-20 ("cars spawn in the same place ... causing
   *  them to jump around"): the START-LINE keep-clear arc. A same-way civvy
   *  spawned inside ±GRID_AVOID of this arc reaches the standing grid during
   *  the countdown and side-swipes the field at GO — the spawn pattern is
   *  reflected outside the window instead (order-preserving per side, so no
   *  two civvies ever land on one point). Omitted = title/edit fleets (no
   *  grid to protect); the race fleet passes the start arc. */
  avoidArc?: number;
}

/** Start-line keep-clear half-window (m): ~3.5 s of approach at the cruise
 *  band — the countdown (3 s) + launch covers it before the field clears. */
const GRID_AVOID = 70;

export class TrafficFleet {
  private readonly scene: THREE.Scene;
  private readonly spine: TrackSpine;
  private readonly civilians: Civilian[] = [];

  /** Read-only civvy view for OTHER fleets' avoidance scans (main.ts hands it
   *  to the race fleet; structural CivvySnap — the live records, zero copies). */
  get civiliansView(): readonly CivvySnap[] { return this.civilians; }
  private readonly lightIdx: number[] = [];   // sample index of each intersection
  private phaseT = 0;

  /** Ground guard (ChunkRing.hasChunk via main.ts); null = no guard. */
  private readonly groundCheck: ((chunk: number) => boolean) | null;
  /** Phase 23: GLB variant templates from the car bank (null = procedural). */
  private readonly glb: CarUnit[] | null;
  /** One InstancedMesh per material bucket per GLB variant. */
  private readonly glbInsts: THREE.InstancedMesh[][] = [];
  /** S25 (D14): GLB spin wheels — one InstancedMesh per (wheel group ×
   *  material) entry per variant (the loader split them out of the body
   *  buckets; geos are centred on their axle). `meta` carries the shared
   *  per-group centre/front/steer; place() composes attitude × steer × spin
   *  at the centre. null = a variant whose model carries no wheel geometry. */
  private readonly glbWheels: ({
    insts: THREE.InstancedMesh[];
    meta: { center: THREE.Vector3; front: boolean; steer: boolean }[];
  } | null)[] = [];
  /** S25 (D14): per-variant spin-rate radius (m) = the unit's mean wheel
   *  radius (glbWheelR[vi]); 0.32 fallback matches the procedural wheels. */
  private readonly glbWheelR: number[] = [];
  /** S26 (D15): per-variant chassis shape derived from the visual mesh
   *  bounds at spawn; undefined = procedural variant (spans the hero length
   *  by design) or no bank → the hero default fit. */
  private readonly civShapes: (ChassisShape | undefined)[] = [];
  /** GLB path: per-variant emissive lens insts — the model's OWN optics
   *  triangles (splitLightGeo), null for a variant whose pack carries no
   *  optics geometry (operator 2026-12-15: the fallback lamp BARS are gone,
   *  "remove the boxy lights from traffic"). */
  private readonly headInsts: (THREE.InstancedMesh | null)[] = [];
  private readonly tailDimInsts: (THREE.InstancedMesh | null)[] = [];
  private readonly tailBrightInsts: (THREE.InstancedMesh | null)[] = [];
  /** Fleet-owned per-variant lamp geos (dispose() owns them). */
  private readonly lampGeos: THREE.BufferGeometry[] = [];
  private paintMat: THREE.MeshPhysicalMaterial | null = null;
  /** One body + glass InstancedMesh per body variant (slot i → i % 3). */
  private readonly bodyInsts: THREE.InstancedMesh[] = [];
  private readonly glassInsts: THREE.InstancedMesh[] = [];
  private wheelInst: THREE.InstancedMesh | null = null;
  private rimInst: THREE.InstancedMesh | null = null;
  private trimInst: THREE.InstancedMesh | null = null;
  /** One instanced contact disc per civvy (both render paths). */
  private shadowInst: THREE.InstancedMesh | null = null;
  private headPoolInst: THREE.InstancedMesh | null = null;
  private headPoolOn = false;
  /** S8 §3.13 show/hide gate: setVisible flips every owned instanced mesh
   *  AND gates update() (frozen fleet = frozen AI; the shared world keeps
   *  integrating the last queued forces until they bleed off). */
  private fleetVisible = true;
  /** Rear-lens cull: last frame's camera position (update stores it; null =
   *  no camera info — title fleet, menu refresh — so no cull). Structural
   *  reference, zero-alloc. */
  private camPos: { x: number; y: number; z: number } | null = null;
  /** Per-car variant + slot index into that variant's instanced meshes. */
  private readonly variantOf: Uint8Array;
  private readonly slotOf: Int32Array;
  private readonly lightInsts: THREE.InstancedMesh[] = [];

  constructor(scene: THREE.Scene, spine: TrackSpine, opts: TrafficOpts) {
    this.scene = scene;
    this.spine = spine;
    this.groundCheck = opts.groundCheck ?? null;
    const isCity = spine.def.id === 'city';
    const [cruiseMin, cruiseMax] = isCity ? CRUISE_CITY : CRUISE_RURAL;
    // ~1 civvy per 110 m of spine, clamped: short strips floor at 12, the
    // longest circuits cap at 24 (city 2323 m → 21).
    const civvyCount = opts.civvyCount ??
      THREE.MathUtils.clamp(Math.round(spine.length / COUNT_PER_M), COUNT_MIN, COUNT_MAX);

    // ── civvies: instanced meshes for the whole fleet ───────────────────────
    // Phase 23: with the GLB car bank loaded the fleet draws REAL models —
    // one InstancedMesh per material bucket per variant (pack/kit picks),
    // static wheels and baked lamps, no per-instance tint (each GLB car
    // carries its own livery). Without the bank the procedural silhouette
    // variants below stay exactly as shipped (fallback path).
    const bankTraffic = getCarBank()?.traffic ?? null;
    this.glb = bankTraffic && bankTraffic.length > 0 ? bankTraffic : null;
    const nVar = this.glb ? this.glb.length : VARIANTS.length;
    // S9 (§3.14): filter the variant pool by the allowed type groups. The
    // name source mirrors variantName() below (GLB bank names / procedural
    // silhouette names); an empty filter result falls back to the full pool.
    const nameOfVi = (vi: number): string =>
      this.glb ? (this.glb[vi]?.name ?? '') : (VARIANT_NAMES[vi] ?? '');
    const wanted = opts.types && opts.types.length > 0 ? new Set(opts.types) : null;
    const pool: number[] = [];
    for (let vi = 0; vi < nVar; vi++) {
      if (!wanted || wanted.has(trafficGroupOf(nameOfVi(vi)))) pool.push(vi);
    }
    if (pool.length === 0) for (let vi = 0; vi < nVar; vi++) pool.push(vi);
    // Slot → variant mapping (deterministic: the flow never re-shuffles).
    this.variantOf = new Uint8Array(civvyCount);
    this.slotOf = new Int32Array(civvyCount);
    const perVariant = new Array<number>(nVar).fill(0);
    for (let i = 0; i < civvyCount; i++) {
      this.variantOf[i] = pool[i % pool.length];
      this.slotOf[i] = perVariant[this.variantOf[i]]++;
    }
    // S26 (D15): derive each GLB variant's chassis shape from its visual mesh
    // bounds (spawn-time only — the bboxes are cached on the geos).
    for (let vi = 0; vi < nVar; vi++) {
      const u = this.glb?.[vi];
      if (!u) continue;
      const e = unitExtents(u);
      this.civShapes[vi] = chassisShapeFor(e.halfX, e.halfZ);
    }

    if (this.glb) {
      this.glb.forEach((unit, vi) => {
        const insts: THREE.InstancedMesh[] = [];
        for (const e of unit.meshes) {
          // Light buckets ride their own emissive insts below (the model's
          // own lens triangles, shaded as lights) — not as plain body buckets.
          if (e.lens || isLightMesh(e.mat.name, PACK_LIGHT_RE)) continue;
          const inst = new THREE.InstancedMesh(e.geo, e.mat, perVariant[vi]);
          inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          inst.frustumCulled = false; // instances move every frame
          insts.push(inst);
          scene.add(inst);
        }
        this.glbInsts.push(insts);
        // S25 (D14): spin-wheel insts — one per (wheel group × material)
        // entry, same perVariant slot mapping as the body buckets. A model
        // without wheel geometry contributes null (rides body-only).
        const wheels = unit.wheels;
        if (wheels.length === 0) {
          this.glbWheels.push(null);
        } else {
          const wInsts: THREE.InstancedMesh[] = [];
          for (const w of wheels) {
            const inst = new THREE.InstancedMesh(w.geo, w.mat, perVariant[vi]);
            inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
            inst.frustumCulled = false; // instances move every frame
            scene.add(inst);
            wInsts.push(inst);
          }
          this.glbWheels.push({
            insts: wInsts,
            meta: wheels.map((w) => ({ center: w.center, front: w.front, steer: w.steer })),
          });
        }
        this.glbWheelR.push(unit.wheelRadius ?? 0.32);
      });
      // Lens shading (operator round 4): split the model's own Optics mesh
      // head/tail and shade the triangles with the emissive light mats — the
      // lights land exactly where the artist put them, in the model's own
      // lens shape. One instance set per variant, indexed by slotOf like the
      // body insts. A variant WITHOUT optics geometry gets no lamp insts at
      // all (null): operator 2026-12-15 "remove the boxy lights from
      // traffic" retired the fallback bar path for good — the head-pool disc
      // carries the night read instead.
      this.glb.forEach((unit, vi) => {
        const headGeo = splitLightGeo(unit, false, PACK_LIGHT_RE);
        const tailGeo = splitLightGeo(unit, true, PACK_LIGHT_RE);
        // Fleet-owned split geos ride lampGeos for dispose().
        if (headGeo) this.lampGeos.push(headGeo);
        if (tailGeo) this.lampGeos.push(tailGeo);
        const mk = (geo: THREE.BufferGeometry | null, mat: THREE.Material): THREE.InstancedMesh | null => {
          if (!geo) return null;
          const inst = new THREE.InstancedMesh(geo, mat, perVariant[vi]);
          inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          inst.frustumCulled = false; // instances move every frame
          scene.add(inst);
          return inst;
        };
        this.headInsts.push(mk(headGeo, civHeadMat));
        this.tailDimInsts.push(mk(tailGeo, civTailMatDim));
        this.tailBrightInsts.push(mk(tailGeo, civTailMatBright));
      });
    } else {
      // White base + per-instance colour: one paint material per fleet. Tints
      // capped near-white (heroModel capNearWhite) so sunlit albedo stays under
      // the pinned bloom threshold.
      this.paintMat = new THREE.MeshPhysicalMaterial({
        color: 0xffffff, metalness: 0.6, roughness: 0.3,
        clearcoat: 0.8, clearcoatRoughness: 0.1, envMapIntensity: 1.0,
      });
      this.paintMat.userData.shared = false; // fleet-owned; dispose() owns it
      VARIANTS.forEach((_, vi) => {
        const body = new THREE.InstancedMesh(variantGeos[vi].body, this.paintMat!, perVariant[vi]);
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
      // No lamp bars on the procedural path either (operator 2026-12-15:
      // "remove the boxy lights from traffic") — the fallback silhouettes
      // ride bare; the head-pool disc below carries the night read.
      for (const inst of [this.wheelInst, this.rimInst, this.trimInst]) {
        inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        inst.frustumCulled = false; // instances move every frame
      }
      // S9 (§3.13): variation jitters each civvy's palette tint in lightness
      // (±25% at full amplitude, deterministic hash01 per index); the 0.55
      // luminance cap below still applies afterwards, so the pinned bloom
      // threshold never moves. GLB path keeps the models' own liveries —
      // the knob is a no-op there (TrafficOpts doc).
      const variation = THREE.MathUtils.clamp(opts.variation ?? 0, 0, 1);
      for (let i = 0; i < civvyCount; i++) {
        _col.setHex(CIV_COLORS[i % CIV_COLORS.length]);
        if (variation > 0) {
          const k = 1 + (hash01(i) * 2 - 1) * variation * 0.25;
          _col.multiplyScalar(k);
          _col.r = Math.min(1, _col.r);
          _col.g = Math.min(1, _col.g);
          _col.b = Math.min(1, _col.b);
        }
        const lum = 0.2126 * _col.r + 0.7152 * _col.g + 0.0722 * _col.b;
        if (lum > 0.55) _col.multiplyScalar(0.55 / lum);
        this.bodyInsts[this.variantOf[i]].setColorAt(this.slotOf[i], _col);
      }
      for (const inst of this.bodyInsts) {
        if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      }
      scene.add(
        ...this.bodyInsts, ...this.glassInsts,
        this.wheelInst, this.rimInst, this.trimInst,
      );
    }

    // Contact pool: one radial disc per civvy on BOTH render paths — the
    // ground-shadow the sun map stops casting at dusk/night (operator round 3).
    this.shadowInst = new THREE.InstancedMesh(getContactGeometry(), civContactMat, civvyCount);
    this.shadowInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.shadowInst.frustumCulled = false; // instances move every frame
    scene.add(this.shadowInst);
    // Head pools: hidden until the mood gate opens them (setLightsOn).
    this.headPoolInst = new THREE.InstancedMesh(getContactGeometry(), civHeadPoolMat, civvyCount);
    this.headPoolInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.headPoolInst.frustumCulled = false; // instances move every frame
    this.headPoolInst.visible = false;
    scene.add(this.headPoolInst);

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
        ys.push(0.02 + Math.sin(sm.bank) * lat + sm.elev);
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

    // Civvies spread along the track, half each direction; closed circuits
    // wrap through the projection, open ones respawn at the far mouth.
    // Lanes per direction: the def's lane count split by flow (2 on a 4-lane
    // street, 1 on the drag strip — the old (i>>1)%2 could park a civvy in a
    // lane the road does not have).
    const perDir = Math.max(1, Math.floor(spine.def.lanes / 2));
    const closedSpine = spine.def.closed;
    const Lsp = spine.length;
    // Start-line keep-clear + spawn separation (operator goal 2026-12-20:
    // "cars spawn in the same place ... causing them to jump around"). Two
    // contracts, one greedy pass per same-way lane:
    //  1. KEEP-CLEAR — a same-way civvy inside ±GRID_AVOID of the race start
    //     arc reaches the standing grid during the countdown and side-swipes
    //     the field at GO; its desired arc reflects outside the window. The
    //     old pure reflection (d → sign(d)·(GRID_AVOID+|d|)) landed reflected
    //     civvies ON TOP of the residents 70-140 m out (probe: minimal pairs
    //     2-4 / 38-40 at 0.2 m — the reflected band [70,140] IS resident
    //     territory), so the reflection is only a DESIRED arc now.
    //  2. SEPARATION — the walk tries the desired arc, then ±9 m steps until
    //     the arc sits outside the window AND no placed same-lane civvy is
    //     within MIN_GAP (the recycle occupancy-guard pattern, applied at
    //     spawn). Opposing flow rides the OTHER half of the ribbon and never
    //     touches the grid; adjacent lanes sit ≥ a lane-width apart, so the
    //     per-lane lists are the only separation that matters.
    const MIN_GAP = 10;
    const avoid = opts.avoidArc;
    const placedLane: number[][] = Array.from({ length: perDir }, () => []);
    const wrapArc = (s: number): number =>
      closedSpine ? ((s % Lsp) + Lsp) % Lsp : THREE.MathUtils.clamp(s, 4, Lsp - 4);
    const deltaArc = (a: number, b: number): number => {
      let g = a - b;
      if (closedSpine) { g = ((g % Lsp) + Lsp) % Lsp; if (g > Lsp / 2) g -= Lsp; }
      return g;
    };
    for (let i = 0; i < civvyCount; i++) {
      const dir: 1 | -1 = i % 2 === 0 ? 1 : -1;
      const k0 = ((i >> 1) % perDir);
      const lat = laneOffset(spine.def, dir, k0);
      let s0 = (i / civvyCount) * Lsp;
      if (avoid !== undefined && dir === 1) {
        let want = s0;
        const dw = deltaArc(want, avoid);
        if (Math.abs(dw) < GRID_AVOID) {
          want = avoid + (dw >= 0 ? 1 : -1) * (GRID_AVOID + Math.abs(dw));
        }
        want = wrapArc(want);
        const list = placedLane[k0];
        let pick = -1;
        for (let step = 0; step <= 18 && pick < 0; step++) {
          const signs = step === 0 ? [0] : [1, -1];
          for (const sgn of signs) {
            const c = wrapArc(want + sgn * step * 9);
            if (Math.abs(deltaArc(c, avoid)) < GRID_AVOID) continue;
            if (list.some((o) => Math.abs(deltaArc(c, o)) < MIN_GAP)) continue;
            pick = c;
            break;
          }
        }
        // Last resort (a fully packed lane): the desired arc anyway — the
        // countdown + cruise pace separates them within seconds.
        s0 = pick >= 0 ? pick : want;
        list.push(s0);
      }
      // PHYSICS-TRAFFIC: stage a dynamic chassis on the ribbon at the spawn
      // slot (placeAt zeroes velocity + resyncs the FX baselines). Oncoming
      // civvies FACE their travel dir (flip) — otherwise pure pursuit steers
      // them off backwards down the oncoming lane (operator crop 2026-12-14).
      // S26 (D15): per-variant collider hull from the model's visual bounds.
      const veh = new RapierVehicle(opts.physics, spine, this.civShapes[this.variantOf[i]]);
      veh.placeAt(s0, lat, dir === -1);
      this.civilians.push({
        s: s0,
        lateral: lat,
        dir,
        speed: 0,
        cruise: THREE.MathUtils.lerp(cruiseMin, cruiseMax, (i * 0.618) % 1),
        wheelSpin: 0,
        brake: false,
        laneK: k0, laneHome: k0, laneTarget: k0, lanePos: lat, lcCd: 0, lcT: 0,
        wanderPh: (i * 2.3999632) % (Math.PI * 2),
        wanderFreq: 0.22 + ((i * 37) % 11) * 0.05,
        wanderAmp: 0.1 + ((i * 53) % 8) * 0.045,
        paceJit: 0.93 + ((i * 29) % 13) * 0.012,
        veh, st: newAiScratch(), hint: 0, proj: newProjection(),
      });
      this.place(i, 1);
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

  update(dt: number, player?: TrafficPlayer, center?: number,
         cam?: { x: number; y: number; z: number }): void {
    if (!this.fleetVisible) return; // S8 §3.13: hidden fleet = frozen AI
    this.camPos = cam ?? null; // rear-lens cull reference (stored, not copied)
    this.phaseT += dt;
    const st = this.state();
    redMat.emissiveIntensity = st === 'red' ? 4 : 0.12;
    yellowMat.emissiveIntensity = st === 'yellow' ? 4 : 0.12;
    greenMat.emissiveIntensity = st === 'green' ? 4 : 0.12;

    const spacing = this.spine.def.sampleSpacing;
    const L = this.spine.length;
    const closed = this.spine.def.closed;
    // PHYSICS-TRAFFIC confinement center: the ring builds road around the
    // player (race) or the followed civvy (title); civvies outside that
    // window have no colliders under their tyres.
    const ctr = center ?? (player ? player.arc : 0);
    for (let i = 0; i < this.civilians.length; i++) {
      const c = this.civilians[i];
      // PHYSICS-TRAFFIC: project the fresh chassis pose (the player's step
      // already integrated last frame's queued forces) — the scan model
      // below reads solver-fresh s/lateral, not ribbon teleport state.
      const tp = c.veh.chassis.translation();
      project(this.spine, tp.x, tp.z, c.hint, c.proj);
      c.hint = c.proj.idx;
      c.s = c.proj.arc;
      c.lateral = c.proj.lateral;
      // PHYSICS-TRAFFIC confinement: the chunk ring only builds road around
      // its window (−2..+3 chunks ≈ −512/+768 m); a civvy outside it falls
      // through the unbuilt world (operator probe: chassis at y −2.45, and
      // the wrecks read as "penetrating" pairs). Recycle out-of-window and
      // sunk civvies behind the center — the arcade "new traffic" trick.
      // Jitter (i * 6) % 400 is UNIQUE per slot for i < 64 (64 × 6 = 384):
      // the mod-7 version stacked every index pair sharing a remainder onto
      // one exact point — perfectly coincident rigid bodies have degenerate
      // contact normals and the solver CANNOT separate them (operator crop:
      // the parked blue/grey stack, probe pairs 15/43 at identical xz).
      let off = c.s - ctr;
      if (closed) { const w = ((off % L) + L) % L; off = w > L / 2 ? w - L : w; }
      // Stray rescue (operator probe 2026-12-14): a civvy scattered OFF the
      // road by a pile-up (measured lateral +15.1 on an 18 m street — six
      // metres of shoulder) never recovers on its own: pure pursuit aims it
      // back, but curb/terrain contacts pin it and the s/y window never
      // catches it. Lateral escape gets its own recycle trigger.
      const stray = Math.abs(c.lateral) > this.spine.def.roadWidth / 2 + 3;
      // Ground guard (operator 2026-12-14 round-2 crop: car sunk in the road,
      // roof + bars above the surface): the old `tp.y < -2` trigger fired a
      // full free-fall AFTER the collider vanished — the ~0.75 s burial IS
      // the crop, and the ±480/620 arc windows misjudge chunk-aligned edges.
      // Recycle the instant the civvy's chunk leaves the ring's built set.
      // Chunk-alignment matters: the car's wheels straddle ±1 sample, so a
      // centre rounded into a BUILT chunk can still have its axles over an
      // unbuilt neighbour (the soak caught exactly that at a chunk seam).
      // Require the chunk on BOTH sides of the car to be built.
      const fi = Math.floor(c.s / this.spine.arcStep);
      const noGround = this.groundCheck
        ? !(this.groundCheck(this.spine.chunkOf(fi - 1))
          && this.groundCheck(this.spine.chunkOf(fi + 1)))
        : tp.y < -2;
      if (noGround || tp.y < -2 || off > 620 || off < -480 || stray) {
        const jitter = (i * 6) % 400;
        const behind = ctr - 60 - jitter;
        // Open spines have no wrap: if "behind" would clip the start mouth
        // (early race, ctr < 438), flip the slot forward instead — clamping
        // would stack the whole wave on arc 0, the very bug we just fixed.
        let back = closed
          ? ((behind % L) + L) % L
          : behind >= 0 ? behind : Math.min(L - 10, ctr + 60 + jitter);
        // Re-home the lane state with the body: a recycled civvy kept its OLD
        // laneTarget/lanePos (the stray especially can be metres off the
        // ribbon), so the fresh chassis would immediately steer back off the
        // road it was just rescued from.
        c.laneK = c.laneHome; c.laneTarget = c.laneHome; c.lcCd = 0; c.lcT = 0;
        c.lanePos = laneOffset(this.spine.def, c.dir, c.laneHome);
        // Occupancy guard (operator crop 2026-12-14: two civvies materialising
        // INSIDE each other mid-lane — the solver then ejects one across the
        // centre line): mass recycles (chunk-ring window shifts at load /
        // teleport) dropped the wave onto arcs where survivors already sat.
        // Walk the drop point back until its lane is clear; the fresh
        // c.s/c.lateral written below let same-frame recycles see each other.
        for (let guard = 0; guard < 8; guard++) {
          let occupied = false;
          for (let j = 0; j < this.civilians.length; j++) {
            const o = this.civilians[j];
            if (j === i) continue;
            if (Math.abs(this.gap(back, o.s)) < 9
              && Math.abs(c.lanePos - o.lateral) < 2.6) { occupied = true; break; }
          }
          if (!occupied) break;
          back -= 12;
          if (closed) back = ((back % L) + L) % L;
          else if (back < 0) back = Math.min(L - 10, ctr + 60 + jitter);
        }
        c.veh.placeAt(back, c.lanePos, c.dir === -1);
        c.s = back; c.lateral = c.lanePos;
        // Seed the hint at the PLACEMENT arc (was 0): a recycle into the
        // hairpin zone would otherwise project from a hint 2 km away and
        // re-lock the wrong branch on the very next frame.
        c.hint = Math.round(back / this.spine.def.sampleSpacing);
      }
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
      // Car-follow with a stopping curve (PHYSICS-TRAFFIC): the kinematic
      // fleet got away with a 9 m arc gate and a leader-speed cap because
      // contacts were cosmetic; real chassis rear-end at pace into a stopped
      // leader inside that gate and jam the lane (operator probe 2026-12-14:
      // two civvies 2 cm apart). Bumper gap 4.5 m + v²/2a braking curve.
      for (const o of this.civilians) {
        if (o === c || o.dir !== c.dir) continue;
        const d = c.dir > 0 ? this.gap(c.s, o.s) : this.gap(o.s, c.s);
        if (d > 0 && d < 70 && Math.abs(o.lateral - c.lateral) < 1.4) {
          const stop = d - 4.5;
          target = Math.min(target, stop > 0
            ? Math.min(o.speed * 0.9 + 2, Math.sqrt(2 * FOLLOW_A * stop))
            : 0);
        }
      }
      // The player reads as an obstacle in-lane — but ONLY when genuinely in
      // the civvy's path. The old 2.6 m gate captured BOTH adjacent lanes
      // (lane centres sit 2.25 m off the centre line where the player spawns),
      // so an idle player froze every civvy within 10 m in BOTH directions —
      // the start-line wall the operator called "congestion, a bit scared"
      // (2026-12-14). 2.2 m ≈ shell half-widths (0.95 + 0.95 + margin): a
      // centre-line player is passed, not feared; a player drifted INTO the
      // lane still triggers the brake + the lane-change `want` below.
      let fearPlayer = false;
      if (player) {
        const d = c.dir > 0 ? this.gap(c.s, player.arc) : this.gap(player.arc, c.s);
        if (d > 0 && d < 10 && Math.abs(player.lateral - c.lateral) < 2.2) {
          target = Math.min(target, Math.max(0, player.speed) * 0.85);
          // "a bit scared" (operator 2026-12-14): a slow or parked player in
          // the lane is not just a brake cue — it is a reason to slide aside.
          // The lane-change `want` below picks the flag up.
          if (player.speed < 6) fearPlayer = true;
        }
      }
      // Phase 23 — lane-change avoidance: a slow/stopped leader in-lane or a
      // faster player closing from behind moves the civvy aside when the
      // adjacent lane is clear; once settled in the new lane it drifts back
      // home. Smooth lateral drift (LC_SPEED) reads as a lane change.
      // SCARED-AVOIDANCE pass (operator 2026-12-14: "traffic needs to be much
      // more in avoidance mode - a bit scared"): the yield scan reaches
      // further (16 m vs 9) and yields to slower leaders (≤70% of cruise vs
      // 55%), and the player courtesy sees the overtake 25 m out instead of
      // 12 — civvies give room EARLY instead of freezing into the queue they
      // were meant to dodge (the start-line wall this batch retired).
      const perDir = Math.max(1, Math.floor(this.spine.def.lanes / 2));
      if (c.lcCd > 0) c.lcCd -= dt;
      c.lcT += dt;
      let want = fearPlayer;
      if (perDir >= 2) {
        for (const o of this.civilians) {
          if (o === c || o.dir !== c.dir) continue;
          const d = c.dir > 0 ? this.gap(c.s, o.s) : this.gap(o.s, c.s);
          if (d > 0 && d < 16 && Math.abs(o.lateral - c.lateral) < 1.4
            && o.speed < c.cruise * 0.7) { want = true; break; }
        }
        if (!want && player) {
          // Courtesy: the PLAYER closing on the civvy from BEHIND (the civvy
          // sits ahead of the player's arc) at a faster speed — the old
          // obstacle-side sign read this case as a negative gap and never
          // fired, so slow civvies sat in the overtaking lane.
          const d = c.dir > 0 ? this.gap(player.arc, c.s) : this.gap(c.s, player.arc);
          if (d > 0 && d < 25 && Math.abs(player.lateral - c.lateral) < 1.6
            && player.speed > c.speed + 1.5) want = true;
        }
        if (want && c.lcCd <= 0 && c.laneTarget === c.laneK) {
          for (let step = 1; step < perDir; step++) {
            const cand = (c.laneK + step) % perDir;
            if (!this.laneBlocked(c, cand, player)) {
              c.laneTarget = cand; c.lcCd = LC_CD; c.lcT = 0;
              break;
            }
          }
        } else if (!want && c.laneTarget !== c.laneHome && c.lcT > LC_RETURN_T) {
          if (!this.laneBlocked(c, c.laneHome, player)) {
            c.laneTarget = c.laneHome; c.lcT = 0;
          }
        }
      }
      // Smoothed lane centre = the commanded racing line the driver aims at;
      // the MEASURED lateral (projection above) is what the scans read.
      const centre = laneOffset(this.spine.def, c.dir, c.laneTarget);
      const drift = LC_SPEED * dt;
      c.lanePos += THREE.MathUtils.clamp(centre - c.lanePos, -drift, drift);
      if (Math.abs(centre - c.lanePos) < 0.04) { c.lanePos = centre; c.laneK = c.laneTarget; }
      // Brake lights: the tail bar swaps to the bright instanced mesh while
      // the civvy sheds speed (red light / slow leader / player) or sits
      // still — a stopped car keeps its brake lamps lit, like the real thing.
      // target < speed − 0.8 m/s separates coasting from braking.
      c.brake = target < c.speed - 0.8 || (c.speed < 1.2 && target < 1.2);
      // ── drive: pure pursuit on the commanded line at the directed pace;
      // forces land in the NEXT frame's single step (aiDrive frame contract),
      // postStep reads the pose the step just integrated. `dir` puts the
      // lookahead point ahead in the TRAVEL direction (opposing civvies
      // pursue backwards otherwise); the per-civvy meander/pace jitter adds
      // the randomness the operator asked for (deterministic phases).
      const meander = Math.sin(this.phaseT * c.wanderFreq + c.wanderPh) * c.wanderAmp;
      driveAi(this.spine, c.veh, c.st, c.s, c.lanePos + meander,
        Math.max(0, target * c.paceJit), c.dir);
      c.veh.applyControls(dt, c.st.ctl);
      c.veh.syncSuspension(dt);
      c.veh.postStep(dt);
      c.speed = c.veh.forwardSpeed;
      // S25 (D14): spin rate = distance / radius — GLB variants ride their
      // own mean wheel radius (a8 truck wheels are bigger than civvy ones);
      // the procedural wheels keep the fixed 0.32 their matrices bake.
      c.wheelSpin -= (c.speed * dt) / (this.glb ? this.glbWheelR[this.variantOf[i]] : 0.32);
      // Open spines have no loop: a civvy that runs off one mouth respawns at
      // the other (closed circuits wrap through the projection instead).
      if (!closed && c.s > L - 20) { c.veh.placeAt(10, c.lateral, c.dir === -1); c.hint = Math.round(10 / this.spine.def.sampleSpacing); }
      else if (!closed && c.s < 20) { c.veh.placeAt(L - 10, c.lateral, c.dir === -1); c.hint = this.spine.samples.length - 1; }
    }
    // Jitter fix (operator 2026-12-15: "jittering traffic and opponents"):
    // update() is the SIM pass and no longer writes instance matrices — the
    // 60 Hz raw chassis pose written here was re-displayed for several render
    // frames at high refresh rates while the interpolated hero shell moved
    // every frame, and the fleet read as jittering against it. Matrices now
    // ride render(alpha) below at the loop's interpolation alpha.
  }

  /** Render-phase pass (main.ts render callback, every frame): compose every
   *  civvy's instance matrices from its INTERPOLATED pose (prev→cur across
   *  the last sim step) and upload once. Zero per-frame allocation — the
   *  scratch and the per-civvy pose outputs are module-level. */
  render(alpha: number): void {
    for (let i = 0; i < this.civilians.length; i++) this.place(i, alpha);
    this.flush();
  }

  /** Phase 23: is lane `k` (for civvy `c`'s direction) clear enough to move
   *  into? Any same-way civvy beside/around it, or the player sitting in it,
   *  blocks the change. Zero-alloc plain maths. */
  private laneBlocked(c: Civilian, k: number, player?: TrafficPlayer): boolean {
    const lat = laneOffset(this.spine.def, c.dir, k);
    for (const o of this.civilians) {
      if (o === c || o.dir !== c.dir) continue;
      const d = c.dir > 0 ? this.gap(c.s, o.s) : this.gap(o.s, c.s);
      if (d > -6 && d < 14 && Math.abs(o.lateral - lat) < 1.5) return true;
    }
    if (player) {
      const d = c.dir > 0 ? this.gap(c.s, player.arc) : this.gap(player.arc, c.s);
      if (d > -4 && d < 14 && Math.abs(player.lateral - lat) < 2.6) return true;
    }
    return false;
  }

  /** PHYSICS-TRAFFIC: compose civvy #i's instance matrices from its chassis
   *  pose — the same hang the rivals use (ground-referenced template below
   *  rideDrop; the full chassis quaternion carries suspension attitude AND
   *  the road's bank, so civvies lean into corners like real cars). */
  private place(i: number, alpha: number): void {
    const c = this.civilians[i];
    // Jitter fix (operator 2026-12-15): compose from the INTERPOLATED render
    // pose — prev→cur across the last sim step at the loop's alpha, the same
    // TDD §1 contract the hero shell rides. The raw 60 Hz chassis pose read
    // here used to be written from the SIM step, so at render rates ≠ 60 Hz
    // the fleet held still for a frame then jumped — "jittering traffic".
    c.veh.renderPose(alpha, _poseI, _quatI);
    _qBase.copy(_quatI);
    const x = _poseI.x, y = _poseI.y - c.veh.rideDrop, z = _poseI.z;
    // Rear-lens cull (player-pool light unification): the bright front lens
    // must not bleed through the see-through shell glass when the camera sits
    // behind the car's tail plane — the occlusion artifact behind the "lights
    // are pointing backward" read. Project cam−car onto the chassis forward
    // (local −Z nose); cull when the camera is past the tail plane (+2.2 m
    // template rear + margin). No camera (title fleet) → never cull.
    let cullHead = false;
    if (this.camPos) {
      _off.set(0, 0, -1).applyQuaternion(_qBase);
      const proj = (this.camPos.x - x) * _off.x + (this.camPos.y - y) * _off.y
        + (this.camPos.z - z) * _off.z;
      cullHead = proj < -2.35;
    }
    _p.set(x, y, z);
    _m.compose(_p, _qBase, _one);
    // Contact disc first: _p/_qBase are still the car's own pose here (the
    // fallback wheel loop below overwrites _p), and the disc tilts with the
    // chassis quaternion so banked corners keep the pool on the surface.
    // Round 4: 0.03 → 0.045 lift — on grades the tilt sinks the trailing
    // margin into the ribbon (operator: "not applying ... due to the angle").
    _p.set(x, y + 0.045, z);
    _mShadow.compose(_p, _qBase, _shadowScale);
    this.shadowInst!.setMatrixAt(i, _mShadow);
    // Head pool ahead of the nose: same hang as the contact disc (flat to the
    // chassis quaternion so banked corners keep the pool on the surface).
    // Goal batch 10: the centre sits 4.9 m out (the rim — centre − radius —
    // clears the 2.2 m nose; see the _headPoolScale comment).
    if (this.headPoolOn && this.headPoolInst) {
      _off.set(0, 0.08, -4.9).applyQuaternion(_qBase);
      _p.set(x + _off.x, y + _off.y, z + _off.z);
      _mShadow.compose(_p, _qBase, _headPoolScale);
      this.headPoolInst.setMatrixAt(i, _mShadow);
    }
    const v = this.variantOf[i], slot = this.slotOf[i];
    if (this.glb) {
      // GLB variants: every body material bucket shares the one car matrix.
      for (const inst of this.glbInsts[v]) inst.setMatrixAt(slot, _m);
      // S25 (D14): wheels ride the loader's split insts — same composition
      // as the procedural loop below (attitude × steer about local Y × spin
      // about the turned axle X) at each wheel group's template-space
      // centre; front groups yaw with the controller's steering angle,
      // merged axle pairs (steer=false) ride spin-only.
      const gw = this.glbWheels[v];
      if (gw) {
        _qSpin.setFromAxisAngle(_xAxis, c.wheelSpin);
        for (let wI = 0; wI < gw.insts.length; wI++) {
          const meta = gw.meta[wI];
          const steer = meta.front && meta.steer
            ? (c.veh.controller.wheelSteering(0) ?? 0)
            : 0;
          _qSteer.setFromAxisAngle(_upAxis, steer);
          _qSteer.multiply(_qSpin).premultiply(_qBase);
          _off.copy(meta.center).applyQuaternion(_qBase);
          _p.set(x + _off.x, y + _off.y, z + _off.z);
          _m.compose(_p, _qSteer, _one);
          gw.insts[wI].setMatrixAt(slot, _m);
        }
        // _m/_p were the wheel scratch — restore the car matrix for the
        // lens block below (it writes _m for the head inst).
        _p.set(x, y, z);
        _m.compose(_p, _qBase, _one);
      }
    } else {
      this.bodyInsts[v].setMatrixAt(slot, _m);
      this.glassInsts[v].setMatrixAt(slot, _m);
      this.trimInst!.setMatrixAt(i, _m);

      _qSpin.setFromAxisAngle(_xAxis, c.wheelSpin);
      for (let w = 0; w < 4; w++) {
        const [wx, wz] = WHEEL_OFFSETS[w];
        _off.set(wx, 0.32, wz).applyQuaternion(_qBase);
        _p.set(x + _off.x, y + _off.y, z + _off.z);
        // Operator 2026-12-14 ("wheels are not turning"): the fleet baked
        // spin only, so front wheels stayed dead straight through corners.
        // Composition matches the hero rig: attitude × steer (about local
        // Y) × spin (about the turned axle X); w<2 = front axle (−Z nose).
        _qSteer.setFromAxisAngle(
          _upAxis, w < 2 ? (c.veh.controller.wheelSteering(w) ?? 0) : 0,
        );
        _qSteer.multiply(_qSpin).premultiply(_qBase);
        _m.compose(_p, _qSteer, _one);
        this.wheelInst!.setMatrixAt(i * 4 + w, _m);
        this.rimInst!.setMatrixAt(i * 4 + w, _m);
      }
    }
    // Emissive lenses (GLB path only — the model's OWN optics triangles):
    // they ride the car matrix; the tail pair swaps on brake and the
    // inactive inst gets a degenerate zero-scale matrix (no per-frame
    // alloc). A variant whose pack carries no optics has null insts and
    // rides bare (operator 2026-12-15: "remove the boxy lights from
    // traffic" — the fallback bar path is gone). _m is still the car
    // matrix here: the procedural wheel loop above only runs on the
    // fallback path, which has no lamps to write.
    if (this.glb) {
      this.headInsts[v]?.setMatrixAt(slot, cullHead ? _mZero : _m);
      const tailOn = c.brake ? this.tailBrightInsts[v] : this.tailDimInsts[v];
      const tailOff = c.brake ? this.tailDimInsts[v] : this.tailBrightInsts[v];
      if (tailOn || tailOff) {
        tailOn?.setMatrixAt(slot, _m);
        _m.compose(_p, _qBase, _zero); // zero scale: _p is irrelevant
        tailOff?.setMatrixAt(slot, _m);
      }
    }
  }

  private flush(): void {
    for (const inst of this.glbInsts) for (const m of inst) m.instanceMatrix.needsUpdate = true;
    for (const gw of this.glbWheels) if (gw) for (const m of gw.insts) m.instanceMatrix.needsUpdate = true;
    for (const inst of this.bodyInsts) inst.instanceMatrix.needsUpdate = true;
    for (const inst of this.glassInsts) inst.instanceMatrix.needsUpdate = true;
    if (this.wheelInst) this.wheelInst.instanceMatrix.needsUpdate = true;
    if (this.rimInst) this.rimInst.instanceMatrix.needsUpdate = true;
    if (this.trimInst) this.trimInst.instanceMatrix.needsUpdate = true;
    for (const inst of this.headInsts) if (inst) inst.instanceMatrix.needsUpdate = true;
    for (const inst of this.tailDimInsts) if (inst) inst.instanceMatrix.needsUpdate = true;
    for (const inst of this.tailBrightInsts) if (inst) inst.instanceMatrix.needsUpdate = true;
    if (this.shadowInst) this.shadowInst.instanceMatrix.needsUpdate = true;
    if (this.headPoolInst) this.headPoolInst.instanceMatrix.needsUpdate = true;
  }

  /** Mood gate (main.ts applyMood): head pools ride night/twilight/sunset,
   *  the same moods that open the hero + rival headlight gate. Operator
   *  goal 2026-12-20: the head LENSES join the gate — lit swaps the shared
   *  civHeadMat emissive into the bloom band (>1.0), unlit drops it back.
   *  (The S26f beam cones + main's six-spot civvy pool are retired: the
   *  pool made opposing drivers look like they switched lights on at close
   *  range; bloom-only is the night read now.) */
  setLightsOn(on: boolean): void {
    this.headPoolOn = on;
    if (this.headPoolInst) this.headPoolInst.visible = on;
    civHeadMat.emissiveIntensity = on ? HEAD_LENS_ON : HEAD_LENS_OFF;
  }

  /** Test readback (goal 2026-12-20): the shared head-lens emissive — the
   *  bloom gate's live value (HEAD_LENS_OFF by day, HEAD_LENS_ON past the
   *  pinned 1.0 bloom threshold at night). */
  get headLens(): number { return civHeadMat.emissiveIntensity; }

  // ── S8 (§3.13/§3.14): show/hide, picking, type-group probes ────────────────

  /** Every instanced mesh the fleet owns (setVisible/meshProbe share the
   *  list; pickByRay uses a mappable subset). */
  private allInsts(): (THREE.InstancedMesh | null)[] {
    return [
      ...this.bodyInsts, ...this.glassInsts,
      this.wheelInst, this.rimInst, this.trimInst, this.shadowInst,
      ...this.glbInsts.flat(),
      ...this.glbWheels.flatMap((gw) => (gw ? gw.insts : [])),
      ...this.headInsts, ...this.tailDimInsts, ...this.tailBrightInsts,
      ...this.lightInsts,
      this.headPoolInst,
    ];
  }

  /** §3.13 traffic show/hide: flip .visible on every owned instanced mesh
   *  AND gate update(). CAREFUL: headPoolInst.visible is OWNED by
   *  setLightsOn (head-pool gate) — re-showing restores `v && headPoolOn`,
   *  never forces it true (build-plan S8 risk note). */
  setVisible(v: boolean): void {
    this.fleetVisible = v;
    for (const inst of this.allInsts()) {
      if (inst && inst !== this.headPoolInst) inst.visible = v;
    }
    if (this.headPoolInst) this.headPoolInst.visible = v && this.headPoolOn;
  }

  /** Test probe (build-plan S8 test 1): owned-mesh census. `visible` counts
   *  meshes with .visible === true; the head pool rides headPoolOn, so a
   *  shown fleet with lights off reports visible === total − 1. */
  meshProbe(): { total: number; visible: number; headPoolOn: boolean } {
    let total = 0, visible = 0;
    for (const inst of this.allInsts()) {
      if (!inst) continue;
      total++;
      if (inst.visible) visible++;
    }
    return { total, visible, headPoolOn: this.headPoolOn };
  }

  /** Variant index of a body/lens/wheel instanced mesh (−1 = not ours). */
  private variantIndexOf(inst: THREE.InstancedMesh): number {
    if (this.glb) {
      for (let v = 0; v < this.glbInsts.length; v++) {
        if (this.glbInsts[v].includes(inst)) return v;
      }
      // S25: spin-wheel insts map to their variant too (pick a wheel → the car).
      for (let v = 0; v < this.glbWheels.length; v++) {
        if (this.glbWheels[v]?.insts.includes(inst)) return v;
      }
      return -1;
    }
    return this.bodyInsts.indexOf(inst);
  }

  /** §3.14: the followed/picked civvy under the cursor. Intersects the
   *  fleet's mappable instanced meshes and walks the hit back through
   *  variantOf/slotOf (body/lens: variant+slot → civvy scan; wheels/rims
   *  pack 4 per civvy; trim/shadow are 1:1). −1 = miss. Hidden fleets do
   *  not pick (nothing to see). */
  pickByRay(raycaster: THREE.Raycaster): number {
    if (!this.fleetVisible) return -1;
    const meshes: THREE.InstancedMesh[] = [];
    if (this.glb) {
      for (const insts of this.glbInsts) meshes.push(...insts);
      // S25: spin wheels are pickable too — a hit walks back through
      // variantOf/slotOf like any body bucket (variantIndexOf covers them).
      for (const gw of this.glbWheels) if (gw) meshes.push(...gw.insts);
    } else {
      meshes.push(...this.bodyInsts);
    }
    if (this.wheelInst) meshes.push(this.wheelInst);
    if (this.rimInst) meshes.push(this.rimInst);
    if (this.trimInst) meshes.push(this.trimInst);
    if (this.shadowInst) meshes.push(this.shadowInst);
    // three caches the instanced bounding sphere lazily and NEVER invalidates
    // it on instance-matrix updates; InstancedMesh.raycast rejects the whole
    // mesh when the ray misses the cached sphere — with the fleet driving the
    // cache goes stale within seconds and picking dies silently (probe
    // 2026-12-15: sphere centered on the spawn region while the followed car
    // drove ~400 m away). Recompute per pick — click-rate, not per-frame.
    for (const mesh of meshes) mesh.computeBoundingSphere();
    const hits = raycaster.intersectObjects(meshes, false);
    for (const hit of hits) {
      const inst = hit.object as THREE.InstancedMesh;
      const id = hit.instanceId;
      if (id === undefined || id === null) continue;
      if (inst === this.wheelInst || inst === this.rimInst) {
        // Invariant: wheel/rim insts are built with exactly 4 instances per
        // civvy (traffic.ts ctor), so id/4 is always a valid civilian index —
        // no clamp needed (S8 review NIT 1).
        return Math.floor(id / 4);
      }
      if (inst === this.trimInst || inst === this.shadowInst) return id;
      const vi = this.variantIndexOf(inst);
      if (vi < 0) continue;
      for (let c = 0; c < this.civilians.length; c++) {
        if (this.variantOf[c] === vi && this.slotOf[c] === id) return c;
      }
    }
    return -1;
  }

  /** The fleet's variant name for civvy i (GLB bank name or procedural
   *  silhouette name) — the input to trafficGroupOf. */
  private variantName(i: number): string {
    const v = this.variantOf[i];
    if (this.glb) return this.glb[v]?.name ?? '';
    return VARIANT_NAMES[v] ?? '';
  }

  /** Test probe (build-plan S8): per-civvy §3.14 type group. */
  debugGroups(): ('city' | 'countryside')[] {
    return this.civilians.map((_, i) => trafficGroupOf(this.variantName(i)));
  }

  /** S25 (D14) contract probe: per-civvy wheel state (debug hook — allocates,
   *  never per-frame). `spin` rad (nose-local −Z sign: decreases with forward
   *  speed), `speed` m/s, `radius` m (the spin-rate denominator), `s` the arc
   *  position, `dir`/`lateral` the travel frame — the moving contract is
   *  Δspin·radius ≈ −dir·Δs (the at-rest case falls out at Δs ≈ 0). */
  wheelSpinProbe(): { spin: number; speed: number; radius: number; s: number; dir: 1 | -1; lateral: number }[] {
    return this.civilians.map((c, i) => ({
      spin: c.wheelSpin, speed: c.speed,
      radius: this.glb ? (this.glbWheelR[this.variantOf[i]] ?? 0.32) : 0.32,
      s: c.s, dir: c.dir, lateral: c.lateral,
    }));
  }

  /** Goal batch 10 audit (operator: "check all traffic cars' fake front-light
   *  ground beams for placement — some sit under the car"): decompose the
   *  LIVE head-pool instance matrix against the civvy's chassis pose.
   *  `fwd` = the pool centre's offset along the chassis forward (local −Z
   *  nose; the travel heading the render pose carries), `rim` = the pool's
   *  trailing rim along the same axis (centre − the ellipse's z radius),
   *  `gap` = rim − the nose (the template half-length 2.2): a NEGATIVE gap
   *  is the "under the car" read — the pool's faint rim rides over the
   *  bodywork instead of starting at the bumper. Debug hook — allocates. */
  poolPlacementProbe(): {
    i: number; variant: string; dir: 1 | -1; fwd: number; rim: number; gap: number;
  }[] {
    const out: { i: number; variant: string; dir: 1 | -1; fwd: number; rim: number; gap: number }[] = [];
    if (!this.headPoolInst) return out;
    const pm = new THREE.Matrix4();
    const pp = new THREE.Vector3(), pq = new THREE.Quaternion(), ps = new THREE.Vector3();
    const cp = new THREE.Vector3(), cq = new THREE.Quaternion();
    const fwd = new THREE.Vector3();
    for (let i = 0; i < this.civilians.length; i++) {
      const c = this.civilians[i];
      // The render-pose read at alpha 1 (the current sim pose) — the same
      // hang place() composes from, one frame stale at worst.
      c.veh.renderPose(1, cp, cq);
      this.headPoolInst.getMatrixAt(i, pm);
      pm.decompose(pp, pq, ps);
      fwd.set(0, 0, -1).applyQuaternion(cq);
      const f = pp.clone().sub(cp).dot(fwd);
      out.push({
        i, variant: this.variantName(i), dir: c.dir,
        fwd: f, rim: f - ps.z, gap: f - ps.z - 2.2,
      });
    }
    return out;
  }

  /** S25 (D14) probe: GLB spin-wheel instancing census (debug hook).
   *  `variants` = models carrying wheel geometry, `entries` = total
   *  (variant, wheel × material) instanced meshes, `instances` = the summed
   *  per-variant counts (fleet-sized). */
  wheelInstProbe(): { variants: number; entries: number; instances: number } {
    let variants = 0, entries = 0, instances = 0;
    for (const gw of this.glbWheels) {
      if (!gw) continue;
      variants++;
      entries += gw.insts.length;
      for (const inst of gw.insts) instances += inst.count;
    }
    return { variants, entries, instances };
  }

  /** Test probe: fleet size (editor.trafficProbe). */
  get civilianCount(): number { return this.civilians.length; }

  /** M3 soak probe (metro rebuild): worst |lateral| over live civvies — the
   *  solver-fresh signed offset from the spine (c.lateral, the update loop's
   *  projection). The AI must stay ON the ribbon: within roadWidth/2 plus the
   *  lane meander margin (the stray-rescue gate is roadWidth/2 + 3). */
  maxLateralAbs(): number {
    let m = 0;
    for (const c of this.civilians) m = Math.max(m, Math.abs(c.lateral));
    return m;
  }

  // ── phase 24: attract-mode follow target (title camera) ───────────────────
  // pickFollowCar chooses a random civvy; followPose writes its world position
  // into the caller's vector and returns its travel yaw (the same heading math
  // place() bakes into the instance matrices). Zero-alloc: the spine tangent
  // comes from the module-level _frame scratch; NaN signals "no cars".
  private followIdx = 0;

  /** S8 §3.15 followPick: the currently followed civvy (test-observable). */
  get followIndex(): number { return this.followIdx; }

  /** S8 §3.15 followPick: pin the follow target (out-of-range ignored). */
  setFollowIndex(i: number): void {
    if (i >= 0 && i < this.civilians.length) this.followIdx = i;
  }

  pickFollowCar(): void {
    const n = this.civilians.length;
    if (n > 0) this.followIdx = (Math.random() * n) | 0;
  }

  /** Arc of the followed civvy (title confinement center + ring tracking). */
  followArc(): number {
    const c = this.civilians[this.followIdx];
    return c ? c.s : 0;
  }

  /** Sample index of the followed civvy (−1 = none): the title ring rides
   *  this so the built chunk window stays under the attract camera — the old
   *  spawn-locked window left the world void beyond its horizon ("some tracks
   *  are empty in some places", black band, operator 2026-12-14). */
  followSampleIndex(): number {
    const c = this.civilians[this.followIdx];
    if (!c) return -1;
    const L = this.spine.length;
    let s = c.s % L;
    if (s < 0) s += L;
    const idx = Math.round(s / this.spine.arcStep);
    return this.spine.def.closed
      ? ((idx % this.spine.uniqueCount) + this.spine.uniqueCount) % this.spine.uniqueCount
      : Math.min(idx, this.spine.samples.length - 1);
  }

  followPose(outPos: THREE.Vector3): number {
    const c = this.civilians[this.followIdx];
    if (!c) return NaN;
    const t = c.veh.chassis.translation();
    outPos.set(t.x, t.y - c.veh.rideDrop, t.z);
    // travel yaw off the chassis forward (model front −Z)
    const r = c.veh.chassis.rotation();
    _qBase.set(r.x, r.y, r.z, r.w);
    _v1.set(0, 0, -1).applyQuaternion(_qBase);
    return Math.atan2(-_v1.x, -_v1.z);
  }

  /** Instanced draws the fleet contributes: GLB mode = one draw per material
   *  bucket per variant + the per-variant spin-wheel insts (S25/D14 — a
   *  model without wheel geometry contributes none) + the per-variant
   *  emissive lens insts that exist (a pack without optics contributes none
   *  — the boxy bars are gone); procedural mode = 3 body + 3 glass (per
   *  variant) + wheels + rims + trim. Plus the five light-grid meshes on
   *  City Lights (empty elsewhere). */
  getDrawCount(): number {
    let lampDraws = 0;
    for (const inst of this.headInsts) if (inst) lampDraws++;
    for (const inst of this.tailDimInsts) if (inst) lampDraws++;
    for (const inst of this.tailBrightInsts) if (inst) lampDraws++;
    const carDraws = this.glb
      ? this.glbInsts.reduce((n, a) => n + a.length, 0)
        + this.glbWheels.reduce((n, gw) => n + (gw ? gw.insts.length : 0), 0)
        + lampDraws + 1 // lenses + contact
      : 10;
    return carDraws + this.lightInsts.length;
  }

  dispose(): void {
    for (const insts of this.glbInsts) {
      for (const inst of insts) { this.scene.remove(inst); inst.dispose(); }
    }
    this.glbInsts.length = 0;
    // S25: spin-wheel insts are fleet-owned scene objects like the body ones.
    for (const gw of this.glbWheels) {
      if (!gw) continue;
      for (const inst of gw.insts) { this.scene.remove(inst); inst.dispose(); }
    }
    this.glbWheels.length = 0;
    this.glbWheelR.length = 0;
    const all = [...this.bodyInsts, ...this.glassInsts];
    for (const inst of [this.wheelInst, this.rimInst, this.trimInst,
      this.shadowInst, this.headPoolInst]) {
      if (inst) all.push(inst);
    }
    if (all.length) {
      this.scene.remove(...all);
      for (const inst of all) inst.dispose();
    }
    const lampAll: THREE.InstancedMesh[] = [];
    for (const inst of [...this.headInsts, ...this.tailDimInsts, ...this.tailBrightInsts]) {
      if (inst) lampAll.push(inst);
    }
    if (lampAll.length) {
      this.scene.remove(...lampAll);
      for (const inst of lampAll) inst.dispose();
    }
    this.headInsts.length = 0;
    this.tailDimInsts.length = 0;
    this.tailBrightInsts.length = 0;
    for (const g of this.lampGeos) g.dispose(); // fleet-owned per-variant bar geos
    this.lampGeos.length = 0;
    for (const inst of this.lightInsts) { this.scene.remove(inst); inst.dispose(); }
    this.lightInsts.length = 0;
    // PHYSICS-TRAFFIC: chassis + vehicle controllers leave the shared world.
    for (const c of this.civilians) c.veh.dispose();
    this.paintMat?.dispose(); // fleet-owned; geo + shared materials are module-level
    this.civilians.length = 0;
    this.lightIdx.length = 0;
  }
}
