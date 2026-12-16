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

export function setLayerVisible(scene: THREE.Scene, id: string, on: boolean): void {
  for (const root of layerRoots(scene, id)) root.visible = on;
}

/** Re-show every layer (root flags only — descendants keep their own).
 *  `skip` leaves one layer alone (exit path: itemLayer owns edit-items). */
export function setAllLayersVisible(scene: THREE.Scene, skip?: string): void {
  for (const def of VIEW_LAYERS) {
    if (def.id === skip) continue;
    setLayerVisible(scene, def.id, true);
  }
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