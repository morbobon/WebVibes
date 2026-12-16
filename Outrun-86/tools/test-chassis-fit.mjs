// S26 standalone test — chassis collider fit iteration (build-plan S26 / D15).
// Run: node tools/test-chassis-fit.mjs (dev server on :5199).
// Contracts (plan §S26):
//   1. per-model coverage: the derived collider hull matches the visual XZ
//      footprint within the 0.15 m band; the cabin box stays inside the body;
//   2. the hero default shape is byte-identical to the pre-S26 literals;
//   3. wall stop: the truck variant (the operator's penetration report) drives
//      into a wall slab and stops with its visual nose ≤ 0.15 m from the face
//      (pre-S26 the shared 2.1 m half-depth buried it ~2.2 m — evidence
//      s26-fit-before/after.jpeg, tools/shoot-chassis-fit.mjs);
//   4. no page/console errors.
// Wall-rig recipe (probe-verified, mirrors tools/shoot-chassis-fit.mjs):
//   - the edit ring window rides the followed civvy ONLY in followPick mode,
//     and the civvy must already sit in the built window (pick the one nearest
//     the spawn arc; the fleet reseeds stragglers around the follow target);
//   - seat on the side the civvy drives AWAY from (its dir): the chassis
//     always drives +arc with flip=false;
//   - house settle: 90 synchronous zero-input steps (driveTo recipe);
//   - drive via the AI trio once per FRAME (rAF) — a 16 ms interval queues
//     ~18× the drag impulses per world step under swiftshader and cancels the
//     engine force;
//   - stop test is POSITION-based: pinned against the wall the solver jitters
//     ±0.6 m/s, so speed alone never settles.
// Node-side orchestration throughout: one fat in-page evaluate blew the
// 120 s protocolTimeout under swiftshader pace stalls.
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const LEAD = 8;   // metres between the civvy and the seat (diverging side).
const RUN = 14;   // metres of run-up from the seat to the wall slab.

const { browser, page, errors } = await launch();
try {
  await setMark(page);
  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (entered) {
    const fleetReady = await waitFor(page,
      () => window.__outrun.editor.trafficProbe().civilianCount > 0,
      'edit fleet spawned (civilianCount > 0)', 20000);

    if (fleetReady) {
      // ── 1. Coverage band + 2. default shape. ─────────────────────────────
      const fit = await page.evaluate(() => window.__outrun.editor.chassisFitProbe());
      assert(Array.isArray(fit?.rows) && fit.rows.length > 0,
        `fit probe rows (${fit?.rows?.length ?? 0})`);
      const def = fit?.defaultShape;
      assert(def && def.halfX === 0.95 && def.halfZ === 2.1 &&
        def.cabHalfX === 0.8 && def.cabHalfZ === 1.1 && def.cabZ === -0.2,
        `default shape byte-identical (${JSON.stringify(def)})`);
      let bandFails = 0, cabFails = 0, worst = 0;
      for (const r of fit.rows) {
        const dx = Math.abs(r.halfX - r.visHalfX);
        const dz = Math.abs(r.halfZ - r.visHalfZ);
        worst = Math.max(worst, dx, dz);
        if (dx > 0.15 || dz > 0.15) bandFails++;
        if (r.cabHalfX > r.halfX || Math.abs(r.cabZ) + r.cabHalfZ > r.halfZ) cabFails++;
      }
      assert(bandFails === 0,
        `coverage band: every model within 0.15 m (worst ${worst.toFixed(3)} m)`);
      assert(cabFails === 0, 'cabin boxes stay inside the body footprint');
      const truck = fit.rows.reduce((a, b) => (b.halfZ > a.halfZ ? b : a), fit.rows[0]);
      assert(truck.halfZ > 3,
        `the big-truck family is in the probe (${truck.name}: halfZ ${truck.halfZ.toFixed(2)})`);

      // ── 3. Wall stop: the truck variant at a wall slab. ──────────────────
      await page.evaluate(() => window.__outrun.editor.setTrafficVisible(false));
      const geo = await page.evaluate(async ({ lead, run }) => {
        const ou = window.__outrun;
        const spine = ou.spine;
        const n = spine.samples.length;
        const spacing = spine.def.sampleSpacing;
        const L = spine.length;
        const spawnS = spine.samples[spine.def.spawnIndex].s;
        const p = ou.editTraffic.wheelSpinProbe();
        // dir=−1 civvy preferred: the chassis drives +arc, a −arc civvy
        // always diverges (a +arc civvy ahead can brake and get rear-ended
        // — probe 2026-12-16).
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
        ou.editor.controlMode = 'followPick';
        await new Promise((r) => setTimeout(r, 3000)); // window settle on the civvy
        const live = ou.editTraffic.wheelSpinProbe()[bi];
        const seatArc = live.s + (live.dir === 1 ? -lead : lead);
        const wallArc = seatArc + run;
        const wrap = (arc) => ((Math.round(arc / spacing) % n) + n) % n;
        const seatIdx = wrap(seatArc);
        const wallIdx = wrap(wallArc);
        const seat = spine.samples[seatIdx];
        const ws = spine.samples[wallIdx];
        window.__fitGeo = { seatIdx, wallIdx };
        return { straight: seat.tx * ws.tx + seat.tz * ws.tz, seatArc: seat.s, wallArc: ws.s };
      }, { lead: LEAD, run: RUN });
      console.log(`  rig: straight dot ${geo.straight.toFixed(4)} seat ${geo.seatArc.toFixed(1)} wall ${geo.wallArc.toFixed(1)}`);
      assert(geo.straight > 0.99, `straight run-up (tangent dot ${geo.straight.toFixed(4)})`);

      await page.evaluate((shape) => {
        const ou = window.__outrun;
        const RAPIER = ou.RAPIER;
        const spine = ou.spine;
        const { seatIdx, wallIdx } = window.__fitGeo;
        const seat = spine.samples[seatIdx];
        const ws = spine.samples[wallIdx];
        const yaw = Math.atan2(-seat.sz, seat.sx);
        const half = Math.sin(yaw / 2);
        const wallDesc = RAPIER.ColliderDesc.cuboid(spine.def.roadWidth / 2 + 2, 2, 0.4)
          .setTranslation(ws.x, 2, ws.z)
          .setRotation({ x: 0, y: half, z: 0, w: Math.cos(yaw / 2) });
        const wall = ou.physics.world.createCollider(wallDesc);
        const veh = ou.editor.makeChassis(shape);
        veh.placeAt(seat.s, 0, false);
        const idle = { throttle: 0, brake: 0, steer: 0, handbrake: false };
        for (let i = 0; i < 90; i++) veh.step(1 / 60, idle); // house settle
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
          window.__fitRaf = requestAnimationFrame(raf);
        };
        window.__fitRaf = requestAnimationFrame(raf);
        window.__fit = { veh, wall };
      }, { halfX: truck.halfX, halfZ: truck.halfZ, cabHalfX: truck.cabHalfX,
           cabHalfZ: truck.cabHalfZ, cabZ: truck.cabZ });

      let stopped = false, everMoved = false, calm = 0, prevAlong = NaN;
      const t0 = Date.now();
      while (Date.now() - t0 < 180000 && !stopped) {
        await sleep(500);
        const st = await page.evaluate(() => {
          const ou = window.__outrun;
          const f = window.__fit;
          const seat = ou.spine.samples[window.__fitGeo.seatIdx];
          const t = f.veh.chassis.translation();
          return {
            moved: f.veh.forwardSpeed > 2,
            speed: f.veh.forwardSpeed,
            along: (t.x - seat.x) * seat.tx + (t.z - seat.z) * seat.tz,
          };
        });
        if (st.moved) everMoved = true;
        if (everMoved && st.speed < 0.8 && Number.isFinite(prevAlong)
            && Math.abs(st.along - prevAlong) < 0.08) calm++;
        else calm = 0;
        prevAlong = st.along;
        if (calm >= 2) stopped = true;
      }

      const run = await page.evaluate((shape) => {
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
        const nose = new THREE.Vector3(0, 0, -shape.halfZ)
          .applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w))
          .add(new THREE.Vector3(t.x, t.y, t.z));
        const face = { x: ws.x - travel.x * 0.4, z: ws.z - travel.z * 0.4 };
        const gap = (face.x - nose.x) * travel.x + (face.z - nose.z) * travel.z;
        window.__fit.veh.dispose();
        ou.physics.world.removeCollider(window.__fit.wall);
        delete window.__fit;
        delete window.__fitGeo;
        return gap;
      }, { halfX: truck.halfX, halfZ: truck.halfZ, cabHalfX: truck.cabHalfX,
           cabHalfZ: truck.cabHalfZ, cabZ: truck.cabZ });

      assert(stopped, 'truck reached the wall and stopped');
      assert(run > -0.15 && run < 0.6,
        `wall stop: nose gap ${run.toFixed(3)} m (≤ 0.15 outside the face, not parked short)`);

      // ── 4. No page/console errors. ────────────────────────────────────────
      assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
      if (errors.length) console.error(errors.slice(0, 8).join('\n'));
    }
  }
} finally {
  await browser.close();
}
summary('S26 chassis fit');