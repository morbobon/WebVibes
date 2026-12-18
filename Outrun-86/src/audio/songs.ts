// O//86 song data — data-driven chiptune arrangements.
//
// A SongData is pure data: tempo, a 16th-note step grid, and an ordered list of
// sections, each a list of bars. A bar carries per-channel NoteEvent lists
// (bass, lead, arp, chords, kick, snare, hat); the renderer in chiptune.ts turns
// those into short-lived Web Audio nodes. Nothing in this file touches an
// AudioContext — it is pure, serializable arrangement data.
//
// Adding a song:
//   1. Write a SongData (see THEME86 below for the hand-authored shape, or
//      mss-data.ts for a generated one).
//   2. Add its id to the SongId union, then register it in SONGS and SONG_IDS.
// The renderer picks songs up through chiptune.setSong(id); UI code cycles
// songs with SONG_IDS.
//
// Authoring conventions used by THEME86 (the O//86 theme):
//   - Key of A minor (the bridge shifts to a C-major feel). Melodies are written
//     as chip-tune hooks: mostly stepwise motion, syncopated "and-of" entries,
//     repeated hooks with variation, one clear climax (C6 in A' bar 7).
//   - Drums: kick on beats 1+3 with syncopated pushes, noise snare on 2+4 with
//     16th fills at section boundaries, hats on 8ths with off-beat accents
//     (16ths where the arrangement gets fuller).
//   - Chords: short pulse stabs on the 16th off-beats in the A sections;
//     sustained pads in the B section (renderer voice depends on the variant).

import { MSS_SECTIONS } from './mss-data';
// S26g1: the extra registry's arrangements live in their own module (its
// header documents the pair); the type-only import there keeps the runtime
// graph one-directional (songs → songs-extra, never back).
import { NEON_PULSE, COAST_CRUISE } from './songs-extra';

/** Width of the step grid, in 16th notes per bar. All songs use 16. */
export const STEPS_PER_BAR = 16;

/** Unique song identifiers. Add new ids here when registering a new song. */
export type SongId = 'theme86' | 'mss' | 'neonPulse' | 'coastCruise';

/** Chord names used by the arrangement helpers below (A-minor family). */
export type ChordName = 'Am' | 'F' | 'C' | 'G';

/**
 * One musical event on one channel.
 * - `step`   position inside the bar on the 16th grid (0-based).
 * - `pitch`  MIDI note number (60 = C4). Ignored by drum channels (use 0).
 * - `dur`    length in grid steps; the renderer gates slightly shorter.
 * - `vel`    optional 0..1 velocity (default 1).
 * - `glide`  optional MIDI pitch to glide to over `dur` steps (respected by
 *            the melodic channels: bass, lead, arp).
 */
export interface NoteEvent {
  step: number;
  pitch: number;
  dur: number;
  vel?: number;
  glide?: number;
}

/** Per-channel pattern for a single bar. Drum channels ignore `pitch`. */
export interface BarPatterns {
  bass?: NoteEvent[];
  lead?: NoteEvent[];
  arp?: NoteEvent[];
  /** Stab or pad voicing; the section's `pad` flag decides how it renders. */
  chords?: NoteEvent[];
  kick?: NoteEvent[];
  snare?: NoteEvent[];
  hat?: NoteEvent[];
}

/** One section: a named run of bars (intro, A, B, A', tag). */
export interface SongSection {
  name: string;
  /** When true, `chords` notes render as sustained pads (each bar retriggered
   *  with its own attack/release envelope, so boundaries never click);
   *  otherwise they render as short pulse stabs. */
  pad?: boolean;
  bars: BarPatterns[];
}

/**
 * A complete song: tempo, grid, and sections played in order. When the song
 * ends it loops back to section `loopFrom` (default 0) so the arrangement
 * cycles seamlessly.
 */
export interface SongData {
  id: SongId;
  title: string;
  bpm: number;
  stepsPerBar: number;
  /** Section index to resume from when the song ends. Default 0. */
  loopFrom?: number;
  sections: SongSection[];
}

// --- authoring helpers (pure data builders) --------------------------------

/** MIDI note constructor for melodic channels. */
const note = (step: number, pitch: number, dur: number, vel = 1): NoteEvent => ({
  step,
  pitch,
  dur,
  vel,
});

/** Kick hit (beats 1/3 plus syncopated pushes). Velocity defaults to 1. */
const kick = (step: number, vel = 1): NoteEvent => ({ step, pitch: 0, dur: 1, vel });

/** Snare hit (beats 2/4, fills). `dur` > 1 gives a longer, looser burst. */
const snare = (step: number, vel = 0.85, dur = 1): NoteEvent => ({ step, pitch: 0, dur, vel });

/** Hat hit. `dur` > 1 opens the hat (longer decay). */
const hat = (step: number, vel = 0.5, dur = 1): NoteEvent => ({ step, pitch: 0, dur, vel });

/** MIDI note number → frequency (A4 = MIDI 69 = 440 Hz). */
export const midiToHz = (m: number): number => 440 * Math.pow(2, (m - 69) / 12);

/** Driving 8th-note bass on `root` (MIDI) with the classic octave pop on the
 *  last 8th — the A-section riff engine. */
const bassEighths = (root: number): NoteEvent[] => [
  note(0, root, 2), note(2, root, 2), note(4, root, 2), note(6, root, 2),
  note(8, root, 2), note(10, root, 2), note(12, root, 2), note(14, root + 12, 2),
];

/** B-section bass: laid-back root/fifth bounce with an octave pop — a clear
 *  contrast to the A-section's relentless 8ths. */
const bassBounce = (root: number): NoteEvent[] => [
  note(0, root, 3), note(4, root + 7, 2), note(6, root, 2),
  note(8, root, 3), note(12, root + 7, 2), note(14, root + 12, 2),
];

/** Rotating 16-step arpeggio figure over the chord's four tones (the original
 *  loop's figure, kept as the intro texture and the A-section undercurrent). */
const ARP_FIGURE = [0, 1, 2, 3, 1, 2, 3, 0, 2, 3, 0, 1, 3, 0, 1, 2];

const arpFigure = (tones: number[], vel: number): NoteEvent[] =>
  ARP_FIGURE.map((idx, s) => note(s, tones[idx], 1, vel));

/** Short pulse stabs on the 16th off-beats ("and" of each beat). */
const stabs = (voicing: number[], vel = 0.65): NoteEvent[] =>
  [2, 6, 10, 14].flatMap((s) => voicing.map((p) => note(s, p, 1, vel)));

/** Downbeat chord hits (tag section): punchy 8th-long stabs on beats 1 and 3. */
const chordHits = (voicing: number[], vel = 0.8): NoteEvent[] =>
  [0, 8].flatMap((s) => voicing.map((p) => note(s, p, 2, vel)));

/** Sustained pad voicing: one full-bar note per chord tone, soft attack. */
const pad = (voicing: number[], vel = 0.5): NoteEvent[] =>
  voicing.map((p) => note(0, p, 16, vel));

/** Backbeat snare on beats 2 and 4. */
const backbeat = (vel = 0.85): NoteEvent[] => [snare(4, vel), snare(12, vel)];

/** Hats on 8ths with off-beat ("and") accents. */
const hats8 = (accent = 0.6, plain = 0.35): NoteEvent[] =>
  [0, 2, 4, 6, 8, 10, 12, 14].map((s) => hat(s, s % 4 === 2 ? accent : plain));

/** Hats on every 16th, off-beats accented — used where the band gets fuller. */
const hats16 = (accent = 0.55, plain = 0.3): NoteEvent[] =>
  Array.from({ length: STEPS_PER_BAR }, (_, s) => hat(s, s % 4 === 2 ? accent : plain));

/** Rising 16th-note snare roll (section-boundary fill), velocity ramping up. */
const rollUp = (from: number, to: number, v0: number, v1: number): NoteEvent[] => {
  const out: NoteEvent[] = [];
  const span = to - from;
  for (let s = from; s <= to; s++) {
    const f = span > 0 ? (s - from) / span : 0;
    out.push(snare(s, v0 + (v1 - v0) * f));
  }
  return out;
};

// --- harmony reference tables (A minor / C-major feel) ----------------------

/** Bass roots (MIDI): A2, F2, C2, G2 — same roots as the original 4-bar loop. */
const BASS_ROOTS: Record<ChordName, number> = { Am: 45, F: 41, C: 36, G: 43 };
/** Arpeggio tones (4 per chord, ascending). */
const ARP_TONES: Record<ChordName, number[]> = {
  Am: [69, 72, 76, 81], // A4 C5 E5 A5
  F: [65, 69, 72, 77], //  F4 A4 C5 F5
  C: [72, 76, 79, 84], // C5 E5 G5 C6
  G: [67, 71, 74, 79], // G4 B4 D5 G5
};
/** Mid-range stab voicings (close, below the melody). */
const STAB_VOICES: Record<ChordName, number[]> = {
  Am: [64, 69, 72], // E4 A4 C5
  F: [60, 65, 69], //  C4 F4 A4
  C: [64, 67, 72], // E4 G4 C5
  G: [62, 67, 71], // D4 G4 B4
};
/** Pad voicings (lower, sustained). */
const PAD_VOICES: Record<ChordName, number[]> = {
  Am: [57, 60, 64], // A3 C4 E4
  F: [57, 60, 65], // A3 C4 F4
  C: [60, 64, 67], // C4 E4 G4
  G: [59, 62, 67], // B3 D4 G4
};

// --- THEME86: the O//86 theme, full arrangement ------------------------------
//
// 32 bars @ 132 BPM (~58 s per pass), looping from the intro:
//
//   intro   4 bars  Am F C G    sparse: rotating arp + off-beat hats; bar 4
//                              builds with a 16th snare roll into A
//   A       8 bars  Am F C G ×2 full band: 8th bass + octave pop, hook melody,
//                              quiet 16th arp undercurrent, off-beat stabs, kit
//   B       8 bars  C G Am F    bridge — C-major feel: bounce bass, sustained
//           C G F G             pads, laid-back melody answering A; 16th run
//                              into A'
//   A'      8 bars  Am F C G ×2 the hook returns "fuller": bars 5–8 trade the
//                              arp for a quarter-note counterline, hats go to
//                              16ths, fills into the tag
//   tag     4 bars  Am F G G    hook fragments over downbeat chord hits; the
//                              final bar fills and loops back to the intro
//
// Melody sketches (note names):
//   A  (hook, 2-bar call/response ×2):
//      |Am| E5 C5 A4 · E5 D5 E5 |F| F5 · C5 A4 · C5 · D5 E5 |
//      |C| G5 E5 C5 D5 E5 G5   |G| D5 · B4 D5 · G5 · D5 E5 |
//      bars 5–8 repeat the shape with small lifts (F5 pickup in bar 6,
//      C5 E5 G5 arch in bar 7) — repetition with variation, one hook.
//   B  (answer, laid-back, starts on the "and"):
//      |C|  · E5 D5 C5 · D5 E5 |G| D5 · B4 D5 · G5 · D5 B4 |
//      |Am| C5 E5 C5 A4 C5     |F| A4 C5 A4 F4 A4 C5 |
//      |C|  · E5 G5 E5 D5 C5   |G| D5 · B4 D5 · G5 · D5 E5 |
//      |F| F5 · C5 A4 · F4 · A4 C5 |G| D5 · B4 D5 · G5 · B4 D5 E5 (run into A')|
//   A' = A verbatim (bars 1–4) + counterline in the arp slot (bars 5–8):
//      |Am| C5 E4 A4 C5 |F| A4 F4 A4 F4 |C| E4 G4 C5 G4 |G| D4 G4 D5 G4 |
//   tag: |Am| A5 E5 C5 E5 C5 |F| F5 C5 A4 C5 D5 C5 |G| B4 D5 G5 D5 |
//        |G| G5 E5 D5 E5 D5 · (fill) ·|

/** A-section hook, 8 bars (chords Am F C G ×2). */
const A_MELODY: NoteEvent[][] = [
  // bar 1 · Am — P1 call: E5 C5 A4 (chord tones), E5 D5 E5 lift
  [note(0, 76, 2), note(2, 72, 2), note(4, 69, 4), note(8, 76, 2), note(10, 74, 2), note(12, 76, 4)],
  // bar 2 · F — P1 tail: F5 semitone lift, C5 A4 C5, D5 E5 pickup
  [note(0, 77, 4), note(4, 72, 2), note(6, 69, 2), note(8, 72, 4), note(12, 74, 2), note(14, 76, 2)],
  // bar 3 · C — P2 response: G5 E5 C5, D5 E5, G5 landing
  [note(0, 79, 4), note(4, 76, 2), note(6, 72, 2), note(8, 74, 2), note(10, 76, 2), note(12, 79, 4)],
  // bar 4 · G — P2 tail: D5 B4 D5, G5, D5 E5 pickup into the repeat
  [note(0, 74, 4), note(4, 71, 2), note(6, 74, 2), note(8, 79, 4), note(12, 74, 2), note(14, 76, 2)],
  // bar 5 · Am — repeat of bar 1 with a C5 D5 instead of E5 D5 (variation)
  [note(0, 76, 2), note(2, 72, 2), note(4, 69, 4), note(8, 72, 2), note(10, 74, 2), note(12, 76, 4)],
  // bar 6 · F — repeat of bar 2, pickup lifted to F5
  [note(0, 77, 4), note(4, 72, 2), note(6, 69, 2), note(8, 72, 4), note(12, 74, 2), note(14, 77, 2)],
  // bar 7 · C — arch: C5 E5 G5, E5 D5 E5
  [note(0, 72, 2), note(2, 76, 2), note(4, 79, 4), note(8, 76, 2), note(10, 74, 2), note(12, 76, 4)],
  // bar 8 · G — rhyme of bar 4, D5 E5 pickup into the bridge
  [note(0, 74, 4), note(4, 71, 2), note(6, 74, 2), note(8, 79, 4), note(12, 74, 2), note(14, 76, 2)],
];

/** B-section melody, 8 bars (chords C G Am F C G F G). Laid-back and stepwise,
 *  answering the A hook; bar 8 ends with a 16th run (B4 D5 E5) into A'. */
const B_MELODY: NoteEvent[][] = [
  // bar 1 · C — enters on the "and" (syncopated): E5 D5 C5, D5 E5
  [note(2, 76, 2), note(4, 74, 2), note(6, 72, 4), note(10, 74, 2), note(12, 76, 4)],
  // bar 2 · G — D5 B4 D5, G5, D5 B4 falling
  [note(0, 74, 4), note(4, 71, 2), note(6, 74, 2), note(8, 79, 4), note(12, 74, 2), note(14, 71, 2)],
  // bar 3 · Am — C5 E5 C5, A4, C5 landing
  [note(0, 72, 4), note(4, 76, 2), note(6, 72, 2), note(8, 69, 4), note(12, 72, 4)],
  // bar 4 · F — A4 C5 A4, F4, A4 C5 lift
  [note(0, 69, 4), note(4, 72, 2), note(6, 69, 2), note(8, 65, 4), note(12, 69, 2), note(14, 72, 2)],
  // bar 5 · C — variation of bar 1: E5 G5 E5, D5 C5
  [note(2, 76, 2), note(4, 79, 2), note(6, 76, 4), note(10, 74, 2), note(12, 72, 4)],
  // bar 6 · G — echo of bar 2, lifted ending D5 E5
  [note(0, 74, 4), note(4, 71, 2), note(6, 74, 2), note(8, 79, 4), note(12, 74, 2), note(14, 76, 2)],
  // bar 7 · F — F5 C5 A4, F4, A4 C5 climb into the final bar
  [note(0, 77, 4), note(4, 72, 2), note(6, 69, 2), note(8, 65, 4), note(12, 69, 2), note(14, 72, 2)],
  // bar 8 · G — D5 B4 D5, G5, then 16th run B4 D5 E5 into A'
  [note(0, 74, 4), note(4, 71, 2), note(6, 74, 2), note(8, 79, 4), note(12, 71, 1), note(13, 74, 1), note(14, 76, 2)],
];

/** Counterline for A' bars 5–8 (played in the arp slot, quarter notes).
 *  Sits a 3rd/5th/6th under the lead, mostly contrary motion. */
const COUNTER_BARS: NoteEvent[][] = [
  // bar 5 · Am — C5 E4 A4 C5
  [note(0, 72, 4), note(4, 64, 4), note(8, 69, 4), note(12, 72, 4)],
  // bar 6 · F — A4 F4 A4 F4
  [note(0, 69, 4), note(4, 65, 4), note(8, 69, 4), note(12, 65, 4)],
  // bar 7 · C — E4 G4 C5 G4 (octave-doubles the lead's G5 at the bar's peak)
  [note(0, 64, 4), note(4, 67, 4), note(8, 72, 4), note(12, 67, 4)],
  // bar 8 · G — D4 G4 D5 G4
  [note(0, 62, 4), note(4, 67, 4), note(8, 74, 4), note(12, 67, 4)],
];

/** Tag melody, 4 bars (chords Am F G G): hook fragments over big hits. */
const TAG_MELODY: NoteEvent[][] = [
  // bar 1 · Am — A5 downbeat shout, E5 C5 E5 C5
  [note(0, 81, 4), note(4, 76, 2), note(6, 72, 2), note(8, 76, 4), note(12, 72, 4)],
  // bar 2 · F — F5 C5 A4, C5, D5 C5
  [note(0, 77, 4), note(4, 72, 2), note(6, 69, 2), note(8, 72, 4), note(12, 74, 2), note(14, 72, 2)],
  // bar 3 · G — B4 D5 G5 D5
  [note(0, 71, 4), note(4, 74, 4), note(8, 79, 4), note(12, 74, 4)],
  // bar 4 · G — G5 E5 D5 E5 D5, then the fill takes over (s12–15 silent)
  [note(0, 79, 2), note(2, 76, 2), note(4, 74, 2), note(6, 76, 2), note(8, 74, 4)],
];

/** Tag bass: spacious half notes with a 5th/octave pickup into the next bar. */
const bassTag = (root: number): NoteEvent[] => [
  note(0, root, 8), note(8, root, 4), note(12, root + 7, 2), note(14, root + 12, 2),
];

/** Full A-section bar: driving 8th bass, quiet arp undercurrent, off-beat
 *  stabs, standard kit (kick 1+3, snare 2+4, hats 8ths with off-beat accents). */
const aBar = (chord: ChordName, melody: NoteEvent[], kickPush = false): BarPatterns => ({
  bass: bassEighths(BASS_ROOTS[chord]),
  lead: melody,
  arp: arpFigure(ARP_TONES[chord], 0.3),
  chords: stabs(STAB_VOICES[chord], 0.65),
  kick: kickPush ? [kick(0), kick(8), kick(14)] : [kick(0), kick(8)],
  snare: backbeat(0.85),
  hat: hats8(0.6, 0.35),
});

/** B-section bar: bounce bass, sustained pad, softer kit. */
const bBar = (chord: ChordName, melody: NoteEvent[]): BarPatterns => ({
  bass: bassBounce(BASS_ROOTS[chord]),
  lead: melody,
  chords: pad(PAD_VOICES[chord], 0.5),
  kick: [kick(0), kick(8)],
  snare: backbeat(0.7),
  hat: hats8(0.5, 0.28),
});

/** Sparse intro bar: rotating arp + off-beat hats only. The last bar builds
 *  with 16th hats and a rising snare roll into the A section. */
const introBar = (chord: ChordName, isLast: boolean): BarPatterns => {
  const hatPattern: NoteEvent[] = isLast
    ? [
        hat(2, 0.5), hat(6, 0.5),
        ...Array.from({ length: 8 }, (_, i) => hat(8 + i, 0.35 + i * 0.05)),
      ]
    : [hat(2, 0.5), hat(6, 0.5), hat(10, 0.5), hat(14, 0.5)];
  return {
    arp: arpFigure(ARP_TONES[chord], 0.7),
    hat: hatPattern,
    snare: isLast ? rollUp(8, 15, 0.4, 0.95) : undefined,
  };
};

const THEME86: SongData = {
  id: 'theme86',
  title: 'O//86 Theme',
  bpm: 132,
  stepsPerBar: STEPS_PER_BAR,
  loopFrom: 0, // the tag loops seamlessly back to the sparse intro
  sections: [
    {
      name: 'intro',
      bars: [
        introBar('Am', false),
        introBar('F', false),
        introBar('C', false),
        introBar('G', true), // snare roll + 16th hats build into A
      ],
    },
    {
      name: 'A',
      bars: [
        aBar('Am', A_MELODY[0]),
        aBar('F', A_MELODY[1]),
        aBar('C', A_MELODY[2]),
        aBar('G', A_MELODY[3], true), // kick push on the "and" of 4
        aBar('Am', A_MELODY[4]),
        aBar('F', A_MELODY[5]),
        aBar('C', A_MELODY[6]),
        {
          // bar 8: light snare push (14, 15) into the bridge
          ...aBar('G', A_MELODY[7]),
          snare: [snare(4, 0.85), snare(12, 0.85), snare(14, 0.6), snare(15, 0.85)],
        },
      ],
    },
    {
      name: 'B',
      pad: true, // sustained pads instead of stabs for the whole bridge
      bars: [
        bBar('C', B_MELODY[0]),
        bBar('G', B_MELODY[1]),
        bBar('Am', B_MELODY[2]),
        bBar('F', B_MELODY[3]),
        bBar('C', B_MELODY[4]),
        bBar('G', B_MELODY[5]),
        bBar('F', B_MELODY[6]),
        {
          // bar 8: fill into A' (kick stays steady under the melody run)
          ...bBar('G', B_MELODY[7]),
          snare: [snare(4, 0.8), snare(12, 0.8), snare(14, 0.7), snare(15, 1)],
          hat: [hat(0, 0.35), hat(2, 0.5), hat(4, 0.35), hat(6, 0.5), hat(8, 0.35), hat(10, 0.5), hat(12, 0.35), hat(14, 0.6, 2)],
        },
      ],
    },
    {
      name: "A'",
      bars: [
        // bars 1–4: the hook as-is, slightly louder arp, extra kick pushes
        { ...aBar('Am', A_MELODY[0]), arp: arpFigure(ARP_TONES.Am, 0.35), chords: stabs(STAB_VOICES.Am, 0.75) },
        { ...aBar('F', A_MELODY[1]), arp: arpFigure(ARP_TONES.F, 0.35), chords: stabs(STAB_VOICES.F, 0.75), kick: [kick(0), kick(8), kick(11)] },
        { ...aBar('C', A_MELODY[2]), arp: arpFigure(ARP_TONES.C, 0.35), chords: stabs(STAB_VOICES.C, 0.75) },
        { ...aBar('G', A_MELODY[3]), arp: arpFigure(ARP_TONES.G, 0.35), chords: stabs(STAB_VOICES.G, 0.75), kick: [kick(0), kick(8), kick(14)] },
        // bars 5–8: counterline replaces the arp, hats go to 16ths
        { ...aBar('Am', A_MELODY[4]), arp: COUNTER_BARS[0], hat: hats16(0.55, 0.3), chords: stabs(STAB_VOICES.Am, 0.75) },
        { ...aBar('F', A_MELODY[5]), arp: COUNTER_BARS[1], hat: hats16(0.55, 0.3), chords: stabs(STAB_VOICES.F, 0.75), kick: [kick(0), kick(8), kick(11)] },
        { ...aBar('C', A_MELODY[6]), arp: COUNTER_BARS[2], hat: hats16(0.55, 0.3), chords: stabs(STAB_VOICES.C, 0.75) },
        {
          // bar 8: bigger fill into the tag
          ...aBar('G', A_MELODY[7]),
          arp: COUNTER_BARS[3],
          hat: hats16(0.55, 0.3),
          chords: stabs(STAB_VOICES.G, 0.75),
          snare: [snare(4, 0.9), snare(12, 0.9), snare(13, 0.7), snare(14, 0.85), snare(15, 1)],
        },
      ],
    },
    {
      name: 'tag',
      bars: [
        {
          bass: bassTag(BASS_ROOTS.Am),
          lead: TAG_MELODY[0],
          chords: chordHits(STAB_VOICES.Am, 0.8),
          kick: [kick(0), kick(8)],
          snare: backbeat(0.9),
          hat: hats8(0.65, 0.4),
        },
        {
          bass: bassTag(BASS_ROOTS.F),
          lead: TAG_MELODY[1],
          chords: chordHits(STAB_VOICES.F, 0.8),
          kick: [kick(0), kick(8)],
          snare: backbeat(0.9),
          hat: hats8(0.65, 0.4),
        },
        {
          bass: bassTag(BASS_ROOTS.G),
          lead: TAG_MELODY[2],
          chords: chordHits(STAB_VOICES.G, 0.8),
          kick: [kick(0), kick(8), kick(14)],
          snare: backbeat(0.9),
          hat: hats8(0.65, 0.4),
        },
        {
          // final bar: fill + extra downbeat-ish hit, then loop to the intro
          bass: bassTag(BASS_ROOTS.G),
          lead: TAG_MELODY[3],
          chords: [...chordHits(STAB_VOICES.G, 0.8), ...STAB_VOICES.G.map((p) => note(12, p, 2, 0.7))],
          kick: [kick(0), kick(8), kick(12)],
          snare: rollUp(8, 15, 0.45, 1),
          hat: hats16(0.6, 0.35),
        },
      ],
    },
  ],
};

// --- MSS: "Magical Sound Shower" (OutRun, Sega Master System) ----------------
//
// Faithful chiptune cover transcribed note-for-note from the SMS MIDI
// arrangement (composed by Hiroshi Miyauchi, sequenced by Joco "Johnnyz"
// Buaes). All arrangement data lives in mss-data.ts — its header documents
// the channel mapping (T1 melody + T3 hook/harmony → lead, T2 16th arp →
// arp, T4 G#-D bass ostinato → bass), the synthesized chip kit (the source
// has no drum track), and the quantization rules. Here we only bind it to
// the song frame: 150 BPM (the source tempo), 179 bars, looping from the top.

const MSS: SongData = {
  id: 'mss',
  title: 'Magical Sound Shower',
  bpm: 150,
  stepsPerBar: STEPS_PER_BAR,
  loopFrom: 0,
  sections: MSS_SECTIONS,
};

/** Song registry: id → data. Add new songs here (and to SongId + SONG_IDS). */
export const SONGS: Record<SongId, SongData> = {
  theme86: THEME86,
  mss: MSS,
  // S26g1: the operator asked for "a variety of proper chiptunes, defaulting
  // to the outrun theme" — theme86 (the O//86 theme) stays the default pick;
  // these two widen the bed.
  neonPulse: NEON_PULSE,
  coastCruise: COAST_CRUISE,
};

/** Ordered song list for UI cycling (song picker row, hotkey, save storage). */
export const SONG_IDS: readonly SongId[] =
  ['theme86', 'mss', 'neonPulse', 'coastCruise'];
