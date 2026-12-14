import * as THREE from 'three';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

// Phase 8 look leap: the render used to end at OutputPass — raw engine output
// plus bloom reads as a viewport, not a game ("crude attempt", operator
// verdict). This pass runs in the sRGB domain after OutputPass (same slot
// contract as the CRT pass) and adds the presentation identity: an s-curve,
// a cool-shadow / warm-highlight split tone, a touch of saturation and a
// vignette. Subtle by design — grading must survive every mood, not fight it.
// Operator 2026-12-14 (sunset crop): "turn down saturation by 15%" — the
// phase-8 +8% boost reads as candy in the peach/mauve sunset family, so the
// knob drops to 1.08 × 0.85 = 0.918. Same note: "add a bit of noise filter
// like for the Radio mode" — the CRT pass's animated hash grain at half its
// strength here; Synth mode switches it off because the CRT pass already
// carries the full 0.03 grain (renderer.setSynth gates uGrain).
/** Base grain amplitude; renderer.setSynth restores this when Synth is off. */
export const GRADE_GRAIN = 0.015;

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uContrast: { value: 1.06 },
    uSat: { value: 0.918 },
    uVignette: { value: 0.3 },
    // Radio-mode-style grain (crtPass hash21): 0 = off; setSynth(true)
    // zeroes it so the two grain sources never stack.
    uGrain: { value: GRADE_GRAIN },
    uTime: { value: 0 },
    uResolution: { value: new THREE.Vector2(1, 1) },
    // Phase 21 — speed FX: 0 at rest, 1 at ~70 m/s (RenderKit drives it from
    // the vehicle snapshot every frame).
    uSpeed01: { value: 0 },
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
    uniform float uSpeed01;
    uniform float uGrain;
    uniform float uTime;
    uniform vec2 uResolution;
    varying vec2 vUv;

    // Same hash as the CRT pass — the grain character must read identical.
    float hash21(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
    }
    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      // Phase 21 — speed FX: micro radial chromatic aberration, gated off at
      // rest (2 extra taps only while moving; ~1.5 px of split at 70 m/s).
      float sp = uSpeed01 * uSpeed01;
      if (sp > 0.01) {
        vec2 ca = (vUv - 0.5) * sp * 0.004;
        c.r = texture2D(tDiffuse, vUv + ca).r;
        c.b = texture2D(tDiffuse, vUv - ca).b;
      }
      c = (c - 0.5) * uContrast + 0.5;                 // s-curve
      float l = dot(c, vec3(0.299, 0.587, 0.114));
      c += vec3(-0.015, 0.0, 0.030) * (1.0 - smoothstep(0.0, 0.5, l));  // cool shadows
      c += vec3(0.030, 0.012, -0.010) * smoothstep(0.55, 1.0, l);       // warm highs
      c = mix(vec3(l), c, uSat);
      float r = length(vUv - 0.5) * 1.414;
      // Vignette deepens with speed (phase 21) — the frame closes in slightly.
      c *= 1.0 - (uVignette + sp * 0.16) * smoothstep(0.55, 1.25, r);
      // Radio-mode-style animated grain (operator 2026-12-14): per-pixel
      // hash shimmer, last so it is not graded away by contrast/vignette.
      c += (hash21(vUv * uResolution + fract(uTime) * 61.7) - 0.5) * uGrain;
      gl_FragColor = vec4(c, 1.0);
    }`,
};

export function createGradePass(): ShaderPass {
  return new ShaderPass(GradeShader);
}