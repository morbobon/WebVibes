// engineProfiles.ts — S26g2: the per-vehicle engine timbre table (operator
// S26+ list: "effects (proper engine sounds (varies depending on the
// vehicle) ...)").
//
// Pure data — the synth (engine.ts) owns the nodes; this file owns the
// VOICES. EngineSynth maps a profile onto its persistent graph with param
// writes only (setProfile is a rare car-swap event, never per-frame):
//
//   f0      = baseHz + rpm01 * (topHz − baseHz)      fundamental sweep
//   osc1    saw  f0            gain h1 (the body)
//   osc2    saw  f0·h2Mult     gain h2Gain, detuned +detuneCents (the bite)
//   osc3    sine f0·subMult    gain subGain          (the low end; 0 = none)
//   lowpass = filterBase + rpm01·filterRpm + load01·filterLoad (intake open)
//   gain    engine envelope × gainScale
//
// The six voices span the fleet: the hero's two mounts (Porsche flat-six /
// Audi V10), the traffic classes (v8 cruiser, inline4 economy), a rotary
// oddball and an EV whine — so "varies depending on the vehicle" holds from
// the chase cam to the next lane.

export type EngineProfileId = 'flat6' | 'v10' | 'v8' | 'inline4' | 'rotary' | 'ev';

export interface EngineProfile {
  id: EngineProfileId;
  /** UI label (sound panel rows). */
  label: string;
  /** Fundamental at rpm01 = 0 (Hz). */
  baseHz: number;
  /** Fundamental at rpm01 = 1 (Hz) — the scream ceiling. */
  topHz: number;
  /** Osc2 frequency multiplier over f0 (overtone stack bite). */
  h2Mult: number;
  /** Osc2 gain (0..1-ish; the body osc1 stays at 0.5). */
  h2Gain: number;
  /** Sub-sine multiplier (0.5 = octave down); 0 disables the sub. */
  subMult: number;
  /** Sub-sine gain. */
  subGain: number;
  /** Lowpass floor (Hz) at rpm01 = load01 = 0. */
  filterBase: number;
  /** Extra lowpass Hz opened by rpm01. */
  filterRpm: number;
  /** Extra lowpass Hz opened by load01 (throttle "opens up"). */
  filterLoad: number;
  /** Loudness scale on the engine gain envelope. */
  gainScale: number;
}

export const ENGINE_PROFILES: Record<EngineProfileId, EngineProfile> = {
  // Porsche GT3RS — naturally aspirated flat-six: tight body, bright bite,
  // the ceiling screams (topHz 224 ≈ the real 8–9 kHz pack at speed).
  flat6: {
    id: 'flat6', label: 'Flat-6', baseHz: 74, topHz: 224,
    h2Mult: 2.01, h2Gain: 0.3, subMult: 0.5, subGain: 0.18,
    filterBase: 320, filterRpm: 2700, filterLoad: 420, gainScale: 1.0,
  },
  // Audi R8 — V10: fuller low end, wider detune, slightly louder.
  v10: {
    id: 'v10', label: 'V10', baseHz: 58, topHz: 178,
    h2Mult: 2.02, h2Gain: 0.26, subMult: 0.5, subGain: 0.3,
    filterBase: 260, filterRpm: 2400, filterLoad: 400, gainScale: 1.05,
  },
  // Cruiser/muscle V8: lopey fundamental, fat sub, darker intake.
  v8: {
    id: 'v8', label: 'V8', baseHz: 46, topHz: 138,
    h2Mult: 2.0, h2Gain: 0.2, subMult: 0.5, subGain: 0.42,
    filterBase: 210, filterRpm: 1900, filterLoad: 380, gainScale: 1.15,
  },
  // Economy inline-4 (the civvy default): small, slightly buzzy.
  inline4: {
    id: 'inline4', label: 'Inline-4', baseHz: 68, topHz: 190,
    h2Mult: 2.03, h2Gain: 0.18, subMult: 0.5, subGain: 0.14,
    filterBase: 300, filterRpm: 2300, filterLoad: 360, gainScale: 0.85,
  },
  // Rotary oddball: high fundamental, third-overtone bite, no sub.
  rotary: {
    id: 'rotary', label: 'Rotary', baseHz: 84, topHz: 252,
    h2Mult: 3.01, h2Gain: 0.16, subMult: 0, subGain: 0,
    filterBase: 340, filterRpm: 3100, filterLoad: 450, gainScale: 0.95,
  },
  // EV: no combustion body — a narrow whine pair, no sub, quiet.
  ev: {
    id: 'ev', label: 'Electric', baseHz: 130, topHz: 460,
    h2Mult: 2.5, h2Gain: 0.1, subMult: 0, subGain: 0,
    filterBase: 900, filterRpm: 1600, filterLoad: 250, gainScale: 0.6,
  },
};

/** The hero mount → profile map (saveData.settings.car ids). */
export function heroProfileId(carId: string): EngineProfileId {
  return carId === 'audi' ? 'v10' : 'flat6'; // porsche default + unknown ids
}
