// linktest.mjs — OUTRUN-86 Week 7 MP spike: standalone link/codec harness.
// Run: node server/linktest.mjs   (no browser needed)
//
// Proves the Week-7 DoD mechanics:
//   1. Codec round-trip: N random states encode/decode within tolerance.
//   2. Simulated 150 ms one-way link: real server on a test port, two ws
//      clients in one room. Client A sends 20 Hz binary snapshots for ~3 s;
//      delivery of A->B frames is delayed ~150 ms (buffered + timer re-emit).
//      Client B feeds a ~120 ms interpolation buffer and asserts:
//        (a) steady ~20 Hz stream,
//        (b) buffer holds >= 2 snapshots after warm-up,
//        (c) interpolated positions are continuous (no jumps > threshold).
// Prints PASS/FAIL and exits with the matching code.

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import WebSocket from 'ws';
import { encodeSnapshot, decodeSnapshot, SNAPSHOT_BYTES } from './codec.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEST_PORT = 8791;
const LINK_MS = 150; // simulated one-way latency
const TICK_MS = 50; // 20 Hz
const RUN_MS = 3000;
const BUF_MS = 120; // interpolation buffer depth
const WARMUP_MS = 600; // ignore assertions before this (link warm-up)

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
}

// ---------------------------------------------------------------- codec test
function codecTest() {
  console.log('\n[1] codec round-trip (200 random states)');
  const N = 200;
  const maxErr = { x: 0, y: 0, z: 0, yaw: 0, speed: 0, throttle: 0, brake: 0, steer: 0 };
  let idOk = true;
  for (let i = 0; i < N; i++) {
    const s = {
      id: i % 256,
      x: (Math.random() - 0.5) * 4000,
      y: Math.random() * 50,
      z: (Math.random() - 0.5) * 4000,
      yaw: (Math.random() - 0.5) * Math.PI * 4,
      speed: Math.random() * 120,
      throttle: Math.random(),
      brake: Math.random(),
      steer: Math.random() * 2 - 1,
    };
    const bytes = encodeSnapshot(s);
    if (bytes.length !== SNAPSHOT_BYTES) {
      idOk = false;
      break;
    }
    const d = decodeSnapshot(bytes);
    if (d.id !== s.id) idOk = false;
    maxErr.x = Math.max(maxErr.x, Math.abs(d.x - s.x));
    maxErr.y = Math.max(maxErr.y, Math.abs(d.y - s.y));
    maxErr.z = Math.max(maxErr.z, Math.abs(d.z - s.z));
    maxErr.yaw = Math.max(maxErr.yaw, Math.abs(d.yaw - s.yaw));
    maxErr.speed = Math.max(maxErr.speed, Math.abs(d.speed - s.speed));
    maxErr.throttle = Math.max(maxErr.throttle, Math.abs(d.throttle - s.throttle));
    maxErr.brake = Math.max(maxErr.brake, Math.abs(d.brake - s.brake));
    maxErr.steer = Math.max(maxErr.steer, Math.abs(d.steer - s.steer));
  }
  check('byte length == SNAPSHOT_BYTES', idOk);
  check('yaw within ±0.01 rad', maxErr.yaw <= 0.01, `max ${maxErr.yaw.toExponential(2)}`);
  check('speed within ±0.05 m/s', maxErr.speed <= 0.05, `max ${maxErr.speed.toExponential(2)}`);
  check('steer within ±0.01', maxErr.steer <= 0.01, `max ${maxErr.steer.toExponential(2)}`);
  check('x/y/z within ±0.01 m', Math.max(maxErr.x, maxErr.y, maxErr.z) <= 0.01,
    `max ${Math.max(maxErr.x, maxErr.y, maxErr.z).toExponential(2)}`);
  check('throttle/brake within ±0.005', Math.max(maxErr.throttle, maxErr.brake) <= 0.005,
    `max ${Math.max(maxErr.throttle, maxErr.brake).toFixed(4)}`);
}

// ------------------------------------------------------------- link harness
function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(HERE, 'server.mjs')], {
      env: { ...process.env, PORT: String(TEST_PORT) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
    const t = setTimeout(() => reject(new Error('server did not start')), 5000);
    child.stdout.on('data', (d) => {
      if (String(d).includes('listening')) {
        clearTimeout(t);
        resolve(child);
      }
    });
    child.on('exit', (code) => {
      if (code !== 0 && code !== null) reject(new Error(`server exited ${code}`));
    });
  });
}

function joinRoom(ws, room, name) {
  return new Promise((resolve, reject) => {
    const onMsg = (raw) => {
      try {
        const m = JSON.parse(String(raw));
        if (m.t === 'joined') {
          ws.off('message', onMsg);
          resolve(m);
        }
      } catch { /* ignore */ }
    };
    ws.on('message', onMsg);
    ws.on('error', reject);
    ws.send(JSON.stringify({ t: 'join', room, name }));
    setTimeout(() => reject(new Error(`join timeout (${name})`)), 3000);
  });
}

/**
 * Simulated link: wraps a ws so that every binary frame it receives is
 * delayed by `delayMs` before being re-emitted as 'link' (with the original
 * sender id prefix stripped, matching the server wire format).
 */
function attachDelayedLink(ws, delayMs) {
  const pending = [];
  ws.on('message', (data, isBinary) => {
    if (!isBinary) return;
    const buf = Buffer.from(data);
    const senderId = buf.readUInt8(0);
    const payload = buf.subarray(1);
    const timer = setTimeout(() => {
      pending.splice(pending.indexOf(entry), 1);
      ws.emit('link', { senderId, payload, at: performance.now() });
    }, delayMs);
    const entry = { timer };
    pending.push(entry);
  });
  ws._pendingLink = pending;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/** Interpolation buffer: render at (now - BUF_MS), lerp between bracketing samples. */
function makeInterpBuffer() {
  const samples = []; // {t, x, y, z, yaw}
  return {
    push(t, s) {
      samples.push({ t, x: s.x, y: s.y, z: s.z, yaw: s.yaw });
      // Drop samples older than buffer depth + slack.
      while (samples.length > 2 && t - samples[0].t > BUF_MS * 4) samples.shift();
    },
    /** @returns interpolated state at renderTime, or null if not enough data */
    sample(renderTime) {
      if (samples.length < 2) return null;
      if (renderTime <= samples[0].t) return samples[0];
      const last = samples[samples.length - 1];
      if (renderTime >= last.t) return last;
      for (let i = 1; i < samples.length; i++) {
        if (samples[i].t >= renderTime) {
          const a = samples[i - 1];
          const b = samples[i];
          const span = b.t - a.t;
          // Timer-stalled links can cluster arrivals into micro-spans (a
          // background-throttled host re-emits the delayed frames in bursts);
          // stepping a whole segment inside one render tick reads as a jump.
          // Hold `a` across micro-spans instead of interpolating them.
          const f = span < 0.005 ? 0 : Math.min(1, Math.max(0, (renderTime - a.t) / span));
          return { x: lerp(a.x, b.x, f), y: lerp(a.y, b.y, f), z: lerp(a.z, b.z, f), yaw: lerp(a.yaw, b.yaw, f) };
        }
      }
      return last;
    },
    get count() {
      return samples.length;
    },
  };
}

async function linkTest() {
  console.log('\n[2] simulated 150 ms link + 120 ms interpolation buffer');
  const server = await startServer();
  const url = `ws://localhost:${TEST_PORT}`;
  const wsA = new WebSocket(url);
  const wsB = new WebSocket(url);
  await Promise.all([
    new Promise((res, rej) => { wsA.on('open', res); wsA.on('error', rej); }),
    new Promise((res, rej) => { wsB.on('open', res); wsB.on('error', rej); }),
  ]);

  const joinedA = await joinRoom(wsA, 'linktest', 'A');
  const joinedB = await joinRoom(wsB, 'linktest', 'B');
  check('both clients joined room', joinedA.id === 1 && joinedB.id === 2,
    `A=${joinedA.id} B=${joinedB.id}`);

  // Roster broadcast check.
  const roster = await new Promise((resolve) => {
    wsB.on('message', function onMsg(raw) {
      try {
        const m = JSON.parse(String(raw));
        if (m.t === 'roster') { wsB.off('message', onMsg); resolve(m); }
      } catch { /* ignore */ }
    });
    setTimeout(() => resolve(null), 2000);
  });
  check('roster broadcast received', !!roster && roster.players.length === 2,
    roster ? `${roster.players.length} players` : 'none');

  // B: delayed link + interpolation buffer.
  attachDelayedLink(wsB, LINK_MS);
  const buf = makeInterpBuffer();
  const arrivals = []; // arrival times of B-side snapshots
  let minBufAfterWarmup = Infinity;
  let maxJump = 0;
  let lastRender = null;
  let renderCount = 0;
  const t0 = performance.now();

  const onLink = ({ senderId, payload, at }) => {
    if (senderId !== joinedA.id) return;
    if (payload.length !== SNAPSHOT_BYTES) return;
    arrivals.push(at);
    buf.push(at, decodeSnapshot(payload));
  };
  wsB.on('link', onLink);

  // A: 20 Hz binary snapshots for RUN_MS. Car drives in a gentle circle so
  // positions move smoothly (continuity check is meaningful).
  const sendTimer = setInterval(() => {
    const t = (performance.now() - t0) / 1000;
    const s = {
      id: joinedA.id,
      x: Math.cos(t * 0.7) * 30,
      y: 0,
      z: Math.sin(t * 0.7) * 30,
      yaw: t * 0.7 + Math.PI / 2,
      speed: 21 + Math.sin(t) * 2,
      throttle: 0.8,
      brake: 0,
      steer: Math.sin(t * 0.7) * 0.5,
    };
    if (wsA.readyState === WebSocket.OPEN) wsA.send(encodeSnapshot(s));
  }, TICK_MS);

  // B render loop at ~60 Hz: render at (now - BUF_MS), the classic
  // interpolation point. Continuity is measured between consecutive renders.
  const renderTimer = setInterval(() => {
    const now = performance.now();
    const r = buf.sample(now - BUF_MS);
    if (!r) return;
    renderCount++;
    if (now - t0 > WARMUP_MS) {
      minBufAfterWarmup = Math.min(minBufAfterWarmup, buf.count);
      if (lastRender) {
        const d = Math.hypot(r.x - lastRender.x, r.z - lastRender.z);
        maxJump = Math.max(maxJump, d);
      }
    }
    lastRender = r;
  }, 16);

  // Run the send phase, then let in-flight delayed frames drain.
  await new Promise((res) => setTimeout(res, RUN_MS + LINK_MS + 300));
  clearInterval(sendTimer);
  clearInterval(renderTimer);
  wsB.off('link', onLink);

  // ---- assertions
  const expected = Math.round(RUN_MS / TICK_MS); // 60
  const window = (RUN_MS + LINK_MS) / 1000; // arrivals span send window + link delay
  const rate = arrivals.length / window;
  check(`(a) steady ~20 Hz stream`, arrivals.length >= expected * 0.85 && rate >= 16 && rate <= 24,
    `${arrivals.length} arrivals over ${window.toFixed(2)} s (~${rate.toFixed(1)} Hz, expected ~${expected})`);

  check(`(b) buffer held >= 2 snapshots after warm-up`,
    minBufAfterWarmup >= 2, `min ${minBufAfterWarmup === Infinity ? 'n/a' : minBufAfterWarmup}`);

  // Max plausible per-render jump: speed ~23 m/s, circle radius 30 -> angular
  // vel 0.7 rad/s -> tangential ~21 m/s. At 60 Hz renders that's ~0.35 m;
  // allow 1.0 m as "continuous" (a teleport/desync would be >> that).
  check(`(c) interpolated positions continuous`, maxJump <= 1.0 && renderCount > 100,
    `max jump ${maxJump.toFixed(3)} m over ${renderCount} renders`);

  // Latency sanity: measure one-way delay of a probe frame. The probe is
  // tagged with a sentinel id so leftover in-flight frames from the send
  // phase (which carry the real player id) can't be mistaken for it.
  // NOTE: the server overwrites the payload's id byte with the sender's
  // roster id, so we tag the probe by a unique x coordinate instead.
  const PROBE_X = 1234.5;
  const probe = await new Promise((resolve) => {
    const sent = performance.now();
    const onLink = ({ senderId, payload, at }) => {
      if (senderId !== joinedA.id) return;
      if (payload.length !== SNAPSHOT_BYTES) return;
      if (Math.abs(decodeSnapshot(payload).x - PROBE_X) > 0.001) return;
      wsB.off('link', onLink);
      resolve(at - sent);
    };
    wsB.on('link', onLink);
    wsA.send(encodeSnapshot({ id: joinedA.id, x: PROBE_X, y: 0, z: 0, yaw: 0, speed: 0, throttle: 0, brake: 0, steer: 0 }));
    setTimeout(() => resolve(-1), 2000);
  });
  check('one-way latency ~150 ms', probe > 100 && probe < 400, `${probe.toFixed(1)} ms`);

  wsA.close();
  wsB.close();
  server.kill();
}

// --------------------------------------------------------------------- main
(async () => {
  try {
    codecTest();
    await linkTest();
  } catch (err) {
    console.error('\nHarness error:', err);
    failures++;
  }
  console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} (${failures} failure${failures === 1 ? '' : 's'})`);
  process.exit(failures === 0 ? 0 : 1);
})();
