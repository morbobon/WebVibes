// S17 standalone test — terrain v2: field model + knobs + presets (D1/D2).
// Run: node tools/test-edit-step17.mjs (dev server on :5199).
// Contracts (plan §S17):
//   1. field mode heights come from the field (off-corridor probes see real
//      relief; the corridor is UNCHANGED — the mask is shared with strip);
//   2. strip mode unchanged (probe-grid hash identical after a field round
//      trip — the strip path is untouched geometry);
//   3. presets fill knobs within range;
//   4. knobs rebuild on release (hook = the release commit; probe hash moves;
//      amp 0 flattens the field);
//   5. mode + knobs survive the doc round-trip.
// Observability: editor terrain hooks (terrainMode / setTerrainMode /
// terrainHeights / terrainKnobs / setTerrainKnobs / terrainKnobRange /
// applyTerrainPreset).
//
// Probe design (2026-12-17 revision): the boot spine is CITY LIGHTS
// (corridorHalf 11.5, terrainAmp 0, elevAmp 1.2). Probes are classified by
// MEASURED lateral offset from the nearest spine sample, not grid index:
//   CORRIDOR  |lat| ≤ 8        — inside the flatten: field must not move it
//   OFF       |lat| ≥ 64       — past the blend end (ch + 46 = 57.5): flat²=1,
//                                so amp 0 → height exactly 0, field → pure field
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const { browser, page, errors } = await launch();
try {
  await setMark(page);

  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (entered) {
    const mode0 = await page.evaluate(() => window.__outrun.editor.terrainMode());
    assert(mode0 === 'strip', `boot edit lands on the strip model (got ${mode0})`);

    // ── Probe sets: lateral offsets along the spawn sample's frame, plus a
    // forward row so the grid spans the corridor AND the far field. ────────
    await page.evaluate(() => {
      const ou = window.__outrun;
      const s = ou.spine.samples[ou.spine.def.spawnIndex];
      // [lateral, forward] pairs — the hook projects each to world + measures.
      window.__s17pts = [];
      for (const lat of [-80, -64, -20, -8, 0, 8, 20, 64, 80]) {
        for (const fwd of [-40, 0, 40]) {
          window.__s17pts.push([s.x + s.sx * lat + s.tx * fwd, s.z + s.sz * lat + s.tz * fwd]);
        }
      }
    });
    const probe = () => page.evaluate(() => {
      const ou = window.__outrun;
      const hs = ou.editor.terrainHeights(window.__s17pts);
      // measured lateral per probe (same projection the hook uses)
      const s = ou.spine.samples[ou.spine.def.spawnIndex];
      const lats = window.__s17pts.map(([x, z]) => (x - s.x) * s.sx + (z - s.z) * s.sz);
      return { hs, lats };
    });
    const pick = (r, want) => r.hs.filter((_, i) =>
      want === 'corridor' ? Math.abs(r.lats[i]) <= 8 : Math.abs(r.lats[i]) >= 64);
    const hash = (hs) => hs.map((v) => v.toFixed(3)).join('|');

    // ── 1. Strip baseline + corridor sanity. ───────────────────────────────
    const s0 = await probe();
    const hash0 = hash(s0.hs);
    const nearStrip = pick(s0, 'corridor');
    assert(nearStrip.length >= 3, `corridor probes found (got ${nearStrip.length})`);
    assert(nearStrip.every((v) => Math.abs(v) < 2.5),
      `strip corridor hugs the road plane (max ${Math.max(...nearStrip.map(Math.abs)).toFixed(2)} m)`);

    // ── 2. Field mode: real relief off-corridor, corridor UNCHANGED. ───────
    await page.evaluate(() => window.__outrun.editor.setTerrainMode('field'));
    await sleep(2500); // knobs rebuild on release — the hook IS the release
    const f0 = await probe();
    const offF = pick(f0, 'off');
    assert(offF.length >= 6, `off-corridor probes found (got ${offF.length})`);
    assert(offF.some((v) => Math.abs(v) > 0.5),
      `field mode raises real relief off-corridor (max ${Math.max(...offF.map(Math.abs)).toFixed(2)} m)`);
    const corridorShift = pick(f0, 'corridor')
      .map((v, i) => Math.abs(v - pick(s0, 'corridor')[i]));
    assert(corridorShift.every((d) => d < 0.05),
      `the corridor mask is shared — strip==field inside (max Δ ${Math.max(...corridorShift).toFixed(3)} m)`);

    // ── 3. Presets fill knobs within range. ───────────────────────────────
    const range = await page.evaluate(() => window.__outrun.editor.terrainKnobRange());
    for (const preset of ['flat', 'city', 'hills', 'mountains', 'alpine']) {
      await page.evaluate((p) => window.__outrun.editor.applyTerrainPreset(p), preset);
      await sleep(1200);
      const knobs = await page.evaluate(() => window.__outrun.editor.terrainKnobs());
      const bad = Object.entries(knobs).filter(([k, v]) =>
        range[k] && (v < range[k][0] || v > range[k][1]));
      assert(bad.length === 0, `preset ${preset} fills knobs within range (${bad.map(([k]) => k).join(',') || 'all in'})`);
    }

    // ── 4. Knob release moves the field; amp 0 flattens it. ────────────────
    await page.evaluate(() => window.__outrun.editor.applyTerrainPreset('hills'));
    await sleep(1200);
    const hHills = await probe();
    await page.evaluate(() => window.__outrun.editor.setTerrainKnobs({ amp: 0 }));
    await sleep(1200);
    const hFlat = await probe();
    assert(hash(hHills.hs) !== hash(hFlat.hs), 'knob release rebuilds the field (probe hash moves)');
    assert(pick(hFlat, 'off').every((v) => Math.abs(v) < 0.05),
      `amp 0 flattens the field (off-corridor max ${Math.max(...pick(hFlat, 'off').map(Math.abs)).toFixed(3)} m)`);

    // ── 5. Doc round-trip: mode + knobs survive save/exit/enter. ──────────
    await page.evaluate(() => window.__outrun.editor.applyTerrainPreset('mountains'));
    await page.evaluate(() => window.__outrun.editor.setTerrainMode('field'));
    await sleep(1200);
    const knobsBefore = await page.evaluate(() => window.__outrun.editor.terrainKnobs());
    await page.evaluate(() => window.__outrun.editor.saveDoc());
    await page.evaluate(() => window.__outrun.exitEdit());
    await waitFor(page, () => window.__outrun.mode === 'title', 'exitEdit → title');
    await page.evaluate(() => window.__outrun.enterEdit());
    await waitFor(page, () => window.__outrun.mode === 'edit', 're-enter edit');
    await sleep(1500);
    const rt = await page.evaluate(() => ({
      mode: window.__outrun.editor.terrainMode(),
      knobs: window.__outrun.editor.terrainKnobs(),
    }));
    assert(rt.mode === 'field', `mode survives the round-trip (got ${rt.mode})`);
    assert(JSON.stringify(rt.knobs) === JSON.stringify(knobsBefore),
      'knobs survive the round-trip');

    // ── 6. Strip round trip restores the strip geometry exactly. ──────────
    await page.evaluate(() => window.__outrun.editor.setTerrainMode('strip'));
    await sleep(2500);
    const hBack = await probe();
    assert(hash(hBack.hs) === hash0, 'strip mode unchanged after a field round trip (hash equal)');
  }

  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S17 terrain v2 field + knobs + presets');