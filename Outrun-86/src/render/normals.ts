import * as THREE from 'three';

// Phase 8 look leap: tiled tangent-space normal maps for road + terrain. The
// flat matte-plastic read ("junior dev first steps", operator verdict) comes
// partly from surfaces having no relief under the key light. Height field is
// a sum of integer-frequency sines so it tiles perfectly under RepeatWrapping
// (fbm is not periodic — seams would show on the tiled strips); Sobel turns
// it into a normal canvas. Linear color space: normal maps must NOT be
// sRGB-decoded.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeTileableNormalMap(seed: number, size = 256, strength = 1.6): THREE.CanvasTexture {
  const rnd = mulberry32(seed);
  const h = new Float32Array(size * size);
  for (let t = 0; t < 28; t++) {
    const fx = Math.round(rnd() * 16) - 8;
    const fy = Math.round(rnd() * 16) - 8;
    if (fx === 0 && fy === 0) continue;
    const amp = 1 / (1 + Math.hypot(fx, fy));
    const ph = rnd() * Math.PI * 2;
    for (let y = 0; y < size; y++) {
      const row = y * size;
      for (let x = 0; x < size; x++) {
        h[row + x] += amp * Math.sin((2 * Math.PI * (fx * x + fy * y)) / size + ph);
      }
    }
  }
  const c = document.createElement('canvas');
  c.width = size; c.height = size;
  const g = c.getContext('2d')!;
  const img = g.createImageData(size, size);
  const at = (x: number, y: number): number => h[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1)
               - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
      const dy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1)
               - (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1));
      const nx = (-dx * strength) / 8, ny = (-dy * strength) / 8, nz = 1;
      const il = 1 / Math.hypot(nx, ny, nz);
      const i = (y * size + x) * 4;
      img.data[i] = (nx * il * 0.5 + 0.5) * 255;
      img.data[i + 1] = (ny * il * 0.5 + 0.5) * 255;
      img.data[i + 2] = (nz * il * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}