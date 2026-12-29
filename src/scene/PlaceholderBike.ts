import {
  BoxGeometry,
  CapsuleGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  SphereGeometry,
  TorusGeometry,
  Vector3,
  type BufferGeometry,
  type Material,
} from 'three';
import { TUNING } from '../config/tuning.ts';
import type { BikeState } from '../game/types.ts';

const OUTER_WHEEL_RADIUS = 0.31;
const FRONT_AXLE_Z = -0.71;
const REAR_AXLE_Z = 0.71;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const smoothstep = (value: number): number => {
  const t = clamp(value, 0, 1);
  return t * t * (3 - 2 * t);
};

function limb(from: Vector3, to: Vector3, radius: number, material: Material, unitCylinder: BufferGeometry): Mesh {
  const direction = new Vector3().subVectors(to, from);
  const mesh = new Mesh(unitCylinder, material);
  mesh.position.copy(from).addScaledVector(direction, 0.5);
  mesh.quaternion.copy(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), direction.clone().normalize()));
  mesh.scale.set(radius, direction.length(), radius);
  mesh.castShadow = true;
  return mesh;
}

/** Primitive-based placeholder sport bike with a rider silhouette. */
export class PlaceholderBike {
  readonly root = new Group();

  private readonly leanPivot = new Group();
  private readonly frontSteer = new Group();
  private readonly frontSpin = new Group();
  private readonly rearSpin = new Group();
  private readonly tailMaterial: MeshStandardMaterial;
  private readonly head = new Group();
  private wheelAngle = 0;
  private rearWheelAngle = 0;

  constructor(options: { color?: number } = {}) {
    const unitCylinder = new CylinderGeometry(1, 1, 1, 8);

    const paint = new MeshStandardMaterial({ color: options.color ?? 0xe33b25, roughness: 0.32, metalness: 0.25 });
    const pearl = new MeshStandardMaterial({ color: 0xefece4, roughness: 0.35, metalness: 0.15 });
    const carbon = new MeshStandardMaterial({ color: 0x17191c, roughness: 0.48, metalness: 0.35 });
    const rubber = new MeshStandardMaterial({ color: 0x101112, roughness: 0.86, metalness: 0 });
    const metal = new MeshStandardMaterial({ color: 0x9aa1a8, roughness: 0.3, metalness: 0.85 });
    const metalDark = new MeshStandardMaterial({ color: 0x3b4046, roughness: 0.42, metalness: 0.7 });
    const suit = new MeshStandardMaterial({ color: 0x1d222a, roughness: 0.7, metalness: 0.05 });
    const suitAccent = new MeshStandardMaterial({ color: 0xe9e5db, roughness: 0.65, metalness: 0.02 });
    const visor = new MeshStandardMaterial({ color: 0x0e141a, roughness: 0.12, metalness: 0.6 });
    const screen = new MeshStandardMaterial({
      color: 0x25343e,
      roughness: 0.12,
      metalness: 0.3,
      transparent: true,
      opacity: 0.55,
    });
    this.tailMaterial = new MeshStandardMaterial({
      color: 0x2a0605,
      emissive: 0xff2a1a,
      emissiveIntensity: 0.35,
      roughness: 0.4,
    });

    const add = (mesh: Mesh, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): Mesh => {
      mesh.position.set(x, y, z);
      mesh.rotation.set(rx, ry, rz);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.leanPivot.add(mesh);
      return mesh;
    };

    // --- Wheels -------------------------------------------------------------
    const makeWheel = (front: boolean): { spin: Group; assembly: Group } => {
      const spin = new Group();
      const tire = new Mesh(new TorusGeometry(0.245, 0.065, 12, 28), rubber);
      tire.rotation.y = Math.PI / 2;
      tire.castShadow = true;
      spin.add(tire);

      const rim = new Mesh(new TorusGeometry(0.168, 0.032, 8, 24), metalDark);
      rim.rotation.y = Math.PI / 2;
      spin.add(rim);

      for (let i = 0; i < 5; i++) {
        const spoke = new Mesh(new BoxGeometry(0.026, 0.33, 0.034), metalDark);
        spoke.rotation.x = (i * Math.PI) / 5;
        spin.add(spoke);
      }

      const hub = new Mesh(new CylinderGeometry(0.052, 0.052, 0.15, 14), metal);
      hub.rotation.z = Math.PI / 2;
      spin.add(hub);

      if (front) {
        const disc = new Mesh(new CylinderGeometry(0.14, 0.14, 0.014, 24), metal);
        disc.rotation.z = Math.PI / 2;
        disc.position.x = 0.075;
        spin.add(disc);
      }

      const assembly = new Group();
      assembly.add(spin);
      return { spin, assembly };
    };

    this.rearSpin.position.set(0, OUTER_WHEEL_RADIUS, REAR_AXLE_Z);
    this.rearSpin.add(makeWheel(false).assembly);
    this.leanPivot.add(this.rearSpin);

    const frontWheel = makeWheel(true);
    this.frontSpin = frontWheel.spin;
    this.frontSteer.position.set(0, OUTER_WHEEL_RADIUS, FRONT_AXLE_Z);
    this.frontSteer.add(this.frontSpin);
    this.leanPivot.add(this.frontSteer);

    // --- Chassis ------------------------------------------------------------
    add(new Mesh(new BoxGeometry(0.34, 0.34, 0.46), metalDark), 0, 0.5, 0.02);

    const tank = add(new Mesh(new SphereGeometry(0.3, 20, 12), paint), 0, 0.86, -0.1);
    tank.scale.set(0.8, 0.72, 1.42);

    const seat = add(new Mesh(new BoxGeometry(0.29, 0.09, 0.58), carbon), 0, 0.87, 0.47);
    seat.rotation.x = 0.04;

    const tail = add(new Mesh(new BoxGeometry(0.24, 0.15, 0.46), paint), 0, 0.93, 0.81);
    tail.rotation.x = -0.13;

    add(new Mesh(new BoxGeometry(0.17, 0.035, 0.04), this.tailMaterial), 0, 0.965, 1.04);

    const belly = add(new Mesh(new BoxGeometry(0.32, 0.11, 0.4), carbon), 0, 0.35, 0.0);
    belly.rotation.x = 0.03;

    // Side fairing panels.
    for (const side of [-1, 1]) {
      const panel = add(new Mesh(new BoxGeometry(0.06, 0.34, 0.5), paint), side * 0.2, 0.6, -0.26);
      panel.rotation.z = side * 0.14;
      panel.rotation.x = 0.22;
    }

    const nose = add(new Mesh(new SphereGeometry(0.25, 18, 12), paint), 0, 0.83, -0.64);
    nose.scale.set(0.92, 1.0, 1.2);

    const windscreen = add(new Mesh(new SphereGeometry(0.2, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), screen), 0, 0.93, -0.68);
    windscreen.scale.set(0.85, 0.85, 1.7);
    windscreen.rotation.x = 0.5;

    const headlight = add(new Mesh(new BoxGeometry(0.22, 0.075, 0.04), pearl), 0, 0.87, -0.925);
    headlight.rotation.x = -0.25;

    // Front fork, swingarm, exhaust and clip-on bars.
    for (const side of [-1, 1]) {
      add(new Mesh(new CylinderGeometry(0.032, 0.036, 0.78, 10), metal), side * 0.115, 0.64, FRONT_AXLE_Z + 0.15, 0.42);
      add(new Mesh(new BoxGeometry(0.055, 0.075, 0.52), metalDark), side * 0.145, 0.42, 0.44, 0.08);
    }
    add(new Mesh(new BoxGeometry(0.3, 0.07, 0.16), carbon), 0, 0.78, FRONT_AXLE_Z + 0.16);
    add(new Mesh(new CylinderGeometry(0.058, 0.075, 0.56, 12), metal), 0.2, 0.43, 0.5, Math.PI / 2 - 0.18);
    add(new Mesh(new CylinderGeometry(0.03, 0.03, 0.66, 10), carbon), 0, 1.0, -0.49, 0, 0, Math.PI / 2);
    for (const side of [-1, 1]) {
      add(new Mesh(new CylinderGeometry(0.038, 0.038, 0.1, 10), rubber), side * 0.3, 1.0, -0.49, 0, 0, Math.PI / 2);
    }

    // Rear hugger / chain hint.
    add(new Mesh(new BoxGeometry(0.04, 0.04, 0.56), metalDark), 0.14, 0.39, 0.44, 0.1);

    // --- Rider placeholder ----------------------------------------------------
    add(new Mesh(new CapsuleGeometry(0.16, 0.36, 6, 12), suit), 0, 1.3, 0.08, -0.78);
    add(new Mesh(new BoxGeometry(0.3, 0.06, 0.3), suitAccent), 0, 1.19, 0.02, -0.78);
    const headShell = new Mesh(new SphereGeometry(0.158, 20, 14), pearl);
    headShell.position.set(0, 1.64, -0.22);
    headShell.castShadow = true;
    this.head.add(headShell);
    const visorMesh = new Mesh(new BoxGeometry(0.225, 0.075, 0.09), visor);
    visorMesh.position.set(0, 1.66, -0.355);
    visorMesh.rotation.x = 0.12;
    this.head.add(visorMesh);
    // Helmet stripe in team colour.
    const stripe = new Mesh(new BoxGeometry(0.07, 0.02, 0.26), paint);
    stripe.position.set(0, 1.795, -0.22);
    this.head.add(stripe);
    this.leanPivot.add(this.head);

    for (const side of [-1, 1]) {
      const shoulder = new Vector3(side * 0.19, 1.43, -0.02);
      const elbow = new Vector3(side * 0.25, 1.2, -0.22);
      const grip = new Vector3(side * 0.29, 1.01, -0.48);
      this.leanPivot.add(limb(shoulder, elbow, 0.058, suit, unitCylinder));
      this.leanPivot.add(limb(elbow, grip, 0.05, suit, unitCylinder));

      const hip = new Vector3(side * 0.15, 1.0, 0.38);
      const knee = new Vector3(side * 0.22, 0.77, 0.08);
      const foot = new Vector3(side * 0.22, 0.48, 0.33);
      this.leanPivot.add(limb(hip, knee, 0.075, suit, unitCylinder));
      this.leanPivot.add(limb(knee, foot, 0.062, suitAccent, unitCylinder));
      const boot = new Mesh(new BoxGeometry(0.1, 0.1, 0.24), carbon);
      boot.position.set(side * 0.22, 0.44, 0.34);
      boot.castShadow = true;
      this.leanPivot.add(boot);
    }

    this.root.add(this.leanPivot);
  }

  /** Hide the rider's head when the camera sits inside the helmet. */
  setHelmetView(hidden: boolean): void {
    this.head.visible = !hidden;
  }

  update(state: BikeState, dt: number, groundY = 0): void {
    this.root.position.set(state.x, groundY, state.z);
    this.root.rotation.y = -state.heading;

    const speedFactor = clamp(Math.abs(state.vLong) / 65, 0, 1);
    const steerVisual = state.steer * 0.3 * (1 - 0.78 * speedFactor);
    this.frontSteer.rotation.y = -steerVisual;

    if (!state.crashed) {
      this.wheelAngle += (state.vLong / TUNING.bike.wheelRadius) * dt;
      this.rearWheelAngle += (state.vLong * (1 + state.wheelspin * 0.9) / TUNING.bike.wheelRadius) * dt;
      this.frontSpin.rotation.x = -this.wheelAngle;
      this.rearSpin.rotation.x = -this.rearWheelAngle;
    }

    let roll = state.lean;
    if (state.crashed) {
      const elapsed = TUNING.crash.respawnDelay - state.crashTimer;
      const fall = smoothstep(elapsed / TUNING.crash.crashAnimationTime);
      roll = state.crashRollDir * (Math.abs(state.lean) + (1.36 - Math.abs(state.lean)) * fall);
    }
    const pitch = state.crashed ? 0 : clamp(state.aLongSmooth * 0.0045, -0.055, 0.04);
    this.leanPivot.rotation.set(pitch, 0, -roll);
    // Lift the leaning bike slightly so the tires do not sink into the asphalt.
    this.leanPivot.position.y = OUTER_WHEEL_RADIUS * (1 - Math.cos(roll));

    const brake = state.crashed ? 0 : Math.max(state.inputFrontBrake, state.inputRearBrake);
    this.tailMaterial.emissiveIntensity = 0.3 + brake * 3.4;
  }
}
