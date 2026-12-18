// S26f auto-test — the ULTRA fidelity pass (operator S26+ list: "plan and
// build a variety of effects, tweaks and improvements for ultra to increase
// the visual fidelity for top-tier gaming rigs — e.g. soft shadows,
// volumetric clouds, actual front lights on all cars").
// What changed (all ULTRA-gated — low/medium/high stay byte-identical):
//   • soft shadows: r187 removed PCFSoftShadowMap (falls back to PCF), but
//     its PCF kernel consumes light.shadow.radius — ULTRA widens it (3.5
//     texels of penumbra on the 4096² map); lower tiers keep radius 1.
//   • volumetric clouds: the cloud shell gains a raymarched slab branch
//     (uVol uniform, 16 jittered steps, Beer-Lambert + sun silver lining);
//     ULTRA switches the shell to it, lower tiers keep the planar fbm.
//   • front lights on all cars: ULTRA adds instanced beam cones to the
//     civvy fleets (every car shows headlights at night) + a 6-spot pool
//     that rides the nearest civvies so the road ahead is REALLY lit.
// Legs (readback-only: SwiftShader cannot pixel-verify ULTRA — 4096² maps +
// a CPU raymarch would take minutes per frame; the zero-error leg catches
// GLSL compile failures because both cloud branches compile on first use):
//   1  baseline tier: radius 1, shell clouds, no spot pool, no beams
//   2  ULTRA: radius ≥ 3, volumetric clouds, pool of 6, beams on
//      (the title rides sunset → moodLightsOn opens the fleet light gate)
//   3  back to auto: the baseline returns (the pass is reversible)
//   4  zero page errors
// Run: node tools/test-edit-step35.mjs   (dev server on :5199)
import { assert, guardReset, launch, setMark, sleep, summary } from './editmode-lib.mjs';

const { browser, page, errors } = await launch();
try {
  await setMark(page);
  await sleep(600);

  // ── 1: the baseline tier (auto → low on SwiftShader) ──
  const base = await page.evaluate(() => window.__outrun.ultraFx());
  assert(base.shadowRadius === 1, `baseline shadow radius is the sharp PCF 1 (${base.shadowRadius})`);
  assert(base.cloudMode === 'shell', `baseline clouds are the planar shell (${base.cloudMode})`);
  assert(base.poolSize === 0, `baseline carries no civvy spot pool (${base.poolSize})`);
  assert(base.beamsOn === false, `baseline carries no beam cones (${base.beamsOn})`);

  // ── 2: ULTRA switches all three passes on ──
  await page.evaluate(() => window.__outrun.gfx.setTier('ultra'));
  // The 4096² map + the spot pool's light-count change force one recompile
  // sweep; the readbacks are pure JS state and do not wait for a frame.
  const ultra = await page.evaluate(() => window.__outrun.ultraFx());
  assert(ultra.shadowRadius >= 3, `ULTRA softens the PCF kernel (${ultra.shadowRadius} ≥ 3 texels)`);
  assert(ultra.cloudMode === 'volumetric', `ULTRA swaps in the volumetric cloud deck (${ultra.cloudMode})`);
  assert(ultra.poolSize === 6, `ULTRA rides a 6-spot civvy pool (${ultra.poolSize})`);
  assert(ultra.beamsOn === true, `ULTRA shows beam cones on the fleet (sunset gate open)`);

  // ── 3: leaving ULTRA restores the baseline (no lingering state) ──
  await page.evaluate(() => window.__outrun.gfx.setTier('auto'));
  await sleep(400); // let one frame land at the restored tier before reading
  const back = await page.evaluate(() => window.__outrun.ultraFx());
  assert(back.shadowRadius === 1 && back.cloudMode === 'shell',
    `auto restores sharp PCF + shell clouds (${back.shadowRadius}/${back.cloudMode})`);
  assert(back.poolSize === 0 && back.beamsOn === false,
    `auto drops the pool + beams (${back.poolSize}/${back.beamsOn})`);

  // ── 4: zero page errors (GLSL compile failures land here) ──
  assert(errors.length === 0, `no console errors (got ${errors.length})`,
    errors.slice(0, 3).join(' | '));
  await guardReset(page);
} finally {
  await browser.close();
  summary('S26f ultra fidelity pass');
}
