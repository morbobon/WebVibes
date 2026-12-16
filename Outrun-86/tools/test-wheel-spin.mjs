// S25 standalone test — wheel spin on ALL cars (build-plan S25 / D14).
// Run: node tools/test-wheel-spin.mjs (dev server on :5199).
// Contracts (plan §S25):
//   1. the loader's wheel split produces spin insts (census probe);
//   2. MOVING: a civvy's wheel spin advances by Δdistance / radius ± tol —
//      probe contract Δspin·radius ≈ −dir·Δs (nose-local −Z sign);
//   3. AT REST: a civvy queued behind the parked player holds its spin;
//   4. evidence s25-wheel-spin.jpeg — close-up, mid-spin;
//   5. no page/console errors.
// The hero-spin / rival / cruiser / cross-traffic halves ride the same code
// paths and are gated by the S-era suites + the draw-call audit instead.
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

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
      // ── 1. Wheel instancing census: the GLB split produced spin insts. ──
      const cens = await page.evaluate(() => window.__outrun.editTraffic.wheelInstProbe());
      assert(cens.variants > 0 && cens.entries > 0 && cens.instances > 0,
        `wheel insts: ${cens.variants} variants, ${cens.entries} entries, ${cens.instances} instances`);
      // The wheel insts ride the fleet's mesh census (setVisible/pickByRay
      // coverage — S8 machinery must see them too).
      const mp = await page.evaluate(() => window.__outrun.editor.trafficMeshProbe());
      assert(mp.total > cens.entries,
        `meshProbe total ${mp.total} covers the ${cens.entries} wheel insts`);

      // ── 2. Moving contract: Δspin·radius ≈ −dir·Δs. ──────────────────────
      // The edit fleet cruises regardless of camera mode; wait for pace, then
      // diff two probes ~10 s apart (swiftshader sim ≈ 0.1× wall — the fleet
      // needs ~60 s wall from the standstill spawn to reach pace; probe
      // 2026-12-16: max 5.2 m/s at t+35 s, 9.8 at t+60).
      const paced = await waitFor(page,
        () => window.__outrun.editTraffic.wheelSpinProbe().some((c) => c.speed > 5),
        'a civvy reaches pace (> 5 m/s)', 90000);
      if (paced) {
        const L = await page.evaluate(() => window.__outrun.spine.length);
        const a = await page.evaluate(() => window.__outrun.editTraffic.wheelSpinProbe());
        await sleep(10000);
        const b = await page.evaluate(() => window.__outrun.editTraffic.wheelSpinProbe());
        let qualifying = 0, fails = 0, worst = 0, maxDs = 0;
        for (let i = 0; i < a.length; i++) {
          let ds = b[i].s - a[i].s;
          if (Math.abs(ds) > L / 2) ds -= Math.sign(ds) * L; // closed-spine wrap
          // Recycle gate: out-of-window/stray recycles teleport the chassis
          // (≥ 60 m jumps) WITHOUT advancing wheelSpin — a legit window move
          // inside ~1 s sim is well under 8 m (probe: max 2.93 m / 10 s).
          if (Math.abs(ds) > 8) continue;
          if (Math.abs(ds) < 0.25) continue; // near-still: the at-rest leg covers it
          qualifying++;
          maxDs = Math.max(maxDs, Math.abs(ds));
          // DELTA spin (the absolute spin carries the whole session's history —
          // probe 2026-12-16 first cut read it raw and clustered the errors).
          const err = Math.abs((b[i].spin - a[i].spin) * b[i].radius + a[i].dir * ds);
          worst = Math.max(worst, err);
          // tol: meander bleed (path arc vs heading-integrated speed) + the
          // nearest-sample tangent projection's second-order term.
          if (err > 0.10 + 0.25 * Math.abs(ds)) fails++;
        }
        assert(qualifying >= 3, `moving leg sampled ${qualifying} civvies (≥ 3, max |Δs| ${maxDs.toFixed(2)} m)`);
        assert(fails === 0,
          `moving contract: ${qualifying - fails}/${qualifying} civvies within tol (worst |Δspin·R + dir·Δs| ${worst.toFixed(3)} m)`);
      }

      // ── 3. Evidence (plan §S25): close-up, mid-spin. ─────────────────────
      // Seat the editor cam beside a cruising civvy (the one nearest the ring
      // centre — the most stable pick) and shoot the wheel row.
      const shot = await page.evaluate(() => {
        const ou = window.__outrun;
        const p = ou.editTraffic.wheelSpinProbe();
        const fa = ou.editTraffic.followArc();
        // Ladder: prefer pace, fall back to any moving civvy (the fleet's
        // mean is 1–3 m/s under swiftshader — a hard >6 gate runs empty).
        let i = -1;
        for (const min of [6, 3, 1.5]) {
          let best = Infinity;
          for (let k = 0; k < p.length; k++) {
            if (p[k].speed < min) continue;
            let d = p[k].s - fa;
            const L = ou.spine.length;
            if (d > L / 2) d -= L; else if (d < -L / 2) d += L;
            if (Math.abs(d) < best) { best = Math.abs(d); i = k; }
          }
          if (i >= 0) break;
        }
        if (i < 0) return { err: 'no moving civvy for the close-up' };
        ou.editTraffic.setFollowIndex(i);
        ou.editor.controlMode = 'free';
        const pos = new ou.THREE.Vector3();
        const yaw = ou.editTraffic.followPose(pos); // nose heading, cam convention
        if (!Number.isFinite(yaw)) return { err: 'no pose' };
        // Side of the car: perpendicular to the nose, 5 m out, wheel height.
        const side = new ou.THREE.Vector3(-Math.cos(yaw), 0, Math.sin(yaw));
        const cam = pos.clone().addScaledVector(side, 5).add(new ou.THREE.Vector3(0, 1.5, 0));
        const target = pos.clone().add(new ou.THREE.Vector3(0, 0.4, 0));
        const f = target.clone().sub(cam); f.y = 0; f.normalize();
        const yawDeg = Math.atan2(-f.x, -f.z) * 180 / Math.PI;
        const horiz = Math.hypot(target.x - cam.x, target.z - cam.z);
        const pitchDeg = Math.atan2(cam.y - target.y, horiz) * 180 / Math.PI;
        ou.editor.setCamPose([cam.x, cam.y, cam.z], yawDeg, pitchDeg);
        return { i, speed: p[i].speed };
      });
      assert(!shot.err, `close-up seated beside civvy ${shot.i ?? 'n/a'} (${(shot.speed ?? 0).toFixed(1)} m/s)`);
      await sleep(2500); // swiftshader frames land slowly; let the cam settle
      await page.screenshot({
        path: 'evidence/editmode/s25-wheel-spin.jpeg', type: 'jpeg', quality: 82,
      });
      console.log('  shot evidence/editmode/s25-wheel-spin.jpeg');

      // ── 4. At-rest contract: the queued civvy holds its spin. ────────────
      // Park the player chassis in-lane ~8 m ahead of a cruising civvy (the
      // one nearest the ring centre): the fear scan (player < 6 m/s within
      // 10 m / 2.2 m lateral) brakes it to a stop — at rest the wheels must
      // not advance. Edit mode reads the player as speed-0 every frame, so
      // the queued state is deterministic.
      const atRest = await page.evaluate(() => {
        const ou = window.__outrun;
        const p = ou.editTraffic.wheelSpinProbe();
        const fa = ou.editTraffic.followArc();
        // Same ladder as the close-up pick (nearest the ring centre wins —
        // the most stable, in-window civvy to queue).
        let i = -1;
        for (const min of [6, 3, 1.5]) {
          let best = Infinity;
          for (let k = 0; k < p.length; k++) {
            if (p[k].speed < min) continue;
            let d = p[k].s - fa;
            const L = ou.spine.length;
            if (d > L / 2) d -= L; else if (d < -L / 2) d += L;
            if (Math.abs(d) < best) { best = Math.abs(d); i = k; }
          }
          if (i >= 0) break;
        }
        if (i < 0) return { err: 'no moving civvy to queue' };
        ou.editTraffic.setFollowIndex(i);
        ou.vehicle.placeAt(p[i].s + 8 * p[i].dir, p[i].lateral, false);
        return { i };
      });
      assert(!atRest.err, `parked the player 8 m ahead of civvy ${atRest.i ?? 'n/a'}`);
      if (!atRest.err) {
        // Braking from pace: FOLLOW_A 7 m/s² → ~2 s sim; swiftshader ≈ 0.1×
        // wall → poll up to 45 s. NOTE: fearPlayer also fires the lane-change
        // `want` — with a clear adjacent lane the civvy crawls around the
        // parked player instead of holding a full stop, so the poll takes
        // either outcome and the assertions follow it.
        let stopped = false;
        for (let t = 0; t < 45 && !stopped; t += 1) {
          stopped = await page.evaluate(
            (i) => window.__outrun.editTraffic.wheelSpinProbe()[i].speed < 0.3, atRest.i);
          if (!stopped) await sleep(1000);
        }
        const r0 = await page.evaluate((i) => window.__outrun.editTraffic.wheelSpinProbe()[i], atRest.i);
        await sleep(1200);
        const r1 = await page.evaluate((i) => window.__outrun.editTraffic.wheelSpinProbe()[i], atRest.i);
        const dSpin = Math.abs(r1.spin - r0.spin);
        let ds = r1.s - r0.s;
        const L2 = await page.evaluate(() => window.__outrun.spine.length);
        if (Math.abs(ds) > L2 / 2) ds -= Math.sign(ds) * L2;
        if (stopped) {
          // Full stop held: the wheels must not advance (plan §S25 at-rest).
          assert(dSpin < 0.12 && Math.abs(ds) < 0.25,
            `at rest: Δspin ${dSpin.toFixed(4)} rad, Δs ${ds.toFixed(3)} m `
            + `(speeds ${r0.speed.toFixed(2)}/${r1.speed.toFixed(2)} m/s)`);
        } else {
          // Slide-around in progress: the wheel-vs-distance contract still
          // holds over the window (creep-tolerant form).
          const err = Math.abs((r1.spin - r0.spin) * r1.radius + r0.dir * ds);
          assert(err <= 0.10 + 0.25 * Math.abs(ds),
            `at rest (slide-around): |Δspin·R + dir·Δs| ${err.toFixed(3)} m within tol `
            + `(Δs ${ds.toFixed(3)} m, speeds ${r0.speed.toFixed(2)}/${r1.speed.toFixed(2)})`);
        }
      }

      // ── 5. No page/console errors. ────────────────────────────────────────
      assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
      if (errors.length) console.error(errors.slice(0, 8).join('\n'));
    }
  }
} finally {
  await browser.close();
}
summary('S25 wheel spin');