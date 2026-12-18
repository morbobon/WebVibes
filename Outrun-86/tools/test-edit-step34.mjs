// S26g1 auto-test — the music system (operator S26+ list: "add proper
// sounds ... music (a variety of proper chiptunes, defaulting to the outrun
// theme (also fix the current one which is broke an plays at very high
// speed))").
// What changed:
//   • the speed bug: Chiptune.tick() had no fell-behind guard — a starved
//     setInterval (background tab, heavy frames) leaves nextStepTime in the
//     past and the catch-up while-loop fires every missed note at once: the
//     machine-gun "very high speed" read. The fix resyncs the scheduler
//     clock instead of bursting; the legs below starve it ON PURPOSE and
//     assert the resync.
//   • music is first-class: settings.musicOn (default true) — the bed plays
//     from the first user gesture (title included), no longer gated behind
//     the c64 easter egg; c64 now only swaps the timbre variant.
//   • the registry grows: theme86 (the O//86 outrun theme, the DEFAULT),
//     mss, neonPulse, coastCruise.
// Legs:
//   1  the song registry carries four songs; the default pick is theme86
//   2  a first gesture starts the music bed without c64 (synthwave variant)
//   3  the starvation guard: a 2 s fell-behind resyncs (steps jump stays
//      small) instead of bursting the backlog
//   4  musicOn off stops the bed + persists; on restarts it
//   5  zero page errors
// Run: node tools/test-edit-step34.mjs   (dev server on :5199)
import { assert, guardReset, launch, setMark, sleep, summary } from './editmode-lib.mjs';

const { browser, page, errors } = await launch();
try {
  await setMark(page);

  // ── 1: the song registry + the outrun-theme default ──
  const songs = await page.evaluate(() => {
    const sel = document.querySelector('.pause-overlay [data-s="song"]');
    return sel ? [...sel.options].map((o) => o.value) : null;
  });
  assert(songs && songs.length >= 4 && songs.includes('theme86')
    && songs.includes('neonPulse') && songs.includes('coastCruise'),
    `the registry carries the chiptune set (${songs?.join(',')})`);
  const song0 = await page.evaluate(() => window.__outrun.save.settings.song);
  assert(song0 === 'theme86', `a fresh save defaults to the outrun theme (${song0})`);

  // ── 2: a first gesture starts the bed (no c64 needed) ──
  await page.mouse.click(640, 360); // title canvas: wake only, never launches
  await sleep(900);
  let m = await page.evaluate(() => window.__outrun.musicState());
  if (!m.running) { // the context resume can lag the gesture a beat
    await sleep(900);
    m = await page.evaluate(() => window.__outrun.musicState());
  }
  assert(m.running === true, `the music bed runs from the first gesture (musicOn=${m.musicOn})`);
  assert(m.variant === 'synthwave', `the non-c64 variant is synthwave (${m.variant})`);
  assert(m.song === 'theme86', `the bed plays the persisted song (${m.song})`);

  // ── 3: the starvation guard — starve the scheduler 2 s on purpose ──
  // A burst (the old bug) schedules the whole 2 s backlog at once: +64 steps
  // (2 s / 31.25 ms) in a single tick. The resync guard drops the backlog:
  // the step counter only advances with real time (~10 steps per 300 ms).
  const before = await page.evaluate(() => {
    window.__outrun.musicDebug().starve(2.0);
    return window.__outrun.musicState().steps;
  });
  await sleep(300);
  const after = await page.evaluate(() => window.__outrun.musicState());
  const jump = after.steps - before;
  assert(jump <= 24, `the fell-behind resyncs instead of bursting (step jump ${jump} ≤ 24, a burst reads ~74)`);
  // Convergence poll: the guard fires on the NEXT scheduler tick — under
  // gate contention a multi-second main-thread spike can postpone that
  // tick (the audio clock keeps running meanwhile, so `behind` grows).
  // Poll up to 6 s; a healthy resync converges within a tick or two.
  let conv = after;
  for (let i = 0; i < 30 && conv.behind >= 0.35; i++) {
    await sleep(200);
    conv = await page.evaluate(() => window.__outrun.musicState());
  }
  assert(conv.behind < 0.35, `the scheduler clock converges to realtime (behind ${conv.behind.toFixed(3)} s)`);

  // ── 4: musicOn off stops the bed; the flag persists; on restarts ──
  const off = await page.evaluate(() => {
    window.__outrun.setSettings({ musicOn: false });
    return window.__outrun.musicState();
  });
  assert(off.running === false && off.musicOn === false, 'musicOn=false stops the bed');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('outrun86:save:v1')));
  assert(saved?.settings?.musicOn === false, 'musicOn=false persists in the save');
  const on = await page.evaluate(() => {
    window.__outrun.setSettings({ musicOn: true });
    return window.__outrun.musicState();
  });
  assert(on.running === true && on.musicOn === true, 'musicOn=true restarts the bed');

  // ── 5: zero page errors ──
  assert(errors.length === 0, `no console errors (got ${errors.length})`,
    errors.slice(0, 3).join(' | '));
  await guardReset(page);
} finally {
  await browser.close();
  summary('S26g1 music system');
}