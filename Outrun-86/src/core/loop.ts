// Fixed 60 Hz simulation + variable-rate render with interpolation (TDD §1).
// The accumulator runs at most MAX_STEPS steps per frame and drops the backlog
// beyond that — no death spiral after a tab switch or a hitch.
export const STEP = 1 / 60;
const MAX_STEPS = 3;
const MAX_FRAME = 0.25; // seconds; tab-switch guard

export type SimStep = (dt: number) => void;
export type RenderFrame = (alpha: number, frameDt: number) => void;

export class Loop {
  private acc = 0;
  private last = -1;
  private rafId = 0;
  /** Goal batch 4 (sim menu): the simulation-rate multiplier. Scales the
   *  accumulator so sim steps (and therefore physics + AI) run slower/faster;
   *  0 freezes the sim while the render pass (camera, interpolation) keeps
   *  running at real time. Default 1 = real time. */
  timeScale = 1;

  constructor(
    private readonly sim: SimStep,
    private readonly render: RenderFrame,
  ) {}

  start(): void {
    this.rafId = requestAnimationFrame(this.tick);
  }

  stop(): void {
    cancelAnimationFrame(this.rafId);
  }

  private tick = (now: number): void => {
    this.rafId = requestAnimationFrame(this.tick);
    const frameDt = this.last < 0 ? STEP : Math.min((now - this.last) / 1000, MAX_FRAME);
    this.last = now;

    this.acc += frameDt * this.timeScale; // sim menu scales the sim rate, not render
    let steps = 0;
    while (this.acc >= STEP && steps < MAX_STEPS) {
      this.sim(STEP);
      this.acc -= STEP;
      steps++;
    }
    if (steps === MAX_STEPS) this.acc = 0; // backlog dropped on purpose

    // alpha ∈ [0,1): fraction of a step between the last two sim states —
    // render lerps prev → cur with it (TDD §1 interpolation).
    this.render(this.acc / STEP, frameDt);
  };
}
