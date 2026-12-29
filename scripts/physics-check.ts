import { BikeSim } from '../src/game/BikeSim.ts';
import type { BikeInput, BikeWorld } from '../src/game/types.ts';
import { BARRIERS, START, isOnAsphalt } from '../src/game/testTrack.ts';

const DT = 1 / 120;
const NEUTRAL: BikeInput = { throttle: 0, frontBrake: 0, rearBrake: 0, steer: 0, boost: false };
const GO: BikeInput = { ...NEUTRAL, throttle: 1 };

function trackWorld(): BikeWorld {
  return { barriers: BARRIERS, onAsphalt: isOnAsphalt, start: START };
}

function openWorld(asphalt: boolean | (() => boolean) = true): BikeWorld {
  return {
    barriers: [],
    onAsphalt: typeof asphalt === 'function' ? (() => asphalt()) : () => asphalt,
    start: { x: 0, z: 0, heading: 0 },
  };
}

function run(sim: BikeSim, seconds: number, input: BikeInput, each?: () => void): void {
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    sim.step(DT, input);
    each?.();
  }
}

function accelerateTo(sim: BikeSim, kmh: number, maxSeconds = 40, boost = false): number {
  let elapsed = 0;
  const input: BikeInput = { ...GO, boost };
  while (sim.speedKmh < kmh && elapsed < maxSeconds) {
    sim.step(DT, input);
    elapsed += DT;
    if (sim.state.crashed) throw new Error(`bike crashed while accelerating (${sim.state.crashReason})`);
  }
  return elapsed;
}

function brakeDistance(sim: BikeSim, front: number, rear: number): number {
  accelerateTo(sim, 200);
  const startZ = sim.state.z;
  const input: BikeInput = { ...NEUTRAL, frontBrake: front, rearBrake: rear };
  let time = 0;
  while (sim.speedKmh > 2 && time < 15) {
    sim.step(DT, input);
    time += DT;
  }
  return startZ - sim.state.z;
}

const results: { name: string; detail: string }[] = [];
function check(name: string, condition: boolean, detail: string): void {
  if (!condition) throw new Error(`FAIL ${name}: ${detail}`);
  results.push({ name, detail });
}

// 1. Top speed, acceleration, automatic gearbox
{
  const sim = new BikeSim(openWorld());
  const gearsSeen: number[] = [];
  let badShiftOrder = false;
  let lastGear = sim.state.gear;
  let t = 0;
  let t100 = -1;
  let t200 = -1;
  while (t < 75) {
    sim.step(DT, GO);
    t += DT;
    if (t100 < 0 && sim.speedKmh >= 100) t100 = t;
    if (t200 < 0 && sim.speedKmh >= 200) t200 = t;
    if (sim.state.gear !== lastGear) {
      if (sim.state.gear !== lastGear + 1) badShiftOrder = true;
      lastGear = sim.state.gear;
    }
    if (gearsSeen[gearsSeen.length - 1] !== sim.state.gear) gearsSeen.push(sim.state.gear);
  }
  const s = sim.state;
  check('top speed about 280 km/h', sim.speedKmh >= 272 && sim.speedKmh <= 286, `${sim.speedKmh.toFixed(1)} km/h in gear ${s.gear} at ${s.rpm.toFixed(0)} rpm`);
  check('6-speed automatic reaches 6th in order', gearsSeen.join(',') === '1,2,3,4,5,6' && !badShiftOrder, `gears seen: ${gearsSeen.join(' → ')}`);
  check('rev limiter respected', s.rpm <= 13500 + 1, `${s.rpm.toFixed(0)} rpm`);
  check('strong acceleration', t100 > 2.0 && t100 < 5.5 && t200 > 6 && t200 < 14, `0–100: ${t100.toFixed(2)} s, 0–200: ${t200.toFixed(2)} s`);
}

// 2. Braking: front, rear, combined; weight transfer; locks
{
  const frontOnly = brakeDistance(new BikeSim(openWorld()), 1, 0);
  const rearOnly = brakeDistance(new BikeSim(openWorld()), 0, 1);
  const both = brakeDistance(new BikeSim(openWorld()), 1, 1);
  check('front brake stronger than rear', frontOnly < rearOnly, `front ${frontOnly.toFixed(1)} m vs rear ${rearOnly.toFixed(1)} m from 200 km/h`);
  check('combined braking strongest', both <= frontOnly + 0.5, `combined ${both.toFixed(1)} m, front ${frontOnly.toFixed(1)} m`);
  check('braking distance is plausible', both > 110 && both < 260, `${both.toFixed(1)} m from 200 km/h`);

  const rest = new BikeSim(openWorld());
  const staticFront = rest.state.frontLoad;
  const staticRear = rest.state.rearLoad;
  const sim = new BikeSim(openWorld());
  accelerateTo(sim, 160);
  run(sim, 0.8, { ...NEUTRAL, frontBrake: 1, rearBrake: 1 });
  const brakeFront = sim.state.frontLoad;
  const brakeRear = sim.state.rearLoad;
  check('weight moves forward under braking', brakeFront > staticFront + 600 && brakeRear < staticRear - 600, `front ${staticFront.toFixed(0)} → ${brakeFront.toFixed(0)} N, rear ${staticRear.toFixed(0)} → ${brakeRear.toFixed(0)} N`);
  check('rear brake locks under hard braking', sim.state.rearLocked, `rearLocked=${sim.state.rearLocked}`);

  const frontSim = new BikeSim(openWorld());
  accelerateTo(frontSim, 160);
  run(frontSim, 0.5, { ...NEUTRAL, frontBrake: 1 });
  check('front brake alone does not always lock on asphalt', !frontSim.state.frontLocked, `frontLocked=${frontSim.state.frontLocked}, frontLoad=${frontSim.state.frontLoad.toFixed(0)} N`);

  const rearSim = new BikeSim(openWorld());
  accelerateTo(rearSim, 160);
  run(rearSim, 0.5, { ...NEUTRAL, rearBrake: 1 });
  check('rear brake alone locks easily', rearSim.state.rearLocked && !rearSim.state.frontLocked, `rearLocked=${rearSim.state.rearLocked}, frontLocked=${rearSim.state.frontLocked}`);

  const accelSim = new BikeSim(openWorld());
  run(accelSim, 1.2, GO);
  check('weight moves rearward under acceleration', accelSim.state.rearLoad > staticRear + 400, `rear ${staticRear.toFixed(0)} → ${accelSim.state.rearLoad.toFixed(0)} N at ${(accelSim.state.aLong / 9.81).toFixed(2)} g`);
}

// 3. Lean follows speed and turn radius; steady corner balance
function steadyCorner(kmh: number, steer: number): { lean: number; radius: number; latG: number; yaw: number; gripFront: number; gripRear: number; speed: number } {
  const sim = new BikeSim(openWorld());
  accelerateTo(sim, kmh);
  // Hold speed near the target with light throttle while steering.
  let input: BikeInput = { ...NEUTRAL, steer, throttle: 0.2 };
  let t = 0;
  while (t < 4) {
    const v = sim.state.vLong;
    const err = kmh / 3.6 - v;
    const throttle = Math.min(1, Math.max(0, 0.12 + err * 0.05));
    input = { ...NEUTRAL, steer, throttle, frontBrake: err < -1.5 ? 0.2 : 0 };
    sim.step(DT, input);
    t += DT;
  }
  const s = sim.state;
  return {
    lean: s.lean,
    radius: Math.hypot(s.vLong, s.vLat) / Math.max(Math.abs(s.yawRate), 1e-6),
    latG: (s.vLong * Math.abs(s.yawRate)) / 9.81,
    yaw: Math.abs(s.yawRate),
    gripFront: s.frontGrip,
    gripRear: s.rearGrip,
    speed: Math.hypot(s.vLong, s.vLat) * 3.6,
  };
}
{
  const c70 = steadyCorner(70, 1);
  const c140 = steadyCorner(140, 1);
  const c220 = steadyCorner(220, 1);
  const c140Left = steadyCorner(140, -1);
  check('full steer reaches near max lean on asphalt', c140.lean > 0.7 && c140.lean <= 0.805, `${((c140.lean * 180) / Math.PI).toFixed(1)}° at ${c140.speed.toFixed(0)} km/h, radius ${c140.radius.toFixed(1)} m`);
  check('left steer leans left', c140Left.lean < -0.7, `${((c140Left.lean * 180) / Math.PI).toFixed(1)}°`);
  check('lean equals atan(lat accel / g)', Math.abs((c140.lean * 180) / Math.PI - (Math.atan(c140.latG) * 180) / Math.PI) < 3, `lean ${((c140.lean * 180) / Math.PI).toFixed(1)}°, atan(latG) ${((Math.atan(c140.latG) * 180) / Math.PI).toFixed(1)}° (${c140.latG.toFixed(2)} g)`);
  check('corner radius grows with speed', c70.radius < c140.radius && c140.radius < c220.radius, `${c70.radius.toFixed(1)} m @70, ${c140.radius.toFixed(1)} m @140, ${c220.radius.toFixed(1)} m @220`);
  const predicted140 = (c140.speed / 3.6) ** 2 / (9.81 * Math.tan(c140.lean));
  check('radius matches speed and lean', Math.abs(predicted140 - c140.radius) / c140.radius < 0.1, `predicted ${predicted140.toFixed(1)} m vs simulated ${c140.radius.toFixed(1)} m at ${c140.speed.toFixed(1)} km/h`);
  check('steady max-lean corner holds grip', c140.gripFront > 0.93 && c140.gripRear > 0.93, `front grip ${(c140.gripFront * 100).toFixed(0)}%, rear ${(c140.gripRear * 100).toFixed(0)}%`);

  // Partial steer should give a smaller lean than full steer.
  const half = steadyCorner(140, 0.5);
  check('partial steer gives partial lean', half.lean > 0.3 && half.lean < c140.lean - 0.15, `${((half.lean * 180) / Math.PI).toFixed(1)}° at half steer vs ${((c140.lean * 180) / Math.PI).toFixed(1)}° full`);

  // Low-speed full lock is gentler than high-speed full lock.
  const lowSim = new BikeSim(openWorld());
  accelerateTo(lowSim, 30);
  run(lowSim, 0.6, { ...NEUTRAL, steer: 1 });
  const lowLean = lowSim.state.lean;
  const lowRadius = Math.hypot(lowSim.state.vLong, lowSim.state.vLat) / Math.max(Math.abs(lowSim.state.yawRate), 1e-6);
  check('low-speed full lock gives a gentler lean', !lowSim.state.crashed && lowLean > 0.35 && lowLean < 0.66 && lowRadius > 5 && lowRadius < 16, `${((lowLean * 180) / Math.PI).toFixed(1)}° and ${lowRadius.toFixed(1)} m radius at ${lowSim.speedKmh.toFixed(0)} km/h, crashed=${lowSim.state.crashed}`);
}

// 4. Overdriving loses grip and crashes
{
  const sim = new BikeSim(openWorld());
  accelerateTo(sim, 140);
  run(sim, 1.6, { ...NEUTRAL, steer: 1, throttle: 0.2 });
  const before = { lean: sim.state.lean, rearGrip: sim.state.rearGrip, speed: sim.speedKmh };
  run(sim, 0.35, { ...NEUTRAL, steer: 1, throttle: 1 });
  const mid = { sliding: sim.state.sliding, rearGrip: sim.state.rearGrip, wheelspin: sim.state.wheelspin, crashed: sim.state.crashed };
  check('a brief slide at full lean is forgiven', !sim.state.crashed, `crashed=${sim.state.crashed} after 0.35 s of full throttle at full lean`);
  run(sim, 0.5, { ...NEUTRAL, steer: 1, throttle: 1 });
  const shortHold = sim.state.crashed;
  run(sim, 1.6, { ...NEUTRAL, steer: 1, throttle: 1 });
  check('full throttle at full lean breaks rear grip', mid.rearGrip < 0.7 || mid.sliding, `rear grip ${(mid.rearGrip * 100).toFixed(0)}%, wheelspin ${mid.wheelspin.toFixed(2)}, sliding=${mid.sliding}`);
  check('sustained overdriving lowsides', sim.state.crashed && sim.state.crashReason === 'GRIP LOSS' && !shortHold, `lean ${((before.lean * 180) / Math.PI).toFixed(1)}°, crashed=${sim.state.crashed}, reason=${sim.state.crashReason}`);

  const brakeSim = new BikeSim(openWorld());
  accelerateTo(brakeSim, 140);
  run(brakeSim, 1.6, { ...NEUTRAL, steer: 1, throttle: 0.2 });
  // A quick front-brake tap while leaned must not crash the rider.
  run(brakeSim, 0.25, { ...NEUTRAL, steer: 1, throttle: 0.2, frontBrake: 1 });
  run(brakeSim, 0.25, { ...NEUTRAL, steer: 1, throttle: 0.2 });
  check('a quick brake tap at full lean is forgiven', !brakeSim.state.crashed, `crashed=${brakeSim.state.crashed} after a 0.25 s front-brake tap at full lean`);
  run(brakeSim, 0.3, { ...NEUTRAL, steer: 1, throttle: 0.2, frontBrake: 1 });
  const midBrake = brakeSim.state;
  check('front brake at full lean breaks grip', midBrake.frontGrip < 0.85 || midBrake.rearGrip < 0.85 || midBrake.frontLocked, `frontLocked=${midBrake.frontLocked}, frontGrip=${(midBrake.frontGrip * 100).toFixed(0)}%, rearGrip=${(midBrake.rearGrip * 100).toFixed(0)}%`);
  run(brakeSim, 1.6, { ...NEUTRAL, steer: 1, throttle: 0, frontBrake: 1 });
  check('hard front braking at lean crashes', brakeSim.state.crashed && brakeSim.state.crashReason === 'GRIP LOSS', `crashed=${brakeSim.state.crashed}, reason=${brakeSim.state.crashReason}`);
}

// 5. Grass slows the bike and cuts grip
{
  let onAsphalt = true;
  const grassSim = new BikeSim(openWorld(() => onAsphalt));
  accelerateTo(grassSim, 180);
  const yawAsphalt = (() => {
    run(grassSim, 0.2, { ...NEUTRAL, steer: 0.5, throttle: 0.2 });
    return Math.abs(grassSim.state.yawRate);
  })();
  onAsphalt = false;
  const z0 = grassSim.state.z;
  run(grassSim, 2.5, { ...NEUTRAL, throttle: 1 });
  const grassSpeed = grassSim.speedKmh;
  check('bike is on grass with low grip', grassSim.state.surface === 'grass', `surface=${grassSim.state.surface}`);
  check('grass slows the bike even at full throttle', grassSpeed < 150, `180 km/h → ${grassSpeed.toFixed(0)} km/h after 2.5 s at full throttle on grass`);
  void z0;

  const grassCorner = (() => {
    let onA = true;
    const sim = new BikeSim(openWorld(() => onA));
    accelerateTo(sim, 70);
    onA = false;
    let maxLean = 0;
    for (let i = 0; i < Math.round(2.5 / DT); i++) {
      const err = 70 / 3.6 - sim.state.vLong;
      const throttle = Math.min(0.85, Math.max(0, 0.3 + err * 0.12));
      sim.step(DT, { ...NEUTRAL, steer: 0.6, throttle });
      if (!sim.state.crashed) maxLean = Math.max(maxLean, Math.abs(sim.state.lean));
    }
    return { lean: maxLean, crashed: sim.state.crashed, gripFront: sim.state.frontGrip, gripRear: sim.state.rearGrip, speed: sim.speedKmh };
  })();
  check('grass limits lean angle', !grassCorner.crashed && grassCorner.lean > 0.08 && grassCorner.lean < 0.45, `max lean ${((grassCorner.lean * 180) / Math.PI).toFixed(1)}° at ${grassCorner.speed.toFixed(0)} km/h on grass, crashed=${grassCorner.crashed}`);
  void yawAsphalt;
}

// 6. Barrier crash, respawn, teleport id
{
  const sim = new BikeSim(trackWorld());
  let crashed = false;
  let t = 0;
  while (t < 45 && !crashed) {
    sim.step(DT, GO);
    t += DT;
    crashed = sim.state.crashed;
  }
  check('hard barrier hit causes a crash', crashed && sim.state.crashReason === 'BARRIER', `crashed=${crashed} after ${t.toFixed(1)} s, reason=${sim.state.crashReason}`);
  const beforeTeleport = sim.state.teleportId;
  run(sim, 1.5, GO);
  const s = sim.state;
  check('crash respawns on asphalt', !s.crashed && isOnAsphalt(s.x, s.z) && s.teleportId === beforeTeleport + 1, `x=${s.x.toFixed(1)}, z=${s.z.toFixed(1)}, speed=${(Math.hypot(s.vLong, s.vLat) * 3.6).toFixed(0)} km/h, teleports ${s.teleportId}`);
  run(sim, 1.5, NEUTRAL);
  check('respawn ride is stable', !sim.state.crashed && sim.state.vLong > 0, `speed ${sim.speedKmh.toFixed(1)} km/h`);

  sim.reset();
  check('manual reset returns to grid', sim.state.x === START.x && sim.state.z === START.z && sim.speedKmh === 0 && !sim.state.crashed, `x=${sim.state.x}, z=${sim.state.z}`);
}

// 7. Boost adds thrust and is limited by the tank
{
  const boosted = new BikeSim(openWorld());
  accelerateTo(boosted, 220);
  const tBoosted = accelerateTo(boosted, 260, 20, true);
  const plain = new BikeSim(openWorld());
  accelerateTo(plain, 220);
  const tPlain = accelerateTo(plain, 260, 20);
  check('boost accelerates faster at high speed', tBoosted < tPlain - 0.25, `220–260 km/h: ${tBoosted.toFixed(2)} s boosted vs ${tPlain.toFixed(2)} s normal`);
  run(boosted, 6, { ...GO, boost: true });
  check('boost tank drains', boosted.state.boost < 50, `tank ${boosted.state.boost.toFixed(0)}%`);
  run(boosted, 12, NEUTRAL);
  check('boost tank recharges', boosted.state.boost > 80, `tank ${boosted.state.boost.toFixed(0)}% after coasting`);
}

// 8. No NaN and no runaway values over a mixed input run on the test pad
{
  const sim = new BikeSim(trackWorld());
  let t = 0;
  let finite = true;
  let vLatMax = 0;
  while (t < 25) {
    const phase = Math.floor(t / 2.5) % 5;
    const input: BikeInput =
      phase === 0
        ? GO
        : phase === 1
          ? { ...GO, steer: 1 }
          : phase === 2
            ? { ...NEUTRAL, frontBrake: 1, steer: -1 }
            : phase === 3
              ? { ...GO, steer: -1, boost: true }
              : { ...NEUTRAL, rearBrake: 0.4 };
    sim.step(DT, input);
    t += DT;
    const s = sim.state;
    for (const value of [s.x, s.z, s.heading, s.vLong, s.vLat, s.yawRate, s.lean, s.rpm, s.boost]) {
      if (!Number.isFinite(value)) finite = false;
    }
    vLatMax = Math.max(vLatMax, Math.abs(s.vLat));
    if (sim.state.crashed) run(sim, sim.state.crashTimer + 0.1, NEUTRAL);
  }
  check('mixed 25 s run stays finite and bounded', finite && vLatMax < 12, `max lateral slip ${vLatMax.toFixed(1)} m/s`);
}

for (const r of results) console.log(`PASS  ${r.name} — ${r.detail}`);
console.log(`\n${results.length} physics checks passed.`);
