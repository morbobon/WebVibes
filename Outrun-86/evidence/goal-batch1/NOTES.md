# Goal batch 1 (2026-12-20) — headlights bloom-only, spawn pile-up, play track

Operator brief (four items in one message): the ULTRA geometric light cones and
the real traffic lights (they read as opposing drivers switching lamps on at
close range); cars spawning in the same place and jumping around (race +
traffic); PLAY TRACK downloading the map for no reason + taking forever +
losing the city buildings; and the blob-trees replacement (verified here, see
veg-batch2).

## 1. Headlights — bloom-only emissive

- Retired: the additive beam-cone instanced mesh + anchor buffer (traffic.ts)
  and main's six-nearest spot pool (ultraBeams/spotPool/setUltraSpots).
  `ultraFx()` now carries only `shadowRadius` + `cloudMode`.
- Kept: hero + per-rival SpotLights (mood-gated for the whole fleet, no
  pop-in) — the cones the operator saw were the CIVVY pool + beam geometry.
- New read: the shared civvy head-lens material swaps emissive with the mood
  gate — `HEAD_LENS_ON = 1.5` (past the pinned 1.0 UnrealBloom threshold,
  luminance-based) / `HEAD_LENS_OFF = 0.7`. The old tails claimed a 1.02
  bloom; red's luminance is ≈0.23, so nothing ever bloomed — the lens lift is
  the first value on the shared material that actually crosses 1.0.
- Probe legs A: `ultraFx` has no poolSize/beamsOn keys; zero additive
  ConeGeometry instanced meshes in the scene at ULTRA; title fleet lens 1.5
  (sunset gate open), edit fleet lens 0.7 (lights off).

## 2. Spawn pile-up — staggered grid + keep-clear spawn pattern

Root causes (measured, `tools/probe-minimal-diag.mjs`):
- Rival grid: evenly-spread laterals shrank below the 1.9 m shell width on
  narrow roads (metropol step 0.55 m) and parked slots exactly on the
  same-way civvy lane centre (minimal −3.0 == lane −3.0).
- Civvy spawn: the start-line keep-clear reflection (d → ±(70+|d|)) landed
  reflected civvies INSIDE the resident band 70-140 m out — pairs at 0.2 m
  (probe pairs 2-4 and 38-40 on minimal, both same lane).

Fixes:
- `RivalFleet.reset`: candidate laterals scored by clearance to the nearest
  same-way lane centre; row 0 fills with ≥2.5 m separation; overflow rows
  stagger 9 m BEHIND the line. Player keeps the centre line.
- `TrafficFleet` spawn: greedy per-lane placement — desired arc first
  (reflected outside the ±70 m keep-clear window), then ±9 m steps until the
  arc is window-free AND ≥10 m from every placed same-lane civvy (the
  recycle occupancy-guard pattern, applied at spawn).

Probe leg B (min pairwise XZ distance over 6 s of race, shell 1.9 m):
minimal 4.73 m · metropol 2.45 m · city 3.25 m.

## 3. PLAY TRACK — persist-only, no rebuild, buildings ride

- `saveCurrentMap` split: the Blob+anchor download stays on the SAVE button;
  the new `persistCurrentMap` (store + register + undo snapshot) is what PLAY
  TRACK calls. Probe leg C: download spy at 0 clicks.
- The editor spine IS the doc's geometry (applyTrackPoints re-splines on
  every drag commit) — PLAY TRACK no longer re-keys the spine through a full
  `loadTrack` rebuild for an identical ribbon; the session doc rides into the
  race via `pendingRaceDoc` (mood + world applied by runMode). Entry: 31 ms
  (was a multi-second world rebuild + a wasted edit-fleet spawn).
- Buildings: the old path rebuilt the world from the doc-derived def whose id
  is `custom:<slug>` — the city prop dispatch keys on `def.id === 'city'`, so
  every building vanished ("only trees"). Keeping the live spine keeps the id;
  probe leg C: spine id `city`, 111 city prop instanced meshes in the race
  world.

## 4. Blob-trees — verified assets + late-arrival guard

See `evidence/veg-batch2/NOTES.md`: the scatter already resolves from
veg-bank.glb (20 variant nodes, 18 textured materials); this batch adds the
one-shot re-stream for the case where the bank misses the 3.5 s boot cap.

## Gate runs

`tools/probe-goal-batch1.mjs`: 15 passed, 0 failed (dev :5199, SwiftShader).
Gate suites (smoke-boot, step24/30/34/35/39/40/41) + probe-units per track:
see the commit message / evidence refresh batch.
