# Goal batch 5 (2026-12-20) — road textures: mask/noise + a wider Variation

Operator brief: "btw the blending behaves weird when variation should allow much
higher values AND let's add the mask/noise feature from terrain."

## What changed

- **Variation ceiling widened 1 → 4.** The band-edge wobble amplitude is
  `variation × FULL band width`, so above 1 the edge wanders further than the
  band is wide — the "much higher values" the operator asked for. The doc's
  clamp moved with the slider (`normalizeRoadLayer` 0..4); existing 0..1 docs
  round-trip unchanged.
- **The terrain kit's noise mask rode over to the road layers.** Each road
  layer gained `Mask` (None / Noise), `Noise scale` (patch size, 0 ≈ 3 m …
  1 ≈ 30 m) and `Mask opacity` (alpha gain, 0 = masked out … 1 = full
  patchiness) — the same two-Octave Perlin recipe the terrain layers use
  (`smoothstep(0.38, 0.62, fbm) × opacity`). Hydrology is deliberately absent:
  a road ribbon has no sea-level datum.
- Packing mirrors the terrain kit: mask mode into `b.y`, scale/opacity into a
  new `uRoadLayerC` vec4 array. A uniform vec4 array binds **no texture unit**,
  so the 16-unit fragment budget is untouched (probe-units: wet road still 15).
- `roadUniforms()` readout grew the `c` array; step30's row-control contract
  extended to the mask trio.

## Verification

- `tools/probe-road-mask.mjs`: 9 passed, 0 failed — full-opacity snow reads
  bright with mask None (0.808 vs base 0.316) and is masked OUT at noise
  opacity 0 (0.314 ≈ base); the mask trio round-trips the doc and packs into
  `b.y=1` + `c=(0.5, 0.8)`; variation 4 rides doc + uniform; mask None
  restores; zero page errors.
- `test-edit-step30` 27/0 (road-texture gate, contract extended); `probe-units`
  city: worst fragment shader 15 ≤ 16.

## Evidence

- `evidence/editmode/s30-road-textures.jpeg` — the gate shot (road-texture rows
  now carry the mask trio).