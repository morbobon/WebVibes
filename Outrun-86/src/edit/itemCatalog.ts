// src/edit/itemCatalog.ts — the placeable-item catalog (build plan S5; plan
// §3.6 CatalogTemplate + per-source adapters, §3.8 catalog contents, §8
// readiness contract). Descriptors only — build() creates the Object3D on
// demand; the dropdown UI lands with S6.
//
// §3.8 HONESTY RULE: the dropdown lists exactly what the loaders produce —
// a bank that never arrived simply contributes no entries (propAssets.ts
// L23-24 house rule: missing files stay procedural and never 404). Roads =
// crossings + Road1High deck (metropolProps loadCrossings/loadDeck) + the
// Metro-rebuild kit pieces (M2: roads:straight_0 = the kit Road1 template,
// roads:corner_0 = the procedural corner infill — kitRoads.ts; the kit
// elbow inventory is broken, plan §0 decision 3).
//
// Adapters read module caches LAZILY per entries() call (§8: "whatever
// resolved by call time") — descriptor construction is cheap (n < 60) and
// late-arriving banks simply show up on the next call.
import * as THREE from 'three';
import { getProp, hasProp, type PropKind } from '../world/propAssets';
import { getMetropolTemplates } from '../world/metropolProps';
import { getStripTemplates } from '../world/stripProps';
import { buildCornerStandalone } from '../world/kitRoads';
import { CORNER_P, CORNER_W } from '../world/metroLayout';

export interface CatalogTemplate {
  id: string;          // `<category-ish>:<piece>`, e.g. 'veg:pine', 'city:tower_3'
  label: string;       // dropdown text
  category: string;    // grouping header text
  build(): THREE.Object3D;
  footprint: number;   // m — rejection-sampling circle radius (S7)
  /** §3.7: settings rows render only when a schema exists — none in v1. */
  settingsSchema?: Record<string, unknown>;
}

/** §3.6 nature kinds (propAssets.ts L14-15): NO broadleaf (R1-10). */
const NATURE: [PropKind, string][] = [
  ['pine', 'Pine'], ['snowpine', 'Snow pine'], ['rock', 'Rock'], ['shrub', 'Shrub'],
  ['cactus', 'Cactus'], ['grass', 'Grass'], ['palm', 'Palm'],
];

const SIGNAL_LABELS = [
  'Traffic signal (off)', 'Traffic signal (red)', 'Traffic signal (green)',
  'Traffic signal (amber)',
];

/** Expansion plan S13 (D4): the per-type collider defaults — buildings,
 *  big trees, rocks, poles, rails ON; small litter OFF. Roads are drive
 *  surfaces: a body would wall the deck off from the player, so placed road
 *  pieces default OFF (documented deviation — v1 road items are dressing;
 *  S19's road editor owns drivable surfaces). Unknown ids fail CLOSED: no
 *  body until the catalog says otherwise. Prefix rules, so late-arriving
 *  banks (entries() is lazy) inherit defaults without template changes. */
export function colliderDefault(catalogId: string): boolean {
  if (catalogId.startsWith('veg:')) {
    // Big trees + rocks are solid; shrub/cactus/grass read as litter.
    return /^veg:(pine|snowpine|palm|rock)$/.test(catalogId);
  }
  if (catalogId.startsWith('city:') || catalogId.startsWith('strip:')) {
    return true; // buildings + warehouse/construction + signal poles
  }
  return false; // roads: + anything unknown
}

const sphereRadius = (geo: THREE.BufferGeometry): number => {
  if (!geo.boundingSphere) geo.computeBoundingSphere();
  return geo.boundingSphere?.radius ?? 1;
};

/** Structural building-template shape (metropolProps.BuildingTemplate and
 *  stripProps.BuildingTemplate are structurally identical here). */
interface TemplateLike {
  group: THREE.Group;
  halfW: number;
  halfD: number;
}

const templateEntry = (
  id: string, label: string, category: string, t: TemplateLike,
): CatalogTemplate => ({
  id, label, category,
  // clone(true) shares the template's geo/mat (userData.shared house rule —
  // chunk teardown never disposes them; items must not either).
  build: () => t.group.clone(true),
  footprint: Math.max(t.halfW, t.halfD),
});

export class ItemCatalog {
  private readonly t0 = performance.now();

  /** §8 readiness: the known-fast prop-bank subset (pine/rock/shrub — they
   *  ride the boot asset race, resolved before the title gate) OR 15 s
   *  elapsed — banks never block the editor. */
  ready(): boolean {
    if (hasProp('pine') && hasProp('rock') && hasProp('shrub')) return true;
    return performance.now() - this.t0 >= 15_000;
  }

  /** Whatever resolved by call time (§8). Ids unique by construction: each
   *  adapter owns its own id namespace. */
  entries(): CatalogTemplate[] {
    const out: CatalogTemplate[] = [];

    // ── Nature: shared geo+mat per kind (house rule: clones share them).
    for (const [kind, label] of NATURE) {
      if (!hasProp(kind)) continue; // missing file: procedural fallback, no entry
      const prop = getProp(kind);
      if (!prop) continue;
      const { geo, mat } = prop;
      out.push({
        id: `veg:${kind}`, label, category: 'Nature',
        footprint: sphereRadius(geo),
        build: () => new THREE.Mesh(geo, mat),
      });
    }

    // ── City + Roads: the metropol pack (one loader, two categories).
    const met = getMetropolTemplates();
    if (met) {
      met.lowpoly.forEach((t, i) =>
        out.push(templateEntry(`city:lowpoly_${i}`, `Mid-rise ${i + 1}`, 'City', t)));
      met.towers.forEach((t, i) =>
        out.push(templateEntry(`city:tower_${i}`, `Tower ${i + 1}`, 'City', t)));
      met.backdrop.forEach((t, i) =>
        out.push(templateEntry(`city:backdrop_${i}`, `Backdrop ${i + 1}`, 'City', t)));
      met.crossings.forEach((t, i) =>
        out.push(templateEntry(`roads:crossing_${i}`, `Road crossing ${i + 1}`, 'Roads', t)));
      if (met.deck) out.push(templateEntry('roads:deck', 'Road deck (Road1High)', 'Roads', met.deck));
      // Metro rebuild M2: the kit-road pieces (placeable in the editor).
      if (met.kit?.straight) {
        out.push(templateEntry('roads:straight_0', 'Road straight (kit)', 'Roads', met.kit.straight));
        out.push({
          id: 'roads:corner_0', label: 'Road corner (kit infill)', category: 'Roads',
          // corner reach from its ref: p + drive half-width + curb margin.
          footprint: CORNER_P + CORNER_W,
          build: () => buildCornerStandalone(0) ?? new THREE.Group(),
        });
      }
    }

    // ── Strip: the drag-strip pack. Buildings + signal heads. The signal's
    // merged hardware rim is strip-builder dressing (module-private material);
    // the catalog item represents the head housing + lit lens — if S6 evidence
    // wants rim fidelity, a material accessor lands then (plan §3.8 honesty
    // rule cuts both ways: don't promise what the accessor doesn't hand over).
    const strip = getStripTemplates();
    if (strip) {
      strip.concrete.forEach((t, i) =>
        out.push(templateEntry(`strip:concrete_${i}`, `Concrete building ${i + 1}`, 'Strip', t)));
      if (strip.warehouse) {
        out.push(templateEntry('strip:warehouse_0', 'Warehouse', 'Strip', strip.warehouse));
      }
      if (strip.construction) {
        out.push(templateEntry('strip:construction_0', 'Construction site', 'Strip', strip.construction));
      }
      strip.signals.forEach((s, i) => {
        if (!s) return; // partial loads keep whatever arrived
        out.push({
          id: `strip:signal_${i}`,
          label: SIGNAL_LABELS[i] ?? `Traffic signal ${i}`,
          category: 'Strip',
          // §3.6 footprint = horizontal radius: the head's bounding sphere
          // (derived, not a magic number — S5 review NIT 1). The pole is
          // dressing, not the item.
          footprint: sphereRadius(s.housing),
          build: () => {
            const g = new THREE.Group();
            g.add(new THREE.Mesh(s.housing, s.housingMat));
            if (s.onLens) g.add(new THREE.Mesh(s.onLens.geo, s.onLens.mat));
            return g;
          },
        });
      });
    }

    return out;
  }
}