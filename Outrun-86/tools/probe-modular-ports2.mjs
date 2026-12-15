// Probe #3 (compact): per piece in modular-roads.glb, extract the DRIVE-SURFACE
// outline — the upward-facing top polygons of the road slab — and print the
// boundary polyline(s) so port positions/directions can be read off directly.
// Skips guardrail/beam/sign/divider/block meshes. Units: raw (centimetres).
import { readFileSync, writeFileSync } from 'node:fs';

const file = process.argv[2] ?? 'public/models/props/city/modular-roads/modular-roads.glb';
const out = [];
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
const accessors = json.accessors ?? [];
const bufferViews = json.bufferViews ?? [];
const SKIP = /guardrail|beam|sign|divider|block|post/i;

function readMesh(meshIdx) {
  const mesh = meshes[meshIdx];
  const prim = mesh.primitives[0];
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
    const istart = (ibv.byteOffset ?? 0);
    idx = [];
    for (let i = 0; i < iacc.count; i++) {
      idx.push(iacc.componentType === 5125 ? bin.readUInt32LE(istart + i * 4)
        : iacc.componentType === 5123 ? bin.readUInt16LE(istart + i * 2)
          : bin.readUInt8(istart + i));
    }
  }
  return { pts, idx };
}

function topOutline(meshIdx) {
  const { pts, idx } = readMesh(meshIdx);
  const tris = [];
  if (idx) for (let i = 0; i < idx.length; i += 3) tris.push([idx[i], idx[i + 1], idx[i + 2]]);
  else for (let i = 0; i < pts.length; i += 3) tris.push([i, i + 1, i + 2]);
  // keep upward-facing tris (normal.y > 0.9), group by rounded y level
  const up = [];
  for (const [a, b, c] of tris) {
    const A = pts[a], B = pts[b], C = pts[c];
    const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2];
    const vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-9) continue;
    if (ny / len > 0.9) up.push([a, b, c, (A[1] + B[1] + C[1]) / 3]);
  }
  // bucket by y level (1 cm bins), pick the two highest populated levels
  const byY = new Map();
  for (const t of up) {
    const k = Math.round(t[3]);
    if (!byY.has(k)) byY.set(k, []);
    byY.get(k).push(t);
  }
  const levels = [...byY.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 3);
  const outLevels = [];
  for (const [y, ts] of levels) {
    // boundary edges of this level's triangulation
    const ec = new Map();
    for (const [a, b, c] of ts) {
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        const k = u < v ? `${u}|${v}` : `${v}|${u}`;
        ec.set(k, (ec.get(k) ?? 0) + 1);
      }
    }
    const segs = [];
    for (const [k, n] of ec) if (n === 1) {
      const [u, v] = k.split('|').map(Number);
      segs.push([pts[u], pts[v]]);
    }
    // merge collinear consecutive segments into polylines (simple chain walk)
    const polys = chainPolylines(segs);
    outLevels.push({ y, tris: ts.length, polys });
  }
  return outLevels;
}

function chainPolylines(segs) {
  // adjacency by rounded endpoint
  const k = (p) => `${p[0].toFixed(1)},${p[1].toFixed(1)},${p[2].toFixed(1)}`;
  const adj = new Map();
  for (const s of segs) {
    const a = k(s[0]), b = k(s[1]);
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a).push([b, s]);
    adj.get(b).push([a, s]);
  }
  const used = new Set();
  const polys = [];
  for (let i = 0; i < segs.length; i++) {
    if (used.has(i)) continue;
    // walk a chain from this segment
    const chain = [segs[i]];
    used.add(i);
    let head = segs[i][0], tail = segs[i][1];
    let grew = true;
    while (grew) {
      grew = false;
      for (let j = 0; j < segs.length; j++) {
        if (used.has(j)) continue;
        const s = segs[j];
        if (k(s[1]) === k(head)) { chain.unshift(s); head = s[0]; used.add(j); grew = true; break; }
        if (k(s[0]) === k(tail)) { chain.push(s); tail = s[1]; used.add(j); grew = true; break; }
      }
    }
    polys.push(chain);
  }
  return polys;
}

const rootIdx = nodes.findIndex((n) => n.name === 'RootNode');
function visit(i, depth, path) {
  const n = nodes[i];
  if (!n) return;
  const name = n.name ?? `#${i}`;
  const here = [...path, name];
  if (n.mesh != null && !SKIP.test(name)) {
    const levels = topOutline(n.mesh);
    if (levels.length) {
      out.push(`\n=== ${here.join(' / ')}`);
      for (const lv of levels) {
        out.push(`  level y≈${lv.y} (${lv.tris} up-tris), ${lv.polys.length} boundary loops:`);
        for (const poly of lv.polys) {
          const ptsStr = poly.map((s) => `(${s[0][0].toFixed(0)},${s[0][1].toFixed(0)},${s[0][2].toFixed(0)})→(${s[1][0].toFixed(0)},${s[1][1].toFixed(0)},${s[1][2].toFixed(0)})`).join(' ');
          out.push(`    loop(${poly.length}): ${ptsStr}`);
        }
      }
    }
  }
  for (const c of n.children ?? []) visit(c, depth + 1, here);
}
for (const ri of nodes[rootIdx].children ?? []) visit(ri, 0, ['RootNode']);
writeFileSync('tools/modular-ports-dump.txt', out.join('\n'));
console.log(out.join('\n'));