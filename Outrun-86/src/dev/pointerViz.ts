// Diagnostic overlay (operator 2026-12-16: "mouse input doesn't register in
// edit mode … start by visualizing the mouse pointer on the canvas").
// Draws a ring AT the cursor plus a live readout of what the page actually
// receives, so "does my mouse input register?" is answered by eye instead of
// by guesswork:
//   ring      — follows every pointermove over the page (canvas or panel);
//               if the ring does not move, events are not reaching the page
//               at all (browser/OS level), not an app bug.
//   readout   — last event + button + coordinates, the event TARGET tag
//               (CANVAS vs a panel div tells who swallowed the click),
//               move/down/up counters, pointer-lock state (locked cursors
//               hide the OS pointer and hand the mouse to mouse-look), and
//               the drag-look state from editorCam.
// F9 toggles; main.ts forces it OFF on enterEdit / exitEdit (operator
// 2026-12-17: the diagnostic is opt-in, never on by default).
// Inline styles on purpose (fade.ts pattern): a diagnostic must not require
// a CSS edit to exist.
export class PointerViz {
  /** Optional provider for the drag-look state (main wires editorCam). */
  dragLookProvider: (() => string) | null = null;
  private readonly marker: HTMLDivElement;
  private readonly readout: HTMLDivElement;
  private enabled = false;
  private moves = 0;
  private downs = 0;
  private downsL = 0;
  private downsR = 0;
  private ups = 0;
  private last = 'none';
  /** tagName of the last tracked event's target — CANVAS means the click
   *  reached the game; a DIV/SPAN means a panel element ate it. */
  private target = '?';

  constructor() {
    this.marker = document.createElement('div');
    this.marker.style.cssText =
      'position:fixed;left:0;top:0;width:16px;height:16px;margin:-8px 0 0 -8px;' +
      'border:2px solid #59ffc2;border-radius:50%;box-shadow:0 0 8px #59ffc280;' +
      'pointer-events:none;z-index:70;display:none;';
    this.readout = document.createElement('div');
    this.readout.style.cssText =
      'position:fixed;left:12px;top:12px;z-index:70;pointer-events:none;' +
      'background:rgba(8,10,16,0.85);border:1px solid #2a3140;border-radius:4px;' +
      'padding:6px 9px;color:#59ffc2;font:11px ui-monospace,Consolas,monospace;' +
      'letter-spacing:0.06em;white-space:pre;display:none;';
    document.body.appendChild(this.marker);
    document.body.appendChild(this.readout);
    window.addEventListener('pointermove', this.onMove, true);
    window.addEventListener('pointerdown', this.onDown, true);
    window.addEventListener('pointerup', this.onUp, true);
    window.addEventListener('pointerlockchange', this.onLock, true);
    window.addEventListener('keydown', this.onKey, true);
  }

  isEnabled(): boolean { return this.enabled; }

  setEnabled(v: boolean): void {
    this.enabled = v;
    this.marker.style.display = v ? 'block' : 'none';
    this.readout.style.display = v ? 'block' : 'none';
    if (v) this.render('enabled');
  }

  toggle(): void { this.setEnabled(!this.enabled); }

  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.code === 'F9') this.toggle();
  };
  private readonly onLock = (): void => { this.render('lock'); };

  private readonly onMove = (e: PointerEvent): void => {
    this.moves += 1;
    this.last = `pointermove (${e.pointerType})`;
    this.track(e);
  };
  private readonly onDown = (e: PointerEvent): void => {
    this.downs += 1;
    if (e.button === 2) this.downsR += 1; else this.downsL += 1;
    this.last = `pointerdown ${this.buttonName(e.button)} (${e.pointerType})`;
    this.track(e);
  };
  private readonly onUp = (e: PointerEvent): void => {
    this.ups += 1;
    this.last = `pointerup ${this.buttonName(e.button)}`;
    this.render();
  };

  private buttonName(b: number): string {
    return b === 0 ? 'LMB' : b === 1 ? 'MMB' : b === 2 ? 'RMB' : `btn${b}`;
  }

  /** Position the ring at the cursor and refresh the readout. */
  private track(e: PointerEvent): void {
    this.target = (e.target as Element | null)?.tagName ?? '?';
    if (!this.enabled) return;
    this.marker.style.left = `${e.clientX}px`;
    this.marker.style.top = `${e.clientY}px`;
    this.render();
  }

  private render(note?: string): void {
    if (!this.enabled) return;
    const locked = document.pointerLockElement ? 'canvas' : 'none';
    const lines = [
      'POINTER VIZ — F9 toggles',
      note ? `note: ${note}` : `last: ${this.last}`,
      `target: ${this.target}   lock: ${locked}`,
      `drag-look: ${this.dragLookProvider?.() ?? '?'}`,
      `move: ${this.moves}  down: ${this.downs} (L ${this.downsL} / R ${this.downsR})  up: ${this.ups}`,
    ];
    this.readout.textContent = lines.join('\n');
  }
}