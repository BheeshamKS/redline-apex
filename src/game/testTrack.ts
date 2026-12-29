import { TUNING } from '../config/tuning.ts';
import type { BarrierSegment, StartPoint } from './types.ts';

// Flat Stage 1 handling pad. Stage 2 replaces this with the 3 km circuit.
export interface Rect {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export const STRAIGHT: Rect = { minX: -18, maxX: 18, minZ: -780, maxZ: 700 };
export const APRON: Rect = { minX: 18, maxX: 300, minZ: 180, maxZ: 480 };
export const RUNOFF = 16;
export const START: StartPoint = { x: 0, z: 620, heading: 0 };
export const SKIDPAD = { x: 192, z: 330, radius: 40 };
export const SLALOM_X = 84;
export const SLALOM_Z = [448, 410, 372, 334, 296, 258, 220];
export const STRAIGHT_LENGTH = STRAIGHT.maxZ - STRAIGHT.minZ;
export const START_LINE_Z = START.z;
export const MARKER_INTERVAL = 100;

// Closed run-off outline around the L-shaped asphalt area, offset by RUNOFF.
const OUTLINE: [number, number][] = [
  [STRAIGHT.minX - RUNOFF, STRAIGHT.maxZ + RUNOFF],
  [STRAIGHT.minX - RUNOFF, STRAIGHT.minZ - RUNOFF],
  [STRAIGHT.maxX + RUNOFF, STRAIGHT.minZ - RUNOFF],
  [STRAIGHT.maxX + RUNOFF, APRON.minZ - RUNOFF],
  [APRON.maxX + RUNOFF, APRON.minZ - RUNOFF],
  [APRON.maxX + RUNOFF, APRON.maxZ + RUNOFF],
  [STRAIGHT.maxX + RUNOFF, APRON.maxZ + RUNOFF],
  [STRAIGHT.maxX + RUNOFF, STRAIGHT.maxZ + RUNOFF],
];

export const BARRIERS: readonly BarrierSegment[] = OUTLINE.map((point, index) => {
  const next = OUTLINE[(index + 1) % OUTLINE.length];
  return {
    ax: point[0],
    az: point[1],
    bx: next[0],
    bz: next[1],
    radius: TUNING.collision.barrierRadius,
  };
});

export function inRect(rect: Rect, x: number, z: number): boolean {
  return x >= rect.minX && x <= rect.maxX && z >= rect.minZ && z <= rect.maxZ;
}

export function isOnAsphalt(x: number, z: number): boolean {
  return inRect(STRAIGHT, x, z) || inRect(APRON, x, z);
}
