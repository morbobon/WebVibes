# Goal batch 8 — rain rework: depth, density, intensity, wet-surface bumps

**Operator ask:** "The rain should be toned with shading and have more depth
(distance/ with smaller/denser while more transparent appearance - AND there
should be a slider for intensity from 0..1 almost none to VERY heavy rain) and
add a subtle rain drop splash/rings to the ground and let the reflection be
proportional to the amount of rain as well as dynamic sharp bumps (at ultra)
to mimic the drops hitting. btw we still need the high frequency bump maps on
wet surfaces."

## What shipped

- **`src/world/weather.ts`** —
  - **Smaller / denser / more transparent:** the base field is denser
    (RAIN_COUNT 2200 → 3000) but every drop is finer — shorter streaks
    (`len` 0.26–0.55 → 0.18–0.38 m) and thinner (`wid` base 0.0035 → 0.0024) —
    and the added-luminance ceiling is lower (`uOpacity` base 0.42 → 0.30 with
    a floor so light rain still registers). Additive blending is kept (the
    2026-12-15 night-visibility lesson): "more transparent" = a lower added
    ceiling, not a blend-mode change.
  - **Depth / shading:** a new `vShade` aerial-perspective term dims far drops
    toward ~55% so the field has a depth gradient instead of a flat sheet.
  - **Intensity drives density:** the drawn rain + splash counts scale with the
    ramped intensity (`densK = 0.15 + 0.85·I`), so the existing 0..1 slider
    (SETTINGS → Weather intensity) now spans "almost none" → "VERY heavy" in
    drop count as well as alpha.
  - **Subtle splash rings:** the impact-ring alpha base is trimmed (×0.75) and
    the ring count scales with intensity — impact sparkle, not strobes.
- **`src/main.ts`** —
  - **Reflection ∝ rain:** the mirror/SSR boost widens from `0.85 + 0.35·I` to
    `0.70 + 0.60·I`, so a light shower keeps a modest film and a downpour
    reaches a clearly stronger mirror.
  - **ULTRA gate:** `applyTier` sets `reflectUniforms.uImpact` (1 on ULTRA,
    else 0); the frame loop drives `reflectUniforms.uWet` off
    `weather.rainLevel`.
- **`src/world/track.ts`** — the wet-road reflection bump gains a third, much
  finer octave (w·6.5 — the "high frequency bump maps on wet surfaces") and a
  fast-drifting fine lattice thresholded into narrow spikes (the ULTRA-only
  "dynamic sharp bumps … drops hitting", gated by `uImpact`). The whole wobble
  scales by `uWet`, so a dry ribbon never wears water ripple. New `uWet` /
  `uImpact` shared uniforms bind through the wet-surface `onBeforeCompile`.

## Evidence

- `rain-03.jpeg` / `rain-10.jpeg` — city at intensity 0.3 vs 1.0: fine dense
  streaks with a depth gradient, no whiteout; the heavy shot carries the
  denser field.

## Gates

- `_diag-rain` (throwaway): no page/console errors including the rain + road
  shader compiles at both intensities.
- `tools/probe-units.mjs city`: worst 15 ≤ 16 (the new uniforms are floats —
  no texture samplers added).
- `tools/probe-boot.mjs`: clean. `tsc --noEmit`: clean.

## Open (filed, not in this batch)

- ALL road textures reacting to rain AND snow (BACKLOG ToDo) — the `uWet`
  bump scaling is a first step; full per-weather albedo/normal reactivity is
  separate.
- The city "no road textures" late-photo re-bake bug.