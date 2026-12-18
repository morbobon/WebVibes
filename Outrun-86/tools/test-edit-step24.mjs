// S24 standalone test — terrain texture layers (D13).
// Run: node tools/test-edit-step24.mjs (dev server on :5199).
// Revised at implementation (2026-12-17) — the probe geometry is pinned to
// the shipped rig:
//   * terrainPixelProbe(x, z) re-aims a temporary camera straight down at
//     the point (24 m up, 6 m back so lookAt stays non-degenerate), hides
//     the occluder view layers, renders the normal composer chain and reads
//     a 5×5 patch back in the same task (display-referred: tone-mapped,
//     sRGB — the plan's "sampled diffuse colour"), then restores everything.
//     The probe guarantees the point's chunk exists (ring re-index + update)
//     and leaves no trace (the edit frame loop re-centres the ring).
//   * Probe point P: the test scans candidate points around spawn (both
//     sides, 12-60 m lateral) and picks the HIGHEST — the hydrology leg
//     needs a point clearly above the y = 0 datum (the mask hides above it;
//     city's elev field puts the best candidate ≈ 0.8 m+ up).
//   * Variation leg: the sweep runs along the spawn tangent (the city's
//     terrain is flat — a lateral sweep would drift out of the band on the
//     bank); band ±3 m around P's height, so variation 0 reads the layer
//     everywhere (uniform) while variation 0.8 wobbles the edges ±4.8 m and
//     flips neighbouring points in/out (variance rises).
//   * Blend leg: the band sits 3-5 m BELOW P — the point is just past the
//     upper edge, so a tight blend (0.5 m) leaves it at base while a soft
//     blend (8 m) reaches it partway toward the layer.
// Contracts (plan §S24; S26h H1: boot docs ride a seeded layer set, so the
// base reference is the SEEDED ground and every leg stays relative to it):
//   1. seeded layer list = base tint (probe colour reference);
//   2. a full-opacity full-band layer shifts the tint toward the texture;
//   3. band low/high clamp opacity outside the range (≈ base);
//   4. variation modulates the band edges (sweep variance rises);
//   5. blend distance softens the ramp (edge point sits between);
//   6. hydrology mask gates alpha above the datum (≈ base);
//   7. removing a layer restores the base;
//   8. doc `textureLayers` round-trip preserves every control;
//   9. evidence: s24-texture-layers.jpeg.
// Observability: editor hooks textureLayers / addTextureLayer /
// removeTextureLayer / setTextureLayer / textureCatalog / terrainPixelProbe /
// terrainPixelProbes (plural: a batch of probe points, one rig pass each).
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, '..', 'evidence', 'editmode');
mkdirSync(EVIDENCE, { recursive: true });

const lum = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
const variance = (cs) => {
  const l = cs.map(lum);
  const m = l.reduce((a, b) => a + b, 0) / l.length;
  return l.reduce((a, b) => a + (b - m) * (b - m), 0) / l.length;
};

const { browser, page, errors } = await launch();
try {
  await setMark(page);
  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (entered) {
    // Settle: the chunk queue keeps refining for a few seconds after entry —
    // a probe before it lands reads a DRIFTING base (measured: the base hue
    // moves until ~4 s). 4 s makes the probe noise floor ≈ 0.001.
    await sleep(4000);
    // ── Probe point: the highest candidate around spawn (datum clearance). ──
    const pick = await page.evaluate(() => {
      const ou = window.__outrun;
      const s = ou.spine.samples;
      const si = ou.spine.def.spawnIndex;
      const offs = [12, 20, 30, 45, 60];
      const cands = [];
      for (let di = -12; di <= 12; di += 3) {
        const sm = s[((si + di) % s.length + s.length) % s.length];
        for (const o of offs) {
          for (const side of [1, -1]) {
            cands.push({
              p: [sm.x + side * sm.sx * o, sm.z + side * sm.sz * o],
              tx: sm.tx, tz: sm.tz,
            });
          }
        }
      }
      const hs = ou.editor.terrainHeights(cands.map((c) => c.p));
      let bi = 0;
      for (let i = 1; i < hs.length; i++) if (hs[i] > hs[bi]) bi = i;
      return { ...cands[bi], h: hs[bi] };
    });
    const P = pick.p;
    const hAt = pick.h;
    assert(hAt > 0.5,
      `probe point clears the datum (h = ${hAt.toFixed(2)} m > 0.5)`);
    const probe = () => page.evaluate((p) => window.__outrun.editor.terrainPixelProbe(p), P);

    // ── 1. Base tint with the seeded list. S26h (H1): boot docs now carry
    // the per-track default ground-texture set — the operator's "I still
    // don't see any textures on the terrain" WAS this empty start. The base
    // reference below is the seeded ground; every later leg stays relative
    // to it (add/remove cycles return to the same seed state). ─────────────
    const layers0 = await page.evaluate(() => window.__outrun.editor.textureLayers());
    assert(layers0.length > 0, `boot carries the seeded ground layers (got ${layers0.length})`);
    const seededBase = await probe();
    assert(seededBase.r + seededBase.g + seededBase.b > 0,
      `seeded tint probes (${seededBase.r},${seededBase.g},${seededBase.b})`);
    // S26k: TEX_LAYER_MAX is 2 now (the 16 texture-unit fragment budget —
    // terrainLayers.ts). Legs 2-7 need a free slot to add into, so strip the
    // seeded pair first and rebase every relative assertion on the bare
    // ground (the seed's own visible-paint proof lives in step41 leg 3).
    await page.evaluate(() => {
      const e = window.__outrun.editor;
      while (e.textureLayers().length > 0) e.removeTextureLayer(0);
    });
    await sleep(1500);
    const base = await probe();
    assert(base.r + base.g + base.b > 0, `base tint probes (${base.r},${base.g},${base.b})`);

    // ── 2. A full-opacity, full-band layer shifts the tint. ────────────────
    const cat = await page.evaluate(() => window.__outrun.editor.textureCatalog());
    assert(cat.length >= 2, `texture catalogue reachable (${cat.length} entries)`);
    // pick the DARKEST catalogue entry: the base room is a bright neutral
    // (sun 2.4 + hemi 0.8 → base lum ≈ 0.45+), so only a dark layer is
    // guaranteed a measurable shift — snow (lum ≈ 0.94) can't clear the
    // threshold against an already-bright base. Soil's display lum ≈ 0.21.
    const dark = cat.reduce((a, b) => (lum(b) < lum(a) ? b : a));
    const id1 = await page.evaluate(([tex, h]) => window.__outrun.editor.addTextureLayer({
      texture: tex, opacity: 1, bandLow: h - 50, bandHigh: h + 50,
      variation: 0, blend: 1, mask: 'none',
    }), [dark.id, hAt]);
    assert(id1 >= 0, `addTextureLayer returned an index (${id1})`);
    await sleep(2500); // let a few frames land (the uniforms are shared)
    const shifted = await probe();
    assert(Math.abs(lum(shifted) - lum(base)) > 0.02,
      `the layer replaces the base tint (lum ${lum(base).toFixed(3)} → ${lum(shifted).toFixed(3)})`);

    // ── 3. Band clamp: outside the band the layer is invisible. ────────────
    await page.evaluate(([i, h]) => window.__outrun.editor.setTextureLayer(i, {
      bandLow: h + 30, bandHigh: h + 60,
    }), [id1, hAt]);
    await sleep(2500);
    const clamped = await probe();
    assert(Math.abs(lum(clamped) - lum(base)) < 0.02,
      `band clamps opacity outside the range (lum ${lum(clamped).toFixed(3)} ≈ base ${lum(base).toFixed(3)})`);

    // ── 4. Variation modulates the band edges. ─────────────────────────────
    // Tangent sweep (the city terrain is flat — a lateral sweep drifts on
    // the bank): 13 points at 10 m steps (±60 m). The band sits 0.8 m BELOW
    // P's height (width 6 m): at variation 0 every point reads the layer
    // (uniform — variance = texel mottle only); at variation 1.0 the wobble
    // wanders ±full width (±6 m), so the low edge crosses the points' height
    // wherever the de-phased noise exceeds ~0.57 — neighbouring points flip
    // out and the variance jumps by orders of magnitude. tNoise is a pure
    // function of world position, so a flip lands in EVERY run (deterministic
    // leg, not a noise coin-flip — the old ±3 m centred band could never
    // flip: |wobble| < half-width kept every point inside).
    const sweepPts = [];
    for (let k = -6; k <= 6; k++) {
      sweepPts.push([P[0] + pick.tx * k * 10, P[1] + pick.tz * k * 10]);
    }
    await page.evaluate(([i, h]) => window.__outrun.editor.setTextureLayer(i, {
      bandLow: h - 0.8, bandHigh: h + 5.2, variation: 0, blend: 1,
    }), [id1, hAt]);
    await sleep(2500);
    const flatSweep = await page.evaluate((pts) => window.__outrun.editor.terrainPixelProbes(pts), sweepPts);
    await page.evaluate((i) => window.__outrun.editor.setTextureLayer(i, { variation: 1 }), id1);
    await sleep(2500);
    const varSweep = await page.evaluate((pts) => window.__outrun.editor.terrainPixelProbes(pts), sweepPts);
    const vFlat = variance(flatSweep);
    const vVar = variance(varSweep);
    assert(vVar > 1e-4 && vVar > vFlat * 10,
      `variation modulates the band edges (variance ${vFlat.toExponential(2)} → ${vVar.toExponential(2)})`);

    // ── 5. Blend distance softens the ramp. ────────────────────────────────
    // The band sits 3-5 m BELOW P: the point is just past the upper edge, so
    // a tight blend (0.5 m) leaves it at base while a soft blend (8 m)
    // reaches it partway toward the layer.
    await page.evaluate(([i, h]) => window.__outrun.editor.setTextureLayer(i, {
      bandLow: h - 5, bandHigh: h - 3, variation: 0, blend: 0.5,
    }), [id1, hAt]);
    await sleep(2500);
    const tight = lum(await probe());
    await page.evaluate((i) => window.__outrun.editor.setTextureLayer(i, { blend: 8 }), id1);
    await sleep(2500);
    const soft = lum(await probe());
    assert(Math.abs(tight - lum(base)) < Math.abs(soft - lum(base)) + 1e-4,
      `blend distance softens the ramp (edge lum tight ${tight.toFixed(4)} vs soft ${soft.toFixed(4)}, base ${lum(base).toFixed(4)})`);

    // ── 6. Hydrology mask gates alpha above the datum. ─────────────────────
    await page.evaluate((i) => window.__outrun.editor.setTextureLayer(i, {
      mask: 'hydrology', bandLow: -50, bandHigh: 50, blend: 2,
    }), id1);
    await sleep(2500);
    const masked = await probe(); // P clears the datum (h > 0.5) → the mask hides the layer
    assert(Math.abs(lum(masked) - lum(base)) < 0.03,
      `hydrology mask hides the layer above the datum (lum ${lum(masked).toFixed(3)})`);

    // ── 7. Remove restores the base. ───────────────────────────────────────
    await page.evaluate((i) => window.__outrun.editor.removeTextureLayer(i), id1);
    await sleep(2500);
    const restored = await probe();
    assert(Math.abs(lum(restored) - lum(base)) < 0.02,
      `removing the layer restores the base tint (lum ${lum(restored).toFixed(3)})`);

    // ── 8. Doc round-trip preserves every control. ─────────────────────────
    await page.evaluate(([tex, h]) => window.__outrun.editor.addTextureLayer({
      texture: tex, opacity: 0.6, bandLow: h - 20, bandHigh: h + 20,
      variation: 0.3, blend: 4, mask: 'noise',
    }), [dark.id, hAt]);
    await sleep(800);
    const before = await page.evaluate(() => window.__outrun.editor.textureLayers());
    await page.evaluate(() => window.__outrun.editor.saveDoc());
    await page.evaluate(() => window.__outrun.exitEdit());
    await waitFor(page, () => window.__outrun.mode === 'title', 'exitEdit → title');
    await page.evaluate(() => window.__outrun.enterEdit());
    await waitFor(page, () => window.__outrun.mode === 'edit', 're-enter edit');
    await sleep(1500);
    const after = await page.evaluate(() => window.__outrun.editor.textureLayers());
    assert(JSON.stringify(after) === JSON.stringify(before),
      'textureLayers survive the doc round-trip control-for-control');

    // ── 9. Evidence shot: stage a visible layer, then shoot. ───────────────
    await page.evaluate(([i, h]) => window.__outrun.editor.setTextureLayer(i, {
      opacity: 1, bandLow: h - 60, bandHigh: h + 60,
      variation: 0, blend: 2, mask: 'none',
    }), [0, hAt]);
    await sleep(1500);
    await page.screenshot({ path: join(EVIDENCE, 's24-texture-layers.jpeg'), type: 'jpeg', quality: 85 });
    console.log('  shot evidence/editmode/s24-texture-layers.jpeg');

    // ── 10. Drift guard: every doc swap re-mirrors the layer uniforms. ─────
    // selectMap / Revert / New used to swap editDoc WITHOUT
    // mirrorLayerUniforms(), so the shared uniforms kept the PREVIOUS doc's
    // layers — a resumed/restored/starter doc's texture layers silently never
    // reached the shader (operator report: "terrains no longer have
    // textures"). texUniformCount must equal textureLayers().length after
    // each swap.
    const trackId = await page.evaluate(() => window.__outrun.spine.def.id);
    // S26h (H1): every doc now carries a seeded ground-texture set, so the
    // drift legs compare against the RUNTIME doc length (N), not absolutes.
    const savedN = await page.evaluate(() => window.__outrun.editor.textureLayers().length);
    assert(savedN > 0, `the session doc carries layers to drift-test (N=${savedN})`);
    // Save the session first (slot + undo snapshot) so Revert and the resume
    // tier have something to restore. Headless has no download sink: stub it.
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
      e.addTextureLayer({}); // doc: N+1 layers, uniforms mirrored by the add path
      out.afterAdd = e.texUniformCount();
      document.querySelector('[data-file-revert]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      out.afterRevert = e.texUniformCount(); // must drop back to the saved N
      out.revertDoc = e.textureLayers().length;
      e.newMap();
      out.afterNew = e.texUniformCount(); // S26h (H1): the starter rides the generic seed
      out.newDoc = e.textureLayers().length;
      e.selectMap(tid); // resume own slot: the saved doc's N layers must ride
      out.afterSelect = e.texUniformCount();
      out.selectDoc = e.textureLayers().length;
      return out;
    }, trackId);
    assert(drift.afterAdd === savedN + 1 && drift.afterRevert === savedN
      && drift.revertDoc === savedN,
      `Revert re-mirrors the restored doc's layers (add=${drift.afterAdd} of ${savedN + 1}, revert=${drift.afterRevert}, doc=${drift.revertDoc})`);
    assert(drift.afterNew === drift.newDoc && drift.newDoc > 0,
      `New seeds the starter's generic layer set (uniforms=${drift.afterNew}, doc=${drift.newDoc})`);
    assert(drift.afterSelect === savedN && drift.selectDoc === savedN,
      `selectMap re-mirrors the resumed doc's layers (uniforms=${drift.afterSelect}, doc=${drift.selectDoc})`);

    // ── 11. Scanned catalogue entries carry real maps that load. ──────────
    // The catalog grew 14 real Poly Haven / ambientCG albedos (plus their
    // normal/rough tiles); the layer shader blends albedo + tangent normals
    // + roughness per layer. Structural leg: entries exist, a real layer
    // normalizes, and all three maps settle (image != null) after load.
    const real = cat.filter((c) => c.src);
    assert(real.length >= 14, `catalogue carries the scanned entries (${real.length})`);
    await page.evaluate(() => window.__outrun.editor.addTextureLayer({
      texture: 'ground:forest_floor', opacity: 1, bandLow: -500, bandHigh: 500,
    }));
    // SwiftShader decodes the 512² tiles slowly (seconds, not ms): poll
    // until settled instead of sleeping a fixed budget.
    const maps = await page.evaluate(async () => {
      const e = window.__outrun.editor;
      for (let i = 0; i < 40; i++) {
        const m = e.texMapLoaded('ground:forest_floor');
        if (m.albedo && m.normal && m.rough) return m;
        await new Promise((r) => setTimeout(r, 250));
      }
      return e.texMapLoaded('ground:forest_floor');
    });
    assert(maps.albedo && maps.normal && maps.rough,
      `scanned albedo/normal/rough all load (${JSON.stringify(maps)})`);

    // ── 12. The Perlin mask sliders: opacity blacks the mask out. ────────
    // maskOpacity 0 gains the mask alpha to black — the layer must go inert
    // (pixel-equal to the layer being absent at the probe point); the two
    // sliders clamp into the record through normalizeLayer.
    const ni = await page.evaluate(() => window.__outrun.editor.addTextureLayer({
      texture: 'ground:soil', opacity: 1, bandLow: -500, bandHigh: 500,
      mask: 'noise', maskScale: 0.25, maskOpacity: 1,
    }));
    await sleep(1200);
    await page.evaluate((i) => window.__outrun.editor.setTextureLayer(i, { maskOpacity: 0 }), ni);
    await sleep(1200);
    const mBlank = await probe();
    await page.evaluate((i) => window.__outrun.editor.removeTextureLayer(i), ni);
    await sleep(1200);
    const mOff = await probe();
    assert(Math.abs(lum(mBlank) - lum(mOff)) < 0.02,
      `mask opacity 0 leaves the layer inert (lum ${lum(mBlank).toFixed(3)} ≈ absent ${lum(mOff).toFixed(3)})`);
    const mClamp = await page.evaluate(() => {
      const e = window.__outrun.editor;
      e.setTextureLayer(0, { maskScale: 5, maskOpacity: -3 });
      const l = e.textureLayers()[0];
      return { s: l.maskScale, o: l.maskOpacity };
    });
    assert(mClamp.s === 1 && mClamp.o === 0,
      `the mask sliders clamp into the record (scale ${mClamp.s}, opacity ${mClamp.o})`);
  }

  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S24 terrain texture layers');