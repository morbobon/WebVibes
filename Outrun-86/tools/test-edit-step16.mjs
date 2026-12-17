// S16 standalone test — dressing pick + move/delete UI (D5/D12).
// Run: node tools/test-edit-step16.mjs (dev server on :5199).
// Contracts (plan §S16):
//   1. real-mouse click on a tree selects it (readout shows the key);
//   2. Move drags with the existing ghost; right-click cancel unchanged;
//   3. Delete writes `removed` (census −1); Restore clears it;
//   4. wheel over the canvas with a selection rotates it around world Y —
//      5°/notch, Shift = 1° — placed items AND dressing alike.
// Real-mouse discipline per S12 (trusted page.mouse input, never synthetic);
// world→screen projection rides __outrun.camera + __outrun.THREE + the
// renderer canvas rect (S12 recipe). Evidence: s16-dressing-selected.jpeg.
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, '..', 'evidence', 'editmode');
mkdirSync(EVIDENCE, { recursive: true });

const STEP = Math.PI / 36; // 5° per wheel notch (D12), radians (dressing yaw)
const FINE = Math.PI / 180; // Shift = 1°, radians
const STEP_DEG = 5; // item records rotate in DEGREES (transform() contract)
const FINE_DEG = 1;

const { browser, page, errors } = await launch();
try {
  await setMark(page);

  /** Center of a DOM button by selector (real-mouse clicks ride S12's box). */
  const boxOf = (sel) => page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, sel);

  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  const alive = entered && await waitFor(
    page, () => window.__outrun.editor.dressingCensus().total > 0,
    'scatter instances built (census > 0)', 30000,
  );

  // World→screen projection of a live dressing key (S12 recipe): pick the
  // key whose instance lands closest to screen centre with z inside the view.
  const pickDressingPx = () => page.evaluate(() => {
    const ou = window.__outrun;
    const ed = ou.editor;
    const cam = ou.camera;
    cam.updateMatrixWorld(true);
    cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
    const rect = ou.kit.renderer.domElement.getBoundingClientRect();
    let best = null;
    for (const k of ed.dressingKeys()) {
      const p = ed.dressingPosition(k);
      if (!p) continue;
      const v = new ou.THREE.Vector3(p[0], p[1] + 1.2, p[2]).project(cam);
      if (v.z <= 0 || v.z >= 1) continue; // behind camera / past far
      const x = rect.left + ((v.x + 1) / 2) * rect.width;
      const y = rect.top + ((1 - v.y) / 2) * rect.height;
      if (x < rect.left + 8 || x > rect.right - 8 || y < rect.top + 8 || y > rect.bottom - 8) continue;
      const d = Math.hypot(v.x, v.y);
      if (!best || d < best.d) best = { key: k, x, y, d };
    }
    return best;
  });

  if (alive) {
    // ── 1. Real click on a tree selects it; readout shows the key. ────────
    let pick = null;
    for (let i = 0; i < 4 && !pick; i++) { pick = await pickDressingPx(); if (!pick) await sleep(700); }
    assert(pick !== null, 'a dressing key projects inside the viewport');
    if (pick) {
      await page.mouse.click(pick.x, pick.y);
      await sleep(500);
      const sel = await page.evaluate(() => window.__outrun.editor.selectedDressingKey());
      assert(sel === pick.key, `real click on a tree selects it (sel=${sel}, want ${pick.key})`);
      const bar = await page.evaluate((k) => {
        const el = document.querySelector('[data-dressing-bar]');
        // fixed-position bar: offsetParent is null by spec — check computed.
        return el
          ? { shown: !el.hidden && getComputedStyle(el).display !== 'none', text: el.textContent }
          : null;
      }, pick.key);
      assert(bar !== null && bar.shown && bar.text.includes(pick.key),
        `compact dressing bar visible with the key (text=${bar ? bar.text.slice(0, 48) : 'none'})`);
      await page.screenshot({
        path: join(EVIDENCE, 's16-dressing-selected.jpeg'), type: 'jpeg', quality: 85,
      });
      console.log('  shot evidence/editmode/s16-dressing-selected.jpeg');

      // ── 4a. Wheel over the canvas rotates the dressing 5°/notch. ────────
      // Assert on the doc's rotY override (exact per notch): the effective
      // yaw readout doesn't add linearly for tilted base instances.
      const yaw0 = await page.evaluate((k) => window.__outrun.editor.dressingRotOverride(k), pick.key);
      await page.mouse.move(pick.x, pick.y);
      await page.mouse.wheel({ deltaY: -120 });
      await sleep(400);
      const yaw1 = await page.evaluate((k) => window.__outrun.editor.dressingRotOverride(k), pick.key);
      assert(Math.abs((yaw1 - yaw0) - STEP) < 1e-6,
        `wheel notch rotates dressing +5° (Δ ${((yaw1 - yaw0) * 180 / Math.PI).toFixed(3)}°)`);
      await page.keyboard.down('Shift');
      await page.mouse.wheel({ deltaY: 120 });
      await sleep(400);
      await page.keyboard.up('Shift');
      const yaw2 = await page.evaluate((k) => window.__outrun.editor.dressingRotOverride(k), pick.key);
      assert(Math.abs((yaw2 - yaw1) + FINE) < 1e-6,
        `Shift wheel notch rotates dressing −1° (Δ ${((yaw2 - yaw1) * 180 / Math.PI).toFixed(3)}°)`);

      // ── 2. Move drags with the ghost; right-click cancels. ───────────────
      const basePos = await page.evaluate((k) => window.__outrun.editor.dressingPosition(k), pick.key);
      const moveBox = await boxOf('[data-dressing-move]');
      assert(moveBox !== null, 'dressing bar exposes a Move button');
      if (moveBox) {
        await page.mouse.click(moveBox.x, moveBox.y);
        await sleep(400);
      }
      const ghost = await page.evaluate(() => window.__outrun.editor.getGhostState());
      assert(ghost === 'moving', `dressing Move arms the ghost (state=${ghost})`);
      // right-click cancel: unchanged discipline (S6/S12)
      await page.mouse.move(pick.x + 60, pick.y + 20, { steps: 4 });
      await page.mouse.click(pick.x + 60, pick.y + 20, { button: 'right' });
      await sleep(400);
      const ghost2 = await page.evaluate(() => window.__outrun.editor.getGhostState());
      const posAfterCancel = await page.evaluate((k) => window.__outrun.editor.dressingPosition(k), pick.key);
      assert(ghost2 !== 'moving', 'right-click cancels the dressing move');
      assert(Math.hypot(posAfterCancel[0] - basePos[0], posAfterCancel[2] - basePos[2]) < 0.01,
        'cancelled move leaves the scatter untouched');

      // ── 3. Delete writes removed; Restore clears it. ────────────────────
      const census0 = await page.evaluate(() => window.__outrun.editor.dressingCensus().total);
      await page.evaluate((k) => window.__outrun.editor.selectDressing(k), pick.key);
      await sleep(300);
      const delBox = await boxOf('[data-dressing-delete]');
      assert(delBox !== null, 'dressing bar exposes a Delete button');
      if (delBox) { await page.mouse.click(delBox.x, delBox.y); await sleep(500); }
      const census1 = await page.evaluate(() => window.__outrun.editor.dressingCensus().total);
      assert(census1 === census0 - 1, `Delete writes removed (census ${census0} → ${census1})`);
      const restoredBtn = await page.evaluate(() => {
        const el = document.querySelector('[data-dressing-restore]');
        return el ? el.offsetParent !== null : false;
      });
      assert(restoredBtn, 'Restore button shows while the key is removed');
      const resBox = await boxOf('[data-dressing-restore]');
      assert(resBox !== null, 'Restore button is clickable');
      if (resBox) { await page.mouse.click(resBox.x, resBox.y); await sleep(500); }
      const census2 = await page.evaluate(() => window.__outrun.editor.dressingCensus().total);
      assert(census2 === census0, `Restore clears removed (census ${census2})`);
    }
  }

  // ── 4b. Wheel over a SELECTED PLACED item rotates it (5°/notch). ─────────
  await page.evaluate(() => {
    const ed = window.__outrun.editor;
    const cat = ed.catalog();
    const s = window.__outrun.spine.samples[window.__outrun.spine.def.spawnIndex];
    ed.addItem(cat[0].id, [s.x + s.tx * 6, 0, s.z + s.tz * 6]);
  });
  await sleep(400);
  const itemPx = await page.evaluate(() => {
    const ed = window.__outrun.editor;
    const rec = ed.getItems()[ed.getItems().length - 1];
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
      rot0: rec.rotation[1],
    };
  });
  await page.mouse.click(itemPx.x, itemPx.y);
  await sleep(400);
  const selItem = await page.evaluate(() => window.__outrun.editor.getSelected());
  assert(selItem !== null, `real click selects the placed item (sel=${selItem})`);
  await page.mouse.move(itemPx.x, itemPx.y);
  await page.mouse.wheel({ deltaY: -120 });
  await sleep(400);
  const rot1 = await page.evaluate(() => window.__outrun.editor.getItems().slice(-1)[0].rotation[1]);
  assert(Math.abs((rot1 - itemPx.rot0) - STEP_DEG) < 0.2,
    `wheel rotates the placed item +5° (Δ ${(rot1 - itemPx.rot0).toFixed(2)}°)`);
  await page.keyboard.down('Shift');
  await page.mouse.wheel({ deltaY: -120 });
  await sleep(400);
  await page.keyboard.up('Shift');
  const rot2 = await page.evaluate(() => window.__outrun.editor.getItems().slice(-1)[0].rotation[1]);
  assert(Math.abs((rot2 - rot1) - FINE_DEG) < 0.2,
    `Shift wheel rotates the placed item +1° (Δ ${(rot2 - rot1).toFixed(2)}°)`);

  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S16 dressing pick + move/delete UI');