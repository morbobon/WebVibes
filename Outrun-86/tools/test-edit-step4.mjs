// S4 auto-test — map document model, slug rules, localStorage slots.
// Build plan: docs/edit-mode-build-plan.md §S4. Run: node tools/test-edit-step4.mjs
// (dev server on :5199). Pure-logic phase assertions run in-page.
//
// Reset resistance (S4 review finding 2, build-plan risk 11): Vite
// dep-optimize reloads / swiftshader resets can land mid-test. Every mode
// wait is null-safe (`window.__outrun?.mode` — polling must never throw
// "Cannot read properties of undefined") and guarded by guardReset +
// re-dispatch; asserts fire exactly once per outcome.
import { assert, guardReset, launch, setMark, summary } from './editmode-lib.mjs';

const { browser, page, errors } = await launch();
try {
  await setMark(page); // reset-tolerant since the S4 fold (lib)
  // Clean slot state: the tests must not inherit a developer's localStorage.
  await page.evaluate(() => localStorage.removeItem('outrun86:editmaps:v1'));

  /** waitFor without the lib's auto-assert: the call site asserts exactly
   *  once, after any reset absorption (a waitFor FAIL pollutes the gate). */
  const waitModeQuiet = (mode, timeout = 25000) =>
    page.waitForFunction((m) => window.__outrun?.mode === m, { timeout, polling: 250 }, mode)
      .then(() => true, () => false);

  /** enterEdit + wait, absorbing ONE page reset: a reset reboots to title,
   *  so the entry is re-dispatched after guardReset re-marks. */
  const enterEditQuiet = async () => {
    try { await page.evaluate(() => window.__outrun?.enterEdit?.()); } catch { /* reset in flight */ }
    let ok = await waitModeQuiet('edit');
    if (!ok && await guardReset(page)) {
      try { await page.evaluate(() => window.__outrun.enterEdit()); } catch { /* ignore */ }
      ok = await waitModeQuiet('edit');
    }
    return ok;
  };

  // 1. enterEdit → saveDoc shape (§5): format, version, slug rule, items, points.
  const entered = await enterEditQuiet();
  if (!entered) assert(false, 'enterEdit → edit (after reset absorption)');
  if (entered) {
    const s1 = await page.evaluate(() => window.__outrun.editor.saveDoc());
    const doc = JSON.parse(s1);
    assert(doc.format === 'outrun86.map', 'format is outrun86.map');
    assert(doc.version === 1, 'version 1');
    assert(/^[a-z0-9-_]+$/.test(doc.meta.slug), `meta.slug matches [a-z0-9-_]+ (${doc.meta.slug})`);
    assert(Array.isArray(doc.items), 'items is an array');
    assert(doc.track.points.length > 0, 'track.points non-empty');
    // The session doc derives from the city track: name = track id, which
    // collides with the built-in slug → counter suffix (§3.12).
    assert(doc.meta.name === 'city', 'session meta.name = track id');
    assert(doc.meta.slug !== 'city' && doc.meta.slug.startsWith('city-'),
      `built-in collision gets the counter suffix (${doc.meta.slug})`);
    assert(doc.track.id === 'city', 'track.id preserved through trackToDocDef');

    // 2. Round-trip: loadDoc(saveDoc()) → ok; saveDoc again → byte-identical
    //    (2-decimal rounding is idempotent, key order stable).
    const r1 = await page.evaluate((s) => window.__outrun.editor.loadDoc(s), s1);
    assert(r1.ok === true, 'loadDoc(saveDoc()) → ok');
    const s2 = await page.evaluate(() => window.__outrun.editor.saveDoc());
    assert(s2 === s1, 'round-trip is byte-stable');

    // 3. Defensive parse: bad JSON + version gate.
    const bad = await page.evaluate(() => window.__outrun.editor.loadDoc('{bad json'));
    assert(bad.ok === false && typeof bad.error === 'string' && bad.error.length > 0,
      'loadDoc bad JSON → {ok:false, error:string}');
    const fut = await page.evaluate((s) =>
      window.__outrun.editor.loadDoc(JSON.stringify({ ...JSON.parse(s), version: 2 })), s1);
    assert(fut.ok === false && /future format/i.test(fut.error ?? ''),
      `version gate rejects v2 with a "future format" message (got ${JSON.stringify(fut)})`);

    // 4. Slug sanitisation: name → slug mapping + built-in collision.
    const named = await page.evaluate((s) => {
      const d = JSON.parse(s);
      d.meta.name = 'TEST MAP 1';
      return window.__outrun.editor.loadDoc(JSON.stringify(d));
    }, s1);
    assert(named.ok === true, 'loadDoc with name "TEST MAP 1" ok');
    const slug4 = JSON.parse(await page.evaluate(() => window.__outrun.editor.saveDoc())).meta.slug;
    assert(slug4 === 'test-map-1', `name "TEST MAP 1" → slug "test-map-1" (got "${slug4}")`);
    const cityDoc = await page.evaluate((s) => {
      const d = JSON.parse(s);
      d.meta.name = 'city';
      return window.__outrun.editor.loadDoc(JSON.stringify(d));
    }, s1);
    assert(cityDoc.ok === true, 'loadDoc with name "city" ok');
    const slugCity = JSON.parse(await page.evaluate(() => window.__outrun.editor.saveDoc())).meta.slug;
    assert(slugCity !== 'city', `name "city" never claims the built-in slug (got "${slugCity}")`);

    // 5. Duplicate rejection at save (§3.12): a DIFFERENT slug carrying the
    //    session doc's name (case-variant) makes saveDoc throw.
    await page.evaluate((s) => window.__outrun.editor.loadDoc(s), s1); // session back to name "city"
    const dup = await page.evaluate(() => {
      const slots = JSON.parse(localStorage.getItem('outrun86:editmaps:v1') ?? '{}');
      slots['alpha-slug-x'] = {
        format: 'outrun86.map', version: 1,
        meta: { name: 'CITY', slug: 'alpha-slug-x', title: 'seeded', subtitle: '' },
        track: {
          id: 'seed', name: 'seed', seed: 1, mood: 'day',
          points: [[0, 0], [100, 0], [100, 100], [0, 100]],
          sampleSpacing: 2, chunkLength: 256, closed: true, lanes: 2, spawnIndex: 1,
          roadWidth: 12, terrainHalfWidth: 100, corridorHalf: 8.5,
          bankK: 0, maxBank: 0, pinesPerChunk: 0, rocksPerChunk: 0, surfaces: [],
        },
        items: [],
        mapSettings: {
          traffic: { enabled: true, density: 0.6, variation: 0.5, types: ['city'] },
          modes: [], weather: [],
        },
        graphics: {},
      };
      localStorage.setItem('outrun86:editmaps:v1', JSON.stringify(slots));
      try {
        window.__outrun.editor.saveDoc();
        return { threw: false };
      } catch (e) {
        return { threw: true, msg: String(e?.message ?? e) };
      }
    });
    assert(dup.threw && /duplicate map name/i.test(dup.msg ?? ''),
      `saveDoc throws /duplicate map name/i on a case-variant clash (got ${JSON.stringify(dup)})`);
    // The failed save stored nothing: the seeded slot is untouched, no new slug.
    const afterDup = await page.evaluate(() =>
      Object.keys(JSON.parse(localStorage.getItem('outrun86:editmaps:v1') ?? '{}')));
    assert(afterDup.includes('alpha-slug-x') && !afterDup.includes('city-3'),
      'failed save wrote no new slot');
    // Tidy: drop the seed so phase 7 can re-save the city session.
    await page.evaluate(() => {
      const slots = JSON.parse(localStorage.getItem('outrun86:editmaps:v1') ?? '{}');
      delete slots['alpha-slug-x'];
      localStorage.setItem('outrun86:editmaps:v1', JSON.stringify(slots));
    });

    // 6. Starter factory (§3.4, light per build plan — full New-path e2e is S11):
    //    flat amps, closed rectangle, sanitised slug; parse accepts the shape.
    const starter = await page.evaluate(() => window.__outrun.editor.starterDoc('Flat Test'));
    const sd = JSON.parse(starter);
    assert(sd.track.terrainAmp === 0 && sd.track.elevAmp === 0 &&
      sd.track.bankK === 0 && sd.track.maxBank === 0, 'starter is flat (all amps 0)');
    assert(sd.track.closed === true && sd.track.points.length === 4,
      'starter: closed rectangular spine (4 points)');
    assert(sd.meta.slug === 'flat-test', `starter slug sanitised (got "${sd.meta.slug}")`);
    const loaded = await page.evaluate((s) => window.__outrun.editor.loadDoc(s), starter);
    assert(loaded.ok === true, 'parse accepts the starter-shaped doc');

    // 7. Slot persistence + resume: exit → slots survive in localStorage;
    //    re-entering edit resumes the track's own saved doc (docForTrack).
    //    Reset-resistant: a reboot lands on title (the exit goal) and the
    //    re-entry is re-dispatched.
    try { await page.evaluate(() => window.__outrun?.exitEdit?.()); } catch { /* reset */ }
    let toTitle = await waitModeQuiet('title');
    if (!toTitle && await guardReset(page)) toTitle = await waitModeQuiet('title');
    assert(toTitle, 'exitEdit → title (reset-resistant)');
    const persisted = await page.evaluate(() =>
      Object.keys(JSON.parse(localStorage.getItem('outrun86:editmaps:v1') ?? '{}')));
    assert(persisted.includes('city-2') && persisted.includes('flat-test'),
      `slots persisted across exit (got ${JSON.stringify(persisted)})`);
    const back = await enterEditQuiet();
    assert(back, 're-enter edit (reset-resistant)');
    const resumed = JSON.parse(await page.evaluate(() => window.__outrun.editor.saveDoc()));
    assert(resumed.meta.slug === 'city-2' && resumed.meta.name === 'city',
      `re-entry resumes the track's saved slot (got ${resumed.meta.slug})`);

    // 8. Drift regression (S4 review finding 1): taken-set drift can leave a
    //    stale same-name slot under an old key; storeDoc's one-slot-per-name
    //    sweep must repair it so saveDoc never false-throws against the
    //    doc's own ghost. Exact scenario from the review:
    //    seed 'my-map' (name "Other") → load "My Map" (derives my-map-2) →
    //    drop the blocking slot → reload (re-derives my-map) → save must not
    //    throw and the stale slot must be swept.
    const drift = await page.evaluate(() => {
      const mkDoc = (name) => JSON.stringify({
        format: 'outrun86.map', version: 1,
        meta: { name, slug: name.toLowerCase(), title: name, subtitle: '' },
        track: {
          id: 'drift', name: 'drift', seed: 7, mood: 'day',
          points: [[0, 0], [100, 0], [100, 100], [0, 100]],
          sampleSpacing: 2, chunkLength: 256, closed: true, lanes: 2, spawnIndex: 1,
          roadWidth: 12, terrainHalfWidth: 100, corridorHalf: 8.5,
          bankK: 0, maxBank: 0, pinesPerChunk: 0, rocksPerChunk: 0, surfaces: [],
        },
        items: [],
        mapSettings: {
          traffic: { enabled: true, density: 0.6, variation: 0.5, types: ['city'] },
          modes: [], weather: [],
        },
        graphics: {},
      });
      const base = JSON.parse(localStorage.getItem('outrun86:editmaps:v1') ?? '{}');
      base['my-map'] = JSON.parse(mkDoc('Other')); // blocking slot under the base slug
      localStorage.setItem('outrun86:editmaps:v1', JSON.stringify(base));
      const docJson = mkDoc('My Map');
      const r1 = window.__outrun.editor.loadDoc(docJson);
      let slug1 = '';
      try { slug1 = JSON.parse(window.__outrun.editor.saveDoc()).meta.slug; } catch { /* counted below */ }
      // Simulate dropDoc('my-map'): the blocking slot leaves the store.
      const mid = JSON.parse(localStorage.getItem('outrun86:editmaps:v1') ?? '{}');
      delete mid['my-map'];
      localStorage.setItem('outrun86:editmaps:v1', JSON.stringify(mid));
      // Reload the same name: the slug re-derives to 'my-map'; the stale
      // 'my-map-2' must be swept by storeDoc's one-slot-per-name invariant.
      const r2 = window.__outrun.editor.loadDoc(docJson);
      let slug2 = '';
      let threw = null;
      try { slug2 = JSON.parse(window.__outrun.editor.saveDoc()).meta.slug; }
      catch (e) { threw = String(e?.message ?? e); }
      const keys = Object.keys(JSON.parse(localStorage.getItem('outrun86:editmaps:v1') ?? '{}'));
      return { r1ok: r1.ok, r2ok: r2.ok, slug1, slug2, threw, hasOld: keys.includes('my-map-2'), hasNew: keys.includes('my-map') };
    });
    assert(drift.r1ok === true && drift.r2ok === true, 'drift scenario: both loads ok');
    assert(drift.slug1 === 'my-map-2',
      `drift: blocked first load derives my-map-2 (got "${drift.slug1}")`);
    assert(drift.threw === null,
      `drift: saveDoc does NOT false-throw after the reload (got ${drift.threw})`);
    assert(drift.slug2 === 'my-map' && drift.hasNew && !drift.hasOld,
      `drift: reload sweeps the stale slot (slug "${drift.slug2}", my-map present: ${drift.hasNew}, my-map-2 gone: ${!drift.hasOld})`);
  }

  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S4 mapDoc');