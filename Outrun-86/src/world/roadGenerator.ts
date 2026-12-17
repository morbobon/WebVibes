// src/world/roadGenerator.ts — S20 (D7): the parametric road generator.
//
// Knobs in, TrackDef out: the generator owns the CONTROL POINTS (loop /
// non-loop, length, lanes, width, smoothness, chicane count + amplitude,
// S-curve count + amplitude, seed) and the elevation profile
// (flat / rolling / climb + amplitude). Everything the world build needs
// beyond the spine shape (mood, surfaces, scatter densities, terrain amp,
// bank gains) rides over from the base def — the generator replaces the
// road, not the map's dressing. TrackSpine consumes def.points/closed/
// sampleSpacing/elevAmp/elevProfile like any built-in, so a generated
// spine is byte-reproducible from the knobs (the seed drives the shape's
// harmonics + perturbation phases; def.seed stays the world-scatter seed).
//
// Shape model (loop): N control points on a circle of radius length/2π,
// radially modulated by two integer-cycle harmonics (closure-safe), plus
// alternating chicane bumps at chicaneCount slots and an sCycleCount-cycle
// lateral sine; Laplacian smoothing passes scale with the smoothness knob.
// Non-loop: the same perturbations on a straight +x run, lateral in z.
import type { TrackDef } from './trackDef';
import { mulberry32 } from './terrain';

export interface GeneratorKnobs {
  loop: boolean;
  /** Target lap length (m). */
  length: number;
  lanes: number;
  /** Per-lane width (m) — roadWidth = lanes × width. */
  width: number;
  /** 0..1: Laplacian smoothing passes over the control points. */
  smoothness: number;
  chicaneCount: number;
  chicaneAmp: number;
  sCurveCount: number;
  sCurveAmp: number;
  elevProfile: 'flat' | 'rolling' | 'climb';
  elevAmp: number;
  seed: number;
}

/** Clamp ranges — the panel sliders and the doc parse both honour these. */
export const GEN_KNOB_RANGE = {
  length: [200, 4000] as const,
  lanes: [2, 6] as const,
  width: [3, 6] as const,
  smoothness: [0, 1] as const,
  chicaneCount: [0, 8] as const,
  chicaneAmp: [0, 3] as const,
  sCurveCount: [0, 8] as const,
  sCurveAmp: [0, 3] as const,
  elevAmp: [0, 12] as const,
};

export const DEFAULT_GEN_KNOBS: GeneratorKnobs = {
  loop: true, length: 1200, lanes: 4, width: 4.5, smoothness: 0.5,
  chicaneCount: 0, chicaneAmp: 0, sCurveCount: 0, sCurveAmp: 0,
  elevProfile: 'rolling', elevAmp: 2, seed: 1337,
};

/** Preset packs (the ROAD section's buttons + applyGeneratorPreset). */
export const GEN_PRESETS: Record<string, GeneratorKnobs> = {
  oval: {
    loop: true, length: 900, lanes: 4, width: 4.5, smoothness: 0.8,
    chicaneCount: 0, chicaneAmp: 0, sCurveCount: 0, sCurveAmp: 0,
    elevProfile: 'flat', elevAmp: 0, seed: 4242,
  },
  alpine: {
    loop: true, length: 2400, lanes: 2, width: 4.5, smoothness: 0.4,
    chicaneCount: 4, chicaneAmp: 0.8, sCurveCount: 3, sCurveAmp: 1.2,
    elevProfile: 'climb', elevAmp: 8, seed: 909,
  },
};

/** Clamp a knob patch into the ranges (ints for counts/lanes). */
export function clampKnobs(k: GeneratorKnobs): GeneratorKnobs {
  const R = GEN_KNOB_RANGE;
  const c = (v: number, r: readonly [number, number]): number =>
    Math.min(r[1], Math.max(r[0], Number.isFinite(v) ? v : r[0]));
  return {
    loop: !!k.loop,
    length: c(k.length, R.length),
    lanes: Math.round(c(k.lanes, R.lanes)),
    width: c(k.width, R.width),
    smoothness: c(k.smoothness, R.smoothness),
    chicaneCount: Math.round(c(k.chicaneCount, R.chicaneCount)),
    chicaneAmp: c(k.chicaneAmp, R.chicaneAmp),
    sCurveCount: Math.round(c(k.sCurveCount, R.sCurveCount)),
    sCurveAmp: c(k.sCurveAmp, R.sCurveAmp),
    elevProfile: k.elevProfile === 'climb' ? 'climb'
      : k.elevProfile === 'flat' ? 'flat' : 'rolling',
    elevAmp: c(k.elevAmp, R.elevAmp),
    seed: Math.round(c(k.seed, [0, 1e9])),
  };
}

/** The control points for the knob set (pure: seed-stable). */
export function generatorPoints(k: GeneratorKnobs): [number, number][] {
  const rnd = mulberry32(k.seed);
  const n = Math.max(12, Math.min(64, Math.round(k.length / 60)));
  // Seeded harmonic phases (integer cycles per lap keep a closed spine C1).
  const a1 = rnd() * Math.PI * 2, a2 = rnd() * Math.PI * 2;
  const aS = rnd() * Math.PI * 2;
  const r = k.length / (Math.PI * 2);
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const t = i / n;
    // Radial modulation: two harmonics, deliberately small (the chicane /
    // S knobs own the curvature variance the editor reads).
    const rad = r * (1
      + 0.05 * Math.cos(2 * Math.PI * 2 * t + a1)
      + 0.04 * Math.cos(2 * Math.PI * 3 * t + a2));
    // Chicane: alternating bumps at chicaneCount slots (cosine window).
    let lat = 0;
    if (k.chicaneCount > 0) {
      const u = t * k.chicaneCount;
      const slot = Math.floor(u);
      const w = 1 - Math.abs((u - slot - 0.5) * 2); // 0..1 triangular window
      lat += (slot % 2 === 0 ? 1 : -1) * k.chicaneAmp * w * w;
    }
    // S-curves: a sine of sCurveCount cycles per lap.
    if (k.sCurveCount > 0) lat += k.sCurveAmp * Math.sin(2 * Math.PI * k.sCurveCount * t + aS);
    if (k.loop) {
      const th = 2 * Math.PI * t;
      const rr = rad + lat;
      pts.push([rr * Math.cos(th), rr * Math.sin(th)]);
    } else {
      pts.push([t * k.length, lat]);
    }
  }
  // Laplacian smoothing: smoothness × 3 passes (wrap-aware on loops).
  const passes = Math.round(k.smoothness * 3);
  for (let p = 0; p < passes; p++) {
    for (let i = 0; i < n; i++) {
      const ip = k.loop ? (i - 1 + n) % n : Math.max(0, i - 1);
      const iq = k.loop ? (i + 1) % n : Math.min(n - 1, i + 1);
      if (!k.loop && (i === 0 || i === n - 1)) continue; // ends pinned
      pts[i] = [
        (pts[ip][0] + pts[i][0] * 2 + pts[iq][0]) / 4,
        (pts[ip][1] + pts[i][1] * 2 + pts[iq][1]) / 4,
      ];
    }
  }
  return pts;
}

/** The generated TrackDef: generator-owned fields replaced over the base. */
export function genTrackDef(base: TrackDef, kRaw: GeneratorKnobs): TrackDef {
  const k = clampKnobs(kRaw);
  const roadWidth = k.lanes * k.width;
  return {
    ...base,
    points: generatorPoints(k),
    closed: k.loop,
    lanes: k.lanes,
    roadWidth,
    corridorHalf: roadWidth / 2 + 2.5,
    vegInnerLat: roadWidth / 2 + 6.7, // corridorHalf + 4.2 (the default rule)
    elevAmp: k.elevProfile === 'flat' ? 0 : k.elevAmp,
    elevProfile: k.elevProfile,
    spawnIndex: 0,
  };
}

// ── stats over a live spine (the editor hooks read these) ───────────────────

/** FNV-1a over the spine at mm grain: x, z, elev per unique sample. */
export function spineHash(samples: { x: number; z: number; elev: number }[], unique: number): string {
  let h = 0x811c9dc5;
  const mix = (v: number): void => {
    const i = Math.round(v * 1000);
    for (let b = 0; b < 4; b++) {
      h ^= (i >>> (b * 8)) & 0xff;
      h = Math.imul(h, 0x01000193);
    }
  };
  for (let i = 0; i <= Math.min(unique, samples.length - 1); i++) {
    mix(samples[i].x); mix(samples[i].z); mix(samples[i].elev);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Curvature variance over the unique samples (chicane/S monotonicity). */
export function curvatureVariance(samples: { curvature: number }[], unique: number): number {
  const n = Math.min(unique, samples.length);
  let mean = 0;
  for (let i = 0; i < n; i++) mean += samples[i].curvature;
  mean /= n || 1;
  let v = 0;
  for (let i = 0; i < n; i++) { const d = samples[i].curvature - mean; v += d * d; }
  return v / (n || 1);
}

/** Elevation readouts: |max|, crest count (wrap-aware), rise over the lap. */
export function elevationStats(samples: { elev: number }[], unique: number): {
  maxAbs: number; crests: number; rise: number;
} {
  const n = Math.min(unique, samples.length);
  let maxAbs = 0, max = -Infinity, min = Infinity;
  for (let i = 0; i < n; i++) {
    const e = samples[i].elev;
    maxAbs = Math.max(maxAbs, Math.abs(e));
    max = Math.max(max, e); min = Math.min(min, e);
  }
  let crests = 0;
  for (let i = 0; i < n; i++) {
    const a = samples[(i - 1 + n) % n].elev, b = samples[i].elev, c = samples[(i + 1) % n].elev;
    if (b > a && b > c) crests++;
  }
  return { maxAbs, crests, rise: max - (n ? samples[0].elev : 0) };
}