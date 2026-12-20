import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { TrackSpine } from '../world/track';
import { mulberry32 } from '../world/terrain';
import { splitLightGeo, isLightMesh, laneOffset, type TrafficPlayer, type CivvySnap } from './traffic';
import { getCarBank, unitExtents, type CarUnit } from '../cars/glbCars';
import type { PhysicsWorld } from '../physics/world';
import { RapierVehicle, chassisShapeFor, type ChassisShape, type Controls } from '../physics/vehicle';
import { getContactGeometry, makeCarContactMaterial, makeHeadPoolMaterial } from '../world/lightPool';

// Operator 2026-12-14: "the player and opponents cars should have real
// lights." — the per-rival 90 cd cone reads nothing on asphalt (decay 1.5 vs
// albedo ~0.06 ≈ 0.07 outgoing radiance at 10 m, under the twilight ambient),
// and raising the cone to pool level blooms nearby facades. The additive
// ground pool is the house cue that reads at any albedo without bloom risk:
// one warm nose disc per rival, gated with the cone.
const rivalHeadPoolMat = makeHeadPoolMaterial(0xffe9c4, 0.5);
const _headPoolScale = new THREE.Vector3(1.2, 1, 3.0);
import { applyLensShade, bakeBoxLampShade } from '../render/lensShade';
import { newAiScratch, newProjection, driveAi, project, type AiScratch, type Projection } from './aiDrive';

// TDD §5.2 / §6 — Quick Race AI rivals. PHYSICS-AI batch (operator: "at least
// all the opponents and the cops should drive in a simulated car like the
// user"): every rival is a dynamic RapierVehicle chassis — the same suspension
// + tyre model the player drives — steered by a pure-pursuit ribbon driver
// (aiDrive.ts) at the curvature-scaled target pace, so the field corners,
// bumps and recovers like real cars instead of riding the spline as ghosts.
// The pace model is UNCHANGED: ±rubber-banding toward the player keeps a solo
// race close, personalities + logged mistakes stay seeded/replayable, and the
// race director still orders the field by distance (aiDrive projection feeds
// r.s every frame). Rendering stays instanced (three body variants + shared
// wheel/trim/lamp meshes, or the GLB bank templates) — matrices now compose
// from the chassis pose (ride-drop hang) instead of the ribbon frame.
//
// Week 9 (TDD §6.2 Championship): each rival carries a personality —
// aggressive / steady / erratic — and the fleet a difficulty multiplier that
// scales per round, so a season can ramp without rewriting the AI core.
//
// Week 10 (TDD §3.9 instancing audit): the whole field draws as three
// InstancedMeshes (body / cabin / wheels) instead of seven meshes per rival —
// bodies carry a per-instance colour, wheels bake yaw × spin into matrices.
// All matrix math runs through module-level scratch objects: zero per-frame
// allocations, same contract as the rest of the house.
//
// Realism pass (CARS batch): the boxes became a parametric side-profile
// silhouette — extruded + bevelled hood slope / raked windshield / deck line,
// merged fender flares + side skirts — in THREE body variants (sedan / coupe /
// wagon) assigned per fleet slot so the field never reads as clones. The hero
// material language follows at cheaper spec: clearcoat 0.8 metallic paint
// (per-instance tint, capped near-white like heroModel's capNearWhite), dark
// tinted glass canopy (opacity blend, no transmission), chrome bumpers +
// grille, rubber tyres + metallic rims, emissive head/tail lamps under the
// bloom house rule (white ≤0.85, coloured ≤1.1). Draws stay flat in car
// count: 3 body + 3 glass (per variant) + wheels + rims + trim + head + tail
// = 11 instanced draws (was 3), never per-rival.
//
// ROAD & CIRCUIT batch: on CLOSED circuits rivals never park at a finish
// line — arc positions wrap modulo trackLength, the rubber-band gap wraps the
// short way round the loop, and the curvature lookahead wraps modulo the
// unique sample count (the seam is just another corner). Grid stagger and
// racing-line clamps derive from roadWidth/2 (fractions of the old 12 m
// ribbon's half-width), never hardcoded metres.

const RIVAL_COLORS = [0x2e86de, 0xf6b93b, 0x00cec9, 0xe17055, 0xa29bfe];
export const RIVAL_NAMES = ['VIPSER', 'HORNET', 'KESTREL', 'BANSHI', 'RAZOR'];

export type RivalPersonality = 'aggressive' | 'steady' | 'erratic';

// Feel: rivals corner-brake to ~half pace and stretch on straights; the
// rubber band keeps a 3–7 car field within a couple of seconds.
//
// Phase 4 (Road to AAA): humanization — operator feedback "opponents are
// very unnatural and impossible to catch". Per-rival skill (personality +
// seeded jitter), logged pace mistakes (late brakes / wide lines), staggered
// launch reactions, back-off when the player closes, and an honest ±5% band
// (was ±10% with an aggressive ×1.7 = +17% snap-back: uncatchable and
// teleport-y). All randomness is seeded per rival → deterministic replays.
const BASE_SPEED = 42;      // m/s target on the straight (~150 km/h)
const MIN_SPEED = 18;       // m/s through the tightest corner
const CURV_K = 900;         // speed loss per |curvature|
const LOOKAHEAD = 26;       // m of spline scanned for the binding curvature
const RUBBER = 0.05;        // one-sided: ≤0, brake-side only (DoD ceiling ±5%)
const RUBBER_RANGE = 120;   // m over which the band saturates
const CIV_FOLLOW_A = 6.5;   // m/s² — stopping curve for the civvy car-follow
const CIV_SCAN = 34;        // m — how far ahead a rival reads civvy leaders

// PHYSICS-AI batch: the MOTION-era scripted contact pass (distance gate +
// cooldown + lateral player kick through a setPlayerKick callback) is RETIRED —
// every rival now carries a real dynamic chassis with colliders, so rival↔
// player and rival↔rival contact is the solver's job (stable dynamic-dynamic
// hits; the old kinematic-teleport "car jump" cannot happen to a dynamic
// body). The pace model below is untouched; only the motion substrate moved
// from spline integration to RapierVehicle.

/** Personality → pace + mistake profile (per-rival seeded jitter on top). */
const PERSONALITY: Record<RivalPersonality, { skill: number; errRate: number; errMag: number }> = {
  // Aggressive: fastest personality, but lab-tuned ≤ clean-ideal pace — at
  // 1.045 the top rival beat a mistake-free ideal drive by 0.07-0.13 s on
  // bay/desert/highland (DoD "a clean drive wins" failed; the old
  // uncatchable-feel complaint reborn). Even 1.015 left bay +0.12 / city
  // +0.02 against the clean reference (1.5% ≈ 0.9 s over 58 s outruns the
  // mistake+reaction payback). 1.005 keeps it quickest-per-personality with
  // its high errRate (0.18) paying the difference back.
  aggressive: { skill: 1.005, errRate: 0.18, errMag: 0.1 },
  steady: { skill: 0.99, errRate: 0.10, errMag: 0.07 },      // the reference pace
  erratic: { skill: 0.955, errRate: 0.26, errMag: 0.13 },     // slow, mistake-prone
};

/** An active human mistake (phase 4): scrubs pace for its duration. */
interface Mistake { kind: 'brakeLate' | 'wide'; t: number; mag: number; dir: number }

interface Rival {
  name: string;
  color: number;
  personality: RivalPersonality;
  /** Erratic wobble phase (per-rival offset so the field doesn't pulse in unison). */
  phase: number;
  /** Projected arc position (m) along the spine — re-derived from the chassis
   *  pose every frame (PHYSICS-AI); the director's distance feed reads it. */
  s: number;
  /** Projected signed lateral offset (m) — the measured racing line. */
  lateral: number;
  /** Commanded racing-line offset (m) the pure-pursuit driver aims at. */
  lateralTarget: number;
  /** Measured forward speed (m/s) off the chassis (was integrated). */
  speed: number;
  /** Directed pace for this frame (m/s) — the AI model's output. */
  targetSpeed: number;
  /** Accumulated wheel rotation (rad); baked into the wheel instance matrices. */
  wheelSpin: number;
  finished: boolean;
  // ── phase 4: humanization ──
  rnd: () => number;  // seeded per rival: mistakes + lane changes, replayable
  skill: number;      // pace multiplier (personality × seeded jitter)
  mistake: Mistake | null;
  mistakeCd: number;  // s until the next mistake roll is allowed
  reaction: number;   // launch reaction delay (s) — staggered off the line
  band: number;       // last applied band factor (evidence stats)
  bandPeak: number;   // most-negative band seen this race (DoD proof)
  errors: { t: number; kind: string; mag: number }[]; // logged pace mistakes (DoD)
  // ── PHYSICS-AI: the simulated chassis + driver scratch ──
  veh: RapierVehicle;
  st: AiScratch;
  proj: Projection;   // projection scratch (per-rival: hints persist)
}

// ── parametric car silhouette (realism pass, CARS batch) ────────────────────
// Side profile in (length, height): front at −x, ground at y=0 — the instance
// origin rides the ribbon, so the sill sits at clearance height in geo space.
// THREE body variants assigned per fleet slot (i % VARIANTS.length) so the
// field never reads as clones; every variant spans the same overall length so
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
  // coupe — low roof, fastback tail.
  {
    width: 1.76, beltY: 0.74, roofY: 1.16,
    pts: [[-2.20, 0.30], [-2.15, 0.52], [-1.80, 0.60], [-0.85, 0.74], [-0.08, 1.16],
          [0.80, 1.14], [2.20, 0.74], [2.20, 0.30]],
    ws: [-0.85, 0.74, -0.08, 1.16], rg: [0.80, 1.14, 2.10, 0.80], sideZ: [-0.73, 0.78],
  },
  // wagon — long roof, vertical tailgate.
  {
    width: 1.78, beltY: 0.78, roofY: 1.24,
    pts: [[-2.20, 0.30], [-2.14, 0.56], [-1.90, 0.66], [-1.00, 0.78], [-0.32, 1.24],
          [1.60, 1.24], [2.20, 1.18], [2.20, 0.30]],
    ws: [-1.00, 0.78, -0.32, 1.24], rg: [1.60, 1.24, 2.18, 1.00], sideZ: [-0.88, 1.58],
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

// Variant body/glass geos built once per module (lazy, like the old geos()).
let variantGeos: { body: THREE.BufferGeometry; glass: THREE.BufferGeometry }[] | null = null;
function geos() {
  if (!variantGeos) {
    variantGeos = VARIANTS.map((v) => ({ body: bodyGeoFor(v), glass: glassGeoFor(v) }));
    for (const g of variantGeos) { g.body.userData.shared = true; g.glass.userData.shared = true; }
  }
  return variantGeos;
}

// Shared wheels / trim / lamps: one geometry set for every variant (all
// variants span the same length), so these stay single InstancedMeshes.
const rivalWheelGeo = new THREE.CylinderGeometry(0.33, 0.33, 0.26, 12).rotateZ(Math.PI / 2);
const rivalRimGeo = new THREE.CylinderGeometry(0.19, 0.19, 0.30, 10).rotateZ(Math.PI / 2);
const rivalTrimGeo = (() => {
  const bar = (w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry =>
    new THREE.BoxGeometry(w, h, d).toNonIndexed().translate(x, y, z);
  return mergeGeometries([
    bar(1.70, 0.22, 0.12, 0, 0.40, -2.24), bar(1.70, 0.22, 0.12, 0, 0.40, 2.24),
    bar(1.30, 0.14, 0.10, 0, 0.46, -2.18),
  ], false)!;
})();
// Round 7 lens falloff: baked lensShade per lamp box (centre 1.0 → corners
// 0.75), centred before the per-side translate.
const rivalHeadGeo = (() => {
  const lamp = (sx: number): THREE.BufferGeometry => {
    const g = new THREE.BoxGeometry(0.40, 0.10, 0.10).toNonIndexed();
    bakeBoxLampShade(g, 0.20, 0.05);
    return g.translate(sx * 0.60, 0.48, -2.16);
  };
  return mergeGeometries([lamp(-1), lamp(1)], false)!;
})();
const rivalTailGeo = (() => {
  const lamp = (sx: number): THREE.BufferGeometry => {
    const g = new THREE.BoxGeometry(0.40, 0.10, 0.10).toNonIndexed();
    bakeBoxLampShade(g, 0.20, 0.05);
    return g.translate(sx * 0.60, 0.62, 2.20);
  };
  return mergeGeometries([lamp(-1), lamp(1)], false)!;
})();
const rivalRubberMat = new THREE.MeshStandardMaterial({ color: 0x0e0f12, metalness: 0, roughness: 0.95 });
const rivalRimMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a8, metalness: 0.95, roughness: 0.22, envMapIntensity: 1.1 });
const rivalChromeMat = new THREE.MeshStandardMaterial({ color: 0x84898f, metalness: 1.0, roughness: 0.16, envMapIntensity: 1.2 });
const rivalGlassMat = new THREE.MeshPhysicalMaterial({
  color: 0x0c1220, metalness: 0, roughness: 0.1,
  transparent: true, opacity: 0.72, envMapIntensity: 1.1,
});
// Bloom house rule (threshold pinned 1.0): white lamps ≤0.85 (bright surface,
// no halo), coloured ≤1.1 (faint excess — the night taillight glow).
// Round 5 ("a bit of bloom to ALL cars lights"): the cool-blue head tint is
// coloured under the house rule (threshold pinned 1.0, coloured ≤1.1), so it
// joins the faint-bloom band instead of sitting at the white cap 0.85.
// Bank rivals span TWO pack namings: the clean traffic-style units name their
// merged lens mesh `*_Body_Optics_*` (split by z like the traffic fleet), the
// detailed hero GLBs (Porsche 911 GT3RS) name theirs `headlight_*` /
// `taillight_*`. Additive glow cards stay excluded by isLightMesh.
const RIVAL_LIGHT_HEAD_RE = /optics|headlight/i;
const RIVAL_LIGHT_TAIL_RE = /optics|taillight/i;

// Some bank GLBs (the 991 phong-group export) carry NO light-named buckets at
// all — those variants would ride dark. Fallback: a small bar measured from
// the BODY's own tail face. The face shell must exclude the rear WING: the
// GT3RS export's wing spans y ≈ 0.95-1.25 and overhangs both behind and
// wider than the bumper, so max-z / max-|x| over the whole band picked the
// WING as the "face" and the bar hung off the rear corners as floating red
// slabs (operator crop round 5: "boxes for lights"). Measure instead: band
// verts below the wing line (y ≤ 0.85), face = the dense z-cluster at the
// band's extremity, bar rides that shell's centroid, inboard of its width.
function bodyBarGeo(unit: CarUnit, tail: boolean): THREE.BufferGeometry {
  let zFace = tail ? -Infinity : Infinity;
  const band: number[] = []; // y, |x|, z per band vertex (wing line excluded)
  for (const e of unit.meshes) {
    const pos = e.geo.attributes.position;
    for (let v = 0; v < pos.count; v++) {
      const z = pos.getZ(v);
      if (tail ? z < 1.4 : z > -1.4) continue; // nose/tail band only
      const y = pos.getY(v);
      if (y > 0.85) continue;                  // wing / roof line out
      const x = Math.abs(pos.getX(v));
      if (tail ? z > zFace : z < zFace) zFace = z;
      band.push(y, x, z);
    }
  }
  if (!Number.isFinite(zFace) || band.length === 0) zFace = tail ? 2.2 : -2.2;
  // face shell: band verts within 0.18 m of the extremal face plane, then the
  // LAMP band within it — the lens row sits mid-bumper (y ≈ 0.55-0.8), while
  // the diffuser/exhaust verts below y 0.45 would drag the centroid down into
  // the lower bumper (a red slab at exhaust height still reads as a stray box
  // against the dark bumper, operator crop round 5).
  const yLo = tail ? 0.45 : 0.40;
  let ySum = 0, xMax = 0, n = 0;
  for (let i = 0; i < band.length; i += 3) {
    const z = band[i + 2];
    if (tail ? z < zFace - 0.18 : z > zFace + 0.18) continue;
    if (band[i] < yLo) continue; // diffuser / exhaust row out
    ySum += band[i];
    if (band[i + 1] > xMax) xMax = band[i + 1];
    n++;
  }
  const yC = n > 0 ? ySum / n : (tail ? 0.55 : 0.45);
  const w = THREE.MathUtils.clamp(xMax * 0.5, 0.18, 0.42);
  const cx = Math.max(0.2, xMax - w / 2 - 0.06);
  const cz = (tail ? zFace - 0.05 : zFace + 0.05);
  const box = (sx: number): THREE.BufferGeometry => {
    const g = new THREE.BoxGeometry(w, 0.14, 0.1).toNonIndexed();
    bakeBoxLampShade(g, w / 2, 0.07); // round 7 falloff on the fallback bar
    return g.translate(sx * cx, yC, cz);
  };
  return mergeGeometries([box(-1), box(1)], false)!;
}
const rivalHeadMat = new THREE.MeshStandardMaterial({ color: 0x1a2028, metalness: 0.2, roughness: 0.12, emissive: 0xcfe6ff, emissiveIntensity: 1.05 });
const rivalTailMat = new THREE.MeshStandardMaterial({ color: 0x33060a, metalness: 0.2, roughness: 0.3, emissive: 0xff2233, emissiveIntensity: 1.05 });
for (const g of [rivalWheelGeo, rivalRimGeo, rivalTrimGeo, rivalHeadGeo, rivalTailGeo]) g.userData.shared = true;
for (const m of [rivalRubberMat, rivalRimMat, rivalChromeMat, rivalGlassMat, rivalHeadMat, rivalTailMat]) m.userData.shared = true;
for (const m of [rivalHeadMat, rivalTailMat]) applyLensShade(m);

// Per-frame scratch: matrices/quaternures/vectors reused by place(). Never
// allocate in the render path (house rule).
const _m = new THREE.Matrix4();
const _qBase = new THREE.Quaternion();
const _qSpin = new THREE.Quaternion();
const _qSteer = new THREE.Quaternion();
const _upAxis = new THREE.Vector3(0, 1, 0);
const _p = new THREE.Vector3();
const _off = new THREE.Vector3();
// Jitter-fix scratch: the interpolated render pose (renderPose writes here;
// place() composes every matrix off it — zero per-frame allocation).
const _poseR = new THREE.Vector3();
const _quatR = new THREE.Quaternion();
const _one = new THREE.Vector3(1, 1, 1);
// Rear-lens cull (player-pool light unification): pre-built degenerate matrix
// for a hidden head-lens instance — zero scale collapses the card to a point.
const _mZero = new THREE.Matrix4().makeScale(0, 0, 0);
// Contact-pool scratch (operator 2026-12-14 round 3): unit disc scaled to a
// rival footprint; one Matrix4 + one scale vector, zero per-frame alloc.
// Round 4: widened so the dark margin clears the body for the shallow camera.
const _mShadow = new THREE.Matrix4();
const _shadowScale = new THREE.Vector3(1.5, 1, 2.85);
// Ground shadow under every rival: car-kit texture (slow falloff — the prop
// radial's margin was ≤0.10 alpha and read invisible on lit roads, operator
// round 4 "shadows missing here").
const rivalContactMat = makeCarContactMaterial(0.66);
const _xAxis = new THREE.Vector3(1, 0, 0);
const _col = new THREE.Color();
const WHEEL_OFFSETS: readonly (readonly [number, number])[] =
  [[-0.82, -1.3], [0.82, -1.3], [-0.82, 1.3], [0.82, 1.3]];

export class RivalFleet {
  readonly rivals: Rival[] = [];
  private readonly scene: THREE.Scene;
  private readonly spine: TrackSpine;
  /** Season difficulty multiplier (TDD §6.2): scales target pace + accel. */
  private readonly difficulty: number;
  /** Race clock (s) — timestamps the mistake log. */
  private clock = 0;
  /** First racing frame seen → seed the launch reactions (phase 4). */
  private started = false;
  /** Phase 23: GLB rival templates (porsche / delorean) or null = procedural. */
  private readonly glb: CarUnit[] | null;
  private readonly glbInsts: THREE.InstancedMesh[][] = [];
  /** S25 (D14): GLB spin wheels — one InstancedMesh per (wheel group ×
   *  material) entry per variant (loader-split, geos centred on their axle);
   *  place() composes attitude × steer × spin at the group centre. Same
   *  wiring as the civvy fleet (traffic.ts glbWheels). */
  private readonly glbWheels: ({
    insts: THREE.InstancedMesh[];
    meta: { center: THREE.Vector3; front: boolean; steer: boolean }[];
  } | null)[] = [];
  /** S25 (D14): per-variant spin-rate radius (m); 0.33 fallback = the
   *  procedural rivals' fixed wheel radius. */
  private readonly glbWheelR: number[] = [];
  /** S26 (D15): per-variant chassis shape from the visual mesh bounds at
   *  spawn; undefined = procedural rival → hero default fit. */
  private readonly rivalShapes: (ChassisShape | undefined)[] = [];
  private paintMat: THREE.MeshPhysicalMaterial | null = null;
  /** One body + glass InstancedMesh per body variant (slot i → i % 3). */
  private readonly bodyInsts: THREE.InstancedMesh[] = [];
  private readonly glassInsts: THREE.InstancedMesh[] = [];
  private wheelInst: THREE.InstancedMesh | null = null;
  private rimInst: THREE.InstancedMesh | null = null;
  private trimInst: THREE.InstancedMesh | null = null;
  private headInst: THREE.InstancedMesh | null = null;
  private tailInst: THREE.InstancedMesh | null = null;
  /** One instanced contact disc per rival (both render paths). */
  private shadowInst: THREE.InstancedMesh | null = null;
  /** Round 5: GLB-path emissive lens insts (the model's own Optics triangles,
   *  shaded as lamps — same split the traffic fleet uses) + fleet-owned geos. */
  private readonly glbHeadInsts: (THREE.InstancedMesh | null)[] = [];
  private readonly glbTailInsts: (THREE.InstancedMesh | null)[] = [];
  /** Rear-lens cull: last frame's camera position (update stores it; null =
   *  no camera info → no cull). Structural reference, zero-alloc. */
  private camPos: { x: number; y: number; z: number } | null = null;
  private readonly lampGeos: THREE.BufferGeometry[] = [];
  /** Round 5: real headlight lights — one CONE (spot) per rival at the nose,
   *  gated by the night/twilight mood like the hero's (operator: "add actual
   *  headlights (point lights) to players and opponents"). Cone, not point: an
   *  omnidirectional point light at the nose floods the rival's OWN rear deck
   *  from inside (white body patches in the first night shot). */
  private readonly headLights: THREE.SpotLight[] = [];
  private headPoolInst: THREE.InstancedMesh | null = null;
  private readonly headLightTargets: THREE.Object3D[] = [];
  /** Per-car variant + slot index into that variant's instanced meshes. */
  private readonly variantOf: Uint8Array;
  private readonly slotOf: Int32Array;

  constructor(
    scene: THREE.Scene, physics: PhysicsWorld, spine: TrackSpine, count: number,
    personalities?: RivalPersonality[], difficulty = 1,
  ) {
    this.scene = scene;
    this.spine = spine;
    this.difficulty = difficulty;
    const g = geos();

    // Phase 23: the field draws the operator's GLB rivals (porsche /
    // delorean) when the car bank loaded — one InstancedMesh per material
    // bucket per variant, own liveries, static wheels. No bank: the
    // procedural silhouette variants below (fallback path, untouched).
    const bankRivals = getCarBank()?.rivals ?? null;
    this.glb = bankRivals && bankRivals.length > 0 ? bankRivals : null;
    const nVar = this.glb ? this.glb.length : VARIANTS.length;

    // Slot → variant mapping (deterministic: the field never re-shuffles).
    this.variantOf = new Uint8Array(count);
    this.slotOf = new Int32Array(count);
    const perVariant = new Array<number>(nVar).fill(0);
    for (let i = 0; i < count; i++) {
      this.variantOf[i] = i % nVar;
      this.slotOf[i] = perVariant[this.variantOf[i]]++;
    }
    // S26 (D15): derive each GLB rival's chassis shape from its visual bounds.
    for (let vi = 0; vi < nVar; vi++) {
      const u = this.glb?.[vi];
      if (!u) continue;
      const e = unitExtents(u);
      this.rivalShapes[vi] = chassisShapeFor(e.halfX, e.halfZ);
    }

    // Round 5: one nose-mounted headlight cone per rival (dark + hidden until
    // the mood gate opens; place() rides each chassis pose, target included).
    for (let i = 0; i < count; i++) {
      // Round 6: the layer-1 gate did not gate per object — three.js drops a
      // light whose layers miss the CAMERA's layers (gatherLights tests
      // light.layers vs camera.layers only), so these cones never rendered.
      // Back on layer 0; the neighbour-roof blob is cone geometry's job (the
      // hero rig's converging tight cone covers the same ground).
      const l = new THREE.SpotLight(0xffe9c4, 0, 50, 0.34, 0.35, 1.25);
      l.visible = false;
      const t = new THREE.Object3D();
      // Operator crop 2026-12-14 ("the lights are pointing backward"): a
      // SpotLight aims at its OWN .target, which defaults to a detached
      // Object3D parked at the world origin. Without this link every cone in
      // the field lit toward (0,0,0) instead of the nose-forward target
      // place() drives each frame — far from the origin the 50 m cutoff
      // killed the beam outright, near it the pool landed behind/beside the
      // car. Top-down arrow probe (2026-12-14): aim·travel = −0.99.
      l.target = t;
      this.scene.add(l, t);
      this.headLights.push(l);
      this.headLightTargets.push(t);
    }

    if (this.glb) {
      this.glb.forEach((unit, vi) => {
        const insts: THREE.InstancedMesh[] = [];
        for (const e of unit.meshes) {
          // The model's own light buckets ride the emissive lamp insts below
          // (operator round 5: opponents' cars need lights) — not the pack's
          // dark lens material. Detailed GLBs (the Porsche) name them
          // headlight_*/taillight_*; the clean traffic pack Optics_*. The
          // lens tag (isLightLensNode at bank load) catches lens glass whose
          // MATERIAL name is opaque — the 991 phong export's SG numbers.
          if (e.lens ||
              isLightMesh(e.mat.name, RIVAL_LIGHT_HEAD_RE) ||
              isLightMesh(e.mat.name, RIVAL_LIGHT_TAIL_RE)) continue;
          const inst = new THREE.InstancedMesh(e.geo, e.mat, perVariant[vi]);
          inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          inst.frustumCulled = false; // instances move every frame; bounds go stale
          insts.push(inst);
          scene.add(inst);
        }
        this.glbInsts.push(insts);
        // S25 (D14): spin-wheel insts (same perVariant slot mapping); a
        // model without wheel geometry contributes null.
        const wheels = unit.wheels;
        if (wheels.length === 0) {
          this.glbWheels.push(null);
        } else {
          const wInsts: THREE.InstancedMesh[] = [];
          for (const w of wheels) {
            const inst = new THREE.InstancedMesh(w.geo, w.mat, perVariant[vi]);
            inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
            inst.frustumCulled = false;
            scene.add(inst);
            wInsts.push(inst);
          }
          this.glbWheels.push({
            insts: wInsts,
            meta: wheels.map((w) => ({ center: w.center, front: w.front, steer: w.steer })),
          });
        }
        this.glbWheelR.push(unit.wheelRadius ?? 0.33);
      });
      // Split the model's own Optics mesh head/tail and shade the triangles
      // with the emissive lamp mats — lenses land where the artist put them.
      this.glb.forEach((unit, vi) => {
        const headGeo = splitLightGeo(unit, false, RIVAL_LIGHT_HEAD_RE) ?? bodyBarGeo(unit, false);
        const tailGeo = splitLightGeo(unit, true, RIVAL_LIGHT_TAIL_RE) ?? bodyBarGeo(unit, true);
        this.lampGeos.push(headGeo, tailGeo);
        const mk = (geo: THREE.BufferGeometry, mat: THREE.Material): THREE.InstancedMesh => {
          const inst = new THREE.InstancedMesh(geo, mat, perVariant[vi]);
          inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          inst.frustumCulled = false;
          this.scene.add(inst);
          return inst;
        };
        // NO silhouette-bar fallback on the GLB path: the bar geos live in the
        // procedural silhouette frame (z ≈ 2.2, y ≈ 0.6) and on a detailed
        // GLB body they hang off the tail as floating red slabs (operator crop
        // round 5). A variant without light-named buckets simply rides dark.
        this.glbHeadInsts.push(headGeo ? mk(headGeo, rivalHeadMat) : null);
        this.glbTailInsts.push(tailGeo ? mk(tailGeo, rivalTailMat) : null);
      });
    } else {
      // White base + per-instance colour: one paint material per fleet, the
      // hero's clearcoat language at cheaper spec. Tints capped near-white
      // (heroModel capNearWhite) so sunlit albedo stays under the bloom rule.
      this.paintMat = new THREE.MeshPhysicalMaterial({
        color: 0xffffff, metalness: 0.6, roughness: 0.3,
        clearcoat: 0.8, clearcoatRoughness: 0.1, envMapIntensity: 1.0,
      });
      this.paintMat.userData.shared = false; // fleet-owned; dispose() owns it
      VARIANTS.forEach((_, vi) => {
        const body = new THREE.InstancedMesh(g[vi].body, this.paintMat!, perVariant[vi]);
        const glass = new THREE.InstancedMesh(g[vi].glass, rivalGlassMat, perVariant[vi]);
        for (const inst of [body, glass]) {
          inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          inst.frustumCulled = false; // instances move every frame; bounds go stale
        }
        body.castShadow = true;
        this.bodyInsts.push(body);
        this.glassInsts.push(glass);
      });
      this.wheelInst = new THREE.InstancedMesh(rivalWheelGeo, rivalRubberMat, count * 4);
      this.rimInst = new THREE.InstancedMesh(rivalRimGeo, rivalRimMat, count * 4);
      this.trimInst = new THREE.InstancedMesh(rivalTrimGeo, rivalChromeMat, count);
      this.headInst = new THREE.InstancedMesh(rivalHeadGeo, rivalHeadMat, count);
      this.tailInst = new THREE.InstancedMesh(rivalTailGeo, rivalTailMat, count);
      for (const inst of [this.wheelInst, this.rimInst, this.trimInst, this.headInst, this.tailInst]) {
        inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        inst.frustumCulled = false; // instances move every frame; bounds go stale
      }
      for (let i = 0; i < count; i++) {
        _col.setHex(RIVAL_COLORS[i % RIVAL_COLORS.length]);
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
    }
    // Contact pool on BOTH render paths: one radial disc per rival (the
    // ground shadow the sun map stops casting at dusk/night).
    this.shadowInst = new THREE.InstancedMesh(getContactGeometry(), rivalContactMat, count);
    this.shadowInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.shadowInst.frustumCulled = false; // instances move every frame
    scene.add(this.shadowInst);
    // Head pools: hidden until the mood gate opens them (setLightsOn).
    this.headPoolInst = new THREE.InstancedMesh(getContactGeometry(), rivalHeadPoolMat, count);
    this.headPoolInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.headPoolInst.frustumCulled = false; // instances move every frame
    this.headPoolInst.visible = false;
    scene.add(this.headPoolInst);

    for (let i = 0; i < count; i++) {
      const personality = personalities?.[i % personalities.length] ?? 'steady';
      const rnd = mulberry32(this.spine.def.seed + i * 7919 + 104729);
      this.rivals.push({
        name: RIVAL_NAMES[i % RIVAL_NAMES.length],
        color: RIVAL_COLORS[i % RIVAL_COLORS.length],
        personality,
        phase: i * 2.13,
        s: 0, lateral: 0, lateralTarget: 0, speed: 0, targetSpeed: 0, wheelSpin: 0,
        finished: false,
        rnd,
        // Phase 4: skill capped at 1.0 — the clean-ideal drive is the pace
        // CEILING. Uncapped, jitter could push a rival to 1.020 (lab: bay
        // VIPSER 1.016 won by 0.42 s against a mistake-free reference). With
        // the cap no rival can out-pace a clean drive, so a clean drive wins
        // by at least the rivals' launch-reaction deficit (0.12-0.67 s),
        // whatever the mistake rolls do. Personality still differentiates
        // below the cap (aggressive rides it, erratic sits far under).
        skill: Math.min(1, PERSONALITY[personality].skill * (0.985 + rnd() * 0.03)),
        mistake: null, mistakeCd: 2 + rnd() * 4,
        reaction: 0, band: 0, bandPeak: 0, errors: [],
        // PHYSICS-AI: the rival's simulated chassis (constructed at the spine
        // spawn; reset() stages the grid) + its driver/projection scratch.
        // S26 (D15): per-variant collider hull from the model's visual bounds.
        veh: new RapierVehicle(physics, spine, this.rivalShapes[this.variantOf[i]]),
        st: newAiScratch(),
        proj: newProjection(),
      });
    }
  }

  /** Standing grid (operator goal 2026-12-20: "cars spawn in the same place
   *  ... causing them to jump around"). RIGHT-HAND TRAFFIC (2026-12-14): the
   *  grid lives on the PLAYER's carriageway — the NEGATIVE half of the ribbon
   *  (the spine side vector is the LEFT normal of travel); the positive half
   *  belongs to the oncoming civvy flow. The old evenly-spread row could
   *  (a) stack rivals ON TOP of each other when the band shrank below the
   *  shell width (metropol/minimal: 0.55-1.05 m steps for 1.9 m-wide shells —
   *  the solver ejected them and the field jumped), and (b) park a rival ON
   *  a same-way civvy lane centre (minimal: slot −3.0 == lane −3.0), so the
   *  cruising flow rear-ended/side-swiped the standing grid at GO.
   *  The new grid: candidate laterals are scored by their distance to the
   *  nearest same-way LANE centre (a grid car between lanes reads as a slow
   *  leader the civvy flow queues behind — the 1.4 m same-lane gate — instead
   *  of brushing past it), the best candidates fill row 0 with ≥ SLOT_MIN
   *  separation, and overflow staggers a row BEHIND the line (ROW_GAP). The
   *  player stages on the CENTRE line; the innermost slot keeps the player
   *  shell clear. */
  reset(startArc: number): void {
    const def = this.spine.def;
    const half = def.roadWidth / 2;
    const n = this.rivals.length;
    // Shell + solver clearance: chassis halfX 0.95 per side + margin.
    const SHELL = 0.95;
    const SLOT_MIN = 2 * (SHELL + 0.3);          // 2.5 m — rival-rival centres
    const ROW_GAP = 9;                            // m behind the line per row
    const hi = -(2 * SHELL + 0.3);                // −2.2: player-shell clearance
    const lo = -(half - SHELL - 0.35);            // road-edge clearance
    // Same-way civvy lane centres (negative side = the player's carriageway).
    const perDir = Math.max(1, Math.floor(def.lanes / 2));
    const laneC: number[] = [];
    for (let k = 0; k < perDir; k++) laneC.push(laneOffset(def, 1, k));
    const laneDist = (lat: number): number => {
      let d = Infinity;
      for (const c of laneC) d = Math.min(d, Math.abs(lat - c));
      return d;
    };
    // Candidate slots on a 0.25 m lattice, best lane-clearance first.
    const cands: number[] = [];
    for (let lat = hi; lat >= lo - 1e-6; lat -= 0.25) cands.push(lat);
    cands.sort((a, b) => laneDist(b) - laneDist(a));
    // Greedy rows: row 0 fills with well-separated best candidates; when the
    // row runs out of separation the next rival takes the best slot a ROW_GAP
    // further behind the line (closed spines wrap through sampleAt; open ones
    // clamp at the mouth — the field is ≤ 5 wide, the margin holds).
    const cells: { arc: number; lateral: number }[] = [];
    let row = 0;
    let used: number[] = [];
    for (let i = 0; i < n; i++) {
      let pick = cands.find((lat) => used.every((u) => Math.abs(u - lat) >= SLOT_MIN));
      if (pick === undefined) {
        row++;
        used = [];
        pick = cands[0];
      }
      used.push(pick);
      let arc = startArc - row * ROW_GAP;
      if (!def.closed && arc < 1) arc = 1;
      cells.push({ arc, lateral: pick });
    }
    this.started = false;
    this.clock = 0;
    this.rivals.forEach((r, i) => {
      r.lateral = cells[i].lateral;
      r.lateralTarget = r.lateral;
      r.speed = 0;
      r.targetSpeed = 0;
      r.wheelSpin = 0;
      r.finished = false;
      r.mistake = null;
      r.mistakeCd = 2 + r.rnd() * 4;
      r.reaction = 0;
      r.band = 0;
      r.bandPeak = 0;
      r.errors.length = 0;
      // PHYSICS-AI: stage the chassis on the ribbon at the grid slot; the
      // projection re-derives s/lateral from the placed pose (the director's
      // first feed reads r.s, so it must be exact).
      r.veh.placeAt(cells[i].arc, r.lateral);
      this.project(r);
      this.place(r, i, 1);
    });
    this.flush();
  }

  /** PHYSICS-AI: project the rival's fresh chassis pose onto the spine —
   *  r.s (wrapped arc) + r.lateral (signed) from the chassis translation;
   *  the projection hint carries to the next frame via r.proj.idx. */
  private project(r: Rival): void {
    const t = r.veh.chassis.translation();
    project(this.spine, t.x, t.z, r.proj.idx, r.proj);
    r.s = r.proj.arc;
    r.lateral = r.proj.lateral;
  }

  /** Binding |curvature| over the lookahead window, from the arc position.
   *  Closed spines wrap the window modulo the unique count (the seam is just
   *  another corner); open spines clamp at the last sample. */
  private curvatureAhead(s: number): number {
    const idx = this.arcToIndex(s);
    const closed = this.spine.def.closed;
    const nu = this.spine.uniqueCount;
    const n = this.spine.samples.length;
    let maxK = 0;
    const steps = 5;
    for (let k = 0; k <= steps; k++) {
      const step = Math.round((LOOKAHEAD * k / steps) / this.spine.def.sampleSpacing);
      const i = closed ? ((idx + step) % nu + nu) % nu : Math.min(n - 1, idx + step);
      maxK = Math.max(maxK, Math.abs(this.spine.samples[i].curvature));
    }
    return maxK;
  }

  private arcToIndex(s: number): number {
    const n = this.spine.samples.length;
    return THREE.MathUtils.clamp(Math.round(s / this.spine.def.sampleSpacing), 0, n - 1);
  }

  /** Signed arc distance a→b wrapped to (−L/2, L/2] (closed spines only). */
  private wrapGap(d: number): number {
    const L = this.spine.length;
    if (d <= -L / 2) return d + L;
    if (d > L / 2) return d - L;
    return d;
  }

  update(dt: number, playerArc: number, playerSpeed: number, racing: boolean, player?: TrafficPlayer, civvies?: readonly CivvySnap[],
         cam?: { x: number; y: number; z: number }): void {
    this.camPos = cam ?? null; // rear-lens cull reference (stored, not copied)
    void player;      // PHYSICS-AI: contact is the solver's job now (chassis
    void playerSpeed; // colliders) — the MOTION scripted pass is retired.
    // `civvies` (optional, structural CivvySnap view of the traffic fleet —
    // main.ts passes traffic.civilians straight through) feeds the CIVVY-AWARE
    // avoidance scan below. RemoteFleet's 5-param update stays assignable.
    const n = this.rivals.length;
    const trackLength = this.spine.length;
    const closed = this.spine.def.closed;

    // ── 1. project the fresh chassis poses: this frame's world.step (the
    // player's) already integrated the forces queued last frame, so the
    // arcs/latentials below are solver-fresh. ─────────────────────────────
    for (let i = 0; i < n; i++) this.project(this.rivals[i]);

    if (!racing) {
      // Grid hold: the shared world keeps stepping for the player, so the
      // field must keep its suspension alive — brake, zero steer, sync pose.
      for (let i = 0; i < n; i++) {
        const r = this.rivals[i];
        const c = r.st.ctl;
        c.throttle = 0; c.brake = 1; c.steer = 0; c.handbrake = false;
        r.veh.applyControls(dt, c);
        r.veh.syncSuspension(dt);
        r.veh.postStep(dt);
        // Jitter fix: no matrix writes in the sim pass — render(alpha) owns
        // them at the loop's interpolation alpha (see the method below).
      }
      return;
    }

    if (!this.started) {
      // Phase 4: staggered launch reactions — humans don't all hit GO together.
      this.started = true;
      for (const r of this.rivals) r.reaction = 0.12 + r.rnd() * 0.55;
    }
    this.clock += dt;
    // Racing-line band — RIGHT-HAND TRAFFIC (operator 2026-12-14: "traffic is
    // on the wrong side" + "congestion … much more in avoidance mode"): rivals
    // race the PLAYER's carriageway, the NEGATIVE half of the ribbon (the side
    // vector is the LEFT normal of travel). The positive half belongs to the
    // oncoming civvy flow (lanes at ±W/8, ±3W/8) — a rival wandering across
    // the centre line wedges into oncoming traffic and jams both streams
    // (probe: two of three rivals started on positive stagger slots and
    // welded to the oncoming queue at the line). Band: 3 m off the centre
    // line (the player stages ON it — see reset()) out to 0.9 m inside the
    // road edge; at −1.4 the inner rival brushed the player's shell at GO.
    const half = this.spine.def.roadWidth / 2;
    const latLo = -half + 0.9;
    const latHi = -3.0;

    // ── 2. think: the pace model is unchanged (curvature target, one-sided
    // band, skill, seeded mistakes, wander + stacking avoidance) — it now
    // outputs a directed speed + racing line; the chassis does the moving. ─
    for (let idx = 0; idx < n; idx++) {
      const r = this.rivals[idx];
      if (r.reaction > 0) r.reaction -= dt;
      if (r.finished) continue; // coast-to-a-stop is handled in the drive phase

      // Target speed from the corner ahead, rubber-banded toward the player.
      const k = this.curvatureAhead(r.s);
      let target = THREE.MathUtils.clamp(BASE_SPEED - k * CURV_K, MIN_SPEED, BASE_SPEED);
      // + = rival behind the player. Closed spines measure the SHORT way round
      // the loop, so a rival half a lap ahead reads as behind (and bands).
      const gap = closed ? this.wrapGap(playerArc - r.s) : playerArc - r.s;
      // Phase 4: ONE-SIDED band. Rivals AHEAD of the player hold back
      // (negative band → the field stays catchable — the operator's
      // "impossible to catch" complaint). Rivals behind get NO boost: the
      // old symmetric ±band let a trailing rival run at ~0.99×1.05 ≈
      // clean-pace +5% and out-finish a clean drive (lab: bay/city losses
      // with the band as the only difference). DoD: "a clean drive wins;
      // band ≤ ±5%" — used range [−5%, 0].
      const band = -THREE.MathUtils.clamp(-gap / RUBBER_RANGE, 0, 1) * RUBBER;
      r.band = band;
      if (band < r.bandPeak) r.bandPeak = band;
      target *= r.skill;
      // Personalities (TDD §6.2): erratic adds a deterministic speed wobble
      // and wanders wider (zero-mean sine — averages out to its skill pace).
      if (r.personality === 'erratic') {
        r.phase += dt * 1.9;
        target *= 1 + 0.13 * Math.sin(r.phase * 2.3);
      }

      // Phase 4: mistakes. Cooldown-gated Poisson roll (seeded, replayable);
      // the active mistake scrubs pace for its duration and lands in the
      // evidence log (DoD: "rivals make logged pace mistakes").
      if (r.mistake) {
        const m = r.mistake;
        m.t -= dt;
        if (m.kind === 'brakeLate') {
          // Two phases: carries entry speed too high for 0.4 s (and drifts
          // wide), then pays for it with a correction scrub. A mistake must
          // COST pace (DoD) — the one-phase +mag version was a pure gain
          // (+mag·v·1.2 s ≈ +3.7 m) and let mistake-logged rivals
          // out-finish a clean drive (bay/city/desert/highland lab runs).
          target *= m.t > 1.0 ? 1 + m.mag : 1 - m.mag * 1.6;
          if (m.t <= 1.0 && m.dir !== 0) {
            r.lateralTarget = THREE.MathUtils.clamp(
              r.lateralTarget + m.dir * (1.2 + m.mag * 6), latLo, latHi);
            m.dir = 0; // push once
          }
        }
        if (m.t <= 0) { r.mistake = null; r.mistakeCd = 3 + r.rnd() * 5; }
      } else if ((r.mistakeCd -= dt) <= 0 && r.rnd() < PERSONALITY[r.personality].errRate * dt) {
        const kind = r.rnd() < 0.5 ? 'brakeLate' : 'wide';
        const mag = PERSONALITY[r.personality].errMag * (0.7 + r.rnd() * 0.6);
        r.mistake = {
          kind, mag,
          t: kind === 'brakeLate' ? 1.4 : 1.8,
          dir: kind === 'brakeLate' ? (r.rnd() < 0.5 ? -1 : 1) : 0,
        };
        r.errors.push({ t: +this.clock.toFixed(2), kind, mag: +mag.toFixed(3) });
        if (kind === 'wide') {
          // Drifts wide: pushes the line out, scrubs speed, then the
          // lane-change smoothing below pulls it back. Scrub 0.45→0.85
          // (lab: at 0.45 bay's VIPSER won WITH 7 wide mistakes logged —
          // the scrub was too weak to cost real time).
          const dir = r.rnd() < 0.5 ? -1 : 1;
          r.lateralTarget = THREE.MathUtils.clamp(r.lateralTarget + dir * (1.6 + mag * 8), latLo, latHi);
          target *= 1 - mag * 0.85;
        }
      }

      // PHYSICS-AI stream-window safety: the chunk ring builds −256..+1024 m
      // around the player; a stranded rival drifting past the behind edge
      // would fall through unbuilt road (the old kinematic riders didn't
      // need road under them). Catch-up pace keeps the field inside the
      // window WITHOUT teleporting — the director's distance feed never
      // sees a phantom jump.
      if (gap > 100) target *= 1.5;

      // CIVVY-AWARE avoidance (operator 2026-12-14: "congestion — traffic
      // needs to be much more in avoidance mode - a bit scared"): civvies are
      // REAL chassis with colliders — a rival that cannot see them rear-ends
      // the slow flow / red-light queue and welds itself to it (probe: rival
      // speed 0.1 m/s against a 40.8 target, stopped civvy 4.4 m ahead).
      // Same-flow civvies ahead read as a car-follow leader (stopping curve,
      // 5 m bumper gap) AND, when crawling, as a dodge cue — the scan gate is
      // CIV_SCAN m so a 42 m/s rival sheds speed in ~1.6 s instead of
      // arriving as a bumper. Oncoming (dir −1) civvies are excluded: the
      // latHi band keeps the field a lane apart from their flow. Positions
      // are one frame stale (traffic.update runs after the fleet in main's
      // loop); the gates are metres-wide, so the lag is invisible.
      // The cap is applied AFTER the MIN_SPEED floor below — a pace floor
      // would otherwise launch the rival into the queue at 18 m/s.
      let followCap = Infinity;
      if (civvies) {
        for (let ci = 0; ci < civvies.length; ci++) {
          const o = civvies[ci];
          if (o.dir !== 1) continue;
          const dS = closed ? this.wrapGap(o.s - r.s) : o.s - r.s;
          // 2.6 m gate (was 1.8): a rival WEDGED in a crawling crowd (probe:
          // six same-flow civvies within 9 m at laterals 2.2-5.7 m off — all
          // outside the old gate, none "seen", rival frozen at 0.3 m/s vs a
          // 38 target) must read the whole pack, not just its own line.
          if (dS <= 0 || dS > CIV_SCAN || Math.abs(o.lateral - r.lateral) > 2.6) continue;
          const stop = dS - 5.0;
          followCap = Math.min(followCap, stop > 0
            ? Math.min(o.speed * 0.9 + 2, Math.sqrt(2 * CIV_FOLLOW_A * stop))
            : 0);
          if (o.speed < 8) {
            // Crawling leader → slide aside (away from its line, the same
            // push the rival-stack dodge uses); the band clamp keeps the
            // move on the player's side of the ribbon.
            r.lateralTarget = THREE.MathUtils.clamp(
              r.lateral + (r.lateral <= o.lateral ? -1.8 : 1.8), latLo, latHi);
          }
        }
      }

      r.targetSpeed = THREE.MathUtils.clamp(target * (1 + band) * this.difficulty, MIN_SPEED, BASE_SPEED * 1.15);
      // Far ahead (player parked/stalled): crawl below the MIN_SPEED floor
      // until the player returns — keeps a lapped field near the window's
      // ahead edge instead of lapping into unbuilt road.
      if (gap < -900) r.targetSpeed = Math.max(5, r.targetSpeed * 0.25);
      // Civvy car-follow wins over both floors: a queued field is stopped
      // traffic, not a pace hint.
      if (followCap < r.targetSpeed) r.targetSpeed = followCap;

      // PHYSICS-AI safety net: catch-up pace can't save a genuinely STRANDED
      // rival (wall-pin, spin-out recovery) — past ~180 m behind the player
      // it is drifting toward the ring's −256 m unbuilt edge and would fall
      // through the road. Re-stage it 60 m behind the player instead; the
      // projection re-derives r.s from the placed pose, so the director's
      // distance feed stays honest (a stranded rival loses the place it
      // would have lost anyway).
      if (gap > 180) {
        const restage = closed
          ? ((playerArc - 60) % trackLength + trackLength) % trackLength
          : Math.max(0, playerArc - 60);
        r.veh.placeAt(restage, r.lateral);
        r.proj.idx = this.arcToIndex(restage);
        this.project(r);
      }

      // Forward twin of the stranded net (operator probe 2026-12-14): a rival
      // that outruns the built chunk window while the player sits still ends
      // up on unbuilt road / a chunk seam and FREEZES there (measured: two
      // rivals at +860 m ahead, target 35.5, speed 0, nothing within 10 m —
      // pinned, not queued). Past ~800 m ahead AND slow, re-stage behind the
      // player like the behind case; a legitimately queued rival inside the
      // built window (≤768 m) is never touched.
      const offAhead = closed ? this.wrapGap(r.s - playerArc) : r.s - playerArc;
      if (offAhead > 800 && r.speed < 6) {
        const restage = closed
          ? ((playerArc - 60) % trackLength + trackLength) % trackLength
          : Math.max(0, playerArc - 60);
        r.veh.placeAt(restage, THREE.MathUtils.clamp(r.lateral, latLo, latHi));
        r.proj.idx = this.arcToIndex(restage);
        this.project(r);
      }

      // Gentle lane changes to avoid stacking; bias away from other rivals.
      // Seeded (r.rnd, phase 4) so replays stay deterministic.
      const wander = r.personality === 'aggressive' ? 0.30 : r.personality === 'erratic' ? 0.22 : 0.15;
      const span = r.personality === 'erratic' ? 4.5 : 3.0;
      if (r.rnd() < dt * wander) {
        r.lateralTarget = THREE.MathUtils.clamp(r.lateralTarget + (r.rnd() - 0.5) * span, latLo, latHi);
      }
      for (const o of this.rivals) {
        if (o === r) continue;
        const dS = closed ? this.wrapGap(o.s - r.s) : o.s - r.s;
        if (Math.abs(dS) < 6 && Math.abs(o.lateral - r.lateral) < 1.6) {
          r.lateralTarget = THREE.MathUtils.clamp(
            r.lateral + (r.lateral <= o.lateral ? -1.8 : 1.8), latLo, latHi);
        }
      }

      // Open-track finish: the projected arc reaches the line → finished
      // (the director stops feeding; the drive phase coasts to a stop).
      // Closed circuits wrap in the projection — no park-at-finish.
      if (!closed && r.s >= trackLength - 6) r.finished = true;
    }

    // ── 3. drive: pure pursuit + directed pace → Controls → chassis forces.
    // Runs after the player's world.step: the queued suspension/drive forces
    // land in the NEXT frame's single step (a 16 ms input latency at 60 Hz,
    // invisible in an arcade racer); postStep right after reads the pose the
    // step just integrated. ────────────────────────────────────────────────
    for (let idx = 0; idx < n; idx++) {
      const r = this.rivals[idx];
      let c: Controls;
      if (r.finished || r.reaction > 0) {
        c = r.st.ctl;
        c.throttle = 0;
        c.brake = r.finished ? 0.2 : 1; // finished: coast down; reaction: hold on the tacho
        c.steer = 0;
        c.handbrake = false;
      } else {
        driveAi(this.spine, r.veh, r.st, r.s, r.lateralTarget, r.targetSpeed);
        c = r.st.ctl;
      }
      r.veh.applyControls(dt, c);
      r.veh.syncSuspension(dt);
      r.veh.postStep(dt);
      r.speed = r.veh.forwardSpeed; // measured (evidence + wheel spin)
      // S25 (D14): spin rate = distance / radius — GLB variants ride their
      // own mean wheel radius; the procedural wheels keep their fixed 0.33.
      r.wheelSpin -= (r.speed * dt) / (this.glb ? this.glbWheelR[this.variantOf[idx]] : 0.33);
    }
    // Jitter fix: update() is the SIM pass — instance matrices ride
    // render(alpha) below at the loop's interpolation alpha.
  }

  /** Render-phase pass (main.ts render callback, every frame): compose every
   *  rival's instance matrices from its INTERPOLATED pose (prev→cur across
   *  the last sim step) and upload once. Zero per-frame allocation. */
  render(alpha: number): void {
    const n = this.rivals.length;
    for (let i = 0; i < n; i++) this.place(this.rivals[i], i, alpha);
    this.flush();
  }

  /**
   * Phase-4 DoD evidence: per-rival skill, last applied band factor, and the
   * logged pace mistakes (time / kind / magnitude). Read from the console or
   * the lab after a race — "rivals make logged pace mistakes; a clean drive
   * wins; band ≤ ±5%" is verified against this, not against feel.
   */
  evidence(): { name: string; skill: number; band: number; bandPeak: number;
                errors: { t: number; kind: string; mag: number }[] }[] {
    return this.rivals.map((r) => ({
      name: r.name, skill: +r.skill.toFixed(3), band: +r.band.toFixed(3),
      bandPeak: +r.bandPeak.toFixed(3), errors: r.errors,
    }));
  }

  /** M3 soak probe (metro rebuild): worst |lateral| over the field — the
   *  measured racing line (r.lateral, re-derived from the chassis pose each
   *  update). Rivals must stay on the ribbon: within the drive half-width. */
  maxLateralAbs(): number {
    let m = 0;
    for (const r of this.rivals) m = Math.max(m, Math.abs(r.lateral));
    return m;
  }

  /** Goal batch 10 audit (mirror of TrafficFleet.poolPlacementProbe):
   *  decompose the LIVE head-pool instance matrix against each rival's
   *  chassis pose. `fwd` = the pool centre's offset along the chassis
   *  forward (local −Z nose), `rim` = centre − the ellipse's z radius,
   *  `gap` = rim − the nose (the 4.5 m template's half-length 2.25): a
   *  NEGATIVE gap is the "pool sits under the car" read. Debug hook —
   *  allocates. */
  poolPlacementProbe(): { i: number; name: string; fwd: number; rim: number; gap: number }[] {
    const out: { i: number; name: string; fwd: number; rim: number; gap: number }[] = [];
    if (!this.headPoolInst) return out;
    const pm = new THREE.Matrix4();
    const pp = new THREE.Vector3(), pq = new THREE.Quaternion(), ps = new THREE.Vector3();
    const cp = new THREE.Vector3(), cq = new THREE.Quaternion();
    const fwd = new THREE.Vector3();
    for (let i = 0; i < this.rivals.length; i++) {
      const r = this.rivals[i];
      // The render-pose read at alpha 1 (the current sim pose) — the same
      // hang place() composes from, one frame stale at worst.
      r.veh.renderPose(1, cp, cq);
      this.headPoolInst.getMatrixAt(i, pm);
      pm.decompose(pp, pq, ps);
      fwd.set(0, 0, -1).applyQuaternion(cq);
      const f = pp.clone().sub(cp).dot(fwd);
      out.push({ i, name: r.name, fwd: f, rim: f - ps.z, gap: f - ps.z - 2.25 });
    }
    return out;
  }

  /**
   * PHYSICS-AI: compose rival #idx's instance matrices from its chassis pose.
   * The ground-referenced template hangs rideDrop below the chassis origin
   * (the same hang the hero shell uses — controller.ts applyShellHang), the
   * full chassis quaternion carries the suspension attitude, and the
   * procedural wheels bake attitude × spin at the body offsets. Writes the
   * variant body + glass matrices, the 4 wheel matrices (shared with the
   * rims) and the canonical trim / lamp matrices.
   */
  private place(r: Rival, idx: number, alpha: number): void {
    // Jitter fix (operator 2026-12-15: "jittering traffic and opponents"):
    // compose from the INTERPOLATED render pose — prev→cur across the last
    // sim step at the loop's alpha, the same TDD §1 contract the hero shell
    // rides. The raw 60 Hz chassis pose written from the sim step held still
    // for a frame then jumped at render rates ≠ 60 Hz.
    r.veh.renderPose(alpha, _poseR, _quatR);
    _qBase.copy(_quatR);
    const x = _poseR.x;
    const y = _poseR.y - r.veh.rideDrop;
    const z = _poseR.z;

    // Rear-lens cull (player-pool light unification): the bright front lens
    // card must not bleed through the see-through shell glass when the camera
    // sits behind the car's tail plane — the occlusion artifact behind the
    // "lights are pointing backward" read. Project cam−car onto the chassis
    // forward (local −Z nose); cull when the camera is past the tail plane
    // (rivals are 4.5 m: rear at +2.25 + margin). No camera → never cull.
    let cullHead = false;
    if (this.camPos) {
      _off.set(0, 0, -1).applyQuaternion(_qBase);
      const proj = (this.camPos.x - x) * _off.x + (this.camPos.y - y) * _off.y
        + (this.camPos.z - z) * _off.z;
      cullHead = proj < -2.4;
    }

    _p.set(x, y, z);
    _m.compose(_p, _qBase, _one);
    // Contact disc first: _p/_qBase are still the car's own pose here (the
    // fallback wheel loop below overwrites _p), and the disc tilts with the
    // chassis quaternion so banked corners keep the pool on the surface.
    // Round 4: 0.03 → 0.045 lift so grade tilt can't bury the trailing margin.
    _p.set(x, y + 0.045, z);
    _mShadow.compose(_p, _qBase, _shadowScale);
    this.shadowInst!.setMatrixAt(idx, _mShadow);
    const v = this.variantOf[idx], slot = this.slotOf[idx];
    // Round 5: the nose headlight cone rides the chassis pose (local −Z is
    // front); scratch vectors, zero per-frame alloc. Target sits far ahead and
    // slightly low so the cone lands on the road, past the car's own bodywork.
    const hl = this.headLights[idx];
    if (hl.visible) {
      _off.set(0, 0.5, -2.4).applyQuaternion(_qBase);
      hl.position.set(x + _off.x, y + _off.y, z + _off.z);
      _off.set(0, -0.5, -14).applyQuaternion(_qBase);
      const lt = this.headLightTargets[idx];
      lt.position.set(x + _off.x, y + _off.y, z + _off.z);
      // Ground pool ahead of the nose: same flat-to-chassis hang as the
      // contact disc so banked corners keep the pool on the surface.
      // Goal batch 10 audit: the pool's trailing rim (centre − z-radius =
      // 5.4 − 3.0 = 2.4) must clear the 2.25 m nose — the old hang (4.2 ×
      // 3.0) rode the rim 1.05 m OVER the front bodywork. Scale unchanged;
      // the bright core (r ≤ 0.35 → 4.35..6.45) keeps the throw ahead of
      // the nose.
      if (this.headPoolInst) {
        _off.set(0, 0.08, -5.4).applyQuaternion(_qBase);
        _p.set(x + _off.x, y + _off.y, z + _off.z);
        _mShadow.compose(_p, _qBase, _headPoolScale);
        this.headPoolInst.setMatrixAt(idx, _mShadow);
      }
    }
    if (this.glb) {
      // GLB rivals: every material bucket shares the one car matrix, lamp
      // lenses included (the model's own Optics triangles, emissive-shaded).
      for (const inst of this.glbInsts[v]) inst.setMatrixAt(slot, _m);
      // S25 (D14): wheels ride the loader-split insts — attitude × steer ×
      // spin at each group's axle centre (mirrors the procedural loop below;
      // front groups yaw with the controller, merged axle pairs spin-only).
      const gw = this.glbWheels[v];
      if (gw) {
        _qSpin.setFromAxisAngle(_xAxis, r.wheelSpin);
        for (let wI = 0; wI < gw.insts.length; wI++) {
          const meta = gw.meta[wI];
          const steer = meta.front && meta.steer
            ? (r.veh.controller.wheelSteering(0) ?? 0)
            : 0;
          _qSteer.setFromAxisAngle(_upAxis, steer);
          _qSteer.multiply(_qSpin).premultiply(_qBase);
          _off.copy(meta.center).applyQuaternion(_qBase);
          _p.set(x + _off.x, y + _off.y, z + _off.z);
          _m.compose(_p, _qSteer, _one);
          gw.insts[wI].setMatrixAt(slot, _m);
        }
        // _m/_p were the wheel scratch — restore the car matrix for the lens
        // writes below.
        _p.set(x, y, z);
        _m.compose(_p, _qBase, _one);
      }
      this.glbHeadInsts[v]?.setMatrixAt(slot, cullHead ? _mZero : _m);
      this.glbTailInsts[v]?.setMatrixAt(slot, _m);
      return;
    }
    this.bodyInsts[v].setMatrixAt(slot, _m);
    this.glassInsts[v].setMatrixAt(slot, _m);
    this.trimInst!.setMatrixAt(idx, _m);
    this.headInst!.setMatrixAt(idx, cullHead ? _mZero : _m);
    this.tailInst!.setMatrixAt(idx, _m);

    _qSpin.setFromAxisAngle(_xAxis, r.wheelSpin);
    for (let w = 0; w < 4; w++) {
      const [wx, wz] = WHEEL_OFFSETS[w];
      _off.set(wx, 0.33, wz).applyQuaternion(_qBase);
      _p.set(x + _off.x, y + _off.y, z + _off.z);
      // Operator 2026-12-14 ("wheels are not turning"): spin-only baking left
      // the fronts dead straight through corners. Hero-rig composition order:
      // attitude × steer (local Y) × spin (turned axle X); w<2 = front axle.
      _qSteer.setFromAxisAngle(
        _upAxis, w < 2 ? (r.veh.controller.wheelSteering(w) ?? 0) : 0,
      );
      _qSteer.multiply(_qSpin).premultiply(_qBase);
      _m.compose(_p, _qSteer, _one);
      this.wheelInst!.setMatrixAt(idx * 4 + w, _m);
      this.rimInst!.setMatrixAt(idx * 4 + w, _m);
    }
  }

  /** Upload this frame's instance matrices once, after all writes. */
  private flush(): void {
    for (const insts of this.glbInsts) for (const m of insts) m.instanceMatrix.needsUpdate = true;
    for (const gw of this.glbWheels) if (gw) for (const m of gw.insts) m.instanceMatrix.needsUpdate = true;
    for (const inst of this.bodyInsts) inst.instanceMatrix.needsUpdate = true;
    for (const inst of this.glassInsts) inst.instanceMatrix.needsUpdate = true;
    if (this.wheelInst) this.wheelInst.instanceMatrix.needsUpdate = true;
    if (this.rimInst) this.rimInst.instanceMatrix.needsUpdate = true;
    if (this.trimInst) this.trimInst.instanceMatrix.needsUpdate = true;
    if (this.headInst) this.headInst.instanceMatrix.needsUpdate = true;
    if (this.tailInst) this.tailInst.instanceMatrix.needsUpdate = true;
    for (const inst of this.glbHeadInsts) if (inst) inst.instanceMatrix.needsUpdate = true;
    for (const inst of this.glbTailInsts) if (inst) inst.instanceMatrix.needsUpdate = true;
    if (this.shadowInst) this.shadowInst.instanceMatrix.needsUpdate = true;
    if (this.headPoolInst) this.headPoolInst.instanceMatrix.needsUpdate = true;
  }

  /** Round 5 mood gate (operator: headlights on players + opponents): the nose
   *  point lights follow the same night/twilight gate as the hero's lamps, and
   *  the ground pools open with them. */
  setLightsOn(on: boolean): void {
    for (const l of this.headLights) { l.visible = on; l.intensity = on ? 90 : 0; }
    if (this.headPoolInst) this.headPoolInst.visible = on;
  }

  /** S25 (D14) contract probe: per-rival wheel state (debug hook — allocates,
   *  never per-frame). Same shape as TrafficFleet.wheelSpinProbe. */
  wheelSpinProbe(): { spin: number; speed: number; radius: number }[] {
    return this.rivals.map((r, i) => ({
      spin: r.wheelSpin, speed: r.speed,
      radius: this.glb ? (this.glbWheelR[this.variantOf[i]] ?? 0.33) : 0.33,
    }));
  }

  dispose(): void {
    // PHYSICS-AI: the rival chassis + vehicle controllers leave the shared
    // world (the player's vehicle lives on — app lifetime).
    for (const r of this.rivals) r.veh.dispose();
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
    for (const inst of this.glbHeadInsts) if (inst) { this.scene.remove(inst); inst.dispose(); }
    for (const inst of this.glbTailInsts) if (inst) { this.scene.remove(inst); inst.dispose(); }
    this.glbHeadInsts.length = 0;
    this.glbTailInsts.length = 0;
    for (const g of this.lampGeos) g.dispose(); // fleet-owned split lens geos
    this.lampGeos.length = 0;
    for (const l of this.headLights) this.scene.remove(l);
    if (this.headPoolInst) { this.scene.remove(this.headPoolInst); this.headPoolInst.dispose(); this.headPoolInst = null; }
    for (const t of this.headLightTargets) this.scene.remove(t);
    this.headLights.length = 0;
    this.headLightTargets.length = 0;
    const all = [...this.bodyInsts, ...this.glassInsts];
    for (const inst of [this.wheelInst, this.rimInst, this.trimInst, this.headInst, this.tailInst, this.shadowInst]) {
      if (inst) all.push(inst);
    }
    if (all.length) {
      this.scene.remove(...all);
      for (const inst of all) inst.dispose();
    }
    this.paintMat?.dispose(); // fleet-owned; geo + shared materials are module-level
    this.rivals.length = 0;
  }
}
