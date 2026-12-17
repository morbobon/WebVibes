// S28 standalone test — D8: hybrid spline↔modular placement + procedural
// road crossings (snap-to-edge auto-creates a cross).
// Run: node tools/test-edit-step28.mjs (dev server on :5199).
// Contracts (plan D8):
//   1. a fresh session doc carries no D8 blocks and the serializer omits the
//      empty keys (pre-D8 docs round-trip byte-stable);
//   2. hybrid: a modular kit piece placed across the spline spine is recorded
//      in the doc, and the snap-to-edge solver auto-creates a cross at the
//      snapped edge (crossings() mirrors it);
//   3. doc round-trip: kit pieces + crossings persist through save→load and
//      the serializer is byte-stable with the blocks present;
//   4. world render: the kit-doc layer's census mirrors the doc (pieces +
//      crosses rendered, root visible — the D6 doc-conditional rule);
//   5. TRACK panel real-mouse (S12 discipline): open the section, click
//      + Straight → the doc grows and the readout mirrors it; click
//      Auto-cross → the solver snaps the new piece to a cross;
//   6. D6: exitEdit → the title world applies the SAVED slot — the stored
//      doc's pieces render (loadDoc's storeDoc wrote the 1-piece doc in §3),
//      and the unsaved session piece (§5's second placement) never leaks.
//   7. no page/console errors.
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const { browser, page, errors } = await launch();
try {
  await setMark(page);
  await page.evaluate(() => window.__outrun.enterEdit());
  const ok = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (ok) {
    // ── 1. Fresh doc: no D8 blocks, serializer omits the empty keys. ───────
    const fresh = await page.evaluate(() => {
      const e = window.__outrun.editor;
      return { kit: e.kitPieces().length, cross: e.crossings().length, json: e.saveDoc() };
    });
    assert(fresh.kit === 0 && fresh.cross === 0,
      `fresh doc has no kit/crossings (kit ${fresh.kit}, cross ${fresh.cross})`);
    assert(!fresh.json.includes('"kitPieces"') && !fresh.json.includes('"crossings"'),
      'serialize omits empty D8 blocks (pre-D8 byte-stability)');

    // ── 2. Hybrid placement + snap-to-edge auto-cross. ─────────────────────
    const placed = await page.evaluate(() => {
      const e = window.__outrun.editor;
      const s0 = window.__outrun.spine.samples[0];
      // A straight's centreline runs along (sin yaw, cos yaw); point it
      // perpendicular to the spine tangent so it crosses the spine at s0.
      const yaw = (Math.atan2(s0.tz, -s0.tx) * 180) / Math.PI;
      const idx = e.addKitPiece('straight', 0, s0.x, s0.z, yaw);
      const n = e.autoCross();
      return { idx, n, cs: e.crossings(), s0: [s0.x, s0.z] };
    });
    assert(placed.idx === 0, `addKitPiece returns the new index (got ${placed.idx})`);
    assert(placed.n >= 1, `snap-to-edge auto-creates a cross (got ${placed.n})`);
    assert(placed.cs.length >= 1, `crossings() mirrors the doc (got ${placed.cs.length})`);
    const dev = Math.hypot(placed.cs[0].x - placed.s0[0], placed.cs[0].z - placed.s0[1]);
    assert(dev < 0.5, `the cross sits at the snapped edge (Δ ${dev.toFixed(2)} m)`);

    // ── 3. Doc round-trip: blocks persist + serialize byte-stable. ─────────
    const rt = await page.evaluate(() => {
      const e = window.__outrun.editor;
      const j1 = e.saveDoc();
      const load = e.loadDoc(j1);
      const j2 = e.saveDoc();
      return {
        ok: load.ok,
        kit: e.kitPieces().length,
        cross: e.crossings().length,
        stable: j1 === j2,
        hasKeys: j1.includes('"kitPieces"') && j1.includes('"crossings"'),
      };
    });
    assert(rt.ok, `loadDoc(saveDoc()) ok (got ${rt.ok})`);
    assert(rt.kit === 1 && rt.cross >= 1,
      `kit + crossings survive the round-trip (kit ${rt.kit}, cross ${rt.cross})`);
    assert(rt.stable, 'serialize is byte-stable across the round-trip');
    assert(rt.hasKeys, 'serialize carries the D8 blocks when non-empty');

    // ── 4. World render: the kit-doc layer mirrors the loaded doc. ─────────
    const world = await page.evaluate(() => ({
      probe: window.__outrun.kitDoc(),
      kit: window.__outrun.editor.kitPieces().length,
      cross: window.__outrun.editor.crossings().length,
    }));
    assert(world.probe.pieces === world.kit && world.probe.pieces >= 1,
      `the world layer renders every doc piece (${world.probe.pieces}/${world.kit})`);
    assert(world.probe.crosses === world.cross && world.probe.crosses >= 1,
      `the world layer renders every cross (${world.probe.crosses}/${world.cross})`);
    assert(world.probe.visible === true, 'the layer is visible while the doc carries pieces');

    // ── 5. TRACK panel real-mouse: the hybrid row drives the doc. ──────────
    await page.click('[data-panel="track"] [data-head="track"]'); // open the section
    await sleep(250);
    const kitBefore = await page.evaluate(() => window.__outrun.editor.kitPieces().length);
    await page.click('[data-panel="track"] [data-d8="straight"]');
    await sleep(350);
    const panel = await page.evaluate(() => ({
      kit: window.__outrun.editor.kitPieces().length,
      readout: document.querySelector('[data-panel="track"] [data-d8-readout]')?.textContent ?? '',
      probe: window.__outrun.kitDoc(),
    }));
    assert(panel.kit === kitBefore + 1,
      `panel + Straight places a kit piece (${kitBefore} → ${panel.kit})`);
    assert(panel.readout.includes(`${panel.kit} kit`),
      `the readout mirrors the doc census ("${panel.readout}")`);
    assert(panel.probe.pieces === panel.kit,
      `the world layer picked up the panel piece (${panel.probe.pieces}/${panel.kit})`);
    const crossBefore = await page.evaluate(() => window.__outrun.editor.crossings().length);
    await page.click('[data-panel="track"] [data-d8="autocross"]');
    await sleep(350);
    const crossAfter = await page.evaluate(() => window.__outrun.editor.crossings().length);
    assert(crossAfter > crossBefore && crossAfter >= 2,
      `Auto-cross snaps the new piece to a cross (${crossBefore} → ${crossAfter})`);

    // ── 6. D6: the title world renders the SAVED slot, not the live session.
    //       §3's loadDoc wrote the slot via storeDoc (1 kit + 1 cross); §5's
    //       second piece was never saved — it must not leak into the title. ──
    await page.evaluate(() => window.__outrun.exitEdit());
    const back = await waitFor(page, () => window.__outrun.mode === 'title', 'exitEdit → title');
    if (back) {
      await sleep(300); // titleToMenu's applyWorldDoc lands synchronously with mode
      const title = await page.evaluate(() => window.__outrun.kitDoc());
      assert(title.pieces === 1 && title.crosses === 1,
        `the title world renders the saved slot's doc, unsaved pieces stay out (kitDoc ${JSON.stringify(title)})`);
      assert(title.visible === true, 'the layer shows what the applied doc carries');
    }
  }

  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S28 D8 hybrid placement + procedural crossings');