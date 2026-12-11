// worker.ts — Cloudflare Worker entry for the FULL build: static assets +
// the MP relay in ONE deploy.
//
// The relay is a 1:1 port of server/server.mjs (same wire protocol, same
// room/id semantics) living in a WebSocket-Hibernation Durable Object.
// That is what lets the game be a SINGLE build on every host: an https
// page derives wss://host/ws (src/net/client.ts relayUrl()) and this
// Worker routes /ws to the DO; a static-only host (GitHub Pages) simply
// 404s, the client's probeRelay() sees it, and multiplayer disables
// itself. No build flags, no variants.
//
//   /ws              → Relay DO   (join / roster / [senderId][snapshot] relay)
//   everything else  → static assets (dist/)
//
// Hibernation notes: the DO survives between messages; per-socket session
// state rides in the socket attachment (serialize/deserializeAttachment),
// and the roster is derived from the open-socket set — there is no separate
// storage layer, mirroring the node relay's in-memory rooms Map.

interface Env {
  RELAY: DurableObjectNamespace;
  ASSETS: Fetcher;
}

/** Per-socket session, serialized into the hibernation attachment. */
interface Session {
  roomId: string;
  playerId: number;
  name: string;
}

function sessionOf(ws: WebSocket): Session | null {
  return (ws.deserializeAttachment() as Session | null) ?? null;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/ws') {
      // One DO instance holds every room — the node relay was single-
      // process too, and 20 Hz × ≤4 players × a handful of rooms is
      // orders of magnitude below a single DO's headroom.
      const id = env.RELAY.idFromName('relay');
      return env.RELAY.get(id).fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};

export class Relay {
  constructor(private readonly state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    const upgrade = (request.headers.get('Upgrade') ?? '').toLowerCase();
    if (upgrade !== 'websocket') {
      return new Response('Expected a WebSocket upgrade', { status: 426 });
    }
    const [client, server] = Object.values(new WebSocketPair());
    // Hibernation: accept the socket; the DO stays alive across messages
    // and only wakes on traffic (billing + lifecycle win).
    this.state.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    try {
      if (typeof message === 'string') {
        const msg = JSON.parse(message) as { t?: string; room?: string; name?: string };
        if (msg && msg.t === 'join') this.join(ws, msg);
        return;
      }
      this.relayBinary(ws, message);
    } catch {
      // Malformed frames are dropped, by design (mirror server.mjs).
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.leave(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.leave(ws);
  }

  private join(ws: WebSocket, msg: { room?: string; name?: string }): void {
    this.leave(ws); // re-join = leave any previous room first (mirror)
    const roomId = String(msg.room ?? '').slice(0, 32) || 'default';
    const name = String(msg.name ?? 'racer').slice(0, 24) || 'racer';
    const taken = new Set<number>();
    for (const peer of this.state.getWebSockets()) {
      const s = sessionOf(peer);
      if (s && s.roomId === roomId) taken.add(s.playerId);
    }
    let playerId = 0;
    for (let id = 1; id <= 255; id++) { // lowest free id, 1..255 (mirror)
      if (!taken.has(id)) { playerId = id; break; }
    }
    if (playerId === 0) {
      ws.send(JSON.stringify({ t: 'error', msg: 'room full' }));
      return;
    }
    ws.serializeAttachment({ roomId, playerId, name } satisfies Session);
    // Mirror server.mjs exactly: the joining socket learns its id FIRST
    // (client.ts keys myId off this), then the whole room gets the roster.
    ws.send(JSON.stringify({ t: 'joined', id: playerId, room: roomId }));
    this.broadcastRoster(roomId);
  }

  private leave(ws: WebSocket): void {
    const s = sessionOf(ws);
    if (!s) return; // never joined (or already left)
    ws.serializeAttachment(null);
    this.broadcastRoster(s.roomId);
  }

  private relayBinary(ws: WebSocket, data: ArrayBuffer): void {
    const s = sessionOf(ws);
    if (!s) return; // not joined yet — drop (mirror)
    const frame = new Uint8Array(1 + data.byteLength);
    frame[0] = s.playerId; // [uint8 senderId][raw snapshot...]
    frame.set(new Uint8Array(data), 1);
    for (const peer of this.state.getWebSockets()) {
      const p = sessionOf(peer);
      if (p && p.roomId === s.roomId && p.playerId !== s.playerId) {
        try { peer.send(frame); } catch { /* peer vanishing mid-send */ }
      }
    }
  }

  private broadcastRoster(roomId: string): void {
    const players: { id: number; name: string }[] = [];
    for (const peer of this.state.getWebSockets()) {
      const s = sessionOf(peer);
      if (s && s.roomId === roomId) players.push({ id: s.playerId, name: s.name });
    }
    const msg = JSON.stringify({ t: 'roster', players });
    for (const peer of this.state.getWebSockets()) {
      const s = sessionOf(peer);
      if (s && s.roomId === roomId) {
        try { peer.send(msg); } catch { /* ignore */ }
      }
    }
  }
}
