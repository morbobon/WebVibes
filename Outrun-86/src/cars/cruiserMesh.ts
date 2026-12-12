import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Shared police-cruiser look (TDD §3.7 title props + §5.2 pursuit units):
// one mesh builder and ONE pair of strobe materials, so every lightbar on
// screen flips on the same shared phase (§5.2).
//
// Realism pass (CARS batch) — the hero's material language at lower cost:
//   • paint: MeshPhysicalMaterial clearcoat 0.9 over metallic base (cheap —
//     ≤6 rival/police units on screen), envMapIntensity 1.0 for the PMREM sky.
//   • glass band around the cabin upper half: dark tint, opacity 0.55, NO
//     transmission pass.
//   • tyres: rubber (roughness 0.95); rims: one merged metallic disc mesh per
//     cruiser (4 face discs baked at the wheel positions — static units, no
//     per-wheel animation to preserve).
//   • everything module-level and flagged userData.shared: titleScreen.ts and
//     ai/police.ts never dispose cruiser meshes/materials.
//
// DRAW-CALL TABLE (per cruiser): body 1 + cabin 1 + glass band 1 + lightbar
// 1 + strobe lamps 2 + tyres 4 + merged rims 1 = 11 (was 9, +2).
// ≤6 units on screen → ≤ +12 scene-wide.
export interface CruiserMats {
  red: THREE.MeshStandardMaterial;
  blue: THREE.MeshStandardMaterial;
}

export function createCruiserMats(): CruiserMats {
  return {
    red: new THREE.MeshStandardMaterial({ color: 0x330008, emissive: 0xff2244, emissiveIntensity: 2 }),
    blue: new THREE.MeshStandardMaterial({ color: 0x081033, emissive: 0x2255ff, emissiveIntensity: 2 }),
  };
}

/** Week 11 accessibility (§7 W11): swap the strobe hues for a CVD-safe pair
 *  (orange / cyan instead of red / blue). Same materials, same phase — only
 *  the hues move, so the strobe rhythm stays identical. */
export function applyStrobePalette(mats: CruiserMats, colorblind: boolean): void {
  if (colorblind) {
    mats.red.emissive.setHex(0xff8800);
    mats.red.color.setHex(0x331a00);
    mats.blue.emissive.setHex(0x00ddff);
    mats.blue.color.setHex(0x00332a);
  } else {
    mats.red.emissive.setHex(0xff2244);
    mats.red.color.setHex(0x330008);
    mats.blue.emissive.setHex(0x2255ff);
    mats.blue.color.setHex(0x081033);
  }
}

// Wheel positions shared by the tyre loop and the merged rim geometry.
const WHEEL_SPOTS: ReadonlyArray<readonly [number, number]> = [
  [-0.85, -1.4], [0.85, -1.4], [-0.85, 1.4], [0.85, 1.4],
];

const BODY_MAT = new THREE.MeshPhysicalMaterial({
  color: 0x1c2230, metalness: 0.6, roughness: 0.35,
  clearcoat: 0.9, clearcoatRoughness: 0.12, envMapIntensity: 1.0,
});
const DARK_MAT = new THREE.MeshStandardMaterial({ color: 0x0c0f16, metalness: 0.2, roughness: 0.85 });
const TYRE_MAT = new THREE.MeshStandardMaterial({ color: 0x0e0f12, metalness: 0, roughness: 0.95 });
const RIM_MAT = new THREE.MeshStandardMaterial({ color: 0x84898f, metalness: 0.95, roughness: 0.24, envMapIntensity: 1.1 });
const GLASS_MAT = new THREE.MeshPhysicalMaterial({
  color: 0x101826, metalness: 0, roughness: 0.08,
  transparent: true, opacity: 0.55, envMapIntensity: 1.1,
});
for (const m of [BODY_MAT, DARK_MAT, TYRE_MAT, RIM_MAT, GLASS_MAT]) m.userData.shared = true;

const BODY_GEO = new THREE.BoxGeometry(1.9, 0.55, 4.6);
const CABIN_GEO = new THREE.BoxGeometry(1.6, 0.45, 2.2);
const BAR_GEO = new THREE.BoxGeometry(1.3, 0.1, 0.34);
const LAMP_GEO = new THREE.BoxGeometry(0.55, 0.16, 0.36);
const TYRE_GEO = new THREE.CylinderGeometry(0.34, 0.34, 0.26, 12).rotateZ(Math.PI / 2);
// Glass band: wraps the cabin's upper half, a hair proud of it (no z-fight).
const BAND_GEO = new THREE.BoxGeometry(1.64, 0.26, 2.24);
// Rims: one disc per wheel position, merged into a single static mesh.
const RIM_GEO = (() => {
  const discs: THREE.BufferGeometry[] = [];
  for (const [x, z] of WHEEL_SPOTS) {
    discs.push(
      new THREE.CylinderGeometry(0.2, 0.2, 0.28, 10).rotateZ(Math.PI / 2).translate(x, 0.34, z),
    );
  }
  return mergeGeometries(discs, false)!;
})();
for (const g of [BODY_GEO, CABIN_GEO, BAR_GEO, LAMP_GEO, TYRE_GEO, BAND_GEO, RIM_GEO]) {
  g.userData.shared = true;
}

/** Cruiser facing local −Z; lightbar halves driven by the shared strobe mats. */
export function buildCruiserMesh(mats: CruiserMats): THREE.Group {
  const group = new THREE.Group();
  const body = new THREE.Mesh(BODY_GEO, BODY_MAT);
  body.position.y = 0.575;
  body.castShadow = true;
  const cabin = new THREE.Mesh(CABIN_GEO, DARK_MAT);
  cabin.position.set(0, 1.05, 0.2);
  const band = new THREE.Mesh(BAND_GEO, GLASS_MAT);
  band.position.set(0, 1.15, 0.2);
  const bar = new THREE.Mesh(BAR_GEO, DARK_MAT);
  bar.position.set(0, 1.32, 0.2);
  const rl = new THREE.Mesh(LAMP_GEO, mats.red); rl.position.set(-0.34, 1.34, 0.2);
  const bl = new THREE.Mesh(LAMP_GEO, mats.blue); bl.position.set(0.34, 1.34, 0.2);
  for (const [x, z] of WHEEL_SPOTS) {
    const w = new THREE.Mesh(TYRE_GEO, TYRE_MAT);
    w.position.set(x, 0.34, z);
    group.add(w);
  }
  group.add(new THREE.Mesh(RIM_GEO, RIM_MAT));
  group.add(body, cabin, band, bar, rl, bl);
  return group;
}
