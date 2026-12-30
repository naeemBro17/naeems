import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchWithShare, withUploadShare } from './uploadProgress';
import { forgetPhotoShare, setPhotoShare, watchPhotoShare } from './photoShare';
import { isRetryableUploadError } from './uploadError';

const URL_LARGE = 'https://x.supabase.co/storage/v1/object/product-images/products/a.webp';

class FakeXhr {
  static last: FakeXhr;
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 200;
  statusText = 'OK';
  responseText = '{"Key":"a"}';
  headers: Record<string, string> = {};
  opened: string[] = [];
  body: unknown = null;
  constructor() {
    FakeXhr.last = this;
  }
  open(method: string, url: string) {
    this.opened = [method, url];
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  getResponseHeader() {
    return 'application/json';
  }
  abort() {
    this.onabort?.();
  }
  send(body: unknown) {
    this.body = body;
  }
}

const init = (): RequestInit => ({ method: 'POST', headers: { apikey: 'k', 'x-upsert': 'false' }, body: new FormData() });
let plainFetch: ReturnType<typeof vi.fn<typeof fetch>>;

beforeEach(() => {
  plainFetch = vi.fn<typeof fetch>(async () => new Response('plain'));
  vi.stubGlobal('fetch', plainFetch);
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
});
afterEach(() => vi.unstubAllGlobals());

describe('Fix 167: the real share of an upload', () => {
  it('sends a watched file with the same address, headers and body, and reports its share', async () => {
    const seen: number[] = [];
    const options = init();
    const answer = await withUploadShare('products/a.webp', (s) => seen.push(s), async () => {
      const run = fetchWithShare(URL_LARGE, options);
      const xhr = FakeXhr.last;
      xhr.upload.onprogress?.({ lengthComputable: true, loaded: 25, total: 100 });
      xhr.upload.onprogress?.({ lengthComputable: false, loaded: 30, total: 0 });
      xhr.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 100 });
      xhr.onload?.();
      return run;
    });
    expect(FakeXhr.last.opened).toEqual(['POST', URL_LARGE]);
    expect(FakeXhr.last.headers).toEqual({ apikey: 'k', 'x-upsert': 'false' });
    expect(FakeXhr.last.body).toBe(options.body);
    expect(seen).toEqual([0.25, 1]);
    expect(await answer.json()).toEqual({ Key: 'a' });
    expect(plainFetch).not.toHaveBeenCalled();
  });

  it('a dropped connection gives the error that is tried again', async () => {
    const run = withUploadShare('products/a.webp', () => undefined, () => {
      const sent = fetchWithShare(URL_LARGE, init());
      FakeXhr.last.onerror?.();
      return sent;
    });
    const error: unknown = await run.catch((e: unknown) => e);
    expect(isRetryableUploadError(error)).toBe(true);
  });

  it('everything nobody watches goes through plain fetch', async () => {
    await fetchWithShare(URL_LARGE, init());
    await withUploadShare('products/a.webp', () => undefined, async () => {
      await fetchWithShare('https://x.supabase.co/rest/v1/products?select=*');
      await fetchWithShare('https://x.supabase.co/storage/v1/object/product-images/products/card/a.webp', init());
    });
    await withUploadShare('products/a.webp', undefined, async () => {
      await fetchWithShare(URL_LARGE, init());
    });
    await fetchWithShare(URL_LARGE, init());
    expect(plainFetch).toHaveBeenCalledTimes(5);
  });

  it('a tile hears the share now and at every change, until it stops', () => {
    const seen: number[] = [];
    setPhotoShare('p1', 0.4);
    const stop = watchPhotoShare('p1', (s) => seen.push(s));
    setPhotoShare('p1', 0.6);
    setPhotoShare('p2', 0.9);
    stop();
    setPhotoShare('p1', 0.8);
    forgetPhotoShare('p1');
    watchPhotoShare('p1', (s) => seen.push(s))();
    expect(seen).toEqual([0.4, 0.6, 0]);
  });
});
