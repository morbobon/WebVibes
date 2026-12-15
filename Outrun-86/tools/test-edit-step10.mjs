// S10 auto-test — custom-map registration, title integration, maps/ SW bypass, index generator.
// Build plan: docs/edit-mode-build-plan.md §S10. Run: node tools/test-edit-step10.mjs
// (dev server on :5199). The seven build-plan groups map to: (1) loadDoc →
// registration → TRACKS lookup path, (2) the runtime title track list, (3) the
// committed maps.json index served, (4) the generator (temp fixture, byte-stable),
// (5) the SW maps-bypass static assertion, (6) the editor map dropdown +
// selectMap, (7) no pageerrors — plus the s10-title-custom evidence shot.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

// The hand-built minimal doc (build-plan test 1): a flat closed rectangle —
// instantly drivable. meta.slug in the file is IGNORED (parse re-derives);
// track.id is a draft the registration rewrites to custom:<slug>.
const TEST_DOC = {
  format: 'outrun86.map',
  version: 1,
  meta: { name: 'test-harbor', slug: 'ignored', title: 'TEST HARBOR', subtitle: 'auto-test harbor' },
  track: {
    id: 'test-harbor-raw',
    name: 'TEST HARBOR',
    seed: 4242,
    mood: 'day',
    points: [[0, 0], [400, 0], [400, 300], [0, 300]],
    sampleSpacing: 2,
    chunkLength: 256,
    closed: true,
    lanes: 2,
    spawnIndex: 5,
    roadWidth: 12,
    terrainHalfWidth: 100,
    corridorHalf: 8.5,
    bankK: 0,
    maxBank: 0,
    pinesPerChunk: 0,
    rocksPerChunk: 0,
    terrainAmp: 0,
    elevAmp: 0,
    surfaces: [],
  },
  items: [],
  mapSettings: {
    traffic: { enabled: true, density: 0.6, variation: 0.5, types: ['city', 'countryside'] },
    modes: [],
    weather: [],
  },
  graphics: {},
};

const { browser, page, errors } = await launch();
try {
  await setMark(page);
  // Slot hygiene (ephemeral profile makes this belt-and-braces): the slug
  // derivation must start from a known-empty slot set.
  await page.evaluate(() => localStorage.removeItem('outrun86:editmaps:v1'));
  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (entered) {
    const fleetReady = await waitFor(page,
      () => window.__outrun.editor.trafficProbe().civilianCount > 0,
      'edit fleet spawned (civilianCount > 0)', 15000);

    if (fleetReady) {
      // ── 1. Registration path (build-plan test 1): loadDoc → registeredIds
      //    → the R1-5 static-record lookup (loadTrack finds custom:<slug>). ──
      const loadRes = await page.evaluate((doc) =>
        window.__outrun.editor.loadDoc(JSON.stringify(doc)), TEST_DOC);
      assert(loadRes.ok === true, `loadDoc(test-harbor) → ok (got ${JSON.stringify(loadRes)})`);
      const regIds = await page.evaluate(() => window.__outrun.editor.registeredIds());
      assert(regIds.includes('custom:test-harbor'),
        `registeredIds includes custom:test-harbor (got ${JSON.stringify(regIds)})`);
      const loaded = await page.evaluate(() => {
        window.__outrun.loadTrack('custom:test-harbor', true);
        return {
          id: window.__outrun.spine.def.id,
          name: window.__outrun.spine.def.name,
          fleet: window.__outrun.editor.trafficProbe().civilianCount,
        };
      });
      assert(loaded.id === 'custom:test-harbor' && loaded.name === 'TEST HARBOR',
        `loadTrack('custom:test-harbor') → spine.def ${loaded.id} / "${loaded.name}"`);
      assert(loaded.fleet > 0, `edit fleet re-spawned on the custom spine (${loaded.fleet} civvies)`);

      // ── 2. Title list (build-plan test 2): the runtime TRACK_ORDER. ───────
      const titleIds = await page.evaluate(() => window.__outrun.title.getTrackIds());
      assert(titleIds.includes('custom:test-harbor') && !titleIds.includes('drag'),
        `title.getTrackIds() lists the custom, not drag (${titleIds.join(', ')})`);

      // ── 3. The committed index (build-plan test 3): served + parses. ──────
      const idx = await page.evaluate(async () => {
        const res = await fetch('maps/maps.json');
        if (!res.ok) return { ok: false, status: res.status };
        return { ok: true, doc: await res.json() };
      });
      assert(idx.ok && idx.doc.version === 1 && Array.isArray(idx.doc.maps),
        `maps/maps.json served + parsed (version ${idx.doc?.version}, ${idx.doc?.maps?.length ?? '?'} maps)`);

      // ── 6. Map dropdown + selectMap (build-plan test 6, plan §3.5). ───────
      const dom = await page.evaluate(() => ({
        hasSelect: !!document.querySelector('.edit-map-select'),
        options: [...document.querySelectorAll('.edit-map-select option')].map((o) => o.value),
      }));
      assert(dom.hasSelect && dom.options.includes('custom:test-harbor') &&
        dom.options.includes('city') && !dom.options.includes('drag'),
        `dropdown lists built-ins + custom, not drag (${dom.options.length} options)`);
      const mapIds = await page.evaluate(() => window.__outrun.editor.mapIds());
      assert(['mountains', 'city', 'metropol', 'bay', 'highland', 'nordic', 'desert']
        .every((id) => mapIds.includes(id)) && mapIds.includes('custom:test-harbor'),
        `mapIds() = every built-in + the custom (${mapIds.join(', ')})`);
      // Hook path: city → custom → city, doc + dropdown follow each switch.
      const toCity = await page.evaluate(() => {
        const ok = window.__outrun.editor.selectMap('city');
        return {
          ok, id: window.__outrun.spine.def.id,
          docName: JSON.parse(window.__outrun.editor.saveDoc()).meta.name,
          sel: document.querySelector('.edit-map-select').value,
        };
      });
      assert(toCity.ok && toCity.id === 'city' && toCity.docName === 'city' && toCity.sel === 'city',
        `selectMap('city'): world ${toCity.id}, doc "${toCity.docName}", dropdown "${toCity.sel}"`);
      const toCustom = await page.evaluate(() => {
        const ok = window.__outrun.editor.selectMap('custom:test-harbor');
        const doc = JSON.parse(window.__outrun.editor.saveDoc());
        return {
          ok, id: window.__outrun.spine.def.id,
          docName: doc.meta.name, docTrackId: doc.track.id,
          subtitle: doc.meta.subtitle,
          sel: document.querySelector('.edit-map-select').value,
        };
      });
      // The doc's track.id is the FILE'S DRAFT — registration never rewrites
      // it (S4 byte-stability); the canonical custom:<slug> id lives on the
      // registered DEF, and every reload re-derives it from meta.name.
      assert(toCustom.ok && toCustom.id === 'custom:test-harbor' &&
        toCustom.docName === 'test-harbor' && toCustom.docTrackId === 'test-harbor-raw' &&
        toCustom.subtitle === 'auto-test harbor' && toCustom.sel === 'custom:test-harbor',
        `selectMap('custom:test-harbor'): doc "${toCustom.docName}" (draft track ${toCustom.docTrackId}), dropdown "${toCustom.sel}"`);
      const nope = await page.evaluate(() => {
        const ok = window.__outrun.editor.selectMap('nope');
        return { ok, id: window.__outrun.spine.def.id };
      });
      assert(nope.ok === false && nope.id === 'custom:test-harbor',
        `selectMap('nope') → false, world unchanged (${nope.id})`);
      // DOM path: the dropdown's own change event routes through selectMap.
      await page.evaluate(() => {
        const sel = document.querySelector('.edit-map-select');
        sel.value = 'city';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const viaDom = await waitFor(page, () => window.__outrun.spine.def.id === 'city',
        'dropdown change event → selectMap → city world', 15000);
      assert(viaDom, 'the dropdown change event drives the world switch');
      // Back onto the custom map for the evidence shot.
      await page.evaluate(() => window.__outrun.editor.selectMap('custom:test-harbor'));
      await waitFor(page, () => window.__outrun.spine.def.id === 'custom:test-harbor',
        'back on the custom map', 15000);

      // ── Evidence (build plan S10): the title screen with the registered
      //    custom map selected — bottom strip carries the doc's subtitle. ────
      await page.evaluate(() => window.__outrun.exitEdit());
      const backOnTitle = await waitFor(page, () => window.__outrun.mode === 'title',
        'exitEdit → title', 20000);
      if (backOnTitle) {
        const strip = await page.evaluate(() => ({
          track: document.querySelector('#track-name')?.textContent ?? '',
          tag: document.querySelector('#sub-tag')?.textContent ?? '',
          selIdx: window.__outrun.title.getTrackIds()
            .indexOf(window.__outrun.spine.def.id),
        }));
        assert(strip.track === 'TEST HARBOR' && strip.tag === 'auto-test harbor',
          `title strip: "${strip.track}" · "${strip.tag}"`);
        assert(strip.selIdx >= 0, `title selector synced to the custom map (idx ${strip.selIdx})`);
        await sleep(2500); // swiftshader frames land slowly; let the scene settle
        await page.screenshot({
          path: 'evidence/editmode/s10-title-custom.jpeg', type: 'jpeg', quality: 82,
        });
        console.log('  shot evidence/editmode/s10-title-custom.jpeg');
      }
    }
  }

  // ── 4. Generator (build-plan test 4): temp fixture, listed, byte-stable. ──
  const toolPath = fileURLToPath(new URL('../tools/gen-maps-index.mjs', import.meta.url));
  const tmp = mkdtempSync(join(tmpdir(), 's10-gen-'));
  try {
    writeFileSync(join(tmp, 'zz-fixture.json'), JSON.stringify({
      format: 'outrun86.map', version: 1,
      meta: { name: 'ZZ Fixture!', title: 'ZZ' }, track: {},
    }));
    execFileSync(process.execPath, [toolPath, tmp], { stdio: 'pipe' });
    const first = readFileSync(join(tmp, 'maps.json'), 'utf8');
    const idxDoc = JSON.parse(first);
    assert(idxDoc.version === 1 && idxDoc.maps.length === 1 &&
      idxDoc.maps[0].file === 'zz-fixture.json' &&
      idxDoc.maps[0].id === 'custom:zz-fixture' &&
      idxDoc.maps[0].name === 'ZZ Fixture!' && idxDoc.maps[0].title === 'ZZ',
      `generator lists the fixture (${JSON.stringify(idxDoc.maps[0])})`);
    execFileSync(process.execPath, [toolPath, tmp], { stdio: 'pipe' });
    const second = readFileSync(join(tmp, 'maps.json'), 'utf8');
    assert(first === second, 'generator is byte-stable across runs (conflict-safe)');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  // ── 5. SW bypass (build-plan test 5, static): the maps branch precedes the
  //    cache-first branch. The SW registers in PROD builds only (main.ts) —
  //    a runtime headless test would need a production server; noted for the
  //    review per the build plan. ─────────────────────────────────────────────
  const sw = readFileSync(fileURLToPath(new URL('../public/sw.js', import.meta.url)), 'utf8');
  const bypassIdx = sw.indexOf("rel.startsWith('maps/')");
  const cacheFirstIdx = sw.indexOf('(hit) => hit || fetch(req)');
  assert(bypassIdx > 0 && cacheFirstIdx > 0 && bypassIdx < cacheFirstIdx,
    `sw.js: maps bypass at ${bypassIdx} precedes cache-first at ${cacheFirstIdx}`);

  // ── 7. No page/console errors (build-plan test 7). ────────────────────────
  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S10 custom-map registration');
