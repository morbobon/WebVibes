// src/ui/soundPanel.ts — S26g4: the main-menu SOUND settings panel.
//
// The operator's S26+ ask: "proper sounds (with its own UI panel in edit
// mode (+ a main menu (Global/music/effects/ambience)))". This is the MAIN-
// MENU half — four sections over the meta-save's sound block:
//   GLOBAL   master bus gain
//   MUSIC    on/off, bed level, song registry pick, timbre (c64 ↔ synthwave)
//   EFFECTS  sfx bus gain, the traffic bed, the horns
//   AMBIENCE bed type (auto follows the track) + level
//
// The modal plumbing mirrors gfxPanel.ts beat for beat (credits pattern):
// capture-phase key swallow while open, backdrop click closes, inner clicks
// are swallowed so the title's window pointerdown never fires underneath.
// The EDIT-MODE half (the SOUND panel column) lives in editPanels.ts and
// shares the same hooks contract.

import { SONGS, SONG_IDS, type SongId } from '../audio/songs';
import type { SettingsSave } from '../game/save';
import { AMBIENCE_TYPES } from '../audio/ambience';

export interface SoundPanelHooks {
  getSettings(): SettingsSave;
  setSettings(patch: Partial<SettingsSave>): void;
  /** The c64 easter-egg flag lives on SaveData, not SettingsSave — the
   *  TIMBRE row is the panel's only touch of it. */
  getC64(): boolean;
  setC64(on: boolean): void;
}

interface SliderDef {
  key: 'master' | 'music' | 'sfx' | 'ambienceLevel';
  label: string;
}

const SLIDERS: SliderDef[] = [
  { key: 'master', label: 'Master' },
  { key: 'music', label: 'Music level' },
  { key: 'sfx', label: 'Effects level' },
  { key: 'ambienceLevel', label: 'Ambience level' },
];

const AMBIENCE_OPTIONS: [string, string][] = [
  ['auto', 'AUTO (FOLLOWS TRACK)'],
  ...AMBIENCE_TYPES.map((t) => [t, t.toUpperCase()] as [string, string]),
];

export class SoundPanel {
  private readonly root: HTMLElement;
  private isOpenFlag = false;
  private onOpenChange?: (open: boolean) => void;
  private readonly hooks: SoundPanelHooks;
  private readonly songSel: HTMLSelectElement;
  private readonly timbreSel: HTMLSelectElement;
  private readonly ambienceSel: HTMLSelectElement;
  private readonly ctrls = new Map<string, HTMLInputElement>();

  /** Notified whenever the panel opens/closes so the title can gate its keys. */
  setOpenListener(fn: (open: boolean) => void): void { this.onOpenChange = fn; }

  get isOpen(): boolean { return this.isOpenFlag; }

  constructor(hooks: SoundPanelHooks) {
    this.hooks = hooks;
    this.root = document.createElement('div');
    this.root.className = 'gfx-overlay sound-overlay';
    const head = (label: string): string =>
      `<div class="sound-head">${label}</div>`;
    this.root.innerHTML = `
      <div class="credits-panel sound-panel">
        <div class="credits-title">SOUND</div>
        ${head('GLOBAL')}
        ${this.sliderRow('master', 'Master')}
        ${head('MUSIC')}
        <div class="set-row"><label>Music</label>
          <input type="checkbox" data-snd="musicOn"><span></span></div>
        ${this.sliderRow('music', 'Music level')}
        <div class="set-row"><label>Song</label>
          <select data-snd="song">${SONG_IDS.map((id) =>
            `<option value="${id}">${SONGS[id].title.toUpperCase()}</option>`).join('')}</select>
          <span></span></div>
        <div class="set-row"><label>Timbre</label>
          <select data-snd="timbre">
            <option value="synthwave">SYNTHWAVE</option>
            <option value="c64">C64</option>
          </select>
          <span></span></div>
        ${head('EFFECTS')}
        ${this.sliderRow('sfx', 'Effects level')}
        <div class="set-row"><label>Traffic bed</label>
          <input type="checkbox" data-snd="trafficOn"><span></span></div>
        <div class="set-row"><label>Honks</label>
          <input type="checkbox" data-snd="honksOn"><span></span></div>
        ${head('AMBIENCE')}
        <div class="set-row"><label>Bed type</label>
          <select data-snd="ambience">${AMBIENCE_OPTIONS.map(([v, label]) =>
            `<option value="${v}">${label}</option>`).join('')}</select>
          <span></span></div>
        ${this.sliderRow('ambienceLevel', 'Ambience level')}
        <div class="gfx-note">AUTO ambience follows the track (city → city bed, bay → beach, inland → countryside). The timbre row is the C64 easter egg's audio half.</div>
        <div class="credits-close" data-snd="close">CLOSE (ESC)</div>
      </div>`;
    document.body.appendChild(this.root);

    this.songSel = this.root.querySelector('[data-snd="song"]') as HTMLSelectElement;
    this.timbreSel = this.root.querySelector('[data-snd="timbre"]') as HTMLSelectElement;
    this.ambienceSel = this.root.querySelector('[data-snd="ambience"]') as HTMLSelectElement;

    for (const s of SLIDERS) {
      const el = this.root.querySelector(`[data-snd="${s.key}"]`) as HTMLInputElement;
      this.ctrls.set(s.key, el);
      el.addEventListener('input', () => {
        this.hooks.setSettings({ [s.key]: Number(el.value) } as Partial<SettingsSave>);
        this.syncOut(s.key);
      });
    }
    for (const key of ['musicOn', 'trafficOn', 'honksOn'] as const) {
      const el = this.root.querySelector(`[data-snd="${key}"]`) as HTMLInputElement;
      this.ctrls.set(key, el);
      el.addEventListener('change', () => {
        this.hooks.setSettings({ [key]: el.checked } as Partial<SettingsSave>);
      });
    }
    this.songSel.addEventListener('change', () => {
      const id = this.songSel.value as SongId;
      if (SONG_IDS.includes(id)) this.hooks.setSettings({ song: id });
    });
    this.timbreSel.addEventListener('change', () => {
      this.hooks.setC64(this.timbreSel.value === 'c64');
    });
    this.ambienceSel.addEventListener('change', () => {
      const v = this.ambienceSel.value;
      this.hooks.setSettings({
        ambience: v === 'auto' || (AMBIENCE_TYPES as readonly string[]).includes(v)
          ? v as SettingsSave['ambience'] : 'auto',
      });
    });
    this.root.querySelector('[data-snd="close"]')!.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.close();
    });
    // Backdrop click closes; inner clicks are swallowed (credits pattern —
    // the title's window pointerdown must never fire underneath).
    this.root.addEventListener('pointerdown', (e) => {
      if (!this.isOpenFlag) return;
      e.stopPropagation();
      if (e.target === this.root) queueMicrotask(() => this.close());
    });
    // Capture phase: runs before ANY bubble-phase window listener regardless
    // of registration order — the keystroke that closes us can never also
    // reach the title selector (V/Enter) or launch a race.
    window.addEventListener('keydown', this.onKey, true);
  }

  private sliderRow(key: string, label: string): string {
    return `
        <div class="set-row"><label>${label}</label>
          <input type="range" data-snd="${key}" min="0" max="1" step="0.01">
          <output data-snd-out="${key}"></output></div>`;
  }

  private syncOut(key: string): void {
    const el = this.ctrls.get(key);
    const out = this.root.querySelector(`[data-snd-out="${key}"]`);
    if (el && out) out.textContent = Number(el.value).toFixed(2);
  }

  /** Mirror the stored state into the controls (open + external changes). */
  sync(): void {
    const s = this.hooks.getSettings();
    for (const sl of SLIDERS) {
      const el = this.ctrls.get(sl.key)!;
      el.value = String(s[sl.key]);
      this.syncOut(sl.key);
    }
    (this.ctrls.get('musicOn') as HTMLInputElement).checked = s.musicOn;
    (this.ctrls.get('trafficOn') as HTMLInputElement).checked = s.trafficOn;
    (this.ctrls.get('honksOn') as HTMLInputElement).checked = s.honksOn;
    this.songSel.value = s.song;
    this.timbreSel.value = this.hooks.getC64() ? 'c64' : 'synthwave';
    this.ambienceSel.value = s.ambience;
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    if (!this.isOpenFlag) return;
    // Swallow EVERY keystroke while the panel is up.
    e.stopImmediatePropagation();
    e.preventDefault();
    if (e.code === 'Escape' || e.code === 'Enter' || e.code === 'KeyV') {
      // Defer the state flip out of this dispatch (credits pattern).
      queueMicrotask(() => this.close());
    }
  };

  open(): void {
    if (this.isOpenFlag) return;
    this.isOpenFlag = true;
    this.onOpenChange?.(true);
    this.sync();
    this.root.classList.add('show');
  }

  close(): void {
    if (!this.isOpenFlag) return;
    this.isOpenFlag = false;
    this.onOpenChange?.(false);
    this.root.classList.remove('show');
  }
}
