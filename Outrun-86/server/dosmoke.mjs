// dosmoke.mjs — raw-protocol smoke for ANY endpoint speaking the server.mjs
// wire protocol: the node relay or the Cloudflare DO relay (worker.ts).
//
// Usage:
//   node server/dosmoke.mjs [wsUrl]     (default ws://localhost:8787)
//   e.g. against wrangler dev:
//     npm run build && npx wrangler dev --port 8788
//     node server/dosmoke.mjs ws://localhost:8788/ws
//
// Checks: join → lowest-free ids · roster broadcast on join · binary relay
// framing [senderId][25-byte snapshot] with faithful fields · un-joined
// socket's binary dropped · garbage JSON doesn't kill the room · leave →
// roster shrinks. Prints PASS/FAIL, exits with the matching code.
import WebSocket from 'ws';
import { encodeSnapshot, decodeSnapshot, SNAPSHOT_BYTES } from './codec.mjs';

const URL_ = process.argv[2] ?? 'ws://localhost:8787';
let failures = 0;
function check(name, ok, detail = '') {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
}

const guard = setTimeout(() => { console.error('dosmoke: overall timeout'); process.exit(1); }, 15000);

function connect(name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL_);
    ws.binaryType = 'arraybuffer';
    ws.racerName = name;
    ws.on('error', reject);
    ws.on('open', () => resolve(ws));
  });
}

/** Join and resolve with the first JSON message (the server's 'joined'). */
function join(ws, room) {
  return new Promise((resolve) => {
    ws.send(JSON.stringify({ t: 'join', room, name: ws.racerName }));
    ws.once('message', (d) => resolve(JSON.parse(textOf(d))));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The ws library may hand text frames over as Buffer (not string) depending
// on binaryType — the isBin flag from the emitter is the reliable
// discriminator. Normalize both ways.
const textOf = (d) => (typeof d === 'string' ? d : Buffer.from(d).toString('utf8'));
const bytesOf = (d) => {
  if (d instanceof ArrayBuffer) return new Uint8Array(d);
  if (Buffer.isBuffer(d)) return new Uint8Array(d);
  return new Uint8Array(d.buffer ?? d, d.byteOffset ?? 0, d.byteLength ?? d.length);
};

async function main() {
  console.log(`\n[dosmoke] endpoint: ${URL_}`);
  const room = `dosmoke-${Date.now() % 100000}`;

  const a = await connect('alpha');
  const rostersA = [];
  a.on('message', (d, isBin) => {
    if (!isBin) {
      try { const m = JSON.parse(textOf(d)); if (m.t === 'roster') rostersA.push(m); } catch { /* ignore */ }
    }
  });
  const ja = await join(a, room);
  check('alpha joined with id 1', ja.t === 'joined' && ja.id === 1, JSON.stringify(ja));

  const b = await connect('bravo');
  const binB = [];
  b.on('message', (d, isBin) => { if (isBin) binB.push(bytesOf(d)); });
  const jb = await join(b, room);
  check('bravo joined with id 2 (lowest free)', jb.t === 'joined' && jb.id === 2, JSON.stringify(jb));
  await sleep(300); // let roster broadcasts land
  const lastA = rostersA.at(-1);
  check('alpha roster lists both players',
    !!lastA && lastA.players.length === 2 &&
    lastA.players.some((p) => p.id === 2 && p.name === 'bravo'),
    JSON.stringify(lastA ?? null));

  // Charlie connects but NEVER joins → its binary must be dropped silently.
  const c = await connect('charlie');
  const state = { id: 1, x: 12.5, y: 0.5, z: -3.25, yaw: 1.75, speed: 42, throttle: 0.8, brake: 0.1, steer: -0.4 };
  const enc = encodeSnapshot(state);
  c.send(Buffer.from(enc)); // un-joined → drop (mirror server.mjs)
  await sleep(150);
  check('un-joined socket binary dropped (no crash)', binB.length === 0);

  // Alpha sends the raw 25-byte snapshot; bravo must receive
  // [1-byte senderId][SNAPSHOT_BYTES] with faithful fields.
  a.send(Buffer.from(enc));
  await sleep(250);
  const frame = binB.at(-1);
  let decoded = null;
  try { decoded = decodeSnapshot(frame.subarray(1, 1 + SNAPSHOT_BYTES)); } catch { /* length wrong */ }
  check('bravo received one relayed frame', binB.length === 1, `frames: ${binB.length}`);
  check('frame prefixed with sender id', !!frame && frame[0] === ja.id, frame ? `id byte ${frame[0]}` : 'no frame');
  check('snapshot fields round-trip through the relay', !!decoded &&
    Math.abs(decoded.x - state.x) < 1e-4 && Math.abs(decoded.yaw - state.yaw) < 1e-4 &&
    Math.abs(decoded.speed - state.speed) < 1e-3 && Math.abs(decoded.steer - state.steer) < 1e-3,
    decoded ? `x=${decoded.x.toFixed(2)} yaw=${decoded.yaw.toFixed(3)}` : 'decode failed');

  // Garbage JSON must not kill the room: a valid frame still arrives after.
  binB.length = 0;
  a.send('{not json');
  a.send(Buffer.from([1, 2, 3])); // short binary — relayed as-is by design; ignore it
  await sleep(100);
  a.send(Buffer.from(enc));
  await sleep(250);
  check('room survives garbage JSON (frame still relayed)', binB.some((f) => f.length === 1 + SNAPSHOT_BYTES),
    `frames: ${binB.map((f) => f.length).join(',')}`);

  // Bravo leaves → alpha's roster shrinks to one.
  b.close();
  await sleep(300);
  const lastA2 = rostersA.at(-1);
  check('roster shrinks after leave',
    !!lastA2 && lastA2.players.length === 1 && lastA2.players[0].id === ja.id,
    JSON.stringify(lastA2 ?? null));

  a.close(); c.close();
  clearTimeout(guard);
  console.log(failures === 0 ? '\nPASS (0 failures)' : `\nFAIL (${failures} failures)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
