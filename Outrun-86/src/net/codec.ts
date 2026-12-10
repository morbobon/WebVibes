// codec.ts — OUTRUN-86 Week 7 MP spike: TypeScript mirror of server/codec.mjs.
//
// ⚠️ KEEP IN SYNC with server/codec.mjs — the byte layout and quantisation
// must match EXACTLY or the client and server will disagree on the wire.
// Pure TypeScript, no node deps, safe to import from the browser bundle.
//
// One player snapshot = exactly SNAPSHOT_BYTES (25) bytes, little-endian:
//
//   offset  size  type    field      notes
//   ------  ----  ------  ---------  ------------------------------------
//   0       1     uint8   id         player id (0..255)
//   4*      4     float32 x          world position (metres)   (*unaligned)
//   ...
//   21      1     uint8   throttle   0..255  -> 0..1
//   22      1     uint8   brake      0..255  -> 0..1
//   23      2     int16   steer      -32768..32767 -> -1..1
//
// See server/codec.mjs for the full offset table.

export interface NetState {
  id: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  /** 0..1 */
  throttle: number;
  /** 0..1 */
  brake: number;
  /** -1..1 */
  steer: number;
}

export const SNAPSHOT_BYTES = 25;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const clamp1 = (v: number): number => (v < -1 ? -1 : v > 1 ? 1 : v);

/** Encode one player snapshot state -> exactly SNAPSHOT_BYTES bytes. */
export function encodeSnapshot(state: NetState): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(SNAPSHOT_BYTES);
  const view = new DataView(buf);
  view.setUint8(0, state.id & 0xff);
  view.setFloat32(1, state.x, true);
  view.setFloat32(5, state.y, true);
  view.setFloat32(9, state.z, true);
  view.setFloat32(13, state.yaw, true);
  view.setFloat32(17, state.speed, true);
  view.setUint8(21, Math.round(clamp01(state.throttle) * 255));
  view.setUint8(22, Math.round(clamp01(state.brake) * 255));
  view.setInt16(23, Math.round(clamp1(state.steer) * 32767), true);
  return new Uint8Array(buf);
}

/** Decode exactly SNAPSHOT_BYTES bytes -> state. Throws on short input. */
export function decodeSnapshot(bytes: Uint8Array | ArrayBuffer): NetState {
  const view =
    bytes instanceof ArrayBuffer
      ? new DataView(bytes)
      : new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.byteLength < SNAPSHOT_BYTES) {
    throw new Error(`snapshot too short: ${view.byteLength} < ${SNAPSHOT_BYTES}`);
  }
  return {
    id: view.getUint8(0),
    x: view.getFloat32(1, true),
    y: view.getFloat32(5, true),
    z: view.getFloat32(9, true),
    yaw: view.getFloat32(13, true),
    speed: view.getFloat32(17, true),
    throttle: view.getUint8(21) / 255,
    brake: view.getUint8(22) / 255,
    steer: view.getInt16(23, true) / 32767,
  };
}
