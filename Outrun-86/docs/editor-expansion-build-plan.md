# Editor expansion — build plan
## colliders · override layer · terrain v2 · roads v1

Status: PLANNED (not started). Origin: operator brief 2026-12-16, after the
edit-mode mouse fix (`589043a`, `+` mouse-UX commit): "It's an editor — so
everything should be editable — including buildings and roads." Plus five
decision answers (terrain model, terrain freedom, collider defaults, road
staging, runtime consistency) and three viaduct reference photos
(operator-supplied, 2026-12-16): concrete deck + edge parapets, equidistant
rectangular pillars with cap heads, embankment transition where deck meets
ground.

Predecessors: `docs/edit-mode.txt` (the original requirements — §2.1 lists
"building, tree, rock" as clickable items; §1.1 already flags "Should we have
a terrain editor mode?"), `docs/edit-mode-build-plan.md` (S1–S12, shipped),
`docs/metro-rebuild-build-plan.md` (M1–M3, shipped; kitRoads + layout
generator + jointReport are the modular-road foundation this plan reuses).

Second operator brief 2026-12-16 (same day, after the first brief's decision
round): multi-layer terrain texturing with per-texture editing, scene-part
visibility toggles, a draw-distance slider, a neutral default light, and
scroll-to-rotate for selected items — folded in below as D9–D13 / S22–S24.
The same message reported the moving ground-level noise layer ("weird layer
of cloudy noise at ground level … inside the terrain"): diagnosed and fixed
ahead of this plan — see §5.

## 0. Ground rules (repo conventions, unchanged)

- Small iterations: one step per commit; build + tests green before commit.
- Gates per step: `node tools/editmode-test.mjs` (grows with new steps),
  `node tools/metro-test.mjs` when world/physics paths change, `npm run build`.
- Evidence: a screenshot per step under `evidence/editmode/` where the step
  changes something visible.
- Staging: explicit `Outrun-86/…` paths only; never `git add -A`.
- Tests ride `tools/test-edit-step<N>.mjs` (the edit suite globs them) using
  `tools/editmode-lib.mjs`; real-mouse interactions follow the S12 discipline
  (trusted `page.mouse`, never synthetic dispatch for anything hit-tested).

## 1. Decisions (operator, 2026-12-16)

- **D1 — two terrain models, per-map choice.** Spline maps keep the ribbon
  strip (`terrain.ts`: lateral extrusion along the spine); connected-road /
  kit maps (and any map that asks) get a **world-space height field**: a grid
  over world coordinates, track-independent. The map doc picks the model.
- **D2 — terrain freedom = knobs + presets + sculpt brush.** Knobs: course
  height variation (existing elev amp), global amplitude, noise scale /
  wavelength, hill count, corridor flatten radius + offset. Preset packs:
  Flat / City / Hills / Mountains / Alpine. Sculpt brush: the operator's
  model — editing a grayscale heightmap (add/remove = white/black brush,
  lightness = intensity; smooth = blur). Stored in the doc as a PNG grayscale
  dataURL (128×128; 16-bit where the browser encoder allows, else 8-bit
  remapped over the field's height range), decoded to Float32 at load.
- **D3 — road-to-ground interaction, per spine setting `groundGap` (m).**
  - `gap ≤ 0.5` (threshold configurable): terrain **grades up to the road** —
    a slope band (embankment) with extra shading, so the road sits in a cut /
    on a fill rather than floating.
  - `gap > 0.5`: the road is a **viaduct** — concrete deck mesh with edge
    parapets and equidistant pillars (configurable spacing), pillars seated
    on the terrain surface. Reference photos: rectangular shafts with cap
    heads, deck-edge railings, embankment flare at the ground transition.
  - **Always generate** deck + pillars (operator: "just not seen because the
    rest of the road's model is hidden under the terrain"): when the ground
    covers the structure the geometry is cheap and the transition stays
    consistent; when the road bridges a valley or crosses high-curvature
    terrain it stands visible.
- **D4 — colliders are a per-item property.** Every item carries
  `collider: boolean`; catalog types ship defaults (buildings, big trees,
  rocks, poles, rails: on; small litter: off); the ITEM panel checkbox
  overrides per item. Shape auto-derived from mesh bounds (box; capsule /
  cylinder for poles and trunks). Colliders bind the **player vehicle**; AI
  fleets keep lane-following and ignore them in v1 (documented, not a bug).
- **D5 — override layer for ALL auto-dressing.** The doc stores deltas over
  the procedural scatter: `removed` (stable instance keys), `moved`
  (key → transform override); additions are ordinary items (existing).
  Covers vegetation, props, signs, road rails/barriers **and buildings** —
  buildings are not special. Stable keys: `${builder}:${chunkIdx}:${slotIdx}`
  from the seed lattice (scatter is deterministic per seed).
- **D6 — editor = race = title.** The map doc becomes the world source of
  truth: runtime world builds (race, title attract, edit) consult the doc for
  the active track (built-ins load their saved slot when one exists; no slot
  = the track def untouched).
- **D7 — roads v1, now:** parametric generator (loop / non-loop, length,
  lanes, width, smoothness, chicane count + amplitude, S-curve count +
  amplitude, seed, **elevation profile**: flat / rolling / climb + amplitude)
  + spline node editor (drag nodes, snap-to-terrain Y, snap/merge ends,
  curvature smoothing) + **modular kit-segment placement** with port
  snapping (the metropol kit + joint solver, generalized) + road elevation
  in the first step (operator: "as staged + road elevation now").
- **D8 — parked (later):** spline↔modular hybrid placement; procedural road
  crossings (snap-to-edge auto-creates a cross).
- **D9 — scene visibility registry (editor-only, 2026-12-16 brief).** Every
  scene part gets a registry tag at build time and a checkbox in a new EDITOR
  panel section (VIEW): terrain, road (ribbon + kit), scenery **per type**
  (vegetation, rocks, props, signs, street furniture, buildings), backdrop
  (sky dome / addon sky, cloud shell, haze bands, ridge impostor, skirt pair),
  traffic, weather FX. "Not limited to these": the registry is a name →
  toggle list, extensible without UI rework. Several groups already carry
  names usable as registry keys (`chunk-props`, `road-ribbon`, `road-signs`,
  `kit-roads`, `vegetation`, `edit-items`); terrain meshes and the sky/haze/
  skirt/ridge pieces get tags where missing. Toggles are editor-only: race and
  title always render the full scene.
- **D10 — view-range (draw distance) slider, editor settings (2026-12-16).**
  The operator wants the whole map in one frame; today the chunk ring streams
  around the camera so only a slice exists. The slider scales the streaming
  radius together with fog far and the camera far plane (clamped to the
  1400 far plane), restored on exit. Interaction: the swiftshader resolution/
  AO shed ladder (renderer.ts) already reacts to sustained overload — the
  slider widens the world first, the ladder still protects the frame rate.
- **D11 — neutral light, editor default (2026-12-16).** A `neutral` entry in
  the mood table: flat white sun + neutral hemi, fog = light grey, no colour
  cast — the editor's "white room". Added to the TIME OF DAY list and made
  the default time of day in edit mode. Race and title moods are untouched.
- **D12 — scroll-to-rotate selected items (2026-12-16).** With an item (placed
  or dressing) selected, mouse wheel over the canvas rotates it around world
  Y (UP): 5° per notch, Shift = 1° fine. Documented in the edit controls hint.
- **D14 — wheels spin on ALL cars (2026-12-16).** The hero car already spins
  (controller.ts binds spin/steer to the rig wheel centres). The rest do not:
  the traffic glb pack resolves wheel nodes + centres per body (glbCars.ts)
  but never animates them, and the police cruiser is deliberately one static
  merged mesh ("units never animate wheels", cruiserMesh.ts). Operator:
  "add to the plan to get wheels spinning on the cars - all of them."
  Scope: every car fleet — hero (already), traffic civvies, cross-traffic,
  title traffic, police. Spin rate = distance travelled / wheel radius (no
  rigging, no per-frame allocation); steering front wheels keep the hero
  convention. Cruiser trade-off: the merged rim discs split into 4 spin
  meshes (+3 draws per unit; pursuit units are few) or the spin is skipped
  for the cruiser if the draw-call audit objects — decided in S25 with the
  audit numbers in hand.
- **D15 — chassis collider fit per car model (2026-12-16).** Operator:
  "Do an iteration on the fit of the bounding box of cars wrt collision —
  some of them are penetrating a lot before the collision is registered
  (truck being one)." Root cause: EVERY fleet (hero, rivals, civvy
  traffic, police pursuit) spawns the same `RapierVehicle` chassis —
  two hardcoded cuboids (1.9 m wide × 4.2 m long + cabin) — while the
  VISUALS differ per fleet/model (parametric sedan/wagon/pickup
  silhouettes, the traffic GLB pack bodies, the merged cruiser, the
  detailed hero GLB). Bigger visuals (trucks) therefore overlap walls,
  trees and other cars before their collider touches anything. Fix
  direction: per-model collider extents derived from the visual mesh
  bounds (same auto-derive philosophy as D4), applied through a shape
  parameter on RapierVehicle; the shared default stays the hero fit.
- **D13 — multi-layer terrain texturing (2026-12-16).** TERRAIN section grows
  a layer list: Select / Add / Remove / edit per layer. Per-layer controls:
  texture picker (the ground texture catalogue), **global opacity**,
  **elevation-band opacity** — low / high range in metres above the sea-level
  datum between which the layer shows, **variation** (a smooth noise
  modifier on the band edges, perlin-style), **blend distance** (how softly
  opacity falls to 0 outside the range) — and an **optional alpha mask**
  (fbm noise, or a hydrology mask: e.g. a layer that only shows below the
  datum = shore/wet ground). Operator's "or water/ocean?": a water/ocean
  MASK is in scope via the hydrology mask; rendering an ocean surface itself
  stays out of scope (the bay track's water slice is track-specific dressing).
  Sea-level datum: field terrain defines one; strip maps take the road plane
  (y = 0 at the spine) until S17 lands. Shader: the existing per-vertex
  family-weight blend (`aFamW`) grows per-layer in-shader weights from height
  + mask so no extra draws or materials appear.
- **D16 — editor panel restructure (operator, 2026-12-17).** The editor panel
  column moves to the LEFT side. The MAP panel splits into five panels (the
  EDITOR panel — FILE/VIEW/SETTINGS — stays):
  1. **MAP** — Title (meta name/title/subtitle), Configuration (renamed from
     "Map settings": traffic/modes/weather + spawn), Graphics.
  2. **TERRAIN** — Type (strip heightmap vs procedural field + sculpt brush),
     elevation, seed, and Textures (the S24 layer list).
  3. **TRACK** — spline/modular placement, road elevation, loop toggle,
     generator knobs (S20/S21 content lands here).
  4. **SCENERY** — Backdrop, environment map, Items (Add/Clone/Remove).
  5. **PROPERTIES** — per-selection settings: the sliders/checkboxes for the
     currently selected item (rotation/scale/snap/collider) and the dressing
     readout.
  Sections move wholesale; `data-section`/`data-*` keys stay stable where a
  test pins them, and the tests that pin panel/section NAMES update with the
  step. The controls hint mirrors to bottom-right so the left column never
  covers it; the dressing bar keeps bottom-center.

## 2. Architecture notes

- **World source (D6).** `runMode` / title / edit all build through one path
  that takes `(def, docOrNull)`. Built-in slots already exist for edit
  (`docForTrackId`); runtime adds the load-if-present half. Custom maps keep
  today's flow. Migration rule: a missing slot is NOT an error — the def
  renders exactly as before.
- **Dressing keys (D5).** Scatter builders emit instances in a deterministic
  order per chunk; the builder tags each instance with its key at build time
  (userData) and a module-level index maps key → transform. Overrides apply
  post-scatter, pre-collider-build, so physics and visuals stay in sync.
- **Height field (D1/D2).** A `FieldTerrain` sampler (world x,z → height)
  parallel to today's `heightAt` (spine-based). The terrain strip builder and
  the field builder share the corridor mask code (flatten/grade near roads)
  but differ in base height source. Field mode ignores the spline except for
  the corridor; strip mode keeps today's geometry.
- **Viaduct (D3).** Deck = extruded road cross-section (concrete material,
  parapet boxes at the edges — kit cross-section numbers already documented
  in `kitRoads.ts`); pillars every `pillarSpacing` m along the spine where
  ground clearance > threshold, seated by sampling the terrain; cap head box
  per the references. Buried structures still generate (D3 rule) — instanced,
  frustum-culled per chunk like every other prop.
- **Colliders (D4).** Rapier fixed bodies added to the chunk collider pass
  (colliders already stream with chunks); item collider changes rebuild just
  that body. Item ghosts and the move-drag ghost are excluded.
- **Road editor (D7).** The generator writes spine points (+ y from the
  elevation profile); the node editor edits the same point list with snaps;
  kit placement uses the metropol port frames + the mitered corner-infill
  solver generalized to arbitrary port pairs. Joint verification follows
  `jointReport()`'s discipline (< 1 cm).

## 3. Steps

Numbering continues the edit suite (S1–S12 shipped). Each step: scope →
contract (test assertions) → evidence → commit.

- **S13 — item colliders (D4).**
  Scope: `ItemRecord.collider`; catalog default table; ITEM-panel checkbox
  (per selection); physics bodies with auto shapes; ghost exclusion.
  Contract: default-on types place a body (ray probe down at the item hits it;
  off-types don't); toggling the checkbox adds/removes the body without a
  reload; the player vehicle collides (drive into a tree: speed collapses);
  doc round-trips the flag. Evidence: s13-collider.jpeg (car stopped at a
  placed tree).
- **S14 — doc-as-world-source (D6).**
  Scope: runtime loads the built-in slot when present; one world-build path
  takes `(def, doc)`; save → race shows the edit.
  Contract: edit a built-in (move an item), save, start a race on it → the
  race world contains the moved item; with no slot the world equals the def
  bit-for-bit (item count + spine samples); title attract matches too.
  Evidence: s14-race-matches-edit.jpeg.
- **S15 — dressing keys + override deltas, headless (D5).**
  Scope: stable keys in scatter builders; doc `dressingEdits
  {removed, moved}`; apply post-scatter; world rebuild on change.
  Contract: removing a key deletes exactly that instance (census −1); moving
  overrides the transform (position matches); no delta = scatter identical
  to today (per-instance position hash); keys stable across reloads.
  Evidence: headless census only.
- **S16 — dressing pick + move/delete UI (D5).**
  Scope: click selects dressing like an item (dressing picks ride the item
  layer's pick with a second ray pass); selected dressing shows a compact
  bar (Move / Delete / Restore); moves/deletes write deltas (S15).
  Also selection transform UX (D12): wheel over the canvas with a selection
  rotates the item around world Y (5°/notch, Shift = 1°), placed and dressing
  alike.
  Contract: real-mouse click on a tree selects it (readout shows the key);
  Move drags with the existing ghost; Delete writes `removed`; Restore
  clears it; right-click cancel unchanged; wheel over a selected item changes
  its Y rotation by the step (and by Shift steps with Shift held). Evidence:
  s16-dressing-selected.jpeg.
- **S17 — terrain v2: field model + knobs + presets (D1/D2).**
  Scope: `FieldTerrain` sampler; doc `terrain.mode` + knob set; preset packs;
  MAP panel TERRAIN section grows the knobs + preset buttons + mode toggle;
  corridor mask shared with strip.
  Contract: field mode heights come from the field (probe: heightAt-equivalent
  off-spline ≠ 0 where noise says so); strip mode unchanged (hash); presets
  fill knobs within range; knobs rebuild on release (existing discipline).
  Evidence: s17-field-hills.jpeg (field mode over a kit map).
- **S18 — heightmap sculpt brush (D2).**
  Scope: brush tool in the TERRAIN section (field mode only): radius /
  strength sliders; add (white) / remove (black) / smooth (blur) modes;
  canvas overlay painting the grayscale map; doc stores PNG dataURL.
  Contract: painted stroke raises the field by the expected amount at the
  stroke centre (probe); smooth blurs (variance drops); round-trip through
  the PNG survives (heights equal ± quantisation); strip mode disables the
  brush. Evidence: s18-sculpt.jpeg (brush cursor + raised bump).
- **S19 — road-to-ground: grading + viaduct (D3).**
  Scope: spine `groundGap` setting (+ threshold, pillar spacing); grading
  band with slope + shading; viaduct deck + parapets + pillars; always-
  generate rule; corridor mask honours the gap.
  Contract: gap 0.2 → terrain grades to road (probe: ground height near road
  ≈ road − gap with a slope band); gap 2.0 → pillars exist at spacing ±
  tolerance and deck clearance > 0 over terrain; buried viaduct still
  generates (census); joint/ribbon seams unchanged where the road is flat.
  Evidence: s19-viaduct.jpeg (visible bridge over a valley) + s19-embankment.jpeg.
- **S20 — road generator v1 (D7).**
  Scope: parametric generator (loop toggle, length, lanes, width,
  smoothness, chicane count/amp, S-curve count/amp, seed, elevation profile
  flat/rolling/climb + amplitude); ROAD section in the MAP panel; generator
  output becomes the spine (+ y).
  Contract: generated spine closes when loop (seam sample duplicated), lane
  count drives ribbon width; chicane/S knobs change curvature variance
  monotonically; elevation profile puts |y| peaks where promised; seed
  reproduces bit-for-bit; rebuild-on-release discipline.
  Evidence: s20-generator.jpeg (two presets side by side via save/reload).
- **S21 — node editor + kit placement (D7).**
  Scope: node handles on the spine (drag = move node; snap-to-terrain Y;
  endpoint snap/merge = close or open the loop; smoothing button); kit-
  segment placement mode (pick straight / corner, port snap, joint solver,
  `jointReport()`-style verification in-editor).
  Contract: dragging a node re-splines + rebuilds (spine sample near node
  moves); endpoint merge yields closed seam sample; kit placement joints <
  1 cm (editor reads the same jointReport); snap-to-terrain Y equals field/
  strip height at the node. Evidence: s21-nodes.jpeg + s21-kit-place.jpeg.

- **S22 — scene visibility + view range (D9, D10).**
  Scope: registry tags on every scene part (build-time userData + a name
  fallback for the already-named groups); VIEW section in the EDITOR panel;
  view-range slider in EDITOR SETTINGS scaling streaming radius + fog far +
  camera far, restored on exit.
  Contract: toggling a layer hides exactly its meshes (census of visible
  meshes per tag drops to 0, others unchanged); toggling terrain does not
  hide the road and vice versa; view-range max shows far chunks the base
  radius culls (census of streamed chunks grows); exit edit restores fog/far/
  streaming; race unaffected by any toggle. Evidence: s22-view-layers.jpeg.
- **S23 — neutral light + editor default (D11).**
  Scope: `neutral` mood entry (sun/hemi/fog/clouds fields), TIME OF DAY list
  entry, edit-mode default mood = neutral; edit entry keeps the user's
  previous choice inside the session.
  Contract: entering edit with no prior choice lands on neutral; the mood
  dropdown lists neutral; switching moods still re-grades skirt/haze/ridge;
  race start on a track ignores the editor mood (existing rule). Evidence:
  s23-neutral.jpeg.
- **S24 — terrain texture layers (D13).**
  Scope: layer list UI (Select/Add/Remove/edit rows); per-layer controls per
  D13; in-shader per-layer weights (height band + variation noise + blend
  distance + mask); doc `textureLayers` schema + round-trip; strip maps
  usable now, field maps' band heights ride the S17 field sampler (S24's
  field side lands with or after S17; the strip side does not wait).
  Contract: adding a layer with opacity 1 and a full-height band replaces the
  base tint where the layer texture says so (probe: sampled diffuse colour);
  band low/high clamp opacity outside the range (probe at heights); variation
  modulates band edges (probe variance); blend distance softens the ramp;
  mask (noise or hydrology) gates alpha; removing a layer restores the base;
  doc round-trip preserves every control. Evidence: s24-texture-layers.jpeg.

- **S25 — wheel spin on all cars (D14).**
  Scope: traffic glb bodies spin their resolved wheel nodes around the axle
  (rate = speed / wheel radius, zero alloc); cross-traffic + title traffic
  ride the same path; cruiser rims split into spin meshes if the draw-call
  audit (tools/audit-drawcalls.mjs) accepts +3 draws per unit, else the
  cruiser keeps static rims and the deviation is recorded here.
  Contract: a moving traffic car's wheel node rotation.x advances by
  Δdistance / radius ± tolerance (probe the node); at rest the wheels do not
  advance; hero spin unchanged (S-era assertions still pass); draw-call
  census before/after committed in the step message. Evidence:
  s25-wheel-spin.jpeg (close-up, mid-spin) + audit numbers in the commit.

- **S26 — chassis collider fit iteration (D15).**
  Scope: RapierVehicle gains a chassis-shape parameter (default = the
  current hero fit, byte-identical numbers); each fleet derives its
  per-model extents from the visual mesh bounds at spawn (hero/rival
  GLB, civvy sedan/wagon/pickup + traffic-pack bodies, cruiser) and
  passes them in; two-box scheme kept (lower body + cabin, TDD §5.1
  pole-clearance rationale stands).
  Contract: per model family the collider hull covers the visual XZ
  footprint within a 0.15 m band (no visual surface more than 0.15 m
  outside the collider, none more than 0.15 m inside except deliberate
  wheel-well clearance); a pickup/truck variant driven into a wall
  stops with its visual nose ≤ 0.15 m from the wall face (the
  penetration the operator reported); hero handling assertions from the
  S-era suites still pass (same default shape when unspecified).
  Evidence: s26-fit-before.jpeg / s26-fit-after.jpeg (truck variant at
  a wall, same pose) + the coverage numbers in the commit message.
- **S27 — editor panel restructure (D16).**
  Scope: root column to the left; five panels per D16 (MAP / TERRAIN /
  TRACK / SCENERY / PROPERTIES) beside the untouched EDITOR panel; sections
  move wholesale (TITLE+CONFIGURATION+GRAPHICS → MAP; TERRAIN+TEXTURES →
  TERRAIN; track knobs/spawn/seed → TRACK; ITEM add controls + backdrop +
  environment map → SCENERY; selection transform sliders/checkboxes →
  PROPERTIES); controls hint mirrors bottom-right; every handler re-wires to
  its section's new home.
  Contract: panel census = 6 (5 new + EDITOR) with the D16 section lists;
  real-mouse clicks reach the moved controls (add an item from SCENERY,
  transform it from PROPERTIES, toggle a map setting from MAP/Configuration,
  turn a terrain knob from TERRAIN — S12 discipline); the root column sits
  left of center and the hint line right of center; doc round-trips unchanged
  (sections are views over the same doc).
  Evidence: s27-panels-left.jpeg (left column with the five panels open).

S22/S23 are independent of S13–S21 and may land in any order (both are pure
editor UX / mood-table work); S24's field side waits for S17; S25 is a pure
visual pass independent of the editor steps; S26 is a physics/visual pass
independent of the editor steps too.

Parked (D8): hybrid spline↔modular; procedural crossings. Not before S21 lands.

## 4. Definition of done

- [ ] Every item class editable: place / select / move / rotate / scale /
      delete, with a per-item collider toggle (S13, S16).
- [ ] Auto-dressing (trees, rocks, props, signs, rails, buildings) selectable
      and overridable per instance; edits persist in the doc (S15, S16).
- [ ] Two terrain models with knobs + presets + sculpt brush; per-map choice
      (S17, S18).
- [ ] Road-to-ground grading and viaducts with pillars per the reference
      photos; always-generate rule (S19).
- [ ] Road generator with the full knob set incl. elevation; node editor with
      terrain/end snaps; kit-segment placement with verified joints (S20, S21).
- [ ] Editor = race = title: every edit above visible in races and title
      (S14 backbone; re-asserted per step).
- [ ] Scene parts toggleable individually in the editor (terrain, road,
      scenery per type, backdrop, traffic); view-range slider shows the whole
      map in one frame (S22).
- [ ] Neutral light in the time-of-day list and the edit-mode default (S23).
- [ ] Terrain texture layers: add/select/remove/edit with opacity, elevation
      band, variation, blend distance and optional mask (S24).
- [ ] Wheel rotates the selected item around world Y (S16).
- [ ] Editor column on the left; MAP split into MAP / TERRAIN / TRACK /
      SCENERY / PROPERTIES per D16 (S27).
- [ ] Every car fleet's wheels spin with distance travelled (S25).
- [ ] Suites green at every commit; evidence committed; this doc's boxes
      ticked with per-item references at the end.

## 5. Shipped fix — the moving ground-level noise layer (2026-12-16)

Operator report: "weird layer of cloudy (perlin?) noise at ground level that
is moving … VERY out of place — especially inside the terrain … regardless
fix it." Diagnosis was probe-driven (evidence/editmode/probe-* isolation
shots, since deleted): five stacked mechanisms, each real, all fixed in one
commit:

1. **HazeBands sheet (the main culprit).** The three camera-following ground
   haze rings (inner radii 45–190 m) sheeted their drifting fbm over the near
   view: from an elevated camera they projected noise straight onto the
   terrain; from a ground camera they crossed the road. Fixed: inner radii
   150–320 m (horizon strip only), noise repeats 5–9 → 2–3 (the old tiling
   put the finest fbm octave at ~0.5–2 m world scale = per-pixel salt), and a
   camera-elevation gate fading the set out above 22–55 m.
2. **Skirt void hole.** With the sheet gone, the phase-7 skirt disc's grade
   (mood dome ground tone × 0.30 lerp × 0.72 — near-black in overcast) read
   as a black quadrant beyond the corridor; the sheet had masked it. Fixed:
   grading leans on the fog colour (disc 0.65 / wall 0.85, no darkening
   scalar) and the skirt haze ramp starts at 90 m instead of 320 m.
3. **Screen-space hash mottle on terrain.** A per-pixel `gl_FragCoord` hash
   (±10 % past 60 m) re-randomised every frame and every camera move =
   shimmering moving salt. Removed; the world-space shoulder mottle already
   carries far-field variation.
4. **Sub-pixel family detail moiré.** The family albedo multiplier (0.45
   floor) and roughness grain aliased into dense dark blotches at range.
   Both fade to neutral across 80–180 m.
5. **Cloud shell horizon band.** The stretched planar-projection band sat
   inside the fade ramp, hovering over distant terrain. Fade raised
   (0.05–0.22 dir.y) and the uv denominator floor 0.12 → 0.25.

Also in the same pass: the terrain macroPatch fine octave moved 12 m → 16 m
cells (it sat at the Nyquist limit of the 8 m vertex grid).

Evidence: evidence/editmode/fix-groundnoise-aerial-before.jpeg (sheet + void,
city aerial) vs fix-groundnoise-aerial.jpeg (clean, same pose/mood). Gates:
edit-mode + metro suites green, `npx tsc --noEmit` clean.

## 6. Review pass (2026-12-16, self-review before start)

- Order check: S13 (colliders) and S14 (doc-as-world-source) are the load-
  bearing pair — every later step's edits must survive save → race, so S14
  lands before S15+. S15 before S16 (UI writes deltas S15 defines). S17
  before S18 (sculpt needs the field) and before S24's field side. S19 needs
  a height source for pillar seating → after S17 for field maps, strip maps
  unaffected. S20 before S21 (nodes edit generator output). Consistent.
- Dependency gap found and closed: S24's elevation band needs a sea-level
  datum — noted in D13 (field defines one; strip maps use y = 0 until S17).
- Risk noted: D10's streaming-radius scaling multiplies chunk build cost;
  the swiftshader ladder (renderer.ts) remains the backstop, and the slider
  clamps at the 1400 m far plane.
- Risk noted: D9's registry must tag sky-owned pieces (clouds, haze bands,
  ridge, skirt) — they are not chunk children; the tag list in D9 names them.
- Scope check vs docs/edit-mode.txt: roads were never in the original doc
  (only as "items must not sit on the road"); D7 is new scope from the
  operator's brief, recorded here so future readers are not misled.