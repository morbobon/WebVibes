# FallingSand — Compact Rail UI + Thermodynamics, Pressure & Wind (FINAL PLAN)

Repo: `C:\git\AI\WebVibes` · Target: `FallingSand/index.html` (single self-contained file, ~1,140 lines, ES5-ish style)

## Locked decisions (user-confirmed)

- **UI:** left material rail + slim top bar (canvas flexes to fill the rest)
- **Fan:** drag-to-aim (drag vector = direction, length = power); arrow keys stay as global gust
- **Fidelity:** game-like physics with real °C thresholds as defaults; **60 fps is a hard constraint**
- **Butane:** ONE material, gas⇄liquid phase switching by temperature
- Constraints: single HTML file, no dependencies, pixel aesthetic + dark-slate look preserved

## Current state (verified 2026-12-18)

- Grid: 512×320 base ÷ grain slider; `Uint8Array` grid + shade/moved/life; material IDs 0–13
  (EMPTY, SAND, WATER, STONE, OIL, FIRE, LAVA, STEAM, ROCK, ACID, PLANT, WOOD, GUNPOWDER, GEN)
- Generators: 4 fluid variants via `life & 3`; wind = arrow-key global push on fire/steam only
- Heat: implicit only (lava `life` counter, fixed melt/quench probabilities); no temperature field
- UI: one wrapping toolbar (12 material buttons + 4 gen dots + 3 sliders + scenes/actions + stats + hint line)
- Docs: README.md section, root index.html card, screenshot.png
- Git: FallingSand clean & in sync with origin/main (last: 64e0079). **Tree is dirty with unrelated
  Bonfire3D/Outrun-86/Ralley3D work — NEVER blanket-commit; scope commits to FallingSand/, README.md,
  index.html, FallingSand/screenshot.png only.**

## Phase 1 — UI restructure (left rail)

- Data-driven material registry (id, name, color, category, hotkey, tooltip) generates the rail — no
  hand-written button HTML.
- **Left rail (~160 px, collapsible via chevron):** grouped dot-chips, short label + tooltip w/ hotkey:
  - Powders: Sand, Gunpowder
  - Liquids: Water, Oil, Gasoline, Acid, Liquid N₂
  - Gases: Butane
  - Solids: Stone, Steel, Silver, Wood, Plant
  - Energy: Fire, Lava
  - Tools: Generator, Fan, Eraser
- Selecting **Generator** reveals 7-fluid submenu inside the rail (water, oil, lava, acid, powder,
  gasoline, LN₂) — replaces old gen dot row; **V** still cycles.
- **Slim top bar:** Pause/Clear · Brush slider · Speed slider · Gravity · Sound · fan default-power
  slider · fps/grains stats · popovers: **Scenes ▾** (4 existing + new presets), **⚙ Settings**
  (grain etc.), **? Help** (replaces fixed hint line).
- Hotkey map extended (1–0 + letters; keep E eraser, V gen-cycle, G gravity, S sound, [ ] brush,
  C clear, Space pause, arrows gust); document in help popover.

## Phase 2 — Temperature & heat foundation

- New per-cell `temp` (Int16Array, °C; ambient 20; clamp range). Sources: fire ~900, lava ~1200,
  blast flash ~1500+, LN₂ −196 sink; ambient cooling toward 20 for empty cells.
- Conduction pass: 4-neighbour exchange, per-material conductivity (metals ≫ stone > water >
  wood/plant > air). Throttle (e.g. every 2nd frame at grain 1) to hold 60 fps. No per-frame allocs.
- Fold life-based mechanics into temperature: lava solidifies when cold; steam condenses < 100°;
  fire life tied to heat; rock MAY re-melt at extreme heat gated by heat cost (optional — updates
  old "never re-melted" README claim; flag to user before enabling).
- Render: hot solids glow dull-red→orange→white-hot (extend existing glow bloom); LN₂ frost tint;
  butane-gas shimmer.

## Phase 3 — New materials, phases & generators

New IDs (fits Uint8, ~25 total): ICE, GASOLINE, BUTANE, LN2, N2GAS, SILVER, STEEL,
MOLTEN_SILVER, MOLTEN_STEEL, FAN, BLAST_GAS.

| Material | Behaviour |
|---|---|
| Ice | Static brittle solid; water ≤ 0° → ice **with expansion** (displace one neighbour outward — mass-conserving swell); melts ≥ 0° |
| Gasoline | Liquid, floats on water, ignites near-instantly, fast flash-burn |
| Butane (one ID) | Gas phase: heavier-than-air — sinks, pools low, spreads; condenses to liquid < ~0°; boils back when warm. Gas + confinement + ignition = big explosion; liquid burns fast |
| Liquid N₂ | Freezes water/organics on contact; boils into N₂ gas as it warms (absorbs heat → boils faster near fire); N₂ smothers fire, drifts, dissipates |
| Silver / Steel | Static metals, strong, excellent conductors, glow when hot; melt at 962° / ~1500° into molten-metal liquids that flow, glow, re-solidify |
| Fan | Phase 6 |

- Generators: 7 fluids, variant encoding `life & 7`, tinted per fluid. Powder gen = explosive
  feedstock; gasoline gen = flammable source; LN₂ gen = freezing source.
- Density conventions: gasoline/oil float on water; butane gas pools (heavier than air) while
  steam/N₂ rise — deliberate gameplay distinction.

## Phase 4 — Pressure, explosions, phase bursts

- **Gas pressure:** gas cells (steam, butane-gas, N₂, blast gas) gain pressure when confined + hot;
  pressure diffuses between neighbouring gas cells; over threshold → **rupture**: damages weakest
  enclosing cell (strength check), shockwave push, gas escapes. Flammable + ignition nearby →
  explosion instead. Showcase: sealed water box + lava = pressure-cooker burst.
- **Powder rework ("burns and expands very rapidly, creates a lot of pressure"):** ignition →
  rapidly expanding hot BLAST_GAS (spreads fast all directions) + radial shockwave (push ∝ 1−d/R,
  damages weak solids, chains powder, sets fires) + lingering hot gas re-ignites flammables.
- **Water → steam** (fire/lava/blast contact): instant flash-boil **with displacement burst** —
  surrounding liquid/powder pushed outward; steam rises fast, high dispersion, pushes liquids
  aside; condenses when cool.
- **Water → ice:** expansion via neighbour displacement (Phase 3); freeze stress can crack adjacent
  weak materials.

## Phase 5 — Strength & damage

- Per-cell `dura` (Uint8Array) for solids: steel ≫ stone > silver > wood > ice ≫ plant.
- Damage sources: blast shockwaves (distance-scaled), pressure ruptures, thermal shock (rapid ΔT
  on confined cells), freeze-expansion stress.
- Breakage: stone → ROCK rubble, ice shatters, wood splinters/burns, plant crumbles; steel/silver
  resist (flexibility axis). Crack shading as damage accumulates.

## Phase 6 — Fan & wind field (drag-to-aim)

- Fan tool drag: fans painted along stroke, all aiming in drag direction, power ∝ drag length;
  plain click places one fan at last direction/power; top-bar slider scales default power.
- Wind field: cone/ray per fan with falloff — pushes powders/liquids, drifts gases, leans fire +
  downwind ignition bonus, scatters steam, slight convective cooling of hot cells. Animated fan
  cells showing blow direction. Arrow-key global gusts remain; wind indicator in stats bar.

## Phase 7 — Presets, docs & verification

- 3–4 new scene presets: **Freezer** (LN₂ over water → ice cracks a bowl), **Gas leak** (butane
  cave detonated), **Forge** (lava melts steel/silver), **Cooker** or **Fan garden**.
- Docs per AGENTS.md: README.md description + reproduction prompt rewritten; root index.html card
  + alt text updated; fresh `FallingSand/screenshot.png` of new rail UI.
- Verify: mechanic-by-mechanic manual pass; extend `window.__sandDebug`; 60 fps check at grain 1–6.

## Implementation order & commit strategy

1 → 2 → 3 → 4 → 5 → 6 → 7. Commit per phase (scope: `FallingSand/index.html`, `README.md`,
`index.html`, `FallingSand/screenshot.png`). Push at the end (or per phase) — **never** `git add -A`
/ `commit -a`: unrelated dirty work exists in Bonfire3D/, Outrun-86/, Ralley3D/, Demolition/, src/.

## Deliberate deviations from strict physics (flagged to user)

- Blast gas creation & ice swell create/displace mass on purpose (chemical expansion / requested
  behaviour); everything else conserves mass.
- Real °C thresholds as defaults, tuned rates, exaggerated expansion/pressure for fun.
- Rock re-melting optional-gated (old README said rock never re-melted).

---

# IMPLEMENTATION SPEC (handoff — Build agent executes without re-deriving)

## A. Material IDs & arrays

```
EMPTY=0 SAND=1 WATER=2 STONE=3 OIL=4 FIRE=5 LAVA=6 STEAM=7 ROCK=8 ACID=9
PLANT=10 WOOD=11 GUNPOWDER=12 GEN=13
ICE=14 GASOLINE=15 BUTANE=16 LN2=17 N2GAS=18 SILVER=19 STEEL=20
MOLTEN_SILVER=21 MOLTEN_STEEL=22 FAN=23 BLAST_GAS=24
```

- New arrays in `setGrain`: `temp` (Int16Array, °C, init AMBIENT), `dura` (Uint8Array),
  `pres` (Uint8Array, gas pressure), `fanAux` (Uint8Array: dir 0–7 packed).
- GENLIQ = [WATER, OIL, LAVA, ACID, GUNPOWDER, GASOLINE, LN2] — 7 variants, `life & 7`.
- Fan power stored in `life` (1–4, default 2 from slider); fan dir in `fanAux`.
- **`swapCells`/`moveCell` must carry temp, dura, pres, fanAux** alongside shade/life.
- `processCell` dispatch gains branches for all new IDs; `render()` gains palettes for each,
  hot-metal glow (extend bloom pass to cells with temp ≥ 500), fan animation, crack shading.
- Butane is ONE id: phase decided per-cell by `temp` (see I). Render/move rules branch on phase.

## B. Temperature constants (integer °C)

```
AMBIENT=20  CLAMP=[-210, 2200]
FIRE_TEMP=900 (fire cells hold ~900 while alive)   LAVA_TEMP=1200
BLAST_TEMP=1600 (blast flash, decays fast)          LN2_TEMP=-196
SILVER_MELT=962  STEEL_MELT=1500  (solidify at melt−15)
ROCK_MELT=1150 (optional gate — confirm with user before enabling)
WOOD_SELF_IGNITE=300
```

Heat bookkeeping per step: every cell lerps 0.5 % toward AMBIENT (air/empty faster); fire/lava
cells re-assert their source temp while alive; BLAST_GAS carries ~800 °C decaying over ~30 steps.

## C. Conduction (per-material k, 0–1, exchange with 4-neighbour mean)

```
SILVER .90  STEEL .80  ICE .40  LN2 .30  STONE/ROCK .35  WATER .50
SAND .25  OIL/GASOLINE .20  BUTANE_LIQ .20  WOOD/PLANT .15  FAN .30  GEN .30
STEAM/N2GAS/BLAST_GAS/BUTANE-gas .05  EMPTY .08 (convection)
```

dT = k · (T_neighbourMean − T) · 0.25 per step; run full pass every frame at grain ≥ 2,
every 2nd frame at grain 1 (perf guard). No per-frame allocations.

## D. Strength (initial `dura`) & damage

```
STEEL 250  STONE 160  SILVER 120  WOOD 60  ICE 25  PLANT 8   (others: n/a)
```

- Blast damage: `round(90 · (1 − d/R))`, R=6 → centre kills wood/ice/plant, cracks stone ~2 hits.
- Rupture damage: 150 concentrated on weakest enclosing solid.
- Thermal shock: |ΔT| > 40/step with ≥ 3 solid neighbours → dura −2/step (confined cracking).
- Freeze stress: ice conversion that cannot displace → neighbour dura −6 (weak materials only).
- Breakage at dura ≤ 0: STONE→ROCK (falls as rubble), ICE→shatter (destroy + hiss),
  WOOD→destroy w/ 30 % fire spawn, PLANT→destroy, SILVER/STEEL→destroy (debris-free).
- Render: pixel darkened as dura falls below 50 % of initial (crack shading).

## E. Gas pressure

- Gas types: STEAM, BUTANE(gas), N2GAS, BLAST_GAS. `pres` Uint8, cap 255.
- Confined (≥ 3 non-empty neighbours) & temp > 100: pres += 2/step; confined & cooler: += 1/step.
- Venting: if an empty neighbour exists, gas may move into it and pres decays −4/step.
- Diffusion: every 3rd step, gas neighbours equalise pres by 25 %.
- Rupture at pres ≥ 200: damage weakest enclosing solid by 150; if it breaks → push shockwave r=3;
  if the gas is flammable (butane/BLAST_GAS) and fire/lava within 2 cells → **explosion R=8**
  instead. Steam rupture = pressure-cooker burst (big push + damage, no fire).

## F. Powder blast rework

- Ignition (fire/lava contact or blast wave) → cell becomes BLAST_GAS + queued explosion.
- `explodeAt`: R=6 (was 5); push every non-empty non-immovable cell outward (move into empty,
  chain powder, ignite wood/plant close in, else apply D-damage); spawn BLAST_GAS into empty cells
  within R·0.5; heat all cells within R toward BLAST_TEMP (lerp by 1−d/R); sfxBoom.
- BLAST_GAS: hot fast-spreading gas, ignites flammables on contact (gasoline .9, oil .6,
  butane .9, wood .2), ~30 steps → STEAM if water adjacent else EMPTY.
- Water flash-boil (fire/lava/blast adjacency): WATER → STEAM instantly + displacement burst
  (push up to 3 neighbours outward, prefer up then sides).

## G. Fan & wind field

- Drag-to-aim: pointerdown with Fan tool records start; drag paints fans along the stroke, all
  aiming in the drag direction (8-way snap), power = clamp(round(len/12), 1, 4); plain click =
  one fan at last dir/power. Top-bar slider sets default power.
- Field: per fan, cone of length `8 + power·8` cells, half-width `1 + L/8`, falloff with distance.
- Effects (probability ∝ power): powders pushed up to 2 cells; liquids drift; gases pushed hard
  + spread; FIRE leans downwind (move .5) and ignites downwind neighbours at +50 % rate;
  steam/N2 scatter; solids/ice unaffected. Slight convective cooling of hot cells in path.
- Render: fan cells animate 2-tone shade cycling in blow direction; wind indicator in stats shows
  active fan count + gust arrows. Arrow-key global gust unchanged (existing windPush).

## H. Phase-transition table (the heart of it)

| From | Condition | To / note |
|---|---|---|
| WATER | temp ≤ 0 | ICE + expansion displacement (F/ice swell) |
| ICE | temp ≥ 2 | WATER |
| WATER | temp ≥ 100 OR fire/lava/blast adjacency | STEAM + flash-boil burst |
| STEAM | temp ≤ 95 | WATER (condense; keep small life fallback) |
| LAVA | temp ≤ 700 | ROCK (replaces life-based solidify) |
| ROCK | temp ≥ 1150 | LAVA (OPTIONAL gate — ask user) |
| GASOLINE | fire contact | FIRE (p≈.9, instant whoosh); ignition prob scales with temp |
| BUTANE gas | temp ≤ 0 | BUTANE liquid (condense) |
| BUTANE liquid | temp ≥ 5 | BUTANE gas (boil; hysteresis) |
| BUTANE gas | fire + confined | explosion R=8; unconfined: fast fire |
| LN2 | temp ≥ −190 | N2GAS (boils; absorbs neighbour heat) |
| N2GAS | drifts | EMPTY (dissipate); smothers FIRE on contact |
| SILVER | temp ≥ 962 | MOLTEN_SILVER; reverse ≤ 947 |
| STEEL | temp ≥ 1500 | MOLTEN_STEEL; reverse ≤ 1485 |
| WOOD | temp ≥ 300 or fire/lava | FIRE (long life, existing) |
| MOLTEN metals | contact | conduct heat → ignite/char wood etc. naturally |

Density conventions: gasoline & oil float on water; butane gas pools low (heavier than air);
steam/N2/blast gas rise. Ice static where formed (optional: slow rise through water — skip).

## I. UI spec

```
#app (column)
  #topbar (40px): ⏸ Pause | Clear | Brush slider | Speed slider | Gravity | Sound |
                  Fan-power slider | stats (fps · grains · wind) | Scenes ▾ | ⚙ | ?
  #main (row, flex:1)
    #rail (168px, collapsible → 36px dots-only via chevron)
      section: Powders / Liquids / Gases / Solids / Energy / Tools
      chips: dot + short name, tooltip = name + hotkey + one-line behaviour
      #genMenu (hidden until GEN chip active): 7 fluid rows with dots
    #stage (flex:1): canvas (existing fit() logic works off stage size)
  popovers: absolutely-positioned panels (Scenes / Settings / Help), close on outside click / Esc
  Settings popover: grain slider (+ glow toggle if cheap). Help popover: hotkeys + mechanics sheet.
  #hint fixed line REMOVED (content moved into Help).
```

- Data-driven: `MATS` registry array [{id, name, color, cat, key, tip}] generates rail + hotkeys.
- Rail auto-collapses under 900 px viewport width (resize handler).
- Keep: pixel aesthetic, dark-slate palette, pointer paint + right-drag erase, line interpolation.

## J. Hotkey map (final — document in Help)

```
1 Sand · 2 Gunpowder · 3 Water · 4 Oil · 5 Gasoline · 6 Acid · 7 LN2 · 8 Butane ·
9 Stone · 0 Steel · Q Silver · W Wood · R Plant · T Fire · Y Lava · F Fan · N Generator ·
E Eraser · V cycle gen fluid · G gravity · S sound · [ ] brush · C clear · Space pause ·
Arrows gust · Esc close popovers · ? help
```

## K. Per-phase test checklist

1. UI: rail groups render, collapse works, gen submenu (7), popovers open/close, hotkeys fire,
   canvas fits, 60 fps idle.
2. Temp: stone near lava heats→glows→conducts; LN2 freezes water; ambient pull-back; fps at grain 1.
3. Materials: every new material per table H; generators emit all 7; butane gas⇄liquid under LN2.
4. Pressure: sealed steam box + lava ruptures; powder chain blast damages ice/wood, chains;
   flash-boil burst pushes water aside; ice swell displaces.
5. Strength: repeated blasts crack stone→rubble; steel survives; ice shatters; crack shading visible.
6. Fan: drag-aim paints aimed fans; sand pile blows downwind; fire leans + spreads downwind;
   gusts still work; fan animation visible.
7. Presets run clean; fps ≥ 55 at grain 1 with ~50 k active cells; README/index/screenshot updated.

## L. Commit messages (scope: FallingSand/, README.md, index.html, screenshot — never -A)

```
1 FallingSand UI: compact left rail + top bar, gen/scenes/settings popovers, help
2 FallingSand: temperature field, heat conduction, thermal glow rendering
3 FallingSand: new materials (ice, gasoline, butane, LN2/N2, silver/steel + molten), 7-fluid gens
4 FallingSand: gas pressure & ruptures, powder blast gas + shockwaves, flash-boil & ice swell
5 FallingSand: material strength, damage & crack shading
6 FallingSand: fan wind generator with drag-to-aim, wind field effects
7 FallingSand: new presets, docs (README, index card), screenshot — thermo/wind build complete
```