// Dual-tone police wail synth.
// Graph: oscA(tri) -> gateA -> mix -> lowpass(2200) -> distGain -> master(0.9) -> destination
//        oscB(tri,+5Hz) -> gateB -> mix /
// Gates computed per-frame from internal phase accumulators (no LFO nodes).
// All params smoothed via setTargetAtTime; no per-frame node creation.

export class SirenSynth {
  private ctx: AudioContext;
  private master: GainNode;

  private oscA: OscillatorNode;
  private oscB: OscillatorNode;
  private gateA: GainNode;
  private gateB: GainNode;
  private mix: GainNode;
  private lowpass: BiquadFilterNode;
  private distGain: GainNode;

  private started = false;
  private lastTime = 0;
  private wailPhase = 0;   // 0..1, advances at 0.35 Hz
  private gatePhase = 0;   // 0..1, advances at 0.4 Hz

  constructor(ctx: AudioContext) {
    this.ctx = ctx;
    this.lastTime = ctx.currentTime;

    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    this.master.connect(ctx.destination);

    this.oscA = ctx.createOscillator();
    this.oscA.type = 'triangle';
    this.oscA.frequency.value = 520;

    this.oscB = ctx.createOscillator();
    this.oscB.type = 'triangle';
    this.oscB.frequency.value = 525; // +5 Hz detune

    this.gateA = ctx.createGain();
    this.gateA.gain.value = 0;
    this.gateB = ctx.createGain();
    this.gateB.gain.value = 0;

    this.mix = ctx.createGain();
    this.mix.gain.value = 0.5;

    this.lowpass = ctx.createBiquadFilter();
    this.lowpass.type = 'lowpass';
    this.lowpass.frequency.value = 2200;

    this.distGain = ctx.createGain();
    this.distGain.gain.value = 0;

    this.oscA.connect(this.gateA);
    this.oscB.connect(this.gateB);
    this.gateA.connect(this.mix);
    this.gateB.connect(this.mix);
    this.mix.connect(this.lowpass);
    this.lowpass.connect(this.distGain);
    this.distGain.connect(this.master);
  }

  resume(): void {
    if (this.ctx.state === 'suspended') {
      this.ctx.resume();
    }
    if (!this.started) {
      this.started = true;
      this.lastTime = this.ctx.currentTime;
      this.oscA.start();
      this.oscB.start();
    }
  }

  update(active: boolean, distanceM: number, approachRateMs: number): void {
    const t = this.ctx.currentTime;
    const dt = Math.min(t - this.lastTime, 0.1); // clamp to avoid jumps after suspend
    this.lastTime = t;

    // Advance phase accumulators
    this.wailPhase = (this.wailPhase + 0.35 * dt) % 1;
    this.gatePhase = (this.gatePhase + 0.4 * dt) % 1;

    // Wail sweep: triangle wave ±160 Hz around 520 Hz base
    const tri = 4 * Math.abs(this.wailPhase - 0.5) - 1; // -1..1 triangle
    let freq = 520 + tri * 160;

    // Doppler-ish pitch bend when close and closing
    if (distanceM < 80) {
      const clamped = Math.max(-40, Math.min(40, approachRateMs));
      freq *= 1 + clamped / 400;
    }

    this.oscA.frequency.setTargetAtTime(freq, t, 0.02);
    this.oscB.frequency.setTargetAtTime(freq + 5, t, 0.02);

    // Inverted square-ish gates: A on when sin > 0, B on when sin <= 0
    const sinVal = Math.sin(2 * Math.PI * this.gatePhase);
    const gateOn = 1;
    const gateOff = 0.08;
    const aGate = sinVal > 0 ? gateOn : gateOff;
    const bGate = sinVal > 0 ? gateOff : gateOn;

    this.gateA.gain.setTargetAtTime(aGate, t, 0.01);
    this.gateB.gain.setTargetAtTime(bGate, t, 0.01);

    // Distance volume: 0.16 / (1 + d/35), floor 0 when > 250 m or inactive
    let vol = 0;
    if (active && distanceM <= 250) {
      vol = 0.16 / (1 + distanceM / 35);
    }
    this.distGain.gain.setTargetAtTime(vol, t, 0.05);
  }

  stop(): void {
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(0, t, 0.1);
    // Nodes stay alive; reusable after resume().
  }
}