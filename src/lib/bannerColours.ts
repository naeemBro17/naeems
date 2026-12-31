import { downloadForCopy } from './productImages';
import { DEFAULT_COLOUR } from './bannerSlides';

/**
 * Fix 174: the colours offered behind a banner's words, taken from its own
 * photo and made dark enough for white letters (contrast 5.5 or more). The
 * first is what the photo has most of along the side that meets the words.
 */
export const MAX_COLOURS = 5;
const MIN_CONTRAST = 5.5;
const SIZE = 48;

function toHsl(r: number, g: number, b: number): [number, number, number] {
  const [x, y, z] = [r / 255, g / 255, b / 255];
  const max = Math.max(x, y, z);
  const min = Math.min(x, y, z);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === x ? ((y - z) / d + 6) % 6 : max === y ? (z - x) / d + 2 : (x - y) / d + 4;
  return [h * 60, s, l];
}

function toRgb(h: number, s: number, l: number): [number, number, number] {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

const hex = (rgb: readonly number[]): string => `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;

/** Contrast of white letters on a colour (WCAG). */
export function whiteContrast(colour: string): number {
  const channel = (i: number) => {
    const v = parseInt(colour.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 1.05 / (0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2) + 0.05);
}

/** The same colour, only as dark as white letters need. */
function darkEnough(h: number, s: number): string {
  for (let l = 0.42; l > 0.08; l -= 0.01) {
    const colour = hex(toRgb(h, s, l));
    if (whiteContrast(colour) >= MIN_CONTRAST) return colour;
  }
  return DEFAULT_COLOUR;
}

/** `pixels`: RGBA rows; `edge`: the photo's side that meets the words. */
export function coloursFromPixels(pixels: ArrayLike<number>, width: number, height: number, edge: 'left' | 'right'): string[] {
  const bins = Array.from({ length: 18 }, () => ({ weight: 0, x: 0, y: 0, s: 0 }));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      if (pixels[i + 3] < 128) continue;
      const [h, s, l] = toHsl(pixels[i], pixels[i + 1], pixels[i + 2]);
      // Near white, near black and grey say nothing about a colour.
      if (l > 0.95 || l < 0.05 || s < 0.12) continue;
      const near = edge === 'left' ? x < width / 3 : x >= (width * 2) / 3;
      const weight = s * (near ? 3 : 1);
      const bin = bins[Math.floor(h / 20) % 18];
      const angle = (h * Math.PI) / 180;
      bin.weight += weight;
      bin.x += Math.cos(angle) * weight;
      bin.y += Math.sin(angle) * weight;
      bin.s += s * weight;
    }
  }
  const total = bins.reduce((sum, b) => sum + b.weight, 0);
  // A white or grey photo has too little colour to speak of.
  if (total < width * height * 0.01) return [DEFAULT_COLOUR];
  const picked = bins
    .filter((b) => b.weight > total * 0.04)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, MAX_COLOURS - 1)
    .map((b) => {
      const hue = ((Math.atan2(b.y, b.x) * 180) / Math.PI + 360) % 360;
      return darkEnough(hue, Math.min(0.82, Math.max(0.22, b.s / b.weight)));
    });
  return [...new Set([...picked, DEFAULT_COLOUR])];
}

/** Reads the photo (never from a cache, see downloadForCopy). */
export async function coloursFromPhoto(url: string, edge: 'left' | 'right'): Promise<string[]> {
  try {
    const blob = await downloadForCopy(url);
    if (!blob) return [DEFAULT_COLOUR];
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return [DEFAULT_COLOUR];
    ctx.drawImage(bitmap, 0, 0, SIZE, SIZE);
    bitmap.close();
    return coloursFromPixels(ctx.getImageData(0, 0, SIZE, SIZE).data, SIZE, SIZE, edge);
  } catch {
    return [DEFAULT_COLOUR];
  }
}
