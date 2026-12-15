// Probe #6: mesh primitive census + per-primitive triangle stats for a piece.
import { readFileSync } from 'node:fs';
const file = 'public/models/props/city/modular-roads/modular-roads.glb';
const buf = readFileSync(file);
let off = 12, json = null;
while (off + 8 <= buf.length) {
  const clen = buf.readUInt32LE(off);
  const ctype = buf.readUInt32LE(off + 4);
  const data = buf.subarray(off + 8, off + 8 + clen);
  if (ctype === 0x4e4f534a) json = JSON.parse(data.toString('utf8'));
  off += 8 + clen;
}
const want = (process.argv[2] ?? '').split(',');
json.meshes.forEach((m, i) => {
  if (want.length && !want.includes(String(i)) && !want.includes(m.name)) return;
  console.log(`mesh ${i} (${m.name ?? '?'}) prims=${m.primitives.length}`);
  m.primitives.forEach((p, j) => {
    const acc = json.accessors[p.attributes.POSITION];
    console.log(`  prim ${j}: mat=${p.material} pos.count=${acc.count} idx=${p.indices != null ? json.accessors[p.indices].count : 'none'} mode=${p.mode ?? 4}`);
  });
});
console.log('--- node -> mesh mapping (all) ---');
json.nodes.forEach((n, i) => {
  if (n.mesh != null) console.log(`node ${i} (${n.name}) -> mesh ${n.mesh}`);
});