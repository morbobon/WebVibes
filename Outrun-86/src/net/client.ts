import * as THREE from 'three';
import type { TrackSpine } from '../world/track';
import { decodeSnapshot, encodeSnapshot, type NetState } from './codec';

// TDD §6 / Week 7 — client MP netcode. A plain WebSocket (server/server.mjs)
// relays 25-byte binary snapshots between room peers at 20 Hz; each client
// stays authoritative for its OWN car and renders remote cars from a 120 ms
// interpolation buffer — never predicted, never snap-shipped. The relay only
// forwards bytes (roster + [senderId][snapshot] frames), so the wire contract
// lives in codec.ts / server/codec.mjs and is mirrored 1:1.
//
// Zero per-frame allocations: snapshot history lives in pre-allocated ring
// buffers per remote slot; interpolation writes into pre-allocated fields and
// moves pre-built meshes. The only allocations are the 25-byte encode per
// 20 Hz send and the decode view per received frame — network rate, not frame
// rate.

export const SEND_INTERVAL = 1 / 20;  // 20 Hz snapshot rate (TDD §6)
export const INTERP_DELAY = 0.12;     // 120 ms interpolation buffer
const RING = 32;                      // 1.6 s of history at 20 Hz

const REMOTE_COLORS = [0x2e86de, 0xf6b93b, 0x00cec9, 0xe17055, 0xa29bfe];

/**
 * Relay endpoint derivation — ONE build, every host (Pages ⇄ Cloudflare ⇄ dev):
 *   ?ws=…    explicit override (self-hosted relay, tests, `wrangler dev`)
 *   https    same-origin wss://host/ws — the Cloudflare Worker routes /ws to
 *            the Durable Object relay; a static host (GitHub Pages) simply
 *            404s, which probeRelay() turns into "MP unavailable".
 *   http     the dev convention: the node relay on :8787 (server/server.mjs).
 */
export function relayUrl(): string {
  const override = new URLSearchParams(location.search).get('ws');
  if (override) return override;
  if (location.protocol === 'https:') return `wss://${location.host}/ws`;
  return `ws://${location.hostname}:8787`;
}

/**
 * One-shot availability probe for the auto-disable contract: a throwaway
 * socket that never joins a room. Resolves true on open; false on ANY failure
 * (static-host 404 on the upgrade, refused connection, black-hole timeout).
 */
export function probeRelay(url: string = relayUrl(), timeoutMs = 3000): Promise<boolean> {
  return new Promise((resolve) => {
    let ws: WebSocket;
    try { ws = new WebSocket(url); } catch { resolve(false); return; }
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.onopen = ws.onerror = ws.onclose = null;
      try {
        if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) ws.close();
      } catch { /* ignore */ }
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    ws.onopen = (): void => finish(true);
    ws.onerror = (): void => finish(false);
    ws.onclose = (): void => finish(false);
  });
}

interface RemoteSlot {
  id: number;
  // snapshot history (ring; head = next write slot)
  t: Float64Array; x: Float32Array; y: Float32Array; z: Float32Array;
  yaw: Float32Array; speed: Float32Array;
  head: number;
  count: number;
  // interpolated render state
  px: number; py: number; pz: number; pyaw: number; pspeed: number;
  hint: number;   // nearest-sample hint for arc lookup
  s: number;      // arc position (m) — race ordering
  mesh: THREE.Group;
  bodyMat: THREE.MeshStandardMaterial;
}

export interface RosterPlayer { id: number; name: string }

/** Shortest-arc angular lerp (yaw wraps at ±π). */
function lerpAngle(a: number, b: number, t: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

// ── shared remote-car geometry (house rule: userData.shared) ────────────────
let remBodyGeo: THREE.BufferGeometry | null = null;
let remCabinGeo: THREE.BufferGeometry | null = null;
let remWheelGeo: THREE.BufferGeometry | null = null;
let remTailGeo: THREE.BufferGeometry | null = null;
let remDarkMat: THREE.MeshStandardMaterial | null = null;
function remAssets() {
  if (!remBodyGeo) {
    remBodyGeo = new THREE.BoxGeometry(1.8, 0.46, 4.2);
    remCabinGeo = new THREE.BoxGeometry(1.5, 0.4, 1.9);
    remWheelGeo = new THREE.CylinderGeometry(0.33, 0.33, 0.26, 12).rotateZ(Math.PI / 2);
    remTailGeo = new THREE.BoxGeometry(1.3, 0.16, 0.12);
    remDarkMat = new THREE.MeshStandardMaterial({ color: 0x14181f, metalness: 0.2, roughness: 0.8 });
    for (const g of [remBodyGeo, remCabinGeo, remWheelGeo, remTailGeo]) g.userData.shared = true;
    remDarkMat.userData.shared = true;
  }
  return { body: remBodyGeo!, cabin: remCabinGeo!, wheel: remWheelGeo!, tail: remTailGeo!, dark: remDarkMat! };
}

function buildRemoteMesh(color: number): { group: THREE.Group; bodyMat: THREE.MeshStandardMaterial } {
  const g = remAssets();
  const bodyMat = new THREE.MeshStandardMaterial({ color, metalness: 0.5, roughness: 0.35 });
  const group = new THREE.Group();
  const body = new THREE.Mesh(g.body, bodyMat);
  body.position.y = 0.5;
  body.castShadow = true;
  const cabin = new THREE.Mesh(g.cabin, g.dark);
  cabin.position.set(0, 0.92, 0.2);
  const tail = new THREE.Mesh(g.tail, new THREE.MeshStandardMaterial({
    color: 0x33060a, emissive: 0xff2233, emissiveIntensity: 3, // blooms at night
  }));
  tail.position.set(0, 0.55, 2.12);
  group.add(body, cabin, tail);
  for (const [x, z] of [[-0.82, -1.3], [0.82, -1.3], [-0.82, 1.3], [0.82, 1.3]] as const) {
    const w = new THREE.Mesh(g.wheel, g.dark);
    w.position.set(x, 0.33, z);
    group.add(w);
  }
  return { group, bodyMat };
}

export class MPClient {
  /** Per-room player id assigned by the server (0 until joined). */
  myId = 0;
  connected = false;
  /** Fired on join/roster changes with the full room roster. */
  onRoster: ((players: RosterPlayer[]) => void) | null = null;
  /** Week 14 — reconnect evidence: successful re-joins since connect(). */
  reconnects = 0;
  /** Week 14 — wall ms from socket close to the next successful open (-1 n/a). */
  lastReconnectMs = -1;
  /** Week 14 — true once the attempt cap is hit without a successful rejoin. */
  reconnectGaveUp = false;

  private readonly scene: THREE.Scene;
  private readonly spine: TrackSpine;
  private ws: WebSocket | null = null;
  private lastRoom = '';
  private lastName = '';
  private wantOnline = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private closedAt = 0;
  private readonly slots = new Map<number, RemoteSlot>();
  private lastRoster: RosterPlayer[] = [];
  /** Pre-allocated send scratch — mutated per send, never re-allocated. */
  private readonly sendScratch: NetState = {
    id: 0, x: 0, y: 0, z: 0, yaw: 0, speed: 0, throttle: 0, brake: 0, steer: 0,
  };

  constructor(scene: THREE.Scene, spine: TrackSpine) {
    this.scene = scene;
    this.spine = spine;
  }

  connect(room: string, name: string): void {
    this.lastRoom = room;
    this.lastName = name;
    this.wantOnline = true;
    this.open();
  }

  private open(): void {
    const ws = new WebSocket(relayUrl());
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = (): void => {
      this.connected = true;
      if (this.closedAt > 0) {
        // Measured outage: close → successful open (checklist budget < 5 s).
        this.lastReconnectMs = performance.now() - this.closedAt;
        this.closedAt = 0;
        this.reconnects += 1;
      }
      this.attempt = 0;
      this.reconnectGaveUp = false;
      ws.send(JSON.stringify({ t: 'join', room: this.lastRoom, name: this.lastName }));
    };
    ws.onclose = (): void => {
      this.connected = false;
      if (!this.wantOnline) return; // deliberate close(): stay down
      this.closedAt = performance.now();
      this.scheduleReconnect();
    };
    ws.onmessage = (ev: MessageEvent): void => {
      if (typeof ev.data === 'string') {
        this.onJson(ev.data);
        return;
      }
      // binary: [uint8 senderId][SNAPSHOT_BYTES payload]
      const buf = ev.data as ArrayBuffer;
      if (buf.byteLength < 26) return;
      const id = new Uint8Array(buf, 0, 1)[0];
      const st = decodeSnapshot(new Uint8Array(buf, 1, 25));
      this.push(id, st);
    };
  }

  /**
   * Week 14 — auto-reconnect (launch checklist: < 5 s). First retry after
   * 0.5 s, doubling to a 4 s ceiling: a bounced relay is back within budget
   * on the first or second hop. Cleared by close().
   */
  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return;
    // Give-up cap (qlex audit #6): a dead relay must not pin a retry socket
    // forever. 10 attempts ≈ 31 s of waiting before we surface failure.
    if (this.attempt >= 10) { this.reconnectGaveUp = true; return; }
    const delay = Math.min(4000, 500 * 2 ** this.attempt);
    this.attempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.open();
    }, delay);
  }

  private onJson(text: string): void {
    let msg: { t?: string; id?: number; players?: RosterPlayer[] };
    try { msg = JSON.parse(text); } catch { return; }
    if (msg.t === 'joined' && typeof msg.id === 'number') {
      this.myId = msg.id;
    } else if (msg.t === 'roster' && Array.isArray(msg.players)) {
      this.lastRoster = msg.players;
      this.pruneSlots(msg.players);
    } else {
      return;
    }
    this.onRoster?.(this.lastRoster);
  }

  /**
   * Drop slots for players no longer in the room (disconnect, or a rejoin
   * under a fresh id — the server hands out the lowest free one). Without
   * this their mesh keeps `visible = true` at the last position forever: a
   * ghost car parked on track (qlex audit, Week 14 major #1).
   */
  private pruneSlots(players: RosterPlayer[]): void {
    const alive = new Set(players.map((p) => p.id));
    for (const [id, slot] of this.slots) {
      if (alive.has(id)) continue;
      this.slots.delete(id);
      this.disposeSlot(slot);
    }
  }

  private disposeSlot(slot: RemoteSlot): void {
    this.scene.remove(slot.mesh);
    slot.mesh.traverse((o) => {
      const m = o as THREE.Mesh;
      const mat = m.material;
      const kill = (mm: THREE.Material): void => { if (!mm.userData.shared) mm.dispose(); };
      if (Array.isArray(mat)) mat.forEach(kill);
      else if (mat) kill(mat);
    });
  }

  private push(id: number, st: NetState): void {
    let slot = this.slots.get(id);
    if (!slot) {
      slot = this.makeSlot(id);
      this.slots.set(id, slot);
    }
    const now = performance.now() / 1000;
    const h = slot.head;
    slot.t[h] = now;
    slot.x[h] = st.x; slot.y[h] = st.y; slot.z[h] = st.z;
    slot.yaw[h] = st.yaw; slot.speed[h] = st.speed;
    slot.head = (h + 1) % RING;
    slot.count = Math.min(slot.count + 1, RING);
  }

  private makeSlot(id: number): RemoteSlot {
    const { group, bodyMat } = buildRemoteMesh(REMOTE_COLORS[id % REMOTE_COLORS.length]);
    group.visible = false; // until the first snapshot lands
    this.scene.add(group);
    return {
      id,
      t: new Float64Array(RING), x: new Float32Array(RING), y: new Float32Array(RING),
      z: new Float32Array(RING), yaw: new Float32Array(RING), speed: new Float32Array(RING),
      head: 0, count: 0,
      px: 0, py: 0, pz: 0, pyaw: 0, pspeed: 0,
      hint: 0, s: 0,
      mesh: group, bodyMat,
    };
  }

  slotOf(id: number): RemoteSlot | undefined { return this.slots.get(id); }

  /** Week 14 — room roster for test hooks (4-player evidence). */
  get roster(): RosterPlayer[] { return this.lastRoster; }

  /**
   * Interpolate every slot to `now - INTERP_DELAY` (wall clock by default;
   * tests may pass an explicit seconds timestamp). Writes render state, moves
   * meshes and refreshes each slot's arc position.
   */
  update(nowSec = performance.now() / 1000): void {
    const rt = nowSec - INTERP_DELAY;
    for (const slot of this.slots.values()) this.interpolate(slot, rt);
  }

  private interpolate(slot: RemoteSlot, rt: number): void {
    const n = slot.count;
    if (n === 0) return;
    // Ring is time-ordered: newest at head-1. Find `lo` = newest snapshot at
    // or before rt; `hi` = the next newer one. alpha walks lo → hi.
    const newest = (slot.head - 1 + RING) % RING;
    let lo = -1;
    for (let k = 0; k < n; k++) {
      const i = (slot.head - 1 - k + RING * 2) % RING;
      if (slot.t[i] <= rt) { lo = i; break; }
    }
    if (lo === -1) lo = newest; // buffer entirely newer than rt: hold newest
    let alpha = 1;
    let hi = lo;
    if (lo !== newest) {
      hi = (lo + 1) % RING;
      const span = slot.t[hi] - slot.t[lo];
      alpha = span <= 1e-6 ? 1 : THREE.MathUtils.clamp((rt - slot.t[lo]) / span, 0, 1);
    }
    slot.px = THREE.MathUtils.lerp(slot.x[lo], slot.x[hi], alpha);
    slot.py = THREE.MathUtils.lerp(slot.y[lo], slot.y[hi], alpha);
    slot.pz = THREE.MathUtils.lerp(slot.z[lo], slot.z[hi], alpha);
    slot.pyaw = lerpAngle(slot.yaw[lo], slot.yaw[hi], alpha);
    slot.pspeed = THREE.MathUtils.lerp(slot.speed[lo], slot.speed[hi], alpha);

    slot.mesh.visible = true;
    slot.mesh.position.set(slot.px, slot.py, slot.pz);
    slot.mesh.rotation.y = slot.pyaw;
    // arc position for race ordering (hinted nearest-sample search)
    slot.hint = this.spine.nearestIndex(slot.px, slot.pz, slot.hint);
    slot.s = this.spine.samples[slot.hint].s;
  }

  /** Encode + relay one local snapshot. No-op until joined / connected. */
  send(x: number, y: number, z: number, yaw: number, speed: number,
    throttle: number, brake: number, steer: number): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.myId === 0) return;
    const s = this.sendScratch;
    s.id = this.myId; s.x = x; s.y = y; s.z = z; s.yaw = yaw; s.speed = speed;
    s.throttle = throttle; s.brake = brake; s.steer = steer;
    this.ws.send(encodeSnapshot(s));
  }

  close(): void {
    this.wantOnline = false; // deliberate teardown: no reconnect storms
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
    this.connected = false;
    this.myId = 0;
    for (const slot of this.slots.values()) this.disposeSlot(slot);
    this.slots.clear();
    this.lastRoster = [];
  }
}

// ── race-facing shim: mirrors remote slots into QuickRace's fleet contract ──
export interface RemoteRacer { id: number; name: string; s: number; speed: number }

/**
 * Presents remote players as race rivals. Positions come from the network
 * buffer (client.update), never from local simulation; the mirror only copies
 * each slot's arc + speed onto a rival row the RaceDirector can order by.
 */
export class RemoteFleet {
  readonly rivals: RemoteRacer[] = [];
  private readonly client: MPClient;
  private readonly byId = new Map<number, RemoteRacer>();

  constructor(_scene: THREE.Scene, _spine: TrackSpine, client: MPClient) {
    this.client = client;
    // roster messages arrive after connect(); peers join/leave from then on
    client.onRoster = (players) => this.sync(players);
  }

  private sync(players: RosterPlayer[]): void {
    for (const p of players) {
      if (p.id === this.client.myId || this.byId.has(p.id)) continue;
      const r: RemoteRacer = { id: p.id, name: p.name, s: 0, speed: 0 };
      this.byId.set(p.id, r);
      this.rivals.push(r);
    }
    for (let i = this.rivals.length - 1; i >= 0; i--) {
      const r = this.rivals[i];
      if (!players.some((p) => p.id === r.id)) {
        this.byId.delete(r.id);
        this.rivals.splice(i, 1);
      }
    }
  }

  /** Network-driven: nothing to line up locally. */
  reset(_playerArc: number): void {}

  update(_dt: number, _playerArc: number, _playerSpeed: number, racing: boolean): void {
    void racing;
    this.client.update();
    for (const r of this.rivals) {
      const slot = this.client.slotOf(r.id);
      if (slot) { r.s = slot.s; r.speed = slot.pspeed; }
    }
  }

  dispose(): void {
    this.rivals.length = 0;
    this.byId.clear();
    // meshes belong to the client slots; MPClient.close() removes them
  }
}