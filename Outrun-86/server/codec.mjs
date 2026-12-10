// codec.mjs — OUTRUN-86 Week 7 MP spike: fixed-layout little-endian binary
// snapshot codec. MUST stay byte-identical to the client mirror in
// src/net/codec.ts (keep both in sync!).
//
// One player snapshot = exactly SNAPSHOT_BYTES (25) bytes, little-endian:
//
//   offset  size  type    field      notes
//   ------  ----  ------  ---------  ------------------------------------
//   0       1     uint8   id         player id (0..255)
//   1       4     float32 x          world position (metres)
//   5       4     float32 y
//   9       4     float32 z
//   13      4     float32 yaw        heading (radians)
//   17      4     float32 speed      m/s
//   21      1     uint8   throttle   0..255  -> 0..1  (v/255)
//   22      1     uint8   brake      0..255  -> 0..1  (v/255)
//   23      2     int16   steer      -32768..32767 -> -1..1 (v/32767)
//   ------  ----  ------  ---------  ------------------------------------
//   total   25 bytes
//
// Quantisation round-trip tolerances (well inside the required ones):
//   yaw   ±1e-6 rad (float32)   required ±0.01
//   speed ±1e-5 m/s (float32)   required ±0.05
//   steer ±3.1e-5              required ±0.01
//   throttle/brake ±0.002      (uint8)

export const SNAPSHOT_BYTES = 25;

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const clamp1 = (v) => (v < -1 ? -1 : v > 1 ? 1 : v);

/** Encode one player snapshot state -> exactly SNAPSHOT_BYTES bytes. */
export function encodeSnapshot(state) {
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
export function decodeSnapshot(bytes) {
  if (bytes.length < SNAPSHOT_BYTES) {
    throw new Error(`snapshot too short: ${bytes.length} < ${SNAPSHOT_BYTES}`);
  }
  const view =
    bytes instanceof ArrayBuffer
      ? new DataView(bytes)
      : new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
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
