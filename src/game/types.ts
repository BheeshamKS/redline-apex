import type { SurfaceName, Tuning } from '../config/tuning.ts';

export type { SurfaceName, Tuning };

export interface BikeInput {
  throttle: number; // 0..1
  frontBrake: number; // 0..1
  rearBrake: number; // 0..1
  steer: number; // -1 left .. +1 right
  boost: boolean;
}

export interface BarrierSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  radius: number;
}

export interface StartPoint {
  x: number;
  z: number;
  heading: number;
}

export interface BikeWorld {
  barriers: readonly BarrierSegment[];
  onAsphalt: (x: number, z: number) => boolean;
  start: StartPoint;
  /** Forward rise per metre travelled: positive uphill, negative downhill. */
  slopeAt?: (x: number, z: number, heading: number) => number;
  /** Road-following respawn heading, or null when the point is not a safe place to respawn. */
  respawnHeading?: (x: number, z: number, preferred: number) => number | null;
  /** Optional stricter test for a place where a crash respawn is safe (well inside the road). */
  canRespawn?: (x: number, z: number) => boolean;
  tune?: Tuning;
}

export interface BikeState {
  x: number;
  z: number;
  heading: number; // rad, 0 = toward -Z, positive turns right

  vLong: number; // m/s along heading
  vLat: number; // m/s to the right of heading
  yawRate: number; // rad/s
  lean: number; // rad, positive = right
  steer: number; // filtered, -1..1

  gearIndex: number;
  gear: number;
  rpm: number;
  wheelRpm: number;
  shiftTimer: number;
  shiftCooldown: number;
  downshiftCooldown: number;
  shiftDirection: number; // -1 down, 0 none, +1 up

  throttle: number;
  inputFrontBrake: number;
  inputRearBrake: number;
  boost: number; // 0..capacity
  boostCooldown: number;
  boosting: boolean;

  surface: SurfaceName;
  frontLoad: number; // N
  rearLoad: number; // N
  frontGrip: number; // 0..1 of lateral demand the front can hold
  rearGrip: number; // 0..1 of lateral demand the rear can hold
  frontLocked: boolean;
  rearLocked: boolean;
  wheelspin: number; // 0..1.5
  sliding: boolean;
  gripLossTime: number;

  aLong: number; // m/s2
  aLat: number; // m/s2
  aLongSmooth: number;

  crashed: boolean;
  crashTimer: number;
  crashReason: string;
  crashRollDir: number;
  crashCount: number;
  teleportId: number;
  slope: number; // rise per metre along the current heading

  safeX: number;
  safeZ: number;
  safeHeading: number;
}

export const NEUTRAL_INPUT: BikeInput = {
  throttle: 0,
  frontBrake: 0,
  rearBrake: 0,
  steer: 0,
  boost: false,
};
