import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Input } from '../core/input';
import type { RapierVehicle } from '../physics/vehicle';
import { KNOBS } from '../physics/vehicle';
import {
  getContactGeometry, makeCarContactMaterial, getCarShadowTexture, makeHeadPoolMaterial,
} from '../world/lightPool';
import { applyLensShade, bakeBoxLampShade } from '../render/lensShade';

// Contact shadow pool (operator 2026-12-14 round 3): lightPool's shared kit
// at module level — never per car. S26e: the hero rides the FLEET's car
// footprint material (round-4 texture, 0.66) instead of the old prop radial
// at 0.62 — the most-looked-at car in the game had the worst, most stamped
// pool ("improve shadow under the cars ...").
const carContactMat = makeCarContactMaterial(0.66);
import {
  loadHeroCar, loadHeroCarGeneric, paintRoughnessTexture, capNearWhite,
  LIVERY_SPECS, HERO_LIVERY_ORDER, HERO_CAR_URLS, type HeroCarId, type HeroCar,
  type HeroExtras, type HeroLivery, type HeroLiveryId,
} from './heroModel';
import { registerCarPaint } from './carFill';

// Car facade: input → controls → Rapier vehicle, plus the visual shell.
// Week 1's kinematic arcade placeholder is gone; the physics now lives behind
// physics/vehicle.ts (TDD §5.1). This class owns the meshes and the wheel
// transforms read back from the vehicle controller each render frame.
//
// Realism pass (CARS batch) — animation read, no physics changes:
//   • front-wheel steer: already physics-driven (vc.wheelSteering on the front
//     pair) — kept EXACTLY as-is; spin likewise (mesh.rotation.x).
//   • body pitch/roll from accel/steer: kept, clamp tightened to ±3°.
//   • per-wheel suspension compression: already raycast-length driven
//     (vc.wheelSuspensionLength) — kept; the physics relaxation (9/s) damps it.
//   • brake-disc heat: NEW — rim-material emissive ramps with brake input,
//     decays slower; one scalar + one uniform write per frame, zero allocs.
//   • wiper/rain beads: skipped (no wipers on this car).
// All per-frame code stays allocation-free (preallocated quats/vectors only).
//
// Livery system (Phase 21 CARS batch) — operator brief: "instead of pastel
// pee-mustard, maybe metallic, reflective paints for example: all red paint
// job with black spoiler and details - and a dark gray metallic reflective
// and a carbon spoiler - white+blue." Three curated schemes live in
// heroModel.ts (LIVERY_SPECS); this class owns the facade:
//   • car.setLivery(id) / car.cycleLivery() / car.livery — INTEGRATOR wires
//     the cycle key in main.ts (this batch does not touch main.ts).
//   • Restyle is in-place material mutation, on demand only — zero per-frame
//     allocation, no GLB reload per livery (see heroModel.ts).
//
// INTEGRATOR CONTRACT (main.ts):
//   • car.setLightsOn(bool) — night/dusk moods (night, twilight; sunset opt.).
//   • car.setExhaustHeat(0..1) — optional per-frame from throttle/engine load.
//   • scene reflections: see cars/environment.ts (applyEnvironment on track
//     load / mood change; the hero paint's envMapIntensity 1.2 needs it).
//
// DRAW-CALL TABLE (procedural fallback): 15 → 18 (+3: merged aero kit, merged
// exhaust tips, hood scoop; wheels stay 4×2 = tyre+rim). GLB hero path: see
// heroModel.ts (+10).
const STEER_IN = 4.5; // steering-input smoothing (1/s); return-to-centre is faster
// Realism pass clamp: visual attitude stays within ±3° — enough read, never
// a "tilted toy" silhouette.
const MAX_ROLL = 0.0524;  // rad (~3°) — body lean at the friction limit
const MAX_PITCH = 0.0524; // rad (~3°) — dive/squat at the friction limit

const UP = new THREE.Vector3(0, 1, 0);
const FORWARD_LOCAL = new THREE.Vector3(0, 0, -1);
const AXIS_Z = new THREE.Vector3(0, 0, 1); // roll axis (car's longitudinal)
const AXIS_X = new THREE.Vector3(1, 0, 0); // pitch axis

// Phase 8 fallback wheel material: vertex-coloured baked wheels — used only
// when the GLB's wheel prims can't be split into tyre+rim by luminance.
const heroWheelMat = new THREE.MeshStandardMaterial({
  vertexColors: true, roughness: 0.95, metalness: 0.05,
});
heroWheelMat.userData.shared = true;

// Realism pass: shared rubber for split tyres (GLB + procedural wheels).
const heroTyreMat = new THREE.MeshStandardMaterial({
  color: 0x101114, metalness: 0, roughness: 0.95,
});
heroTyreMat.userData.shared = true;

// Wheel-definition pass (operator follow-up: "the wheels ... are all messed
// up" — near-black rims vanished into the tyre at chase distance): the rim
// material (Car.rimMat, per-instance for the brake-heat glow) multiplies the
// GLB's baked per-prim vertex colours (bright disc face vs dark barrel/
// spokes) by the livery rim tint, so the wheel reads as hub + spokes + face
// at distance. Procedural rims carry an all-white vertex colour
// (buildRimGeo) so the tint stays uniform there.

// Realism pass: procedural rim — face disc + hub + 6 spoke ridges per face,
// axle along X, proud of the tyre so the metal reads from both flanks.
// Shared geometry; the per-instance rim material carries brake heat.
function buildRimGeo(): THREE.BufferGeometry {
  const r = KNOBS.radius;
  const w = 0.26; // tyre width
  const parts: THREE.BufferGeometry[] = [
    new THREE.CylinderGeometry(r * 0.72, r * 0.72, w + 0.03, 14).rotateZ(Math.PI / 2),
    new THREE.CylinderGeometry(r * 0.18, r * 0.18, w + 0.07, 10).rotateZ(Math.PI / 2),
  ];
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    for (const side of [-1, 1]) {
      const ridge = new THREE.BoxGeometry(0.02, r * 0.52, 0.05);
      ridge.translate(0, r * 0.42, 0);
      ridge.rotateX(a);
      ridge.translate(side * (w / 2 + 0.02), 0, 0);
      parts.push(ridge);
    }
  }
  const geo = mergeGeometries(parts, false)!;
  // vertexColors rim material: procedural rims have no baked prim colours —
  // all-white keeps the livery tint uniform (GLB rims bake the disc-vs-
  // barrel contrast through the same material).
  const cols = new Float32Array(geo.getAttribute('position').count * 3).fill(1);
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  return geo;
}
const rimGeo = buildRimGeo();
rimGeo.userData.shared = true;

export class Car {
  readonly group = new THREE.Group();
  readonly renderPos = new THREE.Vector3();
  renderYaw = 0;

  private readonly steerInput = { value: 0 };
  private readonly wheels: THREE.Object3D[] = [];
  private readonly pivots: THREE.Object3D[] = [];
  private readonly shell = new THREE.Group(); // body+cabin+lamps; carries attitude
  private readonly scratchQuat = new THREE.Quaternion();
  private readonly pitchQuat = new THREE.Quaternion();
  // Wheel-contract scratch (defect pass): zero-alloc per-frame transforms.
  private readonly contactScratch = new THREE.Vector3();
  /** S26e: the contact disc — held for the contactInfo() test readback. */
  private contactDisc: THREE.Mesh | null = null;
  private readonly pivotLocalScratch = new THREE.Vector3();
  private readonly invQuatScratch = new THREE.Quaternion();
  private readonly yawQuatScratch = new THREE.Quaternion();
  private readonly steerQuatScratch = new THREE.Quaternion();
  private readonly levelScratch = new THREE.Quaternion();
  private roll = 0;
  private pitch = 0;
  private prevSpeed = 0;
  private heroHide: THREE.Object3D[] = []; // procedural shell, hidden on hero load
  private heroFlip = 1;                    // steer/spin sign when the asset was rotated
  // ── CAR row batch: swappable hero cars ──
  /** The mounted car (operator default: the Porsche GT3RS). */
  private heroCarId: HeroCarId = 'porsche';
  /** Loaded hero assets, cached per id: a swap detaches meshes, never reloads. */
  private readonly heroCache = new Map<HeroCarId, HeroCar>();
  /** Mounted refs for the detach step of a swap. */
  private heroBody: THREE.Mesh[] = [];
  private heroExtrasGroup: THREE.Group | null = null;
  private readonly heroWheels: (THREE.Object3D | null)[] = [null, null, null, null];
  /** Serialized mount queue: setCar calls chain, never interleave. */
  private mountChain: Promise<void> = Promise.resolve();
  private bob = 0;                         // idle breathing offset (title screen)
  private heroRadius = KNOBS.radius;       // tyre radius, for the shell hang
  private readonly wheelRadius: number[] = [0, 0, 0, 0]; // per-wheel, GLB bind
  private readonly lastRenderPos = new THREE.Vector3();
  // ── realism pass state (all zero-alloc per-frame scalars/materials) ──────
  /** Rim material: shared by procedural rims + GLB rim split; brake heat.
   *  vertexColors carries the baked prim contrast × the livery rim tint
   *  (wheel-definition pass — see buildRimGeo comment). */
  private readonly rimMat = new THREE.MeshStandardMaterial({
    color: 0x84898f, metalness: 0.95, roughness: 0.24, envMapIntensity: 1.25,
    vertexColors: true,
    emissive: 0xff2a00, emissiveIntensity: 0,
  });
  private readonly exhaustMat = new THREE.MeshStandardMaterial({
    color: 0x84898f, metalness: 1.0, roughness: 0.22, envMapIntensity: 1.1,
    emissive: 0xff5a1e, emissiveIntensity: 0, // setExhaustHeat drives this
  });
  // Round 5 ("a bit of bloom to ALL cars lights"): the cool-blue head tint is
  // coloured under the house rule (threshold pinned 1.0, coloured ≤1.1), so the
  // lit value sits just past the threshold instead of at the white cap 0.85.
  private readonly headMat = new THREE.MeshStandardMaterial({
    color: 0x222222, emissive: 0xbfe4ff, emissiveIntensity: 1.05,
  });
  // Round 5 ("add actual headlights (point lights) to players and opponents"):
  // real nose lights ride the shell (local −Z is front) so the road ahead
  // actually catches beam light at night; the mood gate owns visibility. A
  // CONE (spot), not a point: an omnidirectional point light at the nose also
  // floods the car's OWN rear deck from inside (white patches on the bodywork,
  // first night shot) — the cone aims past the car and lights only the road.
  // Operator 2026-12-14 (night crop): "two headlight spot lights — one for
  // each headlight — and they should be visible on buildings, trees etc." —
  // the single centred cone became a PER-LAMP pair anchored on the lens
  // positions (±0.62), splayed outward so the cones graze the roadside
  // (trees/facades), with reach (65 m) tuned to read on props beyond the
  // near-road pool. Round 6 (operator: "we used to have actual lights on
  // ... at least hero"): the cones were ON in the graph but the renderer
  // dropped them (layer gate, see below). Restored on layer 0 and tuned by
  // crop: 260 cd blew the near ribbon to white-sheet, 110 cd @ decay 1.25
  // with a tight 0.32 cone / 0.35 penumbra kisses trunks, facades and snow
  // shoulders while the near road stays ~0.5 — under the pinned bloom line,
  // with the additive head pool carrying the road read underneath.
  private readonly headLightL = new THREE.SpotLight(0xffe9c4, 0, 65, 0.32, 0.35, 1.25);
  private readonly headLightR = new THREE.SpotLight(0xffe9c4, 0, 65, 0.32, 0.35, 1.25);
  private readonly headLightTargetL = new THREE.Object3D();
  private readonly headLightTargetR = new THREE.Object3D();
  // Operator 2026-12-14: "the player and opponents cars should have real
  // lights." — at decay 1.5 the 110 cd cones land ~0.09 outgoing radiance on
  // asphalt at 10 m, under the twilight ambient (and raising them to pool
  // level blooms nearby facades). The additive ground pool is the house cue
  // that reads at any albedo without bloom risk: two warm nose discs riding
  // the shell (local −Z front), gated with the cones.
  private readonly headPoolMat = makeHeadPoolMaterial(0xffe9c4, 0.45);
  private readonly headPoolL = new THREE.Mesh(getContactGeometry(), this.headPoolMat);
  private readonly headPoolR = new THREE.Mesh(getContactGeometry(), this.headPoolMat);
  private brakeHeat = 0;    // 0..1 brake-disc heat state (visual only)
  private lightsOn = false; // current setLightsOn gate (re-applied on GLB load)
  private heroExtras: HeroExtras | null = null;
  // ── Phase 21 livery state: restyle happens on demand only (setLivery /
  // cycleLivery / hero bind) — never in the render loop. ────────────────────
  private liveryId: HeroLiveryId = 'rosso';
  private heroLivery: HeroLivery | null = null;
  /** Free color selection (operator: "let's add color selection to the car"):
   *  the raw picked hex — the value the menu rings match against
   *  PAINT_SWATCHES (capNearWhite only shapes the rendered albedo, so the
   *  ring must compare the pick, not the capped result). setLivery resets it
   *  to the scheme paint; setPaintColor overrides the body color on top of
   *  the dressed scheme (accent/rim untouched). */
  private paintHexValue = LIVERY_SPECS.rosso.paint.color;
  /** §3.3 hero paint (procedural fallback shell): clearcoat over metallic
   *  base with a subtle grain roughnessMap — the PMREM sky (cars/
   *  environment.ts) bakes into the clearcoat layer, which is the whole
   *  "look pass" money shot. OutRun red reads against every mood. */
  private readonly fallbackPaintMat = new THREE.MeshPhysicalMaterial({
    color: 0xc22733,
    metalness: 0.7, roughness: 0.3, roughnessMap: paintRoughnessTexture(),
    clearcoat: 1.0, clearcoatRoughness: 0.05,
    envMapIntensity: 1.2,
  });
  /** Fallback aero kit + scoop: livery accent slot (spoiler language). */
  private readonly fallbackAccentMat = new THREE.MeshStandardMaterial({
    color: 0x2a2e38, metalness: 0.2, roughness: 0.8,
  });

  constructor(scene: THREE.Scene, private readonly vehicle: RapierVehicle) {
    this.buildMesh();
    this.setLivery(this.liveryId); // default scheme on the fallback shell too
    // Nose head pools: flat discs ahead of the lenses, hidden until the mood
    // gate opens them (setLightsOn). They ride the shell, so the pool tilts
    // with the body attitude — the same hang as the contact disc.
    this.headPoolL.position.set(-0.62, 0.08, -4.3);
    this.headPoolR.position.set(0.62, 0.08, -4.3);
    this.headPoolL.scale.set(1.1, 1, 2.8);
    this.headPoolR.scale.set(1.1, 1, 2.8);
    this.headPoolL.visible = this.headPoolR.visible = false;
    this.group.add(this.headPoolL, this.headPoolR);
    scene.add(this.group);
    this.vehicle.renderPose(1, this.renderPos, this.scratchQuat);
    this.syncGroup();
  }

  get speed(): number { return this.vehicle.forwardSpeed; }
  get debug() { return this.vehicle.debug; }

  reset(): void {
    this.vehicle.reset(0);
    this.roll = 0;
    this.pitch = 0;
    this.brakeHeat = 0;
    this.prevSpeed = 0;
  }

  step(dt: number, input: Input): void {
    const rate = input.steer !== 0 ? STEER_IN : STEER_IN * 1.6;
    this.steerInput.value += THREE.MathUtils.clamp(
      input.steer - this.steerInput.value, -rate * dt, rate * dt,
    );
    this.vehicle.step(dt, {
      throttle: input.throttle ? 1 : 0,
      brake: input.brake ? 1 : 0,
      steer: this.steerInput.value,
      handbrake: input.handbrake,
      allowReverse: true, // player: brake-when-stopped eases into reverse
    });

    // Visual body attitude (arcade layer): Rapier hard-codes roll_influence 0.1,
    // so the chassis physically barely rolls. Tilt the body shell from the
    // accelerations instead — roll leans into the corner's outside, pitch dives
    // under braking and squats under throttle.
    const speed = this.vehicle.forwardSpeed;
    const latAcc = speed * this.vehicle.debug.yawRate; // + = left-turn centripetal
    const aLong = dt > 0 ? (speed - this.prevSpeed) / dt : 0;
    this.prevSpeed = speed;
    const k = 1 - Math.exp(-7 * dt);
    this.roll += (-THREE.MathUtils.clamp(latAcc / 9.81, -1, 1) * MAX_ROLL - this.roll) * k;
    this.pitch += (THREE.MathUtils.clamp(aLong / 9.81, -1, 1) * MAX_PITCH - this.pitch) * k;
    // Brake-disc heat (visual only): ramps toward the brake input, decays
    // slower than it heats — the rim glow lingers through a corner exit.
    const heatRate = input.brake ? 4.5 : 0.9;
    this.brakeHeat += ((input.brake ? 1 : 0) - this.brakeHeat) * (1 - Math.exp(-heatRate * dt));
  }

  applyRenderPose(alpha: number, cam?: THREE.Vector3): void {
    this.vehicle.renderPose(alpha, this.renderPos, this.scratchQuat);
    // Teleport guard: any respawn (manual R or auto-reset) snaps attitude flat.
    if (this.lastRenderPos.lengthSq() === 0
      || this.lastRenderPos.distanceToSquared(this.renderPos) > 9) {
      this.roll = 0;
      this.pitch = 0;
      this.prevSpeed = this.vehicle.forwardSpeed;
    }
    this.lastRenderPos.copy(this.renderPos);
    this.forwardFromQuat(this.scratchQuat);
    this.renderYaw = Math.atan2(-this.tmpVec.x, -this.tmpVec.z);
    this.syncGroup();
    // Body shell carries the attitude offset; wheels stay on the physics pose.
    this.shell.quaternion.setFromAxisAngle(AXIS_Z, this.roll);
    this.shell.quaternion.multiply(this.pitchQuat.setFromAxisAngle(AXIS_X, this.pitch));

    // Player-pool light unification — rear-lens cull: when the camera sits
    // behind the hero's tail plane the bright front lens card must not bleed
    // through the see-through cabin glass (the occlusion artifact behind the
    // "lights are pointing backward" read — the fleets bake the same rule in
    // place()). renderYaw heading: forward = (−sin yaw, −cos yaw); the tail
    // plane is +2.2 m behind centre (4.4 m body) + margin. Optional cam:
    // one-shot refreshes and pre-boot calls skip it (card stays visible).
    if (cam) {
      const lens = this.heroExtras?.headLens;
      if (lens) {
        const fx = -Math.sin(this.renderYaw);
        const fz = -Math.cos(this.renderYaw);
        const proj = (cam.x - this.renderPos.x) * fx + (cam.z - this.renderPos.z) * fz;
        lens.visible = proj >= -2.35;
      }
    }

    // Wheel transforms straight off the controller (TDD §5.1).
    const vc = this.vehicle.controller;
    // Wheel contract (operator: "the wheels and headlights are all messed
    // up" — pre-existing rig defect, not a livery regression): the physics
    // chassis rests ROLLED on banked ground (scene probe at the mountains
    // spawn: ~9.6° roll; the wheel rays DO hit — susp ≈ 0.315 equalised —
    // the bank is real), so chassis-local pivots split ±0.18 m in world Y and
    // every wheel inherits the camber: one side buries, the other punches up
    // through its arch. Level each wheel in world instead: stand it on its
    // raycast contact point with a yaw-only orientation (steer about world
    // Y), and let the shell carry the road-bank attitude.
    for (let i = 0; i < 4; i++) {
      const conn = vc.wheelChassisConnectionPointCs(i);
      if (!conn) continue;
      // Suspension compression visual: raycast suspension length when the
      // controller has it (it does), else the rest length — the physics
      // relaxation already damps per-wheel bounce.
      const susp = vc.wheelSuspensionLength(i) ?? KNOBS.rest;
      const pivot = this.pivots[i];
      pivot.position.set(conn.x, conn.y - susp, conn.z);
      // Cancel the group's roll/pitch, keep yaw + steer: pivot world
      // orientation = yawQuat × steerQuat (vertical wheel, steered about
      // world Y — the old chassis-local rotation.y leaned with the bank).
      this.yawQuatScratch.setFromAxisAngle(UP, this.renderYaw);
      this.invQuatScratch.copy(this.scratchQuat).invert();
      this.steerQuatScratch.setFromAxisAngle(UP, (i < 2 ? (vc.wheelSteering(i) ?? 0) : 0) * this.heroFlip);
      this.levelScratch.copy(this.invQuatScratch).multiply(this.yawQuatScratch);
      pivot.quaternion.copy(this.levelScratch).multiply(this.steerQuatScratch);
      // Forward motion grows Rapier's wheelRotation, but the mesh must spin
      // the other way around +X for the tread to move toward the nose (local
      // −Z); with the leveled pivot +X is horizontal again, so the spin
      // rolls the wheel forward instead of skewering it.
      this.wheels[i].rotation.x = -(vc.wheelRotation(i) ?? -this.wheels[i].rotation.x) * this.heroFlip;
      // Stand on the contact ray: world-Y override expressed group-local.
      if (vc.wheelContactPoint(i, this.contactScratch)) {
        const rad = this.wheelRadius[i] || this.heroRadius;
        this.pivotLocalScratch.set(conn.x, conn.y - susp, conn.z).applyQuaternion(this.scratchQuat);
        const physWorldY = this.pivotLocalScratch.y + this.group.position.y;
        this.pivotLocalScratch
          .set(0, this.contactScratch.y + rad - physWorldY, 0)
          .applyQuaternion(this.invQuatScratch);
        pivot.position.add(this.pivotLocalScratch);
      }
    }
    // Brake glow: one uniform write per frame — the rim material is shared by
    // the procedural rims and the GLB tyre/rim split.
    this.rimMat.emissiveIntensity = this.brakeHeat * 0.9;
    this.applyShellHang();
  }

  /**
   * Shell contents are ground-referenced (y=0 = tyre contact plane) but the
   * group origin is the physics chassis, ride-height above ground — leaving the
   * body hanging ~0.7 m above its wheels (operator screenshot, 2026-12-12).
   * Hang the shell so its ground plane lands on the wheel contact plane; the
   * idle bob rides on top.
   */
  private applyShellHang(): void {
    // MEAN pivot height, not the lowest (operator: "the wheels and
    // headlights are all messed up"): hanging off the lowest wheel rides the
    // shell over one side on any bank and the opposite wheel's arch swallows
    // the bodywork (probe: lowest-vs-mean pivot split ±0.18 m at the banked
    // spawn). The mean centres the body between the wheel sides; the shell
    // still carries the road-bank attitude via the group quaternion.
    let sum = 0;
    for (let i = 0; i < 4; i++) sum += this.pivots[i].position.y;
    this.shell.position.y = sum / 4 - this.heroRadius + this.bob;
  }

  private readonly tmpVec = new THREE.Vector3();

  private forwardFromQuat(q: THREE.Quaternion): void {
    this.tmpVec.copy(FORWARD_LOCAL).applyQuaternion(q);
  }

  private syncGroup(): void {
    this.group.position.copy(this.renderPos);
    this.group.quaternion.copy(this.scratchQuat);
  }

  /** S26e: the contact-disc description for the test surface — map identity
   *  (the fleet car texture, not the old prop radial), opacity + footprint
   *  scale. Pure readback, no behaviour. */
  contactInfo(): {
    isCarTex: boolean; opacity: number; sx: number; sz: number;
  } {
    const m = carContactMat;
    const s = this.contactDisc?.scale;
    return {
      isCarTex: m.map === getCarShadowTexture(),
      opacity: m.opacity,
      sx: s?.x ?? 0, sz: s?.z ?? 0,
    };
  }

  /** §3.7 title-screen idle: 1-DOF suspension "breathing". null = park it. */
  idleBob(t: number | null): void {
    this.bob = t === null ? 0 : 0.02 * Math.sin(t * 2.3) + 0.012 * Math.sin(t * 5.3 + 1.3);
    this.applyShellHang();
  }

  private buildMesh(): void {
    void UP;
    // Phase 21: the fallback shell's paint + accent live as fields so
    // setLivery() can restyle them in place (same language as the hero GLB).
    const bodyMat = this.fallbackPaintMat;
    const darkMat = this.fallbackAccentMat;
    // §3.3 glass is fake: dark tint + opacity blend + env reflections. NO
    // transmission (it forces an extra scene render per frame).
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x0e1420, metalness: 0, roughness: 0.08,
      transparent: true, opacity: 0.55,
      envMapIntensity: 1.2,
    });
    // Chrome/trim language (bumpers): metalness 1.0, roughness 0.14.
    const chromeMat = new THREE.MeshStandardMaterial({
      color: 0x84898f, metalness: 1.0, roughness: 0.14, envMapIntensity: 1.2,
    });
    // House clamp (heroModel.ts mirrors it for GLB lamps): threshold 1.0 is
    // pinned, so lamps live just at it — white ≤ 0.85, coloured ≤ 1.1. The
    // old 5 / 1.8 put a bloom halo around the whole car on the title orbit
    // ("blinded on start"); the strip still reads lit, it just stops glowing.
    const tailMat = new THREE.MeshStandardMaterial({ color: 0x330008, emissive: 0xff3355, emissiveIntensity: 1.1 });
    const headMat = this.headMat; // setLightsOn gates this material

    // Phase 7: the silhouette is an extruded side profile with bevels — wedge
    // nose, raked deck, rounded edges — instead of a cardboard box. Profile u
    // runs rear (−2.15) → nose (+2.15); rotateY(90°) maps u onto car −Z so the
    // nose lands at local −Z (front), extrusion depth onto car X (width).
    const bodyShape = new THREE.Shape();
    bodyShape.moveTo(-2.15, 0.16);
    bodyShape.lineTo(-2.12, 0.60);
    bodyShape.quadraticCurveTo(-1.80, 0.70, -1.35, 0.70); // rear deck
    bodyShape.lineTo(-0.90, 0.66);
    bodyShape.lineTo(0.50, 0.62);                          // cowl
    bodyShape.quadraticCurveTo(1.30, 0.56, 1.90, 0.46);    // hood slope
    bodyShape.lineTo(2.15, 0.40);                          // nose
    bodyShape.lineTo(2.15, 0.14);
    bodyShape.closePath();
    const bodyGeo = new THREE.ExtrudeGeometry(bodyShape, {
      depth: 1.7, steps: 1, bevelEnabled: true,
      bevelThickness: 0.05, bevelSize: 0.05, bevelSegments: 2,
    });
    bodyGeo.rotateY(Math.PI / 2);
    bodyGeo.translate(-0.85, 0, 0); // centre the width (bevel adds 0.1 → 1.8 overall)
    const body = new THREE.Mesh(bodyGeo, bodyMat);
    body.castShadow = true;

    const cabinShape = new THREE.Shape();
    cabinShape.moveTo(-1.30, 0.62);
    cabinShape.lineTo(-0.80, 1.04);  // rear glass rake
    cabinShape.lineTo(0.05, 1.06);
    cabinShape.lineTo(0.78, 0.60);   // windshield rake
    cabinShape.closePath();
    const cabinGeo = new THREE.ExtrudeGeometry(cabinShape, {
      depth: 1.5, steps: 1, bevelEnabled: true,
      bevelThickness: 0.04, bevelSize: 0.04, bevelSegments: 2,
    });
    cabinGeo.rotateY(Math.PI / 2);
    cabinGeo.translate(-0.75, 0, 0);
    const cabin = new THREE.Mesh(cabinGeo, glassMat);
    cabin.castShadow = true;

    // Front = local −Z: slim headlights in the nose, full-width tail strip
    // (bloom threshold catches the emissive), chrome bumpers framing the ends.
    // Round 7 lens falloff: centre ~100% → corners 75% on the player's own
    // lamps too (baked centred; both head meshes share the one geometry).
    const lampGeo = new THREE.BoxGeometry(0.5, 0.1, 0.1);
    bakeBoxLampShade(lampGeo, 0.25, 0.05);
    const hl = new THREE.Mesh(lampGeo, headMat); hl.position.set(-0.62, 0.42, -2.12);
    const hr = new THREE.Mesh(lampGeo, headMat); hr.position.set(0.62, 0.42, -2.12);
    const tailGeo = new THREE.BoxGeometry(1.5, 0.1, 0.08);
    bakeBoxLampShade(tailGeo, 0.75, 0.05);
    const tail = new THREE.Mesh(tailGeo, tailMat); tail.position.set(0, 0.5, 2.12);
    applyLensShade(headMat);
    applyLensShade(tailMat);
    const bumperGeo = new THREE.BoxGeometry(1.72, 0.14, 0.3);
    const bumperF = new THREE.Mesh(bumperGeo, chromeMat); bumperF.position.set(0, 0.26, -2.02);
    const bumperR = new THREE.Mesh(bumperGeo, chromeMat); bumperR.position.set(0, 0.24, 2.04);

    // Realism-pass aero (merged, 1 call): front splitter, side skirts, rear
    // diffuser plate + fins — the same detail language as the GLB hero's
    // extras, placed against the known profile (nose −2.15, tail +2.15).
    const aeroGeo = mergeGeometries([
      new THREE.BoxGeometry(1.6, 0.04, 0.45).translate(0, 0.07, -2.0),       // splitter
      new THREE.BoxGeometry(0.08, 0.12, 2.4).translate(-0.86, 0.14, 0),      // skirts
      new THREE.BoxGeometry(0.08, 0.12, 2.4).translate(0.86, 0.14, 0),
      new THREE.BoxGeometry(1.5, 0.04, 0.4).translate(0, 0.07, 1.98),        // diffuser plate
      new THREE.BoxGeometry(0.05, 0.12, 0.35).translate(-0.45, 0.12, 1.96),  // fins
      new THREE.BoxGeometry(0.05, 0.12, 0.35).translate(0, 0.12, 1.96),
      new THREE.BoxGeometry(0.05, 0.12, 0.35).translate(0.45, 0.12, 1.96),
    ], false)!;
    const aero = new THREE.Mesh(aeroGeo, darkMat);

    // Exhaust tips (merged, 1 call): chrome + heat-gated orange emissive.
    const exhaustGeo = mergeGeometries([
      new THREE.CylinderGeometry(0.05, 0.055, 0.14, 10).rotateX(Math.PI / 2).translate(-0.3, 0.26, 2.22),
      new THREE.CylinderGeometry(0.05, 0.055, 0.14, 10).rotateX(Math.PI / 2).translate(0.3, 0.26, 2.22),
    ], false)!;
    const exhaust = new THREE.Mesh(exhaustGeo, this.exhaustMat);

    // Hood scoop (1 call): sits on the hood slope (profile y ≈ 0.56 at
    // z = −1.15), sunk 1.5 cm, 5 cm proud.
    const scoop = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.07, 0.55), darkMat);
    scoop.position.set(0, 0.58, -1.15);

    // Realism-pass wheels: rubber tyre (roughness 0.95) + metallic rim —
    // face disc, hub and 6 spoke ridges per flank, proud of the tyre so the
    // metal reads from both sides. The rim is a child of the tyre mesh →
    // spins with it; the per-instance rim material carries brake heat.
    // Same two calls per wheel as the old cylinder+hub.
    const wheelGeo = new THREE.CylinderGeometry(KNOBS.radius, KNOBS.radius, 0.26, 16);
    wheelGeo.rotateZ(Math.PI / 2); // axle along X → mesh.rotation.x is the spin
    const spots: [number, number][] = [
      [-0.85, -1.35], [0.85, -1.35],   // front pair (steered)
      [-0.85, 1.35], [0.85, 1.35],     // rear pair (drive)
    ];
    for (const [x, z] of spots) {
      const pivot = new THREE.Object3D();
      pivot.position.set(x, KNOBS.radius, z);
      const wheel = new THREE.Mesh(wheelGeo, heroTyreMat);
      wheel.castShadow = true;
      wheel.add(new THREE.Mesh(rimGeo, this.rimMat)); // spins with the wheel
      pivot.add(wheel);
      this.group.add(pivot);
      this.wheels.push(wheel);
      this.pivots.push(pivot); // all four; only the front pair gets steering
    }

    // Per-lamp cones (operator 2026-12-14): origins just ahead of the lens
    // pair, targets splayed outward so each beam also catches the roadside
    // (trees, poles, facades) — not just the road strip under the car.
    this.headLightL.position.set(-0.62, 0.46, -2.2);
    this.headLightR.position.set(0.62, 0.46, -2.2);
    // Round 6 re-splay: CONVERGE slightly (inward targets), not outward. The
    // outward splay + 0.46 half-angle reached neighbouring car roofs at 4–6 m
    // ("highlight on the top of a car when there should be no light source").
    this.headLightTargetL.position.set(-0.9, -0.5, -17);
    this.headLightTargetR.position.set(0.9, -0.5, -17);
    this.headLightL.target = this.headLightTargetL;
    this.headLightR.target = this.headLightTargetR;
    // Round 6 ("we used to have actual lights on ... at least hero"): the
    // layer-1 gate added in 9ecda84 did NOT gate beams per object — three.js
    // collects a light only when light.layers.test(camera.layers) passes
    // (WebGLRenderer gatherLights), and the camera rides layer 0 alone, so
    // layers.set(1) made the renderer DROP the cones entirely: on in the
    // scene graph, invisible on screen. Beams stay on layer 0; the roof
    // blob is fixed by cone geometry (tight 0.38 half-angle, converging
    // targets), which keeps a lane-neighbour's roofline outside the cone at
    // 4–6 m while the road shoulders + roadside dressing still catch it.
    this.shell.add(body, cabin, hl, hr, tail, bumperF, bumperR, aero, exhaust, scoop,
      this.headLightL, this.headLightTargetL, this.headLightR, this.headLightTargetR);
    // Contact disc (operator 2026-12-14 round 3: cars "lacking ground
    // shadow ... look like they're floating"): the sun shadow-map dies at
    // dusk/night, so the car rides a soft pool like the props do. The
    // shell's ground plane IS the wheel contact plane (applyShellHang), so
    // the disc lands under the tyres at any suspension state. S26e: the
    // fleet footprint scale (1.45 × 2.75 — traffic/rivals/cruisers) so the
    // hero's margin clears the body on both flanks AND the rear exactly
    // like every other car's.
    const contact = new THREE.Mesh(getContactGeometry(), carContactMat);
    contact.scale.set(1.45, 1, 2.75);
    contact.position.y = 0.03;
    this.shell.add(contact);
    this.contactDisc = contact;
    this.group.add(this.shell);
    // Phase 8 (direction b): the procedural shell is the fallback; the real
    // asset (BlendSwap Audi R8 LMS, CC0) replaces body + wheels when loaded.
    this.heroHide = [body, cabin, hl, hr, tail, bumperF, bumperR, aero, exhaust, scoop];
    // CAR row batch: the initial mount is the integrator's call (main.ts
    // passes the persisted pick right after the meta-save loads) — until
    // then the procedural shell shows, exactly like a failed GLB load.
  }

  /** CAR row batch: the mounted hero id (operator default: the Porsche). */
  get carId(): HeroCarId { return this.heroCarId; }

  /** CAR row batch: swap hero cars. The mount queue serializes: a pick made
   *  mid-load chains behind the in-flight mount instead of racing it. */
  setCar(id: HeroCarId): void {
    this.mountChain = this.mountChain.then(() => this.mountHero(id));
  }

  /** Detach the mounted hero (meshes leave the shell / pivots; the cached
   *  asset stays for a swap back — no reload, no leak). */
  private unmountHero(): void {
    for (const m of this.heroBody) this.shell.remove(m);
    this.heroBody = [];
    if (this.heroExtrasGroup) {
      this.shell.remove(this.heroExtrasGroup);
      this.heroExtrasGroup = null;
    }
    this.heroExtras = null;
    for (let i = 0; i < 4; i++) {
      const mounted = this.heroWheels[i];
      if (mounted) this.pivots[i].remove(mounted);
      this.heroWheels[i] = null;
    }
  }

  /** Bind the hero GLB: merged body into the shell, wheels onto the pivots.
   *  Audi takes the rig-specific loader; the Porsche (and any future generic
   *  asset) the name-driven one — both land in the same shell-space contract. */
  private async mountHero(id: HeroCarId): Promise<void> {
    if (id === this.heroCarId && this.heroBody.length > 0) return;
    try {
      let hero = this.heroCache.get(id);
      if (!hero) {
        hero = id === 'audi'
          ? await loadHeroCar(HERO_CAR_URLS.audi)
          : await loadHeroCarGeneric(HERO_CAR_URLS.porsche);
        this.heroCache.set(id, hero);
      }
      this.unmountHero();
      for (const m of this.heroHide) m.visible = false;
      this.heroLivery = hero.livery;
      this.heroLivery.set(this.liveryId); // respect the current livery gate
      // A swatch pick made before the GLB bound (the title strip is live from
      // frame 1, the hero load is async) overrides the scheme body color —
      // re-apply it on bind so the pick survives the swap.
      if (this.paintHexValue !== LIVERY_SPECS[this.liveryId].paint.color) {
        this.heroLivery.setPaint(this.paintHexValue);
      }
      for (const m of hero.body) { m.castShadow = true; this.shell.add(m); }
      this.heroBody = hero.body;
      if (hero.extras) {
        this.heroExtras = hero.extras;
        this.heroExtrasGroup = hero.extras.group;
        this.shell.add(hero.extras.group);
        this.heroExtras.setLightsOn(this.lightsOn); // respect the current gate
      }
      const fronts = hero.wheels.filter((w) => w.front);
      const rears = hero.wheels.filter((w) => !w.front);
      const order = [...fronts, ...rears]; // pivots 0/1 steer → front wheels
      for (let i = 0; i < 4; i++) {
        const pivot = this.pivots[i];
        const w = order[i];
        this.wheelRadius[i] = w.radius; // wheel contract: stand on contact + r
        pivot.position.set(w.center.x, w.center.y, w.center.z);
        pivot.remove(this.wheels[i]);
        let mounted: THREE.Object3D;
        if (w.mats) {
          // CAR row batch: factory-material wheels on one spin node — the
          // authored wheel artwork rides verbatim (no tyre/rim split).
          const spin = new THREE.Object3D();
          for (const m of w.mats) spin.add(new THREE.Mesh(m.geo, m.mat));
          mounted = spin;
        } else {
          // Split wheels: uniform rubber tyre + metallic rim child (the rim
          // material carries the brake-heat glow). Un-splittable assets keep
          // the vertex-coloured wheel material.
          const mesh = new THREE.Mesh(w.geometry!, w.rimGeometry ? heroTyreMat : heroWheelMat);
          if (w.rimGeometry) mesh.add(new THREE.Mesh(w.rimGeometry, this.rimMat));
          mesh.castShadow = true;
          mounted = mesh;
        }
        pivot.add(mounted);
        this.wheels[i] = mounted;
        this.heroWheels[i] = mounted;
      }
      this.heroFlip = hero.forwardFlip;
      this.heroRadius = Math.max(...hero.wheels.map((w) => w.radius));
      this.heroCarId = id;
      // Operator 2026-12-14 ("reflection map for the hero AND opponent cars"):
      // register EVERY eligible surface under the hero — body + extras +
      // wheels + the procedural fallback shell — into the carFill registry so
      // the live reflection probe's PMREM envMap binds to rims/chrome/trim
      // too, not just the two restyle slots. Rules live in carFill.ts
      // (metal ≥ 0.3, opaque, no authored emissive); idempotent, load-time.
      this.group.traverse((n) => {
        const mesh = n as THREE.Mesh;
        if (!mesh.isMesh || !mesh.material) return;
        const ms = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of ms) {
          const std = m as THREE.MeshStandardMaterial;
          if (std.isMeshStandardMaterial) registerCarPaint(std);
        }
      });
    } catch (err) {
      console.warn('hero model unavailable — procedural car stays', err);
    }
  }

  /**
   * Realism-pass light gate — INTEGRATOR: call for night/dusk moods (night,
   * twilight; sunset optional). Drives the procedural headlights and the GLB's
   * front lamps + added lens meshes. Taillights stay lit (the house clamp
   * keeps them just over the bloom threshold; white stays under it).
   */
  setLightsOn(on: boolean): void {
    this.lightsOn = on;
    this.headMat.emissiveIntensity = on ? 1.05 : 0;
    this.headLightL.visible = on;
    this.headLightR.visible = on;
    this.headLightL.intensity = on ? 110 : 0; // candela per lamp, not watts
    this.headLightR.intensity = on ? 110 : 0;
    this.headPoolL.visible = on;
    this.headPoolR.visible = on;
    this.heroExtras?.setLightsOn(on);
  }

  /**
   * Realism-pass exhaust heat — INTEGRATOR (optional, per frame): 0..1 from
   * throttle/engine load. Orange emissive on the tips only — no particles.
   */
  setExhaustHeat(v: number): void {
    const h = THREE.MathUtils.clamp(v, 0, 1);
    this.exhaustMat.emissiveIntensity = h * 0.9;
    this.heroExtras?.setExhaustHeat(h);
  }

  /** Phase 21 livery — current scheme id (rosso | gunmetal | bianco). */
  get livery(): HeroLiveryId { return this.liveryId; }

  /**
   * Phase 21 livery (operator brief: metallic/reflective paints — red+black,
   * gunmetal+carbon, white+blue). In-place restyle of the bound hero's
   * paint/accent materials + the shared rim tint + the procedural fallback
   * shell; on demand only, zero per-frame allocation, no GLB reload.
   * INTEGRATOR: wire a cycle key in main.ts — this batch does not touch it.
   */
  setLivery(id: HeroLiveryId): void {
    this.liveryId = id;
    const spec = LIVERY_SPECS[id];
    // The scheme owns the body color again: a free pick ("let's add color
    // selection to the car") is overridden by the next scheme change, and
    // cycleLivery lands on the scheme paint — which doubles as a swatch, so
    // the menu rings stay truthful without a special case.
    this.paintHexValue = spec.paint.color;
    this.heroLivery?.set(id);
    // Rim tint: one shared material across procedural rims + GLB rim split;
    // the brake-heat emissive stays owned by applyRenderPose.
    this.rimMat.color.set(spec.rim.color);
    this.rimMat.metalness = spec.rim.metalness;
    this.rimMat.roughness = spec.rim.roughness;
    // Procedural fallback shell — hidden once the hero GLB binds, but kept
    // in the same paint language in case the asset load ever fails.
    const bp = this.fallbackPaintMat;
    bp.color.set(spec.paint.color);
    capNearWhite(bp.color); // bianco white stays under the pinned bloom cap
    bp.metalness = spec.paint.metalness;
    bp.roughness = spec.paint.roughness;
    bp.clearcoat = 1.0;
    bp.clearcoatRoughness = 0.04;
    bp.envMapIntensity = 1.4;
    const ac = this.fallbackAccentMat;
    ac.color.set(spec.accent.color);
    capNearWhite(ac.color);
    ac.metalness = spec.accent.metalness;
    ac.roughness = spec.accent.roughness;
  }

  /** Phase 21 livery cycle: rosso → gunmetal → bianco → rosso. */
  cycleLivery(): HeroLiveryId {
    const next = HERO_LIVERY_ORDER[
      (HERO_LIVERY_ORDER.indexOf(this.liveryId) + 1) % HERO_LIVERY_ORDER.length
    ];
    this.setLivery(next);
    return next;
  }

  /**
   * Free color selection (operator: "let's add color selection to the car"):
   * overrides the BODY color on top of the dressed scheme — accent + rim
   * keep their scheme dressing. Routes to the bound hero's in-place
   * mutation; the procedural fallback takes the capped color while the GLB
   * is unbound (or unavailable). On-demand only (menu click), zero per-frame
   * allocation, no GLB reload.
   */
  setPaintColor(hex: number): void {
    this.paintHexValue = hex;
    if (this.heroLivery) {
      this.heroLivery.setPaint(hex);
    } else {
      this.fallbackPaintMat.color.set(hex);
      capNearWhite(this.fallbackPaintMat.color); // same cap as the hero slots
    }
  }

  /** The selected body color hex (raw pick — menu rings match this against
   *  PAINT_SWATCHES; a scheme cycle resets it to that scheme's paint). */
  get paintHex(): number { return this.paintHexValue; }
}
