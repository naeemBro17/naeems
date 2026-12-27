/**
 * Fix 156: the tile of a photo that is not uploaded yet shows a small copy
 * (240 px wide), never the full-size picture from the phone: nine big
 * photos shown at full size used a lot of memory on a mid-range Android
 * phone. The upload queue makes these one at a time (photoUploadQueue.ts).
 */

/** Width of a picked photo's tile copy, in pixels. */
export const PREVIEW_WIDTH = 240;
/** JPEG quality of the tile copy. */
export const PREVIEW_QUALITY = 0.7;

export interface PreviewBitmap {
  width: number;
  height: number;
  close: () => void;
}

export interface PreviewCanvas {
  width: number;
  height: number;
  /** Draws the bitmap at the top-left corner; false when there is no 2D context. */
  draw: (bitmap: PreviewBitmap) => boolean;
  toBlob: (type: string, quality: number) => Promise<Blob | null>;
}

/** The browser calls the preview needs (swapped for fakes in the tests). */
export interface PreviewTools {
  decode: (file: Blob, options: { resizeWidth: number; resizeQuality: 'low' }) => Promise<PreviewBitmap>;
  canvas: () => PreviewCanvas;
  objectUrl: (blob: Blob) => string;
}

function browserCanvas(): PreviewCanvas {
  const el = document.createElement('canvas');
  return {
    get width() {
      return el.width;
    },
    set width(value: number) {
      el.width = value;
    },
    get height() {
      return el.height;
    },
    set height(value: number) {
      el.height = value;
    },
    draw: (bitmap) => {
      const ctx = el.getContext('2d');
      if (!ctx) return false;
      ctx.drawImage(bitmap as unknown as ImageBitmap, 0, 0);
      return true;
    },
    toBlob: (type, quality) => new Promise((resolve) => el.toBlob(resolve, type, quality)),
  };
}

export const browserPreviewTools: PreviewTools = {
  decode: (file, options) => {
    if (typeof createImageBitmap !== 'function') {
      return Promise.reject(new Error('This browser cannot make a small preview.'));
    }
    return createImageBitmap(file, options);
  },
  canvas: browserCanvas,
  objectUrl: (blob) => URL.createObjectURL(blob),
};

/**
 * A 240 px wide JPEG copy of a picked photo, as an object URL (the caller
 * revokes it). Throws when the browser cannot make one: it never falls back
 * to the full-size file, and a browser that ignores `resizeWidth` (the
 * bitmap comes back at full size) is refused too.
 */
export async function makeSmallPreview(file: Blob, tools: PreviewTools = browserPreviewTools): Promise<string> {
  const bitmap = await tools.decode(file, { resizeWidth: PREVIEW_WIDTH, resizeQuality: 'low' });
  const canvas = tools.canvas();
  let drawn = false;
  try {
    if (bitmap.width !== PREVIEW_WIDTH || bitmap.height < 1) {
      throw new Error('This browser cannot make a small preview.');
    }
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    drawn = canvas.draw(bitmap);
  } finally {
    bitmap.close();
  }
  try {
    if (!drawn) throw new Error('This browser cannot draw the preview.');
    const blob = await canvas.toBlob('image/jpeg', PREVIEW_QUALITY);
    if (!blob || blob.size < 1) throw new Error('The preview could not be made.');
    return tools.objectUrl(blob);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
