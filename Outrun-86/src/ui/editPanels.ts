// src/ui/editPanels.ts — the two floating editor panels (build plan S3; brief
// §1.2: "two floating panels on the right … collapsible sections … all
// collapsed by default"). House DOM pattern: createElement + innerHTML +
// data-* bindings + body.appendChild (titleScreen.ts / pauseMenu.ts).
//
// S3 ships the SCAFFOLD: the section skeleton + collapse behaviour + the hint
// popup + the panel-hover hook (S3 §3.2 pointer-lock release). Section CONTENT
// is filled by the later steps (S6 item controls, S8 settings, S9 map
// settings/graphics, S11 file menu) through sectionEl().
export type EditPanelId = 'editor' | 'map';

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

  private readonly root: HTMLDivElement;
  private readonly hintEl: HTMLDivElement;
  private hintTimer = 0;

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
      head.closest('.edit-section')?.classList.toggle('open');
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
}
