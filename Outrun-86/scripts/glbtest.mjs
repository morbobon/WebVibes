import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { readFileSync } from 'node:fs';

const files = process.argv.slice(2);
for (const f of files) {
  try {
    const buf = readFileSync(f);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const loader = new GLTFLoader();
    const gltf = await new Promise((resolve, reject) => loader.parse(ab, '', resolve, reject));
    const root = gltf.scene;
    root.updateMatrixWorld(true);
    const mats = [];
    const parts = [];
    root.traverse((o) => {
      const mesh = o;
      if (!mesh.isMesh || !mesh.geometry) return;
      const m = mesh.material;
      const list = Array.isArray(m) ? m : [m];
      for (const mm of list) {
        mats.push({
          name: mm.name,
          map: mm.map ? (mm.map.image?.name ?? 'img') : null,
          color: mm.color ? mm.color.getHexString() : null,
          emissive: mm.emissive ? mm.emissive.getHexString() : null,
          ei: mm.emissiveIntensity,
        });
      }
      const rel = new THREE.Matrix4().copy(root.matrixWorld).invert().multiply(mesh.matrixWorld);
      const geo = mesh.geometry.clone().applyMatrix4(rel);
      const col = m && !Array.isArray(m) && m.color ? m.color.clone() : new THREE.Color(0x888888);
      const n = geo.getAttribute('position').count;
      const cc = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { cc[i * 3] = col.r; cc[i * 3 + 1] = col.g; cc[i * 3 + 2] = col.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(cc, 3));
      for (const name of Object.keys(geo.attributes)) {
        if (name !== 'position' && name !== 'normal' && name !== 'color') geo.deleteAttribute(name);
      }
      parts.push(geo);
    });
    const merged = mergeGeometries(parts, false);
    console.log(JSON.stringify({
      file: f.split(/[\\/]/).pop(), mats,
      merged: merged ? merged.getAttribute('position').count : null,
    }));
  } catch (e) {
    console.log(JSON.stringify({ file: f, error: String((e && e.message) || e) }));
  }
}