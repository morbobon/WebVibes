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
// S9 fills the Map panel's TITLE/GRAPHICS/MAP SETTINGS/TERRAIN sections (the
// document-facing controls — everything here persists through the doc);
// S11 fills the rest (file menu).
import { loadSlots, type ItemRecord, type PillarStyle, type ViaductDeckStyle } from '../edit/mapDoc';
import { VIEW_LAYERS } from '../edit/viewLayers'; // S22 (D9): the registry drives the VIEW section
import type { GeneratorKnobs } from '../world/roadGenerator'; // S20 (D7): ROAD section knobs
import { textureCatalog, TEX_LAYER_MAX, type TextureLayer } from '../world/terrainLayers'; // S24 (D13): TEXTURES section
import {
  roadCatalog, ROAD_LAYER_MAX, ROAD_BASE_DEFAULT, type RoadLayer, type RoadBase,
} from '../world/roadLayers'; // S26 (D14): ROAD TEXTURES section; goal batch 11: the pinned BASE STRIP rows
// Goal batch 6: the SCENERY panel's STYLES section — per-segment scenery style
// bands (vegetation belt + roadside dressing family) over track/elevation slices.
import {
  SCENERY_STYLE_IDS, SCENERY_STYLE_MAX, SCENERY_STYLE_NAMES, type SceneryStyleBand,
} from '../world/sceneryStyles';
import { SONGS, SONG_IDS } from '../audio/songs'; // S26g4: SOUND section song row
import { AMBIENCE_TYPES } from '../audio/ambience'; // S26g4: SOUND section ambience row
import type { SettingsSave } from '../game/save'; // S26g4: SOUND section patch type
import type { SoundPanelHooks } from './soundPanel'; // S26g4: the shared hooks contract
import { MODES } from '../modes/registry';

/** S27 (D16): six panels — the editor column plus the MAP split into
 *  MAP / TERRAIN / TRACK / SCENERY / PROPERTIES. S26g4 adds SOUND (the
 *  edit-mode half of the sound settings — the main-menu modal is soundPanel). */
export type EditPanelId =
  'editor' | 'map' | 'terrain' | 'track' | 'scenery' | 'properties' | 'sound';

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
    /** S13 (D4): physics-body override for the selection. */
    collider?: boolean;
  }): void;
  /** S16 (D5): compact dressing-bar actions on the selected scatter key. */
  onDressingMove(): void;
  onDressingDelete(): void;
  onDressingRestore(): void;
}

/** The selection view the panel needs — structural subset of ItemRecord.
 *  `collider` is the EFFECTIVE state (expansion plan S13/D4): main.ts
 *  resolves the record's override flag against the catalog default before
 *  it gets here — the panel never imports the catalog. */
export type ItemSelectionView =
  Pick<ItemRecord, 'rotation' | 'scale' | 'normal' | 'snapTerrain'> & {
    collider: boolean;
  } | null;

/** What main.ts must supply for the SETTINGS section (S8 §3.15/§3.16/§3.19).
 *  S26h (H3): traffic + view range moved to the VIEW section's bottom — the
 *  settings keep the session camera + the TOD/weather preview (the operator's
 *  "move TOD and weather to the bottom of settings menu"). */
export interface SettingsPanelHandlers {
  onControlMode(mode: string): void;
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
  viewRange: number; // S22 (D10): the slider mirrors the session scale
}

interface SettingsEls {
  modeSel: HTMLSelectElement;
  moodSel: HTMLSelectElement;
  weatherSel: HTMLSelectElement;
  intensity: HTMLInputElement;
  speed: HTMLInputElement;
  sens: HTMLInputElement;
}

/** S26h (H3): the VIEW section's handler set — the layer checkboxes plus the
 *  residents moved over from SETTINGS (traffic, view range) and the preset
 *  row above the toggles ("All", "Terrain mode", "Track mode"). */
export interface ViewSectionHandlers {
  onLayer(id: string, on: boolean): void;
  onTrafficVisible(v: boolean): void;
  onViewRange(scale: number): void;
  onPreset(mode: 'all' | 'terrain' | 'track'): void;
}

interface ViewEls {
  /** id → checkbox (registry order). */
  checkboxes: Map<string, HTMLInputElement>;
  trafficCb: HTMLInputElement;
  viewRange: HTMLInputElement;
}

/** S26h (H3): the top-center toolbar — PLAY TRACK (moved out of the EDITOR
 *  panel), the Control shortcut, the visibility-mode dropdown (derived from
 *  the layer state: All / Terrain mode / Track mode / Custom) and the
 *  on/off checkbox. S26i (operator 2026-12-18): the checkbox is TRAFFIC —
 *  the presets own the traffic flag (All on, Terrain/Track off) and the
 *  checkbox mirrors the VIEW row. Two-way sync: every control fires main's
 *  shared applier, and main paints the toolbar back through syncToolbar. */
export interface ToolbarHandlers {
  onControlMode(mode: string): void;
  onViewMode(mode: string): void;
  onTraffic(on: boolean): void;
  /** Goal batch 4 (sim menu): pause/resume toggle + speed (0..2). */
  onSimPauseToggle(): void;
  onSimSpeed(speed: number): void;
}

export interface ToolbarView {
  controlMode: string;
  viewMode: 'all' | 'terrain' | 'track' | 'custom';
  trafficOn: boolean;
  /** Goal batch 4 (sim menu): paused flag + speed multiplier. */
  simPaused: boolean;
  simSpeed: number;
}

interface ToolbarEls {
  modeSel: HTMLSelectElement;
  viewSel: HTMLSelectElement;
  trafficCb: HTMLInputElement;
  /** Goal batch 4 (sim menu): pause button + speed slider. */
  simPp: HTMLButtonElement;
  simSpeed: HTMLInputElement;
}

/** What main.ts must supply for the FILE section (S11; plan §3.12/§3.19).
 *  Every action routes through main's appliers — the panel is DOM only. */
export interface FilePanelHandlers {
  onNew(): void;
  onSave(): void;
  onSaveAs(): void;
  onRevert(): void;
  onLoadJson(json: string): void;
  onLoadSlot(slug: string): void;
}

/** What main.ts must supply for the Map panel sections (S9; plan §3.4/§3.12/
 *  §3.13/§3.14/§3.19). Everything here feeds the map DOCUMENT — the panel
 *  is the doc-facing twin of the session-only SETTINGS section. */
export interface MapPanelHandlers {
  onMeta(patch: { name?: string; title?: string; subtitle?: string }): void;
  onGraphics(patch: Record<string, number | boolean>): void;
  onResetGraphics(): void;
  onMapSettings(patch: {
    traffic?: {
      enabled?: boolean; density?: number; variation?: number;
      types?: ('city' | 'countryside')[];
    };
    modes?: string[];
    weather?: string[];
  }): void;
  onTrackPatch(patch: {
    terrainAmp?: number; elevAmp?: number; bankK?: number; maxBank?: number;
    terrainHalfWidth?: number; seed?: number; spawnIndex?: number;
  }): void;
  /** S17 (D1/D2): terrain model toggle / field knob / preset pack. */
  onTerrainMode(mode: string): void;
  onTerrainKnob(key: string, v: number): void;
  onTerrainPreset(name: string): void;
  /** S18 (D2): the sculpt brush — arm toggle + radius/strength/mode rows. */
  onTerrainSculptArmed(on: boolean): void;
  onTerrainSculptBrush(patch: { radius?: number; strength?: number; mode?: string }): void;
  /** S19 (D3): the ground-gap slider — the viaduct knob: above
   *  GRADING_MAX_GAP the road rides a deck + pillars, at or below it the
   *  ground grades an embankment up to the road. */
  onGroundGap(v: number): void;
  /** S26: the TRACK panel's viaduct variation rows (deck/pillar style +
   *  pillar spacing). */
  onViaductPatch(patch: {
    viaductStyle?: ViaductDeckStyle; pillarStyle?: PillarStyle; pillarSpacing?: number;
  }): void;
  /** S20 (D7): the ROAD section — knob commit (release), preset packs,
   *  explicit generate. */
  onGeneratorKnobs(patch: Partial<GeneratorKnobs>): void;
  onGeneratorPreset(name: string): void;
  onGenerateRoad(): void;
  /** D8: the TRACK section's hybrid row — place a modular kit piece (corner
    *  variant k) across the spine, or run the snap-to-edge cross solver. */
  onPlaceKit(kind: 'straight' | 'corner', k: number): void;
  onAutoCross(): void;
  /** S24 (D13): the TEXTURES section — add a layer, commit one control of a
    *  layer, remove a layer. */
  onTextureAdd(): void;
  onTextureLayerChange(i: number, key: string, value: string | number): void;
  onTextureRemove(i: number): void;
  /** S26 (D14): the ROAD TEXTURES section — same discipline as the ground
   *  layers, but the bands are arc-length metres along the spine. */
  onRoadLayerAdd(): void;
  onRoadLayerChange(i: number, key: string, value: string | number): void;
  onRoadLayerRemove(i: number): void;
  /** Goal batch 11: the pinned BASE STRIP rows (scale/relief/rough). */
  onRoadBaseChange(key: string, value: string | number): void;
  /** Goal batch 6: the STYLES section — add a scenery style band, commit one
   *  control of a band (the `elevOn` checkbox toggles the elevation slice),
   *  remove a band. Style changes rebuild the world (geometry, not uniforms). */
  onSceneryStyleAdd(): void;
  onSceneryStyleChange(i: number, key: string, value: string | number | boolean): void;
  onSceneryStyleRemove(i: number): void;
}

/** Goal batch 3 (operator 2026-12-20): the percent-band conversion context.
 *  The doc keeps metres (byte-stable saves); the TEXTURES / ROAD TEXTURES
 *  rows speak percent: the road Start/End rows map 0-100% onto the spine
 *  length, the terrain Band low/high rows map 0-100% onto the ground
 *  elevation range (lowest → highest terrain around the track). */
export interface BandCtx {
  /** Spine length in metres — the road Start/End % axis. */
  spineLength: number;
  /** Lowest terrain height around the track (metres above datum). */
  elevLo: number;
  /** Highest terrain height around the track (metres above datum). */
  elevHi: number;
}

/** Goal batch 3: the percent ↔ axis-unit conversions for the band rows. The
 *  display rounds to whole percent (the rows step 1); the write-back rounds
 *  to the doc's 2-decimal metre grain (normalizeLayer/normalizeRoadLayer's
 *  r2), so a typed percent survives the doc round-trip unchanged. */
const pctOf = (lo: number, hi: number, v: number): number =>
  hi === lo ? 0 : Math.round(((v - lo) / (hi - lo)) * 100);
const unitsOf = (lo: number, hi: number, pct: number): number =>
  Math.round((lo + (pct / 100) * (hi - lo)) * 100) / 100;

/** State the Map panel mirrors from main (enterEdit sync + post-rebuild).
 *  graphics arrives defaults-merged (getGraphics() semantics); maxBankDeg is
 *  the rad clamp expressed in degrees for the slider; spawnMax = the last
 *  valid spawn index of the live spine. */
export interface MapView {
  name: string;
  title: string;
  subtitle: string;
  graphics: Record<string, number | boolean>;
  traffic: { enabled: boolean; density: number; variation: number; types: string[] };
  modes: string[];
  weather: string[];
  terrain: {
    terrainAmp: number; elevAmp: number; bankK: number; maxBankDeg: number;
    terrainHalfWidth: number; seed: number; spawnIndex: number; spawnMax: number;
    /** S17 (D1/D2): the doc's terrain model + field knob set. */
    mode: string;
    fieldKnobs: { amp: number; wavelength: number; hills: number; corridor: number; offset: number };
    /** S18 (D2): the sculpt brush state (arm + radius/strength/mode). */
    sculptArmed: boolean;
    sculptRadius: number;
    sculptStrength: number;
    sculptMode: string;
    /** S19 (D3): the doc's ground gap — the viaduct knob's mirror. */
    groundGap: number;
    /** S26: the viaduct variation rows' mirror. */
    viaductStyle: ViaductDeckStyle; pillarStyle: PillarStyle; pillarSpacing: number;
  };
  /** S20 (D7): the ROAD section mirrors the session's generator knobs. */
  road: GeneratorKnobs;
  /** S24 (D13): the TEXTURES section mirrors the doc's layer list. */
  textureLayers: TextureLayer[];
  /** S26 (D14): the ROAD TEXTURES section mirrors the doc's road layers. */
  roadLayers: RoadLayer[];
  /** Goal batch 11: the ROAD TEXTURES section's pinned BASE STRIP record. */
  roadBase: RoadBase;
  /** Goal batch 12: the STYLES section's pinned Track-default label. */
  sceneryDefault: string;
  /** Goal batch 6: the STYLES section mirrors the doc's scenery style bands. */
  sceneryStyles: SceneryStyleBand[];
  /** Goal batch 3: the percent-band conversion context (spine length +
   *  ground elevation range) the band rows map 0-100% onto. */
  bands: BandCtx;
  /** D8: the TRACK section's hybrid readout — the doc's kit/cross census
   *  plus the picked kit piece's index (-1 = none). */
  kit: { pieces: number; crosses: number; sel: number };
  readout: string;
}

interface ItemEls {
  catalogSel: HTMLSelectElement;
  normalSel: HTMLSelectElement;
  autoplace: HTMLInputElement;
  addBtn: HTMLButtonElement;
  cloneBtn: HTMLButtonElement;
  moveBtn: HTMLButtonElement;
  snapCb: HTMLInputElement;
  colliderCb: HTMLInputElement;
  rotInputs: HTMLInputElement[];
  snapInputs: HTMLInputElement[];
  scaleInputs: HTMLInputElement[];
}

/** Section skeleton per panel (name, header label) — order is the UI order. */
const SECTIONS: Record<EditPanelId, Array<[string, string]>> = {
  editor: [
    ['file', 'FILE'],
    ['view', 'VIEW'],
    ['settings', 'SETTINGS'],
  ],
  // D16: MAP keeps Title + Configuration (the former "Map settings") +
  // Graphics; the rest of the old MAP column moved out wholesale.
  map: [
    ['title', 'TITLE'],
    ['map-settings', 'CONFIGURATION'],
    ['graphics', 'GRAPHICS'],
  ],
  // D16: terrain model/knobs/sculpt + the S24 ground-texture layer list.
  terrain: [
    ['terrain', 'TERRAIN'],
    ['textures', 'TEXTURES'],
  ],
  // D16: spline/modular placement, road elevation, loop, generator knobs.
  // S26 (D14): the road-texture layer list rides the TRACK panel (the band
  // axis is the track's arc length — the rows belong with the road, not the
  // terrain's height-band kit).
  track: [
    ['track', 'TRACK'],
    ['roads', 'ROAD TEXTURES'],
  ],
  // D16: item add controls + backdrop + environment map.
  // Goal batch 6: STYLES — the per-segment scenery style bands (the operator's
  // "add a section to scenery ... like for the terrain").
  scenery: [
    ['item', 'ITEM'],
    ['backdrop', 'BACKDROP'],
    ['envmap', 'ENV MAP'],
    ['styles', 'STYLES'],
  ],
  // D16: per-selection transform controls + the dressing readout.
  properties: [
    ['props', 'PROPERTIES'],
  ],
  // S26g4: the sound settings — the same four sections the main-menu
  // SOUND modal carries (GLOBAL / MUSIC / EFFECTS / AMBIENCE).
  sound: [
    ['global', 'GLOBAL'],
    ['music', 'MUSIC'],
    ['effects', 'EFFECTS'],
    ['ambience', 'AMBIENCE'],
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
  // S16 (D5): compact dressing bar (root-level fixed children).
  private readonly dressingBarEl: HTMLDivElement;
  private readonly dressingKeyEl: HTMLSpanElement;
  private readonly dressingMoveEl: HTMLButtonElement;
  private readonly dressingDeleteEl: HTMLButtonElement;
  private readonly dressingRestoreEl: HTMLButtonElement;
  private hintTimer = 0;
  private itemHandlers: ItemPanelHandlers | null = null;
  private itemEls: ItemEls | null = null;
  // S27 (D16): the PROPERTIES dressing readout (the compact bar's key).
  private propsSelEl: HTMLElement | null = null;
  // S27 (D16): the SCENERY/BACKDROP catalog shortcut (backdrop-filtered).
  private backdropSelEl: HTMLSelectElement | null = null;
  private settingsEls: SettingsEls | null = null;
  // S26h (H3): the VIEW section's residents (traffic + view range moved here
  // from SETTINGS) and the top-center toolbar.
  private viewEls: ViewEls | null = null;
  private toolbarEls: ToolbarEls | null = null;
  // S9 (Map panel): element registry. gfx/ms/tp maps hold the per-control
  // inputs (range or checkbox — the kind decides the event, see
  // wireMapSections); handlers close over main's appliers directly.
  private mapEls: {
    readout: HTMLElement;
    name: HTMLInputElement;
    title: HTMLInputElement;
    subtitle: HTMLInputElement;
    gfx: Map<string, HTMLInputElement>;
    typeAll: HTMLInputElement;
    typeCity: HTMLInputElement;
    typeRural: HTMLInputElement;
    trafficEnabled: HTMLInputElement;
    density: HTMLInputElement;
    variation: HTMLInputElement;
    modeCbs: Map<string, HTMLInputElement>;
    weatherCbs: Map<string, HTMLInputElement>;
    tp: Map<string, HTMLInputElement>;
    spawnSlider: HTMLInputElement;
    /** S19 (D3): the ground-gap slider — the viaduct knob's mirror (S26:
     *  rides the TRACK panel now). */
    gapSlider: HTMLInputElement;
    // S26: the TRACK panel's viaduct variation rows.
    vdStyle: HTMLSelectElement;
    vdPillar: HTMLSelectElement;
    vdSpacing: HTMLInputElement;
    // S17 (D1/D2): terrain model toggle + field knob rows.
    tpModeSel: HTMLSelectElement;
    tpField: Map<string, HTMLInputElement>;
    // S18 (D2): the sculpt brush arm checkbox + radius/strength/mode rows.
    sculptCb: HTMLInputElement;
    sculptEls: Map<string, HTMLInputElement | HTMLSelectElement>;
    // S20 (D7): the ROAD section's knob rows + the loop checkbox.
    rd: Map<string, HTMLInputElement | HTMLSelectElement>;
    rdLoop: HTMLInputElement;
    // D8: the hybrid readout + the corner-variant selector.
    d8Readout: HTMLElement;
    d8K: HTMLSelectElement;
  } | null = null;
  // S24 (D13): the TEXTURES section's row builder — wireMapSections closes
  // over the section body + the handlers; syncMap re-invokes it with the
  // doc's layer list (add/remove rebuild, control commits update in place).
  // Goal batch 3: the builder also takes the percent-band conversion context.
  private rebuildTexRows: ((layers: TextureLayer[], bands: BandCtx) => void) | null = null;
  /** S26 (D14): the ROAD TEXTURES row builder — wireMapSections closes over
   *  the handlers; syncMap re-invokes it with the doc's road-layer list. */
  private rebuildRoadRows: ((layers: RoadLayer[], bands: BandCtx, base: RoadBase) => void) | null = null;
  // Goal batch 6: the STYLES rows mirror the doc's scenery style bands.
  private rebuildStyleRows: ((styles: SceneryStyleBand[], bands: BandCtx, defaultLabel: string) => void) | null = null;
  // S10 (Editor panel): the map dropdown — built-ins + registered customs.
  private mapSelEl: HTMLSelectElement | null = null;
  private mapSelProvider: (() => string[]) | null = null;
  // S11 (FILE section): handlers + the slot-list box (rebuilt on section
  // open via main's onSectionToggle, §8 discipline — the catalog's twin).
  private fileHandlers: FilePanelHandlers | null = null;
  private fileSlotsEl: HTMLElement | null = null;
  private hasSel = false;
  private moving = false;

  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'edit-panels';
    const panel = (id: EditPanelId, label: string, extra = ''): string => `
      <div class="edit-panel" data-panel="${id}">
        <div class="edit-panel-title">${label}</div>
        ${extra}
        ${SECTIONS[id].map(([name, head]) => `
        <section class="edit-section" data-section="${name}">
          <div class="edit-section-head" data-head="${name}">${head}</div>
          <div class="edit-section-body" data-body="${name}"></div>
        </section>`).join('')}
      </div>`;
    // S10 (§3.5 / build-plan review finding 1): the map dropdown rides ABOVE
    // the Editor panel's sections — the "maps chosen freely" control.
    this.root.innerHTML =
      // Operator 2026-12-17: two columns — EDITOR + MAP on the LEFT,
      // TERRAIN / TRACK / SCENERY / PROPERTIES on the RIGHT.
      `<div class="edit-col" data-col="left">` +
      panel('editor', 'EDITOR', `
        <div class="edit-map-row">
          <span class="edit-map-label">MAP</span>
          <select class="edit-map-select" data-map-select
            title="Switch the edited map (built-ins + registered customs)"></select>
        </div>`) +
      panel('map', 'MAP') +
      `</div>` +
      `<div class="edit-col" data-col="right">` +
      panel('terrain', 'TERRAIN') +
      panel('track', 'TRACK') +
      panel('scenery', 'SCENERY') +
      panel('properties', 'PROPERTIES') +
      panel('sound', 'SOUND') + // S26g4: the sound settings column
      `</div>` +
      // S26h (H3): the top-center slim toolbar — PLAY TRACK (moved out of the
      // EDITOR panel), the Control shortcut, the derived visibility-mode
      // dropdown and the Traffic on/off (S26i: was Terrain — the presets own
      // traffic now). Fixed-position child like the hint line: escapes the
      // columns, rides the root's edit-mode gate.
      `<div class="edit-toolbar" data-toolbar>` +
        `<button data-play-track title="Save the session doc and race the track as it stands">▶ PLAY TRACK</button>` +
        `<label>Control` +
          `<select data-tb-mode title="Camera control mode (mirrors the SETTINGS select, two-way)">` +
            `<option value="free">Free</option>` +
            `<option value="followRandom">Follow random</option>` +
            `<option value="followPick">Pick to follow</option>` +
            `<option value="freeDrive">Free drive</option>` +
          `</select>` +
        `</label>` +
        `<label>View` +
          `<select data-tb-view title="Visibility preset — for each mode ONLY that view is on, everything else off">` +
            `<option value="all">All</option>` +
            `<option value="terrain">Terrain mode</option>` +
            `<option value="track">Track mode</option>` +
            `<option value="custom" disabled>Custom</option>` +
          `</select>` +
        `</label>` +
        `<label><input type="checkbox" data-tb-traffic checked> Traffic</label>` +
        // Goal batch 4 (sim menu): a second menu to the RIGHT of the
        // existing controls — pause/resume + a speed slider (0..2, step 0.1;
        // 0 ≈ paused, 1 real time, 2 double). Grouped + dividered so it
        // reads as its own menu; the button glyph mirrors the paused state.
        `<span class="edit-sim-group">` +
          `<button data-sim-pp title="Pause the simulation">⏸</button>` +
          `<label>Speed` +
            `<input type="range" data-sim-speed min="0" max="2" step="0.1" value="1" title="Simulation speed — 0 paused, 1 real time, 2 double">` +
          `</label>` +
        `</span>` +
      `</div>` +
      // Persistent controls line (operator 2026-12-16: mouse input felt dead
      // in edit mode — mouse-look hid behind the X key with no on-screen cue).
      // Fixed-position child: escapes the right column, rides the root's
      // display:none/show gate so it only exists in edit mode.
      `<div class="edit-controls-hint">WASD fly · X mouse look · drag LMB/RMB look · click pick/place · RMB cancel · wheel rotates selection</div>` +
      // S16 (D5): compact dressing bar (Move / Delete / Restore) — fixed
      // child like the hint line: rides the root's edit-mode gate.
      `<div class="edit-dressing-bar" data-dressing-bar hidden>` +
        `<span data-dressing-key></span>` +
        `<button data-dressing-move title="Drag the dressing with the ghost">Move</button>` +
        `<button data-dressing-delete title="Write a removed delta over the scatter">Delete</button>` +
        `<button data-dressing-restore title="Clear the delta over this key">Restore</button>` +
      `</div>` +
      `<div class="edit-hint" data-hint></div>`;
    document.body.appendChild(this.root);
    this.hintEl = this.root.querySelector('[data-hint]') as HTMLDivElement;
    this.mapSelEl = this.root.querySelector('[data-map-select]') as HTMLSelectElement;
    this.dressingBarEl = this.root.querySelector('[data-dressing-bar]') as HTMLDivElement;
    this.dressingKeyEl = this.root.querySelector('[data-dressing-key]') as HTMLSpanElement;
    this.dressingMoveEl = this.root.querySelector('[data-dressing-move]') as HTMLButtonElement;
    this.dressingDeleteEl = this.root.querySelector('[data-dressing-delete]') as HTMLButtonElement;
    this.dressingRestoreEl = this.root.querySelector('[data-dressing-restore]') as HTMLButtonElement;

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
    this.refreshMapSelect(); // S10 §8 discipline: options rebuild on every open
  }
  hide(): void {
    this.root.classList.remove('show');
    window.clearTimeout(this.hintTimer);
    this.hintEl.classList.remove('show');
  }
  get visible(): boolean { return this.root.classList.contains('show'); }

  /** Operator 2026-12-17: open one section by panel + name (the world-pick
   *  router activates the picked kind's panel). Idempotent; the head-click
   *  toggle discipline and the onSectionToggle notification ride with it. */
  openSection(panel: EditPanelId, name: string): void {
    const head = this.root.querySelector(
      `[data-panel="${panel}"] [data-head="${name}"]`,
    ) as HTMLElement | null;
    const sec = head?.closest('.edit-section');
    if (sec && !sec.classList.contains('open')) {
      sec.classList.add('open');
      this.onSectionToggle?.(panel, name, true);
    }
  }

  // ── Map dropdown (build plan S10; plan §3.5 "maps chosen freely") ─────────
  // Options = main's provider list (built-in menu tracks + registered
  // customs). Rebuilt on show() (§8 discipline — the catalog dropdown's
  // twin) and on every syncMapSelect; a programmatic .value write fires no
  // events, so the panel and main never ping-pong.

  /** Operator 2026-12-17: bind the EDITOR panel's PLAY TRACK button. */
  wirePlayTrack(onPlay: () => void): void {
    this.root.querySelector('[data-play-track]')
      ?.addEventListener('click', onPlay);
  }

  /** Wire the dropdown: provider = the id list, onSelect = main's selectMap. */
  wireMapSelect(provider: () => string[], onSelect: (id: string) => void): void {
    this.mapSelProvider = provider;
    if (!this.mapSelEl) return;
    this.mapSelEl.addEventListener('change',
      () => onSelect(this.mapSelEl?.value ?? ''));
    this.refreshMapSelect();
  }

  /** Rebuild the options from the provider; `selectId` (when given) moves
   *  the selection (enterEdit / selectMap / registration keep panel == world).
   *  Without it the current value is preserved when still valid. */
  refreshMapSelect(selectId?: string): void {
    const sel = this.mapSelEl;
    if (!sel || !this.mapSelProvider) return;
    const ids = this.mapSelProvider();
    const keep = selectId ?? sel.value;
    sel.innerHTML = ids.map((id) => `<option value="${id}">${id}</option>`).join('');
    if (ids.includes(keep)) sel.value = keep;
  }

  // ── FILE section (build plan S11; plan §3.12/§3.19) ───────────────────────
  // New / Save / Save As… / Revert buttons + the load-file input + the slot
  // list. Every action routes through main's handlers; the slot list rebuilds
  // when the section opens (§8 discipline — main's onSectionToggle calls
  // refreshSlotList) and after a save.

  wireFileSections(h: FilePanelHandlers): void {
    this.fileHandlers = h;
    const body = this.bodyEl('editor', 'file');
    if (!body) return;
    body.innerHTML = `
      <div class="edit-item-row">
        <button data-file-new>New</button>
        <button data-file-save>Save</button>
        <button data-file-saveas>Save As…</button>
        <button data-file-revert>Revert</button>
      </div>
      <div class="edit-item-row">
        <label>Load file
          <input type="file" data-file-input accept=".json,application/json">
        </label>
      </div>
      <div class="edit-item-row" data-file-slots></div>
      <div class="edit-item-note">Save writes map-&lt;slug&gt;.json + a browser slot; Revert undoes to the last save.</div>`;
    const q = <T extends HTMLElement>(sel: string): T => body.querySelector(sel) as T;
    const btn = (sel: string, fn: () => void): void => {
      q<HTMLButtonElement>(sel).addEventListener('click', fn);
    };
    btn('[data-file-new]', () => h.onNew());
    btn('[data-file-save]', () => h.onSave());
    btn('[data-file-saveas]', () => h.onSaveAs());
    btn('[data-file-revert]', () => h.onRevert());
    // The file input: read the pick, hand the text to main, then clear the
    // value so re-picking the SAME file fires change again.
    const input = q<HTMLInputElement>('[data-file-input]');
    input.addEventListener('change', () => {
      const f = input.files?.[0];
      if (!f) return;
      void f.text().then((t) => h.onLoadJson(t));
      input.value = '';
    });
    this.fileSlotsEl = q('[data-file-slots]');
  }

  /** Rebuild the slot list from localStorage (called on section open + after
   *  a save). Each slot renders as a button keyed by its slug. */
  refreshSlotList(): void {
    const box = this.fileSlotsEl;
    if (!box) return;
    const slots = loadSlots();
    const entries = Object.entries(slots);
    box.innerHTML = '';
    if (entries.length === 0) {
      box.innerHTML = '<span class="edit-item-note">No saved maps yet — Save writes a slot.</span>';
      return;
    }
    for (const [slug, doc] of entries) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.fileSlot = slug;
      b.textContent = doc.meta.name || slug;
      b.title = doc.meta.title ? `${doc.meta.title} · ${slug}` : slug;
      b.addEventListener('click', () => this.fileHandlers?.onLoadSlot(slug));
      box.appendChild(b);
    }
  }

  /** Transient hint popup (S6 clone hint, S7 "no space found", …). */
  /** S16 (D5): show/hide the compact dressing bar. `removed` swaps Delete
   *  for Restore (the key carries a removed delta). null hides the bar. */
  setDressingSelection(key: string | null, removed: boolean): void {
    this.dressingBarEl.hidden = key === null;
    // S27 (D16): the PROPERTIES readout mirrors the bar's key.
    if (this.propsSelEl) this.propsSelEl.textContent = key ?? '—';
    if (key === null) return;
    this.dressingKeyEl.textContent = key;
    this.dressingDeleteEl.hidden = removed;
    this.dressingRestoreEl.hidden = !removed;
  }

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
  // S27 (D16): the section splits across two panels — SCENERY/ITEM keeps the
  // ADD controls (catalog, direction, autoplace, Add/Clone/Move), while the
  // per-selection transform block (snap, collider, rot/scale sliders) moves
  // to PROPERTIES/PROPERTIES. One handler object wires both; the element
  // registry spans the two bodies exactly as before.
  wireItemSection(h: ItemPanelHandlers): void {
    this.itemHandlers = h;
    const body = this.bodyEl('scenery', 'item');
    const propsBody = this.bodyEl('properties', 'props');
    if (!body || !propsBody) return;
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
        <button data-item-clone disabled title="Select an item in the world first">Clone</button>
        <button data-item-move disabled title="Select an item in the world first">Move</button>
      </div>
      <!-- Operator 2026-12-16: clicking the visible scenery and getting
           nothing read as a broken editor — say what is selectable. -->
      <div class="edit-item-note">Click a placed item or a track tree/rock to
        select it — Clone/Move light up on item selection; a selected dressing
        instance shows the compact bar (Move / Delete / Restore), and the wheel
        over any selection rotates it (Shift = 1° fine). The transform
        controls live in the PROPERTIES panel.</div>`;
    propsBody.innerHTML = `
      <div class="edit-item-row">
        <label><input type="checkbox" data-item-snap checked> Snap to terrain</label>
        <!-- S13 (D4): per-item physics-body override. The checkbox shows the
             EFFECTIVE state (catalog default until toggled); toggling writes
             the explicit flag into the record. -->
        <label title="Physics body for this item — the player car collides with it"><input type="checkbox" data-item-collider checked> Collider</label>
      </div>
      <div class="edit-item-grid" data-item-rot></div>
      <div class="edit-item-grid" data-item-scale></div>
      <div class="edit-item-row"><span>Dressing</span><span data-props-sel>—</span></div>
      <div class="edit-item-note">Rotation/scale of the current selection; the
        per-axis checkboxes quantise to the 15° grid. The readout names the
        selected dressing instance — the compact bar carries its Move / Delete
        / Restore. No adjustable settings for v1 items (§3.7).</div>`;

    const q = <T extends HTMLElement>(sel: string): T =>
      (body.querySelector(sel) ?? propsBody.querySelector(sel)) as T;
    const AXES = ['X', 'Y', 'Z'];
    const rotBox = propsBody.querySelector<HTMLElement>('[data-item-rot]')!;
    const scaleBox = propsBody.querySelector<HTMLElement>('[data-item-scale]')!;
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
      colliderCb: q('[data-item-collider]'),
      rotInputs: AXES.map((_, i) => q(`[data-item-rot="${i}"]`)),
      snapInputs: AXES.map((_, i) => q(`[data-item-rotsnap="${i}"]`)),
      scaleInputs: AXES.map((_, i) => q(`[data-item-scale="${i}"]`)),
    };
    this.itemEls = els;
    this.propsSelEl = propsBody.querySelector('[data-props-sel]');

    els.addBtn.addEventListener('click',
      () => h.onAdd(els.catalogSel.value, els.normalSel.value, els.autoplace.checked));
    els.autoplace.addEventListener('change', () => this.syncAddLabel());
    els.cloneBtn.addEventListener('click', () => h.onClone());
    els.moveBtn.addEventListener('click', () => h.onMove());
    // S16 (D5): the compact bar rides the root, but its handlers come from
    // the same panel wiring object.
    this.dressingMoveEl.addEventListener('click', () => h.onDressingMove());
    this.dressingDeleteEl.addEventListener('click', () => h.onDressingDelete());
    this.dressingRestoreEl.addEventListener('click', () => h.onDressingRestore());
    els.snapCb.addEventListener('change', () => h.onTransform({ snapTerrain: els.snapCb.checked }));
    els.colliderCb.addEventListener('change', () => h.onTransform({ collider: els.colliderCb.checked }));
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

  /** S27 (D16): repopulate the BACKDROP shortcut — the catalog filtered to
   *  backdrop entries. Same §8 discipline as refreshItemCatalog (banks
   *  resolve late; main re-invokes this when the section opens). */
  refreshBackdropCatalog(): void {
    const sel = this.backdropSelEl;
    if (!sel || !this.itemHandlers) return;
    const prev = sel.value;
    sel.innerHTML = '';
    const entries = this.itemHandlers.catalogEntries()
      .filter((e) => e.id.includes('backdrop'));
    for (const e of entries) {
      const o = document.createElement('option');
      o.value = e.id;
      o.textContent = e.label;
      sel.appendChild(o);
    }
    if (prev && entries.some((e) => e.id === prev)) sel.value = prev;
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
    for (const el of [...els.rotInputs, ...els.snapInputs, ...els.scaleInputs, els.snapCb, els.colliderCb]) {
      el.disabled = !this.hasSel;
    }
    if (rec) {
      els.rotInputs.forEach((s, i) => { s.value = String(rec.rotation[i]); });
      els.scaleInputs.forEach((s, i) => { s.value = String(rec.scale[i]); });
      els.snapCb.checked = rec.snapTerrain;
      els.colliderCb.checked = rec.collider; // effective state (S13/D4)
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
  // Control-mode select + camera-speed/sensitivity sliders, then (S26h H3,
  // operator 2026-12-18) the TOD + weather preview rows at the BOTTOM.
  // Traffic + view range moved to the VIEW section. Everything here is
  // SESSION-ONLY (§3.16): the handlers feed live previews, never the doc.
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
        <span>Speed</span>
        <input type="range" data-set-speed min="5" max="150" step="1" value="40">
      </div>
      <div class="edit-item-row">
        <span>Sensitivity</span>
        <input type="range" data-set-sens min="0.02" max="0.4" step="0.01" value="0.12">
      </div>
      <div class="edit-item-row">
        <label>Time of day
          <select data-set-mood>
            <option value="neutral">Neutral</option>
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
      </div>`;

    const q = <T extends HTMLElement>(sel: string): T =>
      body.querySelector(sel) as T;
    const els: SettingsEls = {
      modeSel: q('[data-set-mode]'),
      moodSel: q('[data-set-mood]'),
      weatherSel: q('[data-set-weather]'),
      intensity: q('[data-set-intensity]'),
      speed: q('[data-set-speed]'),
      sens: q('[data-set-sens]'),
    };
    this.settingsEls = els;

    els.modeSel.addEventListener('change', () => h.onControlMode(els.modeSel.value));
    els.moodSel.addEventListener('change', () => h.onMood(els.moodSel.value));
    const fireWeather = (): void =>
      h.onWeather(els.weatherSel.value, Number(els.intensity.value));
    els.weatherSel.addEventListener('change', fireWeather);
    els.intensity.addEventListener('input', fireWeather);
    els.speed.addEventListener('input', () => h.onSpeed(Number(els.speed.value)));
    els.sens.addEventListener('input', () => h.onSensitivity(Number(els.sens.value)));
  }

  /** S22 (D9): the VIEW section — one checkbox per registry layer, in
   *  registry order. Toggles are editor-only session state (main restores
   *  every layer on the way out). S26h (H3): the preset row rides ABOVE the
   *  toggles ("All" / "Terrain mode" / "Track mode" — each exclusive: only
   *  that view stays on), and traffic + view range moved in from SETTINGS to
   *  the BOTTOM. */
  wireViewSection(h: ViewSectionHandlers): void {
    const body = this.bodyEl('editor', 'view');
    if (!body) return;
    body.innerHTML = `
      <div class="edit-item-row edit-view-presets" data-view-presets>
        <button data-vp="all" title="Show every layer">All</button>
        <button data-vp="terrain" title="Only the terrain layer stays on">Terrain mode</button>
        <button data-vp="track" title="Only the track layers (ribbon, kit roads, signs) stay on">Track mode</button>
      </div>` +
      VIEW_LAYERS.map((def) => `
      <div class="edit-item-row">
        <label><input type="checkbox" data-view-layer="${def.id}" checked> ${def.label}</label>
      </div>`).join('') + `
      <div class="edit-item-row">
        <label><input type="checkbox" data-set-traffic checked> Traffic</label>
      </div>
      <div class="edit-item-row">
        <span>View range</span>
        <input type="range" data-set-viewrange min="1" max="4" step="0.5" value="4"
               title="Scales chunk streaming + fog far + camera far (editor default: full)">
      </div>`;

    const q = <T extends HTMLElement>(sel: string): T =>
      body.querySelector(sel) as T;
    const checkboxes = new Map<string, HTMLInputElement>();
    for (const cb of body.querySelectorAll<HTMLInputElement>('[data-view-layer]')) {
      checkboxes.set(cb.dataset.viewLayer as string, cb);
      cb.addEventListener('change', () => h.onLayer(cb.dataset.viewLayer as string, cb.checked));
    }
    for (const btn of body.querySelectorAll<HTMLButtonElement>('[data-vp]')) {
      btn.addEventListener('click',
        () => h.onPreset(btn.dataset.vp as 'all' | 'terrain' | 'track'));
    }
    const trafficCb = q<HTMLInputElement>('[data-set-traffic]');
    const viewRange = q<HTMLInputElement>('[data-set-viewrange]');
    trafficCb.addEventListener('change', () => h.onTrafficVisible(trafficCb.checked));
    viewRange.addEventListener('input', () => h.onViewRange(Number(viewRange.value)));
    this.viewEls = { checkboxes, trafficCb, viewRange };
  }

  /** enterEdit sync: paint the checkboxes from the state registry (S26h H2 —
   *  main resets the registry to all-on on entry, so this shows all-checked;
   *  the toolbar dropdown derives from the same snapshot). */
  syncViewLayers(states: Record<string, boolean>): void {
    const els = this.viewEls;
    if (!els) return;
    for (const [id, cb] of els.checkboxes) cb.checked = states[id] ?? true;
  }

  /** S26h (H3): the toolbar's wiring — Control shortcut, visibility-mode
   *  dropdown, Traffic checkbox (S26i: was Terrain). PLAY TRACK keeps its
   *  own wirePlayTrack binding (the button moved to the toolbar; the query
   *  is root-level). */
  wireToolbar(h: ToolbarHandlers): void {
    const modeSel = this.root.querySelector('[data-tb-mode]') as HTMLSelectElement | null;
    const viewSel = this.root.querySelector('[data-tb-view]') as HTMLSelectElement | null;
    const trafficCb = this.root.querySelector('[data-tb-traffic]') as HTMLInputElement | null;
    const simPp = this.root.querySelector('[data-sim-pp]') as HTMLButtonElement | null;
    const simSpeed = this.root.querySelector('[data-sim-speed]') as HTMLInputElement | null;
    if (!modeSel || !viewSel || !trafficCb || !simPp || !simSpeed) return;
    modeSel.addEventListener('change', () => h.onControlMode(modeSel.value));
    viewSel.addEventListener('change', () => h.onViewMode(viewSel.value));
    trafficCb.addEventListener('change', () => h.onTraffic(trafficCb.checked));
    // Goal batch 4 (sim menu): pause toggle + speed slider.
    simPp.addEventListener('click', () => h.onSimPauseToggle());
    simSpeed.addEventListener('input', () => h.onSimSpeed(Number(simSpeed.value)));
    this.toolbarEls = { modeSel, viewSel, trafficCb, simPp, simSpeed };
  }

  /** S26h (H3): mirror the session state into the toolbar. The Custom
   *  option is disabled (never user-pickable) — main selects it
   *  programmatically when the layer state matches no preset. */
  syncToolbar(view: ToolbarView): void {
    const els = this.toolbarEls;
    if (!els) return;
    els.modeSel.value = view.controlMode;
    els.viewSel.value = view.viewMode;
    els.trafficCb.checked = view.trafficOn;
    // Goal batch 4 (sim menu): the glyph mirrors the paused state, the slider
    // mirrors the speed. Programmatic writes fire no events.
    els.simPp.textContent = view.simPaused ? '▶' : '⏸';
    els.simPp.title = view.simPaused ? 'Resume the simulation' : 'Pause the simulation';
    els.simSpeed.value = String(view.simSpeed);
  }

  /** enterEdit sync: mirror the session state into the controls (traffic +
   *  view range live in the VIEW section since S26h H3 — the registries
   *  hold their element refs wherever the rows sit). */
  syncSettings(view: SettingsView): void {
    const els = this.settingsEls;
    if (!els) return;
    els.modeSel.value = view.controlMode;
    els.moodSel.value = view.mood;
    if (this.viewEls) {
      this.viewEls.trafficCb.checked = view.trafficVisible;
      this.viewEls.viewRange.value = String(view.viewRange);
    }
  }

  // ── SOUND section (S26g4: the operator's "proper sounds (with its own UI
  // panel in edit mode)") — GLOBAL / MUSIC / EFFECTS / AMBIENCE over the
  // meta-save's sound block, the edit-mode half of the sound settings (the
  // main-menu modal is soundPanel.ts; both ride the same hooks contract). ──
  private soundHandlers: SoundPanelHooks | null = null;
  private soundEls: {
    master: HTMLInputElement; music: HTMLInputElement; sfx: HTMLInputElement;
    ambienceLevel: HTMLInputElement; musicOn: HTMLInputElement;
    trafficOn: HTMLInputElement; honksOn: HTMLInputElement;
    song: HTMLSelectElement; timbre: HTMLSelectElement; ambience: HTMLSelectElement;
  } | null = null;

  wireSoundSection(h: SoundPanelHooks): void {
    this.soundHandlers = h;
    const g = this.bodyEl('sound', 'global');
    if (g) g.innerHTML = `
      <div class="edit-item-row">
        <span>Master</span>
        <input type="range" data-snd-ed="master" min="0" max="1" step="0.01">
      </div>`;
    const m = this.bodyEl('sound', 'music');
    if (m) m.innerHTML = `
      <div class="edit-item-row">
        <label><input type="checkbox" data-snd-ed="musicOn"> Music</label>
      </div>
      <div class="edit-item-row">
        <span>Music level</span>
        <input type="range" data-snd-ed="music" min="0" max="1" step="0.01">
      </div>
      <div class="edit-item-row">
        <label>Song
          <select data-snd-ed="song">${SONG_IDS.map((id) =>
            `<option value="${id}">${SONGS[id].title.toUpperCase()}</option>`).join('')}</select>
        </label>
      </div>
      <div class="edit-item-row">
        <label>Timbre
          <select data-snd-ed="timbre">
            <option value="synthwave">Synthwave</option>
            <option value="c64">C64</option>
          </select>
        </label>
      </div>`;
    const e = this.bodyEl('sound', 'effects');
    if (e) e.innerHTML = `
      <div class="edit-item-row">
        <span>Effects level</span>
        <input type="range" data-snd-ed="sfx" min="0" max="1" step="0.01">
      </div>
      <div class="edit-item-row">
        <label><input type="checkbox" data-snd-ed="trafficOn"> Traffic bed</label>
      </div>
      <div class="edit-item-row">
        <label><input type="checkbox" data-snd-ed="honksOn"> Honks</label>
      </div>`;
    const a = this.bodyEl('sound', 'ambience');
    if (a) a.innerHTML = `
      <div class="edit-item-row">
        <label>Bed type
          <select data-snd-ed="ambience">
            <option value="auto">Auto (follows track)</option>
            ${AMBIENCE_TYPES.map((t) =>
              `<option value="${t}">${t[0].toUpperCase()}${t.slice(1)}</option>`).join('')}
          </select>
        </label>
      </div>
      <div class="edit-item-row">
        <span>Ambience level</span>
        <input type="range" data-snd-ed="ambienceLevel" min="0" max="1" step="0.01">
      </div>`;

    const q = <T extends HTMLElement>(sel: string): T =>
      this.root.querySelector(sel) as T;
    const els: NonNullable<typeof this.soundEls> = {
      master: q('[data-snd-ed="master"]'),
      music: q('[data-snd-ed="music"]'),
      sfx: q('[data-snd-ed="sfx"]'),
      ambienceLevel: q('[data-snd-ed="ambienceLevel"]'),
      musicOn: q('[data-snd-ed="musicOn"]'),
      trafficOn: q('[data-snd-ed="trafficOn"]'),
      honksOn: q('[data-snd-ed="honksOn"]'),
      song: q('[data-snd-ed="song"]'),
      timbre: q('[data-snd-ed="timbre"]'),
      ambience: q('[data-snd-ed="ambience"]'),
    };
    this.soundEls = els;

    for (const key of ['master', 'music', 'sfx', 'ambienceLevel'] as const) {
      els[key].addEventListener('input', () => {
        h.setSettings({ [key]: Number(els[key].value) } as Partial<SettingsSave>);
      });
    }
    for (const key of ['musicOn', 'trafficOn', 'honksOn'] as const) {
      els[key].addEventListener('change', () => {
        h.setSettings({ [key]: els[key].checked } as Partial<SettingsSave>);
      });
    }
    els.song.addEventListener('change', () => {
      h.setSettings({ song: els.song.value as SettingsSave['song'] });
    });
    els.timbre.addEventListener('change', () => h.setC64(els.timbre.value === 'c64'));
    els.ambience.addEventListener('change', () => {
      const v = els.ambience.value;
      h.setSettings({
        ambience: v === 'auto' || (AMBIENCE_TYPES as readonly string[]).includes(v)
          ? v as SettingsSave['ambience'] : 'auto',
      });
    });
  }

  /** enterEdit sync: mirror the saved sound settings into the controls. */
  syncSound(): void {
    const els = this.soundEls;
    const h = this.soundHandlers;
    if (!els || !h) return;
    const s = h.getSettings();
    els.master.value = String(s.master);
    els.music.value = String(s.music);
    els.sfx.value = String(s.sfx);
    els.ambienceLevel.value = String(s.ambienceLevel);
    els.musicOn.checked = s.musicOn;
    els.trafficOn.checked = s.trafficOn;
    els.honksOn.checked = s.honksOn;
    els.song.value = s.song;
    els.timbre.value = h.getC64() ? 'c64' : 'synthwave';
    els.ambience.value = s.ambience;
  }

  // ── Map panel sections (build plan S9; plan §3.4/§3.12/§3.13/§3.14/§3.19) ──
  // TITLE (meta textboxes), GRAPHICS (grouped Lighting/Effects/Post rows +
  // reset-to-defaults), MAP SETTINGS (traffic enable/density/variation/type
  // groups + game modes from the MODES registry + weather set), TERRAIN
  // (the TrackDef knobs — "terrain editor lite"). Everything here writes the
  // map document through main's handlers; the session-only previews live in
  // the SETTINGS section instead (§3.16).
  //
  // Event cadence: meta textboxes fire on 'change' (commit on blur/Enter —
  // no patch storms per keystroke); graphics rows fire on 'input' (live
  // preview, cheap); density/variation fire on 'input' (main debounces the
  // fleet rebuild 300 ms, §3.13); TERRAIN sliders fire on 'change' ONLY —
  // a patch rebuilds the whole world (ring + spine + settle + fleet), far
  // too heavy for per-pixel drags.
  wireMapSections(h: MapPanelHandlers): void {
    // ── TITLE ──
    const titleBody = this.bodyEl('map', 'title');
    let nameEl: HTMLInputElement, titleEl: HTMLInputElement, subtitleEl: HTMLInputElement;
    if (titleBody) {
      titleBody.innerHTML = `
        <div class="edit-item-row">
          <span>Name</span>
          <input type="text" data-map="name" spellcheck="false">
        </div>
        <div class="edit-item-row">
          <span>Title</span>
          <input type="text" data-map="title" spellcheck="false">
        </div>
        <div class="edit-item-row">
          <span>Subtitle</span>
          <input type="text" data-map="subtitle" spellcheck="false">
        </div>
        <div class="edit-item-note">Name drives the save slug + duplicate check; title/subtitle ride the map card.</div>`;
      nameEl = titleBody.querySelector('[data-map="name"]') as HTMLInputElement;
      titleEl = titleBody.querySelector('[data-map="title"]') as HTMLInputElement;
      subtitleEl = titleBody.querySelector('[data-map="subtitle"]') as HTMLInputElement;
      nameEl.addEventListener('change', () => h.onMeta({ name: nameEl.value }));
      titleEl.addEventListener('change', () => h.onMeta({ title: titleEl.value }));
      subtitleEl.addEventListener('change', () => h.onMeta({ subtitle: subtitleEl.value }));
    } else {
      nameEl = document.createElement('input');
      titleEl = document.createElement('input');
      subtitleEl = document.createElement('input');
    }

    // §3.19 geometry readout under the Map panel title.
    const panelTitle = this.root.querySelector('[data-panel="map"] .edit-panel-title');
    const readout = document.createElement('div');
    readout.className = 'edit-item-note';
    readout.textContent = '—';
    panelTitle?.after(readout);

    // ── GRAPHICS ──
    const gfxBody = this.bodyEl('map', 'graphics');
    const gfx = new Map<string, HTMLInputElement>();
    if (gfxBody) {
      gfxBody.innerHTML = `
        <details class="edit-gfx-group" open>
          <summary>Lighting</summary>
          <div class="edit-item-row"><span>Sun</span><input type="range" data-gfx="sunIntensity" min="0" max="3" step="0.05"></div>
          <div class="edit-item-row"><span>Ambient</span><input type="range" data-gfx="hemiIntensity" min="0" max="3" step="0.05"></div>
        </details>
        <details class="edit-gfx-group" open>
          <summary>Effects</summary>
          <div class="edit-item-row"><label><input type="checkbox" data-gfx="ao"> Ambient occlusion</label></div>
          <div class="edit-item-row"><span>AO scale</span><input type="range" data-gfx="aoScale" min="0.25" max="1" step="0.05"></div>
          <div class="edit-item-row"><span>SSR</span><input type="range" data-gfx="ssr" min="0" max="1" step="0.05"></div>
          <div class="edit-item-row"><span>Haze</span><input type="range" data-gfx="haze" min="0" max="1" step="0.05"></div>
        </details>
        <details class="edit-gfx-group" open>
          <summary>Post</summary>
          <div class="edit-item-row"><span>Exposure</span><input type="range" data-gfx="exposure" min="0.2" max="2.5" step="0.01"></div>
          <div class="edit-item-row"><span>Bloom str</span><input type="range" data-gfx="bloomStrength" min="0" max="1.5" step="0.01"></div>
          <div class="edit-item-row"><span>Bloom thr</span><input type="range" data-gfx="bloomThreshold" min="0" max="2" step="0.01"></div>
          <div class="edit-item-row"><span>Bloom rad</span><input type="range" data-gfx="bloomRadius" min="0" max="1.5" step="0.01"></div>
          <div class="edit-item-row"><label><input type="checkbox" data-gfx="flare"> Lens flare</label></div>
        </details>
        <div class="edit-item-row">
          <button data-map-gfx-reset>Reset graphics to defaults</button>
        </div>
        <div class="edit-item-note">Saved per map (§3.12). Mood switches re-base exposure/lighting — previews stay session-only (§3.16).</div>`;
      for (const el of gfxBody.querySelectorAll('[data-gfx]')) {
        gfx.set((el as HTMLElement).getAttribute('data-gfx')!, el as HTMLInputElement);
      }
      (gfxBody.querySelector('[data-map-gfx-reset]') as HTMLButtonElement)
        .addEventListener('click', () => h.onResetGraphics());
    }

    // ── SCENERY / ENV MAP (S27 D16): the environment intensity rides here —
    // the map's IBL strength, not a post/lighting knob. The data-gfx key is
    // unchanged, so the doc key + the graphics reset keep working.
    const envBody = this.bodyEl('scenery', 'envmap');
    if (envBody) {
      envBody.innerHTML = `
        <div class="edit-item-row"><span>Env</span><input type="range" data-gfx="envIntensity" min="0" max="3" step="0.05"></div>
        <div class="edit-item-note">Environment-map intensity — the scene's IBL
          strength. Mood switches re-bake the map itself (§3.16); this scales
          what the bake contributes.</div>`;
      const el = envBody.querySelector('[data-gfx]') as HTMLInputElement | null;
      if (el) gfx.set(el.getAttribute('data-gfx')!, el);
    }

    // ── SCENERY / BACKDROP (S27 D16): a catalog shortcut for the placeable
    // backdrop entries (city:backdrop_*). The Add button routes through the
    // ITEM section's onAdd — autoplace off, so it arms click-to-place.
    const bdBody = this.bodyEl('scenery', 'backdrop');
    if (bdBody) {
      bdBody.innerHTML = `
        <div class="edit-item-row">
          <select data-bd-catalog title="Backdrop entries from the item catalog"></select>
        </div>
        <div class="edit-item-row">
          <button data-bd-add title="Arm click-to-place for the selected backdrop">Add backdrop</button>
        </div>
        <div class="edit-item-note">The city's backdrop buildings through the
          item catalog — pick one, then click in the world to place it (the
          full catalog + autoplace live in the ITEM section above).</div>`;
      this.backdropSelEl = bdBody.querySelector('[data-bd-catalog]');
      (bdBody.querySelector('[data-bd-add]') as HTMLButtonElement)
        .addEventListener('click', () => {
          // The item section's handlers (wireItemSection stores them); the
          // click lands long after both wirings, so the ref is always live.
          if (this.backdropSelEl && this.itemHandlers) {
            this.itemHandlers.onAdd(this.backdropSelEl.value, 'default', false);
          }
        });
      this.refreshBackdropCatalog();
    }

    for (const [key, el] of gfx) {
      if (el.type === 'checkbox') {
        el.addEventListener('change', () => h.onGraphics({ [key]: el.checked }));
      } else {
        el.addEventListener('input', () => h.onGraphics({ [key]: Number(el.value) }));
      }
    }

    // ── MAP SETTINGS ──
    const msBody = this.bodyEl('map', 'map-settings');
    const modeCbs = new Map<string, HTMLInputElement>();
    const weatherCbs = new Map<string, HTMLInputElement>();
    let trafficEnabled: HTMLInputElement, density: HTMLInputElement,
        variation: HTMLInputElement, typeAll: HTMLInputElement,
        typeCity: HTMLInputElement, typeRural: HTMLInputElement;
    if (msBody) {
      const modeRows = MODES.map((m) =>
        `<label><input type="checkbox" data-ms-mode="${m.id}"> ${m.name}</label>`).join('');
      msBody.innerHTML = `
        <div class="edit-item-row">
          <label><input type="checkbox" data-ms="trafficEnabled" checked> Traffic</label>
        </div>
        <div class="edit-item-row"><span>Density</span><input type="range" data-ms="density" min="0" max="1" step="0.05"></div>
        <div class="edit-item-row"><span>Variation</span><input type="range" data-ms="variation" min="0" max="1" step="0.05"></div>
        <div class="edit-item-row">
          <span>Types</span>
          <label><input type="checkbox" data-ms="typeAll" checked> All</label>
          <label><input type="checkbox" data-ms="typeCity" checked> City</label>
          <label><input type="checkbox" data-ms="typeRural" checked> Countryside</label>
        </div>
        <div class="edit-item-row">${modeRows}</div>
        <div class="edit-item-row">
          <span>Weather</span>
          <label><input type="checkbox" data-ms-weather="none"> None</label>
          <label><input type="checkbox" data-ms-weather="rain"> Rain</label>
          <label><input type="checkbox" data-ms-weather="snow"> Snow</label>
        </div>
        <div class="edit-item-note">Density/variation/types rebuild the fleet (300 ms debounce, §3.13). No modes/weather checked = no restriction (all allowed, §3.12).</div>`;
      trafficEnabled = msBody.querySelector('[data-ms="trafficEnabled"]') as HTMLInputElement;
      density = msBody.querySelector('[data-ms="density"]') as HTMLInputElement;
      variation = msBody.querySelector('[data-ms="variation"]') as HTMLInputElement;
      typeAll = msBody.querySelector('[data-ms="typeAll"]') as HTMLInputElement;
      typeCity = msBody.querySelector('[data-ms="typeCity"]') as HTMLInputElement;
      typeRural = msBody.querySelector('[data-ms="typeRural"]') as HTMLInputElement;
      trafficEnabled.addEventListener('change', () =>
        h.onMapSettings({ traffic: { enabled: trafficEnabled.checked } }));
      density.addEventListener('input', () =>
        h.onMapSettings({ traffic: { density: Number(density.value) } }));
      variation.addEventListener('input', () =>
        h.onMapSettings({ traffic: { variation: Number(variation.value) } }));
      const fireTypes = (): void => {
        const types: ('city' | 'countryside')[] = [];
        if (typeCity.checked) types.push('city');
        if (typeRural.checked) types.push('countryside');
        h.onMapSettings({ traffic: { types } });
      };
      const syncAll = (): void => { typeAll.checked = typeCity.checked && typeRural.checked; };
      typeCity.addEventListener('change', () => { syncAll(); fireTypes(); });
      typeRural.addEventListener('change', () => { syncAll(); fireTypes(); });
      // "All" is a shortcut + indicator: on → check both, off → uncheck both
      // (unchecking both = the empty types array = "no restriction", §3.14).
      typeAll.addEventListener('change', () => {
        typeCity.checked = typeAll.checked;
        typeRural.checked = typeAll.checked;
        fireTypes();
      });
      for (const el of msBody.querySelectorAll('[data-ms-mode]')) {
        const cb = el as HTMLInputElement;
        modeCbs.set(cb.getAttribute('data-ms-mode')!, cb);
        cb.addEventListener('change', () => h.onMapSettings({ modes: collectChecked(modeCbs) }));
      }
      for (const el of msBody.querySelectorAll('[data-ms-weather]')) {
        const cb = el as HTMLInputElement;
        weatherCbs.set(cb.getAttribute('data-ms-weather')!, cb);
        cb.addEventListener('change', () => h.onMapSettings({ weather: collectChecked(weatherCbs) }));
      }
    } else {
      trafficEnabled = document.createElement('input');
      density = document.createElement('input');
      variation = document.createElement('input');
      typeAll = document.createElement('input');
      typeCity = document.createElement('input');
      typeRural = document.createElement('input');
    }

    // ── TERRAIN (S27 D16: rides the TERRAIN panel) ──
    const tpBody = this.bodyEl('terrain', 'terrain');
    const tp = new Map<string, HTMLInputElement>();
    // S17 (D1/D2): model toggle + preset packs + field knob rows.
    const tpField = new Map<string, HTMLInputElement>();
    // S18 (D2): the sculpt brush arm checkbox + radius/strength/mode rows.
    const sculptEls = new Map<string, HTMLInputElement | HTMLSelectElement>();
    let sculptCb: HTMLInputElement;
    let spawnSlider: HTMLInputElement;
    let gapSlider: HTMLInputElement;
    let vdStyle: HTMLSelectElement;
    let vdPillar: HTMLSelectElement;
    let vdSpacing: HTMLInputElement;
    let tpModeSel: HTMLSelectElement;
    if (tpBody) {
      tpBody.innerHTML = `
        <div class="edit-item-row"><span>Terrain model</span>
          <select data-tp-mode title="Strip: ribbon extrusion along the spline. Field: world-space height field (D1).">
            <option value="strip">Strip</option>
            <option value="field">Field</option>
          </select>
        </div>
        <div class="edit-item-row edit-tp-presets"><span>Preset</span>
          <button data-tp-preset="flat" title="Dead-flat field">Flat</button>
          <button data-tp-preset="city" title="Gentle urban undulation">City</button>
          <button data-tp-preset="hills" title="Rolling hills">Hills</button>
          <button data-tp-preset="mountains" title="Big relief">Mtn</button>
          <button data-tp-preset="alpine" title="Peak country">Alpine</button>
        </div>
        <div class="edit-item-row" data-tp-fieldrow><span>Field amp</span><input type="range" data-tp-field="amp" min="0" max="2" step="0.05"></div>
        <div class="edit-item-row" data-tp-fieldrow><span>Wavelength</span><input type="range" data-tp-field="wavelength" min="60" max="600" step="10"></div>
        <div class="edit-item-row" data-tp-fieldrow><span>Hills</span><input type="range" data-tp-field="hills" min="0" max="12" step="1"></div>
        <div class="edit-item-row" data-tp-fieldrow><span>Corridor R</span><input type="range" data-tp-field="corridor" min="8" max="60" step="1"></div>
        <div class="edit-item-row" data-tp-fieldrow><span>Blend ext</span><input type="range" data-tp-field="offset" min="0" max="60" step="1"></div>
        <div class="edit-item-row"><span>Sculpt brush</span>
          <input type="checkbox" data-terrain-sculpt title="Arm the heightmap sculpt brush (field mode): left-drag paints, right-click disarms. The map rides the doc as a PNG.">
        </div>
        <div class="edit-item-row"><span>Brush radius</span><input type="range" data-tp-sculpt="radius" min="4" max="60" step="1"></div>
        <div class="edit-item-row"><span>Strength</span><input type="range" data-tp-sculpt="strength" min="0.1" max="4" step="0.1"></div>
        <div class="edit-item-row"><span>Sculpt mode</span>
          <select data-tp-sculpt="mode">
            <option value="add">Add</option>
            <option value="remove">Remove</option>
            <option value="smooth">Smooth</option>
          </select>
        </div>
        <div class="edit-item-row"><span>Terrain amp</span><input type="range" data-tp="terrainAmp" min="0" max="2" step="0.05"></div>
        <div class="edit-item-row"><span>Elev amp</span><input type="range" data-tp="elevAmp" min="0" max="12" step="0.1"></div>
        <div class="edit-item-row"><span>Bank K</span><input type="range" data-tp="bankK" min="0" max="40" step="1"></div>
        <div class="edit-item-row"><span>Max bank °</span><input type="range" data-tp="maxBankDeg" min="0" max="20" step="0.5"></div>
        <div class="edit-item-row"><span>Terrain width</span><input type="range" data-tp="terrainHalfWidth" min="40" max="160" step="5"></div>

        <div class="edit-item-row"><span>Seed</span><input type="range" data-tp="seed" min="0" max="99999" step="1"></div>
        <div class="edit-item-row"><span>Spawn idx</span><input type="range" data-tp="spawnIndex" min="0" max="100" step="1"></div>
        <div class="edit-item-note">Knobs apply on release — each patch rebuilds the world (§3.4 "terrain editor lite"). Max bank shows degrees; the def stores radians. The model toggle + field knobs/presets drive the S17 field sampler (field mode only); the strip knobs patch the track def. The sculpt brush paints a grayscale heightmap delta over the field (S18, field mode only — arm, then left-drag; right-click disarms).</div>`;
      for (const el of tpBody.querySelectorAll('[data-tp]')) {
        tp.set((el as HTMLElement).getAttribute('data-tp')!, el as HTMLInputElement);
      }
      spawnSlider = tp.get('spawnIndex')!;
      for (const [key, el] of tp) {
        el.addEventListener('change', () => h.onTrackPatch(tpPatch(key, Number(el.value))));
      }

      // S17 wiring: model select + preset buttons + field knob rows.
      tpModeSel = tpBody.querySelector('[data-tp-mode]') as HTMLSelectElement;
      tpModeSel.addEventListener('change', () => h.onTerrainMode(tpModeSel.value));
      for (const btn of tpBody.querySelectorAll('[data-tp-preset]')) {
        btn.addEventListener('click', () => {
          h.onTerrainPreset((btn as HTMLElement).getAttribute('data-tp-preset')!);
        });
      }
      for (const el of tpBody.querySelectorAll('[data-tp-field]')) {
        tpField.set((el as HTMLElement).getAttribute('data-tp-field')!, el as HTMLInputElement);
      }
      for (const [key, el] of tpField) {
        el.addEventListener('change', () => h.onTerrainKnob(key, Number(el.value)));
      }
      // S18 wiring: arm checkbox + radius/strength/mode rows.
      sculptCb = tpBody.querySelector('[data-terrain-sculpt]') as HTMLInputElement;
      sculptCb.addEventListener('change', () => h.onTerrainSculptArmed(sculptCb.checked));
      for (const el of tpBody.querySelectorAll('[data-tp-sculpt]')) {
        const key = (el as HTMLElement).getAttribute('data-tp-sculpt')!;
        sculptEls.set(key, el as HTMLInputElement | HTMLSelectElement);
        el.addEventListener('change', () => {
          if (key === 'mode') h.onTerrainSculptBrush({ mode: (el as HTMLSelectElement).value });
          else h.onTerrainSculptBrush({ [key]: Number((el as HTMLInputElement).value) });
        });
      }
    } else {
      spawnSlider = document.createElement('input');
      tpModeSel = document.createElement('select');
      sculptCb = document.createElement('input');
    }

    // ── TEXTURES (S24 D13): the ground-texture layer list (S27: TERRAIN panel) ──
    const texBody = this.bodyEl('terrain', 'textures');
    if (texBody) {
      texBody.innerHTML = `
        <div data-tex-list></div>
        <div class="edit-item-row"><span>Layers</span>
          <button data-tex-add title="Add a ground-texture layer (blended by elevation band)">Add</button>
        </div>
        <div class="edit-item-note">Each layer blends its ground texture over the base tint between two heights above sea level (the road plane on strip maps). Variation wobbles the band edges with noise; blend softens the fall-off outside the range; the mask gates alpha — patchy noise, or hydrology (shows below sea level only: shore/wet ground). The noise mask carries two sliders: scale sets the patch size, opacity scales the mask's alpha (0 masks the layer out, 1 keeps the full patchiness).</div>`;
      const texListEl = texBody.querySelector('[data-tex-list]') as HTMLElement;
      const texAddBtn = texBody.querySelector('[data-tex-add]') as HTMLButtonElement;
      texAddBtn.addEventListener('click', () => h.onTextureAdd());
      const catalog = textureCatalog();
      // The row builder closes over the handlers + the list container;
      // syncMap re-invokes it with the doc's layer list (add/remove rebuild,
      // control commits fire first — the rebuild lands after, no feedback
      // loop: programmatic writes fire no events).
      this.rebuildTexRows = (layers: TextureLayer[], bands: BandCtx): void => {
        texListEl.innerHTML = layers.map((l, i) => {
          const opts = catalog.map((c) =>
            `<option value="${c.id}"${c.id === l.texture ? ' selected' : ''}>${c.name}</option>`).join('');
          const masks: [string, string][] = [['none', 'None'], ['noise', 'Noise'], ['hydrology', 'Hydrology']];
          // Goal batch 3: the band rows speak percent of the ground elevation
          // range (lowest → highest terrain around the track); the doc keeps
          // metres above datum.
          const bandTitle = 'Percent of the ground elevation range — 0% = the lowest terrain, 100% = the highest (the doc keeps metres above datum)';
          return `
          <div class="edit-tex-layer" data-tex-layer="${i}">
            <div class="edit-item-row"><span>Layer ${i + 1}</span>
              <select data-tex="texture">${opts}</select>
            </div>
            <div class="edit-item-row"><span>Opacity</span><input type="range" data-tex="opacity" min="0" max="1" step="0.05" value="${l.opacity}"></div>
            <div class="edit-item-row"><span>Band low %</span><input type="number" data-tex="bandLow" min="0" max="100" step="1" value="${pctOf(bands.elevLo, bands.elevHi, l.bandLow)}" title="${bandTitle}"></div>
            <div class="edit-item-row"><span>Band high %</span><input type="number" data-tex="bandHigh" min="0" max="100" step="1" value="${pctOf(bands.elevLo, bands.elevHi, l.bandHigh)}" title="${bandTitle}"></div>
            <div class="edit-item-row"><span>Variation</span><input type="range" data-tex="variation" min="0" max="1" step="0.05" value="${l.variation}"></div>
            <div class="edit-item-row"><span>Blend m</span><input type="range" data-tex="blend" min="0" max="20" step="0.5" value="${l.blend}"></div>
            <div class="edit-item-row"><span>Mask</span>
              <select data-tex="mask">${masks.map(([v, label]) =>
                `<option value="${v}"${l.mask === v ? ' selected' : ''}>${label}</option>`).join('')}</select>
              <button data-tex-remove title="Remove this layer">Remove</button>
            </div>
            <div class="edit-item-row"><span>Noise scale</span><input type="range" data-tex="maskScale" min="0" max="1" step="0.05" value="${l.maskScale}" title="The Perlin mask's patch size: 0 ≈ 3 m cells, 1 ≈ 30 m (Noise mask only)"></div>
            <div class="edit-item-row"><span>Mask opacity</span><input type="range" data-tex="maskOpacity" min="0" max="1" step="0.05" value="${l.maskOpacity}" title="The Perlin mask's alpha gain: 0 = all black (the layer is masked out), 1 = the full patchiness (Noise mask only)"></div>
          </div>`;
        }).join('');
        for (const row of texListEl.querySelectorAll('[data-tex-layer]')) {
          const i = Number((row as HTMLElement).getAttribute('data-tex-layer'));
          for (const el of row.querySelectorAll('[data-tex]')) {
            const key = (el as HTMLElement).getAttribute('data-tex')!;
            const ctrl = el as HTMLInputElement | HTMLSelectElement;
            ctrl.addEventListener('change', () => {
              if (ctrl instanceof HTMLSelectElement) { h.onTextureLayerChange(i, key, ctrl.value); return; }
              const v = Number(ctrl.value);
              if (!Number.isFinite(v)) return; // empty/NaN: keep the current value
              // Goal batch 3: the band rows speak percent — convert to the
              // doc's metres above datum before the commit.
              const commit = (key === 'bandLow' || key === 'bandHigh')
                ? unitsOf(bands.elevLo, bands.elevHi, v)
                : v;
              h.onTextureLayerChange(i, key, commit);
            });
          }
          (row.querySelector('[data-tex-remove]') as HTMLButtonElement)
            .addEventListener('click', () => h.onTextureRemove(i));
        }
        // S26k: the fragment program's 16 texture-unit budget caps the layer
        // count (terrainLayers.ts TEX_LAYER_MAX) — the Add button dies at the
        // cap instead of silently refusing clicks.
        texAddBtn.disabled = layers.length >= TEX_LAYER_MAX;
      };
      this.rebuildTexRows([], { spineLength: 1, elevLo: 0, elevHi: 1 });
    }

    // ── ROAD TEXTURES (S26 D14): the road-texture layer list — the terrain
    //    kit's road analogue; the band axis is the ARC LENGTH along the
    //    spine, not height. Goal batch 3: the Start/End rows speak percent
    //    of the spine length (the doc keeps arc-length metres). ──
    const roadBody = this.bodyEl('track', 'roads');
    if (roadBody) {
      roadBody.innerHTML = `
        <div class="edit-tex-layer" data-road-base>
          <div class="edit-item-row"><span>Base strip</span>
            <span title="The generator's surface texture under the painted layers — the texture the road carries before any layer paints over it">generator</span>
          </div>
          <div class="edit-item-row"><span>Scale</span><input type="range" data-roadbase="scale" min="0.25" max="4" step="0.05" value="${ROAD_BASE_DEFAULT.scale}" title="Base texture scale — multiplier on the base strip's tiling (0.25 = coarse grain, 4 = fine grain)"></div>
          <div class="edit-item-row"><span>Relief</span><input type="range" data-roadbase="relief" min="0" max="2" step="0.05" value="${ROAD_BASE_DEFAULT.relief}" title="Base bump strength — multiplier on the base normal map (0 = flat, 2 = double relief)"></div>
          <div class="edit-item-row"><span>Rough</span><input type="range" data-roadbase="rough" min="0.1" max="2" step="0.05" value="${ROAD_BASE_DEFAULT.rough}" title="Base roughness — multiplier on the base roughness map (lower = glossier)"></div>
        </div>
        <div data-road-list></div>
        <div class="edit-item-row"><span>Layers</span>
          <button data-road-add title="Add a road-texture layer (blended by arc-length band)">Add</button>
        </div>
        <div class="edit-item-note">BASE STRIP: the generator's surface texture the whole ribbon carries — its Scale/Relief/Rough rows edit that texture in place (the surface family itself is generator-owned; restyle a section with a layer instead). Each layer blends its road texture over the base strip between two positions along the track — Start/End are percent of the spine length (0% = the spine start, 50% = the halfway point; the doc keeps arc-length metres). Variation wobbles the band edges with noise (up to 4× the band width); blend softens the fall-off outside the range; the mask gates alpha with patchy noise (scale sets the patch size, opacity scales the mask's alpha); the layer's roughness rides along (packed normal/roughness scans contribute). Visual only — wheel friction still reads the generator's surface zones.</div>`;
      const roadListEl = roadBody.querySelector('[data-road-list]') as HTMLElement;
      const roadAddBtn = roadBody.querySelector('[data-road-add]') as HTMLButtonElement;
      roadAddBtn.addEventListener('click', () => h.onRoadLayerAdd());
      // Goal batch 11: the pinned BASE STRIP rows — static markup, so the
      // events wire once and the rebuild only refreshes the values.
      for (const el of roadBody.querySelectorAll('[data-roadbase]')) {
        const key = (el as HTMLElement).getAttribute('data-roadbase')!;
        const ctrl = el as HTMLInputElement;
        ctrl.addEventListener('change', () => {
          const v = Number(ctrl.value);
          if (Number.isFinite(v)) h.onRoadBaseChange(key, v);
        });
      }
      const catalog = roadCatalog();
      // Same no-feedback-loop contract as the ground rows: syncMap
      // re-invokes the builder with the doc's list; programmatic writes
      // fire no events.
      // Goal batch 5: the road mask choices — the terrain kit's noise mask,
      // minus hydrology (a road ribbon has no sea-level datum).
      const roadMasks: [string, string][] = [['none', 'None'], ['noise', 'Noise']];
      this.rebuildRoadRows = (layers: RoadLayer[], bands: BandCtx, base: RoadBase): void => {
        // Goal batch 11: refresh the pinned BASE STRIP values (programmatic —
        // no events, the no-feedback-loop contract).
        for (const el of roadBody.querySelectorAll('[data-roadbase]')) {
          const key = (el as HTMLElement).getAttribute('data-roadbase') as keyof RoadBase;
          (el as HTMLInputElement).value = String(base[key]);
        }
        roadListEl.innerHTML = layers.map((l, i) => {
          const opts = catalog.map((c) =>
            `<option value="${c.id}"${c.id === l.texture ? ' selected' : ''}>${c.name}</option>`).join('');
          // Goal batch 3: Start/End speak percent of the spine length; the
          // doc keeps arc-length metres.
          const bandTitle = 'Percent of the spine length — 0% = the spine start, 100% = the spine end (the doc keeps arc-length metres)';
          return `
          <div class="edit-tex-layer" data-road-layer="${i}">
            <div class="edit-item-row"><span>Layer ${i + 1}</span>
              <select data-road="texture">${opts}</select>
            </div>
            <div class="edit-item-row"><span>Opacity</span><input type="range" data-road="opacity" min="0" max="1" step="0.05" value="${l.opacity}"></div>
            <div class="edit-item-row"><span>Start %</span><input type="number" data-road="sLow" min="0" max="100" step="1" value="${pctOf(0, bands.spineLength, l.sLow)}" title="${bandTitle}"></div>
            <div class="edit-item-row"><span>End %</span><input type="number" data-road="sHigh" min="0" max="100" step="1" value="${pctOf(0, bands.spineLength, l.sHigh)}" title="${bandTitle}"></div>
            <div class="edit-item-row"><span>Variation</span><input type="range" data-road="variation" min="0" max="4" step="0.05" value="${l.variation}" title="Smooth-noise wobble on the band edges, as a fraction of the band width (goal batch 5: raised to 4 — above 1 the edge wanders further than the band is wide)"></div>
            <div class="edit-item-row"><span>Blend m</span><input type="range" data-road="blend" min="0" max="50" step="0.5" value="${l.blend}" title="How softly the opacity falls to zero outside the band"></div>
            <div class="edit-item-row"><span>Scale</span><input type="range" data-road="scale" min="0.25" max="4" step="0.05" value="${l.scale}" title="Texture scale — multiplier on the shared 6 m photo tile (0.25 = coarse 24 m grain, 4 = fine 1.5 m grain)"></div>
            <div class="edit-item-row"><span>Mask</span>
              <select data-road="mask">${roadMasks.map(([v, label]) =>
                `<option value="${v}"${l.mask === v ? ' selected' : ''}>${label}</option>`).join('')}</select>
            </div>
            <div class="edit-item-row"><span>Noise scale</span><input type="range" data-road="maskScale" min="0" max="1" step="0.05" value="${l.maskScale}" title="The Perlin mask's patch size: 0 ≈ 3 m cells, 1 ≈ 30 m (Noise mask only)"></div>
            <div class="edit-item-row"><span>Mask opacity</span><input type="range" data-road="maskOpacity" min="0" max="1" step="0.05" value="${l.maskOpacity}" title="The Perlin mask's alpha gain: 0 = all black (the layer is masked out), 1 = the full patchiness (Noise mask only)"></div>
            <div class="edit-item-row"><span></span>
              <button data-road-remove title="Remove this layer">Remove</button>
            </div>
          </div>`;
        }).join('');
        for (const row of roadListEl.querySelectorAll('[data-road-layer]')) {
          const i = Number((row as HTMLElement).getAttribute('data-road-layer'));
          for (const el of row.querySelectorAll('[data-road]')) {
            const key = (el as HTMLElement).getAttribute('data-road')!;
            const ctrl = el as HTMLInputElement | HTMLSelectElement;
            ctrl.addEventListener('change', () => {
              if (ctrl instanceof HTMLSelectElement) { h.onRoadLayerChange(i, key, ctrl.value); return; }
              const v = Number(ctrl.value);
              if (!Number.isFinite(v)) return; // empty/NaN: keep the current value
              // Goal batch 3: the Start/End rows speak percent — convert to
              // the doc's arc-length metres before the commit.
              const commit = (key === 'sLow' || key === 'sHigh')
                ? unitsOf(0, bands.spineLength, v)
                : v;
              h.onRoadLayerChange(i, key, commit);
            });
          }
          (row.querySelector('[data-road-remove]') as HTMLButtonElement)
            .addEventListener('click', () => h.onRoadLayerRemove(i));
        }
        // S26k: same 16-unit budget as the terrain kit (roadLayers.ts) — the
        // Add button dies at the cap instead of silently refusing clicks.
        roadAddBtn.disabled = layers.length >= ROAD_LAYER_MAX;
      };
      this.rebuildRoadRows([], { spineLength: 1, elevLo: 0, elevHi: 1 }, ROAD_BASE_DEFAULT);
    }

    // ── SCENERY / STYLES (goal batch 6): the per-segment scenery style bands
    //    — the operator's "add a section to scenery ... like for the terrain".
    //    Same no-feedback-loop contract as the road rows: syncMap re-invokes
    //    the builder with the doc's list; programmatic writes fire no events. ──
    const stBody = this.bodyEl('scenery', 'styles');
    if (stBody) {
      stBody.innerHTML = `
        <div class="edit-tex-layer" data-style-default>
          <div class="edit-item-row"><span>Track default</span>
            <span data-style-default-label title="The dressing the track carries where no style band covers it — the track's own prop builder (the world's pre-batch-6 look)">—</span>
          </div>
        </div>
        <div data-style-list></div>
        <div class="edit-item-row"><span>Bands</span>
          <button data-style-add title="Add a scenery style band (vegetation mix + roadside dressing family over a track/elevation slice)">Add</button>
        </div>
        <div class="edit-item-note">The pinned row above is what the selected track wears by default. Each band below dresses a slice of the track in a scenery STYLE — the vegetation mix (species, density, scale, tints) plus the roadside dressing family (city skyline, suburban green belt, countryside farm, beach palms, desert rocks, or none) — overriding the default over its slice. Start/End are percent of the spine length; the optional elevation slice restricts the band to a height range (both percents of the track's lowest-to-highest terrain). The doc keeps arc-length/elevation metres. Style changes rebuild the world.</div>`;
      const styleDefaultEl = stBody.querySelector('[data-style-default-label]') as HTMLElement;
      const styleListEl = stBody.querySelector('[data-style-list]') as HTMLElement;
      const styleAddBtn = stBody.querySelector('[data-style-add]') as HTMLButtonElement;
      styleAddBtn.addEventListener('click', () => h.onSceneryStyleAdd());
      this.rebuildStyleRows = (styles: SceneryStyleBand[], bands: BandCtx, defaultLabel: string): void => {
        // Goal batch 12: refresh the pinned Track-default label (programmatic —
        // no events, the no-feedback-loop contract).
        styleDefaultEl.textContent = defaultLabel;
        styleListEl.innerHTML = styles.map((b, i) => {
          const opts = SCENERY_STYLE_IDS.map((id) =>
            `<option value="${id}"${id === b.style ? ' selected' : ''}>${SCENERY_STYLE_NAMES[id]}</option>`).join('');
          // Goal batch 3 idiom: the rows speak percent; the doc keeps metres.
          const bandTitle = 'Percent of the spine length — 0% = the spine start, 100% = the spine end (the doc keeps arc-length metres)';
          const elevTitle = 'Percent of the ground elevation range (lowest → highest terrain around the track); the doc keeps metres';
          const hasElev = b.elevLo !== undefined && b.elevHi !== undefined;
          return `
          <div class="edit-tex-layer" data-style-band="${i}">
            <div class="edit-item-row"><span>Band ${i + 1}</span>
              <select data-style="style">${opts}</select>
            </div>
            <div class="edit-item-row"><span>Start %</span><input type="number" data-style="sLow" min="0" max="100" step="1" value="${pctOf(0, bands.spineLength, b.sLow)}" title="${bandTitle}"></div>
            <div class="edit-item-row"><span>End %</span><input type="number" data-style="sHigh" min="0" max="100" step="1" value="${pctOf(0, bands.spineLength, b.sHigh)}" title="${bandTitle}"></div>
            <div class="edit-item-row"><span>By elevation</span><input type="checkbox" data-style="elevOn"${hasElev ? ' checked' : ''} title="Restrict the band to an elevation slice of the track"></div>
            <div class="edit-item-row"><span>Elev low %</span><input type="number" data-style="elevLo" min="0" max="100" step="1" value="${hasElev ? pctOf(bands.elevLo, bands.elevHi, b.elevLo!) : 0}" title="${elevTitle}"${hasElev ? '' : ' disabled'}></div>
            <div class="edit-item-row"><span>Elev high %</span><input type="number" data-style="elevHi" min="0" max="100" step="1" value="${hasElev ? pctOf(bands.elevLo, bands.elevHi, b.elevHi!) : 100}" title="${elevTitle}"${hasElev ? '' : ' disabled'}></div>
            <div class="edit-item-row"><span></span>
              <button data-style-remove title="Remove this band">Remove</button>
            </div>
          </div>`;
        }).join('');
        for (const row of styleListEl.querySelectorAll('[data-style-band]')) {
          const i = Number((row as HTMLElement).getAttribute('data-style-band'));
          for (const el of row.querySelectorAll('[data-style]')) {
            const key = (el as HTMLElement).getAttribute('data-style')!;
            const ctrl = el as HTMLInputElement | HTMLSelectElement;
            ctrl.addEventListener('change', () => {
              if (ctrl instanceof HTMLSelectElement) { h.onSceneryStyleChange(i, key, ctrl.value); return; }
              if (ctrl instanceof HTMLInputElement && ctrl.type === 'checkbox') {
                h.onSceneryStyleChange(i, key, ctrl.checked); return;
              }
              const v = Number(ctrl.value);
              if (!Number.isFinite(v)) return; // empty/NaN: keep the current value
              // Goal batch 3 idiom: percent → the doc's metres before commit.
              const commit = (key === 'sLow' || key === 'sHigh')
                ? unitsOf(0, bands.spineLength, v)
                : unitsOf(bands.elevLo, bands.elevHi, v);
              h.onSceneryStyleChange(i, key, commit);
            });
          }
          (row.querySelector('[data-style-remove]') as HTMLButtonElement)
            .addEventListener('click', () => h.onSceneryStyleRemove(i));
        }
        styleAddBtn.disabled = styles.length >= SCENERY_STYLE_MAX;
      };
      this.rebuildStyleRows([], { spineLength: 1, elevLo: 0, elevHi: 1 }, '—');
    }

    // ── TRACK (S20 D7): the generator's knobs + presets + generate
    //    (S27 D16: the ROAD section rides the TRACK panel) ──
    const rdBody = this.bodyEl('track', 'track');
    const rd = new Map<string, HTMLInputElement | HTMLSelectElement>();
    let rdLoop: HTMLInputElement;
    let d8Readout: HTMLElement;
    let d8K: HTMLSelectElement;
    if (rdBody) {
      rdBody.innerHTML = `
        <div class="edit-item-row"><span>Loop</span>
          <input type="checkbox" data-rd="loop" title="Closed lap circuit: the spine closes with a duplicated seam sample (sample n = sample 0).">
        </div>
        <div class="edit-item-row"><span>Ground gap</span><input type="range" data-tp-gap min="0" max="20" step="0.1" title="Road height above the graded ground: at or below 0.5 m the ground grades an embankment up to the road; above it the road rides a viaduct — deck, parapets and pillars (S19/S26)."></div>
        <div class="edit-item-row"><span>Viaduct style</span>
          <select data-vd="style" title="Deck cross-section: slab (flat deck + parapets), girder (deeper deck + side girders), rail (thin guard rail).">
            <option value="slab">Slab</option>
            <option value="girder">Girder</option>
            <option value="rail">Rail</option>
          </select>
        </div>
        <div class="edit-item-row"><span>Pillar style</span>
          <select data-vd="pillar" title="Shaft shape: box, round column, tapered (wider at the seat), or twin shafts.">
            <option value="box">Box</option>
            <option value="round">Round</option>
            <option value="taper">Taper</option>
            <option value="twin">Twin</option>
          </select>
        </div>
        <div class="edit-item-row"><span>Pillar spacing</span><input type="range" data-vd="spacing" min="8" max="60" step="2" title="Metres of arc length between pillars (the census spacing follows)."></div>
        <div class="edit-item-row"><span>Length</span><input type="range" data-rd="length" min="200" max="4000" step="10"></div>
        <div class="edit-item-row"><span>Lanes</span><input type="range" data-rd="lanes" min="2" max="6" step="1"></div>
        <div class="edit-item-row"><span>Lane width</span><input type="range" data-rd="width" min="3" max="6" step="0.1"></div>
        <div class="edit-item-row"><span>Smoothness</span><input type="range" data-rd="smoothness" min="0" max="1" step="0.05"></div>
        <div class="edit-item-row"><span>Chicane N</span><input type="range" data-rd="chicaneCount" min="0" max="8" step="1"></div>
        <div class="edit-item-row"><span>Chicane amp</span><input type="range" data-rd="chicaneAmp" min="0" max="3" step="0.05"></div>
        <div class="edit-item-row"><span>S-curve N</span><input type="range" data-rd="sCurveCount" min="0" max="8" step="1"></div>
        <div class="edit-item-row"><span>S-curve amp</span><input type="range" data-rd="sCurveAmp" min="0" max="3" step="0.05"></div>
        <div class="edit-item-row"><span>Elev profile</span>
          <select data-rd="elevProfile">
            <option value="flat">Flat</option>
            <option value="rolling">Rolling</option>
            <option value="climb">Climb</option>
          </select>
        </div>
        <div class="edit-item-row"><span>Elev amp</span><input type="range" data-rd="elevAmp" min="0" max="12" step="0.1"></div>
        <div class="edit-item-row"><span>Seed</span><input type="range" data-rd="seed" min="0" max="99999" step="1"></div>
        <div class="edit-item-row edit-tp-presets"><span>Preset</span>
          <button data-rd-preset="oval" title="Flat closed four-lane oval">Oval</button>
          <button data-rd-preset="alpine" title="Climbing two-lane pass with chicanes">Alpine</button>
        </div>
        <div class="edit-item-row"><span>Generate</span>
          <button data-rd-generate title="Rebuild the spine from the current knobs">Regenerate</button>
        </div>
        <div class="edit-item-row"><span>Kit piece</span>
          <button data-d8="straight" title="Place a straight kit road across the spline spine, nearest the view">+ Straight</button>
          <button data-d8="corner" title="Place a corner kit piece (variant from the selector below)">+ Corner</button>
        </div>
        <div class="edit-item-row"><span>Corner k</span>
          <select data-d8="k" title="Corner variant (rot k·90°)">
            <option value="0">0</option><option value="1">1</option>
            <option value="2">2</option><option value="3">3</option>
          </select>
        </div>
        <div class="edit-item-row"><span>Crosses</span>
          <button data-d8="autocross" title="Snap-to-edge solver: every kit road meeting the spline road auto-creates a cross">Auto-cross</button>
          <span data-d8-readout>0 kit · 0 cross</span>
        </div>
        <div class="edit-item-note">Knobs commit on release — the generated spine replaces the world at once (§3.4). Loop closes the circuit (duplicated seam sample); lanes × width drive the ribbon; the chicane / S knobs own the curvature variance; the elevation profile rides the spine (flat / rolling harmonics / climb hump). The seed drives the shape's harmonics — same seed, same spine, bit-for-bit.</div>`;
      for (const el of rdBody.querySelectorAll('[data-rd]')) {
        const key = (el as HTMLElement).getAttribute('data-rd')!;
        rd.set(key, el as HTMLInputElement | HTMLSelectElement);
        el.addEventListener('change', () => {
          if (key === 'loop') h.onGeneratorKnobs({ loop: (el as HTMLInputElement).checked });
          else if (key === 'elevProfile') {
            h.onGeneratorKnobs({
              elevProfile: (el as HTMLSelectElement).value as GeneratorKnobs['elevProfile'],
            });
          } else {
            h.onGeneratorKnobs({ [key]: Number((el as HTMLInputElement).value) } as Partial<GeneratorKnobs>);
          }
        });
      }
      for (const btn of rdBody.querySelectorAll('[data-rd-preset]')) {
        btn.addEventListener('click', () => {
          h.onGeneratorPreset((btn as HTMLElement).getAttribute('data-rd-preset')!);
        });
      }
      (rdBody.querySelector('[data-rd-generate]') as HTMLButtonElement)
        .addEventListener('click', () => { h.onGenerateRoad(); });
      // D8: the hybrid row — the place buttons + the solver; the variant
      // selector feeds the corner button, the readout mirrors the doc census.
      d8K = rdBody.querySelector('[data-d8="k"]') as HTMLSelectElement;
      d8Readout = rdBody.querySelector('[data-d8-readout]') as HTMLElement;
      for (const btn of rdBody.querySelectorAll('button[data-d8]')) {
        const key = (btn as HTMLElement).getAttribute('data-d8')!;
        btn.addEventListener('click', () => {
          if (key === 'autocross') h.onAutoCross();
          else h.onPlaceKit(key as 'straight' | 'corner', key === 'corner' ? Number(d8K.value) : 0);
        });
      }
      rdLoop = rd.get('loop') as HTMLInputElement;
      // S19/S26: the ground-gap slider + the viaduct variation rows ride
      // TRACK now (they lived in TERRAIN before S26). Same release-commit
      // discipline; programmatic mirror writes fire no events.
      gapSlider = rdBody.querySelector('[data-tp-gap]') as HTMLInputElement;
      gapSlider.addEventListener('change', () => h.onGroundGap(Number(gapSlider.value)));
      vdStyle = rdBody.querySelector('[data-vd="style"]') as HTMLSelectElement;
      vdPillar = rdBody.querySelector('[data-vd="pillar"]') as HTMLSelectElement;
      vdSpacing = rdBody.querySelector('[data-vd="spacing"]') as HTMLInputElement;
      vdStyle.addEventListener('change',
        () => h.onViaductPatch({ viaductStyle: vdStyle.value as ViaductDeckStyle }));
      vdPillar.addEventListener('change',
        () => h.onViaductPatch({ pillarStyle: vdPillar.value as PillarStyle }));
      vdSpacing.addEventListener('change',
        () => h.onViaductPatch({ pillarSpacing: Number(vdSpacing.value) }));
    } else {
      rdLoop = document.createElement('input');
      d8Readout = document.createElement('span');
      d8K = document.createElement('select');
      gapSlider = document.createElement('input');
      vdStyle = document.createElement('select');
      vdPillar = document.createElement('select');
      vdSpacing = document.createElement('input');
    }

    this.mapEls = {
      readout, name: nameEl, title: titleEl, subtitle: subtitleEl, gfx,
      typeAll, typeCity, typeRural, trafficEnabled, density, variation,
      modeCbs, weatherCbs, tp, spawnSlider, gapSlider, vdStyle, vdPillar, vdSpacing,
      tpModeSel, tpField,
      sculptCb, sculptEls, rd, rdLoop, d8Readout, d8K,
    };
  }

  /** enterEdit sync + post-rebuild refresh: mirror the doc state into the
   *  Map panel controls. Programmatic .value/.checked writes fire no events
   *  — the same no-feedback-loop contract as the ITEM/SETTINGS sections. */
  syncMap(view: MapView): void {
    const els = this.mapEls;
    if (!els) return;
    els.readout.textContent = view.readout;
    els.name.value = view.name;
    els.title.value = view.title;
    els.subtitle.value = view.subtitle;
    for (const [key, el] of els.gfx) {
      const v = view.graphics[key];
      if (el.type === 'checkbox') el.checked = v === true;
      else if (typeof v === 'number') el.value = String(v);
    }
    els.trafficEnabled.checked = view.traffic.enabled;
    els.density.value = String(view.traffic.density);
    els.variation.value = String(view.traffic.variation);
    els.typeCity.checked = view.traffic.types.includes('city');
    els.typeRural.checked = view.traffic.types.includes('countryside');
    els.typeAll.checked = els.typeCity.checked && els.typeRural.checked;
    for (const [id, cb] of els.modeCbs) cb.checked = view.modes.includes(id);
    for (const [id, cb] of els.weatherCbs) cb.checked = view.weather.includes(id);
    const t = view.terrain;
    // max FIRST (S9 review NIT 1): the markup hardcodes max="100", so a doc
    // with a larger spawnIndex would otherwise have its value clamped by the
    // slider before the live max lands.
    els.spawnSlider.max = String(Math.max(0, t.spawnMax));
    const vals: Record<string, number> = {
      terrainAmp: t.terrainAmp, elevAmp: t.elevAmp, bankK: t.bankK,
      maxBankDeg: t.maxBankDeg, terrainHalfWidth: t.terrainHalfWidth,
      seed: t.seed, spawnIndex: t.spawnIndex,
    };
    for (const [key, el] of els.tp) el.value = String(vals[key] ?? 0);
    els.gapSlider.value = String(t.groundGap); // S19: the viaduct knob mirrors the doc
    // S26: the viaduct variation rows mirror the doc (defaults resolved).
    els.vdStyle.value = t.viaductStyle;
    els.vdPillar.value = t.pillarStyle;
    els.vdSpacing.value = String(t.pillarSpacing);
    // S17 (D1/D2): model + field knobs mirror the doc; the field rows are
    // disabled while the strip model is active (they only read in field).
    els.tpModeSel.value = t.mode === 'field' ? 'field' : 'strip';
    for (const [key, el] of els.tpField) {
      el.value = String(t.fieldKnobs[key as keyof typeof t.fieldKnobs] ?? 0);
      el.disabled = t.mode !== 'field';
    }
    // S18 (D2): the sculpt rows mirror the brush state; they disable with the
    // model (the brush only reads in field). Programmatic writes fire no
    // events — the same no-feedback-loop contract as the rest of the section.
    els.sculptCb.checked = t.sculptArmed;
    els.sculptCb.disabled = t.mode !== 'field';
    const sculptVals: Record<string, string> = {
      radius: String(t.sculptRadius), strength: String(t.sculptStrength), mode: t.sculptMode,
    };
    for (const [key, el] of els.sculptEls) {
      el.value = sculptVals[key] ?? '';
      el.disabled = t.mode !== 'field';
    }
    // S20 (D7): the ROAD knobs mirror the session state (programmatic writes
    // fire no events — the same no-feedback-loop contract as the rest).
    const rv = view.road as unknown as Record<string, string | boolean | number>;
    for (const [key, el] of els.rd) {
      const v = rv[key];
      if (v === undefined) continue;
      if (typeof v === 'boolean') {
        if (el instanceof HTMLInputElement) el.checked = v;
        else el.value = v ? 'true' : 'false';
      } else {
        el.value = String(v);
      }
    }
    // D8: the hybrid readout mirrors the doc's kit/cross census + the pick.
    els.d8Readout.textContent = `${view.kit.pieces} kit · ${view.kit.crosses} cross` +
      (view.kit.sel >= 0 ? ` · sel #${view.kit.sel}` : '');
    // S24 (D13): the TEXTURES rows mirror the doc's layer list (the builder
    // is null when the section body was absent — the census fallback).
    // Goal batch 3: the band rows map percent onto the view's conversion
    // context (spine length + ground elevation range).
    this.rebuildTexRows?.(view.textureLayers, view.bands);
    // S26 (D14): the ROAD TEXTURES rows mirror the doc's road layers.
    this.rebuildRoadRows?.(view.roadLayers, view.bands, view.roadBase);
    // Goal batch 6: the STYLES rows mirror the doc's scenery style bands.
    this.rebuildStyleRows?.(view.sceneryStyles, view.bands, view.sceneryDefault);
  }
}

/** Collect the checked ids of a data-ms-{mode,weather} checkbox map. */
function collectChecked(cbs: Map<string, HTMLInputElement>): string[] {
  const out: string[] = [];
  for (const [id, cb] of cbs) if (cb.checked) out.push(id);
  return out;
}

/** TERRAIN slider value → track patch (the maxBank slider speaks degrees;
 *  TrackDef.maxBank is radians — §3.4 knob list). */
function tpPatch(
  key: string, v: number,
): {
  terrainAmp?: number; elevAmp?: number; bankK?: number; maxBank?: number;
  terrainHalfWidth?: number; seed?: number; spawnIndex?: number;
} {
  switch (key) {
    case 'terrainAmp': return { terrainAmp: v };
    case 'elevAmp': return { elevAmp: v };
    case 'bankK': return { bankK: v };
    case 'maxBankDeg': return { maxBank: (v * Math.PI) / 180 };
    case 'terrainHalfWidth': return { terrainHalfWidth: v };
    case 'seed': return { seed: v };
    default: return { spawnIndex: v };
  }
}
