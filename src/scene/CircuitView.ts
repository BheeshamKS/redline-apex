import {
  BackSide,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  EquirectangularReflectionMapping,
  ExtrudeGeometry,
  Fog,
  Group,
  HemisphereLight,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PMREMGenerator,
  PlaneGeometry,
  Quaternion,
  RepeatWrapping,
  Scene,
  ShaderMaterial,
  Shape,
  SphereGeometry,
  SRGBColorSpace,
  TextureLoader,
  Vector3,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { TUNING } from '../config/tuning.ts';
import type { Circuit, NearestInfo } from '../game/circuitTrack.ts';
import { mulberry32 } from '../game/random.ts';
import {
  makeAdTexture,
  makeBannerTexture,
  makeCheckerTexture,
  makeCrowdTexture,
  makeGravelTexture,
  makePitTexture,
  makeSurfaceTexture,
} from './procedural.ts';

const ASSET_BASE = import.meta.env.BASE_URL;
const HDRI_URL = `${ASSET_BASE}assets/sky/kloofendal_48d_partly_cloudy_puresky_1k.hdr`;

/** Load the CC0 Poly Haven diffuse / normal / roughness set over a placeholder material. */
function loadPbrTextures(
  name: string,
  mat: MeshStandardMaterial,
  tint: number,
  anisotropy: number,
): void {
  const base = `${ASSET_BASE}assets/textures/${name}`;
  const loader = new TextureLoader();
  const prep = (t: Texture, srgb: boolean): Texture => {
    t.wrapS = t.wrapT = 1000; // RepeatWrapping
    t.anisotropy = anisotropy;
    if (srgb) t.colorSpace = SRGBColorSpace;
    return t;
  };
  loader.load(`${base}_diff_1k.jpg`, (t) => {
    mat.map = prep(t, true);
    mat.color.setHex(tint);
    mat.needsUpdate = true;
  });
  loader.load(`${base}_nor_gl_1k.jpg`, (t) => {
    mat.normalMap = prep(t, false);
    mat.needsUpdate = true;
  });
  loader.load(`${base}_arm_1k.jpg`, (t) => {
    mat.roughnessMap = prep(t, false);
    mat.needsUpdate = true;
  });
}

export type Quality = 'low' | 'medium' | 'high';

// Start light colours (module scope so the per-frame update allocates nothing).
const LAMP_RED = new Color(0xff2414);
const LAMP_OFF = new Color(0x2a0a08);
const LAMP_GREEN = new Color(0x27ff62);

const SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAG = /* glsl */ `
  varying vec3 vDir;
  uniform vec3 sunDir;
  void main() {
    vec3 d = normalize(vDir);
    float h = clamp(d.y, -1.0, 1.0);
    vec3 zenith = vec3(0.07, 0.24, 0.6);
    vec3 horizon = vec3(0.68, 0.8, 0.92);
    vec3 ground = vec3(0.3, 0.36, 0.32);
    vec3 col = mix(horizon, zenith, pow(clamp(h, 0.0, 1.0), 0.55));
    col = mix(col, ground, smoothstep(0.0, -0.12, h));
    float sun = pow(max(dot(d, normalize(sunDir)), 0.0), 420.0);
    float glow = pow(max(dot(d, normalize(sunDir)), 0.0), 9.0);
    col += vec3(1.0, 0.82, 0.55) * glow * 0.22;
    col += vec3(1.0, 0.95, 0.82) * sun * 2.2;
    float band = sin(d.x * 9.0 + d.z * 5.0) * sin(d.z * 11.0 - d.x * 3.0 + 1.3);
    col += vec3(0.9, 0.92, 0.96) * smoothstep(0.55, 1.0, band) * smoothstep(0.02, 0.3, h) * (1.0 - smoothstep(0.3, 0.7, h)) * 0.16;
    gl_FragColor = vec4(col, 1.0);
  }
`;

// Trackside sponsor boards: [text, background, text colour, accent colour].
const ADS: [string, string, string, string][] = [
  ['REDLINE', '#111418', '#f2efe6', '#ff4a1c'],
  ['APEX', '#f2efe6', '#14171b', '#ff4a1c'],
  ['NITRO', '#0e1c2a', '#e9f4ff', '#2fb7f0'],
  ['VOLT', '#1a1508', '#ffe9a8', '#ffb02e'],
  ['TURBINE', '#14161a', '#f2efe6', '#8a5cd6'],
  ['KINETIC', '#2a0d08', '#fff1e8', '#e33b25'],
];

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const smoothstep = (value: number): number => {
  const t = clamp(value, 0, 1);
  return t * t * (3 - 2 * t);
};

const UP = new Vector3(0, 1, 0);

/** Make sure a ground ribbon faces up (flips the winding when it does not). */
function faceUp(geo: BufferGeometry): BufferGeometry {
  geo.computeVertexNormals();
  const nrm = geo.getAttribute('normal');
  let sum = 0;
  for (let i = 0; i < nrm.count; i++) sum += nrm.getY(i);
  if (sum < 0) {
    const idx = geo.getIndex();
    if (idx) {
      const arr = idx.array as Uint16Array | Uint32Array;
      for (let i = 0; i < arr.length; i += 3) {
        const t = arr[i + 1];
        arr[i + 1] = arr[i + 2];
        arr[i + 2] = t;
      }
      idx.needsUpdate = true;
    }
    geo.computeVertexNormals();
  }
  return geo;
}

/** Soft rolling-hill noise in roughly -1..1. */
function hillNoise(x: number, z: number): number {
  return (
    0.55 * Math.sin(x * 0.0043 + 1.2) * Math.cos(z * 0.0038 - 0.7) +
    0.3 * Math.sin(x * 0.0107 - z * 0.0089 + 0.4) +
    0.15 * Math.sin(x * 0.024 + z * 0.019 + 2.1)
  );
}

function mergeAll(parts: BufferGeometry[]): BufferGeometry {
  const out = mergeGeometries(parts, false);
  if (!out) throw new Error('Redline Apex: scenery geometry merge failed');
  return out;
}

interface StripOptions {
  /** Lateral inner / outer offsets for the left and right edges. */
  left: [number, number];
  right: [number, number];
  yOffset: number;
  /** Outer edge drop in metres (embankment). */
  drop: number;
  color?: (index: number) => Color;
  uvScale?: number;
}

/** Build a ribbon that follows the road samples between two lateral offsets per side. */
function buildRibbon(circuit: Circuit, opts: StripOptions): BufferGeometry {
  const s = circuit.samples;
  const n = s.length;
  const cols = 4;
  const positions = new Float32Array(n * cols * 3);
  const uvs = new Float32Array(n * cols * 2);
  const colors = new Float32Array(n * cols * 3);
  const indices: number[] = [];
  const uvScale = opts.uvScale ?? 6;
  for (let i = 0; i < n; i++) {
    const smp = s[i];
    const offs = [opts.left[1], opts.left[0], opts.right[0], opts.right[1]];
    const drops = [opts.drop, 0, 0, opts.drop];
    const col = opts.color ? opts.color(i) : WHITE;
    for (let c = 0; c < cols; c++) {
      const d = offs[c];
      const k = i * cols + c;
      positions[k * 3] = smp.x + smp.nx * d;
      positions[k * 3 + 1] = smp.y + opts.yOffset - drops[c];
      positions[k * 3 + 2] = smp.z + smp.nz * d;
      uvs[k * 2] = d / uvScale;
      uvs[k * 2 + 1] = smp.s / uvScale;
      colors[k * 3] = col.r;
      colors[k * 3 + 1] = col.g;
      colors[k * 3 + 2] = col.b;
    }
  }
  for (let i = 0; i < n; i++) {
    const a = i * cols;
    const b = ((i + 1) % n) * cols;
    for (let c = 0; c < cols - 1; c++) {
      indices.push(a + c, b + c, a + c + 1, a + c + 1, b + c, b + c + 1);
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(positions, 3));
  geo.setAttribute('uv', new BufferAttribute(uvs, 2));
  geo.setAttribute('color', new BufferAttribute(colors, 3));
  geo.setIndex(indices);
  return faceUp(geo);
}

/** Flat band between two lateral offsets (used for edge lines and kerbs). */
function buildBand(
  circuit: Circuit,
  d0: number,
  d1: number,
  yOffset: number,
  color: (index: number) => Color,
): BufferGeometry {
  const s = circuit.samples;
  const n = s.length;
  const positions = new Float32Array(n * 2 * 3);
  const colors = new Float32Array(n * 2 * 3);
  const indices: number[] = [];
  for (let i = 0; i < n; i++) {
    const smp = s[i];
    const col = color(i);
    for (let c = 0; c < 2; c++) {
      const d = c === 0 ? d0 : d1;
      const k = i * 2 + c;
      positions[k * 3] = smp.x + smp.nx * d;
      positions[k * 3 + 1] = smp.y + yOffset;
      positions[k * 3 + 2] = smp.z + smp.nz * d;
      colors[k * 3] = col.r;
      colors[k * 3 + 1] = col.g;
      colors[k * 3 + 2] = col.b;
    }
  }
  for (let i = 0; i < n; i++) {
    const a = i * 2;
    const b = ((i + 1) % n) * 2;
    indices.push(a, b, a + 1, a + 1, b, b + 1);
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(positions, 3));
  geo.setAttribute('color', new BufferAttribute(colors, 3));
  geo.setIndex(indices);
  return faceUp(geo);
}

/** Band over a contiguous run of samples (with wrap), used for gravel traps and the rubber line. */
function buildBandRun(
  circuit: Circuit,
  i0: number,
  i1: number,
  dA: (index: number) => number,
  dB: (index: number) => number,
  yOffset: number,
  uvScale = 4,
): BufferGeometry {
  const s = circuit.samples;
  const n = s.length;
  const count = i1 - i0 + 1;
  const positions = new Float32Array(count * 2 * 3);
  const uvs = new Float32Array(count * 2 * 2);
  const indices: number[] = [];
  const spacing = circuit.length / n;
  for (let k = 0; k < count; k++) {
    const i = (i0 + k) % n;
    const smp = s[i];
    const offs = [dA(i), dB(i)];
    for (let c = 0; c < 2; c++) {
      const d = offs[c];
      const p = k * 2 + c;
      positions[p * 3] = smp.x + smp.nx * d;
      positions[p * 3 + 1] = smp.y + yOffset;
      positions[p * 3 + 2] = smp.z + smp.nz * d;
      uvs[p * 2] = c;
      uvs[p * 2 + 1] = (k * spacing) / uvScale;
    }
  }
  for (let k = 0; k < count - 1; k++) {
    const a = k * 2;
    const b = (k + 1) * 2;
    indices.push(a, b, a + 1, a + 1, b, b + 1);
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(positions, 3));
  geo.setAttribute('uv', new BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return faceUp(geo);
}

const WHITE = new Color(1, 1, 1);

/**
 * Circuit scenery: HDRI sky and sun, rolling terrain with distant mountains, PBR road and
 * grass, kerbs, gravel traps, rubbered racing line, barriers, sponsor boards, tire walls,
 * grandstand, pit building, start gantry with lights, grid marks and instanced trees.
 */
export class CircuitView {
  readonly group = new Group();
  readonly fog: Fog;

  private readonly circuit: Circuit;
  private readonly sunDir: Vector3;
  private readonly sun: DirectionalLight;
  private readonly hemisphere: HemisphereLight;
  private readonly lightMeshes: Mesh<SphereGeometry, MeshBasicMaterial>[] = [];
  private readonly centre: { x: number; z: number };
  private readonly gravelMask: Uint8Array;
  private readonly adTextures: Texture[];

  constructor(scene: Scene, renderer: WebGLRenderer, circuit: Circuit) {
    this.circuit = circuit;
    scene.fog = new Fog(0xc3d5e6, 360, 3900);
    this.fog = scene.fog;

    // Circuit bounding box centre for terrain, mountains and tree scatter.
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const s of circuit.samples) {
      minX = Math.min(minX, s.x);
      maxX = Math.max(maxX, s.x);
      minZ = Math.min(minZ, s.z);
      maxZ = Math.max(maxZ, s.z);
    }
    this.centre = { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2 };

    // --- Sky dome and environment --------------------------------------------
    const sunDir = new Vector3(0.48, 0.56, 0.40).normalize();
    const skyMat = new ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      uniforms: { sunDir: { value: sunDir } },
      side: BackSide,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    });
    const sky = new Mesh(new SphereGeometry(3600, 32, 18), skyMat);
    sky.frustumCulled = false;
    sky.renderOrder = -10;
    scene.add(sky);

    // Fallback environment rendered from the procedural sky, for PBR reflections.
    const pmrem = new PMREMGenerator(renderer);
    const envScene = new Scene();
    envScene.add(new Mesh(new SphereGeometry(50, 24, 12), skyMat));
    scene.environment = pmrem.fromScene(envScene, 0.02).texture;
    scene.environmentIntensity = 0.85;
    pmrem.dispose();

    // CC0 HDRI sky (Poly Haven): replaces the shader sky and environment when loaded.
    new RGBELoader().load(HDRI_URL, (tex) => {
      tex.mapping = EquirectangularReflectionMapping;
      const gen = new PMREMGenerator(renderer);
      scene.environment = gen.fromEquirectangular(tex).texture;
      gen.dispose();
      scene.background = tex;
      scene.backgroundIntensity = 0.95;
      scene.environmentIntensity = 0.85;
      sky.visible = false;
    });

    this.hemisphere = new HemisphereLight(0xcfe2ff, 0x51603f, 0.5);
    scene.add(this.hemisphere);

    this.sun = new DirectionalLight(0xffe9c9, 3.3);
    this.sun.position.set(60, 110, 50);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.near = 10;
    this.sun.shadow.camera.far = 340;
    this.sun.shadow.camera.left = -46;
    this.sun.shadow.camera.right = 46;
    this.sun.shadow.camera.top = 46;
    this.sun.shadow.camera.bottom = -46;
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.035;
    // Keep the shadow box centred on the player by moving light and target together.
    scene.add(this.sun);
    scene.add(this.sun.target);
    this.sunDir = sunDir;

    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    this.gravelMask = this.computeGravelMask();
    this.adTextures = ADS.map(([text, bg, fg, accent]) => makeAdTexture(text, bg, fg, accent));

    // --- Landscape -------------------------------------------------------------
    this.buildTerrain();
    this.buildMountains();

    // --- Road surface ----------------------------------------------------------
    const hw = circuit.halfWidth;
    const roadTex = makeSurfaceTexture({
      base: [58, 60, 64],
      amplitude: 20,
      seed: 11,
      repeatX: 1,
      repeatY: 1,
      anisotropy: maxAniso,
      speckChance: 0.06,
      speckAmount: 38,
    });
    roadTex.wrapS = roadTex.wrapT = 1000; // RepeatWrapping
    const roadMat = new MeshStandardMaterial({ map: roadTex, color: 0xffffff, roughness: 1, metalness: 0 });
    loadPbrTextures('asphalt_02', roadMat, 0xc2c5ca, maxAniso);
    const road = new Mesh(
      buildRibbon(circuit, { left: [hw, hw], right: [-hw, -hw], yOffset: 0, drop: 0, uvScale: 9 }),
      roadMat,
    );
    road.receiveShadow = true;
    this.group.add(road);

    // Grass run-off out to the barriers and a short embankment beyond.
    const grassTex = makeSurfaceTexture({
      base: [66, 96, 46],
      amplitude: 16,
      seed: 5,
      repeatX: 1,
      repeatY: 1,
      anisotropy: maxAniso,
      speckChance: 0.05,
      speckAmount: 18,
    });
    grassTex.wrapS = grassTex.wrapT = 1000;
    const run = circuit.barrierOffset + 16;
    const grassMat = new MeshStandardMaterial({ map: grassTex, color: 0xffffff, roughness: 1, metalness: 0 });
    loadPbrTextures('aerial_grass_rock', grassMat, 0x8fae67, maxAniso);
    const runoff = new Mesh(
      buildRibbon(circuit, {
        left: [run, hw - 0.02],
        right: [-(hw - 0.02), -run],
        yOffset: -0.03,
        drop: 0.9,
        uvScale: 7,
      }),
      grassMat,
    );
    runoff.receiveShadow = true;
    this.group.add(runoff);

    // Rubbered-in racing line (subtle dark groove along the racing line).
    const rubber = new Mesh(
      buildBandRun(
        circuit,
        0,
        circuit.samples.length - 1,
        (i) => circuit.lineOffset[i] - 0.85,
        (i) => circuit.lineOffset[i] + 0.85,
        0.006,
      ),
      new MeshBasicMaterial({
        color: 0x0c0e11,
        transparent: true,
        opacity: 0.17,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      }),
    );
    rubber.renderOrder = 1;
    this.group.add(rubber);

    // White edge lines.
    const white = new Color(0xf2f1ea);
    const edgeMat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0 });
    for (const side of [-1, 1]) {
      const line = new Mesh(buildBand(circuit, side * (hw - 0.36), side * (hw - 0.14), 0.012, () => white), edgeMat);
      line.receiveShadow = true;
      this.group.add(line);
    }

    // Kerbs on corners (red / white alternating blocks, plain concrete on straights).
    const kerbRed = new Color(0xd7332a);
    const kerbWhite = new Color(0xf3f1ea);
    const kerbGrey = new Color(0x707377);
    const kerbMat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0 });
    for (const side of [-1, 1]) {
      const kerb = new Mesh(
        buildBand(circuit, side * (hw + 0.04), side * (hw + 1.05), 0.03, (i) => {
          const k = Math.abs(circuit.samples[i].curvature);
          if (k < 1 / 130) return kerbGrey;
          return Math.floor((circuit.samples[i].s / 3.2) % 2) === 0 ? kerbRed : kerbWhite;
        }),
        kerbMat,
      );
      kerb.receiveShadow = true;
      this.group.add(kerb);
    }

    // Gravel traps on the outside of corners.
    this.buildGravel();

    // --- Barriers, tire stacks, sponsor boards ---------------------------------
    this.buildBarriers();
    this.buildTireWalls();
    this.buildAdBoards();

    // --- Start line, grid marks, gantry, grandstand, pit building --------------
    this.buildStartArea();
    this.buildStartComplex();

    // --- Trees -----------------------------------------------------------------
    this.buildTrees();
  }

  // ---------------------------------------------------------------------------------
  // Terrain and distant scenery
  // ---------------------------------------------------------------------------------

  private computeGravelMask(): Uint8Array {
    const s = this.circuit.samples;
    const n = s.length;
    const mask = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (Math.abs(s[i].curvature) > 1 / 72) {
        for (let k = -16; k <= 16; k++) mask[(i + k + n * 2) % n] = 1;
      }
    }
    return mask;
  }

  /** Height of the landscape at a point (drops below the road near the circuit, hills far away). */
  private terrainHeight(x: number, z: number, near?: NearestInfo): number {
    const c = this.circuit;
    const info = near ?? c.nearest(x, z);
    const roadY = c.samples[info.index].y;
    const d = info.dist;
    const base = roadY - 1.15;
    if (d <= 42) return base;
    const ramp = smoothstep((d - 42) / 150);
    const rolling = 16 + 24 * hillNoise(x, z) + 14 * Math.sin(x * 0.0016 + 0.6) * Math.cos(z * 0.0014 - 0.3);
    const rise = Math.min(95, Math.max(0, d - 240) * 0.07);
    return base * (1 - ramp) + (rolling + rise) * ramp;
  }

  private buildTerrain(): void {
    const SIZE = 4800;
    const SEG = 150;
    const step = SIZE / SEG;
    const cx = this.centre.x;
    const cz = this.centre.z;
    const cols = SEG + 1;
    const positions = new Float32Array(cols * cols * 3);
    const colors = new Float32Array(cols * cols * 3);
    const uvs = new Float32Array(cols * cols * 2);
    const indices: number[] = [];
    const low = new Color(0x6f8a5c);
    const mid = new Color(0x93ab74);
    const dry = new Color(0xb5ac7e);
    const far = new Color(0x8aa38c);
    const tmp = new Color();
    for (let iz = 0; iz < cols; iz++) {
      for (let ix = 0; ix < cols; ix++) {
        const x = cx - SIZE / 2 + ix * step;
        const z = cz - SIZE / 2 + iz * step;
        const near = this.circuit.nearest(x, z);
        const h = this.terrainHeight(x, z, near);
        const k = iz * cols + ix;
        positions[k * 3] = x;
        positions[k * 3 + 1] = h;
        positions[k * 3 + 2] = z;
        // Grass texture tiles every 24 m; the hint of scale comes from vertex colour only.
        uvs[k * 2] = x / 24;
        uvs[k * 2 + 1] = z / 24;

        // Meadow tints: darker in hollows, sun-dried patches on crests, cooler greens far out.
        const patch = 0.5 + 0.5 * Math.sin(x * 0.013 + 0.7) * Math.cos(z * 0.011 - 0.4);
        const fine = 0.5 + 0.5 * Math.sin(x * 0.052 + 1.7) * Math.sin(z * 0.047 - 0.9);
        const crest = clamp((h - 2) / 34, 0, 1);
        tmp.copy(low).lerp(mid, clamp(0.3 + patch * 0.6 + fine * 0.15, 0, 1));
        tmp.lerp(dry, smoothstep((crest - 0.45) * 2.2) * 0.55 * patch);
        tmp.lerp(far, smoothstep((near.dist - 200) / 560) * 0.7);
        const shade = 0.92 + 0.08 * fine;
        colors[k * 3] = tmp.r * shade;
        colors[k * 3 + 1] = tmp.g * shade;
        colors[k * 3 + 2] = tmp.b * shade;
      }
    }
    for (let iz = 0; iz < SEG; iz++) {
      for (let ix = 0; ix < SEG; ix++) {
        const a = iz * cols + ix;
        const b = a + 1;
        const c = a + cols;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(positions, 3));
    geo.setAttribute('color', new BufferAttribute(colors, 3));
    geo.setAttribute('uv', new BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mat = new MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
    // Real grass-and-rock ground texture (Poly Haven, CC0) multiplied by the meadow tints.
    const tex = new TextureLoader().load(`${ASSET_BASE}assets/textures/aerial_grass_rock_diff_1k.jpg`, (t) => {
      t.colorSpace = SRGBColorSpace;
      t.wrapS = RepeatWrapping;
      t.wrapT = RepeatWrapping;
      t.anisotropy = 8;
      mat.map = t;
      mat.needsUpdate = true;
    });
    void tex;
    const mesh = new Mesh(geo, mat);
    mesh.receiveShadow = false;
    mesh.matrixAutoUpdate = false;
    this.group.add(mesh);
  }

  private buildMountains(): void {
    const cx = this.centre.x;
    const cz = this.centre.z;
    const SEG = 260;
    // Radial rows from the foot to the crest and back down: [radius, height factor].
    const rows: Array<[number, number]> = [
      [1700, 0],
      [1880, 0.1],
      [2040, 0.27],
      [2190, 0.48],
      [2330, 0.7],
      [2460, 0.88],
      [2570, 0.98],
      [2700, 0.86],
      [2860, 0.58],
      [3020, 0.26],
      [3200, 0],
    ];
    const cols = rows.length;
    const colCount = SEG + 1;
    const positions = new Float32Array(colCount * cols * 3);
    const colors = new Float32Array(colCount * cols * 3);
    const indices: number[] = [];
    const foot = new Color(0x3b5649);
    const slope = new Color(0x4c6679);
    const rock = new Color(0x6c8095);
    const snow = new Color(0xb9c6d6);
    const c = new Color();

    for (let i = 0; i < colCount; i++) {
      const a = (i / SEG) * Math.PI * 2;
      // Periodic multi-octave ridge line (integer harmonics keep the ring seamless).
      const n1 = 0.5 + 0.5 * Math.sin(a * 3 + 0.6) * Math.sin(a * 5 - 0.9);
      const n2 = 0.5 + 0.5 * Math.sin(a * 8 + 1.9);
      const n3 = 0.5 + 0.5 * Math.sin(a * 17 + 0.4);
      const n4 = 0.5 + 0.5 * Math.sin(a * 31 + 2.1);
      const peak = 140 + 175 * n1 + 100 * n2 + 58 * n3 + 26 * n4;
      const jitter = 72 * Math.sin(a * 7 + 2.2) + 34 * Math.sin(a * 13 + 0.8);
      for (let r = 0; r < cols; r++) {
        const [baseR, hf] = rows[r];
        const mid = r === 0 || r === cols - 1 ? 0.35 : 1;
        const radius = baseR + jitter * mid * (hf > 0 ? 1 : 0.5);
        const y = -26 + hf * peak + 9 * hf * Math.sin(a * 23 + r * 1.3);
        const k = i * cols + r;
        positions[k * 3] = cx + Math.cos(a) * radius;
        positions[k * 3 + 1] = y;
        positions[k * 3 + 2] = cz + Math.sin(a) * radius;
        // Rock and meadow blend with altitude; high summits carry snow.
        const alt = hf * peak;
        c.copy(foot).lerp(slope, smoothstep((alt - 20) / 190));
        c.lerp(rock, smoothstep((alt - 250) / 160));
        if (alt > 395) c.lerp(snow, smoothstep((alt - 395) / 120) * 0.65);
        colors[k * 3] = c.r;
        colors[k * 3 + 1] = c.g;
        colors[k * 3 + 2] = c.b;
      }
    }
    for (let i = 0; i < SEG; i++) {
      for (let r = 0; r < cols - 1; r++) {
        const a = i * cols + r;
        const b = (i + 1) * cols + r;
        indices.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(positions, 3));
    geo.setAttribute('color', new BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mat = new MeshStandardMaterial({
      vertexColors: true,
      roughness: 1,
      metalness: 0,
      side: DoubleSide,
    });
    const mesh = new Mesh(geo, mat);
    mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  private buildGravel(): void {
    const c = this.circuit;
    const s = c.samples;
    const n = s.length;
    const hw = c.halfWidth;
    const gravelMat = new MeshStandardMaterial({
      map: makeGravelTexture(4),
      color: 0xffffff,
      roughness: 1,
      metalness: 0,
    });
    let i = 0;
    while (i < n) {
      if (!this.gravelMask[i]) {
        i++;
        continue;
      }
      const start = i;
      while (i < n && this.gravelMask[i]) i++;
      const end = i - 1;
      if (end - start < 10) continue;
      // Outside of the corner: right turn (positive curvature) -> left side (negative d).
      let sum = 0;
      for (let k = start; k <= end; k++) sum += s[k].curvature;
      const side = sum > 0 ? -1 : 1;
      const dInner = side * (hw + 1.05);
      const dOuter = side * (c.barrierOffset - 0.55);
      const geo = buildBandRun(c, start, end, () => dInner, () => dOuter, -0.012, 4.5);
      const mesh = new Mesh(geo, gravelMat);
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
  }

  // ---------------------------------------------------------------------------------
  // Barriers, tire stacks, sponsor boards
  // ---------------------------------------------------------------------------------

  private buildBarriers(): void {
    const c = this.circuit;
    interface Seg {
      ax: number;
      ay: number;
      az: number;
      bx: number;
      by: number;
      bz: number;
      side: number;
      idx: number;
    }
    const segs: Seg[] = [];
    const pushLoop = (pts: readonly { x: number; y: number; z: number }[], side: number): void => {
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        segs.push({ ax: a.x, ay: a.y, az: a.z, bx: b.x, by: b.y, bz: b.z, side, idx: i });
      }
    };
    pushLoop(c.barrierLeft, -1);
    pushLoop(c.barrierRight, 1);

    const geo = new BoxGeometry(1, 1, 1);
    const mat = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, metalness: 0.2 });
    const mesh = new InstancedMesh(geo, mat, segs.length);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    const m = new Matrix4();
    const q = new Quaternion();
    const p = new Vector3();
    const sc = new Vector3();
    const up = new Vector3(0, 1, 0);
    const left = new Color(0xe2ded4);
    const right = new Color(0xcf3529);
    const tmp = new Color();
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      const dx = s.bx - s.ax;
      const dz = s.bz - s.az;
      const len = Math.hypot(dx, dz) + 0.18;
      const angle = Math.atan2(-dz, dx);
      q.setFromAxisAngle(up, angle);
      p.set((s.ax + s.bx) / 2, (s.ay + s.by) / 2 + 0.52, (s.az + s.bz) / 2);
      sc.set(len, 1.0, 0.24);
      m.compose(p, q, sc);
      mesh.setMatrixAt(i, m);
      // Red / white blocks on both sides, offset so the two walls alternate.
      tmp.copy(Math.floor((s.idx + (s.side > 0 ? 1 : 0)) / 2) % 2 === 0 ? left : right);
      mesh.setColorAt(i, tmp);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.group.add(mesh);
  }

  /** Tire stacks in front of the barriers on the outside of every corner. */
  private buildTireWalls(): void {
    const c = this.circuit;
    const s = c.samples;
    const n = s.length;
    const stacks: { x: number; y: number; z: number; stripe: 'black' | 'red' | 'white' }[] = [];
    for (let i = 0; i < n; i += 2) {
      const k = s[i].curvature;
      if (Math.abs(k) < 1 / 62) continue;
      const outside = k > 0 ? -1 : 1;
      const d = outside * (c.barrierOffset - 0.78);
      const smp = s[i];
      const idx = Math.floor(i / 2);
      stacks.push({
        x: smp.x + smp.nx * d,
        y: smp.y,
        z: smp.z + smp.nz * d,
        stripe: idx % 14 < 2 ? 'white' : idx % 14 < 4 ? 'red' : 'black',
      });
    }
    if (stacks.length === 0) return;
    const geo = new CylinderGeometry(0.36, 0.36, 0.27, 12);
    const mat = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0 });
    const layers = 3;
    const mesh = new InstancedMesh(geo, mat, stacks.length * layers);
    mesh.castShadow = false;
    const m = new Matrix4();
    const q = new Quaternion();
    const p = new Vector3();
    const sc = new Vector3(1, 1, 1);
    const col = new Color();
    let idx = 0;
    for (const st of stacks) {
      for (let l = 0; l < layers; l++) {
        p.set(st.x, st.y + 0.14 + l * 0.27, st.z);
        m.compose(p, q, sc);
        mesh.setMatrixAt(idx, m);
        if (st.stripe === 'white') col.setHex(0xe4e1d8);
        else if (st.stripe === 'red') col.setHex(0xc9342a);
        else col.setHex(l === 2 ? 0x1c1e23 : 0x121418);
        mesh.setColorAt(idx, col);
        idx++;
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.group.add(mesh);
  }

  /** Sponsor boards standing on top of the barriers, facing the track. */
  private buildAdBoards(): void {
    const c = this.circuit;
    const s = c.samples;
    const n = s.length;
    const spacing = c.length / n;
    const STEP = 6; // samples per board (~9.6 m, two barrier panels)
    const halfSamples = 3;
    const buckets: Matrix4[][] = ADS.map(() => []);
    const m = new Matrix4();
    const q = new Quaternion();
    const p = new Vector3();
    const sc = new Vector3();
    const startS = c.startS;
    let design = 0;
    for (let i = 0; i < n; i += STEP) {
      const mid = s[(i + halfSamples) % n];
      // Leave the start gantry area clear.
      let ds = Math.abs(mid.s - startS);
      ds = Math.min(ds, c.length - ds);
      if (ds < 22) continue;
      for (const side of [-1, 1]) {
        // The pit straight (right side) carries its own banners on the pit wall.
        if (side === 1) {
          const behind = (startS - mid.s + c.length) % c.length;
          if (behind > 10 && behind < 78) continue;
        }
        const sgn = side; // +1 right barrier, -1 left barrier
        const ox = mid.nx * sgn;
        const oz = mid.nz * sgn;
        const inwardX = -ox;
        const inwardZ = -oz;
        const yaw = Math.atan2(inwardX, inwardZ);
        q.setFromAxisAngle(UP, yaw);
        p.set(
          mid.x + ox * (c.barrierOffset + 0.18),
          mid.y + 1.0 + 0.46,
          mid.z + oz * (c.barrierOffset + 0.18),
        );
        const len = STEP * spacing - 0.35;
        sc.set(len, 0.86, 1);
        m.compose(p, q, sc);
        buckets[design % ADS.length].push(m.clone());
        design++;
      }
    }
    const geo = new PlaneGeometry(1, 1);
    for (let d = 0; d < ADS.length; d++) {
      const list = buckets[d];
      if (list.length === 0) continue;
      const mat = new MeshStandardMaterial({
        map: this.adTextures[d],
        roughness: 0.55,
        metalness: 0.1,
        side: DoubleSide,
      });
      const mesh = new InstancedMesh(geo, mat, list.length);
      for (let i = 0; i < list.length; i++) mesh.setMatrixAt(i, list[i]);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.castShadow = false;
      mesh.frustumCulled = false;
      this.group.add(mesh);
    }
  }

  // ---------------------------------------------------------------------------------
  // Start area: gantry, grid, grandstand, pit building
  // ---------------------------------------------------------------------------------

  private buildStartArea(): void {
    const c = this.circuit;
    const hw = c.halfWidth;
    const s0 = c.startS;
    const at = (s: number) => c.samples[c.indexAtS(s)];

    // Checkered start / finish band across the road.
    const checker = makeCheckerTexture();
    checker.wrapS = checker.wrapT = 1000;
    checker.repeat.set(5, 0.55);
    const a = at(s0 - 1.0);
    const b = at(s0 + 1.0);
    const stripGeo = new BufferGeometry();
    const pos = new Float32Array([
      a.x + a.nx * hw, a.y + 0.02, a.z + a.nz * hw,
      a.x - a.nx * hw, a.y + 0.02, a.z - a.nz * hw,
      b.x + b.nx * hw, b.y + 0.02, b.z + b.nz * hw,
      b.x - b.nx * hw, b.y + 0.02, b.z - b.nz * hw,
    ]);
    stripGeo.setAttribute('position', new BufferAttribute(pos, 3));
    stripGeo.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), 2));
    stripGeo.setIndex([0, 2, 1, 1, 2, 3]);
    stripGeo.computeVertexNormals();
    const strip = new Mesh(stripGeo, new MeshStandardMaterial({ map: checker, roughness: 0.8 }));
    strip.receiveShadow = true;
    this.group.add(strip);

    // Grid slot bars.
    const barMat = new MeshStandardMaterial({ color: 0xecebe4, roughness: 0.8 });
    for (let slot = 0; slot < TUNING.race.racers; slot++) {
      const pose = c.gridPose(slot);
      const idx = c.indexAtS(c.nearest(pose.x, pose.z).s + 1.4);
      const smp = c.samples[idx];
      const bar = new Mesh(new BoxGeometry(2.6, 0.02, 0.26), barMat);
      bar.rotation.y = -Math.atan2(smp.tx, -smp.tz);
      bar.position.set(pose.x + smp.tx * 2.0, smp.y + 0.025, pose.z + smp.tz * 2.0);
      bar.receiveShadow = true;
      this.group.add(bar);
    }

    // Start gantry: two pillars, a beam, a banner and three start lights.
    const start = at(s0);
    const heading = Math.atan2(start.tx, -start.tz);
    const gantry = new Group();
    gantry.position.set(start.x, start.y, start.z);
    gantry.rotation.y = -heading;
    const metal = new MeshStandardMaterial({ color: 0x2b3036, roughness: 0.45, metalness: 0.7 });
    const span = hw + 2.0;
    for (const side of [-1, 1]) {
      const pillar = new Mesh(new BoxGeometry(0.55, 7.4, 0.55), metal);
      pillar.position.set(side * span, 3.7, 0);
      pillar.castShadow = true;
      gantry.add(pillar);
      const foot = new Mesh(new BoxGeometry(1.4, 0.3, 1.4), new MeshStandardMaterial({ color: 0x8d939a, roughness: 0.6, metalness: 0.3 }));
      foot.position.set(side * span, 0.15, 0);
      gantry.add(foot);
    }
    const beam = new Mesh(new BoxGeometry(span * 2 + 0.55, 0.55, 0.6), metal);
    beam.position.set(0, 7.1, 0);
    beam.castShadow = true;
    gantry.add(beam);

    // Banner with the circuit name, facing bikes that approach the line (toward +Z local).
    const bannerTex = makeBannerTexture('R E D L I N E   A P E X', '#ff4a1c');
    const banner = new Mesh(
      new PlaneGeometry(span * 1.75, 1.45),
      new MeshStandardMaterial({ map: bannerTex, roughness: 0.6, side: DoubleSide }),
    );
    banner.position.set(0, 6.25, 0.31);
    gantry.add(banner);
    const bannerBack = new Mesh(new BoxGeometry(span * 1.75, 1.5, 0.08), metal);
    bannerBack.position.set(0, 6.25, 0.24);
    gantry.add(bannerBack);

    // Start lights: a black housing with three lamps under the beam.
    const housing = new Mesh(new BoxGeometry(3.2, 0.95, 0.34), new MeshBasicMaterial({ color: 0x0b0d0f }));
    housing.position.set(0, 5.25, 0.34);
    gantry.add(housing);
    const lampGeo = new SphereGeometry(0.27, 16, 10);
    for (let i = 0; i < 3; i++) {
      const lampMat = new MeshBasicMaterial({ color: 0x2a0a08, toneMapped: false });
      const lamp = new Mesh(lampGeo, lampMat);
      lamp.position.set((i - 1) * 0.92, 5.25, 0.52);
      lamp.scale.z = 0.45;
      gantry.add(lamp);
      this.lightMeshes.push(lamp);
    }
    this.group.add(gantry);
  }

  /** Grandstand on the left of the start straight and the pit complex on the right. */
  private buildStartComplex(): void {
    const c = this.circuit;
    const s0 = c.startS;

    // --- Grandstand -------------------------------------------------------------
    {
      const p = c.pointAt(s0 - 52, 0);
      const rx = -p.tz; // right normal
      const rz = p.tx;
      const g = new Group();
      // Local +X points toward the track, local Z runs along the straight.
      g.position.set(p.x - rx * (c.barrierOffset + 2.4), p.y + 0.55, p.z - rz * (c.barrierOffset + 2.4));
      g.rotation.y = Math.atan2(-rz, rx);

      const LEN = 76;
      const DEPTH = 9.6;
      const FRONT_Y = 1.15; // front row height above the group origin
      const BACK_Y = 6.0; // back row height
      const slopeRun = BACK_Y - FRONT_Y;
      const slopeW = Math.hypot(DEPTH, slopeRun);
      const tilt = Math.atan2(slopeRun, DEPTH);

      // Solid concrete wedge under the seating.
      const shape = new Shape();
      shape.moveTo(-DEPTH - 0.2, -2.6);
      shape.lineTo(0, -2.6);
      shape.lineTo(0, FRONT_Y);
      shape.lineTo(-DEPTH, BACK_Y);
      shape.lineTo(-DEPTH - 0.2, BACK_Y + 0.4);
      shape.closePath();
      const wedge = new ExtrudeGeometry(shape, { depth: LEN, bevelEnabled: false, steps: 1, curveSegments: 1 });
      wedge.translate(0, 0, -LEN / 2);
      const concreteMat = new MeshStandardMaterial({ color: 0x7a8189, roughness: 0.88, metalness: 0.04 });
      g.add(new Mesh(wedge, concreteMat));

      // Back wall and roof pillars.
      const concreteParts: BufferGeometry[] = [new BoxGeometry(0.45, 8.8, LEN).translate(-DEPTH - 0.42, 1.8, 0)];
      for (let i = -3; i <= 3; i++) {
        concreteParts.push(new BoxGeometry(0.3, 9.9, 0.3).translate(0.35, 2.35, i * 11.5));
      }
      g.add(new Mesh(mergeAll(concreteParts), concreteMat));

      // Raked crowd face: the whole seating bank is one big tilted crowd plane.
      const crowdTex = makeCrowdTexture();
      crowdTex.repeat.set(1, 22);
      const crowd = new PlaneGeometry(slopeW, LEN - 1);
      crowd.rotateX(-Math.PI / 2);
      crowd.rotateZ(-tilt);
      crowd.translate(-DEPTH / 2 + 0.04, (FRONT_Y + BACK_Y) / 2 + 0.05, 0);
      const crowdMesh = new Mesh(crowd, new MeshStandardMaterial({ map: crowdTex, roughness: 0.95, metalness: 0 }));
      g.add(crowdMesh);

      // Thin walkway strips across the crowd bank add tier texture.
      const railMat = new MeshStandardMaterial({ color: 0x2a3037, roughness: 0.6, metalness: 0.4 });
      for (let r = 1; r <= 3; r++) {
        const f = r / 4;
        const strip = new Mesh(new BoxGeometry(0.12, 0.1, LEN - 1), railMat);
        strip.position.set(-DEPTH * (1 - f) + 0.12, FRONT_Y + slopeRun * f + 0.14, 0);
        g.add(strip);
      }

      // Roof canopy (tilted up toward the back).
      const roofMat = new MeshStandardMaterial({ color: 0x23282f, roughness: 0.55, metalness: 0.35, side: DoubleSide });
      const roof = new Mesh(new BoxGeometry(11.6, 0.3, LEN + 2), roofMat);
      roof.position.set(-5.0, 7.45, 0);
      roof.rotation.z = -0.1;
      g.add(roof);

      // Banner on the roof edge facing the track.
      const bannerTex = makeBannerTexture('R E D L I N E   A P E X   G R A N D S T A N D', '#ff4a1c');
      const banner = new Mesh(
        new PlaneGeometry(LEN - 2, 0.95),
        new MeshStandardMaterial({ map: bannerTex, roughness: 0.6, side: DoubleSide }),
      );
      banner.rotation.y = Math.PI / 2;
      banner.position.set(0.9, 6.75, 0);
      g.add(banner);
      this.group.add(g);
    }

    // --- Pit building, pit wall and pit lane ------------------------------------
    {
      const p = c.pointAt(s0 - 36, 0);
      const rx = -p.tz; // right normal (points to the right side of the track)
      const rz = p.tx;
      const groundY = p.y - 1.1;
      const yawRight = Math.atan2(rz, -rx); // local +X points back toward the track

      const b = new Group();
      b.position.set(p.x + rx * (c.barrierOffset + 9.6), groundY, p.z + rz * (c.barrierOffset + 9.6));
      b.rotation.y = yawRight;
      const LEN = 55;
      const H = 11;
      const concreteMat = new MeshStandardMaterial({ color: 0x59616a, roughness: 0.85, metalness: 0.05 });
      const body = new Mesh(new BoxGeometry(9, H, LEN), concreteMat);
      body.position.set(-4.5, H / 2 - 1.6, 0);
      b.add(body);
      const roofMat = new MeshStandardMaterial({ color: 0x22272e, roughness: 0.5, metalness: 0.35 });
      const canopy = new Mesh(new BoxGeometry(3.2, 0.28, LEN + 2), roofMat);
      canopy.position.set(1.2, H - 1.6 + 0.15, 0);
      b.add(canopy);
      const fascia = new Mesh(new BoxGeometry(0.22, 0.55, LEN + 2), new MeshStandardMaterial({ color: 0xff4a1c, roughness: 0.5, metalness: 0.2 }));
      fascia.position.set(2.82, H - 1.6 - 0.2, 0);
      b.add(fascia);
      // Pit wall railing on the canopy front.
      const rail = new Mesh(new BoxGeometry(0.08, 0.8, LEN + 2), roofMat);
      rail.position.set(2.7, H - 1.6 + 0.65, 0);
      b.add(rail);
      // Facade with garage doors, glass band and sign, facing the track (+X local).
      const facade = new Mesh(
        new PlaneGeometry(LEN, H),
        new MeshStandardMaterial({ map: makePitTexture(), roughness: 0.7, metalness: 0.1 }),
      );
      facade.rotation.y = Math.PI / 2;
      facade.position.set(0.03, H / 2 - 1.6, 0);
      b.add(facade);
      this.group.add(b);

      // Pit wall along the barrier with sponsor banners on the track side.
      const w = new Group();
      w.position.set(p.x + rx * (c.barrierOffset + 1.45), groundY, p.z + rz * (c.barrierOffset + 1.45));
      w.rotation.y = yawRight;
      const wall = new Mesh(new BoxGeometry(0.42, 2.7, 64), new MeshStandardMaterial({ color: 0x9aa0a7, roughness: 0.85 }));
      wall.position.set(0, 1.0, 0);
      w.add(wall);
      for (let i = 0; i < 4; i++) {
        const tex = this.adTextures[i % this.adTextures.length];
        const panel = new Mesh(
          new PlaneGeometry(13.4, 0.84),
          new MeshStandardMaterial({ map: tex, roughness: 0.55, metalness: 0.1, side: DoubleSide }),
        );
        panel.rotation.y = Math.PI / 2;
        panel.position.set(0.225, 1.72, -24 + i * 16);
        w.add(panel);
      }
      this.group.add(w);

      // Raised pit lane slab between the pit wall and the garages.
      const lane = new Mesh(
        new BoxGeometry(6.6, 2.0, 92),
        new MeshStandardMaterial({ color: 0x2f3237, roughness: 0.95, metalness: 0 }),
      );
      lane.position.set(p.x + rx * (c.barrierOffset + 5.45), groundY + 0.55, p.z + rz * (c.barrierOffset + 5.45));
      lane.rotation.y = yawRight;
      this.group.add(lane);
    }
  }

  // ---------------------------------------------------------------------------------
  // Trees
  // ---------------------------------------------------------------------------------

  private buildTrees(): void {
    const c = this.circuit;
    const random = mulberry32(2024);
    const nearNeed = c.barrierOffset + 6;

    // Photo-style tree cut-outs rendered from Poly Haven CC0 tree models (see CREDITS.md).
    // Each entry: texture file, real height in metres, and the weight of how often it appears.
    const TREE_KINDS = [
      { file: 'fir_a', h: 14.5, weight: 22 },
      { file: 'pine_a', h: 13.5, weight: 16 },
      { file: 'fir_b', h: 10.5, weight: 12 },
      { file: 'pine_b', h: 11, weight: 10 },
      { file: 'broadleaf', h: 10, weight: 14 },
      { file: 'island_a', h: 9.5, weight: 7 },
      { file: 'island_c', h: 9, weight: 6 },
      { file: 'jacaranda', h: 9, weight: 8 },
      { file: 'island_b', h: 8.5, weight: 5 },
    ] as const;
    const BUSH_KINDS = [
      { file: 'sapling_a', h: 4.6, weight: 22 },
      { file: 'sapling_b', h: 3.6, weight: 20 },
      { file: 'shrub_a', h: 2.0, weight: 24 },
      { file: 'shrub_b', h: 1.5, weight: 18 },
      { file: 'shrub_c', h: 1.25, weight: 16 },
    ] as const;

    interface Spot {
      x: number;
      y: number;
      z: number;
      s: number;
      r: number;
      tint: number;
    }
    const lists: Spot[][] = [...TREE_KINDS, ...BUSH_KINDS].map(() => []);
    const totalWeight = (list: readonly { weight: number }[]): number => list.reduce((n, k) => n + k.weight, 0);
    const pick = (list: readonly { weight: number }[]): number => {
      let roll = random() * totalWeight(list);
      for (let i = 0; i < list.length; i++) {
        roll -= list[i].weight;
        if (roll <= 0) return i;
      }
      return list.length - 1;
    };

    const occupied = new Map<string, [number, number][]>();
    const cell = 9;
    const key = (x: number, z: number): string => `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
    const tooClose = (x: number, z: number, minDist: number): boolean => {
      const cx = Math.floor(x / cell);
      const cz = Math.floor(z / cell);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const list = occupied.get(`${cx + ox},${cz + oz}`);
          if (!list) continue;
          for (const [tx, tz] of list) if (Math.hypot(tx - x, tz - z) < minDist) return true;
        }
      }
      return false;
    };
    const occupy = (x: number, z: number): void => {
      const k = key(x, z);
      const list = occupied.get(k);
      if (list) list.push([x, z]);
      else occupied.set(k, [[x, z]]);
    };
    const startClear = (near: NearestInfo): boolean => {
      let ds = Math.abs(near.s - c.startS);
      ds = Math.min(ds, c.length - ds);
      return ds < 150 && Math.abs(near.d) < 80;
    };
    const groundY = (x: number, z: number, near: NearestInfo): number => {
      const smp = c.samples[near.index];
      return near.dist < c.barrierOffset + 15.4 ? smp.y - 0.06 : this.terrainHeight(x, z, near);
    };

    // --- Full-size trees: forest belts and tree lines around the circuit -----
    const TREE_TARGET = 430;
    let treeCount = 0;
    let guard = 0;
    while (treeCount < TREE_TARGET && guard < 26000) {
      guard++;
      const a = random() * Math.PI * 2;
      const dist = 26 + Math.pow(random(), 0.72) * 255;
      const x = this.centre.x + Math.cos(a) * (dist + 185);
      const z = this.centre.z + Math.sin(a) * (dist + 185);
      const near = c.nearest(x, z);
      const d = near.dist;
      if (d < nearNeed || d > 310) continue;
      const smp = c.samples[near.index];
      // Keep the start complex, gravel traps and tight corners clear.
      if (d < 40 && (this.gravelMask[near.index] || Math.abs(smp.curvature) > 1 / 95)) continue;
      if (startClear(near)) continue;
      // Forest patches with clearings.
      const forest = Math.sin(x * 0.011 + 1.1) * Math.sin(z * 0.013 - 0.6) + 0.35 * Math.sin(x * 0.031 - z * 0.027);
      if (d > 70 && forest < -0.05) continue;
      if (d <= 70 && random() < 0.42) continue;
      if (tooClose(x, z, 6.4)) continue;
      occupy(x, z);
      const y = groundY(x, z, near);
      const kind = pick(TREE_KINDS);
      lists[kind].push({
        x,
        y: y - 0.15,
        z,
        s: 0.82 + random() * 0.42,
        r: random() * Math.PI * 2,
        tint: 0.84 + random() * 0.24,
      });
      treeCount++;
    }

    // --- Saplings and shrubs: low cover just outside the barriers -----------
    const BUSH_TARGET = 170;
    let bushCount = 0;
    guard = 0;
    while (bushCount < BUSH_TARGET && guard < 12000) {
      guard++;
      const a = random() * Math.PI * 2;
      const dist = random() * 200;
      const x = this.centre.x + Math.cos(a) * (dist + 150);
      const z = this.centre.z + Math.sin(a) * (dist + 150);
      const near = c.nearest(x, z);
      const d = near.dist;
      if (d < c.barrierOffset + 2.2 || d > 62) continue;
      if (this.gravelMask[near.index] && d < 32) continue;
      const smp = c.samples[near.index];
      if (d < 26 && Math.abs(smp.curvature) > 1 / 95 && d < 22) continue;
      if (startClear(near)) continue;
      if (tooClose(x, z, 3.4)) continue;
      occupy(x, z);
      const y = groundY(x, z, near);
      const kind = TREE_KINDS.length + pick(BUSH_KINDS);
      lists[kind].push({
        x,
        y: y - 0.08,
        z,
        s: 0.8 + random() * 0.4,
        r: random() * Math.PI * 2,
        tint: 0.86 + random() * 0.22,
      });
      bushCount++;
    }

    // --- Build crossed-plane billboards (two quads at right angles per tree) --
    const loader = new TextureLoader();
    const all = [...TREE_KINDS, ...BUSH_KINDS];
    const up = new Vector3(0, 1, 0);
    const m = new Matrix4();
    const q = new Quaternion();
    const p = new Vector3();
    const sc = new Vector3();
    const col = new Color();
    for (let k = 0; k < all.length; k++) {
      const spots = lists[k];
      if (spots.length === 0) continue;
      const kind = all[k];
      loader.load(`${ASSET_BASE}assets/textures/trees/${kind.file}.webp`, (tex) => {
        tex.colorSpace = SRGBColorSpace;
        tex.anisotropy = 4;
        const aspect = tex.image.width / tex.image.height;
        const w = kind.h * aspect;
        const plane = new PlaneGeometry(w, kind.h).translate(0, kind.h / 2, 0);
        const cross = plane.clone().rotateY(Math.PI / 2);
        const geo = mergeGeometries([plane, cross], false);
        if (!geo) return;
        const mat = new MeshBasicMaterial({
          map: tex,
          alphaTest: 0.3,
          side: DoubleSide,
          fog: true,
        });
        const mesh = new InstancedMesh(geo, mat, spots.length);
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        for (let i = 0; i < spots.length; i++) {
          const t = spots[i];
          q.setFromAxisAngle(up, t.r);
          p.set(t.x, t.y, t.z);
          sc.set(t.s, t.s, t.s);
          m.compose(p, q, sc);
          mesh.setMatrixAt(i, m);
          col.setRGB(t.tint, t.tint, t.tint * 0.95);
          mesh.setColorAt(i, col);
        }
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        this.group.add(mesh);
      });
    }
  }

  /** Apply a graphics preset: shadows on the sun and render resolution scale. */
  applyQuality(q: Quality): void {
    this.sun.castShadow = q !== 'low';
    const size = q === 'high' ? 2048 : 1024;
    if (this.sun.shadow.mapSize.x !== size) {
      this.sun.shadow.mapSize.set(size, size);
      if (this.sun.shadow.map) {
        this.sun.shadow.map.dispose();
        // Force three.js to recreate the shadow map at the new size.
        (this.sun.shadow as unknown as { map: null }).map = null;
      }
    }
  }

  /**
   * Move the shadow box with the view focus and set the start lights.
   * `lights` describes the gantry: red lamps lit (0-3) or all green for GO.
   */
  update(focusX: number, focusZ: number, lights: { red: number; green: boolean }): void {
    const fy = this.circuit.heightAt(focusX, focusZ);
    this.sun.target.position.set(focusX, fy, focusZ);
    this.sun.position.set(focusX + this.sunDir.x * 150, fy + this.sunDir.y * 150, focusZ + this.sunDir.z * 150);
    this.sun.target.updateMatrixWorld();
    for (let i = 0; i < this.lightMeshes.length; i++) {
      const mat = this.lightMeshes[i].material;
      if (lights.green) mat.color.copy(LAMP_GREEN);
      else if (i < lights.red) mat.color.copy(LAMP_RED);
      else mat.color.copy(LAMP_OFF);
    }
  }
}
