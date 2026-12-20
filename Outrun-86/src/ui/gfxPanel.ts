// src/ui/gfxPanel.ts — S26 (D16): the main-menu GRAPHICS settings panel.
//
// The title screen's QUALITY presets (AUTO/LOW/MEDIUM/HIGH/ULTRA — the §3.9
// tier ladder: shadow-map resolution, weather density, the dynamic-res
// baseline) plus the GLOBAL knob block (exposure, bloom, SSR, haze, AO
// scale/detail, flare) the meta-save persists. The modal plumbing mirrors
// credits.ts beat for beat: capture-phase key swallow while open (the title
// selector and the pause toggle must not react "behind" it), backdrop click
// closes, inner clicks are swallowed so the title's window pointerdown never
// launches a race underneath.
//
// Every control routes through the hooks (main wires them to the save + the
// live appliers): preset commits call applyTier, knob commits write the
// save and re-push applyGlobalGfx — "have it work accordingly" is the hook
// contract, not the panel's.

import type { GfxSave, RoadMatSave, TierPref } from '../game/save';

export interface GfxPanelHooks {
  getTier(): TierPref;
  setTier(t: TierPref): void;
  getGfx(): GfxSave;
  setGfx<K extends keyof GfxSave>(k: K, v: GfxSave[K]): void;
  /** Goal batch 10: the road-material intensity block (dry/wet bump, gloss,
   *  diffuse) — the ROAD MATERIAL group's six sliders. */
  getRoadMat(): RoadMatSave;
  setRoadMat<K extends keyof RoadMatSave>(k: K, v: RoadMatSave[K]): void;
}

interface SliderDef {
  key: 'exposure' | 'bloomStrength' | 'ssr' | 'haze' | 'aoScale'
    | 'shadowRange' | 'shadowRes' | 'shadowSoft';
  label: string;
  min: number; max: number; step: number;
  /** What the slider buys — the note text under the row. */
  hint: string;
}

const SLIDERS: SliderDef[] = [
  { key: 'exposure', label: 'Exposure', min: 0.2, max: 2.5, step: 0.01, hint: '' },
  { key: 'bloomStrength', label: 'Bloom', min: 0, max: 1.5, step: 0.01, hint: '' },
  { key: 'ssr', label: 'Reflections', min: 0, max: 1, step: 0.01, hint: '' },
  { key: 'haze', label: 'Haze', min: 0, max: 1, step: 0.01, hint: '' },
  { key: 'aoScale', label: 'AO detail', min: 0.25, max: 1, step: 0.01, hint: '' },
  // Goal batch 10: the shadow rig's three knobs — range (the frustum half-
  // extent in metres), quality (map resolution) and softness (PCF radius).
  { key: 'shadowRange', label: 'Shadow range', min: 16, max: 128, step: 1, hint: '' },
  { key: 'shadowRes', label: 'Shadow quality', min: 512, max: 4096, step: 512, hint: '' },
  { key: 'shadowSoft', label: 'Shadow softness', min: 0, max: 8, step: 0.1, hint: '' },
];

const TIERS: [TierPref, string][] = [
  ['auto', 'AUTO'], ['low', 'LOW'], ['medium', 'MEDIUM'], ['high', 'HIGH'], ['ultra', 'ULTRA'],
];

// Goal batch 10: the ROAD MATERIAL group — bump / glossiness / diffuse with
// SEPARATE dry and wet numbers (the wet pair blends in under rain). All six
// are 0..2 multipliers, neutral 1. Gloss divides roughness (higher =
// glossier), diffuse multiplies the albedo, bump scales the normal map.
const ROAD_MAT_SLIDERS: { key: keyof RoadMatSave; label: string }[] = [
  { key: 'bumpDry', label: 'Bump · dry' },
  { key: 'bumpWet', label: 'Bump · wet' },
  { key: 'glossDry', label: 'Gloss · dry' },
  { key: 'glossWet', label: 'Gloss · wet' },
  { key: 'diffDry', label: 'Diffuse · dry' },
  { key: 'diffWet', label: 'Diffuse · wet' },
];

export class GfxPanel {
  private readonly root: HTMLElement;
  private isOpenFlag = false;
  private onOpenChange?: (open: boolean) => void;
  private readonly hooks: GfxPanelHooks;
  private readonly tierSel: HTMLSelectElement;
  private readonly ctrls = new Map<string, HTMLInputElement>();
  /** Goal batch 10: the ROAD MATERIAL group's six sliders (data-rm). */
  private readonly rmCtrls = new Map<keyof RoadMatSave, HTMLInputElement>();

  /** Notified whenever the panel opens/closes so the title can gate its keys. */
  setOpenListener(fn: (open: boolean) => void): void { this.onOpenChange = fn; }

  get isOpen(): boolean { return this.isOpenFlag; }

  constructor(hooks: GfxPanelHooks) {
    this.hooks = hooks;
    this.root = document.createElement('div');
    this.root.className = 'gfx-overlay';
    this.root.innerHTML = `
      <div class="credits-panel gfx-panel">
        <div class="credits-title">GRAPHICS</div>
        <div class="set-row"><label>QUALITY</label>
          <select data-g="tier">${TIERS.map(([v, label]) =>
            `<option value="${v}">${label}</option>`).join('')}</select>
          <span></span></div>
        <div class="gfx-note">Quality sets the shadow-map resolution, the weather particle density and the dynamic-resolution baseline — LOW 1024² shadows · MEDIUM/HIGH 2048² · ULTRA 4096². AUTO probes the GPU.</div>
        ${SLIDERS.map((s) => `
        <div class="set-row"><label>${s.label}</label>
          <input type="range" data-g="${s.key}" min="${s.min}" max="${s.max}" step="${s.step}">
          <output data-g-out="${s.key}"></output></div>`).join('')}
        <div class="gfx-note" style="margin-top:10px">ROAD MATERIAL — bump / glossiness / diffuse intensity, dry and wet separately (the wet pair blends in under rain). Neutral = 1.</div>
        ${ROAD_MAT_SLIDERS.map((s) => `
        <div class="set-row"><label>${s.label}</label>
          <input type="range" data-rm="${s.key}" min="0" max="2" step="0.01">
          <output data-rm-out="${s.key}"></output></div>`).join('')}
        <div class="set-row"><label>Ambient occlusion</label>
          <input type="checkbox" data-g="ao"><span></span></div>
        <div class="set-row"><label>Lens flare</label>
          <input type="checkbox" data-g="flare"><span></span></div>
        <div class="gfx-note">The knobs are the global baseline (title + race); a map's own GRAPHICS block in the editor still overrides them per map.</div>
        <div class="credits-close" data-g="close">CLOSE (ESC)</div>
      </div>`;
    document.body.appendChild(this.root);
    this.tierSel = this.root.querySelector('[data-g="tier"]') as HTMLSelectElement;
    this.tierSel.addEventListener('change', () => {
      this.hooks.setTier(this.tierSel.value as TierPref);
    });
    for (const s of SLIDERS) {
      const el = this.root.querySelector(`[data-g="${s.key}"]`) as HTMLInputElement;
      this.ctrls.set(s.key, el);
      el.addEventListener('input', () => {
        this.hooks.setGfx(s.key, Number(el.value));
        this.syncOut(s.key);
      });
    }
    // Goal batch 10: the ROAD MATERIAL group's six sliders (data-rm).
    for (const s of ROAD_MAT_SLIDERS) {
      const el = this.root.querySelector(`[data-rm="${s.key}"]`) as HTMLInputElement;
      this.rmCtrls.set(s.key, el);
      el.addEventListener('input', () => {
        this.hooks.setRoadMat(s.key, Number(el.value));
        this.syncRmOut(s.key);
      });
    }
    for (const key of ['ao', 'flare'] as const) {
      const el = this.root.querySelector(`[data-g="${key}"]`) as HTMLInputElement;
      this.ctrls.set(key, el);
      el.addEventListener('change', () => { this.hooks.setGfx(key, el.checked); });
    }
    this.root.querySelector('[data-g="close"]')!.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.close();
    });
    // Backdrop click closes; inner clicks are swallowed (credits pattern —
    // the title's window pointerdown must never fire underneath).
    this.root.addEventListener('pointerdown', (e) => {
      if (!this.isOpenFlag) return;
      e.stopPropagation();
      // Defer like the key close: unblocking mid-dispatch could let a later
      // bubble listener act on the same event.
      if (e.target === this.root) queueMicrotask(() => this.close());
    });
    // Capture phase: runs before ANY bubble-phase window listener regardless
    // of registration order — the keystroke that closes us can never also
    // reach the title selector (G/Enter) or launch a race.
    window.addEventListener('keydown', this.onKey, true);
  }

  private syncOut(key: string): void {
    const el = this.ctrls.get(key);
    const out = this.root.querySelector(`[data-g-out="${key}"]`);
    if (el && out) out.textContent = Number(el.value).toFixed(2);
  }

  /** Goal batch 10: the ROAD MATERIAL group's readout. */
  private syncRmOut(key: keyof RoadMatSave): void {
    const el = this.rmCtrls.get(key);
    const out = this.root.querySelector(`[data-rm-out="${key}"]`);
    if (el && out) out.textContent = Number(el.value).toFixed(2);
  }

  /** Mirror the stored state into the controls (open + external changes). */
  sync(): void {
    this.tierSel.value = this.hooks.getTier();
    const g = this.hooks.getGfx();
    for (const s of SLIDERS) {
      const el = this.ctrls.get(s.key)!;
      el.value = String(g[s.key]);
      this.syncOut(s.key);
    }
    // Goal batch 10: the ROAD MATERIAL group mirrors the saved block.
    const rm = this.hooks.getRoadMat();
    for (const s of ROAD_MAT_SLIDERS) {
      const el = this.rmCtrls.get(s.key)!;
      el.value = String(rm[s.key]);
      this.syncRmOut(s.key);
    }
    (this.ctrls.get('ao') as HTMLInputElement).checked = g.ao;
    (this.ctrls.get('flare') as HTMLInputElement).checked = g.flare;
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    if (!this.isOpenFlag) return;
    // Swallow EVERY keystroke while the panel is up.
    e.stopImmediatePropagation();
    e.preventDefault();
    if (e.code === 'Escape' || e.code === 'Enter' || e.code === 'KeyG') {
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
