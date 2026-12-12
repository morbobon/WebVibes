import * as THREE from 'three';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

// Phase 8 look leap: the render used to end at OutputPass — raw engine output
// plus bloom reads as a viewport, not a game ("crude attempt", operator
// verdict). This pass runs in the sRGB domain after OutputPass (same slot
// contract as the CRT pass) and adds the presentation identity: an s-curve,
// a cool-shadow / warm-highlight split tone, a touch of saturation and a
// vignette. Subtle by design — grading must survive every mood, not fight it.
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uContrast: { value: 1.06 },
    uSat: { value: 1.08 },
    uVignette: { value: 0.3 },
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform float uContrast;
    uniform float uSat;
    uniform float uVignette;
    varying vec2 vUv;
    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      c = (c - 0.5) * uContrast + 0.5;                 // s-curve
      float l = dot(c, vec3(0.299, 0.587, 0.114));
      c += vec3(-0.015, 0.0, 0.030) * (1.0 - smoothstep(0.0, 0.5, l));  // cool shadows
      c += vec3(0.030, 0.012, -0.010) * smoothstep(0.55, 1.0, l);       // warm highs
      c = mix(vec3(l), c, uSat);
      float r = length(vUv - 0.5) * 1.414;
      c *= 1.0 - uVignette * smoothstep(0.55, 1.25, r);
      gl_FragColor = vec4(c, 1.0);
    }`,
};

export function createGradePass(): ShaderPass {
  return new ShaderPass(GradeShader);
}