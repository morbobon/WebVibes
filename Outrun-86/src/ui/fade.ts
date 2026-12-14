// Operator 2026-12-14 round 3: "add a fade-in and fade-out every time the
// screen changes between tracks or cars - be that from the loading to start
// menu or start screen to screen saver - start to playing etc. Smooth
// transitions". One fullscreen black div with a CSS opacity transition and
// setTimeout choreography — no render-path involvement, zero per-frame cost.
export class Fade {
  private readonly el: HTMLDivElement;
  private busy = false;
  private readonly dur: number; // ms, mirrored by the CSS transition

  constructor(durMs = 450) {
    this.dur = durMs;
    this.el = document.createElement('div');
    this.el.style.cssText =
      'position:fixed;inset:0;background:#000;opacity:1;pointer-events:none;' +
      `z-index:2000;transition:opacity ${durMs}ms ease`;
    document.body.appendChild(this.el);
  }

  /** Cover → swap → reveal. A dip while one runs skips the cover (the swap
   *  still happens, just unmasked) so mashed input never deadlocks. */
  dip(swap?: () => void): void {
    if (this.busy) { swap?.(); return; }
    this.busy = true;
    this.el.style.opacity = '1';
    window.setTimeout(() => {
      swap?.();
      window.setTimeout(() => {
        this.el.style.opacity = '0';
        this.busy = false;
      }, this.dur + 60);
    }, this.dur);
  }

  /** Boot reveal: the element starts covered; fade out once. */
  reveal(): void {
    this.el.style.opacity = '0';
  }
}
