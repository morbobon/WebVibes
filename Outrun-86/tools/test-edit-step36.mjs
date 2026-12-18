// S26g2 auto-test — per-vehicle engine sounds (operator S26+ list: "effects
// (proper engine sounds (varies depending on the vehicle), ...)").
// What changed:
//   • engineProfiles.ts: the six-voice timbre table (flat6 / v10 / v8 /
//     inline4 / rotary / ev) — pure data mapped onto EngineSynth's
//     persistent graph by setProfile (param writes only).
//   • EngineSynth.update() sweeps f0 = baseHz + rpm01·(topHz − baseHz) and
//     shapes the lowpass/gains from the profile instead of the old fixed
//     55–195 Hz constants; the hero mount picks its voice (Porsche =
//     flat-six, Audi = V10) on boot and on every car swap.
// Legs (title-only — the synth reads are pure state, no frames needed):
//   1  the registry carries the six voices
//   2  a first gesture boots the graph; the hero rides the flat-6 by default
//   3  the synth APPLIED the profile (base/top/gainScale echoed back)
//   4  swapping the car to the Audi re-voices the hero to the V10
//   5  zero page errors
// Run: node tools/test-edit-step36.mjs   (dev server on :5199)
import { assert, guardReset, launch, setMark, sleep, summary } from './editmode-lib.mjs';

const { browser, page, errors } = await launch();
try {
  await setMark(page);

  // ── 1: the voice table ──
  const fx0 = await page.evaluate(() => window.__outrun.effectsFx());
  assert(fx0.profiles.length === 6
    && ['flat6', 'v10', 'v8', 'inline4', 'rotary', 'ev'].every((p) => fx0.profiles.includes(p)),
    `the registry carries the six engine voices (${fx0.profiles.join(',')})`);

  // ── 2: gesture boots the graph; the default hero rides the flat-6 ──
  await page.mouse.click(640, 360); // inert title space (START owns launching)
  await sleep(700);
  let fx = await page.evaluate(() => window.__outrun.effectsFx());
  if (!fx.synth) { // the context resume can lag the gesture a beat
    await sleep(700);
    fx = await page.evaluate(() => window.__outrun.effectsFx());
  }
  assert(fx.synth !== null, 'the engine synth exists after the first gesture');
  assert(fx.heroProfile === 'flat6', `the Porsche hero rides the flat-6 (${fx.heroProfile})`);

  // ── 3: the synth APPLIED the profile (not just main's bookkeeping) ──
  assert(fx.synth.id === 'flat6' && fx.synth.baseHz === 74 && fx.synth.topHz === 224,
    `the synth echoed the flat-6 constants (${fx.synth.id} ${fx.synth.baseHz}–${fx.synth.topHz} Hz)`);

  // ── 4: the Audi swap re-voices the hero ──
  await page.evaluate(() => window.__outrun.setSettings({ car: 'audi' }));
  await sleep(300);
  fx = await page.evaluate(() => window.__outrun.effectsFx());
  assert(fx.heroProfile === 'v10' && fx.synth.id === 'v10',
    `the Audi hero rides the V10 (${fx.heroProfile}/${fx.synth.id})`);
  assert(fx.synth.baseHz === 58 && fx.synth.topHz === 178,
    `the V10 constants reached the synth (${fx.synth.baseHz}–${fx.synth.topHz} Hz)`);
  // restore the default mount so the save stays pristine for the next suite
  await page.evaluate(() => window.__outrun.setSettings({ car: 'porsche' }));

  // ── 5: zero page errors ──
  assert(errors.length === 0, `no console errors (got ${errors.length})`,
    errors.slice(0, 3).join(' | '));
  await guardReset(page);
} finally {
  await browser.close();
  summary('S26g2 per-vehicle engine sounds');
}
