// src/edit/sculptInput.ts — S18 (D2): the sculpt brush's pointer plumbing.
// Pure input layer: no scene, no doc — main.ts injects the projection +
// paint callbacks and owns the map state.
//
// Gating (pinned against editorCam + itemLayer, 2026-12-17):
// - The canvas pointerdown listener attaches at CONSTRUCTION and stays
//   attached for the page's life, gated on `armed` inside the handler. That
//   order is the whole trick: main constructs this at module init, BEFORE
//   editorCam.enter()/itemLayer.enter() attach their canvas listeners on
//   edit entry — and at-target listeners run in REGISTRATION order, so the
//   brush's handler fires FIRST.
// - stopPropagation alone would NOT cut editorCam's drag-look or itemLayer's
//   pick (same-target listeners all run); stopImmediatePropagation does.
//   With dragBtn never set, editorCam's window-level drag handlers no-op, and
//   itemLayer never selects/ghosts — the stroke paints instead.
// - Right-click (contextmenu, capture, same first-in-line position) disarms:
//   editorCam's contextmenu preventDefault still owns the unarmed case.
// - window-level move/up keep the stroke alive off-canvas (the editorCam
//   convention) and no-op when idle. Disarm = flag off; the cursor ring rides
//   a fixed DOM div (pointer-events none: it never eats a canvas click).
export interface SculptInputDeps {
  canvas: HTMLCanvasElement;
  /** World (x, z) under the pointer, or null (skyward ray). */
  project(e: PointerEvent): [number, number] | null;
  /** Paint one stroke sample at a world position. */
  paint(x: number, z: number): void;
  /** Current brush radius (m) — sizes the cursor ring. */
  brushRadius(): number;
  /** Stroke ended (pointerup): the caller refreshes the world visuals. */
  strokeEnd(): void;
  /** The user disarmed via right-click: the caller resyncs the panel. */
  onDisarm(): void;
}

export class SculptInput {
  private readonly deps: SculptInputDeps;
  private readonly cursor: HTMLDivElement;
  private armedFlag = false;
  private painting = false;

  constructor(deps: SculptInputDeps) {
    this.deps = deps;
    this.cursor = document.createElement('div');
    // Self-styled (inline): no index.html dependency — the ring rides the
    // brush, pointer-events none so it never eats a canvas click.
    this.cursor.style.cssText =
      'position:fixed;left:0;top:0;pointer-events:none;z-index:46;' +
      'border:2px solid rgba(89,255,194,0.85);border-radius:50%;' +
      'box-shadow:0 0 6px rgba(89,255,194,0.4) inset;display:none;';
    document.body.appendChild(this.cursor);
    // Attach-once listeners (see the header: registration order is the gate).
    deps.canvas.addEventListener('pointerdown', this.onDown, true); // capture
    deps.canvas.addEventListener('contextmenu', this.onContextMenu, true);
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
  }

  get armed(): boolean { return this.armedFlag; }

  setArmed(on: boolean): void {
    if (this.armedFlag === on) return;
    this.armedFlag = on;
    if (!on) {
      this.painting = false;
      this.cursor.style.display = 'none';
    }
  }

  dispose(): void {
    this.setArmed(false);
    this.deps.canvas.removeEventListener('pointerdown', this.onDown, true);
    this.deps.canvas.removeEventListener('contextmenu', this.onContextMenu, true);
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    this.cursor.remove();
  }

  private readonly onDown = (e: PointerEvent): void => {
    if (!this.armedFlag || e.button !== 0 || this.painting) return;
    const p = this.deps.project(e);
    if (!p) return; // skyward: leave the interaction to the other layers
    // Cut editorCam's drag-look + itemLayer's pick/ghost (same-target
    // siblings — only stopImmediatePropagation reaches them).
    e.stopImmediatePropagation();
    e.preventDefault();
    this.painting = true;
    this.deps.paint(p[0], p[1]);
    this.moveCursor(e);
  };

  private readonly onContextMenu = (e: MouseEvent): void => {
    if (!this.armedFlag) return; // unarmed: editorCam's preventDefault owns it
    e.preventDefault();
    e.stopImmediatePropagation();
    const wasPainting = this.painting;
    this.setArmed(false);
    if (wasPainting) this.deps.strokeEnd(); // the half-stroke still renders
    this.deps.onDisarm();
  };

  private readonly onMove = (e: PointerEvent): void => {
    if (!this.armedFlag) return;
    this.moveCursor(e);
    if (!this.painting) return;
    const p = this.deps.project(e);
    if (p) this.deps.paint(p[0], p[1]);
  };

  private readonly onUp = (): void => {
    if (!this.painting) return;
    this.painting = false;
    this.deps.strokeEnd();
  };

  private moveCursor(e: PointerEvent | MouseEvent): void {
    // ring diameter tracks the brush radius (≈ 0.9 px per metre, clamped)
    const d = Math.max(14, Math.min(96, this.deps.brushRadius() * 0.9));
    this.cursor.style.width = `${d}px`;
    this.cursor.style.height = `${d}px`;
    this.cursor.style.transform = `translate(${e.clientX - d / 2}px, ${e.clientY - d / 2}px)`;
    this.cursor.style.display = 'block';
  }
}