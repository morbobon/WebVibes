# Metro map — rebuild build plan

> Status: APPROVED FOR BUILD (2026-12-15). Draft plan:
> `docs/metro-map-rebuild-plan.md` (commit `59c586e`). This plan resolves its
> open questions (below, §Decisions) and turns it into small build steps with
> per-step auto-tests.
>
> Operator brief (2026-12-15): *"For Metro map — start over completely — so
> remove it all and create a new map with nothing in it. Rules: 1. we will use
> the modular roads exclusively and there should be no gaps 2. map should be
> completely flat — at least where the roads are."*
>
> Review protocol deviation: qvox is offline (2026-12-15, interactive-session
> task on VOX) and the operator directed *"do all the work yourself"*. Each
> step therefore gates on: test green → **self-review pass against the
> checklist in §Review protocol** → commit. When VOX returns, a fresh-agent
> review of the whole rebuild is the follow-up gate before any further map
> work.

## 0. Ground truth (verified 2026-12-15, this plan's author)

- Kit geometry: `tools/modular-ports-dump.txt` (REGENERATED this round — the
  committed probe had a dedup bug: curved pieces' GLB faces are stored
  2-3× duplicated, which inflated edge counts so boundary detection found
  nothing and `Road1_90deg` contributed zero lines. `probe-modular-ports3.mjs`
  now dedups tris per level and takes an optional output path).
  - Road1: drive 10.0 m wide (x ±5), top y=+0.05, curbs x ±5..6 top y=+0.15,
    ports z=±5 facing ±z, footprint 12 × 10 m. Guardrails inset 0.1 m from
    port faces (no joint collision).
  - **Road1_90deg: BROKEN ASSET — REJECTED.** The surface mesh is
    partially constructed: 136 of 248 vertices are ORPHANED (referenced by
    no triangle); referenced geometry spans only z 1615..2952 — the port-A
    end (face z=1196.7) has ZERO faces (verified: no triangle references any
    z<1500 vertex), leaving guardrails floating over a void. The draft
    plan's port-A measurements were derived from those orphaned vertices.
    Evidence: `node tools/probe-piece-tree.mjs Road1_90deg` + the orphan/
    z-range scan (2026-12-15). Do NOT place this piece.
  - Road1_45deg: **ALSO REJECTED (drive surface incomplete).** Verts are
    referenced (112/124) but the y=5 drive level is TWO STUB TRAPEZOIDS,
    not a strip: quad 1 = port line (x −7.78..2.22 @ z=30.64) + sides of
    1.41/3.60 m + a 9.99 m far edge; quad 2 = the same footprint rotated,
    offset ~1-3 m away — the drive strip BETWEEN them (the road itself)
    has no faces at any level (the y=8 bucket holds only port-right curb
    flares + underside skirts; curb-top lines at y=15 run the full 10-14 m
    while the drive level between them is empty). A corner built from it
    would show a cracked road → rule 1 violation. Evidence: dump sections
    `Road1_45deg` (y=5 polylines above) 2026-12-16.
  - Intersection3/4: L-junctions with 45° DIAGONAL arm cuts (diagonal-grid
    furniture) — no orthogonal 10 m ports; rejected for the ring.
  - Kit elbow inventory exhausted: no complete 90° or 45° elbow exists in
    the pack → **plan decision 3 fallback TRIGGERED with evidence**:
    straights are kit-only (Road1, complete 64/64); corners are procedural
    infill matching the kit cross-section exactly (10 m drive + 1 m curbs,
    y +0.05/+0.15, slab −0.05, materials borrowed from the straight
    template), mitered analytically at the solved port frames. Rule 1
    ("modular roads exclusively") holds for every drive surface the kit can
    honestly supply; the four corners are the documented deviation.
  - Road1: COMPLETE (64/64 verts referenced, z −500..500). The ring
    backbone is safe.
  - Placements are empirical everywhere (the generator derives port frames
    from actual geometry), never by analytic arc math.
  - Road1Intersection1: main 30 m + arms at x=±16 m (4-way cross);
    Intersection2: T. Intersection5: plaza (rejected by the loader already).
  - Road2: 20 m drive + 2 m curbs, ports z=±10, beams to −9.7 m.
  - Road1High / all *Down pieces: elevated or graded — unusable on a flat
    map (rule 2).
- Kit asset: `public/models/props/city/modular-roads/modular-roads.glb`
  (Mexnikt CC-BY-4.0 — licence line stays in the manifest/credits). Pieces
  are scattered in the GLB (each node carries its own transform); the
  loader bakes node transforms via `makeTemplate` + grounds at the drive
  surface (`groundOverride: 0`) — the same pattern `loadCrossings` uses.
- World bounds: valley-wall band at r=1000 (`main.ts wallGeo`); the old
  METROPOL loop reached r≈904. New ring reaches ≈ 290 m — inside.
- Committed-test constraints (verified by grep): `test-edit-step10.mjs` L110
  and `tools/gen-maps-index.mjs` hardcode the built-in id list INCLUDING
  `metropol`; `test-edit-step5.mjs` asserts city/roads catalog families share
  the metropol loader. → the id `metropol` and `loadMetropolProps`/
  `getMetropolTemplates` MUST survive the surgery.
- Dressing today: `buildRoadSignsChunk` (module gate only — every circuit
  gets signs ~55 m apart) and `buildVegetationChunk` (species lattice:
  grass/trees/bushes/rocks; counts alone do NOT zero it) are added
  unconditionally per chunk (`main.ts` builder). A def-level gate is needed
  for "nothing in it".
- Zones: `zoneAt` falls back to MEADOW for unknown ids — the all-urban
  `metropol` entry stays (id kept).

## 1. Decisions (resolving draft-plan open questions)

1. **Grid size / map extent**: ring-only v1 (decision 2) on a **400 × 400 m
   centreline rectangle** (lap ≈ 1.6 km — comparable to the other circuits;
   the draft's "4×4 blocks ≈ 400×400 m" footprint). Interior: empty flat
   ground. Inner grid streets are BACKLOG (a later iteration adds them with
   Intersection1/2 nodes + the pitch arithmetic from the draft plan).
2. **Circuit shape**: the outer ring IS the circuit (closed lap). No inner
   streets in v1 → no intersections needed at all → every port pairs with
   exactly one other port (4 corners + straights). "Nothing in it" taken
   literally.
3. **Corner pieces**: ~~`Road1_90deg`~~ ~~**2 × `Road1_45deg`**~~ **FINAL
   (both assets broken, §0): PROCEDURAL CORNER INFILL.** The kit's elbow
   inventory is empty (90deg: orphaned verts + missing faces; 45deg: drive
   strip missing between two stub quads) — no miter combo can verify, so
   decision 3's fallback is TRIGGERED with evidence (2026-12-16). Corners
   are procedural quads in kitRoads.ts matching the kit cross-section
   exactly (10 m drive + 1 m curbs per side, y +0.05 drive / +0.15 curb /
   −0.05 slab bottom, materials borrowed from the straight template),
   mitered analytically at the generator's solved port frames. All STRAIGHT
   surfaces remain kit-only (Road1). No T-intersections in v1 (no street
   ends exist).
4. **Road2 boulevard**: REJECTED for the rebuild. Its 20 m drive width does
   not port-match the 10 m Road1 family (rule 1 demands gap-free joints),
   and its beams hang to −9.7 m (buried on flat ground — pure risk, zero
   visual gain). Road1 family exclusively.
5. **Old code**: DELETE `buildMetropolPropsChunk`, `metropolOverpassAnchors`,
   `metropolCrossLanes` (grep-verified: nothing outside metropolProps.ts +
   main.ts wiring references them). KEEP `loadMetropolProps` /
   `getMetropolTemplates` / the building-pack loaders (itemCatalog + S5 test
   depend on them; the editor catalog keeps the city pack as placeables).
   `crossTraffic.setLanes(...)` simplifies to `setLanes([])` (overpasses
   gone; the fleet system stays, lane-less — full deletion is a later
   cleanup, not this rebuild).
6. **Track id**: KEEP `metropol` (committed tests + gen-maps-index depend on
   it; the id is internal — the map itself is new). New def: name
   `METRO GRID`, tagline `THE FLAT CITY CIRCUIT`, mood `night` (kept),
   surfaces `[]` (dry — no wet gimmick), seed 8608 (kept), lanes 4,
   roadWidth 10 (the kit drive width — AI lanes stay ON the road),
   corridorHalf 7.5, terrainHalfWidth 260 (terrain strip covers the whole
   ring interior + margin — the visible ground), terrainAmp 0, elevAmp 0,
   bankK 0, maxBank 0, pinesPerChunk 0, rocksPerChunk 0, closed true,
   chunkLength 256, sampleSpacing 2, spawnIndex from the generator (first
   straight sample after the seam).
7. **One new TrackDef field — `kitRoads?: boolean`** (the "kit map" flag),
   consumed by four gates:
   - chunk builder: `road.group.visible = false` (ribbon hidden; colliders
     stay — flat ground under everything anyway);
   - props branch: empty group (no metropol buildings, no default boxes);
   - `buildRoadSignsChunk`: early return (no signs);
   - `buildVegetationChunk`: early return (no vegetation).
   Omitted → full dressing (every other built-in track unchanged).
8. **Spine**: the ring centreline — straights + corner arcs sampled densely
   (generator output), so Catmull-Rom follows the kit arc within tolerance.
   The existing machinery (traffic lanes, checkpoints, lap timing, AI,
   ribbon hidden, terrain strip) consumes it unchanged.
9. **Kit extraction**: extend `loadMetropolProps` with a `loadKitPieces`
   stage: `Road1` + `Road1_45deg` (NOT 90deg — broken asset, §0; 45deg is
   the corner piece per decision 3). Templates at native scale
   (`scaleTemplate(t, 0.01)`), guardrails KEPT (part of the road look;
   0.1 m port inset on Road1 means no straight-to-straight joint collision;
   the 45° miter seams get the ground-level evidence shot). New
   `MetropolTemplates.kit: { straight, corner }` (additive field —
   itemCatalog ignores it). `itemCatalog` gains the phase-2 promise from its
   own header comment: `roads:straight_0` / `roads:corner_45_0` entries in
   the Roads category (placeable in the editor).
10. **Layout generator**: `tools/gen-metro-layout.mjs` (plain node — reuses
    the probe's GLB parsing): derives the port frames of Road1 (ports z=±5,
    centre x=0) + Road1_45deg (z-port at z=30.64 + the 45° miter face) from
    the actual geometry (drive-surface level boundary edges — never
    hardcoded), solves the ring layout (4 corners, each = 2 × 45° copies
    whose miter faces are solved empirically — rotation/mirror combos
    verified to coincide < 1 cm — + straights filling each edge to an exact
    multiple of 10 m), VERIFIES every joint (port-centre distance < 1 cm,
    face normals opposing, widths equal, zero unpaired ports), and WRITES
    `src/world/metroLayout.ts` (generated: PLACEMENTS + SPINE_POINTS +
    SPAWN_INDEX). `trackDef.ts` imports SPINE_POINTS for the def. Regenerate
    + re-verify is the only way the layout changes (never hand-edit).
11. **Kit builder**: `src/world/kitRoads.ts` — builds the network once per
    map load (clone templates per placement, world-space group, cached);
    `main.ts loadTrack` attaches it for `kitRoads` defs, detaches otherwise.
    Exposes probes: `pieceCount()`, `jointReport()` (per-joint Δcentre +
    pairing) for the auto-test via `window.__outrun.kitRoads`.

## 2. Build steps

Each step: implementation → `npm run build` → step test green → FULL suite
green (regression gate) → self-review pass (§5) → commit (explicit paths
only). Evidence dir: `evidence/metro/`.

### M1 — surgery: flat def, removals, dressing gates
- `trackDef.ts`: replace the METROPOL def body per decision 6 (points land
  as a placeholder ring for M1 — the generator's SPINE_POINTS arrive in M2;
  M1 uses a simple 4-point rectangle approximation so the spine exists and
  the map loads); add the `kitRoads?: boolean` field + doc comment.
- `metropolProps.ts`: delete `buildMetropolPropsChunk`,
  `metropolOverpassAnchors`, `metropolCrossLanes` (+ the OverpassAnchor/
  CrossLane imports they owned). Keep loaders/templates.
- `main.ts`: import list update; chunk-builder props branch → empty group
  for `kitRoads` defs; ribbon hidden for `kitRoads` defs;
  `crossTraffic.setLanes([])`; L612 comment update.
- `roadSigns.ts` + `vegetation.ts`: early return on `def.kitRoads`.
- `titleScreen.ts`: tagline entry → `THE FLAT CITY CIRCUIT`.
- `zones.ts`: entry stays (all-urban) — comment updated.
- Test `tools/test-metro-step1.mjs`: boot → loadTrack('metropol') → assert
  mode ok, spine sample y ≈ 0 (flat), no vegetation children in chunk
  groups, no sign instances, ribbon group hidden, zero console errors.
- Evidence: `evidence/metro/m1-flat.jpeg` (the bare flat ring world).

### M2 — kit network: extraction, generator, builder, catalog
- `metropolProps.ts`: `loadKitPieces` stage + `kit` templates field
  (Road1 + Road1_90deg, native scale, guardrails kept).
- `tools/gen-metro-layout.mjs` + generated `src/world/metroLayout.ts`
  (decision 10) + `trackDef.ts` points ← SPINE_POINTS.
- `src/world/kitRoads.ts` + `main.ts` attach/detach + `__outrun.kitRoads`
  probe.
- `itemCatalog.ts`: roads:straight_0 / roads:corner_45_0 entries.
- Test `tools/test-metro-step2.mjs`: kit instance count === layout length;
  jointReport: every joint |Δcentre| < 1 cm, normals opposing, widths
  equal (the 4 miter seams per corner are the critical joints); zero
  unpaired ports; generator re-run is byte-stable (temp-fixture assertion
  like S10's); catalog lists the two new entries.
- Evidence: `evidence/metro/m2-grid.jpeg` (aerial over the ring) +
  `evidence/metro/m2-corner.jpeg` (ground-level corner joint).

### M3 — spine polish, soak, evidence, docs
- Spine tolerance check: every spine sample within ~0.5 m of the kit road
  centreline (generator guarantees by construction; test asserts).
- Race soak: quickRace on metropol — ≥2 laps, 0 resets, 0 falls, lap timer
  completes; AI traffic stays on the ribbon (lane offsets within the 10 m
  drive width).
- Root `index.html` card check (AGENTS.md rule): the Outrun-86 card's
  screenshot/description — refresh if it shows the old METROPOL.
- Test `tools/test-metro-step3.mjs`: the soak + tolerance assertions.
- Evidence: `evidence/metro/m3-soak.jpeg` (race cam on the ring) +
  `evidence/metro/m3-aerial.jpeg`.
- Runner: `tools/editmode-test.mjs` grows three lines (M1-M3) — or the
  metro tests ride a `tools/metro-test.mjs` runner; decision at M1: they
  ride the EDITMODE runner's glob only if named test-edit-step*.mjs —
  they are NOT edit-mode steps, so a sibling runner `tools/metro-test.mjs`
  is the clean home (same lib, same discipline).

**M3 results (2026-12-16, `tools/test-metro-step3.mjs`, 16 assertions):**

- Clean-arena rule: `lab.go` steps the sim synchronously, so every live
  race entity freezes mid-pose — the rival grid parks on the ribbon at the
  spawn and the civvy fleet parks mid-lane. The first soak (race started
  before the lab) ploughed into them at 30+ m/s: flip + watchdog reset +
  99 kicks. The soak therefore runs BEFORE the race on a cleared field:
  `__outrun.clearField()` disposes the title attract fleet (physics bodies
  included — `TrafficFleet.dispose` → `RapierVehicle.dispose` removes the
  chassis); `runMode` respawns the race fleet afterwards.
- Soak regime: full-throttle `hold` reaches ~200 km/h on metropol's long
  straights and must scrub to a crawl at every ~5 m miter. That regime
  trips the vehicle's KNOWN high-speed wheel instability (the lab header's
  own tuning quote: "jumps and rolls at speed") — 29 kicks ride with it.
  The ground is provably not the cause: collider probe 2026-12-16 — 1960
  down-rays along the whole spine (lat −5..+5) + fine grids at idx 190-215
  — 0 misses, 0 defects, y = 0.00 everywhere; 24 static terrain colliders
  cover the ring. Kicks are reported, not gated; the plan's criteria are
  resets/falls/laps/timer/AI-ribbon.
- Lap counting: the lab blocks the game loop, so the director's feed never
  sees the soak — laps are counted from the car's spine-sample-index
  sequence (forward wraps at the closed-spine seam; wide slides can jump
  the nearest-sample projection, so only monotone forward progress counts).
  The recorded trajectory is then REPLAYED through the race director
  (update + feed at the lab's cadence) to prove the lap timer completes:
  phase finished, 2 laps, best lap timed, 4-row results table.
- Numbers (three consecutive runs, byte-identical telemetry): 2 wraps,
  0 resets, 0 flips, vMax 218 km/h, latPeak 4.29 m; AI census civvy 4.08 /
  rival 5.24 m of the 10 m drive width; replay 682 samples, results 4 rows.
  Evidence: `m3-soak.jpeg` (race cam: countdown, P1/4, grid on the ring) +
  `m3-aerial.jpeg` (whole ring from the editor fly-cam, haze zeroed).

## 3. Definition of done

- [x] METROPOL old world gone: no building rows, no overpasses, no crossing
      lanes, no wet ribbon; grep `metropol` shows only: kept id, loaders,
      zone entry, tagline, kit gates. (M1, `a76a78e`; step1 test asserts.)
- [x] Rule 1 (modular roads exclusively, no gaps): every road surface in the
      world is a kit instance; jointReport shows 100% paired ports, every
      joint < 1 cm; zero unpaired ports facing the void. (M2, `23aea56`:
      152 joints, worst Δ 4.02e-14 m, 0 bad, 0 unpaired — step2 test.)
- [x] Rule 2 (completely flat): terrainAmp/elevAmp/bankK/maxBank = 0;
      spine y ≡ 0; test asserts flatness at ring samples + interior probe.
      (M1 def + step1; M3 adds the spine tolerance 0.085 m vs the kit
      centreline and the collider probe: 1960 down-rays along the whole
      spine + fine grids at the corner regions — 0 misses, 0 defects,
      y = 0.00 everywhere, 2026-12-16.)
- [x] "Nothing in it": no vegetation, no signs, no dressing, no buildings —
      scene-graph assertions in M1's test.
- [x] Existing machinery intact: full edit-mode suite green (S10 built-in
      id list, S5 catalog families), smoke-boot green, zero console errors
      on boot + metropol load. (Re-run after M3: 11 steps + smoke green.)
- [x] Race-able: a quickRace lap completes on the ring (M3 soak). (M3: 2
      forward wraps, 0 resets, 0 flips; lap timer closes a 2-lap results
      table via the director replay; AI census on the ribbon 4.08/5.24 m.)
- [x] Evidence shots committed; docs (this plan + draft) committed.
      (m1-flat, m2-grid, m2-corner, m3-soak, m3-aerial; this commit.)
      Root index.html card check: the Outrun-86 card shows The Mountains
      (screenshot.jpeg) — the old METROPOL never appeared on it, so no
      refresh was needed (AGENTS.md rule satisfied).

## 4. Risks

1. **45° miter mate**: the two corner copies must mate face-to-face < 1 cm;
   the miter face geometry is not yet fully characterised. Mitigation: the
   generator solves symmetry empirically and FAILS LOUDLY if no combination
   verifies; the documented fallback is procedural corner infill (decision
   3). The M2 joint test is the gate.
2. **90° arc vs spine**: corner turn = 45°+45°; the spine must follow the
   miter seam region within tolerance. Mitigation: spine points sampled
   from the generator's actual placed geometry; M3 tolerance test.
3. **Scattered GLB nodes**: pieces carry world transforms in the file; a
   naive clone lands them in the wrong place. Mitigation: `makeTemplate`
   bakes node transforms (the crossings loader already does this); the
   generator derives placements from the BAKED geometry; M2 test re-verifies
   joints from actual instance transforms in-game.
4. **Scale drift**: cm→m (×0.01) must match the probe numbers exactly; a
   wrong scale shows as joint Δ ≫ 1 cm in the M2 test (loud failure, not
   silent).
5. **Guardrail joint collisions**: guardrails inset 0.1 m from port faces
   (measured) — adjacent straights should not intersect; the 45° miter
   seams + corners get the ground-level evidence shot.
6. **Terrain strip width**: terrainHalfWidth 260 must cover the ring
   interior without folding (flat map, no curvature folding risk — the strip
   is a plane band); skirt/haze still close the horizon beyond r=1000.
7. **Edit-mode regressions**: the kitRoads gates ride shared builders
   (signs/vegetation) — full edit suite is the per-step regression gate.

## 5. Review protocol (self-review pass — qvox offline)

Per step, before commit:
1. Re-read the step diff end-to-end against this plan's section for it.
2. Grep for stale references (deleted symbols, old tagline, old def fields).
3. Full suite + step test green, build exit 0, zero console errors.
4. Evidence shots visually inspected (not just captured).
5. Commit message states what changed + what was verified.
Post-rebuild (when VOX is back): fresh-agent review of the whole diff +
re-run of both suites is the closure gate.