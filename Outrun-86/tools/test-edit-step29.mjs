// S29 standalone test — operator 2026-12-17 interaction batch:
//   click-to-select world kinds (kit / road / terrain), wheel-rotate the
//   picked kit piece, Delete removes it, and the EDITOR panel's PLAY TRACK
//   button puts the edited map live as a quick race.
// Run: node tools/test-edit-step29.mjs (dev server on :5199).
// Contracts:
//   1. TRACK + Straight places a kit piece; the camera FRAMES it (the default
//      edit pose can leave it off-screen); a real mouse click ON it picks it
//      (worldSel.kit = 0, readout 'sel #0', TRACK active);
//   2. the wheel over the pick rotates it (+5°/notch, deltaY < 0);
//   3. a click on the road ribbon swaps the pick to road (worldSel.road);
//   4. a click on the terrain activates terrain (worldSel.terrain + the
//      TERRAIN section opens);
//   5. re-pick + Delete removes the kit piece (census back to 0);
//   6. PLAY TRACK saves the doc and races it (mode → drive);
//   7. no page/console errors.
// Aiming discipline (four hard-won lessons from the first runs):
//   - every projection is bounds-checked INSIDE the viewport — a click at
//     off-screen coords hits nothing;
//   - nodeEditor grabs clicks on its handle spheres via a mesh raycast and
//     stops propagation (S16's gizmo-priority) — a candidate whose ray hits
//     any handle is rejected, mirroring nodeEditor.onDown exactly;
//   - the router classifies ONLY its nearest hit (hits[0]), so an aim that
//     grazes past the strip edge selects the terrain behind it — every
//     candidate is raycast against the router's own targets (kitDocLayer
//     children / road-ribbon / terrain) and must classify to the wanted kind;
//   - occlusion is real: from the shallow edit pose the road ribbon sits in
//     a terrain shadow (every oblique ray hits kit or terrain first), so the
//     road phase re-frames steeply overhead before aiming.
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const { browser, page, errors } = await launch();
try {
  await setMark(page);
  await page.evaluate(() => window.__outrun.enterEdit());
  const ok = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (ok) {
    // ── aim helper: every candidate screen point that (a) is inside the
    //    viewport, (b) whose ray misses every node-edit handle (no grab),
    //    and (c) whose router-raycast hits `kind` FIRST (mirrors
    //    routeWorldPick's hits[0] walk). Returns the list of screen points. ──
    const verifiedAims = (kind, pts) => page.evaluate(([k, ps]) => {
      const u = window.__outrun;
      let nodeRoot = null, kitRoot = null;
      const terr = [];
      const ribbons = [];
      u.scene.traverse((o) => {
        if (!nodeRoot && o.name === 'node-edit') nodeRoot = o;
        if (!kitRoot && o.userData.viewTag === 'kit-roads') kitRoot = o;
        if (o.userData.viewTag === 'terrain') terr.push(o);
        if (o.name === 'road-ribbon' && o.visible) ribbons.push(o); // router mirror: EVERY chunk
      });
      const targets = kitRoot ? [...kitRoot.children] : [];
      targets.push(...ribbons);
      targets.push(...terr);
      const handles = nodeRoot ? nodeRoot.children : [];
      const pieces = u.editor.kitPieces().length;
      const W = window.innerWidth, H = window.innerHeight;
      const rect = u.kit.renderer.domElement.getBoundingClientRect();
      const ray = new u.THREE.Raycaster();
      const ndc = new u.THREE.Vector2();
      const cast = (at) => {
        ndc.set(((at[0] - rect.left) / rect.width) * 2 - 1, -((at[1] - rect.top) / rect.height) * 2 + 1);
        ray.setFromCamera(ndc, u.camera);
        return ray;
      };
      const out = [];
      for (const p of ps) {
        const at = u.worldToScreen(p[0], p[1], p[2]);
        if (!at || at[0] < 8 || at[0] > W - 8 || at[1] < 8 || at[1] > H - 8) continue;
        cast(at); // point the shared raycaster at this screen position
        if (handles.length > 0 && ray.intersectObjects(handles, false).length > 0) continue; // grab zone
        const hits = ray.intersectObjects(targets, true);
        if (!hits.length) continue;
        // classify hits[0] exactly like routeWorldPick
        let node = hits[0].object, kitChild = null;
        while (node) { if (kitRoot && node.parent === kitRoot) { kitChild = node; break; } node = node.parent; }
        let got = null;
        if (kitChild) {
          const idx = kitRoot.children.indexOf(kitChild);
          if (idx >= 0 && idx < pieces) got = 'kit';
        }
        if (!got) {
          node = hits[0].object;
          while (node) {
            if (node.name === 'road-ribbon') { got = 'road'; break; }
            if (node.userData.viewTag === 'terrain') { got = 'terrain'; break; }
            node = node.parent;
          }
        }
        if (got === k) out.push(at);
      }
      return out;
    }, [kind, pts]);

    // Clicks verified candidates until worldSel matches the wanted kind.
    // An item/dressing pick can eat a click the router would have handled
    // (itemLayer owns those picks) — those leave worldSel at its previous
    // value, so the loop simply moves to the next candidate.
    const clickUntil = async (kind, pts, cap = 10) => {
      const aims = await verifiedAims(kind, pts);
      let sel = null;
      for (const at of aims.slice(0, cap)) {
        await page.mouse.click(at[0], at[1]);
        await sleep(350);
        sel = await page.evaluate(() => window.__outrun.editor.worldSel());
        const match = kind === 'kit' ? sel.kit === 0
          : kind === 'road' ? sel.road === true && sel.kit === -1
            : sel.terrain === true && sel.kit === -1 && sel.road === false;
        if (match) return { aims: aims.length, tried: aims.slice(0, cap).length, sel };
      }
      return { aims: aims.length, tried: Math.min(cap, aims.length), sel };
    };

    // The rendered piece's world position (kit-doc node) + doc yaw.
    const pieceInfo = () => page.evaluate(() => {
      const u = window.__outrun;
      const p = u.editor.kitPieces()[0];
      let node = null;
      u.scene.traverse((o) => { if (!node && o.name === 'kit-doc-straight') node = o; });
      const T = node ? node.getWorldPosition(new u.THREE.Vector3()) : { x: p.x, y: 0, z: p.z };
      return { T: T.toArray(), yaw: p.yawDeg };
    });
    // Orientation-agnostic candidate field around the piece: polar rings at
    // 1..8 m (the strip is 16 m long, so every ring point within 8 m lies on
    // or beside it — the raycast filter keeps only true strip hits).
    const kitPts = (T) => {
      const pts = [[T[0], T[1], T[2]]];
      for (const r of [1.5, 3, 4.5, 6, 7.5]) {
        for (let a = 0; a < 24; a++) {
          const th = (a * Math.PI) / 12;
          pts.push([T[0] + r * Math.cos(th), T[1], T[2] + r * Math.sin(th)]);
        }
      }
      return pts;
    };
    // Spine samples near the piece (road candidates) + lateral offsets
    // (terrain candidates).
    const spinePts = () => page.evaluate(() => {
      const u = window.__outrun;
      const s = u.spine.samples;
      const p = u.editor.kitPieces()[0];
      let best = 0, bd = Infinity;
      s.forEach((q, qi) => {
        const d = Math.hypot(q.x - p.x, q.z - p.z);
        if (d < bd) { bd = d; best = qi; }
      });
      const road = [3, -3, 6, -6, 10, -10, 15, -15, 20, -20].map((off) => {
        const q = s[Math.min(s.length - 1, Math.max(0, best + off))];
        return [q.x, q.elev, q.z];
      });
      const q0 = s[best];
      // lateral offsets sized for the steep road-phase pose (visible ground
      // radius ~18–35 m around the piece)
      const terr = [12, -12, 18, -18, 25, -25, 35, -35].map((off) => [q0.x + q0.sx * off, 0, q0.z + q0.sz * off]);
      return { road, terr };
    });

    // ── 1. Place via the panel row, frame the camera, real-mouse pick. ─────
    await page.click('[data-panel="track"] [data-head="track"]'); // open TRACK
    await sleep(250);
    await page.click('[data-panel="track"] [data-d8="straight"]');
    await sleep(400);
    // Frame: 24 m west + 24 m south + 18 m up, looking down at the piece.
    // editorCam convention: forward = (−sin yaw·cos pitch, −sin pitch,
    // −cos yaw·cos pitch), pitch positive = looking down.
    const info0 = await pieceInfo();
    await page.evaluate((pt) => {
      const u = window.__outrun;
      const [x, y, z] = pt;
      const C = [x - 24, y + 18, z - 24];
      const dx = x - C[0], dy = y - C[1], dz = z - C[2];
      const len = Math.hypot(dx, dy, dz);
      u.editor.setCamPose(C, (Math.atan2(-dx, -dz) * 180) / Math.PI, (Math.asin(-dy / len) * 180) / Math.PI);
    }, info0.T);
    await sleep(400); // let the render loop apply the pose
    const kitRun = await clickUntil('kit', kitPts(info0.T));
    assert(kitRun.aims > 0, `the framed piece offers raycast-verified kit aims (${kitRun.aims} found, ${kitRun.tried} tried)`);
    if (kitRun.sel) {
      assert(kitRun.sel.kit === 0, `a click on the kit piece picks it (worldSel ${JSON.stringify(kitRun.sel)})`);
      const read = await page.evaluate(() => ({
        readout: document.querySelector('[data-panel="track"] [data-d8-readout]')?.textContent ?? '',
        trackOpen: document.querySelector('[data-panel="track"] [data-section="track"]')
          ?.classList.contains('open'),
      }));
      assert(read.readout.includes('sel #0'), `the TRACK readout shows the pick ("${read.readout}")`);
      assert(read.trackOpen === true, 'the TRACK section is active for the pick');

      // ── 2. Wheel over the pick rotates it. ──────────────────────────────
      const yaw0 = info0.yaw;
      const wheelAims = await verifiedAims('kit', kitPts(info0.T));
      const wAt = wheelAims[0] ?? null;
      assert(wAt !== null, 'a kit aim exists for the wheel-over-pick');
      if (wAt) {
        await page.mouse.move(wAt[0], wAt[1]);
        await page.mouse.wheel({ deltaY: -100 });
        await sleep(300);
        const yaw1 = await page.evaluate(() => window.__outrun.editor.kitPieces()[0].yawDeg);
        const norm = (d) => ((d % 360) + 360) % 360;
        const delta = Math.abs(norm(yaw1 - (yaw0 + 5)));
        assert(delta < 0.01 || Math.abs(delta - 360) < 0.01,
          `the wheel rotated the pick (+5°: ${yaw0.toFixed(1)}° → ${yaw1.toFixed(1)}°)`);
      }

      // ── 3. Road click swaps the pick to road. From the shallow edit pose
      //       the ribbon sits in a terrain shadow: every oblique ray hits the
      //       kit strip or the terrain first (per-candidate filter dump), so
      //       orbit steeply overhead — from there the ribbon IS the top
      //       surface (a straight-down probe confirms). Re-framing between
      //       picks is normal operator behavior; the picks are pose-free. ──
      await page.evaluate((pt) => {
        const u = window.__outrun;
        const [x, y, z] = pt;
        const C = [x - 6, y + 30, z - 6]; // ~72° down over the piece
        const dx = x - C[0], dy = y - C[1], dz = z - C[2];
        const len = Math.hypot(dx, dy, dz);
        u.editor.setCamPose(C, (Math.atan2(-dx, -dz) * 180) / Math.PI, (Math.asin(-dy / len) * 180) / Math.PI);
      }, info0.T);
      await sleep(400);
      const sp = await spinePts();
      const roadRun = await clickUntil('road', sp.road);
      assert(roadRun.sel !== null && roadRun.sel.road === true && roadRun.sel.kit === -1,
        `the road ribbon click swaps the pick to road (${roadRun.aims} aims, ${JSON.stringify(roadRun.sel)})`);

      // ── 4. Terrain click activates TERRAIN (a dressing pick can eat a
      //       click — the retry loop walks lateral offsets until ground). ──
      const terrRun = await clickUntil('terrain', sp.terr);
      const terrOpen = await page.evaluate(() => document.querySelector('[data-panel="terrain"] [data-section="terrain"]')
        ?.classList.contains('open') ?? false);
      assert(terrRun.sel !== null && terrRun.sel.terrain === true && terrOpen,
        `the terrain click activates the terrain pick + TERRAIN section (${terrRun.aims} aims, ${JSON.stringify(terrRun.sel)}, open=${terrOpen})`);

      // ── 5. Re-pick + Delete removes the piece. ──────────────────────────
      const info1 = await pieceInfo();
      const repickRun = await clickUntil('kit', kitPts(info1.T));
      assert(repickRun.sel !== null && repickRun.sel.kit === 0,
        `the piece re-picks after the terrain detour (${repickRun.aims} aims, ${JSON.stringify(repickRun.sel)})`);
      if (repickRun.sel !== null && repickRun.sel.kit === 0) {
        await page.keyboard.press('Delete');
        await sleep(350);
        const gone = await page.evaluate(() => ({
          kit: window.__outrun.editor.kitPieces().length,
          sel: window.__outrun.editor.worldSel(),
          read: document.querySelector('[data-panel="track"] [data-d8-readout]')?.textContent ?? '',
        }));
        assert(gone.kit === 0 && gone.sel.kit === -1 && !gone.read.includes('sel'),
          `Delete removes the picked piece (kit ${gone.kit}, worldSel ${JSON.stringify(gone.sel)}, "${gone.read}")`);
      }
    }
  }

  // ── 6. PLAY TRACK races the saved doc. ──────────────────────────────────
  // The save's download anchor is stubbed (headless has no download sink).
  await page.evaluate(() => {
    // eslint-disable-next-line no-undef
    HTMLAnchorElement.prototype.click = function stub() { void this; };
  });
  await page.evaluate(() => window.__outrun.enterEdit()); // already in edit: a no-op guard check
  const reentered = await waitFor(page, () => window.__outrun.mode === 'edit', 'stay in edit');
  if (reentered) {
    await page.click('[data-play-track]'); // S26h (H3): the button rides the top-center toolbar
    const racing = await waitFor(page, () => window.__outrun.mode === 'drive',
      'PLAY TRACK → drive', 60000);
    assert(racing, 'PLAY TRACK puts the edited map live as a race');
  }

  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S29 operator interaction batch');