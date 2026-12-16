// S8 auto-test — editor control modes, traffic show/hide, weather + mood previews.
// Build plan: docs/edit-mode-build-plan.md §S8. Run: node tools/test-edit-step8.mjs
// (dev server on :5199). The six build-plan groups map to: (1) mesh census,
// (2) followRandom chase, (3) freeDrive seat + physics, (4) mood previews,
// (5) session-only weather, (6) no pageerrors — plus a direct pickByRay probe
// for followPick (§3.15) and the s8-mood-day evidence shot.
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const { browser, page, errors } = await launch();
try {
  await setMark(page);
  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (entered) {
    const fleetReady = await waitFor(page,
      () => window.__outrun.editor.trafficProbe().civilianCount > 0,
      'edit fleet spawned (civilianCount > 0)', 15000);

    if (fleetReady) {
      // ── 1. Traffic show/hide (build-plan test 1): owned-mesh census. ──────
      // The head pool rides headPoolOn (setLightsOn owns it; the edit fleet
      // spawns with lights off), so a shown fleet reports total − 1.
      const p0 = await page.evaluate(() => window.__outrun.editor.trafficMeshProbe());
      assert(p0.total > 0 && p0.visible === p0.total - (p0.headPoolOn ? 0 : 1),
        `shown census: total ${p0.total}, visible ${p0.visible}, headPoolOn ${p0.headPoolOn}`);
      await page.evaluate(() => window.__outrun.editor.setTrafficVisible(false));
      const p1 = await page.evaluate(() => window.__outrun.editor.trafficMeshProbe());
      assert(p1.visible === 0 && p1.total === p0.total,
        `hidden census: visible 0 (got ${p1.visible}), total stable (${p1.total})`);
      await page.evaluate(() => window.__outrun.editor.setTrafficVisible(true));
      const p2 = await page.evaluate(() => window.__outrun.editor.trafficMeshProbe());
      assert(p2.visible === p2.total - (p2.headPoolOn ? 0 : 1),
        `re-shown census: visible ${p2.visible} of ${p2.total}`);
      const tp = await page.evaluate(() => window.__outrun.editor.trafficProbe());
      assert(tp.civilianCount > 0 && tp.groups.every((g) => g === 'city' || g === 'countryside'),
        `trafficProbe: ${tp.civilianCount} civvies, groups all city/countryside`);

      // ── 2. followRandom (build-plan test 2): the chase cam moves. ─────────
      const entry = await page.evaluate(() => window.__outrun.editor.getCamPose().pos);
      await page.evaluate(() => { window.__outrun.editor.controlMode = 'followRandom'; });
      await sleep(2000);
      const chase = await page.evaluate(() => window.__outrun.editor.getCamPose().pos);
      const moved = Math.hypot(chase[0] - entry[0], chase[1] - entry[1], chase[2] - entry[2]);
      const finite = chase.every(Number.isFinite);
      assert(moved > 5 && finite,
        `followRandom: cam moved ${moved.toFixed(1)} m from entry pose, finite ${finite}`);
      const ringOn = await page.evaluate(() => window.__outrun.ring.activeCount);
      assert(ringOn > 0, `followRandom: ring keeps building (activeCount ${ringOn})`);

      // ── 2b. followPick (§3.15): pickByRay maps a ray to the followed civvy.
      // One synchronous evaluate: read the followed car's pose, raycast,
      // compare — no frame gap between pose read and ray (the car moves).
      // The ray drops straight down through the car's column: pickByRay
      // returns the NEAREST civvy hit, so a camera ray could legitimately
      // return a passing occluder between chase cam and target (suite saw
      // hit=24 vs idx=0 on 2026-12-16) — the vertical ray shrinks that to
      // same-column occlusion only (an overtake / stacked lane crossing the
      // followed car's column: suite saw hit 9 vs idx 21 at the S23 gate).
      // The ray→index mapping under test is unchanged; on an occluded
      // column re-pick and retry, so traffic luck can't flake the suite.
      await page.evaluate(() => { window.__outrun.editor.controlMode = 'followPick'; });
      await sleep(1200); // let followTick seat the chase cam behind the car
      let pick = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        pick = await page.evaluate(() => {
          const ou = window.__outrun;
          const pos = new ou.THREE.Vector3();
          const yaw = ou.editTraffic.followPose(pos);
          if (!Number.isFinite(yaw)) return { err: 'no pose' };
          const ray = new ou.THREE.Raycaster();
          ray.ray.origin.set(pos.x, pos.y + 20, pos.z);
          ray.ray.direction.set(0, -1, 0);
          const hit = ou.editTraffic.pickByRay(ray);
          const idx = ou.editTraffic.followIndex;
          if (hit !== idx && hit >= 0) ou.editTraffic.pickFollowCar(); // occluded: re-pick
          return { hit, idx };
        });
        if (!pick || pick.err) break;
        if (pick.hit === pick.idx && pick.hit >= 0) break;
        await sleep(600); // let the fleet move so a fresh column clears
      }
      assert(pick !== null && !pick.err && pick.hit === pick.idx && pick.hit >= 0,
        `followPick: vertical ray through the followed car maps back to it (hit ${pick ? pick.hit : 'n/a'}, idx ${pick ? pick.idx : 'n/a'})`);
      // The DOM path: a center click in followPick runs the handler without
      // breaking state (miss or hit — the ray math mirrors the S6 pattern).
      await page.evaluate(() => {
        const cv = document.querySelector('canvas');
        const r = cv.getBoundingClientRect();
        cv.dispatchEvent(new PointerEvent('pointerdown', {
          clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
          button: 0, bubbles: true,
        }));
      });
      const fpOk = await page.evaluate(() =>
        window.__outrun.editor.controlMode === 'followPick' &&
        window.__outrun.editTraffic.followIndex >= 0 &&
        window.__outrun.editTraffic.followIndex < window.__outrun.editTraffic.civilianCount);
      assert(fpOk, 'followPick: center click leaves mode + follow index valid');

      // ── 3. freeDrive (build-plan test 3): seat, physics, hide-on-exit. ────
      await page.evaluate(() => { window.__outrun.editor.controlMode = 'freeDrive'; });
      const seat = await page.evaluate(() => {
        const ou = window.__outrun;
        const s = ou.spine.samples[Math.floor(ou.spine.samples.length / 2)];
        ou.editor.driveTo(s.x, s.z);
        const t = ou.vehicle.chassis.translation();
        return {
          dist: Math.hypot(t.x - s.x, t.z - s.z),
          visible: ou.car.group.visible,
        };
      });
      assert(seat.dist < 15,
        `freeDrive: chassis seated ${seat.dist.toFixed(2)} m from the clicked spine point (< 15)`);
      assert(seat.visible === true, 'freeDrive: car.group.visible === true');
      // House key-dispatch pattern (S1/S6): dispatchEvent, not page.keyboard.
      await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' })));
      // Swiftshader sim rate is ~0.1× real time (probe 2026-12-15: 0 → 0.6
      // m/s over ~4 s wall) — generous window per build-plan rule 6.
      const fast = await waitFor(page,
        () => window.__outrun.vehicle.forwardSpeed > 0.5,
        'freeDrive: KeyW drives (forwardSpeed > 0.5)', 15000);
      if (!fast) {
        const why = await page.evaluate(() => ({
          speed: +window.__outrun.vehicle.forwardSpeed.toFixed(3),
          throttle: window.__outrun.input.throttle,
          contacts: window.__outrun.vehicle.debug.contacts,
        }));
        console.error(`       (diagnostics: ${JSON.stringify(why)})`);
      }
      await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' })));
      assert(fast, 'freeDrive: physics drives under KeyW');
      await page.evaluate(() => { window.__outrun.editor.controlMode = 'free'; });
      const hidden = await page.evaluate(() => window.__outrun.car.group.visible);
      assert(hidden === false, 'free mode: the hero car hides again');

      // ── 4. Mood previews (build-plan test 4) + 📸 evidence. ───────────────
      const expOf = () => page.evaluate(() => window.__outrun.kit.renderer.toneMappingExposure);
      const e0 = await expOf();
      await page.evaluate(() => window.__outrun.editor.setMood('day'));
      const e1 = await expOf();
      assert(e1 !== e0, `setMood('day'): exposure ${e0.toFixed(2)} → ${e1.toFixed(2)}`);
      // 📸 Evidence (build plan S8): the day-mood preview over the track.
      await page.evaluate(() => {
        const s = window.__outrun.spine.samples[0];
        window.__outrun.editor.setCamPose([s.x, 60, s.z + 2], 0, 88);
      });
      await sleep(2500); // swiftshader frames land slowly; let the mood settle
      await page.screenshot({
        path: 'evidence/editmode/s8-mood-day.jpeg', type: 'jpeg', quality: 82,
      });
      console.log('  shot evidence/editmode/s8-mood-day.jpeg');
      await page.evaluate(() => window.__outrun.editor.setMood('sunset'));
      const e2 = await expOf();
      assert(e2 !== e1, `setMood('sunset'): exposure ${e1.toFixed(2)} → ${e2.toFixed(2)} (restored)`);

      // ── 5. Weather preview is session-only (build-plan test 5, §3.16). ────
      await page.evaluate(() => window.__outrun.editor.setWeatherPreview('rain', 0.5));
      const raining = await waitFor(page,
        () => window.__outrun.weather.rainLevel > 0.05,
        "setWeatherPreview('rain'): rainLevel ramps > 0.05", 8000);
      assert(raining, 'weather: rainLevel ramps toward the preview intensity');
      const docAfter = await page.evaluate(() => JSON.parse(window.__outrun.editor.saveDoc()));
      const wUnchanged = Array.isArray(docAfter.mapSettings?.weather) &&
        docAfter.mapSettings.weather.length === 0;
      assert(wUnchanged,
        `saveDoc: mapSettings.weather unchanged by the preview (got ${JSON.stringify(docAfter.mapSettings?.weather)})`);

      // ── 6. No page/console errors (build-plan test 6). ─────────────────────
      assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
      if (errors.length) console.error(errors.slice(0, 8).join('\n'));
    }
  }
} finally {
  await browser.close();
}
summary('S8 editor controls');