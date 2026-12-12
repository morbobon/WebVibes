import * as THREE from 'three';
import type { TrackDef } from './trackDef';
import type { TrackSpine } from './track';
import { heightAt, mulberry32 } from './terrain';
import { getContactGeometry, makeContactMaterial, makePoolMaterial } from './lightPool';
import { weatherSurface } from './props';

// Night-city roadside dressing for the "City Lights" track (TDD §4.2):
// skyscrapers with emissive window grids, street lamps along both road edges,
// and neon signs facing the road. Parallels props.ts: seeded mulberry32 per
// chunk, scatter in (along, lateral) spline space, rejection sampling outside
// the road corridor, module-level shared geometries/materials flagged
// userData.shared so chunk teardown never disposes them. Emissive intensities
// stay > 1 (windows ~2.5, lamps ~3, neon ~4) so they catch the bloom pass
// (TDD §3.1); everything else stays ≤ 1.

// ── shared window-grid texture (ONE canvas for every façade) ────────────────
let windowTex: THREE.CanvasTexture | null = null;
function getWindowTexture(): THREE.CanvasTexture {
  if (windowTex) return windowTex;
  // Phase 8: finer grid (12×24 cells, not 8×16) — on 25-70 m façades the old
  // cells stretched into checkerboard billboards ("junior dev" tell), and the
  // lit fraction was so high the whole slab bloomed into a white slab.
  const c = document.createElement('canvas');
  c.width = 96; c.height = 192;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#05070c'; // unlit façade between cells
  ctx.fillRect(0, 0, 96, 192);
  const rnd = mulberry32(4242); // fixed seed: the grid is identical everywhere
  const cols = 12, rows = 24;
  const cw = 96 / cols, ch = 192 / rows;
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      if (rnd() < 0.32) { // mostly dark; lit windows read as points, not slabs
        const warm = rnd() < 0.6;
        ctx.fillStyle = warm ? '#ffd27a' : '#cfe4ff';
        ctx.globalAlpha = 0.35 + rnd() * 0.5; // per-window brightness
        ctx.fillRect(col * cw + 1, r * ch + 1, cw - 2, ch - 2);
        ctx.globalAlpha = 1;
      }
    }
  }
  windowTex = new THREE.CanvasTexture(c);
  windowTex.wrapS = windowTex.wrapT = THREE.RepeatWrapping;
  windowTex.colorSpace = THREE.SRGBColorSpace;
  windowTex.magFilter = THREE.NearestFilter; // crisp window cells
  windowTex.userData.shared = true; // module-level: chunk teardown must not dispose
  return windowTex;
}

// ── shared façade materials (dark near-black blue-grey + emissive windows) ──
function makeFacadeMaterial(color: number): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.9,
    emissiveMap: getWindowTexture(),
    emissive: 0xffffff,
    emissiveIntensity: 1.6, // > 1 → windows bloom (TDD §3.1); 2.5 blew slabs white
    vertexColors: true, // phase 13 base AO gradient (diffuse only — windows stay lit)
  });
  mat.userData.shared = true;
  return mat;
}
let facadeMats: THREE.MeshStandardMaterial[] | null = null;
function getFacadeMaterials(): THREE.MeshStandardMaterial[] {
  if (facadeMats) return facadeMats;
  // created lazily: the window texture needs a canvas (browser only)
  // Phase 10: three tints — two cool blues plus one warm dark — so a block of
  // façades no longer reads as clones of the same slab.
  facadeMats = [
    makeFacadeMaterial(0x0c1018),
    makeFacadeMaterial(0x12161f),
    makeFacadeMaterial(0x171219),
  ];
  // GREEN & GROUND: weathering pass — crevice roughness break-up + dirt grime
  // on the lower ~60% of each slab (splash/streak read). The grime mix touches
  // diffuse only: the emissive window grid keeps its bloom punch untouched.
  for (const m of facadeMats) {
    weatherSurface(m, { repeat: [2, 3], strength: 0.5, tint: 0x5a5348, dirtBand: [0.30, 0.58] });
  }
  return facadeMats;
}

// ── phase 10 facade detail materials (trim / storefront) ────────────────────
const trimMat = new THREE.MeshStandardMaterial({ color: 0x0a0c10, roughness: 0.9 });
const storeMat = new THREE.MeshStandardMaterial({
  color: 0x241505,
  emissive: 0xffc46b,
  emissiveIntensity: 1.3, // street-level glow band; blooms like the signs
});
trimMat.userData.shared = true;
storeMat.userData.shared = true;
// GREEN & GROUND: parapets/roof clutter share the building weathering kit
// (storefront glow band intentionally stays clean — it is a lit sign, not wall).
weatherSurface(trimMat, { repeat: [2, 2], strength: 0.45, tint: 0x4a463e, dirtBand: [0.30, 0.60] });

let antennaGeo: THREE.BufferGeometry | null = null;
function getAntennaGeometry(): THREE.BufferGeometry {
  if (!antennaGeo) {
    antennaGeo = new THREE.CylinderGeometry(0.05, 0.09, 1, 5);
    antennaGeo.translate(0, 0.5, 0); // base at y = 0, scale = height
    antennaGeo.userData.shared = true;
  }
  return antennaGeo;
}

let buildingGeo: THREE.BufferGeometry | null = null;
function getBuildingGeometry(): THREE.BufferGeometry {
  if (buildingGeo) return buildingGeo;
  // Phase 13: height segments so the base-AO gradient below has rows to
  // interpolate across (a plain box only has verts at y = 0 and y = 1).
  buildingGeo = new THREE.BoxGeometry(1, 1, 1, 1, 4, 1);
  buildingGeo.translate(0, 0.5, 0); // base at y = 0, scale = (w, h, d)
  // Base AO: vertex-colour gradient darkening the bottom ~18 % of the slab.
  // The ±26 m sun frustum can't shade distant towers, so without this their
  // feet read as floating cutouts at distance (screenshot review).
  const pa = buildingGeo.getAttribute('position') as THREE.BufferAttribute;
  const ao = new Float32Array(pa.count * 3);
  for (let i = 0; i < pa.count; i++) {
    const v = 0.55 + 0.45 * THREE.MathUtils.smoothstep(pa.getY(i), 0, 0.18);
    ao[i * 3] = v; ao[i * 3 + 1] = v; ao[i * 3 + 2] = v;
  }
  buildingGeo.setAttribute('color', new THREE.BufferAttribute(ao, 3));
  buildingGeo.userData.shared = true;
  return buildingGeo;
}

// ── shared street-lamp assets ────────────────────────────────────────────────
let poleGeo: THREE.BufferGeometry | null = null;
function getPoleGeometry(): THREE.BufferGeometry {
  if (poleGeo) return poleGeo;
  poleGeo = new THREE.CylinderGeometry(0.12, 0.15, 7, 6);
  poleGeo.translate(0, 3.5, 0); // base at y = 0
  poleGeo.userData.shared = true;
  return poleGeo;
}

let headGeo: THREE.BufferGeometry | null = null;
function getHeadGeometry(): THREE.BufferGeometry {
  if (headGeo) return headGeo;
  headGeo = new THREE.BoxGeometry(0.7, 0.25, 0.25); // centred; instanced at pole top
  headGeo.userData.shared = true;
  return headGeo;
}

const poleMat = new THREE.MeshStandardMaterial({ color: 0x1a1d22, roughness: 0.8 });
const lampMat = new THREE.MeshStandardMaterial({
  color: 0x222222,
  emissive: 0xffd9a0,
  emissiveIntensity: 3, // warm lamp heads bloom (TDD §3.1)
});
poleMat.userData.shared = true;
lampMat.userData.shared = true;

// ── phase 11 realism: street-lamp light pools + wet-road streaks ─────────────
// An emissive head with nothing under it reads as a stuck-on sticker; a real
// lamp spills a warm pool onto the shoulder. First attempt (opaque emissive
// disc) read as a flat paper cutout, so the pool is a radial-alpha additive
// quad: light falls off toward the rim and accumulates on the dark ground
// instead of painting over it. A second instanced quad — the same radial
// texture stretched along the track — lies on the slick asphalt: with the
// chase camera always behind, an elongated additive streak reads as the
// window/lamp reflection a wet road would carry. Additive + depthWrite off:
// no z-fight with the heightfield, no sort artefacts, peak radiance stays
// under the pinned bloom threshold (the heads bloom, the pools do not).
let streetPoolGeo: THREE.BufferGeometry | null = null;
function getStreetPoolGeometry(): THREE.BufferGeometry {
  if (!streetPoolGeo) {
    streetPoolGeo = new THREE.CircleGeometry(3.2, 22);
    streetPoolGeo.rotateX(-Math.PI / 2); // lie flat, normal up
    streetPoolGeo.userData.shared = true;
  }
  return streetPoolGeo;
}
let streakGeo: THREE.BufferGeometry | null = null;
function getStreakGeometry(): THREE.BufferGeometry {
  if (!streakGeo) {
    // 1.8 m wide, 10 m along the track: the wet-asphalt reflection streak.
    streakGeo = new THREE.PlaneGeometry(1.8, 10);
    streakGeo.rotateX(-Math.PI / 2);
    streakGeo.userData.shared = true;
  }
  return streakGeo;
}
const streetPoolMat = makePoolMaterial(0xffc078, 0.55);
// Phase 12: streaks carry per-instance colour (instanceColor) — lamp warm,
// neon hue, window dim — so ONE instanced draw covers every wet-road
// reflection source instead of one draw per source.
const streetStreakMat = makePoolMaterial(0xffffff, 1);
const lampStreakCol = new THREE.Color(0xffb46b).multiplyScalar(0.3);
const windowStreakCol = new THREE.Color(0.32, 0.26, 0.17);
const contactMat = makeContactMaterial(0.42);
const facadeJitterCol = new THREE.Color(); // phase 13: reused for setColorAt jitter

// ── shared neon-sign assets ──────────────────────────────────────────────────
// Four neon colours, instanced per material (one InstancedMesh per material
// per chunk). The mid-range PC draw budget (TDD §3.9, ≤2,000 calls) makes the
// extra two colours free; the two-colour limit was a relic of the retired
// ≤90 cap.
const NEON_COLORS = [0xff2d95, 0x00e5ff, 0xff6b00, 0x39ff14];
let neonMats: THREE.MeshStandardMaterial[] | null = null;
function getNeonMaterials(): THREE.MeshStandardMaterial[] {
  if (neonMats) return neonMats;
  neonMats = NEON_COLORS.map((c) => {
    const mat = new THREE.MeshStandardMaterial({
      color: 0x0a0a0a,
      emissive: c,
      emissiveIntensity: 4, // neon blooms hard (TDD §3.1)
    });
    mat.userData.shared = true;
    return mat;
  });
  return neonMats;
}

let signGeo: THREE.BufferGeometry | null = null;
function getSignGeometry(): THREE.BufferGeometry {
  if (signGeo) return signGeo;
  signGeo = new THREE.BoxGeometry(1, 1, 1); // scaled to (width, height, 0.25)
  signGeo.userData.shared = true;
  return signGeo;
}

interface Building {
  x: number; z: number; y: number;   // world base position
  sx: number; sz: number;            // spline side vector at the building
  tx: number; tz: number;            // spline tangent (for streak yaw)
  lat: number; side: number;         // signed lateral + road side
  w: number; d: number; h: number;
}

/**
 * One 256 m chunk of night-city roadside dressing in (along, lateral) spline
 * space: skyscrapers flanking the road (outside the corridor), street lamps on
 * both edges, neon signs on a subset of buildings (TDD §4.2). Build-time only;
 * zero per-frame cost.
 */
export function buildCityPropsChunk(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
): { group: THREE.Group } {
  const group = new THREE.Group();
  const per = spine.samplesPerChunk();
  const i0 = chunkIndex * per;
  const i1 = Math.min(spine.samples.length - 1, i0 + per);
  if (i1 <= i0) return { group };

  const rnd = mulberry32(def.seed + chunkIndex * 7919);
  const facades = getFacadeMaterials();
  const neons = getNeonMaterials();
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();

  // ── skyscrapers: tall boxes flanking both sides, outside the corridor ─────
  const BUILDINGS = 16;
  const byMat: THREE.Matrix4[][] = facades.map(() => []);
  const buildings: Building[] = [];
  // Phase 10 detail lists: roof trim (parapets + clutter share one material),
  // antennas, street-level storefront bands.
  const trim: THREE.Matrix4[] = [];
  const antennas: THREE.Matrix4[] = [];
  const stores: THREE.Matrix4[] = [];
  // Phase 12: contact decals under footprints + per-instance-coloured wet-road
  // reflection streaks (lamps / neon / window bands all share one draw).
  const contacts: THREE.Matrix4[] = [];
  const streaks: { mm: THREE.Matrix4; col: THREE.Color }[] = [];
  for (let k = 0; k < BUILDINGS; k++) {
    const side = k % 2 === 0 ? 1 : -1;
    const w = THREE.MathUtils.lerp(8, 16, rnd());
    const d = THREE.MathUtils.lerp(8, 16, rnd());
    const h = THREE.MathUtils.lerp(25, 70, rnd());
    // keep the rotated footprint clear of the drivable corridor
    const halfDiag = Math.hypot(w, d) / 2;
    const minLat = def.corridorHalf + 6 + halfDiag;
    const maxLat = Math.max(minLat + 1, def.terrainHalfWidth - 10);
    const lat = side * THREE.MathUtils.lerp(minLat, maxLat, rnd());
    const idx = Math.floor(THREE.MathUtils.lerp(i0, i1, rnd()));
    const sm = spine.samples[idx];
    const x = sm.x + sm.sx * lat;
    const z = sm.z + sm.sz * lat;
    const yaw = Math.atan2(sm.tx, sm.tz) + (rnd() - 0.5) * 0.3; // slight random yaw
    const y = heightAt(x, z, def, lat, sm.bank) - 0.3; // sink slightly into ground
    pos.set(x, y, z);
    q.setFromAxisAngle(up, yaw);
    scl.set(w, h, d);
    byMat[k % facades.length].push(m.clone().compose(pos, q, scl));
    buildings.push({ x, z, y, sx: sm.sx, sz: sm.sz, tx: sm.tx, tz: sm.tz, lat, side, w, d, h });

    // Facade detail (phase 10): parapet rim, roof clutter, rooftop antenna,
    // road-facing storefront glow band, and an occasional wide podium base —
    // the silhouette breaks a slab tower into a building.
    pos.set(x, y + h, z);
    scl.set(w + 0.4, 0.9, d + 0.4);
    trim.push(m.clone().compose(pos, q, scl));
    const clutterN = 1 + Math.floor(rnd() * 3);
    for (let c = 0; c < clutterN; c++) {
      const cw2 = THREE.MathUtils.lerp(1.5, 3.5, rnd());
      const ch2 = THREE.MathUtils.lerp(1, 2.6, rnd());
      const cd2 = THREE.MathUtils.lerp(1.5, 3.5, rnd());
      pos.set(
        x + (rnd() - 0.5) * Math.max(0, w - cw2 - 1),
        y + h,
        z + (rnd() - 0.5) * Math.max(0, d - cd2 - 1),
      );
      scl.set(cw2, ch2, cd2);
      trim.push(m.clone().compose(pos, q, scl));
    }
    if (rnd() < 0.4) {
      pos.set(x + (rnd() - 0.5) * w * 0.5, y + h, z + (rnd() - 0.5) * d * 0.5);
      scl.set(1, THREE.MathUtils.lerp(4, 9, rnd()), 1);
      antennas.push(m.clone().compose(pos, q, scl));
    }
    const offS = d / 2 + 0.25;
    pos.set(x - side * sm.sx * offS, y + 2, z - side * sm.sz * offS);
    q.setFromAxisAngle(up, Math.atan2(sm.sx, sm.sz) + (rnd() - 0.5) * 0.1);
    scl.set(w * 0.8, 1.6, 0.3);
    stores.push(m.clone().compose(pos, q, scl));
    q.setFromAxisAngle(up, yaw);
    if (rnd() < 0.5) {
      pos.set(x, y, z);
      scl.set(w + 4, THREE.MathUtils.lerp(5, 9, rnd()), d + 4);
      byMat[k % facades.length].push(m.clone().compose(pos, q, scl));
    }

    // Phase 12 grounding + wet-road reflection: contact decal under the
    // footprint, and a dim warm streak on the road edge below the lit facade.
    pos.set(x, y + 0.03, z);
    scl.set(w / 2 + 2.2, 1, d / 2 + 2.2); // phase 13: wider skirt reads at distance
    contacts.push(m.clone().compose(pos, q, scl));
    const wLat = side * (def.roadWidth / 2 - 1.0);
    const wx = x - sm.sx * lat + sm.sx * wLat;
    const wz = z - sm.sz * lat + sm.sz * wLat;
    pos.set(wx, heightAt(wx, wz, def, wLat, sm.bank) + 0.02, wz);
    scl.set(1, 1, 2.2);
    streaks.push({
      mm: m.clone().compose(pos, q.setFromAxisAngle(up, Math.atan2(sm.tx, sm.tz)), scl),
      col: windowStreakCol,
    });
    q.setFromAxisAngle(up, yaw);
  }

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
  // Phase 13: per-instance diffuse jitter (instanceColor) on top of the three
  // tints — a block of façades no longer reads as clones of the same slab at
  // distance. Emissive windows are untouched (instance colour only scales
  // diffuse), so the lit grids keep their punch.
  facades.forEach((mat, i) => {
    if (byMat[i].length === 0) return; // instanced() would skip the add
    instanced(getBuildingGeometry(), mat, byMat[i], true);
    const im = group.children[group.children.length - 1] as THREE.InstancedMesh;
    byMat[i].forEach((_, k) => im.setColorAt(k, facadeJitterCol.setScalar(0.82 + rnd() * 0.26)));
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
  });
  instanced(getBuildingGeometry(), trimMat, trim, false);
  instanced(getAntennaGeometry(), poleMat, antennas, false);
  instanced(getBuildingGeometry(), storeMat, stores, false);

  // ── street lamps: both road edges, ~22–28 m spacing ───────────────────────
  const lampStep = Math.max(1, Math.round(THREE.MathUtils.lerp(22, 28, rnd()) / def.sampleSpacing));
  const lampLat = def.roadWidth / 2 + 1.5;
  const poles: THREE.Matrix4[] = [];
  const heads: THREE.Matrix4[] = [];
  const pools: THREE.Matrix4[] = [];
  for (let i = i0; i <= i1; i += lampStep) {
    const sm = spine.samples[i];
    for (const side of [1, -1]) {
      const lat = side * lampLat;
      const x = sm.x + sm.sx * lat;
      const z = sm.z + sm.sz * lat;
      const y = heightAt(x, z, def, lat, sm.bank);
      q.setFromAxisAngle(up, Math.atan2(sm.tx, sm.tz));
      scl.set(1, 1, 1);
      pos.set(x, y, z);
      poles.push(m.clone().compose(pos, q, scl));
      pos.set(x, y + 7, z);
      heads.push(m.clone().compose(pos, q, scl));
      pos.set(x, y + 0.02, z);
      pools.push(m.clone().compose(pos, q, scl));
      // wet-asphalt streak: inside the road edge, stretched along the tangent
      const slat = side * (def.roadWidth / 2 - 1.2);
      const sx2 = sm.x + sm.sx * slat;
      const sz2 = sm.z + sm.sz * slat;
      const sy = heightAt(sx2, sz2, def, slat, sm.bank);
      pos.set(sx2, sy + 0.02, sz2);
      scl.set(1, 1, 1);
      streaks.push({ mm: m.clone().compose(pos, q, scl), col: lampStreakCol });
    }
  }
  instanced(getPoleGeometry(), poleMat, poles, false);
  instanced(getHeadGeometry(), lampMat, heads, false);
  instanced(getStreetPoolGeometry(), streetPoolMat, pools, false);
  if (contacts.length > 0) instanced(getContactGeometry(), contactMat, contacts, false);

  // ── neon signs: a handful, on road-facing building sides ──────────────────
  // Phase 8: was one Mesh per sign — up to 6 per chunk × 7 active chunks ≈ 42
  // draw calls, the bulk of the 95-vs-90 budget breach. Instanced per neon
  // material instead: ≤ 4 calls per chunk.
  const byNeon = neons.map(() => [] as THREE.Matrix4[]);
  let signs = 0;
  for (const b of buildings) {
    if (signs >= 6) break;
    if (rnd() > 0.4) continue;
    const sw = THREE.MathUtils.lerp(3, 8, rnd());
    const sh = THREE.MathUtils.lerp(1.2, 2.4, rnd());
    const sy = THREE.MathUtils.lerp(6, Math.max(7, b.h - 3), rnd());
    const off = b.d / 2 + 0.35; // just proud of the façade, toward the road
    pos.set(b.x - b.side * b.sx * off, b.y + sy, b.z - b.side * b.sz * off);
    q.setFromAxisAngle(up, Math.atan2(b.sx, b.sz) + (rnd() - 0.5) * 0.15);
    scl.set(sw, sh, 0.25);
    const bucket = Math.floor(rnd() * neons.length);
    byNeon[bucket].push(m.clone().compose(pos, q, scl));
    // Phase 12: the sign's wet-road reflection streak, in the sign's hue.
    const nLat = b.side * (def.roadWidth / 2 - 1.0);
    const nx = b.x - b.sx * b.lat + b.sx * nLat;
    const nz = b.z - b.sz * b.lat + b.sz * nLat;
    pos.set(nx, heightAt(nx, nz, def, nLat, 0) + 0.03, nz);
    scl.set(1.2, 1, 1.6);
    streaks.push({
      mm: m.clone().compose(pos, q.setFromAxisAngle(up, Math.atan2(b.tx, b.tz)), scl),
      col: new THREE.Color(NEON_COLORS[bucket]).multiplyScalar(0.45),
    });
    signs++;
  }
  neons.forEach((mat, i) => instanced(getSignGeometry(), mat, byNeon[i], false));

  // Wet-road reflection streaks — ONE instanced draw, per-instance colour
  // (instanceColor): lamp warm under the lamps, the sign's hue under neon,
  // dim warm under the window bands. Must run AFTER the neon loop: that loop
  // pushes the last streaks, so instancing earlier would silently drop them.
  if (streaks.length > 0) {
    const si = new THREE.InstancedMesh(getStreakGeometry(), streetStreakMat, streaks.length);
    streaks.forEach((s, i) => { si.setMatrixAt(i, s.mm); si.setColorAt(i, s.col); });
    si.instanceMatrix.needsUpdate = true;
    if (si.instanceColor) si.instanceColor.needsUpdate = true;
    group.add(si);
  }

  return { group };
}
