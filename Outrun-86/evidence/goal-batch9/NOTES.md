# Goal batch 9 — road textures react to rain + snow; late-photo re-bake fix

**Operator ask:** "ensure that all road textures are reacting to rain and
snow somehow - be that by switching to another material/shader - or to
another variant of the same texture" (BACKLOG OPEN item) + the goal-session
report "road textures don't work well and don't show the current tracks
actual textures - e.g. open city and observe no textures".

## What shipped

### 1. Weather-reactive road surfaces (BACKLOG item, candidate shape (c))

A shader-side weather term on EVERY road material — base strip AND all
painted road layers at once, so a layer can never keep its dry look under a
downpour:

- `src/world/roadLayers.ts` — new shared `wx` uniform vec2 on
  `roadLayerUniforms` (x = rain, y = snow). Uniform vec2 = zero texture
  samplers, the 16-unit fragment budget is untouched.
- `src/world/weather.ts` — public `snowLevel` getter (the ramped snow
  intensity was private; rain already had `rainLevel`).
- `src/world/track.ts` — `injectRoadLayerShader` links `uRoadWeather` and
  appends two halves:
  - albedo (after the layer mix, `map_fragment`): rain multiplies diffuse
    toward a darker saturation-preserving wet read (×0.70 at full); snow
    packs 0.8 toward the snow tint.
  - roughness (after the layer roughness mix): rain glosses every road
    toward a 0.22 water film; snowfall roughens toward 0.93 packed snow.
    Lands before the wet kit's puddle damp, so puddles still scale the
    layer roughness downstream (the existing anchor-safe composition).
- `src/main.ts` — the frame loop writes
  `roadLayerUniforms.wx = (weather.rainLevel, weather.snowLevel)` next to
  the batch-8 `uWet` drive.

### 2. Late-photo re-bake fix ("open city and observe no textures")

The boot race caps `loadRoadSurfaceAssets` at 3 s. When the Poly Haven scan
lands LATER, `roadPhoto.gen++` only reached chunks built AFTER — meshes
built in the window kept the procedural bake forever. Worse, the boot track
IS city and `loadTrack` no-ops on a same-id spine, so starting a race on
city reused the stale meshes: exactly "open city and observe no textures".

- `roadMaterial` tags every bake: `userData.roadSurf / roadWidth / roadGen`.
- New exports: `roadPhotosSettled()`, `onRoadPhotosSettled(cb)` (fires on
  settle, or immediately when already settled), `rebindRoadMaterials(root)`
  — swaps every stale ribbon mesh onto the settled photo bake (per-mesh
  swap, one freshly-cached material per surface).
- `main.ts` registers the rebind right after the scene exists: no meshes
  exist that early, so the already-settled immediate fire is a no-op; the
  late fire is the re-bake.

## Evidence

- `road-dry.jpeg` / `road-rain.jpeg` / `road-snow.jpeg` — the same chase
  pose over the city ribbon (photo-baked wet strip, markings crisp): dry
  gray grain → rain visibly darker + glossier film with streaks → snow
  packs the ribbon white with flakes.
- `tools/_diag-roadphoto.mjs` (untracked throwaway, kept as the batch gate):
  throttles the asphalt_02 fetch 25 s so it lands AFTER the boot gate, then
  asserts: (1) title meshes procedural at the gate (the cap fired),
  (2) the SAME meshes photo-baked after the set lands (the rebind),
  (3) a fresh desert build carries the photo bake + dirt band procedural by
  design, (4) zero page/console errors. 5/5.

## Gates

- `tools/probe-units.mjs city` + `nordic`: worst 15 ≤ 16 (the weather term
  is a uniform vec2 — no samplers).
- `tools/probe-boot.mjs`: clean. `tsc --noEmit`: clean.
- `_diag-roadphoto`: 5/5 (above).
