import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { PhysicsWorld } from '../physics/world';
import type { TrackSpine } from '../world/track';
import { RapierVehicle, chassisShapeFor } from '../physics/vehicle';
import { newAiScratch, newProjection, driveAi, project, type AiScratch } from './aiDrive';
import { applyStrobePalette, buildCruiserMesh, createCruiserMats, getStrobeGeo, type CruiserMats } from '../cars/cruiserMesh';
import { getCarBank } from '../cars/glbCars';
// Goal batch 7: road-mounted statics (roadblock bodies/visuals, spike strips)
// ride the lifted road frame — the gap elevates the track, they sit ON it.
import { getGroundGap } from '../world/viaduct';

// Phase 23 — strobe rig for the GLB cruiser: the gallo-99 model ships its own
// lightbar mesh, but the pursuit flash rides the director's SHARED red/blue
// materials (step() flips their emissive on one phase). Operator 2026-12-14
// ("fix lego-lights on the cop cars"): the rig was two flat boxes = plastic
// bricks; the lenses are now lying capsules (cruiserMesh getStrobeGeo) seated
// on a dark housing bar so the pair reads as one lightbar fixture.
const strobeBarGeo = new THREE.BoxGeometry(0.92, 0.07, 0.30);
strobeBarGeo.userData.shared = true;
const strobeBarMat = new THREE.MeshStandardMaterial({ color: 0x14161a, roughness: 0.55, metalness: 0.2 });
strobeBarMat.userData.shared = true;

// TDD §5.2 — police pursuit. PHYSICS-AI batch (operator: "at least all the
// opponents and the cops should drive in a simulated car like the user"):
// chase units are dynamic RapierVehicle chassis now — the same suspension +
// tyre model the player drives — steered by the shared pure-pursuit driver
// (aiDrive.ts) at the rubber-banded pace, with colliders: contact with the
// player is the solver's job (the MOTION-era no-collider workaround for the
// kinematic-teleport "car jump" and the scripted PIT impulse are both
// retired — a dynamic chassis cannot teleport-eject). The HeatDirector runs
// 1–5: chase → tighter pursuit → pit attempts → roadblocks → spike strips,
// with escape (evade 10 s at heat 1) and busted (pinned at standstill) as
// ends. Roadblocks stay FIXED statics (stable frontal contact); spikes are
// unchanged visual slabs that debuff the player chassis.
//
// ROAD & CIRCUIT batch: on closed circuits every index path wraps modulo the
// unique sample count — spawn offsets, the cull, the rubber-band gap, unit
// placement, the roadblock/spike searches and lifetimes — the ring has no
// ends. Roadblock slot laterals derive from roadWidth/2, never hardcoded
// metres.
export type PursuitResult = 'escaped' | 'busted' | null;

export interface PlayerState {
  idx: number;          // spine sample index
  lateral: number;      // m, signed offset from centreline
  speed: number;        // m/s signed forward
  pos: THREE.Vector3;
  throttle: boolean;
}

type Role = 'chase' | 'block';

interface Unit {
  /** Roadblock: the FIXED static body. Chase: the dynamic chassis handle
   *  (u.veh.chassis — same object, kept for unitPos/removeUnit symmetry). */
  body: RAPIER.RigidBody;
  /** PHYSICS-AI: the simulated chassis + driver scratch — chase units only. */
  veh: RapierVehicle | null;
  st: AiScratch | null;
  group: THREE.Group;
  idx: number;
  lateral: number;
  speed: number;
  role: Role;
  contactCd: number;
  /** Post-pit peel-off timer (s): back away instead of riding the chassis. */
  peel: number;
  /** Phase 21 lane-slot fan: −1 / 0 / +1 — chase units track offset lines
   *  around the player instead of stacking on one point. */
  slot: number;
  /** S25 (D14): wheel spin (rad, nose-local −Z sign convention like the
   *  civvy fleet) + the visual wheel meshes + the spin-rate radius (m).
   *  Roadblocks sit at speed 0 — their wheels never advance. */
  wheelSpin: number;
  wheelMeshes: THREE.Mesh[];
  wheelR: number;
}

interface Spike {
  idx: number;
  group: THREE.Group;
  t: number;
}

/** Units per heat level (§5.2 table): 1 cruiser … max units. */
const UNITS_PER_HEAT = [1, 2, 2, 3, 4];
const EVADE_DIST = 110;         // "no patrol in LOS" stand-in
const EVADE_SECONDS = 10;
const BUST_DIST = 5;
const BUST_SECONDS = 2.5;
const PIT_HEAT = 3;

// Roadblock wall slots: 4 cruisers blanket the full road (outer units at the
// shoulders) leaving exactly ONE avoidable gap, CENTRED on the racing line
// (lateral 0) so it reads clearly at speed. Slot laterals are FRACTIONS of
// roadWidth/2 (the old hardcoded metres [-5.05, -3.15, 3.15, 5.05] were the
// 12 m ribbon's): on a 16 m street the centre gap is 8.4 m − 1.9 m car =
// ±3.25 m of slack per side, which absorbs the bank drift + steering error
// these banked-curve spots impose (§5.2 heat 4) with room to spare.
const BLOCK_SLOT_FRACS = [-0.84, -0.525, 0.525, 0.84];

export class PoliceDirector {
  heat = 0;
  result: PursuitResult = null;
  /** Nearest active cruiser distance (m) — drives the siren. */
  nearestDist = 999;
  /** Positive = closing on the player (m/s) — siren pitch bend. */
  approachRate = 0;

  private readonly units: Unit[] = [];
  private readonly spikes: Spike[] = [];
  private readonly mats: CruiserMats = createCruiserMats();
  private readonly spikeMat = new THREE.MeshStandardMaterial({
    color: 0x30343c, metalness: 0.8, roughness: 0.3,
  });
  private readonly blockSpots: number[] = [];
  private strobePhase = 0;
  /** Goal batch 10: the nose-light mood gate state (setLightsOn). Spawns
   *  read it at build; the flag persists across heat changes so a re-spawn
   *  mid-pursuit keeps the night read. */
  private lightsOn = false;

  /** Week 11 accessibility: CVD-safe strobe hues (meta-save setting). */
  setStrobePalette(colorblind: boolean): void { applyStrobePalette(this.mats, colorblind); }
  private evadeT = 0;
  private bustT = 0;
  private hotT = 0;
  private pursuitT = 0;
  private prevNearest = 999;
  private spikeCd = 0;
  private running = false;
  /** Phase 21: monotonic spawn counter fanning chase units across lane slots. */
  private spawnSerial = 0;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly physics: PhysicsWorld,
    private readonly spine: TrackSpine,
    private readonly vehicle: RapierVehicle,
  ) {
    this.precomputeBlockSpots();
  }

  /** Wrap a sample index into the spine's valid range: closed spines wrap
   *  modulo the unique count (the ring has no ends), open spines clamp
   *  (no geometry behind sample 0 / past the last sample). */
  private wrapIdx(i: number): number {
    if (!this.spine.def.closed) {
      return THREE.MathUtils.clamp(i, 0, this.spine.samples.length - 1);
    }
    const nu = this.spine.uniqueCount;
    return ((i % nu) + nu) % nu;
  }

  /** Signed index distance a→b (positive = b ahead of a), wrapped the short
   *  way round the loop on closed spines. Open spines: plain difference. */
  private idxGap(a: number, b: number): number {
    if (!this.spine.def.closed) return b - a;
    const nu = this.spine.uniqueCount;
    let d = (((b - a) % nu) + nu) % nu;
    if (d > nu / 2) d -= nu;
    return d;
  }

  /** Straight runs ≥120 m with curvature low enough to block safely (§5.2).
   *  Closed spines rotate the scan to a curved sample so no straight run
   *  straddles the scan window — the seam is just another point on the ring. */
  private precomputeBlockSpots(): void {
    const s = this.spine.samples;
    const closed = this.spine.def.closed;
    const nu = closed ? this.spine.uniqueCount : s.length;
    const straight = (i: number): boolean =>
      Math.abs(s[((i % s.length) + s.length) % s.length].curvature) < 1 / 150;
    let start = 0;
    if (closed) {
      let found = false;
      for (let i = 0; i < nu; i++) {
        if (!straight(i)) { start = i; found = true; break; }
      }
      if (!found) return; // uniform loop: no safe blocking straight anywhere
    }
    let runStart = -1;
    for (let k = 0; k < nu; k++) {
      const i = start + k;
      const isStraight = straight(i);
      if (isStraight && runStart < 0) runStart = i;
      if (!isStraight && runStart >= 0) {
        if (i - runStart >= 60) {
          const mid = Math.floor((runStart + i) / 2) % nu;
          if (!this.blockSpots.some((b) => Math.abs(b - mid) < 150)) this.blockSpots.push(mid);
        }
        runStart = -1;
      }
    }
  }

  start(playerIdx: number): void {
    this.dispose();
    this.heat = 1;
    this.result = null;
    this.running = true;
    this.evadeT = this.bustT = this.hotT = this.pursuitT = 0;
    this.prevNearest = 999;
    this.spikeCd = 0;
    // Phase 21: behind whenever road exists behind — closed spines ALWAYS
    // (the ring wraps), open spines only past the head. The old `> 60`
    // threshold spawned the first cruiser 45 m AHEAD on closed circuits too
    // (operator: cops materialising in front of the view at pursuit start).
    const openHead = !this.spine.def.closed && playerIdx <= 60;
    this.spawnChase(this.wrapIdx(openHead ? playerIdx + 45 : playerIdx - 45));
  }

  /** Manual R respawn: re-stage units around the new position. */
  onPlayerReset(playerIdx: number): void {
    // Phase 21: re-stage SPREAD (staggered arc + lane slot) — the old
    // single-point restack dropped every cruiser onto the same sample.
    // PHYSICS-AI: the re-stage is a real chassis teleport (placeAt) +
    // re-projection, so the director's gap maths stay exact this frame.
    const spacing = this.spine.arcStep;
    let k = 0;
    for (const u of this.units) {
      if (u.role === 'chase' && u.veh) {
        const arc = this.wrapIdx(playerIdx - 38 - (k % 3) * 14) * spacing;
        u.lateral = u.slot * 2.3;
        u.veh.placeAt(arc, u.lateral);
        const t = u.veh.chassis.translation();
        project(this.spine, t.x, t.z, Math.round(playerIdx), _proj);
        u.idx = _proj.arc / spacing;
        u.lateral = _proj.lateral;
        k++;
      }
    }
    for (const sp of this.spikes) this.scene.remove(sp.group);
    this.spikes.length = 0;
  }

  get active(): boolean { return this.running; }

  update(dt: number, p: PlayerState): void {
    if (!this.running) return;
    if (this.result) {
      // Pursuit over (escaped/busted banner): hold the field on its wheels —
      // the shared world keeps stepping for the player, so frozen units
      // would sink through the road without their suspension pass.
      this.holdUnits(dt);
      return;
    }
    // F1 fix: idx is a TRUE sample index — advance/distance maths use the true
    // arc step (arcStep), not the nominal spacing, so idx ↔ arc conversions
    // land exactly on samples instead of drifting up to ~0.6 m per lap.
    const spacing = this.spine.arcStep;
    this.pursuitT += dt;

    // ── HeatDirector (§5.2) ───────────────────────────────────────────
    let nearest = 999;
    let close = 0;
    for (const u of this.units) {
      const d = this.unitPos(u, tmpV).distanceTo(p.pos);
      if (d < nearest) nearest = d;
      if (d < BUST_DIST) close++;
    }
    this.nearestDist = nearest;
    this.approachRate = dt > 0
      ? THREE.MathUtils.clamp((this.prevNearest - nearest) / dt, -40, 40) : 0;
    this.prevNearest = nearest;

    if (p.speed > 30 && nearest < 160) this.hotT += dt; else this.hotT = 0;
    if (this.hotT > 6) { this.raiseHeat(); this.hotT = 0; }
    if (this.pursuitT > 60) { this.raiseHeat(); this.pursuitT = 0; }

    if (nearest > EVADE_DIST) this.evadeT += dt; else this.evadeT = 0;
    if (this.evadeT > EVADE_SECONDS) {
      this.evadeT = 0;
      if (this.heat > 1) this.heat--; else this.result = 'escaped';
    }

    if (close >= 2 && Math.abs(p.speed) < 6) this.bustT += dt; else this.bustT = 0;
    if (this.bustT > BUST_SECONDS) this.result = 'busted';

    // ── unit population ───────────────────────────────────────────────
    const want = UNITS_PER_HEAT[Math.min(4, this.heat - 1)];
    let chase = 0;
    for (const u of this.units) if (u.role === 'chase') chase++;
    while (chase < want) {
      // Phase 21: spawn BEHIND only, staggered per slot — the old parity
      // split materialised half the fleet 50 m AHEAD of the player, which
      // read as cops teleporting into view and brake-checking (operator:
      // "the cops are driving and acting very strange"). Open spines at the
      // head (no road behind) keep the +45 fallback.
      const openHead = !this.spine.def.closed && p.idx <= 60;
      this.spawnChase(this.wrapIdx(openHead ? p.idx + 45 : p.idx - 38 - (chase % 3) * 14));
      chase++;
    }
    while (chase > want) { // heat dropped: shed the newest unit
      let i = -1;
      for (let k = this.units.length - 1; k >= 0; k--) {
        if (this.units[k].role === 'chase') { i = k; break; }
      }
      if (i < 0) break;
      this.removeUnit(i);
      chase--;
    }
    for (let i = this.units.length - 1; i >= 0; i--) {
      const u = this.units[i];
      if (u.role !== 'chase') continue;
      // PHYSICS-AI cull: the chunk ring streams −256..+1024 m around the
      // player; a dynamic chassis outside it falls through unbuilt road (the
      // old kinematic riders didn't need road). Behind tightens to 240 m
      // (window edge − 16 m margin); ahead keeps the old 400 m. Closed
      // spines measure the SHORT way round the loop (idxGap wraps).
      const g = this.idxGap(u.idx, p.idx) * spacing; // + = unit behind player
      if (g > 240 || g < -400) this.removeUnit(i);
    }

    // ── per-unit AI ───────────────────────────────────────────────────
    for (const u of this.units) {
      // Roadblocks are fixed statics placed once at spawn — no per-unit pass.
      if (u.role === 'block') continue;
      this.stepChase(u, dt, p);
    }

    // ── roadblocks (heat ≥ 4) + spikes (heat 5) ───────────────────────
    if (this.heat >= 4 && !this.units.some((u) => u.role === 'block')) {
      this.spawnRoadblock(p.idx);
    }
    for (let i = this.units.length - 1; i >= 0; i--) {
      if (this.units[i].role === 'block' && this.idxGap(this.units[i].idx, p.idx) > 40) this.removeUnit(i);
    }
    if (this.heat >= 5) {
      this.spikeCd -= dt;
      // Spikes within 200 samples AHEAD (wrapped on closed spines; anything
      // behind reads negative and stays counted, as the open-track scan did).
      const live = this.spikes.filter((s) => s.t > 0 && this.idxGap(p.idx, s.idx) < 200).length;
      if (this.spikeCd <= 0 && live < 2) {
        this.spawnSpike(p.idx + 60);
        this.spikeCd = 20;
      }
    }
    for (let i = this.spikes.length - 1; i >= 0; i--) {
      const s = this.spikes[i];
      s.t -= dt;
      if (s.t <= 0 || this.idxGap(s.idx, p.idx) > 10) {
        this.scene.remove(s.group);
        (s.group.children[0] as THREE.Mesh).geometry.dispose(); // slab geo is per-spike
        this.spikes.splice(i, 1);
        continue;
      }
      if (Math.abs(this.idxGap(s.idx, p.idx)) < 2 && Math.abs(p.lateral) < 6) {
        this.vehicle.applySpike(Math.sign(this.signedLateral(p)) || 1, 4);
      }
    }

    // ── shared strobe phase (§5.2: emissive flip on one phase) ─────────
    // House bloom rule (threshold pinned 1.0): coloured ≤ 1.1 — the old
    // 1.2 + 5.5·sin peak (~6.7) wrapped every cruiser in a solid glow blob
    // ("the blinking lights look strange"), not a flash.
    this.strobePhase += dt * 6.5;
    this.mats.red.emissiveIntensity = 0.45 + 0.65 * Math.max(0, Math.sin(this.strobePhase));
    this.mats.blue.emissiveIntensity = 0.45 + 0.65 * Math.max(0, Math.sin(this.strobePhase + Math.PI));
  }

  private raiseHeat(): void {
    if (this.heat < 5) this.heat++;
  }

  /** Chase unit: pure pursuit at rubber-banded pace, lane-slot fan, pit at heat ≥ 3. */
  private stepChase(u: Unit, dt: number, p: PlayerState): void {
    const veh = u.veh!;
    const st = u.st!;
    // F1 fix: idx is a TRUE sample index — advance/distance maths use the true
    // arc step (arcStep), not the nominal spacing, so idx ↔ arc conversions
    // land exactly on samples instead of drifting up to ~0.6 m per lap.
    const spacing = this.spine.arcStep;
    // PHYSICS-AI: project the fresh chassis pose — u.idx / u.lateral become
    // MEASURED (the director's gap maths reads them).
    const t = veh.chassis.translation();
    project(this.spine, t.x, t.z, Math.round(u.idx), _proj);
    u.idx = _proj.arc / spacing;
    u.lateral = _proj.lateral;
    // Off-ribbon net: a stale projection hint can send pure pursuit off the
    // shoulder (operator crop: cruiser parked in the tree line). Restage
    // behind the player on the unit's slot — same teleport idiom as the
    // wall re-stage — instead of letting the unit wander the terrain.
    if (Math.abs(u.lateral) > this.spine.def.roadWidth / 2 + 5) {
      const restage = this.wrapIdx(p.idx - 8);
      veh.placeAt(restage * spacing, u.slot * 2.3);
      const tc = veh.chassis.translation();
      project(this.spine, tc.x, tc.z, Math.round(restage), _proj);
      u.idx = _proj.arc / spacing;
      u.lateral = _proj.lateral;
    }
    const gap = this.idxGap(u.idx, p.idx); // + = player ahead (wrapped on loops)
    const half = this.spine.def.roadWidth / 2 - 1;
    const sLat = this.signedLateral(p); // surfaceAt is |·|; pit needs the sign

    // Pit attempts (§5.2 heat 3): close enough → match the player's line.
    const pit = this.heat >= PIT_HEAT && Math.abs(gap) < 6;
    const standstill = p.speed < 10;
    let target: number;
    let targetLat: number;

    if (u.peel > 0) {
      // Post-pit peel-off: back away for a moment instead of riding the
      // chassis (the knock itself is physical now — this just makes the unit
      // withdraw before it can wedge).
      u.peel -= dt;
      target = Math.max(0, p.speed - 10);
      targetLat = THREE.MathUtils.clamp(-sLat, -half, half);
    } else {
      // Rubber-band: tail the player. gap = p.idx − u.idx (+ = player ahead), so
      // a POSITIVE gap means the unit has fallen BEHIND and must close; a
      // NEGATIVE gap means it overshot ahead and eases off to re-form the tail.
      // Phase 21: the base speed never goes negative — a reversing player used
      // to make the whole fleet mirror-drive in reverse.
      target = Math.max(0, p.speed);
      if (gap > 25) target += 8;         // dropped behind: close the gap
      else if (gap < -20) target -= 6;   // overshot ahead: ease back
      // Bust range: a slow or stopped player gets SURROUNDED, not tailed —
      // trailing units drive in instead of holding the rubber-band distance.
      if (p.speed < 10 && gap > 2) target = Math.max(target, 14);
      target = THREE.MathUtils.clamp(target, 0, 50);
      // Stand-off AT SPEED ONLY: at a standstill (bust range) closing in is
      // exactly what we want — the surround closes to CONTACT distance and
      // HOLDS. Phase 21: the window is 3.5 samples (7 m at the 2 m spine
      // spacing) and the hold is WORLD distance, not arc: bust counts centre
      // distance (BUST_DIST 5), so an arc-only hold plus a lane-slot offset
      // parked the unit at ~5.1 m — outside bust range forever. 4.4 m sits
      // inside the bust window and outside the ~4.5 m body-contact shell.
      if (p.speed >= 10 && Math.abs(gap) < 3.5) target = Math.max(0, p.speed - 8);
      if (standstill && Math.hypot(gap * spacing, u.lateral - sLat) < 4.4) target = 0;

      // Roadblock moment belongs to the wall: chases re-stage behind the
      // player instead of parking nose-to-tail in the wall's approach.
      // Phase 21: idxGap instead of raw indices — on closed circuits the raw
      // comparison read seam-adjacent samples backwards. PHYSICS-AI: the
      // re-stage is a real chassis teleport (placeAt), re-projected at once.
      let wall: Unit | null = null;
      for (const b of this.units) if (b.role === 'block') { wall = b; break; }
      if (wall) {
        const wg = this.idxGap(p.idx, wall.idx);   // + = wall ahead of player
        const ug = this.idxGap(u.idx, p.idx);      // + = player ahead of unit
        if (wg > -6 && wg < 60 && ug > 0 && ug < 8) {
          const restage = this.wrapIdx(p.idx - 8);
          veh.placeAt(restage * spacing, u.lateral);
          const tc = veh.chassis.translation();
          project(this.spine, tc.x, tc.z, Math.round(restage), _proj);
          u.idx = _proj.arc / spacing;
          u.lateral = _proj.lateral;
        }
      }

      // Lane slots + pairwise separation (Phase 21, model unchanged): slots
      // fan the field ±2.3 m around the tracked line; a close neighbour pushes
      // the target further out before the bodies overlap. Standstill narrows
      // the fan to ±1.6 m (world hold 4.4 + 1.6 = 4.68 m, still inside
      // BUST_DIST 5) and skips the push — converging units would otherwise
      // shove each other back out of bust range.
      targetLat = pit
        ? sLat
        : standstill
          ? THREE.MathUtils.clamp(sLat + u.slot * 1.6, -half, half)
          : THREE.MathUtils.clamp(sLat * 0.7 + u.slot * 2.3, -half, half);
      if (!pit && !standstill) {
        for (const o of this.units) {
          if (o === u || o.role !== 'chase' || !o.veh) continue;
          if (Math.abs(this.idxGap(u.idx, o.idx)) * spacing < 6 &&
              Math.abs(o.lateral - targetLat) < 1.9) {
            targetLat += targetLat >= o.lateral ? 1.4 : -1.4;
          }
        }
        targetLat = THREE.MathUtils.clamp(targetLat, -half, half);
      }
    }

    // ── PHYSICS-AI drive tail: pure pursuit at the directed line + P-control
    // pace → Controls → deferred-force handoff (applyControls → syncSuspension
    // → postStep; the queued forces land in the next frame's single step). ──
    driveAi(this.spine, veh, st, _proj.arc, targetLat, target);
    const c = st.ctl;
    veh.applyControls(dt, c);
    veh.syncSuspension(dt);
    veh.postStep(dt);
    u.speed = veh.forwardSpeed; // measured (cull + debug read it)
    // S25 (D14): cruiser wheels spin — rate = speed / wheel radius, nose at
    // local −Z so the sign convention matches the civvy fleet (wheelSpin
    // decreases with forward speed). Roadblocks hold speed 0: frozen wheels.
    u.wheelSpin -= (u.speed * dt) / u.wheelR;
    // Jitter fix (operator 2026-12-15): no matrix writes in the sim pass —
    // the cruiser visuals ride render(alpha) at the loop's interpolation.

    // Contact bookkeeping (§5.1): PHYSICS-AI — the knockback itself is the
    // solver's now (chassis colliders; the scripted impulse was a stand-in
    // from the kinematic no-collider era, when teleporting a body onto the
    // chassis read as the rear-end "car jump"). The trigger stays: pit window
    // hit → cooldown, peel-off, heat raise, evade reset.
    u.contactCd -= dt;
    if (pit && Math.abs(gap) < 3 && Math.abs(sLat - u.lateral) < 1.4 && u.contactCd <= 0) {
      u.contactCd = 2.5;
      u.peel = 2.5;
      this.raiseHeat();
      this.evadeT = 0;
    }
  }

  /**
   * Signed lateral on the same side basis placeUnit uses (+side = +sx/+sz),
   * rebuilt from the spine sample: surfaceAt() returns |offset| only.
   */
  private signedLateral(p: PlayerState): number {
    const s = this.spine.samples[
      THREE.MathUtils.clamp(Math.round(p.idx), 0, this.spine.samples.length - 1)
    ];
    return (p.pos.x - s.x) * s.sx + (p.pos.z - s.z) * s.sz;
  }

  /** Pursuit over (escaped/busted banner): the shared world keeps stepping
   *  for the player, so the chase chassis must keep their suspension alive —
   *  full brake, zero steer, sync pose — or they sink through the road. */
  private holdUnits(dt: number): void {
    for (const u of this.units) {
      if (u.role !== 'chase' || !u.veh || !u.st) continue;
      const c = u.st.ctl;
      c.throttle = 0; c.brake = 1; c.steer = 0; c.handbrake = false;
      u.veh.applyControls(dt, c);
      u.veh.syncSuspension(dt);
      u.veh.postStep(dt);
      // Jitter fix: render(alpha) owns the visual pass now.
    }
  }

  /** Render-phase pass (main.ts render callback): compose every chase
   *  unit's visual from its INTERPOLATED pose. Roadblocks are fixed
   *  statics placed once at spawn and never ride this pass. */
  render(alpha: number): void {
    for (const u of this.units) {
      if (u.role !== 'chase' || !u.veh || !u.st) continue;
      this.placeUnit(u, alpha);
    }
  }

  /** PHYSICS-AI: compose a chase unit's visual from its chassis pose —
   *  position = chassis translation with the ride-drop hang (the ground-
   *  referenced template hangs rideDrop below the chassis origin, the same
   *  hang the hero shell uses), YAW-ONLY attitude (cruisers were rendered
   *  yaw-only before, and the strobe rig + boxy silhouette read best
   *  without suspension roll). Roadblocks are fixed statics placed once at
   *  spawn and never reach this path. */
  private placeUnit(u: Unit, alpha: number): void {
    const veh = u.veh!;
    // Jitter fix: the INTERPOLATED render pose (prev→cur across the last sim
    // step at the loop's alpha) — the raw 60 Hz chassis pose written from the
    // sim step stuttered against the interpolated hero at ≠60 Hz renders.
    veh.renderPose(alpha, _poseP, _quatP);
    u.group.position.set(_poseP.x, _poseP.y - veh.rideDrop, _poseP.z);
    _euler.setFromQuaternion(_quatP, 'YXZ');
    u.group.rotation.y = _euler.y;
    // S25 (D14): spin the wheel meshes (rotation.x = the sim-pass accumulator;
    // the render pass only READS state — the jitter-fix contract holds).
    for (const wm of u.wheelMeshes) wm.rotation.x = u.wheelSpin;
  }

  /** S25 (D14) contract probe: per-unit wheel state (debug hook — allocates,
   *  never per-frame). Roadblocks report speed 0 with frozen spin. */
  wheelSpinProbe(): { spin: number; speed: number; role: Role }[] {
    return this.units.map((u) => ({ spin: u.wheelSpin, speed: u.speed, role: u.role }));
  }

  private unitPos(u: Unit, out: THREE.Vector3): THREE.Vector3 {
    const t = u.body.translation();
    return out.set(t.x, t.y, t.z);
  }

  /** Phase 23 — cruiser visual: the operator's gallo-99 GLB (bank-loaded)
   *  with the shared strobe rig parked on its lightbar offset, else the
   *  procedural silhouette. Meshes/geos are bank- or module-shared, so
   *  removeUnit() keeps its no-dispose contract. */
  private buildCruiser(): THREE.Group {
    const unit = getCarBank()?.police ?? null;
    if (!unit) {
      // Procedural fallback: buildCruiserMesh already carries the four S25
      // spin rims in userData.wheelMeshes; the tyre radius is the spin rate.
      const g = buildCruiserMesh(this.mats);
      g.userData.wheelR = 0.34;
      return this.attachHeadlight(g);
    }
    const group = new THREE.Group();
    for (const e of unit.meshes) group.add(new THREE.Mesh(e.geo, e.mat));
    // S25 (D14): the gallo's wheels ride the loader's wheel split — one mesh
    // per (wheel × material), geo centred on its axle, positioned at the
    // template-space centre; placeUnit turns rotation.x at speed/radius.
    const wheelMeshes: THREE.Mesh[] = [];
    for (const w of unit.wheels) {
      const wm = new THREE.Mesh(w.geo, w.mat);
      wm.position.copy(w.center);
      group.add(wm);
      wheelMeshes.push(wm);
    }
    group.userData.wheelMeshes = wheelMeshes;
    group.userData.wheelR = unit.wheelRadius ?? 0.34;
    const lb = unit.lightbar ?? new THREE.Vector3(0, 1.4, 0);
    // Operator 2026-12-14 ("the blinking lights ... not in the right
    // position"): the rig used to ride the model's lightbar anchor lifted
    // +0.12 — on bodies whose anchor sits low or behind the greenhouse the
    // boxes hung off the trunk like luggage. Seat them on the ROOFLINE
    // instead: the unit's own body bbox top, bar base sunk 6 cm into it,
    // and the anchor's z kept only while it reads as roof-front.
    let roofY = 0;
    for (const e of unit.meshes) {
      if (!e.geo.boundingBox) e.geo.computeBoundingBox();
      const bb = e.geo.boundingBox!;
      if (bb.max.y > roofY) roofY = bb.max.y;
    }
    const barZ = lb.z > -0.75 && lb.z < 0.45 ? lb.z : -0.15;
    // Lens capsules seated ON the housing bar (bar top at roofY + 0.07).
    const housing = new THREE.Mesh(strobeBarGeo, strobeBarMat);
    housing.position.set(0, roofY + 0.035, barZ);
    const red = new THREE.Mesh(getStrobeGeo(), this.mats.red);
    red.position.set(-0.3, roofY + 0.11, barZ);
    const blue = new THREE.Mesh(getStrobeGeo(), this.mats.blue);
    blue.position.set(0.3, roofY + 0.11, barZ);
    group.add(housing, red, blue);
    return this.attachHeadlight(group);
  }

  /** Goal batch 10 (operator: "all opponents and cops get proper front
   *  (point) lights, don't use fake geometry"): a nose-mounted spot cone
   *  rides the cruiser GROUP — the chassis transform (placeUnit for chase
   *  units, the fixed spawn pose for roadblocks) carries it, and local −Z
   *  is the nose (the template-space convention). Spot, not point: the
   *  rivals.ts round-5 rule — an omnidirectional point at the nose floods
   *  the cruiser's OWN rear deck from inside. The mood gate (setLightsOn)
   *  owns visible + intensity; the build applies the CURRENT gate so a
   *  mid-race spawn reads correctly. */
  private attachHeadlight(group: THREE.Group): THREE.Group {
    const hl = new THREE.SpotLight(0xffe9c4, 0, 50, 0.36, 0.35, 1.25);
    hl.visible = false;
    hl.position.set(0, 0.8, -2.5); // past the gallo's 4.74 m nose
    const lt = new THREE.Object3D();
    // Target far ahead + slightly low so the cone lands on the road past the
    // bodywork (the rivals.ts place() recipe, in group-local space).
    lt.position.set(0, -0.5, -14);
    hl.target = lt;
    group.add(hl, lt);
    group.userData.headLight = hl;
    if (this.lightsOn) { hl.visible = true; hl.intensity = 90; }
    return group;
  }

  /** Goal batch 10: the cruiser nose-light mood gate — the same night/
   *  twilight window as the hero/rival rigs (main.ts applyMood). Spawns
   *  mid-race read the flag at build (attachHeadlight). */
  setLightsOn(on: boolean): void {
    this.lightsOn = on;
    for (const u of this.units) {
      const hl = u.group.userData.headLight as THREE.SpotLight | undefined;
      if (hl) { hl.visible = on; hl.intensity = on ? 90 : 0; }
    }
  }

  /** Goal batch 10 evidence probe: the nose-light rig census — how many
   *  live cruisers exist, how many carry a REAL SpotLight on the group (the
   *  operator's "don't use fake geometry" rule), and how many the mood gate
   *  currently lights. Debug hook — allocates. */
  lightsCensus(): { units: number; withSpot: number; lit: number } {
    let withSpot = 0, lit = 0;
    for (const u of this.units) {
      const hl = u.group.userData.headLight as THREE.SpotLight | undefined;
      if (hl && hl.isSpotLight) withSpot++;
      if (hl && hl.visible && hl.intensity > 0) lit++;
    }
    return { units: this.units.length, withSpot, lit };
  }

  private spawnChase(idx: number): void {
    // Open spines keep the old ±margin clamp (bodies never spawn on the
    // extreme samples); closed spines wrap.
    const clamped = this.spine.def.closed
      ? this.wrapIdx(idx)
      : THREE.MathUtils.clamp(idx, 4, this.spine.samples.length - 5);
    // PHYSICS-AI: the cruiser is a dynamic RapierVehicle chassis — the same
    // suspension + tyre model the player drives — staged on the ribbon at
    // its slot. The vehicle owns its colliders, so contact with the player
    // is the solver's job (the MOTION-era kinematic-no-collider workaround
    // and the scripted PIT impulse are both retired — a dynamic chassis
    // cannot teleport-eject, which was the rear-end "car jump").
    // Phase 21: lane-slot fan (−1 / 0 / +1) from a monotonic spawn counter.
    const slot = (this.spawnSerial++ % 3) - 1;
    const group = this.buildCruiser();
    // S26 (D15): the cruiser's chassis hull from its built visual bbox —
    // one path for the GLB unit and the procedural cruiserMesh alike (the
    // group sits at the origin while building, so world bbox = template).
    const bb = new THREE.Box3().setFromObject(group);
    const shape = chassisShapeFor(
      (bb.max.x - bb.min.x) / 2, (bb.max.z - bb.min.z) / 2,
    );
    const veh = new RapierVehicle(this.physics, this.spine, shape);
    veh.placeAt(clamped * this.spine.arcStep, slot * 2.3);
    this.scene.add(group);
    this.units.push({
      body: veh.chassis, veh, st: newAiScratch(), group,
      idx: clamped, lateral: slot * 2.3, speed: 0, role: 'chase',
      contactCd: 0, peel: 0, slot, ...this.wheelBits(group),
    });
  }

  /** S25 (D14): the spin-wheel state buildCruiser parked in userData. */
  private wheelBits(group: THREE.Group): Pick<Unit, 'wheelSpin' | 'wheelMeshes' | 'wheelR'> {
    return {
      wheelSpin: 0,
      wheelMeshes: (group.userData.wheelMeshes as THREE.Mesh[] | undefined) ?? [],
      wheelR: (group.userData.wheelR as number | undefined) ?? 0.34,
    };
  }

  private spawnRoadblock(playerIdx: number): void {
    // First blocking straight ≥60 samples ahead; closed spines search the
    // ring wrapped, open spines fall back to the last spot.
    const ahead = this.spine.def.closed
      ? this.blockSpots.find((b) => this.idxGap(playerIdx, b) > 60)
      : this.blockSpots.find((b) => b > playerIdx + 60);
    const spot = ahead ?? this.blockSpots[this.blockSpots.length - 1];
    if (spot === undefined) return;
    const half = this.spine.def.roadWidth / 2;
    for (const frac of BLOCK_SLOT_FRACS) {
      const lat = frac * half;
      const idx = spot;
      const s = this.spine.samples[idx];
      // MOTION fix: FIXED, not kinematic — a kinematic wall teleports onto
      // the chassis and pops it (same "car jump" root cause as the chase
      // units); a static cuboid is a stable hit the dynamic chassis bounces
      // off. The collider stays so frontal contact is real ("drive through
      // everything" ends: the wall holds).
      const body = this.physics.world.createRigidBody(
        RAPIER.RigidBodyDesc.fixed()
          .setTranslation(s.x + s.sx * lat, 0.55 + s.elev + getGroundGap(), s.z + s.sz * lat),
      );
      this.physics.world.createCollider(RAPIER.ColliderDesc.cuboid(0.95, 0.4, 2.1), body);
      const group = this.buildCruiser();
      // PHYSICS-AI: the wall is a fixed static — its visual is placed ONCE
      // at spawn (the old per-frame stepBlock pass is retired). Phase 21:
      // roadblock units face the ONCOMING player (+tangent yaw — the same
      // convention opposing traffic uses); a wall parked facing away reads
      // as a traffic jam, not a barricade.
      // Goal batch 7: the visual seats ON the road surface (the cruiser
      // template's base is y=0 = road level) + the road lift — the old flat
      // 0 buried it under the ribbon on any elevated sample.
      group.position.set(s.x + s.sx * lat, s.elev + getGroundGap(), s.z + s.sz * lat);
      group.rotation.y = Math.atan2(s.tx, s.tz);
      this.scene.add(group);
      this.units.push({ body, veh: null, st: null, group, idx, lateral: lat, speed: 0, role: 'block', contactCd: 0, peel: 0, slot: 0, ...this.wheelBits(group) });
    }
  }

  private spawnSpike(idx: number): void {
    const clamped = this.spine.def.closed
      ? this.wrapIdx(idx)
      : THREE.MathUtils.clamp(idx, 4, this.spine.samples.length - 5);
    const s = this.spine.samples[clamped];
    const group = new THREE.Group();
    const slab = new THREE.Mesh(
      new THREE.BoxGeometry(this.spine.def.roadWidth - 1, 0.06, 0.8), this.spikeMat,
    );
    group.add(slab);
    // Goal batch 7: on the road surface + the road lift (same latent fix as
    // the roadblock visual — the flat 0.06 buried the strip on crests).
    group.position.set(s.x, s.elev + getGroundGap() + 0.06, s.z);
    group.rotation.y = Math.atan2(-s.tx, -s.tz);
    this.scene.add(group);
    this.spikes.push({ idx: clamped, group, t: 40 });
  }

  private removeUnit(i: number): void {
    const u = this.units[i];
    // PHYSICS-AI: a chase unit leaves the world through its vehicle
    // (controller + chassis body in one); roadblocks are plain fixed
    // statics. The shared world persists across modes — a leaked chassis
    // would chase the player into the next session.
    if (u.veh) u.veh.dispose();
    else this.physics.world.removeRigidBody(u.body);
    this.scene.remove(u.group); // meshes are module-shared — no dispose
    this.units.splice(i, 1);
  }

  dispose(): void {
    this.running = false;
    for (let i = this.units.length - 1; i >= 0; i--) this.removeUnit(i);
    for (const s of this.spikes) this.scene.remove(s.group);
    this.spikes.length = 0;
    this.heat = 0;
    this.result = null;
    this.nearestDist = 999;
    this.approachRate = 0;
  }
}

const tmpV = new THREE.Vector3();
// PHYSICS-AI scratch (zero-alloc house rule): the shared projection target
// the director steps against, plus the euler placeUnit uses to extract the
// cruiser's yaw from its (interpolated) chassis attitude.
const _proj = newProjection();
const _euler = new THREE.Euler();
// Jitter-fix scratch: interpolated render pose output (zero per-frame alloc).
const _poseP = new THREE.Vector3();
const _quatP = new THREE.Quaternion();