# OUTRUN // 86 — Technical Design Document (TDD)

| | |
|---|---|
| **Project folder** | `Outrun-86/` |
| **Version** | 1.1 — design baseline |
| **Audience** | Engineering, Art, Audio, Live-Ops |
| **Engine pin** | Three.js **r187** (`three@0.187.0`, 2026-10-30); r183+ feature floor assumed throughout |
| **Physics** | Rapier (WASM, client + headless server) |
| **Netcode** | WebSockets (signaling) + WebRTC DataChannels (state), authoritative server |
| **Target** | Browser-native, AAA-feel street racing + police pursuit, 60+ FPS on mid-tier hardware, WebGL2 today / WebGPU-ready, 1986 arcade soul |

> This document is the design baseline for the `outrun-86` game codebase. The folder
> currently contains the design document and its viewer page (`index.html`); the game
> scaffold starts at Phase 0 of the roadmap (§7).

**Design pillars (all downstream decisions trade against these):**

1. **Speed feels expensive** — every effect must sell velocity, weight, and neon.
2. **The browser is the console** — budgets are hard ceilings, not aspirations; quality tiers degrade gracefully.
3. **Generate, don't download** — PCG + procedural shaders + compression carry the world; hero assets are the only big downloads.
4. **Deterministic core** — physics/logic simulation is seeded and tick-locked so multiplayer, replays, and Time Trial ghosts share one code path.

---

## 1. System Architecture

```mermaid
flowchart TB
  subgraph MAIN["MAIN THREAD - 60 Hz game loop"]
    INPUT["Input Manager\nKB / Gamepad / Touch"]
    FSM["Game FSM + Mode Rules\nRaceDirector, HeatDirector"]
    SIM["World Sim\nAI steering, traffic, races"]
    RG["Render Graph\nThree.js r187, WebGL2"]
    ADIR["Audio Director\nvoice budget, ducking"]
    UI["HUD / Menus\nDOM overlay + in-world"]
  end

  subgraph WK["WEB WORKERS"]
    PHYS["Physics Worker\nRapier WASM, fixed 60 Hz tick\nvehicles, props, debris"]
    PCGW["WorldGen Worker\nsplines, terrain chunks, prop scatter\nspline traffic routes"]
    DEC["Decode Worker\nDraco decode, KTX2/Basis transcode"]
  end

  subgraph GPU["GPU PIPELINE"]
    SHD["Shadow pass\nCSM 3 cascades"]
    LW["Lighting\nclustered forward+, emissive flood"]
    POST["Post chain\nSSR / GTAO / bloom / MB / DoF / ACES"]
    GPUP["GPU particles\nrain, snow, sparks, splash decals"]
  end

  subgraph AW["AUDIOWORKLET - DSP thread"]
    SYN["Procedural synth\nchiptune + synthwave"]
    ENG["Physical engine model\nRPM harmonics, turbo, tires"]
    MIX["Mixer, convolution reverb\nDoppler, siren priority"]
  end

  subgraph NET["NETWORKING"]
    SIG["WebSocket signaling\nmatchmaking, lobby, auth"]
    RTC["WebRTC DataChannel\nSCTP unreliable + reliable"]
    SRV["Authoritative server\nNode.js + headless Rapier\n30 Hz sim, lag compensation"]
  end

  INPUT --> FSM --> SIM
  SIM -- "command bus\ninput + steering intents" --> PHYS
  PHYS -- "state bus\ntransforms, contacts (SAB ring buf)" --> SIM
  PCGW -- "chunk bus\nterrain/road/props" --> SIM
  DEC -- "decoded GPU-ready buffers" --> RG
  SIM --> RG --> SHD --> LW --> POST
  SIM --> ADIR --> SYN
  SYN --> MIX
  ENG --> MIX
  FSM <--> SIG
  FSM <--> RTC
  RTC <--> SRV
  SIG <--> SRV
```

### Thread & channel model

| Channel | Producer → Consumer | Mechanism | Rate / payload |
|---|---|---|---|
| Command bus | Main → Physics worker | `postMessage` + SAB control block | per tick: inputs, steering, throttle/brake, handbrake |
| State bus | Physics → Main | **SharedArrayBuffer** ring buffer (requires COOP/COEP headers) | 60 Hz: pose, velocity, wheel contact, slip, damage |
| Chunk bus | WorldGen → Main | `postMessage` transferables (typed arrays) | async, ≤ 30 ms amortized per chunk |
| Decoded assets | Decode worker → Main/GPU | transferable `ArrayBuffer` → `texSubImage`/vertex upload | load-time only |
| Audio control | Main → AudioWorklet | AudioWorklet port messages (port parameters) | event-driven (gear, RPM target, siren state) |
| Sync | Main ↔ Server | WebRTC DataChannel (see §5.4) | 20 Hz state, event-driven reliable messages |

**Why this split:** physics and PCG are the only CPU-heavy deterministic work; isolating
them keeps the main thread free for render submission (budget ≤ 6 ms). SAB avoids
structured-clone copies of the pose stream. Audio DSP lives in an AudioWorklet (not the
main thread) so 64-voice synthesis never causes frame hitches.

---

## 2. Directory & Module Structure

TypeScript strict mode, Vite build, ESLint + Vitest, Playwright for perf/e2e harnesses.

```
outrun-86/
├─ index.html                     # boot shell, COOP/COEP meta, loading screen
├─ vite.config.ts                 # worker plugin, glsl import, COOP/COEP headers
├─ tsconfig.json
├─ package.json
├─ public/
│  ├─ basis/                      # KTX2 transcoder (wasm)
│  ├─ assets/                     # streamed: *.ktx2, *.glb (Draco), *.ogg, impostor atlases
│  └─ manifest.json               # asset manifest + license/provenance records
├─ server/                        # authoritative backend (Node 22+, TypeScript)
│  ├─ src/
│  │  ├─ match/                   # room lifecycle, matchmaking, lobby
│  │  ├─ sim/                     # headless Rapier world, race resolution, heat director
│  │  ├─ net/                     # WS signaling, DTLS/SCTP relay, TURN config (coturn)
│  │  ├─ persistence/             # leaderboards, ghosts, championship saves
│  │  └─ telemetry/               # metrics, anti-cheat analytics
│  └─ Dockerfile
├─ tools/                         # offline pipelines (Node scripts)
│  ├─ ingest/                     # BlendSwap MCP pull -> normalize -> license gate
│  ├─ optimize/                   # gltf-transform: Draco, quantize, LOD gen, KTX2/BC7 bake
│  ├─ bake/                       # impostor billboards, skybox panoramas, light probes
│  └─ validate/                   # determinism + perf smoke tests
├─ assets-src/                    # .blend sources (not shipped)
├─ src/
│  ├─ main.ts                     # bootstrap, feature detect, quality tier select
│  ├─ core/                       # GameFSM, EventBus, Time (fixed tick), RNG (PCG64),
│  │                              # SaveSystem, InputManager, ServiceLocator, AssetStream
│  ├─ engine/
│  │  ├─ render/
│  │  │  ├─ RenderGraph.ts        # pass scheduler, RT pooling, tier scaling
│  │  │  ├─ passes/               # ShadowCSM, DepthPrepass, GBuffer, LightCluster,
│  │  │  │                        # SSR, GTAO, Bloom, MotionBlur, DoF, Exposure,
│  │  │  │                        # TonemapACES, CRTSynth, Composite, TAA
│  │  │  ├─ lights/               # CSM manager, light pool (<=32 clustered), strobes
│  │  │  ├─ probes/               # CubeCamera + box-projected reflection manager
│  │  │  ├─ materials/            # CarPaint, WetRoad, Glass, Sky, Cloud, Water, SnowAccum
│  │  │  └─ particles/            # RainGPUSystem, SnowGPUSystem, Sparks, SplashDecals
│  │  ├─ shaders/                 # *.glsl chunks: noise, scattering, road, carpaint,
│  │  │  └─ chunks/               # shared includes (BRDF, fog, tonemap)
│  │  ├─ physics/                 # VehicleModel (raycast chassis), SurfaceFriction,
│  │  │  └─ bridge/               # SAB client for physics worker
│  │  ├─ audio/                   # AudioGraph, EngineSynth, SirenSynth, MusicSynth,
│  │  │  └─ worklets/             # engine.worklet.ts, music.worklet.ts
│  │  ├─ pcg/                     # noise.ts (fBm/ridged/worley), Terrain.ts, Erosion.ts,
│  │  │  ├─ road/                 # SplineRoad.ts, Banking.ts, Modules (tunnel/bridge)
│  │  │  ├─ biome/                # Whittaker.ts, Splatmap.ts, Seasonal.ts
│  │  │  └─ props/                # Scatter.ts (Poisson/WFC), LSystem.ts, Gerstner.ts
│  │  ├─ ai/                      # BehaviorTree.ts, TrafficAI (pure pursuit), PoliceAI
│  │  │  └─ director/             # HeatDirector, RoadblockPlacer, RacePacer
│  │  ├─ vehicles/                # chassis configs, gearbox, damage, livery
│  │  ├─ tracks/                  # TrackDef schema, checkpoint graph, surface maps
│  │  ├─ modes/                   # QuickRace, TimeTrial, MostWanted, DragRace, Championship
│  │  ├─ net/                     # Transport, SnapshotCodec (quantized), Prediction,
│  │  │  └─ lobby/                # room client, ready check, host migration
│  │  └─ ui/                      # HUD (gauges, heat meter), Radio (C64 toggle), Menus
│  ├─ workers/
│  │  ├─ physics.worker.ts
│  │  ├─ worldgen.worker.ts
│  │  └─ decode.worker.ts
│  └─ types/                      # shared contracts (sync packets, track schema, save v1)
└─ tests/
   ├─ unit/  ├─ sim-determinism/  ├─ perf/  └─ e2e/
```

**Module rules:** `core` depends on nothing; `engine/*` depend on `core` + `types`;
`modes/*` orchestrate `engine/*` but never touch Three.js directly (only via render
services); `server/sim` shares `types` and the deterministic subset of `engine/physics`
+ `ai` — a monorepo workspace package `@outrun86/simcore` is the single source of truth
for both client prediction and server authority.

---

## 3. Rendering & Shader Pipeline Breakdown

### 3.1 Pass graph (Render Graph, not naive EffectComposer chaining)

A custom `RenderGraph` schedules passes, pools render targets, and lets quality tiers
delete passes wholesale. Per-pass targets at 1080p, High tier, mid-tier GPU
(≈ RTX-2060-class / Apple M1), budget **GPU ≤ 10 ms**, CPU submit ≤ 3 ms.

| # | Pass | Render targets | Cost (ms) | Tier notes |
|---|---|---|---|---|
| 0 | Shadow — CSM 3 cascades, 2048² each, PCF 5-tap, directional only | depth textures | 1.2 | Low: 1 cascade @1024 |
| 1 | Depth prepass (opaque) | D24 depth | 0.5 | reused by SSR/GAO/TAA |
| 2 | G-buffer (MRT) | RT0 albedo+rough/metal (RGBA16F), RT1 normal+depth (RGBA16F), RT2 emissive+world-velocity (RGBA16F) | 2.2 | deferred-ish hybrid |
| 3 | Clustered light accumulate (16×16 tiles × 8 z-slices, light-index buffer built per frame, ≤ 32 real lights) | lighting buffer | 2.4 | Low: 4×4 tiles, 16 lights |
| 4 | SSR (ray-march 24 steps, half-res, bilateral upsample; box-projected probe fallback) | half-res RGBA16F | 1.6 | Medium+: full res |
| 5 | GTAO (12 samples, horizon bend) + emissive bleed guard | R8 + composite | 0.9 | Low: off |
| 6 | Volumetric fog / light shafts (radial scatter from sun + height fog integral, 32 steps, blue-noise + temporal) | half-res | 0.8 | Low: analytic fog only |
| 7 | Bloom — threshold on HDR (>1.0), 6-mip down/up dual-filter (Kawase), **selective by HDR luminance** so only neon/tail-lights/sun-glint bloom | 6× RGBA16F half-res | 0.8 | always on (identity for neon look) |
| 8 | Motion blur — velocity buffer (world velocity × UV), depth-aware per-pixel directional blur, camera + object velocity | RG16F velocity → composite | 0.7 | speed-scaled |
| 9 | DoF — CoC from depth, 3-level Gaussian pyramid, hex bokeh at High | R8 CoC | 0.6 | menu + cinematic only |
| 10 | Auto-exposure — histogram luminance adaptation, scene-luminance texture, 1–12 EV range | 1×1 + luminance tex | 0.1 | |
| 11 | Tonemap — ACES fitted (Narkowicz), then grade LUT (per-track mood) | RGBA16F→RGBA8 | 0.3 | |
| 12 | **CRT/Synth pass (toggle)** — barrel distortion, scanlines, aperture-grille mask, chromatic aberration, phosphor glow, optional palette quantize + dither | full-res | 0.3 | off by default |
| 13 | TAA (jittered, velocity-reprojected, clamp to avoid ghosting on strobes) + final sRGB output | MSAA-resolved | 0.6 | Low: FXAA |
| 14 | UI/HUD composite (DOM stays separate; in-world gauges render here) | — | 0.4 | |

**Totals: High ≈ 10.3 ms, Medium ≈ 7 ms, Low ≈ 4.5 ms** → 60 FPS headroom; the 120 Hz
mode scales cascade/tile counts, not the post chain.

**Renderer strategy note (r187-verified):** Three.js core ships neither CSM nor Forward+;
we implement CSM as a Render Graph pass over standard materials (`MeshPhysicalMaterial` /
`ShaderMaterial` with `onBeforeCompile` injection for clustered lighting and fog). For the
lighting/culling layer we **start from the r187 addons** — clustered lighting (now with
spotlight support) and the meshlet / visibility-buffer draw pipelines — and extend them
with our light-index buffer and emissive-faking strategy rather than writing both from
scratch. On the WebGPU path, note that `renderAsync()`/`computeAsync()` are deprecated on
`WebGPURenderer` (it self-initializes in the loop or via `await renderer.init()`) and
`PostProcessing` has been replaced by `RenderPipeline`; the Phase 5 migration eval targets
`RenderPipeline` + TSL. GLSL chunks are authored behind a uniform/chunk abstraction so the
migration is a shader-port task, not an architecture change.

### 3.2 Live 3D Title Screen Showcase

The menu **is** the game engine rendering a bounded scene — no video, no static art:

- **Hero car** idling on wet neon asphalt at twilight: BlendSwap hero vehicle (see §3.7
  pipeline), suspension breathing via a 1-DOF idle bob, exhaust heat shimmer (refraction
  shader), wet asphalt = custom `WetRoadMaterial` with a noise-driven puddle mask
  (roughness 0.05, normal flow), SSR + box-projected probe reflections of neon signage.
- **Background:** blurred red/blue police strobes — emissive sprite cones + volumetric
  shafts (pass 6), deliberately out of focus via DoF; distant city skyline as a baked
  skybox panorama (§4).
- **Camera:** slow dolly-orbit spline, 35 mm equivalent, DoF focused on the car; engine
  idle audio through the physical synth (§3.6); the radio UI invites the **C64/Synth
  mode** toggle.
- **Cost:** the title scene is the only place full-res SSR + DoF + volumetrics all run
  simultaneously — it doubles as the automated "cinematic benchmark" in the perf harness.

### 3.3 Lighting & Shadows

- **CSM:** 3 cascades split at 15/60/250 m, texel-snapped to avoid shimmer, stable-fit
  for moving camera. Directional sun/moon only; everything else is pooled point/spot.
- **Clustered Forward+ for "hundreds of lights":** the honest AAA approach — **≤ 32 real
  dynamic lights** (headlights ×2 per car, police lightbars, key streetlights near camera,
  strobes) are sorted into a 16×16×8 tile cluster buffer each frame (CPU-side, ~0.2 ms).
  The r187 clustered-lighting addon (spotlight-capable) is the starting implementation; we
  extend it with per-tile light-index indirect draws. All other light sources are **faked**:
  emissive geometry + bloom + baked light probes for streetlamp pools on roads
  (`LightProbeManager` bakes per-chunk SH from lamp layout during PCG), so a 200-lamp
  boulevard costs 0 dynamic lights.
- **Strobes:** emissive bar material + 2 spot lights + volumetric cone; light intensity
  driven by a shared phase uniform so all lightbars in frame stay coherently animated
  (cheap, looks intentional).

### 3.4 Vehicle & Surface Materials

- **Car paint:** `MeshPhysicalMaterial` — `clearcoat: 1.0`, `clearcoatRoughness ≈ 0.04`,
  `anisotropy` for directional pearl flake, `iridescence ≈ 0.3` for color-shift pearls,
  `metalness/roughness` maps from the asset pipeline. r187 adds the **EON rough-diffuse
  BRDF** to `MeshPhysicalMaterial` — enable it for body panels so rough metallic paints
  stay energy-correct at high roughness. Livery = decal layer in the same shader (no
  extra draw).
- **Glass:** `transmission` + `ior: 1.5` **only for hero close-ups** (transmission forces
  an extra scene render); the racing view uses a cheap fake (env-map + opacity + fresnel).
- **Environment reflections:** `CubeCamera` probes per track chunk (128², updated every N
  frames, only when the camera crosses a chunk boundary) + **box-projected reflection**
  fallback for car bodies; SSR handles ground-level puddle reflections; sky reflection
  comes from the scattering skydome. r187 rebuilt **PMREM on cube render targets**, which
  raises probe/IBL quality at the same cost — probes feed PMREM as usual.
- **Wet road:** multi-layer splat shader (§3.5) with a global `wetness` uniform
  (weather-driven): puddles → roughness 0.05 + normal-map flow + SSR priority; spray from
  tires kicks up a mist particle sheet at speed on wet surfaces.

### 3.5 Road & Terrain Shading

- **Multi-layer PBR:** splatmap (R=asphalt, G=gravel, B=dirt, A=wet/snow mask) blends 5
  surface BRDFs; micro-detail via **POM** (8-step, distance-faded to normal mapping) on
  asphalt grain; macro cracks via Worley.
- **Tire tracks:** ring-buffer decal system — skid marks are instanced quad strips written
  into a 2048² scrolling decal atlas per road chunk; wet roads darken + add a specular
  smear instead of pure black.
- **Seasonal wetness/snow:** `snowAccum` uniform ramps with weather state + surface
  normal/height (upward faces accumulate), blended over the splat layers; ice patches =
  a dedicated layer with a friction lookup shared with physics (§5.1).

### 3.6 Atmosphere, Sky & Weather

- **Sky:** custom scattering shader (Rayleigh + Mie + ozone) on a skydome; the
  time-of-day slider drives sun vector, turbidity, and the sunset tuning toward
  **red-pink OutRun gradients** (elevated Mie asymmetry, ozone absorption for the violet
  band). Night: hash-based procedural star field + moon with phase terminator (2D noise
  on the moon disc).
- **Clouds:** two tiers — High: ray-marched 2.5D FBM slab (48 steps, blue-noise dither,
  temporal reprojection); Low: billboarded puffy cards. **Lightning:** emissive flash
  uniform (sky + cloud undersides + brief ambient boost) with thunder delayed by
  distance/speed-of-sound through the audio graph.
- **Fog:** exponential height fog integrated into the scattering + material fog terms;
  color synced per-frame from the sky's horizon integral (no more gray mismatch at sunset).
- **Precipitation:** GPU particle systems — instanced streak quads in a camera-anchored
  box, vertex-shader animated (wind shear, terminal velocity), zero CPU per-particle cost;
  ground splashes = instanced expanding-ring decals + short-lived splash quads; snow uses
  the same system with curl-noise drift and settling accumulation.

### 3.7 Asset Pipeline (Hybrid MCP + Procedural)

- **Hero assets via BlendSwap MCP:** vehicles, landmark props, hero buildings.
  **Mandatory license gate:** BlendSwap licenses are uploader-declared and unverified —
  `tools/ingest` writes a provenance record (asset ID, declared license, attribution
  string) into `public/manifest.json`, and the game displays credits from it. Assets that
  fail review are replaced by procedural/kitbash equivalents.
- **Automated optimization (`tools/optimize`, runs in CI):** glTF → `gltf-transform` →
  meshopt/Draco compression, quantized tangents/normals, **auto LOD chain (LOD0–3 at
  100/50/20/8 % tris** via simplification with silhouette-preserving cost), texture bake
  → **KTX2 (BC7 desktop, ASTC/ETC1S mobile via Basis universal)**, runtime transcode
  off-main-thread in the Decode worker.
- **Procedural wherever it saves bytes:** roads, terrain, forests (instanced cards),
  grass, rain/snow, sky, city lot fills — downloaded payload target: **first play ≤ 40 MB**,
  hero car packs streamed separately.
- **Bakes (`tools/bake`):** distant-mountain impostor atlases (8 yaw angles), city skyline
  panoramas, per-chunk light probes — all generated offline from the same PCG seeds the
  runtime uses (seed = track ID, so bakes always match runtime layout).

### 3.8 Easter Egg — "C64 / Synth Mode"

Accessible from the in-car radio (and a HUD long-press):

1. **HUD:** swaps vector gauges for a segmented 8-bit digital cluster (DOM/canvas,
   palette-locked to a C64-ish 16-color ramp), monospace font, chunky needles→digits.
2. **Music:** Web Audio `MusicSynth` AudioWorklet — two voices: **chiptune** (2A03-style:
   2 pulse + triangle + noise LFSR, arpeggios, envelope-driven) and **synthwave** (saw
   bass with lowpass env, supersaw pads, gated snare reverb). Layered *under* the
   physical engine audio, with sidechain ducking so the engine stays readable.
3. **Post-FX:** enables pass 12 (CRT scanlines, aperture mask, chromatic aberration,
   subtle barrel) **plus** optional palette quantization on the tonemapped buffer — the
   3D world stays hyper-real, the presentation goes retro. The toggle is instant
   (pass insert/remove in the Render Graph, no recompiles) and persists per-save.

---

## 4. Procedural Generation & Optimization Matrix

PCG taxonomy (per the standard PCG wiki framing): **ontogenetic** = worlds grow from
rules/seeds (terrain growth, L-system trees, road splines); **teleological** =
goal-directed construction satisfying constraints (city lot subdivision meeting
density/road-access goals, roadblock placement satisfying pursuit geometry, WFC prop
placement meeting scene rules). Both are used; the matrix maps every world feature to
its algorithm and its culling/LOD strategy.

| World feature | PCG algorithm | Type | LOD / culling / fake strategy |
|---|---|---|---|
| Mountain backdrop | fBm (6 octaves) + **ridged multifractal** for crests; **hydraulic erosion** (512 droplet iterations) + thermal erosion passes | ontogenetic | 4-tier terrain LOD (chunk quadtree); distant ranges = **baked impostor billboards + skybox panorama**; occlusion-hidden valleys |
| Biome distribution | **Whittaker diagram**: temperature/moisture from latitude + elevation fBm + moisture fBm → splatmap; seasonal variant (spring green / autumn ramp / winter snow accumulation) | ontogenetic | splatmap per chunk; foliage density LOD (full cards → cross-cards → impostor tree) |
| Road network | **Catmull-Rom → B-spline** smoothing; curvature-driven **superelevation (banking)**; gradient/curvature constraints; module system (tunnel, bridge, guardrail, bollard, intersection) snapped to spline frames | teleological (meets start/finish/checkpoint goals) | ribbon geometry per chunk; guardrails/bollards = `BatchedMesh`; tunnel interiors swap lighting model + probe |
| City blocks | **recursive lot subdivision** (teleological: density + access constraints), building kit with facade shader variety; neon signage = emissive instanced quads | teleological | meshlet/visibility-buffer pipeline per block (r187 addon); interiors never modeled; distant skyline = baked panorama; window lights = shader hash, not geometry |
| Forests | **L-system** tree generators (3 species) + Poisson-disk scatter constrained by slope/altitude rules | ontogenetic | instanced cards with wind vertex animation (2 bones of sway); distance → impostor; **GPU boids** (position-texture flocking) for distant bird flocks |
| Grass fields | instanced billboard cards, vertex-shader wind (simplex gust field), distance fade to ground tint | ontogenetic | camera-anchored patch streaming; never rendered beyond LOD2 |
| Water (ocean/lake) | **Gerstner wave sum** (4 waves) + shoreline foam from depth-ramp; caustics via Worley on lakebed | ontogenetic | horizon = skybox reflection; near-field only; SSR for puddle-scale |
| Rocks / strata | Worley + layered noise displacement; strata banding in shader | ontogenetic | merged into terrain LOD; near-field POM detail only |
| Traffic routes | spline graphs from road network; intersection reservation tokens; light-state subscription | teleological | kinematic NPCs (§5.2), despawn/respawn ring around camera |
| Weather events | seeded stochastic process per track (storm fronts, freeze waves) | ontogenetic | particle counts scale with tier |

**Culling stack (all tracks):** frustum culling → per-chunk **hardware occlusion queries**
(WebGL2 `ANY`/`SAMPLED`; the r187 meshlet / visibility-buffer addons are the intended
mechanism) feeding a visibility bitmap consumed by meshlet/`BatchedMesh` draw ranges →
distance LOD → impostor swap → chunk streaming from the WorldGen worker (preload 2 chunks
ahead at race speed + 3 s).

---

## 5. Physics, AI & Multiplayer Synchronization Model

### 5.1 Physics (Rapier WASM, physics worker)

- **Fixed 60 Hz tick**, decoupled render (interpolated poses); 2–4 substeps at high
  speed; CCD enabled on chassis + debris to prevent tunneling at 300 km/h.
- **Vehicle model:** custom raycast chassis (4 suspension rays + tire model): brush-model
  tires with a simplified Pacejka slip curve, friction-circle combined slip, per-surface
  μ lookup shared with the render splatmap — **asphalt 1.0 · wet asphalt 0.7 · gravel
  0.55 · dirt 0.45 · snow 0.35 · ice 0.12** — plus downforce, drag curve, sequential
  gearbox with shift-time penalties, handbrake rear-lock for drifts.
- **Collisions:** impulse resolution + damage model (health → performance penalty +
  cosmetic deformation via vertex-shader dent displacement, no mesh swaps); prop physics
  (bollards, signs) are low-mass dynamic bodies that sleep aggressively.
- **Determinism contract:** seeded RNG (PCG64), fixed tick, no wall-clock in sim; Rapier
  is *not* bit-deterministic across platforms, so the MP model (§5.4) uses **prediction +
  server authority + divergence-tolerant reconciliation** rather than naive whole-world
  rollback.

### 5.2 AI

- **Racers:** behavior tree (attack / defend / dirty-air / tire-save) over a racing-line
  spline; pure-pursuit steering with curvature-adaptive lookahead; rubber-banding is
  *director-mediated* (pacing offsets, not physics cheats).
- **Civilian traffic:** **pure-pursuit spline navigation** — kinematic car-like
  controllers on lane splines, intersection negotiation via **reservation tokens**
  (first-come occupancy), traffic-light state subscription (stop-line stopping with
  comfort decel), ORCA-style local avoidance for lane changes. NPCs are physics-disabled
  except collision proxies that receive impulses when struck (they spin away as cheap
  kinematics, never full rigid bodies).
- **Police (Most Wanted):** behavior tree — `patrol → investigate → pursuit → intercept →
  takedown`. **Intercept steering** solves a pursuit point via proportional navigation
  (lead angle from relative velocity), with pit-maneuver and pitting-attempt states at
  heat ≥ 3. **Heat director** (1–5) escalates: unit count, aggressiveness, **spike
  strips** and **roadblocks** placed by a teleological placer (wide straight segments, no
  intersections within 150 m, never on the player's exact racing line — it must be
  *avoidable*), helicopter spotlight at heat 5. Lightbars = emissive + spot pool; sirens =
  dual-tone wail synthesis with Doppler and mix priority over music.

### 5.3 High-speed collision handling

The server runs the same `@outrun86/simcore` headless (Rapier node bindings) at 30 Hz.
The client predicts locally at 60 Hz. On server snapshot: **position error < 0.5 m →
ignore; 0.5–3 m → smooth catch-up (velocity bias, ≤ 200 ms); > 3 m or state-hash
mismatch on scripted events → snap + resim**. Collision *events* that affect gameplay
(checkpoints, contact with police, finish) are server-decided with lag compensation
(rewind to the input's timestamp); purely local feel (suspension, visuals) never rolls
back.

### 5.4 Multiplayer synchronization

| Concern | Design |
|---|---|
| Transport | WebSocket signaling (matchmaking/lobby/auth) → **WebRTC DataChannel**: SCTP **unreliable-unordered** for 20 Hz world state, **reliable-ordered** for race events; star topology through relay when P2P fails (STUN + **coturn** TURN fallback) |
| State codec | quantized deltas: position 3×16-bit (per-player origin), quaternion packed 32-bit, velocity 12-bit, inputs bitmask, heat/flags byte → **≤ 64 kbps up per player** |
| Prediction | local player predicted immediately (2-frame input delay buffer); remote players = 100 ms interpolation buffer + dead-reckoning extrapolation on packet loss |
| Divergence | per-tick state hash over simcore; mismatch triggers targeted resim (§5.3); no whole-world rollback |
| Authority | server owns: race start/finish, checkpoints, penalties, heat escalation, roadblock/spike spawns, leaderboard writes |
| Anti-cheat | server-side sanity (max accel/teleport detection), ghost validation for Time Trial, replay recording of inputs |
| Reconnect | snapshot + input resume; host migration in lobbies via server election |

---

## 6. Track & Game Mode Specifications

### 6.1 Tracks

| Track | Biome & lighting | Surface μ (dry/wet/ice) | Key PCG elements |
|---|---|---|---|
| **1. The Mountains** | Alpine; dawn→day slider; volumetric valley fog; sun shafts through rock tunnels | asphalt 1.0 / 0.7 / — | ridged multifractal peaks + hydraulic erosion; suspension-bridge & tunnel spline modules; pine forests (L-system) with elevation-based snow transition; mountain creeks (Gerstner-lite + foam) |
| **2. The Bay (Sunset Highway)** | Coastal; **signature red-pink sunset** (tuned Mie/ozone); palm-lined shore | asphalt 1.0 / 0.65 / — | Gerstner ocean (4-wave) + shoreline foam depth-ramp; sand→asphalt splat transition; baked skyline impostors; wet-road default (sea spray) |
| **3. City Lights** | Metro night; neon-dominant, heavy bloom; wet reflective asphalt default | asphalt 1.0 / 0.7 / — | recursive lot-subdivision skyscrapers; emissive neon signage (instanced); working traffic-light intersections + heavy civilian traffic; SSR-dominant scene (SSR is the star here) |
| **4. Highland Rally** | Rural; overcast→golden hour; dust volumetrics in dry spell | **gravel 0.55 / dirt-mud 0.45** / — | rolling farmland fBm; wooden bridge modules; loose-surface drift physics showcase; dust particle sheets; village prop scatter (WFC) |
| **5. Nordic Winter Pass** | Polar twilight; **aurora** (animated FBM curtains in sky shader) + moon | snow 0.35 / **ice 0.12** | frozen-lake planes (ice sheen + crack Worley); snow-heavy pines (accumulation shader); snow accumulation ramps over session; whiteout weather event |

Each track = a `TrackDef` (spline seed, biome params, weather table, checkpoint graph,
surface splat source, probe/impostor bake references) — data, not code, so new tracks are
content PRs.

### 6.2 Game Modes

| Mode | Core loop | Notable systems |
|---|---|---|
| **Quick Race** | 3–8 racers (AI or MP), 1–3 laps, traffic density selectable | RacePacer director, position/lap logic, finishing order |
| **Time Trial** | Solo vs clock + **ghosts** (input replays) + server leaderboards | deterministic ghost playback, sector splits, optional light traffic |
| **Most Wanted** | Player flees; heat 1→5 escalation; **asymmetric MP variant** (1 fugitive vs 1–3 police players) | HeatDirector, spike strips, roadblock placer, arrest/evasion states, helicopter spotlight |
| **Drag Racing** | 400 m straight, launch control (RPM window), manual/sequential shifting, reaction-time start tree | torque curve + shift-point UI, wheelspin model, bracket handicap |
| **Championship** | Season over all 5 tracks, points table, randomized weather/season per event, car progression | meta-save, difficulty scaling, rival AI personalities |

### 6.3 Game-loop state architecture

```mermaid
stateDiagram-v2
  [*] --> Boot
  Boot --> LoadingAssets: feature detect + tier select
  LoadingAssets --> MenuHub: live 3D showcase scene
  MenuHub --> ModeSelect: QuickRace / TimeTrial / MostWanted / Drag / Championship
  MenuHub --> Lobby: multiplayer
  Lobby --> PreRace: room ready (host settings)
  ModeSelect --> PreRace: car/livery/track/weather config
  PreRace --> Countdown: grid placement
  Countdown --> Racing
  state Racing {
    [*] --> Running
    Running --> PursuitOverlay: MostWanted heat > 0
    PursuitOverlay --> Running: escaped / arrested
    Running --> PhotoFinish: final lap
  }
  Racing --> Results: finish / DNF
  Results --> MenuHub: continue
  Results --> PreRace: rematch
  Racing --> PauseMenu: pause (MP: sim keeps running)
  PauseMenu --> Racing
  MenuHub --> LoadingAssets: settings/quality change
```

`GameFSM` is a typed state machine in `core/`; modes are strategy objects implementing
`onEnter/onTick/onExit`; the FSM owns transitions, modes own rules. Pause in MP degrades
to a spectator overlay (server authoritative). The Radio/Synth toggle is orthogonal state
persisted in the save.

---

## 7. Phased Development Roadmap

| Phase | Duration | Scope | Exit criteria |
|---|---|---|---|
| **0 — Tech spikes** | 3 wks | Pin `three@0.187.0`; WebGL2 renderer harness; evaluate r187 addons (clustered lighting incl. spotlights, meshlet / visibility-buffer pipelines) vs custom passes; Rapier vehicle PoC at 300 km/h on wet/dry/ice; 2-client prediction PoC over WebRTC; perf harness (title scene as benchmark) | PoCs hit frame targets; go/no-go on clustered-vs-custom lighting; COOP/COEP + SAB pipeline proven |
| **1 — MVP** | 8 wks | The Bay track (spline road + Gerstner ocean + sunset sky); 1 hero car; single-player Quick Race; basic HUD; asset pipeline v1 (BlendSwap ingest → Draco/KTX2/LOD); 60 FPS on mid-tier | Playable loop start→finish; ≤ 40 MB first-load; deterministic sim tick locked |
| **2 — Vertical slice** | 10 wks | CSM + full post chain (§3.1); wet asphalt + SSR + probes; police pursuit v1 (heat 1–3); engine/siren synthesis; title showcase scene v1; C64/Synth mode v1 (HUD + chiptune + CRT pass) | Slice looks/feels like the pitch; GPU ≤ 10 ms High; audio never hitches |
| **3 — Content** | 12 wks | All 5 tracks; weather/seasons (rain, snow, storms, lightning); traffic AI + intersections; all 5 modes; HeatDirector v2 (spike strips, roadblocks, heat 5); Championship meta | Every track passes the perf harness in its weather extremes; mode completeness review |
| **4 — Multiplayer** | 10 wks | Authoritative server (simcore headless); lobby/matchmaking; prediction + reconciliation (§5.3–5.4); MP Quick Race + Most Wanted asymmetric; ghosts/leaderboards; TURN fallback | 8-player races ≤ 64 kbps/player; reconnect < 5 s; anti-cheat sanity validated |
| **5 — Polish & performance** | 8 wks | TAA, volumetric clouds, GTAO tuning, impostor/skybox bakes final; accessibility (colorblind, remaps, motion-safety options); audio polish; QA hardening; WebGPU migration eval targeting `RenderPipeline` + TSL (`renderAsync`/`computeAsync` are deprecated) | Budgets met on target hardware matrix; crash-free > 99.5 %; WebGPU decision documented |
| **6 — Launch & live** | ongoing | Telemetry, seasonal events, new track cadence (TrackDef-driven), license/provenance audits | — |

**Top risks & mitigations:**

1. **Sim determinism across devices** → simcore package + hash-based divergence detection
   + server authority (never trust client rollback alone).
2. **WebGPU migration churn** → Render Graph + chunk-abstraction from day 1; WebGL2 is
   the committed path, WebGPU is an eval in Phase 5 targeting the new `RenderPipeline`
   API.
3. **BlendSwap license ambiguity** (uploader-declared, unverified) → mandatory provenance
   records + attribution UI + replacement path for every hero asset.
4. **Mobile/low-end VRAM** → KTX2 BC7/ASTC, tier-scaled RT pool, 600 MB VRAM ceiling
   enforced by the perf harness.
5. **SharedArrayBuffer hosting requirement** → COOP/COEP documented for any deploy
   target; fallback = message-passing state bus (10 % slower, still 60 FPS).

---

## Appendix A — Version verification notes (r187, checked Nov 2026)

- Three.js ships every ~7–11 weeks; r182 (2025-12-10) → **r187 (`three@0.187.0`,
  2026-10-30)** is current. The "r183+" floor in this document is valid; pin r187 at
  scaffold time.
- r187 headlines used by this design: clustered lighting addon with spotlight support;
  meshlet + visibility-buffer draw pipeline addons; EON rough-diffuse BRDF in
  `MeshPhysicalMaterial`; PMREM rebuilt on cube render targets; `Texture.mipmapsAutoUpdate`;
  depth-only render targets in `WebGPURenderer`.
- WebGPURenderer API changes relevant to Phase 5: `renderAsync()`/`computeAsync()`
  deprecated (self-init or `await renderer.init()`); `PostProcessing` → `RenderPipeline`.
