// tools/gen-metro-layout.mjs — Metro rebuild layout generator (M2).
// Run: node tools/gen-metro-layout.mjs   (writes src/world/metroLayout.ts)
//
// Solves the flat ring circuit (docs/metro-rebuild-build-plan.md §1/§2-M2):
//   • straights = kit Road1 pieces (the ONLY complete piece in the pack:
//     64/64 verts referenced; drive 10 m, ports z=±5 m, vertical cuts —
//     verified against tools/modular-ports-dump.txt).
//   • corners = procedural infill matching the kit cross-section (the kit's
//     elbow inventory is broken: Road1_90deg orphaned verts + missing faces;
//     Road1_45deg drive strip missing between two stub quads — plan §0,
//     decision 3 fallback TRIGGERED with evidence 2026-12-16).
//   • ring = L×L rectangle; corners inset p m from each ref; straights fill
//     each edge to an exact multiple of 10 m (N integer, verified below).
//   • every joint is VERIFIED from the EMITTED placements (port-centre
//     distance < 1 cm, opposing normals, equal widths) — the generator exits
//     1 on any violation. The file is regenerated, never hand-edited.
//
// Corner canonical frame = SE ref (H,−H); corner k is the same geometry
// rotated k·90° about the origin (proper rotations only — refs in rotation
// order [SE, SW, NW, NE]). Canonical ports: A on the edge at ref.z facing
// −x; B on the edge at ref.x facing +z. Travel order around the ring is
// k = 0 (SE) → 3 (NE) → 2 (NW) → 1 (SW) → 0.
//
// Corner bands (canonical SE coords, ref (H,−H), p=15, w=10, c=1; the actual
// polygons live in src/world/kitRoads.ts cornerBands()):
//   drive      port-A cut → inner chord → port-B cut → outer chord  +0.05
//   outer curb full outer-corner sweep (chord → ±(w+c) L boundary)  +0.15
//   inner curb chord → 1 m port-B cut → 45° boundary → port-A cut   +0.15
//   rails      0.25 m bands hugging BOTH chords (kit: Guardrail1/2 at
//              x ±5.00..5.25, y 0.138..1.238 — both sides of the road)
// Miter chords are 45° by construction; straight-side cuts stay vertical at
// the port planes so the kit straights (vertical cuts) mate flush; all bands
// share edges → contiguous, no overlap, no gap.
const W = 10;          // kit drive width (m)
const C = 1;           // kit curb width (m)
const P = 15;          // corner port inset from the rectangle ref (m)
const NOMINAL = 400;   // nominal edge length (m)
const RUN = 2;         // spine sample spacing (m)

// ── ring solve ────────────────────────────────────────────────────────────
const N = Math.round((NOMINAL - 2 * P) / 10);       // straights per edge
const L = 2 * P + N * 10;
if (!Number.isInteger(N) || N < 1 || N * 10 !== L - 2 * P) {
  console.error(`generator: straight count is not an integer (N=${N})`);
  process.exit(1);
}
const H = L / 2;
const REFS = [[H, -H], [-H, -H], [-H, H], [H, H]];  // rotation order k=0..3
console.log(`ring: ${L}×${L} m, N=${N} straights/edge, p=${P}`);

// ── placements: 4 edges × N kit straights ─────────────────────────────────
// Road1 local ports face ±z; yaw 90° lays the piece along x, yaw 0 along z.
const placements = [];
for (let k = 0; k < N; k++) {
  const c = -H + P + 5 + 10 * k;                    // centre along the edge
  placements.push({ piece: 'straight', x: c, z: -H, yawDeg: 90 });   // south
  placements.push({ piece: 'straight', x: H, z: c, yawDeg: 0 });     // east
  placements.push({ piece: 'straight', x: -c, z: H, yawDeg: 90 });   // north
  placements.push({ piece: 'straight', x: -H, z: -c, yawDeg: 0 });   // west
}

// ── port frames ───────────────────────────────────────────────────────────
// Road1 (template space, m): drive top y=0.05; ports z=±5; drive x −5..5.
const STRAIGHT_PORTS = [
  { cx: 0, cz: -5, nx: 0, nz: -1 },   // local −z port
  { cx: 0, cz: 5, nx: 0, nz: 1 },    // local +z port
];
// rotY(θ): x' = x cosθ + z sinθ; z' = −x sinθ + z cosθ.
function rot(x, z, deg) {
  const a = (deg * Math.PI) / 180;
  const ca = Math.cos(a), sa = Math.sin(a);
  return { x: x * ca + z * sa, z: -x * sa + z * ca };
}
function straightPortWorld(pl, port) {
  const c = rot(port.cx, port.cz, pl.yawDeg);
  const n = rot(port.nx, port.nz, pl.yawDeg);
  return { cx: pl.x + c.x, cz: pl.z + c.z, nx: n.x, nz: n.z, w: W };
}
// Corner k ports: A = ref + rot(−P,0) facing rot(−1,0);
//                  B = ref + rot(0,+P) facing rot(0,+1).
function cornerPorts(k) {
  const [rx, rz] = REFS[k];
  const a = rot(-P, 0, 90 * k);
  const b = rot(0, P, 90 * k);
  const na = rot(-1, 0, 90 * k);
  const nb = rot(0, 1, 90 * k);
  return [
    { cx: rx + a.x, cz: rz + a.z, nx: na.x, nz: na.z, w: W },
    { cx: rx + b.x, cz: rz + b.z, nx: nb.x, nz: nb.z, w: W },
  ];
}

// ── joints (from the EMITTED numbers, never by construction) ──────────────
const byYaw = (pred) => placements.filter(pred);
const south = byYaw((p) => p.z === -H && p.yawDeg === 90).sort((a, b) => a.x - b.x);
const east = byYaw((p) => p.x === H && p.yawDeg === 0).sort((a, b) => a.z - b.z);
const north = byYaw((p) => p.z === H && p.yawDeg === 90).sort((a, b) => b.x - a.x);
const west = byYaw((p) => p.x === -H && p.yawDeg === 0).sort((a, b) => b.z - a.z);
for (const [name, list] of [['south', south], ['east', east], ['north', north], ['west', west]]) {
  if (list.length !== N) {
    console.error(`generator: edge ${name} has ${list.length} straights, want ${N}`);
    process.exit(1);
  }
}
const joints = [];
// Edge-internal chains. Travel: south +x, east +z, north −x, west −z.
// The piece's OUT port (facing travel direction): south/east yaw-90/0 →
// local +z; north/west → local −z.
const edgeChains = [
  { name: 'south', list: south, out: 1 },
  { name: 'east', list: east, out: 1 },
  { name: 'north', list: north, out: 0 },
  { name: 'west', list: west, out: 0 },
];
for (const ch of edgeChains) {
  for (let i = 0; i < ch.list.length - 1; i++) {
    joints.push({
      edge: ch.name,
      a: straightPortWorld(ch.list[i], STRAIGHT_PORTS[ch.out]),
      b: straightPortWorld(ch.list[i + 1], STRAIGHT_PORTS[1 - ch.out]),
      aSide: { k: 0, i: placements.indexOf(ch.list[i]), p: ch.out },
      bSide: { k: 0, i: placements.indexOf(ch.list[i + 1]), p: 1 - ch.out },
    });
  }
}
// Straight↔corner attaches (travel order SE→NE→NW→SW = k 0,3,2,1):
// list = the edge chain; end = which end meets the corner; lp = the piece's
// local port facing the corner.
const attaches = [
  { k: 0, port: 0, list: south, end: 'last', lp: 1 },  // SE A ← south east end
  { k: 0, port: 1, list: east, end: 'first', lp: 0 },  // SE B ← east south end
  { k: 3, port: 0, list: east, end: 'last', lp: 1 },   // NE A ← east north end
  { k: 3, port: 1, list: north, end: 'first', lp: 1 }, // NE B ← north east end
  { k: 2, port: 0, list: north, end: 'last', lp: 0 },  // NW A ← north west end
  { k: 2, port: 1, list: west, end: 'first', lp: 1 },  // NW B ← west north end
  { k: 1, port: 0, list: west, end: 'last', lp: 0 },   // SW A ← west south end
  { k: 1, port: 1, list: south, end: 'first', lp: 0 }, // SW B ← south west end
];
for (const at of attaches) {
  const piece = at.end === 'last' ? at.list[at.list.length - 1] : at.list[0];
  joints.push({
    edge: `corner${at.k}-port${at.port}`,
    a: straightPortWorld(piece, STRAIGHT_PORTS[at.lp]),
    b: cornerPorts(at.k)[at.port],
    aSide: { k: 0, i: placements.indexOf(piece), p: at.lp },
    bSide: { k: 1, i: at.k, p: at.port },
  });
}
let worst = 0;
let bad = 0;
for (const j of joints) {
  const d = Math.hypot(j.a.cx - j.b.cx, j.a.cz - j.b.cz);
  const dot = j.a.nx * j.b.nx + j.a.nz * j.b.nz;
  const wOk = Math.abs(j.a.w - j.b.w) < 1e-6;
  if (d > 0.01 || dot > -0.99 || !wOk) {
    bad++;
    console.error(`generator: BAD joint [${j.edge}] Δ=${d.toFixed(4)} m dot=${dot.toFixed(3)} wOk=${wOk}`);
  }
  worst = Math.max(worst, d);
}
if (bad > 0) {
  console.error(`generator: ${bad}/${joints.length} joints failed — NOT writing metroLayout.ts`);
  process.exit(1);
}
console.log(`joints: ${joints.length} verified, worst Δcentre ${worst.toFixed(6)} m`);

// ── spine centreline: corner chords + straight runs, RUN m steps ──────────
const TRAVEL_ORDER = [0, 3, 2, 1];
const spine = [];
const pushLine = (x0, z0, x1, z1) => {
  const len = Math.hypot(x1 - x0, z1 - z0);
  const n = Math.max(1, Math.round(len / RUN));
  for (let i = 0; i < n; i++) {
    const t = i / n;
    spine.push([+(x0 + (x1 - x0) * t).toFixed(3), +(z0 + (z1 - z0) * t).toFixed(3)]);
  }
};
for (let i = 0; i < 4; i++) {
  const k = TRAVEL_ORDER[i];
  const [cpA, cpB] = cornerPorts(k);
  const nextA = cornerPorts(TRAVEL_ORDER[(i + 1) % 4])[0];
  pushLine(cpA.cx, cpA.cz, cpB.cx, cpB.cz);   // corner chord
  pushLine(cpB.cx, cpB.cz, nextA.cx, nextA.cz); // straight run to next corner
}
let spawn = 0;
let bestD = Infinity;
for (let i = 0; i < spine.length; i++) {
  const [x, z] = spine[i];
  const d = Math.hypot(x, z + H);              // mid south edge (0,−H)
  if (d < bestD) { bestD = d; spawn = i; }
}
console.log(`spine: ${spine.length} points, spawnIndex ${spawn}`);

// ── emit ──────────────────────────────────────────────────────────────────
const f = (v) => {
  const s = (Object.is(v, -0) ? 0 : v).toFixed(3);
  return s.replace(/\.?0+$/, '') || '0';
};
const lines = [];
lines.push('// GENERATED FILE — tools/gen-metro-layout.mjs — do not hand-edit.');
lines.push(`// Metro rebuild M2 ring layout: ${L}×${L} m rectangle, ${N} kit straights per`);
lines.push(`// edge (10 m each), p=${P} m corner inset. ${joints.length} joints verified at`);
lines.push(`// generation (worst Δcentre ${worst.toFixed(6)} m). Corner geometry is`);
lines.push('// procedural (kitRoads.ts): the kit elbow inventory is broken (§0).');
lines.push('');
lines.push('export interface KitPlacement {');
lines.push("  piece: 'straight'; x: number; z: number; yawDeg: number;");
lines.push('}');
lines.push('');
lines.push('export const PLACEMENTS: readonly KitPlacement[] = [');
for (const p of placements) {
  lines.push(`  { piece: '${p.piece}', x: ${f(p.x)}, z: ${f(p.z)}, yawDeg: ${f(p.yawDeg)} },`);
}
lines.push('];');
lines.push('');
lines.push('/** Corner band constants (canonical SE frame; corner k = rot k·90°). */');
lines.push(`export const CORNER_REF: readonly [number, number] = [${f(H)}, ${f(-H)}];`);
lines.push(`export const CORNER_P = ${f(P)};`);
lines.push(`export const CORNER_W = ${f(W)};`);
lines.push(`export const CORNER_C = ${f(C)};`);
lines.push('');
lines.push('export const SPINE_POINTS: readonly [number, number][] = [');
for (const [x, z] of spine) lines.push(`  [${f(x)}, ${f(z)}],`);
lines.push('];');
lines.push('');
// Joint list for the runtime verifier (kitRoads.jointReport): each side is
// [kind, idx, portIdx] — kind 0 = straight (idx into PLACEMENTS), 1 = corner
// (idx 0..3), portIdx 0/1 = the piece's local −z / +z port (corners: A/B).
lines.push('export interface KitJointSide { k: 0 | 1; i: number; p: 0 | 1; }');
lines.push('export interface KitJointDef { edge: string; a: KitJointSide; b: KitJointSide; }');
lines.push('export const KIT_JOINTS: readonly KitJointDef[] = [');
const sideLit = (s) => `{ k: ${s.k}, i: ${s.i}, p: ${s.p} }`;
for (const j of joints) {
  lines.push(`  { edge: '${j.edge}', a: ${sideLit(j.aSide)}, b: ${sideLit(j.bSide)} },`);
}
lines.push('];');
lines.push('');
lines.push('export const SPAWN_INDEX = ' + spawn + ';');
lines.push('');
const { writeFileSync } = await import('node:fs');
writeFileSync(new URL('../src/world/metroLayout.ts', import.meta.url), lines.join('\n') + '\n', 'utf8');
console.log('wrote src/world/metroLayout.ts');
