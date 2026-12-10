// server.mjs — OUTRUN-86 Week 7 MP spike: authoritative-for-roster-only
// WebSocket relay server. The server does NOT simulate anything; clients
// send 20 Hz binary snapshots and the server relays them to room peers.
//
// Protocol:
//   Client -> server (JSON text):  {t:'join', room:'<code>', name:'<name>'}
//   Server -> room  (JSON text):   {t:'roster', players:[{id,name},...]}
//                                  (sent on join and on every disconnect)
//   Client -> server (binary):     raw SNAPSHOT_BYTES payload (codec.mjs)
//   Server -> peers  (binary):     1 byte senderId + SNAPSHOT_BYTES payload
//                                  (i.e. [uint8 playerId][25-byte snapshot])
//
// Player ids are per-room, 1..255 (0 is reserved / "unknown").
// Malformed frames are ignored; the server never crashes on bad input.

import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT) || 8787;

/** roomId -> Map<playerId, {ws, name}> */
const rooms = new Map();
/** ws -> {roomId, playerId} (only set after a successful join) */
const sessions = new WeakMap();

function rosterOf(roomId) {
  const members = rooms.get(roomId);
  if (!members) return [];
  return [...members.entries()].map(([id, m]) => ({ id, name: m.name }));
}

function broadcastRoster(roomId) {
  const members = rooms.get(roomId);
  if (!members) return;
  const msg = JSON.stringify({ t: 'roster', players: rosterOf(roomId) });
  for (const m of members.values()) {
    if (m.ws.readyState === m.ws.OPEN) m.ws.send(msg);
  }
}

function nextPlayerId(members) {
  for (let id = 1; id <= 255; id++) {
    if (!members.has(id)) return id;
  }
  return null; // room full
}

function leave(ws) {
  const s = sessions.get(ws);
  if (!s) return;
  sessions.delete(ws);
  const members = rooms.get(s.roomId);
  if (members) {
    members.delete(s.playerId);
    if (members.size === 0) rooms.delete(s.roomId);
    else broadcastRoster(s.roomId);
  }
}

const wss = new WebSocketServer({ port: PORT });

wss.on('connection', (ws) => {
  ws.on('message', (data, isBinary) => {
    try {
      if (!isBinary) {
        const msg = JSON.parse(String(data));
        if (msg && msg.t === 'join') {
          const roomCode = String(msg.room ?? '').slice(0, 32) || 'default';
          const name = String(msg.name ?? 'racer').slice(0, 24) || 'racer';
          // Leave any previous room first.
          leave(ws);
          let members = rooms.get(roomCode);
          if (!members) {
            members = new Map();
            rooms.set(roomCode, members);
          }
          const playerId = nextPlayerId(members);
          if (playerId === null) {
            ws.send(JSON.stringify({ t: 'error', msg: 'room full' }));
            return;
          }
          members.set(playerId, { ws, name });
          sessions.set(ws, { roomId: roomCode, playerId });
          ws.send(JSON.stringify({ t: 'joined', id: playerId, room: roomCode }));
          broadcastRoster(roomCode);
        }
        return;
      }

      // Binary frame: relay to all OTHER members of the same room,
      // prefixed with the sender's 1-byte player id.
      const s = sessions.get(ws);
      if (!s) return; // not joined yet — drop
      const members = rooms.get(s.roomId);
      if (!members) return;
      const payload = isBinary ? data : Buffer.from(data);
      const frame = Buffer.allocUnsafe(1 + payload.length);
      frame.writeUInt8(s.playerId, 0);
      payload.copy(frame, 1);
      for (const [id, m] of members) {
        if (id !== s.playerId && m.ws.readyState === m.ws.OPEN) {
          m.ws.send(frame);
        }
      }
    } catch {
      // Ignore malformed frames entirely (crash-resistant by design).
    }
  });

  ws.on('close', () => leave(ws));
  ws.on('error', () => leave(ws));
});

wss.on('listening', () => {
  console.log(`[mp-server] listening on ws://localhost:${PORT}`);
});

export { wss };
