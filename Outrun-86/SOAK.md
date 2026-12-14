# OUTRUN // 86 — soak log

Environment: dev box (software GL, harness rAF capped ~31 ms), production
build served by `vite preview` on :4173, WS relay on :8787. All runs against
the shipped `dist/` unless noted. The Week 14 soak initially ran against the
pre-touch-fix bundle `index-ySCuABOJ.js`; it was re-run against the committed
bundle `index-DJXkfTl3.js` (see below) so the evidence matches shipped code.

## Week 12 baseline (commit 7136d7d)

- 12 s production drive (Most Wanted, Mountains): **0 console errors**,
  HUD 60 FPS, dynamic resolution holding 0.75.
- Linktest caught one interpolation discontinuity under host timer
  throttling (1.245 m/render); span guard added → PASS, max jump 0.700 m.

## Week 14 final soak (this commit)

| Check | Result |
|---|---|
| Production load (preview :4173) | 0 console errors |
| 12 s Quick Race drive (Mountains, throttle held) | 0 errors, dyn-res 0.75 |
| Mode smoke: mostWanted / timeTrial / drag / championship | all reach `drive`, 0 errors |
| 4-player MP (4 tabs, room `default`) | ids 1–4 distinct; **every client sees roster 4**; 0 errors |
| Reconnect (relay killed → restarted) | `reconnects: 1`, close→rejoin **2359 ms** (< 5 s budget), new id assigned, roster rebuilt to 4 |
| Linktest (protocol) | **PASS, 0 failures** — ~19.4–20 Hz stream, buffer ≥ 8, interp max jump 0.839 m (budget 1.0), one-way **149.8 ms** |
| Touch pads (dev, `?touch=1`) | hidden on title; 9 pads in drive; GAS/steer press+release through `Input`; ⏸ pad toggles pause; shift row appears in Drag |
| PWA (preview) | SW registered + active; shell precache 5 entries; manifest served (3 icons, fullscreen); icons 200/200 |
| Payload audit | **GREEN — 5.02 MB / 25 MB** (7 files incl. icons, SW, manifests) |
| Credits overlay (W13) | C opens; Esc/Enter/C close; all keys swallowed while open; backdrop closes; 0 leaks to title/pause |

## Week 14 re-soak against the committed bundle (`index-DJXkfTl3.js`)

Reload with cache bypass on :4173; served bundle hash verified from the
fetched `index.html`. Load 0 errors · 10 s Quick Race drive 0 errors ·
mode smoke mostWanted / timeTrial / drag / championship all reach `drive` ·
**0 console errors total**. Closes the bundle-hash gap qvox flagged: every
line of the table above is now evidenced on code identical to commit
`bb94a28`.

## Independent verification (qvox subagent, Week 14)

A second reviewer reproduced the dynamic checks without seeing my runs:

- `tsc --noEmit` exit 0; `npm run build` success; payload audit **GREEN
  5.02 MB / 25 MB** (independently reproduced).
- Linktest **PASS 0 failures**; one-way **151.9 ms** (vs 149.8 above —
  run-to-run drift, same ballpark); interp max jump **0.730 m** (budget 1.0).
- All PWA endpoints 200 with correct content types (`/`,
  `/manifest.webmanifest`, `/manifest.json`, `/sw.js`, both icons);
  manifest parses (3 icons, fullscreen/landscape); sw.js non-empty.
- Browser soak **skipped by the verifier** (no browser tools in its
  session) — checklist item 3's in-browser claims (6 tracks × 6 modes,
  4-tab roster) remain single-source from the runs above; the protocol-level
  half of item 4 is independently confirmed.
- Stream-rate note: ~18–20 Hz arrivals under this box's timer throttling;
  the linktest threshold accounts for it (filed in BACKLOG #6).

## Feel-lab baseline (2026-12-11 — AAA_PLAN phase 0, bundle index-DtjjeaZG.js)

Operator feedback ("steering horrible, car jumps and rolls at speed, no
drifting, opponents unnatural, world looks like a joke") triggered the Road
to AAA milestone (AAA_PLAN.md). Phase 0 lands the handling lab
(`src/dev/lab.ts`): deterministic synchronous stepping outside the rAF loop
(`hold` flag), pure-pursuit follow steer, per-step telemetry (slip β, latG,
vyAcc, roll/pitch, per-wheel suspension/contact/surface, line offset), event
logging (reset/kick/flip/boundary), KNOBS A/B patching, preset scenarios.
Numbers below are the baseline every phase must beat. All runs: Mountains
unless noted; tsc clean; 0 console errors across the suite + quickRace smoke.

- **Powertrain (clean)**: 0–100 km/h = **6.08 s** (both tracks agree);
  0–187 km/h ≈ 24 s with corner scrub on the winding pass. Braking is solid:
  107.4→0 km/h in **41.4 m (1.09 g)**, zero vertical kicks.
- **Road vertical quality**: cruising 34–52 m/s on-road produces **20–24 kick
  events per run** (> 1.2 g vertical), vyAcc peaks **29.1 m/s² (~3 g)**,
  suspension compressing to 0.175 m (50 % of rest) and chassis y dipping to
  −0.06 m. Chunk-boundary crossings are benign (−5.5…+0.3 m/s²) — **seams are
  innocent**; the 2 m-chord ribbon + bank kinks + 8 m terrain grid are the
  kickers. Line-keeping oscillates (latMean 1.16 m, correction latG spikes
  to 6.8).
- **Grip**: the car **never slides** — β peaks 4.8 ° cruising, 2.8 ° while
  pulling an 8 g sweep. μ_eff ≈ 4–7 on asphalt; surfaces scale an already
  enormous grip (gravel ladder peak 2.36 g at β 0.6 °). No slip regime
  exists, so there is no drift and no grip communication.
- **Limit failure (drag strip, flat, asphalt, 45 m/s full-lock 0.5 Hz sweep)**:
  demanded latG ~8 g → no slide → **trip**: roll spikes 27.5 °, contacts 4→2,
  off-ribbon auto-reset at 20.7 m lateral. This is the "turn a bit too hard
  → jumps and rolls" mechanism — trip dynamics, not a seam launch.
- **Handbrake @ 40 m/s**: instant spin — yaw −7.6 rad/s (435 °/s) within
  0.3 s, β 88 °, forward speed reverses (−24.9 m/s), off-ribbon reset.
  hb = rear lock + snap, not drift.
- **Off-road (unassisted run)**: corridor blend + coarse terrain trimesh act
  as a launch ramp — vyAcc 20–38 g, chassis y flung to 4.4 m, 2.2 s flights,
  4–5 flips + 1–2 resets per 20 s run. Every excursion at speed is pinball.
- **Invalid scenarios (noted, re-run later on wider arenas)**: stepsteer@50
  on the 450 m strip (target unreachable — car leaves the strip before the
  input lands); skidpad on a 12 m ribbon (circle diameter > ribbon).
- **Drive-by fixes**: dynamic `document.title` per track (the hardcoded
  "— The Mountains" fed the "only one track" illusion — verified live:
  title flips THE MOUNTAINS ↔ DRAG STRIP on loadTrack); hoisted the
  per-frame Vector3 out of `ChunkRing.update` (house zero-alloc rule).

**Root causes → phase mapping**: (1) μ_eff far too high + no slip model →
phases 1+3 (real tire model, μ ~1.6–2.2 dry); (2) steering demand unbounded
(full lock @ 45+ m/s demands 8–10 g) → phase 1 (latG-capped speed-sensitive
steer); (3) CoM ~0.9 m + soft springs (stiffness 60) + no anti-roll → trip
at the limit → phase 2; (4) road-surface kicks 1.2–3 g at speed → phase 2
(smoother ribbon + suspension absorption); (5) off-road blend = ramp →
phase 2 (gravel-trap behavior, no launches); (6) hb locks rears → phase 3
(progressive rear μ reduction + angle allowance); (7) rivals: perfect line +
±10–17 % rubber band (code read) → phase 4.

## Phase 1 — real tire band + steering demand cap (2026-12-11, bundle
index-oDcol4ey.js; source-only commit — dist lands with the milestone
integration)

Changes (`src/physics/vehicle.ts`): `baseSlip` 8 → 3.4 (dry-asphalt μ_eff
measured ceiling **1.0–1.5 g**, was 4–7 g; baseline β never passed 4.8° —
the car physically could not slide); new knobs `muScale` 0.5 (frictionSlip →
μ_eff calibration) and `latGCapK` 0.9; steering demand envelope
δ_max(v) = min(speed falloff, wheelbase·latGCapK·μ_front·g / v²), crossover
≈12.5 m/s — the car can never demand more turn than the tires can give, so
the limit failure mode is progressive understeer push, not a trip.

A/B against the baseline (handling lab):

- **Steering ladder @ 20 m/s** (`stepsteer`, hold 0.3 — clean zone; the
  baseline's @50 run was invalid; track: mountains valley straight —
  attribution corrected in the audit note below): peak |latG| = **0.380 / 0.756 / 1.133 /
  1.540 g** for steer 0.25/0.5/0.75/1.0 — **linear in input** (ratios
  1 : 2.0 : 3.0 : 4.1), full lock lands exactly on the 1.53 g design cap;
  β 0.6→2.2° linear, roll ≤ 2.9°, **0 resets / 0 flips / 0 kicks** across
  all four runs. DoD met.
- **Full-lock sweep @ 45 m/s**: demand 8–10 g → capped at **1.49 g**; β
  peaks 12° (was 2.8° while demanding 8 g — real slide now); roll 19.4°
  (was 27.5°); no chassis trip at the cap. The open-loop full-lock sine at
  162 km/h still leaves the 12 m ribbon — geometric (sustained 1.5 g = 138 m
  turn radius), i.e. the communicated limit, not instability.
- **Handbrake @ 40 m/s**: snap GONE — yaw ≤ 0.37 rad/s, β ≤ 3.7° (was
  −7.6 rad/s = 435°/s, β 88°, forward speed reversed to −24.9 m/s). Proper
  catchable drift rebuild = phase 3.
- **Powertrain untouched**: 0–100 km/h 6.08 s, brake 107.4→0 in 41.4 m
  (1.09 g), drag accel run byte-identical to baseline.
- **Mountains hold@55**: fast corners now exceed grip — the car pushes wide
  under understeer (latMean 3.11 m vs 1.16 baseline): the limit is
  communicated by drift-out instead of invisible demand. On-road vertical
  kicks persist (21/run; off-road excursion peaks vyAcc 376 m/s², y 6.9 m)
  = phase 2.

**Correction (2026-12-12, post-hoc audit)**: the "new world finding"
originally logged here was MISATTRIBUTED — the `loadTrack` mode-guard bug
(fixed in 687a62a) had those runs silently replaying on mountains, not the
drag strip. The chunkOff 86-93 / 21-27 kick clusters are mountains data
(qlex's phase-2 diagnosis: the 8 m-grid terrain plane crossing the 2 m
ribbon chords at bank kinks — the ribbon-chord theory was NOT falsified),
and the 268-310 m launches were mountains hairpin terrain, not drag-strip
garbage geometry. Re-verified on the actual drag strip: accel run 0 kicks,
vyAcc peak 9.8 m/s² only when airborne past the 450 m strip end (track
end, expected); drag partial-chunk builders verified clamp-safe (no spine
overrun). The 20 m/s steering ladder above also ran on the mountains
valley straight — the numbers stand (flat valley section; steering
linearity is track-independent) but the attribution is corrected here.

Evidence hygiene: tsc clean; build green; 0 console errors; quickRace smoke
(drive mode, lab hold released, dynamic title); build snapshot proven pure
by `git diff` (only vehicle.ts dirty at build time). Slip-angle breakaway
*display* deferred to phase 3: Rapier ray wheels saturate through the
friction cone, not a tire slip curve — the limit now communicates via the
demand cap + understeer push.

## Phase 3 (drift half) — catchable handbrake drift (2026-12-12, bundle
index-B8438f1A.js; surfaces half pending — see below)

Model: rear-μ reduction is now **ramped + β-limited** (vehicle.ts KNOBS):
`handbrakeForce` 120→80 N·s, `handbrakeSlipMul` 0.55→0.35 blended back
toward 1 as |β| passes `driftBeta1` 0.17 rad (~10°), fully restored at
`driftBeta2` 0.52 rad (~30°), pulled in over ~1/`hbRampK` s (0.33 s ramp).
Lab preset rebuilt as a drift test: accel → hb entry (0.8 s, steer +1) →
counter-steer catch (1.2 s, steer +0.4 into rotation, throttle 0.5) →
settle (decaying corrective steer).

A/B ladder (drag strip clean zone, entry 25 m/s unless noted):

| Variant | Entry β peak | Entry yaw | Catch β | Net heading | Resets/Flips/Kicks |
|---|---|---|---|---|---|
| baseline (mul 0.55 @40) | — | −435°/s snap | β 88°, reversed to −24.9 m/s | — | off-ribbon reset |
| phase 1 (mul 0.55) | 1.3° | −20° | no slide | — | slide-off reset |
| flat mul 0.35 | 88° | −380°/0.8 s | β grew 52→77° | spin | 0 (spin-out) |
| β-limit 15/45°, force 120 | 48.2° | −204° | → +4°/−3.3° | −219° (ends facing backward) | 1 reset @ −0.4 |
| **r2 (10/30°, force 80, ramp 0.33 s)** | **31.2°** | −179° | −33.6 → **−4.1°** | **+11° (straight)** | **0/0/0** |
| r2 @ 30 m/s | 34.7° | −171° | −37 → **−2.2°** | +11° | 0/0/0 |

DoD "handbrake entry → catchable counter-steer drift (not spin → reset)":
**met** — entry makes a real slide (β 31-35°), counter-steer + throttle
catches it to ~0°, net heading straight, zero resets/flips/kicks at 25 and
30 m/s. Honest note: entry rotation is dramatic (−171…−179° of heading in
0.8 s) while β stays governed — the car rotates-and-slides rather than
holding a fixed angle; further entry softening is polish, not DoD.
Counter-steer sign: both ±0.4 recover β; +0.4 (into rotation) stays in
bounds on the 12 m strip → preset default.

**Regressions: none** — sweep@45 (cap 1.49 g, β 12°, roll 19.4°), accel
(0-100 = 6.08 s), brake (41.4 m from 107.4 km/h) byte-identical to phase 1;
the limiter only engages under handbrake.

**Surfaces half — blocker found**: `def.surfaces` t-ranges (highland
gravel/dirt, city wet, nordic snow/ice, bay wet-half, desert dirt) never
reach the physics — `buildRoadChunk` hardcodes the ribbon collider spec
`surface: 'asphalt'`, so every ribbon is asphalt-tagged for wheel friction
(measured: highland/city/nordic ribbons log `asphalt` under the wheels; the
surface table is decorative in-road). Fix = per-zone collider sub-geometries
in track.ts — queued behind the phase-2 track.ts handoff (qlex), then mine.
Nordic ice-ceiling measurement waits on it.

## Phase 2 — world-side stability (2026-12-12, bundle index-Dxh87ieU.js;
fix authored by subagent qlex from its own code-read diagnosis, skin-depth
A/B + all verification by orchestrator)

Operator complaint: "car jumps at speed." Mountains baseline (phase 1):
20-24 kick samples/run (|vyAcc| > 12 m/s²), peaks ~29 m/s² (~3 g),
repeatable clusters at chunkOff 86-94 and 21-27; off-ribbon departures
launched the car at 20-38 g, y 5-7 m, with flips.

Diagnosis (qlex): (1) the terrain strip samples the corridor plane every
8 m (chunk-aligned rows) while the ribbon is 2 m chords — at bank kinks
(curvature saturating maxBank) the terrain's linear row interpolation
crosses ABOVE the ribbon chords and the wheel ray hits a terrain-trimesh
crease → ~3 g kick at fixed chunk offsets (rows at 48/176/184 m match
clusters 21-27/86-94). (2) the off-road blend `lerp(plane, h,
smoothstep(|lat|, 14, 60))` built a ~45° ramp wherever (h − plane) spans
tens of metres → departure = launch.

Fixes landed (world files):
- track.ts curvature box filter ±3 → ±8 samples (16 m window) before the
  bank computation; normalization sum/(hi−lo+1) unchanged. **This was the
  cluster fix.**
- terrain.ts blend zone corridorHalf+46 → +100 with factor flat → flat²:
  the near-roadside apron stays flat (gradient concentrated far out, past
  the off-road reset boundary) → departures meet a shallow gravel trap.
- terrain.ts corridor skin −0.05 → −0.25 ("terrain never pokes above the
  ribbon between rows"): **REVERTED by orchestrator after A/B** — at −0.25
  the drag sweep@45 (the recorded phase-1/3 run) regressed to rollPeak
  44.3° + 1 flip (deeper near-road terrain changed slide-out dynamics);
  at −0.05 it reproduces the recorded numbers exactly (roll 19.4°, β 12.0°,
  ceiling 1.49 g). Mountains clusters were 0/0 WITHOUT the deepening
  (1/1 with it) — the ±8 filter did the work; the deep skin was
  unnecessary and harmful. Kept: filter + blend zone; skin stays −0.05.

Verification (lab, bundle Dxh87ieU):
- Mountains hold@55 dur 30 + seam@30 dur 40 (follow cruise): kicks
  20-24 → **6-7 samples**, peak 29 → **18.6 m/s²** (1.9 g), clusters
  86-94/21-27 dense → **0/0**. Residual kicks all on-ribbon (lat ≤ 2.6),
  single-frame chord jolts at y 0.5-1.1 m (suspension compression, no
  flight). Kicks are position-locked and speed-independent (hold@55 and
  seam@30 produce identical lists — both converge to the same trajectory;
  the mountains hairpins need ~2.0 g at 30 m/s vs the 1.5 g cap, so
  follow-steer pushes wide identically).
- **DoD seam test** — mountains seam@60 (vMax 47.4, the car's top-speed
  bound): >1.5 g kicks at chunk-boundary crossings **0**; boundary
  |vyAcc| max 8.8 m/s² (0.9 g). Internal >1.5 g: 3 (residual above).
  flips 0, resets 2 (off-course boundary).
- Off-road departure (stepsteer@45 steer 1): launch y 5-7 m → **2.3-2.5 m**,
  flips → **0**, sample vyAcc ~2.4 g. Resets 2-3 = designed off-course
  boundary. Gravel-trap behavior: **met**.
- Highland hold@45 dur 25: kicks **0**, >1.5 g **0**, roll 9.6°, flips 0.
- Nordic seam@30 dur 40 regression: completes clean (0 TypeErrors — the
  nordicProps clamp holds), resets 2 = phase-1 parity, flips 0, vyAcc peak
  23.6 (blend-zone change touches the amp-0.3 dunes: no regression).
- Drag hold@30 dur 8 (stays on the strip): kicks **0** — no regression.
- Drag sweep@45: the open-loop sine leaves the 12 m ribbon at 45 m/s
  (phase 1: "geometric — communicated limit") and the run continues past
  the 450 m strip end into the void beyond the last chunk (pre-existing —
  phase-1/3 runs fell too; they recorded cap/β/roll only). Filed BACKLOG
  #11. On-ribbon contact: all on-road sweep samples held 4/4 wheels;
  0-2-contact samples occur only after the geometric departure/reset.

DoD status: **zero >1.5 g vertical kicks over seams at speed ✓** (0 at
boundaries; residual internal chord jolts 1.5-1.9 g single-frame — filed
BACKLOG #10 as a sample-density/suspension candidate). **sweep: no
roll-over on-ribbon ✓** (roll 19.4° recorded-parity, 0 flips on-road).
**CoM/suspension/anti-roll retune: not needed** — roll peaks 9.6-15.5°,
0 flips in every on-road run; the geometry fixes removed the kicks the
retune was meant to absorb.

## Phase 3 (surfaces half) — zone surfaces reach the wheel friction path
(2026-12-12, bundle index-hkaTzifz.js; drift half landed earlier in 80cce61)

Bug: `buildRoadChunk` emitted ONE trimesh per chunk with hardcoded
`surface: 'asphalt'`; `def.surfaces` t-ranges were only ever read by
`surfaceAt` (display/HUD path). The wheel friction path
(`vehicle.wheelSurface[i] = physics.surfaceOf(wheelGroundObject(i))`)
therefore saw asphalt everywhere — nordic's frozen lake, highland's dirt
half, city's rain-slicked downtown and bay's sea-spray half all drove on
dry-asphalt grip.

Fix (`src/world/track.ts`): the ribbon is now split into contiguous runs
of equal surface zone (`zoneOf` mirrors `surfaceAt`'s t-range scan); each
run gets its own mesh + `ColliderSpec`. Runs share the boundary frame
(duplicated coincident vertices), UVs stay in chunk coordinates so texture
phase is continuous across runs. Per-surface materials are module-cached
(tint + roughness table, `userData.shared` so chunk teardown skips them;
geometry stays per-chunk and disposes normally). A single-zone chunk
(mountains, drag, city) produces exactly the old geometry — same
positions, UVs, winding, one asphalt collider.

Verification (lab, synchronous; `surf` column = per-wheel surface from the
touched collider):
- **nordic** hold@28 dur 55 (750 samples, len 1553 m): all 155 ice and all
  354 snow first-wheel observations match the zone table exactly (ice
  observed t 0.618-0.72 ⊂ [0.55, 0.72]; snow resumes 0.721). The 241
  mismatches are exactly the gravel-first samples = off-ribbon terrain
  contacts (the car slides wide on low μ — phase-1 understeer character,
  amplified, not a mapping bug). Lateral G with all four wheels on one
  surface: **snow 0.54 g vs ice 0.11 g** (μ ratio 0.35 → 0.12 — the frozen
  lake crossing caps lateral load ~5× lower, exactly the design intent).
  0 flips, 1 reset.
- **city** hold@30 dur 12: wet across the whole track; wet-section lateral
  G **0.692 g ≈ μ_wet 0.7** — the city drive pins the wet ceiling.
- **highland** hold@25 dur 30: gravel → dirt transition observed; 70 dirt
  observations all at t ≥ 0.558 (zone starts 0.5; band = shoulder contacts
  + wheel-vs-chassis idx lag); 0 zone-surface mismatches.
- **bay** hold@30 dur 30: asphalt 0.97 g before the boundary; wet coast
  half observed from 0.558 after a shoulder excursion (0.316-0.558) —
  boundary explained, mapping clean.
- **mountains** hold@45 dur 15 regression (`surfaces: []`): single asphalt
  run, kicks 3 (phase-2 residual rate), flips 0, asphalt lateral G 0.971 —
  no regression. Drag (`surfaces: []`) same code path, geometry identical.
- Render smoke: nordic loads in timeTrial, scene graph carries the zone
  runs (snow material 0xE9EEF4 shared, ice 0xC7DBE8 shared), 0 console
  errors; screenshots taken (title overlay still fading at the harness's
  ~1.3 FPS rAF — pre-existing).

DoD "def.surfaces reaches ribbon colliders; true ceilings": **met** — all
four zone tracks map on-ribbon exactly; wet 0.69 g / ice 0.11 g / snow
0.54 g ceilings observed vs the asphalt 0.97-1.0 g reference.
Caveat filed BACKLOG #12: the tints multiply over the dark asphalt base
texture, so visual differentiation stays subtle until the phase-5 PBR pass
gives surfaces real materials. Draw-call cost: ≤1 extra mesh per chunk
containing a zone boundary (nordic: 2 boundaries total) — audit is phase 5.

## Phase 4 — rival humanization (2026-12-12, ladder on bundle
index-LSDKXfy7.js; world-revert Dxh87ieU touches no fleet code — the
kinematic fleet has no physics coupling, numbers carry over)

Operator complaint: "opponents are very unnatural and uncatchable." Code-
read root causes: rubber band ±10% with an aggressive ×1.7 press-from-
behind multiplier (= +17% snap-back), zero mistake behavior, perfect
lines, synchronized launches, unseeded lane wander.

Changes (`src/ai/rivals.ts`, `src/modes/quickRace.ts`, `src/main.ts`):
- Per-rival seeded RNG (mulberry32 of spine seed + slot): mistakes and
  lane changes are deterministic → replayable evidence.
- PERSONALITY skill table (aggressive 1.005 / steady 0.99 / erratic 0.955
  × ±1.5% seeded jitter), **capped at 1.0** — the clean-ideal reference is
  the pace ceiling. Uncapped, jitter reached 1.016-1.020 and the top rival
  beat a mistake-free drive by 0.42 s (bay). main.ts quickRace now rotates
  personalities through the grid (was: every rival default 'steady').
- Logged pace mistakes: `brakeLate` two-phase (0.4 s entry carry + lateral
  push-out, then 1.0 s correction scrub — net NEGATIVE: the one-phase +mag
  version was a pure gain and let mistake-logged rivals win) and `wide`
  (line push-out + 0.85·mag scrub). Cooldown-gated Poisson rolls, logged
  to `errors[]` {t, kind, mag}; `RivalFleet.evidence()` + QuickRace
  `rivalEvidence` passthrough expose it (RemoteFleet → null).
- Staggered launch reactions 0.12-0.67 s (seeded).
- **One-sided rubber band**: RUBBER 0.10 → 0.05, press multiplier removed,
  band now negative-only — a rival AHEAD of the player holds back (the
  catchable field the complaint asked for); a rival BEHIND gets no boost
  (the symmetric band let a trailing rival run at ~0.99×1.05 ≈ clean+5%
  and out-finish a clean drive — bay/city lab losses). bandPeak logged
  per rival for the ≤±5% proof.
- **Race-infra bug found while smoking**: `spineIsClosed`'s 12%-of-length
  heuristic flagged highland (8.0%), desert (7.3%) and bay (9.9%) — all
  point-to-point courses whose ends merely pass near each other — as
  closed loops. On a closed spine the director's finish rule is
  `lap >= laps`, and QuickRace hardcoded SPRINT_CONFIG (laps 0) → every
  racer "finished" instantly at the grid in Quick Race AND Championship on
  those three tracks. Fixed: threshold now max(4 m, 0.5%·length) (a
  genuinely closed spline closes within ~a sample spacing); QuickRace
  mirrors Championship's config choice. All seven shipped tracks are
  sprints; the lap machinery stays for any true loop.

Verification (synchronous fast-forward of the REAL QuickRace.update +
director + fleet in-page at dt 1/60 — rAF throttles to ~1.3 Hz in this
harness window, so real-time observation isn't viable here; a real-time
countdown smoke ran 0-error). Harness bug #1 fixed en route: an
over-run countdown loop fed a stationary player while rivals moved,
handing them a 3.5 m head start (bay/city "losses" that weren't) — the
ladder now steps until the phase flips.
- Clean-ideal driver (rivals' own speed law, skill 1.0, zero mistakes, no
  reaction lag): **wins 7/7 tracks**, margins over the best rival
  +0.35…+0.73 s — drag 10.40 vs 10.82 · highland 42.98 vs 43.42 ·
  bay 58.05 vs 58.40 · desert 54.42 vs 54.85 · mountains 48.43 vs 49.15 ·
  city 42.12 vs 42.57 · nordic 38.07 vs 38.80.
- Logged mistakes: 3-14 per race, both kinds, timestamps + mags.
- Band: clean runs use 0 (the leader never triggers the brake); slow-player
  probe (0.72 pace): bandPeak saturates at **−0.05** (≤ ±5% DoD), field
  stays 13-19 s ahead and catchable, DNF 0.
- Skills observed ≤ 1.000 (cap holds); 0 console errors across all runs.

DoD "rivals make logged pace mistakes; a clean drive wins; band ≤ ±5 %":
**all three met** — mistakes logged per rival; clean drive 7/7; band used
range [−5 %, 0].

## Phase 5 — world pass: audit, surface bases, selector, moods
(2026-12-12, bundle index-Cdhia812.js)

The PBR/atmosphere stack turned out structurally complete — verified, not
rebuilt: per-mood PMREM env baked once and cached → `scene.environment`
(sky.ts:333) so every MeshStandardMaterial gets IBL; ACES tone mapping +
per-mood exposure (renderer.ts:38-39); per-mood fog + hemi + single
shadow-casting key; vertex-colored terrain; all textures procedural
(0 bytes downloaded). What was missing and landed this phase:

1. **Surface base textures (closes BACKLOG #12)** — phase 3's per-surface
   TINTS multiplied over the dark #3f4551 asphalt base, so snow/ice/dirt
   read as asphalt in-game. Replaced with per-surface BASE colours in the
   procedural strip (snow #c9d3dd packed + light speckle, ice #a9c8da +
   gloss roughness 0.3, dirt/gravel warm, wet darker), cached per surface
   alongside the materials. Screenshots: nordic spawn = pale snow road,
   nordic t 0.62 = pale-blue glossy frozen lake, highland = warm dirt,
   city = dark wet asphalt. Draw calls unchanged (same mesh count).
2. **Per-track payload / draw-call audit** (composer frame, all passes,
   `info.autoReset=false` + manual reset around one `composer.render()`):

   | track | calls | tris/frame | scene meshes | GPU geo/tex |
   |---|---|---|---|---|
   | mountains | 27 | 17 114 | 61 | 32/25 |
   | city | 39 | 7 214 | 103 | 38/26 |
   | bay | 44 | 16 206 | 80 | 51/27 |
   | highland | 22 | 5 034 | 128 (instanced props) | 44/28 |
   | nordic | 33 | 9 600 | 85 | 45/28 |
   | desert | 34 | 13 558 | 67 | 51/29 |
   | drag | 17 | 1 166 | 42 | 46/29 |

   Budget ≤90 calls: max 44 (bay) — 51 % headroom. Payload: dist 5.27 MB
   raw / 7 files; bundle 5,256 kB raw, **1,915 kB gzip** → first-load
   transfer ≈1.9 MB vs the 25 MB budget; public/ = 7.7 kB (manifest, sw,
   icons — no GLB, no texture downloads; hero-car swap still BACKLOG #2).
   Per-track delta over the shared bundle = procedural geometry only.
3. **Discoverable selector verified** — title arrows are real pointer
   targets: synthetic `pointerdown` on `[data-act=t1]` / `[data-act=m1]`
   cycled TRACK (THE MOUNTAINS → CITY LIGHTS) and MODE (MOST WANTED →
   QUICK RACE) with the live world rebuilding behind the menu; keyboard
   hints line present; cycleMode skips host-disabled modes.
4. **Mood distinctness** — seven drive-mode screenshots (timeTrial, after
   the dev-hook fix below): mountains aurora night, city rain-slick neon
   downtown, bay coastal dusk, highland overcast-gold dust haze, nordic
   polar twilight, desert hazy noon, drag flat night strip. Each reads
   unmistakably distinct.
5. **Dev-hook fix** — `__outrun.start()` bypassed `TitleScreen.begin()`,
   so harness-launched modes kept the title overlay on screen (the real
   keyboard/pointer path hides it via `begin() → exit()`). Hook now calls
   `title.exit()` first; harness screenshots are clean.

0 console errors across all seven tracks + teleports.

## Phase 6 — feel-polish pass + full-mode soak (2026-12-12, bundle
index-8RLHoiKu.js)

**Camera pass** — `cameraRig.ts` audited against TDD §3.5 and found
complete: FOV speed curve (62 + 20·clamp(|v|/70)), frame-rate-independent
exponential damping on position + look target, 8 m look-ahead, hard snap on
reset, reduced-motion pins the FOV. A velocity-direction look blend (drift
readability) was considered and NOT shipped: it is an unverifiable feel
change in this harness (house rule = visible evidence), and heading-chase
is the designed retro look. One real defect fixed: `save.ts`'s
reducedMotion comment promised "camera shake" that was never implemented —
comment corrected; the flag stays as the gate a future shake pass honours.

**Audio pass** — mix graph verified: engine/siren → sfxBus, chiptune's
engine-duck rides upstream of musicBus, master → −8 dB 12:1 limiter
(never clips stacked sources), slider writes deduped with
setTargetAtTime. Engine synth builds nodes once and only nudges params
per frame (no audio-thread hitches). Chiptune ear-check stays BACKLOG #7.

**HUD pass** — all gameplay setters verified wired (heat / race position /
countdown / banner / results / drag / splits / gameplay cluster); the
drive-mode screenshots (phase 5) show the cluster clean over all moods.

**Full-mode soak** — synchronous fast-forward at dt 1/60 replicating the
main loop's exact calls (`car.step` / `drag.setThrottleHeld +
drag.controls`, `ring.setCarIndex`, `qr/tt/drag/mw.update`, `playerArc`):
- quickRace (bay, 45 s): phase racing; rivals VIPSER/HORNET/KESTREL logged
  2/3/3 mistakes, bandPeak −0.05 — the one-sided band live under load.
- mostWanted (mountains, 30 s): heat meter active (heat 1), pursuit logic
  ran the full window.
- timeTrial (desert, 45 s): 3 checkpoint splits recorded; maxSpeed 27.7.
- drag (20 s): maxSpeed **61 m/s**, run 2 in progress toward the 444 m
  finish arc (launch gate + gear shifts via queued shift-ups).
- championship (city, 45 s): round 0 racing, season not over.
- multiplayer: reaches `drive` on a relay host (mpOnline true on :4173
  because the dev relay on :8787 is up; the static host auto-disables,
  Week 14). Smoke only — 4-player MP stays Week-14-verified.
- **0 console errors and 0 NaN telemetry across the whole soak.**

Harness notes for future soaks: rAF throttles to ~1.3 FPS when the app
window is occluded, so real-time soaks are invalid here — synchronous
fast-forward is the pattern (phase 4 onward). `Input`'s drive fields are
getters: assigning them silently no-ops in non-strict evaluate scripts, so
the soak passes a literal input object and delegates `consumeShiftUp/Down`
to the real `Input` (`drag.controls` requires that Input-like shape).

## Phase 7 — fidelity pass: car mesh, road strip, closed horizon
## (2026-12-12, bundle index-D5QYYpyf.js)

Operator shots drove every item: "pretty far from a AAA game ;)", "look at
the road?!", "the low terrain just ends", "it's not supposed to end?! closed
loop".

- **Hero car** — box silhouette replaced: extruded beveled side profile
  (wedge nose, raked deck), extruded cabin glass, slim nose headlights,
  full-width emissive tail strip, dark bumpers, hubcap children on the
  spinning wheels. Reads as a car at title-orbit distance, not cardboard.
- **Road strip** — 128×256 → 256×512 tile; albedo lifted to mid-grey
  #4a505c (the old #3f4551 read as a black hole ribbon against lit terrain);
  repave-panel patch variation, denser aggregate speckle, wheel-path wear
  bands under the tyre tracks, 12 m dash cycle (3.2 m dash / 8.8 m gap).
- **Ridge impostor** — per-mood haze re-grade (`ridgeSetMood`, texture cache
  per mood) with aerial-perspective fade; phase-7 fix: fade confined to the
  bottom quarter — at 0.45 the wash erased the silhouette in bright moods
  and the "closed" ring read as a beach/void gap in the operator shot.
- **Horizon closure** — first skirt attempt was a single fogged disc; fog
  washed it olive→fog-colour past 900 m and it still read as an edge. Now:
  fog-free disc to r=1000 + displaced valley-wall ring r=1000..1150 (fbm
  crests under a sin mask) closing the horizon beneath the ridge impostor.
- **Evidence** — title orbit shot at three phases + mountains TT drive:
  horizon closed at every angle (ridge silhouette crisp above the plain, no
  void/beach band); draw calls 55 (≤90), tris 28.4 k; 0 console errors.
- **Open reading** — "closed loop" may also mean lap circuits (closed
  splines + laps): plumbing exists (race.ts wrap detection, LAP_CONFIG,
  championship switch), but per-track seam surgery is required first —
  filed as BACKLOG #13 pending the operator's call.

## Phase 8 — real assets + edge safety + look discipline (2026-12-12)

- Phase 8 part 1: shadowless fill light (`sky.ts`), tiled normal maps on road +
  terrain (`render/normals.ts`), grade + vignette pass after OutputPass
  (`render/post/gradePass.ts`). Neon instanced per material; 4 colours + 6 signs
  restored after the budget re-position.
- Hero car: BlendSwap Audi R8 LMS (CC0, koumis) Draco GLB → merged body per
  material, 4 wheels clustered/baked/bound to pivots (spin + steer + flip),
  shell hung off the wheel contact plane (fixes the floating car), procedural
  fallback on load error. Material discipline at load: roughness ≥ 0.6,
  metalness ≤ 0.1, envMapIntensity ≤ 0.3, clearcoat 0, emissive capped under
  the bloom threshold — kills the mirror-chrome blob and the title glare.
- Budget re-position: draw-call cap ≤ 2,000 (mid-range PC band, not PS1);
  TDD rev 2.2 six pillars; NOT-doing split in three buckets; BACKLOG #14
  (motion blur + TAA) gated on the slice passing the operator gate.
- Edge safety (operator: "no way to reach an edge in a AAA game"): visible rail
  band + invisible cuboid wall chain on the road edges, outer terrain wall, and
  a code-enforced kinematic guardrail. Probe: 18 m/s press stalls at lateral
  4.56 on-road, 0 resets; Rapier convex-vs-trimesh narrow phase generated no
  lateral contact even against a 24 m test slab, hence the code bound. NaN /
  fall-out-of-world reset guard added (a NaN chassis turned the frame black).
- Look discipline: road canvas 512×1024 (4× texel density, aniso 8) fixes the
  blurry-mess complaint; linear-HDR clamp 1.35 before bloom, bloom strength
  0.35 — threshold 1.0 house rule untouched; white paint no longer blooms.
- Audit: draw calls 70 mountains / 94 city vs ≤ 2,000 cap; console clean;
  `tsc --noEmit` strict clean; title + drive screenshots operator-reviewed.

## Phase 9 — world asset pass + title-glow kill (2026-12-12)

- Five BlendSwap prop packs converted headlessly (Blender 5.3, per-object GLB
  export, keep-only-target determinism after selection-based exports silently
  emitted 132-byte empty GLBs for hidden first objects): pine 324 tris, snow
  pine 704, rock 604, bush 48, neon cactus 3,360 — 143 KB total, all
  Draco-free, all credited in `public/manifest.json` + in-game credits
  (CC-BY: NielsB 13225, CGSky 18521, OliverMH 10856; CC0: matthodgesmusic
  27329). Palm pack converted but not instanced: bay palms are 10–14/chunk
  and a 26k-tri model per palm busts the budget — alpha-cutout cards stay.
- Loader (`world/propAssets.ts`): packs ship flat-white base colours (no
  textures survive the export — verified per-material), so vertex colours are
  tinted by material name and normalised to per-kind target heights; boot
  resolves GLBs before the first chunk build (3.5 s cap) or the first track
  would stream cones until a track swap.
- Title rim glow ("blinded on start", residual halo) root-caused in three
  layers, all material-side, threshold 1.0 untouched: controller lamp
  emissives were 5 / 1.8 (house clamp is 1.1 / 0.85); the shadowless fill
  light dipped below the horizon (probe y = −8.2) and lit car sills from
  underneath into a bloom pool; sunlit near-white albedo (~0.9 × irradiance
  ~1.8) crossed the threshold. Fixes: clamp, `fill.position.y ≥ 60`, and
  `capNearWhite` (0.65 luminance) on shell materials AND wheel vertex
  colours. Title orbit now reads satin white paint, zero halo, both phases.
- Soak (synchronous fast-forward, ring.update interleaved), 30 sim-seconds
  per track with centering steer: mountains 0 resets / 0 falls / max lat
  5.01 of 6; city 0/0/6.07 of 7; nordic 0/0/4.88; desert 0/0/5.58; bay 0/0/
  5.58; highland 0/0/5.07. Console clean; 66 draws mountains, 98 city.
- Audit: `tsc --noEmit` strict clean; draw calls 66–98 vs ≤ 2,000 cap;
  `scripts/glbtest.mjs` verifies GLB parse + merge per file (node, three).

## Phase 10 — roadside density + facade detail + slice smoke (2026-12-12)

- Roadside delineators on every track: shared-geometry cylinder posts with
  emissive reflector caps (~1.05, twinkle at night) at ~24 m spacing just
  outside the rail band, two instanced draws per chunk — the edge cue the
  camera lingers on at speed, and the density proof for the slice.
- Terrain ground canvas 128 → 256 px on the same 8 m UV tile = 32 px/m
  against the road's 42 (was 16, the blurry tell); dot count scaled with
  area so the grain reads identical, just finer.
- City facade pass: third facade tint, parapet rims + roof clutter on one
  shared trim material, rooftop antennas (~40 % of towers), road-facing
  storefront glow bands, occasional wide podium base — a block of towers
  stops reading as clone slabs. City draws 98 → 123, mountains 66 → 73.
- Title under-sill pool root-caused by bloom A/B (strength 0 vs 0.35,
  threshold pinned): with bloom off the title is perfectly clean, so the
  warm pool was bloom from the sunset key's warm red channel (~1.7) over a
  0.65-albedo surface crossing 1.0. `capNearWhite` target 0.65 → 0.55:
  both orbit phases read satin white with zero pool; paint still reads
  white under sunset light.
- Slice smoke on the shipping build: credits open on KeyC (14 provenance
  lines — hero car + all five prop packs + libraries) and close on ESC;
  RADIO widget toggles on → off; TT start → pause panel (resume / restart /
  quit + mix sliders + a11y toggles + quality) → resume; meta-save persists
  (`outrun86:save:v1` with settings); 0 console errors across the run.
- Re-soak on the final build: six tracks × 30 sim-seconds with centering
  steer — 0 resets, 0 falls, max lateral 5.01 / 6.07 / 4.88 / 5.58 / 5.58 /
  5.07 against half-widths 6 / 7 / 6 / 6.5 / 6.5 / 6; 0 console errors.

## Phase 11 — realism pass (2026-12-12)

- Wet surface is now rain-slick, not damp tarmac: roughness 0.55 → 0.16 with
  the aggregate normal flattened (0.55 → 0.22) and `envMapIntensity` 1.15, so
  the PMREM sky env streaks across the asphalt the way a water film does.
  City's whole road and the bay's coast half ride this material.
- Street-lamp light pools, two iterations: opaque emissive discs (first cut)
  read as flat cream paper cutouts on the shoulder in screenshot review, so
  pools became radial-alpha additive quads (`world/lightPool.ts`, shared with
  the bay boardwalk pools whose flat stickers got the same treatment) plus a
  second instanced quad — the radial texture stretched 1.8 × 10 m along the
  tangent — lying on the slick asphalt inside the road edge: with the chase
  camera always behind, the elongated streak reads as the reflection a wet
  road would carry. Additive + depthWrite off: no z-fight, peak radiance
  under the pinned 1.0 threshold (heads bloom, pools tint).
- Terrain macro patches: world-space value noise at ~60 m scale modulates
  vertex colour ±12 % (warm/cool blotch) — the pure height/slope gradient
  read clay-flat on any lingering camera; world-space hash keeps patches
  stable across chunk boundaries.
- Shadow frustum ±40 → ±26 m: the key light follows the car, so the tighter
  box buys ~1.5 × texel density exactly where the eye reads shadow (car
  contact shadow, props beside the road).
- Evidence: city night drive (pools + streaks + wet sheen under rain), bay
  dusk (soft boardwalk pools), mountains title (macro blotch). Draws 134
  city / 73 mountains vs ≤ 2,000; six-track soak re-run 0 resets / 0 falls /
  lateral inside bound; 0 console errors; `tsc --noEmit` strict clean.

## Phase 12 — grounding + source-coloured reflections (2026-12-12)

- Contact decals: instanced radial-alpha black discs (shared `lightPool`
  FX: `getContactGeometry` / `makeContactMaterial`) under every scattered
  pine and rock, every building footprint, and every palm. The sun key only
  shadows inside its ±26 m frustum, so everything outside floated; the
  decals ground the whole chunk ring at one extra instanced draw per chunk.
- Wet-road streaks became source-coloured: ONE instanced draw per chunk via
  `instanceColor` (three r187 defines `USE_COLOR` whenever `instancingColor`
  is set, so plain `MeshBasicMaterial` carries it) — lamp warm under the
  lamps, the sign's hue under neon (×0.45), dim warm under window bands.
  Ordering bug caught in review: the streak mesh was built before the neon
  loop pushed its streaks, silently dropping them; instancing now runs after
  the loop. Probe on the shipping build: 174/174 streak instances coloured.
- Bay palms: the alpha cross-card + trunk cylinder pair (two draws, painted
  stick fronds) is one merged low-poly palm — tapered trunk + eight drooping
  frond strips, vertex-coloured, ~90 tris — in a single instanced draw plus
  its contact decal.
- Evidence: mid-drive shots (city 105 km/h with pools + streaks under rain,
  bay promenade palms, mountains contact blobs under the pines); six-track
  soak re-run 0 resets / 0 falls, max |lateral| 0.5–5.6 vs bounds 9–10;
  draws bay 90 / city 123 / mountains 76 vs ≤2,000; 0 console errors;
  `tsc --noEmit` strict clean.

## Phase 13 — rain upgrade + façade grounding (2026-12-12)

- Rain stopped being plain LineSegments: one instanced draw of stretched
  streak quads whose fall, wind drift and camera-wrap all run in the vertex
  shader off a `uTime` uniform — a frame of rain costs three uniform writes
  instead of 9,000 float writes on the CPU. Streaks stretch along the
  projected velocity in view space, so they stay camera-facing at any chase
  angle; normal blending kept (additive blew out against bright skies).
- Culling bug caught by bisection: the view-space stretch matrix (columns
  perp, dir) has determinant −1, flipping triangle winding — FrontSide culled
  every streak (opacity forced to 3.0 still drew nothing; DoubleSide drew
  them). Both weather materials are now DoubleSide with the reason in-source.
- Splash decals: 160 additive pulse rings ride the slick road under the car
  (shader-animated off `uTime` + per-instance phase, zero CPU), gated on rain
  intensity and anchored through `car.renderPos` (zero-alloc path in main).
- Façade grounding: vertex-colour base-AO gradient on the building box
  (height segments added so the gradient has rows to interpolate), per-
  instance diffuse jitter via `instanceColor` (0.82–1.08) so a block of
  façades stops reading as clones at distance, and the footprint contact
  skirt widened +1 m. Emissive windows untouched by both.
- Evidence: city 94 km/h shot with camera-facing streaks, road splash and
  grounded tower bases; draws city 135 / nordic 82 vs ≤2,000; six-track soak
  0 resets / 0 falls, max |lateral| 0.5–5.6 vs bounds 9–10; 0 console errors;
  `tsc --noEmit` strict clean.

## Phase 14 — planar road reflections + vsync res fix (2026-12-12)

- Wet (and ice) road now samples a half-res mirrored render target: the kit
  renders the scene once per frame with a camera mirrored across the road
  plane (S(1,−1,1)·T), winding flipped by a pooled DoubleSide override, road
  ribbon hidden in the pass. The road shader mixes the RT in fresnel ×
  distance-fade before tonemapping, so towers and lamp heads streak across
  the asphalt like a water film.
- The pass runs only where the road under the car is slick (wet/ice), ramped
  ~3/s so the bay's wet/dry boundary fades instead of popping; asphalt/snow/
  gravel tracks (mountains, nordic, desert, highland, bay inland) report
  strength 0 and skip it entirely. The spine flatness check (centreline y
  range < 0.75 m) stays as the geometric safety gate.
- Zero per-frame allocation in the mirror traverse: side-restore entries are
  recycled from a pooled array indexed by pass count (the first cut allocated
  a {material, side} literal per material per frame).
- Cost audit (city, both passes): 246 draws vs ≤2,000 cap; CPU submit 1.8 ms
  with the pass vs 0.94 ms without; frame EMA identical on/off (16.67 vs
  16.66 ms — the pass fits inside the 60 Hz vsync blanking slack).
- Latent bug caught by the audit: the dynamic-resolution ladder read the raw
  rAF interval, which on a 60 Hz panel sits AT 16.67 ms even when the GPU has
  slack — every frame counted hot (>15 ms) and the ladder fell to the 0.75
  floor on every 60 Hz monitor, never recovering (EMA never fell below the
  old 12 ms cool bound). Fix: vsync-aware hysteresis — the fastest frame ever
  seen ratchets the display period; hot needs EMA above period+15% (+1 ms,
  absolute floor 18 ms), cool below period+5% (12 ms ceiling guards a
  poisoned minimum). Ladder test: 9 s quiet holds res 1.0 (previously 0.75 by
  this point), synthetic 40 ms burst steps to 0.85, 6.5 s quiet climbs back.
- Evidence: full-res city frame with mirrored sheen and lamp columns under
  the rain streaks; six-track soak 0 resets / 0 falls (max |lateral| 0.5–6.1
  vs bounds 9–10); 0 console errors; `tsc --noEmit` strict clean; bloom
  threshold untouched.

## Phase 15 — screen-space ambient occlusion (2026-12-12)

- Custom SSAO instead of three's SSAOPass/SAOPass: those render beauty into
  a byte-type target (clipping HDR emissives before the pinned 1.0 bloom
  threshold) and drop the composer target's MSAA. Instead: a half-res depth
  prepass (override MeshDepthMaterial, RGBADepthPacking into RGBA8), a
  half-res 12-tap view-space hemisphere AO with a per-pixel static rotation
  hash and a range window (thin poles cannot halo), normals from
  screen-space derivatives of the reconstructed view position (no normal
  buffer, no extra scene pass), and a full-res composite inserted between
  RenderPass and the 1.35 clamp.
- Emissive-preserving mask on pre-clamp luminance (smoothstep 0.95–1.5):
  neon (≈4) and the sunlit white car keep their bloom; diffuse crevices and
  contacts darken. A 4-tap gather in the composite smooths the half-res AO
  without a separate blur pass; AO fades to 1 beyond 25 m.
- Transparent FX (rain streaks, splash rings, pools, contact decals) are
  hidden from the depth prepass via a pooled traverse — their depth would
  speckle everything behind them.
- Budget: city 356 draws all-passes (mirror + prepass + AO + composer) vs
  the ≤2,000 cap; desert 151; CPU submit 1.25 ms with AO vs 0.73 ms without;
  quiet frame EMA unchanged (16.67) and the res ladder stays at 1.0.
- Auto-shed: if the res ladder parks at the 0.75 floor for 240 frames
  (honest GPU overload after the phase-14 vsync fix), AO sheds first and
  re-arms after 600 frames of headroom — the pair cannot oscillate.
- Evidence: city + desert A/B pairs (contact pooling under the car, darker
  rock/rail bases, no halos, no speckle); six-track soak 0 resets / 0 falls
  (max |lateral| 0.5–5.6 vs bounds 9–10); 0 console errors; `tsc --noEmit`
  strict clean; threshold untouched.

## Phase 16 — GPU budget audit + full-res AO adoption (2026-12-12)

- The frame EMA is blind to GPU cost on a vsync-locked display (it sits AT
  the refresh period whether the GPU idles or sweats — proven in phase 14),
  so the audit added a real GPU timer: per-frame `EXT_disjoint_timer_query_
  webgl2` queries wrapped around renderReflection → renderAO → composer.
- City, all passes, GPU ms/frame (mean / p95): AO half-res 3.82 / 5.92; AO
  full-res 3.92 / 5.93; AO off 3.84 / 5.12. Full-res AO costs +0.10 ms mean
  — the scene is draw/vertex-bound at this res, not fragment-bound — and the
  whole frame sits at 3.92 ms = 49% of the 8 ms band. Draw audit identical
  at both scales (351 = 351; resolution moves fragments, not draws).
- Adopted: `aoScale` defaults to 1 (full-res AO), knob kept for weaker tiers
  and for the re-audit. Post-change default probe: 3.82 / 6.08 mean/p95.
- Held levers, decided not deferred: temporal upscale (TAA) rejected — its
  noise-hiding job is already done by the static per-pixel rotation hash +
  4-tap gather (the A/B pairs show no grain), and history accumulation would
  smear the camera-facing rain streaks into ghosts, a realism regression.
  SSR-quality reflections stay unbuilt until the target-hardware band
  (BACKLOG #5, operator-gated) exists to audit against; the timer-query
  probe is the documented methodology for that audit.
- Evidence: deterministic-position A/B pairs (full vs half: contact edges at
  least as tight, no grain), default-build city frame, six-track soak 0
  resets / 0 falls (max |lateral| 0.5–5.7 vs bounds 9–10); 0 console errors;
  `tsc --noEmit` strict clean; threshold untouched.

## Phase 17 — screen-space reflections replace the mirror (2026-12-12)

- SSR pass (src/render/ssr.ts): half-res raymarch inside the composer chain
  after the AO composite, needsSwap=false (writes only its own RT; the road
  shader samples it next frame — one-frame lag, invisible at chase speed).
  Geometry source is the SSAO packed-depth prepass (no extra scene pass);
  hit colours come from the AO-composited beauty (readBuffer), so emissives
  reflect for free. 16-tap cap, growing step, 40 m max distance; a ray that
  leaves bounds or exhausts taps on far/sky geometry falls back to the
  beauty colour at its last in-bounds tap, so sky reflections survive.
- Audit (city, GPU timer probe, mean/p95 ms): mirror 4.14/6.09 at 356 draws;
  SSR 4.12/5.87 at 242 draws; neither 4.19/5.40. SSR replaces the mirror at
  parity GPU ms with 114 fewer draws → adopted (ssrStrength default 0.85);
  the mirror pass stays as the shed fallback (res ladder at floor sheds SSR
  and ramps the exact planar mirror back in).
- Same-position parity A/B at spawn: the mirror's reflection was near
  invisible at the chase angle while SSR shows what the water film actually
  does at night (mirrored towers, car, lane dashes, neon). Raw SSR hits were
  sharper than microfacet asphalt allows, so the road shader averages four
  half-res taps (2×2 diffusion) into a soft specular before mixing.
- Post-adoption default probe: 4.06/6.03 ms (51–75% of the 8 ms band); the
  dc audit's 359 reading in the same session was an artifact — the script
  re-added the mirror pass by hand while its ramp was still decaying
  (~0.07) after an SSR toggle; steady state skips it (242 draws).
- Evidence: spawn parity pair (SSR diffusion vs mirror), six-track soak 0
  resets / 0 falls (max |lateral| 0.5–5.6 vs bounds 9–10), 0 console errors,
  `tsc --noEmit` strict clean, threshold untouched. Card shot swapped to the
  SSR diffusion frame.

## Phase 18 — "much more realistic and full alive" pass (2026-12-12)

Operator directive: multilayer textures, SSAO (shipped 15/16), environment
mapping, dirt/weathering (perlin noise + decals), fog, smoke, skid marks,
haze, lens flares, ~100× vegetation, wider roads with opposing traffic,
vastly improved cars, plus all tracks as closed circuits and zone-varied
terrain. Five parallel batches (road & circuit / green & ground /
atmosphere & FX / cars / chiptune) + integrator wiring in main.ts.

- **Road & circuit (R):** all six stage spines closed with verified seam
  surgery (naive-close hairpins 141–150° → seam angles 0.0–1.9°, C¹ closed
  Catmull-Rom, duplicate-seam gap 0.0); roadWidth 16–18 with derived 4-lane
  markings (double-yellow centre, lane dashes, per-lane wear) and
  width-scaled rival stagger / police BLOCK_SLOTS; ~20 wrap sites fixed
  (banking, nearestIndex, poseAt, chunkOf, ChunkRing circular window,
  builder seam samples, rival/police/traffic wrap arithmetic). The
  phase-14/17 `reflectUniforms` + slick mirror/SSR injection was dropped
  mid-rewrite and restored verbatim from git HEAD after the integration
  audit caught it (wet roads would have rendered flat).
- **Green & ground (G):** `zones.ts` seam-safe zone tables + `vegetation.ts`
  instanced scatter (grass/broadleaf/conifer/rock, ≤6 draws/chunk, wind sway
  on one shared uniform); ~44× overall instance count (forest belts 25–295×
  baseline); zone-banded terrain palettes + roughness weathering via
  `onBeforeCompile`; contact-decal corridor clearance guaranteed.
- **Atmosphere & FX (F):** `lensFlarePass` (soft-knee ghosts + streaks,
  inserted between Bloom and Output), `HazeBands` (3 horizon rings, per-mood
  palette), pooled skidmark ribbon (400 quads) + smoke/dust pool (200
  instanced), vehicle slip/burnout telemetry getters; worst case +6 draws /
  ~0.5–0.85 ms. Integration caught + fixed a GLSL bug in the flare pass
  (`extract(vec4)` call sites needed `.rgb` — the shader failed to compile
  and the composer chain rendered black; tsc cannot compile GLSL).
- **Cars (H):** bloom-house clamps intentionally re-opened for clearcoat
  paint (metalness 0.7, clearcoat 1.0, grain roughness), glass/chrome/rims,
  aero kit + exhaust tips + headlight lenses, brake-disc glow, per-mood PMREM
  car environment (`applyEnvironment` after `sky.setMood`), `setLightsOn` at
  night/dusk, per-frame `setExhaustHeat`.
- **Chiptune:** song registry (`songs.ts`) + a faithful Magical Sound Shower
  cover (`mss-data.ts`, transcribed from the SMS MIDI: 150 BPM, F♯/D♯ region,
  hook/lead/arp/bass roles); M hotkey + pause-menu MUSIC SOURCE row persist
  through the meta-save.
- **Verification:** `tsc --noEmit` strict clean; draw audit city all-pass
  **688 ≤ 2000** cap; six-track soak **0 new errors**, car + respawn finite on
  all six; `closed` flag true on all six; opposing civvies visible on rural
  loops; 0 console errors. Evidence: `evidence/phase18/before|after`
  six-track spawn pairs.
- **Polish items filed:** bright-mood ridge/valley silhouette reads as a dark
  horizon band (haze re-grade vs retuned fog); sunset title sun blooms into a
  large blob (sun + flare + env glow stacking); FPS 13–46 on this software-GL
  box (target-hardware measurement pending, BACKLOG #5).

## Phase 19 — model quality pass: ×10 trees, ×10 buildings, leafy
landscapes, realistic traffic (2026-12-12)

Operator directive: improve model quality/realism — especially trees — add
60× more trees, 10× more city buildings, more landscape variation, better
textures (procedural methods sanctioned as the fallback); mid-flight adds:
much bigger trees with variation, shadows + leaves on trees/vegetation, and
significantly more realistic rival/civvy/police cars. Four parallel batches
(trees / city / landscape / cars) + integration (palm GLB, wiring, docs).

- **Trees (vegetation.ts + NEW treeModels.ts):** procedural rebuild —
  conifers get five jagged skirt tiers (fbm rim lobes + zig-zag hem + apex
  lean) plus 15 displaced leaf-cluster tufts replicated at the rim noise
  (216 tris); broadleaf gets three strongly-displaced icosahedron lobes +
  24 opaque leaf cards (328 tris); bushes gain a spike octave. Geometry
  resized ×1.2–1.45 with super-proportional trunks: forest conifers mean
  ≈12.8 m (7.5–18.8), broadleaf ≈10.6 m. Per-instance ±36% scale spread,
  lean ±2.6°, widened tint jitter. castShadow on both LODs + bush + rock.
  Density: TREE_DENSITY_MULT 3.75 with three LOD bands (NEAR ≤42 m full
  detail + decals, MID ≤68 m simplified, FAR = 12-tri opaque silhouette at
  6× mid per-cell rate out to the terrain edge). Achieved ×10.0 forest
  belts / ×9.45 overall — 19,919 → 188,150 trees. 60× proven infeasible:
  60× forest = 510k trees; far tier alone would need ~391k tris/chunk at
  12-tri silhouettes (942k even at 6 tris) vs the 900k/chunk line. Worst
  chunk 890k tris; ≤9 draws/chunk; deterministic (audit ×2 byte-identical).
- **City (cityProps.ts):** 16 → 160 lots/chunk (~1,460/track; live audit
  2,996 active instances / 12 draws). Footprint classes + setback tiers +
  street-wall podiums + parapets + water towers + antennas; heights
  15–130 m with lateral skyline bias; four facade canvas variants (slab
  lines, mullions, concrete grain, grime smear, weathering mottle via
  textures.ts fbm) assigned by height band; per-variant lit probability.
  Facade emissive re-clamped 1.6 → 1.5 (peak texel 0.72/0.80 under the
  pinned-1.0 bloom rule). Corridor clearance + spacing rejection kept.
- **Landscape (terrain.ts + zones.ts):** four new zone kinds (scree, dunes,
  tundra, mesa) on a seam-safe world-space zone field; six landform
  features (ridged ridge-lines/escarpments ×19 m, directional dune ripples,
  incised wash channels −6.5 m, contour terraces, drift bowls, rock
  outcrops) gated per blended weight and scale with terrainAmp; four
  ground-texture family kits (organic/rock/snow/arid: 256² albedo-
  multiplier + roughness + matching normal) blended per-vertex through
  onBeforeCompile — one terrain draw per chunk unchanged. UV tile bug fix
  (per-chunk span → world-stable 8 m tiles). Seam crossfade measured
  (nordic 0.86→0.14 wrap: t=0.99 vs t=0.01 tint identical).
- **Cars (cruiserMesh.ts + rivals.ts + traffic.ts mesh sections):**
  cardboard boxes → bevelled extruded side-profile silhouettes (hood slope,
  raked windshield, deck) + fender flares/skirts; three body variants per
  fleet (rivals sedan/coupe/wagon, civvies sedan/wagon/pickup); hero
  material language at instanced cost (clearcoat 0.8 metallic paint with
  capped per-instance tints, tinted glass canopy, chrome trim, rubber +
  rims, lamps under the bloom rule); police sedan upgraded (push bar,
  grille, merged tyres 4→1). Also fixes the latent half-buried rival/civvy
  body the phase-18 evidence shots showed. Typical mix 44 → 57 draws.
- **Palm (integration, mine):** CC0 date palm (ermixox, blendswap 32410)
  converted through the bpy-module pipeline (pip bpy + PYTHONSAFEPATH —
  the .assets inspect.py shadows stdlib inspect and double-inits glog);
  trunk+fronds one GLB, 1,004 tris, materials renamed for the name-based
  tint; propAssets 'palm' kind + bayProps fallback wiring; manifest entry.
  Verified in scene: HTTP 200 + 22× 1,004-tri instanced mesh on the bay.
- **Verification:** tsc --noEmit strict clean; city all-pass draw audit
  **864 ≤ 2,000** (phase 18: 688); six-track soak **0/0** (car + respawn
  finite, 0 new console errors) on the new terrain; 0 console errors on
  all six tracks; forest/horizon density, leaf detail, tree shadows and
  the new car silhouettes confirmed on camera. Evidence:
  evidence/phase19/before|interim|trees|after.
- **Polish items (unchanged from 18):** bright-mood ridge silhouette band;
  sunset title sun blob. FPS on this software-GL box 26–37 (target-hardware
  measurement pending, BACKLOG #5).

## Phase 19b — the literal 60× trees, after review (2026-12-12)

Operator review of the phase-19 "60× infeasible" claim was correct: it only
tested 12-tri (1.14M/chunk) and 6-tri (942k/chunk) far tiers against the
900k/chunk line, and the line itself is a house proxy, not a measured
target-hardware limit. The follow-up ships the literal ask:

- **4-tri far silhouette (treeModels.ts):** apex + 3 rim verts — 3 side
  tris + 1 down-facing cap. Character kept via radial rim displacement
  (±16%+9%), zig-zag hem across the three rim verts, apex lean, dark/cool
  baked tint (≤0.114 linear, bloom-safe); flat facet normals; no shadow
  cast (the band sits beyond the ±26 m shadow frustum). The first spike
  shipped inside-out — an empirical radial-dot audit caught all side
  normals facing IN (an invisible horizon under backface culling);
  windings flipped and re-verified (sides out, cap down), determinism
  re-checked against the shipped geometry.
- **Flat per-track densities (vegetation.ts `FAR_FLAT`):** zone-proportional
  ×46 clustering would stack ~92.2k far instances into one pure-forest
  mountains chunk (≈1.11M tris, +24% over the line), so the far scatter
  is flat-calibrated per track to the ×60 totals — the species split still
  follows the zone conifer:broadleaf ratio, so tint/shape stay zone-true.
  Zone-proportional ×46 kept as `FAR_RATE_FALLBACK` for unknown tracks.
  Slope-rejection calibration (+6.4% rate) lands the totals exactly.
- **Achieved:** mountains 510,063 (×60.00) · highland 286,081 (×60.00) ·
  nordic 211,198 (×60.00) · city 143,406 (×60.00) · desert 2,698
  (×59.96 — integer per-chunk rounding) · bay 2,613 (×3.76 — no far band:
  latMax 67 ≤ MID_LAT_MAX, the band literally does not exist there).
  Overall 19,919 → 1,156,059 (×58.04; the only drag is bay's geometry).
- **Budget:** worst chunk 884,634 tris (15,366 headroom under the 900k
  line); far stays ONE instanced draw/chunk (max 9 draws); live-ring far
  memory ~13.2 MB — verified in scene: 5 far draws, 142,769 instances,
  forest chunks at exactly 34,684 each. Steady-state build 26–37 ms/chunk
  dev-measured (far scatter ≈0.9 µs/placement; chunk-0 pays a one-time
  142 ms lazy init). A two-frame stream-in split is flagged as the lever
  if target hardware disagrees — it needs integrator-side wiring
  (main.ts), so it is not done here.
- **Binding constraint, recorded honestly:** the 900k-tri/chunk line and
  8 ms band are house proxies; target-hardware FPS (BACKLOG #5) is the
  unmeasured constraint. ×60 ships as the right default until that
  measures worse; the one-constant lever is `FAR_FLAT` (−10% rate ≈ −10%
  far instances ≈ −3 ms/chunk).
- **Verification:** tsc strict clean; determinism ×3 byte-identical
  (audit harness, scene data); live scene ×60 count audit; city draw
  audit 864 ≤ 2,000; six-track soak 0/0 with 0 console errors; the
  mountains after-shot shows the forest wall to the ridgeline.

## Phase 20 — variation & realism pass against photo targets (2026-12-12)

Operator directive: trees and buildings are too similar (size, textures),
they don't look real — look up photos and use them as targets. Method: seven
Wikimedia Commons reference photos were viewed and their palettes measured
in-browser (raw HTTP clients get 429 robot-policy from upload.wikimedia.org);
refs live in `.assets/phase20-refs/` (gitignored, **reference only — nothing
is shipped from them**, so no manifest/credit obligation). Two batches on
disjoint files: trees and city.

**Photo targets (measured in-page, HSL / mean RGB / luminance p10·p50·p90):**

| ref | source (Wikimedia Commons file) | measurement | lesson |
|---|---|---|---|
| conifer stand | Mountain spruce forest of the Krkonoše Mts | foliage HSL(71°,33%,34%) RGB(105,115,58), lum 30/109/191 | height spread >2× in-frame; broken crowns, dead spires; shadow→sun-tip luminance range |
| spruce interior | Spruce forest at Holma | foliage HSL(77°,36%,50%) RGB(147,174,83), lum 92/167/222 | pale straight trunks, diameter variance |
| broadleaf canopy | Forest Canopy Heart Lake Conservation Area Ontario | HSL(76°,52%,27%) RGB(84,103,33), lum 22/81/188 | canopy = leaf clusters WITH GAPS, not a solid mass |
| broadleaf canopy 2 | Forest canopy in Centennial Park, Moncton, New Brunswick | HSL(82°,33%,29%) RGB(80,99,49), lum 16/75/191 | deep-shadow median vs bright tips |
| autumn canopy | (deciduous canopy shot, autumn) | per-tree hue spread green↔yellow↔orange in one frame | justifies wide per-instance hue jitter |
| city skyline | View of Manhattan from Liberty Island ferry, NYC | facades tan/glass/bronze/cream mix; lit HSL(46°,29%,83%) | albedo + roofline variance between neighbours |
| street facades / stone | Facades of Handelskade, Willemstad; 40 Wall Street | neighbour hue spread + street-level signage; stone HSL(204°,9%,53%) | street-level colour bands; crown/spire detail |

**Trees (vegetation.ts + treeModels.ts rewrite + NEW treeTextures.ts):**

- **Shape variants:** conifer v0 tall-narrow spruce (h:w ≈6.0–6.5), v1 broad
  fir with drooping/wavy rims, v2 broken-top spire (196 tris), v3 bare dead
  spike ≈4% of conifers (50 tris); broadleaf v0 round, v1 oval with bare
  branch cards, v2 wide oak; LOD1 mirrors the families; the 4-tri far tier
  and FAR_FLAT densities are byte-identical to 19b (×60 preserved).
- **Tri budgets (audit-measured):** LOD0 conifer ≤216, broadleaf ≤328,
  dead spike ≤60; LOD1 ≤46/50. Worst chunk **808,649 tris** (19b code
  reproduces 837,761 on the same harness; the −29,112 delta is fully
  attributed to the variant tri mix) — ≤900k with ~91k headroom.
- **Size distribution:** 82% within ±22%, 13% emergent +22…+55%, 5% stunted
  0.55–0.75×; independent anisotropic width:height jitter (±12%/±10%);
  conifer h:w 4.5–7.5, broadleaf 0.9–1.6 (photo-derived).
- **Photo-range colour:** conifer hue 65–85° / sat 25–40% / light 20–40%;
  broadleaf 70–95° / 30–55% / 18–38%; ~6% warm-shifted broadleaf
  (25–50° / 40–60%) gated out of snowfield/tundra zones; bark palettes
  hue 15–40° / sat 8–22% / light 18–38%.
- **Texture + AO:** canvas needle-streak albedo on skirt tiers; alpha-tested
  leaf-cluster cards with gaps (foliage reads as clumps, not quads); canopy
  vertex AO (underside ×0.55, top ×1.12). All shared (`userData.shared`),
  build-time only, zero payload, zero per-frame work.
- **Parity/gates:** built tree totals == phase-19b baseline exactly on all
  six tracks (510,063 / 286,081 / 211,198 / 143,406 / 2,698 / 2,613);
  determinism ×2 byte-identical; corridor min 12.7 m; tsc strict clean;
  draws worst forest chunk 21 (variant split; cap 2,000); live all-pass
  audit 1,158 ≤ 2,000 confirmed at integration.
- **Accepted synthetic residuals (batch self-critique):** one `instanceColor`
  per instance couples canopy hue to trunk tint; leaf cards share a single
  cluster texture (card-to-card repetition at close range); needle streaks
  are UV-space; the lobe mass under the cards still facets at mid distance;
  size outliers are i.i.d. rather than even-aged cohorts; 21 draws/chunk is
  the honest price of the house InstancedMesh pattern (BatchedMesh collapse
  rejected for teardown/shadow convention reasons).

**City (cityProps.ts + src/render/textures.ts):**

- **Five photo-derived albedo families** (stone/tan, grey concrete,
  blue-green glass, brick, cream) picked per lot by height band + seeded
  hash — observed mix over 1,365 lots/track: 23.5 / 16.1 / 10.0 / 26.5 /
  23.9 %. Per-family window grids (punched / ribbon / mullion, 2.4–4.6 m
  spacing, aspect 0.55–1.4, spandrel/pier banding) with lit colour-temp
  spread (warm 30–45° vs cool-white 50–62°).
- **Roofline + street level:** crown classes flat 41.5 % / stepped 28.5 % /
  spire 17.2 % / hip 12.7 %; storefront glow re-clamped 1.3 → 1.05; awnings
  on ~20 % of street-wall lots; emissive signage band on ~15 % of mid-rise;
  neon accents ≤2 %; per-instance `aUvJit` de-repeat on diffuse **and**
  emissive UVs + ±6° hue / ±4 % lightness jitter so neighbours never
  phase-lock. Landmark outliers 160–220 m (≤3/track), micro lots ~10 %,
  footprint width ±15 % (depth follows width with ±5 % wobble — independent
  per-axis jitter pushed narrow-face bay spacing outside the 2.4–4.6 m
  band; documented in the header).
- **Bloom math:** lit-window peak linear 0.88 warm / 0.83 cool at intensity
  1.5, signage 1.0 / 0.82, accents 1.05, storefront 1.05 — all under the
  pinned-1.0 caps (white ≤0.85 / coloured ≤1.1); lit-window luminance ≈0.60
  keeps bloom reserved for lamps/neon.
- **Deviations:** placed yield 85 % (≈136 lots/chunk) vs ≈91 % pre-batch —
  the ±15 % jitter extends class tails so spacing rejection bites harder;
  lot budget 160/chunk kept.
- **Accepted synthetic residuals (batch self-critique):** lit windows are
  emissive in every mood (bright mood shows a glowing checkerboard a real
  facade wouldn't); the glass family's mullion cells alternate lit/unlit at
  high contrast where real curtain walls read as continuous bands; blocks
  remain yawed boxes with crowns-only setbacks (mid-facade set-backs and
  corner quoining were removed to keep the panel tile seamless); street
  level is box-simple at probe range.

**Phase 20 verification (integration):** tsc strict clean; determinism —
trees ×2 byte-identical, city hash identical across 3 processes + 2 in-run
passes; city all-pass draw audit **1,158 ≤ 2,000** (phase-19b: 864; the
variant + family splits are the honest price), unculled props/chunk max 23;
worst-chunk tris trees 808,649 / city props-only 38,096, both ≤900k;
six-track soak **0/0** with 0 console errors; after-evidence in
`evidence/phase20/after/` plus bright-mood albedo proofs in
`evidence/phase20/city-bright/`. Infra note: `node_modules/.bin` and the
`@rolldown/binding-win32-x64-msvc` package.json were pruned by an external
cleaner mid-phase — repaired with `npm rebuild` + a single `--no-save`
optional-dep reinstall; `package.json`/`package-lock.json` untouched.

## Phase 21 — operator bug triage + realism follow-through (2026-12-13)

Operator message: "lens flares are multiplied somehow… There are so many
bugs, problems and inconsistencies in the game that I'm not sure well ever
get it well", plus the standing wish list: cooler metallic cars (red+black /
gray metallic+carbon / white+blue), L-system trees, more ground-shadow
detail, more screen effects, grass rendering, imposters for far details,
right-side traffic, traffic collision, and cops that don't drive strange.
This phase answers each with a named batch and a live-build assertion.

**Lens flare rebuild (lensFlarePass.ts + renderer.ts + sky.ts):** the
phase-18 pass extracted bright pixels SCREEN-WIDE at threshold 1.05 and
spawned a 7-ghost train per source in superposition — in bright moods the
sky itself passes the threshold, so every lit window, taillamp and the sun
stacked its own ghosts + streak ridges: the "multiplication" and hard
rectangular bands in the operator photos, and the blown-out title sun.
Rebuilt as ONE anchored source: SkyRig exposes `sunWorld` (updated in
place, zero-alloc), main hands it to `kit.setSunWorld`, and updateFx
projects it to a screen uv with a facing + on-screen gate and ~5/s
smoothing. The shader does exactly ONE bright tap at the sun's uv
(occlusion is free — the tap reads whatever the terrain put there) and
composites 5 analytic ghosts (3 soft discs + 2 aperture rings, no texture
taps → no hard edges), a tight halo, and ONE anamorphic streak gated on
luma ≥1.15. Energy stays under 1 linear (uIntensity 0.8, flare ×0.70,
streak ×0.45) so ACES rolls it off instead of clipping. Taps: 2 worst case
(was up to 22). New screen effects ride the existing grade pass: a
uSpeed01-driven vignette deepening (+0.16 at 70 m/s) and a micro radial
chromatic aberration (2 gated taps, ~1.5 px of split at top speed).

**Right-side traffic (traffic.ts):** the spine side vector `(tz, −tx)` is
the LEFT normal of travel (track.ts), so the old `laneOffset` put
same-way civvies on the player's LEFT while the opposing stream ran up the
player's own side — head-on reads (operator: "traffic is on the wrong
side"). Sign flip: dir +1 → negative laterals (the driver's right), dir −1
→ positive (they pass on the player's left, keeping to their own right).
Live-build assertion on the 18 m 4-lane street: fleet laterals read
dir +1 → −2.25/−3.15/−6.75, dir −1 → +2.25/+6.75.

**Traffic collision (traffic.ts + main.ts):** civvies stay rigid-body-free
(sim stability), but contact now exists: world-space distance gate (3.0 m
centres) with a 0.9 s per-civvy cooldown; the player chassis takes a
lateral impulse of 0.5 m/s × 1400 kg away from the contact (−5 %
longitudinal), the civvy loses 55 % of its speed, startle-brakes for 0.9 s
and is nudged 0.45 m away from the player's line (clamped to the ribbon).
A stopped/slow player reads as an in-lane obstacle for car-follow (10 m
window), so a bumped fleet doesn't grind into a halted car. main.ts hoists
ONE per-frame chassis read into the preallocated `trafficPlayer` snapshot
(zero per-frame allocation). Live-build assertion: a civvy placed 1.2 m
right of the player's line ends its bump exactly −0.45 m further right,
with bumpCd == stun decaying from the same event.

**Police sanity (police.ts):** "the cops are driving and acting very
strange" decomposed into five concrete defects, all fixed. (1) Spawns: the
parity split materialised half the fleet 50 m AHEAD of the player and
`start()`'s `> 60` threshold put the first cruiser 45 m ahead even on
closed circuits — now behind-only (staggered −38/−52/−66), open-spine head
fallback kept; live assertion on the closed city circuit: every chase unit
reads behind the player (gapToPlayer +37…+66). (2) Overlap stacking: every
unit tracked sLat·0.7 into the SAME line; a monotonic spawn counter now
fans them across lane slots −1/0/+1 (±2.3 m) plus pairwise separation that
pushes the target lateral when a neighbour is within 6 m / 1.9 m. (3)
Reverse driving: a reversing player used to mirror the fleet; base speed
clamps ≥0. (4) Kinematic shoving: the stand-off window was 2.5 samples
(5 m) and fired only once the 4.6 m cruiser already overlapped the
chassis; widened to 3.5 samples (7 m). (5) Seam bug: the roadblock hold
compared raw indices (backwards on closed circuits near the seam); now
idxGap-based. Roadblock units face the oncoming player (−tangent) and the
R-respawn re-stages spread (staggered arc + slot) instead of stacking every
cruiser on one sample. (6) Standstill grind: at a parked player the surround
used to close to overlap and shove the chassis every step; the hold is now
WORLD distance (4.4 m, not arc samples) with the lane fan narrowed to ±1.6 m
and the pairwise push skipped, so the surround parks at 4.0–4.3 m — inside
BUST_DIST 5, outside the ~4.5 m body shell — and a pinned player is still
busted (live: two cruisers converge, hold, `result 'busted'`, chassis
linvel [0,0]). (7) Mode re-entry: pause RESTART (and any title→mode start on
a live page) carried the previous run's pose AND speed into the new mode —
probe read 51 km/h coasting straight into Most Wanted, where the rubber-band
fleet then read as "cops acting very strange"; `startMode` now resets the
chassis to `spawnIndex` like a fresh world build (live: 48 km/h coast →
0.00 m from spawn at 0 km/h).

**Nature realism (vegetation.ts, treeModels.ts, treeTextures.ts,
highlandProps.ts + new treeLSystem.ts):** cartoon cones and blobs replaced by
seeded L-system branching — conifer LOD0 rebuilt as bent trunk + per-whorl
crossed-quad branch strips + needle-spray tip cards (252/222 tris), dead
spikes as five gravity-drooped bare whorls; broadleaf crowns as recursive
scaffolds (6 primaries × 2 secondaries × tip cards) ringing a cut under-mass
(204/208/284 tris, down from 324–328 blob masses — the rebuild DONATES tris).
The far band's 4-tri jagged spikes became 2-tri spherical billboard imposters
(view-space quad from the instance column, atlas-half UV, headlight normal)
graded toward the LIVE fog colour (smoothstep 60→230 m ×0.6, never a
hardcoded per-mood tint). Grass gained blade-slit textures + alphaTest and a
corridor-biased density; contact decals extended to MID trees, rocks and the
highland props (bales/hedges/posts/crates/barns) via a softer radial kit with
per-instance alpha; the highland palette lifted out of near-black (hedge base
#2f5228) and crates folded from up to 8 meshes into one InstancedMesh. Two
pre-existing bugs fell out: broadleaf LOD1 carried a one-element material
array on groupless geometry, which r187 `projectObject` renders as ZERO draws
(338 mid broadleaves invisible in the worst mountain chunk), and bale/hedge
materials lacked `userData.shared` (chunk eviction disposed + re-uploaded
them every cycle). Worst-chunk tris mountains 859,698 / highland 831,742 ≤
900k; veg draws/chunk 18→24, whole-chunk max 31; FAR_FLAT parity byte-
identical (per-chunk counts AND instanceMatrix SHA-256 equal the phase-20
baseline: 34,684×13 + 33,878 + 4,033); two-pass determinism hash IDENTICAL.

**Cars (heroModel.ts, controller.ts):** the "pastel pee-mustard" was a
routing bug — `classifyBody` picked the paint material by vertex count and
the glossy-black grille trim (~6.2k tris) beat the body panels (~3.4k), so
the panels landed in the dark-trim branch. Name-preference routing fixes it,
and the paint is now a livery system: **rosso** (default, #c1121f metallic +
satin-black spoiler/aero), **gunmetal** (#3a3e44 metallic + carbon-weave
spoiler from a shared 128² canvas), **bianco** (albedo-capped white + racing
blue), all on MeshPhysicalMaterial metalness 0.88–0.92 / roughness 0.22–0.26
× shared grain / clearcoat 1.0 / envMapIntensity 1.4 so the per-mood PMREM
actually reflects; `setLivery`/`cycleLivery` + the `L` keybind + HUD hint.
Restyle is on-demand material mutation (zero per-frame alloc, no GLB reload);
+1 draw (the spoiler split mesh) inside budget; bianco stays under the bloom
cap (lum ≤0.55 vs threshold 1.0).

**Phase 21 verification (integration):** tsc strict clean at every
checkpoint; live-build assertions — lane table (dir +1 → −2.25/−3.15/−6.75,
dir −1 → +2.25/+6.75), contact nudge −0.45 exact with bumpCd == stun,
pursuit behind-only with ±2.3 m slot fan, standstill surround holds at
4.0–4.3 m and busts, restart spawns at the line; draw audit (one composer
frame, `info.autoReset=false` + manual reset, same recipe as phase 18 §2):
mountains 218 / city 663 / bay 171 / nordic 432 / desert 221 / highland 406
≤ 2,000 (phase 20's 1,158 city peak used a different accumulation window);
six-track soak 0/0 with 0 console errors across title/drive/pursuit/restart
sessions; flare taps 22 → 2; offline chunk audit re-run on the integrated
tree reproduces the nature numbers above. Screenshots in `evidence/phase21/`
(before/after flare, per-livery title, six-track drive, speed FX).

## Phase 21b — wheels & headlights defect pass (2026-12-13, operator: "the
## wheels and headlights are all messed up" / "it was messed up from the
## beginning")

Post-phase-21 report, triaged as a PRE-EXISTING hero-rig placement defect,
not a livery regression. Free-cam probes on the committed build (banked
mountains spawn + city night) quantified three defects:

1. **Wheels on bank.** The physics chassis rests ~9.6° rolled on the banked
   spawn (rays still hit — susp ≈ 0.315 equalised), so the chassis-local
   pivots split ±0.18 m in world Y: one side half-buried (bottom −0.157),
   the other floating with its arch punching through the bodywork — and the
   old shell hang rode the LOWEST pivot, dragging the body over one side.
   Wheel contract (controller.ts): each pivot levels in world
   (quaternion = inv(chassis) × yaw(renderYaw) × steer about world Y) and
   stands on its own raycast contact point; the shell hangs from the MEAN
   pivot height. Per-wheel tyre radii (HeroWheel.radius; probe: front 0.312
   vs rear 0.335 — the source asset's axles differ) replace the single
   heroRadius in the stand-on-contact block. Probe closes exactly: pivot =
   contact + radius on all four (0.158/0.511/0.181/0.535).
2. **Floating extras.** The lens quads hovered ~0.45 m proud of the nose,
   laterally detached (the whole-nose-band scan was inflated by the mirror
   caps), and the splitter was a ground-level plate protruding under the
   nose. Lenses now seat on the PAINTED lamp shoulder (isPaint vertex scan,
   z −1.85..−1.7 / y 0.4..0.55 → half-width ~0.72–0.78; the GLB lamp-pod
   prim sits outside the nose taper and never reads as a housing); splitter
   width = 1.7× the nose half-width at splitter height, tucked inside the
   tip; skirts inset 0.1 from the sill line and shortened 0.4 between the
   axles; hood vents scan paint-only under y 0.85.
3. **Dead headlamps.** The GLB's 'Transparent' lamp covers fell through the
   chrome branch (mirror chrome reads as "dead purple plastic" at night) and
   the lens emissive was a cool cyan. Covers are now dark glossy glass
   (0x0b0e13, metal 0.3 / rough 0.08); the seated lens carries warm white
   0xffd9a0, gated by setLightsOn at the house white cap 0.85; the emissive
   tail bar is untouched.

Wheel definition: rim tints lifted off near-black to anthracite gunmetal /
blue-steel per livery (0x4a4f57 / 0x383d44 / 0x4a5f85) and rimMat
vertexColors multiplies the GLB's baked disc-vs-barrel contrast (procedural
rims carry all-white vertex colours) — the wheel reads as hub + spokes +
face at chase distance instead of one black blob.

Verification: tsc strict clean; zero per-frame allocs (all scratch quats /
vectors preallocated); mesh census unchanged (car 22 / scene 102, +0 new
meshes); livery cycle rosso→gunmetal→bianco re-fingerprinted after the fix;
night-city front shows the warm-white glow under the pinned 1.0 bloom
threshold; title-park + 181 km/h corner shots show pure-yaw pivots (x/z
quaternion components zero). Screenshots in `evidence/phase21b/` (before:
floating lenses / buried-and-floating wheels / dead lamps; after: title
park 3/4, per-side wheels, nose lights-on, night city drive, day wheel
close-up).

## Phase 22 — realism pass: smooth AI + contacts, guardrail/drift feel, paint
## selection, photo road (2026-12-14, operator: "all traffic and opponents are
## moving in a very unnatural fashion, and drive through everything including
## the players car … stop motion and jumping/jagged/glitching choppy
## movements … police are often bumping into the player from behind making the
## car jump … touching the barrier will sent the car flying because of insane
## friction … the car would and should be drifting when turned a lot at high
## speeds causing skidmarks … let's add color selection to the car" + the
## polyhaven.com/textures link)

Three parallel batches (disjoint files) plus integrator wiring:

1. **Motion** (`ai/traffic.ts`, `ai/rivals.ts`, `ai/police.ts`,
   `modes/quickRace.ts`): the integer-sample snaps (`Math.round(s / spacing)`,
   `arcToIndex`, `wrapIdx(Math.round(idx))`) were the stop-motion — measured
   old max per-frame hop **2.161 m (mountains) / 2.056 m (city)** on identical
   trajectories. All three fleets now read continuous interpolated ribbon
   frames from the new `TrackSpine.sampleAt()` contract (zero-alloc scratch):
   hop/expected ratio **1.094 / 1.067** (residual is lane-offset curve
   geometry, smooth, not quantisation). Ghosting: rivals had NO contact code —
   new contact pass (world-distance gate 3.6 m, per-rival cooldown 1.2 s,
   rival speed ×0.6 + 0.45 m lateral nudge clamped to the ribbon; player kick
   through a registered closure, impulse y: 0). Traffic bump gate 3.0 → 4.0 m
   (the old gate sat INSIDE the 4.4 m car length), BUMP_LAT 0.5 → 0.9, civvy
   yield ×0.35, stun 1.2 s. Police pop: chase units keep their kinematic body
   (unitPos reads it) but LOSE their collider — a kinematic teleport onto the
   dynamic chassis ejected it 0.965-2.938 m/s vertically; roadblocks became
   `RigidBodyDesc.fixed()` so frontal contact is a stable static hit (vy 0.490
   at 25 m/s, no pass-through). Post-fix 24 s pursuit: max |linvel.y| 0.163
   m/s (limit 3), PIT still fires 4× at heat ≥ 3.
2. **Feel** (`physics/vehicle.ts`, `render/effects/skidmarks.ts`,
   `render/renderer.ts`): the guardrail scrub multiplied tangent speed ×0.88
   EVERY 60 Hz step (~12 %/step — all speed gone inside a ~1 m scrape, and
   the solver fight read as a launch) → rate-based `1 − min(1, scrapeK·dt)`
   with `scrapeK 0.25`: a 1 s rail ride at 40 m/s retains **0.836** of entry
   speed, no flip, maxY 0. Power-slide: rear grip now eases with slip angle β
   outside the handbrake (`slideMul = 1 − (1−0.4)·speedFactor·(1−betaLim)`,
   self-limiting through driftBeta1/2 so it stays catchable): β peak **1.431**
   under hard steering at 38 m/s, settles ≈ −0.2 with countersteer (no
   spin-out). Per-wheel lateral-slip telemetry (`wheelLatSlip` +
   `getWheelLatSlip`); the skid gate is now max(|lon|, |lat|) ≥ 0.35, so a
   high-speed lateral slide lays ribbon + smoke. Handbrake drift unchanged
   (β 1.542 → recovers 0.084).
3. **Paint** (`cars/heroModel.ts`, `cars/controller.ts`, `ui/titleScreen.ts`,
   `ui/pauseMenu.ts` + main.ts hunks): `PAINT_SWATCHES` (12 curated colours),
   `HeroLivery.setPaint` mutates paint slots in place under capNearWhite,
   `Car.setPaintColor`/`paintHex` facade, swatch strips on BOTH menus with the
   selection ring synced through the L livery cycle. 24/25 headless checks
   (the one fail is a synthetic-key harness limitation, control-tested);
   live: chip click repaints c1121f → 1e5ad0; bianco/argento stay under the
   pinned bloom cap. Persistence skipped: save.ts is a typed schema with no
   meta bag (adding one is out of scope).
4. **Photo road** (`world/track.ts` + main.ts boot + `public/textures/`):
   Poly Haven asphalt_02 (CC0; library record `polyhaven/asphalt_02` in
   C:\git\Assets) — the 2k diffuse bakes into the marking-strip base (wet
   darkens the same scan), 1k nor_gl/rough ride as tiled maps at 6 m/tile;
   3 s boot cap with the procedural base as offline fallback. Dist 8.2 →
   12.81 MB; first-load budget raised 25 → 50 MB (operator: "increase the
   dist size") across TDD/README/LAUNCH_CHECKLIST/AAA_PLAN + payloadAudit.
5. **Integrator fixes**: `sampleAt` wrapped at the nominal nu×spacing while
   the fleets wrap `s` at `spine.length` — a once-per-lap seam jump of
   0.617/0.590 m (finding F1); it now wraps/divides by the TRUE arc step with
   a new `TrackSpine.arcStep` getter, and police idx↔arc conversions aligned
   to it (seam jump re-measured **0.000 m** on both tracks). `qr.update`
   gained the 4th arg (player snapshot) in the main loop so rival contact
   fires in-game.

Verification: tsc strict clean; the MOTION headless suite re-run on the
integrated tree (continuity + contacts + police pops above); FEEL synchronous
probe traces above; six-track quickRace soak (fresh page load per track,
synchronous 1500 steps @ dt 1/60, `ring.update` interleaved, `loadTrack`
awaited): **0 console errors, 0 NaN, 0 exceptions** across
mountains/city/desert/bay/nordic/highland; draw audit on the single-composer-
frame recipe (autoReset=false + manual reset): mountains 486 / city 614 /
nordic 474 ≤ 2,000; payload audit 12.81 MB / 50 MB GREEN. Evidence in
`evidence/phase22/` — before: title without the paint strip over flat
procedural asphalt; after: paint strip + photo asphalt, guardrail scrape
stable at the rail, power-slide smoke, handbrake drift, in-game repaints,
plus the headless probe output.

Harness caveats filed from this phase: the in-app browser's software GL
throttles rAF to ~0.25× sim speed, so real-time driving footage is invalid
here — synchronous stepping stays the soak/probe pattern (phase 6 onward).
`__outrun.loadTrack` is async and guarded outside the title: an unawaited or
mid-race call races chunk streaming and leaves stale car/race state (it
produced a phantom chassis-y 0.08 city trace; fresh loads rest at 0.56-0.75).

## Phase 23 — operator GLB car fleet, 150 MB budget, corner-only barriers,
## lane-changing traffic (2026-12-14, operator: "get the assets in there.
## increase budget to 150mb. try and find other assets to replace the
## existing. … see if there useful textures to enhance the visuals. … do
## another couple of iterations to improve quality. Then remove the barrier
## in most parts of the tracks - except for corners. An ensure that all tracks
## are closed circuits. And make traffic more realistic behaving - e.g. avoid
## other cars.")

1. **GLB car bank** (`src/cars/glbCars.ts`, prep in
   `tools/prepare-car-models.mjs`): five Sketchfab drops optimised to
   21.48 MB in `public/models/cars/` — generic-pack (10 civvy bodies,
   CC-BY-4.0 Comrade1280), generic-kit (6 cars, CC-BY-4.0 Jungle Jim),
   gallo-99 (police, CC-BY-4.0 D. Zhabotinsky), porsche-gt3rs (rival,
   CC-BY-4.0), delorean-alpha5 (rival, **CC-BY-NC-SA-4.0 — flagged
   honestly** in manifest + credits; this build is non-commercial).
   Orientation is RESOLVED FROM NODE NAMES, never hardcoded: pack = the
   unsuffixed-wheel axle (browser contact-sheet probe verified on all ten
   bodies), kit = (FL+FR)−(RL+RR), gallo = Headlights−Brakelights, porsche =
   3DWheel Front/Rear, delorean = headlights−taillights; yaw
   θ = atan2(d.x, −d.z) puts the model front on the game front (−Z).
   Each unit bakes to world space, merges per ORIGINAL material (textures +
   emissive lamps survive), normalises (role length 4.4 / 4.5 / 4.7 m,
   minY→0, XZ centred); KHR transmission glass folds to the house opacity
   blend. Boot loads the bank under a 4 s cap; a dead load yields null and
   the procedural fleets stay untouched (fallback path preserved).
2. **Fleet wiring**: traffic = 6 GLB variants (pack sedan/wagon/pickup/
   minivan/SUV/coupe-hatch picks) × 4 material buckets = 24 instanced draws
   + the 5 city light-grid meshes; rivals = 2 (porsche / delorean, 24 + 28
   buckets); police = gallo clones (8 buckets) + the shared red/blue strobe
   rig parked on the extracted lightbar offset (0, 1.40, 0.39 template
   space) so step()'s single phase lights every cruiser. Draw audit on the
   single-composer-frame recipe (autoReset=false + manual reset): **city
   1,244 / 2,000** with three pursuit units + GLB traffic on screen.
3. **Corner-only barriers**: new `TrackSpine.cornerMask()` (|curvature| >
   0.0045, ±8-sample run padding, <6-sample gap bridging, closed-ring wrap,
   cached) gates the rail band + wall collider in `buildRoadChunk` AND the
   vehicle's kinematic scrape bound — what you see is what stops you. Mask
   fractions: mountains 0.384 / city 0.175 / bay 0.227 / highland 0.345 /
   nordic 0.370 / desert 0.130. City scene census: ONE rail mesh in the
   built chunk window, its bbox contains the max-curvature sample and misses
   the 512-sample straight run; the +15 m auto-reset net is unchanged.
   Evidence: `evidence/phase23/straight-open-no-rail-city.jpg` (open
   straight) vs `corner-approach-city.jpg` (rails at the bend).
4. **Lane-changing traffic**: per-civvy lane state (laneHome / laneTarget /
   smoothed lanePos at 1.2 m/s / decaying bump bias / 3 s decision cooldown).
   A slow leader in-lane (<0.55× cruise inside 9 m) or a faster player
   closing from behind (courtesy — the first cut used the obstacle-side gap
   sign and never fired; fixed) moves the civvy into the adjacent lane when
   `laneBlocked` says clear (same-way civvy inside (−6, 14) m or player
   inside (−4, 14) m of the target lane); it homes 6 s after settling when
   home is clear. Probe: synthetic player 6 m behind a pinned slow civvy →
   laneTarget flips at step 0, laneK arrives at 1 (3.32 m of drift by step
   420), home return fires after LC_RETURN_T. (An early probe glued the
   player's lateral to the civvy's and ping-ponged the change — probe
   artifact, not fleet behaviour.)
5. **Closed-circuit census**: all six stage circuits (mountains, city, bay,
   highland, nordic, desert) are `closed: true`; the drag strip stays open
   by design — a dedicated mode venue, absent from the title selector.
6. **Budget + provenance**: `tools/payloadAudit.mjs` 50 → 150 MB; dist
   **34.30 MB / 150 MB GREEN** (GLB cars + photo asphalt + shell). TDD /
   AAA_PLAN / LAUNCH_CHECKLIST budget lines updated. `public/manifest.json`
   gains asphalt_02 (CC0 Poly Haven) + the five car entries with their
   uploader-declared licences; the manifest-driven Credits overlay credits
   them in-game with no extra wiring.
7. **Verification**: tsc strict clean; six-track soak (fresh page load per
   track, track picked through the title selector, Quick Race entered, then
   `lab.hold` synchronous 600 steps @ 1/60 with pure-pursuit steer +
   `ring.update` + `traffic.update` against a synthetic player): **0 console
   errors, 0 NaN, 0 exceptions** across mountains / city / bay / highland /
   nordic / desert. Evidence: `evidence/phase23/` (GLB rivals on the nordic
   grid, GLB civvies on City Lights at night, gallo strobing an approach
   beside a pack car, open straight vs corner rails).

## Road signs + street objects soak (2026-12-14)

Seven-track soak (mountains, city, bay, highland, nordic, desert, drag) with
the new roadSigns + streetObjects loaders wired in: **0 console/page errors**,
all vehicles finite, lab `hold` scenarios completed (1800 steps @ 1/60, 30 s
sim time). Draw-call audit (single-composer-frame recipe, autoReset=false +
manual reset): **city 449 / 2,000**, **mountains 611 / 2,000** — both well
under the house cap. The integration does not break the existing render path.

## Gantry removal — centerline clear (2026-12-14, operator defect: "poles,
## gantries, masts" on the road centerline)

Operator defect report: tall nodes (light-pole masts, sign gantries) were
landing on the road centerline. Fix: the gantry bucket is removed entirely —
`roadSigns.ts` no longer places anything on the centerline. Grounded tall nodes
are classified by footprint only: bare light-pole masts (`Post|0.6|11.0|0.6`)
are dropped via `isBarePole(d)`; everything else routes to shoulder placement
normalized to 2.6 m. `classifyGrounded`/`GANTRY_SPAN_M` replaced by
`isBarePole`; `SignBanner` reduced to `{ posts }`; `SignTemplate` reduced to
`{ geo, mat }`. `streetObjects.ts` verified clean — all placements at
`corridorHalf + 1.0–1.8`, shoulder-only.

Verification:

- `tsc --noEmit` clean (exit 0).
- `tools/soak-signs-street.mjs` re-run: all 7 tracks passed — `ok: true`,
  `finite: true`, 0 console/page errors.
- Draw-call audit: **city 538 / 2,000**, **mountains 589 / 2,000**.
- Fresh center-of-road captures (`tools/shoot-signs-evidence.mjs`, freeze the
  render loop via rAF stub, manual chase-cam pose, one `kit.renderAO` +
  `kit.render` frame): `evidence/signs/cityCenter.jpeg`,
  `highlandCenter.jpeg` — car on the centerline, road ahead completely clear
  (no gantry/pole/mast overhead); shoulder shots `cityShoulder.jpeg`,
  `highlandShoulder.jpeg` confirm shoulder dressing (lamps, trees, guardrails,
  buildings) still reads.

## Known caveats (filed in BACKLOG.md)

- Software GL on this box: the GPU-timer readout quantises (2.25 ms steps)
  and the harness caps rAF — re-measure 60 FPS + GPU budget on the target
  laptop before public launch.
- No phone hardware here: touch evidence is synthetic pointer events plus
  coarse-pointer detection; a real-device pass is backlog item #9.
- Chiptune is typecheck/build-verified only (no audio path to ear-check).
- Linktest (c) runs under host timer throttling; the span guard makes it
  pass — re-confirm on uncapped hardware.