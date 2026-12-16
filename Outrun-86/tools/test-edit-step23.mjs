// S23 auto-test — neutral light (expansion plan D11): the editor white room
// is the entry default (no prior choice), the TIME OF DAY list carries it,
// mood switches still re-grade skirt/haze/ridge, the in-session pick survives
// re-entry, and race start ignores the editor mood (existing rule).
// Run: node tools/test-edit-step23.mjs (dev server on :5199).
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, '..', 'evidence', 'editmode');

const { browser, page, errors } = await launch();
try {
  await setMark(page);

  // Re-grade surface census: skirt disc (CircleGeometry r=1000), ridge ring
  // (CylinderGeometry r=1100 — the mood-keyed texture cache swaps its map),
  // haze bands (RingGeometry ShaderMaterials carrying uColor+uStrength — the
  // only ones) + the two global readouts (exposure, fog colour). Geometry-
  // targeted so the census cannot drift onto unrelated meshes (the contact-
  // shadow radials are also mapped basics).
  const surfaces = () => page.evaluate(() => {
    const out = {
      exposure: window.__outrun.kit.renderer.toneMappingExposure,
      fog: window.__outrun.scene.fog ? window.__outrun.scene.fog.color.getHex() : -1,
      skirt: -1, ridge: '', haze: -1,
    };
    window.__outrun.scene.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      const m = o.material;
      const g = o.geometry;
      if (g.type === 'CircleGeometry' && g.parameters.radius === 1000) {
        out.skirt = m.color.getHex();
      } else if (g.type === 'CylinderGeometry' && g.parameters.radiusTop === 1100 && m.map) {
        out.ridge = m.map.uuid;
      } else if (out.haze === -1 && g.type === 'RingGeometry' && m.type === 'ShaderMaterial' &&
                 m.uniforms.uColor && m.uniforms.uStrength) {
        out.haze = m.uniforms.uColor.value.getHex();
      }
    });
    return out;
  });
  const mood = () => page.evaluate(() => window.__outrun.editor.mood());

  // ── 1. Title baseline: the sunset menu look (phase 24 rule).
  const m0 = await mood();
  assert(m0 === 'sunset', `title rides the sunset menu look (got ${m0})`);

  // ── 2. Enter edit with NO prior choice → the white room (D11 default).
  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (entered) {
    const m1 = await mood();
    assert(m1 === 'neutral', `edit entry with no prior choice lands on neutral (got ${m1})`);
    const skyState = await page.evaluate(() => ({
      dome: window.__outrun.sky.dome.visible,
      addon: window.__outrun.sky.addon.visible,
      fogHex: window.__outrun.scene.fog.color.getHex(),
      exposure: window.__outrun.kit.renderer.toneMappingExposure,
    }));
    assert(skyState.dome === true && skyState.addon === false,
      `neutral is a dome mood (dome ${skyState.dome}, addon ${skyState.addon})`);
    assert(skyState.fogHex === 0xb8b8b8,
      `neutral fog is flat light grey 0xb8b8b8 (got 0x${skyState.fogHex.toString(16)})`);
    assert(Math.abs(skyState.exposure - 1.0) < 1e-6,
      `neutral exposure is the 1.0 reference (got ${skyState.exposure})`);

    // ── 3. The TIME OF DAY list carries neutral + mirrors the session.
    const sel = await page.evaluate(() => {
      const el = document.querySelector('[data-set-mood]');
      return el ? { has: !!el.querySelector('option[value="neutral"]'), value: el.value } : null;
    });
    assert(sel !== null && sel.has, 'the mood dropdown lists neutral');
    assert(sel !== null && sel.value === 'neutral',
      `the dropdown mirrors the session (value ${sel ? sel.value : 'n/a'})`);

    // ── 4. Switching moods still re-grades skirt/haze/ridge (applyMood path).
    const before = await surfaces();
    await page.evaluate(() => window.__outrun.editor.setMood('day'));
    const after = await surfaces();
    assert(before.skirt !== -1 && after.skirt !== -1 && before.skirt !== after.skirt,
      `skirt re-grades 0x${before.skirt.toString(16)} → 0x${after.skirt.toString(16)}`);
    assert(before.ridge !== '' && after.ridge !== '' && before.ridge !== after.ridge,
      'ridge texture re-grades (mood-keyed cache swaps)');
    assert(before.haze !== -1 && after.haze !== -1 && before.haze !== after.haze,
      `haze bands re-tint 0x${before.haze.toString(16)} → 0x${after.haze.toString(16)}`);
    assert(Math.abs(before.exposure - after.exposure) > 1e-6,
      `exposure follows the mood (${before.exposure} → ${after.exposure})`);
    assert(before.fog !== after.fog,
      `fog follows the mood (0x${before.fog.toString(16)} → 0x${after.fog.toString(16)})`);

    // ── 5. The DOM select path applies + records the pick (real-user route).
    await page.evaluate(() => {
      const el = document.querySelector('[data-set-mood]');
      el.value = 'night';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const mNight = await mood();
    assert(mNight === 'night', `the dropdown change applies night (got ${mNight})`);

    // ── 6. Exit → the title mood returns (the editor mood never leaks).
    await page.evaluate(() => window.__outrun.exitEdit());
    const titled = await waitFor(page, () => window.__outrun.mode === 'title', 'exitEdit → title');
    const mTitle = await mood();
    assert(titled && mTitle === 'sunset', `exit re-applies the title mood (got ${mTitle})`);

    // ── 7. Re-enter: the in-session pick survives (D11 keeps the user's
    // previous choice inside the session — neutral is only the NO-choice
    // default, it never overrides a pick).
    await page.evaluate(() => window.__outrun.enterEdit());
    const reentered = await waitFor(page, () => window.__outrun.mode === 'edit', 're-enter edit');
    const mAgain = await mood();
    assert(reentered && mAgain === 'night', `re-entry keeps the session pick (got ${mAgain})`);

    // ── 8. 📸 Evidence: back to neutral for the white-room shot. Aerial over
    // the track's first samples (S8 idiom) — the flat grey room reads.
    await page.evaluate(() => window.__outrun.editor.setMood('neutral'));
    assert(await mood() === 'neutral', 'setMood(neutral) re-lands the white room');
    await page.evaluate(() => {
      const s = window.__outrun.spine.samples[0];
      window.__outrun.editor.setCamPose([s.x, 70, s.z + 2], 0, 86);
    });
    await sleep(2500); // swiftshader: let the framed frames land
    mkdirSync(EVIDENCE, { recursive: true });
    await page.screenshot({ path: join(EVIDENCE, 's23-neutral.jpeg'), type: 'jpeg', quality: 88 });
    console.log('  shot evidence/editmode/s23-neutral.jpeg');

    // ── 9. Race start ignores the editor mood (existing rule, D11): the
    // track def's mood wins over the remembered session pick.
    await page.evaluate(() => window.__outrun.exitEdit());
    await waitFor(page, () => window.__outrun.mode === 'title', 'exitEdit → title (race prep)');
    const trackMood = await page.evaluate(() => window.__outrun.spine.def.mood);
    // Guarded start: a rejected evaluate (e.g. a throw inside the dip's
    // swap) must surface as a diagnostic, not as a silent timeout.
    let startErr = null;
    try {
      await page.evaluate(() => window.__outrun.start('quickRace'));
    } catch (e) { startErr = String(e); }
    // Node-side poll (S13 drive-poll idiom), NOT page.waitForFunction: at
    // the S23 suite gate an in-page poll sat blind for the full 30 s while
    // the page itself was responsive and the race state was already correct
    // (diag at timeout: mode drive + race obj). Polling from node is immune
    // to that in-page stall.
    const raceUp = async (ms) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const ok = await page.evaluate(
          () => window.__outrun.mode === 'drive' && window.__outrun.race !== null,
        ).catch(() => false);
        if (ok) return true;
        await sleep(300);
      }
      return false;
    };
    let racing = await raceUp(30000);
    if (!racing) {
      // Diagnostics: the cause must be visible, not guessed.
      const diag = await page.evaluate(() => ({
        mode: window.__outrun.mode,
        race: window.__outrun.race === null ? 'null' : 'obj',
        activeMode: window.__outrun.activeMode,
        mood: window.__outrun.editor.mood(),
        spineMood: window.__outrun.spine.def.mood,
      })).catch((e) => ({ err: String(e) }));
      console.error(`       (diag: startErr=${startErr} ${JSON.stringify(diag)})`);
      // One retry: a swallowed dip swap under load must not kill the suite.
      try { await page.evaluate(() => window.__outrun.start('quickRace')); } catch { /* reported above */ }
      racing = await raceUp(30000);
    }
    assert(racing, 'quickRace starts from the title');
    const raceMood = await mood();
    assert(raceMood === trackMood,
      `race start applies the track mood "${trackMood}", not the editor pick (got ${raceMood})`);
  }

  // 10. No page/console errors across the whole run.
  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S23 neutral light');