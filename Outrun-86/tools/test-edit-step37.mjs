// S26g3 auto-test — traffic bed + honks + ambience (operator S26+ list:
// "effects (proper engine sounds ..., traffic, honks) / ambience
// (different types: city, county side, beach ....)").
// What changed:
//   • trafficBed.ts: one shared civvy-engine wash (detuned saw trio +
//     tire-noise band) — main.ts feeds it the fleet proximity + average
//     speed each drive frame (deduped setTargetAtTime writes).
//   • honk.ts: the dual-square horn synth; main.ts owns the trigger (same-
//     way civvy braking within 18 m + cooldown + distance-scaled level).
//   • ambience.ts: four crossfaded beds (city / countryside / beach /
//     night) with the auto resolver keyed on the track id; the settings
//     ambience/ambienceLevel pick the bed, 'auto' follows the track.
//   • settings grow: honksOn, trafficOn, ambience, ambienceLevel.
// Legs:
//   1  the defaults + the auto resolver's track mapping (pure function)
//   2  a gesture boots the graph: the bed exists, the title's ambience
//      auto-resolves (boot spine = TRACKS.city → city bed)
//   3  the honk synth fires through the dev blast (cooldown merges the
//      immediate second call)
//   4  honksOn/ambience toggles persist in the save
//   5  the race leg: the bed + the honk trigger scan RUN in drive mode
//      (counters advance; the quickRace retry pattern from step1)
//   6  zero page errors
// Run: node tools/test-edit-step37.mjs   (dev server on :5199)
import { assert, guardReset, launch, setMark, sleep, summary } from './editmode-lib.mjs';

const { browser, page, errors } = await launch();
try {
  await setMark(page);

  // ── 1: defaults + the resolver mapping ──
  const fx0 = await page.evaluate(() => window.__outrun.effectsFx());
  assert(fx0.honksOn === true && fx0.trafficOn === true,
    `honks + traffic default on (${fx0.honksOn}/${fx0.trafficOn})`);
  assert(fx0.ambienceType === 'auto' && Math.abs(fx0.ambienceLevel - 0.5) < 1e-6,
    `ambience defaults to auto at 0.5 (${fx0.ambienceType}/${fx0.ambienceLevel})`);
  const map = await page.evaluate(() => ({
    city: window.__outrun.ambienceResolve('city'),
    metropol: window.__outrun.ambienceResolve('metropol'),
    bay: window.__outrun.ambienceResolve('bay'),
    mountains: window.__outrun.ambienceResolve('mountains'),
    desert: window.__outrun.ambienceResolve('desert'),
    myBeachMap: window.__outrun.ambienceResolve('sunset-beach-run'),
  }));
  assert(map.city === 'city' && map.metropol === 'city' && map.bay === 'beach',
    `city/metropol → city, bay → beach (${JSON.stringify(map)})`);
  assert(map.mountains === 'countryside' && map.desert === 'countryside',
    `mountains/desert → countryside (${map.mountains}/${map.desert})`);
  assert(map.myBeachMap === 'beach', `custom slugs keyword-resolve (beach)`);

  // ── 2: gesture boots the graph; the title ambience resolves ──
  await page.mouse.click(640, 360); // inert title space (START owns launching)
  await sleep(800);
  let fx = await page.evaluate(() => window.__outrun.effectsFx());
  if (!fx.bedCreated) {
    await sleep(700);
    fx = await page.evaluate(() => window.__outrun.effectsFx());
  }
  assert(fx.bedCreated === true, 'the traffic bed exists after the first gesture');
  assert(fx.ambienceBed === 'city',
    `the title ambience auto-resolves (boot track city → ${fx.ambienceBed})`);

  // ── 3: the honk synth fires; the cooldown merges the second call ──
  // BOTH blasts ride ONE synchronous evaluate: ctx.currentTime does not
  // advance inside a single JS turn, so the second call is guaranteed to
  // land inside the synth's 120 ms merge window. (Two separate CDP
  // round-trips can drift past 120 ms of wall clock under SwiftShader
  // load — the merge would then correctly let the blast through.)
  const [h1, h2] = await page.evaluate(() => {
    window.__outrun.debugHonk(0.8);
    const a = window.__outrun.effectsFx().honkBlasts;
    window.__outrun.debugHonk(0.8); // same synchronous turn → merged
    const b = window.__outrun.effectsFx().honkBlasts;
    return [a, b];
  });
  assert(h1 === fx.honkBlasts + 1, `the dev blast fired (counter ${fx.honkBlasts} → ${h1})`);
  assert(h2 === h1, `the cooldown merged the immediate second blast (${h2})`);

  // ── 4: the toggles persist ──
  await page.evaluate(() => window.__outrun.setSettings({ honksOn: false, ambience: 'beach' }));
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('outrun86:save:v1')));
  assert(saved?.settings?.honksOn === false && saved?.settings?.ambience === 'beach',
    'honksOn=false + ambience=beach persist in the save');
  const fxBeach = await page.evaluate(() => window.__outrun.effectsFx());
  assert(fxBeach.ambienceBed === 'beach', `the explicit ambience pick overrides auto (${fxBeach.ambienceBed})`);
  await page.evaluate(() => window.__outrun.setSettings({ honksOn: true, ambience: 'auto' }));

  // ── 5: the race leg — the bed + the trigger scan run in drive ──
  await guardReset(page);
  const raceStarted = (timeout) => page.waitForFunction(
    () => window.__outrun.mode === 'drive' && window.__outrun.race !== null,
    { timeout, polling: 250 },
  ).then(() => true, () => false);
  await page.evaluate(() => window.__outrun.start('quickRace'));
  let raced = await raceStarted(45000);
  if (!raced) {
    await guardReset(page);
    await page.evaluate(() => window.__outrun.start('quickRace'));
    raced = await raceStarted(45000);
  }
  assert(raced, 'quickRace starts (within one contention retry)');
  if (raced) {
    await sleep(1500); // let the fleet + the scan settle
    const fxDrive = await page.evaluate(() => window.__outrun.effectsFx());
    assert(fxDrive.bedUpdates > 0, `the traffic bed updates in drive (${fxDrive.bedUpdates} writes)`);
    assert(fxDrive.honkScan > 0, `the honk trigger scan runs in drive (${fxDrive.honkScan} scans)`);
  }

  // ── 6: zero page errors ──
  assert(errors.length === 0, `no console errors (got ${errors.length})`,
    errors.slice(0, 3).join(' | '));
  await guardReset(page);
} finally {
  await browser.close();
  summary('S26g3 traffic bed + honks + ambience');
}
