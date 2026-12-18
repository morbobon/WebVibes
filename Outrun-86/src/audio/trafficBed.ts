// trafficBed.ts — S26g3: the shared civvy-engine wash (operator S26+ list:
// "effects (proper engine sounds ..., traffic, honks)").
//
// One shared bed for the whole traffic fleet — NOT per-civvy synths (a 30-car
// flow would be 30 voice stacks; the wash reads as "the road is busy"
// instead). The caller (main.ts) computes level01 from the fleet proximity
// each frame (nearest civvy distance × nearby count) and speed01 from their
// average speed; this synth only shapes the sound:
//
//   3 detuned saws (62–88 Hz by speed) → lowpass (opens with speed)
//       → bedGain ─┐
//   noise → bandpass 750 (tire wash) → washGain ─┴→ outGain → dest
//
// All param writes are deduped setTargetAtTime (house contract) — a
// per-frame caller cannot spam the audio thread.

export class TrafficBed {
  private readonly ctx: AudioContext;
  private readonly oscs: OscillatorNode[] = [];
  private readonly lowpass: BiquadFilterNode;
  private readonly bedGain: GainNode;
  private readonly noiseSrc: AudioBufferSourceNode;
  private readonly bandpass: BiquadFilterNode;
  private readonly washGain: GainNode;
  private readonly outGain: GainNode;
  private started = false;
  /** Last written inputs — identical frames are no-ops. */
  private lastLevel = -1;
  private lastSpeed = -1;

  constructor(ctx: AudioContext, dest?: AudioNode) {
    this.ctx = ctx;
    this.lowpass = ctx.createBiquadFilter();
    this.lowpass.type = 'lowpass';
    this.lowpass.frequency.value = 420;
    this.lowpass.Q.value = 0.8;
    this.bedGain = ctx.createGain();
    this.bedGain.gain.value = 0;
    this.lowpass.connect(this.bedGain);

    // The detuned saw trio: the "many engines" chorus.
    const cents = [-9, 4, 13];
    for (const c of cents) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = 68 * Math.pow(2, c / 1200);
      const g = ctx.createGain();
      g.gain.value = 0.34;
      o.connect(g);
      g.connect(this.lowpass);
      this.oscs.push(o);
    }

    // Tire/wind wash: bandpassed noise riding the same level.
    const len = ctx.sampleRate; // 1 s, seeded LCG (deterministic, chiptune kit)
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let seed = 0x7aff01;
    for (let i = 0; i < len; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      d[i] = (seed / 0xffffffff) * 2 - 1;
    }
    this.noiseSrc = ctx.createBufferSource();
    this.noiseSrc.buffer = buf;
    this.noiseSrc.loop = true;
    this.bandpass = ctx.createBiquadFilter();
    this.bandpass.type = 'bandpass';
    this.bandpass.frequency.value = 750;
    this.bandpass.Q.value = 0.8;
    this.washGain = ctx.createGain();
    this.washGain.gain.value = 0;
    this.noiseSrc.connect(this.bandpass);
    this.bandpass.connect(this.washGain);

    this.outGain = ctx.createGain();
    this.outGain.gain.value = 1;
    this.bedGain.connect(this.outGain);
    this.washGain.connect(this.outGain);
    this.outGain.connect(dest ?? ctx.destination);
  }

  /** Idempotent; call from a user gesture (autoplay policy). */
  resume(): void {
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    if (!this.started) {
      this.started = true;
      for (const o of this.oscs) o.start();
      this.noiseSrc.start();
    }
  }

  /**
   * Per-frame input. `level01` = fleet proximity (0 = nothing near, 1 = a
   * civvy on your bumper × crowd), `speed01` = their average speed 0..1.
   * Deduped: frames within 0.008 of the last write are dropped.
   */
  update(level01: number, speed01: number): void {
    const l = Math.min(1, Math.max(0, level01));
    const s = Math.min(1, Math.max(0, speed01));
    if (Math.abs(l - this.lastLevel) < 0.008 && Math.abs(s - this.lastSpeed) < 0.008) return;
    this.lastLevel = l;
    this.lastSpeed = s;
    const t = this.ctx.currentTime;
    const tc = 0.12; // the bed breathes slower than the engine synth (0.05)

    // Pitch + brightness ride speed; loudness rides level (supralinear: the
    // wash stays a bed until cars are genuinely close).
    const f0 = 62 + s * 26;
    for (let i = 0; i < this.oscs.length; i++) {
      const detune = [-9, 4, 13][i];
      this.oscs[i].frequency.setTargetAtTime(f0 * Math.pow(2, detune / 1200), t, tc);
    }
    this.lowpass.frequency.setTargetAtTime(380 + s * 950, t, tc);
    this.bedGain.gain.setTargetAtTime(Math.pow(l, 1.5) * 0.05, t, tc);
    this.washGain.gain.setTargetAtTime(l * s * s * 0.022, t, tc);
  }

  /** Mute (mode exits). Oscillators keep running; update() re-opens. */
  stop(): void {
    this.lastLevel = -1;
    this.bedGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.1);
    this.washGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.1);
  }

  dispose(): void {
    this.stop();
    this.outGain.disconnect();
  }
}
