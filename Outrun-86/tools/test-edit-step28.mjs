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
//      the serializer is byte-stable with the blocks present.
//   4. no page/console errors.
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
  }

  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S28 D8 hybrid placement + procedural crossings');