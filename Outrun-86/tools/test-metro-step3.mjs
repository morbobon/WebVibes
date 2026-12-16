// M3 auto-test — Metro rebuild: spine tolerance against the kit centreline,
// the race soak (lab hold on the ring: stability + lap progress), director
// lap-timer completion (replay of the soak trajectory), AI ribbon census and
// the m3 evidence shots. Build plan: docs/metro-rebuild-build-plan.md §M3.
// Run: node tools/test-metro-step3.mjs (dev server on :5199).
//
// Clean-arena rule: the lab steps the sim SYNCHRONOUSLY, so every live race
// entity freezes mid-pose — the rival grid parks on the ribbon at the spawn
// and the civvy fleet parks mid-lane. A full-throttle soak ploughs into them
// at 30+ m/s (measured: flip + watchdog reset, 2026-12-16 first soak run) —
// that is collision contamination, not ring geometry. The soak therefore
// runs BEFORE the race on a cleared field (__outrun.clearField disposes the
// title attract fleet); the race starts afterwards for the AI census and the
// director replay.
//
// Soak speed regime: `hold` is a full-throttle pure-pursuit cruise — on
// metropol's long straights it reaches ~200 km/h and must scrub to a crawl
// at every ~5 m miter. That extreme regime trips the vehicle's KNOWN
// high-speed wheel instability (the lab header's own tuning quote: "jumps and
// rolls at speed") — kicks come with it. The terrain is provably flawless
// under it (2026-12-16 collider probe: 1960 down-rays along the whole spine +
// a fine grid at the corner regions — 0 misses, 0 defects, y = 0.00
// everywhere), and the plan's criteria are resets/falls/laps/timer/AI-ribbon,
// NOT kicks: kicks are reported, not gated. The AI fleets (which brake for
// corners) are the ribbon-holding evidence.
//
// Lap counting: lab.go blocks the game loop, so the race director's feed
// never sees the soak. Laps are measured from the car's spine-sample-index
// sequence (a forward idx wrap at the closed-spine seam = one lap; wide
// slides can jump the nearest-sample projection across the ring — the
// trajectory timeline exposes that, and the assertion trusts only monotone
// forward progress). The recorded trajectory is then REPLAYED through the
// director (update + feed at the lab's own sample cadence) to prove the lap
// timer completes end-to-end.
import { mkdirSync } from 'node:fs';
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const { browser, page, errors } = await launch();
try {
  await setMark(page);
  // M1 pattern: title KeyS cycles the track; the world swap follows the label.
  await page.evaluate(() => window.dispatchEvent(
    new KeyboardEvent('keydown', { code: 'KeyS', key: 's', bubbles: true }),
  ));
  await waitFor(page, () => window.__outrun.spine.def.id === 'metropol',
    'metropol world on title', 30000);

  // ── (1) Spine tolerance: every CR-resampled spine sample within 0.5 m of
  //        the generator's placed-geometry centreline (def.points = the
  //        polyline the kit placements were solved on; closed loop).
  const tol = await page.evaluate(() => {
    const { spine } = window.__outrun;
    const pts = spine.def.points;
    const n = pts.length;
    let worst = 0;
    for (const s of spine.samples) {
      let dMin = Infinity;
      for (let i = 0; i < n; i++) {
        const [ax, az] = pts[i];
        const [bx, bz] = pts[(i + 1) % n];
        const dx = bx - ax, dz = bz - az;
        const l2 = dx * dx + dz * dz;
        let t = l2 > 0 ? ((s.x - ax) * dx + (s.z - az) * dz) / l2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const d = Math.hypot(ax + dx * t - s.x, az + dz * t - s.z);
        if (d < dMin) dMin = d;
      }
      if (dMin > worst) worst = dMin;
    }
    return { worst, samples: spine.samples.length, points: n };
  });
  assert(tol.worst < 0.5,
    `spine tolerance: ${tol.samples} samples vs ${tol.points} centreline points, worst ${tol.worst.toFixed(3)} m (want < 0.5)`);

  // ── (2) Clean arena: dispose the title attract fleet (60 parked civvies
  //        would be collision contamination for the synchronous lab).
  const cleared = await page.evaluate(() => window.__outrun.clearField());
  assert(cleared >= 1, `field cleared for the soak (${cleared} fleet(s) disposed)`);

  // ── (3) The soak: lab hold, full throttle + pure pursuit, ~70 s sim —
  //        the measured clean-arena lap times put wrap #1 at ~t8 and wrap #2
  //        at ~t55, so dur 65 covers ≥2 laps with margin. The trajectory
  //        comes back slimmed (t/idx/v/lat/roll/upY/y) so a failure can be
  //        diagnosed node-side: where the car stalled, what the speed/line/
  //        attitude were at the first flip.
  const soak = await page.evaluate(() => {
    const o = window.__outrun;
    if (!o.lab) return { error: 'no lab hook' };
    try {
      const r = o.lab.go('hold', { dur: 65, speed: 25 });
      window.__m3Soak = r; // replay reads the trajectory in-page (no serialize)
      return {
        simTime: r.simTime, steps: r.steps, summary: r.summary,
        events: r.events.slice(0, 40),
        traj: r.samples.map((s) => ({
          t: s.t, idx: s.idx, v: s.v, lat: s.lat,
          roll: s.roll, upY: s.upY, y: s.y,
        })),
      };
    } catch (e) { return { error: String((e && e.message) ?? e) }; }
  });
  assert(!soak.error, `lab hold soak ran (${soak.error ?? `${soak.steps} steps / ${(soak.simTime ?? 0).toFixed(1)} s sim`})`);
  const sm = soak.summary ?? {};
  const traj = soak.traj ?? [];
  // Lap progress: a forward idx wrap at the seam (>half-index drop, but not
  // so far that it smells like a wide-slide projection jump).
  const nSamples = 783;
  let laps = 0, prev = traj.length ? traj[0].idx : 0, suspects = 0;
  for (const s of traj) {
    const d = s.idx - prev;
    if (d < -nSamples * 0.5) { laps++; if (d > -nSamples * 0.9) suspects++; }
    prev = s.idx;
  }
  const diag = () => {
    const flip = (soak.events ?? []).find((e) => e.kind === 'flip');
    console.error('  diag events:', JSON.stringify((soak.events ?? []).slice(0, 12)));
    if (flip) {
      const near = traj.filter((s) => s.t >= flip.t - 2 && s.t <= flip.t + 2);
      console.error(`  diag flip @ t=${flip.t} v=${flip.v}:`, JSON.stringify(near.slice(0, 20)));
    }
    const line = [];
    for (let t = 0; t <= (soak.simTime ?? 0); t += 10) {
      const s = traj.reduce((best, q) => (Math.abs(q.t - t) < Math.abs(best.t - t) ? q : best), traj[0] ?? { t: 0, idx: -1, v: 0, lat: 0 });
      line.push(`t${t}: idx${s.idx} v${s.v} lat${s.lat}`);
    }
    console.error('  diag timeline:', line.join(' | '));
    console.error('  diag summary:', JSON.stringify({
      rollPeakDeg: sm.rollPeakDeg, betaPeakDeg: sm.betaPeakDeg, airSteps: sm.airSteps,
      airMaxS: sm.airMaxS, vyAccPeak: sm.vyAccPeak, latPeakM: sm.latPeakM, latMeanM: sm.latMeanM,
    }));
  };
  assert((soak.simTime ?? 0) >= 65,
    `soak covered the full duration (sim ${(soak.simTime ?? 0).toFixed(1)} s, want ≥ 65)`);
  // The plan's criteria (§M3): ≥2 laps, 0 resets, 0 falls. Kicks ride the
  // vehicle's known high-speed miter regime (header comment) — reported, not
  // gated; the terrain probe proves the ground is not the cause.
  console.log(`  info soak telemetry: resets=${sm.resets} flips=${sm.flips} kicks=${sm.kicks}` +
    ` air=${sm.airSteps} vMax=${(sm.vMaxKmh ?? 0).toFixed(0)}km/h latPeak=${sm.latPeakM}m` +
    ` betaPeak=${sm.betaPeakDeg}° rollPeak=${sm.rollPeakDeg}° vyAccPeak=${sm.vyAccPeak}`);
  const stable = sm.resets === 0 && sm.flips === 0;
  assert(stable, `soak stability (plan §M3): resets=${sm.resets} flips=${sm.flips} (want 0/0)`);
  if (!stable) diag();
  assert(laps >= 2 && suspects === 0,
    `laps completed on the ring: ${laps} forward wraps (want ≥ 2, ${suspects} projection-jump suspects)`);
  if (!(laps >= 2 && suspects === 0)) diag();
  assert((sm.vMaxKmh ?? 0) > 40,
    `soak reached race speed (vMax ${(sm.vMaxKmh ?? 0).toFixed(0)} km/h, want > 40)`);
  // Terrain guard (not a racing-line claim): the car may slide wide on the
  // miters, but must stay on the flat ground — the strip fans ±260 m around
  // the spine, the ring sits 200 m out, so a 50 m excursion cannot leave it.
  assert((sm.latPeakM ?? 99) < 50,
    `player stayed on the terrain (latPeak ${sm.latPeakM ?? '?'} m, latMean ${sm.latMeanM ?? '?'} m; want < 50)`);

  // ── (4) Race on the ring: the fresh race re-stages the car at the spawn,
  //        respawns the drive fleet (runMode) and lines up the rival grid.
  const raceStarted = (timeout) => page.waitForFunction(
    () => window.__outrun.mode === 'drive' && window.__outrun.race !== null,
    { timeout, polling: 250 },
  ).then(() => true, () => false);
  await page.evaluate(() => window.__outrun.start('quickRace'));
  const racing = await raceStarted(45000);
  assert(racing, 'quickRace starts on metropol after the soak');

  // ── (5) Let the game loop run in GAME time (director.clock — wall time is
  //        meaningless under swiftshader) so the rivals leave the grid and
  //        the civvy fleet resumes; soft probe + settle sleep, no hard gate.
  const looped = await page.waitForFunction(
    () => (window.__outrun.race?.director?.clock ?? 0) > 1,
    { timeout: 60000, polling: 250 },
  ).then(() => true, () => false);
  if (!looped) console.log('  warn game loop slow after the soak — census reads settled fleets anyway');
  await sleep(3000);

  // ── (6) Evidence: race cam on the ring (grid + field, live race).
  mkdirSync('evidence/metro', { recursive: true });
  await sleep(2500); // swiftshader settle
  await page.screenshot({ path: 'evidence/metro/m3-soak.jpeg', type: 'jpeg', quality: 82 });
  console.log('  shot evidence/metro/m3-soak.jpeg');

  // ── (7) AI ribbon census. The drive width is 10 m (±5); the stray-rescue
  //        gate is ±8, so a census under 5.5 means both fleets lane-kept.
  const census = await page.evaluate(() => ({
    civMax: window.__outrun.editor.trafficLateralMax(),
    rivalMax: window.__outrun.race?.rivalLateralMax ?? -1,
  }));
  assert(census.civMax >= 0 && census.civMax <= 5.5,
    `AI civvy lateral census: max |lateral| ${census.civMax.toFixed(2)} m (want 0..5.5 of the 10 m drive width)`);
  assert(census.rivalMax >= 0 && census.rivalMax <= 5.5,
    `AI rival lateral census: max |lateral| ${census.rivalMax.toFixed(2)} m (want 0..5.5 of the 10 m drive width)`);

  // ── (8) Lap timer completes: replay the soak trajectory through the race
  //        director at the lab's own cadence. The countdown may already be
  //        spent (the game loop ran for the census) — update() covers both;
  //        feed the player's arc per sample, settle, and the director must
  //        close a 2-lap results table.
  const replay = await page.evaluate(() => {
    const o = window.__outrun;
    const d = o.race?.director;
    const r = window.__m3Soak;
    if (!d || !r) return { error: 'missing director or soak trajectory' };
    d.update(3.5); // any pending countdown → racing
    const spacing = o.spine.length / o.spine.samples.length;
    const pl = d.player;
    let prevT = 0, fed = 0;
    for (const s of r.samples) {
      const dt = s.t - prevT; prevT = s.t;
      if (dt > 0) d.update(Math.min(dt, 0.25));
      d.feed(pl, s.idx * spacing);
      fed++;
    }
    for (let k = 0; k < 40; k++) d.update(0.1); // settle: results close 2.5 s after the line
    return {
      fed, phase: d.phase, lap: pl.lap, finished: pl.finished,
      bestLap: pl.bestLap, results: d.results ? d.results.length : 0,
      clock: +d.clock.toFixed(1),
    };
  });
  assert(!replay.error, `director replay ran (${replay.error ?? `${replay.fed} samples fed`})`);
  assert(replay.finished === true && replay.lap >= 2,
    `lap timer completed: phase=${replay.phase} laps=${replay.lap} finished=${replay.finished} (want finished, ≥ 2)`);
  assert((replay.bestLap ?? -1) > 0,
    `best lap timed (${(replay.bestLap ?? -1).toFixed(1)} s, want > 0)`);
  assert((replay.results ?? 0) > 0,
    `results table closed (${replay.results} rows)`);

  // ── (9) Aerial over the ring: editor fly-cam high above the centre, haze
  //        zeroed (the y=2/6/11 bands veil the ground from above — the
  //        m2-corner rule). enterEdit tears the finished race down.
  await page.evaluate(() => window.__outrun.enterEdit());
  const inEdit = await waitFor(page, () => window.__outrun.mode === 'edit',
    'enter edit for the aerial', 20000);
  if (inEdit) {
    await page.evaluate(() => window.__outrun.kit.setHazeStrength(0));
    // y 430 + z +91 centres the ~±229 m ground footprint on the ±200 m ring
    // (pitch 78 leans the view −z; the strip edge stays outside the frame).
    await page.evaluate(() => window.__outrun.editor.setCamPose([0, 430, 91], 0, 78));
    await sleep(2500);
    await page.screenshot({ path: 'evidence/metro/m3-aerial.jpeg', type: 'jpeg', quality: 82 });
    console.log('  shot evidence/metro/m3-aerial.jpeg');
  }

  // ── (10) No page/console errors.
  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  summary('M3 metro soak');
} finally {
  await browser.close();
}