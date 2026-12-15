# OUTRUN // 86 — Edit Mode: Initial Plan (v1)

Status: **draft for review** (workflow step A.a of `docs/edit-mode.txt`).
Source spec: [`docs/edit-mode.txt`](edit-mode.txt) (operator brief, 2026-12-15).
Traceability: every spec item is answered in §4 (feature-by-feature); open
questions are collected in §7 for the review sessions (A.b).

---

## 1. Goal

An **Edit mode** that, when enabled, lets the maps be **chosen freely and
modified**: a top-down distant view of the track with a free (WASD + mouse
flying) camera, traffic-only ambience (no active game mode), clear weather,
no attract cycling of tracks, and two collapsible floating panels on the
right — **Editor** and **Map** — through which the operator controls the
editor session and the map contents (title, items, graphics, map settings).
Maps round-trip through a JSON **map document** so changes can be saved and
fed back to the repo.

## 2. Architecture grounding (how the game is built today)

Facts from the codebase that shape the design (file:line references are from
the 2026-12-15 tree):

- **State machine**: `src/main.ts` L410 `let mode: 'title' | 'drive' | 'result'`
  inside one big `boot()` closure. The title state already proves the pattern
  Edit mode needs: *world + traffic fleet + bespoke camera, no race mode*
  (`titleToMenu()` L609, sim branch L832–858). Edit mode becomes a **fourth
  state `'edit'`**.
- **World build/swap**: `rebuildWorld(def)` (main.ts L700) tears down the
  `ChunkRing`, swaps the `TrackSpine`, re-seats the vehicle and pre-streams —
  and `loadTrack(id, force=true)` (L728) is the existing dev hook for
  mid-session track swaps (drag mode + the handling lab already use it).
  "Maps chosen freely" reuses this path.
- **Traffic without a mode**: `TrafficFleet` (src/ai/traffic.ts L458) is built
  around a spine and runs with no vehicle ref; the title attract fleet
  (`spawnTitleTraffic()` main.ts L428) is the template. Follow APIs exist:
  `pickFollowCar()` L1096, `followArc()` L1102, `followSampleIndex()` L1111,
  `followPose(out)` L1123. "Follow random" is literally the title camera's
  follow source; "Pick to follow" needs one new API (pick the civvy under a
  ray — instanced meshes raycast with `instanceId`).
- **Chunk streaming follows an index**: `ring.setCarIndex(i)` + `ring.update()`
  keeps a 2-behind/3-ahead window (track.ts L1069). In edit mode the index is
  driven by the **editor camera's focus point** (`spine.nearestIndex(x, z)`),
  so the world streams around wherever the operator flies.
- **Terrain/road math is queryable**: `heightAt(x, z, def, lateral, bank, elev)`
  (terrain.ts L200), `slopeAt` (L232), `TrackSpine.sampleAt/surfaceAt/
  nearestIndex` (track.ts L233–332) — the primitives item placement,
  snap-to-terrain and road-avoidance need. All exported.
- **UI house pattern**: overlays are plain DOM appended to `document.body`
  with `data-act` bindings (titleScreen.ts, pauseMenu.ts); styles live in
  `index.html`'s `<style>` block. The two panels follow this pattern — no new
  UI framework.
- **Graphics knobs already exist**: `RenderKit` exposes tone-mapping exposure
  (`kit.renderer.toneMappingExposure`), bloom pass internals, AO enable/scale
  (`setAOEnabled`, `setAoScale`), SSR strength (`setSsrStrength` in
  `__outrun`), haze strength (`setHazeStrength`), lens flare toggle, shadow
  res (`sky.setShadowRes`). `SkyRig.setMood(MoodId)` (sky.ts L535) is the
  time-of-day system (5 discrete presets: night/sunset/overcast/twilight/day);
  `WeatherSystem.setWeather('none'|'rain'|'snow', intensity)` (weather.ts
  L440) is the weather system. The Graphics panel wires to these; a handful
  of new setters are needed (sun/hemi intensity, env intensity).
- **Save system**: `src/game/save.ts` — meta-save under localStorage key
  `outrun86:save:v1` with defensive field-by-field validation. Map documents
  get their own keys (`outrun86:editmaps:v1`), same discipline.
- **Input**: `src/core/input.ts` maps only driving keys; everything else
  (Esc/P/L/M/digits/title keys) is separate `window.addEventListener
  ('keydown')` calls. The edit hotkey + editor shortcuts slot in the same way.
- **Automation**: `tools/audit-drawcalls.mjs` and friends drive the game
  headless via **puppeteer-core + headless Edge (swiftshader)** through
  `window.__outrun` (main.ts L1135–1240). Edit-mode tests extend `__outrun`
  with `enterEdit()/exitEdit()/editor` handles and reuse that recipe.

## 3. Design decisions (resolutions of the brief's "think?" items)

1. **Entry/exit + hotkey (spec §3)**: **`F2`** toggles Edit mode from the
   title *or* mid-drive (entering from drive tears race modes down first via
   the existing `teardownModes()`). `Esc` inside edit exits edit mode (the
   pause menu does not open in edit state). `window.__outrun.enterEdit()/
   exitEdit()` expose the same path to the test harness. F2 is unused by
   every existing binding (title: Enter/Space/A/D/W/S/Q/E/C; drive: Esc/P/
   R/Space/Z/X/9/L/M) and never collides with browser chrome on desktop.
2. **View on entry (spec §1.1)**: camera starts **high above the track
   centre, looking down** ("seen from above at a distance"), free-fly camera
   as default control mode. Distance scales with track size
   (track radius × ~1.2, clamped 150–600 m).
3. **Terrain editing (spec §1.1 "New? how do we create terrains? Should we
   have a terrain editor mode?")**: **No sculpting in v1.** A terrain
   *editor mode* is a much larger system (brushes, splat maps, erosion) and
   the engine's terrain is fully parameterised already. Instead:
   - **New** creates a *starter map*: flat plain (`terrainAmp: 0`,
     `elevAmp: 0`, `bankK: 0`) with a simple closed rectangular spine so the
     map is instantly drivable and testable.
   - Map Settings gains a **Terrain** section with sliders for the existing
     `TrackDef` knobs (`terrainAmp`, `elevAmp`, `bankK`, `maxBank`,
     `terrainHalfWidth`, seed) — a "terrain editor lite" that covers
     flat→rolling→mountain character without new engine work.
   - Full sculpting lands later only if the operator asks (BACKLOG note).
4. **Track shape editing**: the brief's Map panel lists title/items/
   graphics/map-settings — not spline editing — so v1 modifies a map via
   **items + settings + title**, and "maps chosen freely" covers selection
   (Editor panel gets a **Map** dropdown over `TRACKS` + saved custom maps).
   Spine-point dragging is a BACKLOG candidate, not v1.
5. **Item model (spec §2.1)**: a placed item is a record
   `{ id, catalog, position[3], rotation[3] (deg, XYZ), scale[3], normal:
   'up'|'terrain'|'default', snapTerrain: bool, settings{} }` — plain JSON.
   Rendering: one `THREE.Object3D` clone per item from the catalog template
   (materials shared via the house `userData.shared` rule). Instancing is a
   perf follow-up only if a map ever carries thousands of items. v1 items
   carry **no physics colliders** (documented; free-drive can pass through
   them) — collider baking is BACKLOG.
6. **Item catalog**: every prop template the game already loads, grouped:
   *Nature* (pine, snow-pine, rock, shrub, palm, cactus, grass, broadleaf
   variants from the veg bank), *City* (low-poly buildings ×22, skyscraper
   towers ×7, backdrop buildings ×10), *Roads* (the modular-roads kit
   pieces — straight/corner/intersection — which also feeds the Metro map
   rebuild), *Street furniture* (road signs, traffic signals), *Strip*
   (concrete/warehouse/construction buildings). Missing/slow GLB packs
   simply don't appear in the dropdown (the boot asset race already
   degrades gracefully).
7. **Auto-place (spec §2.1 note)**: when checked and an item is selected,
   the new item is placed **near the selected item** on a candidate ring
   (radius = both footprints + margin), with rejection sampling against:
   (a) other items' footprint circles, (b) the road corridor
   (`surfaceAt` lateral < `corridorHalf` + item radius), (c) steep slope
   (`slopeAt`). Unchecked → manual "click to place". No selection + checked
   → the UI flips to "Click to place" exactly as the brief says.
8. **Clone (spec §2.1)**: hotkey **`C`** (free inside edit state; title's
   C→credits is inactive there) clones the selected item and auto-places it
   (rule 7). With nothing selected the Clone button is **greyed out** and a
   transient hint pops: *"Select an item to clone"*. `Delete`/`Backspace`
   removes the selected item (obvious companion; noted as an addition).
9. **Save & feed back to the repo (spec §4 — "think about and discuss")**:
   - The **map document** is a versioned JSON file (§5 format). `Save`
     downloads it (`map-<title>.json`) **and** writes a localStorage slot
     (`outrun86:editmaps:v1`, debounced autosave) so a session survives
     reloads. `Load` reads a file **or** the localStorage slot.
   - **Git feedback path (recommended)**: exported maps are committed under
     `Outrun-86/public/maps/` with a small `maps.json` index; at boot the
     game fetches the index and registers each map as a custom track
     (id `custom:<name>`), so saved maps become **playable from the title
     selector with zero engine surgery** — `loadTrack` already accepts any
     registered `TrackDef`, and items ride a static scene group (not the
     chunk ring). This keeps the operator's workflow: edit → Save → commit
     the JSON (or hand it to "you"/the agent, who commits it) → the map
     ships with the repo. A dev-server write endpoint (vite middleware that
     POSTs the document straight into `public/maps/`) is the natural v2
     convenience; v1 documents the manual commit path.
   - Discussion outcome recorded here per the brief; the reviewer pass
     (A.b) should challenge it.
10. **Settings are session-only (spec §1.2)**: control mode, traffic
    show/hide, weather preview and time-of-day preview live in the Editor
    panel and are **never written into the map document**. Map-persisted
    settings are the Map panel's (§2.3 map settings + §2.2 graphics +
    title/subtitle). Rationale: the brief says settings "shouldn't affect
    the actual map/track when saved".
11. **Edit mode is not a `ModeId`**: it is a top-level state beside
    `'title'|'drive'|'result'` (the mode registry stays race-only). No race
    orchestrator runs in edit state; traffic is the only AI.
12. **No track cycling (spec §1.1)**: the attract cycler and title fleet
    pick logic stay untouched; in edit state the ring/camera follow the
    editor, and `TitleScreen` is hidden.

## 4. Feature-by-feature answers (spec traceability)

| Brief item | Plan |
|---|---|
| §1.1 top-down distant view, free WASD-mouse fly cam default | §3.1–3.2; new `EditorCam` (pointer-lock mouse look, WASD + Q/E vertical, Shift speed boost); entry pose above track centre |
| §1.1 traffic only, no game mode, clear weather, no cycling | §3.11–3.12; edit sim branch = `physics.step()` + traffic update + camera; `weather.setWeather('none')`, no attract cycler |
| §1.2 two floating right panels, collapsible sections, all collapsed by default | new `src/ui/editPanels.ts` (DOM house pattern), CSS in `index.html` |
| §1.2.1 File menu: Load / Save / New / More | §3.3 (New = flat starter map), §3.9 (save/load = JSON + localStorage + git path); "More" = **Save As…**, **Revert to last save**, **Export TrackDef only** (BACKLOG-flagged) |
| §1.2.1.2 Settings: control modes Free / Follow random / Pick to follow / Free drive | §3.1, §2: `EditorCam` modes; follow-random reuses `pickFollowCar`/`followPose`; pick-to-follow adds `TrafficFleet.pickByRay(ray)` (instanceId → civvy); free drive = click a point → hero car teleports there (nearest spine sample) and WASD drives it with a chase camera |
| §1.2.1.2 Traffic (show/hide) | toggles `TrafficFleet.group.visible` + update gating |
| §1.2.1.2 Weather (select) | `weather.setWeather('none'\|'rain'\|'snow', intensity)` — session-only |
| §1.2.1.2 Time of day | `sky.setMood(MoodId)` + the `applyMood` re-grade side effects (ridge/skirt/haze/IBL) — session-only; 5 presets |
| §2.0 Title/subtitle textboxes | Map panel top; written into the map document; overrides `def.name`/subtitle strip when a custom map plays |
| §2.1 Item: Add (dropdown of all models) | §3.6 catalog; dropdown grouped by category |
| §2.1 Normal direction: Up(-vector) / Terrain / Default | item record field; `up` = identity yaw/pitch; `terrain` = align to `slopeAt` normal; `default` = catalog orientation |
| §2.1 Autoplace checkbox (checked: near selected / "Click to place"; unchecked: manual) | §3.7 rejection-sampled ring placement |
| §2.1 Clone + keyboard shortcut, grey-out + hint | §3.8 (`C`, hint popup, disabled state) |
| §2.1 Edit: click item; snap-to-terrain checkbox (default on); normal direction; Move (half-transparent drag copy, left-click commits, right-click cancels); Rotate sliders XYZ + snap-to 15/45/60/90 checkboxes; Scale XYZ; item settings | §3.5 item record + transform gizmo-lite (no gizmo mesh: sliders + drag-move); per-item `settings{}` rendered by catalog-specific rows (v1: generic rows only — color tint where the template supports it) |
| §2.2 Graphics: sliders grouped Lighting / Effects / Post, "as many as possible" | wire existing RenderKit/SkyRig knobs (exposure, bloom strength/threshold/radius, AO on+scale, SSR strength, haze, lens flare, sun/hemi intensity (new setters), env intensity, shadow res, fog near/far); grouped collapsible rows; saved in the map document, applied on map load |
| §2.3 Map settings: Traffic enable/density/variation/vehicle-type groups; Game modes list; Weather modes checkboxes | traffic → fleet rebuild on change (density scales `civvyCount`, variation seeds the colour/model jitter, type groups filter the fleet's variant pool); game modes → checkbox list from `MODES` registry, stored in the document, gates the title selector when the map plays; weather modes → allowed set for the map (editor preview + race weather both filtered) |
| §3 keyboard shortcut for edit mode | §3.1: **F2** (+ `__outrun.enterEdit` for tests) |
| §4 save & feed back via git/you | §3.9: JSON documents committed to `public/maps/` + boot index; v1 = download/localStorage/commit-by-hand or agent; v2 = dev-server POST |

## 5. Map document format (v1)

```jsonc
{
  "format": "outrun86.map",
  "version": 1,
  "meta": { "name": "my-map", "title": "NEON HARBOR", "subtitle": "coastal sprint" },
  "track": { /* full TrackDef: id, seed, mood, points[], sampleSpacing,
               chunkLength, closed, lanes, spawnIndex, roadWidth,
               terrainHalfWidth, corridorHalf, bankK, maxBank,
               pinesPerChunk, rocksPerChunk, terrainAmp, elevAmp,
               vegInnerLat, surfaces[] — plain JSON, no functions */ },
  "items": [
    { "id": "i1", "catalog": "veg:pine", "position": [12.5, 0.0, -80.2],
      "rotation": [0, 35, 0], "scale": [1, 1.2, 1],
      "normal": "terrain", "snapTerrain": true, "settings": {} }
  ],
  "mapSettings": {
    "traffic": { "enabled": true, "density": 0.6, "variation": 0.5,
                 "types": ["city", "countryside"] },
    "modes": ["quickRace", "timeTrial"],
    "weather": ["none", "rain"]
  },
  "graphics": { "exposure": 1.27, "bloomStrength": 0.24, "ao": true,
                "ssr": 0.45, "haze": 0.5, "lensFlare": true, "sunIntensity": 1, ... }
}
```

Validation follows `save.ts` discipline: field-by-field defensive parsing,
unknown fields ignored, version gate rejects future formats with a message.

## 6. New/changed code (v1 footprint)

| File | Change |
|---|---|
| `src/ui/editPanels.ts` | **new** — the two floating panels (Editor + Map), all sections collapsed by default; DOM house pattern |
| `src/edit/editorCam.ts` | **new** — fly/free camera, follow-random, pick-to-follow, free-drive modes; pointer lock |
| `src/edit/mapDoc.ts` | **new** — map document types, (de)serialisation, validation, localStorage slots |
| `src/edit/itemCatalog.ts` | **new** — catalog assembly from loaded prop templates + footprint metadata |
| `src/edit/itemLayer.ts` | **new** — placed-item scene group: add/select/move/rotate/scale/clone/delete, ghost preview, snap-to-terrain, auto-place rejection |
| `src/main.ts` | `'edit'` state, F2/Esc handling, edit sim+render branches, panel wiring, `__outrun.enterEdit/exitEdit/editor` hooks, ring-follows-editor-camera |
| `src/ai/traffic.ts` | add `pickByRay(raycaster)` (+ tiny pose-by-index accessor) for pick-to-follow; density/variation/type options |
| `src/render/sky.ts` | add `setSunIntensity/setHemiIntensity/setEnvIntensity` setters (thin wrappers) |
| `index.html` | panel CSS |
| `src/world/trackDef.ts` | custom-map registration helper (`registerCustomMap(def)` into a runtime map list the title reads) |
| `tools/editmode-test.mjs` | **new** — puppeteer-core/headless-Edge auto-test (reuse audit-drawcalls recipe) + screenshot evidence |
| `docs/edit-mode.md` | operator-facing usage doc + the git feedback workflow (§3.9) |

Explicitly **not** in v1: terrain sculpting, spine-point dragging, item
physics colliders, instanced item rendering, dev-server map write endpoint,
multi-select, undo/redo stack (single-level "Revert to last save" instead).

## 7. Open questions for the review sessions (A.b)

1. Is **F2** the right hotkey, or does the operator prefer something else
   (the brief only says "assign a keyboard shortcut key")?
2. **Free drive**: teleporting the hero car to a clicked point is the cheapest
   reading of "click a point on the map to start driving from there". Should
   the car instead spawn *above* the point and drop (suspension settle), or
   snap to the nearest spine sample? (Plan picks: snap to nearest sample —
   the vehicle is spine-bound by construction.)
3. **Graphics in the map document vs. global**: the brief puts Graphics under
   the *Map* panel, so per-map graphics overrides ship with the map. Confirm
   that this is wanted vs. one global editor look.
4. **Traffic density wiring**: `TrafficFleet` computes its count in the
   constructor; the density slider implies rebuild-on-change. Acceptable, or
   should traffic be built once and gated by a live count cap?
5. **Custom map boot index**: fetching `public/maps/maps.json` at boot adds a
   network round trip before the title. Acceptable (cap it like the other
   asset races, 3.5 s, degrade to no custom maps), or should custom maps be
   bundled (`src/world/maps/*.json` imports) instead?
6. Is the **v1 footprint** (§6) too big / too small? Which steps could merge
   for the incremental build plan (A.c)?
7. Anything in the brief's "More - think?" lists (§1.1.1.10, §1.2.1.20,
   §2.3.61) that should be promoted from BACKLOG into v1?

## 8. Review & build workflow (per the brief)

- **A.b** (this document → review): two independent agent sessions review
  §3/§4/§6/§7 and the traceability table; findings are folded back into a
  v2 of this plan, which is then committed.
- **A.c**: an agent turns the approved plan into a **stepwise build plan with
  git commits + auto-tests per step** (`docs/edit-mode-build-plan.md`); the
  build plan itself gets an iterative review pass before any code lands.
- **A.d**: build follows the committed build plan in small iterations; each
  step ends with a fresh review session (qvox) and its auto-test green
  before the next step starts.