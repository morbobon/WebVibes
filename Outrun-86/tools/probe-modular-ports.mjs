// One-off probe #2: for every top-level piece in modular-roads.glb, extract the
// DRIVE-SURFACE mesh (material Road1Surface / Road2Surface) in piece-local
// space and dump:
//   • surface bbox + drive-surface y (top of the road slab)
//   • boundary-edge loops of the surface triangulation (the open ends = ports)
//   • guardrail/other-mesh bbox extents (clearance info)
// Units: raw glTF units (the kit is centimetre-scale).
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
const accessors = json.accessors ?? [];
const bufferViews = json.bufferViews ?? [];
const materials = json.materials ?? [];

function matIndex(mesh) {
  const out = new Set();
  for (const p of mesh.primitives ?? []) if (p.material != null) out.add(p.material);
  return [...out];
}

function readPosition(mesh, primIdx = 0) {
  const prim = mesh.primitives[primIdx];
  const acc = accessors[prim.attributes.POSITION];
  const bv = bufferViews[acc.bufferView];
  const start = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const stride = bv.byteStride ?? 12;
  const pts = [];
  for (let i = 0; i < acc.count; i++) {
    const o = start + i * stride;
    pts.push([bin.readFloatLE(o), bin.readFloatLE(o + 4), bin.readFloatLE(o + 8)]);
  }
  return { pts, indices: prim.indices != null ? readIndices(prim.indices) : null };
}
function readIndices(accIdx) {
  const acc = accessors[accIdx];
  const bv = bufferViews[acc.bufferView];
  const start = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const out = [];
  if (acc.componentType === 5125) {
    for (let i = 0; i < acc.count; i++) out.push(bin.readUInt32LE(start + i * 4));
  } else if (acc.componentType === 5123) {
    for (let i = 0; i < acc.count; i++) out.push(bin.readUInt16LE(start + i * 2));
  } else {
    for (let i = 0; i < acc.count; i++) out.push(bin.readUInt8(start + i));
  }
  return out;
}

const key = (p) => `${p[0].toFixed(1)},${p[1].toFixed(1)},${p[2].toFixed(1)}`;

function surfaceStats(meshIdx) {
  const mesh = meshes[meshIdx];
  const prim = mesh.primitives[0];
  const { pts, indices } = readPosition(mesh);
  const tris = [];
  if (indices) for (let i = 0; i < indices.length; i += 3) tris.push([indices[i], indices[i + 1], indices[i + 2]]);
  else for (let i = 0; i < pts.length; i += 3) tris.push([i, i + 1, i + 2]);
  // boundary edges (used once)
  const edgeCount = new Map();
  for (const [a, b, c] of tris) {
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const k = u < v ? `${u}|${v}` : `${v}|${u}`;
      edgeCount.set(k, (edgeCount.get(k) ?? 0) + 1);
    }
  }
  const boundary = [];
  for (const [k, n] of edgeCount) if (n === 1) {
    const [u, v] = k.split('|').map(Number);
    boundary.push([u, v]);
  }
  // cluster boundary edges into loops (union-find on vertex indices)
  const parent = new Map();
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  for (const v of new Set(boundary.flat())) parent.set(v, v);
  for (const [u, v] of boundary) union(u, v);
  const loops = new Map();
  for (const [u, v] of boundary) {
    const r = find(u);
    if (!loops.has(r)) loops.set(r, []);
    loops.get(r).push([u, v]);
  }
  // bbox + top-y histogram of surface vertices
  let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const yTop = new Map();
  for (const p of pts) {
    for (let k = 0; k < 3; k++) { if (p[k] < min[k]) min[k] = p[k]; if (p[k] > max[k]) max[k] = p[k]; }
    const b = Math.round(p[1]);
    yTop.set(b, (yTop.get(b) ?? 0) + 1);
  }
  // the drive surface = highest populated y bin (top of slab)
  let topY = -Infinity;
  for (const [y, n] of yTop) if (n >= 4 && y > topY) topY = y;
  // loop summaries: each loop as a list of segments in raw units
  const loopOut = [];
  for (const edges of loops.values()) {
    const segs = edges.map(([u, v]) => {
      const a = pts[u], b = pts[v];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      return { a, b, len };
    }).sort((s, t) => t.len - s.len);
    loopOut.push(segs);
  }
  loopOut.sort((a, b) => b.length - a.length);
  return { tris: tris.length, verts: pts.length, min, max, topY, loops: loopOut };
}

const rootIdx = nodes.findIndex((n) => n.name === 'RootNode');
function nodeMat(n) {
  const t = n.translation ?? [0, 0, 0];
  return { tx: t[0], ty: t[1], tz: t[2], rx: n.rotation, s: n.scale };
}

// Walk: pieces are direct children of RootNode; nested Road1/Road1_1 arm nodes
// live inside intersections. Report every node that directly owns a surface mesh.
function visit(i, depth, path, offset) {
  const n = nodes[i];
  if (!n) return;
  const m = nodeMat(n);
  const here = [...path, n.name ?? `#${i}`];
  if (n.mesh != null) {
    const mi = matIndex(meshes[n.mesh]);
    const isSurf = mi.some((mm) => /surface/i.test(materials[mm]?.name ?? ''));
    if (isSurf) {
      const st = surfaceStats(n.mesh);
      console.log(`\n=== ${here.join(' / ')} (mesh ${n.mesh}, mats ${mi.map((x) => materials[x].name).join(',')})`);
      console.log(`  node T=${m.tx},${m.ty},${m.tz} rot=${m.rx ? m.rx.map((v) => v.toFixed(2)).join(',') : 'none'} scale=${m.s ? m.s.join(',') : 'none'}`);
      console.log(`  surface: verts=${st.verts} tris=${st.tris} bbox=[${st.min.map((v) => v.toFixed(0))}]..[${st.max.map((v) => v.toFixed(0))}] topY=${st.topY}`);
      st.loops.forEach((segs, li) => {
        const total = segs.reduce((s, x) => s + x.len, 0);
        console.log(`  loop${li}: ${segs.length} edges, totalLen=${total.toFixed(0)}`);
        // print the 6 longest segments of each loop (caps + long sides stand out)
        for (const s of segs.slice(0, 6)) {
          console.log(`    seg len=${s.len.toFixed(1)} a=(${s.a.map((v) => v.toFixed(1)).join(',')}) b=(${s.b.map((v) => v.toFixed(1)).join(',')})`);
        }
        if (segs.length > 6) {
          // tessellated arcs: summarize endpoints of the arc runs
          const first = segs[segs.length - 1], last = segs[0];
          console.log(`    ... +${segs.length - 6} shorter (arc tessellation?)`);
        }
      });
    }
  }
  for (const k of n.children ?? []) visit(k, depth + 1, here, offset);
}
for (const ri of nodes[rootIdx].children ?? []) visit(ri, 0, ['RootNode'], 0);

// Also: non-surface mesh bboxes per piece (guardrails etc.) — quick pass
console.log('\n--- guardrail/other extents per piece ---');
function visit2(i, depth) {
  const n = nodes[i];
  if (!n) return;
  if (depth <= 1 && n.mesh != null) {
    const mi = matIndex(meshes[n.mesh]);
    const isSurf = mi.some((mm) => /surface/i.test(materials[mm]?.name ?? ''));
    if (!isSurf) {
      const { pts } = readPosition(meshes[n.mesh]);
      let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (const p of pts) for (let k = 0; k < 3; k++) { if (p[k] < min[k]) min[k] = p[k]; if (p[k] > max[k]) max[k] = p[k]; }
      console.log(`${'  '.repeat(depth)}${n.name}: [${min.map((v) => v.toFixed(0))}]..[${max.map((v) => v.toFixed(0))}]`);
    }
  }
  for (const k of n.children ?? []) visit2(k, depth + 1);
}
for (const ri of nodes[rootIdx].children ?? []) visit2(ri, 0);