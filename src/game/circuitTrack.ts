import { CatmullRomCurve3, Vector3 } from 'three';
import { TUNING } from '../config/tuning.ts';
import type { BarrierSegment, StartPoint } from './types.ts';

// Circuit layout: a closed clockwise loop with a long start straight, fast sweepers,
// a back straight, two tight hairpin loops and flowing elevation changes.
// Coordinates are metres: +X east, +Z south. Travel on the start straight is toward -Z.
const SCALE = 1.1;
const RAW_POINTS: [number, number, number][] = [
  [0, 0.4, 190], // 0  after the last corner, start of the west straight
  [0, 0.4, 120], // 1  start / finish line
  [0, 0.6, 0],
  [0, 1.8, -130],
  [0, 3.4, -250],
  [0, 5.0, -338], // 5  turn 1 entry
  [16, 6.2, -408],
  [58, 7.0, -458],
  [122, 7.4, -478],
  [190, 7.2, -466], // 9  north section heading east
  [250, 6.6, -462],
  [310, 5.8, -440], // 11 turn 2 sweeper
  [355, 5.0, -392],
  [382, 4.0, -325],
  [390, 3.2, -240], // 14 east back straight, heading south
  [390, 2.2, -130],
  [390, 1.4, -30],
  [390, 1.0, 20], // 17 hairpin 1 exit lane joins here
  [388, 0.9, 48],
  [372, 0.8, 72],
  [342, 0.8, 80],
  [310, 0.8, 80],
  [282, 0.8, 80], // 22 hairpin 1 entry lane, heading west
  [258, 0.9, 84],
  [240, 1.0, 102],
  [240, 1.1, 122],
  [256, 1.2, 138],
  [280, 1.3, 142],
  [300, 1.3, 142],
  [335, 1.3, 142], // 29 hairpin 1 exit lane, heading east
  [366, 1.5, 154],
  [384, 1.8, 174],
  [390, 2.0, 198], // 32 east straight resumes, heading south
  [390, 2.2, 240],
  [386, 2.2, 300],
  [372, 2.0, 345], // 35 turn 3 sweeper
  [342, 1.6, 380],
  [300, 1.2, 397],
  [255, 0.9, 400], // 38 south straight, heading west
  [215, 0.8, 400],
  [185, 0.8, 398], // 40 hairpin 2 entry approach
  [168, 0.8, 388],
  [154, 0.8, 368],
  [148, 0.9, 342],
  [148, 1.0, 322], // 44 hairpin 2 entry lane, heading north
  [140, 1.2, 302],
  [122, 1.5, 291],
  [102, 1.8, 295],
  [88, 2.1, 312],
  [86, 2.2, 334],
  [86, 2.2, 350], // 50 hairpin 2 exit lane, heading south
  [80, 2.0, 370],
  [62, 1.6, 386],
  [38, 1.2, 395],
  [10, 0.9, 397], // 54 south straight resumes, heading west
  [-22, 0.7, 384], // 55 turn 4 sweeper back to the west straight
  [-44, 0.6, 355],
  [-52, 0.5, 316],
  [-46, 0.4, 272],
  [-28, 0.4, 232],
  [-8, 0.4, 205],
];

const START_CONTROL_POINT = 2;
const SAMPLE_COUNT = 1900;
const GRID_CELL = 24;
const BARRIER_STRIDE = 3; // samples between barrier points

export interface TrackSample {
  x: number;
  y: number;
  z: number;
  tx: number; // unit tangent (direction of travel)
  tz: number;
  nx: number; // unit right normal
  nz: number;
  s: number; // distance along the centre line, m
  curvature: number; // signed 1/m, positive = right turn
  grade: number; // dy/ds
}

export interface BarrierPoint {
  x: number;
  y: number;
  z: number;
  heading: number;
}

export interface NearestInfo {
  index: number;
  s: number;
  d: number; // lateral offset, positive = right of travel
  dist: number; // 2D distance to the centre line
}

export interface GridPose extends StartPoint {
  y: number;
}

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));
const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

/** Closed racing circuit: sampled centre line, elevation, barriers, grid and racing line. */
export class Circuit {
  readonly samples: readonly TrackSample[];
  readonly length: number;
  readonly halfWidth: number;
  readonly runoff: number;
  readonly barrierOffset: number;

  readonly lineX: Float32Array;
  readonly lineZ: Float32Array;
  readonly lineOffset: Float32Array;
  readonly lineCurvature: Float32Array;

  readonly barrierLeft: readonly BarrierPoint[];
  readonly barrierRight: readonly BarrierPoint[];
  readonly barriers: readonly BarrierSegment[];

  readonly startS: number;
  readonly startLine: { x: number; y: number; z: number; heading: number };

  private readonly grid = new Map<number, number[]>();
  private readonly worldStart: GridPose;

  constructor() {
    const control = RAW_POINTS.map(([x, y, z]) => new Vector3(x * SCALE, y, z * SCALE));
    const curve = new CatmullRomCurve3(control, true, 'centripetal');
    const points = curve.getSpacedPoints(SAMPLE_COUNT);
    points.pop(); // closed curve repeats the first point

    // Reparameterise by horizontal distance so station s is usable for lap progress.
    const rawS: number[] = [0];
    for (let i = 1; i < points.length; i++) {
      rawS.push(rawS[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z));
    }
    const rawLength = rawS[rawS.length - 1] + Math.hypot(points[0].x - points[points.length - 1].x, points[0].z - points[points.length - 1].z);
    const count = points.length;
    this.length = rawLength;

    // Resample at a uniform horizontal spacing.
    const spacing = rawLength / count;
    const sampleCount = count;
    const xs = new Float32Array(sampleCount);
    const ys = new Float32Array(sampleCount);
    const zs = new Float32Array(sampleCount);
    let seg = 0;
    for (let i = 0; i < sampleCount; i++) {
      const target = i * spacing;
      while (seg < count - 1 && rawS[seg + 1] < target) seg++;
      const s0 = rawS[seg];
      const s1 = seg + 1 < count ? rawS[seg + 1] : rawLength;
      const f = s1 > s0 ? (target - s0) / (s1 - s0) : 0;
      const a = points[seg];
      const b = points[(seg + 1) % count];
      xs[i] = a.x + (b.x - a.x) * f;
      ys[i] = a.y + (b.y - a.y) * f;
      zs[i] = a.z + (b.z - a.z) * f;
    }

    // Tangents, normals, curvature and grade from neighbouring samples.
    const samples: TrackSample[] = [];
    for (let i = 0; i < sampleCount; i++) {
      const prev = (i - 1 + sampleCount) % sampleCount;
      const next = (i + 1) % sampleCount;
      const dx = xs[next] - xs[prev];
      const dz = zs[next] - zs[prev];
      const len = Math.hypot(dx, dz) || 1;
      const tx = dx / len;
      const tz = dz / len;
      const nx = -tz;
      const nz = tx;
      samples.push({ x: xs[i], y: ys[i], z: zs[i], tx, tz, nx, nz, s: i * spacing, curvature: 0, grade: 0 });
    }
    // Signed curvature over a 4-sample span, smoothed over a small window.
    const rawCurv = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      const a = (i - 2 + sampleCount) % sampleCount;
      const b = (i + 2) % sampleCount;
      const ha = Math.atan2(samples[a].tx, -samples[a].tz);
      const hb = Math.atan2(samples[b].tx, -samples[b].tz);
      rawCurv[i] = wrapAngle(hb - ha) / (4 * spacing);
    }
    for (let i = 0; i < sampleCount; i++) {
      let sum = 0;
      for (let k = -2; k <= 2; k++) sum += rawCurv[(i + k + sampleCount) % sampleCount];
      samples[i].curvature = sum / 5;
      const prevY = samples[(i - 1 + sampleCount) % sampleCount].y;
      const nextY = samples[(i + 1) % sampleCount].y;
      samples[i].grade = (nextY - prevY) / (2 * spacing);
    }
    this.samples = samples;

    // Spatial hash for nearest-sample lookups.
    for (let i = 0; i < sampleCount; i++) {
      const key = this.cellKey(Math.floor(samples[i].x / GRID_CELL), Math.floor(samples[i].z / GRID_CELL));
      let list = this.grid.get(key);
      if (!list) {
        list = [];
        this.grid.set(key, list);
      }
      list.push(i);
    }

    this.halfWidth = 6;
    this.runoff = 8;
    this.barrierOffset = this.halfWidth + this.runoff;

    // Start / finish line at the marked control point.
    const startRaw = control[START_CONTROL_POINT];
    let startIndex = 0;
    let best = Infinity;
    for (let i = 0; i < sampleCount; i++) {
      const d = Math.hypot(samples[i].x - startRaw.x, samples[i].z - startRaw.z);
      if (d < best) {
        best = d;
        startIndex = i;
      }
    }
    const startSample = samples[startIndex];
    this.startS = startSample.s;
    this.startLine = {
      x: startSample.x,
      y: startSample.y,
      z: startSample.z,
      heading: Math.atan2(startSample.tx, -startSample.tz),
    };

    // Barriers on both sides, following the road elevation.
    const barrierLeft: BarrierPoint[] = [];
    const barrierRight: BarrierPoint[] = [];
    for (let i = 0; i < sampleCount; i += BARRIER_STRIDE) {
      const c = samples[i];
      const heading = Math.atan2(c.tx, -c.tz);
      barrierRight.push({
        x: c.x + c.nx * this.barrierOffset,
        y: c.y,
        z: c.z + c.nz * this.barrierOffset,
        heading,
      });
      barrierLeft.push({
        x: c.x - c.nx * this.barrierOffset,
        y: c.y,
        z: c.z - c.nz * this.barrierOffset,
        heading,
      });
    }
    this.barrierLeft = barrierLeft;
    this.barrierRight = barrierRight;
    const barriers: BarrierSegment[] = [];
    const addLoop = (pts: readonly BarrierPoint[]): void => {
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        barriers.push({ ax: a.x, az: a.z, bx: b.x, bz: b.z, radius: TUNING.collision.barrierRadius });
      }
    };
    addLoop(barrierLeft);
    addLoop(barrierRight);
    this.barriers = barriers;

    // Racing line: relax the centre line toward the inside of corners inside the corridor.
    const maxOffset = TUNING.ai.lineOffsetLimit;
    const d = new Float32Array(sampleCount);
    const px = new Float32Array(sampleCount);
    const pz = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      px[i] = samples[i].x;
      pz[i] = samples[i].z;
    }
    const ITERATIONS = 520;
    const RELAX = 0.3;
    for (let it = 0; it < ITERATIONS; it++) {
      for (let i = 0; i < sampleCount; i++) {
        const a = (i - 1 + sampleCount) % sampleCount;
        const b = (i + 1) % sampleCount;
        const mx = (px[a] + px[b]) * 0.5;
        const mz = (pz[a] + pz[b]) * 0.5;
        const qx = px[i] + (mx - px[i]) * RELAX;
        const qz = pz[i] + (mz - pz[i]) * RELAX;
        const c = samples[i];
        const off = clamp((qx - c.x) * c.nx + (qz - c.z) * c.nz, -maxOffset, maxOffset);
        d[i] = off;
        px[i] = c.x + c.nx * off;
        pz[i] = c.z + c.nz * off;
      }
    }
    this.lineX = px;
    this.lineZ = pz;
    this.lineOffset = d;

    // Curvature of the racing line (station-based, 2-sample spans, lightly smoothed).
    const lineCurv = new Float32Array(sampleCount);
    const headingOf = (i: number): number => {
      const a = (i - 1 + sampleCount) % sampleCount;
      const b = (i + 1) % sampleCount;
      return Math.atan2(px[b] - px[a], -(pz[b] - pz[a]));
    };
    const rawLineCurv = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      const h0 = headingOf(i - 1);
      const h1 = headingOf(i + 1);
      rawLineCurv[i] = wrapAngle(h1 - h0) / (2 * spacing);
    }
    for (let i = 0; i < sampleCount; i++) {
      let sum = 0;
      for (let k = -2; k <= 2; k++) sum += rawLineCurv[(i + k + sampleCount) % sampleCount];
      lineCurv[i] = sum / 5;
    }
    this.lineCurvature = lineCurv;

    this.worldStart = this.gridPose(TUNING.race.racers - 1);
  }

  private cellKey(cx: number, cz: number): number {
    return (cx + 2048) * 4096 + (cz + 2048);
  }

  private nearestIndex(x: number, z: number, hint: number): number {
    const samples = this.samples;
    const n = samples.length;
    if (hint >= 0) {
      let best = -1;
      let bestD = Infinity;
      for (let k = -28; k <= 28; k++) {
        const i = (hint + k + n) % n;
        const dx = x - samples[i].x;
        const dz = z - samples[i].z;
        const d = dx * dx + dz * dz;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      return best;
    }
    const cx = Math.floor(x / GRID_CELL);
    const cz = Math.floor(z / GRID_CELL);
    let best = -1;
    let bestD = Infinity;
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const list = this.grid.get(this.cellKey(cx + ox, cz + oz));
        if (!list) continue;
        for (const i of list) {
          const dx = x - samples[i].x;
          const dz = z - samples[i].z;
          const d = dx * dx + dz * dz;
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        }
      }
    }
    if (best < 0) {
      for (let i = 0; i < n; i++) {
        const dx = x - samples[i].x;
        const dz = z - samples[i].z;
        const d = dx * dx + dz * dz;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
    }
    return best;
  }

  nearest(x: number, z: number, hint = -1): NearestInfo {
    const samples = this.samples;
    const index = this.nearestIndex(x, z, hint);
    const c = samples[index];
    const ox = x - c.x;
    const oz = z - c.z;
    const d = ox * c.nx + oz * c.nz;
    const along = ox * c.tx + oz * c.tz;
    let s = c.s + along;
    if (s < 0) s += this.length;
    else if (s >= this.length) s -= this.length;
    return { index, s, d, dist: Math.hypot(ox, oz) };
  }

  isOnAsphalt(x: number, z: number): boolean {
    const n = this.nearest(x, z);
    return Math.abs(n.d) <= this.halfWidth;
  }

  heightAt(x: number, z: number): number {
    const n = this.nearest(x, z);
    return this.samples[n.index].y;
  }

  /** Forward rise per metre travelled: positive uphill, negative downhill. */
  slopeAt(x: number, z: number, heading: number): number {
    const n = this.nearest(x, z);
    const c = this.samples[n.index];
    const align = Math.sin(heading) * c.tx - Math.cos(heading) * c.tz;
    return c.grade * align;
  }

  /** Heading that follows the road at this point, or null when the point is off the asphalt. */
  respawnHeading(x: number, z: number): number | null {
    const n = this.nearest(x, z);
    if (Math.abs(n.d) > this.halfWidth - 0.5) return null;
    const c = this.samples[n.index];
    return Math.atan2(c.tx, -c.tz);
  }

  /** True when the point is comfortably inside the asphalt (used for respawn points). */
  isSafeRespawn(x: number, z: number): boolean {
    const n = this.nearest(x, z);
    return n.dist <= this.halfWidth && Math.abs(n.d) <= this.halfWidth - 1.6;
  }

  /** Sample index for station s (wrapped). */
  indexAtS(s: number): number {
    const L = this.length;
    let t = s % L;
    if (t < 0) t += L;
    const spacing = L / this.samples.length;
    return clamp(Math.round(t / spacing) % this.samples.length, 0, this.samples.length - 1);
  }

  /** Position on the track at station s and lateral offset d (positive = right). */
  pointAt(s: number, d = 0): { x: number; y: number; z: number; tx: number; tz: number; curvature: number } {
    const L = this.length;
    let t = s % L;
    if (t < 0) t += L;
    const spacing = L / this.samples.length;
    const fIndex = t / spacing;
    const i0 = Math.floor(fIndex) % this.samples.length;
    const i1 = (i0 + 1) % this.samples.length;
    const f = fIndex - Math.floor(fIndex);
    const a = this.samples[i0];
    const b = this.samples[i1];
    const x = a.x + (b.x - a.x) * f + (a.nx + (b.nx - a.nx) * f) * d;
    const y = a.y + (b.y - a.y) * f;
    const z = a.z + (b.z - a.z) * f + (a.nz + (b.nz - a.nz) * f) * d;
    const tx = a.tx + (b.tx - a.tx) * f;
    const tz = a.tz + (b.tz - a.tz) * f;
    return { x, y, z, tx, tz, curvature: a.curvature + (b.curvature - a.curvature) * f };
  }

  /** Point on the racing line with an optional extra lateral offset, for AI look-ahead. */
  linePointAt(s: number, extraOffset = 0): { x: number; z: number; offset: number; index: number } {
    const index = this.indexAtS(s);
    const c = this.samples[index];
    const off = clamp(this.lineOffset[index] + extraOffset, -(this.halfWidth - TUNING.ai.passClearance), this.halfWidth - TUNING.ai.passClearance);
    return { x: c.x + c.nx * off, z: c.z + c.nz * off, offset: off, index };
  }

  /** Grid slot pose: slot 0 is the pole position, higher slots are further back. */
  gridPose(slot: number): GridPose {
    const r = TUNING.race;
    const s = this.startS - r.gridBack - slot * r.gridGap;
    const p = this.pointAt(s, 0);
    const lateral = slot % 2 === 0 ? -r.gridLateral : r.gridLateral;
    return {
      x: p.x + -p.tz * lateral,
      y: p.y,
      z: p.z + p.tx * lateral,
      heading: Math.atan2(p.tx, -p.tz),
    };
  }

  get defaultGridPose(): GridPose {
    return this.worldStart;
  }
}

let cached: Circuit | null = null;

/** Lazily built shared circuit (building the racing line takes a few milliseconds). */
export function getCircuit(): Circuit {
  if (!cached) cached = new Circuit();
  return cached;
}

/** Horizontal signed distance from serving station sA to sB, wrapped to [-L/2, L/2). */
export function wrapDelta(s: number, length: number): number {
  let d = s % length;
  if (d >= length / 2) d -= length;
  if (d < -length / 2) d += length;
  return d;
}
