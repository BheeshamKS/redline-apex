import { TUNING } from '../config/tuning.ts';
import type { BikeInput, BikeState, BikeWorld, StartPoint, Tuning } from './types.ts';

const TAU = Math.PI * 2;
const RPM_PER_MS = 60 / TAU;
const EPS = 1e-6;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const moveToward = (value: number, target: number, maxDelta: number): number => {
  if (Math.abs(target - value) <= maxDelta) return target;
  return value + Math.sign(target - value) * maxDelta;
};
const wrapAngle = (angle: number): number => Math.atan2(Math.sin(angle), Math.cos(angle));

/**
 * Custom arcade-sim motorcycle model. Pure TypeScript: no renderer or physics engine.
 * Coordinates: heading 0 faces -Z, +X is right, lean is positive to the right.
 */
export class BikeSim {
  readonly state: BikeState;

  private readonly tune: Tuning;
  private readonly world: BikeWorld;
  private safeTimer = 0;

  constructor(world: BikeWorld) {
    this.world = world;
    this.tune = world.tune ?? TUNING;
    this.state = this.freshState(world.start, 1);
    this.reset();
  }

  reset(): void {
    const state = this.freshState(this.world.start, this.state ? this.state.teleportId + 1 : 2);
    Object.assign(this.state, state);
    this.safeTimer = 0;
  }

  private freshState(start: StartPoint, teleportId: number): BikeState {
    const t = this.tune;
    const totalWeight = t.bike.mass * t.world.gravity;
    return {
      x: start.x,
      z: start.z,
      heading: start.heading,
      vLong: 0,
      vLat: 0,
      yawRate: 0,
      lean: 0,
      steer: 0,
      gearIndex: 0,
      gear: 1,
      rpm: t.engine.idleRpm,
      wheelRpm: 0,
      shiftTimer: 0,
      shiftCooldown: 0,
      downshiftCooldown: 0,
      shiftDirection: 0,
      throttle: 0,
      inputFrontBrake: 0,
      inputRearBrake: 0,
      boost: t.boost.capacity,
      boostCooldown: 0,
      boosting: false,
      surface: 'asphalt',
      frontLoad: totalWeight * t.bike.frontWeightBias,
      rearLoad: totalWeight * (1 - t.bike.frontWeightBias),
      frontGrip: 1,
      rearGrip: 1,
      frontLocked: false,
      rearLocked: false,
      wheelspin: 0,
      sliding: false,
      gripLossTime: 0,
      aLong: 0,
      aLat: 0,
      aLongSmooth: 0,
      crashed: false,
      crashTimer: 0,
      crashReason: '',
      crashRollDir: 1,
      crashCount: 0,
      teleportId,
      slope: 0,
      safeX: start.x,
      safeZ: start.z,
      safeHeading: start.heading,
    };
  }

  get speedKmh(): number {
    return Math.hypot(this.state.vLong, this.state.vLat) * 3.6;
  }

  private totalRatio(gearIndex: number): number {
    const g = this.tune.gearbox;
    return g.primaryRatio * g.finalRatio * g.ratios[gearIndex];
  }

  /** Engine-side rpm that the rear wheel demands in a given gear. */
  private rpmFromWheel(vLong: number, ratio: number): number {
    return Math.max(0, (vLong / this.tune.bike.wheelRadius) * RPM_PER_MS * ratio);
  }

  private torqueAt(rpm: number): number {
    const curve = this.tune.engine.torqueCurve;
    if (rpm <= curve[0][0]) return curve[0][1];
    for (let i = 1; i < curve.length; i++) {
      const [r0, t0] = curve[i - 1];
      const [r1, t1] = curve[i];
      if (rpm <= r1) return t0 + ((t1 - t0) * (rpm - r0)) / (r1 - r0);
    }
    return curve[curve.length - 1][1];
  }

  /** Put the bike into the crash / respawn state. Ignored if it is already crashed. */
  triggerCrash(reason: string, rollDir = 1): void {
    const s = this.state;
    if (s.crashed) return;
    s.crashed = true;
    s.crashTimer = this.tune.crash.respawnDelay;
    s.crashReason = reason;
    s.crashRollDir = rollDir >= 0 ? 1 : -1;
    s.crashCount += 1;
    s.vLong = 0;
    s.vLat = 0;
    s.yawRate = 0;
    s.wheelspin = 0;
    s.boosting = false;
    s.sliding = false;
    s.aLong = 0;
    s.aLat = 0;
    s.throttle = 0;
    s.inputFrontBrake = 0;
    s.inputRearBrake = 0;
    s.rpm = this.tune.engine.idleRpm;
    s.shiftTimer = 0;
    s.shiftDirection = 0;
    s.frontLocked = false;
    s.rearLocked = false;
    s.frontGrip = 1;
    s.rearGrip = 1;
    s.sliding = false;
    s.gripLossTime = 0;
  }

  private respawnAfterCrash(): void {
    const s = this.state;
    const t = this.tune;
    const totalWeight = t.bike.mass * t.world.gravity;
    const preferred = s.safeHeading;
    const x = s.safeX;
    const z = s.safeZ;
    let heading: number | null;
    if (this.world.respawnHeading) {
      // Circuits provide the road direction at the safe point; never fall back to the grid.
      heading = this.world.respawnHeading(x, z, preferred) ?? preferred;
    } else {
      heading = this.world.onAsphalt(x, z) ? this.findRespawnHeading(x, z, preferred) : null;
    }
    if (heading === null) {
      // No clear asphalt near the last safe point: restart from the grid.
      this.reset();
      return;
    }

    const wheelRpm = this.rpmFromWheel(t.crash.respawnSpeed, this.totalRatio(0));
    s.x = x;
    s.z = z;
    s.heading = heading;
    s.vLong = t.crash.respawnSpeed;
    s.vLat = 0;
    s.yawRate = 0;
    s.lean = 0;
    s.steer = 0;
    s.gearIndex = 0;
    s.gear = 1;
    s.wheelRpm = wheelRpm;
    s.rpm = clamp(wheelRpm, t.engine.idleRpm, t.engine.redlineRpm);
    s.shiftTimer = 0;
    s.shiftCooldown = 0;
    s.downshiftCooldown = 0;
    s.shiftDirection = 0;
    s.throttle = 0;
    s.inputFrontBrake = 0;
    s.inputRearBrake = 0;
    s.boost = t.boost.capacity;
    s.boostCooldown = 0;
    s.boosting = false;
    s.frontLoad = totalWeight * t.bike.frontWeightBias;
    s.rearLoad = totalWeight * (1 - t.bike.frontWeightBias);
    s.frontGrip = 1;
    s.rearGrip = 1;
    s.frontLocked = false;
    s.rearLocked = false;
    s.wheelspin = 0;
    s.sliding = false;
    s.gripLossTime = 0;
    s.aLong = 0;
    s.aLat = 0;
    s.aLongSmooth = 0;
    s.crashed = false;
    s.crashTimer = 0;
    s.crashReason = '';
    s.surface = 'asphalt';
    s.teleportId += 1;
    s.safeX = x;
    s.safeZ = z;
    s.safeHeading = heading;
    this.safeTimer = 0;
  }

  private findRespawnHeading(x: number, z: number, preferred: number): number | null {
    const c = this.tune.crash;
    if (this.barrierClearance(x, z) < c.safeBarrierClearance) return null;
    const offsets = [0, 0.35, -0.35, 0.7, -0.7, 1.05, -1.05, 1.57, -1.57, 2.1, -2.1, Math.PI];
    for (const offset of offsets) {
      const h = wrapAngle(preferred + offset);
      let clear = true;
      for (const fraction of [0.5, 1]) {
        const px = x + Math.sin(h) * c.respawnProbeDistance * fraction;
        const pz = z - Math.cos(h) * c.respawnProbeDistance * fraction;
        if (!this.world.onAsphalt(px, pz) || this.barrierClearance(px, pz) < c.respawnProbeClearance) {
          clear = false;
          break;
        }
      }
      if (clear) return h;
    }
    return null;
  }

  private barrierClearance(x: number, z: number): number {
    let clearance = Infinity;
    for (const b of this.world.barriers) {
      const abx = b.bx - b.ax;
      const abz = b.bz - b.az;
      const lengthSq = abx * abx + abz * abz;
      const t = lengthSq > EPS ? clamp(((x - b.ax) * abx + (z - b.az) * abz) / lengthSq, 0, 1) : 0;
      const dx = x - (b.ax + abx * t);
      const dz = z - (b.az + abz * t);
      clearance = Math.min(clearance, Math.hypot(dx, dz) - b.radius);
    }
    return clearance;
  }

  /** Advance the bike by one fixed step. */
  step(dt: number, input: BikeInput): void {
    const s = this.state;
    const t = this.tune;

    if (s.crashed) {
      s.crashTimer -= dt;
      if (s.crashTimer <= 0) this.respawnAfterCrash();
      return;
    }

    const throttle = clamp(input.throttle, 0, 1);
    const rawSteer = clamp(input.steer, -1, 1);
    const rawFrontBrake = clamp(input.frontBrake, 0, 1);
    const rawRearBrake = clamp(input.rearBrake, 0, 1);

    // --- Input conditioning -------------------------------------------------
    const steerRate =
      Math.abs(rawSteer) > Math.abs(s.steer) && (rawSteer === 0 || s.steer === 0 || Math.sign(rawSteer) === Math.sign(s.steer))
        ? t.steering.steerRateIn
        : t.steering.steerRateOut;
    s.steer = moveToward(s.steer, rawSteer, steerRate * dt);
    s.throttle = throttle;
    s.inputFrontBrake = moveToward(
      s.inputFrontBrake,
      rawFrontBrake,
      (rawFrontBrake > s.inputFrontBrake ? t.brakes.frontPressRate : t.brakes.releaseRate) * dt,
    );
    s.inputRearBrake = moveToward(
      s.inputRearBrake,
      rawRearBrake,
      (rawRearBrake > s.inputRearBrake ? t.brakes.rearPressRate : t.brakes.releaseRate) * dt,
    );

    // --- Timers -------------------------------------------------------------
    if (s.shiftTimer > 0) {
      s.shiftTimer = Math.max(0, s.shiftTimer - dt);
      if (s.shiftTimer === 0) s.shiftDirection = 0;
    }
    s.shiftCooldown = Math.max(0, s.shiftCooldown - dt);
    s.downshiftCooldown = Math.max(0, s.downshiftCooldown - dt);

    // --- Boost --------------------------------------------------------------
    const wantBoost =
      input.boost &&
      throttle > t.boost.minThrottle &&
      s.shiftTimer <= 0 &&
      s.boost > 0 &&
      s.boostCooldown <= 0 &&
      (s.boosting || s.boost >= t.boost.minActivation);
    s.boosting = wantBoost;
    if (wantBoost) {
      s.boost = Math.max(0, s.boost - t.boost.drainPerSecond * dt);
      if (s.boost === 0) s.boostCooldown = t.boost.rechargeDelay;
    } else {
      if (s.boostCooldown > 0) s.boostCooldown = Math.max(0, s.boostCooldown - dt);
      else s.boost = Math.min(t.boost.capacity, s.boost + t.boost.rechargePerSecond * dt);
    }

    // --- Gearbox selection (uses the current gear before this step's drive) ---
    const g = t.gearbox;
    const gearCount = g.ratios.length;
    let ratio = this.totalRatio(s.gearIndex);
    let wheelRpm = this.rpmFromWheel(s.vLong, ratio);
    const upRpm = g.upshiftRpmBase + g.upshiftRpmRange * throttle;
    const downRpm = g.downshiftRpmBase + g.downshiftRpmRange * throttle;

    if (s.shiftCooldown <= 0 && s.gearIndex < gearCount - 1 && s.rpm >= upRpm) {
      s.gearIndex += 1;
      s.gear = s.gearIndex + 1;
      s.shiftDirection = 1;
      s.shiftTimer = g.shiftTime;
      s.shiftCooldown = g.shiftCooldown;
      s.downshiftCooldown = g.downshiftCooldown;
      ratio = this.totalRatio(s.gearIndex);
      wheelRpm = this.rpmFromWheel(s.vLong, ratio);
    } else if (s.downshiftCooldown <= 0 && s.gearIndex > 0 && s.rpm < downRpm) {
      const lowerWheelRpm = this.rpmFromWheel(s.vLong, this.totalRatio(s.gearIndex - 1));
      if (lowerWheelRpm < upRpm - g.downshiftHysteresis) {
        s.gearIndex -= 1;
        s.gear = s.gearIndex + 1;
        s.shiftDirection = -1;
        s.shiftTimer = g.shiftTime;
        s.downshiftCooldown = g.downshiftCooldown;
        ratio = this.totalRatio(s.gearIndex);
        wheelRpm = lowerWheelRpm;
      }
    }
    s.wheelRpm = wheelRpm;

    // --- Engine speed (clutch slip at launch, wheelspin, shift response) ------
    const e = t.engine;
    const launchRpm = e.idleRpm + (e.launchRpm - e.idleRpm) * throttle;
    const clutch = clamp((wheelRpm - (launchRpm - e.clutchSpanRpm)) / e.clutchSpanRpm, 0, 1);
    const slippingRpm = Math.max(launchRpm, wheelRpm);
    const engagedRpm = Math.max(e.idleRpm, wheelRpm);
    let targetRpm =
      slippingRpm +
      (engagedRpm - slippingRpm) * clutch +
      s.wheelspin * (wheelRpm * e.wheelspinRpmGain + e.wheelspinLaunchRpm);
    targetRpm = clamp(targetRpm, e.idleRpm, e.redlineRpm);
    s.rpm += (targetRpm - s.rpm) * (1 - Math.exp(-e.rpmResponse * dt));
    s.rpm = clamp(s.rpm, e.idleRpm, e.redlineRpm);

    // --- Surface and axle loads ---------------------------------------------
    const surfaceName = this.world.onAsphalt(s.x, s.z) ? 'asphalt' : 'grass';
    s.surface = surfaceName;
    const surface = t.surfaces[surfaceName];
    const mu = surface.lateralMu;

    const mass = t.bike.mass;
    const gravity = t.world.gravity;
    const totalWeight = mass * gravity;
    const transfer = (mass * s.aLongSmooth * t.bike.cgHeight) / t.bike.wheelbase;
    let frontLoad = totalWeight * t.bike.frontWeightBias - transfer;
    let rearLoad = totalWeight - frontLoad;
    const minLoad = t.bike.minAxleLoadFraction * totalWeight;
    if (frontLoad < minLoad) {
      frontLoad = minLoad;
      rearLoad = totalWeight - minLoad;
    } else if (rearLoad < minLoad) {
      rearLoad = minLoad;
      frontLoad = totalWeight - minLoad;
    }
    s.frontLoad = frontLoad;
    s.rearLoad = rearLoad;

    // --- Rear tire: drive, rear brake, engine brake, rear lock / wheelspin ----
    const b = t.brakes;
    const limitFactor = clamp((e.redlineRpm - s.rpm) / e.revLimiterSoftBand, 0, 1);
    const torque =
      this.torqueAt(s.rpm) * throttle * (s.boosting ? t.boost.torqueMultiplier : 1) * limitFactor;
    const driveRequest = s.shiftTimer > 0 ? 0 : Math.max(0, (torque * ratio * g.efficiency) / t.bike.wheelRadius);

    const rearGripForce = mu * rearLoad;
    const rearBrakeRequest = s.inputRearBrake * b.rearMaxForce;
    const rearLocked = rearBrakeRequest > rearGripForce;
    const rearBrakeForce = rearLocked ? rearGripForce * b.lockGripRatio : rearBrakeRequest;
    const rearAfterBrake = Math.sqrt(Math.max(0, rearGripForce * rearGripForce - rearBrakeForce * rearBrakeForce));
    const driveActual = Math.min(driveRequest, rearAfterBrake);
    const excessDrive = driveRequest - driveActual;
    const wheelspinTarget =
      excessDrive > 0 ? (rearAfterBrake > 1 ? clamp(excessDrive / rearAfterBrake, 0, b.maxWheelspinDisplay) : b.maxWheelspinDisplay) : 0;
    s.wheelspin += (wheelspinTarget - s.wheelspin) * (1 - Math.exp(-b.wheelspinResponse * dt));

    const engineBrakeRequest =
      s.vLong > 0.5
        ? ((1 - throttle) * e.engineBrakeTorque * (s.rpm / e.redlineRpm) * ratio * g.efficiency) / t.bike.wheelRadius
        : 0;
    const rearAfterDrive = Math.sqrt(Math.max(0, rearAfterBrake * rearAfterBrake - driveActual * driveActual));
    const engineBrakeActual = Math.min(engineBrakeRequest, rearAfterDrive);
    let rearLatCap = Math.sqrt(Math.max(0, rearAfterDrive * rearAfterDrive - engineBrakeActual * engineBrakeActual));
    if (rearLocked) rearLatCap *= b.lockLateralFactor;
    const rearLong = driveActual - rearBrakeForce - engineBrakeActual;

    // --- Front tire: front brake, front lock ---------------------------------
    const frontGripForce = mu * frontLoad;
    const frontBrakeRequest = s.inputFrontBrake * b.frontMaxForce;
    const frontLocked = frontBrakeRequest > frontGripForce;
    const frontBrakeForce = frontLocked ? frontGripForce * b.lockGripRatio : frontBrakeRequest;
    let frontLatCap = Math.sqrt(Math.max(0, frontGripForce * frontGripForce - frontBrakeForce * frontBrakeForce));
    if (frontLocked) frontLatCap *= b.lockLateralFactor;
    s.frontLocked = frontLocked;
    s.rearLocked = rearLocked;

    // --- Lean target from speed and turn radius ------------------------------
    // Low speed: limited by minimum turn radius. High speed: limited by lateral grip.
    // Steady-state lean is atan(v^2 / (R * g)) = atan(aLat / g).
    const st = t.steering;
    const speedAbs = Math.abs(s.vLong);
    const lowSpeedLean = st.maxLean * Math.sqrt(clamp(speedAbs / st.lowSpeedFullLeanSpeed, 0, 1));
    const maxLeanHere = Math.min(lowSpeedLean, Math.atan(mu));
    const steerLatAccel = gravity * Math.tan(maxLeanHere);
    const yawTarget = s.steer * Math.min(speedAbs / st.minTurnRadius, steerLatAccel / Math.max(speedAbs, 0.5));
    const leanTarget = clamp(Math.atan((speedAbs * yawTarget) / gravity), -maxLeanHere, maxLeanHere);

    const leanDiff = leanTarget - s.lean;
    const movingTowardCenter = s.lean !== 0 && Math.sign(leanDiff) !== Math.sign(s.lean);
    const leanRate = movingTowardCenter ? st.leanRateDown : st.leanRateUp;
    const leanStep = leanDiff * (1 - Math.exp(-st.leanResponse * dt));
    s.lean += clamp(leanStep, -leanRate * dt, leanRate * dt);

    // --- Yaw rate from lean, limited by front grip, plus rear-slide oversteer -
    const yawKin = speedAbs > 0.05 ? (gravity * Math.tan(s.lean)) / Math.max(speedAbs, st.yawSpeedFloor) : 0;
    const desiredLatForce = mass * s.vLong * yawKin;
    const frontDemand = Math.abs(desiredLatForce * st.frontLatShare);
    const rearDemand = Math.abs(desiredLatForce * (1 - st.frontLatShare));
    s.frontGrip = frontDemand > 1 ? clamp(frontLatCap / frontDemand, 0, 1) : 1;
    s.rearGrip = rearDemand > 1 ? clamp(rearLatCap / rearDemand, 0, 1) : 1;

    const rearSlide = 1 - s.rearGrip;
    let yawRate = yawKin * (st.frontSlideYawFloor + (1 - st.frontSlideYawFloor) * s.frontGrip);
    yawRate += Math.sign(yawKin) * rearSlide * st.oversteerYawGain * clamp(speedAbs / 10, 0, 1);
    yawRate = clamp(yawRate, -st.maxYawRate, st.maxYawRate);

    // --- Lateral tire force (friction-circle capped) --------------------------
    const latGripTotal = frontLatCap + rearLatCap;
    const latForceIdeal = -mass * s.vLat * st.lateralStiffness;
    const latForce = clamp(latForceIdeal, -latGripTotal, latGripTotal);

    // --- Drag, integrate -----------------------------------------------------
    const aeroForce = 0.5 * t.world.airDensity * t.aero.dragArea * surface.dragMultiplier * speedAbs * speedAbs;
    const rollingForce = surface.rollingResistance * (frontLoad + rearLoad);
    const dragForce = speedAbs > 0.01 ? aeroForce + rollingForce : 0;
    const slope = this.world.slopeAt ? this.world.slopeAt(s.x, s.z, s.heading) : 0;
    s.slope = slope;
    const aLong = (rearLong - frontBrakeForce - dragForce) / mass - gravity * slope;
    const aLat = latForce / mass;

    s.vLong = Math.max(0, s.vLong + (aLong + yawRate * s.vLat) * dt);
    s.vLat = clamp(s.vLat + (aLat - yawRate * s.vLong) * dt, -st.maxLateralSlip, st.maxLateralSlip);
    s.yawRate = yawRate;
    s.heading = wrapAngle(s.heading + yawRate * dt);

    const fx = Math.sin(s.heading);
    const fz = -Math.cos(s.heading);
    const rx = Math.cos(s.heading);
    const rz = Math.sin(s.heading);
    s.x += (fx * s.vLong + rx * s.vLat) * dt;
    s.z += (fz * s.vLong + rz * s.vLat) * dt;

    s.aLong = aLong;
    s.aLat = aLat;
    s.aLongSmooth += (aLong - s.aLongSmooth) * (1 - Math.exp(-dt / t.bike.weightTransferLag));

    // --- Overdriving: sustained grip loss at lean turns into a lowside --------
    const c = t.crash;
    const speedNow = Math.hypot(s.vLong, s.vLat);
    const hardSlide =
      speedNow > 4 &&
      ((Math.abs(s.lean) > c.lowsideMinLean && (s.frontGrip < c.lowsideGripRatio || s.rearGrip < c.lowsideGripRatio)) ||
        Math.abs(s.vLat) > c.latSlipCrash);
    s.sliding = hardSlide;
    if (hardSlide) {
      s.gripLossTime += dt;
    } else {
      s.gripLossTime = Math.max(0, s.gripLossTime - dt * 2);
    }
    if (s.gripLossTime >= c.lowsideTime) {
      this.triggerCrash('GRIP LOSS', Math.sign(s.lean) || 1);
      return;
    }

    // --- Barrier contact (analytic for the Stage 1 pad) -----------------------
    const impact = this.collideWithBarriers(fx, fz, rx, rz);
    if (impact > c.barrierImpactSpeed) {
      this.triggerCrash('BARRIER', Math.sign(s.lean) || 1);
      return;
    }

    // --- Remember a safe spot to respawn at -----------------------------------
    this.safeTimer += dt;
    if (this.safeTimer >= c.safeSampleInterval) {
      this.safeTimer = 0;
      const safeHere = this.world.canRespawn
        ? this.world.canRespawn(s.x, s.z)
        : this.world.onAsphalt(s.x, s.z) && this.barrierClearance(s.x, s.z) >= c.safeBarrierClearance;
      if (safeHere) {
        s.safeX = s.x;
        s.safeZ = s.z;
        s.safeHeading = s.heading;
      }
    }
  }

  /** Push out of barriers, kill inward velocity, return the hardest normal impact speed. */
  private collideWithBarriers(fx: number, fz: number, rx: number, rz: number): number {
    const s = this.state;
    const c = this.tune.collision;
    let vx = fx * s.vLong + rx * s.vLat;
    let vz = fz * s.vLong + rz * s.vLat;
    let hardestImpact = 0;

    for (const b of this.world.barriers) {
      const abx = b.bx - b.ax;
      const abz = b.bz - b.az;
      const lengthSq = abx * abx + abz * abz;
      const t = lengthSq > EPS ? clamp(((s.x - b.ax) * abx + (s.z - b.az) * abz) / lengthSq, 0, 1) : 0;
      const cx = b.ax + abx * t;
      const cz = b.az + abz * t;
      const dx = s.x - cx;
      const dz = s.z - cz;
      const minDist = c.bikeRadius + b.radius;
      const distSq = dx * dx + dz * dz;
      if (distSq >= minDist * minDist) continue;

      const dist = Math.sqrt(distSq);
      let nx: number;
      let nz: number;
      if (dist > EPS) {
        nx = dx / dist;
        nz = dz / dist;
      } else {
        const invLen = 1 / Math.sqrt(lengthSq || 1);
        nx = -abz * invLen;
        nz = abx * invLen;
      }
      s.x = cx + nx * minDist;
      s.z = cz + nz * minDist;

      const vn = vx * nx + vz * nz;
      if (vn < 0) {
        const impact = -vn;
        hardestImpact = Math.max(hardestImpact, impact);
        const tx = vx - vn * nx;
        const tz = vz - vn * nz;
        const tangentialScale = 1 - c.scrapeFriction * clamp(impact / 8, 0, 1);
        vx = tx * tangentialScale + nx * impact * c.bounce;
        vz = tz * tangentialScale + nz * impact * c.bounce;
      }
    }

    s.vLong = Math.max(0, vx * fx + vz * fz);
    s.vLat = clamp(vx * rx + vz * rz, -this.tune.steering.maxLateralSlip, this.tune.steering.maxLateralSlip);
    return hardestImpact;
  }
}
