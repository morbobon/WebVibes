// TDD §7 Week 13 — credits / attribution screen. Every non-original asset
// must carry its uploader-declared license in-game (TDD risk §4); the list
// lives in public/manifest.json so the pipeline (BlendSwap → Draco/KTX2) can
// grow it without touching code. Libraries are listed with their licenses;
// the "original" block states what the game synthesises itself.

interface Manifest {
  assets?: { id: string; name: string; license: string; source?: string }[];
  libraries?: { name: string; version?: string; license: string; source?: string }[];
  original?: string[];
  note?: string;
}

export class Credits {
  private readonly root: HTMLElement;
  private isOpenFlag = false;
  private onOpenChange?: (open: boolean) => void;

  /** Notified whenever the panel opens/closes so other UI can gate its keys. */
  setOpenListener(fn: (open: boolean) => void): void { this.onOpenChange = fn; }

  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'credits-overlay';
    this.root.innerHTML = `
      <div class="credits-panel">
        <div class="credits-title">CREDITS</div>
        <div class="credits-body" id="credits-body">…</div>
        <div class="credits-close" data-c="close">CLOSE (ESC)</div>
      </div>`;
    document.body.appendChild(this.root);
    this.root.querySelector('[data-c="close"]')!.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.close();
    });
    // Backdrop click closes; any other click inside the overlay is swallowed so
    // it never reaches the title screen's window pointerdown (which would
    // launch a race underneath the open panel).
    this.root.addEventListener('pointerdown', (e) => {
      if (!this.isOpenFlag) return;
      e.stopPropagation();
      // Defer like the key close: unblocking mid-dispatch could let a window
      // pointerdown listener (title "click anywhere = launch") fire on it.
      if (e.target === this.root) queueMicrotask(() => this.close());
    });
    // Capture phase: window capture listeners run before ANY bubble-phase
    // window listener regardless of registration order, so the keystroke that
    // closes us can never also reach the title selector (C/Enter) or the pause
    // toggle (Escape) — and the C that opens us is seen by them first while
    // this handler still sees the panel closed (no open-then-instant-close).
    window.addEventListener('keydown', this.onKey, true);
  }

  get isOpen(): boolean { return this.isOpenFlag; }

  private readonly onKey = (e: KeyboardEvent): void => {
    if (!this.isOpenFlag) return;
    // Swallow EVERY keystroke while the panel is up: the title selector and
    // the pause toggle must not react to keys pressed "behind" the overlay.
    e.stopImmediatePropagation();
    e.preventDefault();
    if (e.code === 'Escape' || e.code === 'Enter' || e.code === 'KeyC') {
      // Defer the state flip out of this dispatch: unblocking mid-dispatch
      // would let a later bubble listener on the SAME event act on it (Enter
      // closing us would otherwise also launch a race underneath). The
      // microtask runs after every listener for this keystroke has run.
      queueMicrotask(() => this.close());
    }
  };

  async open(): Promise<void> {
    if (this.isOpenFlag) return;
    this.isOpenFlag = true;
    this.onOpenChange?.(true);
    this.root.classList.add('show');
    try {
      const res = await fetch('manifest.json');
      const m = (await res.json()) as Manifest;
      const body = this.root.querySelector('#credits-body')!;
      const esc = (s: string): string =>
        s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const parts: string[] = [];
      const assets = m.assets ?? [];
      parts.push(assets.length === 0
        ? '<div class="c-head">ASSETS</div><div class="c-line">none beyond the libraries below — every mesh, texture, particle and sound in this game is generated procedurally at runtime.</div>'
        : `<div class="c-head">ASSETS</div>` + assets.map((a) =>
          `<div class="c-line">${esc(a.name)} — <b>${esc(a.license)}</b>${a.source ? ` · <span class="c-src">${esc(a.source)}</span>` : ''}</div>`).join(''));
      parts.push('<div class="c-head">LIBRARIES</div>' + (m.libraries ?? []).map((l) =>
        `<div class="c-line">${esc(l.name)}${l.version ? ` ${esc(l.version)}` : ''} — <b>${esc(l.license)}</b>${l.source ? ` · <span class="c-src">${esc(l.source)}</span>` : ''}</div>`).join(''));
      if (m.original && m.original.length > 0) {
        parts.push('<div class="c-head">ORIGINAL WORK</div>' + m.original.map((o) =>
          `<div class="c-line">${esc(o)}</div>`).join(''));
      }
      if (m.note) parts.push(`<div class="c-head">NOTE</div><div class="c-line">${esc(m.note)}</div>`);
      body.innerHTML = parts.join('');
    } catch {
      this.root.querySelector('#credits-body')!.textContent =
        'manifest.json unreachable — credits unavailable offline.';
    }
  }

  close(): void {
    if (!this.isOpenFlag) return;
    this.isOpenFlag = false;
    this.onOpenChange?.(false);
    this.root.classList.remove('show');
  }
}