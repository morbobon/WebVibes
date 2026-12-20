// S26h auto-test — the edit-mode UI restructure (operator 2026-12-18):
//   • the top-center slim toolbar: PLAY TRACK (moved out of the EDITOR
//     panel), the Control shortcut, the visibility-mode dropdown (All /
//     Terrain mode / Track mode / Custom — derived from the layer state)
//     and the Terrain on/off checkbox;
//   • the VIEW section: preset buttons ABOVE the toggles + traffic and view
//     range moved in from SETTINGS (bottom);
//   • the SETTINGS section: TOD + weather at the BOTTOM;
//   • two-way sync everywhere (toolbar ↔ panels ↔ session state);
//   • the editor defaults: FULL draw distance (4×) + neutral light.
// Run: node tools/test-edit-step39.mjs (dev server on :5199).
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, '..', 'evidence', 'editmode');
mkdirSync(EVIDENCE, { recursive: true });

const { browser, page, errors } = await launch();
try {
  await setMark(page);
  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (entered) {
    await sleep(1200);
    const census = () => page.evaluate(() => window.__outrun.editor.layerCensus());
    // Open the VIEW section (presets/checkboxes live in its body).
    await page.click('[data-panel="editor"] [data-head="view"]');
    await sleep(200);

    // ── 1. The toolbar: exists, top-center, slim, owns PLAY TRACK. ────────
    const bar = await page.evaluate(() => {
      const el = document.querySelector('[data-toolbar]');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        top: r.top, height: r.height,
        spansCenter: r.left < window.innerWidth / 2 && r.left + r.width > window.innerWidth / 2,
        hasPlay: !!el.querySelector('[data-play-track]'),
        playInEditorPanel: !!document.querySelector('[data-panel="editor"] [data-play-track]'),
        controls: [...el.querySelectorAll('select, input, button')].map((c) => c.dataset.tbMode !== undefined ? 'mode'
          : c.dataset.tbView !== undefined ? 'view'
            : c.dataset.tbTraffic !== undefined ? 'traffic'
              : c.hasAttribute('data-sim-pp') ? 'sim-pp'
                : c.hasAttribute('data-sim-speed') ? 'sim-speed'
                  : c.hasAttribute('data-play-track') ? 'play' : '?'),
      };
    });
    assert(bar !== null, 'the toolbar exists');
    if (bar) {
      assert(bar.top < 45 && bar.spansCenter,
        `the toolbar rides top-center (top ${bar.top.toFixed(0)}px, spans center ${bar.spansCenter})`);
      assert(bar.height <= 44, `the toolbar is slim (height ${bar.height.toFixed(0)}px ≤ 44)`);
      assert(bar.hasPlay && !bar.playInEditorPanel,
        'PLAY TRACK moved to the toolbar (gone from the EDITOR panel)');
      assert(JSON.stringify(bar.controls) === JSON.stringify(['play', 'mode', 'view', 'traffic', 'sim-pp', 'sim-speed']),
        `the toolbar carries play + control + view-mode + traffic + sim menu (goal batch 4) (got ${bar.controls.join(',')})`);
    }

    // ── 2. The entry defaults: FULL draw distance + neutral light. ────────
    const defs = await page.evaluate(() => ({
      scale: window.__outrun.editor.viewRange().scale,
      slider: document.querySelector('[data-set-viewrange]')?.value,
      mood: document.querySelector('[data-set-mood]')?.value,
    }));
    assert(defs.scale === 4 && defs.slider === '4',
      `the editor default draw distance is FULL (scale ${defs.scale}, slider ${defs.slider})`);
    assert(defs.mood === 'neutral',
      `the editor default light is neutral (got ${defs.mood})`);

    // ── 3. Section anatomy: presets above the toggles; traffic + view range
    //       at the VIEW bottom; TOD + weather at the SETTINGS bottom. ──────
    const anatomy = await page.evaluate(() => {
      const viewBody = document.querySelector('[data-panel="editor"] [data-body="view"]');
      const setBody = document.querySelector('[data-panel="editor"] [data-body="settings"]');
      const kids = [...viewBody.children];
      const presetIdx = kids.findIndex((k) => k.querySelector('[data-vp]'));
      const firstCbIdx = kids.findIndex((k) => k.querySelector('[data-view-layer]'));
      const trafficIdx = kids.findIndex((k) => k.querySelector('[data-set-traffic]'));
      const rangeIdx = kids.findIndex((k) => k.querySelector('[data-set-viewrange]'));
      const setKids = [...setBody.children];
      const moodIdx = setKids.findIndex((k) => k.querySelector('[data-set-mood]'));
      const weatherIdx = setKids.findIndex((k) => k.querySelector('[data-set-weather]'));
      return {
        presetCount: viewBody.querySelectorAll('[data-vp]').length,
        presetAbove: presetIdx >= 0 && presetIdx < firstCbIdx,
        trafficAtViewBottom: trafficIdx > firstCbIdx && trafficIdx === kids.length - 2,
        rangeAtViewBottom: rangeIdx === kids.length - 1,
        settingsClean: !setBody.querySelector('[data-set-traffic]')
          && !setBody.querySelector('[data-set-viewrange]'),
        todWeatherAtBottom: moodIdx >= 0 && weatherIdx === setKids.length - 1 && moodIdx < weatherIdx,
        presetLabels: [...viewBody.querySelectorAll('[data-vp]')].map((b) => b.textContent.trim()),
      };
    });
    assert(anatomy.presetCount === 3 && anatomy.presetAbove,
      `3 presets ride ABOVE the view toggles (got ${anatomy.presetCount}, above=${anatomy.presetAbove})`);
    assert(JSON.stringify(anatomy.presetLabels) === JSON.stringify(['All', 'Terrain mode', 'Track mode']),
      `the preset labels are All / Terrain mode / Track mode (got ${anatomy.presetLabels.join(' / ')})`);
    assert(anatomy.trafficAtViewBottom && anatomy.rangeAtViewBottom,
      'traffic + view range sit at the VIEW section bottom');
    assert(anatomy.settingsClean, 'SETTINGS no longer carries traffic / view range');
    assert(anatomy.todWeatherAtBottom, 'TOD + weather sit at the SETTINGS bottom');

    // ── 4. The presets are EXCLUSIVE (only that view stays on) AND own the
    //       traffic flag (S26i: All → fleet on; Terrain/Track → fleet off). ──
    await page.click('[data-vp="terrain"]');
    await sleep(400);
    let c = await census();
    const others = Object.keys(c).filter((id) => id !== 'terrain');
    assert(c.terrain.visible > 0 && others.every((id) => c[id].visible === 0),
      `Terrain mode: only terrain visible (${others.filter((id) => c[id].visible > 0).join(',') || 'none else'})`);
    let tb = await page.evaluate(() => ({
      view: document.querySelector('[data-tb-view]').value,
      hook: window.__outrun.editor.viewMode(),
      terrainCb: document.querySelector('[data-view-layer="terrain"]').checked,
      ribbonCb: document.querySelector('[data-view-layer="road-ribbon"]').checked,
      traffic: document.querySelector('[data-tb-traffic]').checked,
      trafficRow: document.querySelector('[data-set-traffic]').checked,
      trafficHook: window.__outrun.editor.trafficVisible(),
    }));
    assert(tb.view === 'terrain' && tb.hook === 'terrain' && tb.terrainCb && !tb.ribbonCb,
      `the toolbar + checkboxes mirror Terrain mode (dropdown ${tb.view}, hook ${tb.hook}, terrain ${tb.terrainCb}, ribbon ${tb.ribbonCb})`);
    assert(!tb.traffic && !tb.trafficRow && tb.trafficHook === false,
      `Terrain mode clears traffic (toolbar ${tb.traffic}, row ${tb.trafficRow}, hook ${tb.trafficHook})`);

    await page.click('[data-vp="track"]');
    await sleep(400);
    c = await census();
    assert(c['road-ribbon'].visible > 0 && c.terrain.visible === 0,
      `Track mode: ribbon on, terrain off (ribbon ${c['road-ribbon'].visible}, terrain ${c.terrain.visible})`);
    tb = await page.evaluate(() => document.querySelector('[data-tb-view]').value);
    assert(tb === 'track', `the toolbar dropdown derives Track mode (got ${tb})`);
    const trafficTrack = await page.evaluate(() => ({
      cb: document.querySelector('[data-tb-traffic]').checked,
      hook: window.__outrun.editor.trafficVisible(),
    }));
    assert(!trafficTrack.cb && trafficTrack.hook === false,
      `Track mode clears traffic too (toolbar ${trafficTrack.cb}, hook ${trafficTrack.hook})`);

    await page.click('[data-vp="all"]');
    await sleep(400);
    c = await census();
    const offAfterAll = Object.keys(c).filter((id) => c[id].visible === 0 && c[id].total > 0);
    assert(offAfterAll.length === 0,
      `All re-shows every populated layer (still off: ${offAfterAll.join(',') || 'none'})`);
    tb = await page.evaluate(() => document.querySelector('[data-tb-view]').value);
    assert(tb === 'all', `the toolbar dropdown derives All (got ${tb})`);
    const trafficAll = await page.evaluate(() => ({
      cb: document.querySelector('[data-tb-traffic]').checked,
      hook: window.__outrun.editor.trafficVisible(),
    }));
    assert(trafficAll.cb && trafficAll.hook === true,
      `All re-enables traffic (toolbar ${trafficAll.cb}, hook ${trafficAll.hook})`);

    // ── 5. A manual toggle diverges → the dropdown reports Custom. ────────
    await page.evaluate(() => {
      const cb = document.querySelector('[data-view-layer="sky"]');
      cb.checked = false;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await sleep(300);
    tb = await page.evaluate(() => ({
      view: document.querySelector('[data-tb-view]').value,
      hook: window.__outrun.editor.viewMode(),
    }));
    assert(tb.view === 'custom' && tb.hook === 'custom',
      `a manual toggle derives Custom (dropdown ${tb.view}, hook ${tb.hook})`);
    await page.evaluate(() => {
      const cb = document.querySelector('[data-view-layer="sky"]');
      cb.checked = true;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await sleep(300);

    // ── 6. The toolbar dropdown drives the presets (two-way). ─────────────
    await page.evaluate(() => {
      const sel = document.querySelector('[data-tb-view]');
      sel.value = 'terrain';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await sleep(400);
    c = await census();
    const offViaTb = Object.keys(c).filter((id) => id !== 'terrain' && c[id].visible > 0);
    assert(c.terrain.visible > 0 && offViaTb.length === 0,
      `the toolbar dropdown applies Terrain mode (others still on: ${offViaTb.join(',') || 'none'})`);
    await page.evaluate(() => {
      const sel = document.querySelector('[data-tb-view]');
      sel.value = 'all';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await sleep(400);

    // ── 7. The toolbar Traffic checkbox gates the fleet (S26i: it replaced
    //       the Terrain checkbox) and mirrors the VIEW row BOTH ways. Traffic
    //       is orthogonal to the layer presets — the dropdown stays 'all'. ──
    await page.evaluate(() => {
      const cb = document.querySelector('[data-tb-traffic]');
      cb.checked = false;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await sleep(300);
    tb = await page.evaluate(() => ({
      hook: window.__outrun.editor.trafficVisible(),
      row: document.querySelector('[data-set-traffic]').checked,
      view: document.querySelector('[data-tb-view]').value,
    }));
    assert(tb.hook === false && !tb.row && tb.view === 'all',
      `the toolbar Traffic checkbox clears the fleet + syncs the VIEW row (hook ${tb.hook}, row ${tb.row}, mode ${tb.view})`);
    await page.evaluate(() => {
      const cb = document.querySelector('[data-tb-traffic]');
      cb.checked = true;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await sleep(300);
    const trafficBack = await page.evaluate(() => ({
      hook: window.__outrun.editor.trafficVisible(),
      row: document.querySelector('[data-set-traffic]').checked,
    }));
    assert(trafficBack.hook === true && trafficBack.row === true,
      're-checking Traffic restores the fleet + the row');
    // The reverse direction: the VIEW row toggle mirrors into the toolbar.
    await page.evaluate(() => {
      const cb = document.querySelector('[data-set-traffic]');
      cb.checked = false;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await sleep(300);
    const mirrored = await page.evaluate(() => document.querySelector('[data-tb-traffic]').checked);
    assert(mirrored === false, 'the VIEW row toggle mirrors into the toolbar checkbox');
    await page.evaluate(() => {
      const cb = document.querySelector('[data-set-traffic]');
      cb.checked = true;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await sleep(300);

    // ── 8. Control: the toolbar shortcut and the SETTINGS select sync. ────
    await page.evaluate(() => {
      const sel = document.querySelector('[data-tb-mode]');
      sel.value = 'freeDrive';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await sleep(200);
    let ctrl = await page.evaluate(() => ({
      hook: window.__outrun.editor.controlMode,
      settings: document.querySelector('[data-set-mode]').value,
    }));
    assert(ctrl.hook === 'freeDrive' && ctrl.settings === 'freeDrive',
      `the toolbar Control drives the session + the SETTINGS select (hook ${ctrl.hook}, select ${ctrl.settings})`);
    await page.evaluate(() => {
      const sel = document.querySelector('[data-set-mode]');
      sel.value = 'followPick';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await sleep(200);
    ctrl = await page.evaluate(() => ({
      hook: window.__outrun.editor.controlMode,
      toolbar: document.querySelector('[data-tb-mode]').value,
    }));
    assert(ctrl.hook === 'followPick' && ctrl.toolbar === 'followPick',
      `the SETTINGS select drives the session + the toolbar shortcut (hook ${ctrl.hook}, toolbar ${ctrl.toolbar})`);
    await page.evaluate(() => {
      const sel = document.querySelector('[data-set-mode]');
      sel.value = 'free';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });

    // ── 9. Evidence shot: the toolbar over the editor. ────────────────────
    await page.screenshot({ path: join(EVIDENCE, 's39-toolbar.jpeg'), type: 'jpeg', quality: 85 });
    console.log('  shot evidence/editmode/s39-toolbar.jpeg');
  }

  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S26h edit-mode toolbar + presets + sync');
