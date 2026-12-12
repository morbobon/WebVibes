import * as THREE from 'three';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

// Realism pass — ATMOSPHERE & FX batch: screen-space lens flares.
//
// POSITION IN CHAIN (renderer.ts): inserted AFTER UnrealBloom and BEFORE
// OutputPass, so it reads the post-clamp (≤1.35), post-bloom linear HDR and
// additively composites onto the chain buffer (needsSwap = true, the ShaderPass
// default — base + flare written to writeBuffer). OutputPass tone-maps the
// result, so flare energy above 1 rolls off through ACES like real highlights.
//
// ALGORITHM — one fullscreen quad, no CPU light list:
//   For each ghost k with radial factor f ∈ {0.2, 0.4, 0.6, 0.8, 1.3, 1.6, 1.9}
//   the ghost sits at P = C + f·(S − C) for source S. Inverting per fragment:
//   S_k = C + (u − C)/f — the position a bright pixel must occupy for THIS
//   fragment to receive ghost k. Each ghost samples the readBuffer at S_k
//   (1 centre tap + 2 radial side taps = a soft radially-elongated blob),
//   extracts luminance over threshold 1.05 with a soft knee, tints it
//   (cool blue / amber / violet cycle) and accumulates. Bright sources
//   therefore spawn their whole ghost train for free, in superposition.
//   The horizontal streak reuses the SAME centre taps (zero extra samples):
//   for any ghost whose source luminance passes 1.12, the fragment adds a
//   horizontal gaussian ridge centred on S_k — an anamorphic smear for very
//   bright sources only.
//
// GATING: flare energy fades with luminance above threshold (soft knee) and
// with distance from screen center (smoothstep 0.30→0.72 of the half-uv);
// RenderKit disables the pass at the res-ladder floor (shed) via .enabled.
//
// GLSL note: the chain compiles as GLSL ES 1.00 (texture2D/gl_FragColor style,
// like every other pass here) — no array constructors; the ghost factors and
// tints are if-chains, the loop bound is constant so the loop itself is legal.
//
// COST: +1 fullscreen draw. Taps: 7 centre taps always; the 14 side taps only
// run for ghosts over threshold (branch is screen-coherent — a dark frame costs
// 8 taps, a sun-filled frame 22). ~0.25–0.45 ms at 1080p–1440p dpr 1.5 on the
// audit box; the res ladder sheds resolution under sustained overload.
//
// INTEGRATOR CONTRACT (main.ts): nothing to call — RenderKit owns the pass,
// inserts it in the constructor and gates .enabled inside updateFx().
// Optional knob: kit.setLensFlare(bool).

const FLARE_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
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
  vec2 d = vUv - 0.5;
  float dc = length(d);
  vec2 dh = dc > 0.0001 ? d / dc : vec2(0.0, 1.0);

  // Ghosts fade toward the screen edges (spec: distance-from-center gate).
  float centerFade = 1.0 - smoothstep(0.30, 0.72, dc);

  vec3 flare = vec3(0.0);
  vec3 streak = vec3(0.0);

  for (int k = 0; k < 7; k++) {
    // Radial factor per ghost (ES 1.00-safe if-chain; loop bound constant).
    float f;
    vec3 tint;
    if (k == 0)      { f = 0.2; tint = vec3(0.42, 0.58, 1.00); } // cool blue
    else if (k == 1) { f = 0.4; tint = vec3(1.00, 0.70, 0.32); } // amber
    else if (k == 2) { f = 0.6; tint = vec3(0.72, 0.42, 1.00); } // violet
    else if (k == 3) { f = 0.8; tint = vec3(0.45, 0.80, 0.95); } // ice cyan
    else if (k == 4) { f = 1.3; tint = vec3(1.00, 0.78, 0.40); } // warm amber
    else if (k == 5) { f = 1.6; tint = vec3(0.60, 0.45, 1.00); } // deep violet
    else             { f = 1.9; tint = vec3(1.00, 0.90, 0.75); } // warm white

    // Inverse map: where must the source be for this fragment to be ghost k?
    vec2 S = 0.5 + d / f;
    if (S.x < 0.0 || S.x > 1.0 || S.y < 0.0 || S.y > 1.0) continue;

    vec3 src = extract(texture2D(tDiffuse, S).rgb);
    float sl = luma(src);
    if (sl < 0.001) continue; // dark source: skip this ghost's side taps

    // Ghost blob: centre tap + two radial side taps (soft, radially elongated;
    // ghosts farther from center read larger).
    float r = 0.004 + 0.007 * f;
    vec3 blob = src * 0.5
      + extract(texture2D(tDiffuse, S + dh * r).rgb) * 0.25
      + extract(texture2D(tDiffuse, S - dh * r).rgb) * 0.25;
    flare += blob * tint;

    // Horizontal streak: reuse the centre-tap luminance (no extra samples).
    // Only very bright sources smear (gate 1.12 → 1.55).
    float sGate = smoothstep(1.12, 1.55, sl);
    if (sGate > 0.0) {
      float dy = vUv.y - S.y;
      float dx = abs(vUv.x - S.x);
      float ridge = exp(-dy * dy * 24000.0)          // sigma ≈ 0.0065 uv
        * (1.0 - smoothstep(0.0, 0.22, dx));
      streak += vec3(0.72, 0.80, 1.0) * sGate * ridge * min(sl, 2.0) * 0.5;
    }
  }

  vec3 col = base + (flare * 0.5 + streak * 0.35) * centerFade * uIntensity;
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
      uIntensity: { value: 0.9 },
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
