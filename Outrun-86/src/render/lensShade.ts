import * as THREE from 'three';

// Operator batch 2026-12-14 round 7: "add a brightness scale/falloff function
// for the lights so that the center of the lights are close to 100% brightness
// and the corners 75%". A flat emissive lens reads as a white sticker (the
// operator crop: flat white headlight patch with a red inner shape). This kit
// bakes a per-vertex `lensShade` attribute — 1.0 at the lens centre, 0.75 at
// its corners — and multiplies it into the lamp material's emissive, so the
// falloff rides whatever intensity the mood gate sets (setLightsOn owns the
// on/off; the shape is constant). Build-time only: the attribute is written
// once per geometry and shared by every instance of it (zero per-frame cost).
//
// Two bakers, one injector:
//   bakeBoxLampShade  — procedural lamp boxes (baked centred, before translate)
//   bakeClusterShade  — the models' own optics triangles (splitLightGeo output)
//   applyLensShade    — onBeforeCompile emissive multiply + shared cache key

const LENS_ATTRIBUTE = 'lensShade';

/** Radial falloff on a centred lamp box (bake BEFORE .translate()): elliptical
 *  distance in the lamp face plane (x-y for ±Z-facing lenses); 1.0 at centre,
 *  0.75 at the corners, linear ramp between. */
export function bakeBoxLampShade(geo: THREE.BufferGeometry, hx: number, hy: number): void {
  const pos = geo.attributes.position;
  const shade = new Float32Array(pos.count);
  for (let v = 0; v < pos.count; v++) {
    const t = Math.hypot(pos.getX(v) / hx, pos.getY(v) / hy);
    shade[v] = 1 - 0.25 * Math.min(1, t);
  }
  geo.setAttribute(LENS_ATTRIBUTE, new THREE.Float32BufferAttribute(shade, 1));
}

/** Cluster falloff for split optics triangles: bucket vertices by side +
 *  0.25 m y-row + 0.3 m z-cell so each lens / fog piece shades around its own
 *  centre (a whole-bucket centroid would sit between the two headlamps and
 *  darken both); radius = the piece's max x-y extent from that centre. */
export function bakeClusterShade(geo: THREE.BufferGeometry): void {
  const pos = geo.attributes.position;
  const n = pos.count;
  const keys: string[] = new Array(n);
  const cxSum = new Map<string, number>();
  const cySum = new Map<string, number>();
  const cnt = new Map<string, number>();
  for (let v = 0; v < n; v++) {
    const k = (pos.getX(v) < 0 ? 0 : 1) + ':' + Math.floor(pos.getY(v) / 0.25) + ':' + Math.floor(pos.getZ(v) / 0.3);
    keys[v] = k;
    cnt.set(k, (cnt.get(k) ?? 0) + 1);
    cxSum.set(k, (cxSum.get(k) ?? 0) + pos.getX(v));
    cySum.set(k, (cySum.get(k) ?? 0) + pos.getY(v));
  }
  const cx = new Map<string, number>();
  const cy = new Map<string, number>();
  for (const [k, c] of cnt) { cx.set(k, cxSum.get(k)! / c); cy.set(k, cySum.get(k)! / c); }
  const rad = new Map<string, number>();
  const shade = new Float32Array(n);
  for (let v = 0; v < n; v++) {
    const k = keys[v];
    const d = Math.hypot(pos.getX(v) - cx.get(k)!, pos.getY(v) - cy.get(k)!);
    if (d > (rad.get(k) ?? 0)) rad.set(k, d);
  }
  for (let v = 0; v < n; v++) {
    const k = keys[v];
    const r = Math.max(1e-3, rad.get(k)!);
    const d = Math.hypot(pos.getX(v) - cx.get(k)!, pos.getY(v) - cy.get(k)!);
    shade[v] = 1 - 0.25 * Math.min(1, d / r);
  }
  geo.setAttribute(LENS_ATTRIBUTE, new THREE.Float32BufferAttribute(shade, 1));
}

/** Multiply the material's emissive by the baked lensShade attribute. Every
 *  injected material returns the SAME cache key (one shared program), and no
 *  geometry that rides these materials may skip a baker — a missing attribute
 *  reads as 0 and would kill the lens. */
export function applyLensShade(mat: THREE.Material): void {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute float lensShade;
varying float vLensShade;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vLensShade = lensShade;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying float vLensShade;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
totalEmissiveRadiance *= vLensShade;`);
  };
  mat.customProgramCacheKey = () => 'outrun-lens-shade';
}
