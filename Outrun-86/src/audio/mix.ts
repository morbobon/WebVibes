// TDD §7 Week 11 — audio mix: one shared destination chain for the whole game.
// Graph: engine ─┐
//        siren  ─┴→ sfxBus ─
//        chiptune's musicBus ──→ musicBus ─┬→ masterGain → limiter → destination
// The limiter is a DynamicsCompressor parked as a soft ceiling (−8 dB, 12:1)
// so stacked sirens + engine + music can never clip. Slider values from the
// meta-save (settings.master/music/sfx) are written here with
// setTargetAtTime and deduped — same contract as every other audio param in
// the house. Chiptune's internal engine-duck rides on its own bus upstream of
// musicBus, so the music slider scales the ducked bed without touching the
// duck logic.
export class AudioMix {
  private readonly ctx: AudioContext;
  private readonly sfxBus: GainNode;
  private readonly musicBus: GainNode;
  private readonly ambienceBus: GainNode;
  private readonly master: GainNode;
  /** Batch 13: per-bus probe analysers (debugMix). */
  private readonly tapSfx: AnalyserNode;
  private readonly tapMusic: AnalyserNode;
  private readonly tapMaster: AnalyserNode;
  /** Last written values, so identical slider sets never re-touch params. */
  private appliedMaster = -1;
  private appliedMusic = -1;
  private appliedSfx = -1;

  constructor(ctx: AudioContext) {
    this.ctx = ctx;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -8;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.004;
    limiter.release.value = 0.18;
    limiter.connect(ctx.destination);

    this.master = ctx.createGain();
    this.master.gain.value = 1;
    this.master.connect(limiter);

    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = 1;
    this.sfxBus.connect(this.master);

    this.musicBus = ctx.createGain();
    this.musicBus.gain.value = 0.7;
    this.musicBus.connect(this.master);

    // S26g3: the ambience bed's bus — fixed gain (the AmbienceSynth owns
    // its own level knob, settings.ambienceLevel); setVolumes is unchanged.
    this.ambienceBus = ctx.createGain();
    this.ambienceBus.gain.value = 0.85;
    this.ambienceBus.connect(this.master);

    // Batch 13: per-bus probe analysers (debugMix) — the race destination
    // tap showed the ambience bed ONLY (no music, no sfx) while every gain
    // read nominal, so the audit needs bus-side truth next to the synth-side
    // taps (engine/honk debugTap).
    const mkTap = (): AnalyserNode => {
      const a = ctx.createAnalyser();
      a.fftSize = 2048;
      return a;
    };
    this.tapSfx = mkTap(); this.sfxBus.connect(this.tapSfx);
    this.tapMusic = mkTap(); this.musicBus.connect(this.tapMusic);
    this.tapMaster = mkTap(); this.master.connect(this.tapMaster);
  }

  /** Batch 13: bus-side tap sample (test surface — see the taps above). */
  debugMix(): {
    gains: { master: number; music: number; sfx: number };
    rms: { sfx: number; music: number; master: number };
  } {
    const rms = (a: AnalyserNode): number => {
      const td = new Float32Array(a.fftSize);
      a.getFloatTimeDomainData(td);
      let s = 0;
      for (let i = 0; i < td.length; i++) s += td[i] * td[i];
      return +Math.sqrt(s / td.length).toFixed(4);
    };
    return {
      gains: {
        master: this.master.gain.value,
        music: this.musicBus.gain.value,
        sfx: this.sfxBus.gain.value,
      },
      rms: { sfx: rms(this.tapSfx), music: rms(this.tapMusic), master: rms(this.tapMaster) },
    };
  }

  /** Connect target for the sfx synths (engine, siren). */
  get sfxOut(): AudioNode { return this.sfxBus; }
  /** Current bus gains (read-only; settings-UI and test hook). */
  get levels(): { master: number; music: number; sfx: number } {
    return { master: this.master.gain.value, music: this.musicBus.gain.value, sfx: this.sfxBus.gain.value };
  }
  /** Last WRITTEN slider values (BACKLOG #7 audit hook — reflects the write
   * contract even on a suspended ctx where setTargetAtTime has not converged). */
  get applied(): { master: number; music: number; sfx: number } {
    return { master: this.appliedMaster, music: this.appliedMusic, sfx: this.appliedSfx };
  }
  /** Connect target for the music bed (chiptune). */
  get musicOut(): AudioNode { return this.musicBus; }
  /** Connect target for the ambience beds (S26g3). */
  get ambienceOut(): AudioNode { return this.ambienceBus; }

  /** Write the three slider values (0..1); identical sets are no-ops. */
  setVolumes(master: number, music: number, sfx: number): void {
    const clamp = (v: number): number => Math.min(1, Math.max(0, v));
    const t = this.ctx.currentTime;
    if (master !== this.appliedMaster) {
      this.master.gain.setTargetAtTime(clamp(master), t, 0.05);
      this.appliedMaster = master;
    }
    if (music !== this.appliedMusic) {
      this.musicBus.gain.setTargetAtTime(clamp(music), t, 0.05);
      this.appliedMusic = music;
    }
    if (sfx !== this.appliedSfx) {
      this.sfxBus.gain.setTargetAtTime(clamp(sfx), t, 0.05);
      this.appliedSfx = sfx;
    }
  }
}