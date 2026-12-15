# OUTRUN // 86 — Edit Mode: Plan (v2, post-review)

Status: **final plan** (workflow step A.b complete; **v2.1** folds the
build-plan review's contract corrections — §2 `TRAFFIC_PICK` citation,
§3.14 real variant taxonomy).
Source spec: [`docs/edit-mode.txt`](edit-mode.txt) (operator brief, 2026-12-15).
v2 folds in **two independent review sessions** (qvox, 2026-12-15): one
code-audit review (findings R1-1…R1-12) and one design-critic review
(R2-1…R2-15). Every finding is resolved in §3/§5/§6/§7/§8 below; the
resolution map is §9.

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

## 2. Architecture grounding (verified against the 2026-12-15 tree)

Facts from the codebase that shape the design (file:line references checked
by both review sessions):

- **State machine**: `src/main.ts` L410 `let mode: 'title' | 'drive' | 'result'`
  inside one big `boot()` closure. The title state already proves the pattern
  Edit mode needs: *world + traffic fleet + bespoke camera, no race mode*
  (sim branch L832–858). Edit mode becomes a **fourth state `'edit'`**.
- **World build/swap**: `rebuildWorld(def)` (main.ts L700) tears down the
  `ChunkRing`, swaps the `TrackSpine`, re-seats the vehicle and pre-streams —
  and `loadTrack(id, force=true)` (L728) is the existing dev hook for
  mid-session track swaps. **Correction (R1-5/R2-1):** `loadTrack` does
  `const def = TRACKS[trackId]` — a lookup into the **static** `TRACKS`
  record (trackDef.ts L392). Custom-map registration must therefore mutate
  the `TRACKS` record itself (see §3.9), not a side registry.
- **Traffic without a mode**: `TrafficFleet` (class decl traffic.ts L458,
  constructor **L504**) is built around a spine and runs with no vehicle ref;
  the title attract fleet (`spawnTitleTraffic()` main.ts L428) is the
  template. Follow APIs verified: `pickFollowCar()` L1096, `followArc()`
  L1102, `followSampleIndex()` L1111, `followPose(out)` L1123. **Correction
  (R1-1):** `TrafficFleet` has **no `group` property** — its meshes are
  individual `InstancedMesh`es added straight to the scene (body/glass/
  wheel/rim/trim/lamps, L594–596 etc.). Show/hide needs a new
  `setVisible(v)` that flips `.visible` on every owned instanced mesh and
  gates `update()` (§3.13).
- **Traffic variant taxonomy does not exist yet (R1-7/R2-8):** the GLB bank
  is 11 bodies matched by name regex (`glbCars.ts` L431–436: bus,
  big_truck, truck, limo, pickup, suv, police, …); the GLB pack filter is
  `TRAFFIC_PICK = /sedan|wagon|pickup|minivan|suv|coupe|hatch/i`
  (**`glbCars.ts` L74** — build-plan review correction: it is broader than
  the pools that actually ship) and the procedural pool is
  `VARIANTS = sedan/wagon/pickup` (traffic.ts L193–215) with a flat
  `CIV_COLORS` tint. The plan **defines** the city/countryside mapping
  (§3.14) against the names that exist.
- **Chunk streaming follows an index**: `ring.setCarIndex(i)` +
  `ring.update()` keeps a **2-behind/3-ahead** window (track.ts L1109 —
  note the doc comment at L1065 saying "1 behind / 5 ahead" is **stale**
  (R1-9); trust the code). The trailing chunk stays collider-only/invisible
  (L1102–1108), so free-camera flight will see **pop-in at the window edge**;
  accepted for v1 (§3.12). In edit mode the index is driven by the editor
  camera's focus point (`spine.nearestIndex(x, z)`).
- **Terrain/road math is queryable**: `heightAt(x, z, def, lateral, bank,
  elev)` (terrain.ts L200), `slopeAt` (L232), `TrackSpine.sampleAt/
  surfaceAt/nearestIndex` (track.ts L233–332). All exported.
- **UI house pattern**: overlays are plain DOM appended to `document.body`
  with `data-act` bindings (titleScreen.ts, pauseMenu.ts); styles live in
  `index.html`'s `<style>` block. **Correction (R1-4/R2-1):** the title's
  track list is a **static** snapshot — `TRACK_ORDER = Object.keys(TRACKS)`
  at module load (titleScreen.ts L34) and `TRACK_TAGLINES` is a fixed
  `Record<string,string>` keyed by built-in ids (L38–47). Custom maps
  **require titleScreen.ts surgery** (§3.9, §6) — the v1 claim of "zero
  engine surgery" is retracted.
- **Weather is hardcoded per track (R2-1):** `applyWeather(trackId)`
  (main.ts L290–295) switches on `nordic`/`city` and ignores any per-map
  weather setting. Wiring `mapSettings.weather` requires an `applyWeather`
  change (§6).
- **Global keydown handler is unguarded (R1-3):** the `window.addEventListener
  ('keydown')` block (main.ts L649–666) fires `togglePause()` for
  Escape/KeyP in **every** state, and also Digit9 (C64), KeyL (livery),
  KeyM (song — **writes to the save** via `patchSave`) with no mode guard.
  Edit state needs explicit guarding (§3.1).
- **Graphics knobs**: `RenderKit` exposes tone-mapping exposure, AO
  (`setAOEnabled`, `setAoScale`), haze (`setHazeStrength`), SSR (via
  `__outrun.setSsrStrength`). **Correction (R1-2):** the bloom pass is
  anonymous — `composer.addPass(new UnrealBloomPass(...))` at
  renderer.ts L193 with no named field — so bloom sliders need a named
  `bloomPass` field + `setBloomStrength/Threshold/Radius` added to
  `RenderKit` (§6). `SkyRig.setMood(MoodId)` (sky.ts L535) is the
  time-of-day system (5 presets); `WeatherSystem.setWeather(mode,
  intensity)` (weather.ts L440). Sun/hemi/env intensity need thin new
  setters on `SkyRig`.
- **Save system**: `src/game/save.ts` — meta-save under localStorage key
  `outrun86:save:v1` with defensive field-by-field validation. Map documents
  get their own keys (`outrun86:editmaps:v1`), same discipline.
- **Service worker (R2-3):** `public/sw.js` L57–67 serves **all**
  same-origin GETs **cache-first with runtime fill and no TTL** — a fetched
  `maps.json` would be cached under `outrun86-v3` forever, so committed maps
  would never reach installed-PWA users. §3.9 mandates a SW exclusion.
- **Prop template shapes differ (R2-5):** `propAssets.getProp()` returns
  `{ geo: BufferGeometry; mat: Material }` (propAssets.ts L46) — not an
  `Object3D`; `metropolProps` templates are `BuildingTemplate { group,
  halfW, halfD, h }` (L32–37); the veg bank has its own form. The item
  catalog needs a normalization layer (§3.5).
- **Automation**: `tools/audit-drawcalls.mjs` and `tools/smoke-boot.mjs`
  drive the game headless via **puppeteer-core + headless Edge
  (swiftshader)** through `window.__outrun` (main.ts L1135–1240). Edit-mode
  tests extend `__outrun` with a fully specified `editor` surface (§7).

## 3. Design decisions

1. **Entry/exit + hotkey + key guarding (spec §3; R1-3):** **`F2`** toggles
   Edit mode from the title *or* mid-drive (entering from drive tears race
   modes down first via the existing `teardownModes()`). F2 is unused by
   every existing binding. **Esc handling composes with pointer lock:**
   while pointer lock is engaged the browser consumes Esc to release the
   lock (edit stays); Esc *while unlocked* in edit state exits edit mode.
   The unguarded global keydown handler (main.ts L649–666) gains an
   `mode !== 'edit'` guard for **Escape/KeyP** (pause menu never opens in
   edit), **KeyL** (livery cycle) and **Digit9** (C64 toggle), and
   **KeyM must be dead in edit state** — it mutates the save via
   `patchSave`, which an edit session must never do.
   `window.__outrun.enterEdit()/exitEdit()` expose the same path to tests.
2. **View on entry + pointer-lock policy (spec §1.1; R1-6):** camera starts
   **high above the track centre, looking down**; distance scales with track
   size (radius × ~1.2, clamped 150–600 m). Pointer lock is engaged **only
   in fly/follow control modes** and only when the cursor is not over a
   panel; panels carry `pointer-events: auto` and the lock auto-releases on
   panel interaction (mouse moves over panel → `document.exitPointerLock()`).
   A dedicated key (**`X`**) toggles lock manually when flying. The browser
   Esc-releases-lock behaviour above (§3.1) is the documented composition.
3. **Camera movement = fly cam satisfies the brief's "FPS movement"
   (R1-12):** WASD + mouse-look + Q/E vertical + Shift boost. A
   gravity/ground-walk mode is **BACKLOG** (the brief's parenthetical
   "(Free camera and regular FPS movement is enabled by default)" is read as
   one FPS-style scheme, satisfied by the fly cam; noted here so the
   reinterpretation is explicit, not silent).
4. **Terrain editing (spec §1.1 "New? how do we create terrains?"):** **No
   sculpting in v1.**
   - **New** creates a *starter map*: flat plain (`terrainAmp: 0`,
     `elevAmp: 0`, `bankK: 0`) with a simple closed rectangular spine so the
     map is instantly drivable and testable.
   - Map Settings gains a **Terrain** section with sliders for the existing
     `TrackDef` knobs (`terrainAmp`, `elevAmp`, `bankK`, `maxBank`,
     `terrainHalfWidth`, seed) — "terrain editor lite".
   - Full sculpting = BACKLOG (operator can ask).
5. **Track shape editing:** v1 modifies a map via **items + settings +
   title**; "maps chosen freely" covers selection (Editor panel gets a
   **Map** dropdown over built-ins + registered custom maps). Spine-point
   dragging = BACKLOG.
6. **Item model + catalog normalization (spec §2.1; R2-5, R2-13):** a placed
   item is `{ id, catalog, position[3], rotation[3] (deg, world-frame XYZ),
   scale[3], normal: 'up'|'terrain'|'default', snapTerrain: bool,
   settings{} }`. Rendering: one `Object3D` clone per item from a normalized
   `CatalogTemplate`:

   ```ts
   interface CatalogTemplate {
     id: string;                 // e.g. 'veg:pine', 'city:lowpoly_03'
     label: string;              // dropdown text
     category: string;           // 'Nature' | 'City' | 'Roads' | ...
     build(): THREE.Object3D;    // fresh clone (shared materials via userData.shared rule)
     footprint: number;          // horizontal radius (m) for auto-place/rejection
     settingsSchema?: Record<string, unknown>; // see §3.7 — near-empty in v1
   }
   ```

   Per-source adapters: `propAssets` `{geo, mat}` → `new THREE.Mesh(geo, mat)`
   with footprint from a cached `boundingSphere`; `BuildingTemplate.group` →
   clone with footprint `max(halfW, halfD)`; veg-bank templates likewise.
   **Rotation frames:** sliders are **world-frame XYZ around world up
   (0,1,0)** by default; for `normal: 'terrain'` the tilt is applied first
   and the Y slider rotates around the *item's local* up (the terrain
   normal) — stated explicitly so the implementer doesn't guess.
7. **Item settings (spec §2.1 Edit; R2-6) — explicit scope decision:** the
   brief says "show any settings available for that item". The real
   per-template settings surface is **near-empty** (propAssets templates
   carry none; `BuildingTemplate` carries none; GLB cars have paint variants
   but items aren't cars). v1 ships: `settings{}` round-trips in the
   document (forward-compatible), the panel renders one row per
   `settingsSchema` key **when a schema exists**, and today that means
   **color tint only for templates whose material is uniquely owned**
   (buildings/packs share materials — tinting them would bleed, so those
   get no tint row). No settings invented; the narrowing is a decision, not
   an oversight. Per-item settings *mechanisms* (e.g. building height
   stretch) = BACKLOG.
8. **Item catalog contents (spec §2.1 Add; R2-4, R1-10):** categories and
   what actually loads today:
   - *Nature*: `propAssets` bank — **pine, snowpine, rock, shrub, cactus,
     grass, palm** (propAssets.ts L15; **no broadleaf** — that exists only
     as a zone-mix category in vegetation.ts, not as a placeable template).
   - *City*: low-poly buildings ×22, skyscraper towers ×7, backdrop
     buildings ×10 (metropolProps.ts L6–13).
   - *Strip*: concrete/warehouse/construction buildings (stripProps.ts).
   - *Street furniture*: road signs, traffic signals (signs/street banks).
   - *Roads*: **v1 = `crossings` + `Road1High` deck templates only** —
     those are the two families `loadMetropolProps()` actually extracts
     (metropolProps.ts L43–44). Straight/corner kit pieces have **no
     template extraction yet**; they land with the Metro-rebuild kit
     extractor (phase 2), which will register them into the catalog. The
     v1 dropdown must not promise pieces the loader doesn't produce.
   Missing/slow GLB packs simply don't appear (boot asset race degrades
   gracefully) — with the readiness contract in §8.
9. **Auto-place (spec §2.1 note):** checked + selected item → new item on a
   candidate ring (radius = both `footprint`s + margin), rejection-sampled
   against (a) other items' footprint circles, (b) the road corridor
   (`surfaceAt` lateral < `corridorHalf` + item footprint), (c) steep slope
   (`slopeAt`). Unchecked → manual "click to place". No selection + checked
   → UI flips to "Click to place" per the brief.
10. **Clone (spec §2.1):** hotkey **`C`** (free inside edit state; title's
    C→credits is inactive there) clones the selected item and auto-places it
    (§3.9). No selection → Clone button greyed out + transient hint
    *"Select an item to clone"*. `Delete`/`Backspace` removes the selected
    item (noted addition).
11. **Move interaction (spec §2.1 Edit; R2-7) — in scope, per the brief
    verbatim:** select item → **Move** spawns a **half-transparent ghost
    copy that follows the mouse** on the terrain/road surface; **left-click
    commits** (original moves, ghost discarded); **right-click cancels**
    (ghost discarded, original untouched). This replaces slider-only
    dragging; §4 traceability and §6 now agree.
12. **Save & feed back to the repo (spec §4; R1-4/R1-5/R2-1/R2-2/R2-3/R2-15)
    — corrected mechanism, no "zero surgery" claim:**
    - The **map document** is a versioned JSON file (§5). `Save` downloads
      it (`map-<slug>.json`) **and** writes a localStorage slot
      (`outrun86:editmaps:v1`, debounced autosave). `Load` reads a file or
      the slot.
    - **Registration:** `registerCustomMap(def)` in trackDef.ts writes
      **`TRACKS[id] = def`** into the static record — this is what makes
      `loadTrack(id)` find it (R1-5).
    - **Slug rule (R2-2):** id = `custom:<slug>` where slug = lowercased
      `meta.name` mapped to `[a-z0-9-_]`, length-capped at 32; a slug
      colliding with a built-in id (`city`, `nordic`, `drag`, …) or another
      registered custom gets a `-2`, `-3`, … counter suffix. Duplicate
      `meta.name` is **rejected at save time** with a panel message.
    - **Title integration (R1-4/R2-1) — real surgery, in footprint:**
      titleScreen.ts changes: (a) `TRACK_ORDER` becomes a runtime list
      (built-ins + registered customs, refreshed on registration),
      (b) per-map subtitle comes from the map document (`meta.subtitle`)
      instead of the fixed `TRACK_TAGLINES` table, (c) per-map mode gating
      feeds the existing `title.setModeOk(...)` hook (main.ts L792) from the
      active map's `mapSettings.modes`.
    - **Weather wiring (R2-1):** `applyWeather` consults the active map
      document's `mapSettings.weather` set when a custom map is playing
      (built-in tracks keep their hardcoded behaviour).
    - **Service worker (R2-3):** `sw.js` fetch branch gains an exclusion —
      requests whose path matches `/maps/` (or `maps.json`) **bypass the
      cache-first branch** and go network-first with runtime fill, so
      committed maps reach PWA users without a cache-version bump.
    - **Git feedback path:** exported maps are committed under
      `Outrun-86/public/maps/` with a `maps.json` index; at boot the game
      fetches the index (capped like the other asset races, 3.5 s, degrade
      to no custom maps) and registers each map. `maps.json` is the **only
      merge-conflict point** (R2-15): it is regenerated from the directory
      listing (`tools/gen-maps-index.mjs`), so conflicts resolve by
      regenerating — last-writer-wins, never hand-merged.
    - **Item JSON size (R2-14):** positions/rotations/scales serialised with
      2-decimal rounding (~90 bytes/item); soft warning in the panel above
      2000 items; no further encoding in v1 (accepted).
13. **Traffic show/hide + density (spec §1.2.1.2; R1-1, R2-9):**
    - Show/hide: new **`TrafficFleet.setVisible(v)`** flips `.visible` on
      every instanced mesh the fleet owns and gates `update()` — there is no
      `group` to toggle (verified).
    - Density: the fleet computes `civvyCount` **in the constructor**
      (traffic.ts L512), so the density slider **rebuilds the fleet on
      change** — the only path without new fleet code (R2-9 closes §7-ask:
      rebuild-on-change is decided, cost = one fleet rebuild, tens of ms,
      acceptable behind a 300 ms debounce). Variation re-seeds the colour/
      model jitter; type groups filter the variant pool per §3.14.
14. **Vehicle-type taxonomy (spec §2.3; R1-7/R2-8) — defined here
    (v2.1 correction: mapped against the variant names that actually exist
    — procedural pool is `sedan/wagon/pickup` only, traffic.ts L193–215):**
    groups `all` / `city` / `countryside`, via a new `trafficGroupOf(variant)`
    in traffic.ts:
    - **city**: GLB `traffic_bus`, `traffic_big_truck`, `traffic_truck`,
      `traffic_limo`, `traffic_police` + procedural `sedan`, `wagon`.
    - **countryside**: GLB `traffic_pickup`, `traffic_suv` + procedural
      `pickup`.
    - **Unknown variant names default to `city`** (robust against future
      packs; documented in a code comment — never crash on a new name).
    The fleet's variant pool is partitioned by this map; a map's
    `mapSettings.traffic.types` keeps the intersection of the active groups.
15. **Free drive (spec §1.2.1.2):** click a point → hero car teleports to
    the **nearest spine sample** (`spine.nearestIndex`) and WASD drives it
    with a chase camera. (Decided over drop-from-air: the vehicle is
    spine-bound by construction; no reviewer objection.)
16. **Settings are session-only (spec §1.2):** control mode, traffic
    show/hide, weather preview, time-of-day preview live in the Editor
    panel and are **never written into the map document**. Map-persisted
    settings are the Map panel's (§2.2 graphics + §2.3 map settings +
    title/subtitle).
17. **Edit mode is not a `ModeId`:** top-level state beside
    `'title'|'drive'|'result'`; the mode registry stays race-only. No race
    orchestrator runs in edit; traffic is the only AI.
18. **No track cycling (spec §1.1):** attract cycler and title fleet pick
    logic stay untouched; in edit state the ring/camera follow the editor
    camera's focus point and `TitleScreen` is hidden. **Pop-in accepted
    (R1-9):** the 2-behind/3-ahead window means the trailing chunk is
    collider-only — flying backwards past the window edge shows terrain
    pop-in; chunks build ≤1/frame so recovery is fast. Widening the window
    in edit state = optional micro-tuning during the build, not a feature.
19. **"More - think?" decisions (R2-10) — each prompt answered with a
    considered list; v1 vs BACKLOG explicit:**
    - **File menu "More"** (brief L10): *Save As…* — **v1** (trivial over
      save path); *Revert to last save* — **v1** (single-level undo, replaces
      an undo stack); *Export TrackDef only* — **BACKLOG**; *Import from URL*
      — **BACKLOG**.
    - **Settings "More"** (brief L20): *camera speed slider* — **v1** (one
      row, editor-cam local); *reset graphics to defaults* — **v1** (one
      button); *FPS/camera sensitivity slider* — **v1**; *key rebinding* —
      **BACKLOG**; *walk/gravity camera mode* — **BACKLOG** (§3.3).
    - **Map settings "More"** (brief L53–61): *spawn-point picker* —
      **BACKLOG** (spawnIndex slider exists in Terrain section for v1);
      *per-map music pick* — **BACKLOG** (KeyM is global); *map minimap* —
      **BACKLOG**; *track-length/geometry preview readout* — **v1** (free:
      `spine.length` + point count shown in the Map panel header).

## 4. Feature-by-feature answers (spec traceability, v2)

| Brief item | Plan |
|---|---|
| §1.1 top-down distant view, free WASD-mouse fly cam default | §3.1–3.3; new `EditorCam` (pointer lock per §3.2 policy, WASD + Q/E vertical, Shift boost); entry pose above track centre |
| §1.1 traffic only, no game mode, clear weather, no cycling | §3.16–3.18; edit sim branch = physics + traffic update + camera; `weather.setWeather('none')`; no attract cycler |
| §1.2 two floating right panels, collapsible sections, all collapsed by default | new `src/ui/editPanels.ts` (DOM house pattern), CSS in `index.html`; panels take pointer events, lock auto-releases over them (§3.2) |
| §1.2.1 File menu: Load / Save / New / More | §3.12 (save/load = JSON + localStorage + git path), §3.4 (New = flat starter map), §3.19 (More: Save As…, Revert to last save — v1) |
| §1.2.1.2 Settings: control modes Free / Follow random / Pick to follow / Free drive | §3.2, §3.15: `EditorCam` modes; follow-random reuses `pickFollowCar`/`followPose`; pick-to-follow adds `TrafficFleet.pickByRay(raycaster)` (instanced meshes raycast with `instanceId`); free drive = click → teleport to nearest spine sample + chase cam |
| §1.2.1.2 Settings "More - think?" | §3.19 — camera speed, sensitivity, reset-graphics promoted to v1; rebinding/walk-mode BACKLOG |
| §1.2.1.2 Traffic (show/hide) | §3.13 — new `TrafficFleet.setVisible()` (no `group` exists; R1-1) |
| §1.2.1.2 Weather (select) | `weather.setWeather('none'\|'rain'\|'snow', intensity)` — session-only |
| §1.2.1.2 Time of day | `sky.setMood(MoodId)` + `applyMood` re-grade side effects — session-only; 5 presets |
| §2.0 Title/subtitle textboxes | Map panel top; written into the map document; title integration surgery in titleScreen.ts (§3.12) |
| §2.1 Item: Add (dropdown of all models) | §3.8 catalog — what the loaders actually produce (Roads = crossings + deck in v1) |
| §2.1 Normal direction: Up / Terrain / Default | item record field; `up` = identity; `terrain` = align to `slopeAt` normal; `default` = catalog orientation |
| §2.1 Autoplace checkbox | §3.9 rejection-sampled ring placement using `CatalogTemplate.footprint` |
| §2.1 Clone + keyboard shortcut, grey-out + hint | §3.10 (`C`, hint popup, disabled state; `Delete` removes) |
| §2.1 Edit: click item; snap-to-terrain (default on); Move ghost (left-commit/right-cancel); Rotate XYZ + snap 15/45/60/90; Scale XYZ; item settings | §3.6 (record + frames), §3.11 (ghost move, verbatim), §3.7 (settings scope decision — tint-only today) |
| §2.2 Graphics: sliders grouped Lighting / Effects / Post | wire RenderKit/SkyRig knobs; **new named `bloomPass` + bloom setters** (R1-2), sun/hemi/env intensity setters; grouped collapsible rows; saved in the map document, applied on map load |
| §2.3 Map settings: Traffic enable/density/variation/vehicle-type groups; Game modes list; Weather modes checkboxes | §3.13 (rebuild-on-change decided), §3.14 (city/countryside taxonomy defined), modes → checkbox list from `MODES` registry gating the title selector (§3.12), weather → allowed set + `applyWeather` surgery |
| §2.3 "More - think?" (brief L53–61) | §3.19 — geometry readout v1; spawn picker/music/minimap BACKLOG |
| §3 keyboard shortcut for edit mode | §3.1: **F2** (+ `__outrun.enterEdit/exitEdit` for tests) |
| §4 save & feed back via git/you | §3.9 — corrected mechanism: `TRACKS[id]=def` registration, titleScreen/applyWeather/sw.js surgery, slug rules, regenerable index |

## 5. Map document format (v2)

```jsonc
{
  "format": "outrun86.map",
  "version": 1,
  "meta": { "name": "my-map", "slug": "my-map",        // slug rules §3.12
            "title": "NEON HARBOR", "subtitle": "coastal sprint" },
  "track": { /* full TrackDef as plain JSON: id, seed, mood, points[],
               sampleSpacing, chunkLength, closed, lanes, spawnIndex,
               roadWidth, terrainHalfWidth, corridorHalf, bankK, maxBank,
               pinesPerChunk, rocksPerChunk, terrainAmp, elevAmp,
               vegInnerLat, surfaces[] — no functions */ },
  "items": [
    { "id": "i1", "catalog": "veg:pine", "position": [12.5, 0, -80.2],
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
                "ssr": 0.45, "haze": 0.5, "lensFlare": true,
                "sunIntensity": 1, /* … */ }
}
```

Numbers serialise with 2-decimal rounding (§3.12 size note). Validation
follows `save.ts` discipline: field-by-field defensive parsing, unknown
fields ignored, version gate rejects future formats with a panel message.
Duplicate `meta.name` rejected at save time; slug sanitisation per §3.12.

## 6. New/changed code (v2 footprint)

| File | Change |
|---|---|
| `src/ui/editPanels.ts` | **new** — the two floating panels (Editor + Map), all sections collapsed by default; DOM house pattern |
| `src/edit/editorCam.ts` | **new** — fly cam, follow-random, pick-to-follow, free-drive modes; pointer-lock policy (§3.2) |
| `src/edit/mapDoc.ts` | **new** — map document types, (de)serialisation, slug rules, validation, localStorage slots |
| `src/edit/itemCatalog.ts` | **new** — `CatalogTemplate` adapters over propAssets/metropolProps/vegBank/stripProps/signs banks + readiness contract (§8) |
| `src/edit/itemLayer.ts` | **new** — placed-item scene group: add/select/**ghost-move (left-commit, right-cancel)**/rotate/scale/clone/delete, snap-to-terrain, auto-place rejection |
| `src/main.ts` | `'edit'` state; F2/Esc handling; **edit-state guards on the global keydown handler (§3.1)**; edit sim+render branches; panel wiring; ring-follows-editor-camera; `applyWeather` consults custom-map weather set (§3.12); `__outrun.editor` surface (§7) |
| `src/ui/titleScreen.ts` | **runtime track list + per-map tagline source + per-map mode gating (§3.12)** — the surgery R1-4/R2-1 identified |
| `src/world/trackDef.ts` | `registerCustomMap(def)` mutating the `TRACKS` record (R1-5) |
| `src/ai/traffic.ts` | `setVisible(v)` (R1-1); `pickByRay(raycaster)`; `trafficGroupOf(variant)` city/countryside map (§3.14); density/variation/type options |
| `src/render/renderer.ts` | named `bloomPass` field + `setBloomStrength/Threshold/Radius` (R1-2) |
| `src/render/sky.ts` | `setSunIntensity/setHemiIntensity/setEnvIntensity` thin setters |
| `index.html` | panel CSS |
| `public/sw.js` | `/maps/` + `maps.json` bypass the cache-first branch (R2-3) |
| `tools/gen-maps-index.mjs` | **new** — regenerates `public/maps/maps.json` from the directory (conflict-safe, R2-15) |
| `tools/editmode-test.mjs` | **new** — puppeteer-core/headless-Edge auto-test (audit-drawcalls recipe) + screenshot evidence |
| `docs/edit-mode.md` | operator-facing usage doc + the git feedback workflow |

Explicitly **not** in v1: terrain sculpting, spine-point dragging, item
physics colliders, instanced item rendering, dev-server map-write endpoint,
multi-select, undo/redo stack (single-level "Revert to last save"), walk/
gravity camera mode, key rebinding, spawn-point picker, per-map music,
minimap, straight/corner kit pieces in the Roads catalog (they arrive with
the Metro-rebuild extractor, §3.8).

## 7. Automation surface — `window.__outrun.editor` (specified; R2-11)

Every major feature gets a headless-assertable hook (the A.c build plan
writes tests against exactly this list):

```ts
__outrun.editor = {
  // session
  enter(): void; exit(): void;                 // same path as F2
  controlMode: 'free' | 'followRandom' | 'followPick' | 'freeDrive';
  setCamPose(pos: [number,number,number], yawDeg: number, pitchDeg: number): void;
  getCamPose(): { pos: number[]; yaw: number; pitch: number };
  // items — plain JSON in/out, no scene graphs cross the boundary
  catalog(): { id: string; category: string; label: string }[];
  addItem(catalogId: string, pos: [number,number,number]): string;   // → item id
  transformItem(id: string, patch: { position?: number[]; rotation?: number[];
    scale?: number[]; normal?: string; snapTerrain?: boolean }): void;
  removeItem(id: string): void;
  getItems(): ItemRecord[];                    // round-trip asserts
  // save/load — no file dialogs
  saveDoc(): string;                           // serialised JSON
  loadDoc(json: string): { ok: boolean; error?: string };
  // settings
  setGraphics(patch: Record<string, number | boolean>): void;
  getGraphics(): Record<string, number | boolean>;
  setMapSettings(patch: { traffic?: {...}; modes?: string[]; weather?: string[] }): void;
  setTrafficVisible(v: boolean): void;
  setMood(id: string): void; setWeatherPreview(mode: string, intensity: number): void;
};
```

## 8. Catalog readiness contract (R2-12)

`itemCatalog` exposes `ready(): boolean` + `entries(): CatalogTemplate[]`.
Banks load async and degrade gracefully; the **dropdown builds when the
panel opens** from whatever has resolved by then (live refresh on bank
arrival = optional polish, not v1). **Headless tests** wait for
`editor.catalog().length > 0` with a 15 s cap and assert against the
**known-fast subset** (prop-bank naturals: pine/rock/shrub — these ride the
same asset race as the title world and are ready before the title gate);
city/strip packs are asserted *only if present* (never fail a test on a
slow/missing pack).

## 9. Review resolution map (A.b closure)

| Finding | Resolution |
|---|---|
| R1-1 `TrafficFleet.group` doesn't exist | §3.13 — `setVisible()` mechanism specified |
| R1-2 bloom setters don't exist; renderer.ts missing | §2, §3.19-graphics, §6 — named `bloomPass` + setters, renderer.ts in footprint |
| R1-3 unguarded keydown handler | §3.1 — edit-state guards incl. KeyM save-write hazard |
| R1-4 titleScreen.ts missing from footprint | §3.12, §6 — runtime list + taglines + mode gating |
| R1-5 `loadTrack` doesn't accept arbitrary defs | §3.12 — `registerCustomMap` mutates `TRACKS` |
| R1-6 pointer lock vs panels unspecified | §3.2 — lock policy (modes, panel hover release, X toggle, Esc composition) |
| R1-7 vehicle-type taxonomy doesn't exist | §3.14 — city/countryside mapping defined from real variant names |
| R1-8 stale class line ref | §2 — constructor L504 cited |
| R1-9 stale ChunkRing comment; pop-in | §2, §3.18 — window 2/3 per code; pop-in accepted |
| R1-10 broadleaf not a placeable template | §3.8 — catalog lists what loads |
| R1-11 Settings "More" unanswered | §3.19 — decided list |
| R1-12 "FPS movement" reinterpretation | §3.3 — explicit decision + BACKLOG note |
| R2-1 "zero surgery" false; titleScreen/applyWeather | §3.12, §6 — retracted; surgery footnoted |
| R2-2 id collisions / no slug rule | §3.12, §5 — slug rules + duplicate rejection |
| R2-3 SW caches maps.json forever | §3.12, §6 — `/maps/` cache bypass in sw.js |
| R2-4 Roads catalog over-promises | §3.8 — crossings + deck only in v1 |
| R2-5 template shapes incompatible | §3.6 — `CatalogTemplate` + per-source adapters |
| R2-6 item settings narrowed silently | §3.7 — explicit scope decision |
| R2-7 Move ghost dropped in traceability | §3.11, §4 — verbatim ghost-move in scope |
| R2-8 type groups undefined | §3.14 — defined (same as R1-7) |
| R2-9 §7.4/§7.5 rhetorical questions | §3.13 (rebuild decided), §3.12 (SW decided) — closed |
| R2-10 "More" prompts deferred | §3.19 — considered lists, v1/BACKLOG explicit |
| R2-11 `__outrun.editor` unspecified | §7 — full API surface specified |
| R2-12 catalog readiness/racy tests | §8 — contract + known-fast-subset test strategy |
| R2-13 rotate default axis | §3.6 — world up (0,1,0); terrain-normal local-Y rule |
| R2-14 item JSON bloat | §3.12, §5 — 2-decimal rounding + 2000-item soft warning |
| R2-15 maps.json merge conflicts | §3.12 — regenerable index via `tools/gen-maps-index.mjs` |

## 10. Review & build workflow

- **A.b (done):** two independent review sessions ran (qvox); findings
  folded into this v2; committed.
- **A.c:** an agent turns this plan into a **stepwise build plan with git
  commits + auto-tests per step** (`docs/edit-mode-build-plan.md`); the
  build plan itself gets an iterative review pass (qvox) before any code
  lands.
- **A.d:** build follows the committed build plan in small iterations; each
  step ends with a fresh review session (qvox) and its auto-test green
  before the next step starts.
