import type { RaceResultRow } from '../race/race';

// Week 1 HUD: speed, fps, control hint. Week 5: heat meter + pursuit banner.
// Week 6: race cluster — live position, 3-2-1-GO countdown and a results
// table. The full gauge cluster + C64-palette swap land in Weeks 9–10.
export class Hud {
  private readonly kmh: HTMLElement;
  private readonly fpsEl: HTMLElement;
  private readonly finishEl: HTMLElement;
  private readonly speedEl: HTMLElement;
  private readonly hintEl: HTMLElement;
  private readonly heatEl: HTMLElement;
  private readonly heatPips: HTMLElement[];
  private readonly bannerEl: HTMLElement;
  private readonly raceEl: HTMLElement;
  private readonly posEl: HTMLElement;
  private readonly lapEl: HTMLElement;
  private readonly countdownEl: HTMLElement;
  private readonly resultsEl: HTMLElement;
  private readonly treeEl: HTMLElement;
  private readonly treeLamps: HTMLElement[];
  private readonly treeGo: HTMLElement;
  private readonly dragInfoEl: HTMLElement;
  private readonly splitEl: HTMLElement;
  private readonly radioEl: HTMLElement;
  private readonly editBtnEl: HTMLElement;
  private lastHeat: number | null = null;
  private lastBanner = '';
  private lastPos = '';
  private lastLap = '';
  private lastCountdown = '';
  private lastSplit = '';
  private pixelMode = false; // C64 cluster on: vector speed stays hidden (§3.8)
  private gameplayVisible = false; // driving cluster shown (set by setGameplay)

  /** onRadio: in-car radio widget click → C64 / Synth-mode toggle (§3.8).
   *  onEdit: the EDIT widget next to RADIO (operator 2026-12-16) — mouse
   *  access to the edit state, in and out (F2's click twin). */
  constructor(root: HTMLElement, onRadio?: () => void, onEdit?: () => void) {
    root.innerHTML = `
      <div class="speed" id="speed"><b id="kmh">0</b><small>KM/H</small></div>
      <div class="hint" id="hint">W/S throttle · brake&nbsp;&nbsp;A/D steer&nbsp;&nbsp;SPACE handbrake&nbsp;&nbsp;R reset&nbsp;&nbsp;L livery</div>
      <div class="heat" id="heat"><span>HEAT</span><i></i><i></i><i></i><i></i><i></i></div>
      <div class="raceinfo" id="raceinfo"><b id="pos"></b><span id="race-sub"></span></div>
      <div class="countdown" id="countdown"></div>
      <div class="tree" id="tree"><i></i><i></i><i></i><b></b></div>
      <div class="draginfo" id="draginfo"></div>
      <div class="split" id="split"></div>
      <div class="banner" id="banner"></div>
      <div class="results" id="results"></div>
      <div class="finish" id="finish"></div>
      <div class="fps" id="fps"></div>
      <div class="radio" id="radio" title="C64 / Synth mode (9)">RADIO</div>
      <div class="radio editbtn" id="editbtn" title="Edit mode (F2)">EDIT</div>`;
    this.kmh = root.querySelector('#kmh')!;
    this.fpsEl = root.querySelector('#fps')!;
    this.finishEl = root.querySelector('#finish')!;
    this.speedEl = root.querySelector('#speed')!;
    this.hintEl = root.querySelector('#hint')!;
    this.heatEl = root.querySelector('#heat')!;
    this.heatPips = [...this.heatEl.querySelectorAll('i')] as HTMLElement[];
    this.bannerEl = root.querySelector('#banner')!;
    this.raceEl = root.querySelector('#raceinfo')!;
    this.posEl = root.querySelector('#pos')!;
    this.lapEl = root.querySelector('#race-sub')!;
    this.countdownEl = root.querySelector('#countdown')!;
    this.resultsEl = root.querySelector('#results')!;
    this.treeEl = root.querySelector('#tree')!;
    this.treeLamps = [...this.treeEl.querySelectorAll('i')] as HTMLElement[];
    this.treeGo = this.treeEl.querySelector('b')!;
    this.dragInfoEl = root.querySelector('#draginfo')!;
    this.splitEl = root.querySelector('#split')!;
    this.radioEl = root.querySelector('#radio')!;
    this.radioEl.addEventListener('pointerdown', (e) => {
      e.stopPropagation(); // never double as a start-click
      onRadio?.();
    });
    this.editBtnEl = root.querySelector('#editbtn')!;
    this.editBtnEl.addEventListener('pointerdown', (e) => {
      e.stopPropagation(); // same guard as the radio: not a start/result tap
      onEdit?.();
    });
  }

  /** In-car radio widget (§3.8): lit = Synth mode on. */
  setRadio(on: boolean): void {
    this.radioEl.classList.toggle('on', on);
  }

  /** Edit mode (build S1): the always-on chrome (fps readout + radio widget)
   *  belongs to the gameplay states only — the editor hides it, and the radio
   *  must not stay clickable while invisible (its click writes the save, the
   *  R1-3 hazard). House `.off` pattern; index.html kills its pointer-events. */
  setChrome(visible: boolean): void {
    this.fpsEl.classList.toggle('off', !visible);
    this.radioEl.classList.toggle('off', !visible);
  }

  /** C64 mode: vector gauges swap out for the pixel canvas cluster (§3.8 #2). */
  setPixelGauges(on: boolean): void {
    this.pixelMode = on;
    this.speedEl.classList.toggle('off', on);
    this.hintEl.classList.toggle('off', on || !this.gameplayVisible);
    this.heatEl.classList.toggle('off', on);
    this.raceEl.classList.toggle('off', on);
  }

  /** Title screen hides the driving cluster (§3.7 — the menu is the scene). */
  setGameplay(visible: boolean): void {
    this.gameplayVisible = visible;
    // C64 mode keeps the vector speed + hint hidden even while driving
    // (§3.8 #2: the pixel cluster replaces them; the hint would slide under it).
    this.speedEl.classList.toggle('off', !visible || this.pixelMode);
    this.hintEl.classList.toggle('off', !visible || this.pixelMode);
    if (!visible) {
      this.setHeat(null); this.setRace(null); this.setCountdown(null);
      this.hideResults(); this.setDrag(null); this.setSplit(null); this.setLap(null);
    }
  }

  /**
   * Drag staging tree + gear/RPM cluster (Week 8, TDD §6). null hides it.
   * `ambers` = lit amber lamps (0–3), `green` = go light, `foul` = red jump.
   */
  setDrag(d: { ambers: number; green: boolean; foul: boolean; gear: number; rpm01: number } | null): void {
    this.treeEl.classList.toggle('show', d !== null);
    this.dragInfoEl.classList.toggle('show', d !== null);
    if (!d) return;
    this.treeLamps.forEach((lamp, i) => lamp.classList.toggle('on', i < d.ambers));
    this.treeGo.classList.toggle('on', d.green);
    this.treeEl.classList.toggle('foul', d.foul);
    this.dragInfoEl.innerHTML =
      `<b>GEAR ${d.gear}</b><span class="rpm"><i style="width:${Math.round(d.rpm01 * 100)}%"></i></span>`;
  }

  /** Small time line above the hint: TT splits / best times (Week 8). */
  setSplit(text: string | null): void {
    const t = text ?? '';
    if (t === this.lastSplit) return;
    this.lastSplit = t;
    this.splitEl.textContent = t;
    this.splitEl.classList.toggle('show', t !== '');
  }

  /** Heat meter (§5.2): null hides it; 1–5 light the pips. */
  setHeat(level: number | null): void {
    if (level === this.lastHeat) return;
    this.lastHeat = level;
    this.heatEl.classList.toggle('show', level !== null);
    this.heatPips.forEach((pip, i) => {
      pip.classList.toggle('on', level !== null && i < level);
    });
  }

  /** Race position cluster (§6): null hides it; else "P<pos>/<total>". */
  setRace(pos: number | null, total = 0): void {
    this.raceEl.classList.toggle('show', pos !== null);
    if (pos === null) return;
    const text = `P${pos}` + (total > 1 ? `/${total}` : '');
    if (text !== this.lastPos) { this.lastPos = text; this.posEl.textContent = text; }
  }

  /** Phase 18: lap counter for closed-circuit races ("LAP 1/2") in the
   *  race-info sub-slot; null/'' hides it. Time trial folds laps into its
   *  split line instead (main.ts builds that text). */
  setLap(text: string | null): void {
    const t = text ?? '';
    if (t === this.lastLap) return;
    this.lastLap = t;
    this.lapEl.textContent = t;
  }

  /** 3-2-1-GO countdown; null/'' hides. */
  setCountdown(text: string | null): void {
    const t = text ?? '';
    if (t === this.lastCountdown) return;
    this.lastCountdown = t;
    this.countdownEl.textContent = t;
    this.countdownEl.classList.toggle('show', t !== '');
  }

  /** Pursuit/result banner; '' or null hides. bad = red (bust / DNF). */
  banner(text: string | null, bad = false): void {
    const t = text ?? '';
    if (t === this.lastBanner) return;
    this.lastBanner = t;
    this.bannerEl.textContent = t;
    this.bannerEl.classList.toggle('show', t !== '');
    this.bannerEl.classList.toggle('bad', bad);
  }

  /** Results table (§6): one row per finisher, winner first. */
  showResults(rows: RaceResultRow[]): void {
    const fmt = (t: number | null, gap: number, won: boolean): string => {
      if (won) return fmtTime(t);
      if (t === null) return 'DNF';
      return `+${gap.toFixed(2)}`;
    };
    this.resultsEl.innerHTML = rows.map((r, i) => `
      <div class="res-row${r.isPlayer ? ' you' : ''}${i === 0 ? ' win' : ''}">
        <span class="res-pos">P${r.position}</span>
        <span class="res-name">${r.name}</span>
        <span class="res-time">${fmt(r.time, r.gap, i === 0)}</span>
      </div>`).join('');
    this.resultsEl.classList.add('show');
  }

  hideResults(): void {
    this.resultsEl.classList.remove('show');
    this.resultsEl.innerHTML = '';
  }

  update(speedMs: number, fps: number): void {
    this.kmh.textContent = String(Math.round(Math.abs(speedMs) * 3.6));
    this.fpsEl.textContent = `${Math.round(fps)} FPS · SIM 60 HZ`;
  }

  /** Finish-line flash (point-to-point sprints). */
  finish(): void {
    this.finishEl.textContent = 'FINISH';
    this.finishEl.classList.add('show');
    setTimeout(() => this.finishEl.classList.remove('show'), 3500);
  }
}

function fmtTime(t: number | null): string {
  if (t === null) return '—';
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
}