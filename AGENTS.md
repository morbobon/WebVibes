# AGENTS.md

## Rules

Every folder in this repo is a subproject, and every subproject must include:

1. **A subsection description** — a short, engaging description of what it is.
2. **A reproduction prompt** — the prompt that recreates the subproject from scratch.
3. **A screenshot** — an image of the subproject running.

When adding a subproject, also add a card for it to the root `index.html`
(linking to the subfolder's main HTML file, using its main screenshot).

Gitignored infrastructure folders are exempt: `.assets/` is the local asset
cache for downloaded binaries (3D models, textures, ...) - too large for git
history, and not a subproject, so it needs no description, prompt, or
screenshot.