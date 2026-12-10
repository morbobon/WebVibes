// TDD §3 pixel HUD — Week-9 "C64 / Synth Mode" gauge cluster. A 256×224
// canvas upscaled with image-rendering: pixelated, drawn through a Uint32
// palette-index buffer (pre-packed ABGR entries, zero per-frame allocation)
// in the canonical 16-colour Pepto VIC-II palette. Redraws only when the
// drawn state actually changes; no Math.random at draw time — clean pixels.

export interface GaugeState {
  speedKmh: number;
  position: string;
  time: string;
  heat: number | null;
}

// Canonical C64 palette (Pepto calibration), VIC-II order 0–15.
const PAL = [
  '#000000', '#ffffff', '#68372b', '#70a4b2', '#6f3d86', '#588d43', '#352879', '#b8c76f',
  '#6f4f25', '#433900', '#9a6759', '#444444', '#6c6c6c', '#9ad284', '#6c5eb5', '#959595',
] as const;

// 5×7 bitmap font: one byte per row, bit 4 = leftmost column. Digits and
// uppercase letters only; anything else blits blank.
const FONT: Record<string, readonly number[]> = {
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  '3': [0x1f, 0x02, 0x04, 0x02, 0x08, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1e],
  E: [0x1f, 0x10, 0x10, 0x18, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x18, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x11, 0x0e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x0a],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  ':': [0x00, 0x04, 0x00, 0x00, 0x04, 0x00, 0x00],
  '.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
  '-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  '/': [0x01, 0x01, 0x02, 0x04, 0x08, 0x10, 0x10],
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
};

const W = 256, H = 224;

export class PixelGauges {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly img: ImageData;
  private readonly px: Uint32Array;      // ABGR view over img.data — zero alloc per frame
  private readonly pal32 = new Uint32Array(16); // pre-packed palette entries
  private readonly bg32: number;
  private lastSpeed = -1;
  private lastPos = '';
  private lastTime = '';
  private lastHeat: number | null = null;

  constructor(host: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = W;
    this.canvas.height = H;
    // Display size lives in the stylesheet (#hud canvas): a responsive
    // min(512px, 36vw, 40vh) box — an absolute 512×448 swallowed half of
    // small viewports and sat on top of the results panel.
    this.canvas.style.imageRendering = 'pixelated';
    this.canvas.style.display = 'block';
    host.appendChild(this.canvas);
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('PixelGauges: 2D context unavailable');
    this.ctx = ctx;
    this.img = ctx.createImageData(W, H);
    this.px = new Uint32Array(this.img.data.buffer);
    for (let i = 0; i < 16; i++) {
      const hex = PAL[i];
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      this.pal32[i] = (255 << 24) | (b << 16) | (g << 8) | r; // little-endian ABGR
    }
    this.bg32 = this.pal32[6]; // C64 blue — dark blue-black screen
    this.setVisible(false);
  }

  /** Redraw only when the drawn state actually changes — zero redraws per identical frame. */
  draw(state: GaugeState): void {
    const speed = Math.max(0, Math.min(9999, Math.round(state.speedKmh)));
    const heat = state.heat === null ? null : Math.max(0, Math.min(5, Math.round(state.heat)));
    if (speed === this.lastSpeed && state.position === this.lastPos
      && state.time === this.lastTime && heat === this.lastHeat) return;
    this.lastSpeed = speed;
    this.lastPos = state.position;
    this.lastTime = state.time;
    this.lastHeat = heat;

    this.px.fill(this.bg32);
    this.blit(String(speed).padStart(4, '0'), 16, 24, 8, 0x07);       // big yellow speed digits
    this.blit('KM/H', 16, 96, 3, 0x0e);                                // light-blue unit label
    this.blit(state.position.toUpperCase(), 16, 128, 3, 0x0f);         // light-grey position
    this.blit(state.time.toUpperCase(), 16, 160, 3, 0x01);             // white time
    if (heat !== null) this.blitHeat(heat);
    this.ctx.putImageData(this.img, 0, 0);
  }

  setVisible(v: boolean): void {
    this.canvas.style.display = v ? 'block' : 'none';
  }

  dispose(): void {
    this.canvas.remove();
  }

  /** Blit a string as palette-indexed glyphs; unknown chars render blank. */
  private blit(text: string, x: number, y: number, scale: number, color: number): void {
    let cx = x;
    for (let i = 0; i < text.length; i++) {
      const rows = FONT[text[i].toUpperCase()];
      if (rows) this.blitGlyph(rows, cx, y, scale, color);
      cx += 6 * scale; // 5 px glyph + 1 px inter-char gap
    }
  }

  private blitGlyph(rows: readonly number[], x: number, y: number, scale: number, color: number): void {
    const c = this.pal32[color];
    for (let ry = 0; ry < 7; ry++) {
      const bits = rows[ry];
      for (let rx = 0; rx < 5; rx++) {
        if ((bits & (0x10 >> rx)) === 0) continue;
        const px = x + rx * scale, py = y + ry * scale;
        for (let sy = 0; sy < scale; sy++) {
          const row = (py + sy) * W + px;
          for (let sx = 0; sx < scale; sx++) this.px[row + sx] = c;
        }
      }
    }
  }

  /** Heat pip row: 5 chunky squares, lit ones coloured by severity. */
  private blitHeat(lit: number): void {
    const on = this.pal32[lit >= 4 ? 0x0a : 0x0d]; // light-red hot / light-green cool
    const off = this.pal32[0x0b];                   // dark grey unlit pip
    for (let i = 0; i < 5; i++) {
      const x = 16 + i * 20, y = 196;
      const c = i < lit ? on : off;
      for (let py = 0; py < 12; py++) {
        const row = (y + py) * W + x;
        for (let sx = 0; sx < 12; sx++) this.px[row + sx] = c;
      }
    }
  }
}
