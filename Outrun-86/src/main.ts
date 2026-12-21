import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { TrackSpine, ChunkRing, buildRoadChunk, reflectUniforms, loadRoadSurfaceAssets, onRoadPhotosSettled, rebindRoadMaterials, setRoadBump } from './world/track';
import type { ChunkBuilder } from './world/track';
import { TRACKS, registerCustomMap, type TrackDef } from './world/trackDef';
import { buildTerrainChunk, fbm, heightAt } from './world/terrain';
import {
  KNOB_RANGE, TERRAIN_PRESETS, fieldTerrainHeight, getTerrainModel,
  normalizeKnobs, setSculptOverlay, setTerrainModel,
  type FieldKnobs, type TerrainMode,
} from './world/fieldTerrain'; // S17 (D1/D2): terrain v2 field model + knobs; S18 overlay mirror (S19's sampler gap mirror died with the grading pull — goal batch 7: the gap is a road-rider lift, viaduct.ts owns it)
import {
  DECK_THICKNESS, DECK_TOP_OFFSET, setGroundGap as setViaductGap,
  getGroundGap as getViaductGap, viaductCensus, viaductDropChunk,
  setViaductOptions, getViaductOptions,
  type ViaductCensus,
} from './world/viaduct'; // S19 (D3): road-to-ground deck/pillars + census
import {
  DEFAULT_GEN_KNOBS, GEN_PRESETS, clampKnobs, curvatureVariance,
  elevationStats as elevationStatsOf, genTrackDef, spineHash,
  type GeneratorKnobs,
} from './world/roadGenerator'; // S20 (D7): parametric road generator
import { NodeEditor } from './edit/nodeEditor'; // S21 (D7): spline node handles
import {
  kitPlace as kitPlaceChain, kitPlaceProbe, kitPlaceRoot, kitPlaceVisible,
} from './edit/kitPlace'; // S21 (D7): kit-segment placement chain
import {
  sculptDecode, sculptEncode, sculptMapForBBox, sculptPaint as sculptPaintGrid,
  type SculptMap, type SculptMode,
} from './world/sculptMap'; // S18 (D2): heightmap sculpt brush data core
import { SculptInput } from './edit/sculptInput'; // S18 (D2): brush pointer plumbing
import { buildPropsChunk } from './world/props';
import { loadWorldProps } from './world/propAssets';
import { loadVegBank, isVegBankReady } from './world/vegBank';
import { buildCityPropsChunk, setStreetStreakRain } from './world/cityProps';
import { buildBayPropsChunk } from './world/bayProps';
import { buildHighlandPropsChunk } from './world/highlandProps';
import { buildNordicPropsChunk } from './world/nordicProps';
import { buildDesertPropsChunk } from './world/desertProps';
import { buildDragPropsChunk, loadStripProps } from './world/stripProps';
import { loadMetropolProps } from './world/metropolProps';
import { attachKitRoads, kitProbes } from './world/kitRoads';
// D8: hybrid spline↔modular kit pieces + the snap-to-edge crossing solver.
import { detectCrossings, type KitPiece, type Crossing } from './world/roadCrossings';
import { CrossTrafficFleet } from './ai/crossTraffic';
import { buildRoadSignsChunk, loadRoadSigns } from './world/roadSigns';
import { buildVegetationChunk, updateWind } from './world/vegetation'; // phase 18 ×~44 scatter + wind
import {
  applyDressingDeltas, dressingCensus, dressingKeys, dressingPosition, dressingPositionHash,
  dressingRotY, emptyDressingEdits, registerChunkKeys, unregisterChunk, type DressingEdits,
} from './world/dressing'; // S15 (D5): dressing override layer
import { updateOcean, setOceanMood, oceanMoodReadout } from './render/shaders/ocean';
import { WeatherSystem } from './world/weather';
import { addRidgeImpostor, ridgeSetMood, setSkirtMood, addSkirtHaze } from './render/effects/impostors';
import { SkyRig, MOODS, type MoodId } from './render/sky';
import { RenderKit } from './render/renderer';
import { EditorCam, type EditorControlMode } from './edit/editorCam';
import { ItemCatalog, colliderDefault } from './edit/itemCatalog';
import { ItemLayer } from './edit/itemLayer';
import { KitDocLayer } from './edit/kitDocLayer'; // D8: hybrid doc layer
import {
  VIEW_LAYERS, applyLayerState, gateBuiltLayers, layerRoots, layerStates,
  presetLayerIds, setAllLayersVisible, setLayerVisible, layerCensus, viewModeOf,
} from './edit/viewLayers';
import {
  docForTrack, docDefToTrack, findDuplicateName, loadSlots, parse as parseMapDoc, serialize,
  slugify, starterMapDoc, storeDoc, trackToDocDef, PILLAR_SPACING_DEFAULT,
  type ItemNormal, type ItemRecord, type MapDoc, type VehicleType,
  type PillarStyle, type ViaductDeckStyle,
} from './edit/mapDoc';
import {
  applyLayers, defaultLayer, defaultLayersFor, layerMapsLoaded, layerUniforms,
  normalizeLayer, setTextureQuality,
  textureCatalog as groundTextureCatalog, TEX_LAYER_MAX, type TextureLayer,
} from './world/terrainLayers'; // S24 (D13): ground-texture layers
import {
  applyRoadLayers, applyRoadBase, defaultRoadLayer, normalizeRoadLayer,
  setRoadLayerScale, roadCatalog, roadLayerMapsLoaded, roadLayerUniforms,
  ROAD_LAYER_MAX, ROAD_BASE_DEFAULT, normalizeRoadBase, type RoadLayer,
  type RoadBase,
} from './world/roadLayers'; // S26 (D14): road-texture layers (arc-length bands); goal batch 11: the base-strip record
import {
  defaultSceneryStyleBand, makeSceneryVegOverlay, normalizeSceneryStyleBand,
  propFamilyAt, sceneryStyleAt, SCENERY_STYLE_MAX,
  type SceneryPropFamily, type SceneryStyleBand, type SceneryVegOverlay,
} from './world/sceneryStyles'; // Goal batch 6: per-segment scenery style bands
import { zoneMixAt } from './world/zones'; // Goal batch 6: the __outrun scenery readout's base params
import { ChaseCam } from './render/cameraRig';
import { Loop, STEP } from './core/loop';
import { Input } from './core/input';
import { Hud } from './ui/hud';
import { TitleScreen } from './ui/titleScreen';
import { Fade } from './ui/fade';
import { initRapier, PhysicsWorld } from './physics/world';
import { RapierVehicle, KNOBS, chassisShapeFor, DEFAULT_CHASSIS_SHAPE, type ChassisShape } from './physics/vehicle';
import { Car } from './cars/controller';
import { applyEnvironment } from './cars/environment'; // phase 18 car IBL bake
import { loadCarBank, getCarBank, unitExtents, type CarUnit } from './cars/glbCars'; // phase 23 GLB fleets
import { lampCensus, buildLampSheet, renderSheetToDataURL, type LampCensusRow } from './cars/lampSpike'; // goal batch 10 spike: lamp-mark census + front sheet
// night-city crop: mood env response; S26d: the reflection-variant surface
// (carFill.ts) — matte/sky/live/mirror + the probe gate + stats readback.
import {
  applyCarNightResponse, setCarReflectionVariant, probeWanted, carFillStats,
} from './cars/carFill';
import { contactKitStats } from './world/lightPool'; // S26e: contact-kit test stats
import { ReflectionProbe } from './cars/reflectionProbe'; // operator: live reflection map, car paint
import { HandlingLab } from './dev/lab';
import { TrafficFleet, type TrafficPlayer } from './ai/traffic';
import { RivalFleet, type RivalPersonality } from './ai/rivals';
import { MPClient, probeRelay, RemoteFleet, SEND_INTERVAL } from './net/client';
import { MostWanted } from './modes/mostWanted';
import { QuickRace } from './modes/quickRace';
import { TimeTrial } from './modes/timeTrial';
import { DragRace } from './modes/dragRace';
import { modeInfo, MODES, type ModeId } from './modes/registry';
import { Championship, standingsLine, CHAMP_ROUNDS } from './modes/championship';
import { LAP_CONFIG, SPRINT_CONFIG, spineIsClosed } from './race/race';
import {
  loadSave, patchSave, type SaveData, type SettingsSave, type TierPref, type GfxSave,
  type RoadMatSave,
} from './game/save';
import { EngineSynth } from './audio/engine';
import { ENGINE_PROFILES, heroProfileId } from './audio/engineProfiles'; // S26g2: the voice table
import { HonkSynth } from './audio/honk'; // S26g3: the traffic horn
import { TrafficBed } from './audio/trafficBed'; // S26g3: the shared civvy wash
import { AmbienceSynth, autoAmbience, type AmbienceType } from './audio/ambience'; // S26g3: the beds
import { SirenSynth } from './audio/siren';
import { Chiptune } from './audio/chiptune';
import { SONG_IDS } from './audio/songs';
import { AudioMix } from './audio/mix';
import { PauseMenu } from './ui/pauseMenu';
import { EditPanels, type BandCtx } from './ui/editPanels';
import { PointerViz } from './dev/pointerViz';
import { Credits } from './ui/credits';
import { GfxPanel } from './ui/gfxPanel'; // S26 (D16): the main-menu graphics panel
import { SoundPanel } from './ui/soundPanel'; // S26g4: the main-menu sound panel
import { TouchControls } from './ui/touchControls';
import { PixelGauges } from './ui/pixelGauges';
import { createCRTPass } from './render/post/crtPass';

// Prototype-only console handle; removed with the mode layer (Week 5).
declare global {
  interface Window { __outrun?: Record<string, unknown> }
}

// Edit mode (build S9): the graphics block's default values — one entry per
// knob the GRAPHICS panel exposes. Every value mirrors the live system
// default at boot (renderer.ts bloom/exposure, main ssrStrength, HazeBands
// master, kit flare gate, sky multipliers at 1 = untouched mood base), so a
// fresh document's getGraphics() equals "what the game already does".
const GRAPHICS_DEFAULTS: Record<string, number | boolean> = {
  exposure: 1.27,       // renderer.ts boot default (applyMood re-bases per mood)
  bloomStrength: 0.24,  // renderer.ts UnrealBloomPass strength
  bloomThreshold: 1.0,  // renderer.ts UnrealBloomPass HDR threshold
  bloomRadius: 0.3,     // renderer.ts UnrealBloomPass radius
  ao: true,             // kit aoUserOn
  aoScale: 1,           // kit aoScale (phase-16 audited full-res)
  ssr: 0.45,            // main ssrStrength (operator wet-road rule)
  haze: 1,              // HazeBands master strength
  flare: true,          // kit flareUserOn
  sunIntensity: 1,      // sky sun multiplier (1 = mood base)
  hemiIntensity: 1,     // sky hemi multiplier
  envIntensity: 1,      // scene.environmentIntensity multiplier
};

// Per-key bounds for the graphics knobs — the panel sliders' own ranges
// (S9 review NIT 2): the hook and hand-edited documents must not be able to
// blow live state up (exposure 1e9 would white out the frame). Clamped at
// apply time; the doc keeps the raw stored number.
const GFX_BOUNDS: Record<string, [number, number]> = {
  exposure: [0.2, 2.5],
  bloomStrength: [0, 1.5],
  bloomThreshold: [0, 2],
  bloomRadius: [0, 1.5],
  aoScale: [0.25, 1],
  ssr: [0, 1],
  haze: [0, 1],
  sunIntensity: [0, 3],
  hemiIntensity: [0, 3],
  envIntensity: [0, 3],
  // Goal batch 10: the shadow knobs (range/quality/softness).
  shadowRange: [16, 128],
  shadowRes: [512, 4096],
  shadowSoft: [0, 8],
};

async function boot(): Promise<void> {
  await initRapier(); // WASM decode before the first frame (TDD §1)
  // World asset pass: resolve prop GLBs BEFORE the first chunk build, or the
  // first track (title included) would stream cones and keep them until a
  // track swap. 3.5 s cap: a slow CDN must never stall the title — the
  // procedural fallback geometry stays in that case. The drag-strip dressing
  // (stripProps, operator 2026-12-14) rides the SAME race with the same cap:
  // a slow/failed fetch leaves the strip bare (its builder falls back to the
  // empty group), never stalls the title.
  await Promise.race([
    Promise.all([loadWorldProps(), loadStripProps(), loadRoadSigns(), loadMetropolProps()]),
    new Promise((r) => setTimeout(r, 3500)),
  ]);
  // Phase 22: Poly Haven road scan (operator: "make it realistic" + the
  // polyhaven.com/textures link). Same cap discipline as the props pass — the
  // title must never wait on the texture set; on timeout the procedural base
  // stays in place.
  await Promise.race([
    loadRoadSurfaceAssets(),
    new Promise((r) => setTimeout(r, 3000)),
  ]);
  // Phase 23: operator GLB car fleet (pack / kit / gallo / porsche /
  // delorean). Same cap discipline — fleets read the bank in their
  // constructors and fall back to procedural variants when it is absent.
  await Promise.race([
    loadCarBank(),
    new Promise((r) => setTimeout(r, 4000)),
  ]);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x05070c);
  scene.fog = new THREE.Fog(0x05070c, 180, 900);
  // Goal batch 9: the road-photo scan can land AFTER the 3 s boot cap — the
  // gen++ alone only reaches chunks built later, and the meshes built in the
  // window keep the procedural bake forever (the operator's "open city and
  // observe no textures"; the boot track IS city, and loadTrack no-ops on a
  // same-id spine, so a race start reuses the stale meshes). This callback
  // re-bakes every stale ribbon material in place when the set settles. No
  // meshes exist this early, so the already-settled immediate fire is a
  // no-op; the late fire is the rebind.
  onRoadPhotosSettled(() => { rebindRoadMaterials(scene); });

  const camera = new THREE.PerspectiveCamera(
    62, window.innerWidth / window.innerHeight, 0.3, 1400,
  );
  const kit = new RenderKit(document.getElementById('app')!, scene, camera);
  // Edit mode (S2): the fly camera owns the view while mode === 'edit'.
  const editorCam = new EditorCam(camera, kit.renderer.domElement);
  // Edit mode (S3): the two floating right-side panels (Editor + Map).
  const editPanels = new EditPanels();
  // Diagnostic overlay for the mouse-input report (operator 2026-12-16):
  // ring at the cursor + live event readout; F9 toggles, edit auto-enables.
  const pointerViz = new PointerViz();
  pointerViz.dragLookProvider = () => editorCam.dragLook;
  // Edit mode (S5): the placeable-item catalog. Built here — after the boot
  // asset race above resolved (banks ride it, §8) — but its adapters read the
  // module caches lazily per entries() call, so late-arriving banks simply
  // show up on the next dropdown rebuild.
  const itemCatalog = new ItemCatalog();
  editPanels.onPanelHover = () => {
    // §3.2 contract: cursor over the UI ⇒ no fly-cam lock. NOTE (S3 review):
    // while the pointer is locked the browser retargets pointer events to the
    // lock element, so pointerenter only fires once the lock is already
    // released (X or Esc) — lock release is X-driven (editorCam.toggleLock).
    // The exitPointerLock below covers the unlocked hover and keeps the
    // contract honest for any future locked-hover path.
    if (document.pointerLockElement) document.exitPointerLock();
  };
  // Edit mode (S6): the placed-item layer + the ITEM panel wiring. The gate
  // closure reads `mode`/`editorCam.controlMode` at EVENT time (both long
  // initialised before any pointer event can land); the canvas is the
  // listener target, which doubles as the "cursor not over a panel"
  // condition — the panels are DOM siblings over the canvas, so their
  // clicks never reach it.
  const itemLayer = new ItemLayer(
    scene, camera, kit.renderer.domElement, itemCatalog, () => spine,
    () => mode === 'edit' && editorCam.controlMode === 'free',
  );
  // D8: the hybrid doc layer — the doc's kit pieces + procedural crosses
  // render through it in every mode (the root carries itself into the scene).
  const kitDocLayer = new KitDocLayer(scene);
  const syncItemPanel = (): void => {
    const rec = itemLayer.getSelectedRecord();
    // Operator 2026-12-17: an item pick takes over the world selection and
    // activates its panel — the clicked kind IS the live edit target.
    if (rec) { clearWorldSel(); editPanels.openSection('properties', 'props'); }
    // S13 (D4): the checkbox shows the EFFECTIVE state — the record's
    // override flag resolved against the catalog default (the panel never
    // imports the catalog; main resolves, the panel renders).
    editPanels.setSelection(rec
      ? { ...rec, collider: rec.collider ?? colliderDefault(rec.catalog) }
      : null);
    editPanels.setMoving(itemLayer.ghostState === 'moving');
  };
  itemLayer.onSelectionChange = syncItemPanel;
  itemLayer.onChange = syncItemPanel;
  // S16 (D5/D12): dressing selection syncs the compact bar; wheel-rotate and
  // ghost-commit ride the shared delta writers. Operator 2026-12-17: a
  // dressing pick also takes over the world selection.
  itemLayer.onDressingChange = () => {
    if (itemLayer.dressingSelected) clearWorldSel();
    syncDressingBar();
  };
  // Operator 2026-12-17: a canvas click that missed items + dressing routes
  // to the world pick (kit piece / road ribbon / terrain).
  itemLayer.onEmptyPick = (e) => { routeWorldPick(e); };
  itemLayer.onDressingRotate = (key, delta) => writeDressingRotate(key, delta);
  itemLayer.onDressingMoveCommit = (key, pos) => writeDressingMove(key, pos);
  editPanels.onSectionToggle = (panel, name, open) => {
    // §8: the catalog dropdown rebuilds when the ITEM section opens —
    // late-resolving banks simply show up on the next rebuild. S11: the
    // FILE section's slot list follows the same discipline.
    if (panel === 'scenery' && name === 'item' && open) editPanels.refreshItemCatalog();
    // S27 (D16): the BACKDROP shortcut filters the same late-resolving bank.
    if (panel === 'scenery' && name === 'backdrop' && open) editPanels.refreshBackdropCatalog();
    if (panel === 'editor' && name === 'file' && open) editPanels.refreshSlotList();
  };
  // ── S16 (D5): dressing delta writers — shared by the editor hooks, the
  // compact bar and the layer callbacks. Every write re-applies the deltas
  // (idempotent global rewrite) and resyncs the bar's Delete/Restore face.
  const syncDressingBar = (): void => {
    const key = itemLayer.getSelectedDressing();
    const removed = key !== null
      ? (editDoc?.dressingEdits.removed.includes(key) ?? false)
      : false;
    editPanels.setDressingSelection(key, removed);
  };
  const writeDressingRemove = (key: string): void => {
    if (!editDoc) return;
    const ed = editDoc.dressingEdits;
    if (!ed.removed.includes(key)) ed.removed.push(key);
    applyDressingDeltas(ed);
    syncDressingBar();
  };
  const writeDressingRestore = (key: string): void => {
    if (!editDoc) return;
    const ed = editDoc.dressingEdits;
    ed.removed = ed.removed.filter((k) => k !== key);
    ed.moved = ed.moved.filter((m) => m.key !== key);
    applyDressingDeltas(ed);
    syncDressingBar();
  };
  const writeDressingMove = (key: string, pos: [number, number, number]): void => {
    if (!editDoc) return;
    const ed = editDoc.dressingEdits;
    const mv = ed.moved.find((m) => m.key === key);
    if (mv) mv.position = pos; else ed.moved.push({ key, position: pos });
    applyDressingDeltas(ed);
  };
  const writeDressingRotate = (key: string, deltaRad: number): void => {
    if (!editDoc) return;
    const ed = editDoc.dressingEdits;
    const mv = ed.moved.find((m) => m.key === key);
    const cur = mv?.rotY ?? 0;
    if (mv) mv.rotY = cur + deltaRad; else ed.moved.push({ key, rotY: deltaRad });
    applyDressingDeltas(ed);
  };
  editPanels.wireItemSection({
    catalogEntries: () =>
      itemCatalog.entries().map(({ id, category, label }) => ({ id, category, label })),
    onAdd: (catalogId, normal, autoplace) => {
      const n: ItemNormal = normal === 'terrain' || normal === 'default' ? normal : 'up';
      if (autoplace && itemLayer.selected) {
        // §3.9: checked + a selection → the sampler places it near the
        // selection; null = no space (the sampler's only failure mode here —
        // the branch already requires a selection; S6 review NIT 2).
        if (!itemLayer.addAroundSelection(catalogId, n)) {
          editPanels.showHint('No space found near the selection');
        }
      } else {
        itemLayer.armPlace(catalogId, n); // §3.9 manual path: click to place
        editPanels.showHint('Click to place — right-click cancels');
      }
    },
    onClone: () => {
      if (!itemLayer.selected) { editPanels.showHint('Select an item to clone'); return; }
      if (!itemLayer.cloneSelected()) editPanels.showHint('No space found near the selection');
    },
    onMove: () => {
      if (itemLayer.ghostState === 'moving') { itemLayer.commitMove(); return; }
      if (!itemLayer.moveSelected()) editPanels.showHint('Select an item to move');
    },
    onTransform: (patch) => {
      const id = itemLayer.selected;
      if (id) itemLayer.transform(id, patch);
    },
    // S16 (D5): compact bar actions on the selected dressing key.
    onDressingMove: () => {
      if (!itemLayer.moveDressingSelected()) {
        editPanels.showHint('Select a dressing instance to move');
      }
    },
    onDressingDelete: () => {
      const k = itemLayer.getSelectedDressing();
      if (k) writeDressingRemove(k);
      else editPanels.showHint('Select a dressing instance to delete');
    },
    onDressingRestore: () => {
      const k = itemLayer.getSelectedDressing();
      if (k) writeDressingRestore(k);
    },
  });
  // Edit mode (S8): the SETTINGS section — every handler is a session-only
  // live preview (§3.16): nothing here writes editDoc or the save.
  editPanels.wireSettingsSection({
    onControlMode: (m) => {
      if (m === 'free' || m === 'followRandom' || m === 'followPick' || m === 'freeDrive') {
        editorCam.controlMode = m;
        syncEditPanels(); // S26h (H3): the toolbar's Control shortcut follows
      }
    },
    onWeather: (wm, intensity) => {
      const m = wm === 'rain' || wm === 'snow' ? wm : 'none';
      weather.setWeather(m, m === 'none' ? 0 : intensity);
    },
    onMood: (id) => {
      if (!(id in MOODS)) return;
      editorMoodChoice = id as MoodId; // S23 (D11): remember the pick in-session
      applyMood(id as MoodId);
    },
    onSpeed: (f) => editorCam.setSpeed(f),
    onSensitivity: (f) => editorCam.setSensitivity(f),
  });
  // S26h (H2): the operator's "when road(ribbon) is off, the spline handles
  // are still shown" — the handles ride the ribbon toggle. The gate ANDs the
  // edit state, the kit-placement interaction (enterKitPlacement hides the
  // handles via nodeEditor.enabled) and the remembered ribbon state, so every
  // re-apply (toggle, rebuild, kit exit) computes the same answer.
  const syncHandleVis = (): void => {
    nodeEditor.root.visible = mode === 'edit' && nodeEditor.enabled
      && (layerStates()['road-ribbon'] ?? true);
  };
  /** The single toggle path: UI checkboxes, presets and the __outrun hook all
   *  route through here (state registry + handle gate + sky re-grade). */
  const applyViewLayer = (id: string, on: boolean): void => {
    setLayerVisible(scene, id, on);
    if (id === 'road-ribbon') syncHandleVis();
    if (id === 'sky' && on) regradeSkyLayer(); // the mood owns dome vs addon
  };
  // S26h (H3): the session-truth traffic flag — the doc's flag seeds it on
  // entry, the VIEW checkbox owns it afterwards (the rebuild re-applies it to
  // the fresh fleet: the session toggle survives a track switch).
  let editTrafficVisible = true;
  // Goal batch 4 (sim menu): the sim-rate session state — pause flag + speed
  // multiplier (0..2, step 0.1). applySimRate pushes them into the Loop's
  // timeScale; the render pass (camera, interpolation) stays real time, so
  // the editor camera keeps flying while the sim is frozen.
  let simPaused = false;
  let simSpeed = 1;
  const applySimRate = (): void => {
    loop.timeScale = simPaused ? 0 : simSpeed; // `loop` is initialized below; events fire after boot
    syncEditPanels();
  };
  /** The exclusive visibility presets (VIEW section row + toolbar dropdown).
   *  S26i (operator 2026-12-18): the preset owns the traffic flag too —
   *  "All" shows the fleet; Terrain/Track mode hides it. The toolbar's
   *  Traffic checkbox and the VIEW row mirror the result through
   *  syncEditPanels. (Entry keeps the doc's own traffic seed — the preset
   *  semantics bind a PRESET PICK, not the resume path.) */
  const applyViewPreset = (m: 'all' | 'terrain' | 'track'): void => {
    const ids = presetLayerIds(m);
    for (const def of VIEW_LAYERS) {
      applyViewLayer(def.id, ids === null || ids.includes(def.id));
    }
    editTrafficVisible = m === 'all';
    editTraffic?.setVisible(editTrafficVisible);
    syncEditPanels();
  };
  /** S26h (H3): the two-way sync hub — one paint of EVERY session-facing
   *  control (VIEW checkboxes, SETTINGS rows, toolbar) from the session
   *  state. Programmatic .value/.checked writes fire no events, so the UI
   *  handlers never ping-pong. */
  const syncEditPanels = (): void => {
    const states = layerStates();
    editPanels.syncViewLayers(states);
    editPanels.syncSettings({
      controlMode: editorCam.controlMode,
      trafficVisible: editTrafficVisible,
      mood: lastMood,
      viewRange: viewScale,
    });
    editPanels.syncToolbar({
      controlMode: editorCam.controlMode,
      viewMode: viewModeOf(states),
      trafficOn: editTrafficVisible, // S26i: the toolbar checkbox is Traffic now
      simPaused,                      // goal batch 4: the glyph mirrors pause
      simSpeed,                       // goal batch 4: the slider mirrors speed
    });
  };
  // S22 (D9): the VIEW section — the visibility registry as checkboxes.
  // S26h (H3): the handler grew the panel's new residents (traffic + view
  // range moved here from SETTINGS) and the preset row + toolbar sync.
  editPanels.wireViewSection({
    onLayer: (id, on) => {
      applyViewLayer(id, on);
      syncEditPanels(); // S26h (H3): the toolbar mirrors the new state
    },
    onTrafficVisible: (v) => {
      editTrafficVisible = v; // S26h (H3): the session flag — rebuilds re-apply it
      editTraffic?.setVisible(v);
      syncEditPanels();       // S26i: the toolbar's Traffic checkbox mirrors the row
    },
    onViewRange: (s) => { // S22 (D10): session-only, restored on exit
      viewScale = THREE.MathUtils.clamp(s, 1, 4);
      applyViewRange();
    },
    onPreset: (mode2) => { applyViewPreset(mode2); },
  });
  // S26h (H3): the top-center slim toolbar — PLAY TRACK keeps its
  // wirePlayTrack binding; the Control shortcut, the derived view-mode
  // dropdown and the checkbox ride the same shared appliers as the panels
  // (one toggle semantics, two-way synced through syncEditPanels). S26i
  // (operator): the checkbox is TRAFFIC now — the presets own the traffic
  // flag (All on, Terrain/Track off) and this toggle mirrors the VIEW row.
  editPanels.wireToolbar({
    onControlMode: (m) => {
      if (m === 'free' || m === 'followRandom' || m === 'followPick' || m === 'freeDrive') {
        editorCam.controlMode = m;
        syncEditPanels();
      }
    },
    onViewMode: (m) => {
      if (m === 'all' || m === 'terrain' || m === 'track') applyViewPreset(m);
    },
    onTraffic: (on) => {
      editTrafficVisible = on;
      editTraffic?.setVisible(on);
      syncEditPanels(); // the VIEW row mirrors the toolbar toggle
    },
    // Goal batch 4 (sim menu): pause/resume + speed. Both route through
    // applySimRate so the Loop and the toolbar never drift apart.
    onSimPauseToggle: () => {
      simPaused = !simPaused;
      applySimRate();
    },
    onSimSpeed: (s) => {
      simSpeed = THREE.MathUtils.clamp(Number.isFinite(s) ? s : 1, 0, 2);
      applySimRate();
    },
  });
  // Edit mode (S9): the Map panel sections — the doc-facing controls (plan
  // §3.4/§3.12/§3.13/§3.14/§3.19). Every handler routes through the same
  // apply* functions the __outrun.editor hooks use (single source of truth);
  // the closures bind names declared below — event-time only, safe.
  editPanels.wireMapSections({
    onMeta: (patch) => { applyMeta(patch); },
    onGraphics: (patch) => { applyGraphics(patch); },
    onResetGraphics: () => {
      applyGraphics({ ...GRAPHICS_DEFAULTS });
      syncMapNow(); // sliders + checkboxes follow the reset
    },
    onMapSettings: (patch) => { applyMapSettings(patch); },
    onTrackPatch: (patch) => { applyTrackPatch(patch); },
    // S17 (D1/D2): the TERRAIN section's model toggle, knob rows + presets.
    onTerrainMode: (m) => { applyTerrainMode(m === 'field' ? 'field' : 'strip'); },
    onTerrainKnob: (key, v) => { applyTerrainKnobs({ [key]: v } as Partial<FieldKnobs>); },
    onTerrainPreset: (name) => { applyTerrainPreset(name); },
    // S18 (D2): the sculpt brush — arm toggle + radius/strength/mode rows.
    onTerrainSculptArmed: (on) => { setSculptArmed(on); },
    onTerrainSculptBrush: (patch) => {
      if (patch.radius !== undefined) sculptRadius = Math.max(4, Math.min(60, patch.radius));
      if (patch.strength !== undefined) sculptStrength = Math.max(0.1, Math.min(4, patch.strength));
      if (patch.mode === 'add' || patch.mode === 'remove' || patch.mode === 'smooth') {
        sculptMode = patch.mode;
      }
    },
    // S20 (D7): the ROAD section — knob commit (release discipline), the
    // preset packs and the explicit generate button.
    onGeneratorKnobs: (patch) => { applyGeneratorKnobs(patch); },
    onGeneratorPreset: (name) => { applyGeneratorPreset(name); },
    onGenerateRoad: () => { applyGeneratorKnobs({}); },
    // D8: the TRACK section's hybrid row — place kit pieces / run the solver.
    onPlaceKit: (kind, k) => { placeKitFromPanel(kind, k); },
    onAutoCross: () => { applyAutoCross(); },
    // S24 (D13): the TEXTURES section — add / per-control commit / remove.
    onTextureAdd: () => { applyAddTextureLayer(defaultLayer()); },
    // S19 (D3): the TRACK panel's ground-gap slider (the viaduct knob).
    onGroundGap: (g) => { applyGroundGap(g); },
    // S26: the TRACK panel's viaduct variation rows.
    onViaductPatch: (patch) => { applyViaductPatch(patch); },
    onTextureLayerChange: (i, key, value) => {
      applySetTextureLayer(i, { [key]: value } as Partial<TextureLayer>);
    },
    onTextureRemove: (i) => { applyRemoveTextureLayer(i); },
    // S26 (D14): the ROAD TEXTURES section — add / per-control commit / remove.
    onRoadLayerAdd: () => { applyAddRoadLayer(defaultRoadLayer()); },
    onRoadLayerChange: (i, key, value) => {
      applySetRoadLayer(i, { [key]: value } as Partial<RoadLayer>);
    },
    onRoadLayerRemove: (i) => { applyRemoveRoadLayer(i); },
    // Goal batch 11: the ROAD TEXTURES section's pinned BASE STRIP rows.
    onRoadBaseChange: (key, value) => {
      applySetRoadBase({ [key]: value } as Partial<RoadBase>);
    },
    // Goal batch 6: the STYLES section — add / per-control commit / remove.
    // Style bands change GEOMETRY (dressing family + scatter mix), so every
    // commit rebuilds the world (the knob-handler pattern, not the uniform
    // mirror's) — the appliers below bind names declared further down.
    onSceneryStyleAdd: () => { applyAddSceneryStyle(); },
    onSceneryStyleChange: (i, key, value) => { applySetSceneryStyle(i, key, value); },
    onSceneryStyleRemove: (i) => { applyRemoveSceneryStyle(i); },
  });
  // S11: the FILE section — every action routes through main's appliers
  // (single source; the closures bind names declared below, event-time only).
  editPanels.wireFileSections({
    onNew: () => { newMapDoc(); },
    onSave: () => { saveCurrentMap(); },
    onSaveAs: () => { saveAsCurrentMap(); },
    onRevert: () => { revertToLastSave(); },
    onLoadJson: (json) => { loadDocJson(json); },
    onLoadSlot: (slug) => {
      const d = loadSlots()[slug];
      if (d) loadDocJson(serialize(d));
    },
  });
  reflectUniforms.tReflect.value = kit.reflectTexture; // phase 14 wet-road mirror RT
  reflectUniforms.tSsr.value = kit.ssrTexture; // phase 17 SSR march target
  window.addEventListener('resize', () => kit.resize());
  // Live reflection probe for the car paint (operator 2026-12-14: "use a
  // reflection map for the hero and opponent cars"). Assigned once the hero
  // exists below; applyMood + the render loop guard on null.
  let reflectProbe: ReflectionProbe | null = null;

  // ── world: spine + chunk ring (TDD §4) ────────────────────────────────────
  // Phase 24: the title screen is a view of CITY at sunset (operator) — boot
  // builds the city world first; W/S still cycles every stage track.
  // Operator 2026-12-18: ?track=<id> deep-links a stage at boot (e.g. the
  // minimal-texture testbed). Unknown/absent id falls back to city.
  const bootTrackId = new URLSearchParams(window.location.search).get('track') ?? '';
  let spine = new TrackSpine(TRACKS[bootTrackId] ?? TRACKS.city);
  // S26 (D14): the boot spine's road-layer scale — the uniform holder's
  // defaults are generic, so mirror the live spine from frame 1 (the same
  // discipline rebuildWorld follows; boot builds the ring inline).
  setRoadLayerScale(spine.length, spine.def.roadWidth);
  // Goal batch 6: the scenery style bands the live world renders — mirrored
  // from the doc by rebuildWorld/applyWorldDoc (every mode boundary routes
  // through the mirror, so chunks stream in styled). Empty = the pre-batch-6
  // world: 'track' dressing family + base zone params, byte for byte.
  let sceneryBands: SceneryStyleBand[] = [];
  let sceneryVegOverlay: SceneryVegOverlay | undefined;
  const mirrorSceneryBands = (doc: MapDoc | null): void => {
    sceneryBands = doc?.sceneryStyles ?? [];
    sceneryVegOverlay = sceneryBands.length > 0
      ? makeSceneryVegOverlay(sceneryBands, spine.length) : undefined;
  };
  /** Goal batch 12 (operator: "styles are not shown for the track selected"):
   *  the track's DEFAULT dressing as a human label — the pinned STYLES row's
   *  readout. Mirrors the builder's def.id chain (main.ts's styleProps ===
   *  'track' branch): what the track wears where no style band covers it. */
  const sceneryDefaultLabel = (def: TrackDef): string =>
    def.kitRoads ? 'Kit-road network'
    : def.id === 'city' ? 'City skyline'
    : def.id === 'bay' ? 'Beach / Bay'
    : def.id === 'highland' ? 'Countryside'
    : def.id === 'nordic' ? 'Nordic pines'
    : def.id === 'desert' ? 'Desert'
    : def.id === 'drag' ? 'Drag strip'
    : 'Track dressing';
  // S15 (D5): the dressing deltas the live scatter renders — set by
  // applyWorldDoc (title/race) and enterEdit (session), rewritten into the
  // instance matrices by applyDressingDeltas on every chunk build + edit.
  let activeDressingEdits: DressingEdits = emptyDressingEdits();
  /** S15 (D5): which deltas the live scatter renders — the session doc in
   *  edit, the applied world doc (title/race) everywhere else. */
  const currentDressingEdits = (): DressingEdits =>
    (mode === 'edit' && editDoc) ? (editDoc.dressingEdits ?? emptyDressingEdits()) : activeDressingEdits;
  const physics = new PhysicsWorld();
  // S13 (D4): placed items ride the shared physics world — the layer was
  // constructed above (line ~178) but the world only exists here; nothing
  // can place an item between the two (edit mode boots after main()).
  itemLayer.setPhysics(physics);
  /** Goal batch 6: the dominant scenery style's dressing family over a chunk —
   *  its mid sample's (t, terrain elevation at the track centre — the
   *  bandCtxNow axis family) against the mirrored band list. 'track' when no
   *  band covers the chunk (the builder's default chain). */
  const sceneryFamilyAtChunk = (sp: TrackSpine, chunkIndex: number): SceneryPropFamily => {
    const per = sp.samplesPerChunk();
    const mid = Math.min(sp.samples.length - 1, chunkIndex * per + (per >> 1));
    const sm = sp.samples[mid];
    const elev = heightAt(sm.x, sm.z, sp.def, 0, sm.bank, sm.elev);
    return propFamilyAt(sceneryBands, sm.t, elev, sp.length);
  };
  const builder: ChunkBuilder = (def, sp, chunkIndex) => {
    const road = buildRoadChunk(def, sp, chunkIndex);
    const terrain = buildTerrainChunk(def, sp, chunkIndex);
    // Per-track roadside dressing (TDD §4.2 track table). Kit-road maps
    // (Metro rebuild) get nothing: the drive surface IS the kit network
    // (kitRoads.ts attaches it once per load, M2).
    // Goal batch 6: a scenery style band over the chunk's mid sample picks the
    // dressing family (city skyline / countryside farm / beach / desert / none);
    // no band = 'track' = the def.id chain below (byte-identical world).
    const styleProps: SceneryPropFamily = sceneryBands.length > 0
      ? sceneryFamilyAtChunk(sp, chunkIndex) : 'track';
    const props = def.kitRoads ? { group: new THREE.Group() }
      : styleProps === 'city' ? buildCityPropsChunk(def, sp, chunkIndex)
      : styleProps === 'countryside' ? buildHighlandPropsChunk(def, sp, chunkIndex)
      : styleProps === 'beach-bay' ? buildBayPropsChunk(def, sp, chunkIndex)
      : styleProps === 'desert' ? buildDesertPropsChunk(def, sp, chunkIndex)
      : styleProps === 'none' ? { group: new THREE.Group() }
      : def.id === 'city' ? buildCityPropsChunk(def, sp, chunkIndex)
      : def.id === 'bay' ? buildBayPropsChunk(def, sp, chunkIndex)
      : def.id === 'highland' ? buildHighlandPropsChunk(def, sp, chunkIndex)
      : def.id === 'nordic' ? buildNordicPropsChunk(def, sp, chunkIndex)
      : def.id === 'desert' ? buildDesertPropsChunk(def, sp, chunkIndex)
      : def.id === 'drag' ? buildDragPropsChunk(def, sp, chunkIndex) // strip dressing: buildings + signals (bare strip on asset-pass failure)
      : buildPropsChunk(def, sp, chunkIndex);
    props.group.name = 'chunk-props'; // M1 test observability (census)
    road.group.name = 'road-ribbon';  // M1 test observability (kit-road hide)
    if (def.kitRoads) road.group.visible = false; // the kit network draws the surface
    const group = new THREE.Group();
    group.add(road.group, terrain.group, props.group);
    // Roadside dressing (operator 2026-12-14): sign posts + gantries on every
    // circuit. Rides the boot asset race and falls back to the bare group
    // when the pack is absent. Kit-road maps stand down (roadSigns gate).
    // (The Street Objects Pack street furniture was removed 2026-12-15 at
    // operator request — 26.9 MB GLB out of the repo.)
    const signs = buildRoadSignsChunk(def, sp, chunkIndex);
    signs.group.name = 'road-signs'; // M1 test observability (census)
    group.add(signs.group);
    // Phase 18 — instanced vegetation (grass/trees/bushes/rocks), zone-banded
    // with a seam-safe crossfade; ≤6 instanced draws/chunk. Wind sway is one
    // shared-uniform float write in updateWind (zero per-frame allocations).
    // Drag joined the vegetation bank 2026-12-14 (operator: "add some
    // vegetation and fog or whatever" — the widened 110 m band carries a
    // sparse meadow fringe + far silhouettes along the runoff).
    // Goal batch 6: the scenery style overlay blends style belt params over
    // the zone base per cell (undefined = the base passes through).
    const veg = buildVegetationChunk(def, sp, chunkIndex, undefined, sceneryVegOverlay);
    group.add(veg);
    // S15 (D5): stable keys over the fresh scatter, then the active deltas —
    // idempotent global rewrite, so a streamed-in chunk renders edited.
    registerChunkKeys('veg', chunkIndex, veg);
    applyDressingDeltas(currentDressingEdits());
    // (Round 6: the layer-1 enable here used to gate car beams — three.js has
    // no per-object light layers, it only drops lights whose layers miss the
    // camera's, so the gate silently killed the cones. Beams ride layer 0;
    // cone geometry keeps neighbours' rooflines out of them.)
    // S26h (H2): the registry rides the build — chunks stream in long after
    // any rebuild-time applyLayerState, so a toggled-off layer has to gate
    // the late arrivals too (the operator's track-switch leak).
    gateBuiltLayers(group);
    return {
      group,
      colliders: [...road.colliders, ...terrain.colliders],
      centerIndex: chunkIndex * sp.samplesPerChunk(),
    };
  };
  let ring = new ChunkRing(
    spine, scene, builder,
    (specs) => physics.addColliderSpecs(specs),
    (colliders) => physics.removeColliders(colliders),
    camera,
    (c) => unregisterChunk(c), // S15 (D5): streamed-out scatter drops its keys
  );
  // Goal 2026-12-20 (blob-trees): the boot asset race caps at 3.5 s — a slow
  // CDN can land veg-bank.glb AFTER the first chunks built, and those chunks
  // would carry the procedural fallback silhouette for as long as they stay
  // resident. One-shot guard: the memoised bank promise (loadVegBank never
  // re-fetches) re-streams the ring the moment the bank resolves, so every
  // chunk re-resolves its tree slots from the library. Absent bank = the
  // procedural fallback stays, by design.
  if (!isVegBankReady()) {
    void loadVegBank().then((ok) => {
      if (!ok) return;
      ring.disposeAll();
      for (let k = 0; k < 12; k++) ring.update();
    });
  }
  // Screen-change fade (operator 2026-12-14 round 3): starts COVERED so the
  // boot reveal fades the whole app in; every screen change dips through it.
  const fade = new Fade();
  const ridge = addRidgeImpostor(scene);
  ridge.userData.viewTag = 'ridge'; // S22 (D9): visibility-registry root
  /** Round 5: which moods open the car-light gate (hero + rival field). */
  // Sunset counts too (operator 2026-12-14: "my headlights are gone on some
  // tracks" — the bay drive mood is sunset and the light pools went dark
  // while the sky was already dim; the controller contract always listed
  // "sunset opt." beside night/twilight).
  const moodLightsOn = (id: MoodId): boolean =>
    id === 'night' || id === 'twilight' || id === 'sunset';

  /** Mood application with ridge re-grade (phase 7: haze follows the sky). */
  // S8 §3.16: the editor's mood preview is session-only — lastMood mirrors
  // the applied mood so the SETTINGS panel can sync its select on enterEdit.
  let lastMood: MoodId = 'sunset';
  // S23 (D11): the white room is the editor's default — entering edit lands
  // on neutral unless the user already picked a mood this session. The pick
  // is session-only like the whole §3.16 preview block: it never touches
  // the map doc, and race/title moods are untouched by it.
  let editorMoodChoice: MoodId | null = null;
  // S22 (D10): view range — the SETTINGS slider scales the chunk-streaming
  // window (ChunkRing.setViewScale) together with fog far and the camera far
  // plane (base 1400 = the construction value, slider 1..4×). Fog far never
  // exceeds the camera far plane — past it the fog is invisible anyway.
  // Restored to base on the way out of edit (restoreView).
  const VIEW_BASE_FAR = 1400;
  let viewScale = 1;
  const applyViewRange = (): void => {
    camera.far = VIEW_BASE_FAR * viewScale;
    camera.updateProjectionMatrix();
    const fog = scene.fog;
    if (fog && 'far' in fog) {
      const base = MOODS[lastMood].fog?.far ?? 900;
      fog.far = Math.min(base * viewScale, camera.far);
    }
    ring.setViewScale(viewScale);
  };
  /** S22: leaving edit restores the full scene — every layer re-shown
   *  (`skipEditItems` on the way out: itemLayer owns that root and its exit
   *  hides it, §3.17) and the view range back to base. S26h (H4): the scale
   *  is a parameter — the EDITOR entry rides the full draw distance (the
   *  operator's "defaults should be long (full) draw distance"), race/title
   *  keep the construction base. */
  const restoreView = (skipEditItems: boolean, scale = 1): void => {
    viewScale = scale;
    setAllLayersVisible(scene, skipEditItems ? 'edit-items' : undefined);
    regradeSkyLayer();
  };
  // S26h (H4): the editor's default draw distance — the slider's full 4×
  // (chunk streaming + fog far + camera far all ride applyViewRange).
  const EDIT_VIEW_DEFAULT = 4;
  /** S22 (D9): the sky layer's roots include BOTH the dome and the addon
   *  sky — the mood owns which one renders, so every re-show of the layer
   *  re-asserts the mood's sky (setMood resets the fog; the view-range
   *  scale re-applies after). */
  const regradeSkyLayer = (): void => {
    sky.setMood(lastMood);
    applyViewRange();
  };
  const applyMood = (id: MoodId): void => {
    lastMood = id;
    sky.setMood(id);
    ridgeSetMood(ridge, id);
    // Goal batch 12: the ocean mirrors the sky — grade its horizon/zenith/
    // glint off the same mood (the fixed sunset palette read as a pink wall
    // under the editor's neutral room and every other mood's dome).
    setOceanMood(id);
    // Operator backdrop crop 2026-12-14: skirt disc + valley wall grade with
    // the mood (ground tone pulled toward the fog colour) so the horizon band
    // reads in the fog family instead of static dark olive.
    setSkirtMood(plain, wall, id);
    kit.setMoodHaze(id); // phase 18: retint/re-strength the horizon haze bands
    // Phase 18 — car realism pass: H's gradient+sun-glow bake becomes the
    // scene IBL (clearcoat glints, wet-road streaks) AFTER sky.setMood so it
    // wins; night/dusk moods switch the headlights on. `car` is defined below
    // but this closure only runs after boot, so the reference is safe.
    applyEnvironment(scene, kit.renderer, id);
    // Round 5: the gate covers the whole field — hero lamps + nose point
    // lights AND the rival fleet's (operator: headlights on players+opponents).
    car.setLightsOn(moodLightsOn(id));
    qr?.setRivalLights(moodLightsOn(id));
    // Operator crop 2026-12-14 (nordic twilight): "would be nice with
    // headlights..." — the civvy fleets' head pools ride the same gate.
    traffic?.setLightsOn(moodLightsOn(id));
    titleTraffic?.setLightsOn(moodLightsOn(id));
    // Goal batch 10: the police cruisers' nose spots ride the same window
    // (operator: "all opponents and cops get proper front lights"). mw is
    // null outside a Most Wanted run — the optional chain covers title/edit.
    mw?.setLightsOn(moodLightsOn(id));
    // Operator crops 2026-12-14 (night city v1+v2): dark liveries silhouette
    // to pure black under the night rig, but a flat emissive fill "washed the
    // colors like turned-up ambient". Night response = albedo floor at load +
    // mood-scaled env bump on registered paint (carFill.ts): night 1, twilight
    // 0.55, day moods untouched.
    applyCarNightResponse(id === 'night' ? 1 : id === 'twilight' ? 0.55 : 0);
    // Mood/track change → the probe's next sweep picks up the new sky/world.
    reflectProbe?.invalidate();
    // S22 (D10): sky.setMood rebuilt the fog at the mood base — re-apply the
    // view-range scale so a mood switch never silently resets it.
    applyViewRange();
    // S26 (D16): the mood ALSO re-bases the exposure (sky.setMood) and the
    // haze weighting (setMoodHaze) — outside edit, re-push the global
    // graphics block so the panel's knobs survive track/mood switches.
    // Inside edit the doc's graphics own these knobs (unchanged behaviour;
    // mode is still the previous state during the entry dip, which lands
    // the global baseline exactly where the session starts).
    if (mode !== 'edit') applyGlobalGfx();
  };
  // Phase 7: ground skirt + valley-wall ring. The terrain strips stop at
  // terrainHalfWidth and beyond them the sky showed through ("the low terrain
  // just ends", operator shot). First skirt attempt was a single fogged disc:
  // fog washed it olive→fog-colour and it read as a beach/void band ("it's not
  // supposed to end?! closed loop"). Now: fog-free disc out to r=1000 plus a
  // displaced hill band (r=1000..1150) whose crests close the horizon ring
  // under the ridge impostor — the world reads closed from every angle.
  const plain = new THREE.Mesh(
    new THREE.CircleGeometry(1000, 48),
    new THREE.MeshStandardMaterial({ color: 0x4d4839, roughness: 1, fog: false }),
  );
  plain.rotation.x = -Math.PI / 2;
  plain.position.y = -1;
  plain.userData.viewTag = 'skirt'; // S22 (D9): visibility-registry root
  scene.add(plain);
  const wallGeo = new THREE.RingGeometry(1000, 1150, 72, 4);
  wallGeo.rotateX(-Math.PI / 2);
  {
    const pos = wallGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      const r = Math.hypot(x, z);
      const t = THREE.MathUtils.clamp((r - 1000) / 150, 0, 1);
      const n = fbm(x * 0.006 + 9.2, z * 0.006 - 3.1, 57, 4);
      pos.setY(i, -1 + Math.sin(Math.PI * t) ** 1.5 * (18 + 16 * n));
    }
    wallGeo.computeVertexNormals();
  }
  const wall = new THREE.Mesh(
    wallGeo,
    new THREE.MeshStandardMaterial({ color: 0x46412f, roughness: 1, fog: false }),
  );
  scene.add(wall);
  wall.userData.viewTag = 'skirt'; // S22 (D9): rides the skirt layer
  // Operator 2026-12-14 (drag finish crop: "end of the strip is the end of the
  // world"): the phase-7 pair stays fog:false (a full fog wash read as a
  // beach/void band back then), but they now ride a distance-gated haze that
  // setSkirtMood re-grades per mood — near skirt keeps its tone, far skirt
  // dissolves into the fog colour so the horizon closes at night too.
  addSkirtHaze(plain, wall);
  const weather = new WeatherSystem(scene);

  // Phase 14: planar reflection gate — flat wet roads only (city, bay coast).
  // The mirror plane is y = planeH, so an elevated spine would skew the
  // reflection; strength 0 skips the pass entirely. Recomputed once per spine
  // (reference compare), never per frame beyond a heightAt loop on load.
  let reflectStrength = 0;   // effective strength the shader sees (ramped)
  let reflectGate = 0;       // flatness verdict for the current spine
  let reflectRange = 0;
  let reflectSpine: TrackSpine | null = null;
  let ssrStrength = 0.45;     // operator wet-road rule (2026-12-14): the kit
                              // is rain-only now, so its in-rain read goes up
                              // (0.35 was tuned when it also lit dry sky; 0.55
                              // read milky in the night close-up — 0.45)
  const computeReflect = (): void => {
    if (reflectSpine === spine) return;
    reflectSpine = spine;
    let lo = Infinity;
    let hi = -Infinity;
    for (const sm of spine.samples) {
      const y = heightAt(sm.x, sm.z, spine.def, 0, 0); // elev excluded on purpose
      if (y < lo) lo = y;
      if (y > hi) hi = y;
    }
    reflectRange = hi - lo;
    // The gate measures LATERAL flatness (course elevation deliberately
    // excluded: the spine now climbs and dips, operator 2026-12-14). The
    // mirror plane follows the car per frame (renderReflection's planeH =
    // car.renderPos.y − 0.6), so the ride's elevation never skews the mirror.
    // Operator wet-road rule (2026-12-14): rain-only kit, and when it IS
    // raining the read goes UP — 0.5 → 0.75 on flat spines ("more visible
    // when it IS raining").
    reflectGate = reflectRange < 0.75 ? 0.75 : 0;
  };

  // Live document title: the hardcoded "— The Mountains" in index.html fed
  // the "only one track is playable" illusion (operator feedback, 2026-12-11).
  const setDocTitle = (): void => {
    document.title = `OUTRUN // 86 — ${spine.def.name}`;
  };

  // Signature title look (§3.7 + phase 24 operator: "a view of the city at
  // sunset clear sky"): EVERY menu track rides the sunset mood — the low sun
  // is the signature, the track mood only lives inside a race. The ridge ring
  // stays on every track — it is the horizon filler behind the start-line void.
  const titleMood = (): MoodId => 'sunset';

  // ── S10 (§3.12): the custom-map registry ──────────────────────────────────
  // registeredDocs maps the canonical custom track ids (`custom:<slug>`) to
  // the documents that registered them — boot-fetched committed maps and
  // this session's loadDoc/loadDoc-registered maps alike. The title tagline
  // provider, the mode gate and applyWeather all consult it; selectMap reads
  // it to rebuild the session doc. Keyed by id, NOT slug: the slug can drift
  // (taken-set changes), the id is what TRACKS and the UI carry.
  const CUSTOM_PREFIX = 'custom:';
  const registeredDocs: Record<string, MapDoc> = {};
  /** The map dropdown's list — built-in menu tracks (minus the drag strip,
   *  a mode-only world) + registered customs. Same rule as titleScreen's
   *  runtime track list; the two stay in sync through the TRACKS record. */
  const allMapIds = (): string[] => Object.keys(TRACKS).filter((id) => id !== 'drag');

  /** Week 8 weather particles per track (TDD §5): Nordic blizzard, city shower.
   *  Phase 24: the title menu always rides a CLEAR sky (operator) — particles
   *  return with the track mood when a mode starts. S10: edit sessions ride
   *  clear too (§3.16 — the weather PREVIEW hook is the only path that puts
   *  particles in edit), and a registered custom map picks deterministically
   *  from its doc's mapSettings.weather set, seeded by the map seed
   *  (§3.12 / R2-1 — the same map always races in the same weather; an empty
   *  set = no restriction = clear). Built-ins keep the hardcoded behaviour
   *  verbatim. `mode` is initialized before any call site runs (boot settles
   *  → loop), so the title/edit checks are safe from this closure. */
  const applyWeather = (trackId: string): void => {
    if (mode === 'title' || mode === 'edit') weather.setWeather('none', 0);
    else if (registeredDocs[trackId]) {
      const set = registeredDocs[trackId].mapSettings.weather
        .filter((w) => w === 'none' || w === 'rain' || w === 'snow');
      if (set.length === 0) { weather.setWeather('none', 0); return; }
      const seed = Math.abs(Math.round(TRACKS[trackId]?.seed ?? 0));
      const pick = set[seed % set.length];
      weather.setWeather(pick, pick === 'snow' ? 1 : pick === 'rain' ? 0.5 : 0);
    }
    else if (trackId === 'nordic') weather.setWeather('snow', 1);
    else if (trackId === 'city') weather.setWeather('rain', 0.5);
    else weather.setWeather('none', 0);
  };

  // ── look pass (TDD §3.3/§3.4): mood presets + cached PMREM envs ───────────
  const sky = new SkyRig(scene, kit.renderer);
  sky.prewarm('night'); // bake the title/race envs behind the loading screen
  sky.prewarm('sunset');
  sky.prewarm('neutral'); // S23 (D11): the editor white room — no first-entry hitch
  // Realism pass — FX lighting: hand RenderKit the rig's live lights by
  // reference (one-time wiring; updateFx reads color/intensity every frame
  // so the smoke plume inherits TOD color + brightness).
  kit.setFxLights(sky.sun, sky.hemi);

  const vehicle = new RapierVehicle(physics, spine);
  const car = new Car(scene, vehicle);
  // Reflection probe: progressive cube sweep around the hero (one face per
  // frame every 2.5 s) PMREM'd into the registered car-paint envMap
  // (carFill.ts). The hero hides during capture; rivals stay in the shot.
  reflectProbe = new ReflectionProbe(kit.renderer, scene, car.group);
  // Handling lab (AAA_PLAN phase 0): inert tuning harness — the sim loop only
  // reads `hold`. Poked via window.__outrun.lab.
  const lab = new HandlingLab({ vehicle, getSpine: () => spine, getRing: () => ring });

  const cam = new ChaseCam(camera);
  const input = new Input();
  // Week 14 — touch pads (no DOM on non-touch devices without ?touch=1).
  const touch = new TouchControls(input);
  // ── meta-save + C64 / Synth mode (§3.8 / §7 W9) ───────────────────────────
  let saveData: SaveData = loadSave();
  // Handling profile from the meta-save (Arcade / Simulation; vehicle built
  // above, settings rows + __outrun.setSettings re-apply on every patch).
  vehicle.setHandling(saveData.settings.handling);
  // CAR row batch: mount the persisted hero right away (the controller no
  // longer auto-mounts its default — the pick must not cost a wasted load).
  car.setCar(saveData.settings.car);
  // S26d: the persisted reflection variant rides from frame 1 — module state
  // that every LATE paint registration reads at mount time, so traffic/rival
  // banks spawned later answer the same variant.
  setCarReflectionVariant(saveData.settings.reflections);
  let chiptune: Chiptune | null = null;
  const setC64 = (on: boolean): void => {
    saveData = patchSave({ c64: on });
    kit.setSynth(on);           // CRT pass appended after OutputPass (§3.8 #1)
    hud.setPixelGauges(on);     // pixel cluster swaps in for the vector gauges
    hud.setRadio(on);
    // S26g1: c64 is TIMBRE ONLY now — the bed's on/off lives in
    // settings.musicOn (the bed starts on the first gesture, c64 or not).
    chiptune?.setVariant(on ? 'c64' : 'synthwave');
  };
  const hud = new Hud(document.getElementById('hud')!, () => setC64(!saveData.c64),
    () => { if (mode === 'edit') exitEdit(); else enterEdit(); });
  hud.setGameplay(false); // title first (§3.7)
  const gauges = new PixelGauges(document.getElementById('hud')!);
  kit.setSynth(saveData.c64);   // persisted easter-egg state (§3.8)
  hud.setPixelGauges(saveData.c64);
  hud.setRadio(saveData.c64);

  // ── quality tiers (§3.9, W10): shadow res · particle density · res baseline ─
  // 'auto' probes the GL renderer string; Low halves weather particles and
  // drops the dynamic-res baseline to the 0.75 floor. The Clouds column of the
  // tier table has no target system in this build (sky dome + one ridge
  // impostor), so tiers only touch the three knobs that exist.
  let tierId: 'low' | 'medium' | 'high' | 'ultra' = 'high';
  const detectTier = (): 'low' | 'medium' | 'high' => {
    try {
      const gl = kit.renderer.getContext();
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const name = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
      if (/swiftshader|llvmpipe|software/i.test(name)) return 'low';
      if (/intel|iris|uhd/i.test(name)) return 'medium';
      return 'high';
    } catch {
      return 'high';
    }
  };
  // S26f: the fleet declarations ride up HERE (before applyTier) so the tier
  // pass can re-gate an existing fleet's beam cones without a TDZ trip.
  let traffic: TrafficFleet | null = null;
  // Phase 24 — the title attract fleet: a dense civvy flow rides behind the
  // menu (the follow camera chases one of its cars). Kept separate from the
  // race `traffic` so startMode can respawn with race-tuned counts. Built
  // WITHOUT a vehicle reference: the parked hero must never take bump
  // impulses from passing civvies while the menu is up (civvies still read it
  // as a lane obstacle — they brake and change lanes around it).
  let titleTraffic: TrafficFleet | null = null;
  // Operator goal 2026-12-20: the S26f ULTRA civvy light rig is RETIRED —
  // the beam cones ("weird geometric light cones") and the six-spot nearest
  // pool (real lights that made opposing drivers look like they switched
  // their lights on at close range — only the six nearest carried one).
  // The night read is bloom-only now: traffic.ts setLightsOn lifts the head
  // lenses past the pinned 1.0 bloom threshold. ULTRA keeps its shadow
  // penumbra + volumetric clouds below.

  /** S26 (D16): push the GLOBAL graphics block (the main-menu panel's knobs,
   *  persisted in the meta-save) into the live systems — the same wiring
   *  applyGraphics runs for the per-map doc block, sourced from
   *  saveData.settings.gfx instead. Title/race baseline; inside an edit
   *  session the doc's graphics own these knobs. applyMood's tail re-runs
   *  it after a mood re-base (sky.setMood rewrites the exposure,
   *  setMoodHaze re-weights the haze), so a track/mood switch never
   *  silently eats the user's knobs.
   *  S26h (H5): the live tier CAPS the post knobs — the stored preference is
   *  untouched (the save keeps the raw value), only the EFFECTIVE value is
   *  scaled, so `low` hardware sheds the costly passes (SSR ray-march, SSAO,
   *  lens flare) and halves bloom regardless of the preference. Defined ABOVE
   *  applyTier so the tier pass re-runs it live — a tier change updates the
   *  caps without waiting for the next mood/track switch. */
  const applyGlobalGfx = (): void => {
    const g = saveData.settings.gfx;
    const cl = (v: number, k: string): number => {
      const b = GFX_BOUNDS[k];
      return b ? THREE.MathUtils.clamp(v, b[0], b[1]) : v;
    };
    // S26h (H5): the tier ceilings on the effective post knobs (see above).
    const capSsr = tierId === 'low' ? 0 : tierId === 'medium' ? 0.5 : 1;
    const capBloom = tierId === 'low' ? 0.5 : 1;
    const aoOn = tierId === 'low' ? false : g.ao;
    const flareOn = tierId === 'low' ? false : g.flare;
    // Exposure is a RELATIVE knob: each mood owns the absolute base (the Sky
    // addon runs hot — night sits at 0.61, sunset at 1.27; an absolute
    // override would re-grade every mood away from its art direction). The
    // slider scales the CURRENT mood's base around the 1.27 reference
    // (GRAPHICS_DEFAULTS.exposure — "the reference exposure" MOODS comment),
    // so the default knob value reproduces the mood exactly and moving it
    // brightens/darkens every mood proportionally.
    const base = MOODS[lastMood]?.exposure ?? 1.0;
    kit.renderer.toneMappingExposure = base * (cl(g.exposure, 'exposure') / 1.27);
    kit.setBloomStrength(cl(g.bloomStrength, 'bloomStrength') * capBloom);
    kit.setAOEnabled(aoOn);
    kit.setAoScale(cl(g.aoScale, 'aoScale'));
    ssrStrength = cl(g.ssr, 'ssr') * capSsr;
    kit.setHazeStrength(cl(g.haze, 'haze'));
    kit.setLensFlare(flareOn);
    // Goal batch 10: the shadow knobs — range (frustum half-extent), quality
    // (map resolution) and softness (PCF radius) ride the same save block as
    // the post knobs, so the panel's three new sliders flow through here.
    sky.setShadowRange(cl(g.shadowRange, 'shadowRange'));
    sky.setShadowRes(cl(g.shadowRes, 'shadowRes'));
    sky.setShadowSoftness(cl(g.shadowSoft, 'shadowSoft'));
  };

  const applyTier = (pref: TierPref, seedShadows = true): void => {
    tierId = pref === 'auto' ? detectTier() : pref;
    if (tierId === 'low') { weather.setDensity(0.5); kit.setResStart(2); }
    else if (tierId === 'medium') { weather.setDensity(1); kit.setResStart(1); }
    // S26 (D16): ULTRA — the top tier: the full-res baseline.
    else if (tierId === 'ultra') { weather.setDensity(1); kit.setResStart(0); }
    else { weather.setDensity(1); kit.setResStart(0); }
    // Goal batch 10: the tier ladder SEEDS the shadow knobs (quality + the
    // S26f softness) into the save, then applyGlobalGfx pushes them live —
    // a tier change re-seeds the sliders; moving a slider overrides until
    // the next tier change. The range knob is the operator's alone (the tier
    // never touched it before). BOOT passes seedShadows=false so the saved
    // knob values survive a reload (the save owns them between tier changes).
    if (seedShadows) {
      const seedRes = tierId === 'low' ? 1024 : tierId === 'ultra' ? 4096 : 2048;
      const seedSoft = tierId === 'ultra' ? 3.5 : 1;
      saveData = patchSave({
        settings: {
          ...saveData.settings,
          gfx: { ...saveData.settings.gfx, shadowRes: seedRes, shadowSoft: seedSoft },
        },
      });
    }
    // Goal batch 8 (operator: "dynamic sharp bumps (at ultra)"): the sharp
    // drop-impact ripples on the wet film are an ULTRA-only fidelity pass.
    reflectUniforms.uImpact.value = tierId === 'ultra' ? 1 : 0;
    // Operator goal 2026-12-20: the ULTRA fidelity pass keeps the soft PCF
    // penumbra + the volumetric cloud deck; the civvy beam cones + six-spot
    // pool are retired (bloom-only headlights now — traffic.ts setLightsOn).
    const ultra = tierId === 'ultra';
    sky.setCloudMode(ultra ? 'volumetric' : 'shell');
    // S26h (H5): the texture-quality gate + the post caps both ride the tier —
    // a tier change re-runs them live (the caps read tierId; setTextureQuality
    // refreshes the cached anisotropy in place).
    setTextureQuality(tierId);
    applyGlobalGfx();
  };
  applyTier(saveData.tier, false); // boot: shadows/particles/res + gfx caps + texture gate (saved knob values win)

  // ── audio: 100 % Web Audio, created on the first user gesture (§5) ────────
  let audioCtx: AudioContext | null = null;
  let engine: EngineSynth | null = null;
  let siren: SirenSynth | null = null;
  let mix: AudioMix | null = null; // Week 11: shared bus → master → limiter
  // S26g3: the traffic bed + honks + ambience ride the same graph.
  let honk: HonkSynth | null = null;
  let trafficBed: TrafficBed | null = null;
  let ambience: AmbienceSynth | null = null;
  let honkScan = 0;   // trigger scans run (test readback)
  let bedUpdates = 0; // bed feeds run (test readback)
  let nextHonkAt = 0; // ctx-seconds cooldown gate (one horn per burst)

  /** S26g3: which ambience bed is live — the explicit pick, or the track's
   *  auto-resolution ('auto' follows the spine id). */
  const resolveAmbience = (): AmbienceType | null => {
    const a = saveData.settings.ambience;
    return a === 'auto' ? autoAmbience(spine.def.id) : a;
  };

  /** S26g3: push the settings into the ambience synth (track loads, the
   *  SOUND panel rows, the test contract). No synth yet → the pick waits,
   *  same contract as applySong. */
  const applyAmbience = (): void => {
    ambience?.setBed(resolveAmbience());
    ambience?.setLevel(saveData.settings.ambienceLevel);
  };

  const ensureAudio = (): void => {
    if (audioCtx) return;
    audioCtx = new AudioContext();
    mix = new AudioMix(audioCtx);
    engine = new EngineSynth(audioCtx, mix.sfxOut);
    // S26g2: the hero mount picks its voice at boot (Porsche = flat-6,
    // Audi = V10); car swaps re-voice through applyEngineProfile().
    engine.setProfile(ENGINE_PROFILES[heroProfileId(saveData.settings.car)]);
    siren = new SirenSynth(audioCtx, mix.sfxOut);
    // §3.8 #3: music bed under the engine, ducked by engine level.
    chiptune = new Chiptune(audioCtx, mix.musicOut);
    chiptune.setSong(saveData.settings.song); // phase 18: persisted song choice
    // S26g1: the bed is first-class — c64 only picks the TIMBRE now (the
    // old gate started the music only inside the easter egg).
    chiptune.setVariant(saveData.c64 ? 'c64' : 'synthwave');
    mix.setVolumes(saveData.settings.master, saveData.settings.music, saveData.settings.sfx);
    // S26g3: the horn + the civvy wash + the ambience beds boot with the
    // graph (the gesture gate is the autoplay policy — all three resume here).
    honk = new HonkSynth(audioCtx, mix.sfxOut);
    honk.resume();
    trafficBed = new TrafficBed(audioCtx, mix.sfxOut);
    trafficBed.resume();
    ambience = new AmbienceSynth(audioCtx, mix.ambienceOut);
    ambience.setBed(resolveAmbience());
    ambience.setLevel(saveData.settings.ambienceLevel);
    ambience.resume();
    if (saveData.settings.musicOn) chiptune.start();
  };

  /** S26g1: the music-bed gate shared by every settings path (pause menu,
   *  SOUND panel, __outrun.setSettings) — on = boot the graph if needed and
   *  start the bed; off = stop it. start()/stop() are idempotent. */
  const applyMusicGate = (): void => {
    if (saveData.settings.musicOn) { ensureAudio(); chiptune?.start(); }
    else chiptune?.stop();
  };

  // S26g1: music is first-class — the FIRST user gesture (title included)
  // boots the graph and, with musicOn (the default), starts the bed. No
  // easter egg required any more; the listeners remove themselves so the
  // gesture path runs exactly once.
  const audioGesture = (): void => {
    window.removeEventListener('pointerdown', audioGesture);
    window.removeEventListener('keydown', audioGesture);
    ensureAudio();
    if (audioCtx?.state === 'suspended') void audioCtx.resume();
  };
  window.addEventListener('pointerdown', audioGesture);
  window.addEventListener('keydown', audioGesture);

  /** Week 11 settings UI hook: push the meta-save mix sliders into the bus. */
  const applyAudioSettings = (): void => {
    if (!mix) return;
    const s = saveData.settings;
    mix.setVolumes(s.master, s.music, s.sfx);
  };

  /** Phase 18: push the persisted song choice into the chiptune sequencer.
   *  Called from the pause-menu MUSIC SOURCE row and the M hotkey; before the
   *  first user gesture there is no context yet, so the choice simply waits. */
  const applySong = (): void => {
    if (chiptune) chiptune.setSong(saveData.settings.song);
  };

  /** S26g2: re-voice the engine synth for the current hero mount (car-swap
   *  paths: pause-menu CAR row, __outrun.setSettings). No synth yet (no
   *  gesture) → the pick simply waits, same contract as applySong. */
  const applyEngineProfile = (): void => {
    engine?.setProfile(ENGINE_PROFILES[heroProfileId(saveData.settings.car)]);
  };

  /** Week 11 accessibility: reduced motion pins the chase-cam FOV; the CVD-safe
   *  strobe palette reaches any live pursuit units. */
  const applyAccessibility = (): void => {
    const s = saveData.settings;
    cam.setReducedMotion(s.reducedMotion);
    mw?.setStrobePalette(s.colorblind);
  };

  // ── title ↔ mode state machine (§3.7 / §6) ────────────────────────────────
  // 'edit' (docs/edit-mode-plan.md §3.1): top-level editor state beside the
  // race states — NOT a ModeId (the mode registry stays race-only).
  let mode: 'title' | 'drive' | 'result' | 'edit' = 'title';
  let activeModeId: ModeId = 'mostWanted';
  let mw: MostWanted | null = null;
  let qr: QuickRace | null = null;
  // Crossing traffic (operator 2026-12-15): the overpass decks that carried
  // it are GONE with the Metro rebuild (2026-12-15) — the fleet stays as
  // lane-less scaffolding (setLanes([]) always; full removal is backlog).
  const crossTraffic = new CrossTrafficFleet(scene);

  // S26f: `traffic` + `titleTraffic` declare up beside applyTier — the tier
  // pass re-gates their beam cones (a TDZ trip otherwise).
  const TITLE_CIVVIES = 60;   // "lots of traffic" (race derives 26–64)
  const spawnTitleTraffic = (): void => {
    titleTraffic?.dispose();
    titleTraffic = spine.def.id === 'drag'
      ? null
      : new TrafficFleet(scene, spine, { physics, civvyCount: TITLE_CIVVIES, groundCheck: (ch) => ring.hasChunk(ch) });
    // The menu rides sunset on every track (titleMood), so the attract
    // fleet's head pools open at spawn; applyMood re-gates on every switch.
    titleTraffic?.setLightsOn(true);
  };
  // Edit mode (build S1): traffic-only ambience fleet — the title pattern
  // (built WITHOUT a vehicle ref so the parked hero never takes bump
  // impulses), lights gated off for the clear-weather editor session.
  let editTraffic: TrafficFleet | null = null;
  // §3.13: density 0..1 → fleet size. 0.6 (defaultMapSettings' density) maps
  // to the 60-civvy edit default — continuity with TITLE_CIVVIES; the floor
  // keeps the fleet's spawn-loop division (s0 = i/civvyCount·length) safe.
  const editCivvyCount = (density: number): number =>
    Math.max(8, Math.min(100, Math.round(density * 100)));
  // §3.13: the rebuild-on-change debounce handle (setMapSettings traffic
  // knobs); exitEdit clears it so a pending rebuild can't spawn a fleet on
  // the title screen.
  let trafficRebuildTimer = 0;
  const spawnEditTraffic = (): void => {
    editTraffic?.dispose();
    const ms = editDoc?.mapSettings.traffic; // S9: the doc's traffic block
    editTraffic = spine.def.id === 'drag'
      ? null
      : new TrafficFleet(scene, spine, {
          physics,
          civvyCount: ms ? editCivvyCount(ms.density) : TITLE_CIVVIES,
          groundCheck: (ch) => ring.hasChunk(ch),
          variation: ms?.variation,
          types: ms?.types,
        });
    editTraffic?.setLightsOn(false);
    // The doc's enabled flag gates the fresh fleet (S9): the SETTINGS
    // session toggle is transient by design (§3.16) — a rebuild re-reads
    // the doc, which is the persistent owner.
    if (ms && !ms.enabled) editTraffic?.setVisible(false);
  };
  // Edit mode (S8 §3.15): the editor camera's follow source + mode side
  // effects. Every reader runs at event/frame time, so the nullable fleet
  // stays optional (drag has no civvies — the follow modes simply freeze).
  editorCam.followSource = {
    pickRandom: () => { editTraffic?.pickFollowCar(); },
    pose: (out) => (editTraffic ? editTraffic.followPose(out) : NaN),
    sampleIndex: () => editTraffic?.followSampleIndex() ?? -1,
    setIndex: (i) => { editTraffic?.setFollowIndex(i); },
    pickByRay: (ray) => editTraffic?.pickByRay(ray) ?? -1,
  };
  editorCam.onModeChange = (m) => {
    // freeDrive shows the hero + hands the view to ChaseCam; leaving the
    // mode hides it again (§3.2). Outside edit the visibility owners
    // (boot/titleToMenu/startMode) take over — never fight them.
    if (mode !== 'edit') return;
    if (m === 'freeDrive') {
      car.group.visible = true;
      cam.snap();
    } else {
      car.group.visible = false;
    }
  };
  /** S8 freeDrive: nearest-sample seat at (x, z) — the canvas click path
   *  and the editor.driveTo hook share this (build-plan S8 test 3). */
  const driveTo = (x: number, z: number): void => {
    const idx = spine.nearestIndex(x, z, vehicle.sampleIndex);
    vehicle.placeAt(spine.samples[idx].s, 0);
    // House settle pattern (boot / titleToMenu): pre-build the ring window
    // under the seat, then settle the suspension synchronously — without it
    // the car seats ~10 cm high on unbuilt chunks and throttle finds no
    // traction (probe 2026-12-15: contacts 1, forwardSpeed pinned at 0).
    ring.setCarIndex(vehicle.sampleIndex);
    for (let k = 0; k < 12; k++) ring.update();
    for (let i = 0; i < 90; i++) {
      vehicle.step(STEP, { throttle: 0, brake: 0, steer: 0, handbrake: false });
    }
    car.applyRenderPose(1);
    car.group.visible = true;
    cam.snap();
  };
  editorCam.onDriveClick = driveTo;
  let mp: MPClient | null = null;
  let tt: TimeTrial | null = null;
  let drag: DragRace | null = null;
  let champ: Championship | null = null;
  let resultShown = false;
  // Operator goal 2026-12-20 (PLAY TRACK): the session doc the race world
  // renders. The editor's spine IS the doc's geometry (applyTrackPoints
  // re-splines on every drag commit), so PLAY TRACK no longer re-keys the
  // spine through a full world rebuild for an identical ribbon — it hands
  // runMode the doc directly. Consumed (and cleared) by runMode.
  let pendingRaceDoc: MapDoc | null = null;
  let sendAcc = 0; // 20 Hz snapshot accumulator (Week 7)
  let oceanT = 0;  // ocean wave clock (Week 8)

  /** Player's arc-length position (m) along the current spine. */
  const playerArc = (): number => spine.samples[vehicle.sampleIndex].s;

  const fmtClock = (t: number | null): string =>
    t === null ? '—' : `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`;

  /** Time-trial HUD line: run clock, stored best, sector deltas. */
  const ttLine = (run: TimeTrial): string => {
    const splits = run.splits.map((sp, i) => {
      if (sp === null) return `S${i + 1} —`;
      const d = run.deltas[i];
      return `S${i + 1} ${d === null ? fmtClock(sp) : `${d >= 0 ? '+' : ''}${d.toFixed(2)}`}`;
    }).join(' ');
    return `TT ${fmtClock(run.clock)} · BEST ${fmtClock(run.bestTime)} · ${splits}`;
  };

  const teardownModes = (): void => {
    mw?.dispose(); mw = null;
    qr?.dispose(); qr = null;
    mp?.close(); mp = null;
    tt?.dispose(); tt = null;
    drag?.dispose(); drag = null;
    traffic?.dispose(); traffic = null;
  };

  // One build on every host: multiplayer is offered only where a relay
  // actually answers (probe below). Static hosting (GitHub Pages) serves no
  // /ws → the probe fails → the MP entry disappears. ?mp=0/1 forces either
  // state; local dev skips the probe (the relay is optional there).
  let mpOnline = true;

  const startMode = (modeId: ModeId): void => {
    if (modeId === 'multiplayer' && !mpOnline) return; // host has no relay
    // The menu→race cut rides a fade (operator 2026-12-14 round 3).
    fade.dip(() => runMode(modeId));
  };

  const runMode = (modeId: ModeId): void => {
    ensureAudio();
    engine?.resume();
    siren?.resume();
    activeModeId = modeId;
    mode = 'drive';
    // Operator goal 2026-12-20 (PLAY TRACK): consume the pending session doc
    // — the race renders IT (mood + world), not the spine id's slot doc.
    const raceDoc = pendingRaceDoc;
    pendingRaceDoc = null;
    const raceMood = (raceDoc?.track.mood ?? spine.def.mood) as MoodId;
    applyMood(raceMood);
    restoreView(true);               // S22: a race never inherits editor toggles
    applyWeather(spine.def.id); // phase 24: the race restores its track weather
    setDocTitle();
    hud.setGameplay(true);
    hud.setChrome(true); // the race restores the chrome (edit mode hid it)
    hud.banner(null);
    hud.hideResults();
    car.idleBob(null);
    car.group.visible = true; // the player car rides again outside the title
    cam.snap();
    teardownModes();
    titleTraffic?.dispose(); titleTraffic = null; // attract fleet yields to the race fleet
    resultShown = false;
    touch.setDragMode(modeId === 'drag');

    // Phase 21: mode re-entry (pause RESTART, title→mode) must spawn at the
    // line like a fresh world build. The chassis body survives across modes,
    // so without this a restarting player carried the previous run's pose AND
    // speed into the new mode (probe: 51 km/h coast straight into Most Wanted,
    // where the rubber-band fleet then read as "cops acting very strange").
    vehicle.reset(spine.def.spawnIndex);

    const info = modeInfo(modeId);
    if (modeId === 'mostWanted') {
      hud.setHeat(1);
      hud.setRace(null);
      hud.setCountdown(null);
      mw = new MostWanted(scene, physics, spine, vehicle);
      mw.start(vehicle.sampleIndex);
    } else if (modeId === 'multiplayer') {
      hud.setHeat(null);
      hud.setRace(1, 2);
      hud.setCountdown(null);
      mp = new MPClient(scene, spine);
      // Phase 18: closed circuits lap; a sprint config on a loop ends the
      // race at the grid (lap >= 0 feeds true on the first sample).
      qr = new QuickRace(spine, vehicle, new RemoteFleet(scene, spine, mp),
        spineIsClosed(spine) ? LAP_CONFIG(2) : SPRINT_CONFIG);
      qr.start(playerArc());
      mp.connect('default', 'RACER');
    } else if (modeId === 'timeTrial') {
      hud.setHeat(null);
      hud.setRace(null);
      hud.setCountdown(null);
      tt = new TimeTrial(scene, spine, vehicle, spine.def.id);
      tt.start();
    } else if (modeId === 'drag') {
      hud.setHeat(null);
      hud.setRace(null);
      hud.setCountdown(null);
      hud.setSplit(null);
      if (spine.def.id !== 'drag') rebuildWorld(TRACKS.drag);
      drag = new DragRace(scene, spine, vehicle);
      drag.start();
    } else if (modeId === 'championship') {
      hud.setHeat(null);
      hud.setRace(null);
      hud.setCountdown(null);
      hud.setSplit(null);
      // Resume an in-progress season, else open a fresh one (save keeps the
      // completed-season count). (§6.2 five-event season.)
      const saved = saveData.championship;
      const resumed = saved !== null && saved.round > 0 && saved.round < CHAMP_ROUNDS.length;
      champ = new Championship(resumed ? saved : {
        round: 0, points: {}, fastestLap: {}, seasons: saved?.seasons ?? 0,
      });
      startRound();
    } else {
      hud.setHeat(null);
      hud.setRace(1, info.rivals + 1);
      // Laps on genuinely closed circuits, sprint on point-to-point — mirrors
      // Championship.raceConfig (2026-12-12: was hardcoded SPRINT_CONFIG).
      // Phase 4: rotate personalities through the field — four identical
      // 'steady' rivals read as clones; the rotation (quick / reference×2 /
      // mistake-prone) gives each grid slot a character.
      const persona = (['aggressive', 'steady', 'steady', 'erratic'] as RivalPersonality[])
        .slice(0, info.rivals);
      qr = new QuickRace(spine, vehicle, new RivalFleet(scene, physics, spine, info.rivals, persona),
        spineIsClosed(spine) ? LAP_CONFIG(2) : SPRINT_CONFIG);
      qr.start(playerArc());
      // applyMood ran before the fleet existed (it only reaches the OLD qr) —
      // re-apply the rival light gate now that the new field is in place.
      // (raceMood: a PLAY TRACK race rides the session doc's mood.)
      qr.setRivalLights(moodLightsOn(raceMood));
    }
    // Phase 18 — civvies + opposing flow ride along on EVERY stage track
    // (rural cruise band, roadWidth-derived lanes/counts, light grid city-only).
    // (Championship rounds already line traffic up inside startRound.)
    // Operator goal 2026-12-20: the race fleet keeps its spawn pattern clear
    // of the start line (avoidArc) — a same-way civvy spawned on top of the
    // standing grid side-swipes the field at GO.
    if (spine.def.id !== 'drag' && !traffic) traffic = new TrafficFleet(scene, spine, { physics, groundCheck: (ch) => ring.hasChunk(ch), avoidArc: playerArc() });
    // applyMood ran before the race fleet existed (line 455); open the civvy
    // head-pool gate now that the fleet is in place (same re-gate the rivals
    // get at line 536).
    traffic?.setLightsOn(moodLightsOn(raceMood));
    // Goal batch 10: same story for the cruisers — applyMood ran before the
    // Most Wanted director existed; re-gate its nose spots now.
    mw?.setLightsOn(moodLightsOn(raceMood));
    // S14 (D6): the race world renders what the map doc saved — no slot means
    // empty items, i.e. the world equals the def. PLAY TRACK hands the session
    // doc straight over (pendingRaceDoc) — no world rebuild for it.
    applyWorldDoc(raceDoc ?? docForTrackId(spine.def.id));
  };

  /** Championship: line up round N's race on its venue track (§6.2). */
  const startRound = (): void => {
    if (!champ) return;
    const trackId = champ.trackId;
    if (spine.def.id !== trackId) rebuildWorld(TRACKS[trackId]);
    qr?.dispose(); qr = null;
    traffic?.dispose();
    // avoidArc: the round's start line stays clear of the spawn pattern
    // (operator goal 2026-12-20 — the race fleet's keep-clear window).
    traffic = spine.def.id !== 'drag' ? new TrafficFleet(scene, spine, { physics, groundCheck: (ch) => ring.hasChunk(ch), avoidArc: playerArc() }) : null;
    mode = 'drive';
    activeModeId = 'championship';
    applyMood(spine.def.mood);
    applyWeather(spine.def.id); // phase 24: per-round venue weather
    hud.setGameplay(true);
    hud.banner(null); // the previous round's DONE/CHAMPION banner must not linger
    hud.hideResults();
    hud.setSplit(null);
    hud.setCountdown(null);
    hud.setRace(1, 4);
    car.idleBob(null);
    cam.snap();
    resultShown = false;
    qr = new QuickRace(spine, vehicle, champ.makeFleet(scene, physics, spine), champ.raceConfig(spine));
    qr.start(playerArc());
    qr.setRivalLights(moodLightsOn(spine.def.mood)); // applyMood ran pre-creation
  };

  const backToTitle = (): void => { fade.dip(titleToMenu); };

  const titleToMenu = (): void => {
    teardownModes();
    engine?.stop();
    siren?.stop();
    trafficBed?.stop(); // S26g3: the wash silences with the race
    mode = 'title';
    hud.setGameplay(false);
    hud.setChrome(true);
    hud.banner(null);
    applyMood(titleMood());          // phase 24: sunset menu look on every track
    restoreView(true);               // S22: the title renders the full scene
    applyWeather(spine.def.id);      // → clear sky (title branch)
    spawnTitleTraffic();             // the attract flow rides again
    vehicle.reset(spine.def.spawnIndex);
    for (let i = 0; i < 90; i++) {
      vehicle.step(STEP, { throttle: 0, brake: 0, steer: 0, handbrake: false });
    }
    car.applyRenderPose(1);
    car.group.visible = false; // the attract world is traffic-only
    title.enter(car.renderPos, car.renderYaw, spine.def.id);
    // S14 (D6): the attract world matches the saved doc (plan §S14 contract).
    applyWorldDoc(docForTrackId(spine.def.id));
  };

  // ── Week 11: pause + settings overlay (§7 W11) ────────────────────────────
  let paused = false;
  const pauseMenu = new PauseMenu({
    getSettings: () => saveData.settings,
    setSettings: (patch) => {
      saveData = patchSave({ settings: { ...saveData.settings, ...patch } });
      applyAudioSettings();
      applyAccessibility();
      applySong();
      // S26g1: the music-bed gate rides the same contract.
      if (patch.musicOn !== undefined) applyMusicGate();
      // S26g3: the ambience rows ride the same contract.
      if (patch.ambience !== undefined || patch.ambienceLevel !== undefined) applyAmbience();
      // CAR row batch: a car pick swaps the mount + syncs the title row.
      // S26g2: the mount swap re-voices the engine synth too.
      if (patch.car !== undefined) {
        car.setCar(patch.car); title.setCarIndex(patch.car); applyEngineProfile();
      }
      // Handling row: swap the vehicle profile live (applies next sim step).
      vehicle.setHandling(saveData.settings.handling);
      // S26d reflection row: re-answer the registry; a probe-sampling
      // variant invalidates so the sweep starts at once (not at the 2.5 s
      // cadence).
      if (patch.reflections !== undefined) {
        setCarReflectionVariant(saveData.settings.reflections);
        if (probeWanted()) reflectProbe?.invalidate();
      }
    },
    getTier: () => saveData.tier,
    setTier: (tier) => { saveData = patchSave({ tier }); applyTier(tier); },
    onResume: () => { paused = false; pauseMenu.hide(); },
    onRestart: () => { paused = false; pauseMenu.hide(); startMode(activeModeId); },
    onQuit: () => { paused = false; pauseMenu.hide(); backToTitle(); },
  });

  // ── Edit mode (docs/edit-mode-plan.md §3.1; build S1) ──────────────────────
  // F2 toggles in/out of any state. Exit always lands on the TITLE: a race
  // torn down on entry cannot be resumed, so "return to drive" is not a v1
  // option (build-plan S1 decision). The cut rides fade.dip like every state
  // change; `editPending` is the synchronous guard against mashed F2 (the dip
  // swap is deferred 450 ms, so `mode` alone cannot guard re-entry).
  let editPending = false;
  let editRingHint = 0; // moving-window hint for the camera-follow ring index
  const editRingPos = new THREE.Vector3(); // preallocated focus point (S2, no per-frame alloc)
  let editDoc: MapDoc | null = null;       // S4: the session map document

  // ── S9: the doc-facing appliers ───────────────────────────────────────────
  // The Map panel handlers (wireMapSections above) and the __outrun.editor
  // hooks (getGraphics/setGraphics/setMapSettings/setTrackPatch/setMeta)
  // route through these — one source of truth for both surfaces. Every one
  // guards on editDoc (outside an edit session there is no document).

  /** The graphics view: defaults merged under the doc's stored values. */
  const graphicsView = (): Record<string, number | boolean> =>
    editDoc ? { ...GRAPHICS_DEFAULTS, ...editDoc.graphics } : { ...GRAPHICS_DEFAULTS };

  /** Apply a graphics patch: store into editDoc.graphics (serialize r2-rounds
   *  on save), then re-apply the FULL merged set to the live systems — the
   *  panel only sends one knob at a time, and the full re-apply keeps live
   *  state == doc state without ordering worries. NOTE: applyMood re-bases
   *  exposure/lighting on every mood switch (§3.16 previews own the live
   *  value); the doc keeps the user's numbers — they return on the next
   *  setGraphics/reset, never silently. */
  const applyGraphics = (patch: Record<string, number | boolean>): void => {
    if (!editDoc) return;
    Object.assign(editDoc.graphics, patch);
    const g = graphicsView();
    const num = (k: string): number => {
      const raw = typeof g[k] === 'number'
        ? (g[k] as number) : (GRAPHICS_DEFAULTS[k] as number);
      const b = GFX_BOUNDS[k];
      return b ? THREE.MathUtils.clamp(raw, b[0], b[1]) : raw;
    };
    const bool = (k: string): boolean =>
      typeof g[k] === 'boolean' ? (g[k] as boolean) : (GRAPHICS_DEFAULTS[k] as boolean);
    kit.renderer.toneMappingExposure = num('exposure');
    kit.setBloomStrength(num('bloomStrength'));
    kit.setBloomThreshold(num('bloomThreshold'));
    kit.setBloomRadius(num('bloomRadius'));
    kit.setAOEnabled(bool('ao'));
    kit.setAoScale(num('aoScale'));
    ssrStrength = num('ssr');
    kit.setHazeStrength(num('haze'));
    kit.setLensFlare(bool('flare'));
    sky.setSunIntensity(num('sunIntensity'));
    sky.setHemiIntensity(num('hemiIntensity'));
    sky.setEnvIntensity(num('envIntensity'));
  };

  /** Map-settings patch: traffic block (enable flips the fleet live;
   *  density/variation/types schedule the §3.13 debounced fleet rebuild),
   *  modes/weather validate + store for S10's title/applyWeather consult. */
  const applyMapSettings = (patch: {
    traffic?: {
      enabled?: boolean; density?: number; variation?: number;
      types?: VehicleType[];
    };
    modes?: string[];
    weather?: string[];
  }): void => {
    if (!editDoc) return;
    const ms = editDoc.mapSettings;
    const t = patch.traffic;
    if (t) {
      let rebuild = false;
      if (t.enabled !== undefined) {
        ms.traffic.enabled = t.enabled;
        editTraffic?.setVisible(t.enabled); // immediate — no rebuild needed
      }
      if (t.density !== undefined) {
        const d = THREE.MathUtils.clamp(t.density, 0, 1);
        if (d !== ms.traffic.density) { ms.traffic.density = d; rebuild = true; }
      }
      if (t.variation !== undefined) {
        const v = THREE.MathUtils.clamp(t.variation, 0, 1);
        if (v !== ms.traffic.variation) { ms.traffic.variation = v; rebuild = true; }
      }
      if (t.types !== undefined) {
        const types = t.types.filter((x): x is VehicleType => x === 'city' || x === 'countryside');
        // Set-compare (order-insensitive): the panel's checkbox order must
        // not schedule rebuild storms.
        const same = types.length === ms.traffic.types.length &&
          types.every((x) => ms.traffic.types.includes(x));
        if (!same) { ms.traffic.types = types; rebuild = true; }
      }
      if (rebuild) {
        // §3.13 decided: rebuild-on-change behind a 300 ms debounce (one
        // fleet rebuild, tens of ms). The timer guard covers exit landing
        // mid-drag; exitEdit also clears it explicitly.
        window.clearTimeout(trafficRebuildTimer);
        trafficRebuildTimer = window.setTimeout(() => {
          trafficRebuildTimer = 0;
          if (mode === 'edit') spawnEditTraffic();
        }, 300);
      }
    }
    if (patch.modes !== undefined) {
      const valid = new Set<string>(MODES.map((m) => m.id));
      ms.modes = patch.modes.filter((m) => valid.has(m));
    }
    if (patch.weather !== undefined) {
      ms.weather = patch.weather.filter((w) => w === 'none' || w === 'rain' || w === 'snow');
    }
  };

  /** §3.4 "terrain editor lite": clone the LIVE def, patch the knobs,
   *  rebuild the world. The clone keeps TRACKS pristine (built-ins are
   *  shared records — loadTrack/title previews must never see the patch);
   *  editDoc.track mirrors the clone so save carries the knobs. The live
   *  world switches to the patched def at once; note the doc↔world split
   *  for RESUMED sessions (a slot's track knobs apply with the S10
   *  registration path, not on edit entry). */
  const applyTrackPatch = (patch: {
    terrainAmp?: number; elevAmp?: number; bankK?: number; maxBank?: number;
    terrainHalfWidth?: number; seed?: number; spawnIndex?: number;
  }): void => {
    if (!editDoc || mode !== 'edit') return;
    const def = spine.def;
    const cloned: TrackDef = {
      ...def,
      points: def.points.map((p) => [p[0], p[1]] as [number, number]),
      surfaces: def.surfaces.map((s) => ({ ...s })),
    };
    if (patch.terrainAmp !== undefined) cloned.terrainAmp = patch.terrainAmp;
    if (patch.elevAmp !== undefined) cloned.elevAmp = patch.elevAmp;
    if (patch.bankK !== undefined) cloned.bankK = patch.bankK;
    if (patch.maxBank !== undefined) cloned.maxBank = patch.maxBank;
    if (patch.terrainHalfWidth !== undefined) cloned.terrainHalfWidth = patch.terrainHalfWidth;
    if (patch.seed !== undefined) cloned.seed = patch.seed;
    if (patch.spawnIndex !== undefined) {
      cloned.spawnIndex = Math.max(0, Math.min(Math.round(patch.spawnIndex), spine.samples.length - 1));
    }
    rebuildWorld(cloned, editDoc); // re-seat + settle + edit-fleet respawn (mode==='edit')
    editDoc.track = trackToDocDef(cloned);
    syncMapNow(); // panel reflects the new def (knobs + spawnMax + readout)
  };

  /** S17 (D1/D2): terrain model / knob / preset writers — shared by the
   *  editor hooks and the TERRAIN section handlers. The hook IS the release
   *  commit (§3.4 discipline): doc write → model mirror → world rebuild →
   *  panel sync. Mode + knobs live in the DOC only — the def never changes,
   *  so the strip path is byte-identical across a field round trip. */
  const applyTerrainMode = (m: TerrainMode): void => {
    if (!editDoc || mode !== 'edit') return;
    editDoc.terrain.mode = m === 'field' ? 'field' : 'strip';
    setTerrainModel(editDoc.terrain.mode, editDoc.terrain.knobs);
    rebuildWorld(spine.def, editDoc);
    syncMapNow();
  };
  const applyTerrainKnobs = (patch: Partial<FieldKnobs>): void => {
    if (!editDoc || mode !== 'edit') return;
    editDoc.terrain.knobs = normalizeKnobs(patch, editDoc.terrain.knobs);
    setTerrainModel(editDoc.terrain.mode, editDoc.terrain.knobs);
    rebuildWorld(spine.def, editDoc);
    syncMapNow();
  };
  const applyTerrainPreset = (name: string): void => {
    const p = TERRAIN_PRESETS[name];
    if (!p || !editDoc || mode !== 'edit') return;
    editDoc.terrain.knobs = normalizeKnobs(p);
    setTerrainModel(editDoc.terrain.mode, editDoc.terrain.knobs);
    rebuildWorld(spine.def, editDoc);
    syncMapNow();
  };
  /** S19 (D3): groundGap writer — the doc write → viaduct mirror → rebuild
   *  discipline (the terrain-knob pattern; clamped 0..20 in the doc). Goal
   *  batch 7: the gap lifts the ROAD (ribbon/rails/viaduct deck/vehicle
   *  seatings read getViaductGap) — the terrain sampler is gap-invariant, so
   *  there is no sampler mirror any more. */
  const applyGroundGap = (g: number): void => {
    if (!editDoc || mode !== 'edit') return;
    editDoc.terrain.groundGap = Math.min(20, Math.max(0, g));
    setViaductGap(editDoc.terrain.groundGap);
    rebuildWorld(spine.def, editDoc);
  };
  /** S26: mirror the doc's viaduct options (deck/pillar style + spacing) —
   *  same discipline as the gap: every world-build path routes through here.
   *  NB: NO mode check — enterEdit mirrors BEFORE `mode = 'edit'` lands
   *  (line: the dip callback's last assignment), and editDoc is null
   *  outside edit anyway (exitEdit drops the session doc). */
  const mirrorViaductOptions = (): void => {
    const t = editDoc ? editDoc.terrain : null;
    setViaductOptions({
      style: t?.viaductStyle ?? 'slab',
      pillar: t?.pillarStyle ?? 'box',
      spacing: t?.pillarSpacing ?? PILLAR_SPACING_DEFAULT,
    });
  };
  /** S26: the TRACK section's viaduct rows — doc write → mirror → rebuild. */
  const applyViaductPatch = (patch: {
    viaductStyle?: ViaductDeckStyle; pillarStyle?: PillarStyle; pillarSpacing?: number;
  }): void => {
    if (!editDoc || mode !== 'edit') return;
    if (patch.viaductStyle) editDoc.terrain.viaductStyle = patch.viaductStyle;
    if (patch.pillarStyle) editDoc.terrain.pillarStyle = patch.pillarStyle;
    if (patch.pillarSpacing !== undefined) {
      editDoc.terrain.pillarSpacing = Math.min(60, Math.max(8, Math.round(patch.pillarSpacing)));
    }
    mirrorViaductOptions();
    rebuildWorld(spine.def, editDoc);
    syncMapNow();
  };
  /** S20 (D7): road generator commit — knob merge → doc write → generated
   *  def over the LIVE def (only generator-owned fields replace) → world
   *  rebuild → the doc's track block mirrors the generated def (the S10
   *  registration path then carries it) → panel sync. The hook IS the
   *  release commit (§3.4 discipline). */
  const applyGeneratorKnobs = (patch: Partial<GeneratorKnobs>): void => {
    if (!editDoc || mode !== 'edit') return;
    genKnobs = clampKnobs({ ...genKnobs, ...patch });
    editDoc.road = { ...genKnobs };
    const def = genTrackDef(spine.def, genKnobs);
    rebuildWorld(def, editDoc);
    editDoc.track = trackToDocDef(def);
    syncMapNow();
  };
  const applyGeneratorPreset = (name: string): void => {
    const p = GEN_PRESETS[name];
    if (!p || !editDoc || mode !== 'edit') return;
    genKnobs = clampKnobs(p);
    applyGeneratorKnobs({});
  };
  /** S21 (D7): loop toggle + endpoint merge — the doc's track carries the
   *  closed flag (the generator's road.loop mirrors it when present, so the
   *  two sources never disagree); closing rides TrackSpine's duplicated
   *  seam sample (sample n ≡ 0), opening drops it. */
  const applyLoop = (on: boolean): void => {
    if (!editDoc || mode !== 'edit') return;
    editDoc.track.closed = on;
    if (editDoc.road) editDoc.road.loop = on;
    rebuildWorld(docDefToTrack(editDoc.track), editDoc);
    nodeEditor.refresh();
    syncMapNow();
  };
  /** S21 (D7): smoothing button — one wrap-aware Laplacian pass over the
   *  doc's control points (open spines pin their ends): curvature variance
   *  drops or holds (the test's monotone-leg bound). */
  const smoothNodes = (): void => {
    if (!editDoc || mode !== 'edit') return;
    const pts = editDoc.track.points;
    const n = pts.length;
    if (n < 4) return;
    const closed = editDoc.track.closed;
    const out: [number, number][] = pts.map((p, i) => {
      const ip = closed ? (i - 1 + n) % n : Math.max(0, i - 1);
      const iq = closed ? (i + 1) % n : Math.min(n - 1, i + 1);
      if (!closed && (i === 0 || i === n - 1)) return p;
      return [
        (pts[ip][0] + pts[i][0] * 2 + pts[iq][0]) / 4,
        (pts[ip][1] + pts[i][1] * 2 + pts[iq][1]) / 4,
      ] as [number, number];
    });
    editDoc.track.points = out;
    applyTrackPoints();
  };

  // ── D8: hybrid spline↔modular placement + procedural crossings ────────────
  /** The doc's D8 blocks → the world layer (session doc in edit, applied
   *  world doc in title/race — the D6 discipline). terrainHeightsAt seats
   *  every piece/cross on the active terrain model (the itemLayer convention). */
  const applyKitDoc = (doc: MapDoc | null): void => {
    kitDocLayer.setDoc(
      doc?.kitPieces ?? [], doc?.crossings ?? [],
      (x, z) => terrainHeightsAt([[x, z]])[0],
    );
  };

  /** D8: place a modular kit piece into the session doc — the single applier
   *  (the editor hook and the TRACK panel row both route here). Returns the
   *  new piece's index, -1 outside an edit session. */
  const applyAddKitPiece = (
    kind: 'straight' | 'corner', k: number, x: number, z: number, yawDeg: number,
  ): number => {
    if (!editDoc || mode !== 'edit') return -1;
    const list = editDoc.kitPieces ?? (editDoc.kitPieces = []);
    list.push({ kind, k: Math.max(0, Math.min(3, Math.round(k))), x, z, yawDeg });
    syncMapNow();
    applyKitDoc(editDoc);
    return list.length - 1;
  };

  /** D8: the snap-to-edge solver — every kit centreline meeting the live
   *  spine auto-creates a cross (deduped); the result replaces the doc's
   *  crossings block. Returns the cross count. */
  const applyAutoCross = (): number => {
    if (!editDoc || mode !== 'edit') return 0;
    const found = detectCrossings(spine.samples, editDoc.kitPieces ?? [], spine.def.closed);
    editDoc.crossings = found.length ? found : undefined;
    syncMapNow();
    applyKitDoc(editDoc);
    return found.length;
  };

  /** D8: the TRACK panel's place row — anchor the piece on the spine sample
   *  nearest the editor camera, perpendicular to the local tangent (so it
   *  crosses the road); occupied anchors (a piece within 2 m) hop forward
   *  along the spine so repeat clicks spread instead of stacking. */
  const placeKitFromPanel = (kind: 'straight' | 'corner', k: number): void => {
    if (!editDoc || mode !== 'edit') return;
    const doc = editDoc; // narrowed capture (editDoc is a mutable let)
    const pose = editorCam.getPose();
    const [cx, , cz] = pose.pos;
    const samples = spine.samples;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < samples.length; i++) {
      const d = (samples[i].x - cx) ** 2 + (samples[i].z - cz) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    const occupied = (i: number): boolean => {
      const s = samples[i];
      return (doc.kitPieces ?? []).some((p) => Math.hypot(p.x - s.x, p.z - s.z) < 2);
    };
    let idx = best;
    for (let hop = 0; hop < samples.length && occupied(idx); hop++) {
      idx = (idx + 1) % samples.length;
    }
    const s = samples[idx];
    // Perpendicular to the tangent: the centreline direction (sin yaw, cos
    // yaw) dots to zero against (tx, tz) at yaw = atan2(tz, −tx).
    const yawDeg = (Math.atan2(s.tz, -s.tx) * 180) / Math.PI;
    applyAddKitPiece(kind, k, s.x, s.z, yawDeg);
  };

  // ── Operator 2026-12-17: click-to-select world kinds ─────────────────────
  // itemLayer owns the item + dressing picks; a canvas click that misses both
  // hands itself to this router (itemLayer.onEmptyPick): the NEAREST hit over
  // kit pieces / road ribbon / terrain becomes the active selection and its
  // panel opens — "click anything, it becomes active and editable". The kit
  // pick is wheel-rotatable (yaw) and Delete-removable; the road pick rides
  // the node editor's drag; the terrain pick rides the TERRAIN knobs.
  let selectedKit = -1;      // index into editDoc.kitPieces (-1 = none)
  let selectedRoad = false;
  let selectedTerrain = false;
  const worldRay = new THREE.Raycaster();
  const worldNdc = new THREE.Vector2();

  const clearWorldSel = (): void => {
    if (selectedKit < 0 && !selectedRoad && !selectedTerrain) return;
    selectedKit = -1;
    selectedRoad = false;
    selectedTerrain = false;
    syncMapNow();
  };

  const setWorldSel = (kind: 'kit' | 'road' | 'terrain', kitIdx = -1): void => {
    selectedKit = kind === 'kit' ? kitIdx : -1;
    selectedRoad = kind === 'road';
    selectedTerrain = kind === 'terrain';
    // The picked kind's panel activates (its controls become the live edit).
    if (kind === 'kit' || kind === 'road') editPanels.openSection('track', 'track');
    if (kind === 'terrain') editPanels.openSection('terrain', 'terrain');
    syncMapNow();
  };

  const routeWorldPick = (e: PointerEvent): void => {
    if (mode !== 'edit' || !editDoc) return;
    if (document.pointerLockElement) return; // mouse-look owns the pointer (§3.2)
    const r = kit.renderer.domElement.getBoundingClientRect();
    worldNdc.set(
      ((e.clientX - r.left) / r.width) * 2 - 1,
      -((e.clientY - r.top) / r.height) * 2 + 1,
    );
    worldRay.setFromCamera(worldNdc, camera);
    const targets: THREE.Object3D[] = [...kitDocLayer.root.children];
    // EVERY road chunk is a pick target — getObjectByName resolves only the
    // FIRST ribbon, so road clicks on other chunks fell through to the
    // terrain bed underneath (step29's per-candidate dump proved it).
    // Hidden roots are skipped: the raycaster ignores .visible, and kit-road
    // maps stand their ribbon down (the kit network draws the surface).
    targets.push(...layerRoots(scene, 'road-ribbon').filter((r) => r.visible));
    targets.push(...layerRoots(scene, 'terrain'));
    const hits = worldRay.intersectObjects(targets, true);
    if (hits.length === 0) return; // sky: the selection stands
    // Kit piece first (they sit above the road/terrain beds): walk the hit up
    // to its kit-doc child; crosses ride after the pieces in the root.
    let node: THREE.Object3D | null = hits[0].object;
    let kitChild: THREE.Object3D | null = null;
    while (node) {
      if (node.parent === kitDocLayer.root) { kitChild = node; break; }
      node = node.parent;
    }
    if (kitChild) {
      const idx = kitDocLayer.root.children.indexOf(kitChild);
      if (idx >= 0 && idx < kitDocLayer.probe().pieces) { setWorldSel('kit', idx); return; }
    }
    node = hits[0].object;
    while (node) {
      if (node.name === 'road-ribbon') { setWorldSel('road'); return; }
      if (node.userData.viewTag === 'terrain') { setWorldSel('terrain'); return; }
      node = node.parent;
    }
  };

  // Operator 2026-12-17: the wheel rotates the picked kit piece (5°/notch,
  // Shift = 1° fine — the itemLayer D12 discipline). Items/dressing keep
  // itemLayer's own wheel path (it preventDefaults first when it owns the
  // selection); nothing selected = the wheel scrolls as before.
  kit.renderer.domElement.addEventListener('wheel', (e: WheelEvent) => {
    if (mode !== 'edit' || selectedKit < 0) return;
    if (document.pointerLockElement) return;
    const list = editDoc?.kitPieces;
    const p = list?.[selectedKit];
    if (!p) { selectedKit = -1; syncMapNow(); return; }
    e.preventDefault();
    const step = e.shiftKey ? 1 : 5;
    p.yawDeg = (p.yawDeg + (e.deltaY < 0 ? step : -step) + 360) % 360;
    applyKitDoc(editDoc);
    syncMapNow();
  }, { passive: false });

  // ── S18 (D2): heightmap sculpt brush state ─────────────────────────────────
  // The live grid (extent = spine bbox + 256 m over 128×128 — cell ≈ 10 m on
  // the city); the doc's terrain.sculpt PNG dataURL is the persistence layer —
  // every moved cell re-encodes it, entry/rebuild decode it back (seq-guarded:
  // a paint supersedes an in-flight decode). Field mode only — the strip
  // sampler never reads the overlay (fieldTerrainHeight owns the delta).
  let sculptGrid: SculptMap | null = null;
  /** S20 (D7): the session's generator knobs — mirrored from the doc on
   *  entry (no rebuild, the S17 resumed-session discipline), written by the
   *  ROAD section / hooks (rebuild on commit). */
  let genKnobs: GeneratorKnobs = { ...DEFAULT_GEN_KNOBS };
  let sculptRadius = 20;  // metres
  let sculptStrength = 1; // metres at the stroke centre
  let sculptMode: SculptMode = 'add';
  let sculptLoadSeq = 0;

  /** The brush is only live in field mode (the strip path ignores the map). */
  const sculptActive = (): boolean =>
    (mode === 'edit' && editDoc)
      ? editDoc.terrain.mode === 'field'
      : getTerrainModel().mode === 'field';

  /** Current extent from the live spine's bbox (+ 256 m margin, plan D2). */
  const sculptExtent = (): SculptMap => {
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (const s of spine.samples) {
      if (s.x < minX) minX = s.x;
      if (s.z < minZ) minZ = s.z;
      if (s.x > maxX) maxX = s.x;
      if (s.z > maxZ) maxZ = s.z;
    }
    return sculptMapForBBox(minX, minZ, maxX, maxZ, 256);
  };

  /** Paint one stroke sample (headless hook + mouse strokes share it): field
   *  mode only — strip is a hard no-op. Every moved cell re-encodes the doc's
   *  PNG dataURL and mirrors the grid into the terrain sampler. */
  const sculptApply = (
    x: number, z: number, radius: number, strength: number, m: SculptMode,
  ): void => {
    if (mode !== 'edit' || !editDoc || !sculptActive()) return;
    if (!sculptGrid) sculptGrid = sculptExtent(); // first use: empty grid
    if (!sculptPaintGrid(sculptGrid, x, z, radius, strength, m)) return;
    sculptLoadSeq++; // any in-flight decode is now stale
    editDoc.terrain.sculpt = sculptEncode(sculptGrid);
    setSculptOverlay(sculptGrid);
  };

  /** Decode the doc's sculpt PNG into the live grid (async — Image load).
   *  Seq-guarded: a newer load or paint supersedes an in-flight decode. A
   *  broken URL keeps the doc string, no grid (defensive). */
  const sculptLoadFromDoc = (): void => {
    const url = (mode === 'edit' && editDoc) ? editDoc.terrain.sculpt : undefined;
    const seq = ++sculptLoadSeq;
    if (!url) { sculptGrid = null; setSculptOverlay(null); return; }
    void sculptDecode(url, sculptExtent()).then((map) => {
      if (seq !== sculptLoadSeq || !map) return;
      sculptGrid = map;
      setSculptOverlay(map);
    });
  };

  const setSculptArmed = (on: boolean): void => {
    sculptInput.setArmed(on && sculptActive()); // the brush lives in field only
    syncMapNow(); // the TERRAIN checkbox mirrors the arm state
  };

  /** World (x, z) under the pointer: scene raycast (terrain/road answer; the
   *  item layer never eats the stroke), y=0-plane fallback, null skyward —
   *  the itemLayer.surfacePoint convention, minus the spine re-seat (the
   *  brush keys the grid by world x/z, not by the road frame). */
  const sculptRay = new THREE.Raycaster();
  const sculptNdc = new THREE.Vector2();
  const sculptProject = (e: PointerEvent): [number, number] | null => {
    const rect = kit.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    sculptNdc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    sculptRay.setFromCamera(sculptNdc, camera);
    const hits = sculptRay.intersectObjects(scene.children, true);
    for (const h of hits) {
      if (!h.object.visible) continue;
      let skip = false;
      for (let o: THREE.Object3D | null = h.object; o; o = o.parent) {
        if (o === itemLayer.root) { skip = true; break; }
      }
      if (!skip) return [h.point.x, h.point.z];
    }
    const o = sculptRay.ray.origin;
    const d = sculptRay.ray.direction;
    if (d.y >= -0.02) return null; // no ground crossing
    const t = (0 - o.y) / d.y;
    return [o.x + d.x * t, o.z + d.z * t];
  };

  const sculptStrokeEnd = (): void => {
    if (mode !== 'edit' || !editDoc) return;
    rebuildWorld(spine.def, editDoc); // visual refresh: the ring samples the map
  };

  const sculptInput = new SculptInput({
    canvas: kit.renderer.domElement,
    project: sculptProject,
    paint: (x, z) => { sculptApply(x, z, sculptRadius, sculptStrength, sculptMode); },
    brushRadius: () => sculptRadius,
    strokeEnd: sculptStrokeEnd,
    onDisarm: () => { syncMapNow(); }, // right-click disarm: the checkbox follows
  });

  // ── S21 (D7): node editor + kit placement ─────────────────────────────────
  /** The spine probe's previous snapshot (sampleShift leg). Kit placement
   *  suppresses node grabs through nodeEditor.enabled (the chain IS the
   *  interaction while it is open). */
  let lastSpineProbe: { x: number; z: number }[] | null = null;

  /** The S17 terrainHeights probe factored out, so the S21 snapNodeY hook
   *  mirrors it exactly (nearest-sample lateral + the active model). */
  const terrainHeightsAt = (pts: [number, number][]): number[] => {
    const s = spine.samples;
    const terr = (mode === 'edit' && editDoc)
      ? editDoc.terrain
      : getTerrainModel();
    return pts.map(([x, z]) => {
      let best = 0;
      let bestD = Infinity;
      for (let i = 0; i < s.length; i++) {
        const d = (s[i].x - x) * (s[i].x - x) + (s[i].z - z) * (s[i].z - z);
        if (d < bestD) { bestD = d; best = i; }
      }
      const sm = s[best];
      const lat = (x - sm.x) * sm.sx + (z - sm.z) * sm.sz;
      return terr.mode === 'field'
        ? fieldTerrainHeight(x, z, spine.def, lat, sm.bank, sm.elev)
        : heightAt(x, z, spine.def, lat, sm.bank, sm.elev);
    });
  };

  // ── S24 (D13): terrain texture layers ─────────────────────────────────────
  /** The doc's layer list → the shared shader uniforms. Every mutation path
   *  and every mode boundary routes through here, so the uniforms can never
   *  drift from the doc. S26h (H1): the race/title worlds read the TRACK's
   *  doc too (the S14 discipline — the runtime renders what the map saved),
   *  not an empty list: the operator's "I still don't see any textures on the
   *  terrain" was the empty-mirror half of the bug (the seed half lives in
   *  defaultLayersFor + the docForTrackId seeding below). */
  const mirrorLayerUniforms = (): void => {
    const doc = (mode === 'edit' && editDoc) ? editDoc : docForTrackId(spine.def.id);
    applyLayers(doc.textureLayers ?? []);
  };
  const applyAddTextureLayer = (raw: Partial<TextureLayer>): number => {
    if (!editDoc || mode !== 'edit') return -1;
    const layers = editDoc.textureLayers ?? (editDoc.textureLayers = []);
    if (layers.length >= TEX_LAYER_MAX) return -1;
    layers.push(normalizeLayer(raw));
    applyLayers(layers);
    syncMapNow();
    return layers.length - 1;
  };
  const applySetTextureLayer = (i: number, patch: Partial<TextureLayer>): void => {
    if (!editDoc || mode !== 'edit') return;
    const layers = editDoc.textureLayers ?? [];
    if (i < 0 || i >= layers.length) return;
    layers[i] = normalizeLayer({ ...layers[i], ...patch });
    applyLayers(layers);
    syncMapNow();
  };
  const applyRemoveTextureLayer = (i: number): void => {
    if (!editDoc || mode !== 'edit') return;
    const layers = editDoc.textureLayers;
    if (!layers || i < 0 || i >= layers.length) return;
    layers.splice(i, 1);
    applyLayers(layers);
    syncMapNow();
  };

  // ── S26 (D14): road texture layers ────────────────────────────────────────
  /** The doc's road-layer list → the shared shader uniforms. Same discipline
   *  as the terrain layers: every mutation path and every mode boundary
   *  routes through here, so the uniforms can never drift from the doc
   *  (enter/exit mirror it; title/race read the base strip). The band axis
   *  is the ARC LENGTH along the spine (metres of track), not height. */
  const mirrorRoadLayerUniforms = (): void => {
    // S26h (H1): same mode-aware discipline as the terrain layers — the
    // painted road bands ride into the race/title world with the doc (empty
    // list = the generator's base strip, so unseeded road layers are a no-op).
    const doc = (mode === 'edit' && editDoc) ? editDoc : docForTrackId(spine.def.id);
    applyRoadLayers(doc.roadLayers ?? []);
    // Goal batch 11: the base-strip record rides the same mirror — the
    // shader uniforms (scale/rough) land here; the relief multiplier rides
    // the per-frame setRoadBump write off the echoed holder value.
    applyRoadBase(doc.roadBase ?? ROAD_BASE_DEFAULT);
  };
  const applyAddRoadLayer = (raw: Partial<RoadLayer>): number => {
    if (!editDoc || mode !== 'edit') return -1;
    const layers = editDoc.roadLayers ?? (editDoc.roadLayers = []);
    if (layers.length >= ROAD_LAYER_MAX) return -1;
    layers.push(normalizeRoadLayer(raw));
    applyRoadLayers(layers);
    syncMapNow();
    return layers.length - 1;
  };
  const applySetRoadLayer = (i: number, patch: Partial<RoadLayer>): void => {
    if (!editDoc || mode !== 'edit') return;
    const layers = editDoc.roadLayers ?? [];
    if (i < 0 || i >= layers.length) return;
    layers[i] = normalizeRoadLayer({ ...layers[i], ...patch });
    applyRoadLayers(layers);
    syncMapNow();
  };
  const applyRemoveRoadLayer = (i: number): void => {
    if (!editDoc || mode !== 'edit') return;
    const layers = editDoc.roadLayers;
    if (!layers || i < 0 || i >= layers.length) return;
    layers.splice(i, 1);
    applyRoadLayers(layers);
    syncMapNow();
  };
  // Goal batch 11: the base-strip record — one pinned record per doc (no
  // index), the ROAD TEXTURES panel's BASE STRIP rows commit through here.
  const applySetRoadBase = (patch: Partial<RoadBase>): void => {
    if (!editDoc || mode !== 'edit') return;
    const cur = editDoc.roadBase ?? ROAD_BASE_DEFAULT;
    editDoc.roadBase = normalizeRoadBase({ ...cur, ...patch });
    applyRoadBase(editDoc.roadBase);
    syncMapNow();
  };

  // ── Goal batch 6: scenery style bands ─────────────────────────────────────
  /** Add a band (the panel's Add defaults to the city quarter-to-half window;
   *  the __outrun hook can seed a raw record). Style bands change GEOMETRY
   *  (dressing family + scatter mix), so every commit rebuilds the world —
   *  rebuildWorld mirrors the bands into the chunk builders + re-streams. */
  const applyAddSceneryStyle = (raw?: Partial<SceneryStyleBand>): void => {
    if (!editDoc || mode !== 'edit') return;
    const bands = editDoc.sceneryStyles ?? (editDoc.sceneryStyles = []);
    if (bands.length >= SCENERY_STYLE_MAX) return;
    bands.push(raw ? normalizeSceneryStyleBand(raw) : defaultSceneryStyleBand(spine.length));
    rebuildWorld(spine.def, editDoc);
    syncMapNow();
  };
  const applySetSceneryStyle = (i: number, key: string, value: string | number | boolean): void => {
    if (!editDoc || mode !== 'edit') return;
    const bands = editDoc.sceneryStyles ?? [];
    if (i < 0 || i >= bands.length) return;
    const cur = bands[i];
    if (key === 'elevOn') {
      // Toggle the elevation slice: off drops the pair (the band goes
      // elevation-agnostic); on seeds the FULL terrain range (bandCtxNow) so
      // the two rows read 0%/100% — a no-restriction slice the operator can
      // narrow.
      const ctx = bandCtxNow();
      bands[i] = value
        ? normalizeSceneryStyleBand({ ...cur, elevLo: ctx.elevLo, elevHi: ctx.elevHi })
        : normalizeSceneryStyleBand({ style: cur.style, sLow: cur.sLow, sHigh: cur.sHigh });
    } else {
      bands[i] = normalizeSceneryStyleBand({ ...cur, [key]: value } as Partial<SceneryStyleBand>);
    }
    rebuildWorld(spine.def, editDoc);
    syncMapNow();
  };
  const applyRemoveSceneryStyle = (i: number): void => {
    if (!editDoc || mode !== 'edit') return;
    const bands = editDoc.sceneryStyles;
    if (!bands || i < 0 || i >= bands.length) return;
    bands.splice(i, 1);
    rebuildWorld(spine.def, editDoc);
    syncMapNow();
  };

  /** The S24 diffuse probe: aim a temporary camera straight down at the
   *  point, hide the occluder layers, drop every shadow-receive for the
   *  read (streaming casters make a shadowed read flip — see below), render
   *  the normal composer chain and read the pixel back IN THE SAME TASK —
   *  the drawing buffer is only
   *  cleared at composite time, so a sync readPixels after kit.render() is
   *  valid without preserveDrawingBuffer (the screen is the display-referred
   *  truth the plan's "sampled diffuse colour" asks for: tone-mapped, no
   *  RT color-space surprises). The probe pose + occluder flags are restored
   *  before returning; the ring re-index is transient (the edit frame loop
   *  re-centres it every frame). */
  // 'haze' rides along: the bands are a horizon-cue OVERLAY whose fbm drifts
  // with uTime every frame, and the probe pose (y + 24 m) sits inside their
  // 22-55 m elevation-gate window — left in, the read becomes a time-varying
  // terrain+haze blend (measured: the same point flipped 0.67 ↔ 0.47 lum over
  // ~12 s with zero doc edits). The probe samples terrain albedo, not weather.
  const PROBE_OCCLUDERS = ['vegetation', 'chunk-props', 'road-signs', 'haze'];
  const probeTerrainPixel = (x: number, z: number): { r: number; g: number; b: number } => {
    const y = terrainHeightsAt([[x, z]])[0];
    // Guarantee the chunk under the point exists (the ring builds one chunk
    // per update; the target chunk queues first at distance 0). Full scan,
    // not the hint window — the probe point can sit anywhere on the strip.
    let idx = 0, bestD = Infinity;
    for (let i = 0; i < spine.samples.length; i++) {
      const d = (spine.samples[i].x - x) ** 2 + (spine.samples[i].z - z) ** 2;
      if (d < bestD) { bestD = d; idx = i; }
    }
    ring.setCarIndex(idx);
    const chunk = spine.chunkOf(idx);
    for (let k = 0; k < 4 && !ring.hasChunk(chunk); k++) ring.update();
    // Temporary probe pose: above the point, tilted just enough to keep
    // lookAt's up vector off the view axis (a dead-vertical lookAt is
    // degenerate with the default up).
    const pos0 = camera.position.clone();
    const quat0 = camera.quaternion.clone();
    camera.position.set(x, y + 24, z + 6);
    camera.lookAt(x, y, z);
    camera.updateMatrixWorld();
    const hidden: THREE.Object3D[] = [];
    for (const id of PROBE_OCCLUDERS) {
      for (const root of layerRoots(scene, id)) { hidden.push(root); root.visible = false; }
    }
    // Shadow-free read: the streaming chunks around the point carry casters
    // (the city's buildings ride the terrain chunks), and the probe's own
    // ring re-index streams them in and out between reads — a shadowed read
    // flips between states on a multi-second scale (measured 0.47 ↔ 0.67 lum
    // with zero doc edits; sun.castShadow = false froze it). receiveShadow
    // is a UNIFORM (WebGLRenderer uploads it per draw, no program variant),
    // so flipping it is free and the read becomes albedo, not albedo ×
    // whatever shadow happened to be streaming over the point. S26 (D14):
    // the drop covers EVERY receiver, not just the terrain-tagged meshes —
    // the road ribbon rides its own view tag, and the S30 road-layer probe
    // measured the same streaming flip on it (0.810 ↔ 0.629 lum on an
    // identical snow state; the far-band read landed at base × 0.38).
    const shadowOff: THREE.Object3D[] = [];
    scene.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && o.receiveShadow) {
        shadowOff.push(o);
        o.receiveShadow = false;
      }
    });
    kit.render();
    const gl = kit.renderer.getContext();
    const dw = kit.renderer.domElement.width;
    const dh = kit.renderer.domElement.height;
    const v = new THREE.Vector3(x, y, z).project(camera);
    // GL buffer origin is bottom-left; NDC y maps straight onto it.
    const S = 5; // a 5×5 patch averages the texel mottle out
    const px = Math.min(Math.max(Math.round((v.x * 0.5 + 0.5) * dw) - (S >> 1), 0), Math.max(0, dw - S));
    const py = Math.min(Math.max(Math.round((v.y * 0.5 + 0.5) * dh) - (S >> 1), 0), Math.max(0, dh - S));
    const buf = new Uint8Array(S * S * 4);
    gl.readPixels(px, py, S, S, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    for (const root of hidden) root.visible = true;
    for (const o of shadowOff) o.receiveShadow = true;
    camera.position.copy(pos0);
    camera.quaternion.copy(quat0);
    camera.updateMatrixWorld();
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < S * S; i++) { r += buf[i * 4]; g += buf[i * 4 + 1]; b += buf[i * 4 + 2]; }
    const n = S * S;
    return { r: r / n / 255, g: g / n / 255, b: b / n / 255 };
  };

  /** The node's handle height: the spine elev at the nearest sample. */
  const nodeYOf = (x: number, z: number): number => {
    const s = spine.samples;
    let best = 0, bestD = Infinity;
    for (let i = 0; i < s.length; i++) {
      const d = (s[i].x - x) ** 2 + (s[i].z - z) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    return s[best].elev;
  };
  /** Drag commit / programmatic move: the doc's points ARE the spine —
   *  re-derive the def, rebuild, refresh the handles (the §3.4 discipline). */
  const applyTrackPoints = (): void => {
    if (!editDoc || mode !== 'edit') return;
    rebuildWorld(docDefToTrack(editDoc.track), editDoc);
    nodeEditor.refresh();
    syncMapNow();
  };
  const nodeEditor = new NodeEditor(kit.renderer.domElement, camera, {
    getPoints: () => (editDoc ? editDoc.track.points : []),
    getNodeY: (i) => {
      const p = editDoc?.track.points[i];
      return p ? nodeYOf(p[0], p[1]) : 0;
    },
    // Goal batch 7: the per-point Y offsets — the vertical (ctrl) drag reads
    // and writes the doc's list; the spine rides them on the commit rebuild.
    getPointElev: (i) => editDoc?.track.elevs?.[i] ?? 0,
    setPointElev: (i, y) => {
      if (!editDoc || mode !== 'edit') return;
      const n = editDoc.track.points.length;
      if (i < 0 || i >= n) return;
      const elevs = editDoc.track.elevs ?? (editDoc.track.elevs = new Array(n).fill(0));
      elevs[i] = y;
    },
    onDragCommit: () => { applyTrackPoints(); },
  });
  scene.add(nodeEditor.root);
  scene.add(kitPlaceRoot());

  /** Meta strings (title/subtitle/name). Slug re-derivation + the duplicate
   *  check land with the S10/S11 registration path — here the doc simply
   *  carries the user's strings. */
  const applyMeta = (patch: { name?: string; title?: string; subtitle?: string }): void => {
    if (!editDoc) return;
    if (patch.name !== undefined) editDoc.meta.name = patch.name;
    if (patch.title !== undefined) editDoc.meta.title = patch.title;
    if (patch.subtitle !== undefined) editDoc.meta.subtitle = patch.subtitle;
  };

  /** Mirror the doc + live world into the Map panel (enterEdit, after a
   *  track patch, after reset, after loadDoc). Programmatic writes fire no
   *  events — no feedback loop with the panel handlers. */
  /** Goal batch 3: the percent-band conversion context. The road Start/End
   *  % rows map onto the spine length; the terrain Band low/high % rows map
   *  onto the ground elevation range — a coarse grid of terrain heights
   *  around the track (lowest → highest world Y, the same axis the terrain
   *  shader's band blend reads). The doc keeps metres; only the rows speak
   *  percent. Runs on the release-commits syncMapNow already fires on (each
   *  also rebuilds the world), so the ~150 heightAt calls stay off the hot
   *  path. */
  const bandCtxNow = (): BandCtx => {
    const def = spine.def;
    const s = spine.samples;
    const hw = def.terrainHalfWidth;
    const terr = (mode === 'edit' && editDoc) ? editDoc.terrain : getTerrainModel();
    let lo = Infinity;
    let hi = -Infinity;
    // Coarse grid: stride the spine + three laterals (centre + both corridor
    // shoulders) so the range covers the visible terrain without sampling
    // every mesh vertex.
    const stride = Math.max(1, Math.floor(s.length / 48));
    for (let i = 0; i < s.length; i += stride) {
      const sm = s[i];
      for (const lat of [-hw, 0, hw]) {
        const x = sm.x + sm.sx * lat;
        const z = sm.z + sm.sz * lat;
        const h = terr.mode === 'field'
          ? fieldTerrainHeight(x, z, def, lat, sm.bank, sm.elev)
          : heightAt(x, z, def, lat, sm.bank, sm.elev);
        if (h < lo) lo = h;
        if (h > hi) hi = h;
      }
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = 0; hi = 1; }
    // A flat track degenerates the percent axis: a ~1 m terrain span maps the
    // metre-scale seeded bands (−50..60) to thousands of percent. Floor the
    // span to a readable window centred on the terrain midpoint so band
    // percentages stay near 0-100 on every track; elevation-varying tracks
    // (span above the floor) keep the true lowest-to-highest terrain.
    const MIN_SPAN = 130;
    if (hi - lo < MIN_SPAN) {
      const mid = (lo + hi) / 2;
      lo = mid - MIN_SPAN / 2;
      hi = mid + MIN_SPAN / 2;
    }
    return { spineLength: spine.length, elevLo: lo, elevHi: hi };
  };

  const syncMapNow = (): void => {
    if (!editDoc) return;
    const def = spine.def;
    editPanels.syncMap({
      name: editDoc.meta.name,
      title: editDoc.meta.title,
      subtitle: editDoc.meta.subtitle,
      graphics: graphicsView(),
      traffic: {
        enabled: editDoc.mapSettings.traffic.enabled,
        density: editDoc.mapSettings.traffic.density,
        variation: editDoc.mapSettings.traffic.variation,
        types: editDoc.mapSettings.traffic.types,
      },
      modes: editDoc.mapSettings.modes,
      weather: editDoc.mapSettings.weather,
      terrain: {
        terrainAmp: def.terrainAmp ?? 1,
        elevAmp: def.elevAmp ?? 0,
        bankK: def.bankK,
        maxBankDeg: Math.round((def.maxBank * 180) / Math.PI * 100) / 100,
        terrainHalfWidth: def.terrainHalfWidth,
        seed: def.seed,
        spawnIndex: def.spawnIndex,
        spawnMax: spine.samples.length - 1,
        // S17 (D1/D2): the model + field knobs ride the view (doc state).
        mode: editDoc.terrain.mode,
        fieldKnobs: { ...editDoc.terrain.knobs },
        // S18 (D2): the brush state rides the view (session state, not doc).
        sculptArmed: sculptInput.armed,
        sculptRadius, sculptStrength, sculptMode,
        // S19 (D3): the viaduct knob mirrors the doc's gap.
        groundGap: editDoc.terrain.groundGap ?? 0,
        // S26: the viaduct variation rows mirror the doc (defaults resolved).
        viaductStyle: editDoc.terrain.viaductStyle ?? 'slab',
        pillarStyle: editDoc.terrain.pillarStyle ?? 'box',
        pillarSpacing: editDoc.terrain.pillarSpacing ?? PILLAR_SPACING_DEFAULT,
      },
      // S20 (D7): the ROAD section mirrors the session's generator knobs.
      road: { ...genKnobs },
      // S24 (D13): the TEXTURES section mirrors the doc's layer list.
      textureLayers: editDoc.textureLayers ?? [],
      // S26 (D14): the ROAD TEXTURES section mirrors the doc's road layers.
      roadLayers: editDoc.roadLayers ?? [],
      // Goal batch 11: the pinned BASE STRIP rows mirror the doc's record.
      roadBase: editDoc.roadBase ?? ROAD_BASE_DEFAULT,
      // Goal batch 6: the STYLES section mirrors the doc's scenery style bands.
      sceneryStyles: editDoc.sceneryStyles ?? [],
      // Goal batch 12: the pinned Track-default row's label (what the track
      // wears with no band over a slice).
      sceneryDefault: sceneryDefaultLabel(def),
      // Goal batch 3: the percent-band conversion context (spine length +
      // ground elevation range) the band rows map 0-100% onto.
      bands: bandCtxNow(),
      // D8: the TRACK section's hybrid readout mirrors the doc's census +
      // the world pick (operator 2026-12-17).
      kit: {
        pieces: editDoc.kitPieces?.length ?? 0,
        crosses: editDoc.crossings?.length ?? 0,
        sel: selectedKit,
      },
      readout: `${(spine.length / 1000).toFixed(2)} km · ${def.points.length} pts · ${spine.samples.length} samples`,
    });
  };

  /** The session doc for a track id — the resume tier shared by enterEdit and
   *  selectMap (S11 closes the S10 gap: docForTrack matches slots by NAME,
   *  which never matches a custom track's prefixed id, so a resumed custom
   *  map used to come back fresh and drop its items/settings). Tiers: own
   *  slot (custom → slug-key lookup; built-in → docForTrack name match) >
   *  registered clone > fresh. Always returns an unaliased doc. */
  const docForTrackId = (id: string): MapDoc => {
    const slots = loadSlots();
    const slug = id.startsWith(CUSTOM_PREFIX) ? id.slice(CUSTOM_PREFIX.length) : id;
    const own = slots[slug]
      ?? (registeredDocs[id] ? structuredClone(registeredDocs[id]) : null);
    const doc = own ?? docForTrack(TRACKS[id], slots);
    // S26h (H1): seed the biome default ground-texture layers into any doc
    // that carries no usable layer set. S26i (operator 2026-12-18): the
    // guard covers the EMPTY list too — a legacy slot saved with
    // `textureLayers: []` slipped past the missing-key check and rendered
    // bare ground on the Pages deploy. In-memory only — the slot keeps its
    // bytes until the user saves.
    if (!doc.textureLayers?.length) doc.textureLayers = defaultLayersFor(id);
    return doc;
  };

  /** S14 (D6): doc → world items OUTSIDE edit. The runtime loads the saved
   *  slot when present, so title/race worlds render what edit saved; no slot
   *  → empty items → the world equals the def (bit-for-bit item count +
   *  spine samples). Visibility is slot-conditional: outside edit the item
   *  layer stays hidden unless the applied doc carries items —
   *  test-edit-step22 asserts edit-items hidden outside edit and its items
   *  are never saved, so no slot is born there. Edit mode returns early: the
   *  session owns the layer (enterEdit resume, itemLayer.enter/exit). */
  const applyWorldDoc = (doc: MapDoc | null): void => {
    if (mode === 'edit') return;
    const items = doc?.items ?? [];
    itemLayer.setItems(items);
    itemLayer.root.visible = items.length > 0;
    // S15 (D5): the world's dressing deltas ride with the doc.
    activeDressingEdits = doc?.dressingEdits ?? emptyDressingEdits();
    applyDressingDeltas(activeDressingEdits);
    // S17 (D1): the world's terrain model rides with the doc (idempotent —
    // rebuildWorld already mirrored it before the ring build).
    setTerrainModel(doc?.terrain?.mode ?? 'strip', doc?.terrain?.knobs);
    // S18 (D2): the sculpt overlay rides with the doc (same idempotent rule;
    // the grid is session state — null outside an edit session with a map).
    setSculptOverlay(sculptGrid);
    // S19 (D3): the gap rides with the doc (same idempotent rule).
    const gap = doc?.terrain?.groundGap ?? 0;
    setViaductGap(gap); mirrorViaductOptions();
    // D8: the hybrid kit pieces + procedural crosses ride with the doc.
    applyKitDoc(doc);
    // S26h (H1): the doc's texture layers ride too — the world boundary the
    // race/title paths share (boot, title menu, race start, non-edit rebuild).
    mirrorLayerUniforms();
    mirrorRoadLayerUniforms();
    // Goal batch 6: the doc's scenery style bands ride too — the no-rebuild
    // race path (PLAY TRACK hands the session doc straight over), so chunks
    // streamed in mid-race dispatch through the mirrored bands. Idempotent
    // with rebuildWorld's mirror (same doc, same result).
    mirrorSceneryBands(doc);
  };

  // ── S11 (§3.12/§3.19): the FILE menu actions ──────────────────────────────
  // New / Save / Save As… / Revert + the load paths. The single-level undo
  // snapshot (§3.19) is taken on every successful save.

  let lastSaveDoc: MapDoc | null = null;

  /** The save core: layer → doc items, duplicate rejection (throws — the
   *  panel catches and shows the message), slot write, canonical serialize.
   *  The editor hook and the FILE section share it. */
  const saveDocCore = (): string => {
    if (!editDoc) throw new Error('no map document (enter edit mode first)');
    editDoc.items = itemLayer.getItems(); // S6: layer → doc before serialising
    const dup = findDuplicateName(editDoc, loadSlots());
    if (dup) throw new Error(`duplicate map name: ${dup}`);
    storeDoc(editDoc);
    return serialize(editDoc);
  };

  /** The load core: parse + session doc + layer + registration. The editor
   *  hook, the FILE section's load-file input and its slot list share it. */
  const loadDocJson = (json: string): { ok: boolean; error?: string } => {
    const slots = loadSlots();
    // Self-exclusion (slug rule, mapDoc header): a slot carrying the
    // incoming doc's name is the doc's OWN slot — it must not collide
    // with the re-derived slug.
    let peek = '';
    try {
      const rawName = (JSON.parse(json) as { meta?: { name?: unknown } }).meta?.name;
      if (typeof rawName === 'string') peek = rawName.toLowerCase();
    } catch { /* parse() reports the JSON error */ }
    const taken = new Set<string>(Object.keys(TRACKS));
    for (const k of Object.keys(slots)) {
      const n = slots[k]?.meta?.name;
      if (typeof n !== 'string' || n.toLowerCase() !== peek) taken.add(k);
    }
    const res = parseMapDoc(json, taken);
    if (!res.ok) return { ok: false, error: res.error };
    editDoc = res.doc;
    // S26h (H1): a pre-S26h file carries no layer key — seed the biome set
    // (slug-keyed; custom names fall to the generic grass/forest pair).
    // S26i: an EMPTY list seeds too — a file saved bare must not stay bare.
    if (!editDoc.textureLayers?.length) editDoc.textureLayers = defaultLayersFor(editDoc.meta.slug);
    mirrorLayerUniforms(); // S24 (D13): the loaded doc's layers ride the shaders
    mirrorRoadLayerUniforms(); // S26 (D14): ditto for the road layers
    lastSaveDoc = null; // the undo snapshot belongs to the PREVIOUS doc —
    // loading replaces the session doc, so Revert has nothing to restore
    // until the next save (S11 review MINOR 2: without this, save A →
    // load B → Revert silently swapped the session back to A).
    itemLayer.setItems(res.doc.items); // S6: doc → layer (live reload)
    applyKitDoc(res.doc); // D8: the loaded doc's hybrid layer rebuilds
    registerDocMap(res.doc); // S10: playable in-session (TRACKS + title list + dropdown)
    syncMapNow(); // S9: the Map panel mirrors the loaded doc
    storeDoc(res.doc); // S4: load also writes the slot (world application = selectMap/loadTrack)
    return { ok: true };
  };

  /** SAVE: store + download map-<slug>.json + register (playable from the
   *  title in-session). A duplicate meta.name surfaces as a panel hint (the
   *  saveDocCore throw). The undo snapshot rides the same success path. */
  const saveCurrentMap = (): void => {
    if (!editDoc) return;
    let json: string;
    try {
      json = saveDocCore();
    } catch (e) {
      editPanels.showHint(e instanceof Error ? e.message : String(e));
      return;
    }
    lastSaveDoc = structuredClone(editDoc); // §3.19 single-level undo
    registerDocMap(editDoc);
    // Download via Blob + anchor (tests stub the click; the revoke rides a
    // timeout so the browser's fetch of the object URL always lands).
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `map-${editDoc.meta.slug}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    editPanels.refreshSlotList(); // the slot list just changed
  };

  /** SLOT-ONLY persistence — the store + register + undo snapshot WITHOUT the
   *  browser download. Operator goal 2026-12-20: PLAY TRACK used to ride
   *  saveCurrentMap, so every play test dropped a map-<slug>.json into the
   *  Downloads folder ("it always makes the track download for no reason").
   *  The download belongs to the SAVE button; the race world only ever reads
   *  the slot (D6). Returns false on a duplicate-name rejection (the hint
   *  already surfaced). */
  const persistCurrentMap = (): boolean => {
    if (!editDoc) return false;
    try {
      saveDocCore();
    } catch (e) {
      editPanels.showHint(e instanceof Error ? e.message : String(e));
      return false;
    }
    lastSaveDoc = structuredClone(editDoc); // §3.19 single-level undo
    registerDocMap(editDoc);
    editPanels.refreshSlotList(); // the slot list just changed
    return true;
  };

  /** SAVE AS…: name prompt → re-derive the slug → save under the new name.
   *  Cancel / empty: nothing changes. Two S11-review hardenings:
   *  - the collision set excludes the doc's OWN slug, not name-matching
   *    slots (MINOR 3): the old name-based exclusion let slugify hand out
   *    ANOTHER map's slot key, and findDuplicateName's own-slug skip then
   *    bypassed the gate — a silent overwrite of that map.
   *  - the gate runs on a probe BEFORE any mutation (NIT 4): a rejection
   *    leaves the doc exactly as it was, never mutated-unsaved. */
  const saveAsCurrentMap = (): void => {
    if (!editDoc) return;
    const name = window.prompt('Map name:', editDoc.meta.name);
    if (name === null || name.trim() === '') return;
    const slots = loadSlots();
    const taken = new Set<string>(Object.keys(TRACKS));
    for (const k of Object.keys(slots)) {
      if (k !== editDoc.meta.slug) taken.add(k);
    }
    const newSlug = slugify(name, taken);
    const dup = findDuplicateName(
      { ...editDoc, meta: { ...editDoc.meta, name, slug: newSlug } }, slots);
    if (dup) { editPanels.showHint(`duplicate map name: ${dup}`); return; }
    editDoc.meta.name = name;
    editDoc.meta.slug = newSlug;
    syncMapNow(); // the TITLE textbox shows the new name
    saveCurrentMap();
  };

  /** REVERT (§3.19): single-level undo to the last save. */
  const revertToLastSave = (): void => {
    if (!editDoc) return;
    if (!lastSaveDoc) { editPanels.showHint('Nothing to revert — save first'); return; }
    editDoc = structuredClone(lastSaveDoc);
    if (!editDoc.textureLayers?.length) editDoc.textureLayers = defaultLayersFor(editDoc.meta.slug); // S26h (H1) + S26i (empty seeds too)
    mirrorLayerUniforms(); // S24: the restored doc's layers ride the shaders (drift fix)
    mirrorRoadLayerUniforms(); // S26 (D14): ditto (drift fix)
    itemLayer.setItems(editDoc.items);
    applyKitDoc(editDoc); // D8: undo restores the hybrid blocks too
    syncMapNow();
  };

  /** NEW (§3.4): the flat starter as the session doc — registered so it is
   *  playable from the title in-session (build-plan S11: the NEW path
   *  registers too), and the editor view switches to the starter spine. */
  const newMapDoc = (): void => {
    editDoc = starterMapDoc('new map');
    // S26h (H1): the starter rides the generic seed set — a new map shows
    // textured ground from the first frame (the old "carries no layers"
    // clear is what left every new map bare).
    editDoc.textureLayers = defaultLayersFor(editDoc.meta.slug);
    mirrorLayerUniforms(); // S24: the doc's layers ride the shaders
    mirrorRoadLayerUniforms(); // S26 (D14): ditto for the road layers
    lastSaveDoc = null; // a fresh session doc has no undo state
    itemLayer.setItems(editDoc.items); // []
    applyKitDoc(editDoc); // D8: a fresh doc carries no hybrid blocks
    const id = registerDocMap(editDoc);
    loadTrack(id, true); // the editor view becomes the starter map
    editPanels.refreshMapSelect(id); // …and the dropdown follows (S11 review: newMap syncs too)
    syncMapNow();
  };

  const enterEdit = (): void => {
    if (mode === 'edit' || editPending) return;
    editPending = true;
    fade.dip(() => {
      editPending = false;
      teardownModes();                       // race state dies on entry (§3.17)
      paused = false; pauseMenu.hide();
      engine?.stop(); siren?.stop(); trafficBed?.stop(); // S26g3: the editor is silent
      titleTraffic?.dispose(); titleTraffic = null; // the edit fleet replaces it
      title.exit();                          // hide the title overlay
      hud.setGameplay(false);
      hud.setChrome(false); // the editor is not a gameplay state: no fps/radio chrome
      hud.banner(null);
      car.idleBob(null);
      car.group.visible = false;             // traffic-only world
      weather.setWeather('none', 0);         // clear weather on entry (§3.16)
      // S23 (D11): the white room is the editor's default — the user's
      // in-session pick (if any) wins. Session-only like the rest of the
      // §3.16 preview block (the edit fleet's lamps stay hard-off, S8).
      applyMood(editorMoodChoice ?? 'neutral');
      editDoc = docForTrackId(spine.def.id); // S4/S11: resume own slot or build fresh
      // S17 (D1): the session's terrain model mirrors into the build state —
      // entry reuses the live spine (no rebuild), so streamed chunks pick the
      // doc's model up; a full re-build happens on the first knob/mode write.
      setTerrainModel(editDoc.terrain.mode, editDoc.terrain.knobs);
      sculptLoadFromDoc(); // S18 (D2): the doc's sculpt PNG decodes into the grid
      setViaductGap(editDoc.terrain.groundGap ?? 0); // S19 (D3) — the gap is the road lift now (goal batch 7)
      mirrorViaductOptions(); // S26: the doc's deck/pillar variations ride too
      mirrorLayerUniforms();      // S24 (D13): the doc's layers ride the shaders
      mirrorRoadLayerUniforms();  // S26 (D14): the doc's road layers ride too
      // S20 (D7): the doc's generator knobs mirror into the session state —
      // entry reuses the live spine (no rebuild, the S17 resumed-session
      // discipline); the first ROAD write rebuilds from them.
      if (editDoc.road) genKnobs = clampKnobs(editDoc.road);
      spawnEditTraffic();                    // S9: reads the resumed doc's traffic block
      editorCam.enter();
      editorCam.entryPose(spine); // top-down entry pose over the track (§3.2)
      editorCam.controlMode = 'free'; // S8: fresh session rides the fly cam
      editPanels.show();          // the two floating panels ride the edit state
      editPanels.refreshMapSelect(spine.def.id); // S10: dropdown follows the live world
      editTrafficVisible = editDoc.mapSettings.traffic.enabled; // S9: the doc flag seeds the session
      syncMapNow();               // S9: mirror the doc into the Map panel
      itemLayer.enter();          // S6: canvas listeners + root visibility ride the state
      // S21 (D7): the node handles ride the edit state (the kit chain stays
      // hidden until kit placement is entered). S26h (H2): the visibility
      // rides syncHandleVis — the ribbon toggle + kit interaction AND into it.
      nodeEditor.enabled = true;
      nodeEditor.refresh();
      kitPlaceVisible(false);
      // S22 (D9/D10): layers + view range land at base. S26h (H4): the
      // editor's default draw distance is FULL (4×), not the construction 1×.
      restoreView(false, EDIT_VIEW_DEFAULT);
      syncHandleVis();
      syncEditPanels();           // S26h (H3): one paint of checkboxes + settings + toolbar
      editPanels.syncSound();     // S26g4: the SOUND column mirrors the save
      itemLayer.setItems(editDoc.items); // S4 resume: the doc's items rebuild the layer
      applyKitDoc(editDoc);         // D8: the resumed doc's hybrid layer rebuilds
      // Operator 2026-12-17: the pointer diagnostic stays OFF by default —
      // F9 still toggles it on for the "does my mouse register?" check.
      pointerViz.setEnabled(false);
      document.getElementById('hud')!.classList.add('in-edit'); // EDIT button steps left of the panels
      editRingHint = vehicle.sampleIndex;
      mode = 'edit';
    });
  };
  const exitEdit = (then?: () => void): void => {
    // Symmetric re-entry guard (review finding 1): mode stays 'edit' for the
    // whole 450 ms dip, so a mashed F2/Escape would re-run exitEdit and the
    // dip's busy-skip would fire titleToMenu unmasked + twice.
    if (mode !== 'edit' || editPending) return;
    editPending = true;
    // Goal batch 4 (sim menu): the sim rate is an edit-session control — a
    // pause/slowdown must not leak into the title or a race.
    if (simPaused || simSpeed !== 1) {
      simPaused = false;
      simSpeed = 1;
      loop.timeScale = 1;
    }
    editTraffic?.dispose();
    editTraffic = null;
    editDoc = null; // S4: the session doc dies with the state (slots persist)
    applyKitDoc(null); // D8: the session's hybrid layer clears before the dip
    mirrorLayerUniforms();      // S24 (D13): title/race read the base tint
    mirrorRoadLayerUniforms();  // S26 (D14): title/race read the base strip
    // S18 (D2): the brush dies with the session — disarm, drop the grid +
    // overlay, and invalidate any in-flight decode (the slot keeps the PNG).
    sculptInput.setArmed(false);
    sculptGrid = null;
    setSculptOverlay(null);
    sculptLoadSeq++;
    window.clearTimeout(trafficRebuildTimer); // S9: no pending fleet rebuild
    trafficRebuildTimer = 0;    // may fire on the title screen otherwise
    fade.dip(() => {
      editPending = false;
      editorCam.controlMode = 'free'; // S8: drop freeDrive/follow state before the exit
      editorCam.exit(); // drop the edit listeners + any pointer lock
      itemLayer.exit(); // S6: drop the layer listeners, ghost + session items
      // S21 (D7): the node handles + kit chain die with the session.
      nodeEditor.enabled = false;
      nodeEditor.root.visible = false;
      kitPlaceVisible(false);
      editPanels.hide();
      pointerViz.setEnabled(false); // the diagnostic rides the edit state (F9 overrides)
      document.getElementById('hud')!.classList.remove('in-edit');
      // Operator 2026-12-17: the play path hops straight into the race (then);
      // the default path re-enters title + attract fleet.
      if (then) then(); else titleToMenu();
    }); // re-enters title + attract fleet
  };

  /** Operator 2026-12-17: the EDITOR panel's PLAY TRACK — the edited map goes
   *  live as a quick race. Operator goal 2026-12-20 ("it always makes the
   *  track download for no reason" + "takes a VERY long time to run"): the
   *  slot write is download-free (persistCurrentMap), and the spine is NOT
   *  re-keyed through a full world rebuild — the editor's spine IS the doc's
   *  geometry (applyTrackPoints re-splines on every drag commit), so the old
   *  loadTrack re-rebuilt an identical ribbon chunk-for-chunk. The session doc
   *  rides straight into the race via pendingRaceDoc (runMode renders it). */
  const playTrack = (): void => {
    if (mode !== 'edit' || !editDoc) return;
    registerDocMap(editDoc); // idempotent per id (TRACKS + title list + dropdown)
    if (!persistCurrentMap()) return; // slot write = what the race world applies (D6)
    pendingRaceDoc = structuredClone(editDoc); // editDoc dies with the session
    clearWorldSel();
    exitEdit(() => { runMode('quickRace'); });
  };
  editPanels.wirePlayTrack(() => { playTrack(); });

  window.addEventListener('keydown', (e) => {
    if (credits.isOpen) return; // Week 13: the credits overlay owns the keyboard
    // Edit mode (S1): F2 toggles in/out from any state. While in edit, every
    // other key is inert — Escape/KeyP (pause), KeyL (livery), Digit9 (C64)
    // and KeyM (song — it WRITES the save via patchSave, the R1-3 hazard) are
    // all dead here. Esc exits only when pointer lock is not holding the
    // first press: the browser consumes Esc to release the lock (plan §3.1).
    if (e.code === 'F2') { if (mode === 'edit') exitEdit(); else enterEdit(); return; }
    if (mode === 'edit') {
      if (e.code === 'Escape' && !document.pointerLockElement) exitEdit();
      // §3.10 (S6): C clones the selection (hint when nothing is selected),
      // Delete/Backspace removes it. e.repeat guards the clone spam.
      else if (!e.repeat && e.code === 'KeyC') {
        if (!itemLayer.selected) editPanels.showHint('Select an item to clone');
        else if (!itemLayer.cloneSelected()) {
          editPanels.showHint('No space found near the selection');
        }
      } else if (!e.repeat && (e.code === 'Delete' || e.code === 'Backspace')) {
        const id = itemLayer.selected;
        if (id) itemLayer.remove(id);
        // Operator 2026-12-17: Delete also removes the picked kit piece.
        else if (selectedKit >= 0 && editDoc?.kitPieces) {
          editDoc.kitPieces.splice(selectedKit, 1);
          selectedKit = -1;
          applyKitDoc(editDoc);
          syncMapNow();
        }
      }
      return;
    }
    if (e.code === 'Escape' || e.code === 'KeyP') { togglePause(); return; }
    if (e.code === 'Digit9') { setC64(!saveData.c64); return; } // §3.8 easter egg
    // Phase 21: cycle the hero livery (rosso → gunmetal → bianco). Restyle is
    // an on-demand material mutation — never per-frame, never a GLB reload.
    if (e.code === 'KeyL') { car.cycleLivery(); return; }
    if (e.code === 'KeyM') {
      // Phase 18: cycle the chiptune song registry (theme ↔ MSS cover …).
      const next = SONG_IDS[(SONG_IDS.indexOf(saveData.settings.song) + 1) % SONG_IDS.length];
      saveData = patchSave({ settings: { ...saveData.settings, song: next } });
      applySong();
      return;
    }
    if (mode === 'result' && (e.code === 'Enter' || e.code === 'NumpadEnter')) {
      advanceFromResult();
    }
  });

  /** Week 11 pause / settings toggle (Esc, P, or the touch ⏸ pad). */
  const togglePause = (): void => {
    paused = !paused; // on the title the sim is parked anyway: pure menu access
    if (paused) pauseMenu.show(); else pauseMenu.hide();
    syncTitleBlocked();
  };

  /** Mid-season the result screen advances to the next event, else title. */
  const advanceFromResult = (): void => {
    if (activeModeId === 'championship' && champ && !champ.seasonOver) startRound();
    else backToTitle();
  };
  touch.onPause = togglePause;

  // Week 14 — touch: tapping the result screen advances (phones have no
  // Enter). Pads stopPropagation on their own pointerdowns, and the pause /
  // credits overlays cover the screen while up, so only result taps land here.
  window.addEventListener('pointerdown', () => {
    if (mode === 'result' && !paused) advanceFromResult();
  });

  /**
   * Rebuild the world behind the menu for a newly-selected track (title only):
   * tear the chunk ring down (chunks + colliders), swap the spine, re-seat the
   * car, then repeat boot's pre-stream + settle ritual so the menu never shows
   * pop-in or a car falling through an unbuilt world.
   */
  /**
   * Tear the world down and rebuild it on `def`: chunk ring + colliders out,
   * new spine in, car re-seated, then boot's pre-stream + settle ritual so
   * nothing ever shows pop-in or a car falling through an unbuilt world.
   */
  // S14 (D6): the ONE world-build path — takes the doc the world renders.
  // Callers that own a doc pass it (edit map swaps); everyone else gets the
  // track's slot tier by default.
  const rebuildWorld = (def: TrackDef, doc: MapDoc | null = docForTrackId(def.id)): void => {
    // S17 (D1): the doc picks the terrain model — mirrored into the build
    // state BEFORE the ring builds, so every chunk samples the right field.
    setTerrainModel(doc?.terrain?.mode ?? 'strip', doc?.terrain?.knobs);
    // S18 (D2): the sculpt overlay mirrors the same way (null = no map).
    setSculptOverlay(sculptGrid);
    // S19 (D3): the gap mirrors the same way — sampler grading + viaduct build.
    const gap = doc?.terrain?.groundGap ?? 0;
    setViaductGap(gap); mirrorViaductOptions();
    ring.disposeAll();
    traffic?.dispose(); traffic = null;
    spine = new TrackSpine(def);
    // S26 (D14): the road-layer scale follows the spine — metres of arc per
    // ribbon-v unit + the ribbon width. The uniform holder is global; every
    // road program reads the new values on its next compile (the
    // setTerrainModel/setViaductGap pattern above).
    setRoadLayerScale(spine.length, def.roadWidth);
    // Goal batch 6: the scenery style bands follow the spine — the overlay's
    // metre axis is the NEW spine length, and the fresh ring's chunks dispatch
    // their dressing family + belt mix through the mirror below.
    mirrorSceneryBands(doc);
    // S18 (D2): the grid's extent follows the spine — when the track moved,
    // re-derive it from the doc's PNG (seq-guarded; same-def rebuilds never
    // hit this, and the quantisation round-trip is a fixed point).
    if (mode === 'edit' && doc?.terrain.sculpt && sculptGrid) {
      const ext = sculptExtent();
      if (ext.originX !== sculptGrid.originX || ext.originZ !== sculptGrid.originZ
        || ext.cell !== sculptGrid.cell) sculptLoadFromDoc();
    }
    ring = new ChunkRing(
      spine, scene, builder,
      (specs) => physics.addColliderSpecs(specs),
      (colliders) => physics.removeColliders(colliders),
      camera,
      // S15 (D5): streamed-out scatter drops its keys; S19 (D3): the viaduct
      // pillar census drops the chunk's arcs with it.
      (c) => { unregisterChunk(c); viaductDropChunk(c); },
    );
    ring.setViewScale(viewScale); // S22 (D10): a fresh ring starts at 1
    vehicle.setTrack(spine);                // re-seat + standstill on new spawn
    // No decks → no crossing lanes anywhere (Metro rebuild removed them).
    crossTraffic.setLanes([]);
    // Kit-road network (Metro rebuild M2): kitRoads defs draw their surface
    // with the kit instances; every other track detaches the group.
    attachKitRoads(scene, def);
    applyWeather(def.id);
    applyAmbience(); // S26g3: the bed follows the new spine ('auto' resolves)
    ring.setCarIndex(vehicle.sampleIndex);
    for (let k = 0; k < 12; k++) ring.update();
    for (let i = 0; i < 90; i++) {
      vehicle.step(STEP, { throttle: 0, brake: 0, steer: 0, handbrake: false });
    }
    car.applyRenderPose(1);
    nodeEditor.refresh(); // S21 (D7): the handles follow the spine
    setDocTitle();
    // S9: a world rebuild in edit mode swaps the spine under the edit fleet —
    // re-spawn it on the new spine (the fleet binds spine + groundCheck at
    // construction; spawnEditTraffic disposes the old one and re-reads the
    // doc's traffic block).
    if (mode === 'edit') {
      spawnEditTraffic();
      applyKitDoc(editDoc); // D8: terrain moved — re-seat the hybrid layer
      // S26h (H2): the toggle registry survives the rebuild — the operator's
      // "disable everything except terrain, switch tracks, buildings/trees
      // still there": fresh scene objects mint visible, so the remembered
      // state re-applies here and the handles re-gate with the ribbon flag.
      applyLayerState(scene);
      editTraffic?.setVisible(editTrafficVisible); // the session flag rides the new fleet
      syncHandleVis();
    } else applyWorldDoc(doc); // S14 (D6): a rebuilt non-edit world renders the doc
  };

  // `force` is the dev/lab hook: during a race the guard protects the live
  // sim (track swap would desync race state), but the handling lab needs
  // arenas mid-session — it steps the sim synchronously under `lab.hold`, so
  // a forced rebuild is safe there. Title-screen preview keeps the old path.
  const loadTrack = (trackId: string, force = false): void => {
    const def = TRACKS[trackId];
    if (!def || def.id === spine.def.id) return;
    if (mode !== 'title' && !force) return;
    rebuildWorld(def);
    applyModeGate(); // S10 (§3.12): the new map's mode restriction re-gates the selector
    // S26h (H4): the operator's "new track: the default light looks like
    // night mode, but setting is on neutral" — the track swap force-applied
    // the TITLE mood (sunset) over the editor's neutral room, and the
    // dropdown never re-synced, so the world and the setting disagreed.
    // Edit keeps the session's mood pick (neutral by default); menus ride
    // the signature sunset.
    applyMood(mode === 'edit' ? (editorMoodChoice ?? 'neutral') : titleMood());
    // S26h (H1): the new track's doc layers ride the shaders (the mirror
    // follows the spine — every world swap routes through here).
    mirrorLayerUniforms();
    mirrorRoadLayerUniforms();
    if (mode === 'title') {
      spawnTitleTraffic();  // new spine → fresh attract flow (old fleet disposed inside)
      title.rebuildScene(car.renderPos, car.renderYaw);
      title.refollow();     // fresh fleet → re-pick + ring pre-stream on the new spine
    }
  };

  /** S10 (§3.12 / R1-5): register a doc's track under `custom:<slug>` — the
   *  TRACKS mutation is what makes loadTrack(id) find it. The DEF carries the
   *  canonical custom id; the DOC keeps the file's draft track.id untouched —
   *  parse re-derives the slug from meta.name (never from track.id), so the
   *  draft is self-consistent on every reload, and leaving it alone keeps the
   *  S4 byte-stable save/load round-trip honest (registration must not mutate
   *  the document's serialised track). Idempotent per id (re-registering
   *  replaces); built-in ids can never collide (registerCustomMap's prefix). */
  const registerDocMap = (doc: MapDoc): string => {
    const id = `${CUSTOM_PREFIX}${doc.meta.slug}`;
    const def = docDefToTrack(doc.track);
    def.id = id;
    // The title row shows the doc's display title (§2.0: the title/subtitle
    // textboxes ARE the map's identity); the track's draft name is the
    // fallback when the doc carries none.
    def.name = doc.meta.title.trim() !== '' ? doc.meta.title : doc.track.name;
    registerCustomMap(def);
    // The registry holds the LIVE session doc on the loadDoc path — the
    // aliasing is intentional (S10 review NIT 1): taglines/modes/weather
    // consult the freshest doc, and selectMap clones on read.
    registeredDocs[id] = doc;
    title.refreshTrackList();      // the title list grows with the registration
    editPanels.refreshMapSelect(); // …and so does the editor dropdown (value kept)
    return id;
  };

  /** S10 (§3.5 / build-plan review finding 1): the editor's "maps chosen
   *  freely" control. Validates against allMapIds(), swaps the world
   *  (loadTrack force — edit mode is not the title path), then rebuilds the
   *  session doc: the map's OWN slot first (canonical user save), else the
   *  registered doc (boot-fetched file / this session's loadDoc), else a
   *  fresh doc from the def. The edit-fleet re-spawn rides rebuildWorld's
   *  mode==='edit' line; panels + dropdown follow the new world. */
  const selectMap = (id: string): boolean => {
    if (!allMapIds().includes(id)) return false;
    if (id === spine.def.id) {
      // Already on it — still sync the dropdown so one contract holds:
      // selectMap always leaves panel == world (S10 review NIT 2).
      editPanels.refreshMapSelect(id);
      return true;
    }
    // Goal batch 12 (operator: "the spline/road editing handles are not
    // reset when changing tracks"): the session doc swaps BEFORE the world
    // rebuild. rebuildWorld's edit-mode readers — nodeEditor.refresh() (the
    // handles' getPoints), spawnEditTraffic (the doc's traffic block) and
    // applyKitDoc — ran against the PREVIOUS doc, so the teal handles parked
    // at the old track's node coordinates on the new spine and the fleet
    // re-spawned with the old traffic settings. The doc-owned re-seeds below
    // mirror enterEdit's list (genKnobs, sculpt grid, traffic flag).
    if (mode === 'edit') {
      editDoc = docForTrackId(id); // S11: the shared resume tier (own slot > registry > fresh)
      editTrafficVisible = editDoc.mapSettings.traffic.enabled; // S9: the doc flag seeds the session
    }
    loadTrack(id, true);
    if (mode === 'edit' && editDoc) {
      if (editDoc.road) genKnobs = clampKnobs(editDoc.road); // S20 (D7): the ROAD knobs follow the doc
      sculptLoadFromDoc(); // S18 (D2): the new doc's sculpt decodes in (no sculpt = grid clears)
      mirrorLayerUniforms(); // S24: the resumed doc's layers ride the shaders (drift fix)
      mirrorRoadLayerUniforms(); // S26 (D14): ditto (drift fix)
      itemLayer.setItems(editDoc.items);
      applyKitDoc(editDoc); // D8: the resumed map's hybrid layer rebuilds
      syncMapNow();
      syncEditPanels(); // S26h (H3): mood/traffic/view-mode controls follow the new world
      editPanels.refreshMapSelect(id);
    }
    return true;
  };
  // S10 (§3.5): the Editor panel's map dropdown — provider = allMapIds,
  // selection = selectMap (the single source; the editor hooks share it).
  // Wired HERE (not beside the other wires at the top): the provider fires
  // immediately, and allMapIds/selectMap are declared above this line.
  editPanels.wireMapSelect(() => allMapIds(), (selId) => { selectMap(selId); });

  // Week 13 — credits / attribution screen (TDD risk §4): manifest-driven,
  // opened from the title (C key or the CREDITS link).
  const credits = new Credits();
  // S26 (D16): the main-menu GRAPHICS panel — the QUALITY presets (the §3.9
  // tier ladder) + the global knob block the meta-save persists. Same hook
  // shapes the pause menu's tier row uses (save + applyTier), plus the
  // knob commits through applyGlobalGfx.
  const gfxPanel = new GfxPanel({
    getTier: () => saveData.tier,
    setTier: (t) => { saveData = patchSave({ tier: t }); applyTier(t); },
    getGfx: () => ({ ...saveData.settings.gfx }),
    setGfx: (k, v) => {
      saveData = patchSave({
        settings: { ...saveData.settings, gfx: { ...saveData.settings.gfx, [k]: v } },
      });
      applyGlobalGfx();
    },
    // Goal batch 10: the ROAD MATERIAL group — the save is the single source;
    // the frame loop reads settings.roadMat into the shader uniform + the
    // bump normalScale every frame, so a commit needs no explicit push.
    getRoadMat: () => ({ ...saveData.settings.roadMat }),
    setRoadMat: (k, v) => {
      saveData = patchSave({
        settings: { ...saveData.settings, roadMat: { ...saveData.settings.roadMat, [k]: v } },
      });
    },
  });
  // S26g4: the main-menu SOUND panel — GLOBAL / MUSIC / EFFECTS / AMBIENCE
  // over the meta-save's sound block; the c64 easter egg's audio half rides
  // the TIMBRE row (SaveData.c64 lives outside SettingsSave). The edit-mode
  // half is editPanels' SOUND column — the same hooks object wires both.
  const soundHooks = {
    getSettings: () => saveData.settings,
    setSettings: (patch: Partial<SettingsSave>): void => {
      saveData = patchSave({ settings: { ...saveData.settings, ...patch } });
      applyAudioSettings();
      applySong();
      if (patch.musicOn !== undefined) applyMusicGate();
      if (patch.ambience !== undefined || patch.ambienceLevel !== undefined) applyAmbience();
    },
    getC64: () => saveData.c64,
    setC64: (on: boolean): void => setC64(on),
  };
  const soundPanel = new SoundPanel(soundHooks);
  editPanels.wireSoundSection(soundHooks);
  const title = new TitleScreen(scene, camera, startMode, (id) => {
    // W/S + the attract cycler both land here: cover the world rebuild with
    // a fade (a no-op swap — same track — skips the dip).
    if (TRACKS[id]?.id === spine.def.id) return;
    fade.dip(() => loadTrack(id));
  }, () => { void credits.open(); }, () => { void gfxPanel.open(); },
  () => { void soundPanel.open(); }); // S26g4: the SOUND · V link
  // Menu fold ↔ screensaver (attract) is a screen change too: dip through it.
  title.onScreenDip = () => fade.dip();
  // Phase 24: the attract camera rides the title fleet — pick a random civvy,
  // then follow its pose every frame (NaN while the fleet is absent → the
  // TitleScreen falls back to its hero orbit).
  title.setFollowSource(
    () => {
      titleTraffic?.pickFollowCar();
      // Re-target the chunk ring to the new civvy and pre-stream its window
      // (the boot ritual, synchronously) so the camera cut never lands on
      // unbuilt road — the title window used to stay spawn-locked.
      const fi = titleTraffic?.followSampleIndex() ?? -1;
      if (fi >= 0) {
        ring.setCarIndex(fi);
        for (let k = 0; k < 10; k++) ring.update();
      }
    },
    (outPos) => (titleTraffic ? titleTraffic.followPose(outPos) : NaN),
  );
  // S10 (§3.12b): per-map subtitles come from the registered docs'
  // meta.subtitle; null (built-ins, customs without a doc) falls back to the
  // fixed TRACK_TAGLINES table inside titleScreen.
  title.setTaglineProvider((trackId) => registeredDocs[trackId]?.meta.subtitle ?? null);
  // The PAINT swatch strips both menus carried were removed 2026-12-15 at
  // operator request ("remove the color selector bar from the UI"); the L-key
  // livery cycle below still mutates the car's materials in place.
  // CAR row batch: the title selector fires the same swap the pause select
  // does — mount the pick, persist it.
  title.onCarChange = (id) => {
    fade.dip(() => {
      car.setCar(id);
      if (saveData.settings.car !== id) {
        saveData = patchSave({ settings: { ...saveData.settings, car: id } });
      }
    });
  };
  title.setCarIndex(saveData.settings.car);
  // The title ignores input while the pause menu OR credits covers it (qlex
  // audit #3: Enter would otherwise launch a race behind the open menu).
  const syncTitleBlocked = (): void => {
    title.blocked = paused || credits.isOpen || gfxPanel.isOpen || soundPanel.isOpen;
  };
  credits.setOpenListener(() => syncTitleBlocked());
  gfxPanel.setOpenListener(() => syncTitleBlocked()); // S26 (D16)
  soundPanel.setOpenListener(() => syncTitleBlocked()); // S26g4

  // Single-build hosting: probe the derived relay endpoint once and hide
  // MULTIPLAYER where it doesn't answer (see relayUrl() in net/client.ts).
  // S10 (§3.12): the host filter is composed with the ACTIVE map's mode
  // restriction (mapSettings.modes — empty = no restriction) in
  // applyModeGate; built-ins keep the current behaviour (their docs are not
  // in the registry, so mapModesOk returns true). loadTrack re-gates after
  // every world swap (W/S, the attract cycler, selectMap, registrations).
  let hostModeOk: (id: ModeId) => boolean = () => true;
  const mapModesOk = (id: ModeId): boolean => {
    const doc = registeredDocs[spine.def.id];
    if (!doc) return true;
    return doc.mapSettings.modes.length === 0 || doc.mapSettings.modes.includes(id);
  };
  const applyModeGate = (): void => {
    title.setModeOk((id) => hostModeOk(id) && mapModesOk(id));
  };
  const setMpOnline = (online: boolean): void => {
    mpOnline = online;
    hostModeOk = (id) => id !== 'multiplayer' || online;
    applyModeGate();
  };
  const mpParam = new URLSearchParams(location.search).get('mp');
  const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  if (mpParam === '0') setMpOnline(false);
  else if (mpParam === '1') setMpOnline(true);
  else if (localHost) setMpOnline(true);
  else void probeRelay().then(setMpOnline);

  // ── S10 (§3.12 / R2-15): the committed-maps index ─────────────────────────
  // maps/maps.json lists the repo's committed custom maps; every entry is
  // fetched + parsed + registered (the TRACKS mutation), so the title list,
  // the editor dropdown, applyWeather and the mode gate all see them. Same
  // cap discipline as the asset races: a slow/failed fetch degrades to NO
  // custom maps, console clean — the game is fully playable without them.
  const loadCustomMaps = async (): Promise<void> => {
    try {
      const idxRes = await fetch('maps/maps.json');
      if (!idxRes.ok) return;
      const idx = await idxRes.json() as { maps?: unknown };
      if (!Array.isArray(idx.maps)) return;
      // Slug derivation matches the editor's loadDoc rule: built-in ids +
      // slot keys are taken; each registration adds its own slug so two
      // files with the same meta.name get -2, -3, … suffixes.
      const taken = new Set<string>(Object.keys(TRACKS));
      for (const slug of Object.keys(loadSlots())) taken.add(slug);
      for (const entry of idx.maps) {
        if (typeof entry !== 'object' || entry === null) continue;
        const file = (entry as { file?: unknown }).file;
        // Path guard: the index is ours, but a hand-edited entry must not be
        // able to walk out of maps/ (or hit a non-JSON file).
        if (typeof file !== 'string' || !/^[a-z0-9][a-z0-9-_]*\.json$/i.test(file)) continue;
        try {
          const res = await fetch(`maps/${file}`);
          if (!res.ok) continue;
          const parsed = parseMapDoc(await res.text(), taken);
          if (!parsed.ok) continue;
          taken.add(parsed.doc.meta.slug);
          registerDocMap(parsed.doc);
        } catch { /* one bad file never kills the batch */ }
      }
    } catch { /* degrade: no custom maps, console clean */ }
  };
  await Promise.race([loadCustomMaps(), new Promise((r) => setTimeout(r, 3500))]);

  let fps = 60;
  let firstFrame = true;
  let padsShown = false;

  // Pre-stream the spawn chunks FIRST (colliders land synchronously, ≤1 chunk
  // per update), then settle the car on its suspension — the title scene must
  // never show pop-in or a car falling through a not-yet-built world.
  ring.setCarIndex(vehicle.sampleIndex);
  for (let k = 0; k < 12; k++) ring.update();
  vehicle.reset();
  for (let i = 0; i < 90; i++) {
    vehicle.step(STEP, { throttle: 0, brake: 0, steer: 0, handbrake: false });
  }
  car.applyRenderPose(1); // refresh renderPos/renderYaw off the settled pose
  car.group.visible = false; // no player car on the title (operator 2026-12-14)
  applyMood(titleMood()); // phase 24: the signature sunset menu look (§3.7)
  applyWeather(spine.def.id); // → clear sky (the title branch of applyWeather)
  spawnTitleTraffic(); // phase 24: the dense attract flow behind the menu
  title.enter(car.renderPos, car.renderYaw, spine.def.id);
  applyWorldDoc(docForTrackId(spine.def.id)); // S14 (D6): boot title = saved doc
  fade.reveal(); // boot: the covered div fades the whole app in
  setDocTitle();
  applyAccessibility(); // Week 11: meta-save toggles live from the first frame

  const playerPos = new THREE.Vector3();
  // Phase 21 — traffic contact snapshot (preallocated; the sim loop mutates
  // it in place, so TrafficFleet never allocates per frame).
  const trafficPlayer: TrafficPlayer = { pos: playerPos, arc: 0, lateral: 0, speed: 0 };

  const loop = new Loop(
    (dt) => {
      if (lab.hold) return; // the handling lab owns the sim during manual runs
      if (mode === 'title') {
        // Phase 24: no player sim behind the menu, but the attract fleet keeps
        // flowing. The parked hero feeds a standstill snapshot so civvies read
        // it as an obstacle (brake + lane-change around it) without ever
        // taking a bump impulse (the fleet is built without a vehicle ref).
        const tp = vehicle.chassis.translation();
        playerPos.set(tp.x, tp.y, tp.z);
        const ts = spine.samples[vehicle.sampleIndex];
        trafficPlayer.arc = ts.s;
        trafficPlayer.lateral = (playerPos.x - ts.x) * ts.sx + (playerPos.z - ts.z) * ts.sz;
        trafficPlayer.speed = 0;
        // center = the followed civvy's arc: the confinement window rides the
        // ring, which rides the follow target.
        // ONE world step per frame — the race branch gets it from car.step,
        // and without it here the title fleet queued forces into a
        // never-integrated world and stood frozen behind the menu (operator
        // 2026-12-14 round 3: "traffic is not moving in the screensaver mode").
        physics.step();
        titleTraffic?.update(dt, trafficPlayer, titleTraffic.followArc());
        crossTraffic.update(dt);
        // Keep the built window under the attract camera: the ring used to
        // stay locked to the spawn chunk while the follow camera roamed the
        // whole spine — beyond it the world was void ("some tracks are empty
        // in some places", black band on the horizon, operator 2026-12-14).
        const fi = titleTraffic?.followSampleIndex() ?? -1;
        if (fi >= 0) { ring.setCarIndex(fi); ring.update(); }
        return;
      }
      if (mode === 'edit') {
        // Edit mode (S1): traffic-only ambience. S8 adds the control modes:
        // freeDrive steps the hero via car.step (which owns the ONE world
        // step — the race-branch rule); the other modes keep the parked-hero
        // standstill snapshot the title branch uses.
        const cm = editorCam.controlMode;
        const driving = cm === 'freeDrive';
        if (!driving) {
          const tp = vehicle.chassis.translation();
          playerPos.set(tp.x, tp.y, tp.z);
          const ts = spine.samples[vehicle.sampleIndex];
          trafficPlayer.arc = ts.s;
          trafficPlayer.lateral = (playerPos.x - ts.x) * ts.sx + (playerPos.z - ts.z) * ts.sz;
          trafficPlayer.speed = 0;
          physics.step();
        }
        // AI queues BEFORE the step that integrates them (car.step steps the
        // shared world in freeDrive; physics.step() above covers the rest).
        editTraffic?.update(dt, trafficPlayer, editTraffic.followArc());
        crossTraffic.update(dt);
        if (driving) {
          car.step(dt, input); // WASD via Input; vehicle.step integrates
          // Moving-hero snapshot: traffic reads the chassis like in drive.
          const tp = vehicle.chassis.translation();
          playerPos.set(tp.x, tp.y, tp.z);
          const ts = spine.samples[vehicle.sampleIndex];
          trafficPlayer.arc = ts.s;
          trafficPlayer.lateral = (playerPos.x - ts.x) * ts.sx + (playerPos.z - ts.z) * ts.sz;
          trafficPlayer.speed = vehicle.forwardSpeed;
          ring.setCarIndex(vehicle.sampleIndex);
        } else {
          // Ring centre (§3.15): the followed civvy's sample in the follow
          // modes; the camera focus otherwise (S2: 120 m along the view —
          // §3.18).
          const fi = (cm === 'followRandom' || cm === 'followPick')
            ? (editTraffic?.followSampleIndex() ?? -1) : -1;
          if (fi >= 0) {
            editRingHint = fi;
            ring.setCarIndex(fi);
          } else {
            const fp = editorCam.focusPoint(editRingPos);
            editRingHint = spine.nearestIndex(fp.x, fp.z, editRingHint);
            ring.setCarIndex(editRingHint);
          }
        }
        ring.update();
        return;
      }
      if (paused) return; // Week 11: sim frozen behind the pause panel
      if (input.consumeReset()) {
        vehicle.reset();
        cam.snap();
        mw?.onPlayerReset(vehicle.sampleIndex);
      }
      // The player is held during the race countdown and coasts to a stop once
      // they've crossed the line; otherwise Car.step owns steering smoothing.
      const held = qr !== null && (qr.phase === 'countdown' || qr.playerFinished);
      if (drag && mode === 'drive') {
        // Drag shapes its own controls: launch gate, shift cut, torque curve.
        drag.setThrottleHeld(input.throttle);
        vehicle.step(dt, drag.controls(input, vehicle.forwardSpeed));
      } else if (mode === 'result' || held) {
        vehicle.step(dt, { throttle: 0, brake: 1, steer: 0, handbrake: false });
      } else {
        car.step(dt, input);
      }
      ring.setCarIndex(vehicle.sampleIndex);
      // Phase 21: ONE chassis read feeds every consumer below (the mw/tt
      // branches used to duplicate it; traffic contact needs it in all modes).
      const t = vehicle.chassis.translation();
      playerPos.set(t.x, t.y, t.z);
      // Phase 22: fill the contact snapshot BEFORE the mode branch — traffic
      // reads it every frame. PHYSICS-AI: rivals no longer gate a scripted
      // contact pass on it (their chassis colliders own contact now), but the
      // snapshot still feeds traffic + travels to the race fleet structurally.
      const sm = spine.samples[vehicle.sampleIndex];
      trafficPlayer.arc = sm.s;
      trafficPlayer.lateral = (playerPos.x - sm.x) * sm.sx + (playerPos.z - sm.z) * sm.sz;
      trafficPlayer.speed = vehicle.forwardSpeed;
      if (mw) {
        const s = spine.surfaceAt(t.x, t.z, vehicle.sampleIndex);
        mw.update(dt, {
          idx: vehicle.sampleIndex,
          lateral: s.lateral,
          speed: vehicle.forwardSpeed,
          pos: playerPos,
          throttle: input.throttle,
        });
      } else if (qr) {
        // PHYSICS-AI: 4th arg = the fresh player snapshot — structural only
        // now (rivals' chassis colliders own contact; remote fleets ignore it).
        // 5th arg = the live civvy snapshots (structural CivvySnap view, zero
        // copies): the rival fleet's CIVVY-AWARE scan reads them one frame
        // stale (traffic.update runs below) — gates are metres-wide, invisible.
        qr.update(dt, playerArc(), vehicle.forwardSpeed, trafficPlayer,
          traffic ? traffic.civiliansView : undefined, camera.position);
      } else if (tt && mode === 'drive') {
        tt.update(dt, playerArc(), playerPos, car.renderYaw, vehicle.forwardSpeed);
      }
      if (drag) drag.update(dt, playerArc());
      if (traffic) traffic.update(dt, trafficPlayer, undefined, camera.position);
      crossTraffic.update(dt);
      // Week 7 — 20 Hz snapshot relay off the fixed sim clock (TDD §6): the
      // accumulator keeps the send rate steady through frame hitches.
      if (mp) {
        sendAcc += dt;
        if (sendAcc >= SEND_INTERVAL) {
          sendAcc %= SEND_INTERVAL;
          const t = vehicle.chassis.translation();
          mp.send(t.x, t.y, t.z, car.renderYaw, vehicle.forwardSpeed,
            input.throttle ? 1 : 0, input.brake ? 1 : 0, input.steer);
        }
      }
    },
    (alpha, frameDt) => {
      kit.tick(frameDt);
      fps += (1 / Math.max(frameDt, 1e-4) - fps) * 0.05;

      // Week 14 — pad visibility follows the screen (one bool compare/frame).
      const wantPads = touch.enabled && (mode === 'drive' || mode === 'result');
      if (wantPads !== padsShown) { padsShown = wantPads; touch.setVisible(wantPads); }

      car.applyRenderPose(alpha, camera.position);
      // Jitter fix (operator 2026-12-15: "jittering traffic and opponents"):
      // the AI fleets compose their visuals HERE — render rate, interpolated
      // pose — instead of stamping the raw 60 Hz chassis pose from the sim
      // step (which held still between steps while the hero shell moved).
      traffic?.render(alpha);
      titleTraffic?.render(alpha);
      editTraffic?.render(alpha); // S1 review finding 2: the sim pass only queues;
                                  // instance matrices ride render() (traffic.ts)
      crossTraffic.render(alpha);
      qr?.renderRivals(alpha);
      mw?.render(alpha);
      // Operator goal 2026-12-20: the S26f six-nearest spot pool is retired
      // (real lights on the nearest civvies read as headlights switching on
      // at close range) — traffic headlights are bloom-only emissive now.
      // Reflection probe sweep (one face/frame; PMREM swap on completion).
      // S26d: gated on the variant — matte/sky never sample the probe map,
      // so the 6-render sweep + PMREM would be spent on a map nothing reads.
      if (probeWanted()) reflectProbe?.update(frameDt, car.renderPos);
      if (mode === 'title') {
        car.idleBob(title.elapsed); // §3.7 suspension breathing
        title.update(frameDt);      // owns the camera while active
      } else if (mode === 'edit') {
        if (editorCam.controlMode === 'freeDrive') {
          // S8: the ChaseCam owns the view while the hero drives.
          cam.update(frameDt, car.renderPos, car.renderYaw, car.speed);
        } else {
          editorCam.update(frameDt); // fly + follow integration (S2/S8)
        }
      } else {
        cam.update(frameDt, car.renderPos, car.renderYaw, car.speed);
      }

      sky.update(frameDt, car.renderPos, camera.position);
      // Phase 21: hand the rig's live sun direction to the FX kit — the lens
      // flare anchors on it instead of extracting every bright pixel.
      kit.setSunWorld(sky.sunWorld);
      ridge.position.set(camera.position.x, ridge.position.y, camera.position.z);
      weather.update(frameDt, camera.position, car.renderPos); // particles follow the car; splash rides the road under it
      oceanT += frameDt;
      reflectUniforms.uTime.value = oceanT; // wet-road reflection bump drift
      // Goal batch 8: the wet-film bump/ripple amplitude rides the live rain
      // (a dry ribbon keeps uWet 0 → no water wobble on the reflection taps).
      reflectUniforms.uWet.value = weather.rainLevel;
      // Goal batch 9 (BACKLOG: "all road textures react to rain and snow"):
      // the shader-side weather term tints + roughens EVERY road material
      // (base strip + painted layers) off the ramped intensities.
      roadLayerUniforms.wx.value.set(weather.rainLevel, weather.snowLevel);
      // Goal batch 10: the material-intensity knobs — gloss/diffuse ride the
      // shared uniform (the shader blends dry→wet by gWRain), bump blends on
      // the CPU onto every cached road material's normalScale.
      const rm = saveData.settings.roadMat;
      roadLayerUniforms.mat.value.set(rm.glossDry, rm.glossWet, rm.diffDry, rm.diffWet);
      setRoadBump(rm.bumpDry, rm.bumpWet, weather.rainLevel);
      updateOcean(oceanT);
      updateWind(oceanT); // vegetation wind — shares the monotonic world-anim clock
      // Phase 18 FX — flare gate → haze → skidmarks → smoke. Reads the current
      // camera pose + wheel-slip telemetry; idle-hidden when the car is parked
      // (title), so it is safe to call every frame regardless of mode.
      kit.updateFx(frameDt, vehicle, camera.position, car.renderYaw);

      // audio: engine RPM/load/wind; siren only in the pursuit (§5.2).
      // Edit mode is excluded (S1): the editor is a silent traffic diorama —
      // no engine RPM under the fly cam.
      if (mode !== 'title' && mode !== 'edit' && engine) {
        const rpm01 = THREE.MathUtils.clamp(Math.abs(car.speed) / 70, 0, 1);
        engine.update(rpm01, input.throttle ? 1 : 0.35, rpm01);
        // Phase 18 — exhaust-tip heat glow tracks engine load (throttle + revs);
        // emissive stays ≤0.9 so it never trips the pinned 1.0 bloom threshold.
        car.setExhaustHeat(input.throttle ? 0.55 + 0.45 * rpm01 : 0.2 * (1 - rpm01));
        chiptune?.setEngineLevel(rpm01); // music duck under the engine (§3.8 #3)
        const dir = mw?.director;
        siren?.update(
          !!dir && mode === 'drive' && dir.result === null && dir.heat > 0,
          dir?.nearestDist ?? 999,
          dir?.approachRate ?? 0,
        );
      }

      // S26g3 — traffic bed + honk trigger: the fleet's proximity feeds the
      // shared civvy wash (level = nearest car × crowd, pitch = their
      // average speed); a same-way civvy hard-braking within 18 m earns a
      // horn (cooldown + random gate — a stuck queue never machine-guns).
      if (mode === 'drive' && traffic && trafficBed) {
        const civvies = traffic.civiliansView;
        let nearest = Infinity;
        let near = 0;
        let sumSpeed = 0;
        for (const c of civvies) {
          const ds = c.s - trafficPlayer.arc;
          const dl = c.lateral - trafficPlayer.lateral;
          const d = Math.hypot(ds, dl * 1.4);
          if (d < nearest) nearest = d;
          if (d < 60) { near++; sumSpeed += Math.abs(c.speed); }
        }
        if (saveData.settings.trafficOn) {
          bedUpdates++;
          const level = near > 0
            ? Math.min(1, Math.max(0, 1.15 - nearest / 34)) * Math.min(1, near / 5)
            : 0;
          trafficBed.update(level, near > 0 ? sumSpeed / near / 42 : 0);
        } else {
          trafficBed.update(0, 0); // the toggle silences the wash
        }
        if (saveData.settings.honksOn && honk && audioCtx) {
          honkScan++;
          const now = audioCtx.currentTime;
          if (now >= nextHonkAt && Math.random() < 0.4) {
            for (const c of civvies) {
              if (c.dir !== 1) continue; // same-way only
              const ds = c.s - trafficPlayer.arc;
              if (ds < -4 || ds > 22) continue;      // the next 22 m
              if (Math.abs(c.lateral - trafficPlayer.lateral) > 4.5) continue;
              // Batch 13 (operator: "no honks"): the brake-flash-only gate
              // almost never fired — a civvy has to be actively braking AND
              // in the lane AND inside 18 m. A fast reel-in honks too: when
              // we're reeling a slower civvy at close range, the horn reads
              // as the warning it is. Cooldown tightened a touch to match.
              const closing = trafficPlayer.speed - c.speed > 5;
              if (!c.brake && !closing) continue;
              const level = Math.min(1, Math.max(0.25, 1 - Math.max(0, ds) / 22));
              if (honk.blast(level)) nextHonkAt = now + 2.2 + Math.random() * 3;
              break; // one horn per scan — the fleet's chorus is the bed's job
            }
          }
        }
      }

      ring.update();

      // HUD cluster per mode (edit excluded — S1: no race HUD in the editor)
      if (mode !== 'title' && mode !== 'edit') {
        if (mw) {
          hud.setHeat(mw.result === null ? mw.heat : null);
          hud.setLap(null);
        } else if (qr) {
          if (qr.phase === 'countdown') {
            hud.setCountdown(String(Math.min(3, Math.ceil(qr.countdownLeft))));
          } else if (qr.phase === 'racing' && qr.clock < 0.7) {
            hud.setCountdown('GO');
          } else {
            hud.setCountdown(null);
          }
          hud.setRace(qr.position, activeModeId === 'multiplayer'
            ? Math.max(2, qr.director.racers.length)
            : modeInfo(activeModeId).rivals + 1);
          // Phase 18: lap counter on closed circuits (both lap configs are 2).
          const lap = qr.director.player;
          hud.setLap(qr.director.isLoop && lap
            ? `LAP ${Math.min(lap.lap + 1, 2)}/2` : null);
        } else if (tt && mode === 'drive') {
          hud.setDrag(null);
          hud.setSplit(ttLine(tt));
        } else if (drag && mode === 'drive') {
          hud.setDrag(drag.phase === 'matchOver' ? null : drag.hud);
          hud.setSplit(drag.phase === 'matchOver' ? null : drag.splitText);
        }
      }

      // result transitions
      if (mode === 'drive') {
        if (qr && qr.finished && !resultShown) {
          resultShown = true;
          mode = 'result';
          hud.setCountdown(null);
          if (qr.results) {
            if (champ) {
              const award = champ.award(qr.results, qr.director.racers);
              saveData = patchSave({ championship: { ...champ.save } });
              hud.setSplit(standingsLine(award));
              hud.banner(champ.seasonOver ? 'CHAMPION' : `ROUND ${award.round + 1} DONE`, false);
            } else {
              const you = qr.results.find(r => r.isPlayer);
              hud.banner(you && you.position === 1 ? 'WINNER' : 'FINISH', false);
            }
            hud.showResults(qr.results);
          }
        } else if (mw && mw.result && !resultShown) {
          resultShown = true;
          mode = 'result';
          hud.banner(mw.result === 'escaped' ? 'ESCAPED' : 'BUSTED', mw.result === 'busted');
        } else if (tt && tt.finished && !resultShown) {
          resultShown = true;
          mode = 'result';
          hud.setSplit(null);
          const rec = tt.bestTime !== null && tt.finishTime !== null
            && Math.abs(tt.bestTime - tt.finishTime) < 1e-6;
          hud.banner(rec ? 'NEW RECORD' : 'RUN COMPLETE', false);
        } else if (drag && drag.phase === 'matchOver' && !resultShown) {
          resultShown = true;
          mode = 'result';
          hud.setDrag(null);
          hud.setSplit(null);
          const won = drag.playerWins > drag.aiWins;
          hud.banner(won ? 'WINNER' : 'RIVAL WINS', !won);
          hud.showResults(drag.results.map((r, i) => ({
            position: r.playerWon ? 1 : 2,
            name: `RUN ${i + 1}`,
            isPlayer: true,
            time: r.playerTime,
            gap: 0,
            finished: r.playerTime !== null,
          })));
        }
      }

      // C64 cluster (TDD §3.8 #2): pixel gauges replace the vector ones.
      // Edit excluded (S1): a persisted c64 save must not paint gauges over
      // the editor.
      gauges.setVisible(saveData.c64 && mode !== 'title' && mode !== 'edit');
      if (saveData.c64 && mode !== 'title' && mode !== 'edit') {
        const clock = qr ? qr.clock : tt && mode === 'drive' ? tt.clock : 0;
        gauges.draw({
          speedKmh: Math.round(Math.abs(car.speed) * 3.6),
          position: qr ? `P${qr.position}/${modeInfo(activeModeId).rivals + 1}` : '',
          time: fmtClock(clock),
          heat: mw ? mw.heat : null,
        });
      }

      // Phase 14: mirrored half-res reflection pass before the composer.
      // Runs only where the road under the car is wet — the only surface
      // whose material samples the mirror RT / SSR taps (ice lost the kit in
      // the 2026-12-14 gloss crop: a dry frozen lake must not wear a rain
      // film) — ramped so the wet/dry boundary on the bay fades instead of
      // popping.
      computeReflect();
      const surfHere = spine.surfaceAt(car.renderPos.x, car.renderPos.z, vehicle.sampleIndex).surface;
      // Operator crop 2026-12-14 (wet-road rule): the reflection kit runs ONLY
      // under actual precipitation — city's 'wet' strip is built wet by
      // construction, so the zone-table gate lit the mirror/SSR kit under the
      // clear title sky ("reflection should not be there when it is not
      // raining"). The weather rig's ramped intensity is the rain truth, so
      // the gate follows the shower instead of the zone table.
      const slick = surfHere === 'wet' && weather.rainLevel > 0.01;
      // Phase 17: SSR replaces the mirror pass while active — one reflective
      // source on the ribbon, not two. Res-ladder shed falls SSR back to the
      // exact planar mirror.
      const ssrOn = slick && ssrStrength > 0.001 && !kit.shedActive;
      // Operator 2026-12-14 ("increase reflection when its raining"): the kit
      // used to run at a flat constant whenever it was on; the read now scales
      // with the shower — light rain keeps the tuned 0.45 SSR / 0.75 mirror,
      // a full downpour reaches ~1.2× (still under the 0.55 SSR close-up
      // verdict that read milky, per the phase-17 note).
      // Goal batch 8 (operator: "let the reflection be proportional to the
      // amount of rain"): the affine boost is widened so a light shower keeps
      // a modest film while a downpour reaches a clearly stronger mirror —
      // the read scales with the shower instead of hovering near flat.
      const rainBoost = 0.70 + 0.60 * weather.rainLevel;
      // Street-light road streaks ride the same rain truth (operator: the
      // dry-dusk wash on the edge line).
      setStreetStreakRain(weather.rainLevel);
      const reflectTarget = slick && !ssrOn ? reflectGate * rainBoost : 0;
      reflectStrength += (reflectTarget - reflectStrength) * Math.min(1, frameDt * 3);
      const du = kit.drawSize;
      reflectUniforms.uResolution.value.set(du.x, du.y);
      reflectUniforms.uSsrStrength.value = ssrOn ? ssrStrength * rainBoost : 0;
      kit.setSsrActive(ssrOn);
      if (reflectStrength > 0.001) {
        reflectUniforms.uReflectStrength.value = reflectStrength;
        kit.renderReflection(scene, camera, car.renderPos.y - 0.6, reflectStrength);
      } else if (reflectUniforms.uReflectStrength.value !== 0) {
        reflectUniforms.uReflectStrength.value = 0;
      }
      // Phase 15: depth prepass + AO compute before the composer chain
      // (composite pass reads the AO target mid-chain).
      kit.renderAO(scene, camera);

      hud.update(mode === 'drive' ? car.speed : 0, fps);
      kit.render();

      if (firstFrame) {
        firstFrame = false;
        const el = document.getElementById('loading');
        if (el) {
          el.classList.add('done');
          setTimeout(() => el.remove(), 700);
        }
      }
    },
  );
  loop.start();

  // Expose internals for console poking during tuning weeks. spine/ring are
  // getters: loadTrack reassigns them on a track switch.
  window.__outrun = {
    THREE, RAPIER, scene, camera, kit, car, vehicle, physics, input, lab, KNOBS,
    /** Phase 23: the GLB car bank (traffic/rivals/police templates). */
    get cars() { return getCarBank(); },
    sky, title, get mode() { return mode; }, get police() { return mw?.director ?? null; },
    get paused() { return paused; }, get pauseMenuOpen() { return pauseMenu.open; },
    get race() { return qr; }, get activeMode() { return activeModeId; },
    get traffic() { return traffic; }, get mp() { return mp; },
    /** Phase 24: the title attract fleet (null outside the title). */
    get titleTraffic() { return titleTraffic; },
    /** Edit mode (S1): enter/exit + fleet handle. `editor` is the growing
     *  automation surface (plan §7) — one entry per build step. */
    enterEdit, exitEdit,
    /** Goal batch 4 (sim menu): the edit-session sim rate — paused flag +
     *  speed multiplier (0..2). Reading reflects the Loop's live timeScale. */
    get sim() {
      return { paused: simPaused, speed: simSpeed, timeScale: loop.timeScale };
    },
    /** Pointer diagnostic (operator 2026-12-16): ring + readout, F9 toggles. */
    pointerViz,
    /** M3 (metro soak): dispose EVERY traffic fleet (title attract / drive /
     *  edit) so the handling lab soaks on an EMPTY arena — frozen rival grids
     *  and parked civvies are collision contamination, not ring geometry.
     *  Fleets respawn on the next mode change (runMode / spawnTitleTraffic /
     *  spawnEditTraffic), so this is soak-setup only. Returns how many
     *  fleets were disposed. */
    clearField: (): number => {
      let n = 0;
      if (titleTraffic) { titleTraffic.dispose(); titleTraffic = null; n++; }
      if (traffic) { traffic.dispose(); traffic = null; n++; }
      if (editTraffic) { editTraffic.dispose(); editTraffic = null; n++; }
      return n;
    },
    get editTraffic() { return editTraffic; },
    /** S26 (D16): the main-menu graphics surface — state() reads the LIVE
     *  systems (tier echo, shadow-map resolution, res ladder, every knob);
     *  setTier/setGfx route through the SAME appliers the panel wires
     *  (save + applyTier / applyGlobalGfx), so a test leg drives the real
     *  path. Mode-agnostic: the panel is a title-screen citizen. */
    gfx: {
      state: (): Record<string, number | string | boolean> => ({
        tier: saveData.tier,
        tierId,
        shadowRes: sky.sun.shadow.mapSize.width,
        resScale: kit.resScale,
        exposure: kit.renderer.toneMappingExposure,
        bloomStrength: kit.bloomStrength,
        ssr: ssrStrength,
        haze: kit.hazeStrength,
        ao: kit.aoOn,
        aoScale: kit.aoScaleNow,
        flare: kit.flareOn,
        // Goal batch 10: the shadow triad — the frustum half-extent (the
        // knob's value; setShadowRange takes ±metres), the map size (already
        // above as shadowRes), and the PCF radius.
        shadowRange: (sky.sun.shadow.camera.right - sky.sun.shadow.camera.left) / 2,
        shadowSoft: sky.sun.shadow.radius,
      }),
      setTier: (t: TierPref): void => {
        saveData = patchSave({ tier: t });
        applyTier(t);
      },
      setGfx: <K extends keyof GfxSave>(k: K, v: GfxSave[K]): void => {
        saveData = patchSave({
          settings: { ...saveData.settings, gfx: { ...saveData.settings.gfx, [k]: v } },
        });
        applyGlobalGfx();
      },
      /** Goal batch 10: the ROAD MATERIAL knobs over the same save path the
       *  panel wires (the frame loop drives the shader uniform + bump, so a
       *  commit needs no explicit push — same as setRoadMat above). */
      setRoadMat: <K extends keyof RoadMatSave>(k: K, v: RoadMatSave[K]): void => {
        saveData = patchSave({
          settings: { ...saveData.settings, roadMat: { ...saveData.settings.roadMat, [k]: v } },
        });
      },
      /** Goal batch 12: the ocean mood grade — the shared material's live
       *  horizon/zenith/deep + sun direction. Proves applyMood's
       *  setOceanMood call lands (the palette used to pin sunset forever). */
      ocean: (): { horizon: string; zenith: string; deep: string; sunDir: number[] } =>
        oceanMoodReadout(),
    },
    editor: {
      enter: (): void => { enterEdit(); },
      exit: (): void => { exitEdit(); },
      /** S2 (plan §7): camera pose round-trips + control mode. */
      setCamPose: (pos: [number, number, number], yawDeg: number, pitchDeg: number): void => {
        editorCam.setPose(pos, yawDeg, pitchDeg);
      },
      getCamPose: (): { pos: [number, number, number]; yaw: number; pitch: number } => editorCam.getPose(),
      get controlMode(): EditorControlMode { return editorCam.controlMode; },
      set controlMode(v: EditorControlMode) { editorCam.controlMode = v; },
      /** S2 review finding 1: proves the edit listeners detached on exit. */
      get attached(): boolean { return editorCam.attached; },
      /** S4 (plan §7): map document session. saveDoc THROWS on a duplicate
       *  name (§3.12 — the panel catches and shows the message in S11). */
      saveDoc: (): string => saveDocCore(),
      loadDoc: (json: string): { ok: boolean; error?: string } => loadDocJson(json),
      /** S11 (§3.4): the flat starter as the session doc (+ registration). */
      newMap: (): void => { newMapDoc(); },
      /** S4 test hook (additive, §7-adjacent): the §3.4 starter factory,
       *  serialised — headless-reachable; S11's New path reuses it. */
      starterDoc: (name: string): string => serialize(starterMapDoc(name)),
      /** S5 (plan §7): the placeable-item catalog — plain descriptors only. */
      catalog: (): { id: string; category: string; label: string }[] =>
        itemCatalog.entries().map(({ id, category, label }) => ({ id, category, label })),
      /** S6 (plan §7 + ledger): the placed-item layer. Strict id semantics —
       *  addItem/transformItem/removeItem/select throw on unknown ids. */
      addItem: (catalogId: string, pos: [number, number, number]): string =>
        itemLayer.add(catalogId, pos).id,
      transformItem: (id: string, patch: {
        position?: [number, number, number]; rotation?: [number, number, number];
        scale?: [number, number, number]; normal?: ItemNormal; snapTerrain?: boolean;
        collider?: boolean; // S13 (D4): physics-body override
      }): void => { itemLayer.transform(id, patch); },
      removeItem: (id: string): void => { itemLayer.remove(id); },
      getItems: (): ItemRecord[] => itemLayer.getItems(),
      /** S15 (D5): the dressing override layer — read-only census/keys/
       *  positions/hash + delta writes on the session doc. Writes rewrite the
       *  live instance matrices at once; streamed-in chunks re-apply on build. */
      dressingCensus: (): { total: number } => ({ total: dressingCensus() }),
      dressingKeys: (): string[] => dressingKeys(),
      dressingPosition: (key: string): [number, number, number] | null => dressingPosition(key),
      dressingPositionHash: (): string => dressingPositionHash(),
      removeDressing: (key: string): void => { writeDressingRemove(key); },
      restoreDressing: (key: string): void => { writeDressingRestore(key); },
      moveDressing: (key: string, pos: [number, number, number]): void => { writeDressingMove(key, pos); },
      /** S16 (D5/D12): dressing selection + wheel-rotate readout. */
      selectDressing: (key: string | null): void => { itemLayer.selectDressing(key); },
      selectedDressingKey: (): string | null => itemLayer.getSelectedDressing(),
      dressingRotY: (key: string): number | null => dressingRotY(key),
      /** S16 (D12): the doc's rotY override for a key (rad, 0 when unset) —
       *  the exact per-notch wheel-rotate readout for headless tests. */
      dressingRotOverride: (key: string): number => {
        const mv = editDoc?.dressingEdits.moved.find((m) => m.key === key);
        return mv?.rotY ?? 0;
      },
      /** S17 (D1/D2): terrain v2 — model, knobs, presets + the world probe.
       *  Edit-mode reads route through the session doc (the world mirrors
       *  it); the probe projects each point onto the nearest spine sample
       *  and samples the active model's height field. */
      terrainMode: (): TerrainMode =>
        (mode === 'edit' && editDoc) ? editDoc.terrain.mode : getTerrainModel().mode,
      setTerrainMode: (m: TerrainMode): void => { applyTerrainMode(m); },
      terrainKnobs: (): FieldKnobs => normalizeKnobs(
        (mode === 'edit' && editDoc) ? editDoc.terrain.knobs : getTerrainModel().knobs,
      ),
      terrainKnobRange: (): Record<keyof FieldKnobs, [number, number]> => ({ ...KNOB_RANGE }),
      setTerrainKnobs: (patch: Partial<FieldKnobs>): void => { applyTerrainKnobs(patch); },
      applyTerrainPreset: (name: string): void => { applyTerrainPreset(name); },
      terrainHeights: (pts: [number, number][]): number[] => terrainHeightsAt(pts),
      /** S24 (D13): terrain texture layers — the doc list (copies), the
        *  mutation trio (add returns the new index, -1 when refused), and
        *  the ground catalogue the picker offers. */
      textureLayers: (): TextureLayer[] =>
        (mode === 'edit' && editDoc) ? editDoc.textureLayers?.map((l) => ({ ...l })) ?? [] : [],
      addTextureLayer: (raw: Partial<TextureLayer>): number => applyAddTextureLayer(raw),
      setTextureLayer: (i: number, patch: Partial<TextureLayer>): void => {
        applySetTextureLayer(i, patch);
      },
      removeTextureLayer: (i: number): void => { applyRemoveTextureLayer(i); },
      textureCatalog: () => groundTextureCatalog(),
      /** S25 leg-11 readout: has an entry's albedo/normal/rough settled? */
      texMapLoaded: (id: string) => layerMapsLoaded(id),
      /** Drift guard readout: the LIVE shared-uniform layer count. Every doc
        *  mutation AND swap path (load/enter/exit/select/revert/new) re-mirrors
        *  it, so this must always equal textureLayers().length in edit. */
      texUniformCount: (): number => layerUniforms.count.value,
      /** S26 (D14): road texture layers — the doc list (copies), the mutation
        *  trio (add returns the new index, -1 when refused), the catalogue,
        *  and the shared-uniform readouts (drift guard + wiring legs). */
      roadLayers: (): RoadLayer[] =>
        (mode === 'edit' && editDoc) ? editDoc.roadLayers?.map((l) => ({ ...l })) ?? [] : [],
      addRoadLayer: (raw: Partial<RoadLayer>): number => applyAddRoadLayer(raw),
      setRoadLayer: (i: number, patch: Partial<RoadLayer>): void => {
        applySetRoadLayer(i, patch);
      },
      removeRoadLayer: (i: number): void => { applyRemoveRoadLayer(i); },
      /** Goal batch 11: the base-strip record — readout + the pinned-row
       *  applier the ROAD TEXTURES panel wires (null outside edit). */
      roadBase: (): RoadBase | null =>
        (mode === 'edit' && editDoc) ? { ...(editDoc.roadBase ?? ROAD_BASE_DEFAULT) } : null,
      setRoadBase: (patch: Partial<RoadBase>): void => { applySetRoadBase(patch); },
      roadCatalog: () => roadCatalog(),
      /** S26: has a catalogue entry's albedo (+ packed NR) settled? */
      roadMapLoaded: (id: string) => roadLayerMapsLoaded(id),
      /** Drift guard readout: the LIVE road-layer uniform count (mirrors on
        *  every doc mutation AND swap path — same contract as texUniformCount). */
      roadUniformCount: (): number => roadLayerUniforms.count.value,
      /** The full road-layer uniform readout: per-layer a/b/c vec4s (a:
        *  opacity, sLow, sHigh, variation — b: blend, mask mode, nflip, 0 —
        *  c: maskScale, maskOpacity, texture-scale, 0) + the spine scale
        *  (sPerV = metres of arc per ribbon-v unit, width, tileM). */
      roadUniforms: () => ({
        count: roadLayerUniforms.count.value,
        a: roadLayerUniforms.a.value.map((v) => v.toArray()),
        b: roadLayerUniforms.b.value.map((v) => v.toArray()),
        c: roadLayerUniforms.c.value.map((v) => v.toArray()),
        sPerV: roadLayerUniforms.sPerV.value,
        width: roadLayerUniforms.width.value,
        tileM: roadLayerUniforms.tileM.value,
        // Goal batch 11: the base-strip knobs' live holder values.
        baseScale: roadLayerUniforms.baseScale.value,
        baseRough: roadLayerUniforms.baseRough.value,
        baseRelief: roadLayerUniforms.baseRelief.value,
      }),
      /** Goal batch 10: the material-knob readout — the live uniform vec4
        *  (gloss dry · gloss wet · diffuse dry · diffuse wet) + the weather
        *  vec2 the dry→wet blend rides. */
      roadMaterial: () => ({
        mat: roadLayerUniforms.mat.value.toArray(),
        wx: roadLayerUniforms.wx.value.toArray(),
      }),
      /** Goal batch 6: the scenery style bands — the doc list (copies), the
       *  mutation trio (the appliers the STYLES panel wires — every commit
       *  rebuilds the world), and the world-state readout (dominant style +
       *  dressing family + blended vegetation mix at a spine fraction). */
      sceneryStyles: (): SceneryStyleBand[] =>
        (mode === 'edit' && editDoc) ? editDoc.sceneryStyles?.map((b) => ({ ...b })) ?? [] : [],
      addSceneryStyle: (raw?: Partial<SceneryStyleBand>): void => { applyAddSceneryStyle(raw); },
      setSceneryStyle: (i: number, patch: Record<string, string | number | boolean>): void => {
        for (const [k, v] of Object.entries(patch)) applySetSceneryStyle(i, k, v);
      },
      removeSceneryStyle: (i: number): void => { applyRemoveSceneryStyle(i); },
      /** The world state at spine fraction t (0..1) + elevation (terrain
       *  metres at the track centre — the band's slice axis): the dominant
       *  style, its dressing family, the vegetation mix the spawner sees
       *  there (base zone params, style-blended when a band covers the
       *  point), and the centre terrain height at t (seed for slice tests). */
      sceneryAt: (t: number, elev: number): {
        style: string | null; family: string; elevAt: number;
        veg: { grass: number; bush: number; conifer: number; broadleaf: number; rock: number };
      } => {
        const n = spine.samples.length;
        const sm = spine.samples[Math.min(n - 1, Math.max(0, Math.round(t * (n - 1))))];
        const elevAt = heightAt(sm.x, sm.z, spine.def, 0, sm.bank, sm.elev);
        const base = zoneMixAt(spine.def.id, t);
        const blended = sceneryVegOverlay ? sceneryVegOverlay(t, elev, base) : base;
        return {
          style: sceneryStyleAt(sceneryBands, t, elev, spine.length),
          family: propFamilyAt(sceneryBands, t, elev, spine.length),
          elevAt,
          veg: { ...blended.vegMix },
        };
      },
      /** Goal batch 6: the mirrored band list the LIVE chunks dispatch on
       *  (drift guard — equals sceneryStyles().length in edit). */
      sceneryMirrorCount: (): number => sceneryBands.length,
      /** The S24 diffuse probe: the display-referred pixel at a world point
        *  (the rig re-aims, hides occluders, renders + reads back, restores).
        *  Plural: a batch of points, one readback rig pass each. */
      terrainPixelProbe: (xz: [number, number]): { r: number; g: number; b: number } =>
        probeTerrainPixel(xz[0], xz[1]),
      terrainPixelProbes: (pts: [number, number][]): { r: number; g: number; b: number }[] =>
        pts.map(([x, z]) => probeTerrainPixel(x, z)),
      /** S18 (D2): the heightmap sculpt brush — field mode only. The headless
       *  paint hook writes the grid + re-encodes the doc's PNG dataURL; the
       *  arm state gates the mouse stroke (TERRAIN checkbox + right-click). */
      sculptEnabled: (): boolean => sculptActive(),
      sculptArmed: (): boolean => sculptInput.armed,
      setSculptArmed: (on: boolean): void => { setSculptArmed(on); },
      sculptPaint: (
        x: number, z: number, radius: number, strength: number, m: SculptMode,
      ): void => { sculptApply(x, z, radius, strength, m); },
      sculptDataUrl: (): string | undefined =>
        (mode === 'edit' && editDoc) ? editDoc.terrain.sculpt : undefined,
      /** S19 (D3): road-to-ground — the gap knob + the road-geometry hash
       *  (gap 0 must leave it untouched) + the viaduct census / clearance. */
      groundGap: (): number => (mode === 'edit' && editDoc)
        ? (editDoc.terrain.groundGap ?? 0) : getViaductGap(),
      setGroundGap: (g: number): void => { applyGroundGap(g); },
      /** Goal batch 7: the LIVE road lift — the gap the road frame (ribbon,
       *  rails, viaduct deck, vehicle seatings) rides above the natural
       *  terrain. The probe's lift witness (the terrain itself is
       *  gap-invariant: terrainHeights holds at every gap). */
      roadLift: (): number => getViaductGap(),
      /** The ribbon cross-section as pushFrame builds it (banked side, 0.02
       *  offset, elev) over every sample — a pure function of def + spine,
       *  so a gap-0 rebuild reproduces it bit-for-bit (the inert leg). */
      roadGeometryHash: (): string => {
        let h = 0x811c9dc5;
        const mix = (v: number): void => {
          const i = Math.round(v * 1000); // mm grain
          for (let b = 0; b < 4; b++) {
            h ^= (i >>> (b * 8)) & 0xff;
            h = Math.imul(h, 0x01000193);
          }
        };
        const s = spine.samples;
        const half = spine.def.roadWidth / 2;
        for (let i = 0; i < s.length; i++) {
          const cb = Math.cos(s[i].bank), sb = Math.sin(s[i].bank);
          mix(s[i].x + s[i].sx * cb * half);
          mix(sb * half + s[i].elev + 0.02);
          mix(s[i].z + s[i].sz * cb * half);
          mix(s[i].x - s[i].sx * cb * half);
          mix(-sb * half + s[i].elev + 0.02);
          mix(s[i].z - s[i].sz * cb * half);
        }
        return (h >>> 0).toString(16).padStart(8, '0');
      },
      pillarCensus: (): ViaductCensus => viaductCensus(),
      /** S26: the live viaduct options + a writer for the headless tests. */
      viaductOpts: () => ({ ...getViaductOptions() }),
      setViaductOpts: (p: {
        style?: ViaductDeckStyle; pillar?: PillarStyle; spacing?: number;
      }): void => {
        applyViaductPatch({
          viaductStyle: p.style, pillarStyle: p.pillar, pillarSpacing: p.spacing,
        });
      },
      /** Min deck-underside over terrain along the spine (step 4). Goal
       *  batch 7: the deck rides the LIFTED road frame (+ gap) over NATURAL
       *  terrain, so the clearance grows with the gap by construction;
       *  buried spans still census (always-generate). */
      deckClearance: (): number => {
        let min = Infinity;
        const s = spine.samples;
        for (let i = 0; i < s.length; i += 4) {
          const sm = s[i];
          const deckBottom = sm.elev + getViaductGap() - DECK_TOP_OFFSET - DECK_THICKNESS;
          const g = getTerrainModel().mode === 'field'
            ? fieldTerrainHeight(sm.x, sm.z, spine.def, 0, sm.bank, sm.elev)
            : heightAt(sm.x, sm.z, spine.def, 0, sm.bank, sm.elev);
          min = Math.min(min, deckBottom - g);
        }
        return min;
      },
      /** S20 (D7): the road generator — knobs, commit, presets + the spine
       *  readouts the test contracts (probe / hash / stats / ribbon width). */
      generatorKnobs: (): GeneratorKnobs => ({ ...genKnobs }),
      setGeneratorKnobs: (patch: Partial<GeneratorKnobs>): void => {
        applyGeneratorKnobs(patch);
      },
      generateRoad: (): void => { applyGeneratorKnobs({}); },
      applyGeneratorPreset: (name: string): void => { applyGeneratorPreset(name); },
      generatorProbe: () => {
        const s = spine.samples;
        const a = s[0], b = s[s.length - 1];
        return {
          closed: spine.def.closed,
          seamDelta: Math.hypot(a.x - b.x, a.z - b.z),
          uniqueCount: spine.uniqueCount,
          samples: s.length,
        };
      },
      ribbonWidth: (): number => spine.def.roadWidth,
      curvatureStats: (): { variance: number } =>
        ({ variance: curvatureVariance(spine.samples, spine.uniqueCount) }),
      elevationStats: (): { maxAbs: number; crests: number; rise: number } =>
        elevationStatsOf(spine.samples, spine.uniqueCount),
      spineHash: (): string => spineHash(spine.samples, spine.uniqueCount),
      /** S21 (D7): node editor + kit placement. nodePosition carries the
       *  handle height (nearest-sample elev); spineProbe reports the shift
       *  against the PREVIOUS probe call (the drag leg's witness). */
      nodeCount: (): number => (mode === 'edit' && editDoc) ? editDoc.track.points.length : 0,
      nodePosition: (i: number): [number, number, number] => {
        const p = (editDoc?.track.points ?? [])[i];
        return p ? [p[0], nodeYOf(p[0], p[1]), p[1]] : [0, 0, 0];
      },
      /** Goal batch 12: the ACTUAL handle mesh positions — the track-switch
       *  reset witness (must equal nodePosition(i) over the current doc). */
      handlePositions: (): [number, number, number][] => nodeEditor.positions(),
      moveNode: (i: number, x: number, z: number): void => {
        if (!editDoc || mode !== 'edit') return;
        const pts = editDoc.track.points;
        if (i < 0 || i >= pts.length) return;
        pts[i] = [x, z];
        applyTrackPoints();
      },
      /** Goal batch 7: the per-point Y offsets — a doc copy (null when the
       *  list is absent) + a writer that re-splines once (the headless leg's
       *  path; the UI path is the node editor's ctrl+drag). */
      pointElevs: (): number[] | null =>
        (editDoc?.track.elevs ? [...editDoc.track.elevs] : null),
      setPointElev: (i: number, y: number): void => {
        if (!editDoc || mode !== 'edit') return;
        const n = editDoc.track.points.length;
        if (i < 0 || i >= n) return;
        const elevs = editDoc.track.elevs ?? (editDoc.track.elevs = new Array(n).fill(0));
        elevs[i] = y;
        applyTrackPoints();
      },
      snapNodeY: (i: number): number => {
        if (!editDoc || mode !== 'edit') return 0;
        const p = editDoc.track.points[i];
        if (!p) return 0;
        return terrainHeightsAt([[p[0], p[1]]])[0];
      },
      spineProbe: () => {
        const s = spine.samples;
        const cur = s.map((sm) => ({ x: sm.x, z: sm.z }));
        let sampleShift = 0;
        if (lastSpineProbe) {
          const n = Math.min(lastSpineProbe.length, cur.length);
          for (let i = 0; i < n; i++) {
            sampleShift = Math.max(sampleShift,
              Math.hypot(cur[i].x - lastSpineProbe[i].x, cur[i].z - lastSpineProbe[i].z));
          }
        }
        lastSpineProbe = cur;
        const a = s[0], b = s[s.length - 1];
        return {
          closed: spine.def.closed,
          seamDelta: Math.hypot(a.x - b.x, a.z - b.z),
          uniqueCount: spine.uniqueCount,
          samples: s.length,
          sampleShift,
        };
      },
      setLoop: (on: boolean): void => { applyLoop(on); },
      mergeEndpoints: (): void => { applyLoop(true); },
      smoothNodes: (): void => { smoothNodes(); },
      enterKitPlacement: (): void => {
        kitPlaceVisible(true);
        nodeEditor.enabled = false;
        nodeEditor.root.visible = false; // the chain is the interaction: hides the handles
      },
      exitKitPlacement: (): void => {
        kitPlaceVisible(false);
        nodeEditor.enabled = mode === 'edit';
        syncHandleVis(); // S26h (H2): the handles re-gate (edit ∧ ribbon state)
      },
      kitPlace: (kind: 'straight' | 'corner', k?: number): boolean => {
        const ok = kitPlaceChain(kind, k ?? 0);
        if (ok) {
          // Sit the chain on the ground: the pieces stage at y=0 in kit-place
          // space, so lift the root to the terrain height at the staging
          // point (the world origin for v1) — otherwise the chain buries
          // itself on any map whose ground is not at y=0.
          kitPlaceRoot().position.y = terrainHeightsAt([[0, 0]])[0];
        }
        return ok;
      },
      kitPlaceProbe: () => kitPlaceProbe(),
      select: (id: string | null): void => { itemLayer.select(id); },
      getSelected: (): string | null => itemLayer.selected,
      cloneSelected: (): ItemRecord | null => {
        // §3.10 + S7: two distinct failure hints — no selection vs no space.
        if (!itemLayer.selected) { editPanels.showHint('Select an item to clone'); return null; }
        const rec = itemLayer.cloneSelected();
        if (!rec) editPanels.showHint('No space found near the selection');
        return rec;
      },
      /** S7 (ledger): the §3.9 sampler against an explicit near-record. */
      autoPlaceNear: (catalogId: string, nearId: string): string | null => {
        const near = itemLayer.getRecord(nearId);
        if (!near) throw new Error(`unknown item: ${nearId}`);
        const rec = itemLayer.autoPlaceNear(near, catalogId);
        return rec ? rec.id : null;
      },
      /** S7 (ledger): seated height + slope magnitude at (x, z). */
      terrainProbe: (x: number, z: number): { height: number; slope: number } =>
        itemLayer.probe(x, z),
      /** S13 (D4): live item-body count + a downward ray at (x, z) filtered
       *  to item bodies — terrain/road never answer, so a hit unambiguously
       *  means "an item body sits under this spot". */
      colliderCount: (): number => itemLayer.colliderCount,
      colliderProbe: (x: number, z: number): { hit: boolean; toi: number } =>
        itemLayer.probeCollider(x, z),
      moveSelected: (pos?: [number, number]): boolean => {
        const ok = itemLayer.moveSelected(pos);
        if (!ok) editPanels.showHint('Select an item to move');
        return ok;
      },
      commitMove: (): void => { itemLayer.commitMove(); },
      cancelMove: (): void => { itemLayer.cancelMove(); },
      getGhostState: (): 'idle' | 'moving' => itemLayer.ghostState,
      /** Manual-placement arm state (§3.9): the catalog id a canvas click
       *  would place, null when idle/moving. Test hook (real-mouse probe). */
      placing: (): string | null => itemLayer.placing,
      /** S8 (§3.13): fleet show/hide + the owned-mesh census probe. */
      setTrafficVisible: (v: boolean): void => { editTraffic?.setVisible(v); },
      trafficMeshProbe: (): { total: number; visible: number; headPoolOn: boolean } =>
        editTraffic
          ? editTraffic.meshProbe()
          : { total: 0, visible: 0, headPoolOn: false },
      /** S8 (ledger `trafficProbe()`): fleet size + §3.14 type groups. */
      trafficProbe: (): { civilianCount: number; groups: string[] } =>
        editTraffic
          ? { civilianCount: editTraffic.civilianCount, groups: editTraffic.debugGroups() }
          : { civilianCount: 0, groups: [] },
      /** Goal batch 10: the head-pool placement audit — per-civvy pool
       *  centre/rim offsets along the chassis forward + the rim-to-nose gap
       *  (negative = the pool rides over the bodywork). Live fleet first
       *  (race → edit → title), −1 rows when no fleet carries pools. */
      poolPlacement: (): {
        i: number; variant: string; dir: 1 | -1; fwd: number; rim: number; gap: number;
      }[] => {
        const f = traffic ?? editTraffic ?? titleTraffic;
        return f ? f.poolPlacementProbe() : [];
      },
      /** Goal batch 10: the rival-field mirror of poolPlacement — the
       *  head-pool audit over the live race fleet (null outside a race or
       *  for fleets without the probe). */
      rivalPoolPlacement: () => qr?.rivalPoolPlacement ?? null,
      /** Goal batch 10: the cruiser nose-light rig census (null outside a
       *  Most Wanted run). */
      policeLights: () => mw?.policeLights ?? null,
      /** S26 (D15): per-model chassis fit — every bank unit's visual XZ
       *  half-extents vs the derived collider shape (the 0.15 m coverage
       *  band of the plan), plus the default shape the hero rides. */
      chassisFitProbe: (): {
        defaultShape: ChassisShape;
        rows: {
          name: string; visHalfX: number; visHalfZ: number;
          halfX: number; halfZ: number;
          cabHalfX: number; cabHalfZ: number; cabZ: number;
        }[];
      } => {
        const bank = getCarBank();
        const rows: {
          name: string; visHalfX: number; visHalfZ: number;
          halfX: number; halfZ: number;
          cabHalfX: number; cabHalfZ: number; cabZ: number;
        }[] = [];
        const add = (name: string, u: CarUnit | null | undefined): void => {
          if (!u) return;
          const e = unitExtents(u);
          rows.push({ name, visHalfX: e.halfX, visHalfZ: e.halfZ, ...chassisShapeFor(e.halfX, e.halfZ) });
        };
        bank?.traffic.forEach((u, i) => add(u.name ?? `traffic[${i}]`, u));
        bank?.rivals.forEach((u, i) => add(u.name ?? `rival[${i}]`, u));
        add('police', bank?.police);
        return { defaultShape: DEFAULT_CHASSIS_SHAPE, rows };
      },
      /** Goal batch 10 spike: the lamp-mark census — which bank units mark
       *  their head/tail lamps (lens tag or optics/headlight/taillight
       *  material name) and the INFERRED lamp positions for the ones that
       *  mark none. Pure data for the eval write-up. */
      lampSpike: (): { census: LampCensusRow[] } => ({ census: lampCensus() }),
      /** Goal batch 10 spike: the front-view contact sheet — every bank car
       *  in a row, white spheres on the inferred lamp spots of the unmarked
       *  units, rendered offscreen to a JPEG data URL. Diagnostic only (a
       *  detached scene — it never rides the live world). */
      lampSheet: (): string => renderSheetToDataURL(kit.renderer, buildLampSheet()),
      /** S26 (D15): a bare test chassis with an explicit shape (the wall rig
       *  in tools/test-chassis-fit.mjs); undefined shape = hero default. */
      makeChassis: (shape?: ChassisShape): RapierVehicle =>
        new RapierVehicle(physics, spine, shape),
      /** M3 (metro soak): worst AI lateral offset over the LIVE fleet (drive
       *  fleet during a race, edit fleet in the editor); −1 when no fleet. */
      trafficLateralMax: (): number =>
        (editTraffic ?? traffic)?.maxLateralAbs() ?? -1,
      /** S8 (§3.15): freeDrive seat at (x, z) — the click path's twin. Twin
       *  semantics included: always seats + shows the car + snaps the chase
       *  cam, so a test caller outside freeDrive inherits that behaviour
       *  (S8 review NIT 2 — documented, not guarded: no non-test caller). */
      driveTo: (x: number, z: number): void => { driveTo(x, z); },
      /** S23 (D11): the applied mood id — lastMood mirrors every applyMood
       *  (title/race moods included; the editor's default rides enterEdit). */
      mood: (): MoodId => lastMood,
      /** S22 (D9): the visibility registry — ids/labels + root state. The
       *  sky layer's roots are the dome AND the addon mesh; the mood owns
       *  which one renders, so a layer reads visible when ANY root is
       *  (and vacuously when the track never spawned the layer — e.g.
       *  kit-roads on CITY). */
      getLayers: () => VIEW_LAYERS.map((def) => {
        const roots = layerRoots(scene, def.id);
        return {
          id: def.id, label: def.label,
          visible: roots.length === 0 || roots.some((r) => r.visible),
        };
      }),
      /** S22 (D9): toggle one layer; false = unknown id. S26h (H2/H3): the
       *  hook rides the same path as the UI (registry + handle gate + panel
       *  sync) — one toggle semantics everywhere. */
      setLayer: (id: string, on: boolean): boolean => {
        if (!VIEW_LAYERS.some((d) => d.id === id)) return false;
        applyViewLayer(id, on);
        syncEditPanels();
        return true;
      },
      /** S26h (H3): the derived visibility-mode + the state snapshot. */
      viewMode: (): string => viewModeOf(layerStates()),
      /** S26h (H3): the session traffic flag (VIEW checkbox ↔ edit fleet). */
      trafficVisible: (): boolean => editTrafficVisible,
      /** S22 (D9): per-layer effective mesh census (test ledger). */
      layerCensus: () => layerCensus(scene),
      /** S22 (D10): view-range scale + the three scaled readouts. */
      setViewRange: (s: number): void => {
        viewScale = THREE.MathUtils.clamp(s, 1, 4);
        applyViewRange();
      },
      viewRange: () => ({
        scale: viewScale,
        camFar: camera.far,
        fogFar: scene.fog && 'far' in scene.fog ? scene.fog.far : -1,
        ringChunks: ring.activeCount,
      }),
      /** S8 (§3.16): session-only previews — mood + weather never touch
       *  editDoc (saveDoc round-trips stay byte-stable). */
      setMood: (id: string): void => {
        if (!(id in MOODS)) return;
        // S23 (D11): the pick is remembered in-session — re-entering edit
        // restores it instead of forcing the neutral default again.
        editorMoodChoice = id as MoodId;
        applyMood(id as MoodId);
        syncEditPanels(); // S26h (H3): the dropdown follows a hook-driven pick
      },
      setWeatherPreview: (mode: string, intensity: number): void => {
        const m = mode === 'rain' || mode === 'snow' ? mode : 'none';
        // Intensity clamped like the mode (S8 review NIT 3): the DOM slider
        // is already 0..1, but the hook must not pass a raw value through.
        weather.setWeather(m, m === 'none' ? 0 : THREE.MathUtils.clamp(intensity, 0, 1));
      },
      /** S9 (§3.12/§3.19): the graphics block — defaults-merged view in,
       *  patch applied live + stored into editDoc.graphics. */
      getGraphics: (): Record<string, number | boolean> => graphicsView(),
      setGraphics: (patch: Record<string, number | boolean>): void => {
        applyGraphics(patch);
        syncMapNow(); // panel sliders follow programmatic patches
      },
      /** S9 (§3.13/§3.14): map settings — traffic knobs rebuild the fleet
       *  (300 ms debounce); modes/weather validate + store (S10 consumes). */
      setMapSettings: (patch: {
        traffic?: {
          enabled?: boolean; density?: number; variation?: number;
          types?: VehicleType[];
        };
        modes?: string[];
        weather?: string[];
      }): void => {
        applyMapSettings(patch);
        syncMapNow();
      },
      /** S27 (D16): the read twin of setMapSettings — the session doc's
        *  mapSettings block. The panel-restructure contract confirms a
        *  section's control wrote the doc (sections are views over one doc). */
      get mapSettings() {
        const ms = editDoc?.mapSettings;
        return {
          traffic: {
            enabled: ms?.traffic.enabled ?? false,
            density: ms?.traffic.density ?? 1,
            variation: ms?.traffic.variation ?? 1,
            types: [...(ms?.traffic.types ?? [])],
          },
          modes: [...(ms?.modes ?? [])],
          weather: [...(ms?.weather ?? [])],
        };
      },
      /** D8 (hybrid spline↔modular): the doc's placed kit pieces (copies). */
      kitPieces: (): KitPiece[] => (editDoc?.kitPieces ?? []).map((p) => ({ ...p })),
      /** Operator 2026-12-17: the world-pick router's state — the active kit
       *  piece index (-1 = none) plus the road/terrain flags. The click tests
       *  assert picks with it; the TRACK readout mirrors the kit index. */
      worldSel: (): { kit: number; road: boolean; terrain: boolean } => ({
        kit: selectedKit, road: selectedRoad, terrain: selectedTerrain,
      }),
      /** D8 (hybrid): place a modular kit piece — the TRACK panel row and
        *  this hook share the single applier (applyAddKitPiece). */
      addKitPiece: (
        kind: 'straight' | 'corner', k: number, x: number, z: number, yawDeg: number,
      ): number => applyAddKitPiece(kind, k, x, z, yawDeg),
      /** D8 (procedural crossings): the doc's crosses (copies). */
      crossings: (): Crossing[] => (editDoc?.crossings ?? []).map((c) => ({ ...c })),
      /** D8 (procedural crossings): run the snap-to-edge solver — the same
        *  applier the TRACK panel's Auto-cross button routes through. */
      autoCross: (): number => applyAutoCross(),
      /** S9 (§3.4): terrain-editor-lite knobs — clone the live def, patch,
       *  rebuild the world (the edit-fleet respawn rides rebuildWorld). */
      setTrackPatch: (patch: {
        terrainAmp?: number; elevAmp?: number; bankK?: number; maxBank?: number;
        terrainHalfWidth?: number; seed?: number; spawnIndex?: number;
      }): void => { applyTrackPatch(patch); },
      /** S9 (§3.12): meta strings — slug re-derivation lands with S10/S11. */
      setMeta: (patch: { name?: string; title?: string; subtitle?: string }): void => {
        applyMeta(patch);
      },
      /** S10 (§3.12): the registered custom map ids (this session). */
      registeredIds: (): string[] => Object.keys(registeredDocs),
      /** S10 (§3.5 / review finding 1): the map dropdown's list + selection. */
      mapIds: (): string[] => allMapIds(),
      selectMap: (id: string): boolean => selectMap(id),
    },
    get mw() { return mw; },
    get tt() { return tt; }, get drag() { return drag; }, get weather() { return weather; },
    get spine() { return spine; }, get ring() { return ring; },
    get champ() { return champ; }, get save() { return saveData; },
    get c64() { return saveData.c64; }, createCRTPass,
    get tier() { return tierId; }, get resScale() { return kit.resScale; },
    /** Week 11 settings contract: patch the meta-save, apply mix + accessibility. */
    setSettings(patch: Partial<SettingsSave>): void {
      saveData = patchSave({ settings: { ...saveData.settings, ...patch } });
      applyAudioSettings();
      applyAccessibility();
      vehicle.setHandling(saveData.settings.handling);
      // S26g1: the music-bed gate rides the same contract.
      if (patch.musicOn !== undefined) applyMusicGate();
      // S26g3: the ambience rows ride the same contract.
      if (patch.ambience !== undefined || patch.ambienceLevel !== undefined) applyAmbience();
      // CAR row batch (pause-menu parity — S26g2: the mount swap re-voices
      // the engine synth too).
      if (patch.car !== undefined) {
        car.setCar(patch.car); title.setCarIndex(patch.car); applyEngineProfile();
      }
      // S26d: the reflection row rides the same contract (pause-menu parity).
      if (patch.reflections !== undefined) {
        setCarReflectionVariant(saveData.settings.reflections);
        if (probeWanted()) reflectProbe?.invalidate();
      }
    },
    /** S26g1: the music-bed surface — state() reads the LIVE chiptune
     *  scheduler (running/song/variant/step/behind); musicDebug().starve()
     *  pushes the scheduler clock into the past so step34 can prove the
     *  resync guard drops the backlog instead of bursting it (the old
     *  machine-gun "very high speed" bug). */
    musicState: () => {
      const st = chiptune?.debugState();
      return {
        running: st?.running ?? false,
        musicOn: saveData.settings.musicOn,
        song: saveData.settings.song,
        variant: st?.variant ?? 'synthwave',
        steps: st?.steps ?? 0,
        behind: +(st?.behind ?? 0).toFixed(4),
        starved: st?.starved ?? false, // S26i: the throttled-tab pause state
      };
    },
    musicDebug: () => ({
      starve: (sec: number): void => { chiptune?.debugStarve(sec); },
    }),
    /** S26g2: the effects surface — the six-voice registry, the live synth's
     *  applied profile (id + sweep constants), and the hero's current pick
     *  (the mapping, while the graph is still unbuilt). */
    effectsFx: () => ({
      profiles: Object.keys(ENGINE_PROFILES),
      synth: engine ? engine.debugProfile() : null,
      heroProfile: engine
        ? engine.debugProfile().id
        : heroProfileId(saveData.settings.car),
      // S26g3: the traffic bed / honks / ambience surface.
      honksOn: saveData.settings.honksOn,
      trafficOn: saveData.settings.trafficOn,
      ambienceType: saveData.settings.ambience,
      ambienceLevel: saveData.settings.ambienceLevel,
      bedCreated: trafficBed !== null,
      ambienceBed: ambience?.getBed() ?? null,
      honkBlasts: honk?.blastCount ?? 0,
      bedUpdates,
      honkScan,
    }),
    /** S26g3: the ambience resolver (pure — the test leg maps track ids). */
    ambienceResolve: (trackId: string): string => autoAmbience(trackId),
    /** S26g3: a dev horn blast through the live synth (test leg 3). */
    debugHonk: (level: number): void => { honk?.blast(level); },
    // Batch 13: the engine gain-chain readback (the "no engine sounds"
    // audit lives in the probe, not in inference from the output tap).
    engineDbg: () => engine?.debug() ?? null,
    // Batch 13: per-synth PRE-BUS taps — the probe splits "synth silent"
    // from "bus path dead" (the destination tap showed zero engine/honk
    // contribution under throttle, gain staging moved it not at all).
    audioProbes: {
      engine: () => engine?.debugTap() ?? null,
      honk: () => honk?.debugTap() ?? null,
      ambience: () => ambience?.debugTap() ?? null,
    },
    // Batch 13: bus-side taps (mix.ts debugMix) — the race tap showed the
    // ambience bed only, so the audit needs bus truth beside synth truth.
    audioMixDbg: () => mix?.debugMix() ?? null,
    /** Operator goal 2026-12-20: the ULTRA fidelity surface — PCF penumbra
     *  radius + cloud deck mode. (The S26f spot-pool size + beam-cone gate
     *  are retired: traffic headlights are bloom-only emissive now.) Pure
     *  state readbacks (the SwiftShader gate never pixel-verifies ULTRA; the
     *  zero-error legs catch any GLSL failure — both cloud branches compile
     *  at init). */
    ultraFx: () => ({
      shadowRadius: sky.shadowRadius,
      cloudMode: sky.cloudMode,
    }),
    /** S26d: car reflection variant surface — stats read the LIVE carFill
     *  registry (map assignment + env response per material). */
    carRefl: () => carFillStats(),
    /** S26e: the contact-shadow kit surface — the hero disc's description
     *  (map identity, opacity, footprint) + the texture noise stats. */
    contactFx: () => ({ ...car.contactInfo(), ...contactKitStats() }),
    get audioLevels() { return mix?.levels ?? null; },
    /** Week 14 test hook: launch a mode directly (multi-tab MP evidence). */
    start(modeId: ModeId): void { title.exit(); startMode(modeId); },
    /** Goal 2026-12-20 dev hook: race → title (the pause-menu quit path,
     *  headless-reachable — the probe track loop swaps worlds between legs). */
    toTitle(): void { backToTitle(); },
    /** Dev hook: swap the title track (lab scenarios use it for flat arenas). */
    loadTrack,
    /** Metro rebuild M2: the kit-road network probes (piece census + the
     *  joint verification from actual instance matrices). */
    kitRoads: kitProbes(),
    /** D8: the hybrid doc layer's census — pieces + crosses rendered and the
      *  root's visibility (the doc-conditional D6 rule). */
    kitDoc: () => kitDocLayer.probe(),
    /** Operator 2026-12-17 dev hook: world → canvas client coords, so the
      *  click-router tests aim real mouse clicks at world features. null when
      *  the point sits behind the camera. */
    worldToScreen(x: number, y: number, z: number): [number, number] | null {
      // step12's discipline: force the matrices fresh so a just-set camera
      // pose projects without waiting for the next rendered frame.
      camera.updateMatrixWorld();
      camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
      const v = new THREE.Vector3(x, y, z).project(camera);
      if (v.z > 1) return null;
      const r = kit.renderer.domElement.getBoundingClientRect();
      return [
        r.left + ((v.x + 1) / 2) * r.width,
        r.top + ((1 - v.y) / 2) * r.height,
      ];
    },
    /** Phase 14 evidence hook: reflection state (effective strength, gate, spine y range). */
    reflectInfo(): { strength: number; gate: number; range: number; ssr: number } {
      return { strength: +reflectStrength.toFixed(2), gate: reflectGate, range: +reflectRange.toFixed(2), ssr: ssrStrength };
    },
    /** Phase 17: SSR strength knob (audit A/B + adoption default). */
    setSsrStrength(v: number): void { ssrStrength = v; },
    /** Phase 14 A/B hook: force the reflection gate for frame-time audits. */
    setReflectStrength(v: number): void { reflectGate = v; reflectStrength = v; },
    /** Single-build hosting: is MP offered on this host (relay reachable)? */
    get mpOnline() { return mpOnline; },
    probeRelay,
    /**
     * BACKLOG #7: automated audio audit — dev evidence hook, the stand-in for
     * the real-speaker ear-check. Boots the graph if needed, captures
     * per-variant voice timbres through the chiptune trace, probes the duck
     * targets at engine 0 / 0.5 / 1 (synchronous set→read triples: the render
     * loop's per-frame setEngineLevel cannot interleave mid-probe), verifies
     * the music-slider write contract on the mix bus, and restores the prior
     * state. On a ctx without a user gesture ('suspended', frozen clock) the
     * trace may capture only the lookahead window — the duck/slider checks
     * read written targets, which do not need a running clock.
     */
    async audioAudit(): Promise<Record<string, unknown>> {
      if (!audioCtx) ensureAudio();
      const ac = audioCtx;
      const ct = chiptune;
      const mx = mix;
      if (!ac || !ct || !mx) return { error: 'audio graph unavailable' };
      const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
      const before = ct.debugAudit();
      const wasRunning = before.running;
      if (ac.state === 'suspended') { try { await ac.resume(); } catch { /* policy */ } }
      if (!wasRunning) ct.start();
      // Voice timbres: two traced scheduler passes. The non-default variant
      // goes first so the DEFAULT variant's pass lands on the denser later
      // window (songs open with a sparse arp/hat intro).
      const var0 = ct.getVariant();
      const other = var0 === 'c64' ? 'synthwave' : 'c64';
      ct.setVariant(other);
      ct.debugTrace(true);
      await sleep(1600);
      const traceB = ct.debugTrace(false);
      ct.setVariant(var0);
      ct.debugTrace(true);
      await sleep(1600);
      const traceA = ct.debugTrace(false);
      // Duck probe — synchronous triples; appliedGain is written in-call.
      ct.setEngineLevel(0.5);
      const dMid = ct.debugAudit();
      ct.setEngineLevel(0);
      const dZero = ct.debugAudit();
      ct.setEngineLevel(1);
      const dFull = ct.debugAudit();
      ct.setEngineLevel(before.engineLevel);
      // Music-slider write contract (restored immediately after the probe).
      const s = saveData.settings;
      mx.setVolumes(s.master, 0, s.sfx);
      const muted = mx.applied;
      mx.setVolumes(s.master, s.music, s.sfx);
      const restored = mx.applied;
      if (!wasRunning) ct.stop();
      return {
        ctxState: dFull.ctxState,
        wasRunning,
        song: before.songId,
        voices: { [var0]: traceA, [other]: traceB },
        duck: {
          written: { zero: dZero.writtenGain, mid: dMid.writtenGain, full: dFull.writtenGain },
          expected: { zero: dZero.baseGain, full: dZero.duckedGain },
          baseGainDb: dZero.baseGainDb,
          duckDeltaDb: dFull.duckDeltaDb,
        },
        channels: dFull.channels,
        filters: { snare: dFull.snareFilter, hat: dFull.hatFilter },
        sliders: { mutedMusic: muted.music, restoredMusic: restored.music },
      };
    },
  };

  // Week 14 — PWA: cache the shell for offline play. Production only; the
  // dev server's HMR modules must never be cached (see public/sw.js).
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    // Relative to the document: works at the origin root AND under a Pages
    // subpath (/WebVibes/Outrun-86/) — the SW scope follows its own URL.
    navigator.serviceWorker.register(new URL('sw.js', location.href)).catch(() => {
      /* installability is a bonus, never a boot blocker */
    });
  }
}

boot().catch((err) => {
  console.error(err);
  const el = document.createElement('pre');
  el.style.cssText = 'position:fixed;inset:0;z-index:99;padding:2rem;color:#f66;background:#100;font:14px monospace;white-space:pre-wrap';
  el.textContent = String((err && err.stack) || err);
  document.body.appendChild(el);
});