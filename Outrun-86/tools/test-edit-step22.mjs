// S22 auto-test — scene visibility + view range (expansion plan D9/D10):
// the registry toggles hide exactly their meshes (per-tag effective census),
// terrain and roads stay independent, the view-range slider scales the
// chunk-streaming window + fog far + camera far (and exit restores all of
// it), and the title renders the full scene afterwards.
// Run: node tools/test-edit-step22.mjs (dev server on :5199).
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, '..', 'evidence', 'editmode');

const { browser, page, errors } = await launch();
try {
  await setMark(page);

  const census = () => page.evaluate(() => window.__outrun.editor.layerCensus());
  const layers = () => page.evaluate(() => window.__outrun.editor.getLayers());
  const view = () => page.evaluate(() => window.__outrun.editor.viewRange());
  const setCbs = (id, on) => page.evaluate(([lid, v]) => {
    const cb = document.querySelector(`[data-view-layer="${lid}"]`);
    if (!cb) return false;
    cb.checked = v;
    cb.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }, [id, on]);

  // ── 1. The registry + the VIEW section render (D9).
  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (entered) {
    const defs = await layers();
    assert(defs.length === 11, `registry lists 11 layers (got ${defs.length})`);
    const domCount = await page.evaluate(
      () => document.querySelectorAll('[data-view-layer]').length);
    assert(domCount === defs.length,
      `the VIEW section renders one checkbox per layer (got ${domCount})`);
    // An item so the edit-items layer has meshes to census.
    await page.evaluate(() => {
      const s = window.__outrun.spine.samples[0];
      window.__outrun.editor.addItem('veg:pine', [s.x + 40, 0, s.z + 40]);
    });

    // Let the chunk ring settle before reading baselines. S26h (H4): the
    // editor entry rides the FULL draw distance (slider 4×) — assert the new
    // default, then drop to the construction base (1×) for the scaling legs.
    await waitFor(page, () => window.__outrun.editor.viewRange().ringChunks >= 5,
      'ring streams its window', 60000);
    await sleep(1500);
    const entry = await view();
    assert(entry.scale === 4 && entry.camFar === 5600,
      `editor default draw distance is FULL (scale 4, camFar 5600; got ${entry.scale}/${entry.camFar})`);
    await page.evaluate(() => {
      const el = document.querySelector('[data-set-viewrange]');
      el.value = '1';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await sleep(300);
    const base = await view();
    assert(base.scale === 1 && base.camFar === 1400,
      `base view range: scale 1, camera far 1400 (got ${base.scale}/${base.camFar})`);
    assert(base.fogFar > 0 && base.fogFar <= base.camFar,
      `base fog far ${base.fogFar} sits under the camera far plane`);
    const baseChunks = base.ringChunks;

    // ── 2. Toggling a layer hides exactly its meshes (effective census).
    const c0 = await census();
    const guaranteed = [
      'terrain', 'road-ribbon', 'chunk-props', 'vegetation',
      'edit-items', 'sky', 'haze', 'skirt', 'ridge',
    ];
    for (const id of guaranteed) {
      assert(c0[id].total > 0, `${id}: census has meshes to toggle (total ${c0[id].total})`);
    }
    // DOM path (the VIEW checkbox) for terrain …
    assert(await setCbs('terrain', false), 'the terrain checkbox exists');
    let c1 = await census();
    assert(c1.terrain.visible === 0,
      `terrain off: effective census drops to 0 (got ${c1.terrain.visible})`);
    // … independence for the contract's pair: roads stay while terrain hides.
    assert(c1['road-ribbon'].visible > 0,
      `terrain off does not hide roads (road-ribbon visible ${c1['road-ribbon'].visible})`);
    // Hook path for the rest.
    assert(await page.evaluate(() => window.__outrun.editor.setLayer('vegetation', false)),
      'setLayer(vegetation, false) accepts the id');
    c1 = await census();
    assert(c1.vegetation.visible === 0, 'vegetation off: census drops to 0');
    assert(await page.evaluate(() => window.__outrun.editor.setLayer('vegetation', true)),
      'setLayer(vegetation, true) restores');
    assert((await census()).vegetation.visible === c0.vegetation.total,
      'vegetation on: census back to total');
    // The reverse independence pair: terrain back on first, then roads off.
    assert(await setCbs('terrain', true), 'terrain checkbox back on');
    assert(await page.evaluate(() => window.__outrun.editor.setLayer('road-ribbon', false)),
      'setLayer(road-ribbon, false)');
    c1 = await census();
    assert(c1['road-ribbon'].visible === 0 && c1.terrain.visible > 0,
      `roads off does not hide terrain (terrain visible ${c1.terrain.visible})`);
    await page.evaluate(() => window.__outrun.editor.setLayer('road-ribbon', true));
    // Every remaining layer cycles off → 0 and on → total. The sky layer's
    // on-side is mood-owned (dome vs addon): re-showing lands on the mood's
    // piece, so its census is > 0 rather than === total.
    for (const id of ['chunk-props', 'edit-items', 'sky', 'haze', 'skirt', 'ridge']) {
      await page.evaluate(([lid]) => window.__outrun.editor.setLayer(lid, false), [id]);
      const off = await census();
      assert(off[id].visible === 0, `${id} off: census drops to 0`);
      await page.evaluate(([lid]) => window.__outrun.editor.setLayer(lid, true), [id]);
      const on = await census();
      assert(on[id].visible > 0 && on[id].total > 0,
        `${id} on: meshes visible again (${on[id].visible}/${on[id].total})`);
      if (id !== 'sky') {
        assert(on[id].visible === on[id].total,
          `${id} on: census back to total (${on[id].visible}/${on[id].total})`);
      }
    }
    assert(await page.evaluate(() => window.__outrun.editor.setLayer('nope', false)) === false,
      'setLayer rejects an unknown id');

    // ── 3. View range (D10): slider scales window + fog far + camera far.
    await page.evaluate(() => {
      const el = document.querySelector('[data-set-viewrange]');
      el.value = '2';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const v2 = await view();
    assert(v2.scale === 2 && v2.camFar === 2800,
      `slider 2×: camera far 2800 (got ${v2.scale}/${v2.camFar})`);
    assert(v2.fogFar === Math.min(base.fogFar * 2, 2800),
      `fog far scales to ${v2.fogFar} (base ${base.fogFar} × 2, clamped to camera far)`);
    await page.evaluate(() => window.__outrun.editor.setViewRange(4));
    const v4 = await view();
    assert(v4.camFar === 5600, `4×: camera far 5600 (got ${v4.camFar})`);
    // The base chunk count rides a page global: waitFor fns serialize to the
    // page and cannot capture node-side variables.
    await page.evaluate((n) => { window.__s22Base = n; }, baseChunks);
    const grown = await waitFor(page,
      () => window.__outrun.editor.viewRange().ringChunks > (window.__s22Base ?? 0),
      'the wider window streams far chunks the base radius culls', 90000);
    const v4b = await view();
    assert(grown && v4b.ringChunks > baseChunks,
      `streamed chunks grow ${baseChunks} → ${v4b.ringChunks} at 4×`);

    // ── 4. Exit restores fog / far / streaming / layers.
    await page.evaluate(() => window.__outrun.exitEdit());
    const titled = await waitFor(page, () => window.__outrun.mode === 'title', 'exitEdit → title');
    const vBack = await view();
    assert(titled && vBack.scale === 1 && vBack.camFar === 1400,
      `exit restores scale 1 + camera far 1400 (got ${vBack.scale}/${vBack.camFar})`);
    assert(vBack.fogFar === 850,
      `exit restores the title mood's fog far 850 (got ${vBack.fogFar})`);
    const shrunk = await waitFor(page,
      () => window.__outrun.editor.viewRange().ringChunks <= (window.__s22Base ?? 99),
      'the ring window shrinks back on exit', 60000);
    assert(shrunk, 'streamed chunks shrink back to the base window');
    const after = await layers();
    // Two layers are DOC-CONDITIONAL: their root visibility is owned by the
    // doc layer (applied AFTER restoreView on every mode boundary), not by
    // the view registry — so they are not registry "leaks":
    //   • edit-items hides outside edit (itemLayer.exit, §3.17);
    //   • kit-roads hides when the applied doc carries no kit pieces/crosses
    //     (kitDocLayer's D6 rule: "the layer renders exactly what the doc
    //     holds" — city's starter doc has none, so it hides on exit).
    // The registry-driven layers must all be visible; the doc-owned ones get
    // their own assertions below.
    const DOC_OWNED = new Set(['edit-items', 'kit-roads']);
    const leaked = after.filter((l) => !DOC_OWNED.has(l.id) && !l.visible);
    assert(leaked.length === 0,
      `the title renders the full scene (leaked layers: ${leaked.map((l) => l.id).join(',') || 'none'})`);
    assert(after.find((l) => l.id === 'edit-items').visible === false,
      'edit-items stays hidden outside edit (itemLayer owns that root)');
    // kit-roads mirrors the applied doc exactly (pieces>0 || crosses>0).
    const kit = await page.evaluate(() => window.__outrun.kitDoc());
    const kitLayer = after.find((l) => l.id === 'kit-roads');
    assert(kitLayer.visible === (kit.pieces > 0 || kit.crosses > 0),
      `kit-roads mirrors the doc (pieces ${kit.pieces}, crosses ${kit.crosses}, visible ${kitLayer.visible})`);

    // ── 5. 📸 Evidence: re-enter, hide vegetation, open the VIEW section,
    // aerial over the start — the toggle reads against the city trees.
    await page.evaluate(() => window.__outrun.enterEdit());
    await waitFor(page, () => window.__outrun.mode === 'edit', 're-enter edit');
    await setCbs('vegetation', false);
    await page.evaluate(() => {
      const head = document.querySelector('[data-head="view"]');
      if (head) head.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await page.evaluate(() => {
      const s = window.__outrun.spine.samples[0];
      window.__outrun.editor.setCamPose([s.x, 80, s.z + 2], 0, 87);
    });
    await sleep(2500); // swiftshader: let the framed frames land
    mkdirSync(EVIDENCE, { recursive: true });
    await page.screenshot({ path: join(EVIDENCE, 's22-view-layers.jpeg'), type: 'jpeg', quality: 88 });
    console.log('  shot evidence/editmode/s22-view-layers.jpeg');
  }

  // 6. No page/console errors across the whole run.
  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S22 scene visibility + view range');