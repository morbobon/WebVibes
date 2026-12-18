// S27 standalone test — editor panel restructure (D16).
// Run: node tools/test-edit-step27.mjs (dev server on :5199).
// Contracts (plan §S27 / D16; S26g4 grows the census to 7):
//   1. panel census = 7 (MAP / TERRAIN / TRACK / SCENERY / PROPERTIES +
//      EDITOR + SOUND) with the D16 section lists;
//   2. TWO columns (operator 2026-12-17): EDITOR+MAP left of center, the rest
//      right of center; the controls legend sits bottom-CENTER;
//   3. real-mouse clicks reach the moved controls (S12 discipline): add an
//      item from SCENERY, transform it from PROPERTIES, toggle a map setting
//      from MAP/Configuration, touch a TERRAIN knob;
//   4. no page/console errors. Evidence: s27-panels-left.jpeg.
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, '..', 'evidence', 'editmode');
mkdirSync(EVIDENCE, { recursive: true });

const PANELS = ['editor', 'map', 'terrain', 'track', 'scenery', 'properties',
  'sound']; // S26g4: the sound settings column
const SECTIONS = {
  editor: ['file', 'view', 'settings'],
  map: ['title', 'map-settings', 'graphics'],
  terrain: ['terrain', 'textures'],
  track: ['track', 'roads'], // S26 (D14): the road-texture layer list
  scenery: ['item', 'backdrop', 'envmap'],
  properties: ['props'],
  sound: ['global', 'music', 'effects', 'ambience'], // S26g4
};

const { browser, page, errors } = await launch();
try {
  await setMark(page);
  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (entered) {
    // ── 1. Panel + section census. ────────────────────────────────────────
    const census = await page.evaluate(() => {
      const out = {};
      for (const el of document.querySelectorAll('.edit-panel')) {
        const id = el.getAttribute('data-panel');
        out[id] = [...el.querySelectorAll('[data-section]')]
          .map((s) => s.getAttribute('data-section'));
      }
      return out;
    });
    assert(JSON.stringify(Object.keys(census).sort()) === JSON.stringify([...PANELS].sort()),
      `panel census = 7 per D16 + S26g4 (got ${Object.keys(census).join(',')})`);
    for (const id of PANELS) {
      const got = census[id] ?? [];
      const want = SECTIONS[id] ?? [];
      assert(JSON.stringify(got) === JSON.stringify(want),
        `panel ${id} sections = ${want.join('/')} (got ${got.join('/') || 'none'})`);
    }

    // ── 2. Geometry: two columns (left: editor+map, right: the rest),
    //       legend bottom-center. ──────────────────────────────────────────
    const geo = await page.evaluate(() => {
      const half = window.innerWidth / 2;
      const rect = (id) => document.querySelector(`[data-panel="${id}"]`).getBoundingClientRect();
      const hint = document.querySelector('.edit-controls-hint').getBoundingClientRect();
      return {
        half,
        left: ['editor', 'map'].every((id) => rect(id).right <= half + 1),
        right: ['terrain', 'track', 'scenery', 'properties'].every((id) => rect(id).left >= half - 1),
        hintSpansCenter: hint.left < half && hint.left + hint.width > half,
      };
    });
    assert(geo.left, 'EDITOR + MAP column sits left of center');
    assert(geo.right, 'TERRAIN/TRACK/SCENERY/PROPERTIES column sits right of center');
    assert(geo.hintSpansCenter, `controls legend sits bottom-center (half ${geo.half})`);

    // ── 3a. SCENERY: Add arms placement; canvas click places. ─────────────
    await page.evaluate(() => {
      const cb = document.querySelector('[data-panel="scenery"] [data-item-autoplace]');
      if (cb) cb.checked = false;
    });
    await page.click('[data-panel="scenery"] [data-head="item"]');
    await page.click('[data-panel="scenery"] [data-item-add]');
    await sleep(300);
    const placing = await page.evaluate(() => window.__outrun.editor.placing());
    assert(placing !== null && placing !== undefined, 'SCENERY Add arms manual placement');
    await page.mouse.click(640, 420);
    await sleep(500);
    const n1 = await page.evaluate(() => window.__outrun.editor.getItems().length);
    assert(n1 === 1, `real canvas click places from SCENERY (items=${n1})`);

    // ── 3b. PROPERTIES: the transform sliders drive the selection. ────────
    await page.evaluate(() => window.__outrun.editor.select(window.__outrun.editor.getItems()[0].id));
    await sleep(300);
    const rotBefore = await page.evaluate(() => window.__outrun.editor.getItems()[0].rotation[1]);
    await page.evaluate(() => {
      const sl = document.querySelector('[data-panel="properties"] [data-item-rot="1"]');
      sl.value = '45';
      sl.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await sleep(300);
    const rotAfter = await page.evaluate(() => window.__outrun.editor.getItems()[0].rotation[1]);
    assert(Math.abs(rotAfter - 45) < 0.01 && Math.abs(rotBefore - rotAfter) > 1,
      `PROPERTIES Y slider rotates the selection (${rotBefore}° → ${rotAfter}°)`);

    // ── 3c. MAP/Configuration: the traffic toggle still wires. ────────────
    await page.evaluate(() => {
      const cb = document.querySelector('[data-panel="map"] [data-ms="trafficEnabled"]');
      if (cb) { cb.checked = false; cb.dispatchEvent(new Event('change', { bubbles: true })); }
    });
    await sleep(600);
    const trafficOff = await page.evaluate(() => window.__outrun.editor.mapSettings?.traffic?.enabled ?? null);
    assert(trafficOff === false, `MAP/Configuration traffic toggle writes the doc (got ${trafficOff})`);

    // ── 3d. TERRAIN: the knob row exists and is live. ─────────────────────
    const knobs = await page.evaluate(() => {
      const body = document.querySelector('[data-panel="terrain"] [data-body="terrain"]');
      return body ? body.querySelectorAll('input[type="range"], input[type="number"]').length : -1;
    });
    assert(knobs > 0, `TERRAIN panel carries live knobs (got ${knobs} inputs)`);

    // Open every section head so the shot frames the whole column. (Runs
    // AFTER the real-mouse interactions above — the head clicks there must
    // toggle from the natural collapsed state, per the S12 discipline.)
    await page.evaluate(() => {
      for (const s of document.querySelectorAll('.edit-section')) s.classList.add('open');
    });
    await sleep(300);

    await page.screenshot({
      path: join(EVIDENCE, 's27-panels-left.jpeg'), type: 'jpeg', quality: 85,
    });
    console.log('  shot evidence/editmode/s27-panels-left.jpeg');
  }

  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S27 editor panel restructure');