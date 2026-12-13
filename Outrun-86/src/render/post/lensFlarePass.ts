import * as THREE from 'three';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

// Phase 21 — LENS FLARE REBUILD (operator: "lens flares are multiplied
// somehow"). The phase-18 pass extracted bright pixels SCREEN-WIDE at
// threshold 1.05 and spawned a 7-ghost train per source in superposition: in
// bright moods the sky itself passed the threshold, so every lit window,
// taillamp and the sun stacked its own ghosts + streak ridge into the frame —
// multiplied bands with hard rectangular edges over the whole image, and a
// blown-out sun on the title screen (operator photos, 2026-12-13).
//
// NEW ALGORITHM — one anchored source: RenderKit projects the sky rig's sun
// direction into screen space each frame (setSunWorld → updateFx) and hands
// the pass uSunUv + a smoothed uSunVisible. The shader does ONE bright tap at
// the sun; if its luminance passes the threshold the flare composites:
//   • 5 analytic ghosts (soft discs + aperture rings) on the sun→centre axis,
//     smoothstep-edged — no texture taps for the ghosts, so no hard edges or
//     banding;
//   • a tight halo hugging the sun;
//   • ONE anamorphic streak through the sun's row, gated on very bright
//     sources only (the old per-ghost streaks were the "stacked bands").
// Everything scales by uSunVisible × source luminance, so an occluded or
// off-screen sun fades out for free — the single tap reads whatever the
// terrain/sky actually put at the sun's uv.
//
// POSITION IN CHAIN (renderer.ts): unchanged — AFTER UnrealBloom, BEFORE
// OutputPass; additive composite onto the post-bloom linear HDR (needsSwap =
// true, the ShaderPass default). Flare energy stays well under 1 linear so
// ACES rolls it off gently instead of clipping to white.
//
// GATING: uSunVisible (CPU: facing + on-screen + ~5/s smoothing), the res
// ladder still disables the pass at the shed floor (.enabled), and the
// luminance gate kills everything when the sun tap is dark.
//
// GLSL note: the chain compiles as GLSL ES 1.00 (texture2D/gl_FragColor
// style, like every other pass here) — ghost parameters are an if-chain and
// the loop bound is constant, so the loop itself is legal.
//
// COST: +1 fullscreen draw. Taps: 2 worst case (base + sun) — was up to 22.
//
// INTEGRATOR CONTRACT (main.ts): kit.setSunWorld(sky.sunWorld) beside
// sky.update; kit.updateFx projects + smooths. Knob: kit.setLensFlare(bool).

const FLARE_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform vec2 uSunUv;
uniform float uSunVisible;
uniform float uAspect;
uniform float uIntensity;
uniform float uThreshold;
uniform float uKnee;
varying vec2 vUv;

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

// Soft-knee bright extraction: 0 below threshold, full colour a knee above.
vec3 extract(vec3 c) {
  float w = smoothstep(uThreshold, uThreshold + uKnee, luma(c));
  return c * w;
}

void main() {
  vec3 base = texture2D(tDiffuse, vUv).rgb;
  vec3 flare = vec3(0.0);
  vec3 streak = vec3(0.0);

  // ONE source tap at the anchored sun position.
  vec3 src = extract(texture2D(tDiffuse, uSunUv).rgb);
  float sl = luma(src);
  // Aspect-corrected space: q/s are offsets from screen centre scaled by the
  // aspect ratio, so ghost discs stay circular on any window ratio.
  vec2 q = (vUv - 0.5) * vec2(uAspect, 1.0);
  vec2 s = (uSunUv - 0.5) * vec2(uAspect, 1.0);
  float vis = uSunVisible * smoothstep(0.001, 0.05, sl);
  if (vis > 0.001) {
    // Source-distance fade: a sun near the screen edge stops spawning ghosts.
    float edge = 1.0 - smoothstep(0.42, 0.78, length(s));
    float energy = vis * edge * min(sl, 2.2) / 2.2;

    // 5 ghosts fanning along the sun→centre axis (P = C + f·(S − C)): 3 soft
    // discs + 2 aperture rings. Analytic shapes only — no taps, no hard rims.
    for (int k = 0; k < 5; k++) {
      float f;
      vec3 tint;
      float ring;   // 1 = aperture ring, 0 = disc
      float amp;
      if (k == 0)      { f = 0.22; tint = vec3(0.42, 0.58, 1.00); ring = 0.0; amp = 0.16; }
      else if (k == 1) { f = 0.50; tint = vec3(1.00, 0.70, 0.32); ring = 1.0; amp = 0.10; }
      else if (k == 2) { f = 0.85; tint = vec3(0.72, 0.42, 1.00); ring = 0.0; amp = 0.13; }
      else if (k == 3) { f = 1.40; tint = vec3(0.45, 0.80, 0.95); ring = 1.0; amp = 0.09; }
      else             { f = 1.85; tint = vec3(1.00, 0.88, 0.70); ring = 0.0; amp = 0.11; }

      vec2 g = f * s;                        // ghost centre (q-space)
      float r = 0.020 + 0.045 * f;           // reads larger farther out
      float d = length(q - g);
      float shape;
      if (ring > 0.5) {
        // Aperture ring: soft annulus — bright thin edge, dark centre.
        shape = smoothstep(r, r * 0.72, d) * smoothstep(r * 0.42, r * 0.78, d);
      } else {
        // Disc: gaussian-ish falloff, no rim.
        shape = exp(-d * d / (r * r * 0.35));
      }
      flare += tint * shape * amp;
    }

    // Halo hugging the sun (tight, warm-white).
    float d0 = length(q - s);
    flare += vec3(1.0, 0.92, 0.80) * exp(-d0 * d0 * 260.0) * 0.22;

    // ONE anamorphic streak through the sun's row — very bright sources only.
    float sGate = smoothstep(1.15, 1.75, sl);
    if (sGate > 0.0) {
      float dy = vUv.y - uSunUv.y;
      float dx = abs(vUv.x - uSunUv.x);
      float ridge = exp(-dy * dy * 26000.0) * (1.0 - smoothstep(0.0, 0.24, dx));
      streak = vec3(0.70, 0.78, 1.0) * sGate * ridge;
    }

    flare *= energy * 0.70;
    streak *= energy * 0.45;
  }

  vec3 col = base + (flare + streak) * uIntensity;
  gl_FragColor = vec4(col, 1.0);
}
`;

/**
 * Build the lens-flare pass. Insert AFTER bloom, BEFORE OutputPass (see
 * renderer.ts). needsSwap stays true (ShaderPass default): the pass reads the
 * composer readBuffer and writes base+flare to writeBuffer, which the composer
 * swaps in for OutputPass.
 */
export function createLensFlarePass(): ShaderPass {
  const pass = new ShaderPass({
    uniforms: {
      tDiffuse: { value: null as THREE.Texture | null },
      uSunUv: { value: new THREE.Vector2(0.5, 0.5) },
      uSunVisible: { value: 0 },
      uAspect: { value: 1 },
      uIntensity: { value: 0.8 },
      uThreshold: { value: 1.05 }, // just over the bright end of the HDR clamp
      uKnee: { value: 0.55 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: FLARE_FRAG,
  });
  pass.material.userData.shared = true; // owned by the composer chain
  return pass;
}
