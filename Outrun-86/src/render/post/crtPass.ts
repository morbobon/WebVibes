import * as THREE from 'three';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

// TDD §3.6 #4 — the Week-9 "C64 / Synth Mode" CRT pass. Appended AFTER
// OutputPass in the composer chain (see renderer.ts §3.1), so it operates on
// the final sRGB image, not linear HDR: classic scanline contrast, no
// tone-mapping/colorspace includes — the pass is terminal (ShaderPass renders
// to screen for the last pass) and outputs gl_FragColor directly.
// All effects are cheap: sin scanlines, radial chromatic aberration, vignette,
// barrel warp (clamped to edge colour) and a faint animated grain.

const CRT_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const CRT_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform float uTime;
uniform vec2 uResolution;
varying vec2 vUv;

float hash21(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

void main() {
  // Barrel distortion: warp the sample position, clamp to the edge colour.
  vec2 cc = vUv * 2.0 - 1.0;
  float r2 = dot(cc, cc);
  vec2 warped = cc * (1.0 + 0.06 * r2);
  vec2 uv = warped * 0.5 + 0.5;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  // Chromatic aberration: radial RGB offset, stronger toward the edges.
  vec2 ca = cc * r2 * 0.004;
  vec3 col;
  col.r = texture2D(tDiffuse, uv + ca).r;
  col.g = texture2D(tDiffuse, uv).g;
  col.b = texture2D(tDiffuse, uv - ca).b;

  // Scanlines: resolution-aware sin, subtle darkening between the lines.
  float scan = 0.92 + 0.08 * sin(uv.y * uResolution.y * 3.14159);
  col *= scan;

  // Vignette.
  col *= 1.0 - 0.35 * r2;

  // Faint animated grain.
  col += (hash21(uv * uResolution + fract(uTime) * 61.7) - 0.5) * 0.03;

  gl_FragColor = vec4(col, 1.0);
}
`;

/** Build the terminal CRT pass; append it after OutputPass in Synth mode. */
export function createCRTPass(): ShaderPass {
  const pass = new ShaderPass({
    uniforms: {
      tDiffuse: { value: null },
      uTime: { value: 0 },
      uResolution: { value: new THREE.Vector2(1, 1) },
    },
    vertexShader: CRT_VERT,
    fragmentShader: CRT_FRAG,
  });
  pass.material.userData.shared = true; // owned by the composer chain, not per-frame
  return pass;
}
