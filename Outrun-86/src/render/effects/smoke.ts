import * as THREE from 'three';

// Realism pass — ATMOSPHERE & FX batch: pooled tire smoke + surface dust.
//
// ONE InstancedMesh draw of MAX_P=320 billboard quads (weather.ts pooling
// pattern: identity instance matrices, all placement in the shader). CPU owns
// a small physics-free pool — velocity + buoyancy + drag + sin-turbulence off
// a shared uTime uniform — integrating ~320 particles is trivial; every typed
// array is preallocated in the constructor, so update() and spawn() are
// zero-allocation. Dead particles collapse (aSize = 0 → zero-area quad) and
// the whole mesh hides when the pool is empty.
//
// LIGHTING (operator: "smoke stays the same color and brightness regardless
// of TOD or environment"): puffs are NOT unlit. RenderKit feeds the rig's
// live sun direction (view space) + sun/hemi colors every frame via
// setLighting(); the fragment shades a pseudo-normal against them, so dusk
// smoke warms and dims with the key light and night smoke falls to ambient.
// Surface tint still modulates per particle (dust vs tire smoke).
//
// WHAT SPAWNS (RenderKit.updateFx feeds the state from the vehicle FX
// getters — see renderer.ts):
//   • tire smoke (white-gray, rises + expands + fades) while burnout > 0.1 on
//     gripping surfaces (asphalt/wet). Burnout already includes the
//     handbrake/lock term, so slides smoke on any surface.
//   • surface dust, tinted by the surface under the car (gravel/dirt/sand/
//     snow/ice — the SURFACE list of physics/world.ts), while burnout is
//     active on loose surfaces AND as passive wheel kick at speed.
//   • burst(pos, n): integrator hook for impact/landing puffs.
//   • exhaust puffs: SKIPPED by design (spec allows; not trivial per-frame
//     value vs. the 1.5 ms batch budget).
//
// Blending: NormalBlending (additive = false), depthWrite false, depthTest
// true, rendered after the skid ribbon (renderOrder 6 < weather 10).
//
// COST: +1 draw call (200 quads = 400 tris; alpha-blended overdraw is the
// real cost — capped by pool size, ~0.10–0.15 ms worst case at 1080p, zero
// when the mesh is hidden). No texture fetches (procedural wisp breakup).
//
// INTEGRATOR CONTRACT (main.ts): nothing direct — RenderKit owns the instance,
// calls install(scene) at construction and update(dt, state) inside
// kit.updateFx(dt, vehicle, cameraPos, yaw). burst() is optional and may be
// called from anywhere (e.g. a landing hook) — it allocates nothing.

export interface SmokeState {
  /** Signed forward speed (m/s) — vehicle.forwardSpeed. */
  speed: number;
  /** Max |slip| across the four wheels (aggregate 0..4). */
  slip: number;
  /** Sustained-slip intensity 0..1 — vehicle.getBurnout(). */
  burnout: number;
  /** Surface id under the car (SURFACE list of physics/world.ts). */
  surface: string;
  /** Handbrake held (diagnostic; burnout already folds the lock term in). */
  handbrake: boolean;
  /** Vehicle render yaw (rad). */
  yaw: number;
  /** Per-wheel world contact points (valid where wheelGround is true). */
  wheelPos: readonly THREE.Vector3[];
  /** Per-wheel ground contact this frame. */
  wheelGround: readonly boolean[];
}

const MAX_P = 320;
const SMOKE_RATE = 95;     // particles/s at burnout = 1 on gripping surface
const DUST_RATE = 75;      // particles/s at burnout = 1 on loose surface
const PASSIVE_DUST_K = 26; // passive kick scale (per 45 m/s)
const SPAWN_CAP = 12;      // per frame — hitch guard on long frames

// Surface tints (linear-ish values for the linear HDR chain — OutputPass
// tone-maps). Loose surfaces kick dust; the rest get white-gray smoke.
const TINTS: Record<string, readonly [number, number, number]> = {
  asphalt: [0.60, 0.60, 0.64],
  wet: [0.55, 0.58, 0.66],
  gravel: [0.44, 0.39, 0.32],
  dirt: [0.58, 0.48, 0.34],   // desert "sand"
  snow: [0.80, 0.82, 0.88],
  ice: [0.62, 0.68, 0.76],
};
const DEFAULT_TINT: readonly [number, number, number] = [0.58, 0.58, 0.62];
const LOOSE = new Set(['gravel', 'dirt', 'snow', 'ice']);

const SMOKE_VERT = /* glsl */ `
attribute vec3 aSpawn;
attribute vec3 aOffset;
attribute float aAge;
attribute float aLife;
attribute float aSize;
attribute float aSeed;
attribute vec3 aTint;
uniform float uTime;
varying float vAlpha;
varying vec2 vUv;
varying vec3 vTint;
varying float vSeed;
varying vec3 vN;
void main() {
  float t = clamp(aAge / max(aLife, 0.001), 0.0, 1.0);
  float size = aSize * (0.6 + t * 2.4);            // rises + expands
  vec4 mv = modelViewMatrix * vec4(aSpawn + aOffset, 1.0);
  mv.xy += position.xy * size;                      // view-space billboard
  gl_Position = projectionMatrix * mv;
  float fadeIn = smoothstep(0.0, 0.10, t);
  float fadeOut = 1.0 - smoothstep(0.45, 1.0, t);
  vAlpha = fadeIn * fadeOut;
  vTint = aTint;
  vUv = uv;
  vSeed = aSeed;
  // Pseudo-normal for the puff dome (view space): center faces the camera,
  // edges tilt away — gives the plume a shaded volume instead of a flat card.
  vN = normalize(vec3(position.xy * 1.7, 0.8));
}
`;

const SMOKE_FRAG = /* glsl */ `
uniform float uOpacity;
uniform float uTime;
uniform vec3 uSunDirView;
uniform vec3 uSunColor;
uniform vec3 uAmbient;
varying float vAlpha;
varying vec2 vUv;
varying vec3 vTint;
varying float vSeed;
varying vec3 vN;
void main() {
  vec2 c = vUv * 2.0 - 1.0;
  float soft = 1.0 - smoothstep(0.30, 1.0, length(c));
  // Wisp breakup: cheap sin-noise off the shared time uniform + per-particle
  // seed (no texture fetch — keeps the draw fill-bound, not bandwidth-bound).
  float wisp = 0.72 + 0.28 * sin(vSeed * 31.7 + vUv.x * 7.3 + vUv.y * 5.1 + uTime * 1.7);
  float a = vAlpha * soft * wisp * uOpacity;
  if (a < 0.004) discard;
  // Light the puff with the live rig: ambient floor + sun key across the
  // pseudo-normal, so the plume inherits TOD color/brightness (operator:
  // "same color and brightness regardless of TOD or environment").
  float ndl = max(dot(vN, uSunDirView), 0.0);
  vec3 lit = uAmbient + uSunColor * (0.10 + 0.90 * ndl);
  gl_FragColor = vec4(vTint * lit, a);
}
`;

// Deterministic jitter (decorative — same rule as weather.ts): tiny LCG.
let randState = 0x5b1d7;
function rnd(): number {
  randState = (randState * 1664525 + 1013904223) >>> 0;
  return randState / 4294967296;
}

export class Smoke {
  private readonly geo: THREE.PlaneGeometry;
  private readonly mat: THREE.ShaderMaterial;
  private readonly mesh: THREE.InstancedMesh;

  // CPU pool (preallocated; zero per-frame allocation).
  private readonly px = new Float32Array(MAX_P);
  private readonly py = new Float32Array(MAX_P);
  private readonly pz = new Float32Array(MAX_P);
  private readonly vx = new Float32Array(MAX_P);
  private readonly vy = new Float32Array(MAX_P);
  private readonly vz = new Float32Array(MAX_P);
  private readonly age = new Float32Array(MAX_P);
  private readonly life = new Float32Array(MAX_P);
  private readonly buoy = new Float32Array(MAX_P);
  private readonly drag = new Float32Array(MAX_P);
  private cursor = 0;
  private liveCount = 0;
  private acc = 0;          // fractional-spawn accumulator
  private wheelCursor = 0;  // alternates RL/RR spawn picks
  private elapsed = 0;

  // Instance attributes (held as fields — no per-frame getAttribute casts).
  private readonly spawnA: Float32Array;
  private readonly offsetA: Float32Array;
  private readonly ageA: Float32Array;
  private readonly lifeA: Float32Array;
  private readonly sizeA: Float32Array;
  private readonly seedA: Float32Array;
  private readonly tintA: Float32Array;
  private readonly aSpawn: THREE.InstancedBufferAttribute;
  private readonly aOffset: THREE.InstancedBufferAttribute;
  private readonly aAge: THREE.InstancedBufferAttribute;
  private readonly aLife: THREE.InstancedBufferAttribute;
  private readonly aSize: THREE.InstancedBufferAttribute;
  private readonly aSeed: THREE.InstancedBufferAttribute;
  private readonly aTint: THREE.InstancedBufferAttribute;

  constructor() {
    this.geo = new THREE.PlaneGeometry(1, 1); // weather.ts pattern: plain geo
                                              // carrying instanced attributes
    this.spawnA = new Float32Array(MAX_P * 3);
    this.offsetA = new Float32Array(MAX_P * 3);
    this.ageA = new Float32Array(MAX_P);
    this.lifeA = new Float32Array(MAX_P);
    this.sizeA = new Float32Array(MAX_P);
    this.seedA = new Float32Array(MAX_P);
    this.tintA = new Float32Array(MAX_P * 3);
    const inst = (arr: Float32Array, n: number): THREE.InstancedBufferAttribute => {
      const a = new THREE.InstancedBufferAttribute(arr, n);
      a.setUsage(THREE.DynamicDrawUsage);
      return a;
    };
    this.aSpawn = inst(this.spawnA, 3);
    this.aOffset = inst(this.offsetA, 3);
    this.aAge = inst(this.ageA, 1);
    this.aLife = inst(this.lifeA, 1);
    this.aSize = inst(this.sizeA, 1);
    this.aSeed = inst(this.seedA, 1);
    this.aTint = inst(this.tintA, 3);
    this.geo.setAttribute('aSpawn', this.aSpawn);
    this.geo.setAttribute('aOffset', this.aOffset);
    this.geo.setAttribute('aAge', this.aAge);
    this.geo.setAttribute('aLife', this.aLife);
    this.geo.setAttribute('aSize', this.aSize);
    this.geo.setAttribute('aSeed', this.aSeed);
    this.geo.setAttribute('aTint', this.aTint);

    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0.62 },
        uSunDirView: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color(1, 1, 1) },
        uAmbient: { value: new THREE.Color(0.45, 0.47, 0.52) },
      },
      vertexShader: SMOKE_VERT,
      fragmentShader: SMOKE_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.FrontSide, // view-space billboards keep their winding
      blending: THREE.NormalBlending,
    });
    this.mat.userData.shared = false; // per-instance: dispose() owns it

    this.mesh = new THREE.InstancedMesh(this.geo, this.mat, MAX_P);
    const ident = new THREE.Matrix4(); // all transforms identity; the shader places everything
    for (let i = 0; i < MAX_P; i++) this.mesh.setMatrixAt(i, ident);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6; // after skids (3), before weather (10)
    this.mesh.visible = false;
    this.mesh.matrixAutoUpdate = false;
  }

  install(scene: THREE.Scene): void {
    scene.add(this.mesh);
  }

  /** Feed the live rig lighting (RenderKit calls per frame, zero allocation):
   *  sun direction already in view space + sun/hemi colors as linear values. */
  setLighting(sunDirView: THREE.Vector3, sunColor: THREE.Color,
    ambientColor: THREE.Color): void {
    const u = this.mat.uniforms;
    (u.uSunDirView.value as THREE.Vector3).copy(sunDirView);
    (u.uSunColor.value as THREE.Color).copy(sunColor);
    (u.uAmbient.value as THREE.Color).copy(ambientColor);
  }

  /**
   * Optional integrator hook: puff n smoke particles at pos (impact/landing).
   * Allocation-free; ignores the vehicle state entirely.
   */
  burst(pos: THREE.Vector3, n: number): void {
    const count = Math.min(Math.floor(n), SPAWN_CAP * 2);
    for (let k = 0; k < count; k++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % MAX_P;
      const ang = rnd() * Math.PI * 2;
      const rad = 0.4 + rnd() * 1.4;
      const r = rnd();
      const x = pos.x;
      const y = pos.y + 0.05;
      const z = pos.z;
      this.px[i] = x; this.py[i] = y; this.pz[i] = z;
      this.vx[i] = Math.cos(ang) * rad;
      this.vy[i] = 0.5 + r * 0.9;
      this.vz[i] = Math.sin(ang) * rad;
      this.age[i] = 0;
      this.life[i] = 1.2 + r * 0.8;
      this.buoy[i] = 0.9;
      this.drag[i] = 1.6;
      this.tintA[i * 3] = DEFAULT_TINT[0];
      this.tintA[i * 3 + 1] = DEFAULT_TINT[1];
      this.tintA[i * 3 + 2] = DEFAULT_TINT[2];
      this.writeSpawn(i, x, y, z, 0.55 + r * 0.5, rnd() * 100);
    }
    if (count > 0) this.markStaticSpawnAttrs();
    this.mesh.visible = true;
  }

  /** Per-frame tick. Call from RenderKit.updateFx — zero allocations. */
  update(dt: number, state: SmokeState): void {
    this.elapsed += dt;
    this.mat.uniforms.uTime.value = this.elapsed;

    // ── integrate the pool ─────────────────────────────────────────────────
    let live = 0;
    let poolDirty = false;
    const t = this.elapsed;
    for (let i = 0; i < MAX_P; i++) {
      if (this.sizeA[i] <= 0) continue; // dead (collapsed)
      const a = this.age[i] + dt;
      if (a >= this.life[i]) {
        this.age[i] = this.life[i];
        this.ageA[i] = a;
        this.sizeA[i] = 0; // collapse: zero-area quad
        poolDirty = true;
        continue;
      }
      this.age[i] = a;
      // buoyancy + drag
      this.vy[i] += this.buoy[i] * dt;
      const dk = 1 - Math.min(1, this.drag[i] * dt);
      this.vx[i] *= dk; this.vy[i] *= dk; this.vz[i] *= dk;
      // turbulence: sin-field off the shared time uniform + per-particle seed
      const sd = this.seedA[i];
      this.vx[i] += Math.sin(sd * 17.3 + t * 1.9 + this.pz[i] * 1.3) * 0.85 * dt;
      this.vy[i] += Math.sin(sd * 29.1 + t * 1.3 + this.px[i] * 1.1) * 0.5 * dt;
      this.vz[i] += Math.cos(sd * 23.7 + t * 1.6 + this.pz[i] * 1.2) * 0.85 * dt;
      // integrate + road clamp
      this.px[i] += this.vx[i] * dt;
      this.py[i] += this.vy[i] * dt;
      this.pz[i] += this.vz[i] * dt;
      if (this.py[i] < 0.04) this.py[i] = 0.04;
      const i3 = i * 3;
      this.offsetA[i3] = this.px[i] - this.spawnA[i3];
      this.offsetA[i3 + 1] = this.py[i] - this.spawnA[i3 + 1];
      this.offsetA[i3 + 2] = this.pz[i] - this.spawnA[i3 + 2];
      this.ageA[i] = a;
      live++;
      poolDirty = true;
    }
    this.liveCount = live;
    if (poolDirty) {
      this.aOffset.needsUpdate = true;
      this.aAge.needsUpdate = true;
      this.aSize.needsUpdate = true;
    }

    // ── spawn ──────────────────────────────────────────────────────────────
    const spd = Math.abs(state.speed);
    const burn = state.burnout;
    const loose = LOOSE.has(state.surface);
    let rate = 0;
    let dust = false;
    if (burn > 0.10) {
      rate = burn * (loose ? DUST_RATE : SMOKE_RATE);
      dust = loose;
    } else if (loose && spd > 7) {
      rate = (spd / 45) * PASSIVE_DUST_K * (0.5 + burn);
      dust = true;
    }
    this.acc = Math.min(this.acc + rate * dt, 4);
    let spawned = 0;
    while (this.acc >= 1 && spawned < SPAWN_CAP) {
      this.acc -= 1;
      spawned++;
      this.spawnOne(dust, state);
    }
    if (spawned > 0) this.markStaticSpawnAttrs();

    this.mesh.visible = this.liveCount > 0 || spawned > 0;
  }

  /** Lay one particle at a rear wheel (alternating), type = dust | smoke. */
  private spawnOne(dust: boolean, state: SmokeState): void {
    // Alternate rear wheels; if both are airborne, drop this particle.
    this.wheelCursor ^= 1;
    let wheel = 2 + this.wheelCursor;
    if (!state.wheelGround[wheel]) {
      wheel = 2 + (1 - this.wheelCursor);
      if (!state.wheelGround[wheel]) return;
    }
    const i = this.cursor; // next pool slot (ring) — wheel index ≠ slot index
    this.cursor = (this.cursor + 1) % MAX_P;
    const p = state.wheelPos[wheel];
    const yaw = state.yaw;
    const backX = Math.sin(yaw);  // −forward: (sin yaw, cos yaw)
    const backZ = Math.cos(yaw);
    const r1 = rnd();
    const r2 = rnd();
    const r3 = rnd();
    const spd = Math.abs(state.speed);
    // Position: at the contact patch, kicked back + sideways off the tyre.
    const lat = (r2 - 0.5) * 0.36;
    const x = p.x + backX * (0.3 + r1 * 0.3) + backZ * lat;
    const z = p.z + backZ * (0.3 + r1 * 0.3) - backX * lat;
    const y = p.y + 0.06;
    // Velocity: rise + trail behind the car + lateral scatter.
    const trail = (dust ? 0.08 : 0.12) * spd * (0.5 + r3);
    const latV = (dust ? 1.0 : 1.3);
    this.vx[i] = backX * trail + (r2 - 0.5) * latV;
    this.vy[i] = dust ? 0.4 + r1 * 0.5 : 0.9 + r1 * 0.9;
    this.vz[i] = backZ * trail + (r3 - 0.5) * latV;
    this.age[i] = 0;
    this.life[i] = dust ? 1.0 + r1 * 0.9 : 1.5 + r1 * 1.2;
    this.buoy[i] = dust ? 0.15 + r2 * 0.2 : 0.9 + r2 * 0.6;
    this.drag[i] = dust ? 1.9 + r3 * 0.5 : 1.4 + r3 * 0.4;
    const base = TINTS[state.surface] ?? DEFAULT_TINT;
    const jitter = 0.88 + r1 * 0.24;
    const size = dust ? 0.38 + r2 * 0.42 : 0.60 + r2 * 0.65;
    // Jittered tint written straight into the instance array (allocation-free).
    this.tintA[i * 3] = base[0] * jitter;
    this.tintA[i * 3 + 1] = base[1] * jitter;
    this.tintA[i * 3 + 2] = base[2] * jitter;
    this.writeSpawn(i, x, y, z, size, r3 * 100);
  }

  /** Write spawn-position/age/size/seed attributes of particle i. */
  private writeSpawn(i: number, x: number, y: number, z: number,
    size: number, seed: number): void {
    const i3 = i * 3;
    this.spawnA[i3] = x; this.spawnA[i3 + 1] = y; this.spawnA[i3 + 2] = z;
    this.offsetA[i3] = 0; this.offsetA[i3 + 1] = 0; this.offsetA[i3 + 2] = 0;
    this.lifeA[i] = this.life[i];
    this.ageA[i] = 0;
    this.sizeA[i] = size;
    this.seedA[i] = seed;
    this.px[i] = x; this.py[i] = y; this.pz[i] = z;
  }

  /** Flag the spawn-time attributes for upload (called only when used). */
  private markStaticSpawnAttrs(): void {
    this.aSpawn.needsUpdate = true;
    this.aLife.needsUpdate = true;
    this.aSize.needsUpdate = true;
    this.aSeed.needsUpdate = true;
    this.aTint.needsUpdate = true;
    this.aOffset.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.parent?.remove(this.mesh);
    this.geo.dispose();
    this.mat.dispose();
  }
}
