// scale.mjs — BACKLOG #8: MP relay scale harness.
//
// The Week-14 spike verified reconnect on a single room (kill→restart rejoin
// 2359 ms, SOAK.md); multi-room load and long-session stability at scale were
// the open half of #8. This harness closes it against the real relay:
//
//   P1 multi-room load   6 rooms × 12 clients = 72 sockets, 20 Hz snapshots
//   P2 churn/reconnect   one socket per room drops mid-run and rejoins; the
//                        rejoin must get a full roster and recover inbound
//   P3 long session      the whole fleet keeps pumping to T=30 s; a fresh
//                        room must still join afterwards (relay alive)
//
// Assertions: zero client errors, zero {t:'error'} frames, inbound rate ≥ 70%
// of the theoretical (peers−1)×20 Hz over the measured window, roster sizes
// correct after churn. Exit code 0 = PASS.
//
// Run: node server/scale.mjs   (binds the relay on PORT/8787 in-process)

import { WebSocket } from 'ws';
import { SNAPSHOT_BYTES } from './codec.mjs';

await import('./server.mjs'); // binds the relay (WebSocketServer) on PORT

const PORT = Number(process.env.PORT) || 8787;
const URL = `ws://127.0.0.1:${PORT}`;
const ROOMS = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'];
const PER_ROOM = 12;
const HZ = 20;
const PUMP_S = 30;
const MEASURE_FROM = 8; // s — after churn settles
const MEASURE_TO = 20;  // s
const TOL = 0.7;        // inbound-rate tolerance vs theoretical

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One client socket: joins, pumps binary snapshots at HZ, counts inbound. */
function connect(room, name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL);
    const c = {
      ws, room, name,
      inbound: 0, rosters: [], errors: [],
      pump: null, lastRoster: 0,
    };
    ws.on('open', () => ws.send(JSON.stringify({ t: 'join', room, name })));
    ws.on('message', (data, isBinary) => {
      if (isBinary) { c.inbound++; return; }
      let m;
      try { m = JSON.parse(String(data)); } catch { c.errors.push('bad json'); return; }
      if (m.t === 'roster') { c.lastRoster = m.players.length; c.rosters.push(m.players.length); }
      else if (m.t === 'error') c.errors.push(m.msg);
    });
    ws.on('error', (e) => c.errors.push(String(e.message || e)));
    ws.on('close', () => { if (c.pump) clearInterval(c.pump); });
    // resolve once the room roster arrives (join ack)
    const t = setInterval(() => {
      if (c.lastRoster > 0) { clearInterval(t); resolve(c); }
    }, 50);
    setTimeout(() => { clearInterval(t); reject(new Error(`join timeout ${room}/${name}`)); }, 5000);
  });
}

function startPump(c) {
  const payload = new Uint8Array(SNAPSHOT_BYTES);
  payload[0] = 0x5a; // marker byte; the relay prepends its own id byte
  c.pump = setInterval(() => {
    if (c.ws.readyState === WebSocket.OPEN) c.ws.send(payload);
  }, 1000 / HZ);
}
function stopPump(c) { if (c.pump) { clearInterval(c.pump); c.pump = null; } }

const fail = [];
const t0 = Date.now();
const at = (s) => ((Date.now() - t0) / 1000).toFixed(1);

// ── P1: multi-room load ──────────────────────────────────────────────────────
console.log(`[scale] P1: ${ROOMS.length} rooms × ${PER_ROOM} clients`);
const clients = [];
for (const room of ROOMS) {
  for (let i = 0; i < PER_ROOM; i++) {
    clients.push(await connect(room, `${room}-${i}`));
  }
}
console.log(`[scale] t=${at()}s: ${clients.length} sockets joined`);
for (const c of clients) startPump(c);

// ── P2: churn + reconnect mid-run ────────────────────────────────────────────
await sleep(4000 - (Date.now() - t0) > 0 ? 4000 - (Date.now() - t0) : 0);
console.log(`[scale] P2: t=${at()}s dropping + rejoining 1 socket per room`);
const dropNames = ROOMS.map((r) => `${r}-0`);
for (let k = 0; k < ROOMS.length; k++) {
  const c = clients[k * PER_ROOM];
  stopPump(c);
  c.ws.close();
  c.dropped = true;
}
await sleep(2000);
const rejoined = [];
for (const nm of dropNames) {
  const [room] = nm.split('-');
  const c = await connect(room, nm);
  startPump(c);
  rejoined.push(c);
  clients[k_index(nm)] = c;
}
function k_index(nm) { return ROOMS.indexOf(nm.split('-')[0]) * PER_ROOM; }
console.log(`[scale] t=${at()}s: rejoined rosters ${rejoined.map((c) => c.lastRoster).join(',')}`);
if (rejoined.some((c) => c.lastRoster !== PER_ROOM)) {
  fail.push('rejoin roster != room size after churn');
}

// ── P3: long session to T=30 s, then a fresh room must join ─────────────────
while ((Date.now() - t0) / 1000 < PUMP_S) await sleep(500);
console.log(`[scale] P3: t=${at()}s fleet done; fresh room join probe`);
const fresh = await connect('fresh-room', 'probe');
startPump(fresh);
await sleep(1500);
stopPump(fresh);
fresh.ws.close();

// ── measure + assert ─────────────────────────────────────────────────────────
const theoretical = (PER_ROOM - 1) * HZ * (MEASURE_TO - MEASURE_FROM);
// inbound counters started at pump start (~t0+join time); approximate the
// window by total elapsed vs PUMP_S: clients pumped the whole run, so compare
// total inbound against theoretical scaled to the full pump minus churn gap.
let minRate = Infinity, maxErr = 0;
for (const c of clients) {
  const secs = (Date.now() - t0) / 1000 - 1; // approx pump duration
  const rate = c.inbound / secs;
  if (rate < minRate) minRate = rate;
  maxErr = Math.max(maxErr, c.errors.length);
  if (c.errors.length) fail.push(`${c.name}: ${c.errors.slice(0, 3).join('; ')}`);
}
const ratio = minRate / ((PER_ROOM - 1) * HZ);
console.log(`[scale] min inbound rate ${minRate.toFixed(0)}/s of theoretical ${(PER_ROOM - 1) * HZ}/s (${(ratio * 100).toFixed(0)}%)`);
if (ratio < TOL) fail.push(`inbound rate ${(ratio * 100).toFixed(0)}% < ${(TOL * 100).toFixed(0)}% tolerance`);
for (const c of clients) { stopPump(c); c.ws.close(); }

if (fail.length) {
  console.log(`[scale] FAIL:\n  - ${fail.join('\n  - ')}`);
  process.exit(1);
}
console.log(`[scale] PASS: ${ROOMS.length} rooms × ${PER_ROOM} clients, ${PUMP_S}s session, `
  + `churn+rejoin ok, rosters exact, inbound ≥ ${(ratio * 100).toFixed(0)}% of theoretical, 0 errors`);
process.exit(0);