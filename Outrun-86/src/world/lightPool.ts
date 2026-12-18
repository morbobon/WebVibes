import * as THREE from 'three';
import { valueNoise2D } from '../render/textures'; // S26e: noise-broken shadow rims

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

// ── S26e (operator: "Improve shadow under the cars, trees and buildings
// etc."): the noise-broken-rim treatment vegetation's phase-21 soft kit
// proved ("a perfect ellipse reads stamped, a broken one reads cast") now
// reaches the CAR and PROP/Building pools too. The operator-tuned falloff
// PROFILES stay byte-identical; only the rim gets the angular noise break +
// the interior the blotchy term. Seeded + deterministic (userData.shared).
const CAR_NOISE = valueNoise2D(0x51a7, 32);
const PROP_NOISE = valueNoise2D(0x4e94, 32);

let carShadowTex: THREE.CanvasTexture | null = null;
/** Car-footprint ground shadow (operator 2026-12-14 round 4: "shadows missing
 *  here" on traffic under lit roads — "not applying at a distance OR due to
 *  the angle"). The prop radial dies to 0.32 alpha by 45% radius, and a car
 *  body covers out to ~70-85% of its pool, so the only margin clearing the
 *  silhouette carried ≤0.10 effective alpha — invisible on sunlit asphalt,
 *  and the shallow chase-cam angle plus slope tilt buried even that rim. This
 *  profile holds ~0.8 alpha to half radius and fades over the outer fifth, so
 *  the road beside/behind the car darkens instead of hugging the body. The
 *  instance scale still stretches the circle to the car's length/width.
 *  S26e: the rim carries the angular noise break + a lighter blotchy term —
 *  the tuned density profile is untouched, only the "stamped ellipse" read
 *  goes. */
export function getCarShadowTexture(): THREE.CanvasTexture {
  if (carShadowTex) return carShadowTex;
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const inv = 1 / size;
  for (let y = 0; y < size; y++) {
    const vy = (y + 0.5) * inv * 2 - 1; // −1 … 1 across the disc
    for (let x = 0; x < size; x++) {
      const vx = (x + 0.5) * inv * 2 - 1;
      const r = Math.hypot(vx, vy);
      let a = 0;
      if (r < 1) {
        // The round-4 tuned ramp: 0.95 core → 0.8 at half radius → 0.35 at
        // 80% → 0 at the rim (piecewise-linear).
        a = r < 0.5 ? THREE.MathUtils.lerp(0.95, 0.8, r / 0.5)
          : r < 0.8 ? THREE.MathUtils.lerp(0.8, 0.35, (r - 0.5) / 0.3)
            : 0.35 * (1 - (r - 0.8) / 0.2);
        // S26e: angular break (rim reads cast, not compass-stamped) + a
        // light cartesian blotch. Gentler factors than the prop kit — the
        // car footprint's density is deliberate (round 4).
        const ang = Math.atan2(vy, vx);
        a *= 0.85 + 0.15 * CAR_NOISE(Math.cos(ang) * 3.1 + 5.2, Math.sin(ang) * 3.1 + r * 4.4);
        a *= 0.92 + 0.08 * PROP_NOISE(vx * 5.3 + 1.9, vy * 5.3 - 3.7);
      }
      const o = (y * size + x) * 4;
      img.data[o] = 255; img.data[o + 1] = 255; img.data[o + 2] = 255;
      img.data[o + 3] = Math.round(THREE.MathUtils.clamp(a, 0, 1) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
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

let propShadowTex: THREE.CanvasTexture | null = null;
/** S26e: the PROP/BUILDING contact radial — vegetation's phase-21 profile
 *  (0.80 core → 0.46 at r=0.55 → 0 at the rim) with the full noise break.
 *  The old lightPool radial died to 0.32 by r=0.45: vegetation's review
 *  called that ramp a "hard stamp", which is exactly why phase 21 built the
 *  soft kit for trees — buildings and street props never got it. */
function getPropShadowTexture(): THREE.CanvasTexture {
  if (propShadowTex) return propShadowTex;
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const inv = 1 / size;
  for (let y = 0; y < size; y++) {
    const vy = (y + 0.5) * inv * 2 - 1;
    for (let x = 0; x < size; x++) {
      const vx = (x + 0.5) * inv * 2 - 1;
      const r = Math.hypot(vx, vy);
      let a = 0;
      if (r < 1) {
        a = r < 0.55
          ? THREE.MathUtils.lerp(0.80, 0.46, r / 0.55)
          : 0.46 * (1 - (r - 0.55) / 0.45);
        const ang = Math.atan2(vy, vx);
        a *= 0.72 + 0.28 * PROP_NOISE(Math.cos(ang) * 3.1 + 5.2, Math.sin(ang) * 3.1 + r * 4.4);
        a *= 0.88 + 0.12 * PROP_NOISE(vx * 5.3 + 1.9, vy * 5.3 - 3.7);
      }
      const o = (y * size + x) * 4;
      img.data[o] = 255; img.data[o + 1] = 255; img.data[o + 2] = 255;
      img.data[o + 3] = Math.round(THREE.MathUtils.clamp(a, 0, 1) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  propShadowTex = new THREE.CanvasTexture(c);
  propShadowTex.userData.shared = true;
  return propShadowTex;
}

/** Soft contact shadow: soft-radial alpha × opacity, normal blending, no
 *  depth write. Grounds props/buildings that only catch the sun's shadow when
 *  they happen to sit inside the key frustum — everywhere else they floated,
 *  which the screenshot review called out as the ungrounded read.
 *  S26e: rides the vegetation soft-kit language — dark sky-bounce green-grey
 *  (pure black reads stamped-on) + polygon offset so slope intersections
 *  never z-fight the heightfield. */
export function makeContactMaterial(opacity: number): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({
    color: 0x0a0d08,
    transparent: true,
    opacity,
    map: getPropShadowTexture(),
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -4,
  });
  m.userData.shared = true;
  return m;
}

/** S26e: the contact-kit stats — the test surface. Samples each texture's
 *  alpha along a ring at r≈0.72 and returns the angular spread (a clean
 *  radial reads ~0; the noise break reads > 0.02) plus the prop material's
 *  kit flags. Pure readback of the module's own canvases. */
export function contactKitStats(): {
  carAngStd: number; propAngStd: number; propColor: number; propOffset: boolean;
} {
  const ringStd = (tex: THREE.CanvasTexture): number => {
    const img = (tex.image as HTMLCanvasElement).getContext('2d')!
      .getImageData(0, 0, 256, 256).data;
    const N = 36; const vals: number[] = [];
    for (let i = 0; i < N; i++) {
      const ang = (i / N) * Math.PI * 2;
      const rr = 0.72 * 128;
      const px = Math.round(128 + Math.cos(ang) * rr);
      const py = Math.round(128 + Math.sin(ang) * rr);
      vals.push(img[(py * 256 + px) * 4 + 3] / 255);
    }
    const mean = vals.reduce((s, v) => s + v, 0) / N;
    const varr = vals.reduce((s, v) => s + (v - mean) * (v - mean), 0) / N;
    return Math.sqrt(varr);
  };
  const probe = makeContactMaterial(0.5); // shared-kit shape, never installed
  return {
    carAngStd: ringStd(getCarShadowTexture()),
    propAngStd: ringStd(getPropShadowTexture()),
    propColor: probe.color.getHex(),
    propOffset: probe.polygonOffset,
  };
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
