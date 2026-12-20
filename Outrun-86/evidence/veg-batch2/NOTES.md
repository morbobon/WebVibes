# Veg batch 2 (2026-12-20) — blob-trees: assets verified + late-arrival guard

Operator brief: "replace these ugly blob-trees with assets."

## What was verified

The scatter has resolved from library assets since phase 25 (veg-bank.glb,
trimmed by tools/prepare-veg-models.mjs). This batch re-verified the chain end
to end on the current build:

- GLB census (node script over the file's JSON chunk): 20 variant nodes
  (conifer 4+3, broadleaf 6+3, bush ×2, grass), 18 materials, 18 images —
  every material carries a baseColorTexture, so no flat-colour fallbacks.
- Live scene census (`tools/shot-veg.mjs`, ULTRA, highland): all 18 veg
  material names present on the instanced meshes — the bank loaded and every
  slot resolved to library geometry (drive-highland.jpg).
- Boot order: loadWorldProps (which piggybacks loadVegBank) is awaited before
  the first chunk build, capped at 3.5 s.

## The gap that remained (and the fix)

The 3.5 s boot cap can time out BEFORE a slow CDN lands veg-bank.glb: chunks
built in that window carry the procedural fallback silhouette and stay that
way while resident. `loadVegBank` is now memoised (the same in-flight promise
answers every caller — no second fetch), and main.ts arms a one-shot guard
after the ring exists: if the bank is not ready, its promise re-streams the
ring (disposeAll + 12 updates) the moment it resolves, so every chunk
re-resolves its tree slots from the library. An absent/broken bank still
degrades to the procedural fallback by design (never-throws contract).

## Shots

- drive-highland.jpg — ULTRA chase view at the GO crop: library trees
  (trunks + alpha leaf cards) on both shoulders.
- drive-nordic.jpg / title.jpg — fade-dip timing raced the screenshot; black
  frames, kept only as a record that the shot rig (not the game) blinked.
