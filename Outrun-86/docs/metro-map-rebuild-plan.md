# Metro map — rebuild plan (DRAFT, phase 2)

> Status: working draft captured while the edit-mode reviews run. The Metro
> rebuild starts **after** edit mode (A.d) lands, per the operator brief
> (2026-12-15): *"For Metro map — start over completely — so remove it all
> and create a new map with nothing in it. Rules: 1. we will use the modular
> roads exclusively and there should be no gaps 2. map should be completely
> flat — at least where the roads are."*

## 1. What "remove it all" deletes

| Where | What goes |
|---|---|
| `src/world/trackDef.ts` | the current `METROPOL` def (spline loop, elevAmp 1.2, wet surfaces, vegInnerLat 90) → replaced by the new flat grid def |
| `src/world/metropolProps.ts` | building rows (lowpoly/towers/backdrop), the crossing-per-chunk hack, the `Road1High` overpass spans, `metropolOverpassAnchors`, `metropolCrossLanes` → replaced (or deleted) by the new kit-road builder |
| `src/main.ts` L713 | `crossTraffic.setLanes(metropol ? …)` wiring (overpasses are gone; the fleet stays dark for metropol) |
| `src/world/zones.ts` L220-222 | metropol zone table entry → minimal flat urban ground (or none) |
| `src/ui/titleScreen.ts` L41 | `'DOWNTOWN CIRCUIT'` tagline → new map's subtitle |
| chunk builder | metropol must skip vegetation, road signs and every dressing layer — "a new map with nothing in it" |

The modular-roads **asset itself stays** (`public/models/props/city/modular-roads/`,
Mexnikt CC-BY-4.0 — licence line must ride the manifest/credits as today).
The building packs (skyscrapers / low-poly / backdrop) are no longer used by
Metro; whether they stay in `public/` for other tracks/edit-mode item
catalog is decided in the build step (edit mode's item catalog may want them).

## 2. Kit geometry — measured (probes, 2026-12-15)

Tools: `tools/probe-modular-roads.mjs`, `tools/probe-modular-ports3.mjs`
(dump: `tools/modular-ports-dump.txt`), `tools/probe-piece-raw.mjs`,
`tools/probe-mesh-prims.mjs`. Raw units are **centimetres** (kit native
scale ×0.01 → metres). Materials: `Road1Surface`, `Road2Surface`.

Common Road1-family cross-section (all ports share it → pieces snap
port-to-port):

- **drive surface**: 10.0 m wide, top at **y = +0.05 m**
- **curbs**: 1.0 m each side, top at **y = +0.15 m** (x = ±5.0..6.0 m)
- **slab bottom**: y = −0.05 m (Road1 straight); curve pieces run deeper
  (Road1_90deg bottom ≈ −0.98 m — it just buries into flat ground)
- **guardrails** (on curbs): x = ±5.0..5.25 m, y = 0.14..1.24 m, inset
  0.1 m from the port faces

Pieces (flat ones usable for a flat map):

| Piece | Footprint | Ports | Notes |
|---|---|---|---|
| `Road1` | 12 × 10 m | 2, at z = ±5 m, facing ±z | straight; guardrails both sides |
| `Road1_90deg` | ≈18.4 × 17.6 m | 2: face z ≈ 11.97 m (road x −7.78..2.22, centre x −2.78) facing z; face x ≈ 9.63 m (road z 18.52..28.52, centre z 23.52) facing x | 90° bend, centreline radius ≈ 12 m; **not** a perfect circular arc (port-centre radii differ ~7%: 12.41 vs 11.56 m) → port-frame matching must be empirical, not analytic |
| `Road1_45deg` | ≈13.9 × 13.4 m | angled ports (y=15 curb lines at 45°) | diagonal streets |
| `Road1Intersection1` | 12 × 30 m main + 2 arm stubs | main ports: z = −50.79 / −20.79 m (12 m wide, x-facing profile); arm ports: x = ±16 m (12 m wide) | 4-way cross; main road runs 30 m along z, arms are 10 m stubs along x; **sloped transition tris at the z = −50.79 end** (y=8 level polys mix y −5..15) → verify the port profile there before relying on it |
| `Road1Intersection2` | 12 × 30 m + 1 arm (x = +16 m) + Sign | 3-way (T) | main ports z ends + one arm port |
| `Road1Intersection3/4` | larger, angled arms | complex interchanges | avoid for a clean grid |
| `Road1Intersection5` | 30 × 30 m plaza | single mesh, no road profile | reject (current loader already does) |
| `Road1High` | 12 × 10 m deck, piers to −8.25 m | elevated | **not usable** on a flat map (rule 2) |
| `Road1_45degDown`, `Road1_180degDown`, `Road2_5degDown` | graded/pitched | — | **not usable** (rule 2: flat) |
| `Road2` | 24 × 20 m (drive 20 m wide, curbs 2 m, y = +0.05/+0.15) | 2, z = ±10 m | wide boulevard straight; beams hang to −9.7 m (viaduct-ish) → check burial before use |
| `Road2Div`, `Road2_5deg`, `Road2_5degDown` | divided/graded variants | — | later, only if flat |

## 3. New map design (proposal)

- **Terrain**: perfectly flat — `terrainAmp: 0`, `elevAmp: 0`, `bankK: 0`,
  `maxBank: 0`. Ground plane at y = 0; kit drive surface rides +0.05 m.
  Rule 2 satisfied everywhere, not just under roads.
- **Nothing else**: no buildings, no vegetation, no signs, no dressing.
  Chunk builder returns road-hidden + flat terrain only. Skirt/ridge stay
  (horizon closure), weather clear, mood per def.
- **Road network**: a city grid built **exclusively** from the flat kit
  pieces above, every joint port-to-port (no gaps — rule 1).
- **Spine**: the racing circuit follows grid streets (rectilinear loop),
  so the existing physics/traffic/race machinery works unchanged. The
  procedural ribbon is hidden for this track (kit pieces are the visible
  road); the car still drives on the flat terrain heightfield colliders.

### Gap-free pitch arithmetic (the constraint that shapes the grid)

With `Intersection1` (main 30 m along its road, arm ports ±16 m from
centre) at every 4-way node and 10 m `Road1` straights between nodes:

- along the **main** road direction: gap = P − 30 must be a multiple of 10
  → P ≡ 0 (mod 10)
- along the **arm** direction: gap = P − 32 must be a multiple of 10
  → P ≡ 2 (mod 10)

Both cannot hold for one P. Options (decide in the build step):

1. **Asymmetric pitch**: P_z = 100 m, P_x = 102 m (gaps 70/70 = 7×10 each)
   — visually near-square, arithmetically exact.
2. **Per-node piece choice**: corners/edges use `Road1_90deg` + `Road2`
   (20 m straights) mixes so both directions land on multiples of 10.
3. **Solver approach (preferred)**: don't hand-pick — write a layout
   solver that walks the grid, greedily fills each street run with the
   piece sequence whose port frames land exactly on the next node's port
   frame, and **verifies every joint** (port centre distance < 1 cm,
   profile widths equal, faces opposing). Gaps become impossible by
   construction + test.

### No-gap verification (auto-test)

- Headless test (puppeteer recipe, `window.__outrun` hooks): enumerate the
  placed kit instances, compute each joint's two port frames, assert
  |Δcentre| < 1 cm and width/profile match; assert zero unpaired ports
  facing the void (except intended dead-ends at map edge, if any).
- Screenshot evidence per grid quadrant (existing `evidence/` convention).
- Drive soak: the circuit lap runs 0 resets / 0 falls on the flat ground.

## 4. Open questions (for the Metro-phase review)

1. Grid size: how many blocks? (proposal: 4×4 blocks ≈ 400×400 m, pitch
   ~100 m — fits the existing r < 1000 m skirt/wall world.)
2. Circuit shape: ring around the whole grid, figure-eight, or one block
   loop? (proposal: outer-ring loop with the inner grid as scenery/
   drivable-open-ground.)
3. Do edge nodes get T-intersections (`Intersection2`) or 90° corners
   (`Road1_90deg`)? (proposal: closed lattice → corners at the 4 ring
   corners, T at street ends if any.)
4. Keep `Road2` boulevard segments for one "main street"? (nice skyline
   beat, but its beams bury −9.7 m — verify on flat ground first.)
5. Should the old crossing/overpass code be deleted outright or kept dark
   for other tracks? (proposal: delete — nothing else uses it.)