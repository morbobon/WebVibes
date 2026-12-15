// M1 auto-test — Metro rebuild surgery: flat def, removals, dressing gates.
// Build plan: docs/metro-rebuild-build-plan.md §M1. Run: node tools/test-metro-step1.mjs
// (dev server on :5199). Assertions: (1) the map loads + the spine is flat,
// (2) the ribbon is hidden on every chunk (the kit network draws the surface
// in M2), (3) no sign instances, (4) no vegetation children, (5) no props
// children (buildings/crossings/decks are all instanced meshes), (6) zero
// console errors — plus the evidence/metro/m1-flat.jpeg shot.
import { mkdirSync } from 'node:fs';
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const { browser, page, errors } = await launch();
try {
  await setMark(page);
  // Boot world is city; cycle the title's OWN track selector (W/S path) to
  // the rebuilt metropol — label + world follow together (a bare loadTrack()
  // leaves the title strip stale on the old track).
  await page.evaluate(() => window.dispatchEvent(
    new KeyboardEvent('keydown', { code: 'KeyS', key: 's', bubbles: true }),
  ));
  const swapped = await waitFor(page, () => window.__outrun.spine.def.id === 'metropol',
    'title KeyS → metropol world', 30000);
  if (swapped) {
    const label = await page.evaluate(() =>
      document.querySelector('#track-name')?.textContent ?? '');
    assert(label === 'METRO GRID', `title strip follows the switch ("${label}")`);
    const defInfo = await page.evaluate(() => ({
      name: window.__outrun.spine.def.name,
      kitRoads: window.__outrun.spine.def.kitRoads === true,
    }));
    assert(defInfo.name === 'METRO GRID' && defInfo.kitRoads,
      `def: "${defInfo.name}" kitRoads=${defInfo.kitRoads}`);

    // (1) flat: elevAmp 0 → every spine sample's course elevation is 0
    //     (SpineSample carries `elev`, not a world y — the ribbon/terrain
    //     builders add the terrain height on top).
    const flat = await page.evaluate(() => {
      const ys = window.__outrun.spine.samples.map((s) => s.elev);
      return { n: ys.length, minY: Math.min(...ys), maxY: Math.max(...ys) };
    });
    assert(flat.n > 100 && Math.abs(flat.minY) < 0.05 && Math.abs(flat.maxY) < 0.05,
      `spine flat (n=${flat.n}, y ${flat.minY.toFixed(3)}..${flat.maxY.toFixed(3)})`);

    // Wait for the ring to stream chunks (one chunk per frame; swiftshader is
    // ~4 fps, the window needs ~6 chunks → generous timeout).
    const chunks = await waitFor(page, () => window.__outrun.ring.activeCount > 0,
      'ring streams chunks', 60000);
    if (chunks) {
      // (2)-(5) scene census across every streamed chunk.
      const census = await page.evaluate(() => {
        const out = {
          ribbons: 0, ribbonHidden: 0,
          signs: 0, signInstances: 0,
          veg: 0, vegChildren: 0,
          props: 0, propsChildren: 0,
        };
        window.__outrun.scene.traverse((o) => {
          if (o.name === 'road-ribbon') {
            out.ribbons += 1;
            if (!o.visible) out.ribbonHidden += 1;
          } else if (o.name === 'road-signs') {
            out.signs += 1;
            o.traverse((c) => { if (c.isInstancedMesh) out.signInstances += 1; });
          } else if (o.name === 'vegetation') {
            out.veg += 1; out.vegChildren += o.children.length;
          } else if (o.name === 'chunk-props') {
            out.props += 1; out.propsChildren += o.children.length;
          }
        });
        return out;
      });
      assert(census.ribbons > 0 && census.ribbonHidden === census.ribbons,
        `ribbon hidden on every chunk (${census.ribbonHidden}/${census.ribbons})`);
      assert(census.signs > 0 && census.signInstances === 0,
        `no sign instances (${census.signInstances} across ${census.signs} chunk sign groups)`);
      assert(census.veg > 0 && census.vegChildren === 0,
        `vegetation groups empty (${census.vegChildren} children across ${census.veg})`);
      assert(census.props > 0 && census.propsChildren === 0,
        `props groups empty (${census.propsChildren} children across ${census.props})`);

      // Evidence: the bare flat ring world from the title view.
      mkdirSync('evidence/metro', { recursive: true });
      await sleep(2500); // swiftshader frames land slowly; let the scene settle
      await page.screenshot({
        path: 'evidence/metro/m1-flat.jpeg', type: 'jpeg', quality: 82,
      });
      console.log('  shot evidence/metro/m1-flat.jpeg');
    }
  }

  // (6) No page/console errors.
  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('M1 metro surgery');
