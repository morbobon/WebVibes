import * as THREE from 'three';

// Phase 11 realism: shared light-pool FX for street lamps and boardwalk
// lights. An opaque emissive disc reads as a paper cutout on dark ground
// (screenshot review: flat cream ellipses under every city lamp), so pools
// are radial-alpha additive quads — light accumulates on the ground with a
// natural falloff instead of painting over it. Additive + depthWrite off:
// no z-fight with the heightfield, no sort artefacts. Peak radiance stays
// under the pinned bloom threshold: the lamp heads bloom, the pools only
// tint the ground (TDD §3.1, threshold 1.0 never touched).
let radialTex: THREE.CanvasTexture | null = null;
export function getRadialTexture(): THREE.CanvasTexture {
  if (radialTex) return radialTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,0.85)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.32)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  radialTex = new THREE.CanvasTexture(c);
  radialTex.userData.shared = true;
  return radialTex;
}

let contactGeo: THREE.BufferGeometry | null = null;
/** Unit-radius flat disc; instances scale X/Z to the footprint (ellipse). */
export function getContactGeometry(): THREE.BufferGeometry {
  if (!contactGeo) {
    contactGeo = new THREE.CircleGeometry(1, 18);
    contactGeo.rotateX(-Math.PI / 2); // lie flat, normal up
    contactGeo.userData.shared = true;
  }
  return contactGeo;
}

let carShadowTex: THREE.CanvasTexture | null = null;
/** Car-footprint ground shadow (operator 2026-12-14 round 4: "shadows missing
 *  here" on traffic under lit roads — "not applying at a distance OR due to
 *  the angle"). The prop radial dies to 0.32 alpha by 45% radius, and a car
 *  body covers out to ~70-85% of its pool, so the only margin clearing the
 *  silhouette carried ≤0.10 effective alpha — invisible on sunlit asphalt,
 *  and the shallow chase-cam angle plus slope tilt buried even that rim. This
 *  profile holds ~0.8 alpha to half radius and fades over the outer fifth, so
 *  the road beside/behind the car darkens instead of hugging the body. The
 *  instance scale still stretches the circle to the car's length/width. */
export function getCarShadowTexture(): THREE.CanvasTexture {
  if (carShadowTex) return carShadowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  grad.addColorStop(0, 'rgba(255,255,255,0.95)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.8)');
  grad.addColorStop(0.8, 'rgba(255,255,255,0.35)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);
  carShadowTex = new THREE.CanvasTexture(c);
  carShadowTex.userData.shared = true;
  return carShadowTex;
}

/** Soft black contact shadow for CAR fleets: same kit as props but with the
 *  slow-falloff car texture above. Normal blending, no depth write. */
export function makeCarContactMaterial(opacity: number): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({
    color: 0x000000,
    transparent: true,
    opacity,
    map: getCarShadowTexture(),
    depthWrite: false,
  });
  m.userData.shared = true;
  return m;
}

/** Soft black contact shadow: radial alpha × opacity, normal blending, no
 *  depth write. Grounds props/buildings that only catch the sun's shadow when
 *  they happen to sit inside the ±26 m key frustum — everywhere else they
 *  floated, which the screenshot review called out as the ungrounded read. */
export function makeContactMaterial(opacity: number): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({
    color: 0x000000,
    transparent: true,
    opacity,
    map: getRadialTexture(),
    depthWrite: false,
  });
  m.userData.shared = true;
  return m;
}

let headPoolTex: THREE.CanvasTexture | null = null;
/** Headlight-pool falloff: the prop radial dies too slowly (0.32 alpha at 45%
 *  radius) — scaled to a car footprint it reads as a grey fog SHEET on the
 *  ribbon (operator crop 2026-12-14), not a light pool. This profile keeps a
 *  tight bright core (~half radius) then falls off fast, so the pool reads as
 *  lamp spill on the asphalt with dark shoulders. */
export function getHeadPoolTexture(): THREE.CanvasTexture {
  if (headPoolTex) return headPoolTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,0.6)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.3)');
  grad.addColorStop(0.7, 'rgba(255,255,255,0.07)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  headPoolTex = new THREE.CanvasTexture(c);
  headPoolTex.userData.shared = true;
  return headPoolTex;
}

/** Additive headlight pool: tight-core radial, car fleets only. */
export function makeHeadPoolMaterial(hex: number, intensity: number): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({
    map: getHeadPoolTexture(),
    color: new THREE.Color(hex).multiplyScalar(intensity),
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  m.userData.shared = true;
  return m;
}

/** Additive radial pool material; `intensity` scales the warm tint below 1. */
export function makePoolMaterial(hex: number, intensity: number): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({
    map: getRadialTexture(),
    color: new THREE.Color(hex).multiplyScalar(intensity),
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  m.userData.shared = true;
  return m;
}
