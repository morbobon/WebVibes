# Goal batch 7 — ground gap lifts the track + per-control-point Y

**Operator ask:** "Next fix the terrain being occluded by a white/grey layer
when below some level: @image-4.png — and this is related to the track I think
— the ground gap will incrementally occlude more of the terrain with the white
layer: so two issues here — the ground gap should elevate the track NOT lower
the terrain — and of course there shouldn't be a white layer. On that note I
want to be able to control the ground gap locally — I.e. for each spline
control point (like @image-5.png) ctrl+left click should move in the
Y-direction."

## Root cause (the white/grey layer)

The S19 grading pull (`gradedTerrainHeight`) dragged the near-road terrain
toward `plane − gap` — a trench that grew with the gap. The corridor sank
under the y = −1 skirt disc (main.ts, color 0x4d4839), which then sheeted over
it as the white/grey layer that "incrementally occlude[d] more of the terrain"
as the gap rose. The rework fixes both halves of the ask:

1. **The gap elevates the TRACK, not the terrain.** The pull is gone; the
   terrain sampler is gap-invariant (the gap-0 terrain holds at EVERY gap).
   The gap is now a road-rider lift: ribbon, rails, barrier walls, posts, edge
   strips, the viaduct deck + pillars and the vehicle/traffic/police seatings
   all read `getGroundGap()` and ride + gap while the ground stays natural.
2. **No white layer.** With the pull gone the corridor no longer trenches under
   the skirt disc, so the disc never sheets over the road. The probe asserts
   the corridor minimum stays above −1 m at gap 5 (min 0.49 m).

## What shipped

- **`src/world/fieldTerrain.ts`** — `gradedTerrainHeight` reduced to the plain
  S17 blend (`lerp(plane, h, flat²)`); the grading pull, `activeGap` and
  `setGradingGap`/`getGradingGap` deleted. `GRADING_MAX_GAP` kept — it now
  gates only the viaduct geometry (viaduct.ts), not the sampler.
- **`src/world/terrain.ts`** — call site + import updated.
- **`src/world/track.ts`** — `roadLift = getGroundGap()` rides the ribbon
  (pushFrame), rails, barrier walls, posts and edge strips. **Per-point Y:**
  `def.elevs` rides a Catmull-Rom spline in the curve's RAW-t domain (control
  point j at raw t = j/(n−1) open, j/n closed; each sample's raw t from
  `getUtoTmapping`), added ON TOP of the harmonics/climb field — the same
  "one field" invariant (ribbon, corridor plane and every heightAt consumer
  follow). Guarded: an absent / all-zero / length-mismatch list skips the
  block, so the spine stays byte-identical for docs without `elevs`.
- **`src/world/viaduct.ts`** — the deck (`pt`) and pillar shafts (`shaftTop`)
  ride the lifted frame; the shaft seats on the NATURAL ground, so the pillar
  length IS the clearance the gap opens. **Census fix (pre-existing):**
  `viaductCensus` now counts WITHIN-CHUNK gaps only — the per-chunk
  `nextPillar` reset makes a cross-boundary arc gap a chunking artifact, and
  the old pooled version let it slip under the seam filter at the 40 m knob
  (56 < 60), skewing the S19 spacing mean to 42.4 (it passed at the 24 m
  default only by luck: 40 ≥ 36). Evidence: HEAD with batch 7 stashed gives
  the identical 42.4, so the leg was always failing on the artifact.
- **`src/world/trackDef.ts` / `src/edit/mapDoc.ts`** — `track.elevs?: number[]`
  (one entry per control point); omit-when-empty serialize (`normalizeElevs`:
  absent / all-zero AFTER the r2 grain / length mismatch / non-finite → the key
  is omitted, save→load→save byte-stable) + a lenient parse (one corrupt list
  never kills the map).
- **`src/edit/nodeEditor.ts`** — the ctrl+left-click drag mode: screen dy
  scales to world metres at the node's camera distance (`worldPerPx`, the same
  perspective factor three's sizeAttenuation uses), writing
  `getPointElev`/`setPointElev` live during the drag; XZ never moves while
  vertical. The plain-left XZ plane drag is untouched.
- **`src/main.ts`** — `roadLift()` probe hook; `deckClearance` reads the LIFTED
  deck underside; `pointElevs`/`setPointElev` hooks; the nodeEditor wiring; the
  four `setGradingGap` mirrors removed.
- **`src/physics/vehicle.ts`** — the constructor / reset / placeAt seatings ride
  the lift (else the car spawns inside/below the lifted ribbon on any gap).
- **`src/ai/police.ts`** — the roadblock body + visual and the spike strip ride
  the lift. **Latent bug fixed:** the visual seated at a flat y=0, which buried
  it under the ribbon on any elevated sample — it now seats on the road surface
  (`s.elev + gap`).

## Evidence

- `gap4-viaduct.jpeg` — under the deck at gap 4, looking along the tangent:
  the lifted ribbon overhead, the pillar row receding, the NATURAL hills
  untouched below — no trench, no white sheet.
- `gap4-corridor.jpeg` / `gap0-corridor.jpeg` — the same high vantage at gap 4
  vs gap 0: the road rides slightly above the natural corridor while the
  terrain is identical (gap-invariant).

## Gates

- `tools/probe-ground-gap.mjs` (new): **26/26** — terrain gap-invariance (max
  dev 0.0e+0 m over gap 0→5), spine hash holds, corridor never sinks under the
  skirt disc, roadLift mirror, chassis rides the lifted ribbon, deck clearance
  Δ == gap Δ (4.00 m over a 4 m gap delta), per-point Y doc→spline→round-trip,
  real-mouse ctrl+drag vertical (XZ Δ 0.0000 m), normalizeElevs discipline.
- `tools/test-edit-step19.mjs` re-based (leg 2: the grading contract → terrain
  invariance + road lift): **15/15**.
- `tools/test-edit-step21.mjs` (real-mouse node-drag regression): **10/10**.
- `tools/probe-boot.mjs`: clean. `tools/probe-units.mjs city`: worst 15 ≤ 16.
- `tsc --noEmit`: clean.