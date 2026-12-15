// One-off probe: dump every node under RootNode in modular-roads.glb with
// transforms, mesh names and world-space extents (raw units = centimetres).
import { readFileSync } from 'node:fs';

const file = process.argv[2] ?? 'public/models/props/city/modular-roads/modular-roads.glb';
const buf = readFileSync(file);
let off = 12;
let json = null;
let bin = null;
while (off + 8 <= buf.length) {
  const clen = buf.readUInt32LE(off);
  const ctype = buf.readUInt32LE(off + 4);
  const data = buf.subarray(off + 8, off + 8 + clen);
  if (ctype === 0x4e4f534a) json = JSON.parse(data.toString('utf8'));
  if (ctype === 0x004e4942) bin = data;
  off += 8 + clen;
}
const nodes = json.nodes ?? [];
const meshes = json.meshes ?? [];

function nodeMatrix(n) {
  const t = n.translation ?? [0, 0, 0];
  const r = n.rotation ?? [0, 0, 0, 1];
  const s = n.scale ?? [1, 1, 1];
  // quaternion -> matrix (column-major glTF)
  const [x, y, z, w] = r;
  const m = [
    (1 - 2 * (y * y + z * z)) * s[0], (2 * (x * y + z * w)) * s[0], (2 * (x * z - y * w)) * s[0], 0,
    (2 * (x * y - z * w)) * s[1], (1 - 2 * (x * x + z * z)) * s[1], (2 * (y * z + x * w)) * s[1], 0,
    (2 * (x * z + y * w)) * s[2], (2 * (y * z - x * w)) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
  return m;
}
function mul(a, b) {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let v = 0;
    for (let k = 0; k < 4; k++) v += a[k * 4 + r] * b[c * 4 + k];
    out[c * 4 + r] = v;
  }
  return out;
}
function transformPoint(m, p) {
  const [x, y, z] = p;
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}
function meshBounds(meshIdx, parentMat) {
  const mesh = meshes[meshIdx];
  let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const prim of mesh.primitives ?? []) {
    const acc = json.accessors[prim.attributes.POSITION];
    if (!acc) continue;
    const bv = json.bufferViews[acc.bufferView];
    const start = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    const compType = acc.componentType; // 5120 byte, 5121 ubyte, 5122 short, 5123 ushort, 5125 uint, 5126 float
    const count = acc.count;
    const stride = compType === 5126 ? 4 : compType === 5123 || compType === 5122 ? 2 : 1;
    for (let i = 0; i < count; i++) {
      const o = start + i * (bv.byteStride ?? stride * 3);
      let p;
      if (compType === 5126) p = [bin.readFloatLE(o), bin.readFloatLE(o + 4), bin.readFloatLE(o + 8)];
      else if (compType === 5123) p = [bin.readUInt16LE(o) * (acc.min ? 1 : 1), 0, 0]; // normalized rare
      else continue;
      const wp = transformPoint(parentMat, p);
      for (let k = 0; k < 3; k++) {
        if (wp[k] < min[k]) min[k] = wp[k];
        if (wp[k] > max[k]) max[k] = wp[k];
      }
    }
  }
  return { min, max };
}

const rootIdx = nodes.findIndex((n) => n.name === 'RootNode');
const lines = [];
function walk(i, depth, parentMat) {
  const n = nodes[i];
  if (!n) return;
  const mat = mul(parentMat, nodeMatrix(n));
  const kids = n.children ?? [];
  let info = `${'  '.repeat(depth)}${i}: ${n.name ?? '(anon)'} mesh=${n.mesh ?? '-'} kids=${kids.length}`;
  if (n.translation) info += ` T=${n.translation.map((v) => v.toFixed(1)).join(',')}`;
  if (n.rotation) info += ` R=${n.rotation.map((v) => v.toFixed(3)).join(',')}`;
  if (n.scale) info += ` S=${n.scale.map((v) => v.toFixed(3)).join(',')}`;
  if (n.mesh != null) {
    const b = meshBounds(n.mesh, mat);
    info += ` ext=[${b.min.map((v) => v.toFixed(0)).join(',')}]..[${b.max.map((v) => v.toFixed(0)).join(',')}]`;
  }
  lines.push(info);
  if (depth < 3) for (const k of kids) walk(k, depth + 1, mat);
}
for (const ri of nodes[rootIdx].children ?? []) walk(ri, 0, nodeMatrix(nodes[rootIdx]) /* identity-ish */);
console.log(lines.join('\n'));