import { PerspectiveCamera, Vector3 } from 'three';
import { TUNING } from '../config/tuning.ts';
import type { BikeState } from '../game/types.ts';

export type CameraMode = 'chase' | 'helmet';

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/**
 * Race camera: speed-driven chase view or helmet view (C toggles), with speed FOV,
 * grass rumble, crash shake and a soft orbit for the menu.
 */
export class CameraRig {
  readonly camera: PerspectiveCamera;
  mode: CameraMode = 'chase';

  private heightAt: (x: number, z: number) => number = () => 0;
  private readonly anchor = new Vector3();
  private readonly offset = new Vector3();
  private readonly lookOffset = new Vector3();
  private readonly targetOffset = new Vector3();
  private readonly targetLookOffset = new Vector3();
  private readonly lookTarget = new Vector3();
  private readonly forward = new Vector3();
  private lastTeleportId = -1;
  private kick = 0; // crash shake amplitude, m
  private initialized = false;

  constructor(aspect: number) {
    const c = TUNING.camera;
    this.camera = new PerspectiveCamera(c.fov, aspect, c.near, c.far);
    this.camera.rotation.order = 'YXZ';
    this.camera.position.set(0, 4, 12);
  }

  setHeightSource(fn: (x: number, z: number) => number): void {
    this.heightAt = fn;
    this.initialized = false;
  }

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  toggleMode(): CameraMode {
    this.mode = this.mode === 'chase' ? 'helmet' : 'chase';
    this.initialized = false;
    return this.mode;
  }

  /** Shake impulse on a crash or a hard landing. */
  addShake(metres: number): void {
    this.kick = Math.min(0.25, this.kick + metres);
  }

  /** First frame after a teleport, race start or camera switch: cut, do not glide. */
  cut(): void {
    this.initialized = false;
  }

  update(dt: number, state: BikeState, speedKmh: number, time: number, onGrass: boolean): void {
    const c = TUNING.camera;
    const speed = clamp(speedKmh, 0, 300);
    const speedFrac = speed / 280;
    this.forward.set(Math.sin(state.heading), 0, -Math.cos(state.heading));

    // Shake amplitude: idle engine buzz, speed, surface and crash impulse.
    this.kick *= Math.exp(-4.5 * dt);
    const amp =
      c.shakeBase +
      c.shakeSpeed * speedFrac * speedFrac +
      (onGrass ? c.shakeSpeed * c.shakeGrass * clamp(speed / 120, 0, 1) : 0) +
      this.kick;
    const shakeX = (Math.sin(time * 61.3) + Math.sin(time * 103.1 + 1.7) * 0.6) * amp;
    const shakeY = (Math.sin(time * 73.9 + 0.5) + Math.sin(time * 127.3) * 0.5) * amp * 0.8;
    const shakeRoll = (Math.sin(time * 47.1 + 2.1) + Math.sin(time * 89.3) * 0.5) * amp * 0.12;
    const roll = state.crashed ? 0 : clamp(state.lean, -0.9, 0.9);

    if (this.mode === 'helmet') {
      const ground = this.heightAt(state.x, state.z);
      // Eye sits just behind the visor; the bike disappears under the camera.
      this.camera.position.set(state.x, ground + c.helmetEyeHeight, state.z);
      this.camera.position.addScaledVector(this.forward, -c.helmetEyeForward);
      this.camera.position.x += shakeX * 0.5;
      this.camera.position.y += shakeY * 0.6;
      // Heading 0 faces -Z, so camera yaw = -heading; pitch looks slightly down.
      const pitch = c.helmetPitch - clamp(state.lean, -0.9, 0.9) * 0.04 + shakeY * 0.05;
      this.camera.rotation.set(pitch, -state.heading, roll * c.helmetRoll + shakeRoll);
      const fov = c.helmetFov + c.fovSpeedGain * 0.55 * Math.pow(speedFrac, 1.5);
      if (Math.abs(this.camera.fov - fov) > 0.01) {
        this.camera.fov = fov;
        this.camera.updateProjectionMatrix();
      }
      this.initialized = true;
      return;
    }

    // --- Chase camera -----------------------------------------------------------
    const distance = c.distance + speed * c.distanceGain;
    const height = c.height + speed * c.heightGain;
    const lookAhead = c.lookAhead + speed * c.lookAheadGain;

    // Smooth the camera OFFSET from the bike, not its world position: smoothing a
    // world position makes the camera trail further behind at higher speeds.
    this.anchor.set(state.x, this.heightAt(state.x, state.z), state.z);
    this.targetOffset.copy(this.forward).multiplyScalar(-distance);
    this.targetOffset.y = height;
    this.targetLookOffset.copy(this.forward).multiplyScalar(lookAhead);
    this.targetLookOffset.y = c.lookHeight;

    const snap = state.teleportId !== this.lastTeleportId || !this.initialized;
    if (snap) {
      this.lastTeleportId = state.teleportId;
      this.offset.copy(this.targetOffset);
      this.lookOffset.copy(this.targetLookOffset);
      this.initialized = true;
    } else {
      this.offset.lerp(this.targetOffset, 1 - Math.exp(-c.positionResponse * dt));
      this.lookOffset.lerp(this.targetLookOffset, 1 - Math.exp(-c.lookResponse * dt));
    }

    this.camera.position.copy(this.anchor).add(this.offset);
    this.camera.position.x += shakeX;
    this.camera.position.y += shakeY;
    this.lookTarget.copy(this.anchor).add(this.lookOffset);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.lookTarget);
    this.camera.rotateZ(roll * c.rollFactor + shakeRoll);

    const fov = c.fov + c.fovSpeedGain * Math.pow(speedFrac, 1.4);
    if (Math.abs(this.camera.fov - fov) > 0.01) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }

  /** Slow orbit over the start area for the title screen. */
  cinematic(time: number, centre: { x: number; y: number; z: number }): void {
    const angle = time * 0.1 + 0.5;
    const radius = 15;
    const x = centre.x + Math.sin(angle) * radius + 3;
    const z = centre.z - 3 + Math.cos(angle) * radius;
    const y = Math.max(centre.y, this.heightAt(x, z)) + 2.0 + Math.sin(time * 0.23) * 0.35;
    this.camera.position.set(x, y, z);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(centre.x, centre.y + 1.1, centre.z - 12);
    if (Math.abs(this.camera.fov - TUNING.camera.fov) > 0.01) {
      this.camera.fov = TUNING.camera.fov;
      this.camera.updateProjectionMatrix();
    }
    this.initialized = false;
  }
}
