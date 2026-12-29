import {
  BoxGeometry,
  BufferGeometry,
  CapsuleGeometry,
  CylinderGeometry,
  DoubleSide,
  Euler,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  TorusGeometry,
  Vector3,
  type Material,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { TUNING } from '../config/tuning.ts';
import type { BikeState } from '../game/types.ts';
import { makeShadowTexture } from './procedural.ts';

// Model space: forward is -Z, right is +X, up is +Y, origin on the ground between the wheels.
const WHEEL_RADIUS = TUNING.bike.wheelRadius;
const FRONT_AXLE_Z = -0.70;
const REAR_AXLE_Z = 0.70;
// Fork rake: the steering head sits behind and above the front axle.
const RAKE = Math.atan2(0.20, 0.53);

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const smoothstep = (value: number): number => {
  const t = clamp(value, 0, 1);
  return t * t * (3 - 2 * t);
};

// --- Small geometry toolkit ---------------------------------------------------------

const _euler = new Euler();
const _quat = new Quaternion();
const _pos = new Vector3();
const _scale = new Vector3();
const _mat = new Matrix4();
const UP = new Vector3(0, 1, 0);

/** Clone a geometry, bake a transform into it and return it non-indexed (so parts can merge). */
function xf(
  geo: BufferGeometry,
  x = 0,
  y = 0,
  z = 0,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1,
): BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  _euler.set(rx, ry, rz);
  _quat.setFromEuler(_euler);
  _pos.set(x, y, z);
  _scale.set(sx, sy, sz);
  _mat.compose(_pos, _quat, _scale);
  g.applyMatrix4(_mat);
  return g;
}

function merged(parts: BufferGeometry[]): BufferGeometry {
  const out = mergeGeometries(parts, false);
  if (!out) throw new Error('Redline Apex: bike geometry merge failed');
  out.computeBoundingSphere();
  return out;
}

/** Smooth ellipsoid with half-extents (sx, sy, sz) at (x, y, z). */
function blob(x: number, y: number, z: number, sx: number, sy: number, sz: number, rx = 0, ry = 0, rz = 0): BufferGeometry {
  return xf(new SphereGeometry(1, 22, 14), x, y, z, rx, ry, rz, sx, sy, sz);
}

function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, rx = 0, ry = 0, rz = 0): BufferGeometry {
  return xf(new BoxGeometry(1, 1, 1), x, y, z, rx, ry, rz, sx, sy, sz);
}

function cyl(
  radiusTop: number,
  radiusBottom: number,
  height: number,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
  radial = 12,
): BufferGeometry {
  return xf(new CylinderGeometry(radiusTop, radiusBottom, height, radial), x, y, z, rx, ry, rz);
}

/** Capsule limb from point A to point B (rounded ends, smooth normals). */
function limb(from: [number, number, number], to: [number, number, number], radius: number): BufferGeometry {
  const a = new Vector3(...from);
  const b = new Vector3(...to);
  const dir = b.clone().sub(a);
  const len = dir.length();
  const g = new CapsuleGeometry(radius, Math.max(0.02, len), 4, 10);
  const q = new Quaternion().setFromUnitVectors(UP, dir.normalize());
  const mid = a.clone().add(b).multiplyScalar(0.5);
  g.applyMatrix4(new Matrix4().compose(mid, q, new Vector3(1, 1, 1)));
  const nonIndexed = g.index ? g.toNonIndexed() : g;
  return nonIndexed;
}

// --- Shared material palette ----------------------------------------------------------

const M = {
  carbon: new MeshStandardMaterial({ color: 0x131519, roughness: 0.42, metalness: 0.45 }),
  metal: new MeshStandardMaterial({ color: 0x9aa2ab, roughness: 0.26, metalness: 1.0 }),
  gold: new MeshStandardMaterial({ color: 0xb08940, roughness: 0.3, metalness: 0.92 }),
  rubber: new MeshStandardMaterial({ color: 0x0c0d0f, roughness: 0.88, metalness: 0.02 }),
  rim: new MeshStandardMaterial({ color: 0x1d2127, roughness: 0.28, metalness: 0.9 }),
  suit: new MeshStandardMaterial({ color: 0x12151a, roughness: 0.56, metalness: 0.06 }),
  visor: new MeshPhysicalMaterial({ color: 0x05080d, roughness: 0.05, metalness: 0.9, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 1.5 }),
  screen: new MeshPhysicalMaterial({
    color: 0x18262f,
    roughness: 0.06,
    metalness: 0.3,
    transparent: true,
    opacity: 0.5,
    side: DoubleSide,
    depthWrite: false,
  }),
  headlight: new MeshStandardMaterial({ color: 0xfff4dd, emissive: 0xffe6b8, emissiveIntensity: 1.8, roughness: 0.15 }),
} as const;

// --- Shared geometry (built once, shared by every bike) -------------------------------

interface BikeGeos {
  paint: BufferGeometry;
  accent: BufferGeometry;
  carbon: BufferGeometry;
  metal: BufferGeometry;
  gold: BufferGeometry;
  rubber: BufferGeometry;
  suit: BufferGeometry;
  visor: BufferGeometry;
  screen: BufferGeometry;
  headlight: BufferGeometry;
  tail: BufferGeometry;
  steerPaint: BufferGeometry;
  steerMetal: BufferGeometry;
  steerGold: BufferGeometry;
  wheelFrontRubber: BufferGeometry;
  wheelFrontRim: BufferGeometry;
  wheelRearRubber: BufferGeometry;
  wheelRearRim: BufferGeometry;
}

/** Wheel geometry centered on the axle, spinning around X. */
function wheelGeos(front: boolean): { rubber: BufferGeometry; rim: BufferGeometry } {
  const width = front ? 1.0 : 1.25;
  const tire = xf(new TorusGeometry(0.245, 0.065, 14, 36), 0, 0, 0, 0, Math.PI / 2, 0, 1, 1, width);
  const rimParts: BufferGeometry[] = [
    xf(new TorusGeometry(0.176, 0.024, 8, 32), 0, 0, 0, 0, Math.PI / 2, 0, 1, 1, 1.3 * width),
    // Hub.
    xf(new CylinderGeometry(0.052, 0.052, 0.15 * width, 14), 0, 0, 0, 0, 0, Math.PI / 2),
  ];
  // Five spokes radiating in the wheel plane (YZ).
  for (let i = 0; i < 5; i++) {
    const a = (i * Math.PI * 2) / 5 + 0.31;
    rimParts.push(box(0, 0.152 * Math.cos(a), 0.152 * Math.sin(a), 0.032, 0.30, 0.026, a, 0, 0));
    rimParts.push(box(0.06 * width, 0.152 * Math.cos(a), 0.152 * Math.sin(a), 0.032, 0.30, 0.026, a, 0, 0));
  }
  // Brake discs.
  const discR = front ? 0.118 : 0.098;
  const discX = front ? [0.078, -0.078] : [-0.07];
  for (const x of discX) {
    rimParts.push(xf(new CylinderGeometry(discR, discR, 0.008, 24), x, 0, 0, 0, 0, Math.PI / 2));
  }
  if (!front) {
    // Rear sprocket.
    rimParts.push(xf(new CylinderGeometry(0.1, 0.1, 0.016, 20), 0.098, 0, 0, 0, 0, Math.PI / 2));
  }
  return { rubber: merged([tire]), rim: merged(rimParts) };
}

let bikeGeos: BikeGeos | null = null;

function getGeos(): BikeGeos {
  if (bikeGeos) return bikeGeos;

  const paint: BufferGeometry[] = [];
  const accent: BufferGeometry[] = [];
  const carbon: BufferGeometry[] = [];
  const metal: BufferGeometry[] = [];
  const gold: BufferGeometry[] = [];
  const rubber: BufferGeometry[] = [];
  const suit: BufferGeometry[] = [];

  // --- Bodywork (glossy painted blobs give a smooth, sculpted MotoGP-style fairing) ---
  for (const side of [-1, 1]) {
    // Side fairing pods.
    paint.push(blob(side * 0.066, 0.60, -0.33, 0.152, 0.197, 0.50, 0.06, 0, 0));
    // White lower stripe wrapped over the fairing.
    accent.push(blob(side * 0.068, 0.492, -0.35, 0.153, 0.05, 0.43, 0.1, 0, 0));
    // Mirrors.
    paint.push(blob(side * 0.325, 1.035, -0.60, 0.078, 0.038, 0.058, 0, side * 0.28, 0));
    carbon.push(box(side * 0.278, 1.0, -0.578, 0.018, 0.018, 0.085, 0.55, 0, side * 0.32));
    // Rigid rearsets.
    metal.push(xf(new CylinderGeometry(0.016, 0.016, 0.13, 8), side * 0.225, 0.44, 0.33, 0, 0, Math.PI / 2));
    carbon.push(box(side * 0.175, 0.45, 0.33, 0.03, 0.16, 0.08, -0.25, 0, 0));
  }
  // Nose, upper cowl, tank and tail.
  paint.push(blob(0, 0.855, -0.55, 0.175, 0.125, 0.33, 0.08, 0, 0));
  paint.push(blob(0, 0.80, -0.72, 0.145, 0.115, 0.22, 0.15, 0, 0));
  paint.push(blob(0, 0.845, -0.10, 0.205, 0.145, 0.35));
  paint.push(blob(0, 0.93, 0.72, 0.128, 0.10, 0.42, -0.14, 0, 0));
  paint.push(blob(0, 1.0, 1.03, 0.075, 0.062, 0.17, -0.14, 0, 0));
  // White racing stripes: tank centre, tail centre, nose centre.
  accent.push(blob(0, 0.848, -0.10, 0.056, 0.148, 0.353));
  accent.push(blob(0, 0.934, 0.72, 0.05, 0.103, 0.424, -0.14, 0, 0));
  // Air intake and belly pan.
  carbon.push(box(0, 0.842, -0.9, 0.15, 0.05, 0.05, 0.35, 0, 0));
  carbon.push(blob(0, 0.355, -0.24, 0.155, 0.10, 0.42));
  // Tank filler cap.
  metal.push(xf(new CylinderGeometry(0.042, 0.042, 0.022, 14), 0, 1.0, -0.03));

  // Headlights: two slim lenses in the nose.
  const headlight: BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    headlight.push(blob(side * 0.08, 0.808, -0.862, 0.044, 0.022, 0.028, 0.15, side * 0.3, 0));
  }

  // Tail light bar (own material so it can glow under braking).
  const tail = [box(0, 0.985, 1.125, 0.12, 0.026, 0.05, -0.14, 0, 0)];

  // --- Chassis, engine, swingarm, exhaust ---------------------------------------------
  carbon.push(box(0, 0.47, -0.08, 0.30, 0.28, 0.46, 0.15, 0, 0));
  carbon.push(box(0, 0.8, 0.5, 0.22, 0.1, 0.3));
  for (const side of [-1, 1]) {
    carbon.push(box(side * 0.115, 0.63, 0.02, 0.035, 0.13, 0.52, 0.22, 0, 0));
    carbon.push(box(side * 0.125, 0.405, 0.46, 0.045, 0.085, 0.56, 0.375, 0, 0));
  }
  carbon.push(box(0, 0.855, 0.37, 0.245, 0.055, 0.40, 0.03, 0, 0));
  carbon.push(box(0.145, 0.455, 0.44, 0.018, 0.022, 0.56, 0.375, 0, 0));
  // Rear hugger over the tire.
  {
    const hugger = new TorusGeometry(0.335, 0.035, 6, 14, 2.3);
    hugger.rotateY(Math.PI / 2);
    hugger.rotateX(0.25);
    carbon.push(xf(hugger, 0, 0, 0, 0, 0, 0, 0.9, 1, 1).translate(0, WHEEL_RADIUS, REAR_AXLE_Z));
  }
  // Rear axle.
  metal.push(xf(new CylinderGeometry(0.022, 0.022, 0.3, 10), 0, WHEEL_RADIUS, REAR_AXLE_Z, 0, 0, Math.PI / 2));
  // Exhaust: titanium muffler on the right, angled up and back.
  {
    const rx = Math.PI / 2 - 0.3;
    const dirY = Math.cos(rx);
    const dirZ = Math.sin(rx);
    metal.push(cyl(0.074, 0.052, 0.42, 0.2, 0.5, 0.56, rx, 0, 0, 16));
    carbon.push(cyl(0.05, 0.05, 0.035, 0.2 + dirY * 0.215, 0.5 + dirZ * 0.215, 0.56, rx, 0, 0, 14));
    carbon.push(cyl(0.066, 0.066, 0.03, 0.2, 0.5 - dirY * 0.2, 0.56 - dirZ * 0.2, rx, 0, 0, 14));
  }

  // --- Forks, bars, controls ------------------------------------------------------------
  for (const side of [-1, 1]) {
    // Inverted fork: gold upper tube fixed to the frame, chrome slider in the steering group.
    gold.push(cyl(0.037, 0.037, 0.34, side * 0.085, 0.70, -0.555, RAKE, 0, 0, 12));
    // Clip-on bar, grip and bar-end.
    metal.push(xf(new CylinderGeometry(0.016, 0.016, 0.1, 8), side * 0.255, 0.995, -0.46, 0, 0, Math.PI / 2));
    rubber.push(xf(new CylinderGeometry(0.025, 0.025, 0.115, 10), side * 0.295, 0.995, -0.46, 0, 0, Math.PI / 2));
    metal.push(xf(new CylinderGeometry(0.026, 0.026, 0.016, 10), side * 0.357, 0.995, -0.46, 0, 0, Math.PI / 2));
    // Brake lever hint (right side only, both looks fine as clutch/brake levers).
    metal.push(box(side * 0.3, 0.975, -0.5, 0.012, 0.018, 0.13, 0.12, side * 0.35, 0));
    // Footpeg.
    metal.push(xf(new CylinderGeometry(0.014, 0.014, 0.1, 8), side * 0.26, 0.445, 0.32, 0, 0, Math.PI / 2));
  }
  carbon.push(box(0, 0.845, -0.50, 0.24, 0.042, 0.11, RAKE, 0, 0));

  // --- Rider -----------------------------------------------------------------------------
  suit.push(limb([0, 1.03, 0.28], [0, 1.335, -0.03], 0.155));
  suit.push(limb([0, 1.34, -0.06], [0, 1.47, -0.165], 0.066));
  suit.push(blob(0, 1.0, 0.31, 0.16, 0.115, 0.15));
  for (const side of [-1, 1]) {
    // Upper arm, forearm, glove.
    suit.push(limb([side * 0.195, 1.33, -0.04], [side * 0.265, 1.165, -0.17], 0.054));
    suit.push(limb([side * 0.265, 1.165, -0.17], [side * 0.288, 1.005, -0.445], 0.047));
    suit.push(blob(side * 0.292, 1.0, -0.455, 0.05, 0.052, 0.062));
    // Team-colour shoulder pad and aero hump are part of the paint set below.
    paint.push(blob(side * 0.205, 1.36, -0.045, 0.086, 0.08, 0.10));
    // Thigh, shin, boot.
    suit.push(limb([side * 0.135, 0.985, 0.30], [side * 0.238, 0.725, 0.03], 0.076));
    suit.push(limb([side * 0.238, 0.725, 0.03], [side * 0.238, 0.45, 0.31], 0.058));
    carbon.push(blob(side * 0.238, 0.43, 0.36, 0.055, 0.062, 0.14, 0.12, 0, 0));
    // Knee slider.
    accent.push(blob(side * 0.308, 0.70, 0.03, 0.022, 0.036, 0.048, 0.1, 0, side * 0.15));
  }
  // Aero hump on the rider's back.
  paint.push(blob(0, 1.365, 0.135, 0.092, 0.104, 0.148, -0.62, 0, 0));

  // --- Windscreen -----------------------------------------------------------------------
  const screenGeo = new SphereGeometry(1, 20, 10, 0, Math.PI * 2, 0, Math.PI * 0.55);
  const screen = [xf(screenGeo, 0, 0.94, -0.6, 0.55, 0, 0, 0.135, 0.16, 0.26)];

  // --- Helmet ---------------------------------------------------------------------------
  paint.push(blob(0, 1.55, -0.215, 0.152, 0.148, 0.165));
  accent.push(blob(0, 1.552, -0.215, 0.05, 0.152, 0.168));
  const helmetVisor = [blob(0, 1.552, -0.32, 0.108, 0.046, 0.062, 0.12, 0, 0)];

  // --- Front steering assembly (steer group origin = front axle) ---------------------------
  const steerPaint: BufferGeometry[] = [];
  const steerMetal: BufferGeometry[] = [];
  const steerGold: BufferGeometry[] = [];
  {
    const fender = new TorusGeometry(0.345, 0.03, 6, 14, 1.75);
    fender.rotateY(Math.PI / 2);
    fender.rotateX(0.5);
    steerPaint.push(xf(fender, 0, 0, 0, 0, 0, 0, 1.5, 1, 1));
    steerMetal.push(xf(new CylinderGeometry(0.02, 0.02, 0.24, 10), 0, 0, 0, 0, 0, Math.PI / 2));
    for (const side of [-1, 1]) {
      steerMetal.push(cyl(0.026, 0.026, 0.32, side * 0.085, 0.165, 0.065, RAKE, 0, 0, 12));
      steerGold.push(box(side * 0.095, 0.12, 0.075, 0.03, 0.085, 0.065, RAKE, 0, 0));
    }
  }

  const front = wheelGeos(true);
  const rear = wheelGeos(false);

  bikeGeos = {
    paint: merged(paint),
    accent: merged(accent),
    carbon: merged(carbon),
    metal: merged(metal),
    gold: merged(gold),
    rubber: merged(rubber),
    suit: merged(suit),
    screen: merged(screen),
    headlight: merged(headlight),
    tail: merged(tail),
    visor: merged(helmetVisor),
    steerPaint: merged(steerPaint),
    steerMetal: merged(steerMetal),
    steerGold: merged(steerGold),
    wheelFrontRubber: front.rubber,
    wheelFrontRim: front.rim,
    wheelRearRubber: rear.rubber,
    wheelRearRim: rear.rim,
  };
  return bikeGeos;
}

const shadowTex = { current: null as ReturnType<typeof makeShadowTexture> | null };

function meshOf(geo: BufferGeometry, mat: Material, cast = true): Mesh {
  const mesh = new Mesh(geo, mat);
  mesh.castShadow = cast;
  mesh.receiveShadow = false;
  return mesh;
}

/**
 * Procedural sport bike and rider. Built from smooth painted bodywork, PBR metals,
 * clear-coated paint and a soft contact shadow, so it reads well at every quality preset.
 */
export class BikeModel {
  readonly root = new Group();

  private readonly leanPivot = new Group();
  private readonly frontSteer = new Group();
  private readonly frontSpin = new Group();
  private readonly rearSpin = new Group();
  private readonly tailMat: MeshStandardMaterial;
  private wheelAngle = 0;
  private rearWheelAngle = 0;

  constructor(options: { color?: number; number?: string } = {}) {
    const color = options.color ?? 0xe33b25;
    const geos = getGeos();

    const paint = new MeshPhysicalMaterial({
      color,
      metalness: 0.42,
      roughness: 0.3,
      clearcoat: 0.9,
      clearcoatRoughness: 0.08,
      envMapIntensity: 1.15,
    });
    const accent = new MeshPhysicalMaterial({
      color: 0xf1efe8,
      metalness: 0.2,
      roughness: 0.32,
      clearcoat: 0.8,
      clearcoatRoughness: 0.1,
      envMapIntensity: 1.0,
    });
    this.tailMat = new MeshStandardMaterial({
      color: 0x2a0503,
      emissive: 0xff1a08,
      emissiveIntensity: 1.2,
      roughness: 0.4,
    });

    const add = (parent: Group, geo: BufferGeometry, mat: Material, cast = true): Mesh => {
      const mesh = meshOf(geo, mat, cast);
      parent.add(mesh);
      return mesh;
    };

    // --- Static body + rider on the lean pivot -----------------------------------------
    add(this.leanPivot, geos.paint, paint);
    add(this.leanPivot, geos.accent, accent);
    add(this.leanPivot, geos.carbon, M.carbon);
    add(this.leanPivot, geos.metal, M.metal);
    add(this.leanPivot, geos.gold, M.gold);
    add(this.leanPivot, geos.rubber, M.rubber, false);
    add(this.leanPivot, geos.suit, M.suit);
    add(this.leanPivot, geos.visor, M.visor, false);
    add(this.leanPivot, geos.screen, M.screen, false);
    add(this.leanPivot, geos.headlight, M.headlight, false);
    add(this.leanPivot, geos.tail, this.tailMat, false);

    // --- Rear wheel ----------------------------------------------------------------------
    this.rearSpin.position.set(0, WHEEL_RADIUS, REAR_AXLE_Z);
    add(this.rearSpin, geos.wheelRearRubber, M.rubber);
    add(this.rearSpin, geos.wheelRearRim, M.rim);
    this.leanPivot.add(this.rearSpin);

    // --- Front wheel + fork sliders + fender in the steering group -------------------------
    this.frontSteer.position.set(0, WHEEL_RADIUS, FRONT_AXLE_Z);
    this.frontSpin.position.set(0, 0, 0);
    add(this.frontSpin, geos.wheelFrontRubber, M.rubber);
    add(this.frontSpin, geos.wheelFrontRim, M.rim);
    this.frontSteer.add(this.frontSpin);
    add(this.frontSteer, geos.steerPaint, paint);
    add(this.frontSteer, geos.steerMetal, M.metal);
    add(this.frontSteer, geos.steerGold, M.gold);
    this.leanPivot.add(this.frontSteer);

    this.root.add(this.leanPivot);

    // --- Soft contact shadow (always on, even on Low quality) ------------------------------
    if (!shadowTex.current) shadowTex.current = makeShadowTexture();
    const shadow = new Mesh(
      new PlaneGeometry(1.25, 2.7),
      new MeshBasicMaterial({
        map: shadowTex.current,
        transparent: true,
        opacity: 0.62,
        depthWrite: false,
        toneMapped: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      }),
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.02;
    shadow.renderOrder = 1;
    this.root.add(shadow);
  }

  setCameraDistance(_distance: number): void {
    // All parts are merged into a few meshes; no distance LOD is needed.
  }

  setHelmetView(_hidden: boolean): void {
    // The whole player bike is hidden by the caller in helmet view, so nothing to do here.
  }

  update(state: BikeState, dt: number, groundY = 0): void {
    this.root.position.set(state.x, groundY, state.z);
    this.root.rotation.y = -state.heading;

    const speedFactor = clamp(Math.abs(state.vLong) / 65, 0, 1);
    const steerVisual = state.steer * 0.3 * (1 - 0.78 * speedFactor);
    this.frontSteer.rotation.y = -steerVisual;

    if (!state.crashed) {
      this.wheelAngle += (state.vLong / WHEEL_RADIUS) * dt;
      this.rearWheelAngle += ((state.vLong * (1 + state.wheelspin * 0.9)) / WHEEL_RADIUS) * dt;
      this.frontSpin.rotation.x = -this.wheelAngle;
      this.rearSpin.rotation.x = -this.rearWheelAngle;
    }

    let roll = state.lean;
    if (state.crashed) {
      const elapsed = TUNING.crash.respawnDelay - state.crashTimer;
      const fall = smoothstep(elapsed / TUNING.crash.crashAnimationTime);
      roll = state.crashRollDir * (Math.abs(state.lean) + (1.36 - Math.abs(state.lean)) * fall);
    }
    const pitch = state.crashed ? 0 : clamp(state.aLongSmooth * 0.0045, -0.055, 0.04);
    this.leanPivot.rotation.set(pitch, 0, -roll);
    // Lift the leaning bike slightly so the tires do not sink into the asphalt.
    this.leanPivot.position.y = WHEEL_RADIUS * (1 - Math.cos(roll)) + (state.crashed ? 0.02 : 0);

    const brake = state.crashed ? 0 : Math.max(state.inputFrontBrake, state.inputRearBrake);
    this.tailMat.emissiveIntensity = 1.1 + brake * 5.2;
    void _mat;
  }
}
