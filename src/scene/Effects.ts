import {
  Color,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  PlaneGeometry,
  Quaternion,
  Scene,
  Vector3,
  type PerspectiveCamera,
} from 'three';
import type { Racer } from '../game/Race.ts';
import { makeSoftDiscTexture } from './procedural.ts';

const MAX_PARTICLES = 110;

interface Particle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  size: number;
  r: number;
  g: number;
  b: number;
  angle: number;
  spin: number;
}

const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v));

/**
 * Lightweight billboard particles: tire smoke under wheelspin and slides, dust when a
 * bike runs onto the grass, a crash burst and a cool puff under boost.
 */
export class RaceEffects {
  private readonly mesh: InstancedMesh;
  private readonly pool: Particle[] = [];
  private readonly emitAcc = new Map<number, number>();
  private readonly prevCrashed = new Map<number, boolean>();

  private readonly mat = new Matrix4();
  private readonly p = new Vector3();
  private readonly s = new Vector3();
  private readonly q = new Quaternion();
  private readonly qSpin = new Quaternion();
  private readonly zAxis = new Vector3(0, 0, 1);
  private readonly zero = new Matrix4().makeScale(0, 0, 0);
  private readonly col = new Color();
  private readonly tint = new Color();

  constructor(scene: Scene) {
    const geo = new PlaneGeometry(1, 1);
    const mat = new MeshBasicMaterial({
      map: makeSoftDiscTexture(),
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      toneMapped: true,
    });
    this.mesh = new InstancedMesh(geo, mat, MAX_PARTICLES);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.mesh.setMatrixAt(i, this.zero);
      this.mesh.setColorAt(i, this.col.setRGB(1, 1, 1));
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    scene.add(this.mesh);
  }

  /** Clear all particles (race restart, return to menu). */
  reset(): void {
    this.pool.length = 0;
    this.emitAcc.clear();
    this.prevCrashed.clear();
    for (let i = 0; i < MAX_PARTICLES; i++) this.mesh.setMatrixAt(i, this.zero);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  private spawn(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    size: number,
    r: number,
    g: number,
    b: number,
  ): void {
    if (this.pool.length >= MAX_PARTICLES) this.pool.shift();
    this.pool.push({
      x,
      y,
      z,
      vx,
      vy,
      vz,
      age: 0,
      life,
      size,
      r,
      g,
      b,
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 1.6,
    });
  }

  update(dt: number, racers: readonly Racer[], camera: PerspectiveCamera): void {
    // --- Emitters -------------------------------------------------------------------
    for (const r of racers) {
      const st = r.sim.state;
      const wasCrashed = this.prevCrashed.get(r.id) ?? false;
      if (st.crashed && !wasCrashed) {
        for (let i = 0; i < 9; i++) {
          const a = Math.random() * Math.PI * 2;
          const sp = 1.4 + Math.random() * 3.2;
          this.spawn(
            st.x + (Math.random() - 0.5) * 0.8,
            r.y + 0.15 + Math.random() * 0.3,
            st.z + (Math.random() - 0.5) * 0.8,
            Math.cos(a) * sp,
            0.8 + Math.random() * 1.4,
            Math.sin(a) * sp,
            0.8 + Math.random() * 0.6,
            0.9 + Math.random() * 0.8,
            0.74,
            0.7,
            0.6,
          );
        }
      }
      this.prevCrashed.set(r.id, st.crashed);
      if (st.crashed) continue;

      const speed = Math.hypot(st.vLong, st.vLat);
      let rate = 0;
      let kind = 0; // 1 smoke, 2 dust, 3 boost
      if (st.surface === 'grass' && speed > 4) {
        rate = 26;
        kind = 2;
      } else if ((st.sliding && speed > 7) || (st.wheelspin > 0.45 && speed < 24)) {
        rate = speed > 7 ? 24 : 14;
        kind = 1;
      } else if (st.boosting) {
        rate = 26;
        kind = 3;
      }
      if (rate === 0) {
        this.emitAcc.set(r.id, 0);
        continue;
      }
      const fx = Math.sin(st.heading);
      const fz = -Math.cos(st.heading);
      const rx = st.x - fx * 0.72;
      const rz = st.z - fz * 0.72;
      let acc = (this.emitAcc.get(r.id) ?? 0) + rate * dt;
      while (acc >= 1) {
        acc -= 1;
        if (kind === 1) {
          const grey = 0.8 + Math.random() * 0.12;
          this.spawn(rx, r.y + 0.16, rz, -fx * (1 + Math.random()) + (Math.random() - 0.5), 0.6 + Math.random() * 0.8, -fz * (1 + Math.random()) + (Math.random() - 0.5), 0.55 + Math.random() * 0.35, 0.55 + Math.random() * 0.35, grey, grey, grey + 0.02);
        } else if (kind === 2) {
          this.spawn(rx, r.y + 0.14, rz, -fx * (1.2 + Math.random() * 1.6) + (Math.random() - 0.5) * 0.8, 0.5 + Math.random() * 0.9, -fz * (1.2 + Math.random() * 1.6) + (Math.random() - 0.5) * 0.8, 0.65 + Math.random() * 0.4, 0.6 + Math.random() * 0.45, 0.58, 0.52, 0.38);
        } else {
          this.spawn(rx, r.y + 0.55, rz, -fx * 2.2 + (Math.random() - 0.5) * 0.4, 0.2, -fz * 2.2 + (Math.random() - 0.5) * 0.4, 0.22 + Math.random() * 0.1, 0.3 + Math.random() * 0.15, 0.45, 0.8, 1.0);
        }
      }
      this.emitAcc.set(r.id, acc);
    }

    // --- Integrate and write billboards ---------------------------------------------
    const camQ = camera.quaternion;
    for (let i = this.pool.length - 1; i >= 0; i--) {
      const p = this.pool[i];
      p.age += dt;
      if (p.age >= p.life) {
        this.pool[i] = this.pool[this.pool.length - 1];
        this.pool.pop();
        continue;
      }
      const drag = Math.exp(-2.2 * dt);
      p.vx *= drag;
      p.vz *= drag;
      p.vy += 0.5 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.angle += p.spin * dt;
    }
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (i >= this.pool.length) {
        this.mesh.setMatrixAt(i, this.zero);
        continue;
      }
      const p = this.pool[i];
      const t = p.age / p.life;
      const grow = 0.55 + 1.7 * t;
      const fade = 1 - clamp((t - 0.5) / 0.5, 0, 1);
      const size = Math.max(0.001, p.size * grow * fade);
      this.p.set(p.x, p.y, p.z);
      this.qSpin.setFromAxisAngle(this.zAxis, p.angle);
      this.q.copy(camQ).multiply(this.qSpin);
      this.s.set(size, size, 1);
      this.mat.compose(this.p, this.q, this.s);
      this.mesh.setMatrixAt(i, this.mat);
      this.tint.setRGB(p.r, p.g, p.b);
      this.mesh.setColorAt(i, this.tint);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}
