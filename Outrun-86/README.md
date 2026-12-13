# OUTRUN // 86

![OUTRUN // 86 — City Lights in the rain at speed: a white-and-blue metallic hero car runs rain-slick asphalt where raymarched screen-space reflections mirror the towers, lamps and neon, with lobed-crown street trees and clean street-lamp light pools](screenshot.jpeg)

**Status: Week 14 of 14 — roadmap complete. Touch controls + PWA install,
MP auto-reconnect, final soak and the evidenced launch checklist (see
SOAK.md / LAUNCH_CHECKLIST.md); Weeks 1–13 (six tracks, six modes,
championship, C64/Synth mode, pause/settings, audio mix, accessibility,
credits) stand.** **Championship** runs a five-event season over the five title
tracks (sprints on open routes, two laps on loops), points 10-8-6-4-2 plus a
+1 fastest-lap bonus, three rival personalities (aggressive / steady / erratic)
and a per-round difficulty ramp; season state lives in the **meta-save**
(`outrun86:save:v1`) so a season resumes across reloads. The **C64 / Synth
Mode** easter egg (radio widget or key `9`, persisted) appends a CRT
`ShaderPass` *after* `OutputPass` (scanlines, chromatic aberration, vignette,
barrel, grain), swaps the vector gauges for a 256×224 pixel canvas cluster in
the canonical 16-colour VIC-II palette with a 5×7 bitmap font, and plays a
132 BPM Web-Audio chiptune (pulse-wave bass on i–VI–III–VII, triangle arp,
noise hats; synthwave variant swaps in saw + sub) ducked ~−8 dB under the
engine. **Week 10 perf pass:** draw-call audit per track drove an instancing
refactor — rival and traffic fleets now draw as three `InstancedMeshes` each
(bodies carry per-instance colour, wheels bake yaw × spin into matrices),
taking City Lights from 158 to 92 draw calls; post-refactor per-track audit:
Mountains 54-60, City 92, Bay 75, Highland 79, Nordic 82 (totals include the
~10-call post chain; scene alone sits inside the §3.9 budget — mid-range PC
band, ≤2,000 calls), 15-30 k
triangles per frame. **Timing evidence** (in-page, this dev box):
`EXT_disjoint_timer_query_webgl2` around the composer render reads
**p50/p95 2.25 ms GPU** on every sampled track (software-GL quantised; the
§3.9 budget is ≤8 ms) with CPU render submit p50 0.7 ms / max 1.4 ms, and an
8.3 s CPU profile of a drive is 92 % idle with no game function above 1.2 %
self time. Frame *period* here is pinned by the environment's rAF cap (~31 ms);
on uncapped hardware the 2.25 ms GPU + <1.5 ms submit leave ~28 ms of headroom
under the 16.7 ms 60 Hz frame. The quality-tier table (§3.9) is live (shadow
1024²/2048², half particle density on Low, dynamic-res baseline per tier,
auto-detect from the GL renderer string) and the dynamic-resolution controller
ignores boot hitches. **Week 11 — menu, mix, access, payload:** the
pause/settings overlay (Esc or P, on the title too) freezes the sim and
exposes RESUME / RESTART / QUIT TO TITLE plus live settings: master / music /
SFX sliders feeding a new shared audio bus (buses → master gain → soft
DynamicsCompressor limiter), reduced motion (pins the chase-cam FOV pump),
colorblind strobe hues (orange/cyan swap on every lightbar, title cruisers
included) and the quality-tier select — all persisted in the meta-save and
applied the instant they move. The payload audit (`tools/payloadAudit.mjs`)
sums the shipped dist at **5.00 MB against the 25 MB budget — green**. The
BlendSwap hero-car GLB swap is deliberately deferred to Week 13: TDD risk §4
requires every non-original asset to carry its uploader-declared license
in-game, and the credits/attribution screen lands with W13; until then the
grid stays 100 % procedural clearcoat paint and the budget headroom stays
open. **Week 12 — soak + burn-down:** the production bundle (`vite preview`)
soaked clean — 0 console errors over a sustained drive, 60 FPS HUD, dynamic
resolution holding 0.75; the link-test caught one real interpolation
discontinuity under timer throttling (1.245 m/render) and a span guard in
`server/linktest.mjs` now holds micro-span arrivals (PASS, max jump 0.700 m of
the 1.0 m budget); the post-launch backlog is filed in `BACKLOG.md`.
**Week 13 — desert + credits:** **Desert Highway**, the sixth procedural
track, runs at noon under a new clear-sky dome mood — sand-flat vertex
palette, saguaro / red-rock / dry-brush instanced scatter, asphalt→sandy
shoulder split; the championship season stays the classic five events (the
desert is a standalone stage, saved seasons keep their round indices). The
**credits / attribution screen** (C on the title, or the CREDITS link) is
manifest-driven: `public/manifest.json` carries every asset license (TDD risk
§4) plus library and original-work attributions, and the overlay swallows all
input while open so no keypress leaks to the title or pause menus behind it.
**World asset pass:** the cone/dodecahedron placeholder foliage is gone. Five
BlendSwap packs (pine + snow pine CC-BY, rocks CC-BY, bushes CC-BY, neon
cactus CC0) were converted headlessly through Blender 5.3 to Draco-free GLBs
(48–3,360 tris each, 143 KB total) and load through the same instancing path
as the procedural scatter — one `InstancedMesh` per kind, vertex-colour baked
because the packs ship flat-white base colours (textures never survive the
`.blend` → glTF export), so the loader tints by material name and caps
near-white albedo under the pinned bloom threshold. Boot resolves the GLBs
before the first chunk build (3.5 s cap, procedural fallback on slow CDN or
missing file); the look pass that went with it killed the title-orbit rim
glow for good: lamp emissives clamped to the house values, the shadowless
fill light kept above the horizon, and sunlit white paint capped at 0.65
luminance. Six-track soak: 30 sim-seconds each, 0 resets, 0 falls, lateral
held inside the guardrail bound, 0 console errors, 66–98 draw calls.
**Finalization pass:** roadside delineators — shared-geometry instanced posts
with emissive reflector caps every ~24 m on every track — give the camera the
edge cue it lingers on at speed; terrain ground texels double to 32 px/m to
match the road's grain; city towers gain parapets, roof clutter, antennas,
storefront glow bands, podium bases and a third tint so a block stops reading
as clone slabs (98 → 123 draws). A bloom A/B (strength 0 vs 0.35, threshold
pinned at 1.0) traced the last title halo to the sunset key's warm channel
over near-white albedo, and the house cap moved 0.65 → 0.55: both orbit
phases now read satin white with zero pool. Slice smoke green on the shipping
build — credits (14 provenance lines), radio toggle, pause menu, save
persistence, 0 console errors — and the six-track soak re-ran clean (0
resets, 0 falls, lateral inside the guardrail bound, 73–123 draws).
**Realism pass:** the wet surface stopped pretending to be damp tarmac —
roughness 0.16 with the aggregate normal flattened so the PMREM sky env
streaks across the asphalt like a water film; street lamps gained light
pools and the slick road gained reflection streaks (radial-alpha additive
quads from a shared `lightPool` module after an opaque-disc first cut read
as paper stickers in screenshot review — the bay boardwalk pools got the
same treatment); terrain vertex colours picked up ~60 m macro blotches so
the ground stops reading clay-flat; and the shadow frustum tightened to ±26
m around the car-following key for ~1.5 × contact-shadow texel density.
City 134 / mountains 73 draws, soak and smoke green, threshold still pinned.
**Grounding pass:** the sun only shadows inside its ±26 m frustum, so every
prop outside it floated — instanced radial contact decals now sit under the
pines, rocks, building footprints and palms; the wet-road streaks became
source-coloured through one instanced draw per chunk via `instanceColor`
(warm under lamps, the sign's hue under neon, dim under window bands), after
catching a streak-mesh-built-before-the-neon-loop bug that dropped the neon
streaks; and the bay's painted cross-card palms are now merged low-poly
vertex-coloured palms in a single instanced draw. Bay 90 / city 123 /
mountains 76 draws, six-track soak 0 resets / 0 falls, threshold still pinned.
**Weather + façade pass:** rain graduated from plain 1 px lines to one
instanced draw of shader-animated stretched streaks (fall, wind drift and
camera-wrap all run in the vertex shader, so a frame of rain costs three
uniform writes) plus additive splash pulse rings riding the slick road under
the car; a winding-flip culling bug in the streak stretch matrix was caught
by bisection (opacity 3.0 drew nothing, DoubleSide drew the streaks). City
towers gained a vertex-colour base-AO gradient, per-instance tint jitter and
a wider contact skirt so the slabs read grounded at distance. City 135 /
nordic 82 draws, six-track soak 0 resets / 0 falls, threshold still pinned.
**Mirror pass:** rain-slick asphalt now reflects — the kit renders a half-res
mirrored scene once per frame, but only where the road under the car is wet
or icy (ramped, so the wet/dry boundary fades instead of popping), and the
road shader mixes it in at fresnel-weighted grazing angles, so neon towers
and lamp heads streak across the surface like a water film. The audit that
measured it (246 draws city with both passes, 1.8 vs 0.94 ms CPU A/B,
identical frame EMA on/off — the pass fits inside the vsync blanking slack)
also caught a latent bug: the dynamic-resolution ladder read the raw rAF
interval, which on a 60 Hz panel sits at 16.67 ms even when the GPU has
slack, so every frame counted as overload and the ladder fell to the 0.75
floor on every 60 Hz monitor. Vsync-aware hysteresis (period ratchet plus
absolute guards) restores full resolution: quiet boots hold 1.0, a synthetic
40 ms burst steps down, quiet climbs back. Six-track soak 0 resets / 0 falls,
threshold still pinned.
**Screen-space reflections:** phase 17 replaced the planar mirror on wet
roads with a budgeted raymarch — half res, 16 taps, reusing the AO depth
prepass for geometry and the AO-composited beauty for hit colours — so the
ribbon reflects the city at parity GPU ms while shedding 114 draws (242 vs
356 city all-passes). At the same position the mirror's reflection was near
invisible at the chase angle while SSR shows what the water film actually
does at night; a 2×2 diffusion tap softens the mirror to microfacet asphalt.
The mirror pass stays as the shed fallback when the res ladder parks.
**Ambient occlusion:** contacts now darken — a custom screen-space AO (packed-
depth prepass, 12-tap view-space hemisphere kernel, full-res composite) sits
between the beauty pass and the HDR clamp, with an emissive-preserving mask
so neon and the sunlit car keep their bloom while crevices and contact points
occlude. Transparent FX (rain, splash, pools, decals) are hidden from the
depth prepass so weather cannot speckle the road. Cost: city 356 draws
all-passes vs the ≤2,000 cap and ~0.5 ms of CPU submit; the res ladder sheds
AO first if it parks at its floor. A phase-16 GPU timer-query audit (the
frame EMA is vsync-blind to GPU cost) measured full-res AO buffers at +0.10
ms mean over half-res — frame mean 3.9 ms, 49% of the 8 ms band — so the AO
buffers ship at full res, with a scale knob for weaker tiers. City and
desert A/B pairs show the contact pooling with no halos on thin posts;
six-track soak 0 resets / 0 falls.
**Phase 18 — "much more realistic and full alive":** five parallel passes land
together. All six stage tracks become **closed circuits** — verified seam
surgery turns the naive 141–150° hairpins at the junction into 0.0–1.9° C¹
seams — roads widen to 16–18 m with derived 4-lane markings and **opposing
traffic** on every stage; instanced **vegetation (~×44)** of grass, broadleaf,
conifer and rock bands the terrain by zone and sways in the wind; **lens
flares, horizon haze, pooled skid marks and smoke/dust** join the FX chain;
the hero car gains **clearcoat paint, glass, chrome, rims, an aero kit, night
lamps and exhaust glow** plus a per-mood PMREM environment; and the chiptune
bed gets a song registry with a faithful **Magical Sound Shower** cover (M
hotkey / pause-menu row). The wet-road mirror+SSR bridge survives the rewrite
(restored verbatim after a mid-flight drop), and integration browser-
verification caught a lens-flare GLSL compile bug that tsc cannot see. Draw
audit 688 ≤ 2,000 cap, six-track soak 0/0, strict tsc clean.
**Phase 19 — model quality:** trees are rebuilt leafy and much bigger —
jagged skirt tiers with leaf-cluster tufts (conifer) and displaced canopy
lobes with leaf cards (broadleaf), ×1.2–1.45 scale with super-proportional
trunks (forest conifers mean ≈12.8 m), ±36% per-instance variation, and
shadows on the near/mid tiers. Density climbs to the **literal 60× ask
(1.16M trees)**: review proved the first 12-triangle far tier over-budget,
so the horizon band became a ≤4-triangle opaque silhouette at flat
per-track densities — a solid forest wall to the ridgeline, ×60.00 on
every track with a far band, worst chunk 884k tris inside the 900k line. Cities grow
**10×** (16→160 lots/chunk, four facade canvas variants with slab lines,
mullions and grime, setbacks, podiums and water towers); landscapes gain
four zone kinds, six landform features and four procedural ground-texture
kits; rival/civvy/police cars leave the cardboard-box era for bevelled
extruded silhouettes with three body variants each and the hero's
clearcoat/glass/chrome material language; and the bay gets a converted CC0
date palm. Draw audit 864 ≤ 2,000, six-track soak 0/0, strict tsc clean.
**Phase 20 — variation & realism:** the operator's critique was that trees
and buildings repeat too closely and don't look real, with real photos as
the target. Seven reference photographs were viewed and measured — foliage
luminance spanning deep shadow to sun tips, per-tree hue spread, canopies
as leaf clusters with gaps, neighbour albedo and roofline variance — and
both fleets were rebuilt against them: trees now come in shape variants
(tall spruce, drooping fir, broken-top spires, rare dead spikes; round /
oval / wide broadleaf) with 82/13/5 % size buckets, anisotropic scale,
photo-range colour jitter, needle-streak and leaf-cluster canvas textures
and canopy-underside AO; cities now mix stone / concrete / glass / brick /
cream neighbours with per-family window grids, spire / stepped / hip
crowns, street-level signage and awnings, and rare 160–220 m landmarks.
Draw audit 1,158 ≤ 2,000, six-track soak 0/0, strict tsc clean.
The payload audit re-runs green at **5.01 MB / 25 MB** with the manifest
shipped. **Week 14 — reach & soak (roadmap complete):** on-screen **touch
pads** (steer / GAS / BRK / handbrake / reset / pause, plus a drag-mode shift
row) inject into the keyboard action set on coarse-pointer devices
(`?touch=1` forces them); the game is an **installable PWA** — web manifest,
generated synthwave icons (`tools/makeIcons.mjs`, zero deps) and a service
worker that precaches the shell for offline play; **MP auto-reconnect** with
0.5/1/2/4 s backoff re-joins a bounced relay in a measured **2.4 s** (launch
checklist: < 5 s). The final soak is clean (0 console errors across load,
drive, all six modes and 4-player MP) and the launch checklist is evidenced
line by line in `LAUNCH_CHECKLIST.md`.
Everything else from Weeks 1-8 stands: Most Wanted pursuit (HeatDirector 1-5),
Quick Race, **WebSocket multiplayer** (20 Hz snapshots, 120 ms interpolation),
**Time Trial** ghosts (top-5 localStorage board) and **Drag Race** (staging
tree, launch window, best-of-3) across five procedural worlds — Mountains,
City Lights, The Bay (ocean shader), Highland Rally, Nordic Winter Pass.
All audio is synthesised in Web Audio. Underneath: fixed 60 Hz sim loop,
Three.js r187 `EffectComposer` chain (MSAA HDR → bloom threshold 1.0 → ACES →
optional CRT), per-mood PMREM environments, clearcoat paint, chase cam with
FOV speed curve, and a title screen that *is* the game. The track is fully
**procedural**: seeded Catmull-Rom spine, 256 m chunks streamed through a
chunk ring. The car is a real **Rapier ray-cast vehicle**.
The full lean technical design and 12-week roadmap live in [TDD.md](TDD.md); its
Appendix A carries the reproduction prompt (it gets inlined into the root README at
launch, per repo convention).

## Run it

```
npm install
npm run dev      # → http://localhost:5173
```

**Controls:** W/S throttle & brake · A/D steer · Space handbrake · R reset.

Drive **The Mountains** end to end: valley start, three switchbacks, ridge pass. The
road banks into the corners and the shoulders are gravel (grip drops); the terrain
follows the banked road plane, so cutting a corner is survivable — wedging under the
ribbon is not a thing anymore. `window.__outrun.KNOBS` exposes every feel constant
live in the console; the debug handle goes away with the mode layer.

## Hosting — one build, two targets

The production build (`npm run build` → `dist/`) is **the same artifact everywhere**;
multiplayer decides its own fate at runtime:

- **GitHub Pages** serves the repo statically — the hub and all subprojects, with the
  **committed** build at `Outrun-86/dist/` (the hub card links straight into it, so the
  site can be served from the branch with no CI at all; `.github/workflows/deploy.yml`
  rebuilds it fresh whenever Actions compute is affordable). There is no `/ws` endpoint
  on a static host, so the client's relay probe fails and the MULTIPLAYER entry disables
  itself (hidden, cycle-skipped, launch-guarded). Everything else — six tracks, all
  single-player modes, championship, ghosts, the offline PWA shell — works untouched.
- **Cloudflare** (`.github/workflows/cloudflare.yml`) deploys the full experience: one
  Worker serving `dist/` as static assets **and** the MP relay as a WebSocket-Hibernation
  Durable Object at `/ws` (`server/cloudflare/worker.ts`, a 1:1 port of `server/server.mjs`).
  Same-origin `wss://host/ws` needs no client config. Needs repo secrets
  `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`; local check:
  `npm run build && npx wrangler dev --port 8788` → `node server/dosmoke.mjs ws://localhost:8788/ws`.

The endpoint the client dials is derived, not configured (`src/net/client.ts` → `relayUrl()`):
a `?ws=` override wins; https → same-origin `wss://host/ws`; http → the dev relay on `:8787`.
Localhost skips the probe entirely (the relay is optional in dev). `?mp=0` / `?mp=1` force
the multiplayer entry off/on for testing; one failed probe on a static host logs a single
benign WebSocket-error line in the console by design.

**Phase 21 — operator triage + cars/nature realism (2026-12-13):** the lens
flare that "multiplied" was screen-wide bright extraction stacking a ghost
train per lit pixel — rebuilt as ONE sun-anchored source (single bright tap
at the projected sun uv + 5 analytic ghosts + 1 gated streak, energy under 1
linear, taps 22 → 2). Traffic runs on the right now (the spine side vector is
the *left* normal — sign flip, proven on the 18 m street), and traffic
collides: 3.0 m world gate, lateral impulse, startle brake, lane nudge, and
a stopped player reads as an in-lane obstacle. Seven police defects fixed,
including the two the operator felt most: cruisers materialising ahead on
closed circuits, and a standstill surround that ground the parked car
instead of pinning it (the surround now parks at 4.0–4.3 m — inside bust
range, outside the body shell — and arrests); mode RESTART no longer carries
the previous run's speed into the new mode. The hero car left its "pastel
pee-mustard" (a vertex-count paint-routing bug picking the black grille trim)
for three metallic liveries on physical paint over the per-mood PMREM —
rosso + black, gunmetal + carbon weave, white + blue (`L` cycles) — and the
cartoon trees became seeded L-system branching with 2-tri far-band imposters
graded to the live fog colour, textured corridor-biased grass and extended
contact-shadow decals. Draw audit max 663 ≤ 2,000, worst chunk 859,698 ≤
900k, FAR placement byte-identical to phase 20, six-track soak 0/0, tsc
strict clean; before/after evidence in `evidence/phase21/`, details in
SOAK.md "Phase 21".
