# OUTRUN // 86 — post-launch backlog

Filed Week 12 (TDD §7 W12 DoD: "post-launch backlog filed"). Order is
priority, not chronology. Items 1, 3 and 4 are **done**; they stay in place
(other docs cite their numbers).

1. **Public deploy** — ✅ **DONE** (2026-12-11): GitHub Pages serves the repo
   branch-based — no CI needed; `dist/` is committed and the hub card links
   `Outrun-86/dist/index.html` directly. Live and verified endpoint-by-
   endpoint + in-browser: https://morbobon.github.io/WebVibes/ (LAUNCH_
   CHECKLIST.md · "Live deploy verification"). Single build everywhere:
   multiplayer auto-disables on this static host (client relay probe).
   Full-MP hosting is staged — `cloudflare` workflow + Durable Object relay
   at `/ws` (dosmoke PASS against node relay and DO) — pending operator
   secrets (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`) + Actions
   credits.
2. **Hero-car GLB swap + credits/attribution screen (W13)** — BlendSwap
   pipeline (Draco + KTX2) into `public/models/` with provenance in
   `public/manifest.json`; every non-original asset must show its
   uploader-declared license in-game (TDD risk §4). Budget headroom open:
   payload audits at 5.0 MB of the 25 MB first-load budget.
3. **Sixth procedural track (W13)** — ✅ **DONE** (commit 7777c09): Desert
   Highway — noon dome mood, sand vertex palette, saguaro/red-rock/brush
   instanced scatter, asphalt→sand shoulders; title-screen slot; standalone
   stage — the championship season stays the classic five events so saved
   seasons keep their round indices.
4. **Touch controls + PWA install (W14)** — ✅ **DONE** (commit bb94a28):
   steer/GAS/BRK/HB/RST/⏸ pads + drag shift row injecting the keyboard
   action set (coarse-pointer detect + `?touch=1`); web manifest, generated
   synthwave icons, service-worker shell precache (prod-only registration),
   offline play verified (SW scope correct at origin root and under the
   Pages subpath). Pads are HUD-only DOM — draw-call audit unchanged.
   Real-device pass still open (#9).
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
10. **Residual on-ribbon chord jolts (phase 2)** — mountains follow-cruise
    still logs ~6 single-frame vertical jolts/run at 1.2-1.9 g (peak
    18.6 m/s², y 0.5-1.1 m — suspension compression, no flight; chunk
    offsets scattered, position-locked to the 2 m ribbon chords on banked
    transitions). The ±8 curvature filter removed the repeatable clusters;
    killing the remainder means denser ribbon sampling (sampleSpacing 2 →
    1.5, payload cost) or a suspension/anti-roll retune (phase-2 DoD item
    3, judged unnecessary at current numbers). Revisit if player feedback
    calls the ride harsh.
11. **Lab sweep past the drag strip end** — the open-loop sweep sine leaves
    the 12 m ribbon at 45 m/s (geometric, communicated limit) and keeps
    driving past the 450 m strip end into the void beyond the last chunk
    (free-fall + reset; pre-existing, phase-1/3 runs fell too — they
    recorded cap/β/roll only). Not a gameplay bug (drag mode ends the race
    at the strip); lab hygiene: clamp sweep dur on drag or extend the
    terrain/chunk tail so off-world runs reset at the boundary instead of
    falling.
12. **Surface visual differentiation** — ✅ **DONE** (2026-12-12, phase 5):
    phase 3's tints multiplied over the dark asphalt base, so snow/ice/dirt
    read as asphalt; phase 5 replaced them with per-surface BASE colours in
    the procedural strip (snow packed + light speckle, ice blue + gloss
    roughness 0.3, dirt/gravel warm, wet darker), cached per surface.
    Screenshots: nordic snow spawn + glossy ice lake, highland dirt, city
    wet. Physics side was done in phase 3 (SOAK.md "Phase 3").
13. **Closed-loop circuits** — ✅ **CONFIRMED + IN FLIGHT (phase 18,
    2026-12-12)**: operator re-issued as "ALL tracks should be closed" — the
    lap-circuit reading wins over the phase-7 horizon reading. Sweep is being
    executed under phase 18: `closed` flag per TrackDef, closed CatmullRom +
    modulo wrap sweep (spine sampling, banking neighbours, nearestIndex/
    poseAt, buildRoadChunk + the per-chunk builders, ChunkRing window,
    rivals/traffic/police arc clamps), lap plumbing already existing in
    race.ts (`spineIsClosed`, `LAP_CONFIG`, wrap detection). Per-track seam
    surgery as costed below (naive closure hairpins: nordic 145°, highland
    150°, desert 141°); lands together with the wider 4-lane roads and
    opposing traffic. Evidence: SOAK.md "Phase 18".
14. **Motion blur + TAA revisit (TDD rev 2.2 pillars)** — former permanent
    "Explicitly NOT doing" cuts; the AAA-PC re-position makes both candidates
    for the racing look. Revisit triggers: vertical slice passes the operator
    screenshot gate AND a measured cost spike on target-laptop hardware (#5)
    shows headroom. Motion blur needs a velocity pass or per-object velocity
    encoding (post chain is ~10 calls; GPU p50 2.25 ms on this dev box is
    software-GL quantised — re-measure first); TAA needs jittered projection +
    a history buffer across frames and interacts with the dynamic-resolution
    controller. Neither is adopted without a spike.
15. **Rural pine albedo lift (phase 21 follow-up)** — the phase-21 nature
    audit found no `0x000000` in the world props files, but `props.ts`
    pineMat sits at #1d3323 (lum ≈12 %): readable as near-black under the
    low-sun moods, which undercuts the lifted highland palette and the
    L-system conifer read. One-line albedo lift + re-shoot the nordic/
    mountains moods when a palette batch is open; no geometry or draw cost.
16. **Shoulder apron + tree-line band reads flat/unlit at raking light**
    (operator crop 2026-12-14, dusk dome mood): the terrain shoulder between
    the ribbon edge and the tree line reads as one flat bright wedge —
    (a) the corridor flatten keeps the apron dead-flat at road height and
    its family tint is much brighter than the round-7 darkened asphalt, so
    the ribbon seam is a hard straight bright/dark cut; macroPatch (±20%,
    12-120 m) and famDet detail go sub-pixel at distance, so the wedge
    reads as uniform paint; (b) the tree line silhouettes (near-black
    conifer/canopy albedo, backlog #15, backlit against the blown horizon)
    with no ambient lift; (c) the horizon haze band washes the tree line
    into white. Fix direction: blend/berm the ribbon→terrain seam, a
    distance-aware detail boost (or screen-space noise) on the apron,
    vegetation albedo/ambient lift with #15, taper the haze band start.
