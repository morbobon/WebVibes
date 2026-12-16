// S13 auto-test — item colliders (expansion plan D4): catalog defaults,
// per-item override (hook + panel checkbox), ghost exclusion, doc
// round-trip, and the player-vehicle contact contract (drive into a tree).
// Run: node tools/test-edit-step13.mjs (dev server on :5199).
// Placement anchors on spine sample 0 + its side vector (S6 idiom) so every
// coordinate is deterministic headless; the drive run picks the straightest
// sample of the middle third so the tangent-ahead tree stays on the path.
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
    // §8 readiness: both default-ON (pine) and default-OFF (shrub) kinds.
    const catOk = await waitFor(page, () => {
      const ids = new Set(window.__outrun.editor.catalog().map((e) => e.id));
      return ids.has('veg:pine') && ids.has('veg:shrub') && ids.has('veg:rock');
    }, 'catalog ready (veg:pine + veg:shrub + veg:rock)', 15000);

    if (catOk) {
      const frame = await page.evaluate(() => {
        const s = window.__outrun.spine.samples[0];
        return { x: s.x, z: s.z, sx: s.sx, sz: s.sz, tx: s.tx, tz: s.tz };
      });
      const at = (lat) => [frame.x + frame.sx * lat, frame.z + frame.sz * lat];
      const clean = () => page.evaluate(() => {
        const ed = window.__outrun.editor;
        for (const it of ed.getItems()) ed.removeItem(it.id);
      });
      const probe = (x, z) =>
        page.evaluate(([px, pz]) => window.__outrun.editor.colliderProbe(px, pz), [x, z]);
      const count = () => page.evaluate(() => window.__outrun.editor.colliderCount());

      await clean();

      // ── 1. Catalog defaults (D4): ON kinds place a body, OFF kinds do not.
      const [xp, zp] = at(60);
      const [xs, zs] = at(80);
      const [xr, zr] = at(100);
      const idPine = await page.evaluate(([x, z]) =>
        window.__outrun.editor.addItem('veg:pine', [x, 0, z]), [xp, zp]);
      const idShrub = await page.evaluate(([x, z]) =>
        window.__outrun.editor.addItem('veg:shrub', [x, 0, z]), [xs, zs]);
      const idRock = await page.evaluate(([x, z]) =>
        window.__outrun.editor.addItem('veg:rock', [x, 0, z]), [xr, zr]);
      const pineHit = await probe(xp, zp);
      assert(pineHit.hit === true,
        `veg:pine (default ON): downward ray hits its body (got ${JSON.stringify(pineHit)})`);
      const shrubHit = await probe(xs, zs);
      assert(shrubHit.hit === false,
        `veg:shrub (default OFF): no body under the ray (got ${JSON.stringify(shrubHit)})`);
      const rockHit = await probe(xr, zr);
      assert(rockHit.hit === true, `veg:rock (default ON): body present (got ${JSON.stringify(rockHit)})`);
      const n1 = await count();
      assert(n1 === 2, `colliderCount === 2 with two ON defaults (got ${n1})`);

      // ── 2. Per-item override via the hook, no reload (D4 checkbox data).
      await page.evaluate((id) => window.__outrun.editor.transformItem(id, { collider: false }), idPine);
      const offHit = await probe(xp, zp);
      assert(offHit.hit === false, `transformItem collider:false removes the body (got ${JSON.stringify(offHit)})`);
      assert(await count() === 1, 'count drops to 1 after the OFF toggle');
      await page.evaluate((id) => window.__outrun.editor.transformItem(id, { collider: true }), idShrub);
      const forcedHit = await probe(xs, zs);
      assert(forcedHit.hit === true, `shrub forced ON places a body (got ${JSON.stringify(forcedHit)})`);
      await page.evaluate((id) => window.__outrun.editor.transformItem(id, { collider: true }), idPine);
      assert((await probe(xp, zp)).hit === true, 'pine forced back ON re-places the body');
      assert(await count() === 3, 'count back to 3 (pine + shrub forced, rock default)');

      // ── 3. Panel checkbox: effective state in, explicit flag out (D4 UI).
      // The ITEM section body is built at boot (wireItemSection) — the
      // checkbox exists whether or not the section is open; drive it with a
      // change event (house pattern: dispatch, don't assume visibility).
      await page.evaluate((id) => window.__outrun.editor.select(id), idShrub);
      await sleep(120); // syncItemPanel runs on the selection callback
      const cbState = await page.evaluate(() => {
        const cb = document.querySelector('[data-item-collider]');
        return { exists: !!cb, checked: cb ? cb.checked : null, disabled: cb ? cb.disabled : null };
      });
      assert(cbState.exists && cbState.checked === true && cbState.disabled === false,
        `panel checkbox mirrors the forced-ON shrub (got ${JSON.stringify(cbState)})`);
      const flags = await page.evaluate(([p, r]) => {
        const items = window.__outrun.editor.getItems();
        const byId = Object.fromEntries(items.map((it) => [it.id, it]));
        return { pine: byId[p].collider, rockHas: 'collider' in byId[r] };
      }, [idPine, idRock]);
      assert(flags.pine === true && flags.rockHas === false,
        `explicit flag serialises, defaults stay keyless (got ${JSON.stringify(flags)})`);
      // DOM toggle → record flag + body follow.
      const domToggle = await page.evaluate((id) => {
        window.__outrun.editor.select(id);
        const cb = document.querySelector('[data-item-collider]');
        cb.checked = false;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
        return window.__outrun.editor.getItems().find((it) => it.id === id).collider;
      }, idShrub);
      assert(domToggle === false, `checkbox change writes collider:false (got ${JSON.stringify(domToggle)})`);
      assert((await probe(xs, zs)).hit === false, 'checkbox OFF removed the shrub body');
      await page.evaluate((id) => {
        const cb = document.querySelector('[data-item-collider]');
        cb.checked = true;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
      }, idShrub);
      assert((await probe(xs, zs)).hit === true, 'checkbox ON re-placed the shrub body');

      // ── 4. Ghost exclusion (plan §2): the drag ghost owns no body; the
      // original's body stays put until the commit moves it.
      const [gx, gz] = at(66);
      const beforeDrag = await count();
      await page.evaluate(() => window.__outrun.editor.select(null));
      await page.evaluate((id) => window.__outrun.editor.select(id), idPine);
      const drag = await page.evaluate(([x, z]) => {
        const ok = window.__outrun.editor.moveSelected([x, z]);
        let ghost = false;
        window.__outrun.scene.traverse((o) => { if (o.name === 'ghost') ghost = true; });
        return { ok, ghost, state: window.__outrun.editor.getGhostState() };
      }, [gx, gz]);
      assert(drag.ok && drag.ghost && drag.state === 'moving',
        `moveSelected spawned the ghost (got ${JSON.stringify(drag)})`);
      assert(await count() === beforeDrag,
        `the ghost adds no body (count stayed ${beforeDrag})`);
      const duringDrag = await page.evaluate(([ox, oz, nx, nz]) => ({
        old: window.__outrun.editor.colliderProbe(ox, oz).hit,
        new: window.__outrun.editor.colliderProbe(nx, nz).hit,
      }), [xp, zp, gx, gz]);
      assert(duringDrag.old === true && duringDrag.new === false,
        `mid-drag the body still sits at the original (got ${JSON.stringify(duringDrag)})`);
      await page.evaluate(() => window.__outrun.editor.commitMove());
      assert(await count() === beforeDrag, 'commit keeps one body (no duplicate)');
      const afterCommit = await page.evaluate(([ox, oz, nx, nz]) => ({
        old: window.__outrun.editor.colliderProbe(ox, oz).hit,
        new: window.__outrun.editor.colliderProbe(nx, nz).hit,
      }), [xp, zp, gx, gz]);
      assert(afterCommit.old === false && afterCommit.new === true,
        `commit moved the body to the ghost position (got ${JSON.stringify(afterCommit)})`);

      // ── 5. Doc round-trip (S13 contract): the flag survives save → load.
      await page.evaluate(() => {
        window.__outrun.editor.setMeta({ name: `S13 Collider ${Date.now()}` });
      });
      const saved = await page.evaluate(() => window.__outrun.editor.saveDoc());
      const parsed = JSON.parse(saved);
      const savedPine = parsed.items.find((it) => it.id === idPine);
      const savedRock = parsed.items.find((it) => it.id === idRock);
      assert(savedPine && savedPine.collider === true,
        `saved doc carries the explicit flag (got ${JSON.stringify(savedPine && savedPine.collider)})`);
      assert(savedRock && !('collider' in savedRock),
        'an untoggled record serialises no collider key (byte-stable)');
      const loaded = await page.evaluate((json) => window.__outrun.editor.loadDoc(json), saved);
      assert(loaded.ok === true, `loadDoc ok (got ${JSON.stringify(loaded)})`);
      const reloaded = await page.evaluate(() => window.__outrun.editor.getItems());
      const rp = reloaded.find((it) => it.id === idPine);
      const rr = reloaded.find((it) => it.id === idRock);
      assert(rp && rp.collider === true, `reloaded record keeps collider:true (got ${JSON.stringify(rp && rp.collider)})`);
      assert(rr && !('collider' in rr), 'reloaded untoggled record stays keyless');
      // Bodies rebuilt with the load (setItems → sync).
      const rpPos = rp.position;
      const reloadProbe = await page.evaluate(([x, z]) =>
        window.__outrun.editor.colliderProbe(x, z).hit, [rpPos[0], rpPos[2]]);
      assert(reloadProbe === true, 'the reloaded ON-default item has its body back');
      await clean();
      assert(await count() === 0, 'clean session drops every body');

      // ── 6. Player-vehicle contact: the car hits a placed tree and its
      // speed collapses, no tunnel. Straightest sample of the middle third;
      // the tree rides the tangent 10 m ahead; the chassis-forward check
      // picks the side the car faces (placeAt orients along the spine, but
      // the test must not assume the sign).
      // M3 idiom: clearField() disposes EVERY fleet — a civvy crossing the
      // corridor is collision contamination for a handling probe (the tree
      // sits at lateral 0, dead centre of the civvy lanes).
      //
      // Setup accommodation (build-plan rule 6, S8's "generous window"
      // sibling): the swiftshader throttle ramp is glacial (~0.24 → 6 m/s
      // over 30 s wall), so leaning on KeyW to cover 10 m never arrives in
      // a sane window. Instead the chassis gets a deterministic velocity
      // push straight at the tree (setLinvel) — the COLLISION itself is
      // fully real (Rapier solver contact collapses the speed), only the
      // approach is pre-seeded. Probe-verified 2026-12-16: 14 m/s push →
      // contact at ~4.5 m, forwardSpeed 13.9 → −0.2.
      await page.evaluate(() => window.__outrun.clearField());
      const spot = await page.evaluate(() => {
        const S = window.__outrun.spine.samples;
        const lo = Math.floor(S.length / 3), hi = Math.floor((2 * S.length) / 3);
        let best = Math.floor(S.length / 2), bestK = Infinity;
        for (let i = lo; i < hi; i++) {
          if (Math.abs(S[i].curvature) < bestK) { bestK = Math.abs(S[i].curvature); best = i; }
        }
        return { i: best, x: S[best].x, z: S[best].z, tx: S[best].tx, tz: S[best].tz, k: bestK };
      });
      await page.evaluate(() => { window.__outrun.editor.controlMode = 'freeDrive'; });
      await page.evaluate(([x, z]) => window.__outrun.editor.driveTo(x, z), [spot.x, spot.z]);
      const facing = await page.evaluate(() => {
        const ou = window.__outrun;
        const q = ou.vehicle.chassis.rotation();
        const v = new ou.THREE.Vector3(0, 0, -1)
          .applyQuaternion(new ou.THREE.Quaternion(q.x, q.y, q.z, q.w));
        return { fx: v.x, fz: v.z };
      });
      const dot = facing.fx * spot.tx + facing.fz * spot.tz;
      assert(Math.abs(dot) > 0.85,
        `chassis seated along the spine (|forward·tangent| ${Math.abs(dot).toFixed(2)} > 0.85)`);
      const dir = dot >= 0 ? 1 : -1;
      const treeX = spot.x + spot.tx * 10 * dir;
      const treeZ = spot.z + spot.tz * 10 * dir;
      await page.evaluate(([x, z]) => window.__outrun.editor.addItem('veg:pine', [x, 0, z]), [treeX, treeZ]);
      // Deterministic push straight at the tree (see the accommodation note).
      await page.evaluate(([fx, fz]) => {
        const ou = window.__outrun;
        const m = Math.hypot(fx, fz) || 1;
        ou.vehicle.chassis.setLinvel({ x: (fx / m) * 14, y: 0, z: (fz / m) * 14 }, true);
      }, [facing.fx, facing.fz]);
      // Poll for the contact: speed collapses from the ~14 m/s push while
      // the car is close to the tree. generous window per rule 6.
      let stop = null;
      let minDist = Infinity;
      let peakSpeed = 0;
      const t0 = Date.now();
      while (Date.now() - t0 < 45000) {
        const s = await page.evaluate(([tx, tz]) => {
          const ou = window.__outrun;
          const t = ou.vehicle.chassis.translation();
          return { sp: ou.vehicle.forwardSpeed, d: Math.hypot(t.x - tx, t.z - tz) };
        }, [treeX, treeZ]);
        minDist = Math.min(minDist, s.d);
        peakSpeed = Math.max(peakSpeed, Math.abs(s.sp));
        if (Math.abs(s.sp) < 2 && s.d < 6) { stop = s; break; }
        await sleep(350);
      }
      if (!stop) {
        const diag = await page.evaluate(([tx, tz, md]) => {
          const ou = window.__outrun;
          const t = ou.vehicle.chassis.translation();
          return {
            sp: +ou.vehicle.forwardSpeed.toFixed(2),
            d: +Math.hypot(t.x - tx, t.z - tz).toFixed(1),
            minDist: +md.toFixed(1),
          };
        }, [treeX, treeZ, minDist]).catch(() => null);
        console.error(`       (diagnostics: ${JSON.stringify(diag)})`);
      }
      assert(stop !== null,
        `the car hit the placed tree: speed collapsed near it (minDist ${minDist.toFixed(1)} m)`);
      // The push genuinely accelerated before the contact — so the speed
      // drop is the COLLISION, not a car that never moved.
      assert(peakSpeed > 8,
        `the push reached speed before contact (peak ${peakSpeed.toFixed(1)} m/s > 8)`);
      assert(minDist >= 1.5,
        `no tunnel: the chassis never got within 1.5 m of the trunk (minDist ${minDist.toFixed(2)})`);
      assert(stop.d < 6, `the car stopped AT the tree (final dist ${stop.d.toFixed(1)} m)`);

      // 📸 Evidence (plan S13): the car stopped at a placed tree. Day mood
      // for readability (S6/S8 idiom — the dusk city swallows unlit props;
      // session-only, editDoc untouched) + a three-quarter camera off the
      // car–tree axis so the pair reads, not just the headlight pool.
      await page.evaluate(() => {
        const ou = window.__outrun;
        const ed = ou.editor;
        ed.setMood('day');
        const t = ou.vehicle.chassis.translation();
        const items = ed.getItems();
        const tree = items[items.length - 1]; // the drive test's pine
        const dx = tree.position[0] - t.x, dz = tree.position[2] - t.z;
        const len = Math.hypot(dx, dz) || 1;
        const ux = dx / len, uz = dz / len; // car→tree unit
        const mx = (t.x + tree.position[0]) / 2;
        const mz = (t.z + tree.position[2]) / 2;
        const cx = mx - uz * 7 - ux * 3; // perpendicular three-quarter
        const cz = mz + ux * 7 - uz * 3;
        const cy = 4.5;
        const lx = mx - cx, ly = 1.2 - cy, lz = mz - cz;
        const yaw = Math.atan2(-lx, -lz) * 180 / Math.PI;
        const pitch = Math.atan2(-ly, Math.hypot(lx, lz)) * 180 / Math.PI;
        ed.setCamPose([cx, cy, cz], yaw, pitch);
      });
      await sleep(2500); // swiftshader: let the framed frames land
      mkdirSync(EVIDENCE, { recursive: true });
      await page.screenshot({ path: join(EVIDENCE, 's13-collider.jpeg'), type: 'jpeg', quality: 88 });
      console.log('  shot evidence/editmode/s13-collider.jpeg');
    }

    // 7. No page/console errors across the whole run.
    assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
    if (errors.length) console.error(errors.slice(0, 8).join('\n'));
  }
} finally {
  await browser.close();
}
summary('S13 item colliders');
