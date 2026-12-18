// songs-extra.ts — S26g1: two new arrangements for the chiptune registry
// (operator S26+ list: "music (a variety of proper chiptunes, defaulting to
// the outrun theme ...)"). Pure data, same contract as songs.ts's THEME86 /
// mss: SongData in, renderer out — chiptune.ts needs no changes.
//
// The registries live in songs.ts (SONGS / SONG_IDS / SongId); this module
// only carries the arrangement data + its own minimal authoring helpers so
// it stays a leaf (songs.ts imports THESE, never the other way round).
//
//   neonPulse   — 118 BPM synthwave: half-time intro pads, a relentless
//                 8th bass A section with a two-phrase hook, a pad bridge
//                 and a chord-hit tag. The "night freeway" track.
//   coastCruise — 126 BPM breeze: bounce bass, brighter C-major-leaning
//                 melody, 16th hats, four-bar pad bridge. The "bayshore at
//                 golden hour" track.

import type { NoteEvent, SongData } from './songs';

/** The extra registry ids. They join songs.ts's SongId union when the module
 *  is registered there (S26g1 unfreeze); until then this local union keeps the
 *  two arrangements self-contained — and once SongId widens to include them,
 *  ExtraSongData is assignment-compatible with SongData by construction. */
export type ExtraSongId = 'neonPulse' | 'coastCruise';
export type ExtraSongData = Omit<SongData, 'id'> & { id: ExtraSongId };

// --- minimal authoring helpers (mirrors of songs.ts's private builders) -----

const note = (step: number, pitch: number, dur: number, vel = 1): NoteEvent =>
  ({ step, pitch, dur, vel });

const kick = (step: number, vel = 1): NoteEvent => ({ step, pitch: 0, dur: 1, vel });
const snare = (step: number, vel = 0.85, dur = 1): NoteEvent => ({ step, pitch: 0, dur, vel });
const hat = (step: number, vel = 0.5, dur = 1): NoteEvent => ({ step, pitch: 0, dur, vel });

/** Driving 8th-note bass with the octave pop on the last 8th. */
const bass8 = (root: number): NoteEvent[] => [
  note(0, root, 2), note(2, root, 2), note(4, root, 2), note(6, root, 2),
  note(8, root, 2), note(10, root, 2), note(12, root, 2), note(14, root + 12, 2),
];

/** Laid-back root/fifth bounce with an octave pop. */
const bassBounce = (root: number): NoteEvent[] => [
  note(0, root, 3), note(4, root + 7, 2), note(6, root, 2),
  note(8, root, 3), note(12, root + 7, 2), note(14, root + 12, 2),
];

const ARP_FIGURE = [0, 1, 2, 3, 1, 2, 3, 0, 2, 3, 0, 1, 3, 0, 1, 2];
const arpFigure = (tones: number[], vel: number): NoteEvent[] =>
  ARP_FIGURE.map((idx, s) => note(s, tones[idx], 1, vel));

const stabs = (voicing: number[], vel = 0.65): NoteEvent[] =>
  [2, 6, 10, 14].flatMap((s) => voicing.map((p) => note(s, p, 1, vel)));

const chordHits = (voicing: number[], vel = 0.8): NoteEvent[] =>
  [0, 8].flatMap((s) => voicing.map((p) => note(s, p, 2, vel)));

const padVoicing = (voicing: number[], vel = 0.5): NoteEvent[] =>
  voicing.map((p) => note(0, p, 16, vel));

const backbeat = (vel = 0.85): NoteEvent[] => [snare(4, vel), snare(12, vel)];

const hats8 = (accent = 0.6, plain = 0.35): NoteEvent[] =>
  [0, 2, 4, 6, 8, 10, 12, 14].map((s) => hat(s, s % 4 === 2 ? accent : plain));

const hats16 = (accent = 0.55, plain = 0.3): NoteEvent[] =>
  Array.from({ length: 16 }, (_, s) => hat(s, s % 4 === 2 ? accent : plain));

const rollUp = (from: number, to: number, v0: number, v1: number): NoteEvent[] => {
  const out: NoteEvent[] = [];
  const span = to - from;
  for (let s = from; s <= to; s++) {
    const f = span > 0 ? (s - from) / span : 0;
    out.push(snare(s, v0 + (v1 - v0) * f));
  }
  return out;
};

// --- harmony tables (same A-minor/C-major family the registry speaks) -------

const ROOTS = { Am: 45, F: 41, C: 36, G: 43 } as const;
type ChordKey = keyof typeof ROOTS;
const ARP_TONES: Record<ChordKey, number[]> = {
  Am: [69, 72, 76, 81], F: [65, 69, 72, 77], C: [72, 76, 79, 84], G: [67, 71, 74, 79],
};
const STAB_VOICES: Record<ChordKey, number[]> = {
  Am: [64, 69, 72], F: [60, 65, 69], C: [64, 67, 72], G: [62, 67, 71],
};
const PAD_VOICES: Record<ChordKey, number[]> = {
  Am: [57, 60, 64], F: [57, 60, 65], C: [60, 64, 67], G: [59, 62, 67],
};

// ── NEON PULSE — 118 BPM synthwave, 20 bars ─────────────────────────────────
//
//   intro 4 bars  Am F C G    half-time: sustained pads + quiet arp, the
//                              kit sleeps (kick on 1 only), bar 4 rolls up
//   A    8 bars  Am F C G ×2  full band: 8th bass + octave pop, two-phrase
//                              hook (bars 1-2 / 3-4, second pass answers an
//                              octave up on the cadence), off-beat stabs,
//                              16th hats, bar 8 fills into the bridge
//   B    4 bars  F G Am Am    pad bridge: bounce bass under sustained pads,
//                              the hook's tail fragments, kick half-time
//   tag  4 bars  Am F G G     downbeat chord hits over hook fragments;
//                              the last bar fills and loops to the intro

const NP_HOOK_A: NoteEvent[] = [
  note(0, 76, 3), note(3, 72, 1), note(4, 74, 2), note(6, 69, 2),
  note(8, 72, 4), note(12, 76, 2), note(14, 74, 2),
];
const NP_HOOK_B: NoteEvent[] = [
  note(0, 72, 3), note(4, 69, 2), note(6, 67, 2), note(8, 69, 6),
];
const NP_ANSWER: NoteEvent[] = [
  note(0, 79, 3), note(3, 76, 1), note(4, 74, 2), note(6, 72, 2),
  note(8, 76, 4), note(12, 81, 2), note(14, 79, 2),
];
const NP_TAIL: NoteEvent[] = [
  note(0, 74, 4), note(4, 72, 4), note(8, 69, 8),
];

export const NEON_PULSE: ExtraSongData = {
  id: 'neonPulse',
  title: 'Neon Pulse',
  bpm: 118,
  stepsPerBar: 16,
  loopFrom: 0,
  sections: [
    {
      name: 'intro',
      pad: true,
      bars: [
        {
          chords: padVoicing(PAD_VOICES.Am, 0.42), arp: arpFigure(ARP_TONES.Am, 0.3),
          kick: [kick(0)], hat: hats8(0.4, 0.2),
        },
        {
          chords: padVoicing(PAD_VOICES.F, 0.42), arp: arpFigure(ARP_TONES.F, 0.3),
          kick: [kick(0)], hat: hats8(0.4, 0.2),
        },
        {
          chords: padVoicing(PAD_VOICES.C, 0.42), arp: arpFigure(ARP_TONES.C, 0.3),
          kick: [kick(0)], hat: hats8(0.4, 0.2),
        },
        {
          chords: padVoicing(PAD_VOICES.G, 0.45), arp: arpFigure(ARP_TONES.G, 0.34),
          kick: [kick(0)], snare: rollUp(10, 15, 0.3, 0.75), hat: hats8(0.45, 0.25),
        },
      ],
    },
    {
      name: 'A',
      bars: [
        {
          bass: bass8(ROOTS.Am), lead: NP_HOOK_A, arp: arpFigure(ARP_TONES.Am, 0.22),
          chords: stabs(STAB_VOICES.Am), kick: [kick(0), kick(8), kick(10)],
          snare: backbeat(), hat: hats16(),
        },
        {
          bass: bass8(ROOTS.F), lead: NP_HOOK_B, arp: arpFigure(ARP_TONES.F, 0.22),
          chords: stabs(STAB_VOICES.F), kick: [kick(0), kick(8), kick(10)],
          snare: backbeat(), hat: hats16(),
        },
        {
          bass: bass8(ROOTS.C), lead: NP_HOOK_A, arp: arpFigure(ARP_TONES.C, 0.22),
          chords: stabs(STAB_VOICES.C), kick: [kick(0), kick(8), kick(10)],
          snare: backbeat(), hat: hats16(),
        },
        {
          bass: bass8(ROOTS.G), lead: NP_HOOK_B, arp: arpFigure(ARP_TONES.G, 0.22),
          chords: stabs(STAB_VOICES.G), kick: [kick(0), kick(8), kick(10)],
          snare: backbeat(), hat: hats16(),
        },
        {
          bass: bass8(ROOTS.Am), lead: NP_ANSWER, arp: arpFigure(ARP_TONES.Am, 0.24),
          chords: stabs(STAB_VOICES.Am, 0.7), kick: [kick(0), kick(8), kick(10)],
          snare: backbeat(), hat: hats16(),
        },
        {
          bass: bass8(ROOTS.F), lead: NP_HOOK_B, arp: arpFigure(ARP_TONES.F, 0.24),
          chords: stabs(STAB_VOICES.F, 0.7), kick: [kick(0), kick(8), kick(10)],
          snare: backbeat(), hat: hats16(),
        },
        {
          bass: bass8(ROOTS.C), lead: NP_ANSWER, arp: arpFigure(ARP_TONES.C, 0.24),
          chords: stabs(STAB_VOICES.C, 0.7), kick: [kick(0), kick(8), kick(10)],
          snare: backbeat(), hat: hats16(),
        },
        {
          bass: bass8(ROOTS.G), lead: NP_HOOK_A.slice(0, 5), arp: arpFigure(ARP_TONES.G, 0.24),
          chords: stabs(STAB_VOICES.G, 0.7), kick: [kick(0), kick(8), kick(10)],
          snare: rollUp(8, 15, 0.4, 0.85), hat: hats16(),
        },
      ],
    },
    {
      name: 'B',
      pad: true,
      bars: [
        {
          bass: bassBounce(ROOTS.F), lead: NP_TAIL, chords: padVoicing(PAD_VOICES.F, 0.5),
          kick: [kick(0)], snare: [snare(8, 0.6)], hat: hats8(0.4, 0.22),
        },
        {
          bass: bassBounce(ROOTS.G), lead: NP_TAIL.slice(2), chords: padVoicing(PAD_VOICES.G, 0.5),
          kick: [kick(0)], snare: [snare(8, 0.6)], hat: hats8(0.4, 0.22),
        },
        {
          bass: bassBounce(ROOTS.Am), lead: NP_HOOK_B, chords: padVoicing(PAD_VOICES.Am, 0.5),
          kick: [kick(0), kick(8)], snare: backbeat(0.55), hat: hats8(0.45, 0.25),
        },
        {
          bass: bassBounce(ROOTS.Am), lead: NP_HOOK_A.slice(0, 4), arp: arpFigure(ARP_TONES.Am, 0.26),
          chords: padVoicing(PAD_VOICES.Am, 0.4), kick: [kick(0), kick(8)],
          snare: rollUp(10, 15, 0.35, 0.8), hat: hats16(0.5, 0.28),
        },
      ],
    },
    {
      name: 'tag',
      bars: [
        {
          bass: bass8(ROOTS.Am), lead: NP_HOOK_A.slice(4), chords: chordHits(STAB_VOICES.Am),
          kick: [kick(0), kick(8)], snare: backbeat(0.8), hat: hats8(0.6, 0.35),
        },
        {
          bass: bass8(ROOTS.F), lead: NP_HOOK_B, chords: chordHits(STAB_VOICES.F),
          kick: [kick(0), kick(8)], snare: backbeat(0.8), hat: hats8(0.6, 0.35),
        },
        {
          bass: bass8(ROOTS.G), lead: NP_ANSWER.slice(4), chords: chordHits(STAB_VOICES.G),
          kick: [kick(0), kick(8)], snare: backbeat(0.85), hat: hats16(0.55, 0.3),
        },
        {
          bass: bass8(ROOTS.G), lead: NP_HOOK_A.slice(0, 3), chords: chordHits(STAB_VOICES.G, 0.85),
          kick: [kick(0), kick(8)], snare: rollUp(6, 15, 0.4, 0.9), hat: hats16(0.6, 0.32),
        },
      ],
    },
  ],
};

// ── COAST CRUISE — 126 BPM breeze, 20 bars ──────────────────────────────────
//
//   intro 4 bars  C G Am F    arp + 8th hats over a light kit, bar 4 lifts
//   A    8 bars  C G Am F ×2  bounce bass, bright melody (C-major lean),
//                              off-beat stabs, 16th hats with off-beat pops,
//                              bar 8 answers + fills
//   B    4 bars  F C G G      pad bridge, laid-back hook tail
//   tag  4 bars  C G Am F     chord hits + the fill that loops to the intro

const CC_HOOK_A: NoteEvent[] = [
  note(0, 76, 2), note(2, 79, 2), note(4, 77, 3), note(8, 72, 2), note(10, 74, 2),
  note(12, 76, 4),
];
const CC_HOOK_B: NoteEvent[] = [
  note(0, 74, 3), note(4, 72, 2), note(6, 74, 2), note(8, 76, 3), note(12, 79, 2),
  note(14, 81, 2),
];
const CC_TAIL: NoteEvent[] = [
  note(0, 79, 4), note(4, 76, 4), note(8, 72, 8),
];
const CC_LIFT: NoteEvent[] = [
  note(8, 72, 2), note(10, 74, 2), note(12, 76, 2), note(14, 79, 2),
];

export const COAST_CRUISE: ExtraSongData = {
  id: 'coastCruise',
  title: 'Coast Cruise',
  bpm: 126,
  stepsPerBar: 16,
  loopFrom: 0,
  sections: [
    {
      name: 'intro',
      bars: [
        {
          arp: arpFigure(ARP_TONES.C, 0.32), kick: [kick(0)], hat: hats8(0.5, 0.3),
        },
        {
          arp: arpFigure(ARP_TONES.G, 0.32), kick: [kick(0)], hat: hats8(0.5, 0.3),
        },
        {
          arp: arpFigure(ARP_TONES.Am, 0.34), kick: [kick(0), kick(8)],
          snare: [snare(12, 0.5)], hat: hats8(0.55, 0.32),
        },
        {
          arp: arpFigure(ARP_TONES.F, 0.36), lead: CC_LIFT, kick: [kick(0), kick(8)],
          snare: rollUp(10, 15, 0.3, 0.7), hat: hats8(0.6, 0.35),
        },
      ],
    },
    {
      name: 'A',
      bars: [
        {
          bass: bassBounce(ROOTS.C), lead: CC_HOOK_A, arp: arpFigure(ARP_TONES.C, 0.2),
          chords: stabs(STAB_VOICES.C), kick: [kick(0), kick(6), kick(8)],
          snare: backbeat(), hat: hats16(0.58, 0.3),
        },
        {
          bass: bassBounce(ROOTS.G), lead: CC_HOOK_B, arp: arpFigure(ARP_TONES.G, 0.2),
          chords: stabs(STAB_VOICES.G), kick: [kick(0), kick(6), kick(8)],
          snare: backbeat(), hat: hats16(0.58, 0.3),
        },
        {
          bass: bassBounce(ROOTS.Am), lead: CC_HOOK_A, arp: arpFigure(ARP_TONES.Am, 0.2),
          chords: stabs(STAB_VOICES.Am), kick: [kick(0), kick(6), kick(8)],
          snare: backbeat(), hat: hats16(0.58, 0.3),
        },
        {
          bass: bassBounce(ROOTS.F), lead: CC_HOOK_B, arp: arpFigure(ARP_TONES.F, 0.2),
          chords: stabs(STAB_VOICES.F), kick: [kick(0), kick(6), kick(8)],
          snare: backbeat(), hat: hats16(0.58, 0.3),
        },
        {
          bass: bassBounce(ROOTS.C), lead: CC_HOOK_B, arp: arpFigure(ARP_TONES.C, 0.22),
          chords: stabs(STAB_VOICES.C, 0.7), kick: [kick(0), kick(6), kick(8)],
          snare: backbeat(), hat: hats16(0.6, 0.32),
        },
        {
          bass: bassBounce(ROOTS.G), lead: CC_HOOK_A.slice(0, 5), arp: arpFigure(ARP_TONES.G, 0.22),
          chords: stabs(STAB_VOICES.G, 0.7), kick: [kick(0), kick(6), kick(8)],
          snare: backbeat(), hat: hats16(0.6, 0.32),
        },
        {
          bass: bassBounce(ROOTS.Am), lead: CC_HOOK_B, arp: arpFigure(ARP_TONES.Am, 0.22),
          chords: stabs(STAB_VOICES.Am, 0.7), kick: [kick(0), kick(6), kick(8)],
          snare: backbeat(), hat: hats16(0.6, 0.32),
        },
        {
          bass: bassBounce(ROOTS.F), lead: CC_LIFT, arp: arpFigure(ARP_TONES.F, 0.24),
          chords: stabs(STAB_VOICES.F, 0.72), kick: [kick(0), kick(6), kick(8)],
          snare: rollUp(8, 15, 0.4, 0.85), hat: hats16(0.62, 0.34),
        },
      ],
    },
    {
      name: 'B',
      pad: true,
      bars: [
        {
          bass: bassBounce(ROOTS.F), chords: padVoicing(PAD_VOICES.F, 0.5),
          lead: CC_TAIL, kick: [kick(0)], hat: hats8(0.42, 0.24),
        },
        {
          bass: bassBounce(ROOTS.C), chords: padVoicing(PAD_VOICES.C, 0.5),
          lead: CC_TAIL.slice(2), kick: [kick(0)], hat: hats8(0.42, 0.24),
        },
        {
          bass: bassBounce(ROOTS.G), chords: padVoicing(PAD_VOICES.G, 0.48),
          lead: CC_HOOK_A.slice(0, 4), kick: [kick(0), kick(8)],
          snare: [snare(8, 0.55)], hat: hats8(0.45, 0.26),
        },
        {
          bass: bassBounce(ROOTS.G), chords: padVoicing(PAD_VOICES.G, 0.45),
          arp: arpFigure(ARP_TONES.G, 0.26), kick: [kick(0), kick(8)],
          snare: rollUp(10, 15, 0.35, 0.8), hat: hats16(0.5, 0.28),
        },
      ],
    },
    {
      name: 'tag',
      bars: [
        {
          bass: bass8(ROOTS.C), lead: CC_HOOK_A.slice(2), chords: chordHits(STAB_VOICES.C),
          kick: [kick(0), kick(8)], snare: backbeat(0.8), hat: hats8(0.6, 0.35),
        },
        {
          bass: bass8(ROOTS.G), lead: CC_HOOK_B, chords: chordHits(STAB_VOICES.G),
          kick: [kick(0), kick(8)], snare: backbeat(0.8), hat: hats8(0.6, 0.35),
        },
        {
          bass: bass8(ROOTS.Am), lead: CC_HOOK_A.slice(4), chords: chordHits(STAB_VOICES.Am),
          kick: [kick(0), kick(8)], snare: backbeat(0.85), hat: hats16(0.55, 0.3),
        },
        {
          bass: bass8(ROOTS.F), lead: CC_LIFT, chords: chordHits(STAB_VOICES.F, 0.85),
          kick: [kick(0), kick(8)], snare: rollUp(6, 15, 0.4, 0.9), hat: hats16(0.6, 0.32),
        },
      ],
    },
  ],
};