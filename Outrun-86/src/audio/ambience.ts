// ambience.ts — S26g4: the ambience beds (operator S26+ list: "ambience
// (different types: city, county side, beach ....)").
//
// 100 % Web Audio, zero payload (house rule §5). Four beds, all pre-built
// once in the constructor and crossfaded by setBed (gain ramps, 0.4 s out /
// 0.6 s in — a bed swap never clicks):
//   city        — brown-noise low rumble (the distant traffic floor) + a
//                 bandpassed wash with a slow drift (the flow itself)
//   countryside — wind: bandpassed noise with a gust LFO + sparse bird
//                 chirps (FM blips on a randomised scheduler)
//   beach       — surf: brown noise under a slow swell LFO + a faint
//                 highpass shimmer (the spray band)
//   night       — crickets: rhythmic 4.3 kHz pulse trains on a
//                 randomised scheduler + a soft cold wind floor
//
// The sparse-event schedulers (birds/crickets) run a 500 ms setInterval
// lookahead that queues ONE event at a time on its own randomised delay —
// the chiptune house pattern scaled down: zero per-frame cost, no
// render-loop involvement, events land ~1 s ahead against ctx.currentTime.
//
// Graph per bed (persistent):
//   white noise ─→ (brown: lowpass 120) ─→ bedGain ─→ outGain → dest
//   LFO oscs modulate the bed filter/gain params (AudioParam chaining —
//   no per-frame writes anywhere).

export type AmbienceType = 'city' | 'countryside' | 'beach' | 'night';

export const AMBIENCE_TYPES: readonly AmbienceType[] =
  ['city', 'countryside', 'beach', 'night'];

/** 'auto' resolution — the track id (or custom slug) picks the bed. */
export function autoAmbience(trackId: string): AmbienceType {
  const id = trackId.toLowerCase();
  if (id === 'city' || id === 'metropol') return 'city';
  if (id === 'bay') return 'beach';
  // mountains/highland/nordic/desert/drag ride the wind beds.
  if (/(beach|coast|surf|island|bay)/.test(id)) return 'beach';
  if (/(city|town|metro|street|downtown)/.test(id)) return 'city';
  return 'countryside';
}

/** 2 s of white noise, shared by every bed layer. */
function noiseBuffer(ctx: AudioContext): AudioBuffer {
  const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

interface Bed {
  gain: GainNode;
}

export class AmbienceSynth {
  private readonly ctx: AudioContext;
  private readonly outGain: GainNode;
  /** Batch 13: pre-bus probe analyser (debugTap). */
  private readonly tapAn: AnalyserNode;
  private readonly beds = new Map<AmbienceType, Bed>();
  private readonly noise: AudioBuffer;
  private current: AmbienceType | null = null;
  private level = 0.5;
  private started = false;
  /** Sparse-event scheduler (birds/crickets) — one timer, both beds gated. */
  private timerId: number | null = null;
  private nextEventAt = 0;

  constructor(ctx: AudioContext, dest?: AudioNode) {
    this.ctx = ctx;
    this.noise = noiseBuffer(ctx);
    this.outGain = ctx.createGain();
    this.outGain.gain.value = 0;
    this.outGain.connect(dest ?? ctx.destination);
    // Batch 13: pre-bus probe (see engine.ts tapAn) — the ambience floor
    // measurement (rms ~0.014) needs its own synth-side truth tap.
    this.tapAn = ctx.createAnalyser();
    this.tapAn.fftSize = 2048;
    this.outGain.connect(this.tapAn);

    // ── city: rumble + wash ──
    {
      const g = ctx.createGain(); g.gain.value = 0;
      const src = ctx.createBufferSource(); src.buffer = this.noise; src.loop = true;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 120;
      // Batch 13 (operator: "just noise"): the beds were mixed HOT — with the
      // music bed ducked or paused the city floor alone measured ~-34 dBFS
      // rms on the output tap, i.e. the "noise" the operator heard under a
      // silent bed. ~35 % off every bed layer; the level knob still scales.
      const rg = ctx.createGain(); rg.gain.value = 0.36;
      src.connect(lp); lp.connect(rg); rg.connect(g);
      const wash = ctx.createBufferSource(); wash.buffer = this.noise; wash.loop = true;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 480; bp.Q.value = 0.5;
      const wg = ctx.createGain(); wg.gain.value = 0.1;
      // slow drift on the wash band (the flow breathing)
      const lfo = ctx.createOscillator(); lfo.frequency.value = 0.07;
      const lfoAmt = ctx.createGain(); lfoAmt.gain.value = 140;
      lfo.connect(lfoAmt); lfoAmt.connect(bp.frequency);
      wash.connect(bp); bp.connect(wg); wg.connect(g);
      g.connect(this.outGain);
      src.start(); wash.start(); lfo.start();
      this.beds.set('city', { gain: g });
    }
    // ── countryside: gusting wind ──
    {
      const g = ctx.createGain(); g.gain.value = 0;
      const src = ctx.createBufferSource(); src.buffer = this.noise; src.loop = true;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 420; bp.Q.value = 0.6;
      const wg = ctx.createGain(); wg.gain.value = 0.2;
      const lfo = ctx.createOscillator(); lfo.frequency.value = 0.05; // gusts
      const lfoAmt = ctx.createGain(); lfoAmt.gain.value = 0.18;
      lfo.connect(lfoAmt); lfoAmt.connect(wg.gain);
      src.connect(bp); bp.connect(wg); wg.connect(g);
      g.connect(this.outGain);
      src.start(); lfo.start();
      this.beds.set('countryside', { gain: g });
    }
    // ── beach: swell + shimmer ──
    {
      const g = ctx.createGain(); g.gain.value = 0;
      const src = ctx.createBufferSource(); src.buffer = this.noise; src.loop = true;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 500;
      const sg = ctx.createGain(); sg.gain.value = 0.22;
      const lfo = ctx.createOscillator(); lfo.frequency.value = 0.09; // the swell
      const lfoAmt = ctx.createGain(); lfoAmt.gain.value = 0.22;
      lfo.connect(lfoAmt); lfoAmt.connect(sg.gain);
      src.connect(lp); lp.connect(sg); sg.connect(g);
      const shim = ctx.createBufferSource(); shim.buffer = this.noise; shim.loop = true;
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 3200;
      const hg = ctx.createGain(); hg.gain.value = 0.035;
      shim.connect(hp); hp.connect(hg); hg.connect(g);
      g.connect(this.outGain);
      src.start(); shim.start(); lfo.start();
      this.beds.set('beach', { gain: g });
    }
    // ── night: cold wind floor (crickets ride the scheduler) ──
    {
      const g = ctx.createGain(); g.gain.value = 0;
      const src = ctx.createBufferSource(); src.buffer = this.noise; src.loop = true;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 300; bp.Q.value = 0.5;
      const wg = ctx.createGain(); wg.gain.value = 0.09;
      src.connect(bp); bp.connect(wg); wg.connect(g);
      g.connect(this.outGain);
      src.start();
      this.beds.set('night', { gain: g });
    }
  }

  /** Batch 13: pre-bus tap sample (test surface). */
  debugTap(): { rms: number; peak: number } {
    const td = new Float32Array(this.tapAn.fftSize);
    this.tapAn.getFloatTimeDomainData(td);
    let sum = 0, peak = 0;
    for (let i = 0; i < td.length; i++) {
      const v = Math.abs(td[i]); sum += td[i] * td[i]; if (v > peak) peak = v;
    }
    return { rms: +Math.sqrt(sum / td.length).toFixed(4), peak: +peak.toFixed(3) };
  }

  /** Idempotent; call from a user gesture (autoplay policy). */
  resume(): void {
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    if (!this.started) {
      this.started = true;
      this.outGain.gain.setTargetAtTime(this.level, this.ctx.currentTime, 0.3);
      if (this.current) this.fadeBed(this.current, true);
      this.timerId = window.setInterval(this.tick, 500);
    }
  }

  /** Master level 0..1 (the ambience slider). */
  setLevel(l01: number): void {
    this.level = Math.min(1, Math.max(0, l01));
    if (this.started) {
      this.outGain.gain.setTargetAtTime(this.level, this.ctx.currentTime, 0.1);
    }
  }

  /** Crossfade to `type` (null = silence). Idempotent. */
  setBed(type: AmbienceType | null): void {
    if (type === this.current) return;
    const prev = this.current;
    this.current = type;
    if (prev) this.fadeBed(prev, false);
    if (type) this.fadeBed(type, true);
  }

  /** The active bed (test/dev readback). */
  getBed(): AmbienceType | null { return this.current; }

  stop(): void {
    if (this.timerId !== null) { window.clearInterval(this.timerId); this.timerId = null; }
    this.outGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.15);
    if (this.current) this.fadeBed(this.current, false);
    this.current = null;
  }

  dispose(): void { this.stop(); this.outGain.disconnect(); }

  private fadeBed(type: AmbienceType, on: boolean): void {
    const bed = this.beds.get(type);
    if (!bed) return;
    bed.gain.gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, on ? 0.25 : 0.15);
  }

  /** Sparse-event scheduler: birds by day-ish beds, crickets at night.
   *  One event per randomised gap; each event is a handful of short osc
   *  blips created at schedule time (self-disconnecting — the chiptune
   *  house pattern). */
  private tick = (): void => {
    const now = this.ctx.currentTime;
    if (now < this.nextEventAt) return;
    const bed = this.current;
    if (bed === 'countryside') this.scheduleBirds(now + 0.2);
    else if (bed === 'night') this.scheduleCrickets(now + 0.2);
    // next gap: 3.5-9 s (birds) / 1.4-3.2 s (crickets) — roughed in here,
    // refined by each scheduler's own count.
    this.nextEventAt = now + (bed === 'night' ? 1.4 + Math.random() * 1.8
      : 3.5 + Math.random() * 5.5);
  };

  private scheduleBirds(t: number): void {
    const n = 2 + Math.floor(Math.random() * 3); // 2-4 chirps per phrase
    for (let i = 0; i < n; i++) {
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      const t0 = t + i * (0.07 + Math.random() * 0.05);
      const f0 = 2400 + Math.random() * 1400;
      o.type = 'sine';
      o.frequency.setValueAtTime(f0, t0);
      o.frequency.exponentialRampToValueAtTime(f0 * (1.2 + Math.random() * 0.4), t0 + 0.04);
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.05 * this.level, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.06);
      o.connect(g); g.connect(this.outGain);
      o.start(t0); o.stop(t0 + 0.08);
      o.onended = () => { o.disconnect(); g.disconnect(); };
    }
  }

  private scheduleCrickets(t: number): void {
    const pulses = 4 + Math.floor(Math.random() * 3); // 4-6 pulse trains
    for (let i = 0; i < pulses; i++) {
      const t0 = t + i * 0.045;
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.type = 'square';
      o.frequency.value = 4300 + Math.random() * 200;
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.028 * this.level, t0 + 0.006);
      g.gain.linearRampToValueAtTime(0, t0 + 0.02);
      o.connect(g); g.connect(this.outGain);
      o.start(t0); o.stop(t0 + 0.03);
      o.onended = () => { o.disconnect(); g.disconnect(); };
    }
  }
}