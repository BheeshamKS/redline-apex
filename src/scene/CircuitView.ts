import {
  BackSide,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  CircleGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  EquirectangularReflectionMapping,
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
  Scene,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  TextureLoader,
  Vector3,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { TUNING } from '../config/tuning.ts';
import type { Circuit } from '../game/circuitTrack.ts';
import { mulberry32 } from '../game/random.ts';
import { makeCheckerTexture, makeSurfaceTexture } from './procedural.ts';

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
    vec3 zenith = vec3(0.07, 0.22, 0.56);
    vec3 horizon = vec3(0.63, 0.77, 0.91);
    vec3 ground = vec3(0.3, 0.36, 0.32);
    vec3 col = mix(horizon, zenith, pow(clamp(h, 0.0, 1.0), 0.55));
    col = mix(col, ground, smoothstep(0.0, -0.12, h));
    float sun = pow(max(dot(d, normalize(sunDir)), 0.0), 420.0);
    float glow = pow(max(dot(d, normalize(sunDir)), 0.0), 9.0);
    col += vec3(1.0, 0.82, 0.55) * glow * 0.22;
    col += vec3(1.0, 0.95, 0.82) * sun * 2.2;
    // Thin high cloud bands for a less flat sky.
    float band = sin(d.x * 9.0 + d.z * 5.0) * sin(d.z * 11.0 - d.x * 3.0 + 1.3);
    col += vec3(0.9, 0.92, 0.96) * smoothstep(0.55, 1.0, band) * smoothstep(0.02, 0.3, h) * (1.0 - smoothstep(0.3, 0.7, h)) * 0.16;
    gl_FragColor = vec4(col, 1.0);
  }
`;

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
  // Columns per side: left outer, left inner, right inner, right outer.
  const cols = 4;
  const positions = new Float32Array(n * cols * 3);
  const uvs = new Float32Array(n * cols * 2);
  const colors = new Float32Array(n * cols * 3);
  const indices: number[] = [];
  const uvScale = opts.uvScale ?? 6;
  for (let i = 0; i < n; i++) {
    const smp = s[i];
    const next = s[(i + 1) % n];
    const ds = i === n - 1 ? next.s + circuit.length - smp.s : next.s - smp.s;
    void ds;
    const offs = [opts.left[1], opts.left[0], opts.right[0], opts.right[1]];
    const drops = [opts.drop, 0, 0, opts.drop];
    const col = opts.color ? opts.color(i) : new Color(1, 1, 1);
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
      // Upward facing winding.
      indices.push(a + c, b + c, a + c + 1, a + c + 1, b + c, b + c + 1);
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(positions, 3));
  geo.setAttribute('uv', new BufferAttribute(uvs, 2));
  geo.setAttribute('color', new BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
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
  geo.computeVertexNormals();
  return geo;
}

/**
 * Circuit scenery: sky, lighting, road with kerbs, grass run-off, barriers, start
 * gantry with lights, checkered line, grid marks and instanced trees.
 */
export class CircuitView {
  readonly group = new Group();
  readonly fog: Fog;

  private readonly circuit: Circuit;
  private readonly sunDir: Vector3;
  private readonly sun: DirectionalLight;
  private readonly hemisphere: HemisphereLight;
  private readonly lightMeshes: Mesh<SphereGeometry, MeshBasicMaterial>[] = [];

  constructor(scene: Scene, renderer: WebGLRenderer, circuit: Circuit) {
    this.circuit = circuit;
    scene.fog = new Fog(0xb9cee3, 300, 1500);
    this.fog = scene.fog;

    // --- Sky dome and environment --------------------------------------------
    const sunDir = new Vector3(0.42, 0.62, 0.36).normalize();
    const skyMat = new ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      uniforms: { sunDir: { value: sunDir } },
      side: BackSide,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    });
    const sky = new Mesh(new SphereGeometry(3200, 32, 18), skyMat);
    sky.frustumCulled = false;
    sky.renderOrder = -10;
    scene.add(sky);

    // Fallback environment rendered from the procedural sky, for PBR reflections.
    const pmrem = new PMREMGenerator(renderer);
    const envScene = new Scene();
    envScene.add(new Mesh(new SphereGeometry(50, 24, 12), skyMat));
    scene.environment = pmrem.fromScene(envScene, 0.02).texture;
    scene.environmentIntensity = 0.6;
    pmrem.dispose();

    // CC0 HDRI sky (Poly Haven): replaces the shader sky and environment when loaded.
    new RGBELoader().load(HDRI_URL, (tex) => {
      tex.mapping = EquirectangularReflectionMapping;
      const gen = new PMREMGenerator(renderer);
      scene.environment = gen.fromEquirectangular(tex).texture;
      gen.dispose();
      scene.background = tex;
      scene.backgroundIntensity = 0.95;
      sky.visible = false;
    });

    this.hemisphere = new HemisphereLight(0xcfe2ff, 0x4a5a3a, 0.55);
    scene.add(this.hemisphere);

    this.sun = new DirectionalLight(0xfff0d8, 3.0);
    this.sun.position.set(60, 110, 50);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.near = 10;
    this.sun.shadow.camera.far = 320;
    this.sun.shadow.camera.left = -42;
    this.sun.shadow.camera.right = 42;
    this.sun.shadow.camera.top = 42;
    this.sun.shadow.camera.bottom = -42;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.04;
    // Keep the shadow box centred on the player by moving light and target together.
    scene.add(this.sun);
    scene.add(this.sun.target);
    this.sunDir = sunDir;

    // --- Ground fill ----------------------------------------------------------
    const farGround = new Mesh(
      new CircleGeometry(2600, 40),
      new MeshStandardMaterial({ color: 0x3d5531, roughness: 1, metalness: 0 }),
    );
    farGround.rotation.x = -Math.PI / 2;
    farGround.position.y = -1.6;
    farGround.receiveShadow = false;
    this.group.add(farGround);

    // --- Road surface ---------------------------------------------------------
    const hw = circuit.halfWidth;
    const roadTex = makeSurfaceTexture({
      base: [58, 60, 64],
      amplitude: 20,
      seed: 11,
      repeatX: 1,
      repeatY: 1,
      anisotropy: renderer.capabilities.getMaxAnisotropy(),
      speckChance: 0.06,
      speckAmount: 38,
    });
    roadTex.wrapS = roadTex.wrapT = 1000; // RepeatWrapping
    const roadMat = new MeshStandardMaterial({ map: roadTex, color: 0xffffff, roughness: 1, metalness: 0 });
    loadPbrTextures('asphalt_02', roadMat, 0xb9bcc2, renderer.capabilities.getMaxAnisotropy());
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
      anisotropy: renderer.capabilities.getMaxAnisotropy(),
      speckChance: 0.05,
      speckAmount: 18,
    });
    grassTex.wrapS = grassTex.wrapT = 1000;
    const run = circuit.barrierOffset + 16;
    const grassMat = new MeshStandardMaterial({ map: grassTex, color: 0xffffff, roughness: 1, metalness: 0 });
    loadPbrTextures('aerial_grass_rock', grassMat, 0x9cb471, renderer.capabilities.getMaxAnisotropy());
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

    // White edge lines.
    const white = new Color(0xf2f1ea);
    const edgeMat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0 });
    for (const side of [-1, 1]) {
      const line = new Mesh(buildBand(circuit, side * (hw - 0.42), side * (hw - 0.16), 0.012, () => white), edgeMat);
      line.receiveShadow = true;
      this.group.add(line);
    }

    // Kerbs on corners (red / white alternating blocks, plain concrete on straights).
    const kerbRed = new Color(0xd7332a);
    const kerbWhite = new Color(0xf3f1ea);
    const kerbGrey = new Color(0x9a9a98);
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

    // --- Barriers (instanced panels along both barrier lines) -------------------
    this.buildBarriers();

    // --- Start line, grid marks, gantry ----------------------------------------
    this.buildStartArea();

    // --- Trees -----------------------------------------------------------------
    this.buildTrees();
  }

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
    const mat = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, metalness: 0.25 });
    const mesh = new InstancedMesh(geo, mat, segs.length);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    const m = new Matrix4();
    const q = new Quaternion();
    const p = new Vector3();
    const sc = new Vector3();
    const up = new Vector3(0, 1, 0);
    const left = new Color(0xd8d5cd);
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
    const bannerCanvas = document.createElement('canvas');
    bannerCanvas.width = 1024;
    bannerCanvas.height = 160;
    const ctx = bannerCanvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#12161a';
      ctx.fillRect(0, 0, 1024, 160);
      ctx.fillStyle = '#e33b25';
      ctx.fillRect(0, 0, 1024, 14);
      ctx.fillStyle = '#f2efe6';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '800 92px "Arial Narrow", "Roboto Condensed", "Helvetica Neue", Arial, sans-serif';
      ctx.fillText('R E D L I N E   A P E X', 512, 88);
    }
    const bannerTex = new CanvasTexture(bannerCanvas);
    bannerTex.colorSpace = SRGBColorSpace;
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

  private buildTrees(): void {
    const c = this.circuit;
    const random = mulberry32(2024);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const s of c.samples) {
      minX = Math.min(minX, s.x);
      maxX = Math.max(maxX, s.x);
      minZ = Math.min(minZ, s.z);
      maxZ = Math.max(maxZ, s.z);
    }
    const pad = 120;
    const trees: { x: number; y: number; z: number; s: number; r: number }[] = [];
    let guard = 0;
    while (trees.length < 300 && guard < 9000) {
      guard++;
      const x = minX - pad + random() * (maxX - minX + pad * 2);
      const z = minZ - pad + random() * (maxZ - minZ + pad * 2);
      const near = c.nearest(x, z);
      if (near.dist < c.barrierOffset + 7 || near.dist > 110) continue;
      trees.push({ x, y: c.heightAt(x, z) - 0.75, z, s: 0.75 + random() * 0.95, r: random() * Math.PI * 2 });
    }
    const trunkGeo = new CylinderGeometry(0.22, 0.36, 3.2, 6);
    trunkGeo.translate(0, 1.6, 0);
    const canopyGeo = new ConeGeometry(2.3, 6.4, 7);
    canopyGeo.translate(0, 5.4, 0);
    const trunkMat = new MeshStandardMaterial({ color: 0x4a3826, roughness: 0.95 });
    // White base so the per-instance green colours show up unmultiplied.
    const canopyMat = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });
    const trunks = new InstancedMesh(trunkGeo, trunkMat, trees.length);
    const canopies = new InstancedMesh(canopyGeo, canopyMat, trees.length);
    trunks.castShadow = false;
    canopies.castShadow = false;
    const m = new Matrix4();
    const q = new Quaternion();
    const p = new Vector3();
    const sc = new Vector3();
    const up = new Vector3(0, 1, 0);
    const green = new Color();
    for (let i = 0; i < trees.length; i++) {
      const t = trees[i];
      q.setFromAxisAngle(up, t.r);
      p.set(t.x, t.y, t.z);
      sc.set(t.s * (0.9 + (i % 5) * 0.04), t.s, t.s * (0.9 + ((i * 3) % 5) * 0.04));
      m.compose(p, q, sc);
      trunks.setMatrixAt(i, m);
      canopies.setMatrixAt(i, m);
      green.setHSL(0.3 + ((i * 37) % 11) * 0.005, 0.45 + ((i * 13) % 7) * 0.02, 0.13 + ((i * 7) % 5) * 0.012);
      canopies.setColorAt(i, green);
    }
    trunks.instanceMatrix.needsUpdate = true;
    canopies.instanceMatrix.needsUpdate = true;
    if (canopies.instanceColor) canopies.instanceColor.needsUpdate = true;
    this.group.add(trunks);
    this.group.add(canopies);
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
