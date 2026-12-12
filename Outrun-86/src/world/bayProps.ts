import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { TrackDef } from './trackDef';
import type { TrackSpine } from './track';
import { heightAt, mulberry32 } from './terrain';
import { getProp } from './propAssets';
import { buildOceanChunk } from '../render/shaders/ocean';
import { getContactGeometry, makeContactMaterial, makePoolMaterial } from './lightPool';
import { weatherSurface } from './props';

// Week 8 — seaside dressing for "The Bay" (TDD §4.2): the animated ocean slice
// on the +lateral side, low-poly instanced palms on the land side and the
// sea-side promenade strip, warm boardwalk light pools along the promenade
// edge, and a few dune-grass clumps. Parallels cityProps: seeded mulberry32
// per chunk, scatter in (along, lateral) spline space, module-level shared
// geometries/materials/textures flagged userData.shared so chunk teardown
// never disposes them. Zero per-frame cost — the ocean's only animation is
// the shared material's uTime, ticked by updateOcean() in main.
//
// Bloom rule (TDD §3.1): the pools are additive radial-falloff quads (shared
// lightPool FX) — they tint the promenade without crossing the pinned 1.0
// threshold; nothing else on this track exceeds 1.

// ── shared palm assets (phase 12) ─────────────────────────────────────────────
// The week-8 cross-card read as a stick trunk with tiny painted fronds
// (screenshot review). Budget-correct middle ground: ONE merged low-poly palm
// — tapered trunk cylinder + eight drooping frond strips, vertex-coloured,
// ~90 tris — and one instanced draw per chunk where the card+trunk pair cost
// two. Fixed seed: every palm identical, like the old card.
function tintGeometry(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.getAttribute('position').count;
  const c = new THREE.Color(hex);
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}
let palmGeo: THREE.BufferGeometry | null = null;
function getPalmGeometry(): THREE.BufferGeometry {
  if (palmGeo) return palmGeo;
  // Phase 19: the CC0 date palm GLB (ermixox, blendswap 32410 — trunk curve +
  // frond mesh, ~1000 tris, vertex colours baked by propAssets) when the file
  // arrived; the procedural ~90-tri merge below stays as the fallback.
  const real = getProp('palm');
  if (real) {
    palmGeo = real.geo; // loadOne already flags userData.shared
    return palmGeo;
  }
  const parts: THREE.BufferGeometry[] = [];
  const trunk = new THREE.CylinderGeometry(0.13, 0.26, 6.4, 5);
  trunk.translate(0, 3.2, 0); // base at y = 0
  parts.push(tintGeometry(trunk, 0x6d4c33));
  const rnd = mulberry32(4451);
  for (let i = 0; i < 8; i++) {
    const frond = new THREE.PlaneGeometry(0.5, 3.1, 1, 4);
    frond.translate(0, 1.55, 0); // base at origin, strip extends +Y
    const pa = frond.getAttribute('position') as THREE.BufferAttribute;
    for (let v = 0; v < pa.count; v++) {
      const y = pa.getY(v);
      const t = y / 3.1; // 0 at base → 1 at tip
      pa.setX(v, pa.getX(v) * (1 - t * 0.75)); // taper to a point
      pa.setY(v, y - t * t * 1.4); // droop curve
    }
    frond.computeVertexNormals();
    const fan = new THREE.Matrix4()
      .makeRotationY((i / 8) * Math.PI * 2 + rnd() * 0.3)
      .multiply(new THREE.Matrix4().makeRotationX(-0.55 - rnd() * 0.35))
      .multiply(new THREE.Matrix4().makeTranslation(0, 6.2, 0));
    frond.applyMatrix4(fan);
    parts.push(tintGeometry(frond, i % 2 === 0 ? 0x2e6b34 : 0x3d7d3a));
  }
  palmGeo = mergeGeometries(parts)!;
  palmGeo.userData.shared = true; // module-level: chunk teardown must not dispose
  return palmGeo;
}
const palmMat = new THREE.MeshStandardMaterial({
  vertexColors: true, side: THREE.DoubleSide, roughness: 1,
});
palmMat.userData.shared = true;
// GREEN & GROUND: sea-spray grime on the lower trunk (local y 0.5–3.4 of the
// 0..7.6 palm; fronds sit above the band and stay clean). Diffuse-only mix —
// no emissive anywhere on the bay track.
weatherSurface(palmMat, { repeat: [1, 1], strength: 0.42, tint: 0x6a6252, dirtBand: [0.5, 3.4] });
const palmContactMat = makeContactMaterial(0.35);

// ── shared boardwalk light-pool assets ───────────────────────────────────────
let poolGeo: THREE.BufferGeometry | null = null;
function getPoolGeometry(): THREE.BufferGeometry {
  if (poolGeo) return poolGeo;
  poolGeo = new THREE.CircleGeometry(1.6, 20);
  poolGeo.rotateX(-Math.PI / 2); // lie flat, normal up
  poolGeo.userData.shared = true;
  return poolGeo;
}

// Phase 11: radial additive falloff from the shared light-pool FX — the
// opaque emissive disc read as a flat cream sticker in screenshot review.
const poolMat = makePoolMaterial(0xffb46b, 0.6);

// ── shared dune-grass assets ─────────────────────────────────────────────────
let grassGeo: THREE.BufferGeometry | null = null;
function getGrassGeometry(): THREE.BufferGeometry {
  if (grassGeo) return grassGeo;
  grassGeo = new THREE.ConeGeometry(0.5, 0.9, 5);
  grassGeo.translate(0, 0.45, 0);
  grassGeo.userData.shared = true;
  return grassGeo;
}

const grassMat = new THREE.MeshStandardMaterial({ color: 0xb9a06a, roughness: 1 });
grassMat.userData.shared = true;

/**
 * One 256 m chunk of seaside dressing in (along, lateral) spline space: the
 * ocean slice on the +lateral side, palms on the land side and the promenade
 * strip, boardwalk light pools at ~30 m spacing, dune grass on the beach
 * shoulder (TDD §4.2). Build-time only; zero per-frame cost.
 */
export function buildBayPropsChunk(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
): { group: THREE.Group } {
  const group = new THREE.Group();
  const per = spine.samplesPerChunk();
  const i0 = chunkIndex * per;
  const i1 = Math.min(spine.samples.length - 1, i0 + per);
  if (i1 <= i0) return { group };

  // 1 — ocean slice (+lateral side; shared material, per-chunk geometry)
  group.add(buildOceanChunk(def, spine, chunkIndex).group);

  const rnd = mulberry32(def.seed + chunkIndex * 7919);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();

  const instanced = (
    geo: THREE.BufferGeometry, mat: THREE.Material, mats: THREE.Matrix4[],
    castShadow: boolean,
  ): void => {
    if (mats.length === 0) return;
    const inst = new THREE.InstancedMesh(geo, mat, mats.length);
    mats.forEach((mm, i) => inst.setMatrixAt(i, mm));
    inst.castShadow = castShadow;
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  };

  // 2 — palms: land side (−lateral, outside corridor) + sea-side promenade
  const palms: THREE.Matrix4[] = [];
  const palmContacts: THREE.Matrix4[] = [];
  // GREEN & GROUND: count raised ×2 (draw budget unchanged — one instanced
  // mesh + one contact mesh); vegetation.ts adds the zone-driven coast layer
  // (dune grass, scrub, coastal broadleaf, rocks) on top.
  const PALMS = 22 + Math.floor(rnd() * 9); // 22–31 per chunk
  for (let k = 0; k < PALMS; k++) {
    const onPromenade = rnd() < 0.3; // a few straggle onto the sea-side strip
    const idx = Math.floor(THREE.MathUtils.lerp(i0, i1, rnd()));
    const sm = spine.samples[idx];
    const lat = onPromenade
      ? THREE.MathUtils.lerp(def.roadWidth / 2 + 4, def.terrainHalfWidth - 10, rnd())
      : -THREE.MathUtils.lerp(
          def.corridorHalf + 5,
          Math.max(def.corridorHalf + 6, def.terrainHalfWidth - 8),
          rnd(),
        );
    const x = sm.x + sm.sx * lat;
    const z = sm.z + sm.sz * lat;
    const y = heightAt(x, z, def, lat, sm.bank) - 0.1;
    const scale = 0.8 + rnd() * 0.5;
    q.setFromAxisAngle(up, rnd() * Math.PI * 2);
    pos.set(x, y, z);
    scl.set(scale, scale * (0.9 + rnd() * 0.3), scale);
    palms.push(m.clone().compose(pos, q, scl));
    // Phase 12 grounding: soft contact decal under the trunk.
    pos.set(x, y + 0.06, z);
    scl.set(1.2 * scale, 1, 1.2 * scale);
    palmContacts.push(m.clone().compose(pos, q, scl));
  }
  instanced(getPalmGeometry(), palmMat, palms, true);
  if (palmContacts.length > 0) instanced(getContactGeometry(), palmContactMat, palmContacts, false);

  // 3 — boardwalk light pools: warm emissive discs on the promenade edge,
  //     ~30 m spacing, seeded subset (some slots skipped)
  const poolStep = Math.max(1, Math.round(30 / def.sampleSpacing));
  const poolLat = def.roadWidth / 2 + 3; // promenade edge, sea side
  const pools: THREE.Matrix4[] = [];
  for (let i = i0; i <= i1; i += poolStep) {
    if (rnd() < 0.25) continue; // seeded subset — gaps read as lamp spacing
    const sm = spine.samples[i];
    const x = sm.x + sm.sx * poolLat;
    const z = sm.z + sm.sz * poolLat;
    const y = heightAt(x, z, def, poolLat, sm.bank) + 0.06; // just above ground
    pos.set(x, y, z);
    q.setFromAxisAngle(up, Math.atan2(sm.tx, sm.tz));
    const s = 0.85 + rnd() * 0.3;
    scl.set(s, 1, s);
    pools.push(m.clone().compose(pos, q, scl));
  }
  instanced(getPoolGeometry(), poolMat, pools, false);

  // 4 — dune grass: small sandy cones on the beach shoulder (sea side,
  //     between promenade and water edge). GREEN & GROUND: clumps ×4 — the
  //     vegetation.ts coast layer carries the inland dune meadow.
  const clumps: THREE.Matrix4[] = [];
  const CLUMPS = 56;
  for (let k = 0; k < CLUMPS; k++) {
    const idx = Math.floor(THREE.MathUtils.lerp(i0, i1, rnd()));
    const sm = spine.samples[idx];
    const lat = THREE.MathUtils.lerp(def.terrainHalfWidth - 14, def.terrainHalfWidth - 2, rnd());
    const x = sm.x + sm.sx * lat;
    const z = sm.z + sm.sz * lat;
    const y = heightAt(x, z, def, lat, sm.bank) - 0.05;
    q.setFromAxisAngle(up, rnd() * Math.PI * 2);
    pos.set(x, y, z);
    const s = 0.6 + rnd() * 0.8;
    scl.set(s, s * (0.7 + rnd() * 0.6), s);
    clumps.push(m.clone().compose(pos, q, scl));
  }
  const grass = getProp('grass');
  instanced(grass?.geo ?? getGrassGeometry(), grass?.mat ?? grassMat, clumps, false);

  return { group };
}
