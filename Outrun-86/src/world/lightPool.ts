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
