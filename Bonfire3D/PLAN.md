# Bonfire3D — Update Plan

Progress tracker for the Bonfire3D update pass. Check items off as they land;
each phase is committed separately.

## Phase 1 — Settings import/export + persistence (goal)
- [ ] 1a. Refactor `bindSlider` in main.js to register every control in a
      `CONTROLS` table (id -> {el, apply, fmt}) so values can be set
      programmatically and re-applied.
- [ ] 1b. Add `exportSettings()` (JSON download of all slider/checkbox values
      + smoke tone) and `importSettings()` (file picker + clipboard paste,
      validated, applied through CONTROLS).
- [ ] 1c. Add Export/Import buttons to the settings panel (index.html) + CSS.
- [ ] 1d. Persist settings to `localStorage` (debounced save on change,
      restore on boot, URL params still win).
- [ ] 1e. Verify in browser (screenshot), commit.

## Phase 2 — Bug fixes
- [ ] 2a. `main.js:17` — `window.devicePixelRatio` is not a real property;
      use `window.devicePixelRatio || window.devicePixelRatio || 1` → correct
      standard property is `window.devicePixelRatio`. (Verify exact fix.)
- [ ] 2b. `ssao.js` — `disposeTargets()` double-disposes the shared depth
      texture (compRT.depthTexture === colorRT.depthTexture) and skips
      disposing ao/blur/comp when colorRT is null.
- [ ] 2c. `audio.js` — exponential gain ramps starting/ending at 0 can click;
      one-shots set `loop = true` pointlessly.

## Phase 3 — Polish
- [ ] 3a. README.md for the subproject (AGENTS.md: description + reproduction
      prompt; screenshot + root card already exist).
- [ ] 3b. Accessibility pass: aria-labels on icon buttons, focus styles.
- [ ] 3c. index.html meta polish (theme-color, favicon-free title).

## Deferred (documented, not implemented)
- Three.js r128 → modern upgrade: too risky without a test harness; the custom
  material shims are woven through every file.
- Texture generation in a Web Worker: load hitch is acceptable; worker adds
  complexity for little gain at this asset count.
- Adaptive firefield substeps: fixed 1/30 + max 4 substeps already caps cost.

## Log
- (entries appended as phases complete)
