// S15 standalone test — dressing keys + override deltas, headless (D5).
// Run: node tools/test-edit-step15.mjs (dev server on :5199).
// Contracts (plan §S15):
//   1. removing a key deletes exactly that instance (census −1);
//   2. moving a key overrides the transform (instance position matches);
//   3. no delta = scatter identical to today (per-instance position hash);
//   4. keys stable across reloads (same set + same hash after page reload).
// Plus the doc leg: a removed delta survives save → exit → re-enter (slot
// round-trip) and Restore clears it. Observability rides new editor hooks
// (dressingCensus / dressingKeys / dressingPosition / dressingPositionHash /
// removeDressing / restoreDressing / moveDressing) — headless census only,
// no evidence shot required by the plan.
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const { browser, page, errors } = await launch();
try {
  await setMark(page);

  // Edit on the boot spine (city — the densest scatter). Vegetation streams
  // with the chunks; wait for the census to come alive.
  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (entered) {
    const alive = await waitFor(
      page, () => window.__outrun.editor.dressingCensus().total > 0,
      'scatter instances built (census > 0)', 30000,
    );
    if (alive) {
      const base = await page.evaluate(() => ({
        census: window.__outrun.editor.dressingCensus().total,
        keys: window.__outrun.editor.dressingKeys(),
        hash: window.__outrun.editor.dressingPositionHash(),
      }));
      assert(base.census > 0, `scatter census alive (got ${base.census})`);
      assert(base.keys.length > 0, `scatter keys exposed (got ${base.keys.length})`);
      assert(base.keys.every((k) => k.startsWith('veg:')),
        'keys follow the D5 builder:chunk:slot shape');
      const hash2 = await page.evaluate(() => window.__outrun.editor.dressingPositionHash());
      assert(hash2 === base.hash, 'position hash stable across calls (no delta applied)');

      // ── 1. Remove: census −1, instance gone; Restore puts it back. ──────
      const k0 = base.keys[0];
      const rem = await page.evaluate((k) => {
        const ou = window.__outrun.editor;
        ou.removeDressing(k);
        return { census: ou.dressingCensus().total, pos: ou.dressingPosition(k) };
      }, k0);
      assert(rem.census === base.census - 1,
        `removing a key deletes exactly one instance (${base.census} → ${rem.census})`);
      assert(rem.pos === null, 'removed key reports no instance position');
      const rest = await page.evaluate((k) => {
        const ou = window.__outrun.editor;
        ou.restoreDressing(k);
        return { census: ou.dressingCensus().total, hash: ou.dressingPositionHash() };
      }, k0);
      assert(rest.census === base.census, `Restore restores the census (got ${rest.census})`);
      assert(rest.hash === base.hash, 'Restore restores the exact scatter (hash equal)');

      // ── 2. Move: transform override, position matches. ──────────────────
      const k1 = base.keys[Math.floor(base.keys.length / 2)];
      const target = await page.evaluate((k) => window.__outrun.editor.dressingPosition(k), k1);
      assert(target !== null, 'middle key has a live instance');
      if (target) {
        const dst = [target[0] + 2.5, target[1], target[2] - 1.5];
        const mv = await page.evaluate(([k, d]) => {
          const ou = window.__outrun.editor;
          ou.moveDressing(k, d);
          return { pos: ou.dressingPosition(k), census: ou.dressingCensus().total };
        }, [k1, dst]);
        assert(mv.pos !== null, 'moved key still live');
        if (mv.pos) {
          const d = Math.hypot(mv.pos[0] - dst[0], mv.pos[1] - dst[1], mv.pos[2] - dst[2]);
          assert(d < 0.01, `move overrides the transform (Δ ${d.toFixed(4)} m)`);
        }
        assert(mv.census === base.census, 'move does not change the census');
        await page.evaluate((k) => window.__outrun.editor.restoreDressing(k), k1);
        const hash3 = await page.evaluate(() => window.__outrun.editor.dressingPositionHash());
        assert(hash3 === base.hash, 'Restore after move returns the exact scatter');
      }

      // ── 3. Doc round-trip: removed delta survives save → exit → enter. ──
      await page.evaluate((k) => {
        const ou = window.__outrun.editor;
        ou.removeDressing(k);
        ou.saveDoc();
      }, k0);
      await page.evaluate(() => window.__outrun.exitEdit());
      await waitFor(page, () => window.__outrun.mode === 'title', 'exitEdit → title');
      await page.evaluate(() => window.__outrun.enterEdit());
      const reIn = await waitFor(page, () => window.__outrun.mode === 'edit', 're-enter edit');
      if (reIn) {
        await waitFor(page, () => window.__outrun.editor.dressingCensus().total > 0,
          'scatter rebuilt after re-entry', 30000);
        const census = await page.evaluate(() => window.__outrun.editor.dressingCensus().total);
        assert(census === base.census - 1,
          `removed delta survives the slot round-trip (got ${census}, want ${base.census - 1})`);
        await page.evaluate((k) => window.__outrun.editor.restoreDressing(k), k0);
        const census2 = await page.evaluate(() => window.__outrun.editor.dressingCensus().total);
        assert(census2 === base.census, 'Restore clears the delta (census back to base)');
        // Persist the cleared delta: the reload leg below compares against the
        // SAVED slot (the world source), which still carries the removed key
        // until this save.
        await page.evaluate(() => window.__outrun.editor.saveDoc());
      }
    }
  }

  // ── 4. Keys + hash stable across a page reload. ────────────────────────
  const before = await page.evaluate(() => ({
    keys: window.__outrun.editor.dressingKeys().slice().sort(),
    hash: window.__outrun.editor.dressingPositionHash(),
  }));
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(
    () => window.__outrun && window.__outrun.title && !document.getElementById('loading'),
    { timeout: 90000, polling: 500 },
  );
  await setMark(page);
  await page.evaluate(() => window.__outrun.enterEdit());
  const reEntered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit after reload');
  if (reEntered) {
    await waitFor(page, () => window.__outrun.editor.dressingCensus().total > 0,
      'scatter rebuilt after reload', 30000);
    const after = await page.evaluate(() => ({
      keys: window.__outrun.editor.dressingKeys().slice().sort(),
      hash: window.__outrun.editor.dressingPositionHash(),
    }));
    assert(after.keys.length === before.keys.length
      && after.keys.every((k, i) => k === before.keys[i]),
      'keys stable across reloads (same sorted set)');
    assert(after.hash === before.hash, 'scatter hash identical across reloads (seeded determinism)');
  }

  // ── 5. No page/console errors. ────────────────────────────────────────────
  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S15 dressing keys + deltas');