// Chiptune music sequencer (TDD §3.8 #3: "C64 / Synth Mode" easter egg).
// Graph (all persistent nodes built once in the constructor):
//   bassOsc(per note) ─ bassEnv ─→ bassBus ─┐
//   leadOsc(per note) ─ leadEnv ─→ leadBus ─┼→ musicBus(ducked) → dest (master/music bus)
//   noiseSrc(per note) ─ hatEnv ─→ hatFilter(highpass) → hatBus ─┘
// Scheduling is a lookahead scheduler on a setInterval tick (~25 ms): notes are
// queued ~150 ms ahead against ctx.currentTime, so the render loop never touches
// audio params and there are zero per-frame allocations. Short-lived note nodes
// (osc/noise + env gain) are created per scheduled step and self-disconnect.
//
// Musical content: 4-bar loop at 132 BPM, 16th-note grid, i–VI–III–VII in A
// minor (Am–F–C–G). Pulse-wave bass on 8ths (25 % duty PeriodicWave) with an
// octave pop on the last 8th; triangle arpeggio lead cycling chord tones in a
// rotating 16-step figure; white-noise hats on the off-beats. The 'synthwave'
// variant swaps the pulse bass for a saw + sub-sine layer.
//
// Mix: music bus sits ~−8 dB under the engine (base gain 0.25) and ducks a
// further 45 % at full engine level, smoothed with setTargetAtTime only.
const BPM = 132;
const STEPS_PER_BAR = 16; // 16th-note grid
const BAR_COUNT = 4; // i–VI–III–VII
const TOTAL_STEPS = STEPS_PER_BAR * BAR_COUNT;
const STEP_DUR = 60 / BPM / 4; // one 16th note ≈ 0.1136 s
const LOOKAHEAD_S = 0.15; // schedule this far ahead of ctx.currentTime
const TICK_MS = 25; // scheduler wake-up interval
const BASE_GAIN = 0.25; // ~−8 dB under the engine synth
const DUCK_DEPTH = 0.45; // extra attenuation at engine level 1

// A minor: i = Am, VI = F, III = C, VII = G.
const BASS_ROOTS = [110.0, 87.31, 65.41, 98.0]; // A2, F2, C2, G2
const ARP_NOTES = [
  [440.0, 523.25, 659.25, 880.0], // Am: A4 C5 E5 A5
  [349.23, 440.0, 523.25, 698.46], // F:  F4 A4 C5 F5
  [523.25, 659.25, 783.99, 1046.5], // C: C5 E5 G5 C6
  [392.0, 493.88, 587.33, 783.99], // G:  G4 B4 D5 G5
];
// Rotating 16-step arpeggio figure over the 4 chord tones (classic chip style).
const ARP_INDEX = [0, 1, 2, 3, 1, 2, 3, 0, 2, 3, 0, 1, 3, 0, 1, 2];

export type ChiptuneVariant = 'c64' | 'synthwave';

export class Chiptune {
  private readonly ctx: AudioContext;

  // Persistent graph.
  private readonly musicBus: GainNode;
  private readonly bassBus: GainNode;
  private readonly leadBus: GainNode;
  private readonly hatBus: GainNode;
  private readonly hatFilter: BiquadFilterNode;
  private readonly noiseBuf: AudioBuffer;
  private readonly pulseWave: PeriodicWave;

  private variant: ChiptuneVariant = 'c64';
  private engineLevel = 0;
  private appliedGain = -1; // last gain written to musicBus (dedupe param writes)

  // Scheduler state.
  private timerId: number | null = null;
  private stepIndex = 0;
  private nextStepTime = 0;
  private running = false;

  constructor(ctx: AudioContext, dest: AudioNode) {
    this.ctx = ctx;

    this.musicBus = ctx.createGain();
    this.musicBus.gain.value = 0;
    this.musicBus.connect(dest);

    this.bassBus = ctx.createGain();
    this.bassBus.gain.value = 0.6;
    this.bassBus.connect(this.musicBus);

    this.leadBus = ctx.createGain();
    this.leadBus.gain.value = 0.32;
    this.leadBus.connect(this.musicBus);

    this.hatFilter = ctx.createBiquadFilter();
    this.hatFilter.type = 'highpass';
    this.hatFilter.frequency.value = 6500;
    this.hatFilter.Q.value = 0.7;
    this.hatFilter.connect(this.musicBus);

    this.hatBus = ctx.createGain();
    this.hatBus.gain.value = 0.22;
    this.hatBus.connect(this.hatFilter);

    // 1 s white-noise buffer, filled with a seeded LCG (fully deterministic).
    const len = ctx.sampleRate;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noiseBuf.getChannelData(0);
    let seed = 0x19860426; // era-appropriate constant
    for (let i = 0; i < len; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      data[i] = (seed / 0xffffffff) * 2 - 1;
    }

    // 25 % duty-cycle pulse wave via Fourier coefficients: a_n = 2/(nπ)·sin(nπd).
    const H = 24;
    const real = new Float32Array(H + 1);
    const imag = new Float32Array(H + 1);
    for (let n = 1; n <= H; n++) {
      real[n] = (2 / (n * Math.PI)) * Math.sin((n * Math.PI) / 4);
    }
    this.pulseWave = ctx.createPeriodicWave(real, imag);
  }

  /** Ramp the music bus in and start the lookahead scheduler. Idempotent. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.stepIndex = 0;
    this.nextStepTime = this.ctx.currentTime + 0.06;
    this.applyDuck(true);
    this.timerId = window.setInterval(this.tick, TICK_MS);
  }

  /** Ramp the music bus out and stop the scheduler. Idempotent. */
  stop(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    this.running = false;
    this.musicBus.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
    this.appliedGain = -1;
  }

  /** Swap bass timbre: pulse (C64) vs saw + sub sine (synthwave). */
  setVariant(v: ChiptuneVariant): void {
    this.variant = v;
  }

  /**
   * Engine level 0..1 drives the gain duck. Param writes are deduped so a
   * per-frame caller cannot spam setTargetAtTime.
   */
  setEngineLevel(level01: number): void {
    const l = level01 < 0 ? 0 : level01 > 1 ? 1 : level01;
    if (Math.abs(l - this.engineLevel) < 0.005) return;
    this.engineLevel = l;
    if (this.running) this.applyDuck(false);
  }

  /** Stop the scheduler, ramp out, detach from the shared bus. */
  dispose(): void {
    this.stop();
    this.musicBus.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
    this.musicBus.disconnect();
  }

  // --- internals -----------------------------------------------------------

  private applyDuck(force: boolean): void {
    const target = BASE_GAIN * (1 - DUCK_DEPTH * this.engineLevel);
    if (!force && Math.abs(target - this.appliedGain) < 0.002) return;
    this.appliedGain = target;
    this.musicBus.gain.setTargetAtTime(target, this.ctx.currentTime, 0.1);
  }

  private tick = (): void => {
    const now = this.ctx.currentTime;
    while (this.nextStepTime < now + LOOKAHEAD_S) {
      this.scheduleStep(this.stepIndex, this.nextStepTime);
      this.stepIndex = (this.stepIndex + 1) % TOTAL_STEPS;
      this.nextStepTime += STEP_DUR;
    }
  };

  private scheduleStep(step: number, t: number): void {
    const bar = (step / STEPS_PER_BAR) | 0;
    const s = step % STEPS_PER_BAR;

    // Bass: driving 8th notes, octave pop on the last 8th of the bar.
    if (s % 2 === 0) {
      const freq = BASS_ROOTS[bar] * (s === 14 ? 2 : 1);
      this.scheduleBass(freq, t);
    }

    // Lead: triangle arpeggio on every 16th.
    this.scheduleLead(ARP_NOTES[bar][ARP_INDEX[s]], t);

    // Hats: off-beats (the "and" of each beat).
    if (s % 4 === 2) this.scheduleHat(t, step);
  }

  private scheduleBass(freq: number, t: number): void {
    const ctx = this.ctx;
    const dur = STEP_DUR * 2 * 0.92; // 8th note, slightly detached
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(0.55, t + 0.004);
    env.gain.setTargetAtTime(0.0001, t + dur * 0.6, 0.03);
    env.connect(this.bassBus);

    const osc = ctx.createOscillator();
    if (this.variant === 'synthwave') {
      osc.type = 'sawtooth';
      osc.frequency.value = freq;
      osc.connect(env);
      osc.start(t);
      osc.stop(t + dur);
      // Sub sine an octave down for the synthwave low end.
      const sub = ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.value = freq / 2;
      const subEnv = ctx.createGain();
      subEnv.gain.setValueAtTime(0, t);
      subEnv.gain.linearRampToValueAtTime(0.4, t + 0.006);
      subEnv.gain.setTargetAtTime(0.0001, t + dur * 0.6, 0.04);
      sub.connect(subEnv);
      subEnv.connect(this.bassBus);
      sub.start(t);
      sub.stop(t + dur);
      sub.onended = () => { sub.disconnect(); subEnv.disconnect(); };
    } else {
      osc.setPeriodicWave(this.pulseWave);
      osc.frequency.value = freq;
      osc.connect(env);
      osc.start(t);
      osc.stop(t + dur);
    }
    osc.onended = () => { osc.disconnect(); env.disconnect(); };
  }

  private scheduleLead(freq: number, t: number): void {
    const ctx = this.ctx;
    const dur = STEP_DUR * 0.85;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(0.3, t + 0.003);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    env.connect(this.leadBus);

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    osc.connect(env);
    osc.start(t);
    osc.stop(t + dur + 0.02);
    osc.onended = () => { osc.disconnect(); env.disconnect(); };
  }

  private scheduleHat(t: number, step: number): void {
    const ctx = this.ctx;
    const dur = 0.035;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.5, t);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    env.connect(this.hatBus);

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    // Deterministic read offset so the kit never drifts or repeats audibly.
    const offset = ((step * 0.137) % 0.9) + 0.01;
    src.start(t, offset, dur + 0.01);
    src.onended = () => { src.disconnect(); env.disconnect(); };
  }
}
