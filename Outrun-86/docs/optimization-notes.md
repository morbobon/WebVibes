# Optimization notes — graphics tiers, LOD/impostors, texture versions

Investigation requested by the operator (2026-12-18): *"make an investigation
into possible optimizations and how we might make more use of the graphics
settings — when on low, it should be able to run on fairly low tier systems.
To support that: consider LODs and maybe impostors for items. Also: should we
have two different versions of the textures — High for high/ultra, Low (a
scaled-down version) for low/medium?"*

Every claim below cites the code that backs it. Two cheap wins were **shipped
in this pass** (§3); the rest are **recommendations** with their trade-offs
(§4–§6), because they are larger changes that deserve their own review.

---

## 1. The two quality axes today

The build has **two orthogonal quality controls** that did not talk to each
other before this pass (§3 wires them together):

| Axis | Where | What it drives |
|---|---|---|
| **Tier** (`low`/`medium`/`high`/`ultra`) | `applyTier` — `main.ts:999` | shadow res (1024/2048/2048/4096), weather particle density (0.5/1/1/1), dynamic-res baseline (`resStep` 2/1/0/0), ULTRA fidelity pass (soft PCF penumbra, volumetric clouds, civvy beam cones, six-spot pool), and — since S26h — the texture-quality gate + a live re-run of the gfx caps |
| **Graphics knobs** (user sliders) | `applyGlobalGfx` — `main.ts:971` | exposure, bloom strength, AO on/scale, SSR strength, haze, lens flare |

`detectTier` (`main.ts:912`) probes the GL renderer string: SwiftShader/llvmpipe
→ `low`, Intel/Iris → `medium`, else `high`. **Headless CI runs on SwiftShader,
so every step test exercises the `low` tier** — a fact that matters for §3.

### The gap

`applyGlobalGfx` pushed (pre-S26h) the **same** knob values at **every** tier.
A user on a low-end laptop who leaves the defaults (`ao: true`, `flare: true`,
`ssr: 0.45`, `bloomStrength: 0.24` — `GRAPHICS_DEFAULTS`, `main.ts:141`) pays
for the full post chain the hardware may not afford. The tier pass reduces
*shadows/particles/resolution*, but never touched the **post-processing** cost
— the gap §3 closes.

The post chain (`renderer.ts:17`, `RenderKit.render` → `composer.render`):

```
RenderPass → [AO composite → SSR] → HdrClamp(1.35) → UnrealBloom
           → LensFlare → OutputPass (ACES + sRGB) → [CRT]
```

The expensive members are **SSAO** (`SsaoSystem`, multi-pass depth+occlusion)
and **SSR** (`SsrPass`, per-pixel ray march). Bloom is a mip-blur (moderate);
lens flare is one fullscreen draw; haze is ≤3 draws.

---

## 2. What "more use of the graphics settings" should mean

Two complementary levers, both cheap:

1. **Tier-modulated caps** — the tier sets a *ceiling* on the post knobs. The
   user's slider can sit below the ceiling but never above it, so `low`
   hardware drops the costly passes regardless of the stored preference.
2. **Texture-quality gating** — the tier scales the *cost of sampling*
   (anisotropy) and *procedural texture resolution* (mottle size), which are
   pure win/lose knobs with no art-direction downside at distance.

---

## 3. Shipped in this pass (cheap wins)

### 3.1 Tier-modulated post knobs

`applyGlobalGfx` now scales the effective knob by the live tier before pushing
it into the kit. The **user's stored value is untouched** (the doc/save keeps
the raw preference); only the *effective* value is capped:

| Tier | SSR | AO | Flare | Bloom |
|---|---|---|---|---|
| low | **0** (pass skipped) | **off** | **off** | **×0.5** |
| medium | **×0.5** | on | on | on |
| high / ultra | as set | as set | as set | as set |

Rationale: SSR is wet-road-only anyway (`ssrOn = slick && ssrStrength > 0.001`
— `main.ts:3428`), so forcing it to 0 on `low` removes a ray-march that barely
fires; AO is the single most expensive pass and the least visible on the flat
terrain the camera usually looks at; flare is one fullscreen draw that buys
little at 0.75× dynamic-res. Bloom is halved rather than killed (it is cheap
and the sunset/night mood reads on it).

**Test-safety note.** The S24/S30 luminance legs (step24 owns the
scanned-texture legs) read terrain diffuse through `kit.render()` → the full
composer (`probeTerrainPixel`, `main.ts:2113`). Three things keep the caps
from breaking them: bloom is
threshold-1.0 on **non-emissive** terrain (`renderer.ts:18`, so bloom×0.5 moves
the ground read not at all); SSR is wet-road-gated and the probe point is dry;
and the legs are **relative** — they capture the base tint at runtime and
compare add/remove shifts, so a uniform absolute shift from AO-off/flare-off
cancels. Verified by re-running the luminance suites against the `low` tier
(step24 21/21, step30 27/27).

### 3.2 Texture-quality gating

- **Mottle resolution** (`buildMottle`, `terrainLayers.ts:258`): the procedural
  house mottle is a 256² canvas. On `low`/`medium` it is built at **128²** —
  a quarter of the generate cost and VRAM. The mottle window is ≈[0.85, 1.0]
  around the tint, and the probe's 5×5 patch *averages the texel mottle out*
  (`main.ts:2163`), so the mean ground luminance is size-invariant — the
  luminance legs are unaffected.
- **Anisotropy** (`loadScanned`, `terrainLayers.ts:305`): scanned ground
  textures sample at anisotropy 8. On `low` this drops to **2** (on `medium`,
  4). Anisotropic filtering is a per-tap GPU cost that only pays off at
  grazing angles; the probe is near-vertical and the distant terrain is minified
  by the mip chain, so the visual delta at low tier is negligible.

Both gates read the live `tierId` at build/apply time and are reversible (a
tier change re-runs them).

---

## 4. LODs and impostors — current state and recommendation

### What already exists (evidence)

- **Vegetation is fully LOD'd** (`vegetation.ts:118`, `treeModels.ts`): static
  distance bands decided at build time — **NEAR ≤42 m** → LOD0 detailed
  geometry (conifer ≤252 tris, broadleaf ≤284 tris); **MID ≤68 m** → LOD1
  simple geometry (≤46/≤50 tris); **FAR >68 m** → a single **2-tri
  camera-facing canopy-atlas impostor** at the per-track `FAR_FLAT` density,
  fog-tinted, no decals. This is the model to follow.
- **The ridge backdrop is an impostor** (`impostors.ts`): one yaw-free
  full-ring cylinder with a seamless 2048×512 painted ridge — "distant mountain
  ranges are impostors, never geometry" (TDD §4.3). Plus the ground skirt +
  haze rings.

### What does not

- **Placed items** (`itemCatalog` / `itemLayer`) and **track props** (buildings,
  rocks, signs — `build*PropsChunk`) are **full-detail meshes with no distance
  LOD and no impostor tier**. A placed item 200 m away costs the same as one
  at the camera's feet.

### Recommendation

Adopt the vegetation band pattern for props and placed items:

1. **Cheap, high-value — far impostor tier for props.** At chunk build time,
   split prop candidates into NEAR/MID/FAR by lateral distance exactly like
   `buildVegetationChunk`. FAR props become one instanced camera-facing
   billboard (a baked silhouette atlas per prop family) instead of the full
   mesh. The city skyline and the mountain pine fields are the biggest wins —
   they are dense and mostly seen at distance.
2. **Placed items — LOD1 swap, not impostors.** Items are user-placed and
   usually inspected up close, so a billboard would hurt readability. A
   cheaper win is a **MID-band simplified mesh** (drop interior detail, reduce
   segment counts) reusing the item's existing geometry pipeline.
3. **Build-time banding, not per-frame.** Vegetation decides bands at build
   time using `|lateral|` as a distance proxy ("the car always rides the
   ribbon", `vegetation.ts:1071`) — zero per-frame LOD cost. Props/items should
   do the same: the band is fixed when the chunk streams in, re-decided only on
   rebuild.

**Effort:** the prop impostor tier is the largest single draw-call win available
(the city live audit was 864 draws at phase-19b, `vegetation.ts:1045`), but it
touches every `build*PropsChunk` and needs a silhouette atlas per family. Worth
a dedicated pass, not a bolt-on.

---

## 5. Two texture versions (High vs Low) — should we?

**Short answer: not as duplicated assets. Gate the knobs instead (done in §3),
and let the mip chain do the rest.**

The texture inventory is two kinds:

| Kind | Source | Cost lever |
|---|---|---|
| **Procedural mottle** | `buildMottle` canvas, 256² (`terrainLayers.ts:258`) | resolution — gate 256²→128² on low/med (shipped §3.2) |
| **Scanned ground** | 28 PNGs in `public/textures/ground`, `loadScanned` (`terrainLayers.ts:305`) | anisotropy + the GPU mip chain (anisotropy gated §3.2) |

### Why not duplicate the scanned PNGs

- **Asset bloat / build complexity.** A "Low" set means either committing
  second downscaled PNGs (doubling the 28-file ground bank + a build step to
  keep them in sync) or downscaling at runtime (CPU + a second texture upload +
  VRAM for both sizes). Both cost more than they save.
- **The mip chain already minifies.** A scanned texture drawn at distance is
  sampled from its mip tail automatically; the GPU does this for free. The only
  knob that adds *cost* beyond the mip chain is anisotropy — and that is gated.
- **Procedural mottle is the one true win**, and it needs no duplicate asset:
  the size is a parameter, so low/med simply build a smaller canvas (§3.2).

### When duplication *would* pay

If a future track ships 4K scanned albedo/normal/rough sets, a pre-downscaled
1K "Low" bank becomes worth the bytes (runtime downscale of a 4K PNG is
expensive). Until then, **one source + gated anisotropy + gated procedural
resolution** is the cheaper, simpler answer.

---

## 6. Other opportunities (noted, not actioned)

- **Dynamic resolution already exists** (`RES_STEPS = [1, 0.85, 0.75]`,
  `renderer.ts:47`, hot/cool frame hysteresis). The tier sets the *baseline*
  (`resStep`); the ladder adapts from there. Low tier already starts at the
  0.75 floor.
- **Draw-call budget.** The realism systems (haze ≤3, skidmarks 1, smoke 1) are
  estimated ≤~0.8 ms worst case against a ≤1.5 ms batch budget
  (`renderer.ts:34`). The prop impostor tier (§4) is the biggest remaining
  draw-call lever.
- **Shadow res is already tier-gated** (1024→4096). No change needed.
- **ULTRA fidelity is opt-in** (soft shadows, volumetric clouds, beam cones,
  six-spot pool — `applyTier`, `main.ts:999`). Lower tiers restore the
  sharp/shell/bare baseline reversibly. This is the right shape; the §3.1 post
  caps complete the story by making `low` shed the post cost too.

---

## 7. Suggested order of work

1. ~~Tier-modulated post knobs + texture-quality gating~~ — **shipped §3**.
2. Prop far-impostor tier (§4.1) — biggest draw-call win, dedicated pass.
3. Placed-item MID-band LOD (§4.2) — readability-preserving.
4. Revisit the "Low" scanned bank (§5) only if 4K sets ever ship.