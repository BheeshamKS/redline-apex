import { TUNING } from '../config/tuning.ts';
import { mulberry32 } from './random.ts';
import type { Circuit } from './circuitTrack.ts';
import { wrapDelta } from './circuitTrack.ts';
import type { BikeInput, BikeState } from './types.ts';
import { NEUTRAL_INPUT } from './types.ts';

export type Difficulty = keyof typeof TUNING.ai.difficulties;

/** Small view of a racer that the AI needs to avoid and overtake other bikes. */
export interface RacerSnapshot {
  id: number;
  s: number; // station along the circuit, m
  d: number; // lateral offset from the centre line, m
  speed: number; // m/s
  finished: boolean;
  passing?: boolean; // true while the rider is committed to a pass lane
  passSide?: number; // -1 left, +1 right, 0 none
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const wrapAngle = (angle: number): number => Math.atan2(Math.sin(angle), Math.cos(angle));
const moveToward = (value: number, target: number, maxDelta: number): number => {
  if (Math.abs(target - value) <= maxDelta) return target;
  return value + Math.sign(target - value) * maxDelta;
};

/**
 * AI rider. It does not cheat: it produces the same BikeInput as a player and
 * uses the same BikeSim. It follows a racing line with a pure-pursuit steering
 * controller and a curvature-based speed profile. Difficulty only changes the
 * rider's own plan (grip margin, braking, top speed, boost); it never looks at
 * the player's lap time or position, so there is no rubber-banding.
 */
export class AiRider {
  readonly speedProfile: Float32Array;

  private readonly circuit: Circuit;
  private readonly difficulty: Difficulty;
  private readonly topSpeedFactor: number;
  private readonly bias: number;

  // Overtaking: 0 = ride the racing line, 1 = ride a lane offset passSide * passSideGap.
  private passWeight = 0;
  private passSide = 0; // -1 = left of the racing line, +1 = right of the racing line, 0 = none
  private passOffset = 0; // lateral offset from the racing line to ride while passing, m
  private passHold = 0;
  private passCooldown = 0; // s after abandoning a pass before trying another one
  private passTime = 0; // s spent on the current pass
  private abortHoldD: number | null = null; // lateral offset held while dropping back after an abort
  // Optional multiplier on the rider's own plan (corner grip, braking, top speed).
  // Used to model a more skilled rider on the same bike; 1 = the difficulty preset.
  private readonly skill: number;

  constructor(circuit: Circuit, difficulty: Difficulty, seed: number, topSpeedFactor = 1, skill = 1) {
    this.circuit = circuit;
    this.difficulty = difficulty;
    this.topSpeedFactor = topSpeedFactor;
    this.skill = skill;
    this.bias = (mulberry32(seed * 7919 + 13)() * 2 - 1) * 0.35;
    this.speedProfile = this.buildProfile();
  }

  private buildProfile(): Float32Array {
    const c = this.circuit;
    const n = c.samples.length;
    const d = TUNING.ai.difficulties[this.difficulty];
    const v = new Float32Array(n);
    const latCap = d.cornerG * this.skill * TUNING.world.gravity;
    const vTop = (d.topSpeed / 3.6) * this.topSpeedFactor * this.skill;
    for (let i = 0; i < n; i++) {
      const k = Math.max(Math.abs(c.lineCurvature[i]), 1e-4);
      v[i] = Math.min(vTop, Math.sqrt(latCap / k));
    }
    // Backward pass: start braking early enough for every corner ahead. Braking is
    // planned with the same trail-braking fade the controller uses: a leaned bike
    // gives up brake force, so corners that tighten need a lower entry speed.
    const ds = c.length / n;
    const g = TUNING.world.gravity;
    const brake = d.brakeG * this.skill * g;
    const leanLimit = TUNING.ai.brakeLeanLimit;
    const leanFade = 0.25;
    for (let pass = 0; pass < 4; pass++) {
      for (let j = n - 1; j >= 0; j--) {
        const next = (j + 1) % n;
        const k = Math.max(Math.abs(c.lineCurvature[j]), 1e-4);
        const lean = Math.atan(Math.min(v[j] * v[j] * k, latCap) / g);
        const scale = clamp((leanLimit - lean) / leanFade, 0, 1);
        v[j] = Math.min(v[j], Math.sqrt(v[next] * v[next] + 2 * brake * scale * ds));
      }
    }
    return v;
  }

  targetSpeedAt(s: number): number {
    return this.speedProfile[this.circuit.indexAtS(s)];
  }

  /** True while the rider is committed to a pass (lane change in progress). */
  get passing(): boolean {
    return this.passSide !== 0 && this.passHold > 0;
  }

  /** Side of the pass lane: -1 left, +1 right, 0 none. */
  get passDirection(): number {
    return this.passSide;
  }

  computeInput(state: BikeState, racers: readonly RacerSnapshot[], myId: number, dt: number): BikeInput {
    const ai = TUNING.ai;
    const c = this.circuit;
    if (state.crashed) return NEUTRAL_INPUT;

    const me = racers.find((r) => r.id === myId);
    if (!me) return NEUTRAL_INPUT;
    const s = me.s;
    const v = Math.max(0, state.vLong);
    const leanAbs = Math.abs(state.lean);
    const lim = c.halfWidth - ai.passClearance;

    // --- Traffic: overtake on straights; follow behind through corners -------------
    // A lane change needs spare grip. Only start one where the next 60 m are not a
    // real corner. Once committed, hold the side until clear; if the lane ahead
    // folds onto the racing line (corner entry), abandon the pass and drop back.
    let speedCap = Infinity;
    let followBrake = 0;
    let holdNear = false;
    let abortPass = false;
    // Another rider alongside or closing just behind in our lane: finish the pass / hold
    // this lane before easing back to the racing line, so we never cut across them.
    let beside = false;
    this.passCooldown = Math.max(0, this.passCooldown - dt);
    const detectWindow = 26;
    const committed = this.passSide !== 0 && this.passHold > 0;
    if (committed) this.passTime += dt;
    const passTooLong = this.passTime > ai.passMaxTime;

    // Does a lane `side` of a rider who rides `rel` off the racing line stay clear
    // of that rider and inside the track for a while ahead of station `fromS`?
    const laneUsable = (side: number, fromS: number, rel: number): boolean => {
      const window = clamp(v * 1.5, 24, 70);
      for (let ahead = 0; ahead <= window; ahead += 8) {
        const li = c.lineOffset[c.indexAtS(fromS + ahead)];
        const theirs = clamp(li + rel, -lim, lim);
        const lane = clamp(li + rel + side * ai.passSideGap, -lim, lim);
        if (Math.abs(lane - theirs) < ai.passSideGap * 0.9) return false;
      }
      return true;
    };

    // A lane change is cheap only where the next 60 m need little cornering force
    // at the speed we carry now (straights and fast sweepers, not real corners).
    let canPassNow = v * 3.6 >= ai.passMinSpeed;
    for (let ahead = 6; ahead <= 60 && canPassNow; ahead += 6) {
      const k = Math.abs(c.lineCurvature[c.indexAtS(s + ahead)]);
      if ((v * v * k) / TUNING.world.gravity > ai.passLatG) canPassNow = false;
    }

    for (const other of racers) {
      if (other.id === myId) continue;
      const gap = wrapDelta(other.s - s, c.length);
      if (gap <= -4 || gap > detectWindow) continue;
      if (gap <= 0) {
        if (gap < -4) continue;
        // A rider being passed alongside gives room instead of fighting forever:
        // ease off a little so the move completes cleanly.
        if (!committed && other.passing && gap >= -3 && Math.abs(me.d - other.d) < ai.passSideGap * 1.1) {
          speedCap = Math.min(speedCap, Math.max(other.speed - 1.1, 0));
        }
        // Alongside or just behind / ahead: keep the side while close.
        if (Math.abs(me.d - other.d) < ai.passSideGap * 1.35) holdNear = true;
        if (gap >= -5.5 && Math.abs(me.d - other.d) < ai.passSideGap * 1.05) beside = true;
        continue;
      }

      const actualGap = Math.abs(me.d - other.d);
      const otherLine = c.lineOffset[c.indexAtS(other.s)];
      const rel = clamp(clamp(other.d, -lim, lim) - otherLine, -2 * lim, 2 * lim);
      const myLine = clamp(otherLine + this.bias, -lim, lim);
      const laneGap = Math.abs(myLine - other.d);
      const following = gap < ai.passBrakeGap && actualGap < ai.passMinGap && v > other.speed + 0.15;

      if (committed) {
        if (!laneUsable(this.passSide, other.s, rel) || passTooLong) {
          // The lane ahead folds onto the racing line, or the move is taking too
          // long: abandon the pass and drop back behind this rider.
          abortPass = true;
          const drop = gap > 2 ? 0.3 + (16 - Math.min(gap, 16)) * 0.09 : 1.8;
          speedCap = Math.min(speedCap, Math.max(other.speed - drop, 0));
        } else {
          holdNear = true;
        }
      } else if (this.passSide === 0) {
        const wantsPass = (laneGap < ai.passMinGap * 1.15 && v > other.speed - 0.5) || following;
        // Do not pull out right on a rider's wheel, or behind a rider who is
        // already moving into a pass lane (that would stack both in one lane).
        const canTry = canPassNow && this.passCooldown <= 0 && gap > 2.2;
        if (wantsPass && canTry) {
          // Pick the clear side closest to where we already are on the road.
          const options: { side: number; offset: number }[] = [];
          for (const side of [-1, 1]) {
            const offset = clamp(rel + side * ai.passSideGap, -lim, lim);
            if (Math.abs(offset - rel) < ai.passSideGap * 0.95) continue;
            // Skip a side that another rider close by is already moving into.
            const laneAtOther = clamp(otherLine + offset, -lim, lim);
            let claimed = false;
            for (const o of racers) {
              if (o.id === myId || o.id === other.id) continue;
              const og = wrapDelta(o.s - s, c.length);
              if (og <= -3 || og > 22) continue;
              if (o.passSide === side && Math.abs(clamp(o.d, -lim, lim) - laneAtOther) < ai.passSideGap * 1.3) {
                claimed = true;
                break;
              }
            }
            if (claimed) continue;
            if (laneUsable(side, other.s, rel)) options.push({ side, offset });
          }
          options.sort((a, b) => Math.abs(a.offset - me.d) - Math.abs(b.offset - me.d));
          if (options.length > 0) {
            this.passSide = options[0].side;
            this.passOffset = options[0].offset;
            this.passTime = 0;
            holdNear = true; // start the hold timer so the lane change begins this step
          } else if (gap < 12) {
            speedCap = Math.min(speedCap, Math.max(other.speed, 0));
          }
        }
        if (wantsPass && !canPassNow && gap < 12) {
          // Corner ahead: wait behind instead of forcing a pass.
          speedCap = Math.min(speedCap, Math.max(other.speed - (following ? 0.25 : 0), 0));
        }
      }

      // Safe following distance: close to another bike in the same lane means more gap.
      // At launch speed there is no tailgating risk yet (the grid is staggered),
      // so the following gap only fades in as the bikes pick up speed.
      const launchFade = clamp((v - 4) / 14, 0, 1);
      const needGap =
        actualGap >= ai.passMinGap ? 0 : ((ai.passMinGap - actualGap) / ai.passMinGap) * ai.followGap * launchFade;
      if (gap < needGap + 2) {
        speedCap = Math.min(speedCap, Math.max(other.speed - Math.min(3.5, (needGap + 2 - gap) * 1.2), 0));
        followBrake = Math.max(followBrake, clamp((needGap - gap) / 2, 0, 0.5));
      }
    }

    if (abortPass) {
      this.passHold = 0;
      this.passCooldown = 3;
      if (this.abortHoldD === null) this.abortHoldD = clamp(me.d, -lim, lim);
    } else if (holdNear) {
      this.passHold = 0.35;
    } else {
      this.passHold -= dt;
    }
    if (this.passHold < 0) this.passHold = 0;
    const passWanted = this.passSide !== 0 && this.passHold > 0;
    if (!beside) this.passWeight = moveToward(this.passWeight, passWanted ? 1 : 0, dt / 1.4);
    if (this.passSide !== 0 && this.passWeight === 0) {
      this.passSide = 0;
      this.passOffset = 0;
    }
    if (this.passWeight === 0) this.abortHoldD = null;

    // --- Speed plan from the pre-computed profile --------------------------------
    const targetSpeed = Math.min(this.targetSpeedAt(s + v * ai.previewTime), speedCap);
    const errV = targetSpeed - v;
    const overSpeed = Math.max(0, -errV);

    // When carrying clearly too much speed for the corner the rider stands the bike
    // up first, brakes in a straight line, then tips in again. Small overspeed is
    // handled by normal throttle/brake control without giving up the line.
    const overFraction = overSpeed / Math.max(targetSpeed, 3);
    const standUp = clamp(1 - (overFraction - 0.08) / 0.24, 0.1, 1);

    // --- Pure-pursuit steering toward the target lane ----------------------------
    const ld = clamp(ai.lookaheadBase + v * ai.lookaheadGain, ai.lookaheadMin, ai.lookaheadMax);
    const ti = c.indexAtS(s + ld);
    const ts = c.samples[ti];
    const lineD = clamp(c.lineOffset[ti] + this.bias, -lim, lim);
    const laneD = clamp(c.lineOffset[ti] + this.passOffset, -lim, lim);
    // While dropping back from an aborted pass, hold the lane instead of cutting
    // toward the racing line (and the rider ahead) until the side move has faded.
    const holdD = this.abortHoldD;
    let targetD =
      holdD !== null
        ? holdD * this.passWeight + lineD * (1 - this.passWeight)
        : lineD * (1 - this.passWeight) + laneD * this.passWeight;
    targetD = clamp(targetD, -lim, lim);
    // Corridor guard: if the bike is near or over the edge, aim well back inside.
    const edge = c.halfWidth - 1.35;
    if (me.d > edge) targetD = Math.min(targetD, edge - 2.2);
    else if (me.d < -edge) targetD = Math.max(targetD, -(edge - 2.2));
    const targetX = ts.x + ts.nx * targetD;
    const targetZ = ts.z + ts.nz * targetD;
    const desiredHeading = Math.atan2(targetX - state.x, -(targetZ - state.z));
    const err = wrapAngle(desiredHeading - state.heading);
    const yawDesired = (2 * Math.max(v, 2) * Math.sin(clamp(err, -1.45, 1.45))) / Math.max(ld, 1);

    const st = TUNING.steering;
    const speedAbs = Math.abs(state.vLong);
    const lowSpeedLean = st.maxLean * Math.sqrt(clamp(speedAbs / st.lowSpeedFullLeanSpeed, 0, 1));
    const maxLeanHere = Math.min(lowSpeedLean, Math.atan(TUNING.surfaces.asphalt.lateralMu));
    const yawCap = Math.min(speedAbs / st.minTurnRadius, (TUNING.world.gravity * Math.tan(maxLeanHere)) / Math.max(speedAbs, 0.5));
    const steer = (yawCap > 1e-4 ? clamp(yawDesired / yawCap, -1, 1) : 0) * standUp;

    // --- Throttle and brakes -----------------------------------------------------
    const throttleCap =
      leanAbs > ai.leanThrottleStart ? clamp(1 - (leanAbs - ai.leanThrottleStart) * ai.leanThrottleSlope, 0.12, 1) : 1;
    // Trail braking: full brake force when upright, fading out toward full lean.
    const brakeScale = clamp((ai.brakeLeanLimit - leanAbs) / 0.25, 0, 1);

    let throttle = 0;
    let frontBrake = 0;
    let rearBrake = 0;
    if (errV >= 0) {
      throttle = Math.min(clamp(0.32 + errV * ai.throttleGain, 0.32, 1), throttleCap);
      if (followBrake > 0) throttle = 0;
    } else {
      const over = -errV;
      frontBrake = clamp(over * ai.brakeGain, 0, 1) * brakeScale;
      rearBrake = clamp(over * ai.brakeGain * 0.35, 0, 0.5) * brakeScale;
      if (over < 0.6) throttle = 0.14 * throttleCap;
    }
    if (followBrake > frontBrake) {
      // Close behind another bike in the same lane: squeeze the front brake.
      const extra = clamp((followBrake - frontBrake) * brakeScale, 0, 1);
      frontBrake = Math.min(1, frontBrake + extra);
      rearBrake = Math.min(0.5, rearBrake + extra * 0.3);
      throttle = 0;
    }

    const d = TUNING.ai.difficulties[this.difficulty];
    const boost =
      d.boost &&
      leanAbs < 0.08 &&
      throttle > 0.85 &&
      speedCap === Infinity &&
      state.boost > 25 &&
      v * 3.6 > ai.boostMinSpeed &&
      targetSpeed > v + 0.5;

    return { throttle, frontBrake, rearBrake, steer, boost };
  }
}
