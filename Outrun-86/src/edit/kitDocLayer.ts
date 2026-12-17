// src/edit/kitDocLayer.ts — D8: the hybrid doc layer.
//
// Renders the map doc's D8 blocks into the world: the placed modular kit
// pieces (kitPieces) and the procedural crosses (crossings). The layer is
// doc-driven and mode-agnostic — main feeds it the session doc in edit and
// the applied world doc in title/race (the D6 discipline: the doc is the
// world's source of truth), and the root's visibility follows the census
// exactly like itemLayer's (hidden when the applied doc carries nothing).
//
// Resource discipline mirrors kitRoads/kitPlace: straights are template
// clones sharing geometry + materials (NEVER disposed here); corners are
// buildCornerStandalone bands that own their extruded geometry (disposed on
// every rebuild — the kitRoads attach/detach rule). The cross strips share
// one layer-owned plane geometry + material for the layer's whole life.
//
// View registry (D9): the root carries the 'kit-roads' viewTag, so the VIEW
// section's Kit-roads toggle and layerCensus cover the hybrid pieces like
// the metro kit network. main's restoreView runs BEFORE applyWorldDoc on
// every mode boundary, so the doc-conditional visibility always lands last.
import * as THREE from 'three';
import { getMetropolTemplates } from '../world/metropolProps';
import { buildCornerStandalone } from '../world/kitRoads';
import type { KitPiece, Crossing } from '../world/roadCrossings';

/** Cross marker: two strips (one per crossing road) laid over the junction.
 *  16 m spans both road beds at typical widths; 6 m reads as the merge band. */
const CROSS_LEN = 16;
const CROSS_W = 6;
/** Lift above the terrain height so the marker never z-fights the ground. */
const CROSS_LIFT = 0.06;

export interface KitDocProbe {
  pieces: number;
  crosses: number;
  visible: boolean;
}

export class KitDocLayer {
  /** The layer root — added to the scene once (the census handle). */
  readonly root: THREE.Group;
  private pieceCount = 0;
  private crossCount = 0;
  private readonly crossGeo: THREE.PlaneGeometry;
  private readonly crossMat: THREE.MeshLambertMaterial;

  constructor(scene: THREE.Scene) {
    this.root = new THREE.Group();
    this.root.name = 'kit-doc';
    this.root.userData.viewTag = 'kit-roads'; // D9: rides the Kit-roads toggle
    this.crossGeo = new THREE.PlaneGeometry(CROSS_W, CROSS_LEN);
    this.crossGeo.rotateX(-Math.PI / 2); // lay flat: long axis along local z
    this.crossMat = new THREE.MeshLambertMaterial({ color: 0x2f2f35 });
    scene.add(this.root);
  }

  /** Rebuild from the doc's D8 blocks. heightAt seats each piece/cross on
   *  the terrain (the itemLayer snapTerrain convention — nearest-sample
   *  lateral through main's terrainHeightsAt). Pieces the kit templates
   *  cannot build (boot degrade) are skipped, never guessed. */
  setDoc(
    pieces: KitPiece[], crosses: Crossing[],
    heightAt: (x: number, z: number) => number,
  ): void {
    // Teardown: corner bands own their geometry (kitRoads detach rule);
    // straight clones + cross strips share resources and are never disposed.
    for (const child of [...this.root.children]) {
      child.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && m.name.startsWith('kit-corner') && !m.geometry.userData.shared) {
          m.geometry.dispose();
        }
      });
      this.root.remove(child);
    }
    this.pieceCount = 0;
    this.crossCount = 0;
    const t = getMetropolTemplates()?.kit ?? null;
    if (t?.straight) {
      for (const p of pieces) {
        let obj: THREE.Object3D | null = null;
        if (p.kind === 'straight') {
          obj = t.straight.group.clone(); // shares geometry + materials
          obj.name = 'kit-doc-straight';
        } else {
          obj = buildCornerStandalone(Math.max(0, Math.min(3, Math.round(p.k))));
          if (obj) obj.name = 'kit-doc-corner';
        }
        if (!obj) continue;
        obj.position.set(p.x, heightAt(p.x, p.z), p.z);
        obj.rotation.y = (p.yawDeg * Math.PI) / 180;
        this.root.add(obj);
        this.pieceCount++;
      }
    }
    for (const c of crosses) {
      const g = new THREE.Group();
      g.name = 'kit-doc-cross';
      // One strip per crossing road: the kit piece's orientation + the
      // perpendicular (the spine road's local heading at the junction).
      for (const off of [0, 90]) {
        const strip = new THREE.Mesh(this.crossGeo, this.crossMat);
        strip.name = 'kit-doc-cross-strip';
        strip.rotation.y = ((c.rotDeg + off) * Math.PI) / 180;
        g.add(strip);
      }
      g.position.set(c.x, heightAt(c.x, c.z) + CROSS_LIFT, c.z);
      this.root.add(g);
      this.crossCount++;
    }
    // D6 visibility: the layer renders exactly what the doc carries.
    this.root.visible = this.pieceCount > 0 || this.crossCount > 0;
  }

  /** Census probe (the test/ledger surface — mirrors kitPlaceProbe's shape). */
  probe(): KitDocProbe {
    return { pieces: this.pieceCount, crosses: this.crossCount, visible: this.root.visible };
  }
}