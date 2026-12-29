import { TUNING } from '../config/tuning.ts';
import { AiRider, type Difficulty, type RacerSnapshot } from './AiRider.ts';
import type { Circuit } from './circuitTrack.ts';
import { wrapDelta } from './circuitTrack.ts';
import { BikeSim } from './BikeSim.ts';
import type { BikeInput, BikeWorld, Tuning } from './types.ts';
import { NEUTRAL_INPUT } from './types.ts';

export type RacePhase = 'menu' | 'countdown' | 'racing' | 'finished';
export type { Difficulty };

export interface WallResolver {
  resolve(racers: readonly Racer[], dt: number): void;
}

export interface Racer {
  id: number;
  slot: number;
  name: string;
  isPlayer: boolean;
  color: number;
  sim: BikeSim;
  ai: AiRider | null;
  input: BikeInput;

  s: number; // station along the circuit, m
  d: number; // lateral offset from the centre line, m
  index: number; // nearest sample hint
  dist: number; // race distance from the grid, m
  lapsDone: number;
  lapStart: number; // race time when the current lap began
  lapTimes: number[];
  lastLap: number | null;
  bestLap: number | null;
  finished: boolean;
  finishTime: number | null;
  position: number;

  y: number; // road height, m
  prevX: number;
  prevZ: number;
  teleportSeen: number;
}

export interface RaceResultRow {
  position: number;
  id: number;
  name: string;
  isPlayer: boolean;
  color: number;
  finished: boolean;
  totalTime: number | null;
  bestLap: number | null;
  lapsDone: number;
  gapMetres: number;
}

const AI_NAMES = ['K. Vance', 'M. Sato', 'L. Duarte', 'A. Novak', 'R. Okafor'];
const AI_COLORS = [0x2f7fd8, 0xe6b02c, 0x2fa36b, 0x8a5cd6, 0xdfe3e8];
export const PLAYER_COLOR = 0xe33b25;

export function formatLapTime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '--:--.---';
  const ms = Math.max(0, Math.round(seconds * 1000));
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const milli = ms % 1000;
  return `${m}:${String(s).padStart(2, '0')}.${String(milli).padStart(3, '0')}`;
}

/** Race state: grid, countdown, six riders (player + five AI), laps, timing and standings. */
export class Race {
  readonly circuit: Circuit;
  readonly racers: Racer[] = [];
  readonly world: BikeWorld;

  phase: RacePhase = 'menu';
  difficulty: Difficulty = 'normal';
  countdown: number = TUNING.race.countdownSeconds;
  time = 0;

  constructor(circuit: Circuit) {
    this.circuit = circuit;
    this.world = {
      barriers: [], // circuit barriers are resolved by Rapier in Collision.ts
      onAsphalt: (x, z) => circuit.isOnAsphalt(x, z),
      slopeAt: (x, z, heading) => circuit.slopeAt(x, z, heading),
      respawnHeading: (x, z) => circuit.respawnHeading(x, z),
      canRespawn: (x, z) => {
        const n = circuit.nearest(x, z);
        return n.dist <= circuit.halfWidth && Math.abs(n.d) <= circuit.halfWidth - 1.6;
      },
      start: circuit.gridPose(0),
    };
    this.setup('normal');
  }

  get player(): Racer {
    return this.racers[0];
  }

  get currentLap(): number {
    return Math.min(TUNING.race.laps, this.player.lapsDone + 1);
  }

  /** Put every bike on the grid and wait in the menu phase. */
  setup(difficulty: Difficulty): void {
    this.difficulty = difficulty;
    this.racers.length = 0;
    const total = TUNING.race.racers;

    for (let i = 0; i < total; i++) {
      const isPlayer = i === 0;
      // The player starts at the back of the grid; AI riders fill the slots ahead.
      const slot = isPlayer ? total - 1 : i - 1;
      const pose = this.circuit.gridPose(slot);
      // Each AI rider has an individual setup within a small band: engine power
      // and cornering skill. The quicker riders start further back on the grid,
      // so the field has to overtake. No rubber-banding: the band never changes.
      const spread = (i - 1) / Math.max(1, total - 2) - 0.5; // -0.5 .. +0.5
      const riderPower = isPlayer ? 1 : 1 + spread * 0.08; // 0.96 .. 1.04
      const riderSkill = isPlayer ? 1 : 1 + spread * 0.1; // 0.95 .. 1.05
      let tune: Tuning | undefined;
      if (riderPower !== 1) {
        const torqueCurve = TUNING.engine.torqueCurve.map(([rpm, torque]) => [rpm, torque * riderPower] as const);
        tune = {
          ...TUNING,
          engine: { ...TUNING.engine, torqueCurve: torqueCurve as unknown as Tuning['engine']['torqueCurve'] },
        };
      }
      const sim = new BikeSim({ ...this.world, tune, start: pose });
      const racer: Racer = {
        id: i,
        slot,
        name: isPlayer ? 'You' : AI_NAMES[(i - 1) % AI_NAMES.length],
        isPlayer,
        color: isPlayer ? PLAYER_COLOR : AI_COLORS[(i - 1) % AI_COLORS.length],
        sim,
        ai: isPlayer ? null : new AiRider(this.circuit, difficulty, i * 17 + 3, 1, riderSkill),
        input: NEUTRAL_INPUT,
        s: 0,
        d: 0,
        index: 0,
        dist: 0,
        lapsDone: 0,
        lapStart: 0,
        lapTimes: [],
        lastLap: null,
        bestLap: null,
        finished: false,
        finishTime: null,
        position: i + 1,
        y: pose.y,
        prevX: pose.x,
        prevZ: pose.z,
        teleportSeen: sim.state.teleportId,
      };
      this.racers.push(racer);
    }
    this.phase = 'menu';
    this.time = 0;
    this.countdown = TUNING.race.countdownSeconds;
    this.syncGridPositions();
    this.updateStandings();
  }

  private syncGridPositions(): void {
    for (const r of this.racers) {
      const st = r.sim.state;
      const n = this.circuit.nearest(st.x, st.z);
      r.s = n.s;
      r.d = n.d;
      r.index = n.index;
      r.y = this.circuit.samples[n.index].y;
      r.prevX = st.x;
      r.prevZ = st.z;
      r.teleportSeen = st.teleportId;
    }
  }

  /** Start the 3-2-1 countdown from the grid. */
  begin(): void {
    this.setup(this.difficulty);
    this.phase = 'countdown';
    this.countdown = TUNING.race.countdownSeconds;
    this.time = 0;
  }

  restart(): void {
    this.begin();
  }

  toMenu(): void {
    this.setup(this.difficulty);
  }

  /** Advance the race by one fixed step. Does nothing unless the race is running. */
  step(dt: number, playerInput: BikeInput, walls?: WallResolver | null): void {
    if (this.phase === 'countdown') {
      this.countdown -= dt;
      if (this.countdown <= 0) {
        this.countdown = 0;
        this.phase = 'racing';
        this.time = 0;
      }
      return;
    }
    if (this.phase !== 'racing') return;
    this.time += dt;

    const snaps: RacerSnapshot[] = this.racers.map((r) => ({
      id: r.id,
      s: r.s,
      d: r.d,
      speed: Math.hypot(r.sim.state.vLong, r.sim.state.vLat),
      finished: r.finished,
      passing: r.ai?.passing ?? false,
      passSide: r.ai?.passDirection ?? 0,
    }));

    for (const r of this.racers) {
      if (r.isPlayer) {
        r.input = playerInput;
      } else {
        const aiInput = r.ai!.computeInput(r.sim.state, snaps, r.id, dt);
        // Riders that have already finished ease off until the player is home.
        if (r.finished) {
          r.input = { ...aiInput, throttle: aiInput.throttle * 0.45, boost: false };
        } else {
          r.input = aiInput;
        }
      }
      r.prevX = r.sim.state.x;
      r.prevZ = r.sim.state.z;
      r.sim.step(dt, r.input);
    }

    // Rapier wall contact, impact crash checks and position/velocity correction.
    walls?.resolve(this.racers, dt);

    for (const r of this.racers) this.updateProgress(r);

    this.updateStandings();
    if (this.player.finished) this.phase = 'finished';
  }

  private updateProgress(r: Racer): void {
    const st = r.sim.state;
    const L = this.circuit.length;
    const n = this.circuit.nearest(st.x, st.z, r.index);
    let delta = wrapDelta(n.s - r.s, L);
    const teleported = st.teleportId !== r.teleportSeen;
    if (teleported) {
      // A crash respawn returns to the last safe point: keep the race distance.
      r.teleportSeen = st.teleportId;
      delta = 0;
    }
    if (Math.abs(delta) > 80) delta = 0; // ignore any unexpected jump
    r.s = n.s;
    r.d = n.d;
    r.index = n.index;
    r.y = this.circuit.samples[n.index].y;

    if (r.finished) return;
    r.dist += delta;
    const completed = Math.floor(Math.max(0, r.dist) / L);
    if (completed > r.lapsDone) {
      r.lapsDone = completed;
      const lap = this.time - r.lapStart;
      r.lapTimes.push(lap);
      r.lastLap = lap;
      if (r.bestLap === null || lap < r.bestLap) r.bestLap = lap;
      r.lapStart = this.time;
      if (r.lapsDone >= TUNING.race.laps) {
        r.finished = true;
        r.finishTime = this.time;
      }
    }
  }

  private updateStandings(): void {
    const order = [...this.racers].sort((a, b) => {
      if (a.finished && b.finished) return (a.finishTime ?? Infinity) - (b.finishTime ?? Infinity);
      if (a.finished) return -1;
      if (b.finished) return 1;
      return b.dist - a.dist;
    });
    order.forEach((r, i) => {
      r.position = i + 1;
    });
  }

  /** Current lap time of the player. */
  get playerLapTime(): number {
    const p = this.player;
    if (p.finished) return p.lastLap ?? 0;
    return Math.max(0, this.time - p.lapStart);
  }

  results(): RaceResultRow[] {
    const leader = this.racers.reduce((a, b) => (b.dist > a.dist ? b : a));
    return [...this.racers]
      .sort((a, b) => a.position - b.position)
      .map((r) => ({
        position: r.position,
        id: r.id,
        name: r.name,
        isPlayer: r.isPlayer,
        color: r.color,
        finished: r.finished,
        totalTime: r.finishTime,
        bestLap: r.bestLap,
        lapsDone: r.lapsDone,
        gapMetres: Math.max(0, leader.dist - r.dist),
      }));
  }
}
