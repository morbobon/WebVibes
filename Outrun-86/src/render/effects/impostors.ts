import * as THREE from 'three';
import { fbm } from '../../world/terrain';
import { MOODS, type MoodId } from '../sky';

// TDD §4.3: distant mountain ranges are impostors, never geometry. One
// yaw-free full-ring cylinder with a seamless painted ridge (noise sampled on
// a circle so u wraps without a seam), fog off, colour graded to the mood.
// Phase 7: each layer's base fades into the mood's horizon haze (aerial
// perspective) — the old near-black gradient cut a hard silhouette against
// lit skies (operator shot: "black jagged band"). Textures cached per mood.
const ridgeTexCache = new Map<string, THREE.CanvasTexture>();

function makeRidgeTexture(haze: string): THREE.CanvasTexture {
  const W = 1024, H = 256;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, W, H);

  const layers = [
    { amp: 75, base: 150, freq: 2.2, color: '#232b3d' },  // far, hazy
    { amp: 95, base: 180, freq: 3.7, color: '#1a2130' },
    { amp: 65, base: 215, freq: 6.1, color: '#121722' },  // near, dark
  ];
  for (const L of layers) {
    g.beginPath();
    g.moveTo(0, H);
    for (let x = 0; x <= W; x += 2) {
      const th = (x / W) * Math.PI * 2;             // circular → seamless
      const cx = Math.cos(th) * L.freq, cy = Math.sin(th) * L.freq;
      const n = fbm(cx * 2 + 4.1, cy * 2 - 2.7, 91, 4);
      const r = Math.abs(fbm(cx * 5 - 8.3, cy * 5 + 1.9, 17, 3));
      const y = L.base - n * L.amp * 0.5 - r * L.amp * 0.7;
      g.lineTo(x, y);
    }
    g.lineTo(W, H);
    g.closePath();
    const grad = g.createLinearGradient(0, L.base - L.amp, 0, H);
    grad.addColorStop(0, L.color);
    grad.addColorStop(1, '#0a0d13');
    g.fillStyle = grad;
    g.fill();
  }
  // aerial perspective: ridge feet dissolve into the horizon haze. Phase 7:
  // fade confined to the bottom quarter — at 0.45 the wash erased the
  // silhouette in bright moods and the ring read as a beach/void gap
  // ("it's not supposed to end?! closed loop", operator shot).
  const fade = g.createLinearGradient(0, H * 0.72, 0, H);
  fade.addColorStop(0, 'rgba(0,0,0,0)');
  fade.addColorStop(1, haze);
  g.fillStyle = fade;
  g.fillRect(0, 0, W, H);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

/** Ring of painted ridges around the scene; call once at boot. */
export function addRidgeImpostor(scene: THREE.Scene, radius = 1100): THREE.Mesh {
  const geo = new THREE.CylinderGeometry(radius, radius, 320, 96, 1, true);
  const mat = new THREE.MeshBasicMaterial({
    map: makeRidgeTexture('#77694f'),
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    fog: false,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = 90;
  mesh.renderOrder = -1; // behind everything else in the transparent pass
  scene.add(mesh);
  return mesh;
}

/** Re-grade the ridge haze to a mood's horizon colour (cached per mood). */
export function ridgeSetMood(mesh: THREE.Mesh, moodId: MoodId): void {
  const hazeHex = MOODS[moodId].fog.color;
  const haze = `#${hazeHex.toString(16).padStart(6, '0')}`;
  const key = `${moodId}:${haze}`;
  let tex = ridgeTexCache.get(key);
  if (!tex) {
    tex = makeRidgeTexture(haze);
    ridgeTexCache.set(key, tex);
  }
  const mat = mesh.material as THREE.MeshBasicMaterial;
  if (mat.map !== tex) {
    mat.map = tex;
    mat.needsUpdate = true;
  }
}