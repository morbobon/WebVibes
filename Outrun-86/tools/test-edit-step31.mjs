// S26c auto-test — the MAIN-MENU GRAPHICS panel (operator S26+ list: "a
// Graphics settings on the main menu with Low/Med/High/Ultra (+ sliders for
// various relevant settings and have it work accordingly)").
// Legs:
//   1  the title carries a GRAPHICS link; a REAL click opens the panel
//   2  the QUALITY select offers AUTO/LOW/MEDIUM/HIGH/ULTRA
//   3  the tier ladder lands: ULTRA 4096² + full res · LOW 1024² + 0.75 ·
//      MEDIUM 2048² + 0.85 · HIGH 2048² + full res (atomic reads — the
//      dynamic-res ladder can step between frames on swiftshader)
//   4  the EXPOSURE slider is a RELATIVE knob: doubling the knob value
//      doubles the effective exposure (mood base cancels in the ratio)
//   5  the absolute knobs land: bloom / reflections / haze / AO detail
//   6  the AO + flare checkboxes land
//   7  Escape closes; the title un-blocks
//   8  KeyG opens; Enter while open closes WITHOUT launching a race
//   9  the pause menu's QUALITY select grew the ULTRA option
//  10  a track cycle (applyMood tail) does not eat the exposure knob
//  11  persistence: the meta-save carries tier + knobs; a reload restores
//      the live state (shadow res, knobs, effective exposure)
//  12  zero page errors
// Run: node tools/test-edit-step31.mjs   (dev server on :5199)
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, guardReset, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, '..', 'evidence', 'editmode');
mkdirSync(EVIDENCE, { recursive: true });

const { browser, page, errors } = await launch();
try {
  await setMark(page);

  // ── 1: the GRAPHICS link exists and a real click opens the panel ──
  const gbox = await page.evaluate(() => {
    const el = document.querySelector('[data-act="gfx"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, pe: getComputedStyle(el).pointerEvents };
  });
  assert(gbox !== null, 'the title carries a GRAPHICS link');
  assert(gbox && gbox.pe === 'auto', `GRAPHICS link takes pointer events (pe=${gbox?.pe})`);
  await page.mouse.click(gbox.x, gbox.y);
  await sleep(600);
  const open1 = await page.evaluate(() => ({
    up: !!document.querySelector('.gfx-overlay.show'),
    mode: window.__outrun.mode,
    blocked: window.__outrun.title.blocked,
  }));
  assert(open1.up && open1.mode === 'title' && open1.blocked,
    `real click opens the panel and blocks the title (up=${open1.up} mode=${open1.mode})`);

  // ── 2: the QUALITY select offers the full ladder ──
  const tierOpts = await page.evaluate(() =>
    [...document.querySelectorAll('.gfx-overlay [data-g="tier"] option')].map((o) => o.value));
  assert(JSON.stringify(tierOpts) === JSON.stringify(['auto', 'low', 'medium', 'high', 'ultra']),
    `QUALITY offers AUTO/LOW/MEDIUM/HIGH/ULTRA (${tierOpts.join(',')})`);

  // ── 3: the tier ladder lands (DOM path for ULTRA, hook path for the rest;
  //      set+read atomic — the res ladder can step between frames) ──
  const viaSelect = await page.evaluate(() => {
    const sel = document.querySelector('.gfx-overlay [data-g="tier"]');
    sel.value = 'ultra';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return window.__outrun.gfx.state();
  });
  assert(viaSelect.tier === 'ultra' && viaSelect.tierId === 'ultra'
    && viaSelect.shadowRes === 4096 && viaSelect.resScale === 1,
    `ULTRA via the select: 4096² shadows + full res (res=${viaSelect.shadowRes} scale=${viaSelect.resScale})`);
  const low = await page.evaluate(() => {
    window.__outrun.gfx.setTier('low');
    return window.__outrun.gfx.state();
  });
  assert(low.shadowRes === 1024 && low.resScale === 0.75,
    `LOW: 1024² shadows + 0.75 res (res=${low.shadowRes} scale=${low.resScale})`);
  const med = await page.evaluate(() => {
    window.__outrun.gfx.setTier('medium');
    return window.__outrun.gfx.state();
  });
  assert(med.shadowRes === 2048 && med.resScale === 0.85,
    `MEDIUM: 2048² shadows + 0.85 res (res=${med.shadowRes} scale=${med.resScale})`);
  const high = await page.evaluate(() => {
    window.__outrun.gfx.setTier('high');
    return window.__outrun.gfx.state();
  });
  assert(high.shadowRes === 2048 && high.resScale === 1,
    `HIGH: 2048² shadows + full res (res=${high.shadowRes} scale=${high.resScale})`);

  // ── 4: exposure is RELATIVE — knob 1.27 → 2.0 scales the effective
  //      exposure by 2/1.27 regardless of the mood base ──
  const setSlider = (key, v) => page.evaluate((k, val) => {
    const el = document.querySelector(`.gfx-overlay [data-g="${k}"]`);
    el.value = String(val);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return window.__outrun.gfx.state();
  }, key, v);
  const s127 = await setSlider('exposure', 1.27);
  const s20 = await setSlider('exposure', 2.0);
  const ratio = s20.exposure / s127.exposure;
  assert(Math.abs(ratio - 2 / 1.27) < 0.01,
    `exposure knob is relative to the mood base (E(2.0)/E(1.27)=${ratio.toFixed(3)} ≈ 2/1.27)`);
  const outTxt = await page.evaluate(() =>
    document.querySelector('.gfx-overlay [data-g-out="exposure"]')?.textContent);
  assert(outTxt === '2.00', `the slider output mirrors the value ("${outTxt}")`);

  // ── 5: the absolute knobs land ──
  const sBloom = await setSlider('bloomStrength', 0.6);
  const sSsr = await setSlider('ssr', 0.9);
  const sHaze = await setSlider('haze', 0.5);
  const sAo = await setSlider('aoScale', 0.5);
  assert(Math.abs(sBloom.bloomStrength - 0.6) < 1e-6, `bloom knob lands (${sBloom.bloomStrength})`);
  assert(Math.abs(sSsr.ssr - 0.9) < 1e-6, `reflections knob lands (${sSsr.ssr})`);
  assert(Math.abs(sHaze.haze - 0.5) < 1e-6, `haze knob lands (${sHaze.haze})`);
  assert(Math.abs(sAo.aoScale - 0.5) < 1e-6, `AO detail knob lands (${sAo.aoScale})`);

  // evidence shot: the panel up with the knobs set
  await page.screenshot({ path: join(EVIDENCE, 's31-gfx-panel.jpeg'), type: 'jpeg', quality: 88 });

  // ── 6: the AO + flare checkboxes ──
  const tog = (key, on) => page.evaluate((k, v) => {
    const el = document.querySelector(`.gfx-overlay [data-g="${k}"]`);
    el.checked = v;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return window.__outrun.gfx.state();
  }, key, on);
  const aoOff = await tog('ao', false);
  const flOff = await tog('flare', false);
  assert(aoOff.ao === false && flOff.flare === false, 'AO + flare checkboxes switch off');
  const backOn = await tog('ao', true);
  assert(backOn.ao === true, 'AO switches back on');

  // ── 7: Escape closes; the title un-blocks ──
  await page.keyboard.press('Escape');
  await sleep(400);
  const closed = await page.evaluate(() => ({
    up: !!document.querySelector('.gfx-overlay.show'),
    blocked: window.__outrun.title.blocked,
  }));
  assert(!closed.up && closed.blocked === false,
    `Escape closes the panel and the title un-blocks (up=${closed.up} blocked=${closed.blocked})`);

  // ── 8: KeyG opens; Enter while open closes WITHOUT launching ──
  await page.keyboard.press('KeyG');
  await sleep(400);
  let gUp = await page.evaluate(() => !!document.querySelector('.gfx-overlay.show'));
  if (!gUp) { // the attract fold may have swallowed the first key (wake path)
    await page.keyboard.press('KeyG');
    await sleep(400);
    gUp = await page.evaluate(() => !!document.querySelector('.gfx-overlay.show'));
  }
  assert(gUp, 'KeyG opens the panel from the title');
  await page.keyboard.press('Enter');
  await sleep(400);
  const afterEnter = await page.evaluate(() => ({
    up: !!document.querySelector('.gfx-overlay.show'),
    mode: window.__outrun.mode,
  }));
  assert(!afterEnter.up && afterEnter.mode === 'title',
    `Enter while the panel is up closes it without launching (up=${afterEnter.up} mode=${afterEnter.mode})`);

  // ── 9: the pause menu's QUALITY select grew ULTRA ──
  const pauseOpts = await page.evaluate(() => {
    const sel = document.querySelector('.pause-overlay [data-s="tier"]');
    return sel ? [...sel.options].map((o) => o.value) : null;
  });
  assert(pauseOpts && pauseOpts[pauseOpts.length - 1] === 'ultra' && pauseOpts.length === 5,
    `the pause menu QUALITY row offers ULTRA (${pauseOpts?.join(',')})`);

  // ── 10: a track cycle (applyMood tail) does not eat the exposure knob ──
  const e1 = await page.evaluate(() => {
    window.__outrun.gfx.setGfx('exposure', 2.0);
    return window.__outrun.gfx.state().exposure;
  });
  const trackBefore = await page.evaluate(() =>
    document.querySelector('#track-name')?.textContent);
  const tbox = await page.evaluate(() => {
    const el = document.querySelector('[data-act="t1"]');
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.click(tbox.x, tbox.y);
  // node-side polling (the in-page async variant hung once in step30): the
  // selector text only flips once loadTrack has landed behind the fade dip.
  let swapped = false;
  for (let i = 0; i < 80 && !swapped; i++) {
    await sleep(250);
    swapped = await page.evaluate((b) =>
      document.querySelector('#track-name')?.textContent !== b, trackBefore);
  }
  assert(swapped, 'the track-cycle click lands (selector name changes)');
  await sleep(1500); // let the world rebuild + the mood re-base settle
  const afterCycle = await page.evaluate(() => window.__outrun.gfx.state());
  assert(Math.abs(afterCycle.exposure - e1) < 0.01,
    `the mood re-base on track cycle keeps the exposure knob (${e1.toFixed(3)} → ${afterCycle.exposure.toFixed(3)})`);
  assert(afterCycle.shadowRes === 2048 && afterCycle.tierId === 'high',
    'the tier survives the track cycle');

  // ── 11: persistence — the meta-save carries tier + knobs; a reload
  //      restores the live state ──
  const eBefore = await page.evaluate(() => {
    window.__outrun.gfx.setTier('high');
    window.__outrun.gfx.setGfx('exposure', 2.0);
    window.__outrun.gfx.setGfx('ssr', 0.9);
    window.__outrun.gfx.setGfx('ao', false);
    window.__outrun.gfx.setGfx('flare', false);
    return window.__outrun.gfx.state().exposure;
  });
  const saved = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('outrun86:save:v1')));
  assert(saved && saved.tier === 'high', `the save carries tier=high (${saved?.tier})`);
  const sg = saved?.settings?.gfx ?? {};
  assert(sg.exposure === 2 && sg.ssr === 0.9 && sg.ao === false && sg.flare === false,
    `the save carries the knob block (exp=${sg.exposure} ssr=${sg.ssr} ao=${sg.ao} flare=${sg.flare})`);
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await waitFor(page, () =>
    window.__outrun && window.__outrun.title && !document.getElementById('loading'),
    'ready gate after reload', 90000);
  await setMark(page);
  await sleep(800);
  const reloaded = await page.evaluate(() => window.__outrun.gfx.state());
  assert(reloaded.tier === 'high' && reloaded.tierId === 'high' && reloaded.shadowRes === 2048,
    `reload restores HIGH (tier=${reloaded.tier} res=${reloaded.shadowRes})`);
  assert(Math.abs(reloaded.ssr - 0.9) < 1e-6 && reloaded.ao === false && reloaded.flare === false,
    `reload restores the knobs (ssr=${reloaded.ssr} ao=${reloaded.ao} flare=${reloaded.flare})`);
  assert(Math.abs(reloaded.exposure - eBefore) < 0.01,
    `reload restores the effective exposure (${eBefore.toFixed(3)} → ${reloaded.exposure.toFixed(3)})`);

  // ── 12: zero page errors ──
  assert(errors.length === 0, `no console errors (got ${errors.length})`,
    errors.slice(0, 3).join(' | '));
  await guardReset(page);
} finally {
  await browser.close();
  summary('S26c main-menu graphics panel');
}