import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { TrackDef } from './trackDef';
import type { TrackSpine } from './track';
import { heightAt, slopeAt, mulberry32 } from './terrain';
import { getProp } from './propAssets';
import { getContactGeometry, makeContactMaterial } from './lightPool';
import { makeWeatheringMask, makeDirtGrime } from '../render/textures';

// Week-3 v1: near instanced props only (pines + rocks), seeded rejection
// sampling outside the road corridor with a slope limit (TDD §4.2). The far
// billboard LOD, per-type pools and collidable bollards land with later tracks;
// fog + the chunk ring keep the near set cheap enough for the < 8 ms budget.

let pineGeo: THREE.BufferGeometry | null = null;
function getPineGeometry(): THREE.BufferGeometry {
  if (pineGeo) return pineGeo;
  const trunk = new THREE.CylinderGeometry(0.22, 0.3, 1.6, 6);
  trunk.translate(0, 0.8, 0);
  const cone1 = new THREE.ConeGeometry(1.7, 3.4, 7);
  cone1.translate(0, 2.9, 0);
  const cone2 = new THREE.ConeGeometry(1.15, 2.6, 7);
  cone2.translate(0, 4.6, 0);
  pineGeo = mergeGeometries([trunk, cone1, cone2])!;
  pineGeo.userData.shared = true; // module-level: chunk teardown must not dispose
  return pineGeo;
}

let rockGeo: THREE.BufferGeometry | null = null;
function getRockGeometry(): THREE.BufferGeometry {
  if (rockGeo) return rockGeo;
  rockGeo = new THREE.DodecahedronGeometry(1, 0);
  rockGeo.scale(1, 0.62, 0.85);
  rockGeo.userData.shared = true;
  return rockGeo;
}

// BACKLOG #15 (phase 21 follow-up): #1d3323 (lum ≈12%) read near-black under
// the low-sun moods and undercut the lifted highland palette + the L-system
// conifer read. Lifted to lum ≈20% — still dark enough to silhouette against
// a blown horizon without becoming a black cutout (operator crop #16).
const pineMat = new THREE.MeshStandardMaterial({ color: 0x2e4d36, roughness: 1 });
const rockMat = new THREE.MeshStandardMaterial({ color: 0x4a4d52, roughness: 1 });
pineMat.userData.shared = true;
rockMat.userData.shared = true;
const contactMat = makeContactMaterial(0.5); // module-level: never per chunk

// ── shared surface-weathering kit (GREEN & GROUND batch) ─────────────────────
// makeWeatheringMask → roughnessMap (crevice-ish roughness break-up) +
// makeDirtGrime → diffuse mix injected via onBeforeCompile, weighted to the
// lower part of the geometry's LOCAL Y so dirt reads as accumulated splash /
// streak grime. Opt-in per material, idempotent. Shared textures are cached
// per (repeat/tint/seed) key and flagged userData.shared — chunk teardown never
// disposes them. Emissive maps are untouched: the grime only mixes into
// diffuseColor, so lit windows / storefronts keep their punch.
export interface SurfaceWeatheringOptions {
  /** UV repeat of the grime/mask tiles across the 0..1 UV (default 2×2). */
  repeat?: [number, number];
  /** Diffuse dirt mix strength 0..1 (default 0.55). */
  strength?: number;
  /** Local-Y fade band [start, end]: vDirt = 1 − smoothstep(start, end, y),
   *  in geometry-local units (building box: base 0 → top 1). Default
   *  [0.34, 0.62] = dirt on the lower ~60% of the height. */
  dirtBand?: [number, number];
  /** Grime tint hex (default 0x6b5a45 road dust). */
  tint?: number;
  /** Grime PRNG seed (default 0x9e4d). */
  seed?: number;
}

const weatherMaskCache = new Map<string, THREE.DataTexture>();
const grimeCache = new Map<string, THREE.CanvasTexture>();

function getWeatherMask(repeat: [number, number]): THREE.DataTexture {
  const key = `${repeat[0]}x${repeat[1]}`;
  let t = weatherMaskCache.get(key);
  if (!t) {
    t = makeWeatheringMask({ size: 256, seed: 0x1f1c });
    t.repeat.set(repeat[0], repeat[1]);
    t.userData.shared = true;
    weatherMaskCache.set(key, t);
  }
  return t;
}

function getGrimeTexture(repeat: [number, number], tint: number, seed: number): THREE.CanvasTexture {
  const key = `${repeat[0]}x${repeat[1]}|${tint}|${seed}`;
  let t = grimeCache.get(key);
  if (!t) {
    t = makeDirtGrime({ size: 512, seed, tint });
    t.repeat.set(repeat[0], repeat[1]);
    t.userData.shared = true;
    grimeCache.set(key, t);
  }
  return t;
}

/** Apply the weathering kit to a material (roughnessMap + lower-band dirt
 *  grime). Call once per shared material at init; safe to call twice. */
export function weatherSurface(
  mat: THREE.MeshStandardMaterial, opts: SurfaceWeatheringOptions = {},
): void {
  if (mat.userData.weathered) return; // idempotent: materials are module-shared
  const repeat = opts.repeat ?? [2, 2];
  const strength = opts.strength ?? 0.55;
  const band = opts.dirtBand ?? [0.34, 0.62];
  mat.roughnessMap = getWeatherMask(repeat);
  if (mat.roughness > 0.95) mat.roughness = 0.95; // headroom: mask multiplies
  const grime = getGrimeTexture(repeat, opts.tint ?? 0x6b5a45, opts.seed ?? 0x9e4d);
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.tGrime = { value: grime };
    shader.uniforms.uGrimeRepeat = { value: new THREE.Vector2(repeat[0], repeat[1]) };
    shader.uniforms.uDirtStrength = { value: strength };
    shader.uniforms.uDirtBand = { value: new THREE.Vector2(band[0], band[1]) };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
varying vec2 vGrimeUv;
varying float vDirt;
uniform vec2 uGrimeRepeat;
uniform vec2 uDirtBand;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vGrimeUv = uv * uGrimeRepeat;
vDirt = 1.0 - smoothstep(uDirtBand.x, uDirtBand.y, position.y);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec2 vGrimeUv;
varying float vDirt;
uniform sampler2D tGrime;
uniform float uDirtStrength;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  vec4 grime = texture2D(tGrime, vGrimeUv);
  diffuseColor.rgb = mix(diffuseColor.rgb, grime.rgb, grime.a * vDirt * uDirtStrength);
}`);
  };
  mat.userData.weathered = true;
  mat.needsUpdate = true;
}

/**
 * Scatter chunk props in (along, lateral) spline space: rejection sampling
 * outside the corridor, slope-limited, seeded per chunk (TDD §4.2).
 */
export function buildPropsChunk(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
): { group: THREE.Group } {
  const group = new THREE.Group();
  const per = spine.samplesPerChunk();
  const i0 = chunkIndex * per;
  const i1 = Math.min(spine.samples.length - 1, i0 + per);
  if (i1 <= i0) return { group };

  const rnd = mulberry32(def.seed + chunkIndex * 7919);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();

  const pines: THREE.Matrix4[] = [];
  const rocks: THREE.Matrix4[] = [];
  // Phase 12 grounding: every scatter lands with a soft contact decal so the
  // prop sits in the ground instead of hovering over it (the sun only shadows
  // props inside the ±26 m key frustum; the decal grounds all of them).
  const contacts: THREE.Matrix4[] = [];
  const scatter = (
    out: THREE.Matrix4[], count: number,
    minLat: number, maxLat: number, minScale: number, maxScale: number,
    contactR: number,
  ): void => {
    for (let k = 0; k < count; k++) {
      for (let attempt = 0; attempt < 6; attempt++) {
        const idx = Math.floor(THREE.MathUtils.lerp(i0, i1, rnd()));
        const lat = THREE.MathUtils.lerp(minLat, maxLat, rnd()) * (rnd() < 0.5 ? -1 : 1);
        const sm = spine.samples[idx];
        const x = sm.x + sm.sx * lat;
        const z = sm.z + sm.sz * lat;
        if (slopeAt(x, z, def, lat, sm.bank, sm.elev) > 0.42) continue; // no trees on cliffs
        const scale = THREE.MathUtils.lerp(minScale, maxScale, rnd());
        const hy = heightAt(x, z, def, lat, sm.bank, sm.elev);
        pos.set(x, hy - 0.15, z);
        q.setFromAxisAngle(up, rnd() * Math.PI * 2);
        scl.set(scale, scale * THREE.MathUtils.lerp(0.85, 1.25, rnd()), scale);
        out.push(m.clone().compose(pos, q, scl));
        pos.set(x, hy + 0.02, z);
        scl.set(contactR * scale, 1, contactR * scale);
        contacts.push(m.clone().compose(pos, q, scl));
        break;
      }
    }
  };

  // GREEN & GROUND: scatter counts raised ×4 (draw budget unchanged — still
  // one InstancedMesh per species + one contact mesh per chunk). The zone-
  // driven ×100 layer lands on top via vegetation.ts (forest conifer belts,
  // meadow grass, rock-zone boulders); props.ts keeps the track-signature
  // pine/rock scatter everywhere.
  scatter(pines, def.pinesPerChunk * 4, def.corridorHalf + 4, def.terrainHalfWidth - 6, 0.7, 1.5, 1.6);
  scatter(rocks, def.rocksPerChunk * 4, def.corridorHalf + 2, def.terrainHalfWidth - 4, 0.5, 2.2, 1.3);

  const instanced = (geo: THREE.BufferGeometry, mat: THREE.Material, mats: THREE.Matrix4[]): void => {
    if (mats.length === 0) return;
    const inst = new THREE.InstancedMesh(geo, mat, mats.length);
    mats.forEach((mm, i) => inst.setMatrixAt(i, mm));
    inst.castShadow = true;
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  };
  const pine = getProp('pine');
  instanced(pine?.geo ?? getPineGeometry(), pine?.mat ?? pineMat, pines);
  const rock = getProp('rock');
  instanced(rock?.geo ?? getRockGeometry(), rock?.mat ?? rockMat, rocks);

  if (contacts.length > 0) {
    const cm = new THREE.InstancedMesh(getContactGeometry(), contactMat, contacts.length);
    contacts.forEach((mm, i) => cm.setMatrixAt(i, mm));
    cm.instanceMatrix.needsUpdate = true;
    group.add(cm);
  }

  return { group };
}