import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { loadVegBank } from './vegBank';

// World asset pass (2026-12-12): real GLB props replace the cone/dodecahedron
// placeholders. Each kind maps to one file under public/models/props/; the
// loader merges every mesh into ONE geometry with baked vertex colours (so a
// tree's trunk + foliage survive as a single InstancedMesh draw call) and
// normalises scale/ground contact. Files that never arrived simply fall back
// to the procedural geometry in the per-track props modules.

export type PropKind =
  'pine' | 'snowpine' | 'rock' | 'shrub' | 'cactus' | 'grass' | 'palm';

/** Target height (m) per kind after normalisation. */
const TARGET_HEIGHT: Record<PropKind, number> = {
  pine: 5.5, snowpine: 5, rock: 1.4, shrub: 0.9, cactus: 1.8, grass: 0.7,
  palm: 7,
};

// Partial on purpose: a kind with no file stays procedural AND never 404s
// (house rule: console clean).
// Phase 25: pine/snow-pine/shrub/palm/grass are trims of the operator's model
// library (tools/prepare-veg-models.mjs) — flat-colour geometry whose material
// NAMES carry the tintFor keywords below (Brown_/Green_/Snow_/Bush/PalmTrunk),
// so loadOne's vertex-colour bake keeps colouring the parts; the textured
// scatter variants live in veg-bank.glb (vegBank.ts), never here. rock.glb /
// cactus.glb are unchanged from their earlier phases.
const FILES: Partial<Record<PropKind, string>> = {
  pine: 'pine.glb', snowpine: 'snow-pine.glb', rock: 'rock.glb',
  shrub: 'shrub.glb', cactus: 'cactus.glb', palm: 'palm.glb',
  grass: 'grass.glb',
};

const cache = new Map<PropKind, { geo: THREE.BufferGeometry; mat: THREE.Material }>();
let loading: Promise<void> | null = null;

/** True when a real asset is cached for this kind. */
export function hasProp(kind: PropKind): boolean {
  return cache.has(kind);
}

/** Real asset (geometry + vertex-colour material), or null → caller falls back. */
export function getProp(kind: PropKind): { geo: THREE.BufferGeometry; mat: THREE.Material } | null {
  return cache.get(kind) ?? null;
}

/** Fire-and-forget at boot; never rejects (missing files stay procedural). */
export function loadWorldProps(): Promise<void> {
  loading ??= (async () => {
    const entries = Object.entries(FILES) as [PropKind, string][];
    // Phase 25: the textured scatter bank (veg-bank.glb → vegetation.ts)
    // rides the SAME boot pass — main.ts resolves loadWorldProps before the
    // first chunk build, so every chunk sees one consistent geometry family.
    await Promise.allSettled([
      ...entries.map(async ([kind, file]) => {
        try {
          const res = await loadOne(file);
          if (!res) return; // missing/broken file: procedural fallback stays
          const mat = new THREE.MeshStandardMaterial({
            vertexColors: true, roughness: 0.9, metalness: 0,
          });
          if (res.emissive) {
            // House rule: bloom threshold 1.0 is pinned — clamp the source
            // emissive (the retrowave cactus ships at 5.83) under it.
            mat.emissive = res.emissive;
            mat.emissiveIntensity = 0.9;
          }
          mat.userData.shared = true;
          cache.set(kind, { geo: res.geo, mat });
        } catch {
          // missing/broken file: procedural fallback stays
        }
      }),
      loadVegBank(), // never rejects internally; allSettled is belt-and-braces
    ]);
  })();
  return loading;
}

/**
 * BlendSwap packs ship flat WHITE base colours — the .blend textures never
 * survive the glTF export (verified per-material: map=null, color=ffffff).
 * Baking them as-is yields white trees, so tint by material name instead;
 * the name is the only semantic the pack leaves us (Green/Brown/Snow/Rock/…).
 */
function tintFor(mat: THREE.MeshStandardMaterial | undefined): THREE.Color {
  const name = (mat?.name ?? '').toLowerCase();
  if (/green/.test(name)) return new THREE.Color(0x44603c);
  if (/snow/.test(name)) return new THREE.Color(0xe6eef5);
  if (/brown/.test(name)) return new THREE.Color(0x5d4834);
  if (/rock/.test(name)) return new THREE.Color(0x7b746c);
  if (/bush/.test(name)) return new THREE.Color(0x6d7c4a);
  if (/cactus/.test(name)) return new THREE.Color(0x123018);
  if (/trunk/.test(name)) return new THREE.Color(0x6b543c); // palm trunks
  return mat && mat.color ? mat.color.clone() : new THREE.Color(0x888888);
}

async function loadOne(
  file: string,
): Promise<{ geo: THREE.BufferGeometry; emissive: THREE.Color | null } | null> {
  const draco = new DRACOLoader();
  draco.setDecoderPath('draco/');
  const loader = new GLTFLoader();
  loader.setDRACOLoader(draco);
  const gltf = await loader.loadAsync(`models/props/${file}`);
  const root = gltf.scene;
  root.updateMatrixWorld(true);

  let emissive: THREE.Color | null = null;
  const parts: { geo: THREE.BufferGeometry; color: THREE.Color }[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const rel = new THREE.Matrix4().copy(root.matrixWorld).invert()
      .multiply(mesh.matrixWorld);
    const geo = mesh.geometry.clone().applyMatrix4(rel);
    if (!geo.getAttribute('normal')) geo.computeVertexNormals();
    const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as
      THREE.MeshStandardMaterial | undefined;
    if (mat?.emissive && mat.emissive.r + mat.emissive.g + mat.emissive.b > 0) {
      emissive = mat.emissive.clone();
    }
    parts.push({ geo, color: tintFor(mat) });
  });
  if (parts.length === 0) return null;

  // Bake per-part vertex colours, merge to one geometry, normalise.
  for (const p of parts) {
    const n = p.geo.getAttribute('position').count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      col[i * 3] = p.color.r; col[i * 3 + 1] = p.color.g; col[i * 3 + 2] = p.color.b;
    }
    p.geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    // strip extra attributes so mergeGeometries agrees on the layout
    for (const name of Object.keys(p.geo.attributes)) {
      if (name !== 'position' && name !== 'normal' && name !== 'color') {
        p.geo.deleteAttribute(name);
      }
    }
  }
  const merged = mergeGeometries(parts.map((p) => p.geo), false);
  if (!merged) return null;

  merged.computeBoundingBox();
  const box = merged.boundingBox!;
  const size = box.getSize(new THREE.Vector3());
  const kind = (Object.keys(TARGET_HEIGHT) as PropKind[])
    .find((k) => FILES[k] === file);
  const target = kind ? TARGET_HEIGHT[kind] : size.y || 1;
  const s = target / Math.max(size.y, 1e-6);
  merged.scale(s, s, s);
  merged.computeBoundingBox();
  const b2 = merged.boundingBox!;
  const c = b2.getCenter(new THREE.Vector3());
  merged.translate(-c.x, -b2.min.y, -c.z); // ground at y=0, centred on origin
  merged.userData.shared = true;
  return { geo: merged, emissive };
}