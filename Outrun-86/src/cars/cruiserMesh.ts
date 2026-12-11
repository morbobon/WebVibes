import * as THREE from 'three';

// Shared police-cruiser look (TDD §3.7 title props + §5.2 pursuit units):
// one mesh builder and ONE pair of strobe materials, so every lightbar on
// screen flips on the same shared phase (§5.2).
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

const BODY_MAT = new THREE.MeshStandardMaterial({ color: 0x1c2230, metalness: 0.4, roughness: 0.5 });
const DARK_MAT = new THREE.MeshStandardMaterial({ color: 0x0c0f16, metalness: 0.2, roughness: 0.85 });
const BODY_GEO = new THREE.BoxGeometry(1.9, 0.55, 4.6);
const CABIN_GEO = new THREE.BoxGeometry(1.6, 0.45, 2.2);
const BAR_GEO = new THREE.BoxGeometry(1.3, 0.1, 0.34);
const LAMP_GEO = new THREE.BoxGeometry(0.55, 0.16, 0.36);
const WHEEL_GEO = new THREE.CylinderGeometry(0.34, 0.34, 0.26, 12).rotateZ(Math.PI / 2);

/** Cruiser facing local −Z; lightbar halves driven by the shared strobe mats. */
export function buildCruiserMesh(mats: CruiserMats): THREE.Group {
  const group = new THREE.Group();
  const body = new THREE.Mesh(BODY_GEO, BODY_MAT);
  body.position.y = 0.575;
  body.castShadow = true;
  const cabin = new THREE.Mesh(CABIN_GEO, DARK_MAT);
  cabin.position.set(0, 1.05, 0.2);
  const bar = new THREE.Mesh(BAR_GEO, DARK_MAT);
  bar.position.set(0, 1.32, 0.2);
  const rl = new THREE.Mesh(LAMP_GEO, mats.red); rl.position.set(-0.34, 1.34, 0.2);
  const bl = new THREE.Mesh(LAMP_GEO, mats.blue); bl.position.set(0.34, 1.34, 0.2);
  for (const [x, z] of [[-0.85, -1.4], [0.85, -1.4], [-0.85, 1.4], [0.85, 1.4]] as const) {
    const w = new THREE.Mesh(WHEEL_GEO, DARK_MAT);
    w.position.set(x, 0.34, z);
    group.add(w);
  }
  group.add(body, cabin, bar, rl, bl);
  return group;
}