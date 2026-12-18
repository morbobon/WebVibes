// S26e auto-test — the contact-shadow kit upgrade (operator S26+ list:
// "Improve shadow under the cars, trees and buildings etc.").
// What changed:
//   • the HERO disc rode the old prop radial (0.62, the "hard stamp" ramp)
//     while every fleet got the round-4 car-footprint texture at 0.66 —
//     the hero now rides the fleet material + footprint scale (1.45×2.75);
//   • both lightPool radials carry vegetation's phase-21 noise treatment
//     (angular rim break + cartesian blotch) — "a perfect ellipse reads
//     stamped, a broken one reads cast" — the tuned falloff PROFILES are
//     untouched;
//   • makeContactMaterial (props/buildings/palms) rides the vegetation
//     language: dark sky-bounce green-grey + polygon offset against the
//     heightfield on slopes.
// Legs:
//   1  the hero disc is the fleet car material (identity) at 0.66 + the
//      fleet footprint scale
//   2  the car texture's rim carries the angular noise break (std > 0)
//   3  the prop texture's rim carries it too (stronger factors)
//   4  the prop material kit flags: green-grey color + polygon offset
//   5  evidence shot (title traffic over the contact pools)
//   6  zero page errors
// Run: node tools/test-edit-step33.mjs   (dev server on :5199)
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
  await sleep(1200); // let the title fleet settle over its pools

  const fx = await page.evaluate(() => window.__outrun.contactFx());

  // ── 1: hero parity with the fleet material ──
  assert(fx.isCarTex === true, 'the hero disc rides the fleet car texture (identity match)');
  assert(Math.abs(fx.opacity - 0.66) < 1e-6, `hero contact opacity is the fleet 0.66 (${fx.opacity})`);
  assert(Math.abs(fx.sx - 1.45) < 1e-6 && Math.abs(fx.sz - 2.75) < 1e-6,
    `hero footprint scale matches the fleet (${fx.sx} × ${fx.sz})`);

  // ── 2/3: the noise break — a clean radial reads ~0 angular spread ──
  assert(fx.carAngStd > 0.008,
    `the car texture rim is noise-broken (angular std ${fx.carAngStd.toFixed(4)} > 0.008)`);
  assert(fx.propAngStd > 0.012,
    `the prop texture rim is noise-broken (angular std ${fx.propAngStd.toFixed(4)} > 0.012)`);

  // ── 4: the prop kit flags (vegetation language) ──
  assert(fx.propColor === 0x0a0d08,
    `the prop pools ride the sky-bounce green-grey, not pure black (0x${fx.propColor.toString(16)})`);
  assert(fx.propOffset === true, 'the prop pools carry polygon offset (slope z-fight guard)');

  // ── 5: evidence ──
  await page.screenshot({ path: join(EVIDENCE, 's33-contact-shadows.jpeg'), type: 'jpeg', quality: 88 });

  // ── 6: zero page errors ──
  assert(errors.length === 0, `no console errors (got ${errors.length})`,
    errors.slice(0, 3).join(' | '));
  await guardReset(page);
} finally {
  await browser.close();
  summary('S26e contact shadow kit');
}