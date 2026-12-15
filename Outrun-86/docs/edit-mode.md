# Edit mode — operator doc

The editor is a fourth game state beside title / drive / result. It exists so
maps can be composed from the game's own world kit, inspected top-down, and
fed back into the repo as playable custom maps.

## Entering and leaving

- **F2** toggles edit mode from any state. Leaving always lands on the title
  (a race torn down on entry cannot be resumed); the cut rides the fade.
- Entry is a clear-weather, traffic-only session: no game mode orchestrator,
  no player car, HUD chrome hidden. The editor camera is a fly cam.

## The two panels

Two floating panels sit on the right, collapsible, **all sections collapsed by
default** (they re-collapse on every entry):

- **EDITOR** — the map dropdown on top (built-in menu tracks + every registered
  custom map; switching it rebuilds the world and the session document), then
  **FILE** (New / Save / Save As… / Revert, the load-file input, the saved-slot
  list) and **SETTINGS** (session-only controls — see below).
- **MAP** — the document-facing controls: **TITLE** (name / title / subtitle
  textboxes), **ITEM** (the placeable catalog + transform controls),
  **GRAPHICS** (collapsible Lighting / Effects / Post groups + reset-to-
  defaults), **MAP SETTINGS** (traffic enable / density / variation / vehicle
  type groups, game-mode checkboxes, weather checkboxes), **TERRAIN**
  (terrainAmp / elevAmp / bankK / maxBank / terrainHalfWidth / seed /
  spawnIndex sliders + the geometry readout under the panel title).

The MAP header readout (`km · points · samples`) mirrors the live spine.

## Camera

- **Fly cam** (default): W/S forward/back, A/D strafe, E/Q up/down, mouse
  look (pointer-lock; **X** toggles it), Shift = 3× speed. Sliders in
  SETTINGS scale speed and look sensitivity.
- **Follow modes**: "follow random" chases a traffic car, "pick to follow"
  click-selects one, "free drive" seats the hero car and drives it (the click
  path and the free-drive path share one seat routine).
- Hovering either panel releases the pointer lock — the cursor can never get
  trapped over the UI.

## Items

- **Add**: pick a catalog entry (grouped by category), choose the normal
  direction (Up / Terrain / Default), leave **Autoplace** checked for the
  rejection sampler to find nearby free space, or uncheck it and click the
  world to place manually (right-click cancels the armed click).
- **Clone** (button or `C`) duplicates the selection next to it; **Move**
  spawns a half-transparent ghost that follows the mouse — left-click commits
  the move, right-click cancels.
- **Rotate** sliders snap to the 15° grid when the snap box is ticked;
  **Scale** XYZ and **snap-to-terrain** (default on) round out the transform
  row. Selection is also click-to-select in the world.

## Settings vs document settings

- **SETTINGS** (Editor panel) is **session-only**: control mode, traffic
  show/hide, weather preview, mood preview, camera speed/sensitivity. Nothing
  there is written to the map; a fresh edit session starts clean.
- **MAP panel** is the **document**: title/subtitle, graphics, traffic
  settings, game modes, weather set, terrain knobs. Everything here persists
  through save/load and drives the map's behaviour once it is registered.
- Graphics knobs apply live (bloom / exposure / AO / SSR / haze / flare / sun
  / hemi / env multipliers); the graphics reset button returns all twelve to
  the game's boot defaults.
- Traffic density / variation / type groups rebuild the ambience fleet behind
  a 300 ms debounce; the enable flag flips the fleet immediately.

## File menu

- **New** — the flat starter map (rectangular closed circuit, zero amps) as
  the session document; the editor view switches to it and it registers for
  the session (playable from the title until you leave).
- **Save** — writes the browser slot **and** downloads `map-<slug>.json`; the
  map registers so the title can play it in-session. A duplicate map name is
  rejected with a hint (one slot per name).
- **Save As…** — prompts for a name, re-derives the slug (collision-safe
  `-2`, `-3`, … suffixes), saves under it.
- **Revert** — single-level undo to the last save.
- **Load file** — any `map-*.json` (the defensive parser reports errors as a
  hint); the **slot list** under it loads saved browser slots.

The document is versioned plain JSON (`outrun86.map` v1): meta, full track
def, items, map settings, graphics. Slugs derive from `meta.name` — a file's
own `meta.slug` is never trusted.

## Feeding maps back via git

1. Save the map (or Save As…) and copy the downloaded `map-<slug>.json` into
   `Outrun-86/public/maps/`.
2. Run `node tools/gen-maps-index.mjs` — it regenerates
   `Outrun-86/public/maps/maps.json` from the directory listing.
3. Commit **both** files. `maps.json` is the only merge-conflict point: on a
   conflict, resolve by **regenerating** (run the tool again), never by
   hand-merging.

At boot the game fetches the index (behind the same 3.5 s asset-race cap as
the other loads — a slow or failed fetch degrades to no custom maps, console
clean) and registers every listed map, so committed maps appear in the title
track list, the editor dropdown, the mode gate and the weather consult. The
service worker serves `maps/…` network-first, so PWA users pick up committed
maps without a cache-version bump.

## Console surface (development)

`window.__outrun.editor` carries the automation hooks the auto-tests use
(`enter/exit/saveDoc/loadDoc/newMap/selectMap/mapIds/registeredIds/…`) plus
the per-step probes; `window.__outrun.title.getTrackIds()` exposes the
runtime title list. Both are prototype-era and disappear with the mode layer.
