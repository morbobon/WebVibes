import * as THREE from 'three';
import type { TrackDef } from '../../world/trackDef';
import type { TrackSpine } from '../../world/track';

// TDD §3.6 #2 — the no-SSR ocean: one shared ShaderMaterial, three sine waves
// displacing y in the vertex stage, and a fragment that fakes the reflection
// (fresnel + sun glint + sky-gradient mirror) instead of a second render pass.
// The Bay track puts the water on the +lateral side; each chunk builds its own
// world-space slice from the spine samples (deterministic — no randomness at
// all), while the material itself is module-level shared and flagged
// userData.shared so chunk teardown never disposes it.
//
// Fog: the scene runs THREE.Fog, but the ocean's own sky-gradient horizon fade
// already dissolves the far edge into the sunset haze, so the material opts out
// of the fog chunks (fog: false) and does its distance blend in-shader — one
// less uniform set to keep in sync with SkyRig's per-mood fog swaps.

const WATER_Y = -1.2;          // base water level, below the road plane
const OCEAN_OUTER = 420;       // m of water past the terrain edge
const OCEAN_INNER = 6;         // m the slice tucks under the terrain edge

// Three sine trains: different directions, frequencies and amplitudes
// (0.15–0.45 m). Returns height and accumulates the analytic XZ gradient so
// the fragment stage can rebuild the normal without finite differences.
// Shared chunk: BOTH stages call waveField, so it must be declared in each.
const WAVE_GLSL = /* glsl */ `
float waveField(vec2 p, out vec2 grad) {
  float h = 0.0;
  grad = vec2(0.0);
  vec2 d;
  float ph;

  d = vec2(0.9397, 0.3420);            // across the shore
  ph = dot(p, d) * 0.05236 + uTime * 0.9;
  h += 0.45 * sin(ph);
  grad += d * (0.45 * 0.05236 * cos(ph));

  d = vec2(-0.2425, 0.9701);           // along the shore
  ph = dot(p, d) * 0.10472 + uTime * 1.4;
  h += 0.28 * sin(ph);
  grad += d * (0.28 * 0.10472 * cos(ph));

  d = vec2(0.7071, -0.7071);           // diagonal chop
  ph = dot(p, d) * 0.20944 + uTime * 2.1;
  h += 0.15 * sin(ph);
  grad += d * (0.15 * 0.20944 * cos(ph));

  return h;
}
`;

const OCEAN_VERT = /* glsl */ `
uniform float uTime;
varying vec3 vWorld;
${WAVE_GLSL}

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec2 grad;
  wp.y += waveField(wp.xz, grad);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const OCEAN_FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uHorizon;   // sunset pink
uniform vec3 uZenith;    // dusk violet
uniform vec3 uDeep;      // deep-water teal
varying vec3 vWorld;
${WAVE_GLSL}

void main() {
  vec3 V = normalize(cameraPosition - vWorld);

  // Normal from the same analytic gradient the vertex stage used.
  vec2 grad;
  waveField(vWorld.xz, grad);
  vec3 N = normalize(vec3(-grad.x, 1.0, -grad.y));

  // Fragment-stage chop: tilts the normal at metre scale so a low sun breaks
  // the glitter path into sparkle instead of one saturated plateau — with a
  // near-flat sea and a view near-antiparallel to the sun, ndh sits at ~1
  // everywhere and the old broad glint sheeted the whole coast to white.
  float c1 = sin(vWorld.x * 1.9 + vWorld.z * 0.7 + uTime * 2.7);
  float c2 = sin(vWorld.x * -0.8 + vWorld.z * 2.6 - uTime * 3.1);
  N = normalize(N + vec3(c1 * 0.045 + c2 * 0.03, 0.0, c1 * 0.03 - c2 * 0.045));

  // Fresnel: grazing angles mirror the sky, steep angles see the deep water.
  // Capped at 0.8 so even dead-grazing water keeps some water colour.
  float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  fres = mix(0.04, 0.8, fres);

  // Fake reflection: mirror the view ray and read the sky gradient off its y.
  vec3 R = reflect(-V, N);
  vec3 sky = mix(uHorizon, uZenith, pow(smoothstep(0.0, 0.45, R.y), 0.8)) * 0.35;

  // Sun glint: tight HDR core + sheen, both riding the chop above so the core
  // sparkles in patches > 1 (TDD §3.1 bloom) instead of veiling the frame.
  vec3 H = normalize(uSunDir + V);
  float ndh = max(dot(N, H), 0.0);
  float glint = pow(ndh, 400.0) * 2.4 + pow(ndh, 60.0) * 0.15;

  vec3 col = mix(uDeep, sky, fres) + vec3(1.0, 0.72, 0.45) * glint;

  // Depth-ish darkening, then dissolve the far edge into the sky's horizon
  // haze: the slice ends at 420 m and the scene fog colour never matches the
  // addon sky's bright horizon band, so the sea fades to its own haze.
  float dist = length(cameraPosition - vWorld);
  col *= mix(0.45, 0.85, smoothstep(0.0, 260.0, dist));
  col = mix(col, uHorizon * 0.42, smoothstep(230.0, 430.0, dist));

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Module-level shared ocean material (userData.shared — chunk teardown must
 * not dispose it). updateOcean() is the only per-frame touch: one uniform
 * write, zero allocation.
 */
export const oceanMaterial: THREE.ShaderMaterial = new THREE.ShaderMaterial({
  vertexShader: OCEAN_VERT,
  fragmentShader: OCEAN_FRAG,
  transparent: false,
  fog: false, // manual distance blend in-shader (see header note)
  uniforms: {
    uTime: { value: 0 },
    // Fixed low sunset sun, matching the SkyRig 'sunset' mood (4° elevation,
    // 205° azimuth) so the glint lands where the sky's sun sits.
    uSunDir: { value: new THREE.Vector3(-0.4, 0.12, 0.9).normalize() },
    uHorizon: { value: new THREE.Color(0xff8a5c) },
    uZenith: { value: new THREE.Color(0x2a1e4e) },
    uDeep: { value: new THREE.Color(0x0e3a4a) },
  },
});
oceanMaterial.userData.shared = true;

/** Per-frame clock tick — mutates one uniform, zero allocation. */
export function updateOcean(timeSec: number): void {
  oceanMaterial.uniforms.uTime.value = timeSec;
}

/**
 * One chunk of ocean: a world-space grid slice on the +lateral side, from
// `terrainHalfWidth - 6` (tucked under the terrain edge) out to
 * `terrainHalfWidth + 420`, spanning the chunk's sample range. ~40×20 segments
 * is plenty — the waves are low-frequency and the far edge fades into haze.
 * The geometry is per-chunk (disposed on teardown); the material is shared.
 */
export function buildOceanChunk(
  def: TrackDef, spine: TrackSpine, chunkIndex: number,
): { group: THREE.Group } {
  const group = new THREE.Group();
  const per = spine.samplesPerChunk();
  const i0 = chunkIndex * per;
  const i1 = Math.min(spine.samples.length - 1, i0 + per);
  if (i1 <= i0) return { group };

  const ALONG = 40;
  const ACROSS = 20;
  const lat0 = def.terrainHalfWidth - OCEAN_INNER;
  const lat1 = def.terrainHalfWidth + OCEAN_OUTER;

  const positions: number[] = [];
  const indices: number[] = [];
  for (let a = 0; a <= ALONG; a++) {
    const idx = Math.round(THREE.MathUtils.lerp(i0, i1, a / ALONG));
    const sm = spine.samples[idx];
    for (let c = 0; c <= ACROSS; c++) {
      const lat = THREE.MathUtils.lerp(lat0, lat1, c / ACROSS);
      positions.push(sm.x + sm.sx * lat, WATER_Y, sm.z + sm.sz * lat);
    }
  }
  const row = ACROSS + 1;
  for (let a = 0; a < ALONG; a++) {
    for (let c = 0; c < ACROSS; c++) {
      const v0 = a * row + c;
      indices.push(v0, v0 + row, v0 + 1, v0 + 1, v0 + row, v0 + row + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals(); // flat up-normals; the shader derives its own

  const mesh = new THREE.Mesh(geo, oceanMaterial);
  mesh.frustumCulled = false; // world-space slice; bounding sphere is huge anyway
  group.add(mesh);
  return { group };
}
