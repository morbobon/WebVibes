// Week 1: keyboard only. Gamepad/touch arrive with the mode layer (TDD §2).
// Week 14: touch pads inject into the SAME action set (see VirtualAction).
const MAP: Record<string, string> = {
  KeyW: 'throttle', ArrowUp: 'throttle',
  KeyS: 'brake', ArrowDown: 'brake',
  KeyA: 'left', ArrowLeft: 'left',
  KeyD: 'right', ArrowRight: 'right',
  Space: 'handbrake',
  KeyR: 'reset',
  // Drag mode (Week 8): manual gearbox, edge-triggered like reset
  KeyZ: 'shiftUp',
  KeyX: 'shiftDown',
};

/** Continuous actions a touch pad can hold (edge actions go through the queue). */
export type VirtualAction = 'throttle' | 'brake' | 'left' | 'right' | 'handbrake';

export class Input {
  private readonly down = new Set<string>();
  private resetQueued = false;
  private shiftUpQueued = false;
  private shiftDownQueued = false;

  constructor(target: Window = window) {
    target.addEventListener('keydown', this.onKeyDown);
    target.addEventListener('keyup', this.onKeyUp);
    target.addEventListener('blur', this.onBlur);
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    const action = MAP[e.code];
    if (!action) return;
    e.preventDefault(); // no page scroll on arrows/space
    if (action === 'reset' || action === 'shiftUp' || action === 'shiftDown') {
      if (!e.repeat) {
        if (action === 'reset') this.resetQueued = true;
        else if (action === 'shiftUp') this.shiftUpQueued = true;
        else this.shiftDownQueued = true;
      }
      return;
    }
    this.down.add(action);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    const action = MAP[e.code];
    if (action && action !== 'reset' && action !== 'shiftUp' && action !== 'shiftDown') {
      this.down.delete(action);
    }
  };

  private onBlur = (): void => {
    this.down.clear();
  };

  // ── Week 14: virtual (touch) injection — same down-set as the keyboard ──
  press(action: VirtualAction): void { this.down.add(action); }
  release(action: VirtualAction): void { this.down.delete(action); }
  queueReset(): void { this.resetQueued = true; }
  queueShiftUp(): void { this.shiftUpQueued = true; }
  queueShiftDown(): void { this.shiftDownQueued = true; }

  get throttle(): boolean { return this.down.has('throttle'); }
  get brake(): boolean { return this.down.has('brake'); }
  get handbrake(): boolean { return this.down.has('handbrake'); }
  /** +1 right, −1 left, 0 straight. */
  get steer(): number {
    return (this.down.has('right') ? 1 : 0) - (this.down.has('left') ? 1 : 0);
  }

  consumeReset(): boolean {
    const queued = this.resetQueued;
    this.resetQueued = false;
    return queued;
  }

  consumeShiftUp(): boolean {
    const queued = this.shiftUpQueued;
    this.shiftUpQueued = false;
    return queued;
  }

  consumeShiftDown(): boolean {
    const queued = this.shiftDownQueued;
    this.shiftDownQueued = false;
    return queued;
  }
}
