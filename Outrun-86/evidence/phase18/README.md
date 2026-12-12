# Phase 18 evidence — "much more realistic and full alive"

Operator directive (2026-12-12): multilayered textures, SSAO (done, phase
15/16), environment mapping, dirt/weathering on all textures+models (perlin
noise, decals), fog, smoke, skid marks, haze, lens flares, ~100× vegetation,
much wider roads with opposing traffic, vastly improved cars, plus: all
tracks closed circuits and zone-varied terrain (forest → field → rock …).

## Cadence

- `before/` — six spawn-position screenshots of the phase-17 build
  (committed state `28c1e50`), taken deterministically: `loadTrack(id, true)`
  + `start('timeTrial')`, 4.2 s settle, no stepping. After-shots use the same
  procedure so camera positions match frame-for-frame.
- `after/` — filled per integration checkpoint (post-build probe server) and
  finalized at the phase-18 milestone commit. Pairs are posted to the
  conversation as they land.

## Batches (each audited before adoption)

| Batch | Scope | Audit |
|---|---|---|
| R | wider 4-lane roads, opposing traffic, closed circuits + seam surgery, derived lanes/markings | seam-angle table, soak 0/0 |
| G | vegetation ×100 (instanced, wind), zone-banded terrain, building/prop weathering | instance counts, draw audit |
| F | haze/fog, lens flare, skid marks, tire smoke/dust | GPU timer probe ≤ 8 ms band, draw audit |
| H | hero/cruiser cars: paint clearcoat + env, glass, rims, animation, PMREM feed | before/after shots |
| music | extended O//86 theme + Magical Sound Shower cover, M hotkey + pause-menu row | tsc/build, ear gate #7 |

House rules kept throughout: bloom threshold 1.0 pinned, draw calls ≤ 2000,
zero per-frame allocations, strict TS, `userData.shared` on shared assets,
≤ 25 MB first load, no way to reach a track edge.
