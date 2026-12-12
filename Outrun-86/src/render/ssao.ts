import * as THREE from 'three';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

// Phase 15 — screen-space ambient occlusion, budgeted for the browser band.
//
// Three pieces per frame (all outside the composer's MSAA target):
//   1. depth prepass — the scene re-rendered at the AO resolution (aoScale
//      in RenderKit; full res since the phase-16 audit) with an override
//      MeshDepthMaterial (RGBADepthPacking, so the depth survives as exact
//      RGBA8 bytes). Transparent FX (rain streaks, splash rings, light pools,
//      contact decals) are hidden for this pass via a pooled traverse: their
//      depth would speckle the AO of everything behind them.
//   2. AO pass — 12-tap view-space hemisphere kernel at the resolution
//      RenderKit's aoScale picks (default full res since the phase-16 GPU
//      budget audit: +0.10 ms mean vs half-res), per-pixel static rotation
//      hash, range window so far geometry cannot halo thin props. Normals
//      come from screen-space derivatives of the reconstructed view
//      position (no normal buffer, no second scene pass).
//   3. composite — full res, inside the composer chain right after RenderPass
//      (before the 1.35 clamp and the threshold-1.0 bloom): beauty × AO with
//      an emissive-preserving luminance mask, so neon windows and the sunlit
//      car keep their bloom while diffuse crevices darken.
//
// Cost: +1 scene draw pass at half res + 2 fullscreen draws. City measures
// ~383 draws both-side with the mirror pass, vs the ≤2,000 cap.

const AO_FRAG = /* glsl */ `
#include <packing>
uniform sampler2D tDepth;
uniform mat4 uInvProj;
uniform mat4 uProj;
uniform vec2 uTexel;      // half-res AO target texel size
uniform float uRadius;    // kernel radius, metres (view space)
uniform float uIntensity;
varying vec2 vUv;

vec3 viewPos(vec2 uv, float winZ) {
  vec4 vp = uInvProj * vec4(uv * 2.0 - 1.0, winZ * 2.0 - 1.0, 1.0);
  return vp.xyz / vp.w;
}

float winDepth(vec2 uv) {
  return unpackRGBAToDepth(texture2D(tDepth, uv));
}

void main() {
  float d0 = winDepth(vUv);
  vec3 vp = viewPos(vUv, d0);
  float dist = -vp.z;
  // Sky / far plane: nothing to occlude.
  if (d0 >= 0.9999) { gl_FragColor = vec4(1.0); return; }

  vec3 n = normalize(cross(dFdx(vp), dFdy(vp)));
  n = dot(n, -vp) < 0.0 ? -n : n;   // face toward the camera origin

  // Static per-pixel kernel rotation: stable noise, no temporal shimmer.
  float rot = fract(sin(dot(vUv, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831853;
  vec3 t = normalize(cross(n, vec3(0.0, 1.0, 0.001)));
  vec3 b = cross(n, t);

  float occ = 0.0;
  for (int i = 0; i < 12; i++) {
    float fi = float(i);
    float a = rot + fi * 2.39996323;             // golden angle spiral
    float r = uRadius * (0.25 + 0.75 * (fi + 0.5) / 12.0);
    vec3 sp = vp + (t * cos(a) + b * sin(a)) * r * 0.85 + n * r * 0.35;
    vec4 clip = uProj * vec4(sp, 1.0);
    vec2 suv = clip.xy / clip.w * 0.5 + 0.5;
    if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) continue;
    float ds = winDepth(suv);
    if (ds >= 0.9999) continue;
    float distS = -viewPos(suv, ds).z;
    // Occluded when an occluder sits between camera and sample, inside the
    // kernel range window (stops far geometry haloing thin props).
    if (distS < dist - 0.02 && distS > dist - uRadius * 2.0) occ += 1.0;
  }

  float ao = 1.0 - uIntensity * occ / 12.0;
  // Half-res AO turns noisy past ~30 m; fade to 1 with distance.
  ao = mix(ao, 1.0, clamp((dist - 25.0) / 25.0, 0.0, 1.0));
  gl_FragColor = vec4(clamp(ao, 0.0, 1.0), 0.0, 0.0, 1.0);
}`;

const AO_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const COMP_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform sampler2D tAO;
uniform vec2 uTexel;   // AO target texel size (full-res pass, half-res source)
varying vec2 vUv;

void main() {
  vec3 c = texture2D(tDiffuse, vUv).rgb;
  // 4-tap gather smooths the half-res AO without a separate blur pass.
  float ao = 0.0;
  ao += texture2D(tAO, vUv + vec2( 0.75,  0.75) * uTexel).r;
  ao += texture2D(tAO, vUv + vec2(-0.75,  0.75) * uTexel).r;
  ao += texture2D(tAO, vUv + vec2( 0.75, -0.75) * uTexel).r;
  ao += texture2D(tAO, vUv + vec2(-0.75, -0.75) * uTexel).r;
  ao *= 0.25;
  // Emissive-preserving mask on pre-clamp HDR luminance: neon (≈4) and the
  // sunlit white car (>1) keep their bloom; diffuse surfaces occlude.
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float mask = smoothstep(0.95, 1.5, lum);
  gl_FragColor = vec4(mix(c * ao, c, mask), 1.0);
}`;

export const COMP_VERT = AO_VERT;

export class SsaoSystem {
  private readonly depthRT: THREE.WebGLRenderTarget;
  private readonly aoRT: THREE.WebGLRenderTarget;
  private readonly quadScene = new THREE.Scene();
  private readonly quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: THREE.Mesh;
  private readonly aoMat: THREE.ShaderMaterial;
  private readonly depthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  private readonly hidden: THREE.Object3D[] = [];
  readonly composite: ShaderPass;

  constructor() {
    this.depthRT = new THREE.WebGLRenderTarget(2, 2, {
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
    });
    this.aoRT = new THREE.WebGLRenderTarget(2, 2, {
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      format: THREE.RedFormat,
    });
    this.aoMat = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: { value: this.depthRT.texture },
        uInvProj: { value: new THREE.Matrix4() },
        uProj: { value: new THREE.Matrix4() },
        uTexel: { value: new THREE.Vector2(0.5, 0.5) },
        uRadius: { value: 0.9 },
        uIntensity: { value: 1.0 },
      },
      vertexShader: AO_VERT,
      fragmentShader: AO_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.aoMat);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
    this.composite = new ShaderPass(new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tAO: { value: this.aoRT.texture },
        uTexel: { value: new THREE.Vector2(0.5, 0.5) },
      },
      vertexShader: COMP_VERT,
      fragmentShader: COMP_FRAG,
      depthTest: false,
      depthWrite: false,
    }));
  }

  /** Phase 17: packed-depth source for the SSR raymarch. */
  get depthTexture(): THREE.Texture { return this.depthRT.texture; }

  /** Buffer dimensions for the AO depth + occlusion targets (final size). */
  setSize(w: number, h: number): void {
    const bw = Math.max(2, Math.floor(w));
    const bh = Math.max(2, Math.floor(h));
    this.depthRT.setSize(bw, bh);
    this.aoRT.setSize(bw, bh);
    (this.aoMat.uniforms.uTexel.value as THREE.Vector2).set(1 / bw, 1 / bh);
    (this.composite.material.uniforms.uTexel.value as THREE.Vector2).set(1 / bw, 1 / bh);
  }

  /** Depth prepass + AO compute. Call before composer.render(). */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    // Hide transparent FX for the depth prepass (pooled: no per-frame alloc).
    this.hidden.length = 0;
    scene.traverse(this.collectTransparent);
    for (let i = 0; i < this.hidden.length; i++) this.hidden[i].visible = false;
    const prevOverride = scene.overrideMaterial;
    scene.overrideMaterial = this.depthMat;
    renderer.setRenderTarget(this.depthRT);
    renderer.render(scene, camera);
    scene.overrideMaterial = prevOverride;
    renderer.setRenderTarget(null);
    for (let i = 0; i < this.hidden.length; i++) this.hidden[i].visible = true;

    const u = this.aoMat.uniforms;
    (u.uInvProj.value as THREE.Matrix4).copy(camera.projectionMatrixInverse);
    (u.uProj.value as THREE.Matrix4).copy(camera.projectionMatrix);
    renderer.setRenderTarget(this.aoRT);
    renderer.render(this.quadScene, this.quadCam);
    renderer.setRenderTarget(null);
  }

  // Transparent FX must not write depth: their quads would speckle the AO of
  // everything behind them. Pooled object list, index-counted (zero alloc).
  private readonly collectTransparent = (obj: THREE.Object3D): void => {
    const mat = (obj as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    if (mat && !Array.isArray(mat) && mat.transparent && obj.visible) this.hidden.push(obj);
  };
}