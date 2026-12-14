import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { PhysicsWorld } from '../physics/world';
import type { RibbonFrame, TrackSpine } from '../world/track';
import type { RapierVehicle } from '../physics/vehicle';
import { applyStrobePalette, buildCruiserMesh, createCruiserMats, type CruiserMats } from '../cars/cruiserMesh';
import { getCarBank } from '../cars/glbCars';

// Phase 23 — strobe rig for the GLB cruiser: the gallo-99 model ships its own
// lightbar mesh, but the pursuit flash rides the director's SHARED red/blue
// materials (step() flips their emissive on one phase), so the rig is two
// boxes parked on the model's lightbar offset. Module-shared, teardown-safe.
const strobeGeo = new THREE.BoxGeometry(0.55, 0.16, 0.24);
strobeGeo.userData.shared = true;

// TDD §5.2 — police pursuit. Cruisers are KINEMATIC bodies (§5.1: velocity +
// spin knockback, never full rigid bodies): scripted along the spline, they
// shove the dynamic player chassis on contact. The HeatDirector runs 1–5:
// chase → tighter pursuit → pit attempts → roadblocks → spike strips, with
// escape (evade 10 s at heat 1) and busted (pinned at standstill) as ends.
//
// MOTION batch (operator: "police are often bumping into the player from
// behind making the car jump"): chase units keep their kinematic body (the
// unitPos translation reads) but LOSE the collider — a kinematic-position
// body teleported onto the dynamic chassis ejects it violently, which is the
// rear-end "car jump". The scripted PIT impulse (lateral + yaw, y: 0) is the
// only chase-unit contact left. Roadblocks become FIXED statics so frontal
// contact is a stable hit instead of another teleport pop. Placement reads
// the continuous ribbon frame (sampleAt), not a rounded sample index — the
// "stop motion and jumping/jagged/glitching choppy movements" fix.
//
// ROAD & CIRCUIT batch: on closed circuits every index path wraps modulo the
// unique sample count — spawn offsets, the 400 m cull, the rubber-band gap,
// unit placement, the roadblock/spike searches and lifetimes — the ring has
// no ends. Roadblock slot laterals derive from roadWidth/2, never hardcoded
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
  body: RAPIER.RigidBody;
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
}

interface Spike {
  idx: number;
  group: THREE.Group;
  t: number;
}

/** Units per heat level (§5.2 table): 1 cruiser … max units. */
const UNITS_PER_HEAT = [1, 2, 2, 3, 4];
const CAR_MASS = 1400;          // kg — KNOBS.density chassis, for impulse maths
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
    let k = 0;
    for (const u of this.units) {
      if (u.role === 'chase') {
        u.idx = this.wrapIdx(playerIdx - 38 - (k % 3) * 14);
        u.lateral = u.slot * 2.3;
        k++;
      }
    }
    for (const sp of this.spikes) this.scene.remove(sp.group);
    this.spikes.length = 0;
  }

  get active(): boolean { return this.running; }

  update(dt: number, p: PlayerState): void {
    if (!this.running || this.result) return;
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
      // Closed spines measure the SHORT way round the loop for the cull.
      if (u.role === 'chase' && Math.abs(this.idxGap(u.idx, p.idx)) * spacing > 400) this.removeUnit(i);
    }

    // ── per-unit AI ───────────────────────────────────────────────────
    for (const u of this.units) {
      if (u.role === 'block') { this.stepBlock(u, p); continue; }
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
    this.strobePhase += dt * 6.5;
    this.mats.red.emissiveIntensity = 1.2 + 5.5 * Math.max(0, Math.sin(this.strobePhase));
    this.mats.blue.emissiveIntensity = 1.2 + 5.5 * Math.max(0, Math.sin(this.strobePhase + Math.PI));
  }

  private raiseHeat(): void {
    if (this.heat < 5) this.heat++;
  }

  /** Chase unit: intercept lateral, rubber-banded speed, pit at heat ≥ 3. */
  private stepChase(u: Unit, dt: number, p: PlayerState): void {
    // F1 fix: idx is a TRUE sample index — advance/distance maths use the true
    // arc step (arcStep), not the nominal spacing, so idx ↔ arc conversions
    // land exactly on samples instead of drifting up to ~0.6 m per lap.
    const spacing = this.spine.arcStep;
    const gap = this.idxGap(u.idx, p.idx); // + = player ahead (wrapped on loops)
    const half = this.spine.def.roadWidth / 2 - 1;
    const sLat = this.signedLateral(p); // surfaceAt is |·|; pit needs the sign

    // Post-pit peel-off: a kinematic body parked on top of the chassis keeps
    // shoving every step and stalls the player. Back away for a moment.
    if (u.peel > 0) {
      u.peel -= dt;
      u.speed = Math.max(0, p.speed - 10);
      u.idx += (u.speed / spacing) * dt;
      u.lateral += THREE.MathUtils.clamp(-sLat - u.lateral, -3 * dt, 3 * dt);
      this.placeUnit(u);
      return;
    }

    // Rubber-band: tail the player. gap = p.idx − u.idx (+ = player ahead), so
    // a POSITIVE gap means the unit has fallen BEHIND and must close; a
    // NEGATIVE gap means it overshot ahead and eases off to re-form the tail.
    // Phase 21: the base speed never goes negative — a reversing player used
    // to make the whole fleet mirror-drive in reverse.
    let target = Math.max(0, p.speed);
    if (gap > 25) target += 8;         // dropped behind: close the gap
    else if (gap < -20) target -= 6;   // overshot ahead: ease back
    // Bust range: a slow or stopped player gets SURROUNDED, not tailed —
    // trailing units drive in instead of holding the rubber-band distance.
    if (p.speed < 10 && gap > 2) target = Math.max(target, 14);
    u.speed = THREE.MathUtils.clamp(target, 0, 50);
    // Stand-off AT SPEED ONLY: a kinematic body overlapping the chassis stalls
    // it. At a standstill (bust range) closing in is exactly what we want.
    // Phase 21: window widened 2.5 → 3.5 samples (5 → 7 m at the 2 m spine
    // spacing) — the old edge fired only once the 4.6 m cruiser was already
    // overlapping the chassis and shoving it every step.
    if (p.speed >= 10 && Math.abs(gap) < 3.5) u.speed = Math.max(0, p.speed - 8);
    // Phase 21: at a standstill the surround closes to CONTACT distance and
    // HOLDS. A kinematic body overlapping the chassis shoves it every step,
    // and bust needs close >= 2 — so with one unit (heat 1) the old code
    // ground the parked player forever (operator: cops "very strange").
    // The hold is WORLD distance, not arc: bust counts centre distance
    // (BUST_DIST 5), so an arc-only hold plus a lane-slot offset parked the
    // unit at ~5.1 m — outside bust range forever. 4.4 m sits inside the
    // bust window and outside the ~4.5 m body-contact shell.
    const standstill = p.speed < 10;
    if (standstill && Math.hypot(gap * spacing, u.lateral - sLat) < 4.4) u.speed = 0;
    u.idx += (u.speed / spacing) * dt;

    // Roadblock moment belongs to the wall: chases phase through kinematic
    // walls and would otherwise park nose-to-tail in the player's approach.
    // Phase 21: idxGap instead of raw indices — on closed circuits the raw
    // comparison read seam-adjacent samples backwards (wall near idx ~0 vs
    // player near ~2300 looked "behind", so the hold never fired).
    const wall = this.units.find((b) => b.role === 'block');
    if (wall) {
      const wg = this.idxGap(p.idx, wall.idx);   // + = wall ahead of player
      const ug = this.idxGap(u.idx, p.idx);      // + = player ahead of unit
      if (wg > -6 && wg < 60 && ug > 0 && ug < 8) u.idx = this.wrapIdx(p.idx - 8);
    }

    // Pit attempts (§5.2 heat 3): close enough → match the player's line.
    const pit = this.heat >= PIT_HEAT && Math.abs(gap) < 6;
    // Phase 21: lane slots + pairwise separation. Every unit used to track
    // sLat·0.7 into the SAME line, so a 3-cruiser heat stacked nose-to-tail
    // on the player's bumper (operator: cops "acting very strange"). Slots
    // fan the field ±2.3 m around the tracked line; a close neighbour pushes
    // the target further out before the bodies overlap.
    // Phase 21: standstill surround narrows the fan to ±1.6 m (world hold
    // 4.4 m + 1.6 m fan = 4.68 m, still inside BUST_DIST 5) and skips the
    // pairwise push — every unit converging on one line would otherwise
    // shove itself back out of bust range.
    let targetLat = pit
      ? sLat
      : standstill
        ? THREE.MathUtils.clamp(sLat + u.slot * 1.6, -half, half)
        : THREE.MathUtils.clamp(sLat * 0.7 + u.slot * 2.3, -half, half);
    if (!pit && !standstill) {
      for (const o of this.units) {
        if (o === u || o.role !== 'chase') continue;
        if (Math.abs(this.idxGap(u.idx, o.idx)) * spacing < 6 &&
            Math.abs(o.lateral - targetLat) < 1.9) {
          targetLat += targetLat >= o.lateral ? 1.4 : -1.4;
        }
      }
      targetLat = THREE.MathUtils.clamp(targetLat, -half, half);
    }
    u.lateral += THREE.MathUtils.clamp(targetLat - u.lateral, -3 * dt, 3 * dt);

    this.placeUnit(u);

    // Contact knockback (§5.1): lateral impulse + spin + speed loss, cooldown.
    // Impulses in N·s: −12 % of linear momentum + 1.8 m/s sideways (1.8 t car).
    u.contactCd -= dt;
    if (pit && Math.abs(gap) < 3 && Math.abs(sLat - u.lateral) < 1.4 && u.contactCd <= 0) {
      u.contactCd = 2.5;
      u.peel = 2.5;
      const side = Math.sign(sLat - u.lateral) || 1;
      const q = this.vehicle.chassis.rotation();
      tmpQ.set(q.x, q.y, q.z, q.w);
      tmpV.set(1, 0, 0).applyQuaternion(tmpQ); // player right
      const lv = this.vehicle.chassis.linvel();
      this.vehicle.chassis.applyImpulse({
        x: lv.x * -0.12 * CAR_MASS + tmpV.x * side * 1.8 * CAR_MASS,
        y: 0,
        z: lv.z * -0.12 * CAR_MASS + tmpV.z * side * 1.8 * CAR_MASS,
      }, true);
      this.vehicle.chassis.applyTorqueImpulse({ x: 0, y: side * 0.4, z: 0 }, true);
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

  /** Roadblock wall: parked across the road until the player commits. */
  private stepBlock(u: Unit, p: PlayerState): void {
    u.speed = 0;
    this.placeUnit(u);
    void p;
  }

  private placeUnit(u: Unit): void {
    // MOTION fix (operator: "stop motion and jumping/jagged/glitching choppy
    // movements"): the old wrapIdx(Math.round(u.idx)) snapped every cruiser
    // to an integer sample each frame — at pursuit speed that's a whole-
    // sample hop per frame. sampleAt() interpolates the enclosing samples
    // continuously (closed spines wrap across the seam, open spines clamp
    // internally), so wrapIdx stays only for spawn / idxGap logic.
    // F1 fix: idx → arc via the TRUE arcStep (nominal spacing drifts up to
    // ~0.6 m per lap and would offset units from their own idx semantics).
    this.spine.sampleAt(u.idx * this.spine.arcStep, _frame);
    const x = _frame.x + _frame.sx * u.lateral;
    const z = _frame.z + _frame.sz * u.lateral;
    // MOTION: only chase units are kinematic bodies any more (roadblocks are
    // FIXED statics — setNextKinematicTranslation on them would be a no-op;
    // the role gate keeps the intent explicit). Scratch vector: the old
    // { x, y, z } literal allocated per unit per frame.
    if (u.role === 'chase') {
      _kine.x = x; _kine.y = 0.55; _kine.z = z;
      u.body.setNextKinematicTranslation(_kine);
    }
    u.group.position.set(x, 0, z);
    // Phase 21: roadblock units face the ONCOMING player (−tangent, the same
    // yaw convention opposing traffic uses) — a wall parked facing away reads
    // as a traffic jam, not a barricade.
    u.group.rotation.y = u.role === 'block'
      ? Math.atan2(_frame.tx, _frame.tz)
      : Math.atan2(-_frame.tx, -_frame.tz);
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
    if (!unit) return buildCruiserMesh(this.mats);
    const group = new THREE.Group();
    for (const e of unit.meshes) group.add(new THREE.Mesh(e.geo, e.mat));
    const lb = unit.lightbar ?? new THREE.Vector3(0, 1.4, 0);
    const red = new THREE.Mesh(strobeGeo, this.mats.red);
    red.position.set(lb.x - 0.3, lb.y + 0.12, lb.z);
    const blue = new THREE.Mesh(strobeGeo, this.mats.blue);
    blue.position.set(lb.x + 0.3, lb.y + 0.12, lb.z);
    group.add(red, blue);
    return group;
  }

  private spawnChase(idx: number): void {
    // Open spines keep the old ±margin clamp (bodies never spawn on the
    // extreme samples); closed spines wrap.
    const clamped = this.spine.def.closed
      ? this.wrapIdx(idx)
      : THREE.MathUtils.clamp(idx, 4, this.spine.samples.length - 5);
    // MOTION fix (operator: "police are often bumping into the player from
    // behind making the car jump"): the chase body stays KINEMATIC (unitPos
    // reads its translation every frame) but LOSES its collider — a
    // kinematic-position body teleported onto the dynamic chassis ejects it
    // violently (Rapier's penetration correction), which is exactly the
    // rear-end "car jump". The scripted PIT impulse in stepChase (lateral +
    // yaw torque, y: 0) is the only chase-unit contact left.
    const body = this.physics.world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(this.spine.samples[clamped].x, 0.55, this.spine.samples[clamped].z),
    );
    const group = this.buildCruiser();
    this.scene.add(group);
    // Phase 21: lane-slot fan (−1 / 0 / +1) from a monotonic spawn counter.
    const slot = (this.spawnSerial++ % 3) - 1;
    this.units.push({ body, group, idx: clamped, lateral: slot * 2.3, speed: 0, role: 'chase', contactCd: 0, peel: 0, slot });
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
          .setTranslation(s.x + s.sx * lat, 0.55, s.z + s.sz * lat),
      );
      this.physics.world.createCollider(RAPIER.ColliderDesc.cuboid(0.95, 0.4, 2.1), body);
      const group = this.buildCruiser();
      this.scene.add(group);
      this.units.push({ body, group, idx, lateral: lat, speed: 0, role: 'block', contactCd: 0, peel: 0, slot: 0 });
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
    group.position.set(s.x, 0.06, s.z);
    group.rotation.y = Math.atan2(-s.tx, -s.tz);
    this.scene.add(group);
    this.spikes.push({ idx: clamped, group, t: 40 });
  }

  private removeUnit(i: number): void {
    const u = this.units[i];
    this.physics.world.removeRigidBody(u.body);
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
const tmpQ = new THREE.Quaternion();
// MOTION batch: continuous ribbon frame scratch — sampleAt() writes into it
// (zero-alloc contract), and the kinematic-translation target scratch keeps
// placeUnit's per-unit setNextKinematicTranslation allocation-free.
const _frame: RibbonFrame = { x: 0, z: 0, tx: 0, tz: 0, sx: 0, sz: 0, bank: 0 };
const _kine = { x: 0, y: 0.55, z: 0 };