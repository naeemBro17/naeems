export const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10MB
/** Batch 40: the "large" photo — the product page and its zoom. 1400 px
 *  (was 1200) so it stays sharp on a 3× phone screen; a smaller original is
 *  never enlarged. */
export const MAX_IMAGE_WIDTH = 1400;
export const WEBP_QUALITY = 0.85;

/** Small "card" size — grid cards, bento tiles, search results, cart
 *  thumbnails. A card is at most ~180 px wide on a phone, 480 px covers a
 *  2.6× screen (Batch 40: was 400 px). */
export const CARD_IMAGE_WIDTH = 480;
export const CARD_WEBP_QUALITY = 0.82;

/** Fix 72.9: AVIF (photos saved from Amazon and many shops) and GIF (its
 *  first frame) too. HEIC / HEIF (iPhone camera files) are let through to
 *  be tried: a browser that can open them makes a WebP like any photo; one
 *  that can't says so for that photo. Whatever comes in, only WebP (or JPEG
 *  on a browser that can't make WebP) reaches Storage. */
const ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif', 'image/heic', 'image/heif'];

/** The file picker's filter (the extensions help pickers that don't know
 *  the AVIF / HEIC types). */
export const IMAGE_ACCEPT = `${ACCEPTED_TYPES.join(',')},.avif,.heic,.heif`;

/** Fix 68.1: the type a photo's name stands for, or null. Some phone
 *  pickers hand over a normal JPG with an empty file type. */
const TYPE_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
};

function imageTypeFromName(name: string): string | null {
  const match = /\.([a-z0-9]+)$/i.exec(name);
  return match ? TYPE_BY_EXTENSION[match[1].toLowerCase()] ?? null : null;
}

/** A file with a type must be one of ACCEPTED_TYPES; a file with an empty
 *  type (some phone pickers) is accepted when its name ends in one of them. */
export function isAcceptedImageType(file: File): boolean {
  if (file.type === '') return imageTypeFromName(file.name) !== null;
  return ACCEPTED_TYPES.includes(file.type);
}

/** The same file with the type its name stands for, when the picker gave
 *  it none, so the browser knows how to open it. */
export function withImageType(file: File): File {
  if (file.type !== '') return file;
  const type = imageTypeFromName(file.name);
  return type ? new File([file], file.name, { type, lastModified: file.lastModified }) : file;
}

/** Fix 72.9: an iPhone camera file (HEIC / HEIF), by type or name. */
export function isHeicFile(file: Blob): boolean {
  if (/^image\/hei[cf]/i.test(file.type)) return true;
  const name = file instanceof File ? file.name : '';
  return /\.hei[cf]$/i.test(name);
}

/** Fix 68.1: which step of making a photo failed. "decode": the photo
 *  could not be opened; "memory": a canvas or its file could not be made
 *  (what a phone does when it runs out of memory). Fix 72.9: "heic": an
 *  iPhone HEIC photo this browser can't open. Fix 155: "read": the phone
 *  would not let the site read the picked file at all. */
export type PhotoStepKind = 'decode' | 'memory' | 'heic' | 'read';

export class PhotoStepError extends Error {
  kind: PhotoStepKind;

  constructor(message: string, kind: PhotoStepKind) {
    super(message);
    this.name = 'PhotoStepError';
    this.kind = kind;
  }
}

/* ---------------------------------------------------------------- decoding */

/** An opened photo, ready to draw (already turned the right way up). */
export interface DecodedImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  /** Frees the decoded pixels; call as soon as it has been drawn. */
  release: () => void;
}

export type ImageDecoder = (file: Blob) => Promise<DecodedImage>;

/** createImageBitmap: decodes off the page, and opens AVIF / WebP / GIF
 *  (first frame) wherever the browser can. */
export const decodeWithBitmap: ImageDecoder = async (file) => {
  if (typeof createImageBitmap !== 'function') throw new Error('createImageBitmap is not available.');
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  if (bitmap.width < 1 || bitmap.height < 1) {
    bitmap.close();
    throw new Error('The photo has no size.');
  }
  return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
};

/** An <img> loaded from an object URL (freed when it has loaded). */
export const decodeWithImageElement: ImageDecoder = (file) =>
  new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      if (img.naturalWidth < 1 || img.naturalHeight < 1) {
        reject(new Error('The photo has no size.'));
        return;
      }
      resolve({
        source: img,
        width: img.naturalWidth,
        height: img.naturalHeight,
        release: () => {
          img.src = '';
        },
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('The browser could not open it.'));
    };
    img.src = objectUrl;
  });

export const DEFAULT_DECODERS: readonly ImageDecoder[] = [decodeWithBitmap, decodeWithImageElement];

/**
 * Fix 72.9: opens a photo with createImageBitmap first, then through an
 * <img>; only when both fail is the photo marked failed (a HEIC file says
 * so, see PhotoStepError "heic").
 */
export async function decodeImage(file: Blob, decoders: readonly ImageDecoder[] = DEFAULT_DECODERS): Promise<DecodedImage> {
  let last: unknown = null;
  for (const decode of decoders) {
    try {
      return await decode(file);
    } catch (error: unknown) {
      last = error;
    }
  }
  const reason = last instanceof Error ? last.message : 'the browser could not open it.';
  if (isHeicFile(file)) {
    throw new PhotoStepError(`Reading the photo failed: an iPhone HEIC photo this browser can't open (${reason})`, 'heic');
  }
  throw new PhotoStepError(`Reading the photo failed: ${reason}`, 'decode');
}

/* ---------------------------------------------------------------- encoding */

function freeCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

function makeCanvas(
  width: number,
  height: number,
  step: string
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    freeCanvas(canvas);
    throw new PhotoStepError(`${step} failed: the browser could not make a ${width} x ${height} canvas.`, 'memory');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return { canvas, ctx };
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/** WebP, or JPEG at the same size for a browser that cannot make WebP (it
 *  hands back a PNG, or nothing). `type` makes a second file the same
 *  format as the first. */
async function encodePhoto(canvas: HTMLCanvasElement, quality: number, step: string, type = 'image/webp'): Promise<Blob> {
  let blob = await canvasToBlob(canvas, type, quality);
  if (type === 'image/webp' && (!blob || blob.type !== 'image/webp')) {
    blob = await canvasToBlob(canvas, 'image/jpeg', quality);
  }
  if (!blob) {
    throw new PhotoStepError(`${step} failed: the browser could not turn the picture into a file.`, 'memory');
  }
  return blob;
}

/** A box scaled down (never up) to `maxWidth` wide. */
function scaledToWidth(width: number, height: number, maxWidth: number): { width: number; height: number } {
  const scale = Math.min(1, maxWidth / width);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Shared resize core — opens `source` (decodeImage), draws it onto a
 *  canvas capped at `maxWidth` (aspect ratio preserved) and encodes it as
 *  WebP at `quality` (JPEG where WebP can't be made). Accepts any Blob, so
 *  the same code resizes a freshly chosen photo AND an existing photo
 *  re-fetched over the network (see generateCardThumb). */
async function resizeToWidth(source: Blob, maxWidth: number, quality: number): Promise<Blob> {
  const decoded = await decodeImage(source);
  const size = scaledToWidth(decoded.width, decoded.height, maxWidth);
  let canvas: HTMLCanvasElement;
  try {
    const made = makeCanvas(size.width, size.height, 'Making the photo smaller');
    canvas = made.canvas;
    made.ctx.drawImage(decoded.source, 0, 0, size.width, size.height);
  } finally {
    decoded.release();
  }
  try {
    return await encodePhoto(canvas, quality, 'Saving the photo');
  } finally {
    freeCanvas(canvas);
  }
}

/**
 * Resize an image file client-side using an HTML Canvas:
 * max 1400px wide (aspect ratio preserved), WebP format, 0.85 quality.
 */
export function resizeImage(file: Blob): Promise<Blob> {
  return resizeToWidth(file, MAX_IMAGE_WIDTH, WEBP_QUALITY);
}

/** Small-card version of the same image — max 480px wide, WebP, 0.82 quality. */
export function resizeImageCard(file: Blob): Promise<Blob> {
  return resizeToWidth(file, CARD_IMAGE_WIDTH, CARD_WEBP_QUALITY);
}

/** Batch 31 Part 8: Browse circle version — max 160px wide, WebP, 0.8 quality. */
export const CIRCLE_IMAGE_WIDTH = 160;
export function resizeImageCircle(file: Blob): Promise<Blob> {
  return resizeToWidth(file, CIRCLE_IMAGE_WIDTH, CARD_WEBP_QUALITY);
}

/** Batch 45: a lot receipt photo — longest side 1600 px first (text stays
 *  readable), smaller until it is under RECEIPT_PHOTO_MAX_BYTES. A portrait
 *  photo is limited by its height, so its width is worked out from it. */
export const RECEIPT_PHOTO_MAX_BYTES = 300 * 1024;
export const RECEIPT_PHOTO_TRIES: readonly { longest: number; quality: number }[] = [
  { longest: 1600, quality: 0.72 },
  { longest: 1600, quality: 0.6 },
  { longest: 1300, quality: 0.6 },
  { longest: 1100, quality: 0.55 },
  { longest: 900, quality: 0.5 },
];

async function imageSize(source: Blob): Promise<{ width: number; height: number }> {
  const decoded = await decodeImage(source);
  decoded.release();
  return { width: decoded.width, height: decoded.height };
}

export async function resizeReceiptPhoto(file: Blob): Promise<Blob> {
  const { width, height } = await imageSize(file);
  let last: Blob | null = null;
  for (const t of RECEIPT_PHOTO_TRIES) {
    const maxWidth = height > width ? Math.round((t.longest * width) / height) : t.longest;
    last = await resizeToWidth(file, Math.max(1, maxWidth), t.quality);
    if (last.size <= RECEIPT_PHOTO_MAX_BYTES) return last;
  }
  if (last) return last;
  throw new Error('This photo could not be made small enough.');
}

/** Batch 41: a bill photo is kept under this size (WebP). */
export const BILL_PHOTO_MAX_BYTES = 150 * 1024;

/** The sizes tried for a bill photo, largest first: readable text first,
 *  smaller until it fits. */
export const BILL_PHOTO_TRIES: readonly { width: number; quality: number }[] = [
  { width: 1200, quality: 0.7 },
  { width: 1000, quality: 0.6 },
  { width: 800, quality: 0.55 },
  { width: 640, quality: 0.5 },
  { width: 480, quality: 0.45 },
];

/** Batch 41: a bill photo as WebP under BILL_PHOTO_MAX_BYTES (the first
 *  size of BILL_PHOTO_TRIES that fits). */
export async function resizeBillPhoto(file: Blob): Promise<Blob> {
  for (const t of BILL_PHOTO_TRIES) {
    const blob = await resizeToWidth(file, t.width, t.quality);
    if (blob.size <= BILL_PHOTO_MAX_BYTES) return blob;
  }
  throw new Error('This photo could not be made small enough. Try a photo of just the bill.');
}

/** Fix 68.1: a product photo's two files, large (1400 px) and card (480 px). */
export interface ProductPhotoPair {
  large: Blob;
  card: Blob;
}

/**
 * Fix 68.1: the large (1400 px, WebP 0.85) and card (480 px, WebP 0.82)
 * files of a new product photo, made one step at a time so a phone holds as
 * little as possible: the photo is decoded once (Fix 72.9: createImageBitmap
 * first, then an <img>) and freed as soon as the large canvas is drawn, the
 * card is drawn from the large canvas (not the original), and the two files
 * are made one after the other.
 */
export async function resizeProductPhotoPair(file: Blob, decoders: readonly ImageDecoder[] = DEFAULT_DECODERS): Promise<ProductPhotoPair> {
  const decoded = await decodeImage(file, decoders);
  const size = scaledToWidth(decoded.width, decoded.height, MAX_IMAGE_WIDTH);
  let largeCanvas: HTMLCanvasElement;
  try {
    const made = makeCanvas(size.width, size.height, 'Making the large photo');
    largeCanvas = made.canvas;
    made.ctx.drawImage(decoded.source, 0, 0, size.width, size.height);
  } finally {
    decoded.release();
  }

  let large: Blob;
  let cardCanvas: HTMLCanvasElement;
  try {
    large = await encodePhoto(largeCanvas, WEBP_QUALITY, 'Saving the large photo');
    const card = scaledToWidth(size.width, size.height, CARD_IMAGE_WIDTH);
    const made = makeCanvas(card.width, card.height, 'Making the card photo');
    cardCanvas = made.canvas;
    made.ctx.drawImage(largeCanvas, 0, 0, card.width, card.height);
  } finally {
    freeCanvas(largeCanvas);
  }

  try {
    const card = await encodePhoto(cardCanvas, CARD_WEBP_QUALITY, 'Saving the card photo', large.type);
    return { large, card };
  } finally {
    freeCanvas(cardCanvas);
  }
}
