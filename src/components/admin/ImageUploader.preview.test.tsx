import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FormImage } from '../../types';
import { ImageUploader } from './ImageUploader';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Fix 156: a photo that is not uploaded yet shows its small preview, or a
// plain neutral block with its state; never the full-size file.

let container: HTMLDivElement;
let root: Root;
let objectUrl: ReturnType<typeof vi.fn<(obj: Blob | MediaSource) => string>>;
const realCreate = URL.createObjectURL;

function render(images: FormImage[]) {
  act(() =>
    root.render(
      <ImageUploader layout="tiles" images={images} onAddFiles={() => undefined} onRemove={() => undefined} onReorder={() => undefined} isUploading={false} uploadError={null} />
    )
  );
}

const pending = (over: Partial<FormImage> = {}): FormImage => ({
  id: 'new-1',
  url: null,
  file: new File(['a very big photo'], 'big.jpg', { type: 'image/jpeg' }),
  status: 'waiting',
  error: null,
  ...over,
});

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  objectUrl = vi.fn<(obj: Blob | MediaSource) => string>(() => 'blob:full-size');
  URL.createObjectURL = objectUrl;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  URL.createObjectURL = realCreate;
});

describe('Fix 156: the tile of a photo not uploaded yet', () => {
  it('before its preview is ready: the neutral block and "Waiting", no picture', () => {
    render([pending()]);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[data-testid="image-uploader-placeholder"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="image-uploader-waiting"]')?.textContent).toBe('Waiting');
    expect(objectUrl).not.toHaveBeenCalled();
  });

  it('when the preview could not be made: still the neutral block with the state, never the full file', () => {
    render([pending({ status: 'uploading', previewUrl: null })]);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[data-testid="image-uploader-uploading"]')?.textContent).toContain('Adding');
    // No "retry" button on a new photo's block: there is nothing to reload.
    expect(container.querySelector('.image-uploader__retry')).toBeNull();
    expect(objectUrl).not.toHaveBeenCalled();
  });

  it('with a preview: shows only the small preview', () => {
    render([pending({ previewUrl: 'blob:small-240' })]);
    const img = container.querySelector('img');
    expect(img?.getAttribute('src')).toBe('blob:small-240');
    expect(objectUrl).not.toHaveBeenCalled();
  });

  it('once uploaded: the stored small copy takes over', () => {
    render([pending({ previewUrl: 'blob:small-240' })]);
    render([pending({ file: null, url: 'https://x/products/a.webp', thumbUrl: 'https://x/products/card/a.webp', previewUrl: null, status: 'done' })]);
    expect(container.querySelector('img')?.getAttribute('src')).toBe('https://x/products/card/a.webp');
  });
});
