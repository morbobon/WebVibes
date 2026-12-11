// TDD §7 Week 14 — touch controls ("touch-playable on a phone"). Pure DOM
// overlay (zero WebGL cost, zero per-frame allocations: everything is
// event-driven) injecting into the same Input action set as the keyboard.
// Shown on coarse-pointer devices, or forced with ?touch=1 / ?touch=0.
// Layer order: HUD (5/10) < touch (30) < pause (40) < credits (60) — the
// pause/credits overlays cover the pads whenever they are up.

import type { Input, VirtualAction } from '../core/input';

interface PadSpec {
  act: string;        // data-pad key
  label: string;
  hold?: VirtualAction; // continuous action while held
  edge?: 'reset' | 'shiftUp' | 'shiftDown';
}

const MAIN_PADS: PadSpec[] = [
  { act: 'steerL', label: '◀', hold: 'left' },
  { act: 'steerR', label: '▶', hold: 'right' },
  { act: 'brk', label: 'BRK', hold: 'brake' },
  { act: 'gas', label: 'GAS', hold: 'throttle' },
];
const TOP_PADS: PadSpec[] = [
  { act: 'hb', label: 'HB', hold: 'handbrake' },
  { act: 'reset', label: 'RST', edge: 'reset' },
  { act: 'pause', label: 'II' },
];
const DRAG_PADS: PadSpec[] = [
  { act: 'shiftUp', label: '▲', edge: 'shiftUp' },
  { act: 'shiftDown', label: '▼', edge: 'shiftDown' },
];

export class TouchControls {
  /** False on non-touch devices without ?touch=1: no DOM is built. */
  readonly enabled: boolean;
  /** Fired by the ⏸ pad; main toggles the pause menu. */
  onPause: (() => void) | null = null;

  private readonly root: HTMLElement | null = null;
  private readonly dragRow: HTMLElement | null = null;

  constructor(private readonly input: Input) {
    const force = new URLSearchParams(location.search).get('touch');
    const coarse = matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
    this.enabled = force === '1' ? true : force === '0' ? false : coarse;
    if (!this.enabled) return;

    this.root = document.createElement('div');
    this.root.className = 'touch-root';
    const pad = (spec: PadSpec, cls: string): HTMLElement => {
      const el = document.createElement('div');
      el.className = `t-pad ${cls}`;
      el.dataset.pad = spec.act;
      el.textContent = spec.label;
      this.bindPad(el, spec);
      return el;
    };

    const steer = document.createElement('div');
    steer.className = 't-steer';
    steer.append(pad(MAIN_PADS[0], 't-steer-l'), pad(MAIN_PADS[1], 't-steer-r'));
    const pedals = document.createElement('div');
    pedals.className = 't-pedals';
    pedals.append(pad(MAIN_PADS[2], 't-brk'), pad(MAIN_PADS[3], 't-gas'));
    const top = document.createElement('div');
    top.className = 't-top';
    for (const spec of TOP_PADS) top.append(pad(spec, 't-mini'));
    this.dragRow = document.createElement('div');
    this.dragRow.className = 't-drag';
    this.dragRow.style.display = 'none';
    for (const spec of DRAG_PADS) this.dragRow.append(pad(spec, 't-mini'));

    this.root.append(top, steer, pedals, this.dragRow);
    document.body.appendChild(this.root);
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  private bindPad(el: HTMLElement, spec: PadSpec): void {
    const down = (e: PointerEvent): void => {
      e.preventDefault();
      e.stopPropagation();
      if (spec.hold) this.input.press(spec.hold);
      else if (spec.edge === 'reset') this.input.queueReset();
      else if (spec.edge === 'shiftUp') this.input.queueShiftUp();
      else if (spec.edge === 'shiftDown') this.input.queueShiftDown();
      else if (spec.act === 'pause') this.onPause?.();
      // Capture AFTER the action: a synthetic event (tests) has no live
      // pointerId and setPointerCapture would throw before anything ran.
      try { el.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    };
    const up = (): void => { if (spec.hold) this.input.release(spec.hold); };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('lostpointercapture', up);
  }

  setVisible(v: boolean): void {
    if (this.root) this.root.style.display = v ? 'block' : 'none';
  }

  /** Drag mode swaps in the gearbox pads. */
  setDragMode(drag: boolean): void {
    if (this.dragRow) this.dragRow.style.display = drag ? 'flex' : 'none';
  }
}