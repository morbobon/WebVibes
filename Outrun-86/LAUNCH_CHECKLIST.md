# OUTRUN // 86 — launch checklist (TDD §7, evidenced)

Every line maps to committed evidence. Dates are commit dates on `main`.

| # | Checklist item | Evidence | Status |
|---|---|---|---|
| 1 | 60 FPS on target laptop | W10 perf pass (commit 10392d4): GPU post-chain timer p50 **2.25 ms** (budget ≤ 8 ms), instanced fleets inside the draw-call budget, dynamic-res controller + tier table. Caveat: this dev box renders through software GL — re-measure on the target laptop (BACKLOG #5). | ✅ evidenced (dev box), re-measure filed |
| 2 | < 150 MB first load (cap raised 2026-12-14, ×3 in phase 23 for the GLB car fleet) | `tools/payloadAudit.mjs`: **34.30 MB / 150 MB — GREEN** (phase-23 bundle: GLB cars + photo road + shell). PWA service worker precaches the shell → repeat loads work offline. | ✅ |
| 3 | 5 tracks × 5 modes | Shipped content exceeds the bar: **6 tracks × 6 modes**. Title selector cycles all six tracks (W13 browser run); mode smoke — mostWanted, quickRace, timeTrial, drag, championship, multiplayer — every mode reaches `drive` with 0 console errors (SOAK.md). Championship season stays the classic five events. | ✅ |
| 4 | 4-player MP stable at 150 ms simulated latency | Linktest: **PASS 0 failures**, one-way 149.8 ms, interpolation continuous (max jump 0.839 m of 1.0 m budget). In-browser: 4 tabs in room `default`, distinct ids 1–4, **every client sees roster 4** (SOAK.md). | ✅ |
| 5 | Reconnect < 5 s | `MPClient` auto-reconnect (0.5/1/2/4 s backoff, cleared on deliberate close). Measured: relay killed → restarted, client re-joined in **2359 ms**, roster rebuilt to 4 (SOAK.md). | ✅ |
| 6 | Credits / attribution screen | W13 (commit 7777c09): manifest-driven overlay (`public/manifest.json`, TDD risk §4), C key + title link, full input swallow verified (open/close/Escape/Enter/backdrop, 0 leaks). | ✅ |
| 7 | Touch-playable on a phone (W14 DoD) | On-screen pads (steer/GAS/BRK/HB/RST/⏸ + drag shift row) injecting the keyboard action set; verified with synthetic pointer events + coarse-pointer detection + `?touch=1`. Real-device pass filed (BACKLOG #9). | ✅ evidenced, device pass filed |
| 8 | Soak log clean | SOAK.md: 0 console errors across load, drive, all six modes, 4-player MP, reconnect; payload + linktest green. | ✅ |

**Launch gate:** items 1–8 evidenced. The only open hardware dependency is
the target-laptop FPS re-measure (#1) and the phone device pass (#7) — both
filed in BACKLOG.md, neither blocks the static-host deploy itself.

## Live deploy verification (Pages, commit 97fd3ba)

The repo serves branch-based from GitHub Pages with **no CI** (`dist/` is
committed; the hub card links `Outrun-86/dist/index.html` directly). Verified
against production at https://morbobon.github.io/WebVibes/:

- Hub, `Outrun-86/dist/index.html`, the committed bundle `index-DDzC0-Ij.js`,
  `sw.js`, both manifests, icons, screenshot — all **200**.
- **The single-build contract on a real static host**: the client derives
  `wss://morbobon.github.io/ws`, the probe fails against Pages' 404 →
  `mpOnline=false`, MULTIPLAYER cycle-skips, launch is guarded — while
  quickRace still boots to `drive`. Exactly **1** console error: the probe's
  documented benign WS-handshake line (README · Hosting).
- Service worker active with scope `…/WebVibes/Outrun-86/dist/` — the
  subpath-safe PWA works in production.

The full-MP deploy (relay included) is one secret away: add
`CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` as repo secrets and the
`cloudflare` workflow ships the same build with the DO relay live at `/ws`.