// S22 (expansion plan D9): the scene-visibility registry — a name → toggle
// list the VIEW section renders without UI rework. Two sources per layer:
// build-time `userData.viewTag` on the piece's root (terrain strips, sky
// dome/addon/cloud shelf, haze bands, skirt pair, ridge ring) and the
// `.name` of groups that already carried one (chunk-props, road-ribbon,
// road-signs, kit-roads, vegetation, edit-items). Toggling flips the ROOT's
// .visible — descendants keep their own flags, so the census walks ancestors
// for the effective state. Toggles are editor-only: main re-shows every
// layer on the way out of edit (edit-items excluded there — itemLayer owns
// that root and its exit hides it, §3.17).
import * as THREE from 'three';

export interface ViewLayerDef { id: string; label: string; }

/** Registry order = UI order. The ids ARE the registry keys (D9). */
export const VIEW_LAYERS: ViewLayerDef[] = [
  { id: 'terrain', label: 'Terrain' },
  { id: 'road-ribbon', label: 'Road ribbon' },
  { id: 'kit-roads', label: 'Kit roads' },
  { id: 'chunk-props', label: 'Chunk props' },
  { id: 'road-signs', label: 'Road signs' },
  { id: 'vegetation', label: 'Vegetation' },
  { id: 'edit-items', label: 'Placed items' },
  { id: 'sky', label: 'Sky' },
  { id: 'haze', label: 'Haze bands' },
  { id: 'skirt', label: 'Ground skirt' },
  { id: 'ridge', label: 'Ridge impostors' },
];

/** Layers whose root is an existing `.name` (D9: name fallback for the
 *  groups that already carried one). */
const NAMED = new Set([
  'chunk-props', 'road-ribbon', 'road-signs', 'kit-roads', 'vegetation', 'edit-items',
]);

const matches = (o: THREE.Object3D, id: string): boolean =>
  o.userData.viewTag === id || (NAMED.has(id) && o.name === id);

/** Every scene node whose tag/name resolves to `id` (the toggle roots). */
export function layerRoots(scene: THREE.Scene, id: string): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  scene.traverse((o) => { if (matches(o, id)) out.push(o); });
  return out;
}

/** S26h (H2): the toggle STATE registry — the operator's "if I disable
 *  everything except terrain and switch between tracks, I still see
 *  buildings/trees": a rebuild (track swap, knob write) mints fresh scene
 *  objects with visible=true and the root flags died with the old world.
 *  The registry remembers the last state per layer; rebuildWorld re-applies
 *  it (applyLayerState). Defaults to true (all layers shown). */
const layerState = new Map<string, boolean>();

export function setLayerVisible(scene: THREE.Scene, id: string, on: boolean): void {
  layerState.set(id, on);
  for (const root of layerRoots(scene, id)) root.visible = on;
}

/** Re-show every layer (root flags only — descendants keep their own) AND
 *  reset the state registry (a fresh edit session starts all-on).
 *  `skip` leaves one layer alone (exit path: itemLayer owns edit-items). */
export function setAllLayersVisible(scene: THREE.Scene, skip?: string): void {
  for (const def of VIEW_LAYERS) {
    if (def.id === skip) continue;
    setLayerVisible(scene, def.id, true);
  }
}

/** S26h (H2): re-apply the registry after a world rebuild — every layer's
 *  roots take the remembered state (all-true when untouched, a no-op for the
 *  title/race worlds that never toggled). */
export function applyLayerState(scene: THREE.Scene): void {
  for (const def of VIEW_LAYERS) {
    setLayerVisible(scene, def.id, layerState.get(def.id) ?? true);
  }
}

/** S26h (H2): the build-time gate — ChunkRing streams chunks IN over the
 *  seconds after any rebuild-time applyLayerState, and a fresh chunk's roots
 *  mint visible=true. Without this the operator's track-switch leak returns
 *  through the late arrivals (step40 caught it: mountains props 9/45, veg
 *  69/310 visible after the switch). OFF is FORCED (the whole point); ON
 *  never overrides — the builder's own flags win (e.g. the kit-road map's
 *  hidden road-ribbon group, main.ts's builder). */
export function gateBuiltLayers(root: THREE.Object3D): void {
  for (const def of VIEW_LAYERS) {
    if (layerState.get(def.id) !== false) continue;
    root.traverse((o) => { if (matches(o, def.id)) o.visible = false; });
  }
}

/** S26h (H2/H3): the registry snapshot — the toolbar's view-mode dropdown
 *  derives All/Terrain/Track/Custom from it, syncViewLayers paints the
 *  checkboxes from it. */
export function layerStates(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const def of VIEW_LAYERS) out[def.id] = layerState.get(def.id) ?? true;
  return out;
}

// ── S26h (H3): the exclusive visibility presets ──────────────────────────────
// "All" = every layer on. "Terrain mode" = ONLY terrain on. "Track mode" =
// ONLY the track's own layers on (ribbon + kit roads + signs — the handles
// ride the ribbon toggle, so Track mode keeps them editable). null ids = all.
export type ViewMode = 'all' | 'terrain' | 'track' | 'custom';
const PRESET_LAYER_IDS: Record<'all' | 'terrain' | 'track', string[] | null> = {
  all: null,
  terrain: ['terrain'],
  track: ['road-ribbon', 'kit-roads', 'road-signs'],
};

/** The preset's layer-id set (null = every layer) — main's applyViewPreset
 *  walks it; layers outside the set go off. */
export function presetLayerIds(m: 'all' | 'terrain' | 'track'): string[] | null {
  return PRESET_LAYER_IDS[m];
}

/** Derive the toolbar dropdown's value from a state snapshot: the preset the
 *  state matches EXACTLY, else 'custom' (the disabled option main selects
 *  programmatically). */
export function viewModeOf(states: Record<string, boolean>): ViewMode {
  for (const m of ['all', 'terrain', 'track'] as const) {
    const ids = PRESET_LAYER_IDS[m];
    const match = VIEW_LAYERS.every(
      (d) => (states[d.id] ?? true) === (ids === null || ids.includes(d.id)));
    if (match) return m;
  }
  return 'custom';
}

/** Per-layer mesh census: total meshes under the layer's roots and how many
 *  are EFFECTIVELY visible (own flag AND every ancestor's — a hidden root
 *  hides its meshes without touching their flags). One ancestor walk per
 *  mesh buckets it into every layer it resolves to. Test/ledger surface. */
export function layerCensus(scene: THREE.Scene): Record<string, { total: number; visible: number }> {
  const out: Record<string, { total: number; visible: number }> = {};
  for (const def of VIEW_LAYERS) out[def.id] = { total: 0, visible: 0 };
  scene.traverse((o) => {
    if (!(o as THREE.Mesh).isMesh) return;
    let vis = true;
    const ids = new Set<string>();
    for (let n: THREE.Object3D | null = o; n; n = n.parent) {
      if (!n.visible) vis = false;
      for (const def of VIEW_LAYERS) if (matches(n, def.id)) ids.add(def.id);
    }
    for (const id of ids) {
      out[id].total += 1;
      if (vis) out[id].visible += 1;
    }
  });
  return out;
}