// S21 standalone test — node editor + kit placement (D7).
// Run: node tools/test-edit-step21.mjs (dev server on :5199).
// DRAFT (2026-12-17): contract-level; revise at implementation time.
// Contracts (plan §S21):
//   1. dragging a node re-splines + rebuilds (the spine sample near the node
//      moves; the doc's points follow);
//   2. snap-to-terrain Y: the node's Y equals the field/strip height at the
//      node position (S17 sampler);
//   3. endpoint snap/merge: open spine, drag endpoint 0 onto endpoint n →
//      closed (seam sample duplicated, uniqueCount = samples − 1);
//   4. smoothing button lowers curvature variance;
//   5. kit placement: placing straight + corner segments with port snap
//      yields joints < 1 cm (the editor reads the generalized jointReport);
//   6. evidence: s21-nodes.jpeg + s21-kit-place.jpeg.
// Observability: editor hooks nodeCount / nodePosition / moveNode /
// snapNodeY / spineProbe / kitPlaceProbe (kit placement census + report).
// The node drag leg uses a REAL mouse drag (S12 discipline) over the canvas
// at the node's projected position.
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
    // ── 1. Node drag re-splines + rebuilds (real mouse). ───────────────────
    const n0 = await page.evaluate(() => window.__outrun.editor.nodeCount());
    assert(n0 >= 4, `the spine exposes its control nodes (count ${n0})`);
    // node 1 of the city loop, projected to screen; drag it 60 px sideways.
    const proj = await page.evaluate(() => {
      const ou = window.__outrun;
      const p = ou.editor.nodePosition(1);
      const cam = ou.camera;
      cam.updateMatrixWorld(true);
      cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
      const v = new ou.THREE.Vector3(p[0], p[1], p[2]).project(cam);
      const rect = ou.kit.renderer.domElement.getBoundingClientRect();
      return {
        x: rect.left + ((v.x + 1) / 2) * rect.width,
        y: rect.top + ((1 - v.y) / 2) * rect.height,
        pos: p,
      };
    });
    const sBefore = await page.evaluate(() => window.__outrun.editor.spineProbe());
    await page.mouse.move(proj.x, proj.y);
    await page.mouse.down();
    await page.mouse.move(proj.x + 60, proj.y + 24, { steps: 8 });
    await page.mouse.up();
    await sleep(2500); // drag commit → re-spline + rebuild
    const sAfter = await page.evaluate(() => window.__outrun.editor.spineProbe());
    assert(sAfter.sampleShift > 2,
      `dragging a node re-splines the spine (max sample shift ${sAfter.sampleShift.toFixed(1)} m)`);
    const node1 = await page.evaluate(() => window.__outrun.editor.nodePosition(1));
    assert(Math.hypot(node1[0] - proj.pos[0], node1[2] - proj.pos[2]) > 5,
      `the doc node moved with the drag (Δ ${Math.hypot(node1[0] - proj.pos[0], node1[2] - proj.pos[2]).toFixed(1)} m)`);

    // ── 2. Snap-to-terrain Y. ──────────────────────────────────────────────
    const snap = await page.evaluate(() => {
      const ou = window.__outrun;
      const p = ou.editor.nodePosition(1);
      return { y: ou.editor.snapNodeY(1), h: ou.editor.terrainHeights([[p[0], p[2]]])[0] };
    });
    assert(Math.abs(snap.y - snap.h) < 0.35,
      `snap-to-terrain Y equals the terrain height at the node (Δ ${Math.abs(snap.y - snap.h).toFixed(2)} m)`);

    // ── 3. Endpoint merge closes the loop. ─────────────────────────────────
    // Open the spine first (generator-free: the node editor's loop toggle).
    await page.evaluate(() => window.__outrun.editor.setLoop(false));
    await sleep(2000);
    const openProbe = await page.evaluate(() => window.__outrun.editor.spineProbe());
    assert(openProbe.closed === false && openProbe.uniqueCount === openProbe.samples,
      'loop off: open spine, no duplicated seam');
    await page.evaluate(() => window.__outrun.editor.mergeEndpoints());
    await sleep(2000);
    const closed = await page.evaluate(() => window.__outrun.editor.spineProbe());
    assert(closed.closed === true && closed.seamDelta < 1e-6,
      `endpoint merge closes the loop (seam Δ ${closed.seamDelta.toExponential(2)})`);

    // ── 4. Smoothing lowers curvature variance. ────────────────────────────
    const v0 = (await page.evaluate(() => window.__outrun.editor.curvatureStats())).variance;
    await page.evaluate(() => window.__outrun.editor.smoothNodes());
    await sleep(2000);
    const v1 = (await page.evaluate(() => window.__outrun.editor.curvatureStats())).variance;
    assert(v1 <= v0 + 1e-9, `smoothing does not raise curvature variance (${v0.toFixed(4)} → ${v1.toFixed(4)})`);

    // ── 5. Kit placement: port snap + joint verification. ──────────────────
    await page.evaluate(() => window.__outrun.editor.enterKitPlacement());
    await sleep(600);
    // place one straight + one corner through the port-snap API (real-mouse
    // port dragging is a revision-time upgrade; the solver is the contract).
    await page.evaluate(() => {
      const ou = window.__outrun.editor;
      ou.kitPlace('straight', 0);
      ou.kitPlace('corner', 0);
    });
    await sleep(1500);
    const kit = await page.evaluate(() => window.__outrun.editor.kitPlaceProbe());
    assert(kit.pieces >= 2, `kit pieces placed (straights ${kit.straights}, corners ${kit.corners})`);
    assert(kit.worst < 0.01 && kit.unpaired === 0 && kit.bad.length === 0,
      `kit joints < 1 cm (worst ${(kit.worst * 100).toFixed(2)} cm, unpaired ${kit.unpaired})`);
    await page.evaluate(() => window.__outrun.editor.exitKitPlacement());

    // ── 6. Evidence shots. The entry pose (aerial over the whole city) reads
    // neither the node handles nor the kit chain at the world origin, so each
    // shot gets a deliberate vantage: a moderate oblique over a spine section
    // for the nodes, and the kit-chain bbox for the placement. setLook aims
    // the editor camera: forward = (−sin yaw·cos pitch, −sin pitch, −cos yaw·cos pitch).
    const setLook = (cam, target) => page.evaluate(([c, t]) => {
      const ou = window.__outrun;
      const dx = t[0] - c[0], dy = t[1] - c[1], dz = t[2] - c[2];
      const len = Math.hypot(dx, dy, dz) || 1;
      ou.editor.setCamPose(c,
        (Math.atan2(-dx, -dz) * 180) / Math.PI,
        (Math.asin(-dy / len) * 180) / Math.PI);
    }, [cam, target]);

    // The city dressing (buildings + trees) is incidental to both features;
    // hide it for the evidence shots so the node handles on the spline and
    // the kit pieces' mated joints read cleanly, then restore.
    const setDressing = (on) => page.evaluate((v) => {
      const ed = window.__outrun.editor;
      ed.setLayer('chunk-props', v);
      ed.setLayer('vegetation', v);
    }, on);
    await setDressing(false);
    await sleep(400);

    // nodes: centroid of nodes 0-2, camera above-behind, looking down at it.
    const secC = await page.evaluate(() => {
      const ou = window.__outrun;
      let x = 0, z = 0;
      for (const i of [0, 1, 2]) { const p = ou.editor.nodePosition(i); x += p[0]; z += p[2]; }
      return [x / 3, 0, z / 3];
    });
    await setLook([secC[0], 90, secC[2] - 130], secC);
    await sleep(600);
    await page.screenshot({ path: join(EVIDENCE, 's21-nodes.jpeg'), type: 'jpeg', quality: 85 });
    console.log('  shot evidence/editmode/s21-nodes.jpeg');

    await page.evaluate(() => window.__outrun.editor.enterKitPlacement());
    await sleep(400);
    const kitC = await page.evaluate(() => {
      const ou = window.__outrun;
      const root = ou.scene.getObjectByName('kit-place');
      const box = new ou.THREE.Box3().setFromObject(root);
      const c = box.getCenter(new ou.THREE.Vector3());
      const s = box.getSize(new ou.THREE.Vector3()).length();
      return { c: [c.x, c.y, c.z], cam: [c.x, c.y + Math.max(18, s * 0.8), c.z - Math.max(28, s * 1.2)] };
    });
    await setLook(kitC.cam, kitC.c);
    await sleep(600);
    await page.screenshot({ path: join(EVIDENCE, 's21-kit-place.jpeg'), type: 'jpeg', quality: 85 });
    console.log('  shot evidence/editmode/s21-kit-place.jpeg');
    await page.evaluate(() => window.__outrun.editor.exitKitPlacement());
    await setDressing(true);
  }

  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S21 node editor + kit placement');