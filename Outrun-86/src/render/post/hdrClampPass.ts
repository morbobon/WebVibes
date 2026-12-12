import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

// TDD §3.1 addition (2026-12-12, operator: "I get blinded every time it
// starts"). The Sky addon's sun disc and mirror-like hero paint emit radiance
// far above 1 across wide areas; with the bloom threshold pinned at 1.0 that
// saturates whole frames to white. Clamping linear HDR before the bloom pass
// bounds every bloom source: emissives above 1 still bloom (neon at 4 clamps
// to uMax, still > 1), while the sun disc becomes a bounded glow instead of a
// whiteout. Costs one draw call (~11 post-chain calls against the 2,000 budget).
export function createHdrClampPass(max = 2.0): ShaderPass {
  return new ShaderPass({
    uniforms: { tDiffuse: { value: null }, uMax: { value: max } },
    vertexShader: /* glsl */`
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D tDiffuse;
      uniform float uMax;
      varying vec2 vUv;
      void main() {
        vec3 c = texture2D(tDiffuse, vUv).rgb;
        gl_FragColor = vec4(min(c, vec3(uMax)), 1.0);
      }`,
  });
}