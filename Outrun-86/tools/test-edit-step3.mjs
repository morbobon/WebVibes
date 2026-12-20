// S3 auto-test — floating Editor/Map panel scaffolding (collapsed sections).
// Build plan: docs/edit-mode-build-plan.md §S3. Run: node tools/test-edit-step3.mjs
// (dev server on :5199)
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, launch, setMark, sleep, summary, waitFor } from './editmode-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, '..', 'evidence', 'editmode');

const probe = () => ({
  panels: [...document.querySelectorAll('.edit-panel')].map((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, width: r.width, visible: r.width > 0 };
  }),
  wrapperDisplay: getComputedStyle(document.querySelector('.edit-panels')).display,
  sections: [...document.querySelectorAll('.edit-section')].map((el) => ({
    name: el.dataset.section,
    open: el.classList.contains('open'),
    bodyVisible: (el.querySelector('.edit-section-body')?.offsetParent ?? null) !== null,
  })),
});

const { browser, page, errors } = await launch();
try {
  await setMark(page);

  // 1. In title: panels exist in the DOM but are hidden.
  const titleState = await page.evaluate(probe);
  assert(titleState.panels.length === 7, 'seven .edit-panel elements exist at boot (S26g4 sound)');
  assert(titleState.wrapperDisplay === 'none', 'panels hidden in title (wrapper display:none)');
  assert(titleState.panels.every((p) => !p.visible), 'panels have zero box in title');

  // 2. enterEdit → exactly 2 panels, both shown, on the right side.
  await page.evaluate(() => window.__outrun.enterEdit());
  const entered = await waitFor(page, () => window.__outrun.mode === 'edit', 'enterEdit → edit');
  if (entered) {
    const st = await page.evaluate(probe);
    assert(st.panels.length === 7 && st.panels.every((p) => p.visible), 'all seven panels shown in edit');
    // Operator 2026-12-17: TWO columns — EDITOR+MAP sit left of center,
    // TERRAIN/TRACK/SCENERY/PROPERTIES sit right of center.
    const sides = await page.evaluate(() => {
      const half = window.innerWidth / 2;
      const rect = (id) => document.querySelector(`[data-panel="${id}"]`).getBoundingClientRect();
      return {
        left: ['editor', 'map'].every((id) => rect(id).right <= half + 1),
        right: ['terrain', 'track', 'scenery', 'properties'].every((id) => rect(id).left >= half - 1),
      };
    });
    assert(sides.left, 'EDITOR + MAP sit on the left half of the viewport');
    assert(sides.right, 'TERRAIN/TRACK/SCENERY/PROPERTIES sit on the right half');
    // 3. All sections start collapsed (no .open, bodies not rendered).
    // 19 = seven panels: editor file/view/settings + map title/
    // map-settings/graphics + terrain terrain/textures + track track/
    // roads (S26 D14) + scenery item/backdrop/envmap/styles (goal batch 6) +
    // properties props + sound global/music/effects/ambience (S26g4).
    assert(st.sections.length === 19, `19 sections scaffolded (got ${st.sections.length})`);
    assert(st.sections.every((s) => !s.open && !s.bodyVisible), 'all sections collapsed by default');

    // 4. Header clicks toggle a section open/closed (editor:file, map:graphics).
    await page.click('[data-panel="editor"] [data-head="file"]');
    let st2 = await page.evaluate(probe);
    const file = st2.sections.find((s) => s.name === 'file');
    assert(file.open && file.bodyVisible, 'editor FILE header click opens the section');
    await page.click('[data-panel="editor"] [data-head="file"]');
    st2 = await page.evaluate(probe);
    assert(!st2.sections.find((s) => s.name === 'file').open, 'second click collapses it again');
    await page.click('[data-panel="map"] [data-head="graphics"]');
    st2 = await page.evaluate(probe);
    const gfx = st2.sections.find((s) => s.name === 'graphics');
    assert(gfx.open && gfx.bodyVisible, 'map GRAPHICS header click opens the section');
    // Open FILE for the evidence shot, then tidy both sections closed.
    await page.click('[data-panel="editor"] [data-head="file"]');
    await sleep(1200); // swiftshader: let the frame land
    mkdirSync(EVIDENCE, { recursive: true });
    await page.screenshot({ path: join(EVIDENCE, 's3-panels.jpeg'), type: 'jpeg', quality: 88 });
    console.log('  shot evidence/editmode/s3-panels.jpeg');
    await page.click('[data-panel="editor"] [data-head="file"]');
    await page.click('[data-panel="map"] [data-head="graphics"]');
  }

  // 5. exitEdit → panels hidden again.
  await page.evaluate(() => window.__outrun.exitEdit());
  await waitFor(page, () => window.__outrun.mode === 'title', 'exitEdit → title');
  const after = await page.evaluate(probe);
  assert(after.wrapperDisplay === 'none', 'panels hidden after exitEdit');

  assert(errors.length === 0, `no page/console errors (got ${errors.length})`);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
} finally {
  await browser.close();
}
summary('S3 panels');
