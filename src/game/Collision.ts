import type * as RapierNs from '@dimforge/rapier3d-compat';
import { TUNING } from '../config/tuning.ts';
import type { Racer, WallResolver } from './Race.ts';
import type { BarrierSegment } from './types.ts';

// Collision groups: walls interact with bikes, bikes do not collide with each other
// (bike-to-bike avoidance is the AI's job).
const WALL_GROUPS = (0x0001 << 16) | 0x0002;
const BIKE_GROUPS = (0x0002 << 16) | 0x0001;

interface Pending {
  racer: Racer;
  body: RapierNs.RigidBody;
  vx: number;
  vz: number;
  fx: number;
  fz: number;
  rx: number;
  rz: number;
}

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

/**
 * Rapier world for circuit walls. Each bike is a horizontal ball (no rotation, no
 * gravity) whose velocity is taken from BikeSim every step. Rapier resolves wall
 * contacts; the corrected position and velocity go back into the bike sim. A hard
 * impact (normal speed removed by the wall) triggers the barrier crash.
 */
export class WallCollision implements WallResolver {
  private readonly R: typeof RapierNs;
  private readonly world: RapierNs.World;
  private readonly bodies = new Map<number, RapierNs.RigidBody>();
  private readonly radius = TUNING.collision.bikeRadius;
  private readonly impactSpeed = TUNING.crash.barrierImpactSpeed;
  private readonly maxSlip = TUNING.steering.maxLateralSlip;

  static async create(walls: readonly BarrierSegment[]): Promise<WallCollision> {
    const mod = await import('@dimforge/rapier3d-compat');
    // The compat build exposes the API on its default export at runtime.
    const R = mod.default as unknown as typeof RapierNs;
    await R.init();
    return new WallCollision(R, walls);
  }

  private constructor(R: typeof RapierNs, walls: readonly BarrierSegment[]) {
    this.R = R;
    this.world = new R.World({ x: 0, y: 0, z: 0 });
    this.world.timestep = 1 / 120;

    for (const seg of walls) {
      const dx = seg.bx - seg.ax;
      const dz = seg.bz - seg.az;
      const len = Math.hypot(dx, dz);
      if (len < 1e-4) continue;
      // Rotation about Y that aligns the cuboid's local X axis with the wall segment.
      const angle = Math.atan2(-dz, dx);
      const desc = R.ColliderDesc.cuboid(len / 2 + 0.35, 1.5, 0.6)
        .setTranslation((seg.ax + seg.bx) / 2, 0, (seg.az + seg.bz) / 2)
        .setRotation({ x: 0, y: Math.sin(angle / 2), z: 0, w: Math.cos(angle / 2) })
        .setRestitution(0)
        .setFriction(0.18)
        .setCollisionGroups(WALL_GROUPS);
      this.world.createCollider(desc);
    }
  }

  get wallCount(): number {
    return this.world.colliders.len();
  }

  private bodyFor(racer: Racer): RapierNs.RigidBody {
    let body = this.bodies.get(racer.id);
    if (body) return body;
    const s = racer.sim.state;
    const desc = this.R.RigidBodyDesc.dynamic()
      .setTranslation(s.x, 0, s.z)
      .setGravityScale(0)
      .setLinearDamping(0)
      .setAngularDamping(0)
      .lockRotations()
      .setCcdEnabled(true);
    body = this.world.createRigidBody(desc);
    const collider = this.R.ColliderDesc.ball(this.radius)
      .setRestitution(0)
      .setFriction(0.18)
      .setCollisionGroups(BIKE_GROUPS);
    this.world.createCollider(collider, body);
    this.bodies.set(racer.id, body);
    return body;
  }

  resolve(racers: readonly Racer[], dt: number): void {
    if (racers.length === 0) return;
    this.world.timestep = dt;
    const pending: Pending[] = [];

    for (const r of racers) {
      const s = r.sim.state;
      const body = this.bodyFor(r);

      // A respawn or reset moves the bike further than any legal single step.
      const stepDist = Math.hypot(s.x - r.prevX, s.z - r.prevZ);
      const maxStep = (Math.hypot(s.vLong, s.vLat) + 1) * dt + 0.05;
      if (stepDist > maxStep || s.crashed) {
        body.setTranslation({ x: s.x, y: 0, z: s.z }, true);
        body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        continue;
      }

      const fx = Math.sin(s.heading);
      const fz = -Math.cos(s.heading);
      const rx = Math.cos(s.heading);
      const rz = Math.sin(s.heading);
      const vx = fx * s.vLong + rx * s.vLat;
      const vz = fz * s.vLong + rz * s.vLat;
      // Always wake the body: a bike that idled on the grid (or in a pause) must
      // start moving again as soon as the sim does.
      body.setTranslation({ x: r.prevX, y: 0, z: r.prevZ }, true);
      body.setLinvel({ x: vx, y: 0, z: vz }, true);
      pending.push({ racer: r, body, vx, vz, fx, fz, rx, rz });
    }

    this.world.step();

    for (const p of pending) {
      const s = p.racer.sim.state;
      const tr = p.body.translation();
      const lv = p.body.linvel();
      const dvx = lv.x - p.vx;
      const dvz = lv.z - p.vz;
      s.x = tr.x;
      s.z = tr.z;
      s.vLong = Math.max(0, lv.x * p.fx + lv.z * p.fz);
      s.vLat = clamp(lv.x * p.rx + lv.z * p.rz, -this.maxSlip, this.maxSlip);
      // The velocity the wall removed is the impact speed.
      const impact = Math.hypot(dvx, dvz);
      if (impact > this.impactSpeed) p.racer.sim.triggerCrash('BARRIER', Math.sign(s.lean) || 1);
    }
  }
}
