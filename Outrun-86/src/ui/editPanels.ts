// src/ui/editPanels.ts — the two floating editor panels (build plan S3; brief
// §1.2: "two floating panels on the right … collapsible sections … all
// collapsed by default"). House DOM pattern: createElement + innerHTML +
// data-* bindings + body.appendChild (titleScreen.ts / pauseMenu.ts).
//
// S3 ships the SCAFFOLD: the section skeleton + collapse behaviour + the hint
// popup + the panel-hover hook (S3 §3.2 pointer-lock release). S6 fills the
// Map panel's ITEM section (build plan §S6): Add row + Clone/Move + the
// selection transform controls. S8 fills the Editor panel's SETTINGS section
// (control modes, traffic show/hide, weather + mood previews, §3.19 sliders);
// S9/S11 fill the rest (map settings/graphics, file menu).
import type { ItemRecord } from '../edit/mapDoc';

export type EditPanelId = 'editor' | 'map';

/** What main.ts must supply for the ITEM section (S6). */
export interface ItemPanelHandlers {
  catalogEntries(): { id: string; category: string; label: string }[];
  onAdd(catalogId: string, normal: string, autoplace: boolean): void;
  onClone(): void;
  onMove(): void;
  onTransform(patch: {
    rotation?: [number, number, number];
    scale?: [number, number, number];
    snapTerrain?: boolean;
  }): void;
}

/** The selection view the panel needs — structural subset of ItemRecord. */
export type ItemSelectionView =
  Pick<ItemRecord, 'rotation' | 'scale' | 'normal' | 'snapTerrain'> | null;

/** What main.ts must supply for the SETTINGS section (S8 §3.15/§3.16/§3.19). */
export interface SettingsPanelHandlers {
  onControlMode(mode: string): void;
  onTrafficVisible(v: boolean): void;
  onWeather(mode: string, intensity: number): void;
  onMood(mood: string): void;
  onSpeed(f: number): void;
  onSensitivity(f: number): void;
}

/** State the panel mirrors from main (enterEdit sync; programmatic .value
 *  writes fire no events — no feedback loop). */
export interface SettingsView {
  controlMode: string;
  trafficVisible: boolean;
  mood: string;
}

interface SettingsEls {
  modeSel: HTMLSelectElement;
  trafficCb: HTMLInputElement;
  moodSel: HTMLSelectElement;
  weatherSel: HTMLSelectElement;
  intensity: HTMLInputElement;
  speed: HTMLInputElement;
  sens: HTMLInputElement;
}

interface ItemEls {
  catalogSel: HTMLSelectElement;
  normalSel: HTMLSelectElement;
  autoplace: HTMLInputElement;
  addBtn: HTMLButtonElement;
  cloneBtn: HTMLButtonElement;
  moveBtn: HTMLButtonElement;
  snapCb: HTMLInputElement;
  rotInputs: HTMLInputElement[];
  snapInputs: HTMLInputElement[];
  scaleInputs: HTMLInputElement[];
}

/** Section skeleton per panel (name, header label) — order is the UI order. */
const SECTIONS: Record<EditPanelId, Array<[string, string]>> = {
  editor: [
    ['file', 'FILE'],
    ['settings', 'SETTINGS'],
  ],
  map: [
    ['title', 'TITLE'],
    ['item', 'ITEM'],
    ['graphics', 'GRAPHICS'],
    ['map-settings', 'MAP SETTINGS'],
    ['terrain', 'TERRAIN'],
  ],
};

const HINT_MS = 2200; // transient hint lifetime

export class EditPanels {
  /** Fired when the cursor enters either panel — main wires document.exitPointerLock. */
  onPanelHover: (() => void) | null = null;
  /** Fired on section-header toggles (S6 §8: the catalog dropdown rebuilds
   *  when the ITEM section opens — banks resolve late). */
  onSectionToggle: ((panel: EditPanelId, name: string, open: boolean) => void) | null = null;

  private readonly root: HTMLDivElement;
  private readonly hintEl: HTMLDivElement;
  private hintTimer = 0;
  private itemHandlers: ItemPanelHandlers | null = null;
  private itemEls: ItemEls | null = null;
  private settingsEls: {
    modeSel: HTMLSelectElement;
    trafficCb: HTMLInputElement;
    moodSel: HTMLSelectElement;
    weatherSel: HTMLSelectElement;
    intensity: HTMLInputElement;
    speed: HTMLInputElement;
    sens: HTMLInputElement;
  } | null = null;
  private hasSel = false;
  private moving = false;

  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'edit-panels';
    const panel = (id: EditPanelId, label: string): string => `
      <div class="edit-panel" data-panel="${id}">
        <div class="edit-panel-title">${label}</div>
        ${SECTIONS[id].map(([name, head]) => `
        <section class="edit-section" data-section="${name}">
          <div class="edit-section-head" data-head="${name}">${head}</div>
          <div class="edit-section-body" data-body="${name}"></div>
        </section>`).join('')}
      </div>`;
    this.root.innerHTML =
      panel('editor', 'EDITOR') +
      panel('map', 'MAP') +
      `<div class="edit-hint" data-hint></div>`;
    document.body.appendChild(this.root);
    this.hintEl = this.root.querySelector('[data-hint]') as HTMLDivElement;

    // Section headers toggle their section's .open class (collapsed by default).
    this.root.addEventListener('click', (e) => {
      const head = (e.target as HTMLElement).closest('[data-head]');
      if (!head) return;
      const sec = head.closest('.edit-section');
      sec?.classList.toggle('open');
      // S6 (§8): notify the wiring so late-resolving banks refresh the ITEM
      // catalog dropdown exactly when the section opens.
      if (sec) {
        const panel = head.closest('.edit-panel')?.getAttribute('data-panel');
        const name = head.getAttribute('data-head');
        if (panel && name) {
          this.onSectionToggle?.(panel as EditPanelId, name, sec.classList.contains('open'));
        }
      }
    });
    // Panel hover releases the pointer lock over the UI (plan §3.2).
    for (const el of [...this.root.querySelectorAll('.edit-panel')]) {
      el.addEventListener('pointerenter', () => this.onPanelHover?.());
    }
  }

  /** Show/hide the whole column (edit state only). show() also resets the
   *  sections (S3 review finding 5: "all collapsed by default" per session —
   *  no stale open state across edit entries); hide() kills a pending hint
   *  (finding 4: no stale-hint flash on re-entry within the 2.2 s window). */
  show(): void {
    this.root.classList.add('show');
    for (const sec of this.root.querySelectorAll('.edit-section.open')) sec.classList.remove('open');
  }
  hide(): void {
    this.root.classList.remove('show');
    window.clearTimeout(this.hintTimer);
    this.hintEl.classList.remove('show');
  }
  get visible(): boolean { return this.root.classList.contains('show'); }

  /** Transient hint popup (S6 clone hint, S7 "no space found", …). */
  showHint(msg: string): void {
    this.hintEl.textContent = msg;
    this.hintEl.classList.add('show');
    window.clearTimeout(this.hintTimer);
    this.hintTimer = window.setTimeout(() => this.hintEl.classList.remove('show'), HINT_MS);
  }

  /** Query helper for the later steps' content wiring. */
  sectionEl(panel: EditPanelId, name: string): HTMLElement | null {
    return this.root.querySelector(`[data-panel="${panel}"] [data-section="${name}"]`);
  }

  bodyEl(panel: EditPanelId, name: string): HTMLElement | null {
    return this.root.querySelector(`[data-panel="${panel}"] [data-body="${name}"]`);
  }

  // ── ITEM section (build plan S6; plan §3.9/§3.10 + the S6 control list) ───
  // Build-plan layout, verbatim: Add (catalog dropdown grouped by category,
  // rebuilt on open §8; direction select Up/Terrain/Default; autoplace
  // checkbox), Clone button (greyed + hint when nothing selected), Move
  // button, snap-to-terrain checkbox (default on), Rotate X/Y/Z sliders +
  // snap checkboxes, Scale X/Y/Z sliders, Edit subsection (settings rows
  // render only when a settingsSchema exists — none in v1, §3.7).
  //
  // The direction select is ADD-scoped per the plan's list: a placed item's
  // `normal` is edited through the transformItem hook in v1 UI terms.
  wireItemSection(h: ItemPanelHandlers): void {
    this.itemHandlers = h;
    const body = this.bodyEl('map', 'item');
    if (!body) return;
    body.innerHTML = `
      <div class="edit-item-row">
        <select data-item-catalog title="Catalog (grouped by category)"></select>
      </div>
      <div class="edit-item-row">
        <label>Dir
          <select data-item-normal>
            <option value="up">Up</option>
            <option value="terrain">Terrain</option>
            <option value="default">Default</option>
          </select>
        </label>
        <label><input type="checkbox" data-item-autoplace checked> Autoplace</label>
      </div>
      <div class="edit-item-row">
        <button data-item-add>Add</button>
        <button data-item-clone disabled>Clone</button>
        <button data-item-move disabled>Move</button>
      </div>
      <div class="edit-item-row">
        <label><input type="checkbox" data-item-snap checked> Snap to terrain</label>
      </div>
      <div class="edit-item-grid" data-item-rot></div>
      <div class="edit-item-grid" data-item-scale></div>
      <div class="edit-item-note">No adjustable settings for v1 items (§3.7).</div>`;

    const q = <T extends HTMLElement>(sel: string): T => body.querySelector(sel) as T;
    const AXES = ['X', 'Y', 'Z'];
    const rotBox = q<HTMLElement>('[data-item-rot]');
    const scaleBox = q<HTMLElement>('[data-item-scale]');
    AXES.forEach((axis, i) => {
      rotBox.insertAdjacentHTML('beforeend', `
        <span>${axis}</span>
        <input type="range" data-item-rot="${i}" min="-180" max="180" step="1" value="0">
        <label class="edit-item-snaplab" title="Snap to the 15° grid (15/45/60/90…)">
          <input type="checkbox" data-item-rotsnap="${i}">15°</label>`);
      scaleBox.insertAdjacentHTML('beforeend', `
        <span>${axis}</span>
        <input type="range" data-item-scale="${i}" min="0.1" max="4" step="0.05" value="1">`);
    });

    const els: ItemEls = {
      catalogSel: q('[data-item-catalog]'),
      normalSel: q('[data-item-normal]'),
      autoplace: q('[data-item-autoplace]'),
      addBtn: q('[data-item-add]'),
      cloneBtn: q('[data-item-clone]'),
      moveBtn: q('[data-item-move]'),
      snapCb: q('[data-item-snap]'),
      rotInputs: AXES.map((_, i) => q(`[data-item-rot="${i}"]`)),
      snapInputs: AXES.map((_, i) => q(`[data-item-rotsnap="${i}"]`)),
      scaleInputs: AXES.map((_, i) => q(`[data-item-scale="${i}"]`)),
    };
    this.itemEls = els;

    els.addBtn.addEventListener('click',
      () => h.onAdd(els.catalogSel.value, els.normalSel.value, els.autoplace.checked));
    els.autoplace.addEventListener('change', () => this.syncAddLabel());
    els.cloneBtn.addEventListener('click', () => h.onClone());
    els.moveBtn.addEventListener('click', () => h.onMove());
    els.snapCb.addEventListener('change', () => h.onTransform({ snapTerrain: els.snapCb.checked }));
    els.rotInputs.forEach((sl, i) => sl.addEventListener('input', () => {
      if (els.snapInputs[i].checked) {
        // Snap checkbox = quantise to the 15° grid (the plan's 15/45/60/90
        // marks are all multiples of 15).
        sl.value = String(Math.round(Number(sl.value) / 15) * 15);
      }
      h.onTransform({ rotation: els.rotInputs.map((s) => Number(s.value)) as [number, number, number] });
    }));
    els.scaleInputs.forEach((sl) => sl.addEventListener('input', () => {
      h.onTransform({ scale: els.scaleInputs.map((s) => Number(s.value)) as [number, number, number] });
    }));

    this.refreshItemCatalog();
    this.setSelection(null);
  }

  /** Repopulate the catalog dropdown, grouped by category (§8: whatever
   *  resolved by open time; insertion order keeps Nature/City/Roads/Strip). */
  refreshItemCatalog(): void {
    if (!this.itemHandlers || !this.itemEls) return;
    const sel = this.itemEls.catalogSel;
    const prev = sel.value;
    sel.innerHTML = '';
    const byCat = new Map<string, { id: string; category: string; label: string }[]>();
    for (const e of this.itemHandlers.catalogEntries()) {
      if (!byCat.has(e.category)) byCat.set(e.category, []);
      byCat.get(e.category)!.push(e);
    }
    for (const [cat, list] of byCat) {
      const g = document.createElement('optgroup');
      g.label = cat;
      for (const e of list) {
        const o = document.createElement('option');
        o.value = e.id;
        o.textContent = e.label;
        g.appendChild(o);
      }
      sel.appendChild(g);
    }
    if (prev && [...sel.options].some((o) => o.value === prev)) sel.value = prev;
  }

  /** Sync the selection-driven controls (null = nothing selected: Clone/Move
   *  grey out per §3.10, transform controls disable). Programmatic .value
   *  writes fire no events — no feedback loop with the input handlers. */
  setSelection(rec: ItemSelectionView): void {
    if (!this.itemEls) return;
    const els = this.itemEls;
    this.hasSel = rec !== null;
    els.cloneBtn.disabled = !this.hasSel;
    els.moveBtn.disabled = !this.moving && !this.hasSel;
    for (const el of [...els.rotInputs, ...els.snapInputs, ...els.scaleInputs, els.snapCb]) {
      el.disabled = !this.hasSel;
    }
    if (rec) {
      els.rotInputs.forEach((s, i) => { s.value = String(rec.rotation[i]); });
      els.scaleInputs.forEach((s, i) => { s.value = String(rec.scale[i]); });
      els.snapCb.checked = rec.snapTerrain;
    }
    this.syncAddLabel();
  }

  /** §3.9 / brief §2.1 flip: autoplace checked with NO selection can only
   *  mean click-to-place — the Add button says so instead of lying. */
  private syncAddLabel(): void {
    if (!this.itemEls) return;
    this.itemEls.addBtn.textContent =
      this.itemEls.autoplace.checked && !this.hasSel ? 'Click to place' : 'Add';
  }

  /** Move-button state: idle = "Move" (start the ghost), moving = "Place"
   *  (left-click on the canvas commits; the button commits too). */
  setMoving(moving: boolean): void {
    this.moving = moving;
    if (!this.itemEls) return;
    this.itemEls.moveBtn.textContent = moving ? 'Place' : 'Move';
    this.itemEls.moveBtn.disabled = !moving && !this.hasSel;
  }

  // ── SETTINGS section (build plan S8; plan §3.15/§3.16/§3.19) ──────────────
  // Control-mode select + traffic show/hide + time-of-day + weather preview
  // + camera-speed/sensitivity sliders. Everything here is SESSION-ONLY
  // (§3.16): the handlers feed live previews, never the map document.
  wireSettingsSection(h: SettingsPanelHandlers): void {
    const body = this.bodyEl('editor', 'settings');
    if (!body) return;
    body.innerHTML = `
      <div class="edit-item-row">
        <label>Control
          <select data-set-mode>
            <option value="free">Free</option>
            <option value="followRandom">Follow random</option>
            <option value="followPick">Pick to follow</option>
            <option value="freeDrive">Free drive</option>
          </select>
        </label>
      </div>
      <div class="edit-item-row">
        <label><input type="checkbox" data-set-traffic checked> Traffic</label>
      </div>
      <div class="edit-item-row">
        <label>Time of day
          <select data-set-mood>
            <option value="night">Night</option>
            <option value="sunset">Sunset</option>
            <option value="overcast">Overcast</option>
            <option value="twilight">Twilight</option>
            <option value="day">Day</option>
          </select>
        </label>
      </div>
      <div class="edit-item-row">
        <label>Weather
          <select data-set-weather>
            <option value="none">None</option>
            <option value="rain">Rain</option>
            <option value="snow">Snow</option>
          </select>
        </label>
        <input type="range" data-set-intensity min="0" max="1" step="0.05" value="0.5"
               title="Weather intensity">
      </div>
      <div class="edit-item-row">
        <span>Speed</span>
        <input type="range" data-set-speed min="5" max="150" step="1" value="40">
      </div>
      <div class="edit-item-row">
        <span>Sensitivity</span>
        <input type="range" data-set-sens min="0.02" max="0.4" step="0.01" value="0.12">
      </div>`;

    const q = <T extends HTMLElement>(sel: string): T =>
      body.querySelector(sel) as T;
    const els: SettingsEls = {
      modeSel: q('[data-set-mode]'),
      trafficCb: q('[data-set-traffic]'),
      moodSel: q('[data-set-mood]'),
      weatherSel: q('[data-set-weather]'),
      intensity: q('[data-set-intensity]'),
      speed: q('[data-set-speed]'),
      sens: q('[data-set-sens]'),
    };
    this.settingsEls = els;

    els.modeSel.addEventListener('change', () => h.onControlMode(els.modeSel.value));
    els.trafficCb.addEventListener('change', () => h.onTrafficVisible(els.trafficCb.checked));
    els.moodSel.addEventListener('change', () => h.onMood(els.moodSel.value));
    const fireWeather = (): void =>
      h.onWeather(els.weatherSel.value, Number(els.intensity.value));
    els.weatherSel.addEventListener('change', fireWeather);
    els.intensity.addEventListener('input', fireWeather);
    els.speed.addEventListener('input', () => h.onSpeed(Number(els.speed.value)));
    els.sens.addEventListener('input', () => h.onSensitivity(Number(els.sens.value)));
  }

  /** enterEdit sync: mirror the session state into the controls. */
  syncSettings(view: SettingsView): void {
    const els = this.settingsEls;
    if (!els) return;
    els.modeSel.value = view.controlMode;
    els.trafficCb.checked = view.trafficVisible;
    els.moodSel.value = view.mood;
  }
}
