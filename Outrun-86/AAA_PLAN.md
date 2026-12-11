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
| 1 | **Tire model + steering** | ✅ **DONE** (2026-12-11): μ_eff 4–7 → 1.0–1.5 g dry; steering ladder linear in input (0.38→1.54 g at full lock = design cap), 0 resets/flips/kicks; handbrake snap gone; powertrain untouched. Slip-breakaway display + drift = phase 3. Drag-strip world bug found & handed to phase 2 · "Phase 1" in SOAK.md |
| 2 | **Stability** | Zero > 1.5 g vertical kicks over seams at 60 m/s; `sweep`: no roll-over, inner wheels stay loaded; CoM / suspension / anti-roll retuned |
| 3 | **Surfaces + drift** | 🔶 **drift ✅** (2026-12-12): β-limited ramped rear μ — entry β 31-35°, counter-steer catches to ~0°, net heading straight, 0 resets/flips/kicks @25+30 m/s, no regressions. **surfaces ⏳**: found `def.surfaces` never reaches ribbon colliders (all asphalt) — zone-split queued behind phase-2 track.ts handoff · SOAK.md "Phase 3" |
| 4 | **Rival AI** | Rivals make logged pace mistakes; a clean drive wins; band ≤ ±5 % |
| 5 | **World (realistic-leaning)** | PBR + atmosphere per track; discoverable selector; per-track payload / draw-call audit |
| 6 | **Feel polish** | Camera + audio + HUD pass; full-mode soak clean |

## Evidence protocol

House rule stands: visible evidence only. Every phase commits (a) before/after
lab summaries from the scenario suite, (b) browser verification (console-clean,
mode smokes), (c) a SOAK.md line. The lab itself is inert unless
`window.__outrun.lab` is poked — zero gameplay/runtime cost when idle.
