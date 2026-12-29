import {
  AnimationClip,
  AnimationMixer,
  BoxGeometry,
  Color,
  Group,
  MathUtils,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  Quaternion,
  SphereGeometry,
  Texture,
  Vector3,
  type Material,
} from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { TUNING } from '../config/tuning.ts';
import type { BikeState } from '../game/types.ts';
import { PlaceholderBike } from './PlaceholderBike.ts';

const ASSET_BASE = import.meta.env.BASE_URL;
const BIKE_URL = `${ASSET_BASE}assets/models/vehicle-motorcycle.glb`;
const RIDER_URL = `${ASSET_BASE}assets/models/rider.glb`;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const smoothstep = (value: number): number => {
  const t = clamp(value, 0, 1);
  return t * t * (3 - 2 * t);
};

export interface BikeAssets {
  bike: GLTF;
  rider: GLTF;
}

/**
 * Load the CC0 Kenney motorcycle and Quaternius rider. Returns null when either
 * file fails: the caller then keeps the procedural placeholder bike.
 */
export async function loadBikeAssets(): Promise<BikeAssets | null> {
  try {
    const loader = new GLTFLoader();
    const [bike, rider] = await Promise.all([loader.loadAsync(BIKE_URL), loader.loadAsync(RIDER_URL)]);
    return { bike, rider };
  } catch (error) {
    console.warn('Redline Apex: GLB bike or rider failed to load, using the placeholder bike.', error);
    return null;
  }
}

// --- Rider pose ------------------------------------------------------------------
// The Quaternius rider is loaded in its "Man_Sitting" clip and then posed with
// world-axis rotations so it sits on the Kenney bike. Model space: +Z is forward.
type BoneOp = [bone: string, axis: 'x' | 'y' | 'z', degrees: number];

const POSE: BoneOp[] = [
  ['Abdomen', 'x', 14],
  ['Torso', 'x', 18],
  ['Neck', 'x', -12],
  ['Head', 'x', -16],
  // Arms out and down to the wide bars, elbows bent.
  ['UpperArmL', 'z', 17],
  ['UpperArmR', 'z', -17],
  ['UpperArmL', 'x', -38],
  ['UpperArmR', 'x', -44],
  ['LowerArmL', 'x', -66],
  ['LowerArmR', 'x', -66],
  // Knees grip the tank.
  ['UpperLegL', 'x', 12],
  ['UpperLegR', 'x', 12],
  ['UpperLegL', 'y', 10],
  ['UpperLegR', 'y', -10],
];

const RIDER_SCALE = 0.46;
const RIDER_HIPS_TARGET = new Vector3(0, 0.72, -0.06);
const RIDER_SITTING_TIME = 2.0;

const AXES: Record<'x' | 'y' | 'z', Vector3> = {
  x: new Vector3(1, 0, 0),
  y: new Vector3(0, 1, 0),
  z: new Vector3(0, 0, 1),
};

function rotateBoneWorld(bone: Object3D, axis: 'x' | 'y' | 'z', degrees: number): void {
  if (!bone.parent) return;
  bone.updateWorldMatrix(true, false);
  const worldQ = bone.getWorldQuaternion(new Quaternion());
  const parentQ = bone.parent.getWorldQuaternion(new Quaternion());
  const delta = new Quaternion().setFromAxisAngle(AXES[axis], MathUtils.degToRad(degrees));
  bone.quaternion.copy(parentQ.invert().multiply(delta.multiply(worldQ)));
  bone.updateMatrixWorld(true);
}

// --- Colour map tint ---------------------------------------------------------------

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h / 6, s, l];
}

function hue2rgb(p: number, q: number, t: number): number {
  let x = t;
  if (x < 0) x += 1;
  if (x > 1) x -= 1;
  if (x < 1 / 6) return p + (q - p) * 6 * x;
  if (x < 0.5) return q;
  if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
  return p;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hue2rgb(p, q, h + 1 / 3), hue2rgb(p, q, h), hue2rgb(p, q, h - 1 / 3)];
}

/**
 * Recolour the teal paint swatches of the Kenney palette texture to the racer's
 * colour. Grey, white and black swatches stay as they are.
 */
function tintColormap(source: Texture, color: number, cache: Map<string, Texture>): Texture {
  const key = `${color}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const image = source.image as CanvasImageSource | undefined;
  if (!image || typeof document === 'undefined') return source;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return source;
  ctx.drawImage(image, 0, 0, size, size);
  const data = ctx.getImageData(0, 0, size, size);
  const [th, ts, tl] = rgbToHsl(((color >> 16) & 255) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255);
  const px = data.data;
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i] / 255;
    const g = px[i + 1] / 255;
    const b = px[i + 2] / 255;
    const [h, s, l] = rgbToHsl(r, g, b);
    // The Kenney bike paints its fairing with teal swatches (#338462 family).
    // Remap those to the racer colour; greys, tyres and metals stay as they are.
    if (h < 0.3 || h > 0.52 || s < 0.22) continue;
    const local = (h - 0.41) * 2; // -0.11 .. 0.11 around the paint hue
    const hue = (th + local * 0.4 + 1) % 1;
    const light = Math.min(0.85, Math.max(0.06, l + (tl - 0.36) * 0.55));
    const [nr, ng, nb] = hslToRgb(hue, Math.min(1, Math.max(0.3, ts * 0.95)), light);
    px[i] = Math.round(nr * 255);
    px[i + 1] = Math.round(ng * 255);
    px[i + 2] = Math.round(nb * 255);
  }
  ctx.putImageData(data, 0, 0);
  // A fresh texture (own GPU upload, own Source) that keeps the wrap mode,
  // flipY and glTF UV transform of the original.
  const tex = new Texture(canvas);
  tex.colorSpace = source.colorSpace;
  tex.flipY = source.flipY;
  tex.wrapS = source.wrapS;
  tex.wrapT = source.wrapT;
  tex.magFilter = source.magFilter;
  tex.minFilter = source.minFilter;
  tex.anisotropy = 4;
  tex.offset.copy(source.offset);
  tex.repeat.copy(source.repeat);
  tex.center.copy(source.center);
  tex.rotation = source.rotation;
  tex.matrixAutoUpdate = source.matrixAutoUpdate;
  tex.matrix.copy(source.matrix);
  tex.needsUpdate = true;
  cache.set(key, tex);
  return tex;
}

// --- Rider materials -------------------------------------------------------------

function tintRider(root: Object3D, color: number): void {
  const racer = new Color(color);
  const suit = racer.clone().offsetHSL(0, -0.1, -0.08);
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    const apply = (m: Material): Material => {
      const name = m.name;
      if (name === 'Shirt') {
        const c = m.clone() as MeshStandardMaterial;
        c.color.copy(suit);
        c.roughness = 0.62;
        return c;
      }
      if (name === 'Pants') {
        const c = m.clone() as MeshStandardMaterial;
        c.color.setHex(0x1b1f26);
        c.roughness = 0.68;
        return c;
      }
      if (name === 'Hair') {
        const c = m.clone() as MeshStandardMaterial;
        c.color.setHex(0x101114);
        return c;
      }
      return m;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(apply) : apply(mesh.material);
  });
}

function buildHelmet(color: number): Group {
  const group = new Group();
  const shell = new Mesh(
    new SphereGeometry(0.36, 22, 16),
    new MeshStandardMaterial({ color, roughness: 0.28, metalness: 0.25 }),
  );
  shell.scale.set(0.92, 0.96, 1.08);
  shell.castShadow = true;
  group.add(shell);
  const stripe = new Mesh(
    new SphereGeometry(0.363, 22, 12, 0, Math.PI * 2, 0, Math.PI * 0.36),
    new MeshStandardMaterial({ color: 0xf2efe6, roughness: 0.32, metalness: 0.15 }),
  );
  stripe.scale.set(0.95, 0.98, 1.13);
  stripe.position.y = 0.02;
  group.add(stripe);
  const visor = new Mesh(
    new BoxGeometry(0.44, 0.15, 0.18),
    new MeshStandardMaterial({ color: 0x0a0f14, roughness: 0.08, metalness: 0.7 }),
  );
  visor.position.set(0, -0.04, 0.3);
  group.add(visor);
  return group;
}

/** Build a posed rider scene: Quaternius rig in riding pose plus an original helmet. */
function buildRider(assets: BikeAssets, color: number): { group: Group; head: Object3D | null } {
  const group = new Group();
  const rider = cloneSkinned(assets.rider.scene);
  group.add(rider);
  tintRider(rider, color);

  // Sample the "Man_Sitting" clip once to get a clean seated base pose.
  const clip = AnimationClip.findByName(assets.rider.animations, 'Man_Sitting');
  if (clip) {
    const mixer = new AnimationMixer(rider);
    const action = mixer.clipAction(clip);
    action.play();
    mixer.setTime(RIDER_SITTING_TIME);
  }
  rider.updateMatrixWorld(true);

  for (const [name, axis, degrees] of POSE) {
    const bone = rider.getObjectByName(name);
    if (bone) rotateBoneWorld(bone, axis, degrees);
  }
  rider.updateMatrixWorld(true);

  // Scale and place the rider so the hips land on the seat.
  const hips = rider.getObjectByName('Hips');
  group.scale.setScalar(RIDER_SCALE);
  if (hips) {
    const hipWorld = hips.getWorldPosition(new Vector3());
    group.position.set(
      RIDER_HIPS_TARGET.x - hipWorld.x * RIDER_SCALE,
      RIDER_HIPS_TARGET.y - hipWorld.y * RIDER_SCALE,
      RIDER_HIPS_TARGET.z - hipWorld.z * RIDER_SCALE,
    );
  }
  group.updateMatrixWorld(true);

  // Helmet sits on the head bone, upright and facing forward.
  let head: Object3D | null = null;
  const headBone = rider.getObjectByName('Head');
  if (headBone) {
    const headPos = headBone.getWorldPosition(new Vector3());
    group.worldToLocal(headPos);
    head = buildHelmet(color);
    head.position.copy(headPos);
    head.position.y += 0.26;
    head.position.z += 0.03;
    group.add(head);
  }
  return { group, head };
}

// --- GLB bike visual -------------------------------------------------------------

interface GlbVisual {
  model: Group;
  steer: Group;
  wheelFront: Object3D;
  wheelBack: Object3D;
  rider: Group;
  head: Object3D | null;
}

let bikeProto: Object3D | null = null;
const tintCache = new Map<string, Texture>();

function makeVisual(assets: BikeAssets, color: number): GlbVisual {
  if (!bikeProto) bikeProto = assets.bike.scene;

  const model = new Group();
  // The Kenney bike faces +Z; the game uses -Z as forward.
  model.rotation.y = Math.PI;
  const bike = bikeProto.clone(true);
  model.add(bike);

  const wheelBack = bike.getObjectByName('wheel-back') ?? new Object3D();
  const wheelFront = bike.getObjectByName('wheel-front') ?? new Object3D();
  const fork = bike.getObjectByName('fork');

  bike.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.receiveShadow = false;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const mapped = mats.map((m) => {
      const std = m as MeshStandardMaterial;
      if (!std.map) return m;
      const c = std.clone();
      c.map = tintColormap(std.map, color, tintCache);
      c.roughness = 0.55;
      c.metalness = 0;
      return c;
    });
    mesh.material = Array.isArray(mesh.material) ? mapped : mapped[0];
  });

  // Steering pivot at the front axle: the fork and the front wheel turn together.
  bike.updateMatrixWorld(true);
  const steer = new Group();
  steer.position.set(0, 0.3, 0.857);
  bike.add(steer);
  steer.updateMatrixWorld(true);
  if (fork) {
    const world = fork.getWorldPosition(new Vector3());
    steer.attach(fork);
    fork.position.copy(steer.worldToLocal(world));
  }
  {
    const world = wheelFront.getWorldPosition(new Vector3());
    steer.attach(wheelFront);
    wheelFront.position.copy(steer.worldToLocal(world));
  }

  const rider = buildRider(assets, color);
  model.add(rider.group);

  return { model, steer, wheelFront, wheelBack, rider: rider.group, head: rider.head };
}

/**
 * A race bike on the grid. Uses the CC0 Kenney motorcycle and Quaternius rider
 * when the GLBs are available, otherwise the procedural placeholder bike.
 */
export class BikeModel {
  readonly root = new Group();
  readonly isGlb: boolean;

  private readonly placeholder: PlaceholderBike | null = null;
  private readonly leanPivot = new Group();
  private readonly visual: GlbVisual | null = null;
  private wheelAngle = 0;
  private rearWheelAngle = 0;
  private readonly radiusScale: number;
  private cameraDistance = 0;

  constructor(options: { color?: number; assets?: BikeAssets | null } = {}) {
    const color = options.color ?? 0xe33b25;
    let visual: GlbVisual | null = null;
    if (options.assets) {
      try {
        visual = makeVisual(options.assets, color);
      } catch (error) {
        console.warn('Redline Apex: could not build the GLB bike, using the placeholder.', error);
      }
    }
    this.visual = visual;
    if (visual) {
      this.isGlb = true;
      this.root.add(this.leanPivot);
      this.leanPivot.add(visual.model);
      // Scale from the Kenney wheel radius (0.3 m) to the simulated one.
      this.radiusScale = TUNING.bike.wheelRadius / 0.3;
      visual.model.scale.setScalar(this.radiusScale);
    } else {
      this.isGlb = false;
      this.placeholder = new PlaceholderBike({ color });
      this.root.add(this.placeholder.root);
      this.radiusScale = 1;
    }
  }

  /** Distance to the camera, used for the rider LOD (hide the skinned rider far away). */
  setCameraDistance(distance: number): void {
    this.cameraDistance = distance;
  }

  setHelmetView(hidden: boolean): void {
    if (this.placeholder) {
      this.placeholder.setHelmetView(hidden);
      return;
    }
    if (this.visual?.head) this.visual.head.visible = !hidden;
  }

  update(state: BikeState, dt: number, groundY = 0): void {
    if (this.placeholder) {
      this.placeholder.update(state, dt, groundY);
      return;
    }
    const v = this.visual;
    if (!v) return;
    v.rider.visible = this.cameraDistance < TUNING.camera.riderLodDistance;
    this.root.position.set(state.x, groundY, state.z);
    this.root.rotation.y = -state.heading;

    const speedFactor = clamp(Math.abs(state.vLong) / 65, 0, 1);
    const steerVisual = state.steer * 0.3 * (1 - 0.78 * speedFactor);
    // Model space (+Z forward): a positive Y rotation turns the wheel to +X.
    v.steer.rotation.y = steerVisual;

    if (!state.crashed) {
      const r = TUNING.bike.wheelRadius * this.radiusScale;
      this.wheelAngle += (state.vLong / r) * dt;
      this.rearWheelAngle += ((state.vLong * (1 + state.wheelspin * 0.9)) / r) * dt;
      v.wheelFront.rotation.x = this.wheelAngle;
      v.wheelBack.rotation.x = this.rearWheelAngle;
    }

    let roll = state.lean;
    if (state.crashed) {
      const elapsed = TUNING.crash.respawnDelay - state.crashTimer;
      const fall = smoothstep(elapsed / TUNING.crash.crashAnimationTime);
      roll = state.crashRollDir * (Math.abs(state.lean) + (1.36 - Math.abs(state.lean)) * fall);
    }
    const pitch = state.crashed ? 0 : clamp(state.aLongSmooth * 0.0045, -0.055, 0.04);
    this.leanPivot.rotation.set(pitch, 0, -roll);
    this.leanPivot.position.y = TUNING.bike.wheelRadius * (1 - Math.cos(roll));
  }
}
