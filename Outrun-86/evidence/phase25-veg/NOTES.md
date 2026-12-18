# Phase 25 — Vegetation: library-model replacement

Operator brief: replace the procedural tree/shrub/grass scatter shapes (and the
pine/snowpine/shrub/palm prop GLBs) with real models trimmed from the
operator's library at `C:\git\Assets\models`, wired into the existing
instanced scatter within the strict payload/tri/draw budgets.

All six tracks' scattered species now render from library GLBs; every variant
stays instanced; `rock.glb` and `cactus.glb` kept untouched.

## Two-path architecture

The game has two independent vegetation consumers, so the phase ships two
GLB families out of one offline pipeline (`tools/prepare-veg-models.mjs`):

1. **Prop path** (flat vertex-coloured, `propAssets.ts` `loadOne` contract):
   `pine.glb`, `snow-pine.glb`, `shrub.glb`, `palm.glb`, `grass.glb`.
   Consumers (`props.ts`, `nordicProps.ts`, `bayProps.ts`, `desertProps.ts`)
   keep their existing `getProp()` calls; the new files satisfy the same
   contracts. Material names carry the `tintFor` keywords
   (`Brown_Trunk`, `Green_Clusters`, `Snow_Crown`, `Bush`, `PalmTrunk`,
   `Green_Frond`, `Green_Grass`) so the existing flat-colour tint bakes apply
   unchanged. `bayProps.ts` consumes `getProp('grass')` with a procedural
   fallback — the new `grass` entry slots straight in.
2. **vegBank path** (textured, `src/world/vegBank.ts`): `veg-bank.glb`, one
   named node per scatter variant, consumed by `vegetation.ts` bank-first
   with a per-slot procedural fallback (never-throws, same discipline as
   `glbCars.loadCarBank`). The bank rides `loadWorldProps()` in
   `propAssets.ts`, which `main.ts` awaits before first chunk build — the
   geometry family is session-consistent.

## Chosen assets per slot

Source folders (read-only) under `C:\git\Assets\models`:

| key | source file / folder | licence |
|---|---|---|
| pine | `pine_trees_pack_lowpoly_game_ready_lods.glb` | CC-BY-4.0, LOLIPOP (Sketchfab) |
| fir | `realistic_fir_trees_pack_lods_gameready.glb` | CC-BY-4.0, LOLIPOP (Sketchfab) |
| acer | `maple_trees_pack_lowpoly_game_ready_lods.glb` | CC-BY-4.0, LOLIPOP (Sketchfab) |
| lilac | `lilac_bush_pack_12_vars_lods_game_ready.glb` | CC-BY-4.0, LOLIPOP (Sketchfab) |
| palm | `sketchfab-low-poly-coconut-palm/low_poly_coconut_palm_tree_3d_model_free.glb` | CC-BY-4.0, iGauravRajput (Sketchfab) |
| grass | `grass_medium_01/` (`asset.json` record) | CC0-1.0, Poly Haven |

Scatter variants (`veg-bank.glb`, 15 nodes, slot order 1:1 with
`treeModels.TREE_VARIANT_COUNTS`, conifer `[4,3]` / broadleaf `[3,3]`):

| node | source variant | tris | normalised height (m) |
|---|---|---|---|
| veg_conifer0 | pine · `Pine_small_2_LOD2` | 213 | 10.0 |
| veg_conifer1 | pine · `Pine_medium_3_LOD2` | 225 | 10.1 |
| veg_conifer2 | pine · `Pine_big_1_LOD2` | 226 | 9.77 |
| veg_conifer_dead | pine · `Pine_small_1_LOD2_Bark` | 51 | 8.8 |
| veg_coniferL1_0 | fir · `Christmas tree_7_LOD2` | 41 | 8.75 |
| veg_coniferL1_1 | pine · `Pine_sapling_2_LOD2` | 39 | 8.75 |
| veg_coniferL1_2 | fir · `Christmas tree_9_LOD2` | 39 | 7.58 |
| veg_broad0 | acer · `Acer_small_1_LOD2` | 262 | 8.83 |
| veg_broad1 | acer · `Acer_small_2_LOD2` | 261 | 9.03 |
| veg_broad2 | acer · `Acer_small_3_LOD2` | 262 | 9.65 |
| veg_broadL1_0 | acer · `Acer_Sapling_1_LOD2` | 44 | 7.69 |
| veg_broadL1_1 | acer · `Acer_Sapling_2_LOD2` | 44 | 8.32 |
| veg_broadL1_2 | acer · `Acer_Sapling_3_LOD2` | 40 | 7.44 |
| veg_bush | lilac · `Lilac_small_bush_2_LOD2` | 104 | 0.8 |
| veg_grass | grass · `tiny_b` tuft | 22 | 0.95 |

Prop files (flat-colour path):

| file | source | tris | bytes |
|---|---|---|---|
| pine.glb | pine · `Pine_small_2_LOD2` | 358 | 20 kB |
| snow-pine.glb | fir · `Christmas tree_4_LOD2` | 658 | 28 kB |
| shrub.glb | lilac · `Lilac_small_bush_3_LOD2` | 87 | 6 kB |
| palm.glb | coconut palm (whole, component-selected) | 935 | 39 kB |
| grass.glb | grass · `tiny_b` tuft | 20 | 2 kB |

`veg-bank.glb`: 1,671,428 B (1,632 kB) — 9 materials (bark ×4, cards ×4,
grass ×1), 9 embedded textures (1 sampler), every primitive carries
POSITION/NORMAL/TEXCOORD_0. **Total added public/ bytes: 1.69 MB**
(budget ≤ 10 MB for the phase; game payload 34.30 MB of 150 MB).

## Offline processing (tools/prepare-veg-models.mjs)

- **Solid parts** (trunks/skeletons): meshoptimizer quadric decimation to the
  per-part tri targets in the selection table.
- **Card geometry** (needle clusters / brunches / leaf clusters / grass
  blades): connected-component selection (union-find, greedy largest first)
  then light decimate + vertex compaction — dead vertices never ship. The
  ~12.9k-tri palm plateaus under any quadric target (~5.6k), so component
  selection is the tool there; trunk/frond split by centroid radius so the
  `PalmTrunk`/`Green_Frond` tint bakes land correctly.
- **Height/grounding normalisation**: every variant scaled to the exact
  procedural envelope (table above), grounded at y=0, x/z centred on the
  trunk axis — `placeOne`'s size distribution is untouched.
- **Textures**: downscaled to 512 (JPEG q78 for opaque bark, PNG where alpha
  is carried). Poly Haven grass glTF wires only the diff JPEG as base colour
  (the alpha PNG is auxiliary, unreferenced) → the black background is
  matte-keyed to alpha offline (dark-fraction probe > 10%); visual check in
  the bay/highland shots shows no holes or black corners.
- **Lilac hue shift**: the zone tint multiplies albedo green, so the pack's
  purple flowers read as dead spots — flower hues rotated to leaf green
  offline (162,081 px on the Brunches texture). Same asset, licence
  unchanged.
- **r187 tint contract**: bank materials use `vertexColors:false`;
  `instanceColor` still tints the map albedo because r187's fragment prefix
  defines `USE_COLOR` for `instancingColor` even without vertex colors
  (`WebGLProgram.js` prefixFragment; house precedent `highlandProps.ts`).
  Wind sway duplicates `vegetation.ts`'s injection against the bank's own
  `vegWindTime` uniform (`updateWind` ticks both clocks; zero per-frame
  allocations). Shared geometries/materials carry `userData.shared = true`.

## License provenance

Every source is record-backed (GLB `extras` authorship or `asset.json`); no
fabricated licences and no unknown-license fallbacks were needed. Exact
strings, Sketchfab URLs and per-entry processing notes live in
`public/manifest.json` (six phase-25 entries). Removals from the ledger:
three stale BlendSwap entries superseded by these assets — 13225 (NielsB
pine/snow), 10856 (OliverMH bushes), 32410 (ermixox date palm).

## Draw-call + payload impact

- Vegetation stays a handful of instanced draws per chunk. Worst chunk:
  ~24 → ~31 draws (bush 1→2; conifer LOD1 3×1→3×2; broadleaf LOD1 3×1→3×2)
  against the 2000 whole-game cap. 9 shared bank materials total.
- GLTFLoader emits one Mesh per glTF primitive; `vegBank.ts` merges each
  variant's primitives into ONE grouped geometry + material array (the
  `treeModels` LOD0 contract). Single-primitive variants (dead spike, grass
  tuft) stay bare-material — the r187 groupless-material-array trap.
- Payload: +1.69 MB public bytes (see above).

## Evidence screenshots

Captured by `tools/shoot-veg-evidence.mjs` (headless Edge, SwiftShader WebGL,
1280×720; real `loadTrack` → `quickRace` flow, throttle held). Note: software
GL runs the sim at ~7.5% real-time, so shots land on the grid/start countdown
overlay — the scatter along the road is the subject.

- `drive-nordic.jpg` — conifer-heavy: pine/fir LOD0+LOD1 forest, bark trunks
  + needle-card canopies, snow-capped fir props left. No visual regression.
- `drive-bay.jpg` — broadleaf/palm: coconut-palm props (trunk + frond split
  correct), acer scatter, keyed grass; bank materials acer/lilac/grass live
  (bay carries no conifer species by design).
- `drive-city.jpg` — broadleaf: acer variants lining the wet street.
- `drive-highland.jpg` — mixed conifer/broadleaf scatter.

Live-scene diagnostics per track: all 9 bank materials present where the
species mix allows (75 veg instanced meshes on nordic, 48 bay, 90 city, 90
highland); only pre-existing favicon.ico 404 in console.

The FAR impostor tier stays procedural by design (impostors are billboard
art, not scatter geometry).

## Gates

- `npx tsc --noEmit` → exit 0 on the final run. Mid-phase the tree briefly
  carried two errors in `src/main.ts` / `src/ui/titleScreen.ts` from a
  concurrent in-flight Phase-24 title-screen rewrite — files outside phase-25
  scope, not touched; the author's follow-up edit cleared them.
- `npm run build` → exit 0 (only the house chunk-size warning).
  `tools/payloadAudit.mjs` on the fresh dist: 32 files · 35.92 MB · 150 MB
  budget · GREEN — `veg-bank.glb` (1,632 kB) is in the top eight, i.e. the
  bank ships.