import { getCircuit, wrapDelta } from '../src/game/circuitTrack.ts';
import { AiRider, type Difficulty, type RacerSnapshot } from '../src/game/AiRider.ts';
import { Race } from '../src/game/Race.ts';
import { WallCollision } from '../src/game/Collision.ts';
import type { BikeInput } from '../src/game/types.ts';
import { NEUTRAL_INPUT } from '../src/game/types.ts';
import { TUNING } from '../src/config/tuning.ts';

const DT = 1 / 120;
const circuit = getCircuit();

const results: { name: string; detail: string }[] = [];
function check(name: string, condition: boolean, detail: string): void {
  if (!condition) throw new Error(`FAIL ${name}: ${detail}`);
  results.push({ name, detail });
}

interface RaceRun {
  difficulty: Difficulty;
  finishTime: number;
  position: number;
  laps: number[];
  playerCrashes: number;
  aiCrashes: number;
  maxAbsD: number;
  minCloseGap: number;
  topSpeed: number;
  overtakes: number;
  gapToWinner: number;
  winnerTime: number;
}

function snapshots(race: Race): RacerSnapshot[] {
  return race.racers.map((r) => ({
    id: r.id,
    s: r.s,
    d: r.d,
    speed: Math.hypot(r.sim.state.vLong, r.sim.state.vLat),
    finished: r.finished,
    passing: r.ai?.passing ?? false,
    passSide: r.ai?.passDirection ?? 0,
  }));
}

async function runRace(difficulty: Difficulty, walls: WallCollision | null, maxSeconds = 900): Promise<RaceRun> {
  const race = new Race(circuit);
  race.setup(difficulty);
  race.begin();
  // A tidy human lap is worth a few percent over the AI plan on the same bike.
  const playerAi = new AiRider(circuit, difficulty, 101, 1.0, 1.02);
  const startPositions = race.racers.map((r) => [r.sim.state.x, r.sim.state.z]);
  let countdownMoved = false;
  let t = 0;
  let maxAbsD = 0;
  let minCloseGap = Infinity;
  let topSpeed = 0;
  let guard = 0;
  let overtakes = 0;
  // Pairwise order with a 2 m hysteresis: a pass is only counted when a rider
  // that was behind gets clearly ahead on the road.
  const ahead = new Map<string, boolean>();
  const isAhead = (i: number, j: number): boolean => {
    const key = `${i}>${j}`;
    const known = ahead.get(key);
    if (known !== undefined) return known;
    const v = race.racers[i].dist > race.racers[j].dist;
    ahead.set(key, v);
    ahead.set(`${j}>${i}`, !v);
    return v;
  };
  while (race.phase !== 'finished' && t < maxSeconds) {
    let input: BikeInput = NEUTRAL_INPUT;
    if (race.phase === 'countdown') {
      race.racers.forEach((r, i) => {
        if (Math.hypot(r.sim.state.x - startPositions[i][0], r.sim.state.z - startPositions[i][1]) > 0.05) countdownMoved = true;
      });
    } else {
      input = playerAi.computeInput(race.player.sim.state, snapshots(race), 0, DT);
    }
    race.step(DT, input, walls);
    t += DT;
    guard++;
    // On-track overtakes between riders still racing (ignore the grid and riders
    // easing off after the flag).
    if (t > 15) {
      const running = race.racers.filter((r) => !r.finished);
      for (let a = 0; a < running.length; a++) {
        for (let b = a + 1; b < running.length; b++) {
          const i = running[a].id;
          const j = running[b].id;
          const diff = running[a].dist - running[b].dist;
          if (Math.abs(diff) < 2) continue;
          if (isAhead(j, i) && diff > 0) {
            overtakes++;
            ahead.set(`${i}>${j}`, true);
            ahead.set(`${j}>${i}`, false);
          } else if (!isAhead(j, i) && diff < 0) {
            overtakes++;
            ahead.set(`${i}>${j}`, false);
            ahead.set(`${j}>${i}`, true);
          }
        }
      }
    }
    if (guard % 12 === 0 && race.phase === 'racing') {
      for (const r of race.racers) maxAbsD = Math.max(maxAbsD, Math.abs(r.d));
      topSpeed = Math.max(topSpeed, race.player.sim.speedKmh);
      // Closest side-by-side gap between different riders.
      for (let i = 0; i < race.racers.length; i++) {
        for (let j = i + 1; j < race.racers.length; j++) {
          const a = race.racers[i];
          const b = race.racers[j];
          const gap = Math.abs(wrapDelta(a.s - b.s, circuit.length));
          if (gap < 2.0 && Math.abs(a.d - b.d) < minCloseGap) minCloseGap = Math.abs(a.d - b.d);
        }
      }
    }
  }
  check(`[${difficulty}] countdown holds the bikes on the grid`, !countdownMoved, 'no bike moved before GO');
  check(`[${difficulty}] race finishes for the player`, race.phase === 'finished', `phase=${race.phase} after ${t.toFixed(1)} s`);
  check(`[${difficulty}] race runs for 3 laps`, race.player.lapsDone === TUNING.race.laps, `laps=${race.player.lapsDone}, lap times ${race.player.lapTimes.map((l) => l.toFixed(2)).join(', ')}`);
  const sum = race.player.lapTimes.reduce((a, b) => a + b, 0);
  check(
    `[${difficulty}] lap times add up to the finish time`,
    race.player.lapTimes.length === 3 && Math.abs(sum - (race.player.finishTime ?? -1)) < 0.05,
    `sum ${sum.toFixed(3)} s vs finish ${race.player.finishTime?.toFixed(3)} s`,
  );
  return {
    difficulty,
    finishTime: race.player.finishTime ?? 0,
    position: race.player.position,
    laps: race.player.lapTimes,
    playerCrashes: race.player.sim.state.crashCount,
    aiCrashes: race.racers.slice(1).reduce((a, r) => a + r.sim.state.crashCount, 0),
    maxAbsD,
    minCloseGap,
    topSpeed,
    overtakes,
    gapToWinner: (race.player.finishTime ?? 0) - Math.min(...race.racers.map((r) => r.finishTime ?? Infinity)),
    winnerTime: Math.min(...race.racers.map((r) => r.finishTime ?? Infinity)),
  };
}

// 1. Circuit geometry
{
  const s = circuit.samples;
  let minR = Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let maxGrade = 0;
  for (const c of s) {
    minR = Math.min(minR, 1 / Math.max(1e-6, Math.abs(c.curvature)));
    minY = Math.min(minY, c.y);
    maxY = Math.max(maxY, c.y);
    maxGrade = Math.max(maxGrade, Math.abs(c.grade));
  }
  check('circuit is one closed loop near 3 km', circuit.length > 2900 && circuit.length < 3150, `${circuit.length.toFixed(1)} m`);
  check('circuit has two tight hairpins', minR > 20 && minR < 34, `tightest centre-line radius ${minR.toFixed(1)} m`);
  check('circuit has elevation', maxY - minY > 3 && maxY - minY < 30, `height ${minY.toFixed(1)} to ${maxY.toFixed(1)} m, max grade ${(maxGrade * 100).toFixed(2)}%`);
  const c0 = s[0];
  check('asphalt test follows the road width', circuit.isOnAsphalt(c0.x, c0.z) && circuit.isOnAsphalt(c0.x + c0.nx * 5.5, c0.z + c0.nz * 5.5) && !circuit.isOnAsphalt(c0.x + c0.nx * 8, c0.z + c0.nz * 8), 'on road at 0 m and +5.5 m, off road at +8 m');
  let up = 0;
  let down = 0;
  for (const c of s) {
    if (c.grade > 0.004) up++;
    if (c.grade < -0.004) down++;
  }
  check('circuit has climbs and descents for the bike slope force', up > 50 && down > 50, `${up} uphill samples, ${down} downhill samples`);
  check('grid has six slots on the asphalt behind the start line', [0, 1, 2, 3, 4, 5].every((slot) => { const g = circuit.gridPose(slot); return circuit.isOnAsphalt(g.x, g.z) && Math.abs(g.heading) < 0.05; }), `player slot at (${circuit.gridPose(5).x.toFixed(1)}, ${circuit.gridPose(5).z.toFixed(1)})`);
}

// 2. Rapier wall collision and crash
const walls = await WallCollision.create(circuit.barriers);
{
  check('Rapier world is built from circuit barriers', walls.wallCount > 900, `${walls.wallCount} wall colliders, ${circuit.barriers.length} segments`);
  const race = new Race(circuit);
  race.begin();
  for (let i = 0; i < Math.ceil(TUNING.race.countdownSeconds / DT) + 2; i++) race.step(DT, { ...NEUTRAL_INPUT, throttle: 1 }, walls);
  check('countdown ends and racing starts', race.phase === 'racing' && race.time < 0.05, `phase=${race.phase}, time=${race.time.toFixed(3)}`);
  // Point the player straight at the right-hand barrier at 25 m/s.
  const pose = circuit.pointAt(circuit.startS + 40, 0);
  const st = race.player.sim.state;
  st.x = pose.x;
  st.z = pose.z;
  st.heading = Math.atan2(pose.tx, -pose.tz) + Math.PI / 2;
  st.vLong = 25;
  st.vLat = 0;
  race.player.s = circuit.nearest(st.x, st.z).s;
  let hitTime = -1;
  for (let i = 0; i < 360; i++) {
    race.step(DT, { ...NEUTRAL_INPUT, throttle: 0.2 }, walls);
    if (st.crashed) {
      hitTime = i * DT;
      break;
    }
  }
  check('hard wall hit crashes through Rapier', st.crashed && st.crashReason === 'BARRIER', `crashed=${st.crashed}, reason=${st.crashReason}, hit after ${(hitTime * 1000).toFixed(0)} ms`);
  const info = circuit.nearest(st.x, st.z);
  check('Rapier keeps the bike inside the barrier', Math.abs(info.d) <= circuit.barrierOffset + 0.1, `lateral offset ${info.d.toFixed(2)} m, barrier at ${circuit.barrierOffset.toFixed(2)} m`);
  // Respawning must put the bike back on asphalt, pointing along the road.
  for (let i = 0; i < Math.ceil((TUNING.crash.respawnDelay + 0.2) / DT); i++) race.step(DT, NEUTRAL_INPUT, walls);
  const back = race.player.sim.state;
  const backInfo = circuit.nearest(back.x, back.z);
  const tangentHeading = Math.atan2(circuit.samples[backInfo.index].tx, -circuit.samples[backInfo.index].tz);
  const headErr = Math.abs(Math.atan2(Math.sin(back.heading - tangentHeading), Math.cos(back.heading - tangentHeading)));
  check('barrier crash respawns on asphalt along the road', !back.crashed && Math.abs(backInfo.d) < circuit.halfWidth && headErr < 0.2, `lateral offset ${backInfo.d.toFixed(2)} m, heading error ${((headErr * 180) / Math.PI).toFixed(1)}°, speed ${(Math.hypot(back.vLong, back.vLat) * 3.6).toFixed(0)} km/h`);
}

// 3. Full 3-lap races on all difficulties with AI on every bike, with Rapier walls
const runs: RaceRun[] = [];
for (const difficulty of ['easy', 'normal', 'hard'] as const) {
  const run = await runRace(difficulty, walls);
  runs.push(run);
  console.log(
    `  ${difficulty}: P${run.position}, total ${run.finishTime.toFixed(2)} s (+${run.gapToWinner.toFixed(2)} s to winner), laps ${run.laps.map((l) => l.toFixed(2)).join(' / ')}, crashes ${run.playerCrashes}+${run.aiCrashes}, max |d| ${run.maxAbsD.toFixed(2)} m, top ${run.topSpeed.toFixed(0)} km/h, closest side gap ${run.minCloseGap.toFixed(2)} m, overtakes ${run.overtakes}`,
  );
  check(`[${difficulty}] all six bikes stay inside the barriers`, run.maxAbsD <= circuit.barrierOffset + 0.15, `max lateral offset ${run.maxAbsD.toFixed(2)} m (barrier ${circuit.barrierOffset.toFixed(2)} m)`);
  check(`[${difficulty}] AI completes three laps without crashing`, run.playerCrashes === 0 && run.aiCrashes === 0, `player crashes ${run.playerCrashes}, AI crashes ${run.aiCrashes}`);
  // Riders and bikes are about 0.5 m wide, so centres closer than 0.45 m would show an
  // overlap. Brief close racing under that is reported by the check but fails the run.
  check(`[${difficulty}] no bike overlaps another at close range`, run.minCloseGap > 0.45, `closest side gap within 2.0 m ${run.minCloseGap.toFixed(2)} m`);
  check(`[${difficulty}] lap pace is plausible`, run.laps.every((l) => l > 60 && l < 135), `laps ${run.laps.map((l) => l.toFixed(1)).join(', ')} s`);
}
check('hard is faster than normal, normal faster than easy', runs[2].winnerTime < runs[1].winnerTime && runs[1].winnerTime < runs[0].winnerTime, runs.map((r) => `${r.difficulty} winner ${r.winnerTime.toFixed(1)} s`).join(', '));
check('the reference rider stays within 5 s of the winner on every difficulty', runs.every((r) => r.gapToWinner >= 0 && r.gapToWinner < 5), runs.map((r) => `${r.difficulty}: +${r.gapToWinner.toFixed(1)} s`).join(', '));
check('riders exchange positions on track', runs.every((r) => r.overtakes >= 1), runs.map((r) => `${r.difficulty}: ${r.overtakes} on-track position changes`).join(', '));

for (const r of results) console.log(`PASS  ${r.name} — ${r.detail}`);
console.log(`\n${results.length} race checks passed.`);
