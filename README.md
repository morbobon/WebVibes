# WebVibes

**Live page:** [morbobon.github.io/WebVibes](https://morbobon.github.io/WebVibes/)

WebVibes are HTML projects entirely coded using local LLMs — no cloud, no API
keys, no hosted assistants. Every project in this repo was written
prompt-by-prompt by a model running on local hardware, and every folder is a
self-contained browser experience: serve it and play.

**Current crew:** [OpenCode](https://opencode.ai) / [Basalt](https://basalt.jgulfo.com),
powered by [Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B) — all local.

## Subprojects

### Ralley3D — Rally Legends

**Screenshots**

![Rally Legends — racing the Finnish gravel forest at sunset](Ralley3D/screenshot.png)

![Rally Legends — stage select](Ralley3D/screenshot-menu.png)

A realistic 3D rally racing game that runs entirely in the browser — plain HTML,
CSS and JavaScript (Three.js r128), no build step, no external assets: every
mesh, texture and sound is generated procedurally at runtime. Four stages grown
from seeded splines (Finnish gravel, Swedish snow, Spanish mountain asphalt and
a harbour-city street circuit), three WRC cars with distinct handling,
arcade-sim physics with handbrake drifts, fully synthesized engine audio,
day/night and weather, AI opponents, and a full race flow from stage select to
results table.

**Reproduction prompt**

```text
Build "Rally Legends": a realistic 3D rally racing game that runs entirely in the
browser using plain HTML, CSS and JavaScript (Three.js r128 from CDN). No build
step, no bundler, no external assets — every mesh, texture and sound is generated
procedurally at runtime.

- Stages: four stages generated from seeded parametric splines — Finland (gravel
  forest), Sweden (packed snow), Spain (mountain asphalt) and a harbour-city
  street circuit — each with theme-specific decorations, fog, sky and lakes.
- Cars: three WRC-era cars (Peugeot 206 WRC 2000, Citroen C4 WRC 2008, Ford
  Fiesta WRC 2018) with distinct handling profiles, built as detailed procedural
  meshes (lofted bodies, wheels with rims and calipers, glass cabin, lights).
- Physics: arcade-sim vehicle model — longitudinal/lateral velocity split, grip
  limits, handbrake drifts, self-aligning torque, 6-speed gearbox with RPM,
  per-surface grip, off-road penalties.
- AI: opponents that follow a racing line, brake for corners and avoid each
  other, with randomized liveries and skill levels.
- Audio: fully synthesized with the Web Audio API (layered engine oscillators
  with gear changes, tire screech, gravel rumble, snow slurry, wind, impacts) —
  zero samples.
- Visuals: displaced vertex-coloured terrain, road ribbon with crown, generated
  tileable albedo/normal/roughness textures per surface, instanced vegetation,
  start gantry, chevron signs, tire stacks, distant mountains, gradient sky
  shader, sun/moon and cloud sprites, contact shadows, dust/spray particles,
  snowfall and rain.
- Atmosphere: time-of-day presets (dawn/day/sunset/night) and weather
  (auto/clear/rain/snow) affecting grip, road appearance, fog and lighting;
  real spotlight headlights at night.
- Race flow: stage select, car select, lap count, 3-2-1-GO countdown, live HUD
  (speed, gear, position, lap, time, minimap, surface), wrong-way warning and a
  finish results table.
- Controls: W/A/S/D or arrows to drive, Space handbrake, C camera, R reset,
  P/Esc pause, M mute.
```

### FallingSand — Sand, Fire & Lava

**Screenshots**

![FallingSand — a stone dam holding back a blue lake beside a sand pile, under the compact left material rail and slim top bar with scenes, gravity, speed and fan controls](FallingSand/screenshot.png)

A falling-sand cellular automaton in a single self-contained HTML file — no
dependencies, no build step, 60 fps on a pixel grid. A compact left material
rail groups every substance — powders, liquids, gases, solids, energy and tools
— beside a slim top bar with brush, speed, gravity, sound and fan controls.
Paint sand, water, oil, gasoline, acid, liquid nitrogen, butane, stone, steel,
silver, wood, plant, fire, lava or a generator: sand piles up at its angle of
repose and sinks through liquids, water pools and spreads, oil and gasoline
float and flash-burn, acid dissolves almost everything, plant grows through
water, wood burns slow, gunpowder chain-explodes into expanding blast gas with a
shockwave, and generators pour any of seven fluids.

Everything runs on a real temperature field in °C: heat conducts between
neighbours (metals far faster than stone, water, wood or air), hot solids glow
dull-red to white-hot, lava solidifies into basalt when it cools below 700° and
re-melts above 1150°, water flash-boils to steam near fire and freezes to
expanding ice near liquid nitrogen, silver and steel melt at 962° and 1500°,
and butane is a heavy pooling gas that liquefies under confinement pressure.
Confined hot gas builds pressure until it ruptures its container —
seal water in a steel box over lava and the pressure-cooker bursts. Arrow keys
blow wind, the fan tool paints drag-aimed fans that push sand, lean fire and
scatter steam, gravity cycles down/up/none, a speed slider scales time, preset
scenes seed chaos, fire and lava glow with additive bloom, and optional
synthesized WebAudio crackle, hiss, rumble and boom.

**Reproduction prompt**

```text
Build "FallingSand": a falling-sand cellular automaton toy as one self-contained
HTML file (inline CSS + JS, no dependencies, no build step), running a 60 fps
requestAnimationFrame loop on a dark slate page with a compact left material
rail and a slim top bar.

- Grid: a base 512x320 cell grid divided by a "grain" slider (1-6, default 2,
  so 256x160 at default); Uint8Array grid plus per-cell shade, moved-flag,
  life, temperature (Int16Array, °C), durability and pressure arrays; render one
  pixel per cell into an ImageData and upscale the canvas with image-rendering:
  pixelated.
- Simulation: bottom-to-top scan with alternating horizontal direction per
  frame and a moved-flag so no cell acts twice per frame.
- Temperature: every cell carries a °C temperature (ambient 20, clamped
  -210..2200). A conduction pass exchanges heat with the 4-neighbour mean using
  per-material conductivity (metals >> stone > water > wood/plant > air),
  throttled to hold 60 fps; empty cells convect toward ambient. Fire and lava
  re-assert their source temperature while alive.
- Materials: sand (falls, swaps with liquids below, slides diagonally into
  repose piles), water (falls, slides, spreads; freezes to expanding ice at or
  below 0°, flash-boils to steam at 100° or on fire/lava/blast contact), ice
  (static brittle solid, melts at 2°), oil (falls, slides, spreads, floats on
  water, flammable), gasoline (floats, ignites near-instantly in a fast
  flash-burn), acid (liquid that dissolves every neighbour except stone, rock,
  acid and steam, and is consumed doing so), liquid nitrogen (chills and
  freezes water to ice on contact, cools containers without cracking them,
  boils into N2 gas as it warms, absorbing neighbour heat),
  N2 gas (drifts, smothers fire, dissipates), butane (ONE id whose phase flips
  by confinement pressure: a heavy pooling gas at low pressure that liquefies
  into a fast-burning liquid once sealed pressure reaches ~150; gas +
  confinement + ignition = big explosion), stone (painted
  immovable), steel and silver (static strong conductors that glow when hot and
  melt at 1500°/962° into molten-metal liquids that flow, glow and re-solidify),
  wood (static; ignites slowly into long-lived fire), plant (static; converts
  adjacent water into more plant, burns fast), gunpowder (falls like sand;
  ignition converts it to rapidly expanding hot blast gas plus a radial
  shockwave that pushes loose particles, damages weak solids, chains neighbouring
  powder and sets fires), fire (finite life, flicker, rises, ignites oil,
  drowned by water into steam), lava (viscous flow carrying heat that decays
  each frame; melts adjacent sand/stone at a heat cost; quenched by water into
  solid + steam; ignites oil; colour shifts from bright orange when hot to dark
  red as it cools; solidifies into basalt rock below 700° and re-melts above
  1150°), steam (rises, drifts, condenses back to water when cool, builds
  pressure when confined and hot), rock (dark basalt produced when lava
  solidifies — falls and settles like a powder, re-melts above 1150°), and
  generator (static block that pours any of seven fluids — water, oil, lava,
  acid, gunpowder, gasoline, liquid nitrogen — into adjacent empty cells at a
  fixed emit rate, so output scales with the number of blocks; blocks tint per
  fluid).
- Pressure & strength: confined hot gas accumulates pressure that diffuses
  between neighbours; over a threshold it ruptures, damaging the weakest
  enclosing solid and pushing a shockwave (flammable gas + ignition nearby
  explodes instead). Solids carry durability (steel >> stone > silver > wood >
  ice > plant) and take damage from blast shockwaves, ruptures, thermal shock
  and freeze-expansion stress; stone cracks to rubble, ice shatters, wood
  splinters, and pixels darken as damage accumulates.
- Fan & wind: the fan tool paints fans along a drag stroke, all aiming in the
  drag direction with power proportional to drag length; each fan projects a
  cone that pushes powders and liquids, drifts and scatters gases, leans fire
  downwind with a spread bonus, and cools hot cells slightly. Arrow keys remain
  a global gust on fire and steam.
- Interactions: gravity cycles down / up / none (zero-g freezes all falling and
  spreading); a speed slider (0-4x) scales simulation steps per frame; preset
  scene buttons seed a volcano with a molten crater, a dam holding back a lake,
  a gunpowder fuse leading into a wood stack, rain over desert dunes, an LN2
  freezer freezing a stone bowl of water, a butane cave detonation, a forge where lava
  melts steel and silver, and a sealed pressure-cooker that bursts.
- Visuals: additive glow bloom scattered around fire, lava and any cell hot
  enough to glow; hot solids shade dull-red to orange to white-hot; LN2 gets a
  frost tint; fan cells animate their blow direction.
- Audio: optional synthesized WebAudio (fire crackle, steam hiss on quench,
  lava rumble scaled by lava count, explosion boom), off by default.
- Palettes: per-material colour ramps with per-cell shade jitter; the lava and
  molten-metal ramps are indexed by temperature; generators use fluid-tinted
  ramps.
- UI: a collapsible left material rail (grouped dot-chips with name, hotkey and
  tooltip; a generator submenu of seven fluids) beside a slim top bar with
  Pause/Clear, brush and speed sliders, gravity, sound, fan-power slider, live
  fps/grain stats, and Scenes / Settings / Help popovers. Drag paints with line
  interpolation between pointer events; right-drag erases. Keys 1-0 and letters
  select materials, E eraser, V cycles generator fluid, F fan, N generator, G
  cycles gravity, S toggles sound, [ and ] change brush size, C clears, Space
  pauses, arrows gust, Esc closes popovers.
```

### Bonfire3D — Realtime Fire

**Screenshots**

![Bonfire3D — a roaring nighttime bonfire: golden flame column with rising sparks and a smoke plume over a stone-ringed pit](Bonfire3D/screenshot.png)

A web-based, realistic realtime 3D bonfire simulation — plain HTML, CSS and
JavaScript (Three.js r128), no build step, no external assets: every texture,
mesh and sound is generated procedurally at runtime. Orbit the fire at night and
throw on fuel: kindling, split logs, oak beams, gasoline, oil,
firecrackers, gunpowder, paper, charcoal and spirit. Each material catches on
its own schedule — gasoline whoishes instantly, gunpowder detonates the
instant anything reaches it and chain-detonates, wood takes seconds to
minutes — spark output is per type (wood and charcoal throw a few, liquids
barely any, powder a storm), and the flames, sparks, smoke,
heat and light scale with the amount burning. Flame sprites are eroded by
scrolling fbm noise and sparks carry voronoi grain (techniques adapted from
BlendSwap's CC0 asset ["procedural flame and sparks"](https://blendswap.com/blend/28835)
by skuax). Solids char to a black crust whose fissures glow red-orange
through an ember-crack emissive map, then shrink and collapse into coals that
cool to ash. The world around the fire is procedural too: uneven terrain from
multi-octave fBm value noise with Worley/cellular pebble patterns in the ground
texture and normal map, a dark night-sky dome with clustered twinkling stars, a
112-tree forest wall of recursive bare silhouettes (first row 15% farther
from the fire, half of them 30% larger), high-resolution noise-shaped
boulders ringing the pit and scattered leaf litter, twigs and shrubs. Trunks,
branches, logs and boulders carry procedural detail maps — domain-warped fBm and
vertically stretched Worley fissures for bark, weathered pebble-and-crack relief
for rock — and screen-space ambient occlusion grounds every stone in its contact
shadow without ever darkening the fire, while the fogged near-black backdrop
hides the edge of the ground mesh. A settings panel with collapsible
sections — Flames, Smoke, Environment, Effects — tunes flame
count/size/opacity, core licks and column spread and, independently, a
capped smoke-particle count, smoke size/opacity/tone, plus particle and
smoke lifespan, fuel-fluctuation amplitude and period, fire power,
sparks, wind, glow, SSAO strength and the AO toggle live;
every fuel also evaporates — fluctuating vapour rises off it and ignites in
mid-air where a flame reaches it — and scene presets stage a gasoline pile,
a bonfire in four sizes (S/M/L/XL) or a gunpowder mound, lit by the Light;
a Clear button wipes the pit and an autolight switch makes newly added fuel
catch on sight. Audio is fully
synthesized and the fire relights itself if it burns out.

**Reproduction prompt**

```text
Build "Bonfire3D": a web-based, realistic realtime 3D bonfire fire simulation as a
small static site (index.html + plain JS modules, Three.js r128 from CDN, no build
step, no external assets — every texture and mesh is generated procedurally at
runtime). Night scene: near-black sky with faint stars, a dark soil disc and a
ring of stones around the pit; the fire is the only strong light source.

- Camera: orbit controls around the bonfire (drag to rotate, scroll/pinch to zoom,
  gentle auto-rotate until the first interaction), with clamped polar and zoom
  ranges and damping.
- Fire: pooled GPU point-sprite particle systems with custom shaders — additive
  flames (life-based white→yellow→orange→red color ramp, per-particle tint for
  blue spirit flames, alpha eroded by scrolling 3-octave value noise whose
  frequency scales with on-screen point size so tongues stay torn instead of
  stretching into blobs at 10x flame scale, strong buoyancy so flames always
  rise (sideways drift only from wind), gentle swirl turbulence,
  convergence toward the fire axis), sparks with voronoi-cell grain, mild
  gravity and wind drift, smoke puffs shaded as little volumes — a
  pseudo-normal from the sprite coords lit by a warm fire light from below
  and a cool sky light from above, plus Mie forward-scattering so the plume
  glows from within when the fire sits behind it, grey-to-white by age —
  ash flakes and liquid drips with gravity, plus
  layered additive glow sprites faking bloom around the core. Pools are sized
  for the particle-count slider's full 1-1000x range (120k flames, 40k
  sparks, 36k smoke) with high-water update loops so sparse pools stay
  cheap; raising the count keeps spawning visibly more particles. Emission
  is throttled by pool occupancy so heavy loads plateau gracefully instead
  of recycling particles mid-flight, and per-sprite alpha thins with the
  opacity slider, intensity and (on a sqrt curve) the count itself, so
  stacked additive colour never clips into a white ball no matter how many
  particles are spawned. Every particle pops in tiny and transparent,
  swelling to full size over the first slice of its life; every emitter is
  anchored to its fuel — smoke is born on the burning surface of the log
  (tracked through tumbles) or on the puddle, coal-bed flames sit on the
  coals themselves and the lattice only smokes cells that actually held
  fuel, never the hot air above it. Smoke puffs live
  ~3x longer than the raw ttl so the plume builds a tall, slowly
  dissipating column, and a dedicated smoke-tone slider blends the smoke
  from neutral grey to the warm brown the flames cast on it.
- Fire simulation: a 20x20x20 cellular-automaton lattice (fuel / temperature /
  burn-flux per cell) steps at 30 Hz over the pit: burning wood feeds fuel into
  the cells its axis crosses, heat diffuses sideways and advects upwards, fuel
  ignites past a threshold and is consumed, and flames, sparks and smoke are
  emitted from the burning front weighted by per-cell flux — so the fire hugs
  the teepee stack with an irregular, chaotic silhouette instead of a uniform
  column, with per-cell spark weights so each fuel spits its own amount of
  sparks from the burning front.
- Stack and lighting: wood rests leaning in a teepee stack toward a shared
  apex, each piece seated by its true world-space bounding box so the
  lowest vertex sinks a hair below the ground at any tilt, and stays seated
  while it shrinks — no floating logs; each piece also topples, tumbling
  onto the coal bed with a damped spin once its neighbours burn away or it
  chars through, so nothing hovers unsupported. The wood stacks as a
  physically plausible cone: every piece aims its tip at one shared apex
  (elevation from its own length, capped below vertical so short pieces
  never become struts, base ring where that length reaches), kindling
  lies as a flat tinder pile, charring pieces slip down against their
  neighbours before toppling, and fallen pieces support nothing. Beneath
  the stack sits a fixed-size bed of rounded char-coal chunks — dark
  crust crossed by glowing fissures in a continuous ember glow — covered
  at preset time by a layer of twigs; its glow climbs with heat, then
  flattens, greys and fades as the fire dies, while a red ember light
  lifts with it and an additive ring decal pools warm light bleed on the
  surrounding ground. A near-black scorch spot under the pile deepens with
   every fire that burns here (R resets the history), while a red-hot core
   glow and a tight core light keep the pit floor and log ends between the
   logs red-hot.
- Fuels (fuel panel + keys 1-0): kindling, split log, oak beam, gasoline, oil,
  firecrackers, gunpowder, paper, charcoal and spirit.
  Each has an ignition delay (gasoline and gunpowder ~instant, oil 2-3 s,
  charcoal 4-8 s, wood 6-18 s by size) and a burn time stretched
  by the burn-time slider (default 2x, from near-instant to effectively
  endless); items are
  tossed onto the pile in an arc, then char — albedo to a near-black crust
  while an ember-crack emissive map lights the fissures with a slow irregular
  flicker — shrink, shed ash flakes and collapse into glowing coals that cool to
  grey ash (charcoal leaves long-lived coals; paper and gunpowder leave none).
- Proportional fire: the total burn power of all burning items plus transient
  surges (gasoline whoosh, spirit flare, powder bang) drives a smoothed intensity
  that scales flame height, rate and size, spark and smoke output, the flickering
  point lights and the glow.
- Special behaviours: gasoline pours from a jerrycan and erupts in an instant
  whoosh; spirit burns with a pale blue flame and almost no smoke; oil forms a
  puddle that smoulders before burning with thick black smoke; firecrackers
  hiss a sparking fuse, then explode with a
  flash, a spark storm, smoke and a jolt to nearby items. Spark output is a
  per-fuel property: the CA front multiplies its per-cell spark probability
  by the sparkMul of whichever fuel last fed the cell (wood ~0.7-1.2,
  charcoal 1.7, oil/spirit ~0, paper 0.1), so wood spits a few
  sparks and liquids none. Gunpowder ignites instantaneously —
  its ignition window is ~0, the Light and chain reactions catch the whole
  pile on the same frame — hisses a sparkMul-driven storm of sparks with
  micro-flash pops, then detonates and instantly chain-detonates nearby
  powder.
- Evaporation and vapour: every fuel definition carries an evaporation
  profile (rate, lift above the surface, spawn spread, rise speed) — cold
  wood gives off a little vapour low and slow,
  oil higher, gasoline far and fast as a light gas, gunpowder potent
  but standing still. A per-item three-sine fluctuator (amplitude and
  period from the fuel-fluctuation / variation-time sliders, hotter fire
  and charring evaporating more) modulates both the vapour rate and the
  flame rate, so flame tongues vary in height locally. Vapour is a faint
  additive particle pool; any flame reaching it ignites it in place.
- Scene presets (presets panel): Gasoline — unlit puddles evaporating
  until you hit Light; bonfires in four sizes, S through XL, graded stacks
  (kindling small in the middle, logs mid-ring, beams at the edges) that
  catch kindling-first and grow; Powder — a ten-powder mound that detonates
  the instant it lands. Clear wipes every item, coal and particle, and the
  autolight switch makes newly added fuel catch on sight.
  The Light (button or key Z) flicks a flame at the pit that ignites
  hanging vapour, catches powder on the same frame and pulls nearby fuses
  forward while keeping their natural stagger. The bottom UI is two compact
  collapsible panels (fuel / presets); the top-right fire stats start
  minimised to a heat chip and expand on click.
- Ground feedback: a static darkened ash spot under the fire — a
  fixed-size charcoal-grey dust patch with pale speckle, inside the stone
  ring — the glowing char-coal bed under the stack, and warm light bleed
  pooled on the surrounding ground; growing decals were removed after they
  stretched past the stones; heat shimmer omitted.
- Environment: a 76 m subdivided ground plane displaced by layered fBm value
  noise (large uneven structures plus fine bumps, kept flat around the pit),
  with a tileable soil color texture and matching normal map built from the
  same fBm and Worley/cellular noise (pebble cells, faint cracked-earth
  borders); a gradient night-sky dome (dark teal horizon to near-black zenith,
  dithered) with ~1800 clustered twinkling stars; 112 recursive bare trees
  (tapered tube branches merged into a single mesh, with world-scaled bark uv)
  in three depth bands forming a tall forest wall, fallen logs, a 34-stone
  closed ring of half-buried high-resolution noise-shaped boulders plus an
  inner scatter and instanced pebbles, and instanced leaf litter, twigs, grass
  mounds and shrubs seated on the terrain; exponential fog into a near-black
  backdrop so the ground edge never shows.
- Surface detail: procedural canvas detail maps on every model — bark colour +
  normal map built from domain-warped fBm and vertically stretched Worley
  fissures (F2-F1 edge distance) with plate/flake noise and lichen, one shared
  texture set across trunks, branches, fallen logs and wood props; a weathered
  pebble-and-crack albedo + normal map for boulders and pebbles; the fBm/Worley
  soil colour + normal map on the ground.
- Post-processing: a self-contained screen-space ambient occlusion chain
  (depth-only view-space reconstruction from a depth texture, randomized
  hemisphere kernel at half resolution, 3x3 blur, strength slider). The solid
  pass renders into an sRGB-tagged colour target, the occlusion is composited
  over it, and the additive/transparent fx (fire, sparks, smoke, glow, stars)
  blend on top in a second layer-split pass against the same depth buffer, so
  the AO term can never darken the fire.
- Audio: fully synthesized Web Audio (filtered-noise roar tracking intensity,
  random crackle/pop bursts, bangs, whooshes, pours, landing thuds) with a mute
  toggle, initialized on the first user gesture.
- Settings panel (gear button), grouped into collapsible sections (Flames,
  Smoke, Environment, Effects): live sliders for flame count (1-1000x,
  default 10x — the spawn-rate multiplier), flame opacity (20-100%,
  default 70% — per-sprite alpha thinning so stacked additive colour never
  clips to white), flame size (50-1000%), core particles (0-2000, low licks
  hugging the ground at the pile centre) and spread (20-150%, how centred
  the column stacks); smoke has fully independent
  controls — smoke particles (0-24 000, an absolute cap on alive puffs:
  spawns wait for old ones to die), smoke size (50-1000%), smoke opacity
  (20-100%) and smoke tone (0-100%, default 35% — drives the in-smoke fire
  lighting); particle life (0.25-3x, the ttl multiplier of every emitter)
  and smoke life (0.25-4x, on top of the smoke's 3x linger — long-lived
  puffs also climb harder, carrying the plume higher); fuel fluctuation
  (0-1000%) and variation
  time (0.5-10s — the per-item evaporation wobble); flame height (0.25-10x — stretches the
  column, widens its base and lifts the smoke origin), burn time (exponential
  0.02x near-instant to 1000x effectively endless, default ~2x), fire power
  (50-200%), flame temperature (0-200%: shifts the flame and spark palette
  from deep-red embers through gold to blue-white and moves the white-hot
  transitions earlier or later in each particle's life, tinting the fire
  lights and glow to match), smoke amount, spark amount, wind (-100..100,
  leans flames/sparks/smoke), glow/bloom, exposure (30-200%), an AO strength
  slider (0-300%) plus auto-rotate-camera and ambient-occlusion (SSAO)
  toggles.
- UI: dark overlay with a title, live fire stats (heat bar, flame height, fuel
  load, coal count, fps) minimised by default to a heat chip, two compact
  collapsible bottom panels — fuel (SVG/emoji icons + key hints) and presets
  (gasoline, bonfire S/M/L/XL, powder, Light, Clear, autolight switch) — plus
  toast messages and sound + settings + reset buttons; if the fire dies out
  completely, a fresh pile relights itself.
```

### OUTRUN // 86

![OUTRUN // 86 — City Lights under C64/Synth mode: CRT scanlines and barrel vignette over a rain-soaked neon skyline, chunky pixel gauge cluster, instanced traffic ahead](Outrun-86/screenshot.jpeg)

**Week 14 of the 14-week roadmap complete — the roadmap is done.** Touch
controls + PWA install, MP auto-reconnect (< 5 s, measured 2.4 s), clean
final soak, evidenced launch checklist. A browser 3D street racer and police
pursuit in the OutRun / Need-for-Speed vein (Vite + TypeScript, Three.js
r187, Rapier): six procedural worlds — The Mountains, City Lights, The Bay,
Highland Rally, Nordic Winter Pass, Desert Highway — raced six ways. Most Wanted pursuit climbs
a 1–5 heat ladder (tail + pit, roadblocks, spike strips, escape or bust); Quick
Race runs against personality-driven AI rivals through city traffic and light
phases; multiplayer is plain WebSockets (20 Hz binary snapshots, 120 ms
interpolation); Time Trial keeps top-5 ghosts in localStorage; Drag Race stages
on an FCC tree with a launch-rev window and best-of-3; and the Championship
season runs five events with points, a fastest-lap bonus and a meta-save that
resumes mid-season across reloads. The car is a real Rapier ray-cast vehicle
(4-wheel suspension, surface-grip table, handbrake drift) over seeded spline
tracks with curvature banking and streamed 256 m chunks; the menu *is* the game
(a live orbiting scene); all audio is synthesized Web Audio — engine, sirens and
a 132 BPM chiptune/synthwave score. The C64/Synth Mode easter egg (in-car radio
or key 9) drops a CRT scanline pass, a pixel-palette gauge cluster and the
chiptune over the whole game. A Week-10 perf pass keeps every track inside the
draw-call budget (instanced rival/traffic fleets, tier table, dynamic
resolution) with GPU-timer headroom to spare. The full lean technical design and
roadmap live in `Outrun-86/TDD.md`.

**Play it live:** [morbobon.github.io/WebVibes/Outrun-86/dist/index.html](https://morbobon.github.io/WebVibes/Outrun-86/dist/index.html)
— one build serves GitHub Pages (branch-based, no CI; `dist/` committed) and a
staged Cloudflare Worker deploy with the MP relay; multiplayer auto-disables
wherever no relay answers.

**Reproduction prompt**

```text
Build "OUTRUN // 86": a browser 3D street-racing and police-pursuit game (Vite + TypeScript +
Three.js r187 + @dimforge/rapier3d-compat + a small Node ws server), 60 FPS on mid-range
laptops, GPU post-chain under 8 ms, first load under 50 MB. Follow Outrun-86/TDD.md v2.0.

- Rendering: standard WebGLRenderer + EffectComposer only (MSAA HalfFloat target, ACES
  Filmic tone mapping via OutputPass, UnrealBloomPass with HDR threshold 1.0 so only
  emissives glow, Synth-mode CRT ShaderPass appended after OutputPass). One directional
  sun/moon light with PCFShadowMap (2048, texel-snapped, follows the player) + hemisphere
  fill; headlights and the nearest cruiser spotlight only. All other light is fake:
  emissive quads, baked light-pool decals, bloom. PMREM env map regenerated per mood
  preset only. FogExp2 synced to the sky horizon. Car paint = MeshPhysicalMaterial
  clearcoat 1.0; wet roads faked with dark albedo + low-roughness puddle masks + env map
  — no SSR, no reflectors.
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