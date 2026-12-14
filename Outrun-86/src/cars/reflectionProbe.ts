// reflectionProbe.ts — live reflection map for the hero + opponent car paint.
//
// Operator request 2026-12-14: "Use a reflection map for the hero and
// opponent cars." The mood IBL bake (environment.ts) is a smooth gradient +
// sun glow: correct lighting, but content-free — at night the body reflects
// nothing readable and the paint reads flat. This probe captures the ACTUAL
// scene into a 128² cube around the player car and PMREMs the sweep into a
// roughness-correct env that every registered car material samples (carFill
// .ts registry = hero paint/accent + the traffic/rival/police bank paint —
// they all ride near the player, so one probe serves the whole field).
// Bodies pick up real content: neon and streetlight streaks at night, the
// sky/sand horizon line in the desert, road bounce below.
//
// COST (house rules: zero per-frame allocations, draws budget intact):
//   • the cube refreshes every REFRESH_S seconds, ONE face per frame (a
//     6-frame sweep) — no single-frame draw spike; shadow-map auto-update
//     pauses across the sweep so faces don't re-render shadows;
//   • the sweep is PMREM'd once at completion (blur chain at ≤128², a few ms
//     every few seconds) and swapped in atomically — cars never sample a
//     half-built cube;
//   • per frame idle: one clock compare. Cameras, cube RT and the generator
//     are built once in the constructor.
//
// Face order + up vectors follow three's CubeCamera convention (PX, NX, PY,
// NY, PZ, NZ), applied in world space to cameras that actually sit at the
// probe position.

import * as THREE from 'three';
import { setCarReflectionMap } from './carFill';

const SIZE = 128;      // cube faces — paint roughness ≥ 0.24 never resolves more
const REFRESH_S = 2.5; // sweep cadence while driving

const FACES: { dir: [number, number, number]; up: [number, number, number] }[] = [
  { dir: [1, 0, 0], up: [0, 1, 0] },   // +X
  { dir: [-1, 0, 0], up: [0, 1, 0] },  // -X
  { dir: [0, 1, 0], up: [0, 0, -1] },  // +Y
  { dir: [0, -1, 0], up: [0, 0, 1] },  // -Y
  { dir: [0, 0, 1], up: [0, 1, 0] },   // +Z
  { dir: [0, 0, -1], up: [0, 1, 0] },  // -Z
];

export class ReflectionProbe {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly rt: THREE.WebGLCubeRenderTarget;
  private readonly gen: THREE.PMREMGenerator;
  private readonly hero: THREE.Object3D | null; // hidden during capture
  private pmrem: THREE.WebGLRenderTarget | null = null;
  private readonly cams: THREE.PerspectiveCamera[] = [];
  private clock = 0;
  private nextAt = 0;   // sim seconds until the next sweep starts
  private face = -1;    // face rendered this frame (-1 = idle)

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene,
    hero: THREE.Object3D | null = null) {
    this.renderer = renderer;
    this.scene = scene;
    this.hero = hero;
    this.rt = new THREE.WebGLCubeRenderTarget(SIZE, {
      generateMipmaps: false, // PMREM owns the roughness response
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    this.rt.texture.mapping = THREE.CubeReflectionMapping;
    this.gen = new THREE.PMREMGenerator(renderer);
    for (let i = 0; i < 6; i++) {
      // far 1400 = the main camera's far: the sky dome is a 1200 m mesh
      // centred on the MAIN camera, so a 400 m far plane clipped it and the
      // faces lost the horizon to the flat clear colour.
      this.cams.push(new THREE.PerspectiveCamera(90, 1, 0.3, 1400));
    }
  }

  /** Force a sweep at the next update (mood / track change). */
  invalidate(): void {
    this.face = -1;
    this.nextAt = this.clock;
  }

  /** Per-frame: drive the sweep. dt in sim seconds, pos = probe centre. */
  update(dt: number, pos: THREE.Vector3): void {
    this.clock += dt;
    if (this.face < 0 && this.clock >= this.nextAt) this.face = 0;
    if (this.face < 0) return;

    if (this.face === 0) {
      // sweep start: place the six face cameras at the probe, pause shadow
      // auto-update so the faces don't each re-render the shadow map
      for (let i = 0; i < 6; i++) {
        const f = FACES[i];
        const c = this.cams[i];
        c.position.copy(pos);
        c.up.set(f.up[0], f.up[1], f.up[2]);
        c.lookAt(pos.x + f.dir[0], pos.y + f.dir[1], pos.z + f.dir[2]);
        c.updateMatrixWorld();
      }
      this.renderer.shadowMap.autoUpdate = false;
    }

    // The probe sits INSIDE the hero body — hide it for the capture so the
    // faces don't fill with hood/roof interior. Restored in the same
    // synchronous block, so the main render never sees the flip. Rivals and
    // traffic stay visible: their paint should reflect each other.
    const heroVis = this.hero ? this.hero.visible : false;
    if (this.hero) this.hero.visible = false;
    this.renderer.setRenderTarget(this.rt, this.face);
    this.renderer.render(this.scene, this.cams[this.face]);
    this.renderer.setRenderTarget(null);
    if (this.hero) this.hero.visible = heroVis;

    this.face++;
    if (this.face < 6) return;

    // sweep complete: PMREM into a roughness-correct env and swap atomically
    this.face = -1;
    this.nextAt = this.clock + REFRESH_S;
    this.renderer.shadowMap.autoUpdate = true;
    const next = this.gen.fromCubemap(this.rt.texture);
    if (this.pmrem) this.pmrem.dispose();
    this.pmrem = next;
    setCarReflectionMap(next.texture);
  }

  dispose(): void {
    this.gen.dispose();
    this.rt.dispose();
    this.pmrem?.dispose();
    this.pmrem = null;
  }
}