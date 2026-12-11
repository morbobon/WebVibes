// Dual-tone police wail synth (TDD §5.2: distance volume + pitch bend).
// Graph: oscA(tri) ─ gateA ─→ mix ─→ lowpass(2200) → distGain → master(0.9) → destination
//        oscB(tri, +5 Hz) ─ gateB 
// The wi-ah gates are computed per frame from internal phase accumulators
// (no LFO nodes); phases advance from ctx.currentTime deltas so the wail is
// frame-rate independent and survives tab suspends.
export class SirenSynth {
  private readonly ctx: AudioContext;
  private readonly master: GainNode;

  private readonly oscA: OscillatorNode;
  private readonly oscB: OscillatorNode;
  private readonly gateA: GainNode;
  private readonly gateB: GainNode;
  private readonly mix: GainNode;
  private readonly lowpass: BiquadFilterNode;
  private readonly distGain: GainNode;

  private started = false;
  private lastTime = 0;
  private wailPhase = 0; // 0..1 at 0.35 Hz
  private gatePhase = 0; // 0..1 at 0.4 Hz

  constructor(ctx: AudioContext, dest?: AudioNode) {
    this.ctx = ctx;
    this.lastTime = ctx.currentTime;

    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    this.master.connect(dest ?? ctx.destination);

    this.oscA = ctx.createOscillator();
    this.oscA.type = 'triangle';
    this.oscA.frequency.value = 520;
    this.oscB = ctx.createOscillator();
    this.oscB.type = 'triangle';
    this.oscB.frequency.value = 525; // +5 Hz detune for beating

    this.gateA = ctx.createGain(); this.gateA.gain.value = 0;
    this.gateB = ctx.createGain(); this.gateB.gain.value = 0;
    this.mix = ctx.createGain(); this.mix.gain.value = 0.5;

    this.lowpass = ctx.createBiquadFilter();
    this.lowpass.type = 'lowpass';
    this.lowpass.frequency.value = 2200; // "outside in the fog"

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
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    this.master.gain.setTargetAtTime(0.9, this.ctx.currentTime, 0.05);
    if (!this.started) {
      this.started = true;
      this.lastTime = this.ctx.currentTime;
      this.oscA.start();
      this.oscB.start();
    }
  }

  update(active: boolean, distanceM: number, approachRateMs: number): void {
    const t = this.ctx.currentTime;
    const dt = Math.min(t - this.lastTime, 0.1); // clamp post-suspend jumps
    this.lastTime = t;

    this.wailPhase = (this.wailPhase + 0.35 * dt) % 1;
    this.gatePhase = (this.gatePhase + 0.4 * dt) % 1;

    // Triangle wail sweep ±160 Hz around 520 Hz.
    const tri = 4 * Math.abs(this.wailPhase - 0.5) - 1; // −1..1
    let freq = 520 + tri * 160;

    // Doppler-ish pitch bend when close and closing.
    if (distanceM < 80) {
      freq *= 1 + THREE_clamp(approachRateMs, -40, 40) / 400;
    }
    this.oscA.frequency.setTargetAtTime(freq, t, 0.02);
    this.oscB.frequency.setTargetAtTime(freq + 5, t, 0.02);

    // Inverted wi-ah gates.
    const sinVal = Math.sin(2 * Math.PI * this.gatePhase);
    const aGate = sinVal > 0 ? 1 : 0.08;
    const bGate = sinVal > 0 ? 0.08 : 1;
    this.gateA.gain.setTargetAtTime(aGate, t, 0.01);
    this.gateB.gain.setTargetAtTime(bGate, t, 0.01);

    // Distance volume with a hard floor beyond 250 m.
    const vol = active && distanceM <= 250 ? 0.16 / (1 + distanceM / 35) : 0;
    this.distGain.gain.setTargetAtTime(vol, t, 0.05);
  }

  stop(): void {
    this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.1);
    // Nodes stay alive; reusable after resume().
  }
}

function THREE_clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}