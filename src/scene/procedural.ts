import { CanvasTexture, ClampToEdgeWrapping, RepeatWrapping, SRGBColorSpace } from 'three';
import { mulberry32 } from '../game/random.ts';

export { mulberry32 };

const clampByte = (value: number): number => Math.max(0, Math.min(255, Math.round(value)));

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
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas not available');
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
  const canvas = document.createElement('canvas');
  canvas.width = 720;
  canvas.height = 48;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas not available');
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
