// S2 auto-test — EditorCam fly camera, entry pose, pointer-lock policy.
// Build plan: docs/edit-mode-build-plan.md §S2. Run: node tools/test-edit-step2.mjs
// (dev server on :5199)
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, guardReset, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, '..', 'evidence', 'editmode');

const { browser, page, errors } = await launch();
try {
  await setMark(page);

  // 1. Entry pose: high above the track centre, finite, looking at the spine.
  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (entered) {
    const pose = await page.evaluate(() => window.__outrun.editor.getCamPose());
    const centre = await page.evaluate(() => {
      const s = window.__outrun.spine.samples;
      let cx = 0, cz = 0;
      for (const p of s) { cx += p.x; cz += p.z; }
      return [cx / s.length, cz / s.length];
    });
    assert(Number.isFinite(pose.pos[0]) && Number.isFinite(pose.pos[1]) && Number.isFinite(pose.pos[2]),
      'entry pose finite');
    assert(pose.pos[1] >= 150, `entry height >= 150 (got ${pose.pos[1].toFixed(1)})`);
    const dx = pose.pos[0] - centre[0], dz = pose.pos[2] - centre[1];
    const radius = await page.evaluate(() => {
      const s = window.__outrun.spine.samples;
      let cx = 0, cz = 0;
      for (const p of s) { cx += p.x; cz += p.z; }
      cx /= s.length; cz /= s.length;
      let r = 0;
      for (const p of s) r = Math.max(r, Math.hypot(p.x - cx, p.z - cz));
      return r;
    });
    // Tight bound (S2 review finding 3): the entry sits EXACTLY at the centre,
    // so a radius*1.5 cap would be vacuous — assert < 1 m instead.
    assert(Math.hypot(dx, dz) < 1.0,
      `entry x/z at the spine centre (< 1 m; got ${Math.hypot(dx, dz).toFixed(3)}, radius ${radius.toFixed(1)})`);
    // 📸 Evidence: the brief's "seen from above at a distance" shot.
    await sleep(2000); // swiftshader: let the entry frame land
    mkdirSync(EVIDENCE, { recursive: true });
    await page.screenshot({ path: join(EVIDENCE, 's2-entry-pose.jpeg'), type: 'jpeg', quality: 88 });
    console.log('  shot evidence/editmode/s2-entry-pose.jpeg');
  }

  // 2. setCamPose/getCamPose round-trip (synchronous, 1e-3).
  const rt = await page.evaluate(() => {
    window.__outrun.editor.setCamPose([10, 200, 30], 90, -30);
    const got = window.__outrun.editor.getCamPose();
    const cam = window.__outrun.camera.position;
    return { got, cam: [cam.x, cam.y, cam.z] };
  });
  const dPos = Math.hypot(rt.got.pos[0] - 10, rt.got.pos[1] - 200, rt.got.pos[2] - 30);
  assert(dPos < 1e-3 && Math.abs(rt.got.yaw - 90) < 1e-9 && Math.abs(rt.got.pitch + 30) < 1e-9,
    'setCamPose/getCamPose round-trips (pos 1e-3, yaw 90, pitch -30)');
  const dCam = Math.hypot(rt.cam[0] - 10, rt.cam[1] - 200, rt.cam[2] - 30);
  assert(dCam < 1e-3, 'camera.position written synchronously by setCamPose');

  // 3. Default control mode.
  assert(await page.evaluate(() => window.__outrun.editor.controlMode) === 'free',
    'controlMode defaults to free');

  // 4. KeyX pointer-lock toggle: headless has no user activation — the request
  //    must fail silently, not throw (policy state asserted in review, not here).
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyX' })));
  await sleep(300);
  assert(await page.evaluate(() => window.__outrun.mode) === 'edit', 'KeyX did not disturb edit state');

  // 5. WASD smoke: held W moves the camera (>0.5 m over 800 ms at 40 m/s).
  const before = await page.evaluate(() => window.__outrun.editor.getCamPose().pos);
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' })));
  await sleep(800);
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' })));
  const after = await page.evaluate(() => window.__outrun.editor.getCamPose().pos);
  const moved = Math.hypot(after[0] - before[0], after[1] - before[1], after[2] - before[2]);
  assert(moved > 0.5, `WASD integration moves the camera (got ${moved.toFixed(2)} m)`);

  // 6. Exit lands on title AND the edit listeners detach. (S2 review finding 1:
  //    a mode check alone is vacuous — the title screen maps W to cycleTrack —
  //    so assert the attach observable directly.)
  await page.evaluate(() => window.__outrun.exitEdit());
  await waitFor(page, () => window.__outrun.mode === 'title', 'exitEdit → title');
  assert(await page.evaluate(() => window.__outrun.editor.attached) === false,
    'editorCam listeners detached after exitEdit');
  // A stray W after exit must not re-attach or move anything: the title
  // screen owns W (cycleTrack), and editorCam stays detached.
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' })));
  await sleep(300);
  assert(await page.evaluate(() => window.__outrun.editor.attached) === false,
    'stray W after exit does not re-attach the editor camera');

  // 7. Zero page/console errors across the run.
  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S2 EditorCam');
