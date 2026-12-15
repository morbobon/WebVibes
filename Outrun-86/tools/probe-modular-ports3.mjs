// Probe #4: drive-surface outline per piece, position-keyed (duplicate verts
// merged), ASCII output. For each piece: the upward-facing top levels of the
// road slab and their boundary polylines (merged collinear runs).
import { readFileSync, writeFileSync } from 'node:fs';

const file = process.argv[2] ?? 'public/models/props/city/modular-roads/modular-roads.glb';
const only = process.argv[3] ? process.argv[3].split(',') : null; // piece name filter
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

const pk = (p) => `${p[0].toFixed(0)},${p[1].toFixed(0)},${p[2].toFixed(0)}`;

function topOutline(meshIdx) {
  const { pts, idx } = readMesh(meshIdx);
  const tris = [];
  if (idx) for (let i = 0; i < idx.length; i += 3) tris.push([idx[i], idx[i + 1], idx[i + 2]]);
  else for (let i = 0; i < pts.length; i += 3) tris.push([i, i + 1, i + 2]);
  // remap indices to position keys (merge duplicates)
  const keyOf = new Map();
  const remap = (v) => {
    const k = pk(pts[v]);
    if (!keyOf.has(k)) keyOf.set(k, keyOf.size);
    return keyOf.get(k);
  };
  const T = tris.map(([a, b, c]) => [remap(a), remap(b), remap(c)]);
  const P = [...keyOf.keys()].map((k) => k.split(',').map(Number));
  // Dedup tris: some kit exports (Road1_90deg) repeat the SAME face several
  // times; duplicate faces inflate the edge-count map so every edge looks
  // shared (boundary = 0) and every level gets skipped — the piece then
  // contributes nothing to the dump.
  const seenT = new Set();
  const Tu = [];
  for (const t of T) {
    const k = [...t].sort((a, b) => a - b).join('|');
    if (seenT.has(k)) continue;
    seenT.add(k);
    Tu.push(t);
  }
  // upward-facing tris, bucketed by y level
  const up = [];
  for (const t of Tu) {
    const A = P[t[0]], B = P[t[1]], C = P[t[2]];
    const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2];
    const vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
    const ny = uz * vx - ux * vz;
    const len = Math.hypot(uy * vz - uz * vy, ny, ux * vy - uy * vx);
    if (len < 1e-9) continue;
    if (ny / len > 0.9) up.push([...t, (A[1] + B[1] + C[1]) / 3]);
  }
  const byY = new Map();
  for (const t of up) {
    const k = Math.round(t[3]);
    if (!byY.has(k)) byY.set(k, []);
    byY.get(k).push(t);
  }
  const levels = [];
  for (const [y, ts] of [...byY.entries()].sort((a, b) => b[0] - a[0])) {
    if (ts.length < 2) continue;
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
      segs.push([P[u], P[v]]);
    }
    if (segs.length === 0) continue;
    levels.push({ y, tris: ts.length, segs: mergeCollinear(segs) });
    if (levels.length >= 3) break;
  }
  return levels;
}

function mergeCollinear(segs) {
  // merge segments that are collinear and contiguous into polylines
  const tol = 2.0;
  const keyOf = (p) => `${p[0].toFixed(0)},${p[1].toFixed(0)},${p[2].toFixed(0)}`;
  const adj = new Map();
  segs.forEach((s, i) => {
    for (const p of [s[0], s[1]]) {
      const k = keyOf(p);
      if (!adj.has(k)) adj.set(k, []);
      adj.get(k).push(i);
    }
  });
  const used = new Array(segs.length).fill(false);
  const polys = [];
  const dirOf = (s, from) => {
    const [a, b] = from === s[0] ? [s[0], s[1]] : [s[1], s[0]];
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const l = Math.hypot(...d) || 1;
    return d.map((v) => v / l);
  };
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const chain = [segs[i]];
    let head = segs[i][0], tail = segs[i][1];
    let grew = true;
    while (grew) {
      grew = false;
      // extend at tail
      for (const j of adj.get(keyOf(tail)) ?? []) {
        if (used[j]) continue;
        const s = segs[j];
        const d0 = dirOf(segs[i], chain[0]);
        const d1 = dirOf(s, s[0]);
        // continuation: s must start at tail (or end at tail) and be collinear
        const startsAtTail = keyOf(s[0]) === keyOf(tail);
        const other = startsAtTail ? s[1] : s[0];
        const nd = [other[0] - tail[0], other[1] - tail[1], other[2] - tail[2]];
        const nl = Math.hypot(...nd) || 1;
        const dot = Math.abs((nd[0] / nl) * d0[0] + (nd[1] / nl) * d0[1] + (nd[2] / nl) * d0[2]);
        if (dot > 0.998) {
          used[j] = true;
          if (startsAtTail) { chain.push(s); tail = other; } else { chain.unshift(s); head = other; }
          grew = true;
          break;
        }
      }
      if (grew) continue;
      // extend at head
      for (const j of adj.get(keyOf(head)) ?? []) {
        if (used[j]) continue;
        const s = segs[j];
        const d0 = dirOf(segs[i], chain[0]);
        const startsAtHead = keyOf(s[1]) === keyOf(head);
        const other = startsAtHead ? s[0] : s[1];
        const nd = [head[0] - other[0], head[1] - other[1], head[2] - other[2]];
        const nl = Math.hypot(...nd) || 1;
        const dot = Math.abs((nd[0] / nl) * d0[0] + (nd[1] / nl) * d0[1] + (nd[2] / nl) * d0[2]);
        if (dot > 0.998) {
          used[j] = true;
          if (startsAtHead) { chain.unshift(s); head = other; } else { chain.push(s); head = other; }
          grew = true;
          break;
        }
      }
    }
    polys.push(chain);
  }
  polys.sort((a, b) => b.length - a.length);
  return polys;
}

const rootIdx = nodes.findIndex((n) => n.name === 'RootNode');
function visit(i, path) {
  const n = nodes[i];
  if (!n) return;
  const name = n.name ?? `#`;
  const here = [...path, name];
  const topName = path[path.length - 1];
  if (n.mesh != null && !SKIP.test(name) && (!only || only.includes(topName))) {
    const levels = topOutline(n.mesh);
    if (levels.length) {
      out.push(`\n=== ${here.slice(1).join(' / ')}`);
      for (const lv of levels) {
        out.push(`  level y=${lv.y} (${lv.tris} tris):`);
        for (const poly of lv.segs) {
          const ptsStr = [poly[0][0], ...poly.map((s) => s[1])].map((p) => `(${p[0]},${p[1]},${p[2]})`).join(' -> ');
          out.push(`    poly(${poly.length}): ${ptsStr}`);
        }
      }
    }
  }
  for (const c of n.children ?? []) visit(c, here);
}
for (const ri of nodes[rootIdx].children ?? []) visit(ri, ['RootNode']);
// argv[4] (optional): output path — defaults to the committed dump. Filtered
// runs should pass a temp path; an accidental overwrite of the committed dump
// happened once (2026-12-15) because the path was hardcoded.
const outFile = process.argv[4] ?? 'tools/modular-ports-dump.txt';
writeFileSync(outFile, out.join('\n'), 'utf8');
console.log(`wrote ${outFile} (${out.length} lines)`);