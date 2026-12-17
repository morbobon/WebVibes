// S12 auto-test — REAL-MOUSE regression: every mouse affordance in the game
// driven with trusted page.mouse input, never synthetic dispatchEvent.
// Origin: operator report 2026-12-16 "Mouse input doesn't work". The suite's
// earlier steps dispatched PointerEvents straight at the canvas, which
// bypasses hit-testing AND computed pointer-events — the title's MODE/TRACK/
// CAR arrows had pointer-events:none (dead .title-mode CSS selectors never
// matched the .title-sel markup) so real clicks fell through to the canvas
// while every synthetic test stayed green. This step locks the fix:
//   title  : arrow rows cycle with real clicks; CREDITS opens/closes
//   edit   : Add → place → select → move → commit / right-click cancel
// Run: node tools/test-edit-step12.mjs   (dev server on :5199)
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

  // ── title: the selector arrows must take a REAL click ──
  // (before the CSS fix the arrows computed pointer-events:none and the click
  // landed on the canvas behind the overlay)
  await page.screenshot({ path: join(EVIDENCE, 's12-title-arrows.jpeg'), type: 'jpeg', quality: 88 });
  const rowClick = async (act, valSel) => {
    const before = await page.evaluate((s) => document.querySelector(s)?.textContent, valSel);
    const box = await page.evaluate((a) => {
      const el = document.querySelector(`[data-act="${a}"]`);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, pe: getComputedStyle(el).pointerEvents };
    }, act);
    if (!box) { assert(false, `arrow [${act}] exists in the title markup`); return; }
    assert(box.pe === 'auto', `arrow [${act}] takes pointer events (pe=${box.pe})`);
    await page.mouse.click(box.x, box.y);
    await sleep(600);
    const after = await page.evaluate((s) => document.querySelector(s)?.textContent, valSel);
    assert(before !== after, `real click on [${act}] cycles the selector`, `"${before}" → "${after}"`);
  };
  await rowClick('m1', '#mode-name');
  await rowClick('t1', '#track-name');
  await rowClick('c1', '#car-name');

  // CREDITS: real click opens the overlay, C closes it (the overlay swallows
  // keys while up — closing via keyboard is the designed exit).
  const cbox = await page.evaluate(() => {
    const el = document.querySelector('[data-act="credits"]');
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, pe: getComputedStyle(el).pointerEvents };
  });
  await page.mouse.click(cbox.x, cbox.y);
  await sleep(700);
  const credUp = await page.evaluate(() => !!document.querySelector('.credits-overlay.show'));
  await page.keyboard.press('KeyC');
  await sleep(500);
  const credDown = await page.evaluate(() => !document.querySelector('.credits-overlay.show'));
  assert(cbox.pe === 'auto' && credUp && credDown,
    `CREDITS real click opens the overlay and C closes it (pe=${cbox.pe})`);

  // EDIT button next to RADIO: mouse in AND mouse out of edit mode. In edit
  // mode #hud gains .in-edit and the button steps left of the panel column —
  // re-query its box before the second click.
  const editBox = () => page.evaluate(() => {
    const el = document.querySelector('#editbtn');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  let eb = await editBox();
  assert(eb !== null, 'EDIT button exists next to RADIO');
  if (eb) {
    await page.mouse.click(eb.x, eb.y);
    await waitFor(page, () => window.__outrun.mode === 'edit', 'EDIT click enters edit mode');
    await sleep(900);
    eb = await editBox();
    assert(eb !== null, 'EDIT button stays visible inside edit mode');
    await page.mouse.click(eb.x, eb.y);
    await waitFor(page, () => window.__outrun.mode === 'title', 'EDIT click exits edit mode');
    await sleep(700);
  }
  await guardReset(page);

  // ── into edit on metropol, cycling TRACK with the real arrow ──
  const trackBox = await page.evaluate(() => {
    const el = document.querySelector('[data-act="t1"]');
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  let onMetro = false;
  for (let i = 0; i < 10 && !onMetro; i++) {
    await page.mouse.click(trackBox.x, trackBox.y);
    await sleep(700);
    onMetro = await page.evaluate(() =>
      document.querySelector('#sub-tag')?.textContent?.includes('FLAT CITY CIRCUIT') ?? false);
  }
  assert(onMetro, 'real track-arrow clicks cycle to metropol (tagline match)');
  await page.evaluate(() => window.__outrun.enterEdit());
  await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit() → mode=edit');
  await sleep(800);
  assert(await page.evaluate(() => window.__outrun.editor.controlMode) === 'free',
    'edit opens in free-fly mode');

  // drag-look: holding LMB/RMB and moving steers the view (operator
  // 2026-12-16: the mouse must register without the hidden X key), while a
  // press that never crosses the 4 px threshold stays a plain click.
  const lookDelta = async (button) => {
    const p0 = await page.evaluate(() => window.__outrun.editor.getCamPose());
    await page.mouse.move(600, 400);
    await page.mouse.down({ button });
    await page.mouse.move(700, 430, { steps: 6 });
    await page.mouse.up({ button });
    const p1 = await page.evaluate(() => window.__outrun.editor.getCamPose());
    return Math.abs(p1.yaw - p0.yaw) + Math.abs(p1.pitch - p0.pitch);
  };
  const dL = await lookDelta('left');
  assert(dL > 1, `LMB drag looks around (${dL.toFixed(1)}° of yaw+pitch)`);
  const dR = await lookDelta('right');
  assert(dR > 1, `RMB drag looks around (${dR.toFixed(1)}° of yaw+pitch)`);
  const cp0 = await page.evaluate(() => window.__outrun.editor.getCamPose());
  await page.mouse.click(300, 300); // no movement: must stay a click
  const cp1 = await page.evaluate(() => window.__outrun.editor.getCamPose());
  assert(Math.abs(cp1.yaw - cp0.yaw) + Math.abs(cp1.pitch - cp0.pitch) < 0.01,
    'a movement-free click does not turn the view');

  // ── item layer, end to end with the real mouse ──
  // (Operator 2026-12-17: the world-pick router can leave a section open from
  // an earlier canvas click, so the column may be scrolled — every coordinate
  // click scrolls its target into view first, exactly what a user does.)
  const head = await page.evaluate(() => {
    const el = document.querySelector('[data-panel="scenery"] [data-head="item"]');
    el.scrollIntoView({ block: 'nearest' });
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.click(head.x, head.y);
  await sleep(500);
  const add = await page.evaluate(() => {
    const sel = document.querySelector('select[data-item-catalog]');
    if (sel && sel.options.length) sel.value = sel.options[0].value;
    const ap = document.querySelector('[data-item-autoplace]');
    if (ap) ap.checked = false; // manual path: the canvas click places
    const btn = document.querySelector('[data-item-add]');
    btn.scrollIntoView({ block: 'nearest' });
    const r = btn.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.click(add.x, add.y);
  await sleep(400);
  const placing = await page.evaluate(() => window.__outrun.editor.placing());
  assert(placing !== null && placing !== undefined,
    `Add arms the manual placement (catalog=${placing})`);

  await page.mouse.click(640, 420); // place click on the canvas
  await sleep(600);
  const n1 = await page.evaluate(() => window.__outrun.editor.getItems().length);
  assert(n1 === 1, `real canvas click places the item (items=${n1})`);
  const placedAt = await page.evaluate(() => {
    const it = window.__outrun.editor.getItems()[0];
    return it ? [Math.round(it.position[0]), Math.round(it.position[2])] : null;
  });

  // select it again: aim at the visual CENTER (S6's +1.5 m projection) — a
  // base-pixel ray slips past a thin trunk at oblique angles
  const pickPx = await page.evaluate(() => {
    const ed = window.__outrun.editor;
    const rec = ed.getItems()[0];
    const cam = window.__outrun.camera;
    cam.updateMatrixWorld(true);
    cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
    const v = new window.__outrun.THREE.Vector3(
      rec.position[0], rec.position[1] + 1.5, rec.position[2],
    ).project(cam);
    const rect = window.__outrun.kit.renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + ((v.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - v.y) / 2) * rect.height,
    };
  });
  await page.mouse.click(pickPx.x, pickPx.y);
  await sleep(400);
  const selId = await page.evaluate(() => window.__outrun.editor.getSelected());
  assert(selId !== null && selId !== undefined, `real click on the item selects it (sel=${selId})`);

  const moveBtn = await page.evaluate(() => {
    const el = document.querySelector('[data-item-move]');
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.click(moveBtn.x, moveBtn.y);
  await sleep(400);
  assert(await page.evaluate(() => window.__outrun.editor.getGhostState()) === 'moving',
    'Move button arms the ghost (real click)');
  await page.mouse.click(760, 460); // pointermove drags the ghost, click commits
  await sleep(500);
  const movedAt = await page.evaluate(() => {
    const it = window.__outrun.editor.getItems()[0];
    return it ? [Math.round(it.position[0]), Math.round(it.position[2])] : null;
  });
  assert(JSON.stringify(movedAt) !== JSON.stringify(placedAt),
    `left-click commits the move (${JSON.stringify(placedAt)} → ${JSON.stringify(movedAt)})`);

  await page.mouse.click(moveBtn.x, moveBtn.y); // arm again…
  await sleep(300);
  await page.mouse.click(500, 300, { button: 'right' }); // …right-click cancels
  await sleep(400);
  const st = await page.evaluate(() => window.__outrun.editor.getGhostState());
  const backAt = await page.evaluate(() => {
    const it = window.__outrun.editor.getItems()[0];
    return it ? [Math.round(it.position[0]), Math.round(it.position[2])] : null;
  });
  assert(st === 'idle' && JSON.stringify(backAt) === JSON.stringify(movedAt),
    `right-click cancels the move, original untouched (state=${st})`);

  // leave edit cleanly; the page returns to the title
  await page.evaluate(() => window.__outrun.exitEdit());
  await waitFor(page, () => window.__outrun.mode === 'title', 'exitEdit() → mode=title');
  assert(errors.length === 0, `no console errors (got ${errors.length})`,
    errors.slice(0, 3).join(' | '));
} finally {
  await browser.close();
  summary('S12 real-mouse regression');
}