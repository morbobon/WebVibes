import * as THREE from 'three';
import { fbm } from '../../world/terrain';
import { MOODS, type MoodId } from '../sky';

// TDD §4.3: distant mountain ranges are impostors, never geometry. One
// yaw-free full-ring cylinder with a seamless painted ridge (noise sampled on
// a circle so u wraps without a seam), fog off, colour graded to the mood.
// Phase 7: each layer's base fades into the mood's horizon haze (aerial
// perspective) — the old near-black gradient cut a hard silhouette against
// lit skies (operator shot: "black jagged band"). Textures cached per mood.
const ridgeTexCache = new Map<string, THREE.CanvasTexture>();

const _mixA = new THREE.Color();
const _mixB = new THREE.Color();
/** sRGB-safe hex mix (canvas gradient stops need css strings). */
function mixHex(a: string, b: string, t: number): string {
  _mixA.set(a); _mixB.set(b);
  return `#${_mixA.lerp(_mixB, t).getHexString()}`;
}

function makeRidgeTexture(haze: string): THREE.CanvasTexture {
  // Operator 2026-12-14 ("improve the backdrop"): at 1024×256 the ring's
  // minification smeared the silhouette into a blurry dark mass against the
  // sky. 2048×512 keeps peak definition out to the ring radius; the layer
  // colours separate further (far lighter, near darker) so the three ranges
  // read as depth-stacked bands in every mood, not one torn band.
  const W = 2048, H = 512;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, W, H);

  // Operator backdrop crop 2026-12-14 (desert): the band read as ONE black
  // torn-paper silhouette against the cream fog sky. Aerial perspective now
  // rides the LAYER COLOURS, not just the foot fade: every layer mixes
  // toward the mood's fog colour by depth (far ≈ 0.62 → near ≈ 0.28), so the
  // three ranges separate as light→dark fog-tone bands — fog-coloured, still
  // legible (the phase-7 lesson: don't erase the silhouette, tint it).
  // base/amp are pixel-tuned against H (the 256-era values doubled with it).
  const layers = [
    { amp: 150, base: 300, freq: 2.2, color: '#33405c', fogMix: 0.62 }, // far
    { amp: 190, base: 360, freq: 3.7, color: '#232e42', fogMix: 0.45 },
    { amp: 130, base: 430, freq: 6.1, color: '#121722', fogMix: 0.28 }, // near
  ];
  for (const L of layers) {
    g.beginPath();
    g.moveTo(0, H);
    for (let x = 0; x <= W; x += 2) {
      const th = (x / W) * Math.PI * 2;             // circular → seamless
      const cx = Math.cos(th) * L.freq, cy = Math.sin(th) * L.freq;
      const n = fbm(cx * 2 + 4.1, cy * 2 - 2.7, 91, 4);
      const r = Math.abs(fbm(cx * 5 - 8.3, cy * 5 + 1.9, 17, 3));
      const y = L.base - n * L.amp * 0.5 - r * L.amp * 0.7;
      g.lineTo(x, y);
    }
    g.lineTo(W, H);
    g.closePath();
    const grad = g.createLinearGradient(0, L.base - L.amp, 0, H);
    grad.addColorStop(0, mixHex(L.color, haze, L.fogMix));
    grad.addColorStop(1, mixHex('#0a0d13', haze, L.fogMix * 0.7));
    g.fillStyle = grad;
    g.fill();
  }
  // aerial perspective: ridge feet dissolve into the horizon haze. Phase 7:
  // fade confined to the bottom quarter — at 0.45 the wash erased the
  // silhouette in bright moods and the ring read as a beach/void gap
  // ("it's not supposed to end?! closed loop", operator shot).
  const fade = g.createLinearGradient(0, H * 0.72, 0, H);
  fade.addColorStop(0, 'rgba(0,0,0,0)');
  fade.addColorStop(1, haze);
  g.fillStyle = fade;
  g.fillRect(0, 0, W, H);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

/** Ring of painted ridges around the scene; call once at boot. */
export function addRidgeImpostor(scene: THREE.Scene, radius = 1100): THREE.Mesh {
  const geo = new THREE.CylinderGeometry(radius, radius, 320, 96, 1, true);
  const mat = new THREE.MeshBasicMaterial({
    map: makeRidgeTexture('#77694f'),
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    fog: false,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = 90;
  mesh.renderOrder = -1; // behind everything else in the transparent pass
  scene.add(mesh);
  return mesh;
}

/**
 * Distance-gated aerial haze for the phase-7 skirt pair (disc + valley wall).
 * Operator 2026-12-14 (drag finish crop: "end of the strip is the end of the
 * world - make it larger in all directions and add some vegetation and fog or
 * whatever etc."): at night the fog:false skirt read as a black void beyond
 * the terrain strip. Phase-7 lesson honoured — NO full-distance fog wash (that
 * read as a beach/void band); instead a smoothstep-gated mix toward the mood's
 * fog colour that only engages past 320 m, so the near skirt keeps its mood
 * grade and the far skirt dissolves into the horizon instead of cutting to
 * black. setSkirtMood re-grades uHaze with every mood change.
 */
const skirtHazeUniforms: THREE.Color[] = [];
export function addSkirtHaze(plain: THREE.Mesh, wall: THREE.Mesh): void {
  const haze = new THREE.Color(0x131b2e); // night default; setSkirtMood owns it
  skirtHazeUniforms.push(haze);
  for (const m of [plain, wall]) {
    const mat = m.material as THREE.MeshStandardMaterial;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uHazeColor = { value: haze };
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 uHazeColor;')
        .replace(
          '#include <tonemapping_fragment>',
          `
  {
    float dH = length(vViewPosition);
    // 2026-12-16: ramp starts at 90 m (was 320): the skirt is fog:false by
    // phase-7 design, so without an early haze lift the graded disc reads
    // several stops darker than the fog-lifted terrain corridor at the same
    // aerial range (operator crop: dark quadrant beyond the corridor).
    float hH = smoothstep(90.0, 520.0, dH);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, uHazeColor, hH);
  }
  #include <tonemapping_fragment>`,
        );
    };
  }
}

/**
 * Mood-grade the ground skirt disc + valley-wall ring (main.ts phase-7 pair).
 * Operator backdrop crop 2026-12-14 (desert): both were a STATIC dark olive
 * with fog off, so beyond the terrain strip the horizon band stayed mud-dark
 * against the pale fog sky ("significantly better backdrops … coloured like
 * the fog"). Now each rides the mood palette: the mood's dome ground tone
 * pulled toward the fog colour. 2026-12-16 re-grade: disc 0.65 / wall 0.85
 * toward the fog colour, no darkening scalar — the old 0.30/0.55 + ×0.72/×0.85
 * grading went void-black in moods whose dome ground tone is near-black once
 * the haze bands stopped masking the skirt (operator aerial crop).
 * Fog stays OFF on both (phase-7 lesson: a fully fogged disc read as a
 * beach/void gap) — the grading + the ridge tint carry the aerial side.
 */
export function setSkirtMood(
  plain: THREE.Mesh, wall: THREE.Mesh, moodId: MoodId,
): void {
  const m = MOODS[moodId];
  // dome is optional (addon-sky moods like sunset) — hemi ground, then the
  // flat background, as the ground-tone fallback.
  const ground = new THREE.Color(m.dome?.ground ?? m.hemi.ground ?? m.background);
  const fog = new THREE.Color(m.fog.color);
  // 2026-12-16 operator aerial crop: overcast's dome ground tone is near-black,
  // so disc 0.30-lerp × 0.72 graded the skirt to a void hole — masked only by
  // the haze-band noise sheet until that sheet was fixed (the hole then read
  // as a black quadrant beyond the corridor). Lean the grading on the mood's
  // FOG colour instead: it is the colour the horizon actually reads, so the
  // skirt stays aerial perspective instead of a hole in every mood.
  const disc = ground.clone().lerp(fog, 0.65);
  const w = ground.clone().lerp(fog, 0.85);
  (plain.material as THREE.MeshStandardMaterial).color.copy(disc);
  (wall.material as THREE.MeshStandardMaterial).color.copy(w);
  // The haze uniform rides the same fog colour (addSkirtHaze's far-band mix).
  for (const u of skirtHazeUniforms) u.copy(fog);
}

/** Re-grade the ridge haze to a mood's horizon colour (cached per mood). */
export function ridgeSetMood(mesh: THREE.Mesh, moodId: MoodId): void {
  const hazeHex = MOODS[moodId].fog.color;
  const haze = `#${hazeHex.toString(16).padStart(6, '0')}`;
  const key = `${moodId}:${haze}`;
  let tex = ridgeTexCache.get(key);
  if (!tex) {
    tex = makeRidgeTexture(haze);
    ridgeTexCache.set(key, tex);
  }
  const mat = mesh.material as THREE.MeshBasicMaterial;
  if (mat.map !== tex) {
    mat.map = tex;
    mat.needsUpdate = true;
  }
}