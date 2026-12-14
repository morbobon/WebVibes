import * as THREE from 'three';
import { valueNoise2D, fbm, mulberry32 } from '../textures';

// Realism pass — ATMOSPHERE & FX batch: pooled skid marks.
//
// One BufferGeometry / ONE draw call: a FIFO ring of MAX_QUADS=1600 independent
// quads lying on the road (contact-point y + 0.015), oriented along the wheel's
// TRAVEL direction — not the car yaw. A drifting wheel scrubs across its tread
// while the body points elsewhere; yaw-oriented quads zigzag the ribbon.
// Spawned per wheel ONLY while that wheel is slipping: rear wheels on
// max(|longitudinal|, |lateral|) slip ≥ SLIP_THRESH (vehicle.getWheelSlip /
// getWheelLatSlip — the traction-layer normalized slips) OR handbrake at speed;
// front wheels on handbrake at speed only. The lateral term is what lays a
// power-drift ribbon: a sliding rear keeps its wheels rolling (|lon| ≈ 0) but
// scrubs across its tread (|lat| large). Spacing is distance-based (SPACING m
// of wheel travel per quad, QUAD_LEN >> SPACING so consecutive quads overlap
// heavily and read as one continuous ribbon — the old 0.15 m overlap plus an
// alpha dip at each quad end read as dashes in operator crops). Per-quad
// strength (slip magnitude at spawn) scales alpha AND width: a light slide
// leaves a faint thin trail, a full lock-down lays wide dark rubber.
//
// Marks fade out over FADE_TIME s via a per-quad alpha attribute; dead quads
// collapse to a point (zero-area, no fill cost). Everything is preallocated:
// pos/alpha/strength Float32Arrays + static uv/index buffers, zero per-frame
// per-frame THREE object creation (weather.ts pooling pattern).
//
// Soft edges: a tileable fbm noise texture baked ONCE at load from
// textures.ts valueNoise2D/fbm (module-level shared, userData.shared — chunk
// teardown must never dispose it). Noise is sampled in WORLD space (xz), not
// per-quad UV: adjacent quads then share one continuous rubber field instead
// of restarting a random offset at every quad boundary (the per-quad seed was
// the other half of the dash look); width-wise smoothstep fade on the edge.
//
// COST: +1 draw call (1600 quads = 3200 tris, alpha-blended, mostly degenerate
// when idle). Fill: marks cover a thin road strip — negligible (~0.1 ms worst
// case, zero when liveCount = 0: the mesh hides). The bigger pool keeps a long
// drift alive for the full fade (400 cycled away in ~2 s of four-wheel slide).
//
// INTEGRATOR CONTRACT (main.ts): nothing direct — RenderKit owns the instance,
// calls install(scene) at construction and update(dt, state) inside
// kit.updateFx(dt, vehicle, cameraPos, yaw) each render frame. kit.updateFx
// reads the vehicle FX getters (getWheelSlip/getWheelContact/isHandbrake/
// forwardSpeed) into a preallocated snapshot; this class never sees the
// vehicle. On track swap / respawn call nothing extra — vehicle.reset() zeroes
// its own slip telemetry and the marks simply fade.
// kit.updateFx also exposes skidmarks.clear() via RenderKit if ever needed
// (see renderer.ts: kit.clearSkidmarks()).

export interface SkidState {
  /** Signed forward speed (m/s) — vehicle.forwardSpeed. */
  speed: number;
  /** Per-wheel normalized longitudinal slip, 0..3 = FL, FR, RL, RR. */
  wheelSlip: readonly number[];
  /** Per-wheel normalized lateral slip (FEEL batch) — same indexing/scale. */
  wheelLatSlip: readonly number[];
  /** Per-wheel world contact points (valid where wheelGround is true). */
  wheelPos: readonly THREE.Vector3[];
  /** Per-wheel ground contact (ray hit) this frame. */
  wheelGround: readonly boolean[];
  /** Handbrake held this frame. */
  handbrake: boolean;
  /**
   * Vehicle render yaw (rad). No longer used for quad orientation — quads
   * follow wheel travel now (drift ribbons must not zigzag). Kept for API
   * compatibility; update() may ignore it.
   */
  yaw: number;
}

const MAX_QUADS = 1600;
const SPACING = 0.6;        // m of wheel travel per spawned quad
const QUAD_LEN = 1.35;      // m — overlaps SPACING so the ribbon is continuous
const WIDTH = 0.3;          // m — tyre contact patch + smear (× slip width mul)
const FADE_TIME = 14;       // s to full fade
const SLIP_THRESH = 0.35;   // |slip| that lays rubber (traction-layer scale)
const MIN_SPEED = 5;        // m/s — handbrake marks need real motion
const LIFT = 0.015;         // m above the contact point (road surface)
const MAX_SPAWNS_PER_FRAME = 4; // per wheel (guards teleport/lag spikes)

// ── shared noise texture (baked once, module-level, never disposed) ────────
let skidNoiseTex: THREE.DataTexture | null = null;
function getSkidNoise(): THREE.DataTexture {
  if (skidNoiseTex) return skidNoiseTex;
  const size = 64;
  const noise = valueNoise2D(0x5b1d7, 32);
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Anisotropic (3:2) fbm → streaky rubber smear; integer unit-square span
      // keeps the lattice wrap seamless under RepeatWrapping.
      const n = fbm(noise, (x / size) * 3, (y / size) * 2, 4);
      const v = Math.round((0.45 + 0.55 * n) * 255); // modulation 0.45..1
      const o = (y * size + x) * 4;
      data[o] = v; data[o + 1] = v; data[o + 2] = v; data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace; // alpha modulation data, not color
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  tex.userData.shared = true;
  skidNoiseTex = tex;
  return tex;
}

const SKID_VERT = /* glsl */ `
attribute float aAlpha;
attribute vec2 aUv;
varying float vA;
varying vec2 vUv;
varying vec2 vW;
void main() {
  vA = aAlpha;
  vUv = aUv;
  vW = vec2(position.x, position.z); // world xz: one continuous rubber field
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SKID_FRAG = /* glsl */ `
uniform sampler2D uNoise;
uniform vec3 uColor;
uniform float uOpacity;
uniform vec2 uTile;
varying float vA;
varying vec2 vUv;
varying vec2 vW;
void main() {
  // World-space sampling: adjacent quads share one seamless rubber field
  // (the old per-quad UV offset restarted the noise at every boundary).
  float n = texture2D(uNoise, vW * uTile).r;
  // v = across the tyre (soft sides); the u ends stay near-flat so the heavy
  // QUAD_LEN/SPACING overlap blends quads without an alpha dip between them.
  float sides = smoothstep(0.0, 0.30, vUv.y) * (1.0 - smoothstep(0.70, 1.0, vUv.y));
  float ends = 0.80 + 0.20 * smoothstep(0.0, 0.05, vUv.x) * (1.0 - smoothstep(0.95, 1.0, vUv.x));
  float a = vA * uOpacity * (0.55 + 0.45 * n) * sides * ends;
  if (a < 0.004) discard;
  gl_FragColor = vec4(uColor, a);
}
`;

/** Deterministic spawn jitter — decorative, never gameplay (weather.ts rule). */
const rnd = mulberry32(0x5b1d7 ^ 0x9e4d);

// Corner sign table (module-level: allocated once at load, never per spawn).
// Order matches the static uv/index layout: c0(−f,−p) c1(+f,−p) c2(+f,+p) c3(−f,+p).
const CORNER_SF = [-1, 1, 1, -1];
const CORNER_SP = [-1, -1, 1, 1];

export class Skidmarks {
  private readonly geo = new THREE.BufferGeometry();
  private readonly mat: THREE.ShaderMaterial;
  private readonly mesh: THREE.Mesh;

  // Per-quad CPU state (all preallocated; zero per-frame allocation).
  private readonly age = new Float32Array(MAX_QUADS); // ≥ FADE_TIME = dead
  private readonly strength = new Float32Array(MAX_QUADS); // slip-scaled alpha
  private readonly wheelLastX = new Float32Array(4);
  private readonly wheelLastZ = new Float32Array(4);
  private readonly wheelHasLast = new Uint8Array(4);
  private cursor = 0;
  private liveCount = 0;
  private dirty = false; // attribute upload pending

  // Attribute arrays (positions/alpha are dynamic; uv is static).
  private readonly pos = new Float32Array(MAX_QUADS * 4 * 3);
  private readonly alpha = new Float32Array(MAX_QUADS * 4);
  private readonly posAttr: THREE.BufferAttribute;
  private readonly alphaAttr: THREE.BufferAttribute;

  constructor() {
    for (let i = 0; i < MAX_QUADS; i++) this.age[i] = FADE_TIME; // start dead

    const uv = new Float32Array(MAX_QUADS * 4 * 2);
    const index = new Uint16Array(MAX_QUADS * 6);
    for (let q = 0; q < MAX_QUADS; q++) {
      const v4 = q * 4;
      // Corner order: (−f,−p) ( +f,−p) ( +f,+p) (−f,+p); u along length, v across.
      uv[(v4 + 0) * 2] = 0; uv[(v4 + 0) * 2 + 1] = 0;
      uv[(v4 + 1) * 2] = 0; uv[(v4 + 1) * 2 + 1] = 1;
      uv[(v4 + 2) * 2] = 1; uv[(v4 + 2) * 2 + 1] = 1;
      uv[(v4 + 3) * 2] = 1; uv[(v4 + 3) * 2 + 1] = 0;
      const i6 = q * 6;
      index[i6] = v4; index[i6 + 1] = v4 + 1; index[i6 + 2] = v4 + 2;
      index[i6 + 3] = v4; index[i6 + 4] = v4 + 2; index[i6 + 5] = v4 + 3;
    }

    this.posAttr = new THREE.BufferAttribute(this.pos, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.alphaAttr = new THREE.BufferAttribute(this.alpha, 1);
    this.alphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('position', this.posAttr);
    this.geo.setAttribute('aAlpha', this.alphaAttr);
    this.geo.setAttribute('aUv', new THREE.BufferAttribute(uv, 2));
    this.geo.setIndex(new THREE.BufferAttribute(index, 1));
    // All quads start collapsed (degenerate) at the origin.
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uNoise: { value: getSkidNoise() },
        uColor: { value: new THREE.Color(0x0e0e12) }, // dark rubber (linear)
        uOpacity: { value: 0.85 },
        uTile: { value: new THREE.Vector2(0.35, 0.55) },
      },
      vertexShader: SKID_VERT,
      fragmentShader: SKID_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide, // winding is yaw-dependent; never cull
      blending: THREE.NormalBlending,
      // Decal bias: the 15 mm lift drops below 24-bit depth precision past
      // ~300 m (near 0.3 / far 1400), so pull fragments toward the viewer
      // instead of z-fighting the road. Geometry stays at spec height.
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -4,
    });
    this.mat.userData.shared = false; // per-instance: dispose() owns it

    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false; // world-space ribbon spans the track
    this.mesh.renderOrder = 3;       // after opaque + haze bands, before weather
    this.mesh.visible = false;       // nothing laid yet
    this.mesh.matrixAutoUpdate = false;
  }

  install(scene: THREE.Scene): void {
    scene.add(this.mesh);
  }

  /** Wipe every mark (track swap / respawn hook). Allocation-free. */
  clear(): void {
    for (let q = 0; q < MAX_QUADS; q++) {
      this.age[q] = FADE_TIME;
      this.collapse(q);
    }
    this.wheelHasLast.fill(0);
    this.liveCount = 0;
    this.mesh.visible = false;
    this.posAttr.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
  }

  /** Per-frame tick. Call from RenderKit.updateFx — zero allocations. */
  update(dt: number, state: SkidState): void {
    this.dirty = false;

    // ── fade pass ──────────────────────────────────────────────────────────
    let live = 0;
    for (let q = 0; q < MAX_QUADS; q++) {
      const a = this.age[q];
      if (a >= FADE_TIME) continue; // dead: already collapsed
      const na = a + dt;
      if (na >= FADE_TIME) {
        this.age[q] = FADE_TIME;
        this.collapse(q);
        this.dirty = true;
        continue;
      }
      this.age[q] = na;
      const alpha = this.strength[q] * (1 - na / FADE_TIME);
      const v4 = q * 4;
      this.alpha[v4] = alpha; this.alpha[v4 + 1] = alpha;
      this.alpha[v4 + 2] = alpha; this.alpha[v4 + 3] = alpha;
      live++;
    }
    this.liveCount = live;

    // ── spawn pass ─────────────────────────────────────────────────────────
    const hb = state.handbrake;
    const spd = Math.abs(state.speed);
    const hbSpeed = hb && spd >= MIN_SPEED;

    for (let i = 0; i < 4; i++) {
      const rear = i >= 2;
      // FEEL batch: gate on max(|longitudinal|, |lateral|) slip, not lon only.
      // A high-speed power-drift lays the rear tyres ACROSS their tread while
      // they keep rolling, so |lon| stayed under the threshold and the drift
      // laid no rubber ("the car would and should be drifting when turned a lot
      // at high speeds causing skidmarks"). |lat| ≥ SLIP_THRESH now lays the
      // ribbon too; the longitudinal / handbrake behaviour is unchanged (max()
      // subsumes the old |lon| ≥ SLIP_THRESH test) and pool sizing is identical.
      const slip = Math.max(
        Math.abs(state.wheelSlip[i]), Math.abs(state.wheelLatSlip[i]),
      );
      const active = state.wheelGround[i] === true &&
        (rear ? (slip >= SLIP_THRESH || hbSpeed) : hbSpeed);
      if (!active) { this.wheelHasLast[i] = 0; continue; }

      const p = state.wheelPos[i];
      let lx = this.wheelLastX[i];
      let lz = this.wheelLastZ[i];
      if (!this.wheelHasLast[i]) {
        this.wheelHasLast[i] = 1;
        lx = p.x; lz = p.z;
      }
      const slipMag = Math.min(1, slip / 1.4);
      const strength = 0.45 + 0.55 * slipMag;
      const widthMul = 0.8 + 0.5 * slipMag;
      let guard = 0;
      let dx = p.x - lx;
      let dz = p.z - lz;
      let dist = Math.sqrt(dx * dx + dz * dz);
      while (dist >= SPACING && guard < MAX_SPAWNS_PER_FRAME) {
        // Orient each quad along the wheel's travel over this step, not the
        // car yaw: on a drift the contact patch scrubs across its tread while
        // the body points elsewhere, and yaw-oriented quads zigzag.
        const dirx = dx / dist;
        const dirz = dz / dist;
        lx += dx * (SPACING / dist);
        lz += dz * (SPACING / dist);
        this.spawn(lx, p.y + LIFT, lz, dirx, dirz, strength, widthMul);
        this.dirty = true;
        guard++;
        dx = p.x - lx;
        dz = p.z - lz;
        dist = Math.sqrt(dx * dx + dz * dz);
      }
      this.wheelLastX[i] = lx;
      this.wheelLastZ[i] = lz;
    }

    // ── upload ─────────────────────────────────────────────────────────────
    this.mesh.visible = this.liveCount > 0;
    if (this.dirty) {
      this.posAttr.needsUpdate = true;
      this.alphaAttr.needsUpdate = true;
    }
  }

  /**
   * Lay one quad at (x, z), oriented along the wheel's travel direction
   * (dirx, dirz); the lateral axis is the perpendicular (-dirz, dirx).
   * `strength` scales alpha, `widthMul` scales quad width — both slip-driven.
   */
  private spawn(x: number, y: number, z: number,
    dirx: number, dirz: number, strength: number, widthMul: number): void {
    const q = this.cursor;
    this.cursor = (this.cursor + 1) % MAX_QUADS;
    this.age[q] = 0;
    this.strength[q] = strength;

    // Tiny deterministic lateral jitter so adjacent tyre lines don't read as
    // one perfectly uniform band (decorative, never gameplay).
    const jx = (rnd() - 0.5) * 0.08;
    const jz = (rnd() - 0.5) * 0.08;
    const px = -dirz; // lateral axis (perp of travel)
    const pz = dirx;

    const hl = QUAD_LEN * 0.5;
    const hw = WIDTH * widthMul * 0.5;
    const v4 = q * 4;
    const p3 = v4 * 3;
    // Unrolled sign table (module-level CORNER_SF/CORNER_SP) — spawn stays
    // allocation-free.
    for (let c = 0; c < 4; c++) {
      const sf = hl * CORNER_SF[c];
      const sp = hw * CORNER_SP[c];
      this.pos[p3 + c * 3] = x + jx + dirx * sf + px * sp;
      this.pos[p3 + c * 3 + 1] = y;
      this.pos[p3 + c * 3 + 2] = z + jz + dirz * sf + pz * sp;
      this.alpha[v4 + c] = strength;
    }
  }

  /** Collapse a quad to a point: zero-area, no fill cost, alpha 0. */
  private collapse(q: number): void {
    const v4 = q * 4;
    const p3 = v4 * 3;
    const x = this.pos[p3];
    const y = this.pos[p3 + 1];
    const z = this.pos[p3 + 2];
    for (let c = 0; c < 4; c++) {
      this.pos[p3 + c * 3] = x;
      this.pos[p3 + c * 3 + 1] = y;
      this.pos[p3 + c * 3 + 2] = z;
      this.alpha[v4 + c] = 0;
    }
  }

  dispose(): void {
    this.mesh.parent?.remove(this.mesh);
    this.geo.dispose();
    this.mat.dispose();
    // uNoise texture is module-level shared (userData.shared) — intentionally kept.
  }
}
