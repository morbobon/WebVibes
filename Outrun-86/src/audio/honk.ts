// honk.ts — S26g3: the traffic horn synth (operator S26+ list: "effects
// (proper engine sounds ..., traffic, honks)").
//
// 100 % Web Audio, zero payload (house rule §5): a car horn is a dual-tone
// square blip — the classic 4th/5th pair (here ~392/494 Hz, a G-major-ish
// pair that reads "automotive" against the synthwave beds) through a small
// body lowpass, with a short attack/decay envelope per blast. The caller
// (main.ts) owns the TRIGGER logic (proximity + hard brake + cooldown) and
// the distance gain; this synth only shapes the blast.
//
// Graph (all persistent nodes built once):
//   oscA(square 392) ─ gA ┐
//   oscB(square 494) ─ gB ┼→ hornMix → lowpass(1800) → outGain → dest
// A blast = one envelope write on outGain (setTargetAtTime up/down); the
// oscillators run continuously and are gated by the mix — no per-blast
// allocation beyond the param writes.

export class HonkSynth {
  private readonly ctx: AudioContext;
  private readonly oscA: OscillatorNode;
  private readonly oscB: OscillatorNode;
  private readonly hornMix: GainNode;
  private readonly lowpass: BiquadFilterNode;
  private readonly outGain: GainNode;
  /** Batch 13: pre-bus probe analyser (debugTap). */
  private readonly tapAn: AnalyserNode;
  /** Batch 13: intermediate probe analyser (debugTap). */
  private readonly tapAnMix: AnalyserNode;
  private started = false;
  /** Cooldown timestamp (ctx seconds) — two blasts closer than this merge. */
  private lastBlast = -1;
  /** Blasts that actually fired (the cooldown-merged calls do NOT count) —
   *  the test surface's evidence that the trigger path reached the synth. */
  private blasts = 0;

  constructor(ctx: AudioContext, dest?: AudioNode) {
    this.ctx = ctx;
    this.oscA = ctx.createOscillator();
    this.oscA.type = 'square';
    this.oscA.frequency.value = 392;
    this.oscB = ctx.createOscillator();
    this.oscB.type = 'square';
    this.oscB.frequency.value = 494;
    this.hornMix = ctx.createGain();
    this.hornMix.gain.value = 0.5;
    this.lowpass = ctx.createBiquadFilter();
    this.lowpass.type = 'lowpass';
    this.lowpass.frequency.value = 1800;
    this.outGain = ctx.createGain();
    this.outGain.gain.value = 0;
    this.oscA.connect(this.hornMix);
    this.oscB.connect(this.hornMix);
    this.hornMix.connect(this.lowpass);
    this.lowpass.connect(this.outGain);
    this.outGain.connect(dest ?? ctx.destination);
    // Batch 13: pre-bus probe (see engine.ts tapAn) — the blast measured
    // ~0.05 peak at the destination tap at l=0.9 regardless of the envelope
    // level, so the synth side needs its own truth tap.
    this.tapAn = ctx.createAnalyser();
    this.tapAn.fftSize = 2048;
    this.outGain.connect(this.tapAn);
    // Batch 13: intermediate tap — the out tap read ZERO mid-blast with a
    // nominal envelope, so the mix node gets its own tap.
    this.tapAnMix = ctx.createAnalyser();
    this.tapAnMix.fftSize = 2048;
    this.hornMix.connect(this.tapAnMix);
  }

  /** Batch 13: node-by-node tap sample (test surface). */
  debugTap(): { mix: number; out: number } {
    const rms = (a: AnalyserNode): number => {
      const td = new Float32Array(a.fftSize);
      a.getFloatTimeDomainData(td);
      let s = 0;
      for (let i = 0; i < td.length; i++) s += td[i] * td[i];
      return +Math.sqrt(s / td.length).toFixed(4);
    };
    return { mix: rms(this.tapAnMix), out: rms(this.tapAn) };
  }

  /** Idempotent; call from a user gesture (autoplay policy). */
  resume(): void {
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    if (!this.started) {
      this.started = true;
      this.oscA.start();
      this.oscB.start();
    }
  }

  /** Blasts that fired (test readback). */
  get blastCount(): number { return this.blasts; }

  /**
   * One horn blast. `level01` 0..1 is the distance-scaled gain the caller
   * computed; blasts within 120 ms of the previous one are dropped (a stuck
   * trigger can never machine-gun). Returns whether the blast fired.
   */
  blast(level01: number): boolean {
    const now = this.ctx.currentTime;
    if (now - this.lastBlast < 0.12) return false;
    const l = Math.min(1, Math.max(0, level01));
    if (l <= 0.001) return false;
    this.lastBlast = now;
    this.blasts++;
    const t = now;
    const g = this.outGain.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    // Batch 13 (operator: "no honks"): the node taps prove the honk chain
    // is ALIVE (hornMix rides ~0.6 rms) and the idle out tap is correctly 0
    // — the earlier "dead blast" reads were cooldown-dropped debug blasts
    // racing civvy honks, not a synth fault. The level is the warning
    // register: 0.5 peak vs the music bed's ~0.13 puts the horn on top at
    // trigger distance; the limiter (−8 dB, 12:1) soft-caps stacked blasts.
    g.linearRampToValueAtTime(0.5 * l, t + 0.02);    // 20 ms attack
    g.setValueAtTime(0.5 * l, t + 0.34);             // hold
    g.linearRampToValueAtTime(0, t + 0.5);           // 160 ms decay
    return true;
  }

  /** Mute (mode exits / settings). Nodes stay alive; reusable after resume. */
  stop(): void {
    this.outGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
  }
}