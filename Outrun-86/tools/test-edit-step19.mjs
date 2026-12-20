// S19 standalone test — road-to-ground: grading + viaduct (D3).
// Run: node tools/test-edit-step19.mjs (dev server on :5199).
// DRAFT (2026-12-17): contract-level; revise hook names/poses at
// implementation time (camera pose setter existence unconfirmed).
// Contracts (plan §S19, GOAL BATCH 7 rework):
//   1. gap 0 (default) is inert — road geometry hash unchanged;
//   2. gap 0.2 → terrain invariant (the grading pull is GONE — it trenched
//      the corridor under the y = −1 skirt disc, the operator's white/grey
//      layer) + the gap lifts the road frame (roadLift mirror);
//   3. gap 2.0 → viaduct: pillars exist at spacing ± tolerance, deck
//      clearance > 0 over the NATURAL terrain (the deck rides the lift);
//   4. buried viaduct still generates (census > 0 under raised relief);
//   5. real-mouse evidence shots: s19-viaduct.jpeg + s19-embankment.jpeg.
// Observability: setGroundGap / groundGap / pillarCensus / deckClearance /
// roadGeometryHash + the S17 hooks (applyTerrainPreset / terrainHeights).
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
    // Field mode first: the city def's terrainAmp 0 flattens the STRIP
    // relief to zero, so the grading/viaduct legs (graded band vs natural
    // field, pillars seated on terrain) need the field knobs' relief. The
    // road-geometry hash is mode-independent, so leg 1 is unaffected.
    await page.evaluate(() => window.__outrun.editor.setTerrainMode('field'));
    await sleep(2000);
    // ── 1. Default gap is inert: the road geometry hash holds. ─────────────
    const gap0 = await page.evaluate(() => window.__outrun.editor.groundGap());
    assert(gap0 === 0, `boot gap is 0 (got ${gap0})`);
    const hash0 = await page.evaluate(() => window.__outrun.editor.roadGeometryHash());
    await page.evaluate(() => window.__outrun.editor.setGroundGap(0));
    await sleep(2500); // knob release rebuilds the world
    const hash1 = await page.evaluate(() => window.__outrun.editor.roadGeometryHash());
    assert(hash1 === hash0, 'gap 0 leaves the road geometry unchanged (hash equal)');

    // Relief for the grading legs: hills preset (S17) so "near road" vs
    // "natural field" is distinguishable.
    await page.evaluate(() => window.__outrun.editor.applyTerrainPreset('hills'));
    await sleep(1500);

    // ── 2. Terrain invariant + road lift (goal batch 7 rework). ────────────
    // The old grading pull is GONE: terrain near the road holds EXACTLY
    // (the trench + the y = −1 skirt-disc white sheet can't form), and the
    // gap is the road-frame lift (roadLift mirrors it).
    const base = await page.evaluate(() => {
      const ou = window.__outrun;
      const s = ou.spine.samples[ou.spine.def.spawnIndex];
      const near = [];
      for (const lat of [-18, -14, 14, 18]) near.push([s.x + s.sx * lat, s.z + s.sz * lat]);
      const far = [];
      for (const lat of [-80, 80]) far.push([s.x + s.sx * lat, s.z + s.sz * lat]);
      return { near: ou.editor.terrainHeights(near), farH: ou.editor.terrainHeights(far) };
    });
    await page.evaluate(() => window.__outrun.editor.setGroundGap(0.2));
    await sleep(2500);
    const grade = await page.evaluate(() => {
      const ou = window.__outrun;
      const s = ou.spine.samples[ou.spine.def.spawnIndex];
      const pts = [];
      for (const lat of [-18, -14, 14, 18]) pts.push([s.x + s.sx * lat, s.z + s.sz * lat]);
      const near = ou.editor.terrainHeights(pts);
      // natural field far out (the hills preset relief must survive)
      const far = [];
      for (const lat of [-80, 80]) far.push([s.x + s.sx * lat, s.z + s.sz * lat]);
      const farH = ou.editor.terrainHeights(far);
      return { near, farH, lift: ou.editor.roadLift() };
    });
    const maxDev = Math.max(...grade.near.map((h, i) => Math.abs(h - base.near[i])));
    assert(maxDev < 1e-6,
      `terrain is gap-invariant near the road (max dev ${maxDev.toExponential(1)} m)`);
    assert(Math.abs(grade.lift - 0.2) < 1e-9,
      `the gap lifts the road frame (roadLift ${grade.lift} at gap 0.2)`);
    assert(grade.farH.some((v) => Math.abs(v) > 0.5),
      `the natural field survives (far ${grade.farH.map((v) => v.toFixed(1)).join('/')})`);

    // ── 3. Viaduct: gap 2.0 → pillars at spacing, deck clearance > 0. ──────
    await page.evaluate(() => window.__outrun.editor.setGroundGap(2.0));
    await sleep(2500);
    const viad = await page.evaluate(() => {
      const ou = window.__outrun;
      const census = ou.editor.pillarCensus();
      return { census, clearance: ou.editor.deckClearance() };
    });
    assert(viad.census.count > 0, `viaduct generates pillars (count ${viad.census.count})`);
    const sp = viad.census.spacings;
    if (sp.length >= 2) {
      const mean = sp.reduce((a, b) => a + b, 0) / sp.length;
      const knob = viad.census.spacingKnob;
      assert(Math.abs(mean - knob) <= 2 && sp.every((d) => Math.abs(d - knob) <= 3),
        `pillars sit at spacing ± tolerance (mean ${mean.toFixed(1)} m, knob ${knob})`);
    }
    assert(viad.clearance > 0.3, `deck clearance over terrain > 0 (min ${viad.clearance.toFixed(2)} m)`);

    // ── 4. Buried viaduct still generates (always-generate rule). ──────────
    await page.evaluate(() => window.__outrun.editor.applyTerrainPreset('alpine'));
    await sleep(2000);
    const buried = await page.evaluate(() => window.__outrun.editor.pillarCensus().count);
    assert(buried > 0, `buried viaduct still generates (census ${buried})`);

    // ── 5. Evidence shots. Three framing lessons from S18/S19: at the entry
    // pose the feature is sub-pixel; from ABOVE the deck the centre-line
    // pillars hide under the slab; across the deck the slab reads as a wall
    // and the city props (trees >=16 m, buildings >=24.5 m lateral) clutter
    // the shoulder. Viaduct: stand UNDER the deck (lat -5, below the
    // soffit) and look ALONG the tangent — the pillar row recedes at the
    // spacing knob, soffit overhead, the far end opening frames the city.
    // GOAL BATCH 7: the "embankment" shot is now the threshold lift — gap
    // 0.5 raises the ribbon slightly over the NATURAL corridor (no grading
    // pull, no viaduct under the threshold); the high vantage still reads
    // the lifted road against the block ground around it.
    const pose = (lat, y, yawDeg, pitch) => page.evaluate(([la, yy, yw, pp]) => {
      const s = window.__outrun.spine.samples[window.__outrun.spine.def.spawnIndex];
      window.__outrun.editor.setCamPose([s.x + s.sx * la, yy, s.z + s.sz * la], yw, pp);
    }, [lat, y, yawDeg, pitch]);
    const yaws = await page.evaluate(() => {
      const s = window.__outrun.spine.samples[window.__outrun.spine.def.spawnIndex];
      return {
        along: (Math.atan2(-s.tx, -s.tz) * 180) / Math.PI,   // forward = +tangent
        across: (Math.atan2(-s.sx, -s.sz) * 180) / Math.PI,  // forward = +side
      };
    });
    await page.evaluate(() => window.__outrun.editor.applyTerrainPreset('hills'));
    await page.evaluate(() => window.__outrun.editor.setGroundGap(3.0));
    await sleep(2500);
    await pose(-5, -1.8, yaws.along, -6);
    await sleep(600);
    await page.screenshot({ path: join(EVIDENCE, 's19-viaduct.jpeg'), type: 'jpeg', quality: 85 });
    console.log('  shot evidence/editmode/s19-viaduct.jpeg');
    await page.evaluate(() => window.__outrun.editor.setGroundGap(0.5));
    await sleep(2500);
    // City blocks walled by the skyline to the terrain edge, so a raking
    // earthwork view has no open ground on this map: the honest vantage is
    // above the corridor looking down the tangent — the threshold-lifted
    // ribbon (gap 0.5, no viaduct) reads against the textured block ground
    // (trees, pads, undulation) around it.
    await pose(-20, 26, yaws.along, 30);
    await sleep(600);
    await page.screenshot({ path: join(EVIDENCE, 's19-embankment.jpeg'), type: 'jpeg', quality: 85 });
    console.log('  shot evidence/editmode/s19-embankment.jpeg');

    // ── 6. The TRACK panel's ground-gap slider drives the same writer. ──
    // The viaduct was probe/doc-only until the knob landed: the slider is
    // the user-facing path (release commit → applyGroundGap → rebuild).
    // S26: the row moved from TERRAIN to TRACK — the selector is global.
    const ui = await page.evaluate(async () => {
      const el = document.querySelector('[data-tp-gap]');
      if (!el) return { ok: false, gap: -1, count: -1 };
      el.value = '1.4';
      el.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 800)); // rebuild + census
      return {
        ok: true,
        gap: window.__outrun.editor.groundGap(),
        count: window.__outrun.editor.pillarCensus().count,
      };
    });
    assert(ui.ok && Math.abs(ui.gap - 1.4) < 1e-6 && ui.count > 0,
      `the panel slider writes the gap and raises pillars (gap ${ui.gap}, pillars ${ui.count})`);
    await page.evaluate(() => window.__outrun.editor.setGroundGap(0)); // leave clean

    // ── 7. S26: the viaduct variation rows — deck/pillar styles + spacing. ──
    // Each TRACK row writes the doc (applyViaductPatch) → mirror → rebuild;
    // the census spacing + live opts follow, and the doc round-trip keeps
    // the choices (save → exit → re-enter mirrors them back).
    const vd = await page.evaluate(async () => {
      // pillars need the gap: lift the road first, then drive the rows.
      window.__outrun.editor.setGroundGap(1.8);
      await new Promise((r) => setTimeout(r, 600));
      const styleSel = document.querySelector('[data-vd="style"]');
      const pillarSel = document.querySelector('[data-vd="pillar"]');
      const spacing = document.querySelector('[data-vd="spacing"]');
      if (!styleSel || !pillarSel || !spacing) return { ok: false };
      spacing.value = '40';
      spacing.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 800));
      const c1 = window.__outrun.editor.pillarCensus();
      styleSel.value = 'girder';
      styleSel.dispatchEvent(new Event('change', { bubbles: true }));
      pillarSel.value = 'round';
      pillarSel.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 800));
      const opts = window.__outrun.editor.viaductOpts();
      const c2 = window.__outrun.editor.pillarCensus();
      // doc round-trip: save → exit → re-enter; the mirror must restore.
      window.__outrun.editor.saveDoc();
      window.__outrun.exitEdit();
      for (let i = 0; i < 60 && window.__outrun.mode !== 'title'; i++) {
        await new Promise((r) => setTimeout(r, 100));
      }
      window.__outrun.enterEdit();
      for (let i = 0; i < 100 && window.__outrun.mode !== 'edit'; i++) {
        await new Promise((r) => setTimeout(r, 100));
      }
      await new Promise((r) => setTimeout(r, 1200));
      const opts2 = window.__outrun.editor.viaductOpts();
      const c3 = window.__outrun.editor.pillarCensus();
      // leave clean: defaults back, and re-save so the slot isn't left lifted.
      window.__outrun.editor.setViaductOpts({ style: 'slab', pillar: 'box', spacing: 24 });
      window.__outrun.editor.setGroundGap(0);
      window.__outrun.editor.saveDoc();
      return {
        ok: true, spacingKnob: c1.spacingKnob, mean: c1.spacings.length
          ? c1.spacings.reduce((a, b) => a + b, 0) / c1.spacings.length : -1,
        opts, opts2, count2: c2.count, count3: c3.count,
      };
    });
    assert(vd.ok && vd.spacingKnob === 40 && Math.abs(vd.mean - 40) < 2,
      `the spacing row drives the census (knob ${vd.spacingKnob}, mean ${vd.mean?.toFixed(1)} m)`);
    assert(vd.opts.style === 'girder' && vd.opts.pillar === 'round',
      `the style rows write the live options (${JSON.stringify(vd.opts)})`);
    assert(vd.opts2.style === 'girder' && vd.opts2.pillar === 'round' && vd.opts2.spacing === 40,
      `the doc round-trip keeps the viaduct choices (${JSON.stringify(vd.opts2)})`);
    assert(vd.count2 > 0 && vd.count3 > 0,
      `pillars still generate under the new styles (girder ${vd.count2}, round ${vd.count3})`);
  }

  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S19 road-to-ground grading + viaduct');