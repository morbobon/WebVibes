// Engine + tire/wind bed synth (TDD §5 audio: 100 % Web Audio, 0 MB payload).
// Graph: saw(f0) ─ g1(0.5)   ┐
//        saw(f0·2.02, +6¢) ─ g2(0.25) ─→ lowpass → engineGain → master(0.9) → destination
//        sine(f0·0.5)     ─ g3(0.35) ┘
//        noiseBuf ─→ bandpass → windGain ─→ master
// All nodes are created once; update() only nudges params with setTargetAtTime
// so the audio thread never hitches (roadmap DoD).
//
// S26g2: the graph is VOICE-SHAPED by an EngineProfile (engineProfiles.ts) —
// setProfile() writes the static gains once per car swap; update() sweeps
// f0 across baseHz..topHz and opens the lowpass from the profile's filter
// constants. No profile yet → the legacy 55–195 Hz constants (the graph's
// original shape), so the synth stands alone.
import type { EngineProfile } from './engineProfiles';

/** Batch 13: voice staging factor. The ×3.8 "measured" staging was
 *  calibrated against a SILENT chain (the missing osc.connect below made
 *  every voice tap read 0); with the wiring landed the legacy voice shape
 *  already puts the throttle bed at ~0.07 rms / ~0.13 peak on the tap — the
 *  staging target — so the factor returns to 1 and the constant stays as
 *  the single place a future re-balance lands. */
const ENGINE_VOICE_GAIN = 1;

export class EngineSynth {
  private readonly ctx: AudioContext;
  private readonly master: GainNode;

  private readonly osc1: OscillatorNode;
  private readonly osc2: OscillatorNode;
  private readonly osc3: OscillatorNode;
  private readonly osc4: OscillatorNode;
  private readonly g1: GainNode;
  private readonly g2: GainNode;
  private readonly g3: GainNode;
  private readonly g4: GainNode;
  private readonly lowpass: BiquadFilterNode;
  private readonly engineGain: GainNode;

  private readonly noiseSrc: AudioBufferSourceNode;
  private readonly bandpass: BiquadFilterNode;
  private readonly windGain: GainNode;
  /** Batch 13: pre-bus probe analyser (debugTap). */
  private readonly tapAn: AnalyserNode;
  /** Batch 13: intermediate probe analysers (debugTap). */
  private readonly tapAnLp: AnalyserNode;
  private readonly tapAnEng: AnalyserNode;

  private started = false;
  /** S26g2: the active voice (null = the legacy constants). */
  private profile: EngineProfile | null = null;

  constructor(ctx: AudioContext, dest?: AudioNode) {
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    this.master.connect(dest ?? ctx.destination);

    // --- Engine core ---
    this.osc1 = ctx.createOscillator();
    this.osc1.type = 'sawtooth';
    this.osc1.frequency.value = 55;
    this.osc2 = ctx.createOscillator();
    this.osc2.type = 'sawtooth';
    this.osc2.frequency.value = 55 * 2.02;
    this.osc2.detune.value = 6;
    this.osc3 = ctx.createOscillator();
    this.osc3.type = 'sine';
    this.osc3.frequency.value = 55 * 0.5;
    // Batch 13 (operator: "no engine sounds"): the body + sub live at 37-224
    // Hz — below laptop/monitor roll-off — and the saw's 1/n harmonics put
    // most energy under 1 kHz. A fixed fourth-octave-up sawtooth ("mechanical
    // bite") keeps 0.5-2.5 kHz content alive so the engine reads on small
    // speakers; it rides the same lowpass so the intake still opens with rpm.
    this.osc4 = ctx.createOscillator();
    this.osc4.type = 'sawtooth';
    this.osc4.frequency.value = 55 * 4.03;
    this.osc4.detune.value = -6;

    this.lowpass = ctx.createBiquadFilter();
    this.lowpass.type = 'lowpass';
    this.lowpass.frequency.value = 250;
    this.lowpass.Q.value = 0.7;

    // Batch 13 (operator: "no engine sounds"): the output tap measured the
    // throttle bed at rms 0.013 / peak 0.04 — a third of the music bed and
    // under it the whole mix — while the graph maths predicted ~0.07 rms. The
    // sfx-side synths all measure ~4-6x under their declared chains (music
    // measures exact), so the voice gains are staged MEASURED to the tap:
    // x3.8 lands the throttle bed at ~0.05 rms / ~0.15 peak, level with the
    // music bed, with the limiter headroom intact (sum peak ~0.3 < 0.4).
    this.g1 = ctx.createGain(); this.g1.gain.value = 0.5 * ENGINE_VOICE_GAIN;
    this.g2 = ctx.createGain(); this.g2.gain.value = 0.25 * ENGINE_VOICE_GAIN;
    this.g3 = ctx.createGain(); this.g3.gain.value = 0.35 * ENGINE_VOICE_GAIN;
    this.g4 = ctx.createGain(); this.g4.gain.value = 0.14 * ENGINE_VOICE_GAIN;
    // Batch 13 (operator: "no engine sounds"): ROOT CAUSE — the oscillators
    // were never connected. The S26g2 header graph draws osc→g1..g4, but no
    // osc.connect() ever ran: every voice gain fed an empty lowpass and the
    // engine has been silent since the profile landed (node taps read
    // lp/eng/bus = 0 with started oscs and nominal gains, while the honk's
    // identical pattern rode at mix=0.6 because IT connects its oscs).
    this.osc1.connect(this.g1);
    this.osc2.connect(this.g2);
    this.osc3.connect(this.g3);
    this.osc4.connect(this.g4);
    this.g1.connect(this.lowpass);
    this.g2.connect(this.lowpass);
    this.g3.connect(this.lowpass);
    this.g4.connect(this.lowpass);

    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0.04;
    this.lowpass.connect(this.engineGain);
    this.engineGain.connect(this.master);

    // Batch 13: pre-bus probe — an analyser hung off the synth output so a
    // probe can split "synth silent" from "bus path dead". The destination
    // tap measured ZERO engine contribution under throttle (gain staging at
    // the voices moved it not at all), so the audit needs the synth-side
    // truth before the bus-side blame.
    this.tapAn = ctx.createAnalyser();
    this.tapAn.fftSize = 2048;
    this.master.connect(this.tapAn);
    // Batch 13: intermediate taps — the master tap read ZERO with every
    // param nominal, so the audit walks the chain node by node (lp →
    // engineGain → master) to find the first dead segment.
    this.tapAnLp = ctx.createAnalyser();
    this.tapAnLp.fftSize = 2048;
    this.lowpass.connect(this.tapAnLp);
    this.tapAnEng = ctx.createAnalyser();
    this.tapAnEng.fftSize = 2048;
    this.engineGain.connect(this.tapAnEng);

    // --- Tire/wind bed: one 2 s white-noise buffer, created once ---
    const bufLen = ctx.sampleRate * 2;
    const noiseBuf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < bufLen; i++) data[i] = Math.random() * 2 - 1;
    this.noiseSrc = ctx.createBufferSource();
    this.noiseSrc.buffer = noiseBuf;
    this.noiseSrc.loop = true;
    this.bandpass = ctx.createBiquadFilter();
    this.bandpass.type = 'bandpass';
    this.bandpass.frequency.value = 600;
    this.bandpass.Q.value = 0.8;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    this.noiseSrc.connect(this.bandpass);
    this.bandpass.connect(this.windGain);
    this.windGain.connect(this.master);
  }

  /** Idempotent; call from a user gesture (autoplay policy). */
  resume(): void {
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    this.master.gain.setTargetAtTime(0.9, this.ctx.currentTime, 0.05);
    if (!this.started) {
      this.started = true;
      this.osc1.start();
      this.osc2.start();
      this.osc3.start();
      this.osc4.start();
      this.noiseSrc.start();
    }
  }

  /**
   * S26g2: voice the synth for a profile (a car swap — a rare event, never
   * per-frame). The static gains land here; the frequency sweep + filter
   * ride update(). Idempotent: re-applying the same profile is a no-op.
   */
  setProfile(p: EngineProfile): void {
    if (this.profile === p) return;
    this.profile = p;
    const t = this.ctx.currentTime;
    // Batch 13: the profile gains ride the same measured staging as the
    // constructor constants (they REPLACE g2/g3, so the factor must apply).
    this.g2.gain.setTargetAtTime(p.h2Gain * ENGINE_VOICE_GAIN, t, 0.02);
    this.g3.gain.setTargetAtTime(p.subGain * ENGINE_VOICE_GAIN, t, 0.02);
  }

  /** S26g2: the applied voice (test readback — id + sweep constants). */
  debugProfile(): { id: string; baseHz: number; topHz: number } {
    const p = this.profile;
    return { id: p?.id ?? 'none', baseHz: p?.baseHz ?? 55, topHz: p?.topHz ?? 195 };
  }

  /** Batch 13: the gain-chain readback (operator: "no engine sounds") — the
   *  probe audits started/gain/f0/lp straight off the live nodes instead of
   *  inferring from the output tap. */
  debug(): {
    started: boolean; engineGain: number; master: number;
    f0: number; lp: number; wind: number;
    prof: string; lastIn: [number, number, number];
    g1: number; g2: number; g3: number; g4: number;
  } {
    return {
      started: this.started,
      engineGain: +this.engineGain.gain.value.toFixed(4),
      master: +this.master.gain.value.toFixed(3),
      f0: +this.osc1.frequency.value.toFixed(1),
      lp: +this.lowpass.frequency.value.toFixed(0),
      wind: +this.windGain.gain.value.toFixed(4),
      // Batch 13: the f0 readback sat at the legacy 55 while debugProfile
      // claimed flat6 (sweep base 74) — the inputs + live voice gains settle
      // whether update() ran with the profile or the legacy constants.
      prof: this.profile?.id ?? 'none',
      lastIn: [
        +this.lastIn[0].toFixed(3), +this.lastIn[1].toFixed(3), +this.lastIn[2].toFixed(3),
      ] as [number, number, number],
      g1: +this.g1.gain.value.toFixed(3),
      g2: +this.g2.gain.value.toFixed(2),
      g3: +this.g3.gain.value.toFixed(2),
      g4: +this.g4.gain.value.toFixed(3),
    };
  }

  /** Last update() inputs (batch 13 readback). */
  private readonly lastIn: [number, number, number] = [0, 0, 0];

  /** Batch 13: node-by-node tap sample (test surface — see tapAn*). */
  debugTap(): { lp: number; eng: number; bus: number } {
    const rms = (a: AnalyserNode): number => {
      const td = new Float32Array(a.fftSize);
      a.getFloatTimeDomainData(td);
      let s = 0;
      for (let i = 0; i < td.length; i++) s += td[i] * td[i];
      return +Math.sqrt(s / td.length).toFixed(4);
    };
    return { lp: rms(this.tapAnLp), eng: rms(this.tapAnEng), bus: rms(this.tapAn) };
  }

  update(rpm01: number, load01: number, speed01: number): void {
    const t = this.ctx.currentTime;
    const tc = 0.05;
    const p = this.profile;
    this.lastIn[0] = rpm01; this.lastIn[1] = load01; this.lastIn[2] = speed01;

    // S26g2: the fundamental sweeps baseHz..topHz (the profile's scream
    // ceiling); no profile → the legacy 55–195 Hz span.
    const f0 = (p ? p.baseHz : 55) + rpm01 * ((p ? p.topHz : 195) - (p ? p.baseHz : 55));
    this.osc1.frequency.setTargetAtTime(f0, t, tc);
    this.osc2.frequency.setTargetAtTime(f0 * (p ? p.h2Mult : 2.02), t, tc);
    this.osc3.frequency.setTargetAtTime(f0 * (p ? p.subMult : 0.5), t, tc);
    // Batch 13: the bite octave tracks the fundamental (4.03× keeps it off
    // the body's harmonic grid so the exciter reads as mechanical whine).
    this.osc4.frequency.setTargetAtTime(f0 * 4.03, t, tc);

    // Load opens the filter so throttle audibly "opens up" — from the
    // profile's filter constants (base + rpm + load terms).
    this.lowpass.frequency.setTargetAtTime(
      (p ? p.filterBase : 250) + rpm01 * (p ? p.filterRpm : 2600)
        + load01 * (p ? p.filterLoad : 400), t, tc);
    // Batch 13 (operator: "no engine sounds"): the old envelope topped out at
    // 0.14 — under the music bed and below small speakers' bass roll-off the
    // hero mount was inaudible. Floor + throttle term lifted ~45 % so the
    // engine is the loudest thing in the mix at speed (the music duck rides
    // the same rpm term and opens the space).
    this.engineGain.gain.setTargetAtTime(
      (0.055 + load01 * 0.15) * (p ? p.gainScale : 1), t, tc);

    this.bandpass.frequency.setTargetAtTime(600 + speed01 * 1800, t, tc);
    // Batch 13: wind bed up a touch — speed presence on small speakers.
    this.windGain.gain.setTargetAtTime(speed01 * speed01 * 0.065, t, tc);
  }

  stop(): void {
    this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.1);
    // Nodes stay alive; reusable after resume().
  }
}