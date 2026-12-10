import * as THREE from 'three';
import { fbm } from '../../world/terrain';

// TDD §4.3: distant mountain ranges are impostors, never geometry. One
// yaw-free full-ring cylinder with a seamless painted ridge (noise sampled on
// a circle so u wraps without a seam), fog off, colour graded to the mood.
function makeRidgeTexture(): THREE.CanvasTexture {
  const W = 2048, H = 512;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, W, H);

  const layers = [
    { amp: 150, base: 300, freq: 2.2, color: '#232b3d', haze: 0.0 },  // far, hazy
    { amp: 190, base: 360, freq: 3.7, color: '#1a2130', haze: 0.0 },
    { amp: 130, base: 430, freq: 6.1, color: '#121722', haze: 0.0 },  // near, dark
  ];
  for (const L of layers) {
    g.beginPath();
    g.moveTo(0, H);
    for (let x = 0; x <= W; x += 4) {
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
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

/** Ring of painted ridges around the scene; call once at boot. */
export function addRidgeImpostor(scene: THREE.Scene, radius = 1100): THREE.Mesh {
  const geo = new THREE.CylinderGeometry(radius, radius, 320, 96, 1, true);
  const mat = new THREE.MeshBasicMaterial({
    map: makeRidgeTexture(),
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