// Engine + tire/wind bed synth.
// Graph: saw(f0) -> g1(0.5) \
//        saw(f0*2.02, +6c) -> g2(0.25)  >-> lowpass -> engineGain -> master(0.9) -> destination
//        sine(f0*0.5) -> g3(0.35)      /
// Graph: noiseBuf -> bandpass -> windGain -> master
// All params smoothed via setTargetAtTime; no per-frame node creation.

export class EngineSynth {
  private ctx: AudioContext;
  private master: GainNode;

  // Engine core
  private osc1: OscillatorNode;
  private osc2: OscillatorNode;
  private osc3: OscillatorNode;
  private g1: GainNode;
  private g2: GainNode;
  private g3: GainNode;
  private lowpass: BiquadFilterNode;
  private engineGain: GainNode;

  // Tire/wind bed
  private noiseSrc: AudioBufferSourceNode;
  private bandpass: BiquadFilterNode;
  private windGain: GainNode;

  private started = false;

  constructor(ctx: AudioContext) {
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    this.master.connect(ctx.destination);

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

    this.g1 = ctx.createGain();
    this.g1.gain.value = 0.5;
    this.g2 = ctx.createGain();
    this.g2.gain.value = 0.25;
    this.g3 = ctx.createGain();
    this.g3.gain.value = 0.35;

    this.lowpass = ctx.createBiquadFilter();
    this.lowpass.type = 'lowpass';
    this.lowpass.frequency.value = 250;
    this.lowpass.Q.value = 0.7;

    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0.04;

    this.osc1.connect(this.g1);
    this.osc2.connect(this.g2);
    this.osc3.connect(this.g3);
    this.g1.connect(this.lowpass);
    this.g2.connect(this.lowpass);
    this.g3.connect(this.lowpass);
    this.lowpass.connect(this.engineGain);
    this.engineGain.connect(this.master);

    // --- Tire/wind bed ---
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

  resume(): void {
    if (this.ctx.state === 'suspended') {
      this.ctx.resume();
    }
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

    const cutoff = 250 + rpm01 * 2600 + load01 * 400;
    this.lowpass.frequency.setTargetAtTime(cutoff, t, tc);

    const engVol = 0.04 + load01 * 0.10;
    this.engineGain.gain.setTargetAtTime(engVol, t, tc);

    const windFreq = 600 + speed01 * 1800;
    this.bandpass.frequency.setTargetAtTime(windFreq, t, tc);

    const windVol = speed01 * speed01 * 0.05;
    this.windGain.gain.setTargetAtTime(windVol, t, tc);
  }

  stop(): void {
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(0, t, 0.1);
    // Nodes stay alive; reusable after resume().
  }
}