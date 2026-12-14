# OUTRUN // 86 — Technical Design Document (TDD)

| | |
|---|---|
| **Project folder** | `Outrun-86/` (logical name `outrun-86/`) |
| **Version** | **2.2 — lean rewrite, AAA-PC re-position.** Supersedes `Outrun-86_OLD/TDD.md` (v1.1), whose CSM / clustered Forward+ / meshlet / SSR / WebRTC+TURN / SharedArrayBuffer design was rejected as AAA overkill for a solo/small team. Rev 2.1: post-review fixes — composer pass order (§3.1), particle frustum culling (§3.4), Rapier wheel axle convention (§5.1). Rev 2.2 (2026-12-12): operator re-position — design pillars rewritten (slice gate, real assets, mid-range PC budgets), "Explicitly NOT doing" split into still-cut / scope-cut / revisit-queue. |
| **Audience** | Engineering (1–3 people), Art, Audio |
| **Engine pin** | Three.js **r187** (`three@0.187.0`), WebGL2 only |
| **Physics** | `@dimforge/rapier3d-compat` (WASM inlined — no COOP/COEP, no wasm fetch) |
| **Netcode** | Plain WebSockets (`ws`). **No WebRTC, no STUN/TURN, no rollback, no server sim.** |
| **Hard budgets** | 60 FPS on a mid-range laptop (GTX 1650 / Iris Xe / M1 class) · GPU ≤ 8 ms @ 1080p · first load < 150 MB (cap raised 25 → 50 → 150 MB on 2026-12-14, operator: "increase the dist size" / phase-23 GLB car fleet) · sim ≤ 3 ms CPU, submit ≤ 3 ms CPU |
| **Screenshot / index card** | Week-1 prototype screenshot + root `index.html` card live (2026-12-10); refreshed with the title-screen shot at Week 4 and the night-pursuit shot at Week 5. |

**What it is:** a browser 3D street racer with police pursuit — OutRun sunset fantasy meets
Need for Speed attitude — rendered with Three.js, driven by a Rapier raycast vehicle, raced
over WebSockets. 1986 arcade soul, 2026 browser budgets.

**Design pillars (rev 2.2, 2026-12-12 — operator re-position: this is an AAA-looking PC
game in a browser, not a mobile-era toy):**

1. **Speed is the product.** Every effect must sell velocity, weight, or neon — or it's cut.
2. **The slice is the gate.** One circuit, one mode, presentation-complete; operator
   screenshots sign it off before any breadth is added. Procedural placeholders exist to
   prototype mechanics — they never ship in the slice.
3. **Real assets where the camera lingers.** Hero car and lingering props come through the
   licensed-asset pipeline (CC0/CC-BY; provenance in `public/manifest.json` and the in-game
   credits screen). World geometry (track, terrain, skyline) stays procedural: zero payload,
   and it reads fine under the grade pass.
4. **Budgets are floors, not identities.** Mid-range PC targets (GPU ≤ 8 ms, ≤ 2,000 draw
   calls, first load < 150 MB). Spend budget on look first; cut only what measurement says
   is expensive. The retired ≤ 90 draw-call cap was PS1-era thinking (§3.9 note).
5. **Fake the invisible, real the visible.** Emissive + bloom + fog instead of SSR /
   cascades / volumetrics stays the plan — but "cheap" must never mean "placeholder".
6. **Ship when it hits the mark: looks real, plays fun.** The gate is quality, not a
   calendar. (a) *Looks real*: operator screenshots of the presentation-complete slice
   pass the eye. (b) *Plays fun*: the lap wants running again. The 14-week roadmap is a
   planning estimate, not a deadline; scope is a ceiling; research-needed features become
   BACKLOG items with revisit triggers, not silent cuts.

**Explicitly NOT doing (rev 2.2 revisit — three buckets instead of one flat list):**

*Architectural / hosting (still cut):* WebRTC / STUN / TURN · SharedArrayBuffer (GitHub
Pages can't set COOP/COEP headers anyway) · server-side physics · rollback netcode.

*Solo-team scope (still cut):* custom render graph / G-buffer / deferred MRT · CSM cascades ·
clustered / Forward+ lighting · SSR · GTAO · meshlets / hardware occlusion queries ·
volumetric clouds or fog raymarch · L-system / WFC generators · erosion sims · damage
models · AudioWorklets (main-thread Web Audio is plenty at this voice count).

*Revisit queue (was permanent-cut, now BACKLOG-gated):* motion blur · TAA — both are
table stakes for an AAA racing look on mid-range PC. Each needs a measured cost spike on
target-laptop hardware before adoption (BACKLOG #14); until then, cut.

---

## 1. Lean System Architecture

```mermaid
flowchart LR
  subgraph B["Browser — one client"]
    IN["Input\nKB / Gamepad / Touch"]
    LOOP["Fixed 60 Hz loop\naccumulator + interpolation"]
    PHY["Rapier3D WASM\nraycast vehicle\n(main thread)"]
    SIM["Sim\ntraffic · police · race rules"]
    RND["Three.js renderer\nEffectComposer\nGPU ≤ 8 ms"]
    AUD["Web Audio\nengine · siren · chiptune"]
    NET["WS client\n120 ms snapshot buffer"]
    UI["HUD / menus\nSynth-mode toggle"]
  end

  subgraph S["Server — Node + ws, one small process"]
    ROOM["Rooms & lobby\nready · countdown · results"]
    AUTH["Race authority\ncheckpoints · laps · heat · order\n+ sanity clamps (NO physics)"]
  end

  CDN["Static hosting\nVite build < 150 MB"]

  IN --> LOOP --> PHY --> SIM
  SIM --> RND
  SIM --> AUD
  SIM <--> NET
  NET <--> |"20 Hz binary snapshots\n+ JSON race events"| ROOM
  ROOM --> AUTH
  UI --> LOOP
  CDN -- "static deploy" --> B
```

**Tick order (60 Hz sim, rAF render):** `input → physics step(s) → sim (AI/traffic/race/net send)
→ render with interpolation alpha`. The accumulator runs at most 3 steps per frame (no death
spiral); render interpolates between the last two physics poses.

**Deliberate simplifications (v1.1 reversals):**

| v1.1 said | v2.0 says | Why |
|---|---|---|
| Physics worker + SharedArrayBuffer | Main-thread Rapier behind a `PhysicsWorld` interface | SAB needs COOP/COEP headers GitHub Pages can't set; at this scale Rapier costs ~1–2 ms. Worker is a drop-in later *if* profiling demands it. |
| WebRTC DataChannels + TURN | One WebSocket, binary snapshots | WS is reliable-ordered and "just works" through NATs. 20 Hz × ~100 B is nothing. Interpolation hides the jitter. |
| Headless server sim + rollback | Server never simulates | Authority = race *rules* (checkpoints, laps, heat, order) + sanity clamps only. Local physics predicts instantly; divergence tolerance by design, not by reconciliation. |
| Custom render graph | Fixed `EffectComposer` chain | 4 passes, toggled by mode. No RT pooling to maintain. |
| CSM / clustered / SSR / volumetrics | 1 dir light + fog + emissive fakery | See §3. |

---

## 2. Directory Structure (Vite + TypeScript)

TypeScript strict. Vite for client build; `server/` is plain Node + `ws`, built with `tsc`
(no bundler drama). `src/types.ts` is the single shared contract module, imported by both
client and server (`server/` imports it directly — same repo, no workspace package needed).

```
outrun-86/
├─ index.html                  # boot shell + loading screen
├─ vite.config.ts
├─ tsconfig.json
├─ package.json                # three@0.187, @dimforge/rapier3d-compat; devDeps: ws, typescript, vite
├─ public/
│  ├─ models/                  # hero.glb, cruiser.glb (Draco-compressed)
│  ├─ textures/                # KTX2 atlases: road strips, impostor ridges, skyline, cloud puffs
│  └─ manifest.json            # asset provenance + declared BlendSwap licenses (see Appendix B)
├─ server/
│  ├─ index.ts                 # rooms, lobby, countdown, race authority, 20 Hz broadcast
│  └─ README.md                # deploy note: one small VPS/fly.io box, ~$5/mo
├─ tools/
│  └─ pipeline.mjs             # gltf-transform draco/ktx runner + payload audit script
├─ src/
│  ├─ main.ts                  # boot, quality-tier select, mode routing
│  ├─ types.ts                 # sync packets, track schema, save schema (shared w/ server)
│  ├─ core/
│  │  ├─ loop.ts               # fixed 60 Hz accumulator + interpolation alpha
│  │  ├─ input.ts              # KB / gamepad / touch
│  │  ├─ events.ts             # tiny pub/sub bus
│  │  └─ save.ts               # localStorage: settings, ghosts, championship meta
│  ├─ render/
│  │  ├─ renderer.ts           # WebGLRenderer + EffectComposer chain + dynamic res
│  │  ├─ cameraRig.ts          # chase cam, FOV curve, speed shake, reset snap
│  │  ├─ sky.ts                # Sky addon presets + night/aurora dome + mood table
│  │  ├─ materials.ts          # shared PBR set, PMREM env per mood, clearcoat paint
│  │  ├─ post/crtPass.ts       # Synth-mode CRT ShaderPass
│  │  └─ effects/              # cloud billboards, light pools, impostors, speed lines
│  ├─ physics/
│  │  ├─ world.ts              # Rapier init, ground zones, surface lookup
│  │  └─ vehicle.ts            # 4-ray controller, feel knobs, auto-reset
│  ├─ world/
│  │  ├─ track.ts              # Catmull-Rom spline, banking, frames, chunk ring
│  │  ├─ terrain.ts            # fBm heightmap chunks + road-corridor flatten
│  │  ├─ props.ts              # InstancedMesh scatter + 2-level LOD + pooling
│  │  ├─ traffic.ts            # kinematic spline traffic + light phases
│  │  └─ weather.ts            # rain / snow camera-anchored particles
│  ├─ cars/
│  │  ├─ controller.ts         # input → engine/steer/brake/handbrake mapping
│  │  ├─ liveries.ts           # paint presets (clearcoat params)
│  │  └─ ghost.ts              # Time Trial record / playback
│  ├─ ai/
│  │  ├─ rival.ts              # pure-pursuit racing line + pacing offsets
│  │  └─ police.ts             # intercept, pit, roadblocks, spikes, HeatDirector
│  ├─ net/
│  │  ├─ client.ts             # WS connection, rooms, reconnect backoff
│  │  ├─ codec.ts              # binary snapshot encode/decode (shared w/ server)
│  │  └─ interpolation.ts      # 120 ms buffer, shortest-arc yaw, dead reckoning
│  ├─ audio/
│  │  ├─ engine.ts             # synth engine (RPM harmonics) + tires + wind
│  │  ├─ siren.ts              # dual-tone wail, distance volume + pitch bend
│  │  └─ chiptune.ts           # C64/synthwave sequencer (Synth mode)
│  ├─ ui/
│  │  ├─ hud.ts                # gauges, heat meter, position, lap, minimap spline
│  │  ├─ menu.ts               # live 3D title-screen wiring
│  │  └─ radio.ts              # Synth-mode toggle widget
│  └─ modes/
│     ├─ quickRace.ts
│     ├─ timeTrial.ts
│     ├─ mostWanted.ts
│     ├─ drag.ts
│     └─ championship.ts
└─ TDD.md                      # this document
```

**Module rules:** `core/` depends on nothing; `render/`, `physics/`, `world/`, `ai/` depend on
`core` + `types`; `modes/*` orchestrate the rest and never touch Three.js directly except via
`render/`; `net/codec.ts` is copied verbatim into `server/` by `tools/pipeline.mjs` (or
imported path-wise — one rule, documented, no duplication drift).

---

## 3. Lightweight Rendering & Shader Checklist (GPU < 8 ms)

### 3.1 Renderer & post chain — all Three.js built-ins

```ts
// renderer.ts — the whole setup
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.ACESFilmicToneMapping;  // applied by OutputPass
renderer.toneMappingExposure = 1.15;
renderer.shadowMap.enabled = true;
// NOTE: three r187 removed PCFSoftShadowMap (setting it warns and falls back to
// PCF). Use PCFShadowMap; softness comes from map size / radius in the Week-4 look pass.
renderer.shadowMap.type = THREE.PCFShadowMap;

const rt = new THREE.WebGLRenderTarget(w, h, { samples: 4, type: THREE.HalfFloatType }); // MSAA + HDR
const composer = new EffectComposer(renderer, rt);
composer.addPass(new RenderPass(scene, camera));
composer.addPass(new UnrealBloomPass(new THREE.Vector2(w, h), 0.55, 0.4, 1.0)); // strength, radius, HDR threshold
composer.addPass(new OutputPass());                  // ACES tone map + sRGB (reads renderer.toneMapping)
// Synth mode: CRT goes AFTER OutputPass — scanlines/chromatic aberration tune against the
// final sRGB image (classic retro contrast). Earlier in the chain it would run on linear
// HDR values, where the same constants look washed out.
if (synthMode) composer.addPass(crtPass);           // last pass → renders to screen
```

- **Pass-order rule:** everything before `OutputPass` runs on linear HDR values; `OutputPass`
  applies `renderer.toneMapping` (set on the renderer instance above — it reads it from there,
  you don't pass it) plus the sRGB conversion, and must be last — except the CRT pass, which
  deliberately follows it in sRGB space (§3.8).
- **Bloom = "selective" without the two-pass layer trick:** threshold `1.0` on the HalfFloat
  buffer means only emissives with `emissiveIntensity > 1` (neon, lightbars, taillights, sun
  glint) bloom. Everything else stays clean. Zero extra scene renders.
- **Antialiasing:** composer MSAA (`samples: 4`) — no FXAA/SMAA pass, no TAA.
- **Fog:** `scene.fog = new THREE.FogExp2(horizonColor, density)` per mood; color synced to
  the sky horizon on preset change. Fog is the atmosphere, the pop-in hider, and the fake
  DoF for the menu — all for one uniform.

### 3.2 Lighting budget — max 4 real lights, everything else is fake

| Real light | Notes |
|---|---|
| 1 × `DirectionalLight` (sun/moon) | Only shadow caster. 2048² PCF, ortho frustum ±90 m **following the player**, texel-snapped to kill shimmer. |
| 1 × `HemisphereLight` | Sky/ground fill, no shadow. Free-ish ambient. |
| 2 × `SpotLight` (player headlights) | Night moods only, `castShadow = false`, distance 60 m, penumbra 0.4. |
| 1 × `SpotLight` (nearest cruiser) | Only when within 40 m of the player. |

**Fake list (zero light cost):** streetlamps = emissive bulb quads + **baked light-pool decals**
(additive radial-gradient planes placed by `props.ts` at lamp positions); neon signs = emissive
instanced quads; police strobes = emissive lightbar material flip on a shared phase uniform
(all bars in frame blink coherently — cheap and looks intentional); tail/brake lights = emissive
material swap. A 200-lamp boulevard costs 0 dynamic lights.

### 3.3 Materials & environment — no SSR, ever

- **Env map:** `PMREMGenerator.fromScene(skyScene)` **once per mood preset** (sunset / night /
  overcast / twilight), cached, assigned to `scene.environment`. Never per-frame.
- **Car paint (hero + rivals + nearest ~8 cars):** `MeshPhysicalMaterial` with
  `clearcoat: 1.0, clearcoatRoughness: 0.06`, metalness/roughness from the asset. Distant
  traffic: plain `MeshStandardMaterial`. Far impostors: `MeshBasicMaterial`.
- **Wet road (the whole trick):** no reflector, no SSR. Road texture variant darkens albedo
  ×0.6 and drops roughness to 0.05–0.15 in painted puddle masks; `envMapIntensity` up. The
  PMREM sky + bloom do the reflecting. Rain streaks + tire-spray particles sell motion.
- **Glass:** fake — env map + opacity + slight fresnel via `MeshPhysicalMaterial` sheen.
  No `transmission` (it forces an extra scene render).

### 3.4 Sky, clouds, weather

- **Sunset/day moods:** `three/addons/objects/Sky.js` tuned for the red-pink OutRun look —
  `sunElevation ≈ 4°`, `turbidity ≈ 6`, `rayleigh ≈ 2.2`, `mieCoefficient ≈ 0.005`,
  `mieDirectionalG ≈ 0.85`. One preset table in `sky.ts`.
- **Night/aurora moods:** small custom skydome `ShaderMaterial` (§3.6 #1) — gradient + hash
  stars + optional aurora band. The Sky addon has no stars; the dome covers night, city,
  and Nordic in one shader.
- **Clouds:** 6–10 huge flat billboard quads (400–900 m) with a painted soft-puff alpha
  texture, slow UV scroll, fog-blended. **No volumetrics, no raymarch.**
- **Rain:** one `LineSegments` draw — ~1500 streaks wrapped in a camera-anchored box by the
  vertex shader (time uniform only, zero CPU per particle). **Snow:** one `Points` draw,
  ~1200 flakes with sine drift. Both in `weather.ts`, opacity driven by the weather state.
  Both wrap positions in the vertex shader, so their geometry bounding spheres are
  meaningless — set **`frustumCulled = false`** on each (and on the speed lines, §3.5), or
  Three.js will cull the entire system once the geometry's origin leaves the camera frustum.

### 3.5 Selling speed (the FOV curve)

- `fov = 62 + 20 × clamp(speed / 70 m·s⁻¹, 0, 1)` — lerp'd, so acceleration *pushes* the view.
- Camera shake: noise-offset scaled by speed × surface roughness (gravel > asphalt).
- Look-ahead: camera targets a point ahead on the spline tangent, smoothed.
- Optional garnish (1 draw call, off by default): instanced speed-line quads streaming past
  the camera above 220 km/h, additive, opacity ∝ speed — camera-anchored, so
  `frustumCulled = false` like the weather systems (§3.4).

### 3.6 Custom shaders — exactly four, ~220 lines of GLSL total

| # | Shader | File | Job | Cost |
|---|---|---|---|---|
| 1 | `NightDome` | `render/sky.ts` | zenith/horizon gradient + hash star field + aurora FBM curtain band | ~70 lines, <0.1 ms |
| 2 | `Ocean` | `world/track` (Bay) | 3-sine vertex waves; fragment = fresnel + sun glint + sky-gradient fake reflection (**this is the "no SSR" reflection**) | ~60 lines, ~0.3 ms |
| 3 | `WeatherParticles` | `world/weather.ts` | camera-box wrapping for rain streaks / snow drift | ~40 lines, ~0.2 ms |
| 4 | `CRT` | `render/post/crtPass.ts` | scanlines + chromatic aberration + vignette + slight barrel + noise (Synth mode) | ~50 lines, ~0.5 ms |

Everything else is Three.js built-ins: `EffectComposer`/`RenderPass`/`UnrealBloomPass`/
`ShaderPass`/`OutputPass`, `ACESFilmicToneMapping`, `PCFShadowMap`, `FogExp2`,
`PMREMGenerator`, `InstancedMesh`, `Sky` addon, `MeshPhysicalMaterial` (clearcoat),
HalfFloat MSAA render targets, `CanvasTexture`/`DataTexture` for all procedural textures.

### 3.7 Live 3D title screen (the menu *is* the game)

No video, no static art — the menu renders a bounded scene with the same 8 ms budget:

- **Scene:** The Bay at the signature sunset preset. Hero car idling on wet neon asphalt
  (wet-road material from §3.3), suspension "breathing" via a 1-DOF idle bob sine.
- **Background:** 2 police cruisers parked behind the fog — emissive lightbar strobes on the
  shared phase, deliberately dimmed; fog + bloom radius fake the out-of-focus blur (no DoF pass).
- **Camera:** slow closed Catmull-Rom orbit spline around the car (~40 s loop), lookAt car.
- **Audio:** engine idle synth + distant siren; the radio widget invites the Synth-mode toggle.
- Doubles as the automated perf benchmark in the harness (worst-case: bloom + wet road + strobes).

### 3.8 Easter egg — "C64 / Synth Mode"

Toggle: click the in-car radio widget or press `9`. Instant, persisted in the save, physics untouched.

1. **Post:** append the `CRT` ShaderPass (§3.6 #4) *after* `OutputPass` (§3.1) — it operates
   on the final sRGB image for classic scanline contrast, not on linear HDR values.
2. **HUD:** gauges swap to a small canvas cluster (~256×224) upscaled with
   `image-rendering: pixelated` — chunky C64-palette digit readouts instead of needles,
   16-color ramp, monospace font.
3. **Music:** `audio/chiptune.ts` — Web Audio sequencer: pulse-wave bassline (i–VI–III–VII,
   ~132 BPM), triangle arpeggio lead, noise-hat percussion; synthwave option swaps the pulse
   for a saw+bass. Mixed ~−8 dB *under* the engine with a simple gain-duck so the engine stays readable.
4. **Bonus garnish (optional):** route the engine synth through a `WaveShaperNode` for a
   lightly crunchy, era-appropriate tone while the mode is on.

### 3.9 Budget table (1080p, mid-range GPU) & quality tiers

| Stage | ms |
|---|---|
| Scene render (≤ 2,000 draw calls, < 900k tris, 4 lights + hemi) | 4.3 |
| Shadow map (2048², 1 dir light) | 0.7 |
| `UnrealBloomPass` (half-res mips) | 1.1 |
| `CRT` pass (Synth mode only) | 0.5 |
| `OutputPass` | 0.1 |
| **Total** | **≤ 6.7 (7.2 with CRT) — headroom under 8** |

Draw-call cap re-positioned 2026-12-12 (operator): the target is a mid-range-PC
game — industry band 2,000–5,000 calls/frame — so the cap sits at the low end
of that band (2,000). The former ≤90 cap was a self-imposed mobile/console-era
figure ("PS1 targeting"); per-phase draw-call audits continue regardless, since
the count is still the cheapest regression signal we have.

CPU: sim ≤ 3 ms, render submit ≤ 3 ms. **Dynamic resolution:** start pixelRatio 1.0; if frame
EMA > 15 ms for 2 s, step down (1.0 → 0.85 → 0.75); step back up below 12 ms.

| Tier | Shadow | Particles | Clouds | Res floor |
|---|---|---|---|---|
| Low (integrated) | 1024² | ½ | 4 quads | 0.75 |
| Medium | 2048² | full | 6 quads | 0.85 |
| High (target) | 2048² | full | 8 quads | 1.0 |

---

## 4. Pragmatic PCG & Culling Strategy

### 4.1 Spline tracks (the spine of everything)

1. **Control points** per track, seeded (track ID = seed → reproducible bakes).
2. **Catmull-Rom** through them, resampled at ~2 m spacing → arc-length table.
3. **Frames:** tangent + up per sample; **banking** = curvature-driven superelevation, clamped ±12°.
4. **Road ribbon:** one `BufferGeometry` per chunk (256 m along the spline), width/crown from
   the track def; lane markings via a tiled `CanvasTexture` strip (procedural — 0 bytes downloaded).
5. **Modules snapped to the spline frame:** tunnels (extruded box + emissive strip lights),
   bridges (deck + instanced piers), guardrails (instanced posts + ribbon rail), intersections
   (City Lights only, with light phases).
6. **Terrain:** fBm simplex heightmap on an 8 m grid, chunked at 256 m; corridor flatten by
   distance-to-spline falloff so the road never floats; vertex colors by slope/height + one
   tiled ground texture. No splatmap system — vertex-color blending is enough at this scale.

### 4.2 Props: InstancedMesh + 2-level LOD + pooling

- Per prop type (pines, palms, streetlamps, bollards, hay bales, neon signs, grass cards):
  one `InstancedMesh` for **near** (3D low-poly, < 150 m) and one for **far** (single crossed
  billboard card), swapped per chunk distance. Fog hides the swap.
- Scatter rules: streetlamps/bollards at fixed spline intervals; trees/hay via seeded
  rejection sampling outside the road corridor + slope limit; grass cards only in
  Highland/Bay corridors. All counts data-driven per track.
- **Pooling:** chunk teardown returns instance matrices to per-type pools; no GC churn mid-race.

### 4.3 Distant detail = impostors, always

- Mountain ranges / city skylines: 2–4 large curved billboards with painted ridge/skyline
  alpha textures (`MeshBasicMaterial`, fog off, color graded per mood to match the horizon),
  **yaw-locked to the camera** — the classic skybox trick, parallax-free and free.
- City window lights are painted into the skyline texture (hash pattern), never geometry.

### 4.4 Chunk culling (along the spline, not the frustum alone)

- Track = ordered chunk list. Active window: **1 chunk behind, 5 ahead** (~1.5 km).
  Build/teardown amortized ≤ 8 ms/frame, time-sliced.
- Explicit hide for chunks behind the camera plane (dot product) — Three's frustum culling
  still handles the rest. No occlusion queries, no meshlets. **Pitfall (fixed):** key the dot
  off the chunk's **far edge, never its start/center** — a chunk is 256 m long, so a start/center
  test blanks the *whole* chunk (road + ground under the car) once the car is ~56 m in: it drives
  on invisible asphalt. Also **never hide a chunk at/ahead of the car's chunk** — a forward ribbon
  whose far edge wraps behind the camera on a hairpin would otherwise blank while still in view.
  Only the trailing chunk culls (hidden once its far edge is >40 m behind the camera).
- Traffic/police spawn-despawn rings ride the same chunk window.

**Draw-call budget:** road 2 · terrain 6 · props ~12 instanced · cars ~10 · traffic ~20 ·
sky 1 · clouds ≤ 8 · ocean 1 · particles 2 · impostors 4 · light pools ~6 → **≈ 70–90 calls.**

---

## 5. Physics, AI & WebSocket Sync Design

### 5.1 Physics — Rapier raycast vehicle, 60 Hz fixed

```ts
import RAPIER from '@dimforge/rapier3d-compat';
await RAPIER.init();                                   // WASM inlined; no fetch, no COOP/COEP

const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
world.timestep = 1 / 60;

// Chassis: dynamic body + 2–3 cuboids (NOT one box — less pole penetration, better feel)
const chassis = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(start));
world.createCollider(RAPIER.ColliderDesc.cuboid(0.95, 0.35, 2.1).setTranslation(0, 0.10, 0), chassis);
world.createCollider(RAPIER.ColliderDesc.cuboid(0.80, 0.30, 1.1).setTranslation(0, 0.55, -0.2), chassis);

const car = world.createVehicleController(chassis);    // 4 raycast wheels — no wheel colliders
const DOWN = { x: 0, y: -1, z: 0 };  // suspension ray direction
const AXLE = { x: -1, y: 0, z: 0 };  // wheel axle — along X, perpendicular to DOWN and the
                                     // rolling direction Z (matches the official three.js
                                     // example). If engine/steering signs come out inverted
                                     // during Week-2 tuning, flip this sign or negate input.
// Front pair at -Z (three.js forward convention): 0 = FL, 1 = FR (steerable); 2 = RL, 3 = RR (drive).
car.addWheel({ x: -0.85, y: 0, z: -1.35 }, DOWN, AXLE, 0.35, 0.34); // FL
car.addWheel({ x:  0.85, y: 0, z: -1.35 }, DOWN, AXLE, 0.35, 0.34); // FR
car.addWheel({ x: -0.85, y: 0, z:  1.35 }, DOWN, AXLE, 0.35, 0.34); // RL
car.addWheel({ x:  0.85, y: 0, z:  1.35 }, DOWN, AXLE, 0.35, 0.34); // RR
for (let i = 0; i < 4; i++) { car.setWheelSuspensionStiffness(i, 55); car.setWheelSuspensionRelaxation(i, 10); }

// Every tick:
car.setWheelEngineForce(2, torque * gearRatio); car.setWheelEngineForce(3, torque * gearRatio); // RWD
car.setWheelSteering(0, steerAngle); car.setWheelSteering(1, steerAngle);                        // front pair
for (let i = 0; i < 4; i++) car.setWheelBrake(i, brake);
for (let i = 0; i < 4; i++) car.setWheelFrictionSlip(i, BASE_SLIP * surfaceMul); // per-wheel surface from ray-hit tag
car.updateVehicle(dt, RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC);
world.step();
```

**Surface table** (ground split into surface zones; wheel rays resolve via collider → surfaceId):

| Surface | μ multiplier | Where |
|---|---|---|
| Asphalt (dry) | **1.00** | default |
| Wet tarmac | **0.70** | rain, sea spray, City Lights default |
| Gravel / dirt | **0.55** | Highland Rally |
| Snow | **0.35** | Nordic passes |
| Ice | **0.12** | Nordic frozen lake sections |

**Feel knobs (data-driven, tuned in Week 2 against NFS-MW-era reference):** speed-sensitive
steering (max 0.55 rad → 0.18 rad at 60 m/s), downforce = frictionSlip + suspension stiffness
bonus ∝ v², drag `F = −k·v²` tuned for ~300 km/h top, handbrake = rear brake 100% + rear
frictionSlip ×0.55 (drift), **auto-reset:** flip detection (up-vector < 0.1 for 2 s) or > 15 m
off-track → snap back to the spline **at a standstill** (carrying speed into a respawn reads
as a bug and re-launches the car into the next corner).

**Week-2 tuning notes (verified in-browser with deterministic stepping):**
- Rapier's brake is a velocity damper; `brake`/`handbrake` are its per-step **impulse caps
  (N·s)**, not newtons (~60 ≈ 1 g, speed-independent). Un-capped, the damper impulse slams
  the front suspension and launches the car (pitch −53°, airborne).
- Rapier hard-codes `roll_influence = 0.1` (lateral impulse applied 0.09 m from the CoM),
  so physical body roll is ~0.5°. Body roll/pitch is therefore a **visual layer on the body
  shell** (lean ∝ lateral accel, dive/squat ∝ longitudinal accel, smoothed, ~6°/3.4° at the
  friction limit); wheels stay on the physics pose.
- Respawns are full stops (manual R and auto-reset alike).

**Week-3 tuning notes (verified in-browser with deterministic stepping):**
- Wheel ray reach is **rest + radius = 0.69 m** below the attachment point (rapier 0.36 /
  compat 0.21; `maxSuspensionTravel` does *not* extend it). Spawn height 1.0 m sits ~0.3 m
  above that — a deliberate small symmetric drop onto the suspension, never a free-fall.
- **`TrackDef.spawnIndex` (10 = 20 m in):** point-to-point tracks have no geometry behind
  sample 0 and the rear axle sits ~1.4 m behind the chassis centre — spawning at 0 leaves the
  rear wheels ray-casting into the void, the catch is front-only, and the car tumbles off the
  ribbon edge. All respawns clamp to `spawnIndex`.
- **Banked corridor apron:** terrain inside the corridor follows the *banked road plane*
  (parallel to the ribbon, 5 cm under the asphalt), not a flat height. With a flat corridor a
  ±12° bank lifts the high edge up to 1.25 m — a cliff an off-road car wedges under (observed:
  chassis pinned between asphalt + gravel contacts, full drive force cancelled). The apron
  blends into fBm ranges past `corridorHalf`; no cliffs anywhere near the ribbon.
- **Ribbon winding:** road-strip triangles must wind for up-facing normals
  (`tangent × side = +Y`); the reverse order backface-culls the road from above while its
  trimesh collider keeps working — invisible asphalt with perfect physics.
- Chunk ring: 1 behind / 5 ahead along the spline, ≤ 1 chunk built per frame, colliders
  added/removed per chunk (verified churn 16 → 6 colliders at track end). Ridge impostor
  ring + fog hide the build distance; no pop-in observed on a full-speed run.
- Verification: rail-driver (yaw-error steering, curvature-aware speed) completes
  spawn → finish in 105 s sim with 0 resets, 94 km/h top; 17 draw calls / ~4 k triangles
  mid-run — far inside the 8 ms GPU budget.

**Week-4 look-pass notes (verified in-browser, deterministic + live rAF):**
- **Per-mood exposure is mandatory.** The Sky addon's HDR radiance assumes
  `toneMappingExposure ≈ 0.5`; at the default 1.15 the sunset white-outs to milk.
  `SkyRig.setMood` swaps exposure with the preset (night 1.15 / sunset 0.55).
- **Skies are camera-centred meshes**, one visible per mood: NightDome sphere
  (§3.6 #1 — GLSL drafted by the qvox subagent: seam-free 3D-FBM aurora with a
  `uAuroraDir` sector uniform so moods can aim the curtain) at r=1200, Sky addon
  box at scale 1600 (corners inside the 1400 far plane). Both `depthWrite:false`,
  renderOrder −2, behind the ridge impostor ring, which itself now follows the
  camera in x/z so the horizon parallax stays flat.
- **PMREM env per mood, baked once behind the loading screen** (`SkyRig.prewarm`):
  addon moods bake from a scaled-down Sky instance, dome moods from a small sphere
  sharing the dome material. `scene.environment` is cached per preset — never
  per-frame (§3.3). Clearcoat hero paint + sheen glass read the baked sky.
- **Title screen is a state machine, not a second scene**: `title`/`drive` modes
  share one world. Boot order matters — pre-stream the spawn chunks (colliders
  land synchronously, ≤1 chunk per `update()`) *before* settling the car, or the
  90-step settle free-falls through a world that does not exist yet (observed:
  car at y=−10 after boot). Title owns the camera; `Enter`/click switches mood,
  snaps the chase cam and hands input back. Cruisers are title-only props,
  disposed on start.
- Verified: title orbit + strobes + idle bob at 60 FPS; Enter → night mood in one
  frame (env pre-baked); drive resumes at 65 km/h after 3.5 s throttle with the
  ring streaming (6 active chunks, 0 queued, 14 colliders).

**Collisions:** chassis vs. world = impulse resolution. Traffic and police are **kinematic**
bodies with velocity + spin knockback that decays — never full rigid bodies. Player↔traffic
hits transfer impulse + speed penalty + sfx. No damage model.

### 5.2 AI

- **Rivals:** pure-pursuit on a precomputed racing-line spline; per-sample curvature → target
  speed profile with braking zones baked at track build; ±4% rubber-banding (pacing offsets,
  not physics cheats); optional slipstream draft.
- **Civilian traffic:** kinematic lane-followers on spline offsets; obey light phases
  (stop-line decel); despawn/respawn ring around the player; impulse knockback only.
- **Police — HeatDirector (1–5):**

| Heat | Trigger (example) | Behavior |
|---|---|---|
| 1 | speeding near a patrol / minor contact | 1 cruiser, chase only |
| 2 | sustained speeding | 2 cruisers, tighter pursuit |
| 3 | police contact / 60 s pursuit | **pit attempts** (match lateral offset; contact = lateral impulse + speed loss) |
| 4 | repeated evasion | **+ roadblocks** — precomputed block spots (straight > 120 m, no intersection within 150 m), wall of 3–5 cruisers with one avoidable car-width gap |
| 5 | endgame | **+ spike strips** (rear frictionSlip ×0.3 for 4 s, top speed 45%, pull-to-side), max units |

  Heat decays when evading (no patrol in LOS for 10 s). Lightbars = emissive flip on a shared
  phase uniform; sirens = dual-oscillator wail, distance volume + pitch bend. Spawn 1–2 chunks
  behind/ahead, despawn beyond 2. **Escaped vs. busted** ends the mode.

**Week-5 pursuit notes (verified in-browser, deterministic stepping + live rAF):**
- **Cruisers are kinematic, not rigid** (§5.1): velocity is scripted along the spline and the
  body shoves the dynamic chassis on contact. Kinematic-vs-kinematic never collides, so chase
  units hold ≥8 samples behind an active roadblock wall and a speed-gated stand-off (fall back
  inside 5 m) stops a chase unit from parking on the chassis and stalling the player.
- **Rubber-band tails, it does not flee.** `gap = player − unit` (+ = player ahead): a positive
  gap means the unit fell behind and closes; negative means it overshot and eases. On a slow or
  stopped player the trailing units drive in (bust range) instead of holding distance — that is
  what makes a natural arrest reachable. Pit contact applies an N·s impulse (−12 % momentum +
  1.8 m/s sideways) then a 2.5 s **peel-off** so the shove can't chain into a stall.
- **The roadblock gap had to be centred and wide.** The precomputed straight spots sit on banked
  curves; an off-centre 2.8 m gap is unthreadable because bank alone slides the car ~1.4 m over a
  40 m approach. 4 cruisers now blanket the full 12 m road leaving one **centred 4.4 m** opening
  (±1.25 m car-centre window) — verified threadable at a moderate steering gain (max deviation
  ~1.0 m) while zero-steer runs still clip, which is the intended skill floor.
- **Heat escalation is threefold:** contact (pit) raises it instantly; `hotT` (speed > 30 m/s with
  a cruiser inside 160 m for 6 s) and `pursuitT` (> 60 s) each raise it on a timer; evasion
  (nearest > 110 m for 10 s) decays it, and at heat 1 that ends the run as **escaped**. **Busted**
  = ≥2 cruisers within 5 m of a <6 m/s player for 2.5 s. All verified end-to-end.
- **Audio never allocates per frame.** Engine (3 oscillators + noise bed) and siren (dual-triangle
  wail, distance volume, approach pitch-bend) build every node once; `update()` only nudges params
  with `setTargetAtTime`. The siren's wail/gate phases advance from `ctx.currentTime` deltas so the
  wail is frame-rate independent and survives tab suspends. Context is created/resumed on the
  first gesture (`startRun`).
- **Flow bug fixed:** the result-screen Enter is the *same* window keydown event that re-activates
  TitleScreen (both listeners on `window`), which instantly relaunched a run. TitleScreen now
  swallows input for 400 ms after `enter()`, so result → Enter → title → Enter → drive.
- Verified: pit knock + heat rise; roadblock threaded; natural bust; escape; spike debuff
  (rear slip ×0.3 / vmax ×0.45 / pull-to-side for 4 s); heat 1→2 at the 60 s mark; 60 FPS and zero
  console errors through title → drive → result → title on the night-mood Mountains.

### 5.3 WebSocket sync — authority without simulation

**Authority split (server owns rules, never physics):**

| Concern | Owner |
|---|---|
| Lobby, ready, countdown, track/weather preset | Server |
| Checkpoint order, lap count, finish order, heat level broadcast | Server (validated) |
| Car physics, collisions, AI, visuals | **Client only** |
| Anti-cheat | Sanity clamps: max-speed clamp, checkpoint ordering + min sector time, teleport > 50 m between snapshots → resync message |

**Snapshots — 20 Hz binary, ~12 bytes/car:**

| Field | Type | Quantization |
|---|---|---|
| id | u8 | player slot |
| x, y, z | 3 × i16 | track bbox origin, 0.1 m resolution (±3.2 km — plenty) |
| yaw | u16 | 360° / 65536 |
| speed | i16 | 0.1 m/s |
| flags | u8 | indicators, punctured, offroad, role (fugitive/police in Most Wanted) |

8 cars ≈ 100 B/snapshot ≈ **2 KB/s per client.** Dev mode may use JSON (`{p:[x,y,z],...}`)
until the binary codec is done — the interface is identical.

**Client smoothing:** interpolation buffer at **now − 120 ms**; lerp positions between
enclosing snapshots, shortest-arc yaw lerp; packet gap > 150 ms → dead-reckon on last
velocity, then freeze. The local player **never waits on the server** — input applies
immediately; there is no rollback because there is no server sim to reconcile against.
Reconnect: 3 backoff retries → drop to offline/AI-fill.

**Ghosts (Time Trial):** record `{t, x, y, z, yaw, speed}` quantized at 10 Hz (~60 B/s →
~11 KB per 3-min run) → localStorage top-5 per track+car; playback = interpolated ghost mesh.
Optional v1.1: upload ghosts to the server for friend leaderboards.

---

## 6. Tracks & Game Modes Summary

### 6.1 Five tracks (each = a `TrackDef` data file: seed, spline points, mood, surface zones, prop table)

| Track | Lighting mood & sky | Surface μ | Key procedural props & FX |
|---|---|---|---|
| **The Mountains** | Golden hour → dusk; Sky addon, warm fog; lit tunnels (emissive strips), bridges | Asphalt 1.0 / wet patches 0.7 | Instanced pines, guardrail ribbons, bridge piers, noise-displaced rock outcrops, tunnel portals |
| **The Bay** | Signature red-pink sunset; `Ocean` shader coast; palms | Asphalt 1.0 (sea spray → 0.75 wet) | Instanced palms (cross-cards), boardwalk light pools, baked dune/skyline impostors, spray particles |
| **City Lights** | Night; `NightDome` + stars; neon emissive flood, light-pool decals, heavy bloom | Wet asphalt default 0.75 | Skyscraper box-kit with hashed window emissives, instanced neon signs + streetlamps, working light-phase intersections, traffic |
| **Highland Rally** | Overcast → gold; dust haze fog | **Gravel 0.55 / dirt 0.45** | Hay bales, hedgerow cards, farm props, wooden fences, drift dust sheets — the drift showcase |
| **Nordic Winter Pass** | Polar twilight; `NightDome` **aurora band**; snow | **Snow 0.35 / ice 0.12** (frozen lake) | Snow-laden pines, ice-crack lake plane, frozen-harbor props, blizzard particles + whiteout event |

### 6.2 Five modes

| Mode | Core loop | Multiplayer (same WS stack) | Key systems |
|---|---|---|---|
| **Quick Race** | 3–7 cars, 1–3 laps, position/lap logic | Live MP, ≤ 8 players | Race director, checkpoints, results table |
| **Time Trial** | Solo vs. clock, sector splits | **Ghost MP:** race friends' ghosts; server leaderboard (v1.1) | 10 Hz quantized ghost record/playback |
| **Most Wanted** | Flee Heat 1–5; escape = win, busted = lose | Live MP **asymmetric:** 1 fugitive vs. 1–3 police players (role flags in snapshot) | HeatDirector, roadblocks, spike strips |
| **Drag Racing** | 400 m strip, staging tree, **launch window** (RPM 2.5–4k = perfect launch; redline = bog), manual 6-speed (Z/X or paddles, auto optional), best-of-3 | Live MP head-to-head, same strip seed | Torque curve, shift timers (150 ms), reaction-time start |
| **Championship** | 5-event season, points 10-8-6-4-2 (+1 fastest lap) | Async: season leaderboard | Meta-save, difficulty scaling, 3 rival personalities (aggressive / steady / erratic) |

---

## 7. Realistic 12-Week Roadmap (solo; a 2–3 person team compresses this to ~8)

| Wk | Focus | Definition of done |
|---|---|---|
| **1** | ✅ Scaffold: Vite+TS, three r187 pin, composer chain, fixed 60 Hz loop, gray-box spline track, chase cam + FOV curve | Drive a gray box at 60 FPS; speed *feels* like something |
| **2** | ✅ Rapier vehicle: 4-ray controller, surface table, feel-knob tuning, auto-reset | Fun car on dry / wet / gravel; drift works |
| **3** | ✅ Track gen v1: road ribbon + banking, terrain chunks, instanced props, chunk ring + culling | **The Mountains** playable start→finish, no pop-in |
| **4** | ✅ Look pass: Sky presets, PCF shadow follow-cam, bloom, fog, PMREM env, clearcoat paint + **live 3D title screen** | Bay-style scene looks like the pitch; menu is the game |
| **5** | ✅ Police AI + HeatDirector (1–5) + Most Wanted mode; engine/siren Web Audio synth | Pursuit plays start→arrest/escape; audio never hitches |
| **6** | Traffic + light phases; **City Lights** track; race logic (laps, checkpoints, position, results) + HUD | Quick Race complete solo |
| **7** | MP spike: Node `ws` server, rooms, binary codec, 120 ms interpolation | Two browsers race with smooth remote cars on a 150 ms simulated link |
| **8** | **The Bay, Highland Rally, Nordic Winter Pass** + weather particles + Time Trial ghosts + Drag mode | All 5 tracks + 3 more modes playable |
| **9** | Championship + meta-save; **C64/Synth Mode** (CRT pass, pixel HUD, chiptune) | All 5 modes + easter egg done |
| **10** | Perf pass: draw-call/instancing audit, dynamic res, tier table, profile on the target laptop | GPU ≤ 8 ms, steady 60 FPS on mid-range hardware |
| **11** | Payload pass: BlendSwap hero cars → Draco/KTX2 (< 150 MB first load), audio mix, menus/settings/accessibility | Full menu flow; payload audit green |
| **12** | Beta soak, bug burn-down, deploy (static host + one small WS box), launch | Public playable; post-launch backlog filed |
| **13** | Post-launch content: sixth procedural track + credits/attribution screen (manifest-driven) | New track playable sprint→finish; credits list every asset with its declared license |
| **14** | Reach & soak: touch controls + PWA install, beta soak bug burn-down, launch checklist | Touch-playable on a phone; soak log clean; checklist evidenced |

**Post-launch extension (W13–W14):** the roadmap originally ended at launch (W12).
The operator extended it by two weeks: W13 adds content — a sixth procedural track
with its own mood/prop set plus a credits/attribution screen driven by
`public/manifest.json` (TDD risk §4: every non-original asset carries its
uploader-declared license in-game); W14 adds reach — touch controls + PWA
installability — and the final soak/bug burn-down against the launch checklist.
Weeks 11–12 remain exactly as specified above.

**Top risks & mitigations:**

1. **Vehicle feel tuning is the time sink** → Week-2 spike against a reference list; knobs stay
   data-driven so tuning is content, not code.
2. **Consumer Wi-Fi jitter** → 120 ms buffer + extrapolation; test week 7 on a tethered hotspot.
3. **Integrated-GPU headroom** → dynamic res + tier table from week 10, not as an afterthought.
4. **BlendSwap license ambiguity** (uploader-declared, unverified) → provenance records in
   `public/manifest.json` + attribution screen; replacement path for every hero asset.

**Launch checklist:** 60 FPS on target laptop · < 150 MB first load · 5 tracks × 5 modes ·
4-player MP stable at 150 ms simulated latency · reconnect < 5 s · credits/attribution screen.

---

## Appendix A — Reproduction prompt (repo convention)

```text
Build "OUTRUN // 86": a browser 3D street-racing and police-pursuit game (Vite + TypeScript +
Three.js r187 + @dimforge/rapier3d-compat + a small Node ws server), 60 FPS on mid-range
laptops, GPU post-chain under 8 ms, first load under 150 MB. Follow Outrun-86/TDD.md v2.0.

- Rendering: standard WebGLRenderer + EffectComposer only (MSAA HalfFloat target, ACES
  Filmic tone mapping via OutputPass, UnrealBloomPass with HDR threshold 1.0 so only
  emissives glow, Synth-mode CRT ShaderPass appended after OutputPass). One directional
  sun/moon light with
  PCFShadowMap (2048, texel-snapped, follows the player) + hemisphere fill; headlights
  and the nearest cruiser spotlight only. All other light is fake: emissive quads, baked
  light-pool decals, bloom. PMREM env map regenerated per mood preset only. FogExp2 synced
  to the sky horizon. Car paint = MeshPhysicalMaterial clearcoat 1.0; wet roads faked with
  dark albedo + low-roughness puddle masks + env map — no SSR, no reflectors.
- Sky & weather: three/addons Sky tuned for red-pink OutRun sunsets; custom skydome shader
  for starry nights and an aurora band; flat scrolling cloud billboard quads; camera-anchored
  GPU rain streaks (LineSegments) and snow (Points), both frustumCulled = false. Dynamic FOV
  62→82 with speed.
- Physics: Rapier 60 Hz fixed step behind an accumulator; 4-wheel raycast VehicleController
  (no wheel colliders; front pair at -Z with steering, wheel axle along ±X perpendicular to
  the -Y suspension ray), 2–3 cuboid chassis colliders, surface friction multipliers (asphalt
  1.0 / wet 0.7 / gravel 0.55 / snow 0.35 / ice 0.12) resolved from ray-hit collider tags;
  speed-sensitive steering, downforce, handbrake drift, auto-reset to spline.
- PCG: seeded Catmull-Rom spline tracks with banking, tunnels, bridges, guardrails and
  procedural lane markings; fBm terrain chunks with road-corridor flattening; InstancedMesh
  props with 2-level LOD and pooling; a 1-behind/5-ahead chunk ring with behind-camera culling;
  impostor billboards for distant mountains and skylines.
- AI: kinematic spline traffic obeying light phases with impulse knockback; pure-pursuit
  rivals with baked braking zones; police HeatDirector 1–5 with intercept steering, pit
  attempts, roadblocks and spike strips; emissive strobes and synthesized dual-tone sirens.
- Modes: Quick Race, Time Trial with 10 Hz quantized ghost replays, Most Wanted, Drag
  Racing (launch window + manual shifting), Championship. Live multiplayer over plain
  WebSockets: authoritative race rules (checkpoints, laps, heat, order) with sanity clamps,
  20 Hz binary snapshots (~12 bytes/car), 120 ms client interpolation, no rollback, no WebRTC.
- Presentation: live 3D title screen (hero car idling on wet neon asphalt at twilight,
  blurred strobes behind fog, slow orbit camera) and a C64/Synth Mode easter egg toggled
  from the in-car radio: CRT scanline/chromatic-aberration pass, pixel-palette HUD gauges,
  procedural Web Audio chiptune/synthwave under the engine synth.
- Assets: hero cars via BlendSwap MCP processed with gltf-transform (Draco + KTX2),
  provenance recorded in public/manifest.json; roads, terrain and foliage 100% procedural.
```

## Appendix B — Asset pipeline & payload budget

**Pipeline (BlendSwap MCP → shipped bytes):** search/download hero cars & the police cruiser
(licenses are uploader-declared and unverified — record asset ID + declared license +
attribution string in `public/manifest.json`, show credits in-game). Then in CI via
`tools/pipeline.mjs`:

```
npx @gltf-transform/cli draco   in.glb  out.glb     # geometry compression
npx @gltf-transform/cli ktx     in.glb  out.glb     # KTX2/BasisU textures
npx @gltf-transform/cli prune + dedup + weld        # dead data, dupes, vertices
```

Roads, terrain, foliage, sky, clouds, particles, light pools, impostor ridge/skyline paints
are all generated at runtime or baked offline from the same track seeds — **0 bytes**.

| Payload item | Budget |
|---|---|
| Hero car GLB (Draco) | 1.8 MB |
| Police cruiser GLB (Draco) | 1.2 MB |
| KTX2 texture atlases (road, props, impostors, skyline, puffs) | 4.5 MB |
| UI font + icons | 0.5 MB |
| Audio | **0 MB** (100% Web Audio synthesis) |
| three.js + app code (gzip) | ~1.5 MB |
| **First-load total** | **≈ 9.5–12 MB — well under 25 MB** |
