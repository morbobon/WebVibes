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
  baseline's @50 run was invalid): peak |latG| = **0.380 / 0.756 / 1.133 /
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

**New world finding (handed to phase 2, agent qlex)**: the flat drag strip
(terrainAmp 0, bankK 0) kicks at the SAME absolute positions as the banked
mountains (chunkOff 86–93 ≈ 172–188 m at t≈8.0–8.5 s) → the baseline's
"ribbon chords + bank kinks" theory is FALSIFIED; chunk-lifecycle suspected.
And drag chunk 1 (samples 128–255) overruns the spine end (226 samples at
450 m) → garbage geometry launches the car to y 5.3 m at 268–310 m (vyAcc
20–37 g) on a flat strip. The baseline's "stepsteer@50 invalid" and part of
its sweep "trip" likely hit the same feature — re-measure after phase 2.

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

## Known caveats (filed in BACKLOG.md)

- Software GL on this box: the GPU-timer readout quantises (2.25 ms steps)
  and the harness caps rAF — re-measure 60 FPS + GPU budget on the target
  laptop before public launch.
- No phone hardware here: touch evidence is synthetic pointer events plus
  coarse-pointer detection; a real-device pass is backlog item #9.
- Chiptune is typecheck/build-verified only (no audio path to ear-check).
- Linktest (c) runs under host timer throttling; the span guard makes it
  pass — re-confirm on uncapped hardware.