// S26 evidence shooter (D15): the truck variant at a wall, same pose before/after.
// The chassis-shape parameter lands WITH S26: on the pre-change build the
// RapierVehicle constructor ignores the third arg (hero fit → the operator's
// penetration), on the post-change build it applies (nose at the face). Run:
//   node tools/shoot-chassis-fit.mjs out.jpeg
// Node-side orchestration: one fat in-page evaluate blew the 120 s
// protocolTimeout under swiftshader pace stalls — every phase is a short
// evaluate and the stop-poll runs from node.
// Traction recipe (probe-verified the hard way):
//  - the edit-mode ring window rides the followed civvy ONLY in followPick/
//    followRandom control modes (main.ts: controlMode gate) — pin one and
//    switch mode, or the seat lands on unbuilt chunks (free-fall + off-ribbon
//    reset loop, contacts 0);
//  - the civvy must already sit INSIDE the initial window (near the spawn
//    arc): a far civvy means a slow chunk migration under swiftshader;
//  - the seat goes on the side the civvy drives AWAY from (its dir), so the
//    chase never rear-ends the test chassis;
//  - house settle: 90 synchronous zero-input steps on built ground (driveTo
//    recipe, main.ts §S8);
//  - the drive loop applies the AI trio once per FRAME (rAF): a 16 ms
//    interval queues ~18× the drag/torque impulses per world step under
//    swiftshader and the crawl cancels the engine force.
import { launch, setMark, sleep } from './editmode-lib.mjs';

const OUT = process.argv[2] ?? 'evidence/editmode/s26-fit.jpeg';
// traffic_big_truck_nonwreck visual extents (probe 2026-12-16): halfX 1.53,
// halfZ 4.30; cabin proportional (0.8/0.95, 1.1/2.1, cabZ −0.2·4.3/2.1).
const TRUCK_SHAPE = {
  halfX: 1.53, halfZ: 4.3, cabHalfX: 1.29, cabHalfZ: 2.25, cabZ: -0.41,
};
const LEAD = 8;   // metres between the civvy and the seat (diverging side).
const RUN = 14;   // metres of run-up from the seat to the wall slab.

const { browser, page, errors } = await launch();
try {
  await setMark(page);
  await page.evaluate(() => window.__outrun.enterEdit());
  await page.waitForFunction(() => window.__outrun.mode === 'edit', { timeout: 20000 });
  await page.waitForFunction(
    () => window.__outrun.editor.trafficProbe().civilianCount > 0,
    { timeout: 20000, polling: 250 });
  // Hide the fleet: the wall must not jam live traffic behind the shot.
  await page.evaluate(() => window.__outrun.editor.setTrafficVisible(false));

  // 1. Pin the civvy nearest the spawn arc (already inside the initial
  //    window), switch the ring onto it (followPick), let it settle, then
  //    pin seat/wall arcs from the civvy's LIVE position + direction.
  const geo = await page.evaluate(async ({ lead, run }) => {
    const ou = window.__outrun;
    const spine = ou.spine;
    const n = spine.samples.length;
    const spacing = spine.def.sampleSpacing;
    const L = spine.length;
    const spawnS = spine.samples[spine.def.spawnIndex].s;
    const p = ou.editTraffic.wheelSpinProbe();
    // Prefer a dir=−1 civvy: the chassis drives +arc, so a −arc civvy always
    // DIVERGES from the seat. A +arc civvy ahead can brake (lane change /
    // fear) and get rear-ended by the catching-up chassis (probe 2026-12-16:
    // the AFTER run stopped 10 m short on exactly that ram).
    let bi = -1, bd = Infinity;
    for (let k = 0; k < p.length; k++) {
      if (p[k].dir !== -1) continue;
      let d = p[k].s - spawnS;
      if (d > L / 2) d -= L; else if (d < -L / 2) d += L;
      if (Math.abs(d) < bd) { bd = Math.abs(d); bi = k; }
    }
    if (bi < 0) {
      bi = 0; bd = Infinity;
      for (let k = 0; k < p.length; k++) {
        let d = p[k].s - spawnS;
        if (d > L / 2) d -= L; else if (d < -L / 2) d += L;
        if (Math.abs(d) < bd) { bd = Math.abs(d); bi = k; }
      }
    }
    ou.editTraffic.setFollowIndex(bi);
    // Ring-window gate: followPick rides the pinned civvy every frame.
    ou.editor.controlMode = 'followPick';
    await new Promise((r) => setTimeout(r, 3000)); // window settle on the civvy
    const live = ou.editTraffic.wheelSpinProbe()[bi];
    const dir = live.dir; // +1 drives +arc, −1 drives −arc
    // Seat on the side the civvy drives AWAY from: the chassis always drives
    // +arc (flip=false), so a +arc civvy gets a seat BEHIND it (it pulls
    // away) and a −arc civvy gets a seat AHEAD (they diverge).
    const seatArc = live.s + (dir === 1 ? -lead : lead);
    const wallArc = seatArc + run;
    const wrap = (arc) => ((Math.round(arc / spacing) % n) + n) % n;
    const seatIdx = wrap(seatArc);
    const wallIdx = wrap(wallArc);
    const seat = spine.samples[seatIdx];
    const ws = spine.samples[wallIdx];
    // Straightness across the run (the wall slab is straight; the gap
    // projection needs the ribbon straight too).
    const straight = seat.tx * ws.tx + seat.tz * ws.tz;
    window.__fitGeo = { seatIdx, wallIdx };
    return { straight, civDist: bd, seatArc: seat.s, wallArc: ws.s };
  }, { lead: LEAD, run: RUN });
  console.log(`civ ${geo.civDist.toFixed(1)} m from spawn | straight dot ${geo.straight.toFixed(4)} | seat ${geo.seatArc.toFixed(1)} wall ${geo.wallArc.toFixed(1)}`);

  // 2. Wall + test chassis + house settle + rAF drive loop.
  await page.evaluate((shape) => {
    const ou = window.__outrun;
    const THREE = ou.THREE;
    const RAPIER = ou.RAPIER;
    const spine = ou.spine;
    const { seatIdx, wallIdx } = window.__fitGeo;
    const seat = spine.samples[seatIdx];
    const ws = spine.samples[wallIdx];
    const yaw = Math.atan2(-seat.sz, seat.sx); // cuboid local X → road side vector
    const half = Math.sin(yaw / 2);
    const wallDesc = RAPIER.ColliderDesc.cuboid(spine.def.roadWidth / 2 + 2, 2, 0.4)
      .setTranslation(ws.x, 2, ws.z)
      .setRotation({ x: 0, y: half, z: 0, w: Math.cos(yaw / 2) });
    const wall = ou.physics.world.createCollider(wallDesc);
    // Test chassis: the class via the hero instance's prototype (works on both
    // sides of the S26 constructor change).
    const Veh = Object.getPrototypeOf(ou.vehicle).constructor;
    const veh = new Veh(ou.physics, spine, shape);
    veh.placeAt(seat.s, 0, false);
    // House settle: built ground under the seat + synchronous suspension
    // settle (driveTo recipe) — guarantees wheel contacts before throttle.
    const idle = { throttle: 0, brake: 0, steer: 0, handbrake: false };
    for (let i = 0; i < 90; i++) veh.step(1 / 60, idle);
    // Staged visuals (EVIDENCE ONLY): the test chassis is physics-only and
    // the wall is a collider-only slab — ghost the truck variant's bank
    // meshes onto the chassis (fleet hang convention: chassis pose minus
    // rideDrop, traffic.ts place()) and put a concrete slab on the wall so
    // the shot shows the nose penetration instead of an empty road.
    const unit = (ou.cars?.traffic ?? []).find((u) => /big_truck/i.test(u.name ?? ''));
    const ghost = new THREE.Group();
    if (unit) {
      for (const m of unit.meshes) ghost.add(new THREE.Mesh(m.geo, m.mat));
      for (const w of unit.wheels) {
        const wm = new THREE.Mesh(w.geo, w.mat);
        wm.position.copy(w.center);
        ghost.add(wm);
      }
    }
    ou.scene.add(ghost);
    // Translucent slab: a penetrating nose hides behind an opaque wall from
    // every outside angle — at 0.45 opacity the slab face visibly CUTS the
    // trailer body (before) vs sits flush at the nose (after).
    const wallMesh = new THREE.Mesh(
      new THREE.BoxGeometry(spine.def.roadWidth + 4, 4, 0.8),
      new THREE.MeshStandardMaterial({
        color: 0x9a9a94, roughness: 0.9, transparent: true, opacity: 0.45, depthWrite: false,
      }),
    );
    wallMesh.position.set(ws.x, 2, ws.z);
    wallMesh.rotation.y = yaw;
    ou.scene.add(wallMesh);
    const syncGhost = () => {
      const t = veh.chassis.translation();
      const r = veh.chassis.rotation();
      ghost.position.set(t.x, t.y - veh.rideDrop, t.z);
      ghost.quaternion.set(r.x, r.y, r.z, r.w);
    };
    syncGhost();
    // Drive: the AI trio once per FRAME (rAF) with the frame delta — the
    // shared world.step lands in the game loop between ticks.
    const ctl = { throttle: 0, brake: 0, steer: 0, handbrake: false };
    let last = performance.now();
    const raf = () => {
      const now = performance.now();
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      ctl.throttle = 1;
      veh.applyControls(dt, ctl);
      veh.syncSuspension(dt);
      veh.postStep(dt);
      syncGhost();
      window.__fitRaf = requestAnimationFrame(raf);
    };
    window.__fitRaf = requestAnimationFrame(raf);
    window.__fit = { veh, wall, ctl, ghost, wallMesh };
  }, TRUCK_SHAPE);

  // 3. NODE-side poll to the stop (swiftshader sim ≈ 0.1× wall): the car must
  //    move first — a never-started chassis reads speed 0 too. Pinned against
  //    the wall the solver jitters (speed swings ±0.6 m/s), so the stop test
  //    is POSITION-based: along-track travel frozen within 0.08 m over two
  //    consecutive polls while slow.
  let stopped = false, everMoved = false, calm = 0, prevAlong = NaN;
  const t0 = Date.now();
  let lastLog = 0;
  while (Date.now() - t0 < 180000 && !stopped) {
    await sleep(500);
    const st = await page.evaluate(() => {
      const ou = window.__outrun;
      const f = window.__fit;
      const seat = ou.spine.samples[window.__fitGeo.seatIdx];
      const t = f.veh.chassis.translation();
      const along = (t.x - seat.x) * seat.tx + (t.z - seat.z) * seat.tz;
      return {
        moved: f.veh.forwardSpeed > 2,
        speed: f.veh.forwardSpeed,
        along,
        contacts: f.veh.debug.contacts,
        y: t.y,
      };
    });
    if (st.moved) everMoved = true;
    if (everMoved && st.speed < 0.8 && Number.isFinite(prevAlong)
        && Math.abs(st.along - prevAlong) < 0.08) calm++;
    else calm = 0;
    prevAlong = st.along;
    if (calm >= 2) stopped = true;
    const el = Date.now() - t0;
    if (el - lastLog > 15000) {
      lastLog = el;
      console.log(`  t+${(el / 1000) | 0}s speed ${st.speed.toFixed(2)} along ${st.along.toFixed(2)} contacts ${st.contacts} y ${st.y.toFixed(2)}`);
    }
  }

  // 4. Gap + camera pose (rAF cleared; chassis + wall stay for the shot;
  //    cleanup runs from node afterwards).
  const res = await page.evaluate((shape) => {
    const ou = window.__outrun;
    const THREE = ou.THREE;
    const spine = ou.spine;
    const { seatIdx, wallIdx } = window.__fitGeo;
    const seat = spine.samples[seatIdx];
    const ws = spine.samples[wallIdx];
    const travel = { x: seat.tx, z: seat.tz };
    cancelAnimationFrame(window.__fitRaf);
    const t = window.__fit.veh.chassis.translation();
    const r = window.__fit.veh.chassis.rotation();
    // Visual nose (template −Z · shape.halfZ) in world space:
    const nose = new THREE.Vector3(0, 0, -shape.halfZ)
      .applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w))
      .add(new THREE.Vector3(t.x, t.y, t.z));
    const face = { x: ws.x - travel.x * 0.4, z: ws.z - travel.z * 0.4 };
    const gap = (face.x - nose.x) * travel.x + (face.z - nose.z) * travel.z;
    // Camera: behind the chassis, looking at nose + wall.
    const cam = { x: t.x - travel.x * 10, y: t.y + 3.2, z: t.z - travel.z * 10 };
    const tgt = { x: (nose.x + face.x) / 2, y: 1.2, z: (nose.z + face.z) / 2 };
    const fx = tgt.x - cam.x, fy = tgt.y - cam.y, fz = tgt.z - cam.z;
    const hl = Math.hypot(fx, fz);
    const yawDeg = Math.atan2(-fx, -fz) * 180 / Math.PI;
    const pitchDeg = Math.atan2(-fy, hl) * 180 / Math.PI;
    ou.editor.controlMode = 'free';
    ou.editor.setCamPose([cam.x, cam.y, cam.z], yawDeg, pitchDeg);
    return { gap, speed: window.__fit.veh.forwardSpeed, contacts: window.__fit.veh.debug.contacts };
  }, TRUCK_SHAPE);

  console.log(`wall gap: ${res.gap.toFixed(3)} m (stopped ${stopped}, speed ${res.speed.toFixed(2)}, contacts ${res.contacts})`);
  await sleep(2000);
  await page.screenshot({ path: OUT, type: 'jpeg', quality: 82 });
  console.log(`shot ${OUT}`);

  // 5. Cleanup: chassis + wall out of the world.
  await page.evaluate(() => {
    const ou = window.__outrun;
    window.__fit.veh.dispose();
    ou.physics.world.removeCollider(window.__fit.wall);
    // Ghost geos/mats are bank-owned (shared with the fleets) — detach only.
    ou.scene.remove(window.__fit.ghost);
    ou.scene.remove(window.__fit.wallMesh);
    window.__fit.wallMesh.geometry.dispose();
    window.__fit.wallMesh.material.dispose();
    delete window.__fit;
    delete window.__fitGeo;
  });
  if (errors.length) console.error(`errors: ${errors.length}`);
} finally {
  await browser.close();
}