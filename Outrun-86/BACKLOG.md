# OUTRUN // 86 — post-launch backlog

Filed Week 12 (TDD §7 W12 DoD: "post-launch backlog filed"). Order is
priority, not chronology.

1. **Public deploy** — static host for `dist/` + one small WS box running
   `server/server.mjs`. **Blocked on operator:** needs a host + credentials.
   Local stand-ins proven: `vite preview` (:4173) served the production build
   clean, relay smoke-passed on :8787.
2. **Hero-car GLB swap + credits/attribution screen (W13)** — BlendSwap
   pipeline (Draco + KTX2) into `public/models/` with provenance in
   `public/manifest.json`; every non-original asset must show its
   uploader-declared license in-game (TDD risk §4). Budget headroom open:
   payload audits at 5.0 MB of the 25 MB first-load budget.
3. **Sixth procedural track (W13)** — own mood/prop set, title-screen slot,
   championship eligibility decision (5-event season stays as-is or extends).
4. **Touch controls + PWA install (W14)** — on-screen steer/throttle pads,
   manifest + icons, install prompt; re-run the draw-call audit with the pads
   on (HUD-only DOM, no new draw calls expected).
5. **GPU/60 FPS re-measure on target hardware** — this dev box renders through
   software GL: the `EXT_disjoint_timer_query_webgl2` readout quantises to
   2.25 ms (budget ≤ 8) and the frame period is pinned by the environment's
   rAF cap. Re-capture on the mid-range laptop before launch.
6. **Linktest (c) on uncapped hardware** — the continuity check failed once
   under this environment's timer throttling (delayed-link re-emits cluster
   into micro-spans); a span guard in `server/linktest.mjs` now holds across
   them (PASS, max jump 0.700 m of the 1.0 m budget). Re-run on a clean
   machine to confirm the guard was sufficient, not necessary.
7. **Chiptune ear-check** — sequencer typechecks, builds and ducking is
   wired, but nothing in this environment can verify it by ear; spot-check
   pulse/triangle/noise balance and the −8 dB duck on real speakers.
8. **MP relay scale** — single-node relay with per-room roster; reconnect is
   verified (Week 14: kill→restart rejoin in 2359 ms, SOAK.md) but multi-room
   load and long-session stability remain untested at scale.
9. **Phone device pass (Week 14 follow-up)** — touch pads are verified with
   synthetic pointer events + coarse-pointer detection; run one real-device
   pass (portrait/landscape safe areas, multi-touch steer+gas, PWA install
   prompt on Android/iOS) before public launch.
