import * as THREE from 'three';
import { Pass } from 'three/addons/postprocessing/Pass.js';

// Phase 17 — screen-space reflections, budgeted to replace the planar
// mirror pass on slick road (audit: mirror vs SSR GPU ms + draws; the knob
// in RenderKit doubles as the mirror-pass gate).
//
//   • geometry source: the SSAO packed-depth prepass (full-res RGBA8), so no
//     extra scene pass;
//   • hit colours: the AO-composited beauty read from the composer chain
//     (readBuffer at this pass's position) — emissives reflect for free;
//   • half-res RT, 16-tap cap, growing step, 40 m max distance; a ray that
//     leaves bounds or exhausts taps on far/sky geometry falls back to the
//     beauty colour at its last in-bounds tap, so sky reflections survive
//     (the mirror pass's biggest contribution);
//   • needsSwap = false: the pass writes only its own RT (the road shader
//     samples it next frame — one-frame lag, invisible at chase-cam speed)
//     and leaves the composer buffers untouched.
//
// Draw cost: +1 fullscreen draw. Mirror cost it replaces: ~109 draws city.

const SSR_FRAG = /* glsl */ `
#include <packing>
uniform sampler2D tDepth;
uniform sampler2D tBeauty;
uniform mat4 uInvProj;
uniform mat4 uProj;
uniform float uMaxDist;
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
  if (d0 >= 0.9999) { gl_FragColor = vec4(0.0, 0.0, 0.0, 0.0); return; }
  vec3 pos = viewPos(vUv, d0);
  vec3 n = normalize(cross(dFdx(pos), dFdy(pos)));
  n = dot(n, -pos) < 0.0 ? -n : n;

  vec3 dir = normalize(pos);
  vec3 R = reflect(dir, n);
  if (R.z > -0.02) { gl_FragColor = vec4(0.0, 0.0, 0.0, 0.0); return; }

  float stepLen = 0.25;
  vec3 p = pos + R * stepLen;
  vec2 lastUv = vec2(-1.0);
  vec3 hitCol = vec3(0.0);
  float hit = 0.0;
  for (int i = 0; i < 16; i++) {
    vec4 clip = uProj * vec4(p, 1.0);
    vec2 suv = clip.xy / clip.w * 0.5 + 0.5;
    if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) break;
    lastUv = suv;
    float ds = winDepth(suv);
    if (ds < 0.9999) {
      float sd = -viewPos(suv, ds).z;   // surface view distance
      float md = -p.z;                  // march point view distance
      // March point inside geometry → hit (thickness window in view z).
      if (sd < md - 0.05 && sd > md - 2.5) {
        hit = 1.0;
        hitCol = texture2D(tBeauty, suv).rgb;
        break;
      }
    }
    stepLen *= 1.12;
    p += R * stepLen;
    if (-p.z > uMaxDist) break;
  }
  // Miss with an in-bounds last tap = far/sky reflection: keep its colour.
  if (hit < 0.5 && lastUv.x >= 0.0) {
    hit = 1.0;
    hitCol = texture2D(tBeauty, lastUv).rgb;
  }
  gl_FragColor = vec4(hitCol, hit);
}`;

const SSR_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

export class SsrPass extends Pass {
  private readonly rt: THREE.WebGLRenderTarget;
  private readonly quadScene = new THREE.Scene();
  private readonly quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly mat: THREE.ShaderMaterial;

  constructor() {
    super();
    this.needsSwap = false;
    this.rt = new THREE.WebGLRenderTarget(2, 2, {
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, type: THREE.HalfFloatType,
    });
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: { value: null },
        tBeauty: { value: null },
        uInvProj: { value: new THREE.Matrix4() },
        uProj: { value: new THREE.Matrix4() },
        uMaxDist: { value: 40.0 },
      },
      vertexShader: SSR_VERT,
      fragmentShader: SSR_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    quad.frustumCulled = false;
    this.quadScene.add(quad);
  }

  get texture(): THREE.Texture { return this.rt.texture; }

  setSize(w: number, h: number): void {
    this.rt.setSize(Math.max(2, Math.floor(w / 2)), Math.max(2, Math.floor(h / 2)));
  }

  setDepthTexture(t: THREE.Texture): void { this.mat.uniforms.tDepth.value = t; }

  /** March matrices follow the live camera (called by RenderKit.render). */
  updateMatrices(invProj: THREE.Matrix4, proj: THREE.Matrix4): void {
    (this.mat.uniforms.uInvProj.value as THREE.Matrix4).copy(invProj);
    (this.mat.uniforms.uProj.value as THREE.Matrix4).copy(proj);
  }

  render(renderer: THREE.WebGLRenderer, _writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget): void {
    const u = this.mat.uniforms;
    u.tBeauty.value = readBuffer.texture;
    renderer.setRenderTarget(this.rt);
    renderer.render(this.quadScene, this.quadCam);
    renderer.setRenderTarget(null);
  }
}