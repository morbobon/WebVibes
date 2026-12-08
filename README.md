# WebVibes

WebVibes are HTML projects entirely coded using local LLMs — no cloud, no API
keys, no hosted assistants. Every project in this repo was written
prompt-by-prompt by a model running on local hardware, and every folder is a
self-contained browser experience: serve it and play.

**Current crew:** OpenCode / Basalt, powered by Qwen4-35B-A3B — all local.

## Rules

Every folder in this repo is a subproject, and every subproject must include:

1. **A subsection description** — a short, engaging description of what it is.
2. **A reproduction prompt** — the prompt that recreates the subproject from scratch.
3. **A screenshot** — an image of the subproject running.

## Subprojects

### Ralley3D — Rally Legends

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

**Screenshots**

![Rally Legends — racing the Finnish gravel forest at sunset](Ralley3D/screenshot.png)

![Rally Legends — stage select](Ralley3D/screenshot-menu.png)

### FallingSand — Sand, Fire & Lava

A falling-sand cellular automaton in a single self-contained HTML file — no
dependencies, no build step, 60 fps on a pixel grid. Paint sand, water, oil,
stone, fire and lava: sand piles up at its angle of repose and sinks through
liquids, water pools and spreads, oil floats and burns, fire rises and dies,
lava flows viscously while it is hot, melts the rock it touches and quenches
into steam in water. Cooled lava solidifies into basalt rock that stays put,
and a grain slider trades resolution for detail on the fly.

**Reproduction prompt**

```text
Build "FallingSand": a falling-sand cellular automaton toy as one self-contained
HTML file (inline CSS + JS, no dependencies, no build step), running a 60 fps
requestAnimationFrame loop on a dark slate page with a clean toolbar.

- Grid: a base 512x320 cell grid divided by a "grain" slider (1-6, default 2,
  so 256x160 at default); Uint8Array grid plus per-cell shade, moved-flag and
  life/heat arrays; render one pixel per cell into an ImageData and upscale the
  canvas with image-rendering: pixelated.
- Simulation: bottom-to-top scan with alternating horizontal direction per
  frame and a moved-flag so no cell acts twice per frame.
- Materials: sand (falls, swaps with liquids below, slides diagonally into
  repose piles), water (falls, slides, spreads horizontally), oil (viscous,
  floats on water, flammable), stone (painted immovable), fire (finite life,
  flicker, rises, ignites oil, drowned by water into steam), lava (viscous flow
  carrying heat that decays each frame; melts adjacent sand/stone at a heat
  cost; quenched by water into solid + steam; ignites oil; colour shifts from
  bright orange when hot to dark red as it cools), steam (byproduct only: rises,
  drifts, dissipates), and rock (dark basalt produced when lava solidifies —
  immovable, never re-melted, so solidification conserves volume 1:1).
- Palettes: per-material colour ramps with per-cell shade jitter; the lava ramp
  is indexed by remaining heat.
- UI: toolbar with a colour-dot button per paintable material plus an eraser,
  brush-size slider (1-20), grain slider, Clear and Pause buttons, live fps and
  particle counters, and a hint line. Drag paints with line interpolation
  between pointer events; right-drag erases. Keys 1-7 select materials, [ and ]
  change brush size, C clears, Space pauses.
```

**Screenshots**

![FallingSand — a glowing lava pool spreading beside water and a sand cone on a stone floor](FallingSand/screenshot.png)