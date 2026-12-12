import RAPIER from '@dimforge/rapier3d-compat';
import type { ColliderSpec } from '../world/track';
import type { SurfaceId } from '../world/trackDef';

/** TDD §5.1 surface table — multiplies each wheel's frictionSlip. */
export const SURFACE_FRICTION: Record<SurfaceId, number> = {
  asphalt: 1.0,
  wet: 0.7,
  gravel: 0.55,
  dirt: 0.45,
  snow: 0.35,
  ice: 0.12,
};

/** WASM is inlined in the compat package — no fetch, no COOP/COEP (TDD §1). */
export async function initRapier(): Promise<void> {
  await RAPIER.init();
}

export class PhysicsWorld {
  readonly world: RAPIER.World;
  private readonly surfaceByCollider = new Map<number, SurfaceId>();

  constructor() {
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = 1 / 60;
  }

  /**
   * Register chunk colliders (road ribbon = asphalt, terrain strip = gravel).
   * Returns the Collider handles' objects so chunk teardown can remove them.
   */
  addColliderSpecs(specs: ColliderSpec[]): RAPIER.Collider[] {
    const out: RAPIER.Collider[] = [];
    for (const spec of specs) {
      if (spec.geo) {
        const positions = spec.geo.getAttribute('position').array as Float32Array;
        const indices = new Uint32Array(spec.geo.getIndex()!.array as ArrayLike<number>);
        const collider = this.world.createCollider(RAPIER.ColliderDesc.trimesh(positions, indices));
        this.surfaceByCollider.set(collider.handle, spec.surface);
        out.push(collider);
      }
      for (const b of spec.boxes ?? []) {
        const q = { x: 0, y: Math.sin(b.yaw / 2), z: 0, w: Math.cos(b.yaw / 2) };
        const collider = this.world.createCollider(
          RAPIER.ColliderDesc.cuboid(b.he[0], b.he[1], b.he[2])
            .setTranslation(b.t[0], b.t[1], b.t[2])
            .setRotation(q),
        );
        this.surfaceByCollider.set(collider.handle, spec.surface);
        out.push(collider);
      }
    }
    return out;
  }

  removeColliders(colliders: RAPIER.Collider[]): void {
    for (const c of colliders) {
      this.surfaceByCollider.delete(c.handle);
      this.world.removeCollider(c, false);
    }
  }

  surfaceOf(collider: RAPIER.Collider | null, fallback: SurfaceId): SurfaceId {
    if (!collider) return fallback;
    return this.surfaceByCollider.get(collider.handle) ?? fallback;
  }

  step(): void {
    this.world.step();
  }
}