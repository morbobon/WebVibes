// M2 auto-test — Metro rebuild kit-road network: generator stability, the
// instance census, joint verification from ACTUAL matrices, corner winding,
// catalog entries + the evidence shots. Build plan:
// docs/metro-rebuild-build-plan.md §M2. Run: node tools/test-metro-step2.mjs
// (dev server on :5199).
//
// Phase A (node): the generator re-run is byte-stable and its own joint
// report passes (152 checked, worst Δ < 1 cm); the emitted metroLayout.ts
// census (148 placements = 37×4 edges, 784 spine points) matches the solver.
// Phase B (browser): kitRoads probes — 148 straight instances + 4 procedural
// corners in the scene, jointReport worst < 1 cm / 0 bad / 0 unpaired, every
// corner band's top face winds +y, the catalog lists the kit pieces, plus
// m2-grid.jpeg (title view) and m2-corner.jpeg (editor fly-cam at the SE
// corner miter).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

// ── Phase A: generator stability + emitted census ─────────────────────────
const layoutPath = 'src/world/metroLayout.ts';
const hash = () => createHash('sha256').update(readFileSync(layoutPath)).digest('hex');
const before = hash();
const genOut = execFileSync(process.execPath, ['tools/gen-metro-layout.mjs'], { encoding: 'utf8' });
assert(hash() === before, 'generator re-run is byte-stable (no drift)');
const jm = genOut.match(/joints: (\d+) verified, worst Δcentre ([\d.]+) m/);
assert(jm && Number(jm[1]) === 152 && Number(jm[2]) < 0.01,
  `generator joint report: ${jm ? `${jm[1]} checked, worst Δ ${jm[2]} m` : 'PARSE FAIL'}`);
const src = readFileSync(layoutPath, 'utf8');
const nPl = (src.match(/^\s+\{ piece: 'straight'/gm) ?? []).length;
const nSp = (src.match(/^\s+\[-?\d+(\.\d+)?, -?\d+(\.\d+)?\],$/gm) ?? []).length;
assert(nPl === 148 && nSp === 784,
  `layout census: ${nPl} placements (want 148 = 37×4), ${nSp} spine points (want 784)`);
console.log(`  generator: ${genOut.trim().split('\n').join(' | ')}`);

// ── Phase B: the live kit network ──────────────────────────────────────────
const { browser, page, errors } = await launch();
try {
  await setMark(page);
  // Boot world is city; cycle the title's OWN track selector (W/S path) to
  // the rebuilt metropol — label + world follow together (M1 pattern).
  await page.evaluate(() => window.dispatchEvent(
    new KeyboardEvent('keydown', { code: 'KeyS', key: 's', bubbles: true }),
  ));
  const swapped = await waitFor(page, () => window.__outrun.spine.def.id === 'metropol',
    'title KeyS → metropol world', 30000);
  if (swapped) {
    // (1) the def carries the generated spine: 784 points, spawn 691, flat.
    const defInfo = await page.evaluate(() => ({
      kitRoads: window.__outrun.spine.def.kitRoads === true,
      points: window.__outrun.spine.def.points.length,
      spawn: window.__outrun.spine.def.spawnIndex,
      flat: window.__outrun.spine.samples.length > 100
        && window.__outrun.spine.samples.every((s) => Math.abs(s.elev) < 0.05),
    }));
    assert(defInfo.kitRoads && defInfo.points === 784 && defInfo.spawn === 691 && defInfo.flat,
      `def: kitRoads=${defInfo.kitRoads} points=${defInfo.points} spawn=${defInfo.spawn} flat=${defInfo.flat}`);

    // (2) kit probes: instance census + the joint verification recomputed
    //     from the ACTUAL instance matrices (the M2 gate).
    const probe = await page.evaluate(() => {
      const k = window.__outrun.kitRoads;
      return { pieces: k.pieceCount(), layout: k.layoutCount(), spawn: k.spawnIndex(), rep: k.jointReport() };
    });
    assert(probe.pieces === probe.layout && probe.pieces === 152,
      `kit instances: ${probe.pieces}/${probe.layout} (want 152 = 148 straights + 4 corners)`);
    assert(probe.spawn === 691, `spawnIndex probe ${probe.spawn} (want 691)`);
    const r = probe.rep;
    assert(r && r.pieces === 148 && r.corners === 4 && r.joints === 152
      && r.worst < 0.01 && r.bad.length === 0 && r.unpaired === 0,
      `jointReport: ${r ? `${r.pieces}p+${r.corners}c, ${r.joints} joints, worst ${r.worst.toExponential(2)} m, bad ${r.bad.length}, unpaired ${r.unpaired}` : 'NULL'}`);

    // (3) scene census: the kit-roads group shape + every corner band's first
    //     top-fan vertex normal +y (the winding normalization holds).
    const census = await page.evaluate(() => {
      const g = window.__outrun.scene.getObjectByName('kit-roads');
      if (!g) return null;
      const out = { straights: 0, straightMeshes: 0, corners: 0, cornerMeshes: 0, topUp: 0 };
      for (const c of g.children) {
        if (c.name === 'kit-straight') {
          out.straights += 1;
          c.traverse((o) => { if (o.isMesh) out.straightMeshes += 1; });
        } else if (/^kit-corner\d$/.test(c.name)) {
          out.corners += 1;
          for (const b of c.children) {
            out.cornerMeshes += 1;
            const n = b.geometry.getAttribute('normal');
            if (n && n.getY(0) > 0.9) out.topUp += 1;
          }
        }
      }
      return out;
    });
    assert(census && census.straights === 148 && census.corners === 4
      && census.straightMeshes >= 148 && census.cornerMeshes === 20 && census.topUp === 20,
      `scene census: ${census
        ? `${census.straights} straights (${census.straightMeshes} meshes), ${census.corners} corners, ${census.cornerMeshes} bands, ${census.topUp}/20 top faces +y`
        : 'NO kit-roads group in scene'}`);

    // (3b) terrain winding regression (M2 wedge hunt 2026-12-16): the chunk
    //      strips (identified by the aFamW attribute terrain.ts sets) are
    //      heightfields — zero down-facing vertex normals may survive.
    //      (Chunks stream one per frame on swiftshader — wait for the first.)
    await waitFor(page, () => window.__outrun.ring.activeCount > 0, 'ring streams chunks', 60000);
    const terrain = await page.evaluate(() => {
      let meshes = 0, down = 0;
      window.__outrun.scene.traverse((o) => {
        const g = o.geometry;
        if (!g?.getAttribute('aFamW') || !g.getAttribute('normal')) return;
        meshes += 1;
        const nor = g.getAttribute('normal');
        for (let i = 0; i < nor.count; i++) if (nor.getY(i) < -0.5) down += 1;
      });
      return { meshes, down };
    });
    assert(terrain.meshes > 0 && terrain.down === 0,
      `terrain winding: ${terrain.meshes} strip meshes, ${terrain.down} down-facing normals (want 0)`);

    // (3c) miter-wedge regression (same wedge hunt): the terrain strip left a
    //      slit-shaped hole on corner 0's OUTSIDE miter — the 45° kinks of the
    //      miter chord fanned the 260 m rows apart and the y=−1 skirt disc
    //      showed through (the black band in the first m2-corner shot). The
    //      miter-joined cross-sections (terrain.ts miterSide) must keep the
    //      ground continuous: down-rays at the old hole points hit terrain.
    //      (Corner 0 lives in chunk 0 — chunks build one per frame in distance
    //      order from the car's chunk; wait for it specifically.)
    await waitFor(page, () => window.__outrun.ring.hasChunk(0), 'chunk 0 streams', 60000);
    // Hardened 2026-12-16 (second background-run flake, same signature): the
    // seam strips straddle the chunk-0/1 boundary and chunks build ONE per
    // frame — under load the seam chunk can still be queueing when the ray
    // fires, and the y=−1 skirt disc reads through the unbuilt gap. So poll
    // the PROBE itself until both rays land on terrain (30 s cap) instead of
    // guessing retry counts. A real regression never lands (the assert fails
    // with the same diagnostics); a transient actor crossing the ray (civvy
    // mid-recycle) or a slow stream simply absorbs into the wait.
    const probeMiter = () => page.evaluate(() => {
      const { THREE, scene } = window.__outrun;
      const rc = new THREE.Raycaster();
      const down = new THREE.Vector3(0, -1, 0);
      const out = [];
      for (const [x, z] of [[200, -240], [209, -255]]) {
        rc.set(new THREE.Vector3(x, 1.5, z), down);
        const h = rc.intersectObjects(scene.children, true)[0];
        out.push({
          ok: !!h?.object.geometry?.getAttribute('aFamW'),
          at: h ? `${h.object.name || h.object.type}@${h.point.y.toFixed(2)}` : 'none',
        });
      }
      return out;
    });
    await waitFor(page, () => {
      const { THREE, scene } = window.__outrun;
      const rc = new THREE.Raycaster();
      rc.set(new THREE.Vector3(200, 1.5, -240), new THREE.Vector3(0, -1, 0));
      const h1 = rc.intersectObjects(scene.children, true)[0];
      rc.set(new THREE.Vector3(209, 1.5, -255), new THREE.Vector3(0, -1, 0));
      const h2 = rc.intersectObjects(scene.children, true)[0];
      return !!h1?.object.geometry?.getAttribute('aFamW')
        && !!h2?.object.geometry?.getAttribute('aFamW');
    }, 'miter seam strips stream in', 30000);
    const miter = await probeMiter();
    assert(miter.every((m) => m.ok),
      `corner-0 miter ground: ${miter.map((m) => `${m.ok ? 'terrain' : m.at}`).join(',')} (want terrain,terrain)`);

    // (4) catalog honesty rule: the kit pieces the loaders produced are
    //     listed (roads:straight_0 template + roads:corner_0 infill).
    const cat = await page.evaluate(() => window.__outrun.editor.catalog().map((e) => e.id));
    assert(cat.includes('roads:straight_0') && cat.includes('roads:corner_0'),
      `catalog kit entries: straight_0=${cat.includes('roads:straight_0')} corner_0=${cat.includes('roads:corner_0')}`);

    // (5) Evidence 1: the kit ring from the title view.
    mkdirSync('evidence/metro', { recursive: true });
    await sleep(2500); // swiftshader frames land slowly; let the scene settle
    await page.screenshot({ path: 'evidence/metro/m2-grid.jpeg', type: 'jpeg', quality: 82 });
    console.log('  shot evidence/metro/m2-grid.jpeg');

    // Evidence 2: the SE corner miter from the editor fly-cam — (162,−162)
    // looking down-out at corner 0: the port A joint, the 45° miter chord,
    // both curb bands + rails, straight↔corner seams. Haze strength zeroed
    // for the shot: the y=2/6/11 haze bands veil the ground when the camera
    // looks down through them from above (global chrome, every track — the
    // title/drive views sit under the bands and need no zeroing). The dark
    // wedge above the joint is the corner band's own curb/rail faces: at dusk
    // every camera-facing vertical face is unlit (the straights' rail sides
    // read the same) — kit-mirrored geometry, NOT a ground hole; the ground
    // continuity is pinned by assertion (3c).
    await page.evaluate(() => window.__outrun.enterEdit());
    const editing = await waitFor(page, () => window.__outrun.mode === 'edit', 'enter edit', 15000);
    if (editing) {
      await page.evaluate(() => window.__outrun.kit.setHazeStrength(0));
      await page.evaluate(() => window.__outrun.editor.setCamPose([162, 16, -162], -45, 22));
      await sleep(2500);
      await page.screenshot({ path: 'evidence/metro/m2-corner.jpeg', type: 'jpeg', quality: 82 });
      console.log('  shot evidence/metro/m2-corner.jpeg');
      await page.evaluate(() => window.__outrun.exitEdit());
    }
  }

  // (6) No page/console errors.
  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('M2 metro kit roads');