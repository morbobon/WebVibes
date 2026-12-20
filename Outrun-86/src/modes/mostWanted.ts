import * as THREE from 'three';
import { PoliceDirector, type PlayerState, type PursuitResult } from '../ai/police';
import type { PhysicsWorld } from '../physics/world';
import type { TrackSpine } from '../world/track';
import type { RapierVehicle } from '../physics/vehicle';

// TDD §6 — Most Wanted: flee through Heat 1–5; escape = win, busted = lose.
// Thin orchestrator (modes/* never touch Three.js beyond handing the scene to
// the director); audio and HUD stay in main's loop.
export class MostWanted {
  readonly director: PoliceDirector;

  constructor(
    scene: THREE.Scene, physics: PhysicsWorld,
    spine: TrackSpine, vehicle: RapierVehicle,
  ) {
    this.director = new PoliceDirector(scene, physics, spine, vehicle);
  }

  get result(): PursuitResult { return this.director.result; }
  get heat(): number { return this.director.heat; }

  start(playerIdx: number): void { this.director.start(playerIdx); }
  update(dt: number, p: PlayerState): void { this.director.update(dt, p); }
  onPlayerReset(playerIdx: number): void { this.director.onPlayerReset(playerIdx); }
  /** Jitter-fix passthrough: the render callback drives the director's
   *  interpolated cruiser-visual pass here (main.ts render frame). */
  render(alpha: number): void { this.director.render(alpha); }
  /** Week 11 accessibility passthrough (CVD-safe strobe hues). */
  setStrobePalette(colorblind: boolean): void { this.director.setStrobePalette(colorblind); }
  /** Goal batch 10 passthrough: the cruiser nose-light mood gate (main's
   *  applyMood + the race-start gate ride the same window as the hero and
   *  the rival fleet). */
  setLightsOn(on: boolean): void { this.director.setLightsOn(on); }
  /** Goal batch 10 evidence passthrough: the nose-light rig census. */
  get policeLights() { return this.director.lightsCensus(); }
  dispose(): void { this.director.dispose(); }
}