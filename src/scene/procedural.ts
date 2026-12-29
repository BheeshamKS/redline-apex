import { CanvasTexture, ClampToEdgeWrapping, RepeatWrapping, SRGBColorSpace } from 'three';
import { mulberry32 } from '../game/random.ts';

export { mulberry32 };

const clampByte = (value: number): number => Math.max(0, Math.min(255, Math.round(value)));
const FONT = '"Arial Narrow", "Roboto Condensed", "Helvetica Neue", Arial, sans-serif';

function canvas2d(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas not available');
  return { canvas, ctx };
}

export interface SurfaceTextureOptions {
  base: [number, number, number];
  amplitude: number;
  seed: number;
  repeatX: number;
  repeatY: number;
  anisotropy: number;
  speckChance?: number;
  speckAmount?: number;
}

/** Tileable procedural ground texture (placeholder until Stage 4 PBR textures). */
export function makeSurfaceTexture(options: SurfaceTextureOptions): CanvasTexture {
  const size = 128;
  const { canvas, ctx } = canvas2d(size, size);
  const image = ctx.createImageData(size, size);
  const random = mulberry32(options.seed);
  const speckChance = options.speckChance ?? 0;
  const speckAmount = options.speckAmount ?? 0;

  for (let i = 0; i < size * size; i++) {
    const grain = (random() * 2 - 1) * options.amplitude;
    const speck = random() < speckChance ? random() * speckAmount : 0;
    image.data[i * 4] = clampByte(options.base[0] + grain + speck);
    image.data[i * 4 + 1] = clampByte(options.base[1] + grain * 0.95 + speck * 0.92);
    image.data[i * 4 + 2] = clampByte(options.base[2] + grain * 0.85 + speck * 0.8);
    image.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.repeat.set(options.repeatX, options.repeatY);
  texture.anisotropy = options.anisotropy;
  return texture;
}

export function makeCheckerTexture(): CanvasTexture {
  const { canvas, ctx } = canvas2d(720, 48);
  const size = 24;
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < 30; col++) {
      ctx.fillStyle = (row + col) % 2 === 0 ? '#efede5' : '#15181b';
      ctx.fillRect(col * size, row * size, size, size);
    }
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.anisotropy = 8;
  return texture;
}

/** Trackside sponsor board: dark panel with diagonal accent stripes and bold text. */
export function makeAdTexture(text: string, bg: string, fg: string, accent: string): CanvasTexture {
  const { canvas, ctx } = canvas2d(512, 64);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 512, 64);
  // Slanted accent blocks on both ends.
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(66, 0);
  ctx.lineTo(38, 64);
  ctx.lineTo(0, 64);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(512, 0);
  ctx.lineTo(478, 0);
  ctx.lineTo(450, 64);
  ctx.lineTo(512, 64);
  ctx.closePath();
  ctx.fill();
  // Thin accent underline.
  ctx.fillRect(84, 53, 352, 4);
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 44px ${FONT}`;
  let size = 44;
  while (ctx.measureText(text).width > 360 && size > 20) {
    size -= 2;
    ctx.font = `900 ${size}px ${FONT}`;
  }
  ctx.fillText(text, 256, 29);
  // Subtle top highlight so the boards read as lit metal panels.
  const grad = ctx.createLinearGradient(0, 0, 0, 64);
  grad.addColorStop(0, 'rgba(255,255,255,0.16)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0)');
  grad.addColorStop(1, 'rgba(0,0,0,0.28)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 64);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/** Wide banner for the start gantry and the grandstand roof. */
export function makeBannerTexture(text: string, accent: string, checker = true): CanvasTexture {
  const { canvas, ctx } = canvas2d(1024, 128);
  ctx.fillStyle = '#12161a';
  ctx.fillRect(0, 0, 1024, 128);
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, 1024, 12);
  ctx.fillRect(0, 116, 1024, 12);
  if (checker) {
    const s = 16;
    for (let side = 0; side < 2; side++) {
      for (let r = 0; r < 6; r++) {
        for (let c = 0; c < 3; c++) {
          ctx.fillStyle = (r + c) % 2 === 0 ? '#efede5' : '#14171b';
          const x = side === 0 ? 14 + c * s : 1024 - 14 - (c + 1) * s;
          ctx.fillRect(x, 22 + r * s, s, s);
        }
      }
    }
  }
  ctx.fillStyle = '#f2efe6';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 74px ${FONT}`;
  ctx.fillText(text, 512, 66);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** Grandstand seats filled with a stylised crowd. Tiles along the stand length. */
export function makeCrowdTexture(): CanvasTexture {
  // Canvas x = 5 seating rows across the stand depth, canvas y = seats along the length.
  const { canvas, ctx } = canvas2d(128, 512);
  const random = mulberry32(77);
  ctx.fillStyle = '#262b31';
  ctx.fillRect(0, 0, 128, 512);
  const shirts = ['#e33b25', '#f2efe6', '#2f7fd8', '#e6b02c', '#2fa36b', '#8a5cd6', '#dfe3e8', '#1c2026', '#ff7a3c', '#54c8f0'];
  const skins = ['#e8b98f', '#c98d63', '#8d5a3b', '#f1c9a5', '#6b432c'];
  for (let row = 0; row < 5; row++) {
    const x = 14 + row * 25;
    ctx.fillStyle = row % 2 === 0 ? '#1a1f25' : '#20262d';
    ctx.fillRect(x - 11, 0, 22, 512);
    for (let i = 0; i < 34; i++) {
      if (random() < 0.1) continue; // an empty seat here and there
      const y = 8 + i * 15 + (random() - 0.5) * 3;
      const sway = (random() - 0.5) * 4;
      // Torso.
      ctx.fillStyle = shirts[Math.floor(random() * shirts.length)];
      ctx.beginPath();
      ctx.roundRect(x - 7 + sway, y - 6, 14, 10, 3);
      ctx.fill();
      // Head.
      ctx.fillStyle = skins[Math.floor(random() * skins.length)];
      ctx.beginPath();
      ctx.arc(x + sway, y - 9, 4.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

/** Pit building facade: garage doors below, glass band and sign above (5:1 canvas). */
export function makePitTexture(): CanvasTexture {
  const W = 1280;
  const { canvas, ctx } = canvas2d(W, 256);
  // Concrete body.
  ctx.fillStyle = '#4d545c';
  ctx.fillRect(0, 0, W, 256);
  ctx.fillStyle = '#3f464e';
  for (let i = 0; i < 20; i++) ctx.fillRect(i * 64, 0, 2, 256);
  // Upper floor band.
  ctx.fillStyle = '#15191e';
  ctx.fillRect(0, 0, W, 92);
  ctx.fillStyle = '#ff4a1c';
  ctx.fillRect(0, 84, W, 6);
  // Glass windows on the upper floor.
  for (let i = 0; i < 25; i++) {
    const g = ctx.createLinearGradient(0, 20, 0, 70);
    g.addColorStop(0, '#9fd0ef');
    g.addColorStop(1, '#3f6f96');
    ctx.fillStyle = g;
    ctx.fillRect(22 + i * 50, 18, 38, 54);
    ctx.strokeStyle = '#0b0e11';
    ctx.lineWidth = 3;
    ctx.strokeRect(22 + i * 50, 18, 38, 54);
  }
  // Sign.
  ctx.fillStyle = '#f2efe6';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 50px ${FONT}`;
  ctx.fillText('R E D L I N E   A P E X   R A C I N G', W / 2, 48);
  // Garage doors.
  const doors = 6;
  const doorColors = ['#e33b25', '#2f7fd8', '#e6b02c', '#2fa36b', '#8a5cd6', '#e8e6df'];
  for (let i = 0; i < doors; i++) {
    const x = 46 + i * 206;
    ctx.fillStyle = '#0c0f12';
    ctx.fillRect(x, 116, 162, 140);
    ctx.fillStyle = doorColors[i % doorColors.length];
    ctx.fillRect(x, 104, 162, 16);
    // Roller shutter slats.
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    for (let y = 126; y < 252; y += 14) ctx.fillRect(x + 6, y, 150, 3);
    // Number.
    ctx.fillStyle = '#f2efe6';
    ctx.font = `900 42px ${FONT}`;
    ctx.fillText(String(i + 1), x + 81, 190);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** Soft white disc for particle sprites. */
export function makeSoftDiscTexture(): CanvasTexture {
  const { canvas, ctx } = canvas2d(64, 64);
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

/** Soft dark ellipse for the contact shadow under each bike. */
export function makeShadowTexture(): CanvasTexture {
  const { canvas, ctx } = canvas2d(128, 128);
  const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  g.addColorStop(0, 'rgba(0,0,0,0.82)');
  g.addColorStop(0.55, 'rgba(0,0,0,0.5)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

/** Race number plate for the nose of the bike. */
export function makeNumberTexture(text: string): CanvasTexture {
  const { canvas, ctx } = canvas2d(128, 128);
  ctx.fillStyle = '#f4f1e9';
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = '#14171b';
  ctx.lineWidth = 8;
  ctx.strokeRect(6, 6, 116, 116);
  ctx.fillStyle = '#14171b';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 86px ${FONT}`;
  ctx.fillText(text, 64, 70);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/** Gravel trap texture: warm beige pebbles. */
export function makeGravelTexture(anisotropy: number): CanvasTexture {
  return makeSurfaceTexture({
    base: [186, 164, 124],
    amplitude: 24,
    seed: 21,
    repeatX: 1,
    repeatY: 1,
    anisotropy,
    speckChance: 0.35,
    speckAmount: 44,
  });
}

/** Carbon-fibre twill weave: dark grey weave for bodywork and protectors. */
export function makeCarbonTexture(): CanvasTexture {
  const size = 256;
  const { canvas, ctx } = canvas2d(size, size);
  ctx.fillStyle = '#101216';
  ctx.fillRect(0, 0, size, size);
  const cell = 16;
  const n = size / cell;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const warp = (i + j) % 4 < 2;
      const x = i * cell;
      const y = j * cell;
      const g = warp
        ? ctx.createLinearGradient(x, y, x + cell, y)
        : ctx.createLinearGradient(x, y, x, y + cell);
      g.addColorStop(0, '#15181d');
      g.addColorStop(0.45, '#3b414b');
      g.addColorStop(0.55, '#2a2f37');
      g.addColorStop(1, '#0d0f12');
      ctx.fillStyle = g;
      ctx.fillRect(x + 0.6, y + 0.6, cell - 1.2, cell - 1.2);
    }
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.repeat.set(5, 5);
  texture.anisotropy = 4;
  return texture;
}

/** Floating brake rotor: brushed steel ring with drilled cooling holes. */
export function makeBrakeDiscTexture(): CanvasTexture {
  const size = 256;
  const { canvas, ctx } = canvas2d(size, size);
  const c = size / 2;
  ctx.fillStyle = '#1b1d20';
  ctx.fillRect(0, 0, size, size);
  const outer = 126;
  const inner = 60;
  ctx.save();
  ctx.beginPath();
  ctx.arc(c, c, outer, 0, Math.PI * 2);
  ctx.arc(c, c, inner, 0, Math.PI * 2, true);
  ctx.clip();
  const grad = ctx.createRadialGradient(c - 20, c - 24, inner * 0.4, c, c, outer);
  grad.addColorStop(0, '#b9bec6');
  grad.addColorStop(0.55, '#8d939c');
  grad.addColorStop(1, '#a7adb6');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  // Concentric machining lines.
  for (let r = inner; r < outer; r += 1.6) {
    ctx.strokeStyle = `rgba(${r % 3 < 1 ? '255,255,255' : '20,22,26'},0.10)`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(c, c, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  // Drilled cooling holes in two staggered rows.
  ctx.fillStyle = '#17191c';
  for (const [rad, count, off] of [
    [78, 20, 0],
    [98, 26, 0.12],
    [114, 30, 0.2],
  ] as const) {
    for (let k = 0; k < count; k++) {
      const a = (k / count) * Math.PI * 2 + off;
      ctx.beginPath();
      ctx.arc(c + Math.cos(a) * rad, c + Math.sin(a) * rad, 3.1, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
