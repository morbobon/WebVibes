# Goal batch 4 (2026-12-20) — edit-mode sim menu

Operator brief: "To top-center-menu the add another menu to the right of the
existing - for controlling simulation: play/pause + speed(slider 0...2 (0.1
steps))."

## What changed

- **The toolbar grew a second menu** (`.edit-sim-group`, dividered) to the
  RIGHT of PLAY TRACK / Control / View / Traffic: a pause/resume button (glyph
  mirrors the state, ⏸ live / ▶ paused) + a **Speed** slider (0..2, step 0.1;
  0 ≈ paused, 1 real time, 2 double).
- **`Loop.timeScale`** scales the sim accumulator only
  (`acc += frameDt * timeScale`). The render pass (editor camera fly, traffic
  interpolation) stays real time — the view keeps working while the sim is
  frozen or slowed. Default 1 = byte-identical behaviour.
- Session state (`simPaused` / `simSpeed`) routes through `applySimRate`;
  **exitEdit resets the rate to real time** so a pause never leaks into the
  title or a race. `window.__outrun.sim` exposes `{paused, speed, timeScale}`.
- step39's toolbar control contract extended: play + mode + view + traffic +
  sim-pp + sim-speed.

## Verification

- `tools/probe-sim-menu.mjs`: 16 passed, 0 failed — group sits right of the
  traffic box on the same row; slider attrs 0/2/0.1; pause → timeScale 0 and
  `physics.step` stops being called (frozen); resume → flows; speed 2 →
  timeScale 2 and still flows; speed 0 → parks; exitEdit → rate reset; zero
  page errors.
- `test-edit-step39` 29/0 (toolbar contract), `probe-boot` clean.

## Evidence

- `evidence/editmode/s39-toolbar.jpeg` — the gate shot: sim group (⏸ Speed
  slider) riding right of Traffic, dividered, single slim row.