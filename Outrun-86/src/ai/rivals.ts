import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { RibbonFrame, TrackSpine } from '../world/track';
import { mulberry32 } from '../world/terrain';
import type { TrafficPlayer } from './traffic';
import { getCarBank, type CarUnit } from '../cars/glbCars';

// TDD §5.2 / §6 — Quick Race AI rivals. Kinematic cars that ride the spline at
// a curvature-scaled target speed with ±rubber-banding toward the player, so a
// solo race stays close without physics cheats. No rigid bodies: rivals are
// visual + progress-only (the race director orders them by distance), which
// keeps the sim stable and the draw cost tiny. A soft lateral separation keeps
// them from stacking on the same line.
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
// line — arc positions wrap modulo trackLength, the rubber-band gap and the
// stacking probe wrap the short way round the loop, and the curvature
// lookahead wraps modulo the unique sample count (the seam is just another
// corner). Grid stagger and racing-line clamps derive from roadWidth/2
// (fractions of the old 12 m ribbon's half-width), never hardcoded metres.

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
const BASE_SPEED = 46;      // m/s target on the straight (~165 km/h)
const MIN_SPEED = 20;       // m/s through the tightest corner
const CURV_K = 900;         // speed loss per |curvature|
const LOOKAHEAD = 26;       // m of spline scanned for the binding curvature
const ACCEL = 14;           // m/s² toward target
const RUBBER = 0.05;        // one-sided: ≤0, brake-side only (DoD ceiling ±5%)
const RUBBER_RANGE = 120;   // m over which the band saturates

// MOTION batch (operator: "all traffic and opponents are moving in a very
// unnatural fashion, and drive through everything including the players
// car"): rivals had ZERO contact code — pure ghosts the player (and the
// player's chassis) drove straight through. Mirroring traffic's phase-21
// contact pass: a world-space distance gate (3.6 m between centres — rivals
// and the player are both ~4.4 m long, so the gate fires at first shell
// contact), a 1.2 s per-rival cooldown, and a lateral-only player kick
// (0.6 m/s-equivalent — gentler than the police PIT's 1.8; y stays 0, never
// vertical). RivalFleet is built WITHOUT the chassis (main.ts /
// championship.makeFleet pass no vehicle), so the kick goes through a
// callback QuickRace registers via setPlayerKick; the fleet computes the
// contact normal, the owner converts it into the impulse. CAR_MASS matches
// traffic/police (same chassis).
const RIVAL_BUMP_DIST = 3.6;       // m between car centres
const RIVAL_BUMP_CD = 1.2;         // s between bumps per rival
export const RIVAL_BUMP_LAT = 0.6; // lateral kick, m/s-equivalent (QuickRace applies it)
export const CAR_MASS = 1400;      // kg — the dynamic chassis mass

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
  s: number;          // arc position (m) along the spine
  lateral: number;    // signed racing-line offset (m)
  lateralTarget: number;
  speed: number;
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
const rivalHeadGeo = (() => {
  const lamp = (sx: number): THREE.BufferGeometry =>
    new THREE.BoxGeometry(0.40, 0.10, 0.10).toNonIndexed().translate(sx * 0.60, 0.48, -2.16);
  return mergeGeometries([lamp(-1), lamp(1)], false)!;
})();
const rivalTailGeo = (() => {
  const lamp = (sx: number): THREE.BufferGeometry =>
    new THREE.BoxGeometry(0.40, 0.10, 0.10).toNonIndexed().translate(sx * 0.60, 0.62, 2.20);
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
const rivalHeadMat = new THREE.MeshStandardMaterial({ color: 0x1a2028, metalness: 0.2, roughness: 0.12, emissive: 0xcfe6ff, emissiveIntensity: 0.85 });
const rivalTailMat = new THREE.MeshStandardMaterial({ color: 0x33060a, metalness: 0.2, roughness: 0.3, emissive: 0xff2233, emissiveIntensity: 1.05 });
for (const g of [rivalWheelGeo, rivalRimGeo, rivalTrimGeo, rivalHeadGeo, rivalTailGeo]) g.userData.shared = true;
for (const m of [rivalRubberMat, rivalRimMat, rivalChromeMat, rivalGlassMat, rivalHeadMat, rivalTailMat]) m.userData.shared = true;

// Per-frame scratch: matrices/quaternures/vectors reused by place(). Never
// allocate in the render path (house rule).
const _m = new THREE.Matrix4();
const _qBase = new THREE.Quaternion();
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
  private paintMat: THREE.MeshPhysicalMaterial | null = null;
  /** One body + glass InstancedMesh per body variant (slot i → i % 3). */
  private readonly bodyInsts: THREE.InstancedMesh[] = [];
  private readonly glassInsts: THREE.InstancedMesh[] = [];
  private wheelInst: THREE.InstancedMesh | null = null;
  private rimInst: THREE.InstancedMesh | null = null;
  private trimInst: THREE.InstancedMesh | null = null;
  private headInst: THREE.InstancedMesh | null = null;
  private tailInst: THREE.InstancedMesh | null = null;
  /** Per-car variant + slot index into that variant's instanced meshes. */
  private readonly variantOf: Uint8Array;
  private readonly slotOf: Int32Array;
  /** MOTION contact state, allocated once per fleet (mirrors traffic): rival
   *  world positions (place() writes them every frame) + per-rival bump
   *  cooldowns. */
  private rivalPos: Float32Array;
  private bumpCd: Float32Array;
  /** QuickRace registers the horizontal player-kick callback here (RivalFleet
   *  is built without the chassis); null = no owner, the rival-side reaction
   *  still runs. */
  private playerKick: ((nx: number, nz: number) => void) | null = null;

  constructor(
    scene: THREE.Scene, spine: TrackSpine, count: number,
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

    if (this.glb) {
      this.glb.forEach((unit, vi) => {
        const insts: THREE.InstancedMesh[] = [];
        for (const e of unit.meshes) {
          const inst = new THREE.InstancedMesh(e.geo, e.mat, perVariant[vi]);
          inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          inst.frustumCulled = false; // instances move every frame; bounds go stale
          insts.push(inst);
          scene.add(inst);
        }
        this.glbInsts.push(insts);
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

    // MOTION contact state (mirrors traffic's civPos/bumpCd allocation).
    this.rivalPos = new Float32Array(count * 3);
    this.bumpCd = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const personality = personalities?.[i % personalities.length] ?? 'steady';
      const rnd = mulberry32(this.spine.def.seed + i * 7919 + 104729);
      this.rivals.push({
        name: RIVAL_NAMES[i % RIVAL_NAMES.length],
        color: RIVAL_COLORS[i % RIVAL_COLORS.length],
        personality,
        phase: i * 2.13,
        s: 0, lateral: 0, lateralTarget: 0, speed: 0, wheelSpin: 0,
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
      });
    }
  }

  /** Standing grid: everyone on the start line, lateral stagger (fair sprint).
   *  Stagger fractions of roadWidth/2 — the old hardcoded metres ([2.6, −2.6,
   *  4.8, −4.8, 6.0] on the 12 m ribbon) scale with the wider circuits. */
  reset(startArc: number): void {
    const half = this.spine.def.roadWidth / 2;
    const stagger = [0.43 * half, -0.43 * half, 0.8 * half, -0.8 * half, 1.0 * half];
    this.started = false;
    this.clock = 0;
    this.bumpCd.fill(0); // MOTION: fresh race, fresh contact cooldowns
    this.rivals.forEach((r, i) => {
      r.s = startArc;
      r.lateral = stagger[i % stagger.length];
      r.lateralTarget = r.lateral;
      r.speed = 0;
      r.wheelSpin = 0;
      r.finished = false;
      r.mistake = null;
      r.mistakeCd = 2 + r.rnd() * 4;
      r.reaction = 0;
      r.band = 0;
      r.bandPeak = 0;
      r.errors.length = 0;
      this.place(r, i);
    });
    this.flush();
  }

  /** MOTION: QuickRace lends its chassis to the contact pass — the fleet
   *  computes the contact normal (rival → player, XZ), the owner converts it
   *  into the impulse on the dynamic chassis. */
  setPlayerKick(kick: (nx: number, nz: number) => void): void {
    this.playerKick = kick;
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

  update(dt: number, playerArc: number, playerSpeed: number, racing: boolean, player?: TrafficPlayer): void {
    if (!racing) return; // standing grid until GO (reset() already placed us)
    if (!this.started) {
      // Phase 4: staggered launch reactions — humans don't all hit GO together.
      this.started = true;
      for (const r of this.rivals) r.reaction = 0.12 + r.rnd() * 0.55;
    }
    this.clock += dt;
    const trackLength = this.spine.length;
    const closed = this.spine.def.closed;
    // Racing-line clamps as fractions of roadWidth/2 (the old ±3.4/±3.6 m
    // were the 12 m ribbon's numbers; 0.567/0.6 scale them onto 16–18 m).
    const softClamp = (this.spine.def.roadWidth / 2) * 0.567;
    const hardClamp = (this.spine.def.roadWidth / 2) * 0.6;
    const accel = ACCEL * this.difficulty;
    for (let idx = 0; idx < this.rivals.length; idx++) {
      const r = this.rivals[idx];
      // MOTION: tick the contact cooldown on every path (finished / launch-
      // reaction rivals included — the gate must expire even while they sit).
      if (this.bumpCd[idx] > 0) this.bumpCd[idx] -= dt;
      if (r.finished) { r.speed *= 0.96; r.s = Math.min(trackLength, r.s + r.speed * dt); this.place(r, idx); continue; }

      // Phase 4: launch-reaction countdown — the rival sits on the tacho.
      if (r.reaction > 0) { r.reaction -= dt; this.place(r, idx); continue; }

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
              r.lateralTarget + m.dir * (1.2 + m.mag * 6), -hardClamp, hardClamp);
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
          r.lateralTarget = THREE.MathUtils.clamp(r.lateralTarget + dir * (1.6 + mag * 8), -hardClamp, hardClamp);
          target *= 1 - mag * 0.85;
        }
      }

      target = THREE.MathUtils.clamp(target * (1 + band) * this.difficulty, MIN_SPEED, BASE_SPEED * 1.15);
      // A rival well ahead eases so the pack bunches; one behind presses.
      r.speed += THREE.MathUtils.clamp(target - r.speed, -accel * dt, accel * dt);
      r.s += r.speed * dt;

      // Gentle lane changes to avoid stacking; bias away from other rivals.
      // Seeded (r.rnd, phase 4) so replays stay deterministic.
      const wander = r.personality === 'aggressive' ? 0.30 : r.personality === 'erratic' ? 0.22 : 0.15;
      const span = r.personality === 'erratic' ? 4.5 : 3.0;
      if (r.rnd() < dt * wander) {
        r.lateralTarget = THREE.MathUtils.clamp(r.lateralTarget + (r.rnd() - 0.5) * span, -softClamp, softClamp);
      }
      for (const o of this.rivals) {
        if (o === r) continue;
        const dS = closed ? this.wrapGap(o.s - r.s) : o.s - r.s;
        if (Math.abs(dS) < 6 && Math.abs(o.lateral - r.lateral) < 1.6) {
          r.lateralTarget = THREE.MathUtils.clamp(
            r.lateral + (r.lateral <= o.lateral ? -1.8 : 1.8), -hardClamp, hardClamp);
        }
      }
      r.lateral += THREE.MathUtils.clamp(r.lateralTarget - r.lateral, -2.2 * dt, 2.2 * dt);

      if (closed) {
        // Lap circuit: no park-at-finish — the arc wraps and the race director
        // accrues laps from total distance (race.ts).
        r.s %= trackLength;
        if (r.s < 0) r.s += trackLength;
      } else if (r.s >= trackLength - 6) { r.finished = true; r.s = trackLength - 6; }
      r.wheelSpin -= (r.speed * dt) / 0.33;
      this.place(r, idx);
    }
    // MOTION: player contact pass (world-space distance, cooldown-gated) —
    // mirrors traffic's pass so rivals stop driving through the player.
    if (player) this.contactPass(player);
    this.flush();
    void playerSpeed;
  }

  /** MOTION: one cooldown-gated bump per rival — mirrors traffic's contact
   *  pass. The player gets a lateral-only kick through the callback QuickRace
   *  registered (the fleet has no chassis of its own); the rival scrubs 40 %
   *  of its speed and is nudged off the player's line, clamped to the ribbon
   *  (the update()'s hardClamp). Zero-alloc: plain number maths over the
   *  preallocated rivalPos / bumpCd. */
  private contactPass(player: TrafficPlayer): void {
    const px = player.pos.x, pz = player.pos.z;
    const half = (this.spine.def.roadWidth / 2) * 0.6;
    for (let i = 0; i < this.rivals.length; i++) {
      if (this.bumpCd[i] > 0) continue;
      const dx = px - this.rivalPos[i * 3];
      const dz = pz - this.rivalPos[i * 3 + 2];
      const d2 = dx * dx + dz * dz;
      if (d2 > RIVAL_BUMP_DIST * RIVAL_BUMP_DIST || d2 < 1e-6) continue;
      this.bumpCd[i] = RIVAL_BUMP_CD;
      const r = this.rivals[i];
      const d = Math.sqrt(d2);
      const nx = dx / d, nz = dz / d;            // rival → player, XZ
      this.playerKick?.(nx, nz);
      r.speed *= 0.6;
      // Nudge the rival away from the player's line, kept on the ribbon.
      // lateralTarget moves with it so the lane-change smoothing doesn't
      // cancel the whole reaction between two frames.
      const away = Math.sign(r.lateral - player.lateral) || 1;
      r.lateral = THREE.MathUtils.clamp(r.lateral + away * 0.45, -half, half);
      r.lateralTarget = THREE.MathUtils.clamp(r.lateralTarget + away * 0.45, -half, half);
    }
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

  /**
   * Snap rival #idx onto the banked ribbon at its arc + lateral, writing the
   * variant body + glass matrices, the 4 wheel matrices (yaw × spin, shared
   * with the rims) and the canonical trim / lamp matrices.
   */
  private place(r: Rival, idx: number): void {
    // MOTION fix (operator: "stop motion and jumping/jagged/glitching choppy
    // movements"): the old samples[arcToIndex(r.s)] snapped every rival to an
    // integer sample each frame — a whole-sample hop at racing speed.
    // sampleAt() interpolates the enclosing samples continuously (closed
    // spines wrap across the seam internally); arcToIndex stays for
    // curvatureAhead's index math.
    this.spine.sampleAt(r.s, _frame);
    const x = _frame.x + _frame.sx * r.lateral;
    const z = _frame.z + _frame.sz * r.lateral;
    const y = 0.02 + Math.sin(_frame.bank) * r.lateral;
    // MOTION: the contact pass reads world positions from here (no
    // re-derivation); place() runs for every rival every frame.
    this.rivalPos[idx * 3] = x;
    this.rivalPos[idx * 3 + 1] = y;
    this.rivalPos[idx * 3 + 2] = z;
    _qBase.setFromAxisAngle(_up, Math.atan2(-_frame.tx, -_frame.tz));

    _p.set(x, y, z);
    _m.compose(_p, _qBase, _one);
    const v = this.variantOf[idx], slot = this.slotOf[idx];
    if (this.glb) {
      // GLB rivals: every material bucket shares the one car matrix.
      for (const inst of this.glbInsts[v]) inst.setMatrixAt(slot, _m);
      return;
    }
    this.bodyInsts[v].setMatrixAt(slot, _m);
    this.glassInsts[v].setMatrixAt(slot, _m);
    this.trimInst!.setMatrixAt(idx, _m);
    this.headInst!.setMatrixAt(idx, _m);
    this.tailInst!.setMatrixAt(idx, _m);

    _qSpin.setFromAxisAngle(_xAxis, r.wheelSpin);
    _qSpin.premultiply(_qBase); // yaw, then spin about the (yawed) axle
    for (let w = 0; w < 4; w++) {
      const [wx, wz] = WHEEL_OFFSETS[w];
      _off.set(wx, 0.33, wz).applyQuaternion(_qBase);
      _p.set(x + _off.x, y + _off.y, z + _off.z);
      _m.compose(_p, _qSpin, _one);
      this.wheelInst!.setMatrixAt(idx * 4 + w, _m);
      this.rimInst!.setMatrixAt(idx * 4 + w, _m);
    }
  }

  /** Upload this frame's instance matrices once, after all writes. */
  private flush(): void {
    for (const insts of this.glbInsts) for (const m of insts) m.instanceMatrix.needsUpdate = true;
    for (const inst of this.bodyInsts) inst.instanceMatrix.needsUpdate = true;
    for (const inst of this.glassInsts) inst.instanceMatrix.needsUpdate = true;
    if (this.wheelInst) this.wheelInst.instanceMatrix.needsUpdate = true;
    if (this.rimInst) this.rimInst.instanceMatrix.needsUpdate = true;
    if (this.trimInst) this.trimInst.instanceMatrix.needsUpdate = true;
    if (this.headInst) this.headInst.instanceMatrix.needsUpdate = true;
    if (this.tailInst) this.tailInst.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    for (const insts of this.glbInsts) {
      for (const inst of insts) { this.scene.remove(inst); inst.dispose(); }
    }
    this.glbInsts.length = 0;
    const all = [...this.bodyInsts, ...this.glassInsts];
    for (const inst of [this.wheelInst, this.rimInst, this.trimInst, this.headInst, this.tailInst]) {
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
