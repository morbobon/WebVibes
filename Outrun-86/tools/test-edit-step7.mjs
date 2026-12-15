// S7 auto-test — auto-place rejection sampling (corridor/overlap/slope).
// Build plan: docs/edit-mode-build-plan.md §S7. Run: node tools/test-edit-step7.mjs
// (dev server on :5199). Footprints are measured in-page from the placed
// objects' world boxes (§7 catalog() carries no footprint field); the corridor
// + slope checks run through the spine + the ledger terrainProbe.
import { assert, launch, setMark, summary, waitFor } from './editmode-lib.mjs';

const { browser, page, errors } = await launch();
try {
  await setMark(page);
  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (entered) {
    const catOk = await waitFor(page,
      () => window.__outrun.editor?.catalog().some((e) => e.id === 'veg:pine'),
      'catalog ready (veg:pine)', 15000);

    if (catOk) {
      const ch = await page.evaluate(() => window.__outrun.spine.def.corridorHalf);

      /** Anchor on the flattest sample (min |bank|): the city apron slope is
       *  bank-driven, and the sampler's 0.35 cap must not fight the track. */
      const setup = await page.evaluate((ch) => {
        const s = window.__outrun.spine.samples;
        let bi = 0, bb = Infinity;
        for (let i = 0; i < s.length; i++) {
          const b = Math.abs(s[i].bank);
          if (b < bb) { bb = b; bi = i; }
        }
        const sm = s[bi];
        const ed = window.__outrun.editor;
        for (const it of ed.getItems()) ed.removeItem(it.id);
        const lat = ch + 8; // clean roadside: outside the corridor
        const seedId = ed.addItem('veg:pine', [sm.x + sm.sx * lat, 0, sm.z + sm.sz * lat]);
        return { sm: { x: sm.x, z: sm.z, sx: sm.sx, sz: sm.sz }, seedId };
      }, ch);

      // 1. Seed placed (id string, length 1).
      assert(typeof setup.seedId === 'string' && setup.seedId.length > 0,
        `seed pine placed (got ${setup.seedId})`);
      const seedCount = await page.evaluate(() => window.__outrun.editor.getItems().length);
      assert(seedCount === 1, `layer holds the seed only (got ${seedCount})`);

      // 2. autoPlaceNear × 8 → every record clean on corridor/overlap/slope.
      const batch = await page.evaluate((seedId) => {
        const ed = window.__outrun.editor;
        const ids = [];
        for (let k = 0; k < 8; k++) {
          const id = ed.autoPlaceNear('veg:rock', seedId);
          if (id) ids.push(id);
        }
        return ids;
      }, setup.seedId);
      assert(batch.length === 8, `8 auto-placements returned (got ${batch.length})`);

      /** Collect per-item truth: position, corridor lateral, world-box
       *  footprint, probed slope. */
      const collect = (ids) => page.evaluate((ids) => {
        const ed = window.__outrun.editor;
        const THREE = window.__outrun.THREE;
        const spine = window.__outrun.spine;
        const fpOf = (id) => {
          let o = null;
          window.__outrun.scene.traverse((n) => { if (n.name === `item:${id}`) o = n; });
          if (!o) return null;
          o.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(o);
          return Math.max(box.max.x - box.min.x, box.max.z - box.min.z) / 2;
        };
        return ed.getItems().filter((it) => ids.includes(it.id)).map((it) => {
          const hit = spine.surfaceAt(it.position[0], it.position[2], 0);
          const pr = ed.terrainProbe(it.position[0], it.position[2]);
          return {
            id: it.id, catalog: it.catalog, pos: it.position,
            lat: hit.lateral, fp: fpOf(it.id), slope: pr.slope,
            height: pr.height,
          };
        });
      }, ids);

      /** Shared violation scan. Corridor + slope apply to the AUTO-PLACED
       *  records (autoIds); a manual seed is allowed anywhere (the degenerate
       *  case seeds ON the corridor edge by design). Pairwise overlap covers
       *  every pair including the seed (build-plan test 2). */
      const violations = (items, ch, autoIds) => {
        const auto = new Set(autoIds);
        const bad = [];
        for (const it of items) {
          if (it.fp === null) { bad.push(`${it.id}: no scene object`); continue; }
          if (!Number.isFinite(it.height)) bad.push(`${it.id}: probe height not finite`);
          if (!auto.has(it.id)) continue;
          if (it.slope > 0.35 + 1e-6) bad.push(`${it.id}: slope ${it.slope.toFixed(3)} > 0.35`);
          if (it.lat < ch + it.fp - 0.5) {
            bad.push(`${it.id}: lateral ${it.lat.toFixed(2)} inside corridor+fp-0.5`);
          }
          if (it.lat < ch) bad.push(`${it.id}: lateral ${it.lat.toFixed(2)} < corridorHalf`);
        }
        for (let i = 0; i < items.length; i++) {
          for (let j = i + 1; j < items.length; j++) {
            const a = items[i], b = items[j];
            if (a.fp === null || b.fp === null) continue;
            const d = Math.hypot(a.pos[0] - b.pos[0], a.pos[2] - b.pos[2]);
            if (d < a.fp + b.fp - 0.25) {
              bad.push(`${a.id}/${b.id}: overlap dist ${d.toFixed(2)} < ${ (a.fp + b.fp - 0.25).toFixed(2)}`);
            }
          }
        }
        return bad;
      };

      const batchItems = await collect([setup.seedId, ...batch]);
      assert(batchItems.length === 9, `9 items collected (got ${batchItems.length})`);
      const bad2 = violations(batchItems, ch, batch);
      assert(bad2.length === 0,
        `batch clean on corridor/overlap/slope (${bad2.length ? bad2.join('; ') : 'no violations'})`);
      // 3. (explicit) none of the 8 lands inside the corridor even when the
      //    nearest clean spot would require crossing it.
      const inside = batchItems.filter((it) => batch.includes(it.id) && it.lat < ch);
      assert(inside.length === 0,
        `no placement inside the corridor (${inside.map((i) => i.lat.toFixed(1)).join(', ') || 'none'})`);

      // 4. Degenerate: seed ON the corridor edge; the spiral must expand and
      //    still produce 4 clean placements.
      const deg = await page.evaluate(([sm, ch]) => {
        const ed = window.__outrun.editor;
        for (const it of ed.getItems()) ed.removeItem(it.id);
        const lat = ch + 1.5;
        const seedId = ed.addItem('veg:pine', [sm.x + sm.sx * lat, 0, sm.z + sm.sz * lat]);
        const ids = [];
        for (let k = 0; k < 4; k++) {
          const id = ed.autoPlaceNear('veg:pine', seedId);
          if (id) ids.push(id);
        }
        return { seedId, ids };
      }, [setup.sm, ch]);
      assert(deg.ids.length === 4, `degenerate batch returned 4 (got ${deg.ids.length})`);
      const degItems = await collect([deg.seedId, ...deg.ids]);
      const bad4 = violations(degItems, ch, deg.ids);
      assert(bad4.length === 0,
        `degenerate batch clean (spiral expanded; ${bad4.length ? bad4.join('; ') : 'no violations'})`);

      // 5. No page/console errors.
      assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
      if (errors.length) console.error(errors.slice(0, 8).join('\n'));
    }
  }
} finally {
  await browser.close();
}
summary('S7 auto-place');
