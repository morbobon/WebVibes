// S26d auto-test — car reflection VARIANTS (operator S26+ list: "Add
// reflections to cars - a few different variants to chose from").
// The live cube probe (reflectionProbe.ts) already reflects the scene into
// the registered car paint; the variants pick HOW the paint answers:
//   matte — no IBL response at all (envMapIntensity 0; the envMap stays
//           assigned because three r187 OVERRIDES envMapIntensity with
//           scene.environmentIntensity whenever material.envMap is null)
//   sky   — envMap null → the mood IBL bake (scene.environment), the
//           pre-probe look
//   live  — the probe PMREM (default; the 2026-12-14 operator behaviour)
//   mirror— live + the ×2.2 chrome pop
// Legs:
//   1  the pause menu carries the REFLECTIONS row (4 options)
//   2  the registry covers the field (hero + traffic paint) and the first
//      probe sweep lands (every registered material samples the map)
//   3  matte zeroes the response (zero count = total, avg intensity 0)
//   4  sky drops the envMap (withMap 0) but keeps the night response
//   5  live restores the map; mirror multiplies the intensity ×2.2
//   6  the variant persists in the meta-save and survives a reload
//   7  zero page errors
// Run: node tools/test-edit-step32.mjs   (dev server on :5199)
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, guardReset, launch, setMark, sleep, summary } from './editmode-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, '..', 'evidence', 'editmode');
mkdirSync(EVIDENCE, { recursive: true });

const { browser, page, errors } = await launch();
try {
  await setMark(page);

  // ── 1: the pause menu row exists with the four variants ──
  const row = await page.evaluate(() => {
    const sel = document.querySelector('.pause-overlay [data-s="reflections"]');
    return sel ? [...sel.options].map((o) => o.value) : null;
  });
  assert(row && JSON.stringify(row) === JSON.stringify(['matte', 'sky', 'live', 'mirror']),
    `the pause menu carries REFLECTIONS matte/sky/live/mirror (${row?.join(',')})`);

  // ── 2: registry coverage + the first probe sweep ──
  // The hero GLB + traffic bank mount asynchronously after the ready gate,
  // so poll node-side for the registry to fill (the in-page async variant
  // hung once in step30).
  let boot = null;
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    boot = await page.evaluate(() => window.__outrun.carRefl());
    if (boot.total > 0) break;
  }
  assert(boot && boot.total > 0, `the paint registry covers the field (${boot?.total} materials)`);
  assert(boot && boot.variant === 'live', `the default variant is live (${boot?.variant})`);
  // the probe sweeps one face per frame + a PMREM at completion — swiftshader
  // frames are slow, so poll node-side.
  let swept = false;
  for (let i = 0; i < 120 && !swept; i++) {
    await sleep(250);
    swept = await page.evaluate(() => {
      const s = window.__outrun.carRefl();
      return s.total > 0 && s.withMap === s.total;
    });
  }
  const live = await page.evaluate(() => window.__outrun.carRefl());
  assert(swept && live.withMap === live.total,
    `the first probe sweep lands — every material samples the map (${live.withMap}/${live.total})`);
  const liveAvg = live.avgIntensity;
  assert(liveAvg > 0, `live paint carries a positive env response (${liveAvg.toFixed(3)})`);
  await page.screenshot({ path: join(EVIDENCE, 's32-reflections-live.jpeg'), type: 'jpeg', quality: 88 });

  // ── 3: matte zeroes the response (envMap stays assigned — three r187
  //      overrides envMapIntensity with scene.environmentIntensity when the
  //      material's envMap is null) ──
  const matte = await page.evaluate(() => {
    window.__outrun.setSettings({ reflections: 'matte' });
    return window.__outrun.carRefl();
  });
  assert(matte.zero === matte.total && Math.abs(matte.avgIntensity) < 1e-6,
    `matte zeroes every material (zero=${matte.zero}/${matte.total} avg=${matte.avgIntensity})`);
  assert(matte.withMap === matte.total, 'matte keeps the envMap assigned (no override kick-in)');

  // ── 4: sky drops the map (scene.environment takes over) ──
  const sky = await page.evaluate(() => {
    window.__outrun.setSettings({ reflections: 'sky' });
    return window.__outrun.carRefl();
  });
  assert(sky.withMap === 0, `sky clears the per-material envMap (${sky.withMap} assigned)`);
  assert(sky.zero === 0 && sky.avgIntensity > 0,
    `sky keeps the mood-bake response (avg=${sky.avgIntensity.toFixed(3)})`);

  // ── 5: live restores; mirror multiplies ×2.2 ──
  const backLive = await page.evaluate(() => {
    window.__outrun.setSettings({ reflections: 'live' });
    return window.__outrun.carRefl();
  });
  assert(backLive.withMap === backLive.total && Math.abs(backLive.avgIntensity - liveAvg) < 0.05,
    `live restores the probe map + intensity (${backLive.avgIntensity.toFixed(3)} ≈ ${liveAvg.toFixed(3)})`);
  const mirror = await page.evaluate(() => {
    window.__outrun.setSettings({ reflections: 'mirror' });
    return window.__outrun.carRefl();
  });
  const ratio = mirror.avgIntensity / backLive.avgIntensity;
  assert(Math.abs(ratio - 2.2) < 0.05,
    `mirror pops the response ×2.2 (${ratio.toFixed(3)})`);
  await page.screenshot({ path: join(EVIDENCE, 's32-reflections-mirror.jpeg'), type: 'jpeg', quality: 88 });

  // ── 6: persistence — the save carries the pick; a reload restores it ──
  const saved = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('outrun86:save:v1')));
  assert(saved?.settings?.reflections === 'mirror',
    `the save carries reflections=mirror (${saved?.settings?.reflections})`);
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(
    () => window.__outrun && window.__outrun.title && !document.getElementById('loading'),
    { timeout: 90000, polling: 500 },
  );
  await setMark(page);
  await sleep(600);
  let reloaded = null;
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    reloaded = await page.evaluate(() => window.__outrun.carRefl());
    if (reloaded.total > 0) break;
  }
  assert(reloaded.variant === 'mirror' && reloaded.total > 0,
    `reload restores MIRROR (variant=${reloaded.variant} materials=${reloaded.total})`);

  // ── 7: zero page errors ──
  assert(errors.length === 0, `no console errors (got ${errors.length})`,
    errors.slice(0, 3).join(' | '));
  await guardReset(page);
} finally {
  await browser.close();
  summary('S26d car reflection variants');
}