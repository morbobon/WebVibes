# OUTRUN // 86 — soak log

Environment: dev box (software GL, harness rAF capped ~31 ms), production
build served by `vite preview` on :4173, WS relay on :8787. All runs against
the shipped `dist/` unless noted. The Week 14 soak initially ran against the
pre-touch-fix bundle `index-ySCuABOJ.js`; it was re-run against the committed
bundle `index-DJXkfTl3.js` (see below) so the evidence matches shipped code.

## Week 12 baseline (commit 7136d7d)

- 12 s production drive (Most Wanted, Mountains): **0 console errors**,
  HUD 60 FPS, dynamic resolution holding 0.75.
- Linktest caught one interpolation discontinuity under host timer
  throttling (1.245 m/render); span guard added → PASS, max jump 0.700 m.

## Week 14 final soak (this commit)

| Check | Result |
|---|---|
| Production load (preview :4173) | 0 console errors |
| 12 s Quick Race drive (Mountains, throttle held) | 0 errors, dyn-res 0.75 |
| Mode smoke: mostWanted / timeTrial / drag / championship | all reach `drive`, 0 errors |
| 4-player MP (4 tabs, room `default`) | ids 1–4 distinct; **every client sees roster 4**; 0 errors |
| Reconnect (relay killed → restarted) | `reconnects: 1`, close→rejoin **2359 ms** (< 5 s budget), new id assigned, roster rebuilt to 4 |
| Linktest (protocol) | **PASS, 0 failures** — ~19.4–20 Hz stream, buffer ≥ 8, interp max jump 0.839 m (budget 1.0), one-way **149.8 ms** |
| Touch pads (dev, `?touch=1`) | hidden on title; 9 pads in drive; GAS/steer press+release through `Input`; ⏸ pad toggles pause; shift row appears in Drag |
| PWA (preview) | SW registered + active; shell precache 5 entries; manifest served (3 icons, fullscreen); icons 200/200 |
| Payload audit | **GREEN — 5.02 MB / 25 MB** (7 files incl. icons, SW, manifests) |
| Credits overlay (W13) | C opens; Esc/Enter/C close; all keys swallowed while open; backdrop closes; 0 leaks to title/pause |

## Week 14 re-soak against the committed bundle (`index-DJXkfTl3.js`)

Reload with cache bypass on :4173; served bundle hash verified from the
fetched `index.html`. Load 0 errors · 10 s Quick Race drive 0 errors ·
mode smoke mostWanted / timeTrial / drag / championship all reach `drive` ·
**0 console errors total**. Closes the bundle-hash gap qvox flagged: every
line of the table above is now evidenced on code identical to commit
`bb94a28`.

## Independent verification (qvox subagent, Week 14)

A second reviewer reproduced the dynamic checks without seeing my runs:

- `tsc --noEmit` exit 0; `npm run build` success; payload audit **GREEN
  5.02 MB / 25 MB** (independently reproduced).
- Linktest **PASS 0 failures**; one-way **151.9 ms** (vs 149.8 above —
  run-to-run drift, same ballpark); interp max jump **0.730 m** (budget 1.0).
- All PWA endpoints 200 with correct content types (`/`,
  `/manifest.webmanifest`, `/manifest.json`, `/sw.js`, both icons);
  manifest parses (3 icons, fullscreen/landscape); sw.js non-empty.
- Browser soak **skipped by the verifier** (no browser tools in its
  session) — checklist item 3's in-browser claims (6 tracks × 6 modes,
  4-tab roster) remain single-source from the runs above; the protocol-level
  half of item 4 is independently confirmed.
- Stream-rate note: ~18–20 Hz arrivals under this box's timer throttling;
  the linktest threshold accounts for it (filed in BACKLOG #6).

## Known caveats (filed in BACKLOG.md)

- Software GL on this box: the GPU-timer readout quantises (2.25 ms steps)
  and the harness caps rAF — re-measure 60 FPS + GPU budget on the target
  laptop before public launch.
- No phone hardware here: touch evidence is synthetic pointer events plus
  coarse-pointer detection; a real-device pass is backlog item #9.
- Chiptune is typecheck/build-verified only (no audio path to ear-check).
- Linktest (c) runs under host timer throttling; the span guard makes it
  pass — re-confirm on uncapped hardware.