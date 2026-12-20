// S26 standalone test — road texture layers (D14): the terrain-layer kit's
// road analogue, with the band axis along the ARC LENGTH of the spine
// (metres of track) instead of height.
// Run: node tools/test-edit-step30.mjs (dev server on :5199).
//
// Probe geometry (the S24 rig, aimed at the ROAD instead of the ground):
//   * terrainPixelProbe(x, z) re-aims a temporary camera straight down, hides
//     the occluder view layers, renders the normal composer chain and reads
//     a 5×5 patch back in the same task (display-referred). The edit fleet
//     is hidden for the pixel legs (setTrafficVisible(false)) so no car
//     parks on the probe point.
//   * Probe point: the spawn sample, offset LATERALLY by roadWidth/4 + 0.75
//     (5.25 m on city's 18 m ribbon). The city surface BAKES its markings
//     into the ribbon albedo (centre double solid, dashed separators at
//     ±W/4 = ±4.5 m, wheel wear ±0.85 m around each lane centre at ±2.25 /
//     ±6.75 m) — 5.25 m sits in the clean strip between the separator's
//     wear band (ends 5.9) and the lane centre's (ends 3.1): a ~0.2 m patch
//     at 24 m altitude clears every marking by ≥ 0.5 m.
//   * At full opacity a layer REPLACES the base strip (markings included —
//     the mix runs after map_fragment), so a w=1 probe reads the pure layer
//     albedo: the ordering leg compares two full-opacity layers, immune to
//     any base-side artifact.
//   * Variation is a STRUCTURAL leg here: the wobble recipe is the terrain
//     kit's fixed one (amplitude = variation × FULL band width — pixel-
//     proven by step24 leg 4), and the arc-length band axis moves across
//     any sweep, so step24's "point cloud at constant band coordinate"
//     trick does not transfer. The legs below assert the uniform + doc
//     carry it instead.
// Contracts (plan §S26 D14):
//   1. boot carries no road layers (doc + uniforms empty);
//   2. a full-opacity layer reads as its pure albedo — bright over dark;
//   3. the band clamps along the ARC LENGTH (inside ≈ pure layer, far
//      outside ≈ base);
//   4. blend distance softens the ramp (edge point sits between);
//   5. variation rides the record + the shared uniform;
//   6. the uniform wiring + spine scale match the doc (sPerV/width/tileM);
//   7. the ROAD TEXTURES panel rows add / commit / remove through the DOM;
//   8. doc `roadLayers` round-trip preserves every control;
//   9. drift guard: every doc swap re-mirrors the road uniforms;
//   10. the catalogue carries the scanned entries and their maps load;
//   11. evidence: s30-road-textures.jpeg.
// Observability: editor hooks roadLayers / addRoadLayer / setRoadLayer /
// removeRoadLayer / roadCatalog / roadMapLoaded / roadUniformCount /
// roadUniforms (plus the S24 terrainPixelProbes rig).
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, '..', 'evidence', 'editmode');
mkdirSync(EVIDENCE, { recursive: true });

const lum = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

/** Node-side scan-settle poll: SwiftShader decodes the 512² tiles in seconds
 *  (the S24 measurement), and the in-page async-loop variant proved flaky
 *  under the harness — short synchronous evaluates from here instead. */
const pollRoadMaps = async (page, id) => {
  for (let i = 0; i < 40; i++) {
    const m = await page.evaluate((x) => window.__outrun.editor.roadMapLoaded(x), id);
    if (m.albedo && m.nr) return m;
    await sleep(500);
  }
  return page.evaluate((x) => window.__outrun.editor.roadMapLoaded(x), id);
};

const { browser, page, errors } = await launch();
try {
  await setMark(page);
  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (entered) {
    // Settle: the chunk queue keeps refining for a few seconds after entry
    // (the S24 measurement — 4 s puts the probe noise floor ≈ 0.001).
    await sleep(4000);
    // The edit fleet drives the lanes — hide it for the pixel legs.
    await page.evaluate(() => window.__outrun.editor.setTrafficVisible(false));

    // ── Probe point: the spawn sample, offset into the clean marking strip. ──
    const pick = await page.evaluate(() => {
      const ou = window.__outrun;
      const s = ou.spine.samples;
      const sm = s[ou.spine.def.spawnIndex];
      const lat = ou.spine.def.roadWidth / 4 + 0.75;
      return {
        p: [sm.x + sm.sx * lat, sm.z + sm.sz * lat],
        s: sm.s,
        W: ou.spine.def.roadWidth,
        len: ou.spine.length,
      };
    });
    const P = pick.p;
    const sP = pick.s;
    const probe = () => page.evaluate((p) => window.__outrun.editor.terrainPixelProbe(p), P);

    // ── 1. Boot carries no road layers. ─────────────────────────────────────
    const layers0 = await page.evaluate(() => window.__outrun.editor.roadLayers());
    const uCount0 = await page.evaluate(() => window.__outrun.editor.roadUniformCount());
    assert(layers0.length === 0 && uCount0 === 0,
      `boot has no road layers (doc ${layers0.length}, uniforms ${uCount0})`);
    const base = await probe();
    assert(base.r + base.g + base.b > 0, `base strip probes (${base.r},${base.g},${base.b})`);

    // ── 2. A full-opacity layer reads as its pure albedo (bright > dark). ───
    // Snow 02 (scan, sRGB lum ≈ 0.67) over the wet base must read clearly
    // brighter than Wet Asphalt (procedural, ≈ 0.23) — both at w = 1 the mix
    // replaces the base strip entirely, so the ordering is artifact-proof.
    const cat = await page.evaluate(() => window.__outrun.editor.roadCatalog());
    assert(cat.length >= 12, `road catalogue reachable (${cat.length} entries)`);
    const scanned = cat.filter((c) => c.src);
    assert(scanned.length >= 6, `catalogue carries the scanned entries (${scanned.length})`);
    const id1 = await page.evaluate(() => window.__outrun.editor.addRoadLayer({
      texture: 'road:snow_02', opacity: 1, sLow: -60, sHigh: 60,
      variation: 0, blend: 1,
    }));
    assert(id1 >= 0, `addRoadLayer returned an index (${id1})`);
    // The layer's first use populates the texture cache — poll until the
    // scan decodes before the first pixel read.
    const snowMaps = await pollRoadMaps(page, 'road:snow_02');
    assert(snowMaps.albedo && snowMaps.nr,
      `road:snow_02 albedo + packed NR settle (${JSON.stringify(snowMaps)})`);
    await sleep(2500);
    const lumSnow = lum(await probe());
    await page.evaluate(() => window.__outrun.editor.setRoadLayer(0, { texture: 'road:wet' }));
    await sleep(2500);
    const lumWet = lum(await probe());
    assert(lumSnow > lumWet + 0.05,
      `full-opacity layers read as their albedo (snow ${lumSnow.toFixed(3)} > wet ${lumWet.toFixed(3)})`);
    await page.evaluate(() => window.__outrun.editor.setRoadLayer(0, { texture: 'road:snow_02' }));
    await sleep(1200);

    // ── 3. The band clamps along the ARC LENGTH. ────────────────────────────
    // Inside the band (±60 m around sP) the probe ≈ the pure-layer read;
    // move the band 300 m down-track and the point falls back to base.
    const near = lum(await probe());
    assert(Math.abs(near - lumSnow) < 0.03,
      `in-band probe ≈ the pure layer (lum ${near.toFixed(3)} ≈ ${lumSnow.toFixed(3)})`);
    await page.evaluate((s) => window.__outrun.editor.setRoadLayer(0, {
      sLow: s + 300, sHigh: s + 360,
    }), sP);
    await sleep(2500);
    const far = lum(await probe());
    assert(Math.abs(far - lum(base)) < 0.02,
      `the band clamps outside its arc range (lum ${far.toFixed(3)} ≈ base ${lum(base).toFixed(3)})`);
    await page.evaluate((s) => window.__outrun.editor.setRoadLayer(0, {
      sLow: s - 60, sHigh: s + 60,
    }), sP);
    await sleep(1200);

    // ── 4. Blend distance softens the ramp. ─────────────────────────────────
    // The band sits 3-5 m BELOW sP (up-track): the point is just past the
    // upper edge, so a tight blend (0.5 m) leaves it at base while a soft
    // blend (8 m) reaches it partway toward the layer (edge weight ≈ 0.68).
    await page.evaluate((s) => window.__outrun.editor.setRoadLayer(0, {
      sLow: s - 5, sHigh: s - 3, variation: 0, blend: 0.5,
    }), sP);
    await sleep(2500);
    const tight = lum(await probe());
    await page.evaluate(() => window.__outrun.editor.setRoadLayer(0, { blend: 8 }));
    await sleep(2500);
    const soft = lum(await probe());
    assert(Math.abs(tight - lum(base)) < Math.abs(soft - lum(base)) + 1e-4,
      `blend distance softens the ramp (edge lum tight ${tight.toFixed(4)} vs soft ${soft.toFixed(4)}, base ${lum(base).toFixed(4)})`);

    // ── 5. Variation rides the record + the uniform (structural leg). ───────
    await page.evaluate(() => window.__outrun.editor.setRoadLayer(0, {
      variation: 1, sLow: -60, sHigh: 60, blend: 1,
    }));
    await sleep(800);
    const varCheck = await page.evaluate(() => {
      const e = window.__outrun.editor;
      return { doc: e.roadLayers()[0].variation, uniform: e.roadUniforms().a[0][3] };
    });
    assert(varCheck.doc === 1 && varCheck.uniform === 1,
      `variation rides the record + the shared uniform (doc ${varCheck.doc}, uniform ${varCheck.uniform})`);
    await page.evaluate(() => window.__outrun.editor.setRoadLayer(0, { variation: 0 }));
    await sleep(400);

    // ── 6. The uniform wiring + the spine scale match the doc. ──────────────
    const wire = await page.evaluate(() => {
      const e = window.__outrun.editor;
      const u = e.roadUniforms();
      const l = e.roadLayers()[0];
      const tileCount = Math.max(1, Math.round(window.__outrun.spine.length / 24));
      return { u, l, tileCount, len: window.__outrun.spine.length, W: window.__outrun.spine.def.roadWidth };
    });
    const { u, l } = wire;
    assert(u.count === 1, `uniform count mirrors the doc (${u.count})`);
    assert(Math.abs(u.a[0][0] - l.opacity) < 1e-6 && Math.abs(u.a[0][1] - l.sLow) < 1e-6
      && Math.abs(u.a[0][2] - l.sHigh) < 1e-6 && Math.abs(u.a[0][3] - l.variation) < 1e-6,
      `a-vec4 carries opacity/sLow/sHigh/variation (${JSON.stringify(u.a[0])})`);
    assert(Math.abs(u.b[0][0] - l.blend) < 1e-6 && u.b[0][2] === 1,
      `b-vec4 carries blend + the packed-NR G flip (${JSON.stringify(u.b[0])})`);
    assert(Math.abs(u.sPerV - wire.len / wire.tileCount) < 1e-6,
      `sPerV = length / tileCount (${u.sPerV} vs ${wire.len / wire.tileCount})`);
    assert(Math.abs(u.width - wire.W) < 1e-6 && u.tileM === 6,
      `width + tile scale mirror the def (${u.width} vs ${wire.W}, tileM ${u.tileM})`);

    // ── 7. The ROAD TEXTURES panel rows add / commit / remove through the DOM. ──
    const ui = await page.evaluate(() => {
      const e = window.__outrun.editor;
      const sec = document.querySelector('[data-panel="track"] [data-section="roads"]');
      const out = { sec: !!sec };
      if (!sec) return out;
      sec.querySelector('[data-road-add]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      const rows = sec.querySelectorAll('[data-road-layer]');
      out.rows = rows.length;
      const row = sec.querySelector('[data-road-layer="1"]');
      out.controls = row ? [...row.querySelectorAll('[data-road]')].map((el) => el.getAttribute('data-road')) : [];
      out.options = row ? row.querySelector('[data-road="texture"]').options.length : 0;
      // Goal batch 3: Start/End speak percent of the spine length — a 50%
      // commit here must land half the spine (in metres) in the doc.
      const hi = row.querySelector('[data-road="sHigh"]');
      const spineLen = window.__outrun.spine.length;
      hi.value = '50';
      hi.dispatchEvent(new Event('change', { bubbles: true }));
      out.docHigh = e.roadLayers()[1] ? e.roadLayers()[1].sHigh : -1;
      out.expectHigh = Math.round(0.5 * spineLen * 100) / 100;
      row.querySelector('[data-road-remove]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      out.rowsAfter = sec.querySelectorAll('[data-road-layer]').length;
      out.docAfter = e.roadLayers().length;
      return out;
    });
    assert(ui.sec && ui.rows === 2,
      `the Add button builds a row per layer (${ui.rows} rows, section ${ui.sec})`);
    assert(JSON.stringify(ui.controls) === JSON.stringify(['texture', 'opacity', 'sLow', 'sHigh', 'variation', 'blend', 'mask', 'maskScale', 'maskOpacity'])
      && ui.options >= 12,
      `the row carries every control + the catalogue incl. the goal-batch-5 mask trio (${JSON.stringify(ui.controls)}, ${ui.options} options)`);
    assert(Math.abs(ui.docHigh - ui.expectHigh) < 0.01,
      `the sHigh% commit lands in the doc as metres (${ui.docHigh} ≈ ${ui.expectHigh} = 50% of the spine)`);
    assert(ui.rowsAfter === 1 && ui.docAfter === 1,
      `Remove drops the row + the record (${ui.rowsAfter} rows, ${ui.docAfter} layers)`);

    // ── 8. Doc round-trip preserves every control. ──────────────────────────
    await page.evaluate(() => window.__outrun.editor.addRoadLayer({
      texture: 'road:hex_concrete', opacity: 0.6, sLow: 100, sHigh: 260,
      variation: 0.3, blend: 4,
    }));
    await sleep(800);
    const before = await page.evaluate(() => window.__outrun.editor.roadLayers());
    await page.evaluate(() => window.__outrun.editor.saveDoc());
    await page.evaluate(() => window.__outrun.exitEdit());
    await waitFor(page, () => window.__outrun.mode === 'title', 'exitEdit → title');
    await page.evaluate(() => window.__outrun.enterEdit());
    await waitFor(page, () => window.__outrun.mode === 'edit', 're-enter edit');
    await sleep(1500);
    const after = await page.evaluate(() => window.__outrun.editor.roadLayers());
    assert(JSON.stringify(after) === JSON.stringify(before),
      'roadLayers survive the doc round-trip control-for-control');

    // ── 9. Drift guard: every doc swap re-mirrors the road uniforms. ────────
    // Same contract as the terrain kit's leg 10: add / Revert / New /
    // selectMap must all leave roadUniformCount() == roadLayers().length.
    const trackId = await page.evaluate(() => window.__outrun.spine.def.id);
    await page.evaluate(() => {
      // eslint-disable-next-line no-undef
      HTMLAnchorElement.prototype.click = function stub() { void this; };
      document.querySelector('[data-file-save]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await sleep(400);
    const drift = await page.evaluate((tid) => {
      const e = window.__outrun.editor;
      const out = {};
      e.addRoadLayer({}); // doc: 3 layers, uniforms mirrored by the add path
      out.afterAdd = e.roadUniformCount();
      document.querySelector('[data-file-revert]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      out.afterRevert = e.roadUniformCount(); // must drop back to the saved 2
      out.revertDoc = e.roadLayers().length;
      e.newMap();
      out.afterNew = e.roadUniformCount(); // starter carries none: must clear
      out.newDoc = e.roadLayers().length;
      e.selectMap(tid); // resume own slot: the saved doc's 2 layers must ride
      out.afterSelect = e.roadUniformCount();
      out.selectDoc = e.roadLayers().length;
      return out;
    }, trackId);
    assert(drift.afterAdd === 3 && drift.afterRevert === 2 && drift.revertDoc === 2,
      `Revert re-mirrors the restored doc's road layers (add=${drift.afterAdd}, revert=${drift.afterRevert}, doc=${drift.revertDoc})`);
    assert(drift.afterNew === 0 && drift.newDoc === 0,
      `New clears the road uniforms to the starter's empty list (uniforms=${drift.afterNew}, doc=${drift.newDoc})`);
    assert(drift.afterSelect === 2 && drift.selectDoc === 2,
      `selectMap re-mirrors the resumed doc's road layers (uniforms=${drift.afterSelect}, doc=${drift.selectDoc})`);

    // ── 10. The scanned entries load their real maps. ───────────────────────
    const asphaltId = await page.evaluate(() => window.__outrun.editor.addRoadLayer({
      texture: 'road:asphalt_02', opacity: 1, sLow: -500, sHigh: 500,
    }));
    const maps = await pollRoadMaps(page, 'road:asphalt_02');
    assert(maps.albedo && maps.nr,
      `scanned albedo + packed NR load (${JSON.stringify(maps)})`);
    const nflip = await page.evaluate(() => {
      const u = window.__outrun.editor.roadUniforms();
      return { a2: u.b[2][2], hex: u.b[1][2] };
    });
    assert(nflip.a2 === 0 && nflip.hex === 1,
      `the G-flip flag rides per entry (asphalt_02 ${nflip.a2}, hex_concrete ${nflip.hex})`);
    await page.evaluate((i) => window.__outrun.editor.removeRoadLayer(i), asphaltId);
    await sleep(400);

    // ── 11. Evidence shot: stage a visible layer, then shoot. ───────────────
    await page.evaluate((s) => window.__outrun.editor.setRoadLayer(0, {
      texture: 'road:hex_concrete', opacity: 1, sLow: s - 80, sHigh: s + 80,
      variation: 0, blend: 2,
    }), sP);
    await sleep(1500);
    await page.screenshot({ path: join(EVIDENCE, 's30-road-textures.jpeg'), type: 'jpeg', quality: 85 });
    console.log('  shot evidence/editmode/s30-road-textures.jpeg');
  }

  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S26 road texture layers');
