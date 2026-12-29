// Every handling, drivetrain, surface, crash, race, AI and camera tuning value lives here.
export const TUNING = {
  world: {
    gravity: 9.81,
    airDensity: 1.225,
  },

  bike: {
    mass: 220, // kg, bike + rider
    wheelbase: 1.42, // m
    cgHeight: 0.56, // m
    frontWeightBias: 0.53,
    wheelRadius: 0.31, // m
    weightTransferLag: 0.14, // s
    minAxleLoadFraction: 0.04,
  },

  steering: {
    maxLean: 0.8, // rad, about 46 degrees
    lowSpeedFullLeanSpeed: 16, // m/s, below this full steer gives less lean
    minTurnRadius: 4.4, // m at walking pace
    leanRateUp: 1.35, // rad/s, roll in toward the target lean (about 0.6 s to full lean)
    leanRateDown: 2.4, // rad/s, stand the bike back up
    leanResponse: 11, // 1/s
    steerRateIn: 2.4, // 1/s, keyboard ramp toward full lock (0.42 s), so taps give partial steer
    steerRateOut: 5.0, // 1/s
    lateralStiffness: 17, // 1/s, tire lateral damping
    frontLatShare: 0.54,
    oversteerYawGain: 0.24, // rad/s from full rear slide
    frontSlideYawFloor: 0.12,
    yawSpeedFloor: 0.35, // m/s
    maxYawRate: 2.6, // rad/s
    maxLateralSlip: 24, // m/s
  },

  engine: {
    idleRpm: 1400,
    launchRpm: 6200,
    redlineRpm: 13500,
    revLimiterSoftBand: 350, // rpm over which torque fades to zero
    engineBrakeTorque: 5.0, // Nm at redline, closed throttle
    rpmResponse: 14, // 1/s
    wheelspinRpmGain: 2.0, // extra rpm per rpm of wheel speed at full wheelspin
    wheelspinLaunchRpm: 2200, // extra rpm at full wheelspin and zero wheel speed
    clutchSpanRpm: 1200,
    torqueCurve: [
      [1000, 52],
      [3000, 64],
      [5000, 74],
      [7000, 84],
      [9000, 91],
      [10500, 93],
      [12000, 85],
      [13000, 76],
      [13500, 70],
    ],
  },

  gearbox: {
    primaryRatio: 1.5,
    finalRatio: 2.0,
    ratios: [3.8, 3.05, 2.6, 2.28, 2.05, 1.8],
    efficiency: 0.88,
    shiftTime: 0.12, // s of drive cut
    shiftCooldown: 0.28, // s
    downshiftCooldown: 0.22, // s between kickdown steps
    upshiftRpmBase: 7900,
    upshiftRpmRange: 4500, // + at full throttle
    downshiftRpmBase: 2800,
    downshiftRpmRange: 3000, // + at full throttle
    downshiftHysteresis: 1300, // rpm
  },

  brakes: {
    frontMaxForce: 1800, // N
    rearMaxForce: 760, // N
    frontPressRate: 3.5, // 1/s, brake lever squeeze (weight shifts forward while it builds)
    rearPressRate: 7.0, // 1/s
    releaseRate: 9.0, // 1/s
    lockGripRatio: 0.9,
    lockLateralFactor: 0.12,
    maxWheelspinDisplay: 1.5,
    wheelspinResponse: 10, // 1/s
  },

  surfaces: {
    asphalt: {
      label: 'Asphalt',
      lateralMu: 1.16,
      rollingResistance: 0.014,
      dragMultiplier: 1.0,
    },
    grass: {
      label: 'Grass',
      lateralMu: 0.42,
      rollingResistance: 0.075,
      dragMultiplier: 2.4,
    },
  },

  aero: {
    dragArea: 0.308, // Cd * A, m2
  },

  boost: {
    torqueMultiplier: 1.16,
    capacity: 100,
    drainPerSecond: 28,
    rechargePerSecond: 9,
    rechargeDelay: 0.8, // s after emptying
    minActivation: 10, // tank needed to start a boost
    minThrottle: 0.05,
  },

  crash: {
    barrierImpactSpeed: 4.5, // m/s into the barrier
    lowsideGripRatio: 0.86,
    lowsideMinLean: 0.35, // rad
    lowsideTime: 1.15, // s of sustained grip loss: a brief slide is forgiven, holding it lowsides
    latSlipCrash: 8.5, // m/s
    respawnDelay: 1.35, // s
    respawnSpeed: 18, // m/s: rejoin at about 65 km/h so a crash costs time, not the race
    safeSampleInterval: 0.3, // s
    safeBarrierClearance: 2.0, // m
    respawnProbeDistance: 18, // m of clear asphalt needed ahead
    respawnProbeClearance: 1.6, // m
    crashAnimationTime: 0.45, // s
  },

  collision: {
    bikeRadius: 0.38, // m
    barrierRadius: 0.3, // m
    bounce: 0.12,
    scrapeFriction: 0.55,
  },

  camera: {
    fov: 62,
    near: 0.1,
    far: 4200,
    distance: 3.8, // m
    height: 1.8, // m
    lookAhead: 7.0, // m
    lookHeight: 0.8, // m
    distanceGain: 0.005, // m per km/h
    heightGain: 0.001, // m per km/h
    lookAheadGain: 0.03, // m per km/h
    positionResponse: 7.5, // 1/s
    lookResponse: 12, // 1/s
    rollFactor: 0.06,
    fovSpeedGain: 10, // extra FOV degrees at 280 km/h
    riderLodDistance: 110, // m: hide the skinned rider mesh beyond this camera distance
    helmetFov: 70,
    helmetEyeHeight: 1.6, // m above the road
    helmetEyeForward: -0.06, // m in bike space (negative is forward)
    helmetRoll: 0.9,
    helmetPitch: -0.06,
    shakeBase: 0.0015, // m
    shakeSpeed: 0.011, // m at 280 km/h
    shakeGrass: 2.2, // multiplier on grass
    shakeCrash: 0.09, // m impulse on crash
  },

  race: {
    laps: 3,
    racers: 6,
    countdownSeconds: 3.2, // 3, 2, 1
    goDisplaySeconds: 1.0,
    gridBack: 9, // m from the start line to the first grid slot
    gridGap: 6.2, // m between grid slots along the track
    gridLateral: 1.9, // m each side of the centre line
  },

  ai: {
    // cornerG is the lateral grip the rider plans with; brakeG is planned braking.
    difficulties: {
      easy: { label: 'Easy', cornerG: 0.48, brakeG: 0.35, topSpeed: 180, boost: false, passBias: 0.45 },
      normal: { label: 'Normal', cornerG: 0.56, brakeG: 0.44, topSpeed: 208, boost: false, passBias: 0.7 },
      hard: { label: 'Hard', cornerG: 0.78, brakeG: 0.66, topSpeed: 262, boost: true, passBias: 1 },
    },
    lookaheadMin: 8, // m
    lookaheadBase: 5.5, // m
    lookaheadGain: 0.36, // s of travel
    lookaheadMax: 40, // m
    throttleGain: 0.3, // throttle per m/s below target
    brakeGain: 0.2, // brake per m/s above target
    leanThrottleStart: 0.22, // rad, throttle gets limited above this lean
    leanThrottleSlope: 2.8,
    brakeLeanLimit: 0.78, // rad, no brake above this lean
    previewTime: 0.12, // s ahead for target speed
    passLookAhead: 30, // m
    passSideGap: 2.5, // m lateral move to pass
    passClearance: 1.65, // m from track edge
    passMinGap: 1.7, // m lateral gap that triggers a pass
    passLatG: 0.25, // g, most cornering load allowed over the next 60 m to start a pass
    passMinSpeed: 95, // km/h, below this the rider follows instead of pulling out
    passMaxTime: 5.5, // s, longest a rider keeps a pass lane open before dropping back
    followGap: 5.5, // m, gap a rider keeps behind another bike in the same lane
    passBrakeGap: 7, // m gap where a rider lifts to avoid a hit
    lineOffsetLimit: 4.2, // m from centre line
    maxLateralRate: 3.2, // m/s of passing offset change
    boostMinSpeed: 165, // km/h
    cruiseSpeed: 140, // km/h after the flag
  },
} as const;

export type Tuning = typeof TUNING;
export type SurfaceName = keyof Tuning['surfaces'];
