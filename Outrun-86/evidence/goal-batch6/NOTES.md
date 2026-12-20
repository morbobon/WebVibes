# Goal batch 6 — scenery-style section (STYLES in SCENERY)

**Operator ask:** "I cant chose the scenery style anywhere - It's always just
some trees - so add a section to scenery and make it like for the terrain - so
user can add a new style for a certain part (percentage) of the track and/or
elevation (again, in percentage: (city-assets, city-procedural, suburban
(lower, smaller houses/villas, forrest, beach/bay, countryside etc...))."

## What shipped

- **`src/world/sceneryStyles.ts` (new)** — the style catalog + band math:
  6 presets (`city`, `suburban`, `forest`, `countryside`, `beach-bay`,
  `desert`; city-assets + city-procedural merge into one `city` family because
  cityProps is fully procedural canvas facades), band records on the
  roadLayers discipline (fixed key order, r2 grain, omit-when-empty), the
  ±0.04-t boundary crossfade zones.ts uses, an optional terrain-elevation
  slice, and `styleBandWeight` / `makeSceneryVegOverlay` / `sceneryStyleAt` /
  `propFamilyAt`.
- **`src/edit/mapDoc.ts`** — `track.sceneryStyles?: SceneryStyleBand[]` with
  omit-when-empty serialize + defensive parse (garbage → absent, cap 8,
  edge-normalize, half elevation slice drops the pair).
- **`src/ui/editPanels.ts`** — STYLES section in the SCENERY panel: Style
  select, Start/End % rows (batch-3 `pctOf`/`unitsOf` over `BandCtx`), "By
  elevation" checkbox (seeds the full `bandCtxNow` range, then low/high %),
  Remove. Doc stays in metres.
- **`src/world/vegetation.ts`** — the 5th builder param: the style belt
  overlay blends style belt params over the zone params per cell (±0.04-t
  crossfade like zones); no band = byte-identical world.
- **`src/main.ts`** — mirror state (`mirrorSceneryBands`), per-chunk prop
  family dispatch (`track`/`city`/`countryside`/`beach-bay`/`desert`/`none` —
  no band = the def.id chain, byte-identical), `rebuildWorld` +
  `applyWorldDoc` mirrors (play-track rides the bands without a rebuild), and
  the editor hooks: `sceneryStyles()`, `addSceneryStyle(raw?)`,
  `setSceneryStyle(i, patch)`, `removeSceneryStyle(i)`, `sceneryAt(t, elev)`,
  `sceneryMirrorCount()`.
- **`tools/test-edit-step3.mjs`** — re-based 18 → 19 sections (the new
  STYLES section), house convention.

## Root causes found on the way

- **Seam bug (the 21-child census):** a full-span band's `sHigh` rides the
  r2 doc grain (2323.42 m) but the closed spine's seam sample sits at
  t = 1 → s = 2323.4224… m — the rounded edge fell **2.5 mm short** of the
  seam chunk's middle sample, so chunk 9 missed its own band and kept its
  city props. Fix: `EPS = 0.01` slack in `styleBandWeight` (absorbs the
  r2 grain on both edges, metre band and elevation slice).
- **cityProps.ts deliberately untouched:** its detail system (crowns /
  antennas / signs) shares the placement RNG stream — gating detail there
  would shift lot layout.

## Evidence

- `tools/probe-scenery-styles.mjs` (untracked): **27/27** — section renders,
  band flips family + belt mix exact (forest conifer spec), `'none'` empties
  the roadside props (census 223 → 0), `'city'` refills them (223), elevation
  slice gates in/out, `elevOn` off drops the pair, normalize discipline
  (key order, edge swap, half-slice drop, cap 8, byte-stable), save→load
  round-trip, re-serialization byte-identical, empty list omits the key,
  zero page errors.
- `tools/_diag-scenery.mjs` (untracked diag): post-fix census — 10 chunks ×
  **0** children under a full-span forest band (was: seam chunk 21).
- Gates: `test-edit-step3` **13/0** (19-section rebase holds),
  `test-edit-step9` **29/0**, `test-edit-step30` **27/0** — all re-captured
  their evidence shots (editmode/s3-panels, s9-graphics, s30-road-textures).
- `npx tsc --noEmit`: clean (exit 0).

## Filed alongside

- `BACKLOG.md`: OPEN — road textures must react to rain/snow (material/shader
  switch or per-texture variant), rides the rain-rework batch.
