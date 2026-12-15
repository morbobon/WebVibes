# OUTRUN // 86 — Edit Mode: Stepwise Build Plan (workflow A.c)

Status: **build plan** — ready for one iterative qvox review pass, then commit
(brief A.c), then execution one step at a time (brief A.d).

- Contract: [`docs/edit-mode-plan.md`](edit-mode-plan.md) (v2, post-review). This
  plan **implements it, it does not reinterpret it**. Every step cites the plan
  sections (§3.x/§5/§6/§7/§8) it delivers.
- Source spec: [`docs/edit-mode.txt`](edit-mode.txt) (operator brief).
- All file:line anchors below were re-verified against the 2026-12-15 tree
  while writing this plan. Where this plan deviates from plan §6 (footprint),
  the deviation is called out explicitly in the step and justified.

Execution model: **one step at a time**. After every step the repo must be
buildable and bootable (`npm run build` green, headless boot smoke green, the
step's test green), a fresh qvox review session must pass, and only then is the
step committed. Never start step N+1 with step N uncommitted.

---

## 0. Global rules (binding for every step)

1. **Repo root is `C:\git\AI\WebVibes`** (the parent monorepo), *not*
   `Outrun-86/`. `git status` shows unrelated dirty files in sibling subprojects
   (`../Bonfire3D/`, `../Ralley3D/`, `../Demolition/`) and untracked leftovers
   inside `Outrun-86/` (`Outrun-86_OLD/`, `scripts/`, most of `evidence/`).
   **NEVER `git add -A` / `git add .`.** Stage only the explicit file paths the
   step names, always prefixed `Outrun-86/…` (or run git from inside
   `Outrun-86/` and stage relative paths). Exception: a step's named
   `evidence/editmode/*.jpeg` screenshots are staged together with its code.
2. **Before every commit** run, from `C:\git\AI\WebVibes\Outrun-86`:
   - `npm run build` (= `tsc --noEmit && vite build`; tsconfig is `strict` with
     `noUnusedLocals`/`noUnusedParameters`/`verbatimModuleSyntax` — type-only
     imports must use `import type`, no dead locals allowed).
   - the step's headless test (below).
   - `node tools/smoke-boot.mjs 5199` (baseline boot regression).
3. **Dev server** for all tests: `npm run dev -- --port 5199 --strictPort`
   (run once per build session in the background; Vite HMR picks up edits).
   `tools/smoke-boot.mjs` defaults to port 5199 already.
4. **puppeteer-core is installed ad-hoc**: `npm i --no-save puppeteer-core`
   (never added to package.json). Browser: headless Edge at
   `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`
   (override with the `EDGE` env var), args
   `--no-sandbox --enable-unsafe-swiftshader --use-angle=swiftshader --disable-gpu`
   (recipe from `tools/audit-drawcalls.mjs` / `tools/smoke-boot.mjs`).
5. **Ready gate** in every test:
   `window.__outrun && window.__outrun.title && !document.getElementById('loading')`
   (the `#loading` div is removed ~700 ms after the first frame, main.ts
   L1121–1128 — wait for the whole gate, not just `__outrun`).
6. **SwiftShader is slow** (~7 % of real time per the
   `tools/shoot-signs-evidence.mjs` header note). Use generous
   `waitForFunction` timeouts (catalog waits: 15 s cap per plan §8; pageerror
   capture on every test; re-assert-after-reset loops for Vite dep-optimize
   reloads — the pattern at shoot-signs-evidence.mjs L128–142).
7. **Commit style** (house): `Outrun-86: <what>` — see `git log`. Each step's
   message is fixed below; do not paraphrase.
8. **Review gate (protocol R)** — after a step's test is green: spawn a **fresh
   qvox review session** with the diff (`git diff` of the step's staged files +
   the new files), the step's text from this document, and
   `docs/edit-mode-plan.md`. It checks: plan conformance (cited sections),
   no regressions to title/drive/result behaviour, footprint deviations only
   the documented ones, hooks match plan §7 (+ the additive ledger below),
   tests assert what they claim. Verdict: **PASS** → commit; **findings** →
   fold them in, re-run build + test, re-review, then commit. The step is only
   committed after review passes.
9. **Evidence convention**: screenshots go to `Outrun-86/evidence/editmode/`
   (per-phase subfolders are the house pattern — see `evidence/signs/` etc.),
   captured by the step's test script with the freeze-loop recipe from
   `tools/shoot-signs-evidence.mjs` (stub `requestAnimationFrame`, wait for the
   in-flight tick, pose, `kit.renderAO` + `kit.render`, `page.screenshot`
   jpeg q88). Only steps marked 📸 produce evidence.
10. **Do not touch** `docs/edit-mode-plan.md` or `docs/edit-mode.txt` (contract
    documents). Do not modify files outside the footprint named in a step
    without flagging it in the review.
11. **Step 0 — commit this plan**: after its qvox review passes, commit
    `Outrun-86/docs/edit-mode-build-plan.md` with message
    `Outrun-86: docs — edit-mode stepwise build plan (A.c)` before any code
    lands (brief A.c/A.d).

### Test harness layout (created in S1, grown by every step)

- `tools/editmode-lib.mjs` — shared helpers: `launch()` (puppeteer-core + Edge
  + swiftshader args), `waitReady(page)`, `collectErrors(page)`,
  `shotFreeze(page, file)` (the freeze-loop screenshot recipe),
  `assert(cond, msg)` + a tiny pass/fail counter that sets `process.exitCode`.
- `tools/test-edit-step<N>.mjs` — one script per step, self-contained, runs
  against `http://localhost:5199/`.
- `tools/editmode-test.mjs` — the runner (plan §6): spawns each
  `test-edit-step*.mjs` in order, first failure aborts with the failing step
  named. Grows one line per step.

### `__outrun.editor` surface ledger (plan §7 + additive hooks)

Plan §7's preamble: *"Every major feature gets a headless-assertable hook"* —
the §7 list is the **minimum**. This plan adds the marked hooks below; each is
JSON-in/JSON-out or a primitive, never a scene graph across the boundary.

| Hook | Step | Origin |
|---|---|---|
| `enter()` / `exit()` (aliases of `__outrun.enterEdit/exitEdit`) | S1 | §7 + §3.1 |
| `setCamPose(pos, yawDeg, pitchDeg)` / `getCamPose()` | S2 | §7 |
| `controlMode` (get/set) | S2/S8 | §7 |
| `catalog()` | S5 | §7 |
| `addItem(catalogId, pos)` / `transformItem(id, patch)` / `removeItem(id)` / `getItems()` | S6 | §7 |
| `select(id)` / `getSelected()` / `cloneSelected()` / `moveSelected(pos?)` / `commitMove()` / `cancelMove()` / `getGhostState()` | S6 | additive (selection/clone/ghost-move hooks) |
| `terrainProbe(x, z)` → `{height, slope}` | S7 | additive (auto-place assertions) |
| `autoPlaceNear(catalogId, nearId)` → `string \| null` | S7 | additive (§3.9 sampler) |
| `setTrafficVisible(v)` / `trafficMeshProbe()` / `trafficProbe()` | S8/S9 | §7 + additive probes |
| `setMood(id)` / `setWeatherPreview(mode, intensity)` | S8 | §7 |
| `driveTo(x, z)` | S8 | additive (freeDrive click-path twin, S8 test 3) |
| `setGraphics(patch)` / `getGraphics()` | S9 | §7 |
| `setMapSettings(patch)` / `setTrackPatch(patch)` / `setMeta(patch)` | S9 | §7 + additive |
| `registeredIds()` | S10 | additive |
| `selectMap(id)` / `mapIds()` | S10 | additive (plan §3.5 Map dropdown — build-plan review finding 1) |
| `newMap()` | S11 | additive (File ▸ New) |
| `saveDoc()` / `loadDoc(json)` | S4 | §7 |

---

## S1 — `'edit'` state skeleton, F2 toggle, keydown guards

**Plan sections:** §3.1 (entry/exit + hotkey + guarding), §3.17 (edit is not a
`ModeId`), §3.18 (no cycling, traffic-only), §3.16 (weather clear on entry).

**Files**

- `src/main.ts` (modify):
  - L410: `let mode: 'title' | 'drive' | 'result' | 'edit' = 'title';`
  - New state block next to `titleTraffic`/`spawnTitleTraffic` (L419–436):
    `let editTraffic: TrafficFleet | null = null;` + `spawnEditTraffic()`
    mirroring `spawnTitleTraffic` exactly — `new TrafficFleet(scene, spine,
    { physics, civvyCount: TITLE_CIVVIES, groundCheck: (ch) => ring.hasChunk(ch) })`
    **without a vehicle reference** (the title pattern; the parked hero must not
    take bump impulses), then `setLightsOn(false)`.
  - New `enterEdit()` / `exitEdit()` next to `titleToMenu` (L609):
    - `enterEdit()`: guard `if (mode === 'edit') return;`; remember nothing —
      **exit always lands on the title** via `titleToMenu()` (v1 decision: a
      race torn down on entry cannot be resumed, so returning to drive is not
      an option; note it in the commit body). Sequence: `teardownModes()`
      (L461); `paused = false; pauseMenu.hide();`; `title.exit()` (hides the
      overlay, `active = false`); `car.group.visible = false`;
      `hud.setGameplay(false)`; `weather.setWeather('none', 0)` (clear weather,
      §3.16 — the title branch of `applyWeather` at L290–295 only fires for
      `mode === 'title'`, so call the rig directly); `spawnEditTraffic()`;
      `mode = 'edit'`; `fade.dip(...)` wrapper for the cut (house pattern).
    - `exitEdit()`: `editTraffic?.dispose(); editTraffic = null;` then
      `titleToMenu()` (which re-spawns `titleTraffic`, re-enters the title,
      restores mood/weather).
  - Global keydown handler (L649–666): after the `credits.isOpen` guard, add
    `if (e.code === 'F2') { if (mode === 'edit') exitEdit(); else enterEdit(); return; }`
    and the edit guard block:
    `if (mode === 'edit') { if (e.code === 'Escape' && !document.pointerLockElement) exitEdit(); return; }`
    — the early `return` is what makes **Escape/KeyP (pause), KeyL (livery),
    Digit9 (C64), KeyM (song — the `patchSave` save-write hazard, R1-3)** inert
    in edit. Keep the `credits.isOpen` guard first (credits can't open in edit
    anyway — `TitleScreen.onKey` is gated on `active`, titleScreen.ts L150).
  - Sim loop: new `mode === 'edit'` branch after the title branch (L832–858):
    fill `trafficPlayer` from the parked chassis exactly like the title branch
    (L837–842), `physics.step()`, `editTraffic?.update(dt, trafficPlayer,
    editTraffic.followArc())`, `crossTraffic.update(dt)`, ring follows the
    camera focus: `ring.setCarIndex(spine.nearestIndex(camera.position.x,
    camera.position.z, editRingHint))` (keep a moving-window `editRingHint`
    local; `nearestIndex(x, z, hint)` — track.ts L233) + `ring.update()`;
    `return`.
  - Render loop (L926–1130): camera branch L946–951 becomes
    `if (mode === 'title') {…} else if (mode === 'edit') { /* camera parked
    until S2 */ } else { cam.update(…) }`. Exclude edit from: engine/siren
    audio (L969 `mode !== 'title'` → `mode !== 'title' && mode !== 'edit'`),
    the HUD cluster (L987 gate), and the C64 gauges (L1063–1064 gate —
    otherwise a persisted `c64` save would paint gauges over the editor).
    `car.applyRenderPose`, sky/weather/reflect updates stay as-is (harmless).
  - `window.__outrun` (L1135–1240): add `enterEdit`, `exitEdit`,
    `get editTraffic()`, and the `editor` object with `enter`/`exit` aliases
    calling the same functions (§3.1: "expose the same path to tests").
- `tools/editmode-lib.mjs` (new), `tools/test-edit-step1.mjs` (new),
  `tools/editmode-test.mjs` (new, runs step 1 only for now).

**Auto-test — `tools/test-edit-step1.mjs`** (assertions, exact):

1. Ready gate; `__outrun.mode === 'title'`.
2. `__outrun.enterEdit()` → `mode === 'edit'`; `.title-overlay` loses the
   `show` class; `__outrun.car.group.visible === false`;
   `__outrun.traffic === null && __outrun.mp === null && __outrun.mw === null`
   (race state torn down); `__outrun.editTraffic !== null`;
   `__outrun.weather` reports no precipitation ramping (no `pageerror`s).
3. Key inertness in edit (spy technique): wrap
   `__outrun.car.cycleLivery` with a call counter; snapshot
   `__outrun.save.settings.song` and `__outrun.c64`; dispatch synthetic
   `KeyboardEvent` for `Escape` (pointer lock is null in headless → this one
   **must** exit — so test the inert keys first), `KeyP`, `KeyL`, `Digit9`,
   `KeyM`, one at a time with a fresh `enterEdit()` before each: after each,
   `mode === 'edit'`, `__outrun.paused === false`, `__outrun.pauseMenuOpen ===
   false`, livery counter `0`, `song` unchanged, `c64 === false`.
   (`Escape` while lock is null exits — assert that separately as assertion 5.)
4. `__outrun.exitEdit()` → `mode === 'title'`; `.title-overlay` has `show`;
   `editTraffic === null`; `titleTraffic !== null`.
5. F2 round-trip: dispatch `keydown` `F2` → `mode === 'edit'`; dispatch
   `Escape` → `mode === 'title'`.
6. Mid-drive entry: `__outrun.start('quickRace')`, wait 1 s, `enterEdit()` →
   `mode === 'edit'`, `__outrun.race === null`; `exitEdit()` → title.
7. No `pageerror`/console error across the whole run (collect via
   `editmode-lib`).

📸 Evidence: `evidence/editmode/s1-edit-view.jpeg` — after `enterEdit()`, one
frozen frame (camera still parked from the title pose; S2 replaces it with the
top-down entry pose).

**Commit:** `Outrun-86: edit-mode S1 — 'edit' state skeleton, F2 toggle, edit-state keydown guards`

**Review gate:** protocol R.

---

## S2 — EditorCam fly camera, entry pose, pointer-lock policy

**Plan sections:** §3.2 (entry view + lock policy), §3.3 (fly cam = the
brief's "FPS movement"; gravity walk is BACKLOG), §3.18 (ring follows the
editor camera focus), §7 (`setCamPose`/`getCamPose`, `controlMode`).

**Files**

- `src/edit/editorCam.ts` (new): `class EditorCam`:
  - Own `keydown`/`keyup`/`mousemove` listeners, attached on `enter()`,
    detached on `exit()` (never live in other states). Movement: WASD +
    mouse-look (while `document.pointerLockElement`) + Q/E vertical + Shift
    boost; speed + sensitivity are local fields (the §3.19 sliders land in S8).
  - **Yaw/pitch convention (pin it):** degrees; forward at pitch 0 =
    `(−sin yaw, 0, −cos yaw)` — the same convention as `placeAt`/the title
    follow cam (titleScreen.ts L389 comment); pitch positive = looking down.
  - `entryPose(spine)`: centre = mean of `spine.samples` (x/z); radius = max
    horizontal distance centre→sample; height = `clamp(radius * 1.2, 150, 600)`
    (§3.2); pose `(centre.x, spineTopY + height, centre.z)`, yaw 0, pitch −60.
  - `getPose()/setPose(pos, yawDeg, pitchDeg)` — `setPose` writes
    `camera.position` + orientation immediately (tests need synchronous
    round-trips); `focusPoint()` = `camera.position + forward * 120` (the ring
    tracking point, §3.18).
  - Pointer-lock policy (§3.2): `X` toggles `requestPointerLock()` on the
    render canvas **only when** `controlMode` is `free`/`followRandom`/
    `followPick` (never `freeDrive`); `onPanelHover` callback (wired to
    `EditPanels` in S3) calls `document.exitPointerLock()`. Browser Esc-
    releases-lock composes with S1's Esc-exits-when-unlocked rule — document
    it in a code comment.
  - `controlMode: 'free' | 'followRandom' | 'followPick' | 'freeDrive'`
    field (S8 implements the non-free modes; S2 only `'free'` acts).
- `src/main.ts` (modify): instantiate `EditorCam` at boot; `enterEdit()` →
  `editorCam.enter()` + apply `entryPose(spine)`; sim branch: ring index from
  `editorCam.focusPoint()` (replace the S1 camera-position proxy); render
  branch: `editorCam.update(frameDt)` in the edit camera slot; `exitEdit()` →
  `editorCam.exit()`. Wire `editor.setCamPose/getCamPose/controlMode` (§7).
- `tools/test-edit-step2.mjs` (new) + runner line.

**Auto-test — `tools/test-edit-step2.mjs`:**

1. `enterEdit()` → `editor.getCamPose().pos[1]` is ≥ 150 (entry height floor)
   and finite; the pose x/z sit within `radius * 1.5` of the spine centre
   (compute the centre from `__outrun.spine.samples` in the page).
2. `editor.setCamPose([10, 200, 30], 90, -30)` → `getCamPose()` round-trips
   (`pos` equal to 1e-3, `yaw === 90`, `pitch === -30`); `camera.position`
   equals `[10, 200, 30]` synchronously.
3. `editor.controlMode === 'free'` (default).
4. Dispatch `KeyX` → no `pageerror` (headless has no user activation, so the
   lock request fails silently — the *policy state* is asserted manually in
   review; note it in the commit body).
5. WASD smoke: dispatch `keydown KeyW`, wait 800 ms, `getCamPose().pos`
   differs from the pre-press pose by > 0.5 m (movement integration runs).
6. `exitEdit()` → `mode === 'title'`, no errors.

📸 Evidence: `evidence/editmode/s2-entry-pose.jpeg` — top-down entry view
frozen after `enterEdit()` (this is the brief's "seen from above at a
distance" shot).

**Commit:** `Outrun-86: edit-mode S2 — EditorCam fly camera, entry pose, pointer-lock policy`

**Review gate:** protocol R.

---

## S3 — Floating Editor/Map panel scaffolding

**Plan sections:** §6 footprint (`src/ui/editPanels.ts` new, CSS in
`index.html`), brief §1.2 (two right-side floating panels, collapsible
sections, **all collapsed by default**), §3.2 (panels take pointer events;
lock auto-releases over them).

**Files**

- `src/ui/editPanels.ts` (new): `class EditPanels` — house DOM pattern
  (`document.createElement` + `innerHTML` + `data-act` bindings +
  `document.body.appendChild`; see titleScreen.ts L109–147 and pauseMenu.ts
  L36–121 for the pattern). Two fixed right-side panels:
  - **Editor panel** `data-panel="editor"` with sections (header rows that
    toggle `.open` on their `<section>`): `file`, `settings`.
  - **Map panel** `data-panel="map"` with sections: `title`, `item`,
    `graphics`, `map-settings`, `terrain`.
  - **Every section ships collapsed** (no `.open` class in the initial
    markup). Section content is empty scaffolding — later steps fill it.
  - Public API: `show()/hide()` (class toggle), `onPanelHover` callback
    (fires `pointerenter` on any panel → main wires it to
    `document.exitPointerLock()`, §3.2), `showHint(msg)` transient hint popup
    element (needed by S6 clone hint; scaffold now), `sectionEl(panel, name)`
    query helper for later steps' wiring.
- `index.html` (modify): CSS in the `<style>` block (L10–320) —
  `.edit-panel` (fixed, right: 12 px, stacked column, `pointer-events: auto`,
  z-index below the pause overlay), `.edit-section`, `.edit-section-head`
  (clickable header), collapsed = content `display: none` / `.open` reveals,
  monospace/neon house look matching the existing title/pause styles.
- `src/main.ts` (modify): instantiate `EditPanels` at boot; `enterEdit()` →
  `panels.show()` + wire `onPanelHover`; `exitEdit()` → `panels.hide()`.
- `tools/test-edit-step3.mjs` (new) + runner line.

**Auto-test — `tools/test-edit-step3.mjs`:**

1. In title: `.edit-panel` elements exist in the DOM but are hidden (no
   `show` class / `getBoundingClientRect` width 0 or `display: none`).
2. `enterEdit()` → exactly **2** `.edit-panel` elements, both shown; each
   panel's `getBoundingClientRect().left > innerWidth / 2` (right side).
3. All `.edit-section` elements start **collapsed** (no `.open` class;
   content not visible — assert via `offsetParent === null` or the CSS
   contract chosen).
4. Click (`.click()` on) the Editor panel's `file` header → that section has
   `.open`; click again → collapsed. Repeat once on a Map-panel section
   (`graphics`).
5. `exitEdit()` → panels hidden; no `pageerror`s.

📸 Evidence: `evidence/editmode/s3-panels.jpeg` — edit view with the Editor
panel's `file` section opened.

**Commit:** `Outrun-86: edit-mode S3 — floating Editor/Map panel scaffolding (collapsed sections)`

**Review gate:** protocol R.

---

## S4 — Map document model, slug rules, localStorage slots

**Plan sections:** §5 (document format), §3.12 (save/load mechanics, slug
rule, duplicate-name rejection), §3.4 (starter map factory), §7
(`saveDoc`/`loadDoc`). Pure logic — no scene changes.

**Files**

- `src/edit/mapDoc.ts` (new):
  - Types per §5: `MapDoc { format: 'outrun86.map'; version: 1; meta:
    { name, slug, title, subtitle }; track: TrackDefJson (full plain TrackDef —
    trackDef.ts L18–90, all fields, no functions); items: ItemRecord[]
    (record shape §3.6); mapSettings: { traffic: { enabled, density,
    variation, types: ('city'|'countryside')[] }, modes: string[], weather:
    string[] }; graphics: Record<string, number|boolean> }`.
  - `trackToDocDef(def: TrackDef)` / `docDefToTrack(json)` — plain JSON both
    ways (TrackDef is already data-only).
  - Serialisation: numbers rounded to **2 decimals** (§3.12/§5 size note),
    stable key order, `serialize(doc): string`.
  - `parse(json): { ok: true; doc } | { ok: false; error: string }` —
    field-by-field defensive parsing following `save.ts` discipline (L74–101:
    try/catch, per-field type checks, unknown fields ignored); version gate
    (`version > 1` → error "future format" panel message text); slug rules
    (§3.12): slug = lowercased `meta.name` → `[a-z0-9-_]`, capped at 32
    chars; collisions with built-in ids (`city`, `nordic`, `drag`, …) or other
    registered/known slugs get `-2`, `-3`, … suffixes — `parse` takes the set
    of taken slugs as an argument.
  - `findDuplicateName(doc, slots): string | null` — case-insensitive
    `meta.name` match against stored slots (rejection happens at **save**
    time, §3.12).
  - `starterMapDoc(name)` (§3.4 "New"): flat plain — `terrainAmp: 0`,
    `elevAmp: 0`, `bankK: 0`, `maxBank: 0`; simple **closed rectangular**
    spine (e.g. points `[[0,0],[400,0],[400,300],[0,300]]`), `sampleSpacing:
    2`, `chunkLength: 256`, `closed: true`, `lanes: 2`, `roadWidth: 12`,
    `corridorHalf: 8.5`, `terrainHalfWidth: 100`, fixed seed, `mood: 'day'`,
    `surfaces: []`, `spawnIndex: 5`, `vegInnerLat` default — instantly
    drivable/testable.
  - localStorage slots: key `outrun86:editmaps:v1`, shape
    `{ [slug]: MapDoc }`; `loadSlots()/storeDoc(doc)/dropDoc(slug)` — every
    touch try/catch-wrapped (private mode/quota safety, save.ts house rule).
- `src/main.ts` (modify): session doc state `let editDoc: MapDoc | null`;
  `enterEdit()` builds it (`trackToDocDef` of the current spine def, or the
  matching slot if one exists); wire `editor.saveDoc(): string` (serialises
  `editDoc`; **throws** `Error('duplicate map name: …')` on
  `findDuplicateName` hit — the panel catches and shows the message in S11)
  and `editor.loadDoc(json): { ok, error? }` (parse → on ok: set `editDoc`,
  `storeDoc`; track/items/settings application lands in later steps — S4 only
  swaps the doc + slot).
- `tools/test-edit-step4.mjs` (new) + runner line.

**Auto-test — `tools/test-edit-step4.mjs`** (pure-logic, in-page):

1. `editor.saveDoc()` → JSON string; `JSON.parse` → `format ===
   'outrun86.map'`, `version === 1`, `meta.slug` matches `/^[a-z0-9-_]+$/`,
   `items` is an array, `track.points.length > 0`.
2. Round-trip: `editor.loadDoc(editor.saveDoc())` → `{ ok: true }`;
   `saveDoc()` again → **deep-equal** first string (2-decimal rounding is
   idempotent).
3. `editor.loadDoc('{bad json')` → `{ ok: false, error }` (string);
   `loadDoc(JSON.stringify({...doc, version: 2}))` → `{ ok: false }`
   (version gate).
4. Slug sanitisation: `loadDoc` a doc with `meta.name: 'TEST MAP 1'` →
   `saveDoc()`'s `meta.slug === 'test-map-1'`; name `'city'` → slug ≠ `'city'`
   (counter suffix applied).
5. Duplicate rejection: pre-seed
   `localStorage['outrun86:editmaps:v1']` (via `page.evaluate`) with a doc
   named `alpha-slug-x` under a different slug, `enterEdit()`, then
   `editor.saveDoc()` must **throw** with /duplicate map name/i.
6. Starter factory sanity (via the S11 hook later; here): `parse` accepts a
   starter-shaped doc — assert `starterMapDoc` is reachable through
   `loadDoc` by feeding `saveDoc()` output of a fresh `enterEdit()` on the
   `drag`-free default map (no track swap yet). *(Kept light on purpose; the
   full New-path e2e is S11.)*

**Evidence:** none (pure logic).

**Commit:** `Outrun-86: edit-mode S4 — map document model, slug rules, localStorage slots`

**Review gate:** protocol R.

---

## S5 — Item catalog + template adapters + readiness contract

**Plan sections:** §3.6 (`CatalogTemplate` + per-source adapters), §3.8
(catalog contents — **what the loaders actually produce**), §8 (readiness
contract + known-fast-subset test strategy), §7 (`catalog()`).

**Footprint deviation (documented, approved by this plan):** plan §6 does not
list `metropolProps.ts`/`stripProps.ts`, but §3.6's adapters read
`BuildingTemplate`/`StripTemplates`, which are **module-private**
(metropolProps.ts L32–56 `T` cache; stripProps.ts L56–78 `T` cache). The
catalog cannot exist without read access, so this step adds two **tiny
additive accessor exports** (no behaviour change):
`getMetropolTemplates(): MetropolTemplates | null` (metropolProps.ts) and
`getStripTemplates(): StripTemplates | null` (stripProps.ts). Flag it in the
review.

**Files**

- `src/edit/itemCatalog.ts` (new):
  - `CatalogTemplate` per §3.6: `{ id, label, category, build():
    THREE.Object3D, footprint: number, settingsSchema?: Record<string,
    unknown> }`.
  - Adapters:
    - **Nature** — `propAssets` kinds pine/snowpine/rock/shrub/cactus/grass/
      palm (propAssets.ts L14–15; **no broadleaf** — R1-10): if `hasProp(k)`,
      `build() = new THREE.Mesh(getProp(k).geo, getProp(k).mat)` (shared geo +
      `userData.shared` material — clones share them, house rule),
      `footprint` = cached `boundingSphere.radius` of the geo. Ids `veg:<kind>`.
    - **City** — `getMetropolTemplates()`: lowpoly ×22 → `city:lowpoly_<i>`,
      towers ×7 → `city:tower_<i>`, backdrop ×10 → `city:backdrop_<i>`
      (metropolProps.ts L6–13 counts); `build() = template.group.clone(true)`,
      `footprint = max(halfW, halfD)`.
    - **Strip** — `getStripTemplates()`: concrete/warehouse/construction
      buildings → `strip:<kind>_<i>`; **Street furniture** — the strip pack's
      `SignalTemplate`s → `strip:signal_<i>` (traffic signals). Road-sign
      templates stay out of v1 (no accessor exists; §3.8 honesty rule — the
      dropdown must not promise what the loader doesn't hand over).
    - **Roads** — v1 = `crossings` (×22 family) + `Road1High` deck **only**
      (metropolProps.ts L43–44: the two families `loadMetropolProps()`
      actually extracts) → `roads:crossing_<i>`, `roads:deck`. Straight/corner
      kit pieces: **not** in the dropdown (phase-2 extractor, §3.8).
  - Readiness (§8): `ready(): boolean` (true once the known-fast prop-bank
    subset resolved **or** 15 s elapsed — banks never block); `entries():
    CatalogTemplate[]` — whatever resolved by call time; the panel dropdown
    rebuilds when it opens (live refresh = optional polish, not v1).
- `src/main.ts` (modify): create the catalog at boot (banks ride the boot
  asset race, main.ts L74–77 — resolved before the title gate); wire
  `editor.catalog(): { id, category, label }[]` (§7).
- `tools/test-edit-step5.mjs` (new) + runner line.

**Auto-test — `tools/test-edit-step5.mjs`:**

1. Wait up to **15 s** for `editor.catalog().length > 0` (§8 cap).
2. **Known-fast subset present** (prop GLBs are committed — verified:
   `public/models/props/pine.glb`, `rock.glb`, `shrub.glb`): ids `veg:pine`,
   `veg:rock`, `veg:shrub` all in `catalog()`.
3. Every entry: `id` matches `/^[a-z]+:[a-z0-9_]+$/`, `category` non-empty,
   `label` non-empty; ids unique.
4. City/strip/roads entries asserted **only if present** (§8 — never fail on
   a slow/missing pack): if any `city:` id exists, at least one `roads:` id
   exists too (they share the metropol loader).
5. No `pageerror`s.

**Evidence:** none (list-level; the dropdown UI lands with S6).

**Commit:** `Outrun-86: edit-mode S5 — item catalog + template adapters + readiness contract`

**Review gate:** protocol R.

---

## S6 — Item layer: place/select/transform/clone/delete + ghost-move

**Plan sections:** §3.6 (item model + rotation frames: world-frame XYZ around
world up; `normal: 'terrain'` tilts first, Y slider rotates around the
item's local up), §3.9 manual path (click-to-place), §3.10 (clone = `C`,
grey-out + *"Select an item to clone"* hint, `Delete`/`Backspace` removes),
§3.11 (ghost-move verbatim: half-transparent ghost follows the mouse,
**left-click commits, right-click cancels**), §3.7 (settings scope — `settings{}`
round-trips; tint row only for uniquely-owned materials, i.e. none today).

**Files**

- `src/edit/itemLayer.ts` (new): `class ItemLayer`:
  - `root: THREE.Group` added to the scene once; records `ItemRecord[]`
    (§3.6 shape: `{ id: 'i1'…, catalog, position[3], rotation[3] (deg, world
    XYZ), scale[3], normal: 'up'|'terrain'|'default', snapTerrain: bool,
    settings{} }`).
  - `add(catalogId, pos)` → clone template, apply rotation/scale/normal, seat
    y via `heightAt(x, z, def, lateral, bank, elev)` when `snapTerrain`
    (terrain.ts L200; get `lateral`/`bank` from `spine.surfaceAt(x, z, hint)`,
    track.ts L260). Returns the record.
  - `select(id)` / `selected` / `remove(id)` / `cloneSelected()` (ring offset
    placement — naive ring in S6, rejection-sampled in S7) / `transform(id,
    patch)` (rotation deg → quaternion; `normal` re-alignment: `up` =
    identity, `terrain` = align to `slopeAt` normal (terrain.ts L232),
    `default` = catalog orientation; scale XYZ; snap re-seat).
  - **Ghost-move** (§3.11): `startMove(id?)` spawns a half-transparent clone
    (`material.opacity = 0.5, transparent = true` — clone materials, never
    touch the shared ones); the ghost follows the mouse via raycast against
    the scene (item layer excluded) with a fallback projection onto the spine
    surface (`nearestIndex` + lateral) when the ray misses; **left-click
    commits** (original moves to ghost pos, ghost discarded), **right-click
    cancels** (`contextmenu` `preventDefault` while active). Test seam:
    `moveSelected(pos?: [x, z])` — with `pos`, the ghost jumps there
    immediately (no mouse needed headless).
  - Click-select: `pointerdown` raycast against `root.children` → select;
    miss → deselect. Only live when `mode === 'edit'`, control mode `free`,
    and the cursor is not over a panel.
- `src/ui/editPanels.ts` (modify): fill the Map panel **ITEM** section —
  Add (catalog dropdown grouped by category, rebuilt on open §8; direction
  select Up/Terrain/Default; Autoplace checkbox), Clone button (greyed +
  hint when nothing selected, §3.10), Move button, snap-to-terrain checkbox
  (default on), Rotate X/Y/Z sliders + snap checkboxes 15/45/60/90, Scale
  X/Y/Z sliders, Edit subsection (settings rows render only when a
  `settingsSchema` exists — none in v1, §3.7).
- `src/main.ts` (modify): instantiate `ItemLayer` at boot (group hidden
  outside edit); keydown edit block: `KeyC` → `cloneSelected()` (no
  selection → `panels.showHint('Select an item to clone')` + button grey),
  `Delete`/`Backspace` → remove selected; pointer events routed to the layer
  per the gating above; wire hooks `addItem/transformItem/removeItem/
  getItems` (§7) + the additive selection/clone/ghost hooks (ledger).
- `tools/test-edit-step6.mjs` (new) + runner line.

**Auto-test — `tools/test-edit-step6.mjs`:**

1. `addItem('veg:pine', [x, 0, z])` (pick x/z ~60 m lateral of the spine so
   snapping is exercised) → returns an id string; `getItems().length === 1`;
   record position ≈ `[x, heightAt(...), z]` (snap default on — compare
   against `editor.terrainProbe` if S7 landed, else against the record's own
   y stability across `transformItem` no-ops); `settings: {}` present.
2. `transformItem(id, { rotation: [0, 45, 0], scale: [1, 1.2, 1], normal:
   'terrain' })` → `getItems()[0]` matches; the scene object's quaternion is
   finite and non-identity.
3. Clone: `select(id)` → `cloneSelected()` → `getItems().length === 2`,
   second record same `catalog`, position differs by > 1 m. No selection →
   `cloneSelected()` is a no-op (length stays 2) and the hint element appears
   (DOM query for the hint text).
4. `removeItem(id)` → length 1; `root.children.length` drops accordingly
   (probe via scene traversal count under the layer group — expose a
   `getItems()`-side assertion only; no scene leaks: add-then-remove leaves
   `root.children.length === 1`).
5. Ghost-move state machine: `select(id)` → `moveSelected([x2, z2])` →
   `getGhostState() === 'moving'`; `cancelMove()` → state `'idle'`, original
   position unchanged; `moveSelected([x3, z3])` → `commitMove()` → state
   `'idle'`, original position ≈ `[x3, y, z3]`.
6. DOM click-select: project a placed item's world pos through `camera`
   (using `__outrun.THREE`) to screen coords, dispatch `pointerdown` there →
   `getSelected()` returns that id.
7. Round-trip: `JSON.parse(JSON.stringify(getItems()))` stable at 2 decimals.
8. No `pageerror`s.

📸 Evidence: `evidence/editmode/s6-items-ghost.jpeg` — three placed items +
an active ghost (freeze-loop shot; call `moveSelected` before freezing).

**Commit:** `Outrun-86: edit-mode S6 — item layer: place/select/transform/clone/delete + ghost move`

**Review gate:** protocol R.

---

## S7 — Auto-place rejection sampling

**Plan sections:** §3.9 (checked + selected → candidate ring at
`footprintA + footprintB + margin`, rejection-sampled against (a) other
items' footprint circles, (b) the road corridor — `surfaceAt` lateral <
`corridorHalf + item footprint`, (c) steep slope — `slopeAt`); §3.10 (clone
auto-places through the same sampler); §2.1 brief note ("placed close to the
selected item — but not inside other items things or on the road").

**Files**

- `src/edit/itemLayer.ts` (modify): replace the S6 naive ring with
  `autoPlaceNear(nearRecord, catalogId)`: golden-angle candidate ring
  (radius = footprints + 2 m margin, ~48 candidates, expanding spiral if all
  rejected); per candidate reject on (a) overlap with every other record's
  footprint circle, (b) `spine.surfaceAt(x, z, hint).lateral <
  def.corridorHalf + footprint + 0.5`, (c) `slopeAt(x, z, def, lateral,
  bank, elev) > 0.35`; accept the first clean candidate; if none, return
  `null` (UI hint "No space found near the selection" — transient, reuse
  `panels.showHint`). Clone + autoplace-checkbox paths both route through it.
- `src/main.ts` (modify): autoplace checkbox semantics (§3.9): checked +
  selected → next Add click auto-places near the selection; unchecked →
  manual "click to place"; checked + **no** selection → the panel flips the
  Add control to "Click to place" (brief §2.1). Wire additive hook
  `editor.autoPlaceNear(catalogId, nearId): string | null` and
  `editor.terrainProbe(x, z)` (ledger).
- `tools/test-edit-step7.mjs` (new) + runner line.

**Auto-test — `tools/test-edit-step7.mjs`:**

1. Seed: `addItem` a pine at a clean roadside point (lateral > corridorHalf).
2. `autoPlaceNear('veg:rock', <seedId>)` × 8 → every returned record passes:
   - **corridor**: `__outrun.spine.surfaceAt(x, z, hint).lateral >=
     def.corridorHalf + footprint - 0.5` (footprint read via the catalog hook
     list — assert ≥ the pine/rock radii sum is *not* required per pair, but
     each new item must clear the road);
   - **overlap**: pairwise horizontal distance ≥ `footprintA + footprintB -
     0.25` for every pair of the 9 items;
   - **slope**: `editor.terrainProbe(x, z).slope <= 0.35 + eps`.
3. No placement lands inside the corridor even when the nearest clean spot
   requires crossing it (assert none of the 8 has lateral < corridorHalf).
4. Degenerate case: seed an item **on** the corridor edge and auto-place 4 —
   still no violations (the sampler expands the spiral).
5. No `pageerror`s.

**Evidence:** none (logic-level; S6's shot already shows placement).

**Commit:** `Outrun-86: edit-mode S7 — auto-place rejection sampling (corridor/overlap/slope)`

**Review gate:** protocol R.

---

## S8 — Editor panel controls: control modes, traffic show/hide, weather + mood previews

**Plan sections:** §3.2/§3.15 (control modes: free / follow random /
pick-to-follow / free drive), §3.13 (`TrafficFleet.setVisible` — no `group`
exists, R1-1), §3.14 (`trafficGroupOf` taxonomy — **against the variant names
that actually exist**, see risk note), §3.16 (these settings are
session-only, never written into the document), §3.19 (camera-speed +
sensitivity sliders = v1 rows), §7 (`setTrafficVisible`, `setMood`,
`setWeatherPreview`).

**Files**

- `src/ai/traffic.ts` (modify):
  - `setVisible(v: boolean)`: flip `.visible` on **every** owned instanced
    mesh (`bodyInsts`, `glassInsts`, `wheelInst`, `rimInst`, `trimInst`,
    `shadowInst`, `glbInsts[][]`, `headInsts[]`, `tailDimInsts[]`,
    `tailBrightInsts[]`, `lightInsts[]`) **and** gate `update()` (L721) —
    `if (!this.visible) return;`. **Careful:** `headPoolInst.visible` is
    owned by `setLightsOn` (L1084–1087) — `setVisible(true)` must restore
    `headPoolInst.visible = headPoolOn`, never force it true.
  - `pickByRay(raycaster): number` — intersect the fleet's instanced meshes;
    map the hit (`object` → variant index, `instanceId` → slot) through the
    private `variantOf`/`slotOf` arrays (L525–531) to a civilian index;
    `-1` on miss. (InstancedMesh raycast yields `instanceId` in three 0.187.)
  - `trafficGroupOf(variantName): 'city' | 'countryside'` per §3.14, mapped
    onto the **real** pools: GLB `traffic_bus/big_truck/truck/limo/police` →
    city; `traffic_pickup/suv` → countryside (glbCars.ts L430–437 names);
    procedural `sedan`/`wagon` → city, `pickup` → countryside (VARIANTS,
    traffic.ts L193–215). **The plan's §3.14 list mentions `coupe`/`hatch`/
    `minivan` — they do not exist in this build**; unknown names default to
    `'city'` (robust, documented in a comment).
  - Additive probes for tests: `get civilianCount()`, `debugGroups():
    ('city'|'countryside')[]` (per-civvy group via its variant name).
- `src/edit/editorCam.ts` (modify): implement the non-free modes —
  `followRandom`: on enter, `editTraffic.pickFollowCar()` + re-pick every 7 s
  (title FOLLOW_S cadence); camera pose = chase offset behind/above
  `followPose(out)` output (NaN → fall back to free pose); ring centre =
  `followSampleIndex()`. `followPick`: `pointerdown` → `pickByRay` → follow
  that civilian (add `setFollowIndex(i)` to the fleet). `freeDrive`: click a
  map point → `spine.nearestIndex` → arc → `vehicle.placeAt(arc, 0)`
  (vehicle.ts L771) + `car.group.visible = true` + WASD drives via `input`
  with the existing `ChaseCam` (`cam.update`); leaving the mode hides the car
  again. Speed/sensitivity slider fields + `setSpeed/setSensitivity`.
- `src/ui/editPanels.ts` (modify): fill the Editor panel **SETTINGS**
  section — control-mode select (FREE / FOLLOW RANDOM / PICK TO FOLLOW /
  FREE DRIVE), traffic show/hide checkbox, weather select (none/rain/snow +
  intensity slider), time-of-day select (the 5 `MoodId`s, sky.ts L23),
  camera-speed slider, sensitivity slider (§3.19).
- `src/main.ts` (modify): wire `editor.controlMode` get/set,
  `setTrafficVisible`, `setMood(id)` (→ `applyMood`, session-only),
  `setWeatherPreview(mode, intensity)` (→ `weather.setWeather`,
  session-only — §3.16: never touches `editDoc`); edit sim branch: follow
  modes feed the ring centre from the followed car; freeDrive branch drives
  `car.step(dt, input)` + `cam.update`.
- `tools/test-edit-step8.mjs` (new) + runner line.

**Auto-test — `tools/test-edit-step8.mjs`:**

1. `setTrafficVisible(false)` → `editor.trafficMeshProbe()` reports
   `{ total > 0, visible: 0 }`; `setTrafficVisible(true)` → `visible ===
   total` **except** the head-pool count (assert `visible === total -
   headPoolCount` or expose `headPoolOn` in the probe — the probe returns
   `{ total, visible, headPoolOn }`).
2. `controlMode = 'followRandom'` → wait ~2 s → `getCamPose().pos` moved
   from the entry pose and is finite; ring keeps building (`__outrun.ring.
   activeCount > 0`).
3. `controlMode = 'freeDrive'` → additive hook `editor.driveTo(x, z)`
   (same code path as the click): vehicle chassis position within ~15 m of
   the clicked spine point (nearest-sample semantics); `car.group.visible ===
   true`; dispatch `keydown KeyW` + wait 1.5 s → `__outrun.vehicle.
   forwardSpeed > 0.5` (physics drives). Switch back to `free` → car hidden.
4. `setMood('day')` → `__outrun.kit.renderer.toneMappingExposure` changes
   (day mood's exposure ≠ sunset's — sky.ts L548) and no errors; then
   `setMood('sunset')` restores.
5. `setWeatherPreview('rain', 0.5)` → after ~2 s `__outrun.weather.rainLevel`
   ramps toward > 0; `editor.saveDoc()`'s `mapSettings.weather` **unchanged**
   (§3.16 session-only).
6. No `pageerror`s.

📸 Evidence: `evidence/editmode/s8-mood-day.jpeg` — mood-preview shot (day
mood over the track) + optionally `s8-follow.jpeg` (follow-cam frame).

**Commit:** `Outrun-86: edit-mode S8 — editor control modes, traffic show/hide, weather + mood previews`

**Review gate:** protocol R.

---

## S9 — Map panel: title/subtitle, graphics, map settings, terrain knobs

**Plan sections:** §3.4 (Terrain section = "terrain editor lite" over the
existing `TrackDef` knobs), §3.12/§5 (graphics block in the document), §3.13
(density/variation rebuild-on-change, 300 ms debounce), §3.14 (type groups
filter the variant pool), §3.19 (reset-graphics button, spine length + point
count readout, spawnIndex slider), §6 footprint (`renderer.ts` named
`bloomPass` + bloom setters — R1-2; `sky.ts` sun/hemi/env intensity setters).

**Files**

- `src/render/renderer.ts` (modify): L193 anonymous
  `composer.addPass(new UnrealBloomPass(...))` → named
  `readonly bloomPass: UnrealBloomPass` field + `setBloomStrength/
  setBloomThreshold/setBloomRadius` (R1-2).
- `src/render/sky.ts` (modify): thin setters `setSunIntensity(f)/
  setHemiIntensity(f)/setEnvIntensity(f)` — multipliers over the current
  mood's base values (re-applied inside `setMood`), env via
  `scene.environmentIntensity` (three 0.187 supports it; guard for absence).
- `src/ai/traffic.ts` (modify): `TrafficOpts` gains `variation?: number`
  (colour/model jitter amplitude over `CIV_COLORS`, L64) and `types?:
  ('city'|'countryside')[]` (variant-pool filter via `trafficGroupOf`).
  Density itself needs no new fleet code — main rebuilds the fleet with a
  new `civvyCount` (constructor L512–513 computes it; §3.13 decided:
  rebuild-on-change, 300 ms debounce).
- `src/ui/editPanels.ts` (modify): fill the Map panel —
  - **TITLE**: name/title/subtitle textboxes (`setMeta` hook).
  - **GRAPHICS**: grouped collapsible rows — *Lighting* (sun/hemi/env
    intensity), *Effects* (AO toggle + scale, SSR slider, haze), *Post*
    (exposure, bloom strength/threshold/radius, lens-flare toggle) +
    **reset-to-defaults** button (§3.19).
  - **MAP SETTINGS**: traffic enable + density (0..1) + variation (0..1) +
    type-group checkboxes (all/city/countryside, §3.14); game-modes checkbox
    list built from `MODES` (registry.ts L13–20); weather-set checkboxes
    (none/rain/snow).
  - **TERRAIN**: sliders for `terrainAmp`, `elevAmp`, `bankK`, `maxBank`,
    `terrainHalfWidth`, seed, spawnIndex (§3.4/§3.19).
  - Header readout: `spine.length` + sample count (§3.19 geometry readout).
- `src/main.ts` (modify): wire `editor.getGraphics()/setGraphics(patch)`
  (apply to kit/sky/main state — exposure, bloom*, AO, SSR via the local
  `ssrStrength`, haze, lens flare, sun/hemi/env — and store into
  `editDoc.graphics`), `editor.setMapSettings(patch)` (traffic → debounced
  **edit-fleet rebuild** with density/variation/types; modes/weather →
  stored in the doc; `traffic.enabled === false` → `setVisible(false)`),
  `editor.setTrackPatch(patch)` (clone the live def, apply knobs,
  `rebuildWorld(cloned)` — **and rebuild `editTraffic` afterwards**:
  `rebuildWorld` disposes the race `traffic` (L702) and swaps the spine, so
  the edit fleet must be re-spawned on the new spine; extend `rebuildWorld`
  with an edit-fleet re-spawn line), `editor.setMeta(patch)`.
- `tools/test-edit-step9.mjs` (new) + runner line.

**Auto-test — `tools/test-edit-step9.mjs`:**

1. `editor.getGraphics()` returns the defaults (exposure ≈ 1.27 per
   renderer.ts L158, `ao: true`…); `setGraphics({ bloomStrength: 0.8 })` →
   `__outrun.kit.bloomPass.strength === 0.8`; `setGraphics({ exposure: 1.0 })`
   → `kit.renderer.toneMappingExposure === 1.0`; `getGraphics().bloomStrength
   === 0.8` (doc round-trip).
2. `setMapSettings({ traffic: { density: 1 } })` → wait out the 300 ms
   debounce + rebuild → `__outrun.editTraffic.civiliansView.length` differs
   from the pre-change count (density rebuild path).
3. `setMapSettings({ traffic: { types: ['city'] } })` → after rebuild,
   `editTraffic.debugGroups()` contains only `'city'`.
4. `setMapSettings({ modes: ['quickRace'], weather: ['rain'] })` →
   `saveDoc()`'s `mapSettings` reflects both.
5. `setTrackPatch({ terrainAmp: 0 })` on the default (mountains) map → after
   the rebuild: `__outrun.spine.def.terrainAmp === 0`, `ring.activeCount > 0`,
   `editTraffic !== null` (re-spawned on the new spine), no `pageerror`s.
   (Built-in tracks keep their pristine def — the patch clones; assert
   `TRACKS`-side safety via `loadTrack('mountains')` still working afterwards
   — `__outrun.loadTrack('mountains', true)` succeeds.)
6. `setMeta({ title: 'NEON HARBOR', subtitle: 'coastal sprint' })` →
   `saveDoc()`'s `meta` reflects both.
7. No `pageerror`s.

📸 Evidence: `evidence/editmode/s9-graphics.jpeg` — bloom-boosted frame
(freeze-loop) proving the graphics path reaches the composer.

**Commit:** `Outrun-86: edit-mode S9 — Map panel: title/subtitle, graphics, map settings, terrain knobs`

**Review gate:** protocol R.

---

## S10 — Custom-map registration, title integration, applyWeather, SW bypass, index generator

**Plan sections:** §3.12 (the corrected mechanism: `registerCustomMap`
mutates `TRACKS` — R1-5; titleScreen surgery — R1-4/R2-1; `applyWeather`
consult; `sw.js` `/maps/` bypass — R2-3; `maps.json` regenerable index —
R2-15; boot fetch capped 3.5 s, degrade to no custom maps), §3.5 (**Map
dropdown** over built-ins + registered customs — build-plan review
finding 1), §6 footprint (`trackDef.ts`, `titleScreen.ts`, `public/sw.js`,
`tools/gen-maps-index.mjs`).

**Files**

- `src/world/trackDef.ts` (modify): `registerCustomMap(def: TrackDef): void`
  — `TRACKS[def.id] = def` into the static record (idempotent; refuse to
  overwrite built-in ids — console.warn, house "console clean" rule).
- `src/ui/titleScreen.ts` (modify — the surgery R1-4/R2-1 identified):
  - L34 `TRACK_ORDER` becomes a **runtime list**: `refreshTrackList()`
    recomputes `Object.keys(TRACKS)` minus `drag` (+ registered customs),
    clamping `trackIndex`; called on registration and before `enter()`/
    `refresh()`.
  - L38–47 `TRACK_TAGLINES` stays as the built-in fallback; per-map subtitle
    comes from the map document via a `setTaglineProvider(fn: (trackId) =>
    string | null)` hook main.ts fills from the registered docs'
    `meta.subtitle` (§3.12b).
  - Mode gating: compose the existing `setModeOk` (L215) — main feeds
    `(id) => mpOk(id) && mapModesOk(id)` where `mapModesOk` consults the
    active/registered custom map's `mapSettings.modes` (built-ins keep
    current behaviour).
  - Additive test accessor: `getTrackIds(): string[]`.
- `src/ui/editPanels.ts` (modify — review finding 1, plan §3.5): a **Map
  dropdown** at the top of the Editor panel (above the sections): options =
  built-in track ids + registered custom map ids, rebuilt when the panel
  opens (same §8 discipline as the catalog dropdown). Selection calls
  main's `selectMap(id)`.
- `src/main.ts` (modify):
  - Boot: fetch `maps/maps.json` (capped 3.5 s like the other asset races,
    main.ts L74–77 pattern; degrade to **no custom maps**, console clean) →
    for each entry fetch `maps/<file>` → `mapDoc.parse` → `registerCustomMap`
    (track from `docDefToTrack`) + keep the doc for taglines/modes/weather.
  - `editor.selectMap(id): boolean` — validates the id against `mapIds()`,
    then `loadTrack(id, true)`, rebuilds `editDoc` (from the matching slot
    if one exists, else `trackToDocDef` of the new def), re-spawns the edit
    fleet on the new spine, refreshes panel state; `editor.mapIds()` returns
    the current list (built-ins + customs). This is plan §3.5's "maps chosen
    freely" control.
  - `loadDoc` success path also registers the doc's track (same session
    playability) + `title.refreshTrackList()`.
  - `applyWeather(trackId)` (L290–295): when the id is a registered custom
    map, pick deterministically from the doc's `mapSettings.weather` set
    (seeded by the map seed — reproducible); built-ins keep the hardcoded
    nordic/city behaviour verbatim.
- `public/sw.js` (modify): in the fetch handler (L38–67), **before** the
  cache-first branch: requests whose path (BASE-relative, Pages-subpath
  safe) matches `maps/…` or ends with `maps.json` bypass the cache —
  network-first with runtime fill (R2-3: committed maps must reach PWA users
  without a cache-version bump).
- `tools/gen-maps-index.mjs` (new): scans `public/maps/*.json` → writes
  `public/maps/maps.json` (`{ version, maps: [{ file, id, name, title }] }`).
  Conflict-safe by design: **regenerate, never hand-merge** (R2-15).
- `public/maps/`: create the directory with an initial empty index (generated
  by the tool; committed).
- `tools/test-edit-step10.mjs` (new) + runner line.

**Auto-test — `tools/test-edit-step10.mjs`:**

1. In-page: build a starter doc via `editor.newMap()`… (S11 hook — here use
   `editor.loadDoc` of a hand-built minimal doc string with
   `meta.name: 'test-harbor'`) → `{ ok: true }`; `editor.registeredIds()`
   includes `custom:test-harbor`; `__outrun.loadTrack('custom:test-harbor',
   true)` → `__outrun.spine.def.id === 'custom:test-harbor'` (the R1-5
   static-record lookup path).
2. Title list: `__outrun.title.getTrackIds()` includes `custom:test-harbor`
   (runtime `TRACK_ORDER` — the R1-4 surgery).
3. `fetch('maps/maps.json')` → `res.ok` and parses (the committed empty
   index is served by the dev server).
4. Generator: the test script shells `node tools/gen-maps-index.mjs` with a
   temp fixture dir (one fake `maps/zz-fixture.json`) → the generated
   `maps.json` lists it; running it twice is byte-stable (conflict-safe).
5. SW bypass: static assertion — the test reads `public/sw.js` and asserts
   the maps-bypass branch exists before the cache-first branch (the SW only
   registers in PROD builds, main.ts L1244 — a runtime headless test would
   need a production server; note it for the review).
6. Map dropdown (plan §3.5 — review finding 1): the Editor panel contains a
   `.edit-map-select` dropdown; `editor.mapIds()` includes every built-in id
   plus `custom:test-harbor`; `editor.selectMap('custom:test-harbor')` →
   `spine.def.id` switches and the edit doc follows; `selectMap('city')`
   switches back; `selectMap('nope')` → `false` (no track change).
7. No `pageerror`s; boot smoke unaffected (custom maps absent → degrade
   path).

📸 Evidence: `evidence/editmode/s10-title-custom.jpeg` — title screen with
the registered custom map selected (bottom strip shows its subtitle).

**Commit:** `Outrun-86: edit-mode S10 — custom-map registration, title integration, maps/ SW bypass, index generator`

**Review gate:** protocol R.

---

## S11 — File menu complete, operator doc, end-to-end verification

**Plan sections:** §3.12 (Save = download `map-<slug>.json` + localStorage
slot; Load = file or slot; duplicate-name panel message), §3.4 (New =
starter map), §3.19 (Save As…, Revert to last save — single-level undo),
§6 footprint (`docs/edit-mode.md` operator doc + the git feedback workflow).

**Files**

- `src/ui/editPanels.ts` (modify): fill the Editor panel **FILE** section —
  LOAD (file input → `mapDoc.parse` → `loadDoc`; plus a slot list from
  `loadSlots()`), SAVE (download `map-<slug>.json` via Blob + `storeDoc` +
  register; duplicate `meta.name` → panel message from the `saveDoc` throw),
  NEW (`starterMapDoc` → session doc; wire `editor.newMap()`), SAVE AS…
  (name prompt → new slug → save), REVERT (single-level undo to the last
  save, §3.19).
- `src/main.ts` (modify): wire the file actions; SAVE/NEW paths call
  `registerCustomMap` + `title.refreshTrackList()` so the map is playable
  from the title in-session.
- `docs/edit-mode.md` (new): operator-facing usage doc — entering edit
  (F2), panels, camera controls, item workflow (add/auto-place/clone/move/
  rotate/scale), settings vs document settings, save/load, and the **git
  feedback workflow**: exported maps are committed under
  `Outrun-86/public/maps/`, run `node tools/gen-maps-index.mjs`, commit both
  — `maps.json` is the only merge-conflict point and resolves by
  regenerating (R2-15).
- `tools/test-edit-step11.mjs` (new) + runner line (final e2e).

**Auto-test — `tools/test-edit-step11.mjs` (end-to-end, fresh page):**

1. `enterEdit()` → `editor.newMap()` → `saveDoc()` parses; `meta.title`
   default present; `editor.setMeta({ title: 'E2E MAP', subtitle: 'final
   check' })`.
2. Place items: `addItem('veg:pine', p1)`, `addItem('veg:rock', p2)`,
   `autoPlaceNear('veg:shrub', <pineId>)` (S7 sampler) → `getItems().length
   === 3`; `transformItem` one item (rotation + scale).
3. Settings: `setGraphics({ bloomStrength: 0.6 })`, `setMapSettings({
   traffic: { density: 0.8 }, modes: ['quickRace'] })`.
4. `editor.saveDoc()` → hold the JSON; `exitEdit()`;
   `loadDoc(json)` → `{ ok: true }`; `loadTrack('custom:<slug>', true)`.
5. Re-enter edit: `getItems()` round-trips — 3 items, positions equal to
   0.01, rotation/scale equal; `getGraphics().bloomStrength === 0.6`;
   `mapSettings.modes` = `['quickRace']`; `meta.title === 'E2E MAP'`.
6. File-menu DOM path: click SAVE (the download path stubbed via
   `URL.createObjectURL` spy in-page) → a `map-*.json` Blob was produced;
   click REVERT after mutating an item → item count back to the saved state.
7. `exitEdit()` → title; `getTrackIds()` includes the custom map; title
   selector shows `E2E MAP` (select it via `cycleTrack` DOM arrows and read
   `#track-name`).
8. Full-run: zero `pageerror`s; `tools/smoke-boot.mjs 5199` still green
   (the runner invokes it once at the end of the suite).

📸 Evidence: `evidence/editmode/s11-final.jpeg` (edit view: placed items +
panels + graphics applied) and `evidence/editmode/s11-title.jpeg` (title
with the e2e map selected).

**Commit:** `Outrun-86: edit-mode S11 — File menu complete + operator doc + end-to-end evidence`

**Review gate:** protocol R (final review also re-runs the whole suite:
`node tools/editmode-test.mjs`).

---

## Traceability — brief items → steps

| Brief item (edit-mode.txt) | Delivered by |
|---|---|
| A.a intro: maps chosen freely + modified | S10 (Editor-panel Map dropdown §3.5 + registration), S4+S11 (modify via doc save/load) |
| §1 top-down distant view | S2 (entry pose, §3.2) |
| §1 free camera (WASD-mouse flying), default | S2 (EditorCam fly mode, §3.3) |
| §1 traffic only, no active game mode | S1 (edit sim branch: fleet + physics, no orchestrator; §3.17) |
| §1 clear weather | S1 (`weather.setWeather('none', 0)` on entry, §3.16) |
| §1 no cycling of tracks | S1 (title/attract cycler untouched + `title.exit()`; §3.18) |
| §1.2 two floating right panels, collapsible, all collapsed by default | S3 |
| §1.2.1 File menu: Load / Save / New / More | S11 (menu + New starter + Save As… + Revert; mechanisms in S4) |
| §1.2.1.2 Control/mode: Free / Follow random / Pick to follow / Free drive | S8 (§3.15; `pickByRay` + `placeAt` free drive) |
| §1.2.1.2 Traffic (Show/hide) | S8 (`TrafficFleet.setVisible`, §3.13) |
| §1.2.1.2 Weather (select) | S8 (`setWeatherPreview`, session-only) |
| §1.2.1.2 Time of Day | S8 (`setMood`, 5 presets) |
| §1.2.1.2 Settings "More - think?" (camera speed, sensitivity) | S8 (§3.19 v1 rows); reset-graphics button in S9 |
| §2.0 Title/subtitle textboxes | S9 (panel + doc) + S10 (title integration) |
| §2.1 Item: Add — dropdown of all available models | S5 (catalog, §3.8 honesty rule) + S6 (dropdown UI) |
| §2.1 Normal direction: Up / Terrain / Default | S6 (record field + frames, §3.6) |
| §2.1 Autoplace checkbox (+ "Click to place" fallback) | S6 (UI states) + S7 (rejection sampling, §3.9) |
| §2.1 Clone + keyboard shortcut + grey-out + hint | S6 (`C` key, hint popup, disabled state, §3.10) |
| §2.1 Edit: click item | S6 (click-select) |
| §2.1 snap-to-terrain (default on) | S6 (`snapTerrain`, `heightAt` seating) |
| §2.1 Move ghost (left-commit / right-cancel) | S6 (§3.11 verbatim) |
| §2.1 Rotate sliders + snap 15/45/60/90 | S6 |
| §2.1 Scale XYZ | S6 |
| §2.1 item settings ("any settings available") | S4/S6 (`settings{}` round-trip; §3.7 scope decision — no schema rows in v1) |
| §2.2 Graphics sliders grouped Lighting/Effects/Post | S9 (renderer bloom setters R1-2, sky intensity setters, grouped rows, doc storage) |
| §2.3 Traffic: enable / density / variation / vehicle types | S9 (panel + rebuild-on-change §3.13) + S8 (`trafficGroupOf` taxonomy §3.14) |
| §2.3 Game modes list | S9 (checkbox list from `MODES`) + S10 (title gating) |
| §2.3 Weather modes checkboxes | S9 (set storage) + S10 (`applyWeather` consult) |
| §2.3 "More - think?" (geometry readout) | S9 (spine length + point count header, §3.19) |
| §3 keyboard shortcut for edit mode | S1 (**F2**, §3.1) |
| §4 save & feed back via git | S10 (registration/index/SW) + S11 (File menu + `docs/edit-mode.md` git workflow) |

## Definition of done

- [ ] Steps S1–S11 each committed individually, message per this plan, after
      its qvox review passed (protocol R).
- [ ] At HEAD: `npm run build` (tsc --noEmit && vite build) green;
      `node tools/smoke-boot.mjs 5199` green; `node tools/editmode-test.mjs`
      green end-to-end (all 11 step scripts).
- [ ] Title/drive/result behaviour unregressed (review checks + smoke);
      built-in tracks/weather/moods byte-identical in behaviour.
- [ ] `window.__outrun.editor` covers plan §7 in full + the additive ledger;
      every §7 hook exercised by at least one test.
- [ ] Evidence captured: `evidence/editmode/s1,s2,s3,s6,s8,s9,s10,s11*.jpeg`.
- [ ] `docs/edit-mode.md` written; `public/maps/` + `maps.json` +
      `tools/gen-maps-index.mjs` in place; `sw.js` maps-bypass committed.
- [ ] No files outside the footprints named in the steps were modified
      (deviations: S5 accessor exports, additive hooks — both documented).
- [ ] Traceability table above reviewed by the final qvox session.

## Risks & watch-outs (verified while reading the code)

1. **Git root is the parent monorepo.** `git add -A` would stage dirty
   siblings (`Bonfire3D`, `Ralley3D`, `Demolition`) and `Outrun-86_OLD/`,
   `scripts/`, untracked `evidence/`. Stage explicit paths only (rule 1).
2. **`rebuildWorld` disposes the race `traffic` and swaps the spine**
   (main.ts L700–708). Any edit-fleet or item-layer state keyed to the old
   spine must be rebuilt after a terrain-knob change (S9) — the edit fleet
   holds a spine reference; re-spawn it inside/after `rebuildWorld`.
3. **`loadTrack` guards**: `TRACKS[trackId]` static lookup +
   `mode !== 'title' && !force` bail (L728–731). Custom maps must go through
   `registerCustomMap`; tests must pass `force = true` mid-session.
4. **`TrafficFleet.setVisible` vs `setLightsOn`** (L1084–1087): the head-pool
   instanced mesh's visibility is owned by the light gate — `setVisible(true)`
   must restore `headPoolOn`, not force it true. And there is **no `group`**
   (R1-1): every owned instanced mesh must be flipped individually.
5. **Variant taxonomy drift**: plan §3.14 lists `coupe`/`hatch`/`minivan`,
   which do not exist in this build (procedural VARIANTS = sedan/wagon/pickup,
   traffic.ts L193–215; GLB names per glbCars.ts L430–437). `trafficGroupOf`
   maps what exists and defaults unknowns to `city` — never crash on a new
   pack name.
6. **`nearestIndex(x, z, hint)` takes a hint** (track.ts L233) — keep a
   moving-window hint for the editor camera/follow tracking, like the fleet
   does (`c.hint`).
7. **`heightAt`/`slopeAt` need `(x, z, def, lateral, bank, elev)`** — get
   `lateral`/`bank` from `spine.surfaceAt(x, z, hint)` before seating items.
8. **Render-loop mode gates**: engine audio (L969), HUD cluster (L987), C64
   gauges (L1063) all test `mode !== 'title'` — each needs an explicit
   `!== 'edit'` exclusion or the editor inherits drive-mode UI/audio.
9. **`Input.MAP` binds WASD/Space/KeyR/KeyX with `preventDefault`**
   (input.ts L3–13). EditorCam attaches its own listeners; the global Input
   stays harmless in edit (no drag mode → `shiftDown` never consumed), but
   don't be surprised by KeyX double-binding.
10. **Pointer lock needs user activation** — headless can never truly engage
    it; tests assert policy state/hooks, never `document.pointerLockElement`.
    Real-lock verification is a manual/review item.
11. **SwiftShader + Vite optimize-reloads**: page resets mid-test happen
    (shoot-signs-evidence.mjs L128–142 documents it). Every multi-phase test
    re-asserts state in a retry loop; catalog waits use the 15 s §8 cap.
12. **Shared materials** (`userData.shared = true` on propAssets geos/mats):
    item clones share them — no per-item tinting in v1 (§3.7); ghost clones
    must clone materials before setting opacity.
13. **`window.__outrun` is typed `Record<string, unknown>`** (main.ts L61–63)
    — no `declare global` surgery needed for the editor surface, but keep the
    object literal's existing getters intact.
14. **tsconfig is strict** with `noUnusedLocals`/`noUnusedParameters`/
    `verbatimModuleSyntax` — type-only imports must be `import type`; dead
    parameters fail `tsc --noEmit`.
15. **`sw.js` path matching must be BASE-relative** (Pages subpath,
    sw.js L8–11 comment) — match `maps/` against the SW-relative pathname,
    not absolute `/maps/`.
16. **ChunkRing pop-in is accepted** (§3.18/R1-9): the window is 2-behind/
    3-ahead (track.ts L1109; the L1065 doc comment is stale). Flying past the
    window edge in edit shows terrain pop-in — do not "fix" it by widening
    the window beyond the optional micro-tuning the plan allows.
17. **Evidence dirs are untracked house folders** — stage only the step's
    named `evidence/editmode/*.jpeg`, never the whole `evidence/` tree.
