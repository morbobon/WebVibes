// S20 standalone test — road generator v1 (D7).
// Run: node tools/test-edit-step20.mjs (dev server on :5199).
// DRAFT (2026-12-17): contract-level; revise at implementation time.
// Contracts (plan §S20):
//   1. loop ON → the generated spine closes (seam sample duplicated:
//      sample n ≡ sample 0, uniqueCount = samples.length − 1);
//   2. lane count drives ribbon width (lanes 2 vs 4 → measured span ratio ≈ 2);
//   3. chicane/S knobs change curvature variance monotonically;
//   4. elevation profile: flat → |elev| ≈ 0; rolling/climb → |y| peaks where
//      promised (rolling: crests+dips across the lap; climb: rise then ease);
//   5. seed reproduces bit-for-bit (same seed → identical spine hash);
//   6. rebuild-on-release discipline (knob commit moves the spine hash);
//   7. generator output survives the doc round-trip (spine knobs in the doc).
// Observability: the ROAD section (MAP panel, pre-S27) + editor hooks
// generatorProbe / spineHash / curvatureStats / ribbonWidth / generateRoad /
// generatorKnobs / setGeneratorKnobs / applyGeneratorPreset.
// Evidence: s20-generator.jpeg (preset B view; preset A persists via the
// save/reload leg — two frames in one jpeg is not achievable headlessly,
// the commit message records both preset hashes instead).
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, '..', 'evidence', 'editmode');
mkdirSync(EVIDENCE, { recursive: true });

const { browser, page, errors } = await launch();
try {
  await setMark(page);
  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (entered) {
    // ── 1. Loop closes: seam sample duplicated. ────────────────────────────
    await page.evaluate(() => window.__outrun.editor.setGeneratorKnobs({
      loop: true, length: 900, lanes: 4, width: 4.5, smoothness: 0.5,
      chicaneCount: 0, chicaneAmp: 0, sCurveCount: 0, sCurveAmp: 0,
      elevProfile: 'flat', elevAmp: 0, seed: 4242,
    }));
    await page.evaluate(() => window.__outrun.editor.generateRoad());
    await sleep(2500);
    const seam = await page.evaluate(() => window.__outrun.editor.generatorProbe());
    assert(seam.closed === true, 'generator loop flag on');
    assert(seam.seamDelta < 1e-6,
      `closed spine duplicates the seam sample (Δ ${seam.seamDelta.toExponential(2)})`);
    assert(seam.uniqueCount === seam.samples - 1,
      `uniqueCount = samples − 1 on loops (${seam.uniqueCount}/${seam.samples})`);

    // ── 2. Lane count drives ribbon width. ─────────────────────────────────
    const w4 = await page.evaluate(() => window.__outrun.editor.ribbonWidth());
    await page.evaluate(() => window.__outrun.editor.setGeneratorKnobs({ lanes: 2 }));
    await sleep(2500);
    const w2 = await page.evaluate(() => window.__outrun.editor.ribbonWidth());
    assert(Math.abs(w4 / w2 - 2) < 0.15,
      `ribbon width tracks lanes (4 lanes ${w4.toFixed(1)} m / 2 lanes ${w2.toFixed(1)} m)`);

    // ── 3. Chicane + S knobs move curvature variance monotonically. ────────
    await page.evaluate(() => window.__outrun.editor.setGeneratorKnobs({ lanes: 4, chicaneCount: 0, chicaneAmp: 0, sCurveCount: 0, sCurveAmp: 0 }));
    await sleep(2500);
    const c0 = (await page.evaluate(() => window.__outrun.editor.curvatureStats())).variance;
    await page.evaluate(() => window.__outrun.editor.setGeneratorKnobs({ chicaneCount: 3, chicaneAmp: 0.6 }));
    await sleep(2500);
    const c1 = (await page.evaluate(() => window.__outrun.editor.curvatureStats())).variance;
    await page.evaluate(() => window.__outrun.editor.setGeneratorKnobs({ chicaneCount: 3, chicaneAmp: 1.2 }));
    await sleep(2500);
    const c2 = (await page.evaluate(() => window.__outrun.editor.curvatureStats())).variance;
    assert(c1 > c0 && c2 > c1,
      `chicane amp raises curvature variance monotonically (${c0.toFixed(4)} → ${c1.toFixed(4)} → ${c2.toFixed(4)})`);

    // ── 4. Elevation profiles. ─────────────────────────────────────────────
    await page.evaluate(() => window.__outrun.editor.setGeneratorKnobs({ chicaneAmp: 0, elevProfile: 'flat', elevAmp: 0 }));
    await sleep(2500);
    const flat = await page.evaluate(() => window.__outrun.editor.elevationStats());
    assert(flat.maxAbs < 0.05, `flat profile: |elev| ≈ 0 (max ${flat.maxAbs.toFixed(3)})`);
    await page.evaluate(() => window.__outrun.editor.setGeneratorKnobs({ elevProfile: 'rolling', elevAmp: 6 }));
    await sleep(2500);
    const roll = await page.evaluate(() => window.__outrun.editor.elevationStats());
    assert(roll.maxAbs > 3 && roll.crests >= 2,
      `rolling profile: crests + dips across the lap (max ${roll.maxAbs.toFixed(1)} m, ${roll.crests} crests)`);
    await page.evaluate(() => window.__outrun.editor.setGeneratorKnobs({ elevProfile: 'climb', elevAmp: 8 }));
    await sleep(2500);
    const climb = await page.evaluate(() => window.__outrun.editor.elevationStats());
    assert(climb.rise > 4, `climb profile rises over the lap (Δ ${climb.rise.toFixed(1)} m)`);

    // ── 5. Seed reproduces bit-for-bit. ────────────────────────────────────
    await page.evaluate(() => window.__outrun.editor.setGeneratorKnobs({ elevProfile: 'rolling', elevAmp: 4, seed: 777 }));
    await sleep(2500);
    const hA = await page.evaluate(() => window.__outrun.editor.spineHash());
    await page.evaluate(() => window.__outrun.editor.setGeneratorKnobs({ seed: 888 }));
    await sleep(2500);
    const hB = await page.evaluate(() => window.__outrun.editor.spineHash());
    await page.evaluate(() => window.__outrun.editor.setGeneratorKnobs({ seed: 777 }));
    await sleep(2500);
    const hA2 = await page.evaluate(() => window.__outrun.editor.spineHash());
    assert(hA === hA2, 'the same seed reproduces the spine bit-for-bit');
    assert(hA !== hB, 'a different seed moves the spine');

    // ── 6. Presets + doc round-trip. ───────────────────────────────────────
    await page.evaluate(() => window.__outrun.editor.applyGeneratorPreset('oval'));
    await sleep(1500);
    const knobs = await page.evaluate(() => window.__outrun.editor.generatorKnobs());
    assert(knobs.loop === true && knobs.lanes >= 2, `preset fills knobs (loop ${knobs.loop}, lanes ${knobs.lanes})`);
    await page.evaluate(() => window.__outrun.editor.saveDoc());
    await page.evaluate(() => window.__outrun.exitEdit());
    await waitFor(page, () => window.__outrun.mode === 'title', 'exitEdit → title');
    await page.evaluate(() => window.__outrun.enterEdit());
    await waitFor(page, () => window.__outrun.mode === 'edit', 're-enter edit');
    await sleep(1500);
    const rt = await page.evaluate(() => window.__outrun.editor.generatorKnobs());
    assert(JSON.stringify(rt) === JSON.stringify(knobs),
      'generator knobs survive the doc round-trip');

    // ── 7. Evidence shot. The generated spine sits centered on the world
    // origin, so the entry pose (framed over the OLD spine) misses it; and
    // every aerial vantage drowns the 9 m ribbon in the city skyline the
    // dressing scatter places along the spine. The honest view is ON the
    // road: above the spawn sample looking down the tangent — ribbon,
    // lanes and the climb elevation read (the shape itself rides the MAP
    // readout: length · control points · samples).
    await page.evaluate(() => window.__outrun.editor.applyGeneratorPreset('alpine'));
    await sleep(2500);
    await page.evaluate(() => {
      const ou = window.__outrun;
      const s = ou.spine.samples[ou.spine.def.spawnIndex];
      const yaw = (Math.atan2(-s.tx, -s.tz) * 180) / Math.PI;
      ou.editor.setCamPose([s.x, s.elev + 4, s.z], yaw, 5);
    });
    await sleep(600);
    await page.screenshot({ path: join(EVIDENCE, 's20-generator.jpeg'), type: 'jpeg', quality: 85 });
    console.log('  shot evidence/editmode/s20-generator.jpeg');
  }

  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S20 road generator v1');