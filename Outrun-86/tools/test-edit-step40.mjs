// S26h auto-test — view-toggle persistence + the spline-handle gate
// (operator 2026-12-18):
//   • "if I disable everything except terrain and switch between tracks, I
//     still see buildings/trees" — a rebuild mints fresh scene objects with
//     visible=true; the state registry now re-applies the remembered toggles
//     on every edit-mode rebuild (track switch), so the census stays hidden;
//   • "when road(ribbon) is off, the spline handles are still shown" — the
//     handles ride the ribbon toggle (edit ∧ kit-interaction ∧ ribbon);
//   • the session traffic flag survives the track switch too.
// Run: node tools/test-edit-step40.mjs (dev server on :5199).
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
    const census = () => page.evaluate(() => window.__outrun.editor.layerCensus());
    const handleVis = () => page.evaluate(() => {
      let vis = null;
      window.__outrun.scene.traverse((o) => { if (o.name === 'node-edit') vis = o.visible; });
      return vis;
    });
    const setCb = (id, on) => page.evaluate(([lid, v]) => {
      const cb = document.querySelector(`[data-view-layer="${lid}"]`);
      if (!cb) return false;
      cb.checked = v;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }, [id, on]);
    const settle = () => waitFor(page,
      () => window.__outrun.editor.viewRange().ringChunks >= 5, 'the ring streams', 90000);

    await settle();
    await sleep(1200);
    const homeId = await page.evaluate(() => window.__outrun.spine.def.id);

    // ── 1. Baseline: the layers we hide have meshes to hide. ──────────────
    const c0 = await census();
    assert(c0['chunk-props'].total > 0 && c0.vegetation.total > 0 && c0.terrain.total > 0,
      `the city world has props (${c0['chunk-props'].total}), vegetation (${c0.vegetation.total}) and terrain (${c0.terrain.total})`);

    // ── 2. Disable everything except terrain (+ the sky/haze family the
    //       operator's "only terrain" reading implies for the ground read). ─
    for (const id of ['road-ribbon', 'chunk-props', 'road-signs', 'vegetation',
      'edit-items', 'sky', 'haze', 'skirt', 'ridge', 'kit-roads']) {
      assert(await setCb(id, false), `${id}: the VIEW checkbox exists`);
    }
    await sleep(400);
    let c = await census();
    const others = Object.keys(c).filter((id) => id !== 'terrain');
    assert(c.terrain.visible > 0 && others.every((id) => c[id].visible === 0),
      `terrain-only: every other layer reads 0 visible (leaks: ${others.filter((id) => c[id].visible > 0).join(',') || 'none'})`);
    // The handles ride the ribbon — ribbon off ⇒ handles hidden.
    assert(await handleVis() === false, 'road-ribbon off hides the spline handles');

    // ── 3. THE operator's bug: switch tracks — buildings/trees must STAY
    //       hidden (the rebuild re-applies the registry). ───────────────────
    await page.evaluate(() => window.__outrun.editor.selectMap('mountains'));
    await settle();
    await sleep(1200);
    c = await census();
    assert(c['chunk-props'].total > 0 && c['chunk-props'].visible === 0,
      `mountains: chunk props exist (${c['chunk-props'].total}) but STAY hidden after the switch (visible ${c['chunk-props'].visible})`);
    assert(c.vegetation.total > 0 && c.vegetation.visible === 0,
      `mountains: vegetation exists (${c.vegetation.total}) but STAY hidden (visible ${c.vegetation.visible})`);
    assert(c.terrain.visible > 0, 'mountains: the terrain layer stayed on');
    // Evidence: the terrain-only read on the new track.
    await page.screenshot({ path: join(EVIDENCE, 's40-track-switch.jpeg'), type: 'jpeg', quality: 85 });
    console.log('  shot evidence/editmode/s40-track-switch.jpeg');

    // ── 4. The handle gate recomputes on the new world (ribbon still off). ─
    assert(await handleVis() === false, 'the handles stay hidden across the switch (ribbon still off)');
    assert(await setCb('road-ribbon', true), 'road-ribbon back on');
    await sleep(300);
    assert(await handleVis() === true, 'ribbon on re-shows the handles on the new spine');
    await setCb('road-ribbon', false); // back to terrain-only for the return leg

    // ── 5. Switch home: the toggles survive BOTH ways. ─────────────────────
    await page.evaluate((tid) => window.__outrun.editor.selectMap(tid), homeId);
    await settle();
    await sleep(800);
    c = await census();
    assert(c['chunk-props'].visible === 0 && c.vegetation.visible === 0 && c.terrain.visible > 0,
      `back on ${homeId}: the terrain-only state rode the switch (props ${c['chunk-props'].visible}, veg ${c.vegetation.visible}, terrain ${c.terrain.visible})`);

    // ── 6. The session traffic flag survives the track switch. ────────────
    const traffic = () => page.evaluate(() => window.__outrun.editor.trafficVisible());
    assert(await traffic() === true, 'the session starts with traffic on (the doc flag seeded it)');
    await page.evaluate(() => {
      const cb = document.querySelector('[data-set-traffic]');
      cb.checked = false;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
    });
    assert(await traffic() === false, 'the VIEW traffic checkbox clears the session flag');
    await page.evaluate(() => window.__outrun.editor.selectMap('mountains'));
    await sleep(600);
    assert(await traffic() === false, 'the flag survives the track switch');
    await page.evaluate((tid) => window.__outrun.editor.selectMap(tid), homeId);
    await sleep(600);
    await page.evaluate(() => {
      const cb = document.querySelector('[data-set-traffic]');
      cb.checked = true;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
    });
    assert(await traffic() === true, 're-checking restores the flag');
  }

  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S26h toggle persistence + handle gate');
