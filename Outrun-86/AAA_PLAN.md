# OUTRUN // 86 — Road to AAA

**Goal (operator, 2026-12-11):** v1.0.0 shipped as a functional prototype; the
next milestone makes it an *AAA-feeling* racing game. Operator's verbatim bar:
*"steering is horrible and weird, the physics are all messed up (at higher
speeds the car just jumps and rolls immediately if I turn just a bit too hard),
there is no drifting/loss of grip, the opponents are unnatural and impossible
to catch, the environment looks like a joke from the early 90s."* World art
direction: **realistic-leaning** (PBR materials, atmosphere, density) — not
retro refinement.

## What "AAA" means here (the bar, per system)

- **Driving feel**: tires that communicate — progressive slip, catchable
  oversteer, weight transfer felt through the car. Grip is something you
  *earn*, not a default state.
- **Stability**: the car never launches off seams, never rolls from a mild
  input, never teleports in a way the player can't understand.
- **Surfaces**: asphalt / gravel / snow / ice / dirt each measurably change
  the car (grip ceiling, slide angle, braking distance).
- **AI**: rivals drive like humans — imperfect lines, braking errors, pace
  variance; beatable with clean driving. The rubber band is subtle, not a
  conveyor belt.
- **World**: realistic-leaning — PBR road/terrain, lighting and atmosphere
  that sell place, prop density and silhouettes that read at speed; every
  track visually distinct AND discoverable (selector announces itself, track
  name in the HUD, dynamic `document.title`).
- **Feel polish**: camera (FOV / shake / lookahead), audio (tire, surface,
  wind), HUD clarity.

Out of scope for this milestone (candidate for a later one): damage model,
career progression beyond the championship, licensed content, MP scale-up.

## Hard constraints (unchanged)

Static single-build hosting; ≤ 25 MB first load (5.0 MB used — ~20 MB
headroom); 60 FPS on the target laptop; draw-call budget reviewed per phase
(instancing + LOD discipline stays); zero per-frame allocations in the render
path; strict TS; every non-original asset carries its uploader-declared
license in-game (`public/manifest.json` + credits screen).

## Phases — each lands with lab numbers before/after + browser evidence

| # | Phase | DoD (measurable) |
|---|-------|------------------|
| 0 | **Handling lab** (`src/dev/lab.ts`) | ✅ **DONE** (2026-12-11): deterministic scripted scenarios + telemetry; baseline committed in SOAK.md · "Feel-lab baseline" |
| 1 | **Tire model + steering** | ✅ **DONE** (2026-12-11): μ_eff 4–7 → 1.0–1.5 g dry; steering ladder linear in input (0.38→1.54 g at full lock = design cap), 0 resets/flips/kicks; handbrake snap gone; powertrain untouched. Slip-breakaway display + drift = phase 3. (2026-12-12 correction: the "drag-strip world bug" originally logged here was a loadTrack-guard misattribution — the kicks are mountains geometry → phase 2; real drag strip re-verified clean.) · "Phase 1" in SOAK.md |
| 2 | **Stability** | ✅ **DONE** (2026-12-12): curvature box filter ±8 (qlex) + off-road blend zone 100 m flat²; mountains kick clusters 86-94/21-27 dense → **0/0**, kicks 20-24 → 6-7/run, peak 29 → 18.6 m/s²; seam@60-class run (vMax 47.4): **0** >1.5 g kicks at boundaries; departures 5-7 m launches → 2.3-2.5 m, 0 flips; drag sweep reproduces phase-1/3 numbers exactly (skin −0.25 A/B-tested and reverted — it caused the only regression). Residual: 3 single-frame internal chord jolts 1.5-1.9 g (BACKLOG #10). No CoM/susp/anti-roll retune needed. · SOAK.md "Phase 2" |
| 3 | **Surfaces + drift** | ✅ **DONE** (2026-12-12): drift — β-limited ramped rear μ, entry β 31-35°, counter-steer catches to ~0°, 0 resets/flips/kicks @25+30 m/s. surfaces — ribbon split into contiguous per-zone runs so `def.surfaces` t-ranges reach the wheel friction path (was: one hardcoded-asphalt trimesh per chunk); nordic snow/ice/snow + highland gravel/dirt + city wet + bay asphalt/wet all map exactly on-ribbon; ice caps lateral at **0.11 g** vs snow 0.54 g (μ 0.12/0.35), city wet ceiling 0.69 g ≈ μ 0.7; mountains/drag single-run geometry byte-identical (0 kicks regression). Visual tint subtle until the phase-5 PBR pass (BACKLOG #12) · SOAK.md "Phase 3" |
| 4 | **Rival AI** | ✅ **DONE** (2026-12-12): humanized fleet — seeded per-rival RNG, personality skills capped at clean-ideal 1.0, logged two-phase pace mistakes (brakeLate/wide), staggered launch reactions, one-sided band [−5 %, 0] (catch-up brake only; the symmetric ±10 %×1.7 press was the "uncatchable" complaint). Ladder (real QuickRace.update fast-forward): clean drive wins **7/7 tracks** (+0.35…+0.73 s), 3-14 logged mistakes/race, slow-player probe saturates the band at −0.05 with the field catchable. Also fixed: `spineIsClosed` 12 % heuristic misclassified highland/bay/desert as loops → laps:0 instant-finish at the grid; QuickRace now mirrors Championship config. · SOAK.md "Phase 4" |
| 5 | **World (realistic-leaning)** | ✅ **DONE** (2026-12-12): PBR stack verified (per-mood PMREM env → `scene.environment`, ACES + per-mood exposure, 7 unmistakable moods screenshot-verified); surface BASE textures replace phase-3 tints (snow/ice/dirt/wet read correctly, BACKLOG #12 closed); selector touch-verified (synthetic pointerdown cycles mode+track); audit: draw calls 17-44/track (≤90 budget, max 44 bay), tris 1.2-17.1 k, first-load ≈1.9 MB gzip vs 25 MB budget. · SOAK.md "Phase 5" |
| 6 | **Feel polish** | ✅ **DONE** (2026-12-12): camera rig audited complete vs §3.5 (FOV curve, damped chase, snap, reduced-motion; stale "camera shake" comment fixed — shake never existed); audio mix + HUD setter wiring verified; full-mode soak (synchronous fast-forward): quickRace racing w/ live rival mistakes + band −0.05, mostWanted heat active, timeTrial splits, drag 61 m/s mid-run, championship round racing, multiplayer drive on relay hosts — **0 console errors, 0 NaN** · SOAK.md "Phase 6" |
| 7 | **Fidelity pass** | ✅ **DONE** (2026-12-12): hero car extruded silhouette + hubs + tail strip; road tile 2× mid-grey with wear bands + 12 m dashes; ridge per-mood haze with crisp silhouette; fog-free skirt + valley-wall ring close the horizon at every orbit phase; 55 draw calls, 0 errors · SOAK.md "Phase 7" |
| 8 | **Real assets + edge safety + look discipline** | ✅ **DONE** (2026-12-12): hero car = BlendSwap R8 LMS (CC0) via Draco GLB pipeline (merge/cluster/clamp, shell hang, fallback); budget re-positioned to ≤ 2,000 draws (TDD rev 2.2); edges sealed (rail + cuboid walls + code guardrail, probe: 18 m/s press stalls on-road); look pass (normals, grade, 4× road texels, HDR clamp 1.35, bloom 0.35, threshold 1.0 kept). 70–94 draw calls, 0 errors · SOAK.md "Phase 8" |
| 9 | **World asset pass + title-glow kill** | ✅ **DONE** (2026-12-12): five BlendSwap prop packs converted headlessly to GLB (48–3,360 tris, 143 KB) replacing cone placeholders on all instanced scatter paths; boot gates first chunk build on the GLBs (3.5 s cap, procedural fallback); name-tinted vertex colours (packs ship white) + near-white albedo cap + lamp emissive clamp + fill-light horizon fix kill the title rim glow at both orbit phases; six-track soak 0 resets / 0 falls / lateral inside bound, 0 console errors, 66–98 draws · SOAK.md "Phase 9" |
| 10 | **Roadside density + facade detail + slice smoke** | ✅ **DONE** (2026-12-12): delineator posts with emissive reflector caps on every track (~24 m, 2 instanced draws/chunk); terrain texel density 16 → 32 px/m; city facade pass (parapets, roof clutter, antennas, storefront glow bands, podiums, third tint) 98 → 123 draws; title under-sill pool killed by `capNearWhite` 0.65 → 0.55 on bloom A/B evidence, threshold pinned; slice smoke green (credits / radio / pause / save, 0 errors) and six-track soak re-run clean · SOAK.md "Phase 10" |
| 11 | **Realism pass** | ✅ **DONE** (2026-12-12): wet surface slick (roughness 0.16, flattened aggregate normal, env streaks); street-lamp light pools + wet-road reflection streaks as radial-additive quads (shared `lightPool` FX; opaque-disc first iteration rejected on screenshot review); bay boardwalk pools migrated; terrain macro patches (world-space value noise, ±12 % vertex colour); shadow frustum ±26 m for contact-shadow texel density. City 134 / mountains 73 draws, six-track soak clean, 0 console errors · SOAK.md "Phase 11" |
| 12 | **Grounding + source-coloured reflections** | ✅ **DONE** (2026-12-12): instanced contact decals under pines/rocks/buildings/palms (sun frustum only covered ±26 m, everything outside floated); wet-road streaks one draw per chunk with per-instance colour (lamp warm / neon hue / window dim — probe 174/174 coloured; streak-mesh-before-neon-loop ordering bug fixed); bay cross-card palms replaced by merged low-poly vertex-coloured palm (one instanced draw). Bay 90 / city 123 / mountains 76 draws, six-track soak 0/0, 0 console errors · SOAK.md "Phase 12" |
| 13 | **Rain upgrade + façade grounding** | ✅ **DONE** (2026-12-12): rain = one instanced draw of shader-animated stretched streaks (fall/wind/wrap in the vertex shader; camera-facing view-space stretch; winding-flip culling bug found by bisection, DoubleSide); splash pulse rings ride the slick road under the car; façade base-AO vertex gradient + per-instance tint jitter + wider contact skirt. City 135 / nordic 82 draws, six-track soak 0/0, 0 console errors · SOAK.md "Phase 13" |
| 14 | **Planar road reflections + vsync res fix** | ✅ **DONE** (2026-12-12): half-res mirrored RT sampled by the wet/ice road shader (fresnel × fade, ramped by the slick surface under the car — dry tracks skip the pass); pooled side-restore entries keep the mirror traverse allocation-free; 246 draws city both-pass vs ≤2,000, 1.8 vs 0.94 ms CPU A/B, identical frame EMA on/off. The audit also caught the dynamic-res ladder pinning every 60 Hz panel to the 0.75 floor (rAF interval = vsync period read as overload); vsync-aware hysteresis restores full res. Full-res city evidence frame, six-track soak 0/0, 0 console errors · SOAK.md "Phase 14" |
| 15 | **Screen-space ambient occlusion** | ✅ **DONE** (2026-12-12): custom SSAO (byte-target/MSAA-free addons rejected): half-res packed-depth prepass + 12-tap view-space kernel + full-res composite before the 1.35 clamp, emissive-preserving luminance mask so neon keeps bloom; transparent FX hidden from the prepass; auto-shed when the res ladder parks at its floor. City 356 draws all-passes vs ≤2,000, 1.25 vs 0.73 ms CPU A/B; city+desert A/B pairs clean of halos/speckle; six-track soak 0/0 · SOAK.md "Phase 15" |
| 16 | **GPU budget audit + full-res AO** | ✅ **DONE** (2026-12-12): per-frame `EXT_disjoint_timer_query_webgl2` probe (the frame EMA is vsync-blind to GPU cost); AO half 3.82/5.92 vs full 3.92/5.93 vs off 3.84/5.12 GPU ms mean/p95 — full-res costs +0.10 ms, frame at 49% of the 8 ms band → adopted (aoScale default 1, knob kept); draws identical at both scales; TAA rejected (grain already handled, streak ghosting), SSR audit queued behind the target-hardware band · SOAK.md "Phase 16" |
| 17 | **Screen-space reflections replace the mirror** | ✅ **DONE** (2026-12-12): half-res 16-tap raymarch in the composer chain reusing the AO depth prepass + AO'd beauty for hit colours; parity GPU ms with 114 fewer draws (4.12/5.87 @ 242 vs 4.14/6.09 @ 356) → adopted with 2×2 diffusion for microfacet softness; mirror pass kept as shed fallback. Spawn parity A/B: mirror near-invisible at chase angle, SSR shows the water film. Six-track soak 0/0 · SOAK.md "Phase 17" |
| 18 | **"Much more realistic and full alive" pass** | ✅ **DONE** (2026-12-12): five batches + integration — closed-circuit seam surgery on all six stages (naive 141–150° hairpins → 0.0–1.9° seams, C¹ closed splines), 16–18 m roads with derived 4-lane markings + opposing traffic on every stage, ~44× zone-banded instanced vegetation with wind, lens flare / haze bands / skidmarks / smoke-dust FX, clearcoat cars + per-mood PMREM env + night lights + exhaust heat, chiptune song registry + faithful Magical Sound Shower cover; wet-road `reflectUniforms` restored after a mid-rewrite drop and a flare GLSL compile bug caught at integration. Draw audit 688 ≤ 2000, six-track soak 0/0, tsc strict clean · SOAK.md "Phase 18" |
| 19 | **Model quality: ×10 trees, ×10 buildings, leafy landscapes, realistic traffic** | ✅ **DONE** (2026-12-12): trees rebuilt leafy (jagged skirt tiers + leaf tufts / displaced lobes + leaf cards, 216/328 tris), ×1.2–1.45 bigger with super-proportional trunks, ±36% variation, shadows on near+mid; density ×10.0 forest belts (188k trees) via 12-tri opaque far silhouettes at 6× mid rate — 60× proven infeasible under the 900k-tri/chunk line; city 16→160 lots/chunk (2,996 active instances) with four facade canvas variants + roof clutter; four zone kinds + six landforms + four ground-texture kits, one terrain draw/chunk; rival/civvy/police cars rebuilt as bevelled extruded silhouettes with three body variants each + hero material language (fixes the half-buried body bug); CC0 date palm GLB in the bay. Draw audit 864 ≤ 2000, six-track soak 0/0, tsc strict clean · SOAK.md "Phase 19" |
| 20 | **Literal 60× trees (19b follow-up)** | ✅ **DONE** (2026-12-12): review proved the 12-tri far tier over-budget and the 900k line a house proxy — far band rebuilt as a ≤4-tri opaque silhouette (3 side tris + cap, rim-displaced; inside-out winding caught empirically + fixed) at flat per-track densities: ×60.00 on all five far-band tracks (1,156,059 trees overall; bay has no far band), worst chunk 884,634 ≤ 900k tris, ≤9 draws, ~13 MB ring memory, build 26–37 ms/chunk flagged with levers; target-hardware FPS recorded as the binding unmeasured constraint · SOAK.md "Phase 19b" |

## Evidence protocol

House rule stands: visible evidence only. Every phase commits (a) before/after
lab summaries from the scenario suite, (b) browser verification (console-clean,
mode smokes), (c) a SOAK.md line. The lab itself is inert unless
`window.__outrun.lab` is poked — zero gameplay/runtime cost when idle.
