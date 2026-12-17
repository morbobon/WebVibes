// S9 auto-test — Map panel: title/subtitle, graphics, map settings, terrain knobs.
// Build plan: docs/edit-mode-build-plan.md §S9. Run: node tools/test-edit-step9.mjs
// (dev server on :5199). The seven build-plan groups map to: (1) graphics
// defaults/setters/doc round-trip, (2) density rebuild (300 ms debounce),
// (3) type-group filter, (4) modes/weather stored in the doc, (5) terrain
// knobs + TRACKS pristine safety, (6) meta strings, (7) no pageerrors — plus
// panel-DOM sanity, the §3.19 reset button, and the s9-graphics evidence shot.
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const { browser, page, errors } = await launch();
try {
  await setMark(page);
  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (entered) {
    const fleetReady = await waitFor(page,
      () => window.__outrun.editor.trafficProbe().civilianCount > 0,
      'edit fleet spawned (civilianCount > 0)', 15000);

    if (fleetReady) {
      // ── 0. Panel DOM sanity: the four S9 sections are wired + synced. ─────
      const dom = await page.evaluate(() => {
        const q = (s) => document.querySelector(s);
        const title = q('[data-panel="map"] .edit-panel-title');
        return {
          titleInputs: document.querySelectorAll('[data-section="title"] input[type="text"]').length,
          gfxGroups: document.querySelectorAll('.edit-gfx-group').length,
          // S27 (D16): graphics keeps 11 controls; the Env slider moved to
          // SCENERY/ENV MAP (same data-gfx key).
          gfxControls: document.querySelectorAll('[data-panel="map"] [data-gfx]').length,
          envControls: document.querySelectorAll('[data-panel="scenery"] [data-gfx]').length,
          resetBtn: !!q('[data-map-gfx-reset]'),
          modeCbs: document.querySelectorAll('[data-ms-mode]').length,
          weatherCbs: document.querySelectorAll('[data-ms-weather]').length,
          typeCbs: document.querySelectorAll('[data-ms="typeAll"], [data-ms="typeCity"], [data-ms="typeRural"]').length,
          tpSliders: document.querySelectorAll('[data-tp]').length,
          readout: title?.nextElementSibling?.textContent ?? '',
          nameVal: q('[data-map="name"]')?.value ?? '',
          titleVal: q('[data-map="title"]')?.value ?? '',
          spawnMax: Number(q('[data-tp="spawnIndex"]')?.max ?? -1),
          samples: window.__outrun.spine.samples.length,
        };
      });
      assert(dom.titleInputs === 3, `TITLE: 3 textboxes (got ${dom.titleInputs})`);
      assert(dom.gfxGroups === 3 && dom.gfxControls === 11 && dom.resetBtn,
        `GRAPHICS: ${dom.gfxGroups} groups / ${dom.gfxControls} controls / reset ${dom.resetBtn}`);
      assert(dom.envControls === 1, `ENV MAP rides SCENERY with the Env control (got ${dom.envControls})`);
      assert(dom.modeCbs === 6 && dom.weatherCbs === 3 && dom.typeCbs === 3,
        `MAP SETTINGS: ${dom.modeCbs} modes / ${dom.weatherCbs} weather / ${dom.typeCbs} type cbs`);
      assert(dom.tpSliders === 7, `TERRAIN: 7 sliders (got ${dom.tpSliders})`);
      assert(/km · \d+ pts · \d+ samples/.test(dom.readout),
        `§3.19 readout: "${dom.readout}"`);
      assert(dom.nameVal === 'city' && dom.titleVal === 'CITY LIGHTS',
        `meta sync: name "${dom.nameVal}", title "${dom.titleVal}"`);
      assert(dom.spawnMax === dom.samples - 1,
        `spawn slider max = samples−1 (got ${dom.spawnMax} vs ${dom.samples - 1})`);

      // ── 1. Graphics (build-plan test 1): defaults, live setters, doc. ─────
      const g0 = await page.evaluate(() => window.__outrun.editor.getGraphics());
      assert(Math.abs(g0.exposure - 1.27) < 1e-9 && g0.ao === true &&
        Math.abs(g0.bloomStrength - 0.24) < 1e-9 && Math.abs(g0.ssr - 0.45) < 1e-9,
        `getGraphics defaults: exposure ${g0.exposure}, ao ${g0.ao}, bloom ${g0.bloomStrength}, ssr ${g0.ssr}`);
      await page.evaluate(() => window.__outrun.editor.setGraphics({ bloomStrength: 0.8 }));
      const bs = await page.evaluate(() => window.__outrun.kit.bloomPass.strength);
      assert(Math.abs(bs - 0.8) < 1e-9, `setGraphics({bloomStrength:0.8}) → kit.bloomPass.strength ${bs}`);
      await page.evaluate(() => window.__outrun.editor.setGraphics({ exposure: 1.0 }));
      const ex = await page.evaluate(() => window.__outrun.kit.renderer.toneMappingExposure);
      assert(Math.abs(ex - 1.0) < 1e-9, `setGraphics({exposure:1.0}) → toneMappingExposure ${ex}`);
      const g1 = await page.evaluate(() => window.__outrun.editor.getGraphics());
      assert(Math.abs(g1.bloomStrength - 0.8) < 1e-9 && Math.abs(g1.exposure - 1.0) < 1e-9,
        `getGraphics doc round-trip: bloom ${g1.bloomStrength}, exposure ${g1.exposure}`);
      const docGfx = await page.evaluate(() => JSON.parse(window.__outrun.editor.saveDoc()).graphics);
      assert(Math.abs(docGfx.bloomStrength - 0.8) < 1e-9 && Math.abs(docGfx.exposure - 1) < 1e-9,
        `saveDoc graphics mirror: bloom ${docGfx.bloomStrength}, exposure ${docGfx.exposure}`);
      const sliderSync = await page.evaluate(
        () => Number(document.querySelector('[data-gfx="bloomStrength"]').value));
      assert(Math.abs(sliderSync - 0.8) < 1e-9,
        `panel slider follows the hook patch (got ${sliderSync})`);

      // §3.19 reset-to-defaults button: doc + live + slider all return home.
      await page.evaluate(() => document.querySelector('[data-map-gfx-reset]').click());
      const g2 = await page.evaluate(() => ({
        doc: window.__outrun.editor.getGraphics().bloomStrength,
        live: window.__outrun.kit.bloomPass.strength,
        slider: Number(document.querySelector('[data-gfx="bloomStrength"]').value),
        exposure: window.__outrun.kit.renderer.toneMappingExposure,
      }));
      assert(Math.abs(g2.doc - 0.24) < 1e-9 && Math.abs(g2.live - 0.24) < 1e-9 &&
        Math.abs(g2.slider - 0.24) < 1e-9 && Math.abs(g2.exposure - 1.27) < 1e-9,
        `reset button: doc ${g2.doc}, live ${g2.live}, slider ${g2.slider}, exposure ${g2.exposure}`);

      // 📸 Evidence (build plan S9): bloom-boosted frame — the graphics path
      // reaches the composer (strength 1.2 vs the 0.24 default).
      await page.evaluate(() => {
        const s = window.__outrun.spine.samples[0];
        window.__outrun.editor.setCamPose([s.x, 60, s.z + 2], 0, 88);
        window.__outrun.editor.setGraphics({ bloomStrength: 1.2, exposure: 1.8 });
      });
      await sleep(2500); // swiftshader frames land slowly; let the frame settle
      await page.screenshot({
        path: 'evidence/editmode/s9-graphics.jpeg', type: 'jpeg', quality: 82,
      });
      console.log('  shot evidence/editmode/s9-graphics.jpeg');
      await page.evaluate(() => document.querySelector('[data-map-gfx-reset]').click());

      // ── 2. Density rebuild (build-plan test 2, §3.13 debounce path). ──────
      await page.evaluate(() => {
        window.__n0 = window.__outrun.editor.trafficProbe().civilianCount;
      });
      await page.evaluate(() => window.__outrun.editor.setMapSettings({ traffic: { density: 1 } }));
      const dens = await waitFor(page,
        () => window.__outrun.editor.trafficProbe().civilianCount !== window.__n0,
        'density 1: the fleet rebuilt to a different count', 15000);
      const n1 = await page.evaluate(() => window.__outrun.editor.trafficProbe().civilianCount);
      assert(dens && n1 === 100,
        `density 1 → ${n1} civvies (was ${await page.evaluate(() => window.__n0)}; 0.6 maps to 60)`);

      // ── 3. Type-group filter (build-plan test 3, §3.14). ──────────────────
      const preGroups = await page.evaluate(() => window.__outrun.editor.trafficProbe().groups);
      await page.evaluate(() => window.__outrun.editor.setMapSettings({ traffic: { types: ['city'] } }));
      const typed = await waitFor(page, () => {
        const g = window.__outrun.editor.trafficProbe().groups;
        return g.length > 0 && g.every((x) => x === 'city');
      }, "types ['city']: the rebuilt fleet is all-city", 15000);
      const postGroups = await page.evaluate(() => window.__outrun.editor.trafficProbe().groups);
      assert(typed, `types filter: pre had ${preGroups.filter((g) => g === 'countryside').length} countryside, post all city (${postGroups.length} civvies)`);

      // ── 4. Modes + weather store into the doc (build-plan test 4). ────────
      await page.evaluate(() =>
        window.__outrun.editor.setMapSettings({ modes: ['quickRace'], weather: ['rain'] }));
      const msDoc = await page.evaluate(() => JSON.parse(window.__outrun.editor.saveDoc()).mapSettings);
      assert(JSON.stringify(msDoc.modes) === '["quickRace"]' &&
        JSON.stringify(msDoc.weather) === '["rain"]',
        `saveDoc mapSettings: modes ${JSON.stringify(msDoc.modes)}, weather ${JSON.stringify(msDoc.weather)}`);
      const cbSync = await page.evaluate(() => ({
        mode: document.querySelector('[data-ms-mode="quickRace"]').checked,
        drag: document.querySelector('[data-ms-mode="drag"]').checked,
        rain: document.querySelector('[data-ms-weather="rain"]').checked,
        none: document.querySelector('[data-ms-weather="none"]').checked,
        dens: Number(document.querySelector('[data-ms="density"]').value),
        types: [
          document.querySelector('[data-ms="typeCity"]').checked,
          document.querySelector('[data-ms="typeRural"]').checked,
          document.querySelector('[data-ms="typeAll"]').checked,
        ],
      }));
      assert(cbSync.mode && cbSync.rain && cbSync.dens === 1,
        `panel checkboxes/sliders follow the doc (mode ${cbSync.mode}, rain ${cbSync.rain}, density ${cbSync.dens})`);
      assert(!cbSync.drag && !cbSync.none && !cbSync.types[1] && !cbSync.types[2],
        `unticked stay unticked (drag ${cbSync.drag}, none ${cbSync.none}, rural ${cbSync.types[1]}, all ${cbSync.types[2]})`);

      // ── 5. Terrain knobs (build-plan test 5, §3.4/§3.19). ─────────────────
      await page.evaluate(() =>
        window.__outrun.editor.setTrackPatch({ terrainAmp: 1.5, elevAmp: 3, spawnIndex: 5 }));
      const patched = await page.evaluate(() => ({
        terrainAmp: window.__outrun.spine.def.terrainAmp,
        elevAmp: window.__outrun.spine.def.elevAmp,
        spawnIndex: window.__outrun.spine.def.spawnIndex,
        ring: window.__outrun.ring.activeCount,
        fleet: window.__outrun.editor.trafficProbe().civilianCount,
      }));
      assert(patched.terrainAmp === 1.5 && patched.elevAmp === 3 && patched.spawnIndex === 5,
        `track patch landed: terrainAmp ${patched.terrainAmp}, elevAmp ${patched.elevAmp}, spawnIndex ${patched.spawnIndex}`);
      assert(patched.ring > 0, `ring rebuilt under the patch (activeCount ${patched.ring})`);
      assert(patched.fleet > 0, `edit fleet re-spawned on the new spine (${patched.fleet} civvies)`);
      const docTrack = await page.evaluate(() => JSON.parse(window.__outrun.editor.saveDoc()).track);
      assert(docTrack.terrainAmp === 1.5 && docTrack.elevAmp === 3 && docTrack.spawnIndex === 5,
        `saveDoc track mirrors the knobs (${docTrack.terrainAmp}/${docTrack.elevAmp}/spawn ${docTrack.spawnIndex})`);
      // TRACKS-side safety: the patch cloned, so built-ins stay pristine —
      // mountains loads fine, and city comes BACK unpatched.
      const mt = await page.evaluate(() => {
        try {
          window.__outrun.loadTrack('mountains', true);
          return { ok: true, id: window.__outrun.spine.def.id };
        } catch (e) { return { ok: false, err: String(e) }; }
      });
      assert(mt.ok && mt.id === 'mountains', `loadTrack('mountains', true) works (${JSON.stringify(mt)})`);
      const back = await page.evaluate(() => {
        window.__outrun.loadTrack('city', true);
        return {
          id: window.__outrun.spine.def.id,
          terrainAmp: window.__outrun.spine.def.terrainAmp ?? 0,
          fleet: window.__outrun.editor.trafficProbe().civilianCount,
        };
      });
      assert(back.id === 'city' && back.terrainAmp === 0 && back.fleet > 0,
        `TRACKS.city pristine (terrainAmp ${back.terrainAmp}) + fleet alive (${back.fleet})`);

      // ── 6. Meta strings (build-plan test 6). ──────────────────────────────
      await page.evaluate(() =>
        window.__outrun.editor.setMeta({ title: 'NEON HARBOR', subtitle: 'coastal sprint' }));
      const meta = await page.evaluate(() => JSON.parse(window.__outrun.editor.saveDoc()).meta);
      assert(meta.title === 'NEON HARBOR' && meta.subtitle === 'coastal sprint',
        `saveDoc meta: title "${meta.title}", subtitle "${meta.subtitle}"`);
      // The panel-side path: textbox → change event → onMeta → doc.
      await page.evaluate(() => {
        const el = document.querySelector('[data-map="subtitle"]');
        el.value = 'typed via panel';
        el.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const meta2 = await page.evaluate(() => JSON.parse(window.__outrun.editor.saveDoc()).meta.subtitle);
      assert(meta2 === 'typed via panel', `panel textbox → doc (got "${meta2}")`);

      // ── 7. No page/console errors (build-plan test 7). ────────────────────
      assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
      if (errors.length) console.error(errors.slice(0, 8).join('\n'));
    }
  }
} finally {
  await browser.close();
}
summary('S9 map panel');