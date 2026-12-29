import {
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  ClampToEdgeWrapping,
  CylinderGeometry,
  DoubleSide,
  Euler,
  Float32BufferAttribute,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  RepeatWrapping,
  RingGeometry,
  SRGBColorSpace,
  SphereGeometry,
  TextureLoader,
  Vector2,
  Vector3,
  type Material,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { TUNING } from '../config/tuning.ts';
import type { BikeState } from '../game/types.ts';
import { makeBrakeDiscTexture, makeCarbonTexture, makeShadowTexture } from './procedural.ts';

// Model space: forward is -Z, right is +X, up is +Y, origin on the ground between the wheels.
const WHEEL_RADIUS = TUNING.bike.wheelRadius;
const FRONT_AXLE_Z = -TUNING.bike.wheelbase / 2;
const REAR_AXLE_Z = TUNING.bike.wheelbase / 2;
// Fork rake: the steering head sits behind and above the front axle.
const RAKE = Math.atan2(0.20, 0.53);
const ASSET_BASE = import.meta.env.BASE_URL;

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
  return xf(new SphereGeometry(1, 18, 12), x, y, z, rx, ry, rz, sx, sy, sz);
}

function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, rx = 0, ry = 0, rz = 0): BufferGeometry {
  return xf(new BoxGeometry(1, 1, 1, 1, 1, 1), x, y, z, rx, ry, rz, sx, sy, sz);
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
  radial = 16,
): BufferGeometry {
  return xf(new CylinderGeometry(radiusTop, radiusBottom, height, radial), x, y, z, rx, ry, rz);
}

// --- Lofted surfaces ----------------------------------------------------------------
// Real bodywork is made of closed, smoothly lofted shells instead of spheres and boxes.
// Every loft is built as an indexed mesh, its winding is fixed from the signed volume,
// smooth normals are computed on the shared vertices, then it is converted for merging.

interface RawGeo {
  pos: number[];
  uv: number[];
  idx: number[];
}

function buildLoft(raw: RawGeo): BufferGeometry {
  // Signed volume: make the winding face outward.
  const { pos, idx } = raw;
  let vol = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3;
    const b = idx[i + 1] * 3;
    const c = idx[i + 2] * 3;
    vol +=
      pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) +
      pos[a + 1] * (pos[b + 2] * pos[c] - pos[b] * pos[c + 2]) +
      pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]);
  }
  if (vol < 0) {
    for (let i = 0; i < idx.length; i += 3) {
      const t = idx[i + 1];
      idx[i + 1] = idx[i + 2];
      idx[i + 2] = t;
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new Float32BufferAttribute(raw.uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const out = g.toNonIndexed();
  g.dispose();
  out.computeBoundingSphere();
  return out;
}

const catmull = (p0: number, p1: number, p2: number, p3: number, t: number): number => {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
};

/** Cross-section of a loft along Z. w = half width, hTop / hBot = half height above / below y, n = squareness. */
interface Sec {
  z: number;
  y: number;
  w: number;
  hTop: number;
  hBot?: number;
  x?: number;
  n?: number;
}

function sampleSecs(secs: Sec[], sub = 3): Sec[] {
  if (sub <= 0 || secs.length < 2) return secs;
  const at = (i: number): Sec => secs[clamp(i, 0, secs.length - 1)];
  const out: Sec[] = [];
  for (let i = 0; i < secs.length - 1; i++) {
    const s0 = at(i - 1);
    const s1 = at(i);
    const s2 = at(i + 1);
    const s3 = at(i + 2);
    const steps = i === secs.length - 2 ? sub + 1 : sub;
    for (let k = 0; k < steps; k++) {
      const t = k / sub;
      const hb = (s: Sec): number => s.hBot ?? s.hTop;
      out.push({
        z: catmull(s0.z, s1.z, s2.z, s3.z, t),
        y: catmull(s0.y, s1.y, s2.y, s3.y, t),
        w: Math.max(0.004, catmull(s0.w, s1.w, s2.w, s3.w, t)),
        hTop: Math.max(0.004, catmull(s0.hTop, s1.hTop, s2.hTop, s3.hTop, t)),
        hBot: Math.max(0.004, catmull(hb(s0), hb(s1), hb(s2), hb(s3), t)),
        x: catmull(s0.x ?? 0, s1.x ?? 0, s2.x ?? 0, s3.x ?? 0, t),
        n: Math.max(1.4, catmull(s0.n ?? 2.4, s1.n ?? 2.4, s2.n ?? 2.4, s3.n ?? 2.4, t)),
      });
    }
  }
  out.push(secs[secs.length - 1]);
  return out;
}

/** Closed body loft along Z with super-elliptic cross-sections. */
function loftZ(secIn: Sec[], radial = 24, sub = 3): BufferGeometry {
  const secs = sampleSecs(secIn, sub);
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i < secs.length; i++) {
    const s = secs[i];
    const n = s.n ?? 2.4;
    const ex = 2 / n;
    const hb = s.hBot ?? s.hTop;
    const cx = s.x ?? 0;
    for (let j = 0; j < radial; j++) {
      const th = -Math.PI / 2 + (j / radial) * Math.PI * 2;
      const c = Math.cos(th);
      const si = Math.sin(th);
      const px = cx + s.w * Math.sign(c) * Math.pow(Math.abs(c), ex);
      const py = s.y + (si >= 0 ? s.hTop : hb) * Math.sign(si) * Math.pow(Math.abs(si), ex);
      pos.push(px, py, s.z);
      uv.push(j / radial, 1 - i / (secs.length - 1));
    }
  }
  for (let i = 0; i < secs.length - 1; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * radial + j;
      const b = i * radial + ((j + 1) % radial);
      const c = (i + 1) * radial + j;
      const d = (i + 1) * radial + ((j + 1) % radial);
      idx.push(a, b, c, b, d, c);
    }
  }
  // End caps.
  for (const end of [0, secs.length - 1]) {
    const s = secs[end];
    const ci = pos.length / 3;
    pos.push(s.x ?? 0, s.y, s.z);
    uv.push(0.5, 0.5);
    const base = end * radial;
    for (let j = 0; j < radial; j++) {
      const a = base + j;
      const b = base + ((j + 1) % radial);
      if (end === 0) idx.push(ci, b, a);
      else idx.push(ci, a, b);
    }
  }
  return buildLoft({ pos, uv, idx });
}

interface PathPt {
  p: [number, number, number];
  rx: number;
  ry: number;
}

function samplePath(pts: PathPt[], sub: number): PathPt[] {
  if (sub <= 0 || pts.length < 2) return pts;
  const at = (i: number): PathPt => pts[clamp(i, 0, pts.length - 1)];
  const out: PathPt[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = at(i - 1);
    const b = at(i);
    const c = at(i + 1);
    const d = at(i + 2);
    const steps = i === pts.length - 2 ? sub + 1 : sub;
    for (let k = 0; k < steps; k++) {
      const t = k / sub;
      out.push({
        p: [
          catmull(a.p[0], b.p[0], c.p[0], d.p[0], t),
          catmull(a.p[1], b.p[1], c.p[1], d.p[1], t),
          catmull(a.p[2], b.p[2], c.p[2], d.p[2], t),
        ],
        rx: Math.max(0.003, catmull(a.rx, b.rx, c.rx, d.rx, t)),
        ry: Math.max(0.003, catmull(a.ry, b.ry, c.ry, d.ry, t)),
      });
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** Closed smooth tube along a path with elliptical cross-sections (rx side, ry front/back). */
function loftPath(ptsIn: PathPt[], radial = 14, sub = 3, upHint: [number, number, number] = [0, 1, 0]): BufferGeometry {
  const pts = samplePath(ptsIn, sub);
  const n = pts.length;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const up = new Vector3(...upHint);
  const t = new Vector3();
  const side = new Vector3();
  const up2 = new Vector3();
  let v = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)].p;
    const b = pts[Math.min(n - 1, i + 1)].p;
    t.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
    side.crossVectors(t, up);
    if (side.lengthSq() < 1e-4) side.set(1, 0, 0).cross(t);
    side.normalize();
    up2.crossVectors(side, t).normalize();
    if (i > 0) v += Math.hypot(pts[i].p[0] - pts[i - 1].p[0], pts[i].p[1] - pts[i - 1].p[1], pts[i].p[2] - pts[i - 1].p[2]);
    for (let j = 0; j < radial; j++) {
      const ang = (j / radial) * Math.PI * 2;
      const c = Math.cos(ang) * pts[i].rx;
      const s = Math.sin(ang) * pts[i].ry;
      pos.push(pts[i].p[0] + side.x * c + up2.x * s, pts[i].p[1] + side.y * c + up2.y * s, pts[i].p[2] + side.z * c + up2.z * s);
      uv.push((j / radial) * 2, v * 2.2);
    }
  }
  for (let i = 0; i < n - 1; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * radial + j;
      const b = i * radial + ((j + 1) % radial);
      const c = (i + 1) * radial + j;
      const d = (i + 1) * radial + ((j + 1) % radial);
      idx.push(a, b, c, b, d, c);
    }
  }
  for (const end of [0, n - 1]) {
    const ci = pos.length / 3;
    pos.push(pts[end].p[0], pts[end].p[1], pts[end].p[2]);
    uv.push(0.5, 0.5);
    const base = end * radial;
    for (let j = 0; j < radial; j++) {
      const a = base + j;
      const b = base + ((j + 1) % radial);
      if (end === 0) idx.push(ci, b, a);
      else idx.push(ci, a, b);
    }
  }
  return buildLoft({ pos, uv, idx });
}

/** Revolve a closed [radius, axial] profile around the X axis (tires, rims, hubs). */
function revolveX(profile: Array<[number, number]>, segs = 56): BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const m = profile.length;
  for (let i = 0; i < m; i++) {
    const [r, x] = profile[i];
    for (let j = 0; j < segs; j++) {
      const a = (j / segs) * Math.PI * 2;
      pos.push(x, r * Math.cos(a), r * Math.sin(a));
      uv.push((i / (m - 1)) * 3, (j / segs) * 6);
    }
  }
  for (let i = 0; i < m; i++) {
    const i2 = (i + 1) % m;
    for (let j = 0; j < segs; j++) {
      const a = i * segs + j;
      const b = i * segs + ((j + 1) % segs);
      const c = i2 * segs + j;
      const d = i2 * segs + ((j + 1) % segs);
      idx.push(a, b, c, b, d, c);
    }
  }
  return buildLoft({ pos, uv, idx });
}

/** Curved shell (fender / hugger) wrapped around a wheel in the YZ plane. Angles in radians, 0 = top, + = forward. */
function arcShell(
  yc: number,
  zc: number,
  rInner: number,
  rOuter: number,
  a0: number,
  a1: number,
  halfW: number,
  segs = 10,
): BufferGeometry {
  const rMid = (rInner + rOuter) / 2;
  const pts: PathPt[] = [];
  for (let i = 0; i <= segs; i++) {
    const a = a0 + ((a1 - a0) * i) / segs;
    pts.push({ p: [0, yc + rMid * Math.cos(a), zc - rMid * Math.sin(a)], rx: halfW, ry: (rOuter - rInner) / 2 });
  }
  return loftPath(pts, 12, 1);
}


/** Per-bike race livery: team colour, white panels, flank number plates and tank / tail stripes. */
function makeLiveryTexture(color: number, number: string, kind: 'body' | 'tail'): CanvasTexture {
  const S = 512;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const g = canvas.getContext('2d')!;
  const hex = `#${color.toString(16).padStart(6, '0')}`;
  const white = '#f2f0ea';
  const X = (u: number): number => u * S;
  const Y = (v: number): number => (1 - v) * S;
  g.fillStyle = hex;
  g.fillRect(0, 0, S, S);
  const poly = (pts: Array<[number, number]>, fill: string): void => {
    g.beginPath();
    pts.forEach(([u, v], i) => (i === 0 ? g.moveTo(X(u), Y(v)) : g.lineTo(X(u), Y(v))));
    g.closePath();
    g.fillStyle = fill;
    g.fill();
  };
  if (kind === 'body') {
    // Carbon belly pan along the underside, with a white pinstripe above it.
    for (const [u0, u1] of [
      [0, 0.042],
      [0.958, 1],
    ] as const) {
      poly([
        [u0, 0.26],
        [u1, 0.26],
        [u1, 0.68],
        [u0, 0.68],
      ], '#17191d');
    }
    for (const [u0, u1] of [
      [0.042, 0.06],
      [0.94, 0.958],
    ] as const) {
      poly([
        [u0, 0.3],
        [u1, 0.3],
        [u1, 0.66],
        [u0, 0.66],
      ], white);
    }
    // Slanted cooling vents on both flanks, ahead of the rider's knees.
    for (const base of [0.25, 0.75]) {
      for (const d of [-0.06, -0.02, 0.02]) {
        poly([
          [base + d, 0.335],
          [base + d + 0.022, 0.335],
          [base + d + 0.034, 0.455],
          [base + d + 0.012, 0.455],
        ], '#1a1d22');
      }
    }
    // White stripe over the tank and seat base.
    poly([
      [0.474, 0.6],
      [0.526, 0.6],
      [0.526, 0.99],
      [0.474, 0.99],
    ], white);
    // Dark nose tip.
    poly([
      [0.34, 0.0],
      [0.66, 0.0],
      [0.6, 0.028],
      [0.4, 0.028],
    ], '#14161a');
  } else {
    // White stripe over the tail and a white band near the tip.
    poly([
      [0.474, 0.04],
      [0.526, 0.04],
      [0.526, 0.94],
      [0.474, 0.94],
    ], white);
    poly([
      [0, 0.88],
      [1, 0.88],
      [1, 0.94],
      [0, 0.94],
    ], white);
  }
  const plate = (v0: number, v1: number, u0: number, u1: number, rot: number): void => {
    g.fillStyle = '#f4f1e9';
    g.fillRect(X(u0), Y(v1), X(u1) - X(u0), Y(v0) - Y(v1));
    g.save();
    g.translate(X((u0 + u1) / 2), Y((v0 + v1) / 2));
    g.rotate(rot);
    g.fillStyle = '#101216';
    const size = Math.round(Math.min(X(u1) - X(u0), Y(v0) - Y(v1)) * 0.74);
    g.font = `900 ${size}px Arial, Helvetica, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(number, 0, 2);
    g.restore();
  };
  if (kind === 'body') {
    plate(0.11, 0.27, 0.115, 0.235, -Math.PI / 2);
    plate(0.11, 0.27, 0.765, 0.885, Math.PI / 2);
  } else {
    plate(0.34, 0.74, 0.085, 0.255, -Math.PI / 2);
    plate(0.34, 0.74, 0.745, 0.915, Math.PI / 2);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.anisotropy = 4;
  return texture;
}

// --- Shared material palette ----------------------------------------------------------

const texLoader = new TextureLoader();
const leatherNormal = texLoader.load(`${ASSET_BASE}assets/textures/leather/leather_normal.jpg`);
leatherNormal.wrapS = RepeatWrapping;
leatherNormal.wrapT = RepeatWrapping;
leatherNormal.repeat.set(2.5, 2.5);
const leatherRough = texLoader.load(`${ASSET_BASE}assets/textures/leather/leather_rough.jpg`);
leatherRough.wrapS = RepeatWrapping;
leatherRough.wrapT = RepeatWrapping;
leatherRough.repeat.set(2.5, 2.5);

const carbonMap = makeCarbonTexture();
const discMap = makeBrakeDiscTexture();

const M = {
  carbon: new MeshStandardMaterial({ map: carbonMap, roughness: 0.42, metalness: 0.35, envMapIntensity: 1.0 }),
  metal: new MeshStandardMaterial({ color: 0xb4bac2, roughness: 0.26, metalness: 1.0 }),
  chrome: new MeshStandardMaterial({ color: 0xdde2e8, roughness: 0.07, metalness: 1.0 }),
  gold: new MeshStandardMaterial({ color: 0xb88a2c, roughness: 0.27, metalness: 0.95 }),
  engine: new MeshStandardMaterial({ color: 0x2b2f35, roughness: 0.38, metalness: 0.85 }),
  rim: new MeshStandardMaterial({ color: 0x14161a, roughness: 0.3, metalness: 0.85 }),
  rubber: new MeshStandardMaterial({ color: 0x0a0b0c, roughness: 0.84, metalness: 0.0 }),
  seat: new MeshStandardMaterial({
    color: 0x0d0e10,
    roughness: 0.78,
    normalMap: leatherNormal,
    normalScale: new Vector2(0.35, 0.35),
  }),
  leather: new MeshStandardMaterial({
    color: 0x16181c,
    roughness: 0.66,
    roughnessMap: leatherRough,
    normalMap: leatherNormal,
    normalScale: new Vector2(0.85, 0.85),
  }),
  visor: new MeshPhysicalMaterial({
    color: 0x05090e,
    roughness: 0.04,
    metalness: 0.95,
    clearcoat: 1,
    clearcoatRoughness: 0.03,
    envMapIntensity: 1.6,
  }),
  screen: new MeshPhysicalMaterial({
    color: 0x1a2a33,
    roughness: 0.06,
    metalness: 0.25,
    transparent: true,
    opacity: 0.45,
    side: DoubleSide,
    depthWrite: false,
  }),
  headlight: new MeshStandardMaterial({ color: 0xfff4dd, emissive: 0xffe6b8, emissiveIntensity: 1.8, roughness: 0.12 }),
  disc: new MeshStandardMaterial({ map: discMap, metalness: 0.92, roughness: 0.3, side: DoubleSide }),
} as const;

// --- Shared geometry (built once, shared by every bike) -------------------------------

interface WheelGeos {
  rubber: BufferGeometry;
  rim: BufferGeometry;
  metal: BufferGeometry;
  gold: BufferGeometry;
  disc: BufferGeometry;
}

interface BikeGeos {
  body: BufferGeometry;
  tailUnit: BufferGeometry;
  paint: BufferGeometry;
  accent: BufferGeometry;
  carbon: BufferGeometry;
  metal: BufferGeometry;
  gold: BufferGeometry;
  engine: BufferGeometry;
  leather: BufferGeometry;
  visor: BufferGeometry;
  screen: BufferGeometry;
  headlight: BufferGeometry;
  tail: BufferGeometry;
  steerTeam: BufferGeometry;
  steerMetal: BufferGeometry;
  steerChrome: BufferGeometry;
  steerGold: BufferGeometry;
  steerRubber: BufferGeometry;
  wheelFront: WheelGeos;
  wheelRear: WheelGeos;
}

/** Wheel geometry centered on the axle, spinning around X. */
function wheelGeos(front: boolean): WheelGeos {
  const halfW = front ? 0.062 : 0.1;
  const bead = 0.218;
  const outer = 0.313;
  // Slick racing tire: closed cross-section with a rounded shoulder.
  const tire: Array<[number, number]> = [
    [bead, -halfW * 0.96],
    [0.246, -halfW],
    [0.276, -halfW * 0.965],
    [0.297, -halfW * 0.8],
    [0.309, -halfW * 0.5],
    [outer, 0],
    [0.309, halfW * 0.5],
    [0.297, halfW * 0.8],
    [0.276, halfW * 0.965],
    [0.246, halfW],
    [bead, halfW * 0.96],
    [0.203, halfW * 0.86],
    [0.198, 0],
    [0.203, -halfW * 0.86],
  ];
  const rimProfile: Array<[number, number]> = [
    [0.214, -halfW * 0.92],
    [0.192, -halfW * 0.93],
    [0.172, -halfW * 0.55],
    [0.165, 0],
    [0.172, halfW * 0.55],
    [0.192, halfW * 0.93],
    [0.214, halfW * 0.92],
    [0.214, halfW * 0.8],
    [0.178, halfW * 0.42],
    [0.172, 0],
    [0.178, -halfW * 0.42],
    [0.214, -halfW * 0.8],
  ];
  const rimParts: BufferGeometry[] = [revolveX(rimProfile, 48)];

  // Forged multi-spoke wheel: slim tapered spokes from the hub to the rim barrel.
  const spokes = 5;
  for (let i = 0; i < spokes; i++) {
    const a = (i / spokes) * Math.PI * 2 + 0.22;
    const mid = (0.06 + 0.17) / 2;
    rimParts.push(box(0, mid * Math.cos(a), mid * Math.sin(a), 0.03, 0.115, 0.024, a, 0, 0));
    // Y-split near the rim.
    for (const d of [-0.13, 0.13]) {
      rimParts.push(box(0, 0.148 * Math.cos(a + d), 0.148 * Math.sin(a + d), 0.026, 0.075, 0.02, a + d, 0, 0));
    }
  }
  // Hub.
  rimParts.push(cyl(0.055, 0.055, front ? 0.14 : 0.17, 0, 0, 0, 0, 0, Math.PI / 2, 20));
  // Axle hole caps.
  const metalParts: BufferGeometry[] = [cyl(0.02, 0.02, front ? 0.24 : 0.3, 0, 0, 0, 0, 0, Math.PI / 2, 12)];
  // Brake disc carriers (gold anodised).
  const goldParts: BufferGeometry[] = [];
  const discParts: BufferGeometry[] = [];
  const ring = (rIn: number, rOut: number, x: number, mat: "gold" | "disc"): void => {
    const g = xf(new RingGeometry(rIn, rOut, 44, 1), x, 0, 0, 0, Math.PI / 2, 0);
    (mat === "gold" ? goldParts : discParts).push(g);
  };
  const discRadius = front ? 0.158 : 0.118;
  if (front) {
    for (const x of [-0.064, 0.064]) {
      ring(0.085, discRadius, x, "disc");
      ring(0.045, 0.087, x, "gold");
    }
  } else {
    ring(0.065, discRadius, 0.072, "disc");
    ring(0.035, 0.067, 0.072, "gold");
    // Rear sprocket on the left.
    ring(0.042, 0.104, -0.086, "gold");
    goldParts.push(xf(new RingGeometry(0.108, 0.092, 30, 1), -0.086, 0, 0, 0, Math.PI / 2, 0));
  }
  return {
    rubber: revolveX(tire, 56),
    rim: merged(rimParts),
    metal: merged(metalParts),
    gold: merged(goldParts),
    disc: merged(discParts),
  };
}

let bikeGeos: BikeGeos | null = null;

function getGeos(): BikeGeos {
  if (bikeGeos) return bikeGeos;

  const body: BufferGeometry[] = [];
  const tailUnit: BufferGeometry[] = [];
  const paint: BufferGeometry[] = [];
  const accent: BufferGeometry[] = [];
  const carbon: BufferGeometry[] = [];
  const metal: BufferGeometry[] = [];
  const gold: BufferGeometry[] = [];
  const engine: BufferGeometry[] = [];
  const leather: BufferGeometry[] = [];
  const visor: BufferGeometry[] = [];
  const headlight: BufferGeometry[] = [];
  const tail: BufferGeometry[] = [];

  // ================================ BODYWORK ===========================================
  // One continuous aero shell: nose, upper cowl, side fairings, belly pan, tank and seat base.
  // Section n = squareness; high values give flat flanks and crisp shoulder lines, not pills.
  body.push(
    loftZ(
      [
        { z: -0.905, y: 0.798, w: 0.022, hTop: 0.016, hBot: 0.015, n: 2.1 },
        { z: -0.83, y: 0.775, w: 0.095, hTop: 0.058, hBot: 0.056, n: 2.8 },
        { z: -0.74, y: 0.7625, w: 0.152, hTop: 0.09, hBot: 0.09, n: 3.2 },
        { z: -0.62, y: 0.7625, w: 0.195, hTop: 0.1075, hBot: 0.1075, n: 3.5 },
        { z: -0.46, y: 0.7425, w: 0.218, hTop: 0.1425, hBot: 0.1425, n: 3.7 },
        { z: -0.36, y: 0.66, w: 0.226, hTop: 0.24, hBot: 0.24, n: 3.8 },
        { z: -0.2, y: 0.6025, w: 0.222, hTop: 0.3325, hBot: 0.3325, n: 3.8 },
        { z: -0.02, y: 0.5975, w: 0.2, hTop: 0.3475, hBot: 0.3475, n: 3.6 },
        { z: 0.1, y: 0.66, w: 0.165, hTop: 0.26, hBot: 0.26, n: 3.4 },
        { z: 0.22, y: 0.7475, w: 0.12, hTop: 0.1275, hBot: 0.1275, n: 3.0 },
      ],
      34,
      5,
    ),
  );
  // Tail unit: slim upswept wedge over the rear wheel.
  tailUnit.push(
    loftZ(
      [
        { z: 0.26, y: 0.795, w: 0.11, hTop: 0.085, hBot: 0.09, n: 3.0 },
        { z: 0.42, y: 0.825, w: 0.105, hTop: 0.08, hBot: 0.09, n: 3.0 },
        { z: 0.62, y: 0.855, w: 0.09, hTop: 0.068, hBot: 0.085, n: 2.9 },
        { z: 0.82, y: 0.875, w: 0.068, hTop: 0.05, hBot: 0.06, n: 2.7 },
        { z: 0.94, y: 0.885, w: 0.04, hTop: 0.028, hBot: 0.032, n: 2.4 },
        { z: 1.0, y: 0.885, w: 0.018, hTop: 0.014, hBot: 0.016, n: 2.2 },
      ],
      28,
      4,
    ),
  );
  // LED tail light in the tail tip.
  tail.push(blob(0, 0.885, 0.994, 0.042, 0.013, 0.016, -0.2, 0, 0));
  // Seat pad.
  leather.push(
    loftZ(
      [
        { z: 0.2, y: 0.866, w: 0.105, hTop: 0.024, hBot: 0.03, n: 2.8 },
        { z: 0.32, y: 0.865, w: 0.108, hTop: 0.026, hBot: 0.03, n: 3.0 },
        { z: 0.44, y: 0.872, w: 0.1, hTop: 0.026, hBot: 0.03, n: 3.0 },
      ],
      20,
      2,
    ),
  );
  // Windscreen bubble on the upper cowl.
  const screenParts: BufferGeometry[] = [
    loftZ(
      [
        { z: -0.86, y: 0.85, w: 0.08, hTop: 0.022, hBot: 0.018, n: 2.3 },
        { z: -0.79, y: 0.87, w: 0.125, hTop: 0.045, hBot: 0.024, n: 2.3 },
        { z: -0.68, y: 0.9, w: 0.152, hTop: 0.065, hBot: 0.03, n: 2.3 },
        { z: -0.56, y: 0.925, w: 0.166, hTop: 0.072, hBot: 0.032, n: 2.3 },
        { z: -0.48, y: 0.94, w: 0.16, hTop: 0.06, hBot: 0.03, n: 2.3 },
      ],
      22,
      3,
    ),
  ];
  // Headlights in the nose with dark bezels, plus the ram-air intake.
  for (const side of [-1, 1]) {
    carbon.push(blob(side * 0.068, 0.79, -0.8, 0.05, 0.028, 0.028, 0.05, side * -0.35, 0.1));
    headlight.push(blob(side * 0.066, 0.789, -0.81, 0.042, 0.021, 0.023, 0.05, side * -0.35, 0.1));
    // Winglets.
    carbon.push(box(side * 0.213, 0.7, -0.6, 0.07, 0.01, 0.1, 0, side * 0.2, side * 0.18));
    // Rear set hanger plate.
    carbon.push(box(side * 0.196, 0.45, 0.29, 0.018, 0.17, 0.085, -0.3, 0, 0));
  }
  carbon.push(blob(0, 0.805, -0.862, 0.026, 0.016, 0.024, 0.1, 0, 0));
  // Tank filler cap.
  metal.push(cyl(0.04, 0.04, 0.022, 0, 0.948, -0.08, 0, 0, 0, 20));
  metal.push(cyl(0.025, 0.03, 0.024, 0, 0.957, -0.08, 0, 0, 0, 16));

  // ================================ CHASSIS ============================================
  // Twin-spar aluminium frame beams.
  for (const side of [-1, 1]) {
    metal.push(box(side * 0.135, 0.655, -0.15, 0.03, 0.7, 0.14, -0.91, 0, 0));
  }
  // Swingarm beams + brace.
  for (const side of [-1, 1]) {
    metal.push(box(side * 0.135, 0.3675, 0.42, 0.055, 0.6, 0.095, 1.766, 0, 0));
  }
  metal.push(box(0, 0.405, 0.36, 0.3, 0.05, 0.07, 0.16, 0, 0));
  gold.push(cyl(0.03, 0.03, 0.36, 0, 0.425, 0.13, 0, 0, Math.PI / 2, 16));
  // Rear axle and chain adjusters.
  metal.push(cyl(0.02, 0.02, 0.33, 0, 0.31, REAR_AXLE_Z, 0, 0, Math.PI / 2, 14));
  for (const side of [-1, 1]) {
    carbon.push(box(side * 0.135, 0.31, 0.71, 0.06, 0.085, 0.11, 0, 0, 0));
  }
  // Chain guard.
  carbon.push(box(-0.178, 0.475, 0.43, 0.012, 0.045, 0.4, 0.2, 0, 0));
  // Chain runs (top and bottom).
  engine.push(box(-0.092, 0.426, 0.415, 0.016, 0.02, 0.575));
  engine.push(box(-0.092, 0.29, 0.415, 0.016, 0.02, 0.6, 0.29, 0, 0));
  engine.push(cyl(0.048, 0.048, 0.016, -0.098, 0.426, 0.13, 0, 0, Math.PI / 2, 18));
  // Engine: crankcase, tilted cylinder block, sump and covers.
  engine.push(box(0, 0.45, -0.05, 0.3, 0.25, 0.4, 0.1, 0, 0));
  engine.push(box(0, 0.6, -0.19, 0.285, 0.19, 0.25, -0.5, 0, 0));
  engine.push(box(0, 0.31, -0.05, 0.25, 0.07, 0.33));
  engine.push(cyl(0.084, 0.084, 0.032, 0.162, 0.445, 0.0, 0, 0, Math.PI / 2, 24));
  engine.push(cyl(0.082, 0.082, 0.035, -0.168, 0.445, 0.0, 0, 0, Math.PI / 2, 24));
  // Radiator.
  engine.push(box(0, 0.615, -0.4, 0.4, 0.25, 0.045, 0.28, 0, 0));
  // Rear shock.
  gold.push(loftPath([{ p: [0, 0.45, 0.17], rx: 0.034, ry: 0.034 }, { p: [0, 0.62, 0.28], rx: 0.03, ry: 0.03 }], 12, 1));
  // Exhaust: two headers under the engine, collector and a carbon muffler on the right.
  metal.push(
    loftPath(
      [
        { p: [-0.06, 0.43, -0.3], rx: 0.024, ry: 0.024 },
        { p: [-0.078, 0.35, -0.27], rx: 0.024, ry: 0.024 },
        { p: [-0.06, 0.285, -0.08], rx: 0.025, ry: 0.025 },
        { p: [-0.01, 0.27, 0.07], rx: 0.026, ry: 0.026 },
        { p: [0.07, 0.3, 0.16], rx: 0.03, ry: 0.03 },
      ],
      12,
      3,
    ),
  );
  metal.push(
    loftPath(
      [
        { p: [0.06, 0.43, -0.3], rx: 0.024, ry: 0.024 },
        { p: [0.086, 0.35, -0.25], rx: 0.024, ry: 0.024 },
        { p: [0.086, 0.28, -0.06], rx: 0.025, ry: 0.025 },
        { p: [0.09, 0.3, 0.08], rx: 0.028, ry: 0.028 },
        { p: [0.1, 0.31, 0.17], rx: 0.03, ry: 0.03 },
      ],
      12,
      3,
    ),
  );
  metal.push(
    loftPath(
      [
        { p: [0.085, 0.305, 0.16], rx: 0.036, ry: 0.036 },
        { p: [0.14, 0.35, 0.28], rx: 0.036, ry: 0.036 },
        { p: [0.18, 0.44, 0.4], rx: 0.04, ry: 0.04 },
        { p: [0.188, 0.5, 0.47], rx: 0.045, ry: 0.045 },
      ],
      12,
      3,
    ),
  );
  carbon.push(
    loftPath(
      [
        { p: [0.188, 0.495, 0.465], rx: 0.05, ry: 0.05 },
        { p: [0.188, 0.525, 0.515], rx: 0.066, ry: 0.062 },
        { p: [0.188, 0.615, 0.7], rx: 0.066, ry: 0.062 },
        { p: [0.188, 0.668, 0.815], rx: 0.06, ry: 0.056 },
      ],
      16,
      2,
    ),
  );
  metal.push(
    loftPath(
      [
        { p: [0.188, 0.665, 0.81], rx: 0.056, ry: 0.052 },
        { p: [0.188, 0.69, 0.86], rx: 0.05, ry: 0.046 },
      ],
      16,
      1,
    ),
  );
  engine.push(loftPath([{ p: [0.188, 0.685, 0.85], rx: 0.04, ry: 0.036 }, { p: [0.188, 0.697, 0.875], rx: 0.036, ry: 0.032 }], 14, 1));
  // Rear brake caliper.
  gold.push(box(0.072, 0.33, 0.6, 0.045, 0.07, 0.1, -0.4, 0, 0));
  // Rear hugger over the tire.
  carbon.push(arcShell(0.31, REAR_AXLE_Z, 0.326, 0.346, -0.2, 1.06, 0.106));

  // ================================ RIDER ==============================================
  // Torso in a full racing tuck, leathers with team-colour shoulder yoke and back hump.
  leather.push(
    loftPath(
      [
        { p: [0, 0.93, 0.4], rx: 0.16, ry: 0.11 },
        { p: [0, 0.985, 0.32], rx: 0.158, ry: 0.11 },
        { p: [0, 1.05, 0.245], rx: 0.145, ry: 0.1 },
        { p: [0, 1.125, 0.16], rx: 0.152, ry: 0.1 },
        { p: [0, 1.2, 0.065], rx: 0.18, ry: 0.108 },
        { p: [0, 1.268, -0.015], rx: 0.205, ry: 0.104 },
        { p: [0, 1.305, -0.065], rx: 0.11, ry: 0.08 },
      ],
      24,
      3,
    ),
  );
  // Team-colour chest, back and shoulder yoke over the leathers.
  paint.push(
    loftPath(
      [
        { p: [0, 1.15, 0.13], rx: 0.152, ry: 0.104 },
        { p: [0, 1.2, 0.065], rx: 0.186, ry: 0.114 },
        { p: [0, 1.268, -0.015], rx: 0.211, ry: 0.11 },
        { p: [0, 1.305, -0.065], rx: 0.116, ry: 0.086 },
      ],
      24,
      3,
    ),
  );
  // Aero back hump with a white stripe.
  paint.push(blob(0, 1.325, 0.075, 0.085, 0.062, 0.135, -0.7, 0, 0));
  accent.push(blob(0, 1.335, 0.07, 0.03, 0.06, 0.13, -0.7, 0, 0));
  // Neck.
  leather.push(
    loftPath(
      [
        { p: [0, 1.29, -0.05], rx: 0.06, ry: 0.06 },
        { p: [0, 1.35, -0.11], rx: 0.056, ry: 0.056 },
        { p: [0, 1.4, -0.15], rx: 0.058, ry: 0.058 },
      ],
      14,
      2,
    ),
  );
  for (const side of [-1, 1]) {
    // Arm: biceps, elbow, forearm, wrist and gloved hand on the clip-on.
    leather.push(
      loftPath(
        [
          { p: [side * 0.19, 1.268, -0.01], rx: 0.078, ry: 0.08 },
          { p: [side * 0.272, 1.195, -0.07], rx: 0.064, ry: 0.066 },
          { p: [side * 0.308, 1.105, -0.13], rx: 0.056, ry: 0.058 },
          { p: [side * 0.3, 1.035, -0.26], rx: 0.05, ry: 0.052 },
          { p: [side * 0.288, 0.978, -0.385], rx: 0.042, ry: 0.044 },
          { p: [side * 0.288, 0.958, -0.44], rx: 0.047, ry: 0.042 },
        ],
        14,
        3,
      ),
    );
    // White elbow slider and knuckle guard, leather cuff.
    accent.push(blob(side * 0.334, 1.098, -0.12, 0.024, 0.046, 0.056, 0.1, 0, side * -0.15));
    accent.push(blob(side * 0.288, 0.972, -0.45, 0.042, 0.026, 0.044, 0.2, 0, 0));
    leather.push(blob(side * 0.29, 0.985, -0.39, 0.05, 0.05, 0.045));
    // Leg: thigh gripping the tank, knee out, shin and boot on the peg.
    leather.push(
      loftPath(
        [
          { p: [side * 0.1, 0.94, 0.39], rx: 0.1, ry: 0.106 },
          { p: [side * 0.2, 0.84, 0.245], rx: 0.088, ry: 0.093 },
          { p: [side * 0.272, 0.745, 0.095], rx: 0.07, ry: 0.073 },
          { p: [side * 0.302, 0.69, 0.035], rx: 0.06, ry: 0.062 },
          { p: [side * 0.288, 0.575, 0.145], rx: 0.055, ry: 0.058 },
          { p: [side * 0.264, 0.445, 0.3], rx: 0.045, ry: 0.048 },
        ],
        16,
        3,
      ),
    );
    // White shin plate and knee slider.
    accent.push(blob(side * 0.288, 0.6, 0.118, 0.026, 0.095, 0.055, -0.45, 0, 0));
    accent.push(blob(side * 0.343, 0.682, 0.03, 0.018, 0.04, 0.055, 0.1, 0, side * -0.15));
    // Racing boot with heel plate and toe slider.
    leather.push(
      loftPath(
        [
          { p: [side * 0.264, 0.45, 0.3], rx: 0.05, ry: 0.054 },
          { p: [side * 0.258, 0.4, 0.345], rx: 0.05, ry: 0.056 },
          { p: [side * 0.252, 0.362, 0.42], rx: 0.045, ry: 0.04 },
          { p: [side * 0.252, 0.35, 0.458], rx: 0.031, ry: 0.027 },
        ],
        14,
        3,
      ),
    );
    accent.push(blob(side * 0.258, 0.412, 0.308, 0.043, 0.052, 0.032, 0.2, 0, 0));
    carbon.push(blob(side * 0.252, 0.352, 0.462, 0.035, 0.021, 0.025));
    // Footpeg.
    metal.push(cyl(0.013, 0.013, 0.085, side * 0.285, 0.385, 0.355, 0, 0, Math.PI / 2, 12));
  }
  // Helmet: shell, chin bar, top stripe, spoiler, dark visor and chin vent.
  paint.push(blob(0, 1.475, -0.185, 0.128, 0.138, 0.158, -0.1, 0, 0));
  paint.push(blob(0, 1.402, -0.282, 0.095, 0.055, 0.085, 0.25, 0, 0));
  accent.push(blob(0, 1.49, -0.168, 0.036, 0.132, 0.142, -0.1, 0, 0));
  paint.push(blob(0, 1.588, -0.1, 0.065, 0.014, 0.07, -0.4, 0, 0));
  carbon.push(blob(0, 1.385, -0.352, 0.03, 0.017, 0.013, 0.2, 0, 0));
  visor.push(blob(0, 1.472, -0.308, 0.1, 0.044, 0.052, -0.1, 0, 0));

  // ================================ FRONT END ==========================================
  // Steering group origin = front axle. Positive s runs up the fork legs.
  const steerTeam: BufferGeometry[] = [];
  const steerMetal: BufferGeometry[] = [];
  const steerChrome: BufferGeometry[] = [];
  const steerGold: BufferGeometry[] = [];
  const steerRubber: BufferGeometry[] = [];
  const cosR = Math.cos(RAKE);
  const sinR = Math.sin(RAKE);
  const forkAt = (side: number, s: number): [number, number, number] => [side * 0.095, s * cosR, s * sinR];
  for (const side of [-1, 1]) {
    // Chrome inner fork tubes (sliders) and gold anodised outer tubes.
    steerChrome.push(
      loftPath(
        [
          { p: forkAt(side, 0.03), rx: 0.029, ry: 0.029 },
          { p: forkAt(side, 0.31), rx: 0.031, ry: 0.031 },
        ],
        16,
        1,
      ),
    );
    steerGold.push(
      loftPath(
        [
          { p: forkAt(side, 0.28), rx: 0.04, ry: 0.04 },
          { p: forkAt(side, 0.34), rx: 0.042, ry: 0.042 },
          { p: forkAt(side, 0.56), rx: 0.042, ry: 0.042 },
          { p: forkAt(side, 0.62), rx: 0.04, ry: 0.04 },
        ],
        16,
        1,
      ),
    );
    steerMetal.push(
      loftPath(
        [
          { p: forkAt(side, 0.615), rx: 0.03, ry: 0.03 },
          { p: forkAt(side, 0.652), rx: 0.028, ry: 0.028 },
        ],
        12,
        1,
      ),
    );
    // Axle clamp at the bottom of each leg.
    steerGold.push(box(side * 0.095, 0.025, -0.008, 0.062, 0.075, 0.07, RAKE, 0, 0));
    // Radial brake caliper clamping the twin discs.
    steerGold.push(box(side * 0.063, 0.05, 0.142, 0.05, 0.072, 0.115, -0.32, 0, 0));
    // Clip-on bar, rubber grip, bar end and lever.
    steerMetal.push(
      loftPath(
        [
          { p: [side * 0.1, 0.618, 0.19], rx: 0.017, ry: 0.017 },
          { p: [side * 0.2, 0.628, 0.235], rx: 0.016, ry: 0.016 },
          { p: [side * 0.3, 0.64, 0.255], rx: 0.015, ry: 0.015 },
        ],
        12,
        2,
      ),
    );
    steerRubber.push(
      loftPath(
        [
          { p: [side * 0.212, 0.63, 0.238], rx: 0.024, ry: 0.024 },
          { p: [side * 0.3, 0.641, 0.255], rx: 0.024, ry: 0.024 },
        ],
        12,
        1,
      ),
    );
    steerMetal.push(cyl(0.02, 0.02, 0.016, side * 0.316, 0.643, 0.257, 0, 0, Math.PI / 2, 12));
    steerMetal.push(
      loftPath(
        [
          { p: [side * 0.27, 0.629, 0.228], rx: 0.009, ry: 0.008 },
          { p: [side * 0.305, 0.618, 0.175], rx: 0.009, ry: 0.007 },
          { p: [side * 0.33, 0.61, 0.12], rx: 0.008, ry: 0.006 },
        ],
        8,
        2,
      ),
    );
  }
  // Triple clamps.
  steerGold.push(box(0, 0.445 * cosR, 0.445 * sinR, 0.26, 0.032, 0.085, RAKE, 0, 0));
  steerGold.push(box(0, 0.585 * cosR, 0.585 * sinR, 0.26, 0.03, 0.08, RAKE, 0, 0));
  // Front axle.
  steerMetal.push(cyl(0.02, 0.02, 0.255, 0, 0, 0, 0, 0, Math.PI / 2, 14));
  // Front fender.
  steerTeam.push(arcShell(0, 0, 0.344, 0.364, -0.5, 1.08, 0.078));

  const front = wheelGeos(true);
  const rear = wheelGeos(false);

  bikeGeos = {
    body: merged(body),
    tailUnit: merged(tailUnit),
    paint: merged(paint),
    accent: merged(accent),
    carbon: merged(carbon),
    metal: merged(metal),
    gold: merged(gold),
    engine: merged(engine),
    leather: merged(leather),
    visor: merged(visor),
    screen: merged(screenParts),
    headlight: merged(headlight),
    tail: merged(tail),
    steerTeam: merged(steerTeam),
    steerMetal: merged(steerMetal),
    steerChrome: merged(steerChrome),
    steerGold: merged(steerGold),
    steerRubber: merged(steerRubber),
    wheelFront: front,
    wheelRear: rear,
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
 * Detailed sport bike and rider: lofted bodywork, slick tires on forged wheels with
 * drilled brake rotors, anodised forks, exhaust, PBR leathers and a full-face helmet.
 * Geometry is shared between all bikes; only paint, accents and the tail light differ.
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
    const number = options.number ?? '1';
    const geos = getGeos();

    const paintSpec = { metalness: 0.45, roughness: 0.27, clearcoat: 1.0, clearcoatRoughness: 0.06, envMapIntensity: 1.2 };
    const paint = new MeshPhysicalMaterial({ ...paintSpec, map: makeLiveryTexture(color, number, 'body') });
    const paintTail = new MeshPhysicalMaterial({ ...paintSpec, map: makeLiveryTexture(color, number, 'tail') });
    const plainPaint = new MeshPhysicalMaterial({ ...paintSpec, color });
    const accent = new MeshPhysicalMaterial({
      color: 0xf2f0ea,
      metalness: 0.15,
      roughness: 0.3,
      clearcoat: 0.9,
      clearcoatRoughness: 0.08,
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
    add(this.leanPivot, geos.body, paint);
    add(this.leanPivot, geos.tailUnit, paintTail);
    add(this.leanPivot, geos.paint, plainPaint);
    add(this.leanPivot, geos.accent, accent);
    add(this.leanPivot, geos.carbon, M.carbon);
    add(this.leanPivot, geos.metal, M.metal);
    add(this.leanPivot, geos.gold, M.gold);
    add(this.leanPivot, geos.engine, M.engine);
    add(this.leanPivot, geos.leather, M.leather);
    add(this.leanPivot, geos.visor, M.visor, false);
    add(this.leanPivot, geos.screen, M.screen, false);
    add(this.leanPivot, geos.headlight, M.headlight, false);
    add(this.leanPivot, geos.tail, this.tailMat, false);

    // --- Rear wheel ----------------------------------------------------------------------
    this.rearSpin.position.set(0, WHEEL_RADIUS, REAR_AXLE_Z);
    add(this.rearSpin, geos.wheelRear.rubber, M.rubber);
    add(this.rearSpin, geos.wheelRear.rim, M.rim);
    add(this.rearSpin, geos.wheelRear.metal, M.metal);
    add(this.rearSpin, geos.wheelRear.gold, M.gold);
    add(this.rearSpin, geos.wheelRear.disc, M.disc, false);
    this.leanPivot.add(this.rearSpin);

    // --- Front wheel + fork sliders + fender in the steering group -------------------------
    this.frontSteer.position.set(0, WHEEL_RADIUS, FRONT_AXLE_Z);
    this.frontSpin.position.set(0, 0, 0);
    add(this.frontSpin, geos.wheelFront.rubber, M.rubber);
    add(this.frontSpin, geos.wheelFront.rim, M.rim);
    add(this.frontSpin, geos.wheelFront.metal, M.metal);
    add(this.frontSpin, geos.wheelFront.gold, M.gold);
    add(this.frontSpin, geos.wheelFront.disc, M.disc, false);
    this.frontSteer.add(this.frontSpin);
    add(this.frontSteer, geos.steerTeam, plainPaint);
    add(this.frontSteer, geos.steerMetal, M.metal);
    add(this.frontSteer, geos.steerChrome, M.chrome);
    add(this.frontSteer, geos.steerGold, M.gold);
    add(this.frontSteer, geos.steerRubber, M.rubber);
    this.leanPivot.add(this.frontSteer);

    this.root.add(this.leanPivot);

    // --- Soft contact shadow (always on, even on Low quality) ------------------------------
    if (!shadowTex.current) shadowTex.current = makeShadowTexture();
    const shadow = new Mesh(
      new PlaneGeometry(1.3, 2.85),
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
    void _pos;
    void _scale;
    void _quat;
    void _euler;
  }
}
