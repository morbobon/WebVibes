// TDD §7 Week 11 — pause + settings overlay.
// Escape (or P) during drive/result freezes the sim and opens this panel;
// the settings section edits the meta-save `settings` bag through main's
// hooks (audio mix applies live; reduced-motion and colorblind toggles are
// consumed by cameraRig/police in the same week). Buttons: RESUME / RESTART /
// QUIT TO TITLE. DOM-event-driven only — the render loop never touches it.

import type { SettingsSave, TierPref } from '../game/save';
import { PAINT_SWATCHES } from '../cars/heroModel';
import { SONGS, SONG_IDS, type SongId } from '../audio/songs';

export interface PauseMenuHooks {
  getSettings(): SettingsSave;
  setSettings(patch: Partial<SettingsSave>): void;
  getTier(): TierPref;
  setTier(tier: TierPref): void;
  /** Paint swatch strip (operator: "let's add color selection to the car"):
   *  getPaintHex rings the car's current swatch on open; setPaint repaints
   *  the body color in place (scheme accent/rim untouched). */
  getPaintHex(): number;
  setPaint(hex: number): void;
  onResume(): void;
  onRestart(): void;
  onQuit(): void;
}

type SliderKey = 'master' | 'music' | 'sfx';
type CheckKey = 'reducedMotion' | 'colorblind';

export class PauseMenu {
  private readonly root: HTMLElement;
  private readonly sliders: Record<SliderKey, HTMLInputElement>;
  private readonly checks: Record<CheckKey, HTMLInputElement>;
  private readonly tierSel: HTMLSelectElement;
  private readonly songSel: HTMLSelectElement;
  /** CAR row batch: hero car selector (PORSCHE GT3RS / AUDI R8). */
  private readonly carSel: HTMLSelectElement;
  /** Handling profile row (Arcade / Simulation; operator 2026-12-15). */
  private readonly handlingSel: HTMLSelectElement;
  /** Paint swatch strip (operator: "let's add color selection to the car"):
   *  one chip per PAINT_SWATCHES entry; the .sel ring follows car.paintHex. */
  private readonly paintChips: { el: HTMLButtonElement; hex: number }[] = [];
  private isOpen = false;

  constructor(private readonly hooks: PauseMenuHooks) {
    this.root = document.createElement('div');
    this.root.className = 'pause-overlay';
    this.root.innerHTML = `
      <div class="pause-panel">
        <div class="pause-title">PAUSED</div>
        <div class="pause-btns">
          <button data-p="resume">RESUME</button>
          <button data-p="restart">RESTART</button>
          <button data-p="quit">QUIT TO TITLE</button>
        </div>
        <div class="pause-set">
          <div class="set-row"><label>MASTER</label><input type="range" min="0" max="100" step="1" data-s="master"><output data-o="master"></output></div>
          <div class="set-row"><label>MUSIC</label><input type="range" min="0" max="100" step="1" data-s="music"><output data-o="music"></output></div>
          <div class="set-row"><label>SFX</label><input type="range" min="0" max="100" step="1" data-s="sfx"><output data-o="sfx"></output></div>
          <div class="set-row"><label>MUSIC SOURCE</label><select data-s="song"></select></div>
          <div class="set-row"><label>REDUCED MOTION</label><input type="checkbox" data-s="reducedMotion"></div>
          <div class="set-row"><label>COLORBLIND STROBES</label><input type="checkbox" data-s="colorblind"></div>
          <div class="set-row"><label>QUALITY</label><select data-s="tier"><option value="auto">AUTO</option><option value="low">LOW</option><option value="medium">MEDIUM</option><option value="high">HIGH</option></select></div>
          <div class="set-row"><label>CAR</label><select data-s="car"><option value="porsche">PORSCHE GT3RS</option><option value="audi">AUDI R8</option></select></div>
          <div class="set-row"><label>HANDLING</label><select data-s="handling"><option value="arcade">ARCADE</option><option value="simulation">SIMULATION</option></select></div>
          <div class="paint-row" data-paint-row><label>PAINT</label><span class="paint-row-chips" data-paint></span></div>
        </div>
      </div>`;
    // Swatch chip styles ride in a scoped <style> block next to the DOM that
    // builds them: index.html owns the panel chrome and stays untouched, so
    // the paint strip carries its own CSS in the house language (#8b94a7 row
    // label, #3a4152 chip border, #59ffc2 hover + selection ring/glow; font
    // and letter-spacing inherited from .pause-panel). The row is a block
    // (label over chips) because the .set-row grid's 1fr column is too narrow
    // for twelve 16 px chips on one line.
    const css = document.createElement('style');
    css.textContent = `
      .pause-panel .paint-row { margin: 6px 0; }
      .pause-panel .paint-row label { color: #8b94a7; }
      .pause-panel .paint-row-chips { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 4px; }
      .pause-panel .paint-chip {
        width: 16px; height: 16px; padding: 0; cursor: pointer;
        border: 1px solid #3a4152; border-radius: 3px;
      }
      .pause-panel .paint-chip:hover { border-color: #59ffc2; }
      .pause-panel .paint-chip.sel {
        border-color: #59ffc2; box-shadow: 0 0 8px rgba(89, 255, 194, 0.45);
      }
      /* CAR row batch: PAINT repaints the Audi only — dim + inert the strip
         while the Porsche (factory livery) is mounted. */
      .pause-panel .paint-row.muted .paint-chip { opacity: 0.3; pointer-events: none; }`;
    document.head.appendChild(css);
    document.body.appendChild(this.root);

    this.sliders = {
      master: this.root.querySelector('[data-s="master"]') as HTMLInputElement,
      music: this.root.querySelector('[data-s="music"]') as HTMLInputElement,
      sfx: this.root.querySelector('[data-s="sfx"]') as HTMLInputElement,
    };
    this.checks = {
      reducedMotion: this.root.querySelector('[data-s="reducedMotion"]') as HTMLInputElement,
      colorblind: this.root.querySelector('[data-s="colorblind"]') as HTMLInputElement,
    };
    this.tierSel = this.root.querySelector('[data-s="tier"]') as HTMLSelectElement;
    this.songSel = this.root.querySelector('[data-s="song"]') as HTMLSelectElement;
    this.carSel = this.root.querySelector('[data-s="car"]') as HTMLSelectElement;
    this.handlingSel = this.root.querySelector('[data-s="handling"]') as HTMLSelectElement;
    // Populate MUSIC SOURCE from the song registry (title + id stay in sync
    // with songs.ts; adding a song there surfaces it here with no UI edit).
    for (const id of SONG_IDS) {
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = SONGS[id].title.toUpperCase();
      this.songSel.appendChild(opt);
    }

    this.sliders.master.addEventListener('input', () => this.slide('master'));
    this.sliders.music.addEventListener('input', () => this.slide('music'));
    this.sliders.sfx.addEventListener('input', () => this.slide('sfx'));
    this.checks.reducedMotion.addEventListener('change', () => {
      this.hooks.setSettings({ reducedMotion: this.checks.reducedMotion.checked });
    });
    this.checks.colorblind.addEventListener('change', () => {
      this.hooks.setSettings({ colorblind: this.checks.colorblind.checked });
    });
    this.tierSel.addEventListener('change', () => {
      this.hooks.setTier(this.tierSel.value as TierPref);
    });
    // Phase 18: chiptune song selection (M hotkey cycles the same field).
    this.songSel.addEventListener('change', () => {
      const id = this.songSel.value as SongId;
      if (SONG_IDS.includes(id)) this.hooks.setSettings({ song: id });
    });
    // CAR row batch: hero swap (main.ts mounts the pick + persists it).
    this.carSel.addEventListener('change', () => {
      const id = this.carSel.value;
      if (id === 'porsche' || id === 'audi') this.hooks.setSettings({ car: id });
    });
    // Handling row (operator 2026-12-15): Arcade / Simulation swap the
    // vehicle handling profile live — mid-drive switches apply next step.
    this.handlingSel.addEventListener('change', () => {
      const id = this.handlingSel.value;
      if (id === 'arcade' || id === 'simulation') this.hooks.setSettings({ handling: id });
    });
    const bind = (act: string, fn: () => void): void => {
      this.root.querySelector(`[data-p="${act}"]`)!.addEventListener('pointerdown', (e) => { e.stopPropagation(); fn(); });
    };
    bind('resume', () => this.hooks.onResume());
    bind('restart', () => this.hooks.onRestart());
    bind('quit', () => this.hooks.onQuit());

    // PAINT strip (operator: "let's add color selection to the car"): plain
    // 'click' activation — the panel has no window-level tap handler, and
    // buttons give Enter/Space for free like the RESUME row above.
    const row = this.root.querySelector('[data-paint]')!;
    for (const sw of PAINT_SWATCHES) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'paint-chip';
      chip.style.background = `#${sw.hex.toString(16).padStart(6, '0')}`;
      chip.title = sw.name.toUpperCase();
      chip.setAttribute('aria-label', `paint ${sw.name}`);
      chip.addEventListener('click', () => {
        if (this.hooks.getSettings().car === 'porsche') return; // factory livery
        this.hooks.setPaint(sw.hex);
        this.refreshPaint();
      });
      row.appendChild(chip);
      this.paintChips.push({ el: chip, hex: sw.hex });
    }
  }

  private out(key: SliderKey): HTMLElement {
    return this.root.querySelector(`[data-o="${key}"]`)!;
  }

  private slide(key: SliderKey): void {
    const v = Number(this.sliders[key].value) / 100;
    this.out(key).textContent = `${Math.round(v * 100)}%`;
    const patch: Partial<SettingsSave> =
      key === 'master' ? { master: v } : key === 'music' ? { music: v } : { sfx: v };
    this.hooks.setSettings(patch);
  }

  /** Pull current values from the save so the panel never lies. */
  private sync(): void {
    const s = this.hooks.getSettings();
    for (const key of ['master', 'music', 'sfx'] as const) {
      const pct = Math.round(s[key] * 100);
      this.sliders[key].value = String(pct);
      this.out(key).textContent = `${pct}%`;
    }
    this.checks.reducedMotion.checked = s.reducedMotion;
    this.checks.colorblind.checked = s.colorblind;
    this.tierSel.value = this.hooks.getTier();
    this.songSel.value = s.song;
    this.carSel.value = s.car;
    this.handlingSel.value = s.handling;
    this.refreshPaint();
  }

  /** Re-ring the swatch strip from the car's current paint color
   *  (show() via sync(), plus main.ts's L scheme cycle while open). */
  refreshPaint(): void {
    const hex = this.hooks.getPaintHex();
    for (const { el, hex: h } of this.paintChips) el.classList.toggle('sel', h === hex);
    // The Porsche keeps its factory livery: dim + inert the strip (the chip
    // click gate below is the belt behind the CSS).
    this.root.querySelector('[data-paint-row]')!
      .classList.toggle('muted', this.hooks.getSettings().car === 'porsche');
  }

  show(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.sync();
    this.root.classList.add('show');
  }

  hide(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.root.classList.remove('show');
  }

  get open(): boolean { return this.isOpen; }
}