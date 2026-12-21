# OUTRUN // 86 — post-launch backlog

Filed Week 12 (TDD §7 W12 DoD: "post-launch backlog filed"). Order is
priority, not chronology. Items 1, 3, 4 and the 2026-12-14 closure batch
(2, 7-audit, 8, 10, 11, 13, 14, 15, 16) are **done**; they stay in place
(other docs cite their numbers). 5, 6 and 9 are **blocked on hardware** —
stated as blocked, not silently dropped.

1. **Public deploy** — ✅ **DONE** (2026-12-11): GitHub Pages serves the repo
   branch-based — no CI needed; `dist/` is committed and the hub card links
   `Outrun-86/dist/index.html` directly. Live and verified endpoint-by-
   endpoint + in-browser: https://morbobon.github.io/WebVibes/ (LAUNCH_
   CHECKLIST.md · "Live deploy verification"). Single build everywhere:
   multiplayer auto-disables on this static host (client relay probe).
   Full-MP hosting is staged — `cloudflare` workflow + Durable Object relay
   at `/ws` (dosmoke PASS against node relay and DO) — pending operator
   secrets (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`) + Actions
   credits.
2. **Hero-car GLB swap + credits/attribution screen (W13)** — ✅ **DONE**
   (closed 2026-12-14): BlendSwap pipeline (Draco + KTX2) into
   `public/models/` with provenance in `public/manifest.json` (13 assets +
   4 libraries); hero GLB wired at `heroModel.ts`. Credits overlay verified
   live: the CREDITS row opens on pointerdown (title binds `pointerdown`,
   not click) and renders every uploader-declared license from the manifest
   (Audi R8 LMS CC0 · lowpoly rocks CC-BY 4.0 · neon cactus CC0 · pine pack
   CC-BY 4.0 …). Payload audit GREEN: `tools/payloadAudit.mjs` — 32 files,
   35.93 MB of the 150 MB budget (the old 25 MB first-load line was
   superseded by the asset-bank budget).
3. **Sixth procedural track (W13)** — ✅ **DONE** (commit 7777c09): Desert
   Highway — noon dome mood, sand vertex palette, saguaro/red-rock/brush
   instanced scatter, asphalt→sand shoulders; title-screen slot; standalone
   stage — the championship season stays the classic five events so saved
   seasons keep their round indices.
4. **Touch controls + PWA install (W14)** — ✅ **DONE** (commit bb94a28):
   steer/GAS/BRK/HB/RST/⏸ pads + drag shift row injecting the keyboard
   action set (coarse-pointer detect + `?touch=1`); web manifest, generated
   synthwave icons, service-worker shell precache (prod-only registration),
   offline play verified (SW scope correct at origin root and under the
   Pages subpath). Pads are HUD-only DOM — draw-call audit unchanged.
   Real-device pass still open (#9).
5. **GPU/60 FPS re-measure on target hardware** — ⛔ **BLOCKED (hardware)**:
   this dev box renders through software GL: the `EXT_disjoint_timer_query_
   webgl2` readout quantises to 2.25 ms (budget ≤ 8) and the frame period is
   pinned by the environment's rAF cap. Needs the operator's mid-range
   laptop; nothing in this environment can produce the number.
6. **Linktest (c) on uncapped hardware** — ⛔ **BLOCKED (hardware)**: the
   continuity check failed once under this environment's timer throttling
   (delayed-link re-emits cluster into micro-spans); a span guard in
   `server/linktest.mjs` now holds across them (PASS, max jump 0.700 m of
   the 1.0 m budget). Re-run on a clean, uncapped machine to confirm the
   guard was sufficient, not necessary.
7. **Chiptune ear-check** — ✅ **AUDIT SHIPPED** (2026-12-14), ear-check half
   ⛔ blocked: `window.__outrun.audioAudit()` is the automated stand-in —
   boot the graph, trace scheduler voices per variant, probe the duck and
   the slider write contract, restore state. Measured: duck targets written
   exactly 0.25 / 0.19375 / 0.1375 at engine 0 / 0.5 / 1 (base −12.04 dBFS,
   in-rain duck delta −5.19 dB); channel buses per the constructor contract
   (bass 0.6 · lead 0.32 · arp 0.35 · chords 0.4 · drums 1 · kick 0.6 ·
   snare 0.5 · hat 0.22); snare HP 1400 Hz Q 0.7 + hat HP 6500 Hz Q 0.7;
   music slider write 0 → restore 0.7 exact. Voice traces: c64 = pulse25
   bass/arp/stabs + triangle lead + noise drums + sine-drop kick;
   synthwave = saw+sub-sine bass, pulse50 lead/arp/stabs, detuned-saw pads.
   The real-speaker spot-check (pulse/triangle/noise balance by ear) needs
   hardware this environment does not have — stated as blocked, not
   fabricated.
8. **MP relay scale** — ✅ **DONE** (2026-12-14): `server/scale.mjs` harness
   against the real relay — 6 rooms × 12 clients = 72 sockets pumping 20 Hz
   snapshots for a 30 s session, one socket per room dropped mid-run and
   rejoined: rosters exact (12 × 6), inbound ≥ 75 % of theoretical
   (tolerance 70 %), zero client errors, fresh room joins after the session
   (relay alive). PASS, exit 0. Reconnect alone was already verified
   (Week 14 kill→restart rejoin 2359 ms, SOAK.md).
9. **Phone device pass (Week 14 follow-up)** — ⛔ **BLOCKED (hardware)**:
   touch pads are verified with synthetic pointer events + coarse-pointer
   detection; one real-device pass (portrait/landscape safe areas,
   multi-touch steer+gas, PWA install prompt on Android/iOS) needs a phone
   before public launch.
10. **Residual on-ribbon chord jolts (phase 2)** — ✅ **DECISION-CLOSED**
    (re-measured 2026-12-14): mountains follow-cruise hold, 14 s at ~173
    km/h — 13 kicks, 12 inside the documented 1.35–1.94 g band, one 4.04 g
    crest outlier at the speed peak; 0 resets, 0 flips, air max 0.03 s. No
    repeatable clusters remain; the revisit trigger (player feedback calling
    the ride harsh) has not fired, so the phase-2 verdict stands: denser
    ribbon sampling / suspension retune unnecessary at current numbers.
11. **Lab sweep past the drag strip end** — ✅ **DONE** (2026-12-14):
    open-spine boundary guard in `lab.ts go()` — on a `closed: false` spine
    the stage ends at `samples.length − 1 − 15 m` with a single `stripEnd`
    event and a `stripEnded` latch so later stages don't re-fire. Verified:
    drag sweep → `boundary@9.75`, `stripEnd@13.95 idx=217 lat=−5.05` (on the
    ribbon), 0 resets, 0 flips — the void free-fall is gone.
12. **Surface visual differentiation** — ✅ **DONE** (2026-12-12, phase 5):
    phase 3's tints multiplied over the dark asphalt base, so snow/ice/dirt
    read as asphalt; phase 5 replaced them with per-surface BASE colours in
    the procedural strip (snow packed + light speckle, ice blue + gloss
    roughness 0.3, dirt/gravel warm, wet darker), cached per surface.
    Screenshots: nordic snow spawn + glossy ice lake, highland dirt, city
    wet. Physics side was done in phase 3 (SOAK.md "Phase 3").
13. **Closed-loop circuits** — ✅ **DONE** (closed 2026-12-14): every stage
    def carries `closed: true` (trackDef.ts — the lap-circuit reading wins);
    the drag strip stays point-to-point by design. Phase-18 surgery
    (modulo wrap, lap plumbing in race.ts) landed and is exercised by the
    six-track soak's lap counts.
14. **Motion blur + TAA revisit (TDD rev 2.2 pillars)** — ✅
    **DECISION-CLOSED (deferred, 2026-12-14)**: both revisit triggers are
    unmet — the #5 target-laptop headroom measurement is hardware-blocked
    (software GL quantises the timer), and the operator screenshot gate has
    not passed (the 2026-12-14 crop batch kept landing). Neither is adopted;
    the post chain stays ~10 calls. Revisit only when #5 unblocks AND the
    crop gate passes.
15. **Rural pine albedo lift (phase 21 follow-up)** — ✅ **DONE** (2026-12-14):
    `props.ts` pineMat `0x1d3323` → `0x2e4d36` (lum ≈12 % → ≈20 %) — still
    silhouettes against a blown horizon, no longer a black cutout under the
    low-sun moods. Nordic/mountains moods re-shoot: conifers read as green
    masses at twilight and night.
16. **Shoulder apron + tree-line band reads flat/unlit at raking light** —
    ✅ **DONE** (2026-12-14): (a) seam fringe — the first grid rows outside
    the ribbon darken toward the road tone in `terrain.ts colorFor`, so the
    seam reads as shoulder grime instead of a luminance cliff; distance-
    aware per-pixel mottle ramps in past 60 m on the apron (`vWPos` varying +
    one hash, ±10 % at 150 m) breaking the flat paint wedge; (b) vegetation
    albedo lift rides with #15 (pineMat + the phase-21 canopy bakes);
    (c) haze band fade-in 35 % → 55 % so the tree line keeps contrast
    against a blown horizon.

## Operator crop batch (2026-12-14) — resolved look fixes

Not numbered backlog items; filed here so the evidence chain stays in one
place. Six-track soak after every batch: 0 console errors, 0 non-finite
renderPos/speed samples.

- **Wet-road rule** ("reflection should not be there when it is not raining —
  more visible when it IS raining — for ALL asphalt/concrete roads"): the
  mirror/SSR/puddle kit now gates on actual precipitation
  (`weather.rainLevel`, new getter) instead of the zone table — city's
  built-wet strip no longer mirrors under the clear title sky. Dry pave is
  matte: `envMapIntensity` cut to 0.35 on asphalt + wet surfaces (the kit is
  the only reflector on pave). In-rain read goes up: mirror gate 0.5 → 0.75,
  SSR 0.45, puddle film `wetVar` 0.55·mix(0.3, 1).
- **Night car readability, v1 → v2**: dark liveries silhouetted to pure
  black under the night rig → load-time albedo floors (hero `heroModel.ts`
  + bank `glbCars.ts`, lum ≥ 0.06 on metallic paint) + env floors. The v1
  flat emissive fill was rejected by the operator ("washed out … like you
  just turned up for ambient") and retired: `carFill.ts` now carries a
  mood-scaled envMapIntensity response on registered paint (night ×1.5,
  twilight ×1.05·base) — shaded, hue-preserving, zero per-frame cost.
- **Nordic/sunset balance** ("road too bright, cars too dark"): snow/ice
  albedo another ~12 % down (`#8793a1` / `#76879a`), snow grain alpha
  0.16 → 0.09.
- **Desert flat shoulder** ("more texture/shadow/terrain variation"): day
  sun 62° → 47° elevation + intensity 2.8 (longer, directional shadows),
  hemi 0.7 → 0.6 (shadow side keeps contrast), dune ripple amplitude
  0.085 → 0.17 + macro-patch crust mottle (warm sand ↔ pale crust) on the
  dune zone.
- Earlier in the batch (commits 8791795 / 42959c8): rain-only reflection
  kit on ice/snow, traffic recycle occupancy guard, dome-sun wiring, pine
  lift, haze taper, seam fringe + distance mottle.

## Headlight kit + layer-gate post-mortem (round 6, 2026-12-14)

Operator: "would be nice with headlights..." (oncoming civvies), "the
player and opponents cars should have real lights", then "We used to
have actual lights on ... At least hero" — the last one was the key:
the memory was correct, and the regression was found and fixed
(`f4809f9` pools, `1c76105` cone restore).

- **Layer-gate trap (do not re-add):** three.js has NO per-object light
  layers. `WebGLRenderer`'s light gather only tests
  `light.layers.test(camera.layers)` (three.module.js gatherLights), so
  a light whose layers miss the camera's is dropped from the render
  state entirely. The 9ecda84 "sourceless roof-beam" fix put every car
  cone on `layers.set(1)` while the camera rode layer 0 alone: cones
  were on in the scene graph and illuminated nothing anywhere. Roof
  blobs are cone geometry's job (converging targets, tight half-angle,
  low penumbra), never light layers.
- **Cone tuning (by crop):** 110 cd @ decay 1.5 landed under the
  twilight ambient (read as OFF); 260 cd @ 1.25 blew the near ribbon
  to a white sheet. Settled: hero 2×110 cd, rival 90 cd, decay 1.25,
  half-angle 0.32 (rivals 0.34), penumbra 0.35, targets converging
  ±0.9 @ −17 — beam wedge with road markings showing through, lane
  neighbour rooflines outside the cone, shoulders/facades still kiss.
- **Ground pools:** `lightPool.ts getHeadPoolTexture` (tight core:
  0.6 alpha → 0.3 @ 35 % → 0.07 @ 70 %) + `makeHeadPoolMaterial`;
  the prop street radial dies too slowly and read as a grey fog
  sheet at car footprint. One additive disc per car ahead of the nose
  (hero twin warm 0.45 @ z −4.3, rival warm 0.5 @ −4.2, civvy cool
  blue 0.5 @ −4.5), flat-to-chassis hang, draw budget +4 (≈258 vs the
  2000 line).
- **Gate:** `moodLightsOn` = night/twilight/sunset, re-applied at
  fleet spawn in `runMode` (the race traffic fleet is created AFTER
  `applyMood` ran) and in `spawnTitleTraffic`; day moods keep pools +
  cones shut (desert sweep: 0 lit spots).
- **Verification:** nordic-twilight grid + running frames (attached
  wedge, pools, no sheet/roof blobs), night mountains + sunset bay
  frames, desert day gate shut, seven-track soak 0 errors / all
  finite, tsc clean.

### Cone-target bug (operator crop 2026-12-14: "the lights are pointing backward") — fixed

- **Symptom:** rival light patches read beside/behind the cars at every
  grid. Seven-track sweep: streak present on ALL tracks, including the
  closed-gate moods (overcast, day) — the mood gate only closes pools +
  cones, never the emissive lens insts.
- **Diagnosis (top-down arrow probe):** rendered the car from above with
  one arrow per rig vector (nose / pool / spot-aim / head-lens / tail-
  lens / tangent / travel). Dots vs travel: nose +1, pool +1, head-lens
  +1, tail-lens −1, tangent +1 — all aligned; the single outlier was
  **spot-aim ·travel = −0.99**. Every rival SpotLight aimed at three's
  default detached target Object3D parked at the world origin: the rig
  builds a per-car target, drives it in `place()`, adds it to the scene,
  but never assigned `l.target = t`. Far from the origin the 50 m cutoff
  killed the beam outright; near it the pool landed behind/beside the
  car. One-line fix in `rivals.ts` (`l.target = t`): aim·travel +1/+1/+1
  after, beam wedges forward of the noses in grid + driving frames. The
  hero rig was never affected (its targets ride the shell, assigned).
- **See-through-glass bleed — closed by the light-unification entry
  below.** The white slash across rivals'/civvies' rear glass was the
  ungated wide emissive nose-lens insts (emissiveIntensity 1.05, never
  mood-gated) seen through the see-through shell glass (folded 0.62, no
  interior) from the chase cam. CORRECTION (2026-12-14, unification pass):
  an earlier note here claimed the hero "escapes it twice over" via a
  mood-gated lens emissive + a small flush box — wrong on the generic GLB
  path: setLightsOn was a no-op there ("the GLB carries its own lamp
  materials") and the Porsche's lens is a full-size cluster, not a flush
  box. The residual slash on a chase frame AFTER the cull landed is sky
  specular on the glossy glass, not lens glow: with every camera-behind
  rival's head-lens instance verified zero-scaled in that frame, no lens
  emissive can reach the pixel. Fix = the rear-lens cull + always-on card
  treatment in the unification entry below.
- **Verification:** tsc clean; seven-track soak 0 errors / all finite;
  draw budget unchanged (the target is an Object3D — no new geometry).

### Reverse gear (operator 2026-12-14: "add reverse") — landed

- **Ask + shape:** the car must be able to back up. Operator-chosen:
  brake-when-stopped — hold S/Down once the car has all but stopped and it
  eases backward; no new keys. Player car only; AI/traffic keep racing forward.
- **Where it hooks:** `Controls.allowReverse?: boolean` is the opt-in, set only
  by `Car.step` (the player's normal drive path, controller.ts). The
  countdown/result hold (`brake: 1`, main.ts) and the AI/traffic fleets omit it,
  so their brake is byte-for-byte unchanged — nothing backs up at the grid. In
  `applyControls` (vehicle.ts), brake held + no throttle at speed ≤
  `reverseEnter` flips the pedal to a capped backward drive: `revRamp` eases it
  in (~0.25 s, mirrors the handbrake ramp), `revTaper` caps reverse speed at
  `reverseVmax` and reverts the pedal to a brake beyond the cap (a backward roll
  can always be braked, never coast). Brake is zeroed while reversing; the
  stop-guard only guards the forward-brake zone.
- **Knobs:** reverseForce 1800 N/wheel (vs engineForce 4200), reverseVmax 5 m/s
  (~18 km/h), reverseEnter 0.5 m/s, revRampK 4/s. Feel values, browser-tunable.
- **Verification (live, mountains quickRace):** countdown hold + brake = 0 m/s
  (grid stays); accelerate to 9.2 m/s → brake → samples 2.94 / −0.19 / −1.44 /
  −2.4 / −3.06 / −3.53 (smooth cross-zero into reverse, capped well under
  reverseVmax); release → coasts (−3.42). HUD prints the speed magnitude, so the
  negative sign doesn't break it. Seven-track soak 0 errors / all finite; tsc
  clean; zero per-frame allocation (scalars + one preallocated revRamp field).

### Player-pool light unification + rear-lens cull (operator: "always strip that headlight mesh out of the body and re-instance the extracted triangles as a bright emissive card") — landed

- **Directive:** hero + rivals share ONE light language — strip the model's
  own lens glass out of the merged body and re-instance the extracted
  triangles as a bright emissive card. Paired with a rear-lens cull so the
  bright front card can never bleed through the see-through shell glass
  from behind (the occlusion half of the "lights are pointing backward"
  read; the beam-direction half was the cone-target fix above).
- **Detection at bank load (`glbCars.ts`):** merged units lose node
  identity, so `isLightLensNode` walks the ancestor chain at load — the
  semantic group names (`M_LightGlass_OuterRed` /
  `M_LightGlassNormal_OuterClear`) survive GLTFLoader sanitisation even
  when the material names are opaque (the Porsche 991 phong SG numbers).
  Conservative by design: `LightBucket` structure + `alphaadd` glow cards
  are housing/volumes, excluded. Probe-verified (glb-lensscan, 2026-12-14):
  porsche 3 LENS + 1 BLOCK; delorean 8 BLOCK (alphaadd); traffic packs +
  gallo + asphalt8 0 hits — their material-name regex path untouched.
  `CarUnitMesh.lens` tag; fleets honour `e.lens ||` the regex in body-skip
  and splitLightGeo.
- **Hero cards (`heroModel.ts loadHeroCarGeneric`):** lens meshes split out
  of `bodyMeshes` before the merge; the cards ride the IDENTICAL step+shift
  normalization (they can never drift off the bodywork); ±0.8 z-split
  head/tail (the fleets' splitLightGeo thresholds); `bakeClusterShade`
  round-7 falloff; materials mirror rivals.ts rivalHeadMat/rivalTailMat
  (KEEP IN SYNC — one light language); +2 draws to the hero budget. Cards
  ride always-on like the fleet lamp insts (the mood gate owns cones +
  pools only); `HeroExtras.headLens` exposes the head card to the cull.
  Audi keeps its rig-specific loader (no lens-named groups → no cards).
- **Rear-lens cull:** fleets bake it in `place()` — project cam−car onto the
  chassis forward (local −Z nose); past the tail plane (rivals −2.4 m /
  traffic −2.35 m) the head-lens instance takes a degenerate zero-scale
  matrix (`_mZero`, the brake-swap trick); tails never cull. Camera plumbed
  as an optional trailing update param (`qr.update` / `traffic.update` →
  `camPos` field; main.ts passes `camera.position`; the title fleet passes
  nothing → no cull there). Hero: `applyRenderPose(alpha, cam?)` runs the
  same test off renderYaw (forward = (−sin yaw, −cos yaw); probe-verified
  dot +0.99999 against the chassis quaternion's local −Z).
- **Latent fix found en route:** traffic's procedural lamp writes ran AFTER
  the wheel loop had overwritten `_m`/`_p` — bars would have stamped onto
  the last wheel's matrix. Unreachable while the bank loads (GLB path), but
  recomposed before the writes; rivals' place() already ordered its lamp
  writes ahead of its wheel loop.
- **Verification:** tsc clean; bank probe exact (porsche lens buckets 896 +
  1644 tris = head 1586 / tail 58+896; hero cards 1586/954 with the
  lensShade attribute); front-grid freeze capture: hero + 3 rivals' lenses
  glowing (head card visible true, 0 errors); chase capture: tails lit,
  hero cull false, fleet head instances 3/3 zero-scaled with every rival
  camera-behind, tails 0/3; seven-track soak 0 page errors / 0 console
  errors; 60 FPS in captures. Evidence: evidence/lightunification/
  grid-front.jpeg + chase-rear.jpeg (untracked, phase25-veg convention).

### Drag-strip roadside dressing — buildings + traffic signals (operator 2026-12-14: "Add these to the sides of the strip") — landed

- **Assets staged** under `public/models/props/strip/` (one folder per pack,
  qvox asset.json provenance convention): concrete-buildings (Old Concrete
  Building Pack, CC-BY-4.0 Frid.blend), traffic-signals (Econolite 8-inch EOI,
  CC-BY-4.0 Signalrenders), old-warehouse (ps1 old Warehouse, **CC-BY-NC-4.0
  ⚠ NON-COMMERCIAL**, Wardster — flagged in asset.json + manifest.json per the
  DeLorean precedent), construction-building (00amza, CC-BY-4.0). Four
  manifest.json credit entries added (in-game credits read that file).
- **Loader** (`stripProps.ts`): boot-time `loadStripProps()` rides the
  existing 3.5 s world-asset race in main.ts; partial/failed fetches degrade
  per category, total failure keeps the bare strip (pre-change behaviour).
  Three loader traps found by probe, all fixed in-module:
  1. **GLTFLoader sanitises node names** (spaces → `_`, dots stripped:
     `building 1` → `building_1`, `Cube.035` → `Cube035`) — `findNode` now
     matches on the alphanumeric skeleton; material regexes use the
     underscore forms (`PLASTIC_RIM`, `EOI_(GREEN|RED|AMBER)`, `_ON`).
  2. **Origin-stacked pack**: the concrete pack places all three buildings at
     the origin (no node transforms) — meshes bucket under each top-level
     group node into separate templates.
  3. **Stray low vertices** (PS1 rips): the warehouse shell carries lone
     vertices far below its visual base; a plain bbox min lifted the whole
     template ~2 m off the ground (frozen-car-visible-under-the-box evidence).
     `robustGroundY` takes the lowest 1 m bin holding ≥ 4 vertices instead.
- **Orientation**: the concrete pack's window/graffiti facades sit on the
  local +X face while placement aims local +Z at the road → `yawFix −π/2`
  (verified both sides in close-ups). Signals: heads-only pack → procedural
  poles; variant-A heads (035/041/037/040 = off/red/green/amber); every part
  baked through R_x(−90°) so the head stands red-on-top facing +Z; heads
  face −tangent (lens face toward the approaching driver); ON lenses keep
  the source emissive at intensity 1.05 (house bloom cap: coloured ≤ 1.1);
  OFF lenses + rim + clear backing merge into one vertex-coloured hardware
  mesh per state (propAssets precedent).
- **Placement**: 4 buildings per side per 256 m chunk (industrial mix,
  seeded weights, lat band pushed clear of the corridor apron by the
  footprint half-diagonal) + signals every ~38 m alternating sides on the
  shoulder (lat 8.4). All instanced per chunk (buildings per template-role,
  poles/housings/hardware/on-lens per state) ≈ 20 draws per chunk; zero
  per-frame cost; module-level geo/mat carry `userData.shared`.
- **Verification:** tsc clean; instance-matrix probes (13 signals, per-state
  hardware, on-lens at head height 4.7 m); close-ups: signal head glow +
  red-on-top, concrete facades fronting the road, warehouse grounded;
  chase captures; seven-track soak 0 page / 0 console errors; 60 FPS.
  Evidence: evidence/stripdressing/ (chase, concrete-front, signal-head).
- **Follow-ups (not blocking):** offline trim of the signals GLB (5.8 MB for
  four heads + four unused visor variants) and the construction pack's cm
  scale; warehouse orientation (dock faces the road) is a operator-eye call.

### Drag world expansion — runoff spine + vegetation + horizon haze (operator
### 2026-12-14: "end of the strip is the end of the world - make it larger in
### all directions and add some vegetation and fog or whatever etc.") — landed

- **Runoff spine, pinned race:** DRAG_STRIP points now [[0,0],[450,0],[950,0]]
  — the ribbon runs 500 m past the finish line as runoff (ends short of the
  phase-7 skirt disc at r=1000 so the ribbon never pokes into the valley-wall
  band). New optional `runLength` TrackDef field pins the RACE at 450:
  dragRace `finishArc` and the checker strip both read it (track.ts finish
  strip lands in the chunk containing runLength; default path byte-identical
  to the old last-sample formula). Traffic/police stay excluded on drag.
- **Wider band + vegetation:** terrainHalfWidth 40 → 110; the vegetation bank
  now runs on drag too (main.ts gate lifted) with a sparse FAR_FLAT drag rate
  (14/cell — silhouettes, not a forest wall) and new `vegInnerLat` (48) so
  trees never grow through the strip-dressing buildings' footprint.
- **Horizon haze:** the phase-7 skirt pair (disc + valley wall) stays fog:false
  (a full fog wash read as a beach/void band back then) but now rides a
  distance-gated mix toward the mood fog colour (impostors.addSkirtHaze,
  smoothstep 320→980 m; setSkirtMood re-grades the uniform per mood) — near
  skirt keeps its grade, far skirt dissolves into the horizon instead of
  cutting to black at night.
- **Verification:** tsc clean; finishArc probe = 444 with gridArc 40; freeze
  captures: checker pinned at 444 with runoff running on, horizon closes in
  fog colour from every direction (finish-pinned / runoff-wide / lateral-veg /
  behind-start); seven-track soak 0 page / 0 console errors; vegetation
  instances 32,701 across 4 drag chunks. Evidence: evidence/stripworld/
  (untracked, phase25-veg convention).
- **Environment flag (operator report 2026-12-14: traffic/opponents "lagging /
  glitching, out of sync"):** traced to a TRANSIENT machine-level GPU
  starvation window, not a code regression — a trivial single-draw WebGL page
  measured 1.3 fps and VRAM sat at 15.2/16.3 GB (GPU compute 4% while frames
  arrived at ~1 Hz = memory-stalled presents), and the same build measured
  60.2 fps with no code change once the window passed (sim clock then ticks
  1:1 with wall clock). At ~1 fps every agent steps ~once per second, which
  is exactly the desync look. 60 FPS re-measure stays hardware-dependent
  while VRAM is pressured (BACKLOG #5); traffic/rival code paths untouched.

### Rain rebuilt from scratch — camera-relative volume + projected streaks
### (operator 2026-12-14: "still vertical lines … remove rain entirely and
### start over from scratch") — landed, supersedes the 77326d6 slant fix

- **Why a rewrite:** two fix rounds (wind slant, fixed-slant blend in
  77326d6) still left the operator crop reading as sparse vertical dashes.
  Diagnosis: the uDrift integral (−carVel dt) double-counted the car — drops
  streamed at 2× car speed while streaks oriented at 1×, and the integral
  grew unbounded (−190 m measured live); aSpeed*uTime grew unbounded
  (precision risk); per-drop quads carried constant world-space width —
  sub-pixel far away, ribbon-wide ("lightsabre") within a few metres.
- **Research basis:** EA GDC 2006 "Artist-Directable Real-Time Rain"
  (depth/velocity-aligned streaks; a forward chase cam gets depth from
  perspective, so parallax layers fold into a single volume) and Peter
  Adams / adrian-dev "Cheap, Beautiful Rain" (one frozen geometry,
  shader-only motion, bounded sawtooth fall with frozen phase, per-drop
  constants carry intensity).
- **New rain (weather.ts):** 2200 instanced quads in a 56×36×56 box, one
  draw; static anchors + camera-relative mod wrap (no drift integral, no
  unbounded uTime); bounded sawtooth fall; streak direction = screen-space
  projection of relative velocity (wind − carVel, fall) via
  mv.xy*mv1.z − mv1.xy*mv.z with ±10° per-drop jitter and motion-blur
  stretch — radiates from the vanishing point at speed, wind-tilted parked,
  no fixed-slant hack; screen-constant width scaled by view depth keeps
  every streak a 2–6 px slash at any distance; NORMAL blending with a
  head-bright trail fade so streaks read on dark asphalt and bright sky.
- **Untouched:** splash decals, snow, and the whole WeatherSystem API
  (setWeather/update/setDensity/rainLevel/dispose) — main.ts needed no
  changes; wet-road rule intact (rainLevel 0 on every dry/snow track).
- **Verification:** tsc strict clean; forced city load proves
  applyWeather('city') → rain 0.5 fires from rebuildWorld unaided (the
  headless tab's countdown gate still blocks the menu-driven start path, so
  the menu flow stays operator-verified); captures evidence/vrain/
  (untracked, vrain convention): thin2_parked / thin2_speed30 /
  thin2_speed45 plus the city_night_* and thin_* passes that caught the
  ribbon width; full-frame draw audit 1176 calls with AO on (city), 594
  nordic, 230 desert — all ≤ 2000; three-track soak (city rain / nordic
  snow / desert dry) 0 page / 0 console errors.

### Tire smoke lit by the live rig + denser plumes + continuous skid ribbons
### (operator crop 2026-12-14: "smoke same color and brightness regardless of
### TOD or environment", denser smoke, skid marks dash into gaps) — landed

- **Smoke lighting:** puffs were unlit (`vec4(vTint, a)`), so dusk/night
  smoke kept its noon grey. RenderKit now stores SkyRig's live sun + hemi
  lights by reference (`kit.setFxLights`, wired once in main.ts) and per
  frame derives the view-space sun direction (camera.matrixWorld inverted
  into a preallocated scratch, `transformDirection`) plus linear sun /
  ambient colors; the fragment shades a pseudo-normal dome against them
  (`lit = uAmbient + uSunColor*(0.10 + 0.90*ndl)`). The sun key is
  Reinhard-scaled (I/(I+1.2)) so a 3.1 noon rig lights the plume without
  crossing the 1.0 bloom threshold; ambient is the hemi sky/ground mix, so
  the shaded side never goes black. Desert-day plumes read neutral grey,
  bay-sunset plumes read warm amber (evidence/vfx/).
- **Smoke density:** MAX_P 200→320, SMOKE_RATE 55→95, DUST_RATE 42→75,
  PASSIVE_DUST_K 16→26, SPAWN_CAP 8→12, uOpacity 0.5→0.62, puff sizes ~1.3×.
- **Skid continuity — three dash causes fixed:** (a) the quad-end alpha dip
  plus a 0.15 m overlap read as gaps → ends ramp flattened to
  0.80 + 0.20·smoothstep and SPACING 0.9→0.6 with QUAD_LEN 1.05→1.35 so
  consecutive quads overlap heavily; (b) a per-quad random noise-UV offset
  restarted the rubber field at every boundary → noise now samples in world
  space (`vW = position.xz × uTile`, the aSeed attribute is gone); (c) quads
  were oriented by car yaw, so drift ribbons zigzagged → quads now follow
  the wheel's per-step travel direction (perp = (−dirz, dirx)) with a tiny
  lateral jitter, and a per-quad slip-scaled `strength` multiplies alpha AND
  width (light slide = faint thin trail, lock-down = wide dark rubber).
  MAX_QUADS 400→1600, FADE_TIME 20→14. Still one draw call, zero per-frame
  allocation (strength/pos/alpha Float32Arrays + static uv/index buffers).
- **Verification:** tsc strict clean; desert-day + bay-sunset drift captures
  evidence/vfx/ (untracked, vfx convention); three-track soak (city rain /
  nordic snow / desert dry) 0 page / 0 console errors; full-frame draw audit
  980 city / 364 nordic / 258 desert — all ≤ 2000.

### Handling rework — tire force curve + Arcade/Simulation profiles
### (operator 2026-12-15: "almost infinite grip at low speeds at no grip at
### high speeds … lose grip and control when turning at speed") — landed

- **Root cause:** the old power-slide cut gated rear grip on SPEED —
  `slideMul = 1-(1-powerSlideMul)*speedFactor*(1-betaLim)` zeroed the slip-
  angle term below ~10 m/s (rails: β irrelevant, grip maxed) and multiplied
  rear μ by ×0.4 above ~30 m/s (any straight-line disturbance at speed was
  an unrecoverable slide). Removed entirely.
- **New model (Pacejka magic-formula shape):** per-wheel lateral force curve
  — parabola rise `x*(2-x)` to `slipPeak`, linear descent to `slipPost`
  over 3× the peak — evaluated from the per-wheel slip angle α (contact-
  patch velocity incl. ω×r, steer-rotated wheel frame, 1.5 m/s floor) and
  multiplied into Rapier `frictionSlip`. Grip is speed-independent (μ from
  the SURFACE_FRICTION table); countersteer recovers because α falls back
  under the peak once the car yawes into the slide.
- **Spin-cascade fix:** the falling branch + load sensitivity formed
  positive feedback (α↑ → ceiling↓ → slide↑ → α↑). Added per-profile
  `yawDamp` (N·m per rad/s) via `applyTorqueImpulse` — note this Rapier
  build has no `applyTorque`, and `addTorque` persists across steps —
  faded by `(1-hbRamp)` so the handbrake overrides assists. Load
  sensitivity from `wheelSuspensionForce(i)` vs static load, clamped
  [0.45, 1.25].
- **Profiles:** `PROFILES` carries everything handling-specific (vmax,
  powerSlideMul, steerSpeedK, latGCapK, driftBeta1/2, handbrakeSlipMul,
  slipPeak/slipPost, loadSens, tcSlip, yawAssist, yawDamp) — arcade =
  fun/unrealistic/ultra-fast (traction control cuts drive past `tcSlip`,
  loadSens 0), simulation = challenging/realistic/fast (softened:
  slipPost 0.78, loadSens 0.12, latGCapK 1.0 — the demand cap rides the
  tire peak so the limit feel is progressive, not a wall). KNOBS keeps the
  car-agnostic forces (engine/brake/drag/maxSteer/muScale/baseSlip/
  handbrake). Settings contract: `SettingsSave.handling: 'arcade'|
  'simulation'` (default arcade), pause-menu HANDLING row, applied at boot,
  in-menu, and via `__outrun.setSettings`.
- **Verification:** lab sweep (reset + setLinvel + rAF sampling) —
  straight-line 50 m/s both profiles: max β 0.013, rear lat slip 0.02
  (the old ×0.4 straight-line cut is gone); full-lock turns at 15/30/50
  m/s: max β ≤ 0.106 arcade / ≤ 0.073 simulation, settle β ≤ 0.138, 0
  flips everywhere (the sim spin cascade at β 1.508 is dead); straight-
  line β 0.002; HANDLING row live-verified in the pause menu (default
  arcade, toggle flips `vehicle.handling`); three-track soak 999 city /
  429 nordic / 258 desert draws — all ≤ 2000, 0 page / 0 console errors;
  tsc strict clean.

### Rain retune — screen-constant streaks, per-fragment soft profile, additive
### (operator crop 2026-12-15: "that looks awful" — white confetti slashes) — landed

- **What the crop caught:** 1–2 m world-space streaks (up to ~6 m with the
  speed stretch) at 0.72 alpha — white confetti slashes on night asphalt.
- **Geometry fix:** screen-constant streak length (`lenScale = depth/8`
  reference, clamped 0.35–2.2 — same trick the width already used, applied
  to the streak axis) + thinner screen-constant width + near gate
  (0.9–2.8 m dissolve) + far dissolve (36–52 m). Every streak is now a few
  percent of screen height at any depth, wind-tilted parked, radiating
  from the vanishing point at speed.
- **The real kill (found by shader bisection):** the soft smear profile was
  computed PER-VERTEX — a quad has only 4 corner vertices, all sitting at
  |x| = 0.5 where the width fade is exactly 0, so the interpolated vSoft
  was zero everywhere and every streak was invisible at any alpha (the
  "looks awful → invisible dots" whiplash). Fixed by passing quad-local
  coords through a `vQuad` varying and evaluating the profile per-fragment.
  Diagnosis path worth keeping: forced-red fragment (geometry OK) →
  per-varying colour viz (vSoft = 0 at every vertex) → constant-alpha
  control (pipeline OK).
- **Blending + level:** NORMAL → ADDITIVE (streaks glow on dark asphalt,
  saturate toward white on bright skies — read on both); base 0.42 ×
  intensity keeps streak-core added luminance ~0.13–0.19, well under the
  1.0 bloom threshold; count stays 2200 (mid-round 3200–4400 bumps read
  as whiteout stick-storms on top of additive over an already-lit city).
- **Verification:** city captures parked / 30 / 45 m/s at native crop
  (soft-edged thin streaks, wind tilt, radial speed pattern); tsc strict
  clean; 0 console errors across every round; draw calls unchanged (one
  instanced mesh — still one draw); wet-road rule untouched
  (`rainLevel` contract intact).

### Handling follow-up — the friction-circle ceiling collapsed at α = 0
### (operator 2026-12-15: "Car runs super slow like the handbrake is on") — landed

- **Symptom:** the car could barely accelerate on a straight — the friction
  circle was dead, so no drive transmitted.
- **Cause:** the rework's `tireForceCurve` carried the Pacejka force RISE
  itself (`x*(2-x)` parabolic branch) and was multiplied into
  `frictionSlip` — so at α ≈ 0 (every straight) the ceiling collapsed to
  ~0 instead of opening. The rise belongs to the solver: below the cap
  Rapier supplies force = demand, so force-vs-slip stiffness emerges from
  vehicle dynamics and the ceiling must stay 1.0 through the linear band.
- **Why the landing sweep missed it:** it sets velocity via `setLinvel`
  and measures β — it never accelerates from a standstill, so a dead
  drive path is invisible to it. Accel runs are now part of the handling
  verification.
- **Fix:** `tireForceCurve` returns 1.0 for |α| ≤ slipPeak, then the
  unchanged linear descent to `slipPost`. No other code touched.
- **Verification (drag strip, dry asphalt):** arcade 0→30 m/s in 5.0 s
  (42 m/s @ 8 s, rear slip ≤ 0.01, handbrake never latched); simulation
  0→30 in 6.7 s (engineMul/vmax taper as designed); wet-city arcade
  0→30 in 7.3 s. Cornering sweep re-run post-fix: full-lock at 15/30/50
  m/s both profiles — max β ≤ 0.139, 0 flips, straight-line β 0.000;
  tsc strict clean.

### Pace bump — faster car + faster reverse (operator 2026-12-15:
### "Make the car a bit faster and speed up reverse") — landed

- **Forward:** `engineForce` 4200 → 5200 N/wheel (+24% punch at every
  speed), `dragQuad` 0.22 → 0.20 so the top end climbs too. Profile
  caps untouched (arcade engineMul 1.25 / vmax 100, sim 1 / 80) — dry
  top ends land ~280 km/h arcade / ~230 km/h sim.
- **Reverse:** `reverseForce` 1800 → 3200 N/wheel, `reverseVmax` 5 → 8
  m/s (~29 km/h), `revRampK` 4 → 8 (0.125 s ease-in). AI/traffic/
  countdown still never set `allowReverse` — their brake is untouched.
- **Verification (drag strip, dry):** arcade 0→30 m/s in 4.0 s (was
  5.0), 49 m/s @ 8 s (was 42); simulation 0→30 in 5.4 s (was 6.7);
  rear slip ≤ 0.02 both. Reverse from standstill: −5 m/s in 1.9 s,
  asymptotes the 8 m/s cap from below (taper works, no overshoot).

### Street Objects Pack removed (operator 2026-12-15: "remove the
### street-objects.glb again") — landed

- **What went:** `public/models/props/street/` (26.9 MB GLB +
  asset.json), `src/world/streetObjects.ts`, the main.ts wiring (boot
  race + city/bay chunk add), and the manifest.json credit entry.
  The 2026-12-14 street-furniture dressing is gone; road-signs/gantry
  dressing is untouched.
- **Why the whole wiring, not just the file:** the loader degrades
  gracefully on a missing GLB, but a dangling fetch would 404 on every
  boot and break the zero-console-errors gate — clean removal beats a
  silent 404.
- **Verification:** fresh boot — 0 console errors, ZERO network
  requests matching "street"; city + bay chunk rebuild clean (0
  errCount, no flips); tsc strict clean.

### CLOSED (goal batch 9, 2026-12-20) — road textures must react to rain and
### snow (operator 2026-12-20, goal-batch-6 session: "ensure that all road
### texures are reacting to rain and snow somehow - be that by switching to
### another material/shader - or to another variant of the same texture")

- **Ask:** every road-texture layer (the painted layers of the ROAD TEXTURES
  kit, not just the base strip) must visibly change with precipitation —
  via a material/shader switch or a per-texture variant.
- **Current state:** the layer kit (roadLayers.ts + the track.ts blend)
  paints each layer's albedo/roughness over the base strip regardless of
  weather. The wet-road mirror/SSR/puddle kit gates on `weather.rainLevel`
  (the 2026-12-14 wet-road rule) and snow tracks carry surface-zone base
  tints (#12), but a PAINTED layer itself does not react.
- **Candidate shapes:** (a) a per-layer wet variant (darker albedo + lower
  roughness + the rain bump) blended by rainLevel; (b) a per-layer snow
  variant (albedo toward the surface snow tint + roughness up) blended by
  snowfall; (c) a shader-side weather term tinting/roughening every layer
  uniformly. Constraints: stay inside the 16-unit fragment budget
  (ROAD_LAYER_MAX = 3; probe-units per track) and the byte-stable doc
  discipline (any new record key omit-when-optional).
- **Status:** CLOSED (goal batch 9) — candidate shape (c) shipped: a
  shader-side weather term on EVERY road material (base strip + all painted
  layers at once). New shared `uRoadWeather` vec2 on the road-layer uniform
  holder (x rain · y snow, main.ts writes the ramped `weather.rainLevel` /
  new `weather.snowLevel` per frame); the injection appends an albedo half
  (rain darkens ×0.70 at full, saturation-preserving; snow packs 0.8 toward
  the snow tint) after the layer mix in `map_fragment`, and a roughness half
  (rain glosses toward 0.22, snowfall roughens toward 0.93) after the layer
  roughness mix — the wet kit's puddle damp still scales the result
  downstream. Zero texture samplers: probe-units worst stays 15 ≤ 16 on
  city AND nordic. Evidence: evidence/goal-batch9/ road-dry / road-rain /
  road-snow (same chase pose, city ribbon).
- **Same batch also fixed the late-photo re-bake gap** (the "open city and
  observe no textures" family): the 3 s boot cap let ribbon chunks build on
  the procedural bake before the Poly Haven scan landed, and the gen++
  re-bake only reached chunks built AFTER. `roadMaterial` now tags its bake
  (userData roadSurf/roadWidth/roadGen) and `rebindRoadMaterials(scene)` —
  registered via `onRoadPhotosSettled` right after the scene exists — swaps
  every stale ribbon mesh onto the settled photo bake when the set arrives.
  Probe: tools/_diag-roadphoto.mjs throttles the asphalt_02 fetch past the
  boot gate and asserts the built meshes re-bake (5/5).


### CLOSED (goal batch 10, 2026-12-20) — texture-scale + dry/wet road-material
### knobs, shadow triad, real cop nose lights, head-pool audit, lamp spike

- **Ask (operator batch 10):** (1) scale sliders on the road textures;
  (2) intensity sliders for the material values — bump/gloss/diffuse, dry and
  wet separately; (3) a range/quality/softness knob set for the item/car/
  traffic shadows; (4) proper front lights for ALL opponents and cops ("don't
  use fake geometry"); (5) audit every traffic car's fake front-light ground
  beam for placement ("some sit under the car"); (6) SPIKE: cars whose meshes
  don't mark their lamps get front/back fallback lights, rendered from the
  front with the positions marked by edit-only white spheres, then evaluate.
- **Shipped (1–3):** per-layer `scale` record key on RoadLayer (0.25..4,
  normalize + omit-when-empty doc discipline) with a Scale row in the editor
  ROAD TEXTURES panel, packed into the shared layer uniform c.z (shader
  tileM = uRoadTileM · C.z). GRAPHICS panel gains a ROAD MATERIAL group — six
  sliders (bump/gloss/diffuse × dry/wet, 0..2, neutral 1) over a new
  `RoadMatSave` block: gloss + diffuse ride the shared `uRoadMaterial` vec4
  and the shader blends dry→wet by `gWRain`; bump blends CPU-side
  (`setRoadBump`) over the cached materials' `normalScale`
  (`userData.roadBumpBase`). Shadow triad `shadowRange` (16..128 m frustum
  half-extent → `sky.setShadowRange`, clamp 8..200), `shadowRes` (512..4096
  step 512), `shadowSoft` (0..8 PCF radius) in GfxSave — the tier ladder
  seeds them, but boot passes `applyTier(pref, seedShadows = false)` so saved
  knob values survive reloads (an explicit tier change re-seeds).
- **Shipped (4):** the cruisers carry a real per-unit `THREE.SpotLight` nose
  rig (`police.ts attachHeadlight`: local −Z nose, target 14 m ahead + low,
  Spot not Point per the rivals round-5 rule) gated by the same
  `moodLightsOn` window as the hero/rival fleets (`MostWanted.setLightsOn`,
  main's applyMood + the race-start gate); mid-race spawns read the flag at
  build. Rivals already rode real Spots (round 5) — verified, no change.
  Evidence: `tools/_diag-police.mjs` census 3/3 (every live cruiser carries
  + lights its Spot under the night gate).
- **Shipped (5):** the audit (`editor.poolPlacement` + the new
  `editor.rivalPoolPlacement` mirror) found the traffic pool's TRAILING RIM
  riding 1.32 m OVER the nose uniformly across all 17 variants (centre 4.5 ×
  z-radius 3.6 vs the 2.2 m template half-length). Fix: centre 4.9 × radius
  2.6 → rim 2.3 (0.1 m clear), bright core kept in the old throw zone
  (1.8..3.6 m past the nose). Rivals (rim 1.05 m under): centre 4.2 → 5.4,
  scale unchanged → rim 2.4 vs the 2.25 m nose. Re-audit: traffic worst gap
  +0.07, rivals +0.15, 0 errors. LOGGED, out of scope: the HERO pool's rim
  still sits 0.7 m under its nose — an operator-approved read from rounds
  3–6, deliberately untouched.
- **Spike (6):** `src/cars/lampSpike.ts` — `lampCensus()` classifies every
  bank unit by the fleets' own lens rules (lens tag OR optics/headlight/
  taillight material name, alphaadd housings excluded) and splits the marked
  triangles head/tail at the ±0.8 m split plane; `buildLampSheet()` +
  `renderSheetToDataURL()` render a 5×4 tiled front contact sheet (per-car
  nose-aware framing, label band per tile) with white spheres on the inferred
  lamp spots. Result: 8/20 marked (the six pack GLBs + the two rivals), 12
  unmarked (the eleven `traffic_*_nonwreck` pack bodies + the police Gallo);
  the inferred spots read plausibly seated in the bumper corners on the
  sedans, slightly outboard on the wide pickups. The sheet is a detached
  diagnostic scene (never rides the live world) — that throwaway render is
  the "edit-mode only" read. Evidence:
  evidence/goal-batch10/lamp-sheet.jpg + mw-night-chase.jpg (night rig; the
  cruisers converge from BEHIND a parked player so the chase cam never frames
  their cones — the census is the police proof). Fallback-light SHIPPING
  awaits the operator's evaluation of the sheet.
- **Verification:** tools/_diag-knobs.mjs 15/15 (panel DOM: 6 ROAD MATERIAL
  + shadow triad sliders; setGfx shadow triad echoes the live sky rig;
  setRoadMat moves uRoadMaterial; setRoadLayer scale rides c.z; reload keeps
  every knob — the tier seed must not clobber); _diag-pool both legs;
  _diag-police 3/3; _diag-lamps census + sheet; _diag-roadphoto 5/5 (batch-9
  regression); probe-boot errors []; probe-units worst 15 ≤ 16 on city AND
  nordic; probe-all-tracks all seeded+loaded (benign favicon 404 only);
  tsc strict clean.

### CLOSED (goal batch 11, 2026-12-20) — the base strip must be editable in
### the ROAD TEXTURES panel (operator crop: "the road doesn't have any
### texture that can be edited - but there's clearly a texture on it?")

- **Ask:** opening a track for edit (city in the crop) shows ROAD TEXTURES
  with an empty layer list while the ribbon visibly carries its texture —
  the painted-layer kit only exposed the bands ON TOP of the base strip, so
  a stock track had nothing to edit. The visible texture must be editable.
- **Shipped:** a pinned `roadBase` record per doc (scale 0.25..4 tiling
  multiplier, relief 0..2 normalScale multiplier, rough 0.1..2 roughness
  multiplier; neutral = the shipped look, and the serializer OMITS the key
  while neutral — the roadLayers omit-when-empty discipline). Shader side:
  `uRoadBaseScale` scales the base textures' uv varyings together
  (map/normal/roughness stay in register; the guards mirror uv_vertex's own
  declarations) and `uRoadBaseRough` multiplies the base roughness BEFORE
  the painted layers mix their own over it. Relief rides the per-frame
  `setRoadBump` normalScale write (both multipliers land in one place —
  three consumes normalScale as a per-MATERIAL uniform, so neither knob
  can clobber the other). The record mirrors through
  `mirrorRoadLayerUniforms` (mode-aware: edit doc in edit, track doc
  elsewhere), so title/race read it too. Panel: a pinned BASE STRIP row
  block above the layer list (always present, even with zero layers) + a
  note pointing restyling at layers; editor hooks `roadBase`/`setRoadBase`;
  the roadUniforms readout carries baseScale/baseRough/baseRelief.
  Zero texture samplers — the 16-unit fragment budget is untouched.
- **Verification:** tools/_diag-base.mjs 7/7 (the rows exist with an empty
  layer list; setRoadBase moves the doc record + the live uniforms; the
  record serialises and resets to an omitted key; evidence shot
  evidence/goal-batch11/edit-road-textures.jpg); probe-boot errors [] (the
  uv_vertex replacement composes over the wet kit's onBeforeCompile);
  probe-units 15 ≤ 16; tsc strict clean.

### TODO (operator 2026-12-20, post-batch-10 note) — shift-drag a spline
### point changes the GROUND GAP locally (Y-axis like ctrl), terrain
### untouched

- **Ask:** in edit mode, holding shift while dragging a spline handle
  should change the ground gap (the road-to-ground deck offset, Y-axis)
  LOCALLY around the dragged point — the same axis the ctrl vertical drag
  uses — without moving the terrain.
- **Current state:** nodeEditor.ts onDown gives plain-left the XZ plane
  drag and ctrl the vertical elevation drag (screen-dy scaled to world
  metres at the node's camera distance, getPointElev/setPointElev hooks).
  The ground gap is a per-doc SCALAR today (the S19 D3 viaduct kit:
  DECK_TOP_OFFSET / setGroundGap, S18's mirror) applied globally — there is
  no local gap control anywhere.
- **Candidate shapes:** (a) a per-node gap-offset record with a smooth
  arc-length falloff (the scenery-style band pattern), summed into the deck
  offset; (b) an arc-length gap band (the road-layer pattern); (c) a blend
  of both. Constraints: the terrain sampler stays untouched (fieldTerrain
  heightAt keeps the ground; the deck = terrain + global gap + local
  falloff); the viaduct census/pillar placement must follow the modified
  deck; doc discipline = omit-when-neutral.
- **Status:** OPEN (todo) — not scheduled.

### CLOSED (goal batch 12, 2026-12-20) — three track-switch defects (operator
### crop: "the ocean looks super weird (edit mode). and styles are not shown
### for the track selected. and the spline/road editing handles (teal thingy)
### is not reset when changing tracks")

- **Ocean mood grade:** the shared ocean material pinned its sunset palette
  forever (horizon/zenith/glint tuned for the Bay's sunset sky), so the
  editor's neutral grey room — and every other mood — mirrored a sky that
  wasn't there. `setOceanMood(id)` (ocean.ts, called from applyMood beside
  sky.setMood) grades horizon/zenith off the mood's dome palette (sunset,
  the addon sky, keeps its tuned values), rides the sun direction through
  sky.ts's sunDir off the addon sky's sun (addon moods) or the key light —
  the old hardcoded vector even had the sunset azimuth backwards, so the
  glint sat opposite the visible sun — and darkens the deep water at night.
  sky.ts exports sunDir so the water and the sky can never disagree again.
  Readout: __outrun.gfx.ocean() (hex + sunDir).
- **STYLES pinned row:** stock docs carry no sceneryStyles, so a stock
  track opened in edit showed an EMPTY band list while the world visibly
  dressed it through the builder's def.id chain. The STYLES section now
  carries a pinned "Track default" row (editPanels + view.sceneryDefault via
  main's sceneryDefaultLabel: city → City skyline, bay → Beach / Bay, …)
  above the band list; the note points restyling at bands (additive, the
  world stays byte-identical with zero bands — seeding full-span bands was
  rejected: tracks carry MIXED zones, so a blanket band would repaint the
  non-matching zone slices).
- **Handle reset on switch:** selectMap ran loadTrack BEFORE swapping
  editDoc, so rebuildWorld's edit-mode readers — nodeEditor.refresh() (the
  handles' getPoints), spawnEditTraffic (traffic block) and applyKitDoc —
  saw the PREVIOUS doc: the teal handles parked at the old track's node
  coordinates on the new spine. The doc now swaps first (plus the
  enterEdit-missing re-seeds: genKnobs, sculpt grid, traffic flag), and
  NodeEditor.positions() + editor.handlePositions() give the witness.
- **Verification:** tools/_diag-switch.mjs 10/10 (sunset grade on title,
  neutral grade + neutral glint in edit; pinned row reads City skyline on
  city and Beach / Bay after the dropdown switch; handle count 10 → 14 with
  every handle exactly on the new doc's node, worst shift 487.65 m;
  evidence/goal-batch12/edit-bay-styles.jpg); probe-boot + _diag-knobs +
  _diag-base + probe-all-tracks green; tsc strict clean.

### OPEN (observation, batch 12) — resumed doc points vs the stock spine on
### enter/switch: docForTrackId resumes a track's OWN slot (user-saved node
### edits), but enterEdit reuses the live spine and selectMap rebuilds from
### TRACKS[id] — a saved edit therefore shows handles/doc points off the
### stock ribbon until the first drag commits (applyTrackPoints re-splines
### from the doc). Fix shape: rebuild from docDefToTrack(editDoc.track) on
### enter + switch (the applyTrackPoints path), or re-apply the doc spine
### after the resume. Not scheduled.

### OPEN (observation, batch 13) — chiptune song-switch overlap is single-bus:
### setSong crossfades through ONE musicBus, so the outgoing and incoming
### arrangements share the same bus envelope during the overlap window (the
### step-tempo fix made the handoff audible as a level dip on dense bars).
### Batch 13 widened the lookahead to 4 s, which grows the overlap window with
### it. Fix shape: per-song sub-bus (or per-song gain nodes) so the crossfade
### is two-bus and the dip disappears. Only matters if the operator hears the
### handoff; not scheduled.

### WIP HANDOFF (goal batch 13, 2026-12-21) — audio root causes landed +
### measured; visual ribbon render unresolved; resume steps below

- **Ask (operator batch 13, verbatim):** "there's a sharp line shadow (a
  certain range) which looks bad … Also, often the terrain penetrates the
  road … And sometimes the road has no texture … And the audio is very poor:
  just noise, no honks or engine sounds and importantly, music is completely
  messed up sounds awful and plays weirdly fast. The Outrun theme is entirely
  unrecognizable. Fix" — libraries/audio assets + size-budget increase
  greenlit if needed (none sourced; synth fixes landed first).
- **Audio — LANDED + measured (tsc strict clean):**
  - **Music** (the "messed up / weirdly fast / unrecognizable" complaint):
    `buildFlat` stepDur divided by 16 instead of 4 → every song ran 4× tempo.
    Fixed to `60/bpm/(stepsPerBar/4)`; clean-page taps read 9.0 vs 8.8 expect
    (theme86) and 8.0 vs 10.0 (mss) steps/s; scheduler lookahead/starve 2→4 s;
    mix rebalanced; ambience beds −35%. The race-leg music bus reading 0 is
    SwiftShader scheduler starvation at ~5 FPS, NOT a src defect (title tap
    shows the ramp-in). Evidence: b13-engine6/7.log.
  - **Engine** (the "no engine sounds" complaint): ROOT CAUSE = the
    oscillators were never connected — the S26g2 header graph draws
    osc→g1..g4 but no `osc.connect()` ever ran, so every voice gain fed an
    empty lowpass (silent since the profile landed). Wiring landed;
    `ENGINE_VOICE_GAIN` reverted to 1 (the ×3.8 "measured" staging was
    calibrated against a SILENT chain). engine7 verified: throttle tap
    rms 0.076–0.078 / peak 0.20–0.23 (was 0.013/0.04), `f0` finally reads the
    profile base (74), node chain consistent (lp 0.28 → eng 0.058 → bus
    0.052 → tap 0.076).
  - **Honk** (the "no honks" complaint): chain is ALIVE (hornMix ~0.6 rms
    idle), blast fires (count 0→1), tap peak 0.251 at the new 0.5 staging
    (was 1.55). The pre-bus probe reading 0 is a SAMPLING gap — node-side
    `evaluate` round-trips (100–400 ms) slip past the 0.5 s envelope; the
    in-page 20 ms-cadence version is written in `_diag-b13engine.mjs` but
    NOT yet run.
  - Instrumentation landed: mix bus taps (`mix.ts debugMix`), engine node
    taps (lp/eng/bus), honk mix/out taps, ambience tap, and the
    `__outrun.audioProbes` + `audioMixDbg` surfaces in main.ts.
- **Visual — UNRESOLVED (drawn, yet no pixels):** the 11 ribbon meshes
  (`userData.roadSurf`) are visible, opaque, dark albedo [66,66,64],
  raycast-hit, and sit 5 cm ABOVE terrain (the penetration theory is dead).
  Ruled out by live probes: invisible parent (chain all visible), layer mask
  (identical), frustum cull + bounding sphere (clean, no NaN, cull-off no
  change), cover mesh (vis-27: all 293 untagged hidden → scene empty, ribbon
  STILL absent), depth/overpaint (renderOrder 10, depthTest off, DoubleSide,
  hide the ro-999 cyan orbs — no change), winding (raycast respects `side`),
  shader errors (console clean, one unrelated 404). **The draw hooks tick
  (rib: 96 in 6 s) — the mesh IS in the renderer's draw list and drawn every
  frame, yet its pixels never reach the frame.** The only untested segment is
  the material path. `_diag-b13mat.mjs` is written (basic-red swap → map null
  → normal null → roughness null) but NOT yet run (vis-36..39 absent).
  The shadow-line complaint's daylight A/B set (vis-17-shadow-range-32/64/128)
  is captured but NOT yet reviewed; "no texture" is downstream of the missing
  ribbon.
- **Resume steps (in order):**
  1. Run `_diag-b13mat.mjs` → identify the culprit material path → land the
     visual fix (then re-run the shadow-line A/B review).
  2. Run the honk in-page sampling leg (20 ms cadence) to close the pre-bus
     question.
  3. Engine register call: peak 0.22 sits ~6 dB over the music bed; a factor
     ~0.7 would land the staged target (rms ~0.05 / peak ~0.15) — operator
     decides tighten vs leave-present.
  4. Correct the `terrain.ts` comment — it still tells the penetration story
     the raycast disproved (terrain measured 5 cm BELOW the ribbon); the
     bank/elev interpolation stays as a correctness fix.
  5. Gates: tsc, probe-boot, payloadAudit, dist rebuild, restore the
     re-rendered batch-9/11 evidence jpegs via `git checkout`, then commit
     source → dist → evidence and push.
- **Evidence:** evidence/goal-batch13/ (vis-13..35 + `*-prefix.jpeg`
  backups); `%TEMP%\opencode\b13-*.log` (engine5/6/7, cover, cull, draw,
  depth, side).
- **Tree state at handoff:** 7 src files + BACKLOG modified (+321/−35);
  dist NOT rebuilt (rebuilt at batch completion, not for this WIP push);
  probes stay untracked per house rule.
