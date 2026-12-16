// S1 auto-test — 'edit' state skeleton, F2 toggle, edit-state keydown guards.
// Build plan: docs/edit-mode-build-plan.md §S1. Run: node tools/test-edit-step1.mjs
// (dev server on :5199)
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, guardReset, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, '..', 'evidence', 'editmode');

const { browser, page, errors } = await launch();
try {
  await setMark(page);
  // 1. Boot state.
  assert(await page.evaluate(() => window.__outrun.mode) === 'title', 'boots into title');

  // 2. enterEdit via the hook → edit state: overlay hidden, hero hidden, race
  //    state torn down, edit fleet alive, title attract fleet disposed.
  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit() → mode=edit');
  if (entered) {
    const st = await page.evaluate(() => ({
      overlayShow: document.querySelector('.title-overlay')?.classList.contains('show') ?? null,
      carVisible: window.__outrun.car.group.visible,
      traffic: window.__outrun.traffic !== null,
      mp: window.__outrun.mp !== null,
      mw: window.__outrun.mw !== null,
      editTraffic: window.__outrun.editTraffic !== null,
      titleTraffic: window.__outrun.titleTraffic !== null,
    }));
    assert(st.overlayShow === false, 'title overlay loses .show on entry');
    assert(st.carVisible === false, 'hero car hidden in edit');
    assert(!st.traffic && !st.mp && !st.mw, 'race state torn down on entry');
    assert(st.editTraffic === true, 'edit traffic fleet spawned');
    assert(st.titleTraffic === false, 'title attract fleet disposed on entry');
    // Spec letter: clear weather on entry + HUD chrome hidden (S1 review:
    // the fps/radio chrome leaked into the edit view; the radio click writes
    // the save — R1-3 hazard).
    assert(await page.evaluate(() => window.__outrun.weather.rainLevel) === 0,
      'clear weather on entry (rainLevel 0)');
    const chrome = await page.evaluate(() => ({
      fpsOff: document.querySelector('#fps')?.classList.contains('off') ?? null,
      radioOff: document.querySelector('#radio')?.classList.contains('off') ?? null,
    }));
    assert(chrome.fpsOff === true && chrome.radioOff === true, 'HUD chrome hidden in edit');
  }

  // 3. Key inertness in edit: KeyP/KeyL/Digit9/KeyM are dead (KeyM writes the
  //    save via patchSave — the R1-3 hazard). Escape exits (pointer lock is
  //    null headless), so inert keys go first, Escape last.
  await page.evaluate(() => {
    const car = window.__outrun.car;
    window.__s1 = { liveries: 0 };
    const orig = car.cycleLivery.bind(car);
    car.cycleLivery = () => { window.__s1.liveries += 1; return orig(); };
  });
  const before = await page.evaluate(() => ({
    song: window.__outrun.save.settings.song,
    c64: window.__outrun.c64,
  }));
  for (const code of ['KeyP', 'KeyL', 'Digit9', 'KeyM']) {
    // Spec letter (build-plan S1 assertion 3): a fresh enterEdit() before each
    // key — a no-op while mode === 'edit', it documents the per-key re-entry.
    await page.evaluate(() => window.__outrun.enterEdit());
    await page.evaluate((c) => window.dispatchEvent(new KeyboardEvent('keydown', { code: c })), code);
    await sleep(200);
    const st = await page.evaluate(() => ({
      mode: window.__outrun.mode,
      paused: window.__outrun.paused,
      pauseOpen: window.__outrun.pauseMenuOpen,
    }));
    assert(st.mode === 'edit' && !st.paused && !st.pauseOpen,
      `${code} inert in edit (no pause, still editing)`);
  }
  const after = await page.evaluate(() => ({
    liveries: window.__s1.liveries,
    song: window.__outrun.save.settings.song,
    c64: window.__outrun.c64,
  }));
  assert(after.liveries === 0, 'KeyL did not cycle the livery');
  assert(after.song === before.song, 'KeyM did not write the save (song unchanged)');
  assert(after.c64 === before.c64, 'Digit9 did not toggle C64');

  // 4. Escape (pointer lock null headless) exits edit → title, fleet swap.
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' })));
  const exited = await waitFor(page, () => window.__outrun.mode === 'title', 'Escape (unlocked) exits edit → title');
  if (exited) {
    const st = await page.evaluate(() => ({
      overlayShow: document.querySelector('.title-overlay')?.classList.contains('show') ?? null,
      editTraffic: window.__outrun.editTraffic !== null,
      titleTraffic: window.__outrun.titleTraffic !== null,
    }));
    assert(st.overlayShow === true, 'title overlay back on exit');
    assert(st.editTraffic === false, 'edit fleet disposed on exit');
    assert(st.titleTraffic === true, 'title attract fleet re-spawned on exit');
  }

  // 5. F2 round-trip (the brief's keyboard shortcut, §3).
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'F2' })));
  const f2in = await waitFor(page, () => window.__outrun.mode === 'edit', 'F2 enters edit');
  if (f2in) {
    await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' })));
    await waitFor(page, () => window.__outrun.mode === 'title', 'Escape exits edit (F2 round-trip)');
  }

  // 6. Mid-drive entry: a live race tears down into edit; exit lands on title.
  // Risk 11: swiftshader contention can stall race construction past the
  // timeout — the first attempt is therefore a NON-asserting probe (a stall
  // logs a warn, not a FAIL), and the assertion rides the single retry after
  // the page-reset guard. A real regression fails both attempts.
  await guardReset(page);
  const raceStarted = (timeout) => page.waitForFunction(
    () => window.__outrun.mode === 'drive' && window.__outrun.race !== null,
    { timeout, polling: 250 },
  ).then(() => true, () => false);
  await page.evaluate(() => window.__outrun.start('quickRace'));
  let raced = await raceStarted(45000);
  if (!raced) {
    const diag = await page.evaluate(() => ({
      mode: window.__outrun?.mode,
      race: window.__outrun?.race != null,
      outrun: !!window.__outrun,
      mark: window.__editTestMark ?? 0,
    }));
    console.log('  warn quickRace first attempt stalled — diag:', JSON.stringify(diag));
    await guardReset(page);
    await page.evaluate(() => window.__outrun.start('quickRace'));
    raced = await raceStarted(45000);
  }
  assert(raced, 'quickRace starts (within one contention retry)');
  if (raced) {
    await sleep(1000); // build plan: let the race settle ~1 s before entry
    await page.evaluate(() => window.__outrun.enterEdit());
    const mid = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit mid-drive');
    if (mid) {
      assert(await page.evaluate(() => window.__outrun.race === null),
        'race torn down on mid-drive entry');
    }
    await page.evaluate(() => window.__outrun.exitEdit());
    await waitFor(page, () => window.__outrun.mode === 'title', 'exitEdit mid-drive → title');
    // Spec letter (build-plan S1 assertion 4): the fleet swap + chrome restore
    // on the exitEdit() path itself, not only the Escape path.
    const exitSt = await page.evaluate(() => ({
      editTraffic: window.__outrun.editTraffic !== null,
      titleTraffic: window.__outrun.titleTraffic !== null,
      chromeOff: document.querySelector('#radio')?.classList.contains('off') ?? null,
    }));
    assert(!exitSt.editTraffic && exitSt.titleTraffic && exitSt.chromeOff === false,
      'exitEdit(): fleets swapped + HUD chrome restored');
  }

  // 📸 Evidence: s1-edit-view.jpeg — edit view (camera still parked from the
  // title pose; S2 replaces it with the top-down entry pose).
  await page.evaluate(() => window.__outrun.enterEdit());
  await waitFor(page, () => window.__outrun.mode === 'edit', 're-enter edit for evidence');
  await sleep(2500); // swiftshader: let several frames land before the shot
  mkdirSync(EVIDENCE, { recursive: true });
  await page.screenshot({ path: join(EVIDENCE, 's1-edit-view.jpeg'), type: 'jpeg', quality: 88 });
  console.log('  shot evidence/editmode/s1-edit-view.jpeg');

  // 7. Zero page/console errors across the whole run (favicon filtered).
  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S1 edit-state skeleton');
