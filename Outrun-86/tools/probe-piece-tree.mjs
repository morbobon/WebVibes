// tools/probe-piece-tree.mjs — node-hierarchy dump for the modular-roads kit
// (Metro rebuild prep): why a piece's meshes may miss the outline probe's
// name filter (the filter matches the mesh's PARENT name — a nested mesh
// node falls through). Usage: node tools/probe-piece-tree.mjs [pieceName]
import { readFileSync } from 'node:fs';

const file = process.argv[2]?.startsWith('/') || process.argv[2]?.includes(':')
  ? process.argv[2]
  : 'public/models/props/city/modular-roads/modular-roads.glb';
const want = process.argv[2] && !file.includes(process.argv[2]) ? process.argv[2] : process.argv[3];
const buf = readFileSync(file);
let off = 12;
let json = null;
while (off + 8 <= buf.length) {
  const cl = buf.readUInt32LE(off);
  const ct = buf.readUInt32LE(off + 4);
  if (ct === 0x4e4f534a) json = JSON.parse(buf.subarray(off + 8, off + 8 + cl).toString('utf8'));
  off += 8 + cl;
}
const nodes = json.nodes ?? [];
const root = nodes.find((n) => n.name === 'RootNode');
function dump(i, d) {
  const n = nodes[i];
  const attrs = n.mesh != null ? ` [mesh ${n.mesh}]` : '';
  const tr = n.translation ? ` t=[${n.translation.map((v) => v.toFixed(2)).join(',')}]` : '';
  console.log('  '.repeat(d) + n.name + attrs + tr);
  for (const c of n.children ?? []) dump(c, d + 1);
}
for (const ci of root.children ?? []) {
  const n = nodes[ci];
  if (!want || n.name === want) dump(ci, 0);
}