// S26g4 auto-test — the SOUND panels (operator S26+ list: "proper sounds
// (with its own UI panel in edit mode (+ a main menu
// (Global/music/effects/ambience)))").
// What changed:
//   • soundPanel.ts: the main-menu SOUND modal — GLOBAL (master) / MUSIC
//     (on, level, song, timbre) / EFFECTS (sfx level, traffic bed, honks) /
//     AMBIENCE (bed type + level), credits-pattern plumbing (capture-phase
//     key swallow, backdrop close) opened by the title's SOUND · V link.
//   • editPanels.ts: the edit-mode SOUND panel column — the same four
//     sections over the same hooks, synced on enterEdit.
//   • settings grow: musicOn, trafficOn, honksOn, ambience, ambienceLevel.
// Legs:
//   1  V opens the modal; the row census matches the four sections
//   2  the musicOn checkbox writes + persists (and back)
//   3  the song select writes the registry pick
//   4  the timbre select flips the c64 flag (and back)
//   5  Escape closes; the title is unblocked again
//   6  edit mode carries the SOUND column (4 sections; the honks checkbox
//      writes + persists through the same hooks)
//   7  zero page errors
// Run: node tools/test-edit-step38.mjs   (dev server on :5199)
import { assert, guardReset, launch, setMark, sleep, summary } from './editmode-lib.mjs';

const { browser, page, errors } = await launch();
try {
  await setMark(page);
  await sleep(500);

  // ── 1: V opens the modal (first press may only wake the attract fold) ──
  await page.keyboard.press('KeyV');
  await sleep(350);
  let open = await page.evaluate(() =>
    !!document.querySelector('.sound-overlay.show'));
  if (!open) { // the attract fold ate the first press — wake + retry
    await page.keyboard.press('KeyV');
    await sleep(350);
    open = await page.evaluate(() =>
      !!document.querySelector('.sound-overlay.show'));
  }
  assert(open, 'V opens the SOUND modal');
  const census = await page.evaluate(() => {
    const root = document.querySelector('.sound-overlay');
    return {
      heads: [...root.querySelectorAll('.sound-head')].map((h) => h.textContent),
      sliders: root.querySelectorAll('input[type="range"][data-snd]').length,
      checks: root.querySelectorAll('input[type="checkbox"][data-snd]').length,
      selects: root.querySelectorAll('select[data-snd]').length,
      songs: [...root.querySelectorAll('[data-snd="song"] option')].map((o) => o.value),
    };
  });
  assert(census.heads.join(',') === 'GLOBAL,MUSIC,EFFECTS,AMBIENCE',
    `the four sections ride the modal (${census.heads.join('/')})`);
  assert(census.sliders === 4 && census.checks === 3 && census.selects === 3,
    `row census 4 sliders / 3 checks / 3 selects (${census.sliders}/${census.checks}/${census.selects})`);
  assert(census.songs.length >= 4, `the song select mirrors the registry (${census.songs.length})`);

  // ── 2: musicOn writes + persists ──
  await page.evaluate(() => {
    const el = document.querySelector('[data-snd="musicOn"]');
    el.checked = false;
    el.dispatchEvent(new Event('change'));
  });
  let saved = await page.evaluate(() => JSON.parse(localStorage.getItem('outrun86:save:v1')));
  assert(saved?.settings?.musicOn === false, 'the modal musicOn write persists');
  await page.evaluate(() => {
    const el = document.querySelector('[data-snd="musicOn"]');
    el.checked = true;
    el.dispatchEvent(new Event('change'));
  });

  // ── 3: the song select writes the registry pick ──
  await page.evaluate(() => {
    const el = document.querySelector('[data-snd="song"]');
    el.value = 'neonPulse';
    el.dispatchEvent(new Event('change'));
  });
  saved = await page.evaluate(() => JSON.parse(localStorage.getItem('outrun86:save:v1')));
  assert(saved?.settings?.song === 'neonPulse', `the song pick persists (${saved?.settings?.song})`);
  await page.evaluate(() => {
    const el = document.querySelector('[data-snd="song"]');
    el.value = 'theme86';
    el.dispatchEvent(new Event('change'));
  });

  // ── 4: the timbre select flips the c64 flag ──
  await page.evaluate(() => {
    const el = document.querySelector('[data-snd="timbre"]');
    el.value = 'c64';
    el.dispatchEvent(new Event('change'));
  });
  saved = await page.evaluate(() => JSON.parse(localStorage.getItem('outrun86:save:v1')));
  assert(saved?.c64 === true, 'the timbre row flips c64 on');
  await page.evaluate(() => {
    const el = document.querySelector('[data-snd="timbre"]');
    el.value = 'synthwave';
    el.dispatchEvent(new Event('change'));
  });

  // ── 5: Escape closes; the title is unblocked ──
  await page.keyboard.press('Escape');
  await sleep(300);
  const closed = await page.evaluate(() =>
    !document.querySelector('.sound-overlay.show'));
  assert(closed, 'Escape closes the modal');

  // ── 6: edit mode carries the SOUND column ──
  await page.keyboard.press('F2');
  await page.waitForFunction(() => window.__outrun?.mode === 'edit',
    { timeout: 30000, polling: 250 });
  await sleep(800); // the section rows sync on enterEdit
  const editSound = await page.evaluate(() => {
    const panel = document.querySelector('.edit-panel[data-panel="sound"]');
    if (!panel) return null;
    return {
      sections: [...panel.querySelectorAll('[data-section]')].map((s) =>
        s.getAttribute('data-section')),
      honks: !!panel.querySelector('[data-snd-ed="honksOn"]'),
      ambience: !!panel.querySelector('[data-snd-ed="ambience"]'),
    };
  });
  assert(editSound !== null, 'the edit-mode SOUND panel exists');
  assert(editSound.sections.join(',') === 'global,music,effects,ambience',
    `its four sections match the modal (${editSound.sections.join('/')})`);
  assert(editSound.honks && editSound.ambience, 'the honks + ambience rows ride it');
  await page.evaluate(() => {
    const el = document.querySelector('[data-snd-ed="honksOn"]');
    el.checked = false;
    el.dispatchEvent(new Event('change'));
  });
  saved = await page.evaluate(() => JSON.parse(localStorage.getItem('outrun86:save:v1')));
  assert(saved?.settings?.honksOn === false, 'the edit-mode honks write persists');
  await page.evaluate(() => {
    const el = document.querySelector('[data-snd-ed="honksOn"]');
    el.checked = true;
    el.dispatchEvent(new Event('change'));
  });
  await page.keyboard.press('F2'); // exit edit
  await page.waitForFunction(() => window.__outrun?.mode === 'title',
    { timeout: 30000, polling: 250 });

  // ── 7: zero page errors ──
  assert(errors.length === 0, `no console errors (got ${errors.length})`,
    errors.slice(0, 3).join(' | '));
  await guardReset(page);
} finally {
  await browser.close();
  summary('S26g4 sound panels');
}
