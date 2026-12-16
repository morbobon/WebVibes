// S14 standalone test — doc-as-world-source (build-plan S14 / D6).
// Run: node tools/test-edit-step14.mjs (dev server on :5199).
// Contracts (plan §S14):
//   1. no-slot world equals the def: a race on a track with no saved slot
//      carries ZERO items and the same spine sample count as edit;
//   2. save → race shows the edit: place an item near the spawn, move it,
//      save, then the RACE world contains it at the moved position;
//   3. title attract matches: the title world carries the same item;
//   4. no page/console errors.
// Observability: the item group is scene-traversed by name ('edit-items',
// itemLayer.ts root) — no new editor hooks needed. Race start rides
// __outrun.start('quickRace') (test-edit-step1.mjs recipe, contention retry).
// localStorage is EPHEMERAL per puppeteer launch, so the no-slot leg is the
// fresh-profile default; the leg still asserts the slot key is absent.
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const SLOTS_KEY = 'outrun86:editmaps:v1';

const { browser, page, errors } = await launch();
try {
  await setMark(page);

  // ── 0. Fresh profile: no saved slot anywhere. ────────────────────────────
  const slotsRaw = await page.evaluate((k) => localStorage.getItem(k), SLOTS_KEY);
  assert(slotsRaw === null || slotsRaw === '{}',
    `no saved slots on a fresh profile (${String(slotsRaw).slice(0, 24)})`);

  // Item-group census (world space): children + positions of 'edit-items'.
  const itemsProbe = () => page.evaluate(() => {
    const g = window.__outrun.scene.getObjectByName('edit-items');
    if (!g) return null;
    return {
      visible: g.visible,
      count: g.children.length,
      positions: g.children.map((c) => [
        +c.position.x.toFixed(2), +c.position.y.toFixed(2), +c.position.z.toFixed(2),
      ]),
    };
  });
  const spineProbe = () => page.evaluate(() => ({
    samples: window.__outrun.spine.samples.length,
    spawn: window.__outrun.spine.def.spawnIndex,
  }));

  const raceStarted = (timeout) => page.waitForFunction(
    () => window.__outrun.mode === 'drive' && window.__outrun.race !== null,
    { timeout, polling: 250 },
  ).then(() => true, () => false);

  // ── 1. No-slot leg: edit baseline → race world equals the def. ───────────
  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (entered) {
    await waitFor(page, () => window.__outrun.editor.trafficProbe().civilianCount > 0,
      'edit fleet spawned', 20000);
    const base = await spineProbe();
    const editItems = await itemsProbe();
    assert(editItems && editItems.count === 0,
      `no-slot edit world carries zero items (got ${editItems?.count})`);

    await page.evaluate(() => window.__outrun.exitEdit());
    await waitFor(page, () => window.__outrun.mode === 'title', 'exitEdit → title');
    await page.evaluate(() => window.__outrun.start('quickRace'));
    let raced = await raceStarted(45000);
    if (!raced) {
      await sleep(1000);
      await page.evaluate(() => window.__outrun.start('quickRace'));
      raced = await raceStarted(45000);
    }
    assert(raced, 'quickRace starts (within one contention retry)');
    if (raced) {
      const raceSpine = await spineProbe();
      const raceItems = await itemsProbe();
      assert(raceSpine.samples === base.samples,
        `no-slot race spine equals edit spine (${raceSpine.samples} samples)`);
      assert(raceItems && raceItems.count === 0,
        `no-slot race world equals the def: zero items (got ${raceItems?.count})`);
    }
  }

  // ── 2. Save → race shows the moved item. ─────────────────────────────────
  await page.evaluate(() => window.__outrun.enterEdit());
  const backIn = await waitFor(page, () => window.__outrun.mode === 'edit', 're-enter edit');
  if (backIn) {
    const placed = await page.evaluate(() => {
      const ou = window.__outrun;
      const cat = ou.editor.catalog();
      const id0 = cat.length > 0 ? cat[0].id : null;
      if (!id0) return null;
      // Seat the item ~10 m ahead of the spawn sample: the chase cam looks
      // down the road from the spawn, so the race shot frames it.
      const s = ou.spine.samples[ou.spine.def.spawnIndex];
      const p1 = [s.x + s.tx * 6, 0, s.z + s.tz * 6];
      const id = ou.editor.addItem(id0, p1); // hook returns the id string
      const p2 = [p1[0] + s.sx * 3, p1[1], p1[2] + s.sz * 3];
      ou.editor.transformItem(id, { position: p2 });
      ou.editor.saveDoc();
      return { id, p1, p2 };
    });
    assert(placed !== null, 'placed an item from the catalog');
    if (placed) {
      const saved = await page.evaluate(() => window.__outrun.editor.getItems().length);
      assert(saved === 1, `one item in the saved doc (got ${saved})`);

      await page.evaluate(() => window.__outrun.exitEdit());
      await waitFor(page, () => window.__outrun.mode === 'title', 'exitEdit → title');
      // ── 3. Title attract matches. ─────────────────────────────────────────
      const titleItems = await itemsProbe();
      assert(titleItems && titleItems.count === 1,
        `title world carries the saved item (got ${titleItems?.count})`);
      if (titleItems && titleItems.count === 1) {
        const d = Math.hypot(
          titleItems.positions[0][0] - placed.p2[0],
          titleItems.positions[0][2] - placed.p2[2],
        );
        assert(d < 0.05, `title item at the moved position (Δ ${d.toFixed(3)} m)`);
      }

      await page.evaluate(() => window.__outrun.start('quickRace'));
      let raced = await raceStarted(45000);
      if (!raced) {
        await sleep(1000);
        await page.evaluate(() => window.__outrun.start('quickRace'));
        raced = await raceStarted(45000);
      }
      assert(raced, 'race starts on the saved map (within one contention retry)');
      if (raced) {
        const raceItems = await itemsProbe();
        assert(raceItems && raceItems.count === 1,
          `race world contains the saved item (got ${raceItems?.count})`);
        if (raceItems && raceItems.count === 1) {
          const d = Math.hypot(
            raceItems.positions[0][0] - placed.p2[0],
            raceItems.positions[0][2] - placed.p2[2],
          );
          assert(d < 0.05, `race item at the moved position (Δ ${d.toFixed(3)} m)`);
        }
        await sleep(1500); // let the chase cam settle on the road ahead
        await page.screenshot({
          path: 'evidence/editmode/s14-race-matches-edit.jpeg',
          type: 'jpeg', quality: 82,
        });
        console.log('  shot evidence/editmode/s14-race-matches-edit.jpeg');
      }
    }
  }

  // ── 4. No page/console errors. ────────────────────────────────────────────
  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S14 doc-as-world-source');