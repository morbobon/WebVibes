import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { getContactGeometry, makeCarContactMaterial } from '../world/lightPool';

// Contact shadow pool (operator 2026-12-14 round 3): lightPool's shared
// radial kit — the sun shadow-map dies at dusk/night and ungrounded cars
// read as floating. One module-level material for every cruiser.
// Round 4: car-kit texture (slow falloff) — the prop radial's margin was too
// faint to read on lit roads; police share the AI fleets' grounding read.
const CONTACT_MAT = makeCarContactMaterial(0.66);

// Shared police-cruiser look (TDD §3.7 title props + §5.2 pursuit units):
// one mesh builder and ONE pair of strobe materials, so every lightbar on
// screen flips on the same shared phase (§5.2).
//
// Realism pass (CARS batch) — the hero's material language at lower cost:
//   • body: parametric side-profile silhouette (extruded, bevelled edges)
//     instead of the old cardboard boxes — hood slope, raked windshield,
//     deck line, plus merged fender flares + side skirts so the wheel/arch
//     intersection reads as flared arches. Paint: MeshPhysicalMaterial
//     clearcoat 0.9 over metallic base (cheap — ≤6 rival/police units on
//     screen), envMapIntensity 1.0 for the PMREM sky.
//   • glass: dark tinted panels (windshield / backlight / side quads) on the
//     canopy, opacity 0.72 blend, NO transmission pass.
//   • chrome: push bar + grille hint + bumpers in one merged mesh (metalness
//     1.0 / roughness 0.16), the hero's trim language.
//   • tyres: rubber (roughness 0.95) — the four WHEEL_SPOTS tyres merge into
//     ONE static mesh (a uniform cylinder shows no rotation); rims: S25 (D14)
//     FOUR spin meshes at the wheel positions (centred geos, rotation.x =
//     wheelSpin — the "units never animate wheels" era is retired).
//   • head/tail lamps under the bloom house rule (threshold pinned 1.0:
//     white emissiveIntensity 0.85 stays under, coloured 1.05 gives the faint
//     night halo); the strobe pair stays shared + palette-swappable.
//   • everything module-level and flagged userData.shared: titleScreen.ts and
//     ai/police.ts never dispose cruiser meshes/materials.
//
// DRAW-CALL TABLE (per cruiser): body 1 + glass 1 + chrome 1 + lightbar 1 +
// strobe lamps 2 + head 1 + tail 1 + merged tyres 1 + SPIN rims 4 +
// contact disc 1 = 14 (S25/D14: the merged rim mesh split into 4 spin
// meshes, +3 per unit — audit-accepted 2026-12-16 against the 2000 cap:
// city 545 / mountains 544 baseline). ≤6 units → ≤ +18 scene-wide.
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

// ── parametric silhouette (same language as the rival/civvy fleets) ────────
// Side profile in (length, height): front at −x, ground at y=0 (the instance
// origin sits on the ribbon, so the sill floats at clearance height).
const BEVEL = 0.03;
const WIDTH = 1.9;
const PROFILE: readonly (readonly [number, number])[] = [
  [-2.30, 0.30], [-2.24, 0.58], [-1.95, 0.68], [-1.00, 0.80], [-0.35, 1.28],
  [0.65, 1.28], [1.45, 0.98], [2.30, 0.92], [2.30, 0.30],
];
// Glass bands, as (x0,y0,x1,y1) profile segments the slabs follow.
const WS_BAND: readonly [number, number, number, number] = [-1.00, 0.80, -0.35, 1.28];
const RG_BAND: readonly [number, number, number, number] = [0.65, 1.28, 1.40, 1.00];
const SIDE_Z: readonly [number, number] = [-0.88, 0.62];
const BELT_Y = 0.80, ROOF_Y = 1.28;

/** Extruded + bevelled side profile: shape-x → car Z (front −Z), extrude
 *  depth → car X, bevel rounds the side-panel edges. */
function silhouette(pts: readonly (readonly [number, number])[], width: number): THREE.BufferGeometry {
  const shape = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
  const depth = width - 2 * BEVEL;
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: true, bevelThickness: BEVEL, bevelSize: BEVEL, bevelSegments: 2, steps: 1,
  });
  geo.rotateY(-Math.PI / 2);
  geo.translate(width / 2 - BEVEL, 0, 0);
  return geo;
}

/** Thin glass slab laid along a profile segment, pushed `off` along its
 *  outward normal (rotateX tilts the slab's Z onto the segment slope). The
 *  segment is inset at both ends so the slab stops short of the profile
 *  corners — no fin over the roof / cowl edges, the painted corner band reads
 *  as a pillar. */
function slab(w: number, t: number, seg: readonly [number, number, number, number], off: number): THREE.BufferGeometry {
  const [x0, y0, x1, y1] = seg;
  const dz = x1 - x0, dy = y1 - y0;
  const L = Math.hypot(dy, dz);
  const INSET = 0.06;
  const th = Math.atan2(-dy, dz);
  const g = new THREE.BoxGeometry(w, t, L - 2 * INSET).toNonIndexed();
  g.rotateX(th);
  g.translate(0, (y0 + y1) / 2 + Math.cos(th) * off, (x0 + x1) / 2 + Math.sin(th) * off);
  return g;
}

const BODY_MAT = new THREE.MeshPhysicalMaterial({
  color: 0x1c2230, metalness: 0.6, roughness: 0.3,
  clearcoat: 0.9, clearcoatRoughness: 0.1, envMapIntensity: 1.0,
});
const DARK_MAT = new THREE.MeshStandardMaterial({ color: 0x0c0f16, metalness: 0.2, roughness: 0.85 });
const TYRE_MAT = new THREE.MeshStandardMaterial({ color: 0x0e0f12, metalness: 0, roughness: 0.95 });
const RIM_MAT = new THREE.MeshStandardMaterial({ color: 0x84898f, metalness: 0.95, roughness: 0.24, envMapIntensity: 1.1 });
const GLASS_MAT = new THREE.MeshPhysicalMaterial({
  color: 0x0c1220, metalness: 0, roughness: 0.1,
  transparent: true, opacity: 0.72, envMapIntensity: 1.1,
});
const CHROME_MAT = new THREE.MeshStandardMaterial({ color: 0x84898f, metalness: 1.0, roughness: 0.16, envMapIntensity: 1.2 });
// Bloom house rule (threshold pinned 1.0): white lamps ≤0.85 (bright surface,
// no halo), coloured ≤1.1 (faint excess — the night taillight glow).
const HEAD_MAT = new THREE.MeshStandardMaterial({ color: 0x1a2028, metalness: 0.2, roughness: 0.12, emissive: 0xcfe6ff, emissiveIntensity: 0.85 });
const TAIL_MAT = new THREE.MeshStandardMaterial({ color: 0x33060a, metalness: 0.2, roughness: 0.3, emissive: 0xff2233, emissiveIntensity: 1.05 });
for (const m of [BODY_MAT, DARK_MAT, TYRE_MAT, RIM_MAT, GLASS_MAT, CHROME_MAT, HEAD_MAT, TAIL_MAT]) m.userData.shared = true;

// Body: silhouette + flared arches + side skirts, one merged paint mesh.
const BODY_GEO = (() => {
  const parts: THREE.BufferGeometry[] = [silhouette(PROFILE, WIDTH)];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      parts.push(new THREE.BoxGeometry(0.16, 0.46, 1.05).toNonIndexed()
        .translate(sx * (WIDTH / 2 - 0.02), 0.49, sz * 1.4));
    }
    parts.push(new THREE.BoxGeometry(0.10, 0.16, 1.7).toNonIndexed()
      .translate(sx * (WIDTH / 2 - 0.03), 0.22, 0));
  }
  return mergeGeometries(parts, false)!;
})();
// Glass: windshield + backlight slabs + side quads, one merged dark canopy.
const GLASS_GEO = (() => {
  const sideLen = SIDE_Z[1] - SIDE_Z[0];
  const sideH = ROOF_Y - BELT_Y - 0.12;
  return mergeGeometries([
    slab(WIDTH - 0.26, 0.05, WS_BAND, 0.02),
    slab(WIDTH - 0.26, 0.05, RG_BAND, 0.02),
    new THREE.BoxGeometry(0.06, sideH, sideLen).toNonIndexed()
      .translate(-(WIDTH / 2 - 0.02), (BELT_Y + ROOF_Y) / 2 - 0.02, (SIDE_Z[0] + SIDE_Z[1]) / 2),
    new THREE.BoxGeometry(0.06, sideH, sideLen).toNonIndexed()
      .translate(WIDTH / 2 - 0.02, (BELT_Y + ROOF_Y) / 2 - 0.02, (SIDE_Z[0] + SIDE_Z[1]) / 2),
  ], false)!;
})();
// Chrome: push bar + grille hint + bumpers, one merged static mesh.
const CHROME_GEO = (() => {
  const bar = (w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry =>
    new THREE.BoxGeometry(w, h, d).toNonIndexed().translate(x, y, z);
  return mergeGeometries([
    bar(0.07, 0.50, 0.07, -0.55, 0.45, -2.40), bar(0.07, 0.50, 0.07, 0.55, 0.45, -2.40),
    bar(1.24, 0.07, 0.07, 0, 0.66, -2.40),
    bar(1.35, 0.16, 0.10, 0, 0.50, -2.28),
    bar(1.86, 0.24, 0.14, 0, 0.40, -2.30), bar(1.86, 0.24, 0.14, 0, 0.40, 2.30),
  ], false)!;
})();
const HEAD_GEO = (() => {
  const lamp = (sx: number): THREE.BufferGeometry =>
    new THREE.BoxGeometry(0.42, 0.10, 0.10).toNonIndexed().translate(sx * 0.62, 0.52, -2.26);
  return mergeGeometries([lamp(-1), lamp(1)], false)!;
})();
const TAIL_GEO = (() => {
  const lamp = (sx: number): THREE.BufferGeometry =>
    new THREE.BoxGeometry(0.42, 0.10, 0.10).toNonIndexed().translate(sx * 0.62, 0.66, 2.33);
  return mergeGeometries([lamp(-1), lamp(1)], false)!;
})();
const BAR_GEO = new THREE.BoxGeometry(1.3, 0.1, 0.34);
const LAMP_GEO = new THREE.BoxGeometry(0.55, 0.16, 0.36);
// Tyres: the four WHEEL_SPOTS cylinders merged into ONE static mesh —
// pursuit units never animate wheels, so four draws become one.
const TYRE_GEO = (() => {
  const parts: THREE.BufferGeometry[] = [];
  for (const [x, z] of WHEEL_SPOTS) {
    parts.push(new THREE.CylinderGeometry(0.34, 0.34, 0.26, 12).rotateZ(Math.PI / 2).translate(x, 0.34, z));
  }
  return mergeGeometries(parts, false)!;
})();
// Rims: S25 (D14) — FOUR spin meshes replace the old single merged static
// mesh ("units never animate wheels" is retired). Each disc is centred on
// its own axle (the mesh carries the wheel-spot position); the director
// turns rotation.x at speed/rate. Draw-call audit accepted the +3 draws
// per unit (2026-12-16 baseline: city 545 / mountains 544 vs the 2000 cap).
// Tyres stay merged-static: a uniform black cylinder shows no rotation —
// the rim facets carry the spin read.
const RIM_GEOS: THREE.BufferGeometry[] = WHEEL_SPOTS.map(() => {
  const g = new THREE.CylinderGeometry(0.2, 0.2, 0.28, 10).rotateZ(Math.PI / 2);
  g.userData.shared = true;
  return g;
});
for (const g of [BODY_GEO, GLASS_GEO, CHROME_GEO, HEAD_GEO, TAIL_GEO, BAR_GEO, LAMP_GEO, TYRE_GEO]) {
  g.userData.shared = true;
}

/** Operator 2026-12-14 ("fix lego-lights on the cop cars"): the flat box
 *  strobes read as plastic bricks parked on the roofline. A lying capsule
 *  reads as a lens tube; the dark bar beneath (BAR_GEO here, an added
 *  housing on the GLB path in ai/police.ts) completes the fixture read. */
let strobeGeoCache: THREE.BufferGeometry | null = null;
export function getStrobeGeo(): THREE.BufferGeometry {
  if (!strobeGeoCache) {
    strobeGeoCache = new THREE.CapsuleGeometry(0.085, 0.34, 4, 10);
    strobeGeoCache.rotateZ(Math.PI / 2); // lie along X, the bar axis
    strobeGeoCache.userData.shared = true;
  }
  return strobeGeoCache;
}

/** Cruiser facing local −Z; lightbar halves driven by the shared strobe mats.
 *  Children are internal (titleScreen.ts / ai/police.ts only move the group). */
export function buildCruiserMesh(mats: CruiserMats): THREE.Group {
  const group = new THREE.Group();
  const body = new THREE.Mesh(BODY_GEO, BODY_MAT);
  body.castShadow = true;
  const tyres = new THREE.Mesh(TYRE_GEO, TYRE_MAT);
  tyres.castShadow = true;
  // Lightbar sits on the roof line; the strobe halves ride the shared mats.
  const bar = new THREE.Mesh(BAR_GEO, DARK_MAT);
  bar.position.set(0, 1.33, 0.15);
  const rl = new THREE.Mesh(getStrobeGeo(), mats.red); rl.position.set(-0.34, 1.37, 0.15);
  const bl = new THREE.Mesh(getStrobeGeo(), mats.blue); bl.position.set(0.34, 1.37, 0.15);
  // Contact disc: the ground shadow the sun map stops casting at dusk/night
  // (operator round 3). Mesh is ground-referenced (tyre bottoms at y=0), so
  // the disc lands under the tyres at any pose.
  const contact = new THREE.Mesh(getContactGeometry(), CONTACT_MAT);
  contact.scale.set(1.5, 1, 2.85);
  contact.position.y = 0.045;
  group.add(
    body,
    new THREE.Mesh(GLASS_GEO, GLASS_MAT),
    new THREE.Mesh(CHROME_GEO, CHROME_MAT),
    bar, rl, bl,
    new THREE.Mesh(HEAD_GEO, HEAD_MAT),
    new THREE.Mesh(TAIL_GEO, TAIL_MAT),
    tyres,
    contact,
  );
  // S25 (D14): the four spin rims — positioned at their wheel spots, centred
  // geos so rotation.x spins each disc on its own axle. police.ts reads
  // userData.wheelMeshes and turns them at speed/rate.
  const wheelMeshes: THREE.Mesh[] = [];
  WHEEL_SPOTS.forEach(([x, z], i) => {
    const rim = new THREE.Mesh(RIM_GEOS[i], RIM_MAT);
    rim.position.set(x, 0.34, z);
    group.add(rim);
    wheelMeshes.push(rim);
  });
  group.userData.wheelMeshes = wheelMeshes;
  return group;
}
