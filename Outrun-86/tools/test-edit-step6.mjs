// S6 auto-test — item layer: place/select/transform/clone/delete + ghost-move.
// Build plan: docs/edit-mode-build-plan.md §S6. Run: node tools/test-edit-step6.mjs
// (dev server on :5199). Placement anchors on spine sample 0 + its side
// vector so every coordinate is deterministic headless.
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, '..', 'evidence', 'editmode');

const { browser, page, errors } = await launch();
try {
  await setMark(page);
  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (entered) {
    // §8 readiness: the known-fast pine must be placeable within the 15 s cap.
    const catOk = await waitFor(page,
      () => window.__outrun.editor?.catalog().some((e) => e.id === 'veg:pine'),
      'catalog ready (veg:pine)', 15000);

    if (catOk) {
      // Deterministic frame: sample 0 + side vector (vegetation.ts L774-782
      // convention: x = sm.x + sm.sx * lat).
      const frame = await page.evaluate(() => {
        const s = window.__outrun.spine.samples[0];
        return { x: s.x, z: s.z, sx: s.sx, sz: s.sz, tx: s.tx, tz: s.tz };
      });
      const at = (lat) => [frame.x + frame.sx * lat, frame.z + frame.sz * lat];
      const [x1, z1] = at(60); // ~60 m lateral — exercises the snap path

      // Clean session start (a resumed slot could carry items).
      await page.evaluate(() => {
        const ed = window.__outrun.editor;
        for (const it of ed.getItems()) ed.removeItem(it.id);
      });

      // 1. addItem → record shape + seated position. Plan's fallback for the
      //    y check (terrainProbe is S7): stability across a no-op transform.
      const id1 = await page.evaluate(([x, z]) =>
        window.__outrun.editor.addItem('veg:pine', [x, 0, z]), [x1, z1]);
      assert(typeof id1 === 'string' && id1.length > 0, `addItem returns an id (got ${id1})`);
      let items = await page.evaluate(() => window.__outrun.editor.getItems());
      assert(items.length === 1, `getItems().length === 1 (got ${items.length})`);
      const rec1 = items[0];
      assert(rec1.id === id1 && rec1.catalog === 'veg:pine', 'record id/catalog echo the call');
      assert(Math.abs(rec1.position[0] - x1) < 0.011 && Math.abs(rec1.position[2] - z1) < 0.011,
        `record x/z match the request (got ${JSON.stringify(rec1.position)})`);
      assert(Number.isFinite(rec1.position[1]), 'seated y finite');
      assert(rec1.normal === 'up' && rec1.snapTerrain === true,
        'defaults: normal up, snapTerrain on');
      assert(JSON.stringify(rec1.rotation) === '[0,0,0]' &&
        JSON.stringify(rec1.scale) === '[1,1,1]', 'defaults: rotation 0, scale 1');
      assert(rec1.settings !== null && typeof rec1.settings === 'object',
        'settings {} present (§3.7 round-trip)');
      const y0 = rec1.position[1];
      await page.evaluate((id) => window.__outrun.editor.transformItem(id, {}), id1);
      const y1 = (await page.evaluate(() => window.__outrun.editor.getItems()))[0].position[1];
      assert(y1 === y0, `y stable across a no-op transform (got ${y0} → ${y1})`);

      // 2. transformItem: the patch lands on the record AND the scene object's
      //    quaternion is finite + non-identity.
      await page.evaluate((id) => window.__outrun.editor.transformItem(id, {
        rotation: [0, 45, 0], scale: [1, 1.2, 1], normal: 'terrain',
      }), id1);
      items = await page.evaluate(() => window.__outrun.editor.getItems());
      const rec = items.find((i) => i.id === id1);
      assert(JSON.stringify(rec.rotation) === '[0,45,0]' &&
        JSON.stringify(rec.scale) === '[1,1.2,1]' && rec.normal === 'terrain',
        `transformItem patch lands (got ${JSON.stringify([rec.rotation, rec.scale, rec.normal])})`);
      const q = await page.evaluate((id) => {
        let found = null;
        window.__outrun.scene.traverse((o) => { if (o.name === `item:${id}`) found = o; });
        if (!found) return null;
        const { x, y, z, w } = found.quaternion;
        return {
          finite: [x, y, z, w].every(Number.isFinite),
          identity: Math.abs(w) > 0.999999 && Math.abs(x) + Math.abs(y) + Math.abs(z) < 1e-6,
        };
      }, id1);
      assert(q !== null, 'scene object item:<id> exists under the layer');
      assert(q !== null && q.finite && !q.identity,
        `quaternion finite + non-identity (got ${JSON.stringify(q)})`);

      // 3. Clone: no selection → no-op + the §3.10 hint; selection → a
      //    ring-offset clone that becomes the selection.
      await page.evaluate(() => window.__outrun.editor.select(null));
      const hint0 = await page.evaluate(() => {
        window.__outrun.editor.cloneSelected();
        const el = document.querySelector('[data-hint]');
        return { shown: el.classList.contains('show'), text: el.textContent };
      });
      assert(hint0.shown && /clone/i.test(hint0.text),
        `no-selection clone shows the hint (got ${JSON.stringify(hint0)})`);
      items = await page.evaluate(() => window.__outrun.editor.getItems());
      assert(items.length === 1, 'no-selection clone is a no-op (length stays 1)');
      await page.evaluate((id) => window.__outrun.editor.select(id), id1);
      const cloneRec = await page.evaluate(() => window.__outrun.editor.cloneSelected());
      assert(cloneRec !== null && typeof cloneRec.id === 'string',
        `cloneSelected returns the clone record (got ${JSON.stringify(cloneRec)})`);
      const id2 = cloneRec?.id;
      items = await page.evaluate(() => window.__outrun.editor.getItems());
      assert(items.length === 2, `clone grew the layer (got ${items.length})`);
      const clone = items.find((i) => i.id === id2);
      const orig = items.find((i) => i.id === id1);
      assert(clone.catalog === orig.catalog, 'clone shares the catalog');
      const dRing = Math.hypot(clone.position[0] - orig.position[0],
        clone.position[2] - orig.position[2]);
      assert(dRing > 1, `ring offset > 1 m (got ${dRing.toFixed(2)})`);
      assert(await page.evaluate(() => window.__outrun.editor.getSelected()) === id2,
        'the clone becomes the selection');

      // 3b. §3.10 hotkeys: KeyC clones the selection, Delete removes it.
      const hk = await page.evaluate((id) => {
        const ed = window.__outrun.editor;
        ed.select(id);
        const n0 = ed.getItems().length;
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyC' }));
        const n1 = ed.getItems().length;
        const sel = ed.getSelected();
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Delete' }));
        return { n0, n1, n2: ed.getItems().length, clonedSelected: sel };
      }, id2);
      assert(hk.n1 === hk.n0 + 1 && typeof hk.clonedSelected === 'string',
        'KeyC clones + selects the clone');
      assert(hk.n2 === hk.n0, 'Delete removes the selection');

      // 4. removeItem: record + scene child counts drop together; the strict
      //    id semantics throw on an unknown id.
      await page.evaluate((id) => window.__outrun.editor.removeItem(id), id2);
      items = await page.evaluate(() => window.__outrun.editor.getItems());
      const children = await page.evaluate(() => {
        let layer = null;
        window.__outrun.scene.traverse((o) => { if (o.name === 'edit-items') layer = o; });
        return layer ? layer.children.length : -1;
      });
      assert(items.length === 1 && children === 1,
        `remove drops record + scene child together (got ${items.length} / ${children})`);
      const threw = await page.evaluate(() => {
        try { window.__outrun.editor.removeItem('nope'); return false; } catch { return true; }
      });
      assert(threw, 'removeItem on an unknown id throws (strict id semantics)');

      // 5. Ghost-move state machine (§3.11): move → cancel keeps the original
      //    untouched; move → commit lands the ghost position.
      const [x2, z2] = at(40);
      const [x3, z3] = at(75);
      const before5 = (await page.evaluate(() => window.__outrun.editor.getItems()))[0];
      await page.evaluate((id) => window.__outrun.editor.select(id), id1);
      const moving = await page.evaluate(([x, z]) => {
        const ok = window.__outrun.editor.moveSelected([x, z]);
        let ghost = false;
        window.__outrun.scene.traverse((o) => { if (o.name === 'ghost') ghost = true; });
        return { ok, state: window.__outrun.editor.getGhostState(), ghost };
      }, [x2, z2]);
      assert(moving.ok && moving.state === 'moving' && moving.ghost,
        `moveSelected spawns the ghost (got ${JSON.stringify(moving)})`);
      await page.evaluate(() => window.__outrun.editor.cancelMove());
      const afterCancel = await page.evaluate((pos) => {
        const rec = window.__outrun.editor.getItems()[0];
        let ghost = false;
        window.__outrun.scene.traverse((o) => { if (o.name === 'ghost') ghost = true; });
        return {
          state: window.__outrun.editor.getGhostState(), ghost,
          same: Math.abs(rec.position[0] - pos[0]) < 1e-9 &&
            Math.abs(rec.position[2] - pos[2]) < 1e-9,
        };
      }, before5.position);
      assert(afterCancel.state === 'idle' && !afterCancel.ghost && afterCancel.same,
        `cancelMove → idle, ghost gone, original untouched (got ${JSON.stringify(afterCancel)})`);
      const committed = await page.evaluate(([x, z]) => {
        window.__outrun.editor.moveSelected([x, z]);
        window.__outrun.editor.commitMove();
        const rec = window.__outrun.editor.getItems()[0];
        let ghost = false;
        window.__outrun.scene.traverse((o) => { if (o.name === 'ghost') ghost = true; });
        return {
          state: window.__outrun.editor.getGhostState(), ghost, pos: rec.position,
        };
      }, [x3, z3]);
      assert(committed.state === 'idle' && !committed.ghost,
        `commitMove → idle, ghost discarded (got ${JSON.stringify(committed)})`);
      assert(Math.abs(committed.pos[0] - x3) < 0.011 &&
        Math.abs(committed.pos[2] - z3) < 0.011 && Number.isFinite(committed.pos[1]),
        `committed position ≈ the ghost target (got ${JSON.stringify(committed.pos)})`);

      // 6. DOM click-select: frame the item with the camera, project its
      //    world pos to screen coords, dispatch pointerdown on the canvas.
      //    (Matrices refreshed synchronously — setCamPose writes
      //    position/rotation, but matrixWorld only updates on render.)
      const pick = await page.evaluate((id) => {
        const ed = window.__outrun.editor;
        ed.select(null);
        const rec = ed.getItems().find((i) => i.id === id);
        ed.setCamPose([rec.position[0], rec.position[1] + 40, rec.position[2] + 40], 0, 45);
        const cam = window.__outrun.camera;
        cam.updateMatrixWorld(true);
        cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
        const v = new window.__outrun.THREE.Vector3(
          rec.position[0], rec.position[1] + 1.5, rec.position[2],
        ).project(cam);
        const canvas = window.__outrun.kit.renderer.domElement;
        const rect = canvas.getBoundingClientRect();
        canvas.dispatchEvent(new PointerEvent('pointerdown', {
          clientX: rect.left + ((v.x + 1) / 2) * rect.width,
          clientY: rect.top + ((1 - v.y) / 2) * rect.height,
          button: 0, bubbles: true,
        }));
        return ed.getSelected();
      }, id1);
      assert(pick === id1, `DOM click-select picks the item (got ${JSON.stringify(pick)})`);
      // Miss → deselect: a corner pointerdown rays past every item.
      const miss = await page.evaluate(() => {
        const canvas = window.__outrun.kit.renderer.domElement;
        canvas.dispatchEvent(new PointerEvent('pointerdown',
          { clientX: 2, clientY: 2, button: 0, bubbles: true }));
        return window.__outrun.editor.getSelected();
      });
      assert(miss === null, `click miss deselects (got ${JSON.stringify(miss)})`);

      // 7. Round-trip: getItems() JSON-stable at 2 decimals (§3.12 size note).
      const rt = await page.evaluate(() => {
        const got = window.__outrun.editor.getItems();
        const stable = JSON.stringify(JSON.parse(JSON.stringify(got))) === JSON.stringify(got);
        const r2 = (v) => Math.round(v * 100) / 100;
        const twoDec = got.every((it) =>
          [...it.position, ...it.rotation, ...it.scale].every((n) => n === r2(n)));
        return { n: got.length, stable, twoDec };
      });
      assert(rt.stable && rt.twoDec && rt.n >= 1,
        `getItems JSON round-trips at 2 decimals (got ${JSON.stringify(rt)})`);

      // 📸 Evidence (build plan S6): three placed items + an active ghost.
      // The cluster sits ON the road corridor (|lateral| ≤ 5): the city
      // building scatter keeps the corridor clear, so nothing occludes the
      // shot, and the camera looks near-top-down over the corridor centre.
      await page.evaluate(() => {
        const ed = window.__outrun.editor;
        for (const it of ed.getItems()) ed.removeItem(it.id);
        const s = window.__outrun.spine.samples[0];
        ed.addItem('veg:pine', [s.x - s.sx * 4, 0, s.z - s.sz * 4]);
        ed.addItem('veg:pine', [s.x, 0, s.z]);
        ed.addItem('veg:rock', [s.x + s.sx * 5, 0, s.z + s.sz * 5]);
        const mid = ed.getItems()[1];
        ed.select(mid.id);
        // Ghost 14 m along the track tangent from the middle pine.
        ed.moveSelected([s.x + s.tx * 14, s.z + s.tz * 14]);
        ed.setCamPose([s.x, 60, s.z + 2], 0, 88);
        // Evidence framing only: the night city swallows unlit props — poke
        // the exposed sky rig (tuning-internal, __outrun preamble) so the
        // shot reads. Product mood is untouched by the test assertions.
        window.__outrun.sky.setMood('day');
      });
      await sleep(2500); // swiftshader: let the framed frames land
      mkdirSync(EVIDENCE, { recursive: true });
      await page.screenshot({ path: join(EVIDENCE, 's6-items-ghost.jpeg'), type: 'jpeg', quality: 88 });
      console.log('  shot evidence/editmode/s6-items-ghost.jpeg');
    }

    // 8. No page/console errors across the whole run.
    assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
    if (errors.length) console.error(errors.slice(0, 8).join('\n'));
  }
} finally {
  await browser.close();
}
summary('S6 item layer');
