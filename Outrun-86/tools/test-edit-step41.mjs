// S26h auto-test — the terrain-texture fix (operator 2026-12-18: "fix
// textures on terrain — I still don't see any textures on the terrain").
// Two halves of the old bug:
//   • every doc started EMPTY (the starter carried no layers, legacy slots
//     predate the key) — now every doc seeds a biome default set
//     (defaultLayersFor: city paving+park patches, mountains grass+rock, …);
//   • the race/title mirror CLEARED the uniforms — now every world boundary
//     applies the track's doc layers (the S14 discipline: the runtime
//     renders what the map saved).
// Legs: boot count > 0; the TEXTURES panel lists the seed; a pixel probe
// proves the seed visibly paints the ground (remove → tint shifts back);
// the count survives the exit (title) AND the race world.
// Run: node tools/test-edit-step41.mjs (dev server on :5199).
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, '..', 'evidence', 'editmode');
mkdirSync(EVIDENCE, { recursive: true });

const lum = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

const { browser, page, errors } = await launch();
try {
  await setMark(page);

  // ── 1. Boot (title): the city doc seeds its ground layers. ──────────────
  const bootCount = await page.evaluate(() => window.__outrun.editor.texUniformCount());
  assert(bootCount > 0, `the title world already carries the seeded ground layers (count ${bootCount})`);

  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (entered) {
    // Settle: the chunk queue refines for a few seconds after entry — the
    // probe noise floor needs it (step24's discipline).
    await sleep(4000);

    // ── 2. The doc + the TEXTURES panel carry the seed. ───────────────────
    const panel = await page.evaluate(() => ({
      doc: window.__outrun.editor.textureLayers().length,
      rows: document.querySelectorAll('[data-panel="terrain"] [data-body="textures"] [data-tex="opacity"]').length,
      ids: window.__outrun.editor.textureLayers().map((l) => l.texture),
    }));
    assert(panel.doc > 0, `the session doc carries the seeded layers (${panel.doc}: ${panel.ids.join(', ')})`);
    assert(panel.rows === panel.doc,
      `the TEXTURES panel lists every seed layer (rows ${panel.rows} = doc ${panel.doc})`);

    // ── 3. Pixel proof: the seed VISIBLY paints the ground. Probe a point,
    //       strip the layers, probe again — the tint must shift. ───────────
    const pick = await page.evaluate(() => {
      const ou = window.__outrun;
      const s = ou.spine.samples;
      const si = ou.spine.def.spawnIndex;
      const sm = s[si];
      // A lateral candidate 30 m off the ribbon, on the terrain strip.
      return [sm.x + sm.sx * 30, sm.z + sm.sz * 30];
    });
    const probeA = await page.evaluate((p) => window.__outrun.editor.terrainPixelProbe(p), pick);
    await page.screenshot({ path: join(EVIDENCE, 's41-terrain-textures.jpeg'), type: 'jpeg', quality: 85 });
    console.log('  shot evidence/editmode/s41-terrain-textures.jpeg');
    await page.evaluate(() => {
      const e = window.__outrun.editor;
      while (e.textureLayers().length > 0) e.removeTextureLayer(0);
    });
    await sleep(1500);
    const probeB = await page.evaluate((p) => window.__outrun.editor.terrainPixelProbe(p), pick);
    const stripped = await page.evaluate(() => window.__outrun.editor.texUniformCount());
    assert(stripped === 0, `the strip clears the uniforms (count ${stripped})`);
    const dLum = Math.abs(lum(probeA) - lum(probeB));
    assert(dLum > 0.015,
      `the seeded layers visibly paint the ground (lum ${lum(probeA).toFixed(3)} seeded → ${lum(probeB).toFixed(3)} stripped, Δ ${dLum.toFixed(3)})`);

    // ── 4. Exit → title: the mirror keeps the doc's layers (the old
    //       "title/race read empty" clear is gone). ─────────────────────────
    await page.evaluate(() => window.__outrun.exitEdit());
    const titled = await waitFor(page, () => window.__outrun.mode === 'title', 'exitEdit → title');
    await sleep(800);
    const titleCount = await page.evaluate(() => window.__outrun.editor.texUniformCount());
    // The strip above emptied the session doc in memory; the SLOT keeps its
    // bytes (no save ran), so the title mirror re-seeds from the slot/fresh
    // tier — either way the count is back above zero.
    assert(titled && titleCount > 0,
      `the title world re-reads the doc's layers (count ${titleCount})`);

    // ── 5. The race world carries them too (S14: the runtime renders what
    //       the map saved). ─────────────────────────────────────────────────
    await page.evaluate(() => window.__outrun.start('quickRace'));
    const racing = await waitFor(page,
      () => window.__outrun.mode === 'drive' && window.__outrun.race !== null,
      'quickRace → drive', 45000, 250);
    if (racing) {
      await sleep(1500);
      const raceCount = await page.evaluate(() => window.__outrun.editor.texUniformCount());
      assert(raceCount > 0, `the race world renders the seeded ground layers (count ${raceCount})`);
    }
  }

  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S26h terrain textures visible');
