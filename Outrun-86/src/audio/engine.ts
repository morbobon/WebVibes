// Engine + tire/wind bed synth (TDD §5 audio: 100 % Web Audio, 0 MB payload).
// Graph: saw(f0) ─ g1(0.5)   ┐
//        saw(f0·2.02, +6¢) ─ g2(0.25) ─→ lowpass → engineGain → master(0.9) → destination
//        sine(f0·0.5)     ─ g3(0.35) ┘
//        noiseBuf ─→ bandpass → windGain ─→ master
// All nodes are created once; update() only nudges params with setTargetAtTime
// so the audio thread never hitches (roadmap DoD).
export class EngineSynth {
  private readonly ctx: AudioContext;
  private readonly master: GainNode;

  private readonly osc1: OscillatorNode;
  private readonly osc2: OscillatorNode;
  private readonly osc3: OscillatorNode;
  private readonly g1: GainNode;
  private readonly g2: GainNode;
  private readonly g3: GainNode;
  private readonly lowpass: BiquadFilterNode;
  private readonly engineGain: GainNode;

  private readonly noiseSrc: AudioBufferSourceNode;
  private readonly bandpass: BiquadFilterNode;
  private readonly windGain: GainNode;

  private started = false;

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

    this.lowpass = ctx.createBiquadFilter();
    this.lowpass.type = 'lowpass';
    this.lowpass.frequency.value = 250;
    this.lowpass.Q.value = 0.7;

    this.g1 = ctx.createGain(); this.g1.gain.value = 0.5;
    this.g2 = ctx.createGain(); this.g2.gain.value = 0.25;
    this.g3 = ctx.createGain(); this.g3.gain.value = 0.35;
    this.g1.connect(this.lowpass);
    this.g2.connect(this.lowpass);
    this.g3.connect(this.lowpass);

    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0.04;
    this.lowpass.connect(this.engineGain);
    this.engineGain.connect(this.master);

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
      this.noiseSrc.start();
    }
  }

  update(rpm01: number, load01: number, speed01: number): void {
    const t = this.ctx.currentTime;
    const tc = 0.05;

    const f0 = 55 + rpm01 * 140;
    this.osc1.frequency.setTargetAtTime(f0, t, tc);
    this.osc2.frequency.setTargetAtTime(f0 * 2.02, t, tc);
    this.osc3.frequency.setTargetAtTime(f0 * 0.5, t, tc);

    // Load opens the filter so throttle audibly "opens up".
    this.lowpass.frequency.setTargetAtTime(250 + rpm01 * 2600 + load01 * 400, t, tc);
    this.engineGain.gain.setTargetAtTime(0.04 + load01 * 0.10, t, tc);

    this.bandpass.frequency.setTargetAtTime(600 + speed01 * 1800, t, tc);
    this.windGain.gain.setTargetAtTime(speed01 * speed01 * 0.05, t, tc);
  }

  stop(): void {
    this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.1);
    // Nodes stay alive; reusable after resume().
  }
}