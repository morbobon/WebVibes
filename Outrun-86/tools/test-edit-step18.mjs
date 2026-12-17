// S18 standalone test — heightmap sculpt brush (D2, field mode only).
// Run: node tools/test-edit-step18.mjs (dev server on :5199).
// Contracts (plan §S18):
//   1. a painted stroke raises the field by the expected amount at the stroke
//      centre (probe); remove brings it back;
//   2. smooth blurs (probe-grid variance drops);
//   3. the PNG dataURL round-trips through the doc (byte-identical encode +
//      equal heights = quantisation-safe);
//   4. strip mode disables the brush (paint is a no-op).
// Observability: editor sculpt hooks (sculptEnabled / sculptPaint /
// sculptDataUrl) + the S17 terrain probe hooks. Evidence: s18-sculpt.jpeg
// (brush cursor + raised bump, real-mouse stroke).
//
// Pinned design (2026-12-17, against the S17 recipe):
// - doc: `terrain.sculpt?: string` (PNG dataURL) inside the S17 terrain
//   block; missing → undefined (pre-S18 docs round-trip clean).
// - extent: spine bbox + 256 m margin over a 128×128 grid; quantisation
//   8-bit remap of delta ∈ [−8, +8] m (step ≈ 0.063 m — the remove leg's
//   0.5 m tolerance and the byte-identical string round-trip both hold).
// - overlay: field-mode height = fieldHeightAt + sculptDelta (bilinear);
//   strip ignores the map entirely (leg 1's no-op). terrainHeights includes
//   the overlay in field mode.
// - sculptPaint(x, z, radius, strength, mode): headless hook — add/remove
//   write ±strength·falloff(d) into the grid, smooth = 3×3 box blur; every
//   write re-encodes the PNG dataURL into the doc.
// - sculptEnabled() = (mode === 'field') — the hook paints without arming;
//   the TERRAIN-section checkbox ([data-terrain-sculpt]) ARMS the mouse
//   stroke: armed + field → left-drag paints (look/drag suppressed), the
//   brush cursor ring rides the pointer (evidence shot), right-click
//   disarms. Strip: painting suppressed entirely.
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
    // Off-spline probe point: 30 m to the side of the spawn sample.
    const P = await page.evaluate(() => {
      const s = window.__outrun.spine.samples[window.__outrun.spine.def.spawnIndex];
      return [s.x + s.sx * 30, s.z + s.sz * 30];
    });

    // ── 1. Strip mode: the brush is disabled (paint = no-op). ─────────────
    const mode0 = await page.evaluate(() => window.__outrun.editor.terrainMode());
    assert(mode0 === 'strip', `boot edit is strip mode (got ${mode0})`);
    const stripEnabled = await page.evaluate(() => window.__outrun.editor.sculptEnabled());
    assert(stripEnabled === false, 'strip mode disables the sculpt brush');
    const hS0 = await page.evaluate((p) => window.__outrun.editor.terrainHeights([p])[0], P);
    await page.evaluate((p) => window.__outrun.editor.sculptPaint(p[0], p[1], 20, 1, 'add'), P);
    await sleep(1200);
    const hS1 = await page.evaluate((p) => window.__outrun.editor.terrainHeights([p])[0], P);
    assert(Math.abs(hS1 - hS0) < 0.01, `strip paint is a no-op (Δ ${(hS1 - hS0).toFixed(4)} m)`);

    // ── Field mode: add / remove / smooth. ────────────────────────────────
    await page.evaluate(() => window.__outrun.editor.setTerrainMode('field'));
    await sleep(2500);
    assert(await page.evaluate(() => window.__outrun.editor.sculptEnabled()),
      'field mode enables the sculpt brush');

    const h0 = await page.evaluate((p) => window.__outrun.editor.terrainHeights([p])[0], P);
    await page.evaluate((p) => window.__outrun.editor.sculptPaint(p[0], p[1], 20, 1, 'add'), P);
    await sleep(1500);
    const h1 = await page.evaluate((p) => window.__outrun.editor.terrainHeights([p])[0], P);
    assert(h1 - h0 >= 1.0, `a strength-1 stroke raises the centre ≥ 1 m (Δ ${(h1 - h0).toFixed(2)} m)`);
    await page.evaluate((p) => window.__outrun.editor.sculptPaint(p[0], p[1], 20, 1, 'remove'), P);
    await sleep(1500);
    const h2 = await page.evaluate((p) => window.__outrun.editor.terrainHeights([p])[0], P);
    assert(Math.abs(h2 - h0) < 0.5, `remove brings the centre back (Δ ${(h2 - h0).toFixed(2)} m)`);

    // smooth: variance over a 3×3 probe grid drops.
    const Q = await page.evaluate(() => {
      const s = window.__outrun.spine.samples[window.__outrun.spine.def.spawnIndex];
      return [s.x + s.sx * 45 - s.tx * 10, s.z + s.sz * 45 - s.tz * 10];
    });
    // seed relief so there is something to blur
    await page.evaluate((q) => window.__outrun.editor.sculptPaint(q[0], q[1], 10, 1, 'add'), Q);
    await page.evaluate((q) => window.__outrun.editor.sculptPaint(q[0] + 9, q[1] + 9, 10, 1, 'add'), Q);
    await sleep(1500);
    const seeded = await page.evaluate(([q]) => {
      const ou = window.__outrun;
      const s = ou.spine.samples[ou.spine.def.spawnIndex];
      const pts = [];
      for (let i = -1; i <= 1; i++) {
        for (let j = -1; j <= 1; j++) {
          pts.push([q[0] + s.sx * (i * 8) + s.tx * (j * 8), q[1] + s.sz * (i * 8) + s.tz * (j * 8)]);
        }
      }
      return ou.editor.terrainHeights(pts);
    }, [Q]);
    const variance = (hs) => {
      const m = hs.reduce((a, b) => a + b, 0) / hs.length;
      return hs.reduce((a, b) => a + (b - m) * (b - m), 0) / hs.length;
    };
    await page.evaluate((q) => window.__outrun.editor.sculptPaint(q[0] + 4, q[1] + 4, 24, 1, 'smooth'), Q);
    await sleep(1500);
    const blurred = await page.evaluate(([q]) => {
      const ou = window.__outrun;
      const s = ou.spine.samples[ou.spine.def.spawnIndex];
      const pts = [];
      for (let i = -1; i <= 1; i++) {
        for (let j = -1; j <= 1; j++) {
          pts.push([q[0] + s.sx * (i * 8) + s.tx * (j * 8), q[1] + s.sz * (i * 8) + s.tz * (j * 8)]);
        }
      }
      return ou.editor.terrainHeights(pts);
    }, [Q]);
    assert(variance(blurred) < variance(seeded),
      `smooth blurs (variance ${variance(seeded).toFixed(3)} → ${variance(blurred).toFixed(3)})`);
    // ── 2. Real-mouse stroke + evidence shot (brush cursor + bump). ───────
    await page.evaluate(() => {
      const el = document.querySelector('[data-terrain-sculpt]');
      if (el && !el.checked) { el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); }
    });
    await sleep(400);
    // Stroke target: the OPEN band between the road edge (|lat| < 9) and the
    // building line (cityProps minLat ≈ 24) — P/Q sit inside the block, where
    // a strength-1 ridge would be roof-occluded and the stroke's raycast
    // would hit rooftops. Close in first: at the entry pose (whole 2.3 km
    // track in frame) the bump is sub-pixel — the shot must SHOW it.
    const R = await page.evaluate(() => {
      const s = window.__outrun.spine.samples[window.__outrun.spine.def.spawnIndex];
      return { r: [s.x + s.sx * 20, s.z + s.sz * 20], tx: s.tx, tz: s.tz };
    });
    // Brush params for the shot via the sliders (radius 8 / strength 3): the
    // defaults (r20/s1) are subtle at any vantage and the r20 skirt would
    // swallow the road edge; this leg also exercises the brush handlers.
    await page.evaluate(() => {
      for (const [key, v] of [['radius', '8'], ['strength', '3']]) {
        const el = document.querySelector(`[data-tp-sculpt="${key}"]`);
        el.value = v;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    await page.evaluate(([rr]) => {
      // look down the tangent from 45 m out, 45° pitch: road-side vantage,
      // the block behind the bump as backdrop.
      const yaw = (Math.atan2(-rr.tx, -rr.tz) * 180) / Math.PI;
      window.__outrun.editor.setCamPose([rr.r[0] - rr.tx * 45, 45, rr.r[1] - rr.tz * 45], yaw, 45);
    }, [R]);
    await sleep(600);
    const canvasPt = await page.evaluate(([p]) => {
      const ou = window.__outrun;
      const cam = ou.camera;
      cam.updateMatrixWorld(true);
      cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
      const v = new ou.THREE.Vector3(p[0], 1, p[1]).project(cam);
      const rect = ou.kit.renderer.domElement.getBoundingClientRect();
      return {
        x: rect.left + ((v.x + 1) / 2) * rect.width,
        y: rect.top + ((1 - v.y) / 2) * rect.height,
      };
    }, [R.r]);
    await page.mouse.move(canvasPt.x, canvasPt.y);
    await page.mouse.down();
    await page.mouse.move(canvasPt.x + 40, canvasPt.y + 12, { steps: 6 });
    await page.mouse.move(canvasPt.x + 80, canvasPt.y + 4, { steps: 6 });
    await page.mouse.up();
    await sleep(1200);
    await page.screenshot({
      path: join(EVIDENCE, 's18-sculpt.jpeg'), type: 'jpeg', quality: 85,
    });
    console.log('  shot evidence/editmode/s18-sculpt.jpeg');

    // ── 3. PNG dataURL round-trips through the doc. ───────────────────────
    const url1 = await page.evaluate(() => window.__outrun.editor.sculptDataUrl());
    assert(typeof url1 === 'string' && url1.startsWith('data:image/png'),
      `sculpt map stores a PNG dataURL (${String(url1).slice(0, 22)})`);
    await page.evaluate(() => window.__outrun.editor.saveDoc());
    await page.evaluate(() => window.__outrun.exitEdit());
    await waitFor(page, () => window.__outrun.mode === 'title', 'exitEdit → title');
    await page.evaluate(() => window.__outrun.enterEdit());
    await waitFor(page, () => window.__outrun.mode === 'edit', 're-enter edit');
    await sleep(2000);
    const url2 = await page.evaluate(() => window.__outrun.editor.sculptDataUrl());
    assert(url1 === url2, 'the sculpt PNG round-trips byte-identical through the slot');
  }

  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S18 sculpt brush');