// Probe #5: raw dump of one piece's surface mesh — every triangle with
// vertices, no normal/level filtering — so curved/banked pieces can be read
// by eye. Usage: node tools/probe-piece-raw.mjs <PieceName>
import { readFileSync } from 'node:fs';

const file = 'public/models/props/city/modular-roads/modular-roads.glb';
const want = process.argv[2] ?? 'Road1_90deg';
const buf = readFileSync(file);
let off = 12;
let json = null, bin = null;
while (off + 8 <= buf.length) {
  const clen = buf.readUInt32LE(off);
  const ctype = buf.readUInt32LE(off + 4);
  const data = buf.subarray(off + 8, off + 8 + clen);
  if (ctype === 0x4e4f534a) json = JSON.parse(data.toString('utf8'));
  if (ctype === 0x004e4942) bin = data;
  off += 8 + clen;
}
const nodes = json.nodes ?? [], meshes = json.meshes ?? [];
const accessors = json.accessors ?? [], bufferViews = json.bufferViews ?? [];

function findNode(name) {
  const wantKey = name.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  let found;
  nodes.forEach((n, i) => {
    if (found || !n.name) return;
    if (n.name.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() === wantKey) found = i;
  });
  return found;
}
function readMesh(meshIdx) {
  const prim = meshes[meshIdx].primitives[0];
  const acc = accessors[prim.attributes.POSITION];
  const bv = bufferViews[acc.bufferView];
  const start = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const stride = bv.byteStride ?? 12;
  const pts = [];
  for (let i = 0; i < acc.count; i++) {
    const o = start + i * stride;
    pts.push([bin.readFloatLE(o), bin.readFloatLE(o + 4), bin.readFloatLE(o + 8)]);
  }
  let idx = null;
  if (prim.indices != null) {
    const iacc = accessors[prim.indices];
    const ibv = bufferViews[iacc.bufferView];
    const istart = ibv.byteOffset ?? 0;
    idx = [];
    for (let i = 0; i < iacc.count; i++) {
      idx.push(iacc.componentType === 5125 ? bin.readUInt32LE(istart + i * 4)
        : iacc.componentType === 5123 ? bin.readUInt16LE(istart + i * 2)
          : bin.readUInt8(istart + i));
    }
  }
  return { pts, idx };
}
function collect(i, out) {
  const n = nodes[i];
  if (!n) return out;
  if (n.mesh != null && /surface/i.test(n.name ?? '')) out.push(n);
  for (const c of n.children ?? []) collect(c, out);
  return out;
}
const root = findNode('RootNode');
const piece = findNode(want);
if (piece == null) { console.log('piece not found'); process.exit(1); }
const meshesFound = collect(piece, []).filter((m) => m.name === `${want}_Road1Surface_0` || m.name === `${want}_Road2Surface_0`);
for (const m of meshesFound) {
  const { pts, idx } = readMesh(m.mesh);
  console.log(`\n--- ${m.name} (mesh ${m.mesh}) verts=${pts.length} idx=${idx ? idx.length : 'none'}`);
  // unique vertices table
  const uniq = [];
  const map = new Map();
  for (const p of pts) {
    const k = p.map((v) => v.toFixed(1)).join(',');
    if (!map.has(k)) { map.set(k, uniq.length); uniq.push(p); }
  }
  console.log(`unique verts: ${uniq.length}`);
  uniq.forEach((p, i) => console.log(`  v${i}: (${p.map((v) => v.toFixed(1)).join(', ')})`));
  if (idx) {
    console.log('tris:');
    for (let t = 0; t < idx.length; t += 3) {
      const a = map.get(pts[idx[t]].map((v) => v.toFixed(1)).join(','));
      const b = map.get(pts[idx[t + 1]].map((v) => v.toFixed(1)).join(','));
      const c = map.get(pts[idx[t + 2]].map((v) => v.toFixed(1)).join(','));
      // normal
      const A = uniq[a], B = uniq[b], C = uniq[c];
      const u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
      const v = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
      const nx = u[1] * v[2] - u[2] * v[1], ny = u[2] * v[0] - u[0] * v[2], nz = u[0] * v[1] - u[1] * v[0];
      const len = Math.hypot(nx, ny, nz) || 1;
      console.log(`  t: v${a} v${b} v${c}  n=(${(nx / len).toFixed(2)},${(ny / len).toFixed(2)},${(nz / len).toFixed(2)})`);
    }
  }
}