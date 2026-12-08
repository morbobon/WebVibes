# Rally Legends

A realistic 3D rally racing game that runs entirely in the browser — built with plain
HTML, CSS and JavaScript (Three.js r128 from CDN). No build step, no bundler, no
external assets: every mesh, texture and sound is generated procedurally at runtime.

---

## Running the game

Serve the folder with any static file server and open `index.html`:

```bash
# any of these work
python -m http.server 8080
npx serve .
```

Then visit `http://localhost:8080`. (Because there are no ES modules or fetch calls,
opening `index.html` directly from disk also works in most browsers.)

**Requirements:** a browser with WebGL and Web Audio. Internet access is needed on
first load only for the Three.js CDN script.

## Controls

| Key | Action |
|-----|--------|
| `W` / `↑` | Throttle |
| `S` / `↓` | Brake / reverse |
| `A` `D` / `←` `→` | Steer |
| `Space` / `Shift` | Handbrake (drift) |
| `C` | Cycle camera (chase → far chase → hood) |
| `R` | Reset car to track |
| `P` / `Esc` | Pause |
| `M` | Mute |

## Features

- **3 stages**, each procedurally generated from a seeded parametric spline:
  - **Finland — Jyväskylä · gravel forest** (grip 1.00, difficulty ★★)
  - **Sweden — Torsby · packed snow** (grip 0.72, difficulty ★★★, falling snow)
  - **Spain — Salou · mountain asphalt** (grip 1.12, difficulty ★★, big elevation changes)
- **3 cars** with distinct handling profiles: Peugeot 206 WRC (2000), Citroën C4 WRC
  (2008), Ford Fiesta WRC (2018). AI opponents get randomized liveries and slight
  stat variations.
- **Arcade-sim vehicle physics** — longitudinal/lateral velocity split, grip limits,
  handbrake drifts, self-aligning torque, 6-speed gearbox with RPM, per-stage surface
  grip, off-road penalties.
- **Fully synthesized audio** (Web Audio API, zero samples): layered engine
  oscillators with gear changes, tire screech, gravel rumble, snow slurry, wind,
  impact thuds.
- **Procedural visuals**: displaced and vertex-colored terrain and road ribbon with
  crown, both tiled with generated albedo/normal/roughness detail textures (per
  surface: gravel, snow, asphalt), theme-specific decorations (pines, snow pines,
  cacti, rocks, hay bales,
  tents), start gantry with banners, chevron signs, tire stacks, distant mountains,
  gradient sky shader, sun and cloud sprites, per-theme fog.
- **Effects**: per-stage dust/spray particle pools (color and size), snowfall,
  contact shadows, brake lights, camera shake, speed-linked FOV, crash and finish
  flashes.
- **Full race flow**: stage select → car select → lap count → 3-2-1-GO countdown →
  live HUD (speed, gear, position, lap, time, minimap, surface) → wrong-way warning →
  finish results table with your position highlighted.

---

## Architecture

### Design principles

1. **No build step.** Each module is a classic script loaded by `index.html` in
   dependency order. Every module is an IIFE that attaches its public API to
   `window` (`TRACKS`, `buildTrack`, `CarPhysics`, `CARS`, `buildCar`, `drawCarIcon`,
   `RallyAudio`, `AIDriver`).
2. **Everything is procedural.** No image, audio, or model files. Textures are drawn
   to `<canvas>` elements, sounds are synthesized from oscillators and noise buffers,
   geometry is generated from math. The only network dependency is Three.js itself.
3. **Data-driven stages and cars.** Tracks and cars are plain config objects, and
   the builders consume them — adding a stage or car means adding one object literal.

### File map

```
index.html        Page shell: menus (stage/car/pause/finish), HUD, CSS, script tags
js/audio.js       RallyAudio — Web Audio synthesis engine
js/textures.js    TEX — cached, tileable procedural albedo/normal/roughness maps
js/cars.js        CARS specs, buildCar() procedural car meshes, drawCarIcon() menu art
js/tracks.js      TRACKS configs, buildTrack() — spline, road, terrain, decorations, colliders
js/physics.js     CarPhysics — arcade-sim vehicle model, wrapAngle helper
js/ai.js          AIDriver — opponent driving logic
js/main.js        Orchestrator: state machine, world lifecycle, camera, HUD, particles,
                  menus, race logic, main loop
```

### Module responsibilities

**`tracks.js`** — the largest module. Given a track config, it:

- generates a closed, non-self-intersecting centerline from polar harmonics plus
  seeded Gaussian features (this guarantee matters: self-intersecting ribbons look
  broken and confuse the AI);
- resamples it into `N` points with arc-length spacing `ds`, storing position
  (`px/py/pz`), tangent (`tx/tz`), side vector (`sx/sz`), signed curvature, and a
  per-point `maxSpeed` derived from curvature and lateral grip (pre-braking one
  point at a time so braking zones ramp realistically);
- builds the road ribbon with a raised crown and an anti-z-fighting depression in
  the terrain underneath, plus edge lines;
- displaces a 1400×1400 terrain grid, colors it per theme with vertices, and blends
  it back up to road level near the ribbon;
- scatters theme decorations as instanced/merged meshes, registers static colliders
  in a spatial hash grid (`queryColliders(x, z, r)`), builds the skydome shader,
  sun, clouds, lights, and fog, and exports minimap points.

Public API: `buildTrack(scene, cfg)` returns a track object with
`N, ds, length, hw, px/py/pz, tx/tz, minimap, heightAt(x,z), queryNearest(x,z),
queryColliders(x,z,r), sun, sunDir, headingAt(i)`, and more.

**`physics.js`** — `CarPhysics(spec)` integrates one car per substep:

- splits velocity into longitudinal and lateral components in the car coordinate frame;
- engine force decays with speed; brakes, drag, and rolling resistance subtract;
  off-road adds extra drag and a grip multiplier;
- lateral velocity decays according to available grip (grip-circle approximation);
  the handbrake drastically reduces grip to induce drifts;
- yaw follows the bicycle-model target with lag, plus a self-aligning torque that
  pulls the nose toward the velocity vector at speed;
- exposes telemetry to the rest of the game: `speed()`, `rpm01`, `gear` (6 forward
  gears, reverse, neutral), `slip`, `latG`, `accelLong`, `wheelSpin`, `offroad`,
  plus `trackIdx` and `progress`, which the orchestrator maintains for the AI.

**`tracks.js` ↔ `ai.js` contract:** the orchestrator must keep `phys.trackIdx` and
`phys.progress` up to date every substep — the AI reads them directly.

**`ai.js`** — `AIDriver(track, skill, seed)` returns
`{throttle, brake, steer, handbrake, _reset}` each tick. It looks ahead along the
spline proportionally to speed, steers toward an offset racing line (shifting to
avoid the car ahead), brakes toward the minimum `maxSpeed` in the upcoming scan
window, applies per-driver personality pace noise and a rubber-band factor computed
from `phys.progress` differences, and flags `_reset` when stuck or far off course
so the orchestrator can respawn it.

**`cars.js`** — car specs (`stats`, `dims`, `colors`, `agility`) and `buildCar()`,
which assembles a detailed WRC-style mesh (body, flares, wing, wheels with rims,
spokes, and brake discs, lights, exhaust, mirrors, antenna), oriented **toward +X**
in model space. The orchestrator places it in the world with
`rotation.y = heading − π/2`.

**`audio.js`** — `RallyAudio` lazily builds the AudioContext on the first user
gesture (`init()`): three detuned engine oscillators pass through a load-dependent
filter with LFO wobble, plus looping noise channels for screech (bandpass), rumble
(lowpass), wind, and snow slurry. One-shot methods: `thud`, `gearPop`, `beep`,
`countdown`. All setters guard against non-finite values, so physics glitches can
never bring down the audio graph (or the game loop).

**`main.js`** — the orchestrator, and the only module that touches the DOM game
state. Responsibilities:

- **State machine:** `menu → countdown → racing → finished`, with `paused` layered on
  top (Esc/P, auto-pause when the tab is hidden).
- **World lifecycle:** `buildWorld()` destroys the previous scene (shared textures
  are excluded from disposal), builds the track + 6 cars + particle pools, resets
  grid positions, and starts the countdown.
- **Simulation:** fixed-substep physics (2× per frame), per-car surface queries,
  car-to-car impulse collisions, static collider collisions with bounce, soft
  430 m world boundaries, and continuous track-progress bookkeeping
  (`traveled`, lap, best lap, wrong-way timer).
- **Race measurement:** laps are counted by continuous spline distance traveled
  (`traveled − startIdx`) / `N`, so backing up over the start line can't cheat a
  lap, and the grid is placed about 10 segments before the line (rolling start).
- **Rendering:** chase/far/hood cameras with smoothing, speed FOV, and impact
  shake; car visual sync (steer angle, wheel spin, body roll and pitch, brake
  lights, contact shadows); dust/spray particle emission keyed to slip and
  off-road; snowfall; HUD and canvas minimap updates.
- **UI:** menu construction (stage cards with procedurally drawn track icons, car
  cards with drawn car icons, stat bars), lap selection, results table, flashes.

### Testing

The game has been smoke-tested end-to-end with headless Chrome: a local static
server and an auto-clicking test page drive the full menu → race flow, while
`--headless=new --virtual-time-budget=… --dump-dom --enable-logging=stderr`
captures console output; the assertion is zero console errors. All seven JS files
pass `node --check`.

---

## Visual realism — proposals & plan

Current look reads "cartoon" for three reasons: every surface is a single flat
`MeshStandardMaterial` color (no textures at all), vegetation/rocks are uniform
instanced primitives, and lighting has one static shadow map with no occlusion,
no water and no real reflections. The plan below keeps the project's hard
constraints — **no build step, no external assets, everything procedural** — so
every texture and model stays generated at runtime on `<canvas>` / in math.

### Phase 1 — Procedural surface textures (biggest single win)

**Status: implemented** — see `js/textures.js`. Deviations from the original
sketch: textures are cached per *surface type* (gravel / snow / asphalt /
terrain) rather than per theme, so they're generated once per page load and
shared across stage rebuilds; terrain vertex colors still carry all theme hue
logic, the texture is a near-neutral detail modulator.

Replace flat vertex colors with a generated tiling albedo + normal + roughness
set per material. A small shared `makeNoiseTexture()` helper (value-noise fBm
written into a `THREE.CanvasTexture`, 256×256, tileable by construction) feeds
theme variants:

| Surface | Albedo | Normal/roughness | Where |
|---|---|---|---|
| Gravel | brown fBm + sparse darker pebble specks | high roughness, strong normal | road ribbon |
| Asphalt | dark grey fBm, faint tire-polish streaks along wheel tracks, crack decals | low-medium roughness with streak variation | road ribbon |
| Snow | white-blue fBm, wind-drift streaks | low roughness in drifts (subtle sheen) | road ribbon |
| Terrain | grass/dirt/rock fBm blended by slope & height instead of 3 flat colors | medium roughness, soft normal | terrain mesh |
| Roadside | shoulder color already blended per-vertex — keep, but modulate with texture | — | edge rings |

Implementation notes:

- `tracks.js:334-395` (road ribbon): add a UV attribute (`u = i/N * length/tile`,
  `v = ring position`) so textures tile along the stage; switch
  `MeshStandardMaterial({vertexColors:true})` to `map + normalMap +
  roughnessMap`, keeping vertex colors as a tint so edge rings still work.
- `tracks.js:397-429` (terrain): raise `tSeg` from 160 → 256 (65k verts is
  fine), add UVs scaled to world space (e.g. `/12`), texture the terrain and
  keep slope-based rock blending (`tracks.js:416-419`) as a tint multiplier.
- Wet/dry variation: per-theme `roughnessMap` contrast; on snow, add faint
  icy patches (low roughness) so headlights/reflections pop.
- All textures cached once per theme (regenerated only in `buildWorld`), and
  registered in the `disposeScene` exclusion list (`main.js:189-203`) if shared
  across rebuilds.

### Phase 2 — Terrain & vegetation variation

**Status: implemented** — see `terrainH()`, the lake block, `rockGeo()`,
`pineGeos(v)`, `bladePlane()` and the water/tuft passes in `js/tracks.js`, plus
`TEX.water()` / `TEX.grass()` in `js/textures.js`. Deviations from the sketch:
lakes are carved by a smoothstep basin (`lakeDip`) instead of a Gaussian, and
the water disc sits at the minimum of 10 rim samples (`lakeWaterY`) so it can
never spill; Finland gets 2 lakes, Spain 1, Sweden none. The sparkle is one
water fBm set animated via `normalMap.offset` in the frame loop (`main.js`)
rather than two opposing scrolls. Pines use 3 seeded silhouette variants split
across three `InstancedMesh` groups; rocks are noise-displaced
dodecahedra; grass tufts are crossed alpha-cut planes; per-instance color
jitter rides on `instFrom(..., jit)` via `setColorAt` (verified safe without
`vertexColors` in the bundled r128). `scatter()` grew a `cluster` mode: noise
groves/clearings plus a density fall-off near the road ("cut corridor").

**Terrain shaping** (`baseH` at `tracks.js:319`):

- Add 2–3 octaves of seeded value noise (fBm) on top of the current sine
  sum — sines alone produce a visible "swoopy" regularity. Noise keeps the
  road-blend guarantee because `heightAt()` still lerps toward road elevation.
- Rocky outcrops: a third high-frequency octave masked by a low-frequency
  noise field, so cliffs appear in patches rather than everywhere.

**Lakes / water** (new, per-track config flag `theme.lake`):

- Carve 1–2 basins: subtract a seeded Gaussian depression from `baseH()` at
  positions sampled *away* from the centerline (reuse `queryNearest` to
  reject candidates closer than `hw + 60`).
- Water surface: a disc mesh per basin at basin-rim height minus a small
  depth, `MeshStandardMaterial` with `envMap` (the existing sky envMap,
  upgraded — see Phase 4), low roughness, `transparent`, plus a cheap
  animated normal scroll (two noise `CanvasTexture`s scrolled in opposite
  directions via `map.offset`) for sparkle.
- Shoreline: blend a wet-sand/dirt ring into terrain vertex color by
  distance-to-basin; reed/grass tuft instances at the rim.
- Keep `heightAt()` sane near lakes so the road never dips under water.

**Terrain & trees**:

- More believable pines: 3–4 foliage cones with jittered radii/heights,
  slight trunk taper curve, 2–3 shape variants chosen per instance group
  (separate `InstancedMesh` per variant).
- Per-instance color jitter: `InstancedMesh.setColorAt()` with hue/lightness
  ±8% so a forest doesn't read as one stamp.
- Cluster instead of uniform scatter: modulate acceptance in `scatter()` by a
  noise field so trees form groves and clearings; density falls off near the
  road for a "cut corridor" look rallies actually have.
- Add low-poly bushes, ferns and grass-tuft billboards (crossed planes with
  alpha-cut canvas texture) in the clearing areas — cheap, huge realism win.
- Rocks: displace `DodecahedronGeometry` vertices with noise instead of
  relying on flat shading alone; per-instance color jitter as well.

### Phase 3 — Lighting & shadows

**Status: implemented** — notes and deviations:

- Fixed a latent bug: `sun.position` was never set, so the key light pointed
  straight down from the default (0,1,0) and, with `shadow.camera.near = 30`,
  the whole shadow frustum was clipped — effectively **no shadows rendered
  at all**. The sun now sits along `theme.sunDir` and follows the player each
  frame, quantized to the 0.078 m shadow texel (160 m / 2048) to avoid shimmer.
- Two-tier shadows: sun = 2048² over ±80 m (crisp, follows) plus a cool fill
  from the opposite azimuth (`hemiSky` lerped 30% to white, intensity 0.22)
  casting a wide, soft 1024² / ±240 m map for mid-field. The fill doubles as
  the "subtle blue fill" item; the hemisphere light was already theme-driven,
  so it was left unchanged.
- SSAO via the r128 non-module example scripts, loaded from **unpkg**
  (`three@0.128.0`) — cdnjs only hosts the core build, not examples.
  `EffectComposer.js` must load before `ShaderPass.js`/`SSAOPass.js` (they
  extend `THREE.Pass` at parse time). Chain: `SSAOPass` (renders its own
  beauty pass — no `RenderPass` needed) → `ShaderPass(GammaCorrectionShader)`
  (composer RTs are linear, so an explicit sRGB encode is required). Any
  script failure or thrown setup error falls back to direct rendering.
- SSAO params rescaled for the 0.3–2600 m camera: r128 normalizes
  `minDistance`/`maxDistance` by (far−near), so the demo defaults
  (0.005/0.1 ≈ 13–260 m) are useless at rally scale — uses 0.00004/0.0008
  (≈10 cm–2 m) with `kernelRadius` 0.9 m. Kernel stays at 32: r128 bakes
  `KERNEL_SIZE` into the shader defines at construction.
- Contact shadows tightened (steeper falloff, 2.05×4.2 m, opacity 0.5).
  "Align to suspension" is N/A — the arcade physics has no vertical axis
  (cars are glued to `groundY`), so there is no air state to fade.
- Cost note: SSAO adds one extra full scene render (beauty) plus a normals
  override pass, on top of the two shadow-map passes.

- **Shadow camera follow**: sun shadow box is a fixed ±80 m at the origin
  (`tracks.js:693-701`). Snap `sun.position`/`sun.target` to the player in
  `main.js` each frame (quantize to shadow-texel size to avoid shimmer) so
  shadows are crisp near the car instead of blurry everywhere.
- **Two-tier shadows**: keep the 2048² directional map for near field, add a
  second larger, blurrier map (or `VSMShadowMap`) for mid-field.
- **Contact shadows** already exist (`makeContactShadow`) — tighten opacity
  under the wheels and align to suspension.
- **Ambient occlusion — SSAO**: r128 ships `EffectComposer`, `SSAOPass` and
  `RenderPass` as non-module examples scripts on the same CDN; add them to
  `index.html` and render via the composer in `main.js:1051`. Fallback: if the
  scripts fail to load, keep the plain renderer (wrap in try/catch, matching
  the project's zero-dependency-failure philosophy).
- Warm the hemisphere light per theme toward the sky/ground bounce colors
  already in config; add a very subtle blue-ish fill from the opposite
  azimuth.

### Phase 4 — Reflections & sky

**Status: implemented** — notes and deviations:

- `scene.environment` is now a PMREM capture (`makeSkyEnvironment()` in
  `main.js`): a 50 m dome sharing the real theme `skyMat`, plus clones of the
  sun and cloud sprites at 44–46 m with angular sizes preserved, run through
  `PMREMGenerator.fromScene`. Cars, water and every PBR material reflect the
  actual sky/horizon per theme. The painted 256×128 gradient remains as a
  fallback if `PMREMGenerator` is missing or the capture throws; the render
  target is disposed on world rebuild. Dark skies skip the capture entirely
  (`skyTooDark()` luminance gate → `scene.environment = null` at night): dark
  half-float captures poison the PMREM chain on some GPUs (see the
  Night-black bug below).
- Sky shader: new `splitColor` uniform (horizonColor lerped 50% toward
  skySun) drives a sun-azimuth warm/cool horizon split, plus a sun-direction
  haze band (`pow(s,5) * band * 0.10`, band peaked at the horizon). Sun sprite
  halo softened (mid stop alpha 0.55 → 0.38, tighter core).
- Car paint: body/roof roughness 0.32 → 0.22/0.24, metalness 0.55 → 0.6, and
  a shared procedural orange-peel normal map (`TEX.orangePeel()` — 128² fBm
  heightfield → tangent-space normals, RepeatWrapping, `__shared`) at
  normalScale ≈ 0.17; glass `envMapIntensity` 1.6 → 2.1 for the thin-film
  tint feel.
- Skipped (optional per plan): water fresnel via `onBeforeCompile` — the PMREM
  env map already gives grazing-angle sky reflection on lake water.

- Replace the hand-painted 256×128 envMap (`main.js:20-34`) with one rendered
  from the actual sky shader + sun + cloud sprites via `PMREMGenerator` (or a
  one-time cubecamera pass), so cars reflect the real sky and horizon instead
  of a painted gradient. Cars then pick up believable sky/ground contrast for
  free (`envMapIntensity` already set in `cars.js:75-93`).
- Water reflections (Phase 2 lakes): envMap reflection is enough at this
  scale; optionally add a fresnel term via `onBeforeCompile` so grazing angles
  mirror the sky and steep angles show depth color.
- Sky polish: add a subtle sun-direction haze band and horizon warm/cool
  split per theme; keep the existing sprite sun but soften its halo.
- Car paint: fake a clearcoat feel by lowering body-panel roughness and
  adding a faint normal-map orange-peel; give glass a thin-film tint via an
  `envMapIntensity` bump.

### Phase 5 — Post & atmosphere (optional, last)

**Status: implemented** — notes and deviations:

- `RallyGradeShader` (main.js) is appended after `GammaCorrectionShader`, so
  the grade works on perceptual sRGB values: radial vignette (smoothstep
  falloff, ~0.34 darkening at the corners), +6% saturation, +3% contrast
  around mid-grey and a hairline warm tint, clamped on write. No LUT assets.
  It only runs when the composer chain is available; the no-composer
  fallback path is unchanged.
- Skipped per plan: heat shimmer over Spanish asphalt ("likely skip") and
  god rays (out of scope).

- Cheap vignette + slight color grade via a fullscreen quad in the composer
  chain (no LUT assets — grade in shader).
- Heat shimmer over asphalt (Spain) as a scrolling refraction offset on the
  road material only near the horizon — optional, likely skip.
- God-ray-ish light shafts are out of scope; fog + sky tuning is enough.

### Time-of-day presets (added post-Phase 5)

**Status: implemented** — notes:

- `TOD` presets (dawn / day / sunset / night) + `applyTimeOfDay(theme, name)`
  in `tracks.js`: returns a copy of the theme with sky, sun, hemisphere, fog
  and exposure overridden. Each stage's own sun *azimuth* is preserved; the
  elevation comes from the preset (dawn 8°, sunset 12°, day 55°, night is a
  35° "moon"). Terrain/decor colours stay stage-specific.
- Selector lives on the car-select screen ("Time of day" row, same button
  pattern as laps); **sunset is the default**. The choice persists across
  restart/retry and is applied via `withTOD()` inside `startBuild()`.
- Adaptive extras: the sun/moon sprite tints by `skySun` per preset; cloud
  sprites tint by a `skyTop → skySun` lerp (0.4) so night gets dark
  moonlit clouds; the fill light intensity now scales with
  `hemiIntensity × 0.3` instead of a fixed 0.22 so night stays dim.
- Headlight/taillight emissive boost at night: shipped with the car visual
  upgrade (see below).

### Car visual upgrade (post-TOD)

**Status: implemented** — notes:

- `js/cars.js`: wheels gained sidewall rings (lighter rubber torus on both
  faces), rim centre caps and accent-coloured brake calipers. Calipers are
  children of the wheel group (so they steer with the knuckle) but are
  counter-rotated in `syncCars` so they never spin with the wheel.
- Body detail: flat underbody plate (hides the hollow silhouette from low
  chase angles), hood scoop, front tow hook, rear-wing end plates.
- Head/tail lighting: additive glow sprites on the headlight lenses (shared
  cached radial canvas texture, `__shared`); cars now export `lightMat` and
  `glowMat`. `buildWorld` scales emissive + glow by time of day — day
  0.55/0.10, dawn & sunset 1.1/0.38, night 2.6/0.75 — and the taillight
  baseline (`c.tailBase`) feeds the existing brake-flash logic in `syncCars`,
  so night running lights stay lit without changing the brake pop.
- Fixed a z-fighting bug: the greenhouse extrude was added to the body twice.
- Menu icons picked up a headlight glint and rim centre dots to match.

### City stage, weather & vegetation overhaul (post-car-upgrade)

**Status: implemented** — headless suite extended and green. Notes:

- **Porto Vela — harbour-city street circuit** (`TRACKS[3]`, asphalt, grip
  1.05, difficulty 3, R 215 with 5 harmonics + 2 features). Metropol-style
  environment:
  - street-wall blocks flanking the circuit (tangent-aligned, 35% gaps,
    colliders), heights 8–48 m with occasional setbacks;
  - distant skyscraper skyline: 96 towers on a 380–580 m ring, 31–221 m
    tall, 34% get setback tiers and 30% antennas — they read as hazy
    silhouettes inside the stage's `fogFar: 620`;
  - shared `buildingTexture()` facade + lit-window emissive map;
    `buildingMat.emissiveIntensity` ramps at night (0.9) / dusk (0.35) via
    `todLights`;
  - street lamps every ~17 m alternating sides (merged pole geometry +
    emissive head, `lampMat` ramps night 1.7 / dusk 0.8);
  - street trees (`cityTreeGeos`) along the sidewalks; mountains and hay
    bales are skipped on the city stage.
- **Roadside bollards on every stage** (spacing 11 m, city 7 m) — instanced
  tapered posts with a striped canvas texture, sunk 4 cm into the terrain.
- **Vegetation realism**:
  - pines now come in 5 shape variants (tier count / radius / lean); 16% of
    trees get a "tall" class (narrower, 40–75% taller); all trunks sink
    6 cm so bases never float;
  - Finland mixes ~870 birches (`birchGeos`, pale trunks) into 6200 pines;
  - Spain's olives got a silvery 3-blob canopy; cacti 550 → 700;
  - density pass: Finland 6200 / Sweden 5600 / Spain 4000 trees, tufts
    4200 → 5600, bushes → 2400 (per-theme overrides: city 700/350).
- **Weather system** ("Weather" row: Auto / Clear / Rain / Snow):
  - natural weather per stage (snow stages → snow, else clear); Auto keeps
    it; grip multiplies through `surfaceFor`: rain ×0.8, forced snow on a
    non-snow stage ×0.65;
  - rain: wet road material per surface (asphalt `0x7c8894` glossy, snow
    surface `0xb9c6d4`, gravel `0x6e6355`, damped normal scale), fog
    desaturated toward `0x626b74`, plus a `Rainfall` streak-particle system
    (1400 drops, wind drift, camera-following wrap);
  - snow on non-snow stages: white road (`0xdde5ee`) and a spawned
    `Snowfall(650)`; Clear hides snowfall.
- **Sun-height slider** ("Sun height" row, 2–24°): sunset-only — moving it
  auto-switches the TOD to sunset and feeds an elevation override into
  `applyTimeOfDay` (3° drops `sunDir.y` from 0.208 to 0.052), pairing with
  the low-sun warm horizon blend for red/pink skies.
- **Night sky**: additive star dome (850 points, `starTexture`, no size
  attenuation) + moon sprite (`moonTexture`) at `sunDir × 1150`; opacities
  come from the TOD presets (`starOpacity`/`moonOpacity`: night 0.95/1,
  sunset 0.18/0.35, dawn 0.06/0.1); the sun sprite hides at night.
- **Headlight cones**: per-car additive open-cone meshes (`coneMat`, 6.2 m,
  slight downward tilt) excluded from the shadow traverse; opacity driven by
  `todLights` (night 0.085, dusk/dawn 0.12, day 0).
- **Roads**: darker asphalt base, white edge-stripe ribbons on asphalt
  stages (2 per stage, `polygonOffset`), wider gravel-shoulder blend;
  `buildTrack` now exports `roadMat` and `stripes` (wet-road hook).
- Tests: stripe counts per surface, bollard counts, city-only
  `buildingMat`/`lampMat`, `coneMat` exports, night stars/moon vs day, and
  the sunset elevation override are all asserted — `node tests/headless_build.js`
  is green; build times Finland 2.25 s / Sweden 1.73 s / Spain 1.89 s /
  Porto Vela 1.18 s.

### Realism pass — night fix, real headlights & a 10× world (post-city)

- **Night fog bug (root cause)**: the `day` and `night` TOD presets were
  missing `fogColor`, so `THREE.Fog(undefined)` fell back to white — distant
  terrain/mountains blew out white at night while dark asphalt stayed black.
  All four presets now define fog colours (night `0x141c2e`, day `0xc9dcee`)
  and night is darker: sun `0x8fa8d8` @ 0.42, hemi 0.34, exposure 1.12,
  fogFar 460; fogFar raised elsewhere (day 700 / sunset 620 / dawn 520) so
  ridgelines read through haze instead of vanishing.
- **Mountains**: 26 plain cones replaced by 30 displaced-ridge meshes —
  `ConeGeometry(1,1,11,5)` with radial noise displacement (apex untouched),
  vertex-coloured rock darkening toward the base, snow caps above a
  per-variant snowline with jitter; 3 geometry variants ringed at 520–690 m.
- **Real headlights at night**: per-car fake additive light cones deleted;
  each car now carries 2 `SpotLight`s (night 2.4, dusk/dawn 1.0, day 0)
  aimed 30 m ahead with tuned spread/penumbra. The player's pair casts 512²
  shadows (bias −0.0008); AI cars get lights without shadow maps.
- **Car materials & shape**: silhouettes densified and run through
  `THREE.SplineCurve` (`smoothProfile`, 96/48 divisions) so bodies and
  greenhouses are smooth instead of faceted; paint/roof/accent are now
  `MeshPhysicalMaterial` with clearcoat 1.0 / clearcoatRoughness 0.08 and
  lighter orange-peel; glass is physical (metalness 0, roughness 0.05,
  clearcoat, envMapIntensity 2.8) sitting slightly proud of the cabin;
  tyre/rim materials tuned.
- **+20 % speed**: `topSpeed` base 50→60 m/s, `CAR_GEAR_SPEEDS` scaled ×1.2
  to `[0, 13, 23, 34, 46, 59, 999]`; drag constant re-derives from topSpeed
  so acceleration feel is preserved.
- **Handling switch**: menu row Arcade (default) / Simulation — Simulation
  multiplies surface grip ×0.6 for every car (more slides, smoother inputs
  required), applied via `surfaceFor` so player and AI share the rules.
- **10× vegetation**: trees ×1.5, bushes ×3, tufts ×3, cacti ×2, city street
  trees densified (13 m→6 m spacing), plus a new billboard-impostor system:
  hash-driven cross-quad fields (130–150 k placements/stage, lake-aware,
  425 m cap) using canvas-drawn pine/snowpine/birch/olive/cactus textures.
  Instance counts now ~106 k (Finland) / ~138 k (Sweden) / ~108 k (Spain).
- **10× city buildings**: new 700-tower mid-ring (90–330 m, corridor
  rejection via `queryNearest`, full colliders), skyline 96→1200, 16 %
  cylinder towers, 40 % setback tiers, 35 % roof boxes, instance colour
  jitter 0.5→1.1 for facade variety; Porto Vela ≈ 22 k instances (~13×).
- **Terrain textures**: asphalt set rebuilt (512 px, 150-cell fine
  aggregate, cracks, polish 0.55), road tiling 7 m→3.5 m; terrain set gained
  `detail` + `clump` noise octaves feeding both albedo mottling and the
  normal map; texture anisotropy 4→8.
- Tests: `coneMat` assertion replaced by headlight-spot checks (2 spots,
  `isSpotLight`); TOD presets must define a numeric `fogColor` (regression
  guard for the white-night bug). `node tests/headless_build.js` green;
   build times Finland 3.84 s / Sweden 3.52 s / Spain 4.33 s / Porto Vela
   1.48 s (one-time load; impostor fields dominate).

### Full car remake — lofted bodies, real night headlights & moonlight (latest)

- **`js/cars.js` rewritten from scratch.** The lower body is no longer an
  extruded side silhouette (constant width → boxy from front/rear). It is now a
  **lofted surface**: rounded super-ellipse cross-sections (`superRing`, 26
  segments) swept along the length (`loftGeometry`, 30 rings, capped, with
  Catmull-Rom `deck`/`width` profiles), so width and height vary per station —
  fenders bulge over the wheels, nose/tail taper, and the hood/beltline/deck
  follow a smooth spline. Loft winding is verified outward (signed volume > 0).
- **Per-car `shape` block** (hood/belt/roof heights, greenhouse front/rear,
  tumblehome, flare size, nose/tail drop, ride height) differentiates the three
  cars beyond `dims`; specs keep `stats`/`dims`/`colors`/`agility`.
- **Greenhouse**: extruded raked profile (windscreen + rear-glass rake via
  `wsRun`/`rgRun`), dark glass cabin + dark interior block, painted roof panel;
  side windows read as tinted glass.
- **Wheels rebuilt**: tyre + shoulder rings, rim barrel/lip/hub, 6 spokes, 5 lug
  nuts, brake disc. Each wheel now has an inner `spin` subgroup (tyre/rim/disc
  rotate) plus a fixed `caliper` that steers with the knuckle but no longer
  orbits — `syncCars` spins `wh.spin`, not the caliper.
- **Real headlights, cones removed**: the additive fake beam cones are gone
  (user directive: real light, not decoration). Each car's 2 `SpotLight`s were
  rebuilt after a probe showed the old aim squeezed the whole light pool into
  the 1.4–7 m strip under the nose: origin now sits 0.14 m clear of the
  housing/lens (nothing occludes it), aim is ~1.6° below horizontal so the
  axis pools light **~30 m ahead** with the cone washing the road from ~2 m
  out (`distance` 150, half-angle 26.4°, penumbra 0.55, decay 1). Intensities:
  night 50, dusk/dawn 14, day 0 (`todLights.spot`). Spots cast no shadows: at
  a ~2° grazing rake, shadow-map acne can swallow the entire pool.
- **Night visibility tune**: with grazing beam incidence (NdotL ∝ 1/d) the
  mid-range road needs push — night preset raised to moonlight sun 4.5,
  hemi 4.0 (sky `0x4f6499`), exposure 1.8, fog `0x0d1424` near 100 / far 700,
  sky dome slightly lifted so horizon silhouettes read. A new per-TOD
  **AmbientLight** (`ambColor`/`ambIntensity`, night `0x5a6db0` @ 1.2) adds a
  flat floor on every surface regardless of normals/shadows, and at night a
  cool **PointLight "moon glow"** (10 / 65 m / decay 1.25) rides 5.5 m above
  the player car so the road around it can never render black. Local scripts
  load with no query suffix (a `?v=` cache-buster breaks `file://` loading).
- **Night-black bug (fixed)**: on some GPUs the PMREM capture of a *dark* sky
  poisoned the half-float env chain — every lit `MeshStandardMaterial`
  fragment rendered black while unlit materials (sky dome, sprites, stars,
  `MeshNormalMaterial`) stayed fine, and ±1 colour tweaks flipped the outcome
  because dark half-float values sit on the edge of driver-defined behaviour.
  User bisection proved it: `scene.environment = null` fixed the scene.
  Permanent fix: the `skyTooDark()` luminance gate in `main.js` — below a
  floor (Rec.709 luminance of skyTop+skyHorizon < 0.6; night ≈ 0.43,
  sunset ≈ 1.16, day ≈ 1.35) the PMREM capture is skipped and
  `scene.environment` stays `null` at night (night skies reflect almost
  nothing, so nothing visible is lost); bright TODs keep the real-sky
  capture. Earlier measures stand: SSAOPass removed from the composer, AI
  cars carry no `SpotLight` (17 → 7 lights), headlight spots cast no shadows,
  night ambient/moon-glow lights added. All diagnostic scaffolding (debug
  line, console ticks, O/E keys, staged auto-fallback, framebuffer sampling)
  has been removed.
- **Moonlight**: soft additive moon **halo** sprite (`haloTexture`, 320 u) behind
  the moon, moon scale 95→105; the night “sun” directional light remains the
  cool moonlight source.
- Tests: headless suite green; a geometry probe validates finite positions,
  sane bounds (length ≈ L, width ≈ W, sits at y ≈ 0), outward loft winding,
  spot/wheel/caliper exports and the new headlight aim (origin clear of nose,
  pool 15–45 m ahead).

### Performance budget & acceptance criteria

- Target: stable 60 fps at 1080p on mid-range hardware. SSAO at half
  resolution; everything instanced (already the pattern); terrain max 256²;
  texture generation < 300 ms total per stage (canvas noise is fast — measure
  inside `buildWorld`).
- Acceptance per phase:
  1. No surface is a single flat color at close range; road reads differently
     per theme.
  2. Forest has groves/clearings and per-tree color variation; terrain has
     noise detail, not sine swoops; at least one lake on eligible stages.
  3. Sun shadows crisp within ~40 m of the player; SSAO visible in tree
     bases, wheel wells, terrain creases.
  4. Car reflections match sky direction; lake mirrors sky at grazing angle.
  5. Zero console errors, all files pass `node --check`, headless smoke test
     still green (existing test approach above).

### Suggested order & effort

| Order | Phase | Touches | Effort |
|---|---|---|---|
| 1 | Textures | `tracks.js`, small `tex.js` helper | M |
| 2 | Terrain/trees/lakes | `tracks.js`, `TRACKS` configs | L |
| 3 | Shadows + SSAO | `tracks.js`, `main.js`, `index.html` | M |
| 4 | Reflections/sky | `main.js`, `tracks.js`, `cars.js` | M |
| 5 | Post grade | `main.js` | S |

Phases 1+2 alone move ~70% of the "cartoon" perception; each phase is
independently shippable and revertible.

## Other possible extensions

- Gamepad support and touch controls
- More stages (the generator is config-driven — one object literal per stage)
- Car setups (tire choice, brake bias) affecting `CarPhysics` parameters
- Replays/ghosts via deterministic splines + seeded inputs
- Time-of-day lighting presets — **done**, see "Time-of-day presets (added post-Phase 5)" above
- Dynamic weather (rain wetting the road = roughness/albedo swap on the
  Phase 1 road materials)