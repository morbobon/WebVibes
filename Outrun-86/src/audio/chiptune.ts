// Chiptune song renderer (TDD §3.8 #3: "C64 / Synth Mode" easter egg).
//
// Architecture: the musical content lives in songs.ts as pure data — SongData
// (bpm + 16th-note step grid + sections of bars, each bar carrying per-channel
// NoteEvent lists for bass / lead / arp / chords / kick / snare / hat). This
// file is only the renderer: a lookahead scheduler walks the current song's
// steps and turns each event into short-lived Web Audio nodes. Adding a song
// means writing data in songs.ts — no renderer changes required.
//
// Graph (all persistent nodes built once in the constructor):
//   bass note ──→ bassBus ───────────────────────────────┐
//   lead note ──→ leadBus ──────────────────────────────┤
//   arp note ───→ arpBus ───────────────────────────────┼──→ musicBus (ducked) → dest
//   chord note ─→ chordBus (stab / pad voices) ─────────┤
//   kick ─→ kickGain ─┐                                  │
//   snare ─→ snareGain ┼→ drumBus ──────────────────────┤
//   hat ─→ hatBus → hatFilter (highpass) ─┘             │
// Scheduling is the same lookahead scheduler as before: a setInterval tick
// (~25 ms) queues notes ~150 ms ahead against ctx.currentTime, so the render
// loop never touches audio params and there are zero per-frame allocations.
// Short-lived note nodes (osc/noise + env gain) are created at schedule time
// and self-disconnect on ended — the original pattern, unchanged.
// S26i (operator 2026-12-18: "the music is still playing at like 20x
// speed"): the lookahead ADAPTS to the observed tick pace — a throttled
// timer (hidden/occluded tab, ~1/s clamp) pre-schedules a CONTINUOUS grid
// instead of sparse machine-gun clumps — and a severely starved tick gap
// (> 2 s) PAUSES the bed (fade out, hold) instead of clumping it. See tick().
//
// Voices per variant (both kept meaningful):
//   c64       — 25 % pulse bass, triangle lead, pulse arp/stabs, triangle pads
//   synthwave — saw + sub-sine bass, 50 % pulse lead, detuned-saw pads,
//               same noise drums in both variants
// Drums: kick = sine osc with a 150→42 Hz pitch drop, snare = highpassed
// noise burst + short triangle body tone, hat = the existing filtered noise.
//
// Pads are per-bar notes with their own soft attack/release envelopes: they
// retrigger cleanly at every bar/section boundary (never mid-note), so
// section transitions never click. They are tracked in `padVoices` so
// setSong/stop can fade them out instead of leaving tails ringing.
//
// Mix: music bus sits ~−8 dB under the engine (base gain 0.25) and ducks a
// further 45 % at full engine level, smoothed with setTargetAtTime only;
// param writes are deduped so a per-frame caller cannot spam them.
//
// Public API (unchanged): constructor(ctx, dest), start, stop, setVariant,
// setEngineLevel, dispose. Added: setSong(id), getSong(). main.ts needs no
// changes; setSong/getSong are there for the future song picker UI.
const LOOKAHEAD_S = 0.15; // schedule this far ahead of ctx.currentTime (healthy pace)
const TICK_MS = 25; // scheduler wake-up interval
// S26i: the adaptive-lookahead ceiling + the starvation threshold. A tick
// gap up to STARVE_GAP_S is covered by a lookahead that scales with the
// observed pace (gap × 3, capped) — throttled-but-alive timers keep the
// grid continuous. Beyond it, no lookahead covers the stall musically and
// the bed pauses instead of clumping.
// Batch 13 (operator: the bed "is completely messed up"): a mid-tier machine
// whose frames run 2-4 s (software GL, a packed tab, a heavy chunk build)
// used to blow the 2 s starvation gate EVERY tick — the bed paused, recovered,
// paused again (the stutter). The lookahead now covers a 4 s gap, so only a
// true stall (interval silent > STARVE_GAP_S) still pauses; moderate jank
// pre-schedules a continuous grid instead. The song-switch overlap window
// grows with it — BACKLOG files the two-bus fix if the operator ever hears it.
const LOOKAHEAD_MAX_S = 4;
const STARVE_GAP_S = 4;
const BASE_GAIN = 0.25; // ~−8 dB under the engine synth
const DUCK_DEPTH = 0.45; // extra attenuation at engine level 1
// S26g1: how far the scheduler clock may lag ctx.currentTime before tick()
// resyncs instead of catching up. A healthy tick never lags at all (the
// loop exits with nextStepTime ≥ now + LOOKAHEAD), so any lag means a
// starved interval; 0.1 s ≈ 3.5 steps at the slowest registry tempo —
// ordinary jitter never reaches it, a starved scheduler always does.
const RESYNC_TOLERANCE_S = 0.1;

import { SONGS, midiToHz } from './songs';
import type { NoteEvent, SongData, SongId } from './songs';

export type ChiptuneVariant = 'c64' | 'synthwave';
export type { SongId };

/** The seven renderable channels; matches BarPatterns keys exactly. */
type ChannelName = 'bass' | 'lead' | 'arp' | 'chords' | 'kick' | 'snare' | 'hat';

const CHANNELS: readonly ChannelName[] = ['bass', 'lead', 'arp', 'chords', 'kick', 'snare', 'hat'];

/** A bar of the loaded song with its events bucketed by step (built once per
 *  song load, never in the render loop). */
interface FlatBar {
  padChords: boolean;
  events: Record<ChannelName, Array<NoteEvent[] | null>>;
}

/** A song flattened for the scheduler: bars × steps buckets, step duration,
 *  total length and the loop-back point. */
interface FlatSong {
  song: SongData;
  bars: FlatBar[];
  stepDur: number;
  totalSteps: number;
  loopFromStep: number;
}

const makeBuckets = (n: number): Record<ChannelName, Array<NoteEvent[] | null>> => ({
  bass: new Array<NoteEvent[] | null>(n).fill(null),
  lead: new Array<NoteEvent[] | null>(n).fill(null),
  arp: new Array<NoteEvent[] | null>(n).fill(null),
  chords: new Array<NoteEvent[] | null>(n).fill(null),
  kick: new Array<NoteEvent[] | null>(n).fill(null),
  snare: new Array<NoteEvent[] | null>(n).fill(null),
  hat: new Array<NoteEvent[] | null>(n).fill(null),
});

/** Flatten a SongData into per-bar, per-step event buckets. Pure data work —
 *  runs once per song load (constructor / setSong), never per frame. */
function buildFlat(song: SongData): FlatSong {
  // Batch 13 (operator: "the music is completely messed up, sounds awful and
  // plays weirdly fast. The OutRun theme is entirely unrecognizable"): the
  // grid divided the BEAT by the steps-per-bar count — 16 instead of the 4
  // sixteenths-per-beat a 4/4 bar holds — so every song ran at 4× TEMPO
  // (150 BPM read as 600): the bass 16th ostinato became a machine-gun burst,
  // the melody hook a 25 ms blip, the kit ten hits a second. The arrangement
  // data is 16 sixteenths per 4/4 bar (kick on steps 0+8 = beats 1+3), so one
  // step is a quarter of a beat: 60 / bpm / (stepsPerBar / 4).
  const stepDur = 60 / song.bpm / (song.stepsPerBar / 4);
  const bars: FlatBar[] = [];
  for (const section of song.sections) {
    for (const bar of section.bars) {
      const events = makeBuckets(song.stepsPerBar);
      for (const ch of CHANNELS) {
        const list: NoteEvent[] | undefined = bar[ch];
        if (!list) continue;
        const bucket = events[ch];
        for (const e of list) {
          if (e.step >= 0 && e.step < song.stepsPerBar) {
            const slot = bucket[e.step];
            if (slot) slot.push(e);
            else bucket[e.step] = [e];
          }
        }
      }
      bars.push({ padChords: section.pad === true, events });
    }
  }
  // Loop point: first step of section `loopFrom` (default: the beginning).
  const li =
    song.loopFrom !== undefined && song.loopFrom >= 0 && song.loopFrom < song.sections.length
      ? song.loopFrom
      : 0;
  let loopFromStep = 0;
  for (let i = 0; i < li; i++) loopFromStep += song.sections[i].bars.length * song.stepsPerBar;
  return { song, bars, stepDur, totalSteps: bars.length * song.stepsPerBar, loopFromStep };
}

/** A sustained pad voice, tracked so setSong/stop can fade it out cleanly. */
interface PadVoice {
  gate: GainNode;
  oscs: OscillatorNode[];
}

/** Pulse wave of duty 1/div via Fourier coefficients: a_n = 2/(nπ)·sin(nπ/duty). */
function makePulse(ctx: AudioContext, div: number): PeriodicWave {
  const H = 24;
  const real = new Float32Array(H + 1);
  const imag = new Float32Array(H + 1);
  for (let n = 1; n <= H; n++) real[n] = (2 / (n * Math.PI)) * Math.sin((n * Math.PI) / div);
  return ctx.createPeriodicWave(real, imag);
}

export class Chiptune {
  private readonly ctx: AudioContext;

  // Persistent graph.
  private readonly musicBus: GainNode;
  private readonly bassBus: GainNode;
  private readonly leadBus: GainNode;
  private readonly arpBus: GainNode;
  private readonly chordBus: GainNode;
  private readonly drumBus: GainNode;
  private readonly kickGain: GainNode;
  private readonly snareGain: GainNode;
  private readonly snareFilter: BiquadFilterNode;
  private readonly hatFilter: BiquadFilterNode;
  private readonly hatBus: GainNode;
  private readonly noiseBuf: AudioBuffer;
  private readonly pulseWave: PeriodicWave; // 25 % duty
  private readonly pulseWave50: PeriodicWave; // 50 % duty

  private variant: ChiptuneVariant = 'c64';
  private songId: SongId = 'theme86';
  private flat: FlatSong;
  private engineLevel = 0;
  private appliedGain = -1; // last gain written to musicBus (dedupe param writes)

  // BACKLOG #7: dev-only voice tracing (debugTrace). While off, each
  // scheduled note pays a single boolean check — the scheduler ticks on a
  // ~25 ms interval, never in the render loop, so the render path never
  // sees this.
  private traceOn = false;
  private readonly trace: Partial<Record<ChannelName, string[]>> = {};

  // Scheduler state.
  private timerId: number | null = null;
  private stepIndex = 0;
  private nextStepTime = 0;
  private running = false;
  // S26i: the starvation guard — the audio-clock gap between the last two
  // ticks, the paused flag, and the consecutive-healthy-tick counter that
  // gates recovery (a single jittery tick must not resume mid-stall).
  private lastTickAt = 0;
  private starved = false;
  private healthyTicks = 0;

  // Sustained pad voices (faded on song change / stop; see fadeOutPads).
  private padVoices: PadVoice[] = [];

  constructor(ctx: AudioContext, dest: AudioNode) {
    this.ctx = ctx;

    this.musicBus = ctx.createGain();
    this.musicBus.gain.value = 0;
    this.musicBus.connect(dest);

    // Batch 13 mix balance (operator: the bed "sounds awful"): the lead was
    // the quietest melodic bus under a 0.6 bass ostinato whose 16th notes
    // overlapped into a drone — the melody never cut through. Lead up, bass
    // down, arp trimmed; the bass release tc scales with note length below so
    // short 16ths stay tight instead of ringing four notes deep.
    this.bassBus = ctx.createGain();
    this.bassBus.gain.value = 0.5;
    this.bassBus.connect(this.musicBus);

    // Batch 13 pass 2 (post step-tempo fix): the melody is the hook — it has
    // to sit ABOVE the ostinato, not under it. Lead bus + arp trim once more;
    // the bass envelope/sub come down in the voices below so the saw's
    // harmonics stop masking the melody's register.
    this.leadBus = ctx.createGain();
    this.leadBus.gain.value = 0.45;
    this.leadBus.connect(this.musicBus);

    this.arpBus = ctx.createGain();
    this.arpBus.gain.value = 0.28;
    this.arpBus.connect(this.musicBus);

    this.chordBus = ctx.createGain();
    this.chordBus.gain.value = 0.4;
    this.chordBus.connect(this.musicBus);

    this.drumBus = ctx.createGain();
    this.drumBus.gain.value = 1;
    this.drumBus.connect(this.musicBus);

    this.kickGain = ctx.createGain();
    this.kickGain.gain.value = 0.6;
    this.kickGain.connect(this.drumBus);

    this.snareGain = ctx.createGain();
    this.snareGain.gain.value = 0.5;
    this.snareGain.connect(this.drumBus);

    // Persistent snare noise shaping; per-note envelopes ride on top of it.
    this.snareFilter = ctx.createBiquadFilter();
    this.snareFilter.type = 'highpass';
    this.snareFilter.frequency.value = 1400;
    this.snareFilter.Q.value = 0.7;
    this.snareFilter.connect(this.snareGain);

    this.hatFilter = ctx.createBiquadFilter();
    this.hatFilter.type = 'highpass';
    this.hatFilter.frequency.value = 6500;
    this.hatFilter.Q.value = 0.7;
    this.hatFilter.connect(this.drumBus);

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

    // Pulse waves via Fourier coefficients: a_n = 2/(nπ)·sin(nπ·duty).
    this.pulseWave = makePulse(ctx, 4); // 25 % duty
    this.pulseWave50 = makePulse(ctx, 2); // 50 % duty

    this.flat = buildFlat(SONGS[this.songId]);
  }

  /** Ramp the music bus in and start the lookahead scheduler. Idempotent. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.stepIndex = 0;
    this.nextStepTime = this.ctx.currentTime + 0.06;
    // S26i: a fresh scheduler starts healthy — the first tick's gap is
    // measured from now and any prior starvation state clears.
    this.lastTickAt = this.ctx.currentTime;
    this.starved = false;
    this.healthyTicks = 0;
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
    this.starved = false; // S26i: a stopped bed is never "paused-starved"
    this.healthyTicks = 0;
    this.fadeOutPads();
    this.musicBus.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
    this.appliedGain = -1;
  }

  /** Swap timbres: c64 (pulse bass / triangle lead / triangle pads) vs
   *  synthwave (saw+sub bass / pulse lead / detuned-saw pads). */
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

  /**
   * Switch songs: rebuild the flattened schedule and restart the scheduler
   * from bar 0 of the new song. Notes already inside the lookahead window
   * ring out naturally — every voice has an envelope, so the cut is
   * click-free — while sustained pads are faded out explicitly. No-op when
   * this song is already playing.
   */
  setSong(id: SongId): void {
    if (id === this.songId && this.running) return;
    this.songId = id;
    this.flat = buildFlat(SONGS[id]);
    this.fadeOutPads();
    if (this.running) {
      this.stepIndex = 0;
      this.nextStepTime = this.ctx.currentTime + 0.05;
    }
  }

  /** The currently loaded song id. */
  getSong(): SongId {
    return this.songId;
  }

  /** The active timbre variant (c64 ↔ synthwave). */
  getVariant(): ChiptuneVariant {
    return this.variant;
  }

  /**
   * S26g1: the scheduler state for the test surface — running flag, loaded
   * song, variant, current step index, and the fell-behind amount (seconds
   * nextStepTime lags ctx.currentTime; 0 while the clock leads). Pure
   * readback; the starve leg (step34) drives debugStarve against it.
   */
  debugState(): {
    running: boolean; songId: SongId; variant: ChiptuneVariant;
    steps: number; behind: number; starved: boolean;
  } {
    return {
      running: this.running,
      songId: this.songId,
      variant: this.variant,
      steps: this.stepIndex,
      behind: Math.max(0, this.ctx.currentTime - this.nextStepTime),
      starved: this.starved, // S26i: the pause state (throttled-tab guard)
    };
  }

  /**
   * S26g1 test hook: push the scheduler clock `sec` seconds into the past —
   * simulates a starved setInterval. The resync guard in tick() must drop
   * the backlog instead of bursting it (the old high-speed bug).
   */
  debugStarve(sec: number): void {
    this.nextStepTime -= sec;
  }

  /**
   * BACKLOG #7: automated mix audit — the evidence stand-in for the human
   * ear-check. Read-only against the graph (no param writes): returns the
   * live duck constants, the last-written musicBus target, the per-channel
   * bus gains and the drum noise shaping. Dev hook; never called per frame.
   */
  debugAudit(): {
    running: boolean; songId: SongId; variant: ChiptuneVariant; ctxState: string;
    engineLevel: number; baseGain: number; baseGainDb: number; duckDepth: number;
    writtenGain: number; duckedGain: number; duckDeltaDb: number;
    musicBusGain: number;
    channels: Record<string, number>;
    snareFilter: { type: string; hz: number; q: number };
    hatFilter: { type: string; hz: number; q: number };
    noiseBufS: number;
  } {
    const db = (x: number): number => +(20 * Math.log10(Math.max(x, 1e-6))).toFixed(2);
    return {
      running: this.running,
      songId: this.songId,
      variant: this.variant,
      ctxState: this.ctx.state,
      engineLevel: this.engineLevel,
      baseGain: BASE_GAIN,
      baseGainDb: db(BASE_GAIN),
      duckDepth: DUCK_DEPTH,
      writtenGain: this.appliedGain,
      duckedGain: +(BASE_GAIN * (1 - DUCK_DEPTH)).toFixed(4),
      duckDeltaDb: db(1 - DUCK_DEPTH),
      musicBusGain: +this.musicBus.gain.value.toFixed(4),
      channels: {
        bass: this.bassBus.gain.value,
        lead: this.leadBus.gain.value,
        arp: this.arpBus.gain.value,
        chords: this.chordBus.gain.value,
        drums: this.drumBus.gain.value,
        kick: this.kickGain.gain.value,
        snare: this.snareGain.gain.value,
        hat: this.hatBus.gain.value,
      },
      snareFilter: {
        type: this.snareFilter.type,
        hz: this.snareFilter.frequency.value,
        q: this.snareFilter.Q.value,
      },
      hatFilter: {
        type: this.hatFilter.type,
        hz: this.hatFilter.frequency.value,
        q: this.hatFilter.Q.value,
      },
      noiseBufS: +this.noiseBuf.duration.toFixed(2),
    };
  }

  /**
   * BACKLOG #7: voice-trace toggle. Enabling clears the capture and starts
   * recording the timbre of every scheduled note; disabling returns the
   * deduped per-channel voice list and stops recording. Evidence for the
   * pulse/triangle/noise balance half of the ear-check.
   */
  debugTrace(on: boolean): Record<string, string[]> {
    this.traceOn = on;
    if (on) {
      for (const k of Object.keys(this.trace)) delete this.trace[k as ChannelName];
      return {};
    }
    const out: Record<string, string[]> = {};
    for (const k of Object.keys(this.trace) as ChannelName[]) {
      const list = this.trace[k];
      if (list && list.length) out[k] = [...new Set(list)];
    }
    this.traceOn = false;
    return out;
  }

  private traceVoice(ch: ChannelName, what: string): void {
    if (this.traceOn) (this.trace[ch] ??= []).push(what);
  }

  /** Stop the scheduler, ramp out, detach from the shared bus. */
  dispose(): void {
    this.stop();
    this.musicBus.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
    this.musicBus.disconnect();
  }

  // --- internals -----------------------------------------------------------

  private applyDuck(force: boolean): void {
    // S26i: while starved the bed is PAUSED (silence), not ducked — the
    // per-frame engine-level writes must not resurrect it mid-stall.
    const target = this.starved
      ? 0
      : BASE_GAIN * (1 - DUCK_DEPTH * this.engineLevel);
    if (!force && Math.abs(target - this.appliedGain) < 0.002) return;
    this.appliedGain = target;
    this.musicBus.gain.setTargetAtTime(target, this.ctx.currentTime, 0.1);
  }

  private tick = (): void => {
    const now = this.ctx.currentTime;
    const flat = this.flat;
    // S26i — the tick-gap measurement: the audio clock keeps running while
    // a throttled timer does not, so `gap` IS the starvation, measured.
    const gap = now - this.lastTickAt;
    this.lastTickAt = now;
    // Severe starvation (intensive throttling ~1/min, a multi-second
    // main-thread block): no lookahead covers that musically — PAUSE the
    // bed (fade out, hold) instead of playing sparse clumps. The pre-S26i
    // behaviour clumped ~look/stepDur notes per late tick, and chained
    // clumps are the "plays at very high speed" the operator heard (S26g1
    // shrank the clumps; S26i ends them).
    if (gap > STARVE_GAP_S) {
      if (!this.starved) {
        this.starved = true;
        this.healthyTicks = 0;
        this.applyDuck(true); // → target 0: the bed fades out and holds
      }
      // HOLD THE CLOCK AT REALTIME while paused. The audio clock keeps
      // advancing through the stall; if nextStepTime froze, `behind`
      // (= now − nextStepTime) would diverge without bound (the S26i gate
      // read behind=65 s under sustained SwiftShader starvation). Keeping
      // nextStepTime ≈ now means behind stays ~0 — the bed is silent and
      // scheduling nothing, but the scheduler clock is healthy. stepIndex
      // (the musical position) is untouched, so recovery resumes the song
      // exactly where the stall hit.
      this.nextStepTime = now + 0.05;
      return;
    }
    // Recovery needs two healthy ticks.
    if (this.starved) {
      if (++this.healthyTicks < 2) {
        this.nextStepTime = now + 0.05; // keep the clock tracking while waiting
        return;
      }
      this.starved = false;
      this.nextStepTime = now + 0.05; // resync; the musical position holds
      this.applyDuck(true);           // → the ducked target: fades in
    }
    // S26g1 — the fell-behind resync (operator: the current song "is broke
    // an plays at very high speed"). A starved setInterval (background-tab
    // throttle, a heavy frame spike) leaves nextStepTime in the PAST; the
    // catch-up loop below would then fire every missed note at clamped
    // (past) times at once — the machine-gun burst. The guard drops the
    // backlog instead: the musical position (stepIndex) is kept, the clock
    // jumps back to realtime, and the song resumes in tempo.
    if (this.nextStepTime < now - RESYNC_TOLERANCE_S) this.nextStepTime = now + 0.05;
    // S26i — the adaptive lookahead: cover the observed tick pace with
    // margin so a throttled-but-alive timer (hidden tab ~1/s) pre-schedules
    // a CONTINUOUS grid instead of sparse clumps. A healthy 25 ms tick
    // keeps the 0.15 s baseline (gap×3 = 0.075 < 0.15). The window applies
    // on RESYNC ticks too — re-anchoring to realtime (now+0.05) then
    // covering gap×3 is exactly what turns a throttled tab's every-tick
    // resync into one smooth pre-scheduled grid instead of a 0.15 s clump
    // per stall. Scheduled times are all in the FUTURE (the resync anchor
    // dropped the backlog), so the wide window plays in tempo — the old
    // machine-gun burst clamped missed notes to PAST times; this never does.
    const look = Math.min(Math.max(LOOKAHEAD_S, gap * 3), LOOKAHEAD_MAX_S);
    while (this.nextStepTime < now + look) {
      this.scheduleStep(this.stepIndex, this.nextStepTime);
      this.stepIndex++;
      if (this.stepIndex >= flat.totalSteps) this.stepIndex = flat.loopFromStep;
      this.nextStepTime += flat.stepDur;
    }
  };

  /** Dispatch every event that starts at this step of the flattened song. */
  private scheduleStep(absStep: number, t: number): void {
    const spb = this.flat.song.stepsPerBar;
    const bar = this.flat.bars[Math.floor(absStep / spb)];
    const s = absStep % spb;
    const ev = bar.events;

    const bass = ev.bass[s];
    if (bass) for (const e of bass) this.scheduleBass(e, t);

    const lead = ev.lead[s];
    if (lead) for (const e of lead) this.scheduleLead(e, t);

    const arp = ev.arp[s];
    if (arp) for (const e of arp) this.scheduleArp(e, t);

    const chords = ev.chords[s];
    if (chords) {
      for (const e of chords) {
        if (bar.padChords) this.schedulePad(e, t);
        else this.scheduleStab(e, t);
      }
    }

    const kick = ev.kick[s];
    if (kick) for (const e of kick) this.scheduleKick(e, t);

    const snare = ev.snare[s];
    if (snare) for (const e of snare) this.scheduleSnare(e, t, absStep);

    const hat = ev.hat[s];
    if (hat) for (const e of hat) this.scheduleHat(e, t, absStep);
  }

  /** Set an oscillator's frequency from a note event, applying optional glide. */
  private setPitch(osc: OscillatorNode, e: NoteEvent, t: number, gate: number, semitones = 0): void {
    osc.frequency.setValueAtTime(midiToHz(e.pitch + semitones), t);
    if (e.glide !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(midiToHz(e.glide + semitones), t + gate);
    }
  }

  /** Fade out all sustained pad voices (clean song change / stop). The gate
   *  param carries no other automation, so setTargetAtTime here is click-free
   *  and does not fight the pad envelope's own ramps. */
  private fadeOutPads(): void {
    const now = this.ctx.currentTime;
    for (const v of this.padVoices) {
      v.gate.gain.setTargetAtTime(0.0001, now, 0.02);
      for (const o of v.oscs) o.stop(now + 0.12); // last stop() call wins
    }
    this.padVoices = [];
  }

  // --- voices (short-lived per-note nodes; self-disconnect on ended) --------

  private scheduleBass(e: NoteEvent, t: number): void {
    const ctx = this.ctx;
    const vel = e.vel ?? 1;
    const dur = e.dur * this.flat.stepDur * 0.92; // slightly detached
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    // Batch 13 pass 2: the ostinato drives the groove, not the melody — 0.55
    // sat it on top of the hook at the old (wrong) tempo; at the true tempo
    // the 16ths are 100 ms apart and a softer attack reads as drive.
    env.gain.linearRampToValueAtTime(0.45 * vel, t + 0.004);
    // Batch 13: the release tc scales with the note — at the true tempo a
    // 16th is ~100 ms and a fixed 0.03 tc rings ~90 ms past the next strike,
    // blurring the ostinato; the scaled tc keeps each hit tight.
    env.gain.setTargetAtTime(0.0001, t + dur * 0.6, Math.min(0.03, dur * 0.5));
    env.connect(this.bassBus);

    const osc = ctx.createOscillator();
    if (this.variant === 'synthwave') {
      // Saw + sub sine an octave down for the synthwave low end.
      this.traceVoice('bass', 'sawtooth+subSine');
      osc.type = 'sawtooth';
      this.setPitch(osc, e, t, dur);
      osc.connect(env);
      osc.start(t);
      osc.stop(t + dur);
      osc.onended = () => {
        osc.disconnect();
        env.disconnect();
      };
      const sub = ctx.createOscillator();
      sub.type = 'sine';
      this.setPitch(sub, e, t, dur, -12);
      const subEnv = ctx.createGain();
      subEnv.gain.setValueAtTime(0, t);
      // Batch 13 pass 2: sub trimmed with the body so the low end drives
      // without swallowing the melody register.
      subEnv.gain.linearRampToValueAtTime(0.32 * vel, t + 0.006);
      subEnv.gain.setTargetAtTime(0.0001, t + dur * 0.6, 0.04);
      sub.connect(subEnv);
      subEnv.connect(this.bassBus);
      sub.start(t);
      sub.stop(t + dur);
      sub.onended = () => {
        sub.disconnect();
        subEnv.disconnect();
      };
    } else {
      // c64: 25 % duty pulse-wave bass.
      this.traceVoice('bass', 'pulse25');
      osc.setPeriodicWave(this.pulseWave);
      this.setPitch(osc, e, t, dur);
      osc.connect(env);
      osc.start(t);
      osc.stop(t + dur);
      osc.onended = () => {
        osc.disconnect();
        env.disconnect();
      };
    }
  }

  private scheduleLead(e: NoteEvent, t: number): void {
    const ctx = this.ctx;
    const vel = e.vel ?? 1;
    const dur = e.dur * this.flat.stepDur * 0.9;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    // Batch 13 pass 2: peak up (the hook must cut through the ostinato) and
    // HOLD across most of the notated length — the old exponential decay ran
    // from the attack, so every melody note faded out before its successor
    // and the hook read as disconnected blips at the true tempo.
    env.gain.linearRampToValueAtTime(0.42 * vel, t + 0.003);
    env.gain.setTargetAtTime(0.0001, t + dur * 0.72, Math.min(0.05, dur * 0.2));
    env.connect(this.leadBus);

    this.traceVoice('lead', this.variant === 'synthwave' ? 'pulse50' : 'triangle');
    const osc = ctx.createOscillator();
    if (this.variant === 'synthwave') {
      osc.setPeriodicWave(this.pulseWave50); // brighter 50 % pulse
    } else {
      osc.type = 'triangle'; // c64 triangle lead
    }
    this.setPitch(osc, e, t, dur);
    osc.connect(env);
    osc.start(t);
    osc.stop(t + dur + 0.02);
    osc.onended = () => {
      osc.disconnect();
      env.disconnect();
    };
  }

  private scheduleArp(e: NoteEvent, t: number): void {
    const ctx = this.ctx;
    const vel = e.vel ?? 1;
    const dur = e.dur * this.flat.stepDur * 0.8;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(0.26 * vel, t + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    env.connect(this.arpBus);

    this.traceVoice('arp', this.variant === 'synthwave' ? 'pulse50' : 'pulse25');
    const osc = ctx.createOscillator();
    osc.setPeriodicWave(this.variant === 'synthwave' ? this.pulseWave50 : this.pulseWave);
    this.setPitch(osc, e, t, dur);
    osc.connect(env);
    osc.start(t);
    osc.stop(t + dur + 0.02);
    osc.onended = () => {
      osc.disconnect();
      env.disconnect();
    };
  }

  private scheduleStab(e: NoteEvent, t: number): void {
    const ctx = this.ctx;
    const vel = e.vel ?? 1;
    const dur = e.dur * this.flat.stepDur * 0.7; // short and punchy
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(0.34 * vel, t + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    env.connect(this.chordBus);

    this.traceVoice('chords', this.variant === 'synthwave' ? 'pulse50' : 'pulse25');
    const osc = ctx.createOscillator();
    osc.setPeriodicWave(this.variant === 'synthwave' ? this.pulseWave50 : this.pulseWave);
    osc.frequency.value = midiToHz(e.pitch); // stabs don't glide
    osc.connect(env);
    osc.start(t);
    osc.stop(t + dur + 0.02);
    osc.onended = () => {
      osc.disconnect();
      env.disconnect();
    };
  }

  /** Sustained pad voice: per-bar with its own soft attack/release envelope,
   *  so it retriggers cleanly at every bar/section boundary — never mid-note,
   *  so it never clicks. Tracked in padVoices for song-change/stop fades. */
  private schedulePad(e: NoteEvent, t: number): void {
    const ctx = this.ctx;
    const vel = e.vel ?? 1;
    const dur = e.dur * this.flat.stepDur; // sustained: full grid length

    // Gate gain: lets setSong/stop silence this voice smoothly without
    // touching the envelope's own automation.
    const gate = ctx.createGain();
    gate.gain.value = 1;
    gate.connect(this.chordBus);

    const env = ctx.createGain();
    // The detuned saw pair sums louder than the single c64 triangle, so the
    // synthwave peak is lower.
    const peak = (this.variant === 'synthwave' ? 0.11 : 0.2) * vel;
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(peak, t + 0.08); // soft attack: no click on retrigger
    env.gain.setTargetAtTime(0.0001, t + dur * 0.8, 0.06); // release before bar end
    env.connect(gate);

    const oscs: OscillatorNode[] = [];
    const addOsc = (type: OscillatorType, cents = 0): void => {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = midiToHz(e.pitch) * Math.pow(2, cents / 1200);
      o.connect(env);
      o.start(t);
      o.stop(t + dur + 0.4); // let the release tail ring, then cut
      o.onended = () => o.disconnect();
      oscs.push(o);
    };
    this.traceVoice('chords', this.variant === 'synthwave' ? 'detunedSawPair' : 'triangle');
    if (this.variant === 'synthwave') {
      addOsc('sawtooth', -7); // detuned pair = fat synthwave pad
      addOsc('sawtooth', +7);
    } else {
      addOsc('triangle'); // c64 pad
    }

    const voice: PadVoice = { gate, oscs };
    this.padVoices.push(voice);
    // When the last oscillator ends, tear down the shared env + gate.
    const last = oscs[oscs.length - 1];
    last.onended = () => {
      last.disconnect();
      env.disconnect();
      gate.disconnect();
      this.padVoices = this.padVoices.filter((v) => v !== voice);
    };
  }

  // --- drums (same kit in both variants) ------------------------------------

  private scheduleKick(e: NoteEvent, t: number): void {
    const ctx = this.ctx;
    const vel = e.vel ?? 1;
    this.traceVoice('kick', 'sineDrop150-42');
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    // Pitch drop 150 → 42 Hz over 90 ms: the classic chip kick thump.
    osc.frequency.setValueAtTime(150, t);
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.09);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(0.85 * vel, t + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
    osc.connect(env);
    env.connect(this.kickGain);
    osc.start(t);
    osc.stop(t + 0.16);
    osc.onended = () => {
      osc.disconnect();
      env.disconnect();
    };
  }

  private scheduleSnare(e: NoteEvent, t: number, absStep: number): void {
    const ctx = this.ctx;
    const vel = e.vel ?? 1;
    this.traceVoice('snare', 'noise+triangleBody');

    // Noise burst ("sizzle"), shaped by the persistent snareFilter.
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const nEnv = ctx.createGain();
    const nDur = 0.12;
    nEnv.gain.setValueAtTime(0.5 * vel, t);
    nEnv.gain.exponentialRampToValueAtTime(0.0001, t + nDur);
    src.connect(nEnv);
    nEnv.connect(this.snareFilter);
    // Deterministic read offset so the kit never drifts or repeats audibly.
    const offset = ((absStep * 0.137) % 0.9) + 0.01;
    src.start(t, offset, nDur + 0.02);
    src.onended = () => {
      src.disconnect();
      nEnv.disconnect();
    };

    // Short triangle body tone for the "crack".
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(200, t);
    osc.frequency.exponentialRampToValueAtTime(150, t + 0.05);
    const tEnv = ctx.createGain();
    tEnv.gain.setValueAtTime(0.3 * vel, t);
    tEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
    osc.connect(tEnv);
    tEnv.connect(this.snareGain);
    osc.start(t);
    osc.stop(t + 0.09);
    osc.onended = () => {
      osc.disconnect();
      tEnv.disconnect();
    };
  }

  private scheduleHat(e: NoteEvent, t: number, absStep: number): void {
    const ctx = this.ctx;
    const vel = e.vel ?? 1;
    this.traceVoice('hat', 'noiseHighpass');
    // Closed hats stay tight; a longer `dur` opens the hat.
    const dur = e.dur > 1 ? Math.min(0.25, e.dur * this.flat.stepDur) : 0.035;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.5 * vel, t);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    env.connect(this.hatBus);

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    // Deterministic read offset so the kit never drifts or repeats audibly.
    const offset = ((absStep * 0.137) % 0.9) + 0.01;
    src.start(t, offset, dur + 0.01);
    src.onended = () => {
      src.disconnect();
      env.disconnect();
    };
  }
}






