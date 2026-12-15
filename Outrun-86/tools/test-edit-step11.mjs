// S11 auto-test — File menu complete + operator doc + end-to-end verification.
// Build plan: docs/edit-mode-build-plan.md §S11. Run: node tools/test-edit-step11.mjs
// (dev server on :5199). The eight build-plan groups map to: (1) newMap +
// saveDoc + setMeta, (2) item placement + auto-place + transform, (3) graphics +
// map settings, (4) save → exit → loadDoc → loadTrack, (5) re-entry round-trip,
// (6) FILE-menu DOM path (SAVE download stub + REVERT), (7) title integration
// with the e2e map selected via the cycle arrows, (8) zero pageerrors — plus
// section 7b (S11-review folds: the §7 enter()/exit() aliases + the SAVE AS…
// DOM path, fresh-name and collision cases) and the s11-final / s11-title
// evidence shots.
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const { browser, page, errors } = await launch();
try {
  await setMark(page);
  await page.evaluate(() => localStorage.removeItem('outrun86:editmaps:v1'));
  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (entered) {
    const fleetReady = await waitFor(page,
      () => window.__outrun.editor.trafficProbe().civilianCount > 0,
      'edit fleet spawned (civilianCount > 0)', 15000);
    const catalogReady = await waitFor(page,
      () => window.__outrun.editor.catalog().some((e) => e.id === 'veg:pine'),
      'catalog ready (veg:pine)', 15000);

    if (fleetReady && catalogReady) {
      // ── 1. New + save + meta (build-plan test 1). ─────────────────────────
      await page.evaluate(() => window.__outrun.editor.newMap());
      const onStarter = await waitFor(page,
        () => window.__outrun.spine.def.id === 'custom:new-map',
        'newMap switches the editor view to the starter spine', 15000);
      assert(onStarter, 'newMap: spine = custom:new-map (the starter track)');
      const selSync = await page.evaluate(() =>
        document.querySelector('.edit-map-select')?.value ?? '');
      assert(selSync === 'custom:new-map',
        `newMap syncs the map dropdown (got "${selSync}")`);
      const saved1 = await page.evaluate(() => window.__outrun.editor.saveDoc());
      const d1 = JSON.parse(saved1);
      assert(d1.format === 'outrun86.map' && d1.version === 1 &&
        typeof d1.meta.title === 'string' && d1.meta.title !== '',
        `newMap → saveDoc parses (title "${d1.meta.title}", subtitle "${d1.meta.subtitle}")`);
      await page.evaluate(() =>
        window.__outrun.editor.setMeta({ title: 'E2E MAP', subtitle: 'final check' }));

      // ── 2. Items (build-plan test 2): add + auto-place + transform. ────────
      const placed = await page.evaluate(() => {
        const ed = window.__outrun.editor;
        // Clustered on one road edge so the evidence shot frames all three.
        const pine = ed.addItem('veg:pine', [160, 0, 0]);
        const rock = ed.addItem('veg:rock', [210, 0, 0]);
        const shrub = ed.autoPlaceNear('veg:shrub', pine);
        ed.transformItem(pine, { rotation: [0, 45, 0], scale: [1.5, 1.5, 1.5] });
        return { pine, rock, shrub, count: ed.getItems().length };
      });
      assert(placed.count === 3 && placed.shrub !== null,
        `3 items placed (pine ${placed.pine}, rock ${placed.rock}, shrub ${placed.shrub})`);

      // ── 3. Settings (build-plan test 3). ───────────────────────────────────
      await page.evaluate(() => {
        window.__outrun.editor.setGraphics({ bloomStrength: 0.6 });
        window.__outrun.editor.setMapSettings({ traffic: { density: 0.8 }, modes: ['quickRace'] });
      });
      // 📸 Evidence (build plan S11): the edit view — placed items on the
      // starter road + panels + the boosted bloom.
      await page.evaluate(() => {
        // Elevated 3/4 view over the road edge: the vegetation lattice is NOT
        // gated by terrainAmp, so a low pose buries the road in trees — the
        // steeper distance view is what frames the item cluster (pine + shrub
        // at x≈160, rock at x≈210) on the ribbon.
        window.__outrun.editor.setCamPose([190, 26, 50], 0, 42);
      });
      await sleep(2500); // swiftshader frames land slowly; let the scene settle
      await page.screenshot({
        path: 'evidence/editmode/s11-final.jpeg', type: 'jpeg', quality: 82,
      });
      console.log('  shot evidence/editmode/s11-final.jpeg');

      // ── 4. Save → exit → load → loadTrack (build-plan test 4). ─────────────
      const held = await page.evaluate(() => window.__outrun.editor.saveDoc());
      await page.evaluate(() => window.__outrun.exitEdit());
      const backOnTitle = await waitFor(page, () => window.__outrun.mode === 'title',
        'exitEdit → title', 20000);
      const reloaded = await page.evaluate((j) => {
        const res = window.__outrun.editor.loadDoc(j);
        window.__outrun.loadTrack('custom:new-map', true);
        return { ok: res.ok, error: res.error, id: window.__outrun.spine.def.id };
      }, held);
      assert(backOnTitle && reloaded.ok === true && reloaded.id === 'custom:new-map',
        `save → exit → loadDoc ok → spine ${reloaded.id}${reloaded.ok ? '' : ` (${reloaded.error})`}`);

      // ── 5. Re-entry round-trip (build-plan test 5). ────────────────────────
      await page.evaluate(() => window.__outrun.enterEdit());
      const reentered = await waitFor(page, () => window.__outrun.mode === 'edit',
        're-enter edit', 20000);
      if (reentered) {
        const heldDoc = JSON.parse(held);
        const rt = await page.evaluate(() => {
          const ed = window.__outrun.editor;
          return {
            items: ed.getItems(),
            gfx: ed.getGraphics().bloomStrength,
            doc: JSON.parse(ed.saveDoc()),
          };
        });
        const posOk = rt.items.length === heldDoc.items.length &&
          rt.items.every((it, i) => {
            const h = heldDoc.items[i];
            return h && it.id === h.id &&
              Math.abs(it.position[0] - h.position[0]) < 0.01 &&
              Math.abs(it.position[1] - h.position[1]) < 0.01 &&
              Math.abs(it.position[2] - h.position[2]) < 0.01 &&
              JSON.stringify(it.rotation) === JSON.stringify(h.rotation) &&
              JSON.stringify(it.scale) === JSON.stringify(h.scale);
          });
        assert(posOk && rt.items.length === 3,
          `re-entry: ${rt.items.length} items round-trip (positions/rotation/scale equal)`);
        assert(Math.abs(rt.gfx - 0.6) < 1e-9, `getGraphics().bloomStrength === ${rt.gfx}`);
        assert(JSON.stringify(rt.doc.mapSettings.modes) === '["quickRace"]' &&
          rt.doc.meta.title === 'E2E MAP' && rt.doc.meta.subtitle === 'final check',
          `doc survives: modes ${JSON.stringify(rt.doc.mapSettings.modes)}, title "${rt.doc.meta.title}"`);

        // ── 6. FILE-menu DOM path (build-plan test 6): SAVE download stub +
        //    REVERT. The anchor click is stubbed (headless must not really
        //    download) and createObjectURL is spied for the Blob. ────────────
        await page.evaluate(() => {
          window.__dl = null; window.__dlName = null;
          window.__oc = URL.createObjectURL.bind(URL);
          URL.createObjectURL = (b) => { window.__dl = b; return window.__oc(b); };
          window.__ac = HTMLAnchorElement.prototype.click;
          HTMLAnchorElement.prototype.click = function () { window.__dlName = this.download; };
        });
        await page.evaluate(() => {
          document.querySelector('[data-panel="editor"] [data-head="file"]')
            .dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        const slotBtns = await page.evaluate(() =>
          document.querySelectorAll('[data-file-slot]').length);
        assert(slotBtns >= 1, `FILE open rebuilds the slot list (${slotBtns} slot buttons)`);
        await page.evaluate(() => document.querySelector('[data-file-save]').click());
        const dl = await page.evaluate(async () => ({
          name: window.__dlName,
          type: window.__dl?.type ?? '',
          text: window.__dl ? await window.__dl.text() : '',
        }));
        assert(dl.name === 'map-new-map.json' && dl.type === 'application/json' &&
          dl.text === held,
          `SAVE produced map-new-map.json Blob (${dl.name}, ${dl.type}, bytes equal to saveDoc)`);
        await page.evaluate(() => window.__outrun.editor.addItem('veg:rock', [200, 0, 150]));
        const mutated = await page.evaluate(() => window.__outrun.editor.getItems().length);
        await page.evaluate(() => document.querySelector('[data-file-revert]').click());
        const reverted = await page.evaluate(() => window.__outrun.editor.getItems().length);
        assert(mutated === 4 && reverted === 3,
          `REVERT undoes to the last save (${mutated} → ${reverted})`);
        await page.evaluate(() => {
          URL.createObjectURL = window.__oc;
          HTMLAnchorElement.prototype.click = window.__ac;
        });

        // ── 7. Title integration (build-plan test 7): the e2e map is listed
        //    and its display name rides the title row; the cycle arrows pick. ─
        await page.evaluate(() => window.__outrun.exitEdit());
        const titleAgain = await waitFor(page, () => window.__outrun.mode === 'title',
          'exitEdit → title', 20000);
        const t7 = await page.evaluate(() => ({
          ids: window.__outrun.title.getTrackIds(),
          name: document.querySelector('#track-name')?.textContent ?? '',
          tag: document.querySelector('#sub-tag')?.textContent ?? '',
        }));
        assert(titleAgain && t7.ids.includes('custom:new-map') &&
          t7.name === 'E2E MAP' && t7.tag === 'final check',
          `title lists the custom, row "${t7.name}", strip tag "${t7.tag}"`);
        const arrow = (act) => page.evaluate((a) => {
          document.querySelector(`[data-act="${a}"]`)
            .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        }, act);
        await arrow('t-1');
        const away = await waitFor(page,
          () => (document.querySelector('#track-name')?.textContent ?? '') !== 'E2E MAP',
          'cycle arrow leaves the e2e map', 20000);
        await arrow('t1');
        const home = await waitFor(page,
          () => (document.querySelector('#track-name')?.textContent ?? '') === 'E2E MAP',
          'cycle arrow returns to the e2e map', 20000);
        assert(away && home, 'the cycle arrows drive the title selector (DOM path)');
        // 📸 Evidence (build plan S11): the title with the e2e map selected.
        await sleep(2500);
        await page.screenshot({
          path: 'evidence/editmode/s11-title.jpeg', type: 'jpeg', quality: 82,
        });
        console.log('  shot evidence/editmode/s11-title.jpeg');

        // ── 7b. S11-review folds: the §7 enter()/exit() aliases (MINOR 1)
        //    and the SAVE AS… DOM path (NIT 5). Re-enter through the alias,
        //    exercise Save As with a stubbed prompt, leave through the
        //    other alias. Session state at entry: doc 'new map'/'new-map'
        //    (3 items, REVERTed), one slot. ─────────────────────────────────
        await page.evaluate(() => window.__outrun.editor.enter());
        const reedit2 = await waitFor(page, () => window.__outrun.mode === 'edit',
          'editor.enter() alias re-enters edit', 20000);
        if (reedit2) {
          // Re-arm the download spy (group 6 restored it) + capture prompt.
          await page.evaluate(() => {
            window.__dl = null; window.__dlName = null;
            window.__oc = URL.createObjectURL.bind(URL);
            URL.createObjectURL = (b) => { window.__dl = b; return window.__oc(b); };
            window.__ac = HTMLAnchorElement.prototype.click;
            HTMLAnchorElement.prototype.click = function () { window.__dlName = this.download; };
            window.__prompt = window.prompt;
          });
          // (a) Fresh name: saves ALONGSIDE the original — the original slot
          //     keeps its name and items; the download carries the new slug.
          const sa1 = await page.evaluate(() => {
            window.prompt = () => 'E2E TWO';
            document.querySelector('[data-panel="editor"] [data-head="file"]')
              .dispatchEvent(new MouseEvent('click', { bubbles: true }));
            document.querySelector('[data-file-saveas]').click();
            const slots = JSON.parse(localStorage.getItem('outrun86:editmaps:v1') ?? '{}');
            return {
              keys: Object.keys(slots).sort(),
              two: slots['e2e-two']?.meta ?? null,
              origName: slots['new-map']?.meta?.name ?? '',
              origItems: slots['new-map']?.items?.length ?? -1,
              dl: window.__dlName,
              session: JSON.parse(window.__outrun.editor.saveDoc()).meta,
            };
          });
          assert(sa1.keys.includes('e2e-two') && sa1.two?.name === 'E2E TWO' &&
            sa1.two?.slug === 'e2e-two' && sa1.origName === 'new map' &&
            sa1.origItems === 3 && sa1.dl === 'map-e2e-two.json' &&
            sa1.session.name === 'E2E TWO' && sa1.session.slug === 'e2e-two',
            `SAVE AS fresh name: slot ${sa1.two?.slug}, download ${sa1.dl}, ` +
            `original untouched ("${sa1.origName}", ${sa1.origItems} items)`);
          // (b) The reviewer's data-loss scenario (MINOR 3): typing the
          //     ORIGINAL map's name. Pre-fix, name-based self-exclusion let
          //     slugify hand out 'new-map' and storeDoc overwrote it. Post-
          //     fix: slugify avoids the key and the pre-mutation gate rejects
          //     with a hint — the original slot must survive untouched.
          const sa2 = await page.evaluate(() => {
            window.prompt = () => 'new map';
            document.querySelector('[data-file-saveas]').click();
            const slots = JSON.parse(localStorage.getItem('outrun86:editmaps:v1') ?? '{}');
            return {
              keys: Object.keys(slots).sort(),
              origName: slots['new-map']?.meta?.name ?? '',
              hint: document.querySelector('[data-hint]')?.textContent ?? '',
              session: JSON.parse(window.__outrun.editor.saveDoc()).meta,
            };
          });
          assert(sa2.keys.length === 2 && sa2.origName === 'new map' &&
            sa2.hint.includes('duplicate') &&
            sa2.session.name === 'E2E TWO' && sa2.session.slug === 'e2e-two',
            `SAVE AS onto an existing name: rejected ("${sa2.hint}"), ` +
            `doc unmutated ("${sa2.session.name}")`);
          await page.evaluate(() => {
            window.prompt = window.__prompt;
            URL.createObjectURL = window.__oc;
            HTMLAnchorElement.prototype.click = window.__ac;
            window.__outrun.editor.exit(); // the §7 exit alias
          });
          const titleEnd = await waitFor(page, () => window.__outrun.mode === 'title',
            'editor.exit() alias returns to title', 20000);
          assert(titleEnd, 'editor.exit() alias drives the session (§7)');
        }
      }
    }
  }

  // ── 8. No page/console errors (build-plan test 8; smoke-boot rides the
  //    runner's final baseline). ──────────────────────────────────────────────
  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S11 file menu + e2e');
