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
  Contract: real-mouse click on a tree selects it (readout shows the key);
  Move drags with the existing ghost; Delete writes `removed`; Restore
  clears it; right-click cancel unchanged. Evidence: s16-dressing-selected.jpeg.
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
- [ ] Suites green at every commit; evidence committed; this doc's boxes
      ticked with per-item references at the end.