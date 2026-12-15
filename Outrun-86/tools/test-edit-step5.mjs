// S5 auto-test — item catalog + template adapters + readiness contract.
// Build plan: docs/edit-mode-build-plan.md §S5 (plan §3.6/§3.8/§8/§7).
// List-level: the dropdown UI lands with S6; no evidence shot per plan.
// Run: node tools/test-edit-step5.mjs (dev server on :5199)
import { assert, launch, setMark, summary, waitFor } from './editmode-lib.mjs';

const { browser, page, errors } = await launch();
try {
  await setMark(page);

  // 1. §8 readiness: up to 15 s for the catalog to have entries. The prop
  //    banks ride the boot asset race (main.ts), resolved before the title
  //    gate — by launch() the fast subset is already in; the wait is the
  //    contract's cap, not a hope.
  const got = await waitFor(page, () => window.__outrun.editor.catalog().length > 0,
    'catalog non-empty within the §8 15 s cap', 15000);
  if (got) {
    const entries = await page.evaluate(() => window.__outrun.editor.catalog());
    // 2. Known-fast subset present (prop GLBs are committed: public/models/
    //    props/pine.glb, rock.glb, shrub.glb — verified in-repo).
    const ids = new Set(entries.map((e) => e.id));
    for (const id of ['veg:pine', 'veg:rock', 'veg:shrub']) {
      assert(ids.has(id), `known-fast subset: ${id} in catalog()`);
    }
    // 3. Shape contract: ids namespaced, labels/categories non-empty, unique.
    const idRe = /^[a-z]+:[a-z0-9_]+$/;
    const badId = entries.find((e) => !idRe.test(e.id));
    assert(!badId, `every id matches /^[a-z]+:[a-z0-9_]+$/ (offender: ${badId?.id ?? 'none'})`);
    assert(entries.every((e) => typeof e.category === 'string' && e.category.length > 0),
      'every category non-empty');
    assert(entries.every((e) => typeof e.label === 'string' && e.label.length > 0),
      'every label non-empty');
    assert(ids.size === entries.length, `ids unique (${entries.length} entries, ${ids.size} ids)`);
    // 4. City/strip/roads asserted ONLY if present (§8 — never fail on a
    //    slow/missing pack). The city + roads families share the metropol
    //    loader: one implies the other.
    const hasCity = entries.some((e) => e.id.startsWith('city:'));
    const hasRoads = entries.some((e) => e.id.startsWith('roads:'));
    const hasStrip = entries.some((e) => e.id.startsWith('strip:'));
    if (hasCity) assert(hasRoads, 'city: entries imply roads: entries (shared metropol loader)');
    console.log(`  info catalog: ${entries.length} entries ` +
      `(city:${hasCity} roads:${hasRoads} strip:${hasStrip})`);
  }

  // 5. No page/console errors across the run.
  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S5 catalog');