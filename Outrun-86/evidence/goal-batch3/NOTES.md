# Goal batch 3 (2026-12-20) — edit-mode texture bands speak percent

Operator brief: "Change meters (m) to percentages (0...100) both for textures on
both tracks (Start/end) (and terrain) — so for example (0-50%) is the first half
of the track, 25%-75% is the middle 50% … and similarly for elevation for
textures: 'Band low/high' regardless of the elevation is just 0...100% lowest
to highest."

## What changed

- **ROAD TEXTURES** (TRACK panel): the `Start` / `End` rows now read and write
  **percent of the spine length** (0% = spine start, 100% = spine end). The doc
  still stores arc-length metres — the conversion is UI-only, so saves stay
  byte-stable.
- **TEXTURES** (TERRAIN panel): the `Band low` / `Band high` rows now read and
  write **percent of the ground elevation range** (0% = lowest terrain, 100% =
  highest terrain around the track). The doc still stores metres above datum.
- New `BandCtx { spineLength, elevLo, elevHi }` rides the `MapView`; main's
  `bandCtxNow()` samples a coarse grid (centre + both corridor shoulders, ~48
  spine strides) of the terrain height — the same world-Y axis the terrain
  shader's band blend compares against — for the elevation range.
- `pctOf` / `unitsOf` (editPanels.ts) do the round trip; a typed percent
  survives the doc's 2-decimal metre grain unchanged.
- **Flat-track floor:** a ~1 m terrain span (city) mapped the metre-scale seeded
  bands (−50..60) to −4914%/5897%. `bandCtxNow` now floors the span to a
  130 m window centred on the terrain midpoint, so band percentages stay
  readable on every track; elevation-varying tracks (span > 130 m) keep the true
  lowest-to-highest terrain.

## Verification

- `tools/probe-pct-bands.mjs`: 8 passed, 0 failed — labels read "Band low %"/
  "Start %"; road 50%→1161.7 m & 75%→1742.6 m of the 2323 m city spine; terrain
  0%/100%→range lo/hi; UI echoes the typed percent; zero page errors.
- Gate suites: `test-edit-step24` 22/0, `test-edit-step30` 27/0 (its UI-commit
  leg re-based to the percent contract: a 50% sHigh commit lands half the spine
  in metres), `test-edit-step41` 8/0.

## Evidence

- `pct-bands-terrain.jpeg` — TEXTURES rows: Band low/high % (11/96, 34/80 on the
  floored city window).
- `pct-bands-road.jpeg` — ROAD TEXTURES rows: Start %/End % (0/6 — the default
  150 m band is ~6% of the 2323 m spine).
- `evidence/editmode/s24-texture-layers.jpeg`, `s30-road-textures.jpeg`,
  `s41-terrain-textures.jpeg` — gate refresh (percent rows).
