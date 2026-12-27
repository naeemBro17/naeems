import { describe, expect, it } from 'vitest';
import { makeSmallPreview, PREVIEW_QUALITY, PREVIEW_WIDTH, type PreviewBitmap, type PreviewTools } from './photoPreview';
import { PhotoUploadQueue, type PhotoChange } from './photoUploadQueue';

// Fix 156: a picked photo's tile shows a small 240 px preview, never the
// full-size file; previews are made one at a time with the uploads.

function fakeTools(options: { width?: number; decodeFails?: boolean; noBlob?: boolean } = {}) {
  const log: string[] = [];
  const tools: PreviewTools = {
    decode: async (_file, opts) => {
      log.push(`decode ${opts.resizeWidth} ${opts.resizeQuality}`);
      if (options.decodeFails) throw new Error('no resizeWidth here');
      const bitmap: PreviewBitmap = { width: options.width ?? PREVIEW_WIDTH, height: 180, close: () => log.push('close') };
      return bitmap;
    },
    canvas: () => ({
      width: 0,
      height: 0,
      draw: (bitmap) => {
        log.push(`draw ${bitmap.width}x${bitmap.height}`);
        return true;
      },
      toBlob: async (type, quality) => {
        log.push(`toBlob ${type} ${quality}`);
        return options.noBlob ? null : new Blob(['small'], { type });
      },
    }),
    objectUrl: (blob) => {
      log.push(`url ${blob.type}`);
      return 'blob:preview';
    },
  };
  return { tools, log };
}

describe('Fix 156: makeSmallPreview', () => {
  it('asks for a 240 px low-quality bitmap, closes it before encoding, and makes a JPEG at 0.7', async () => {
    const { tools, log } = fakeTools();
    const url = await makeSmallPreview(new Blob(['big photo'], { type: 'image/jpeg' }), tools);
    expect(url).toBe('blob:preview');
    expect(log).toEqual(['decode 240 low', 'draw 240x180', 'close', `toBlob image/jpeg ${PREVIEW_QUALITY}`, 'url image/jpeg']);
  });

  it('a browser without resizeWidth support: no preview (it never falls back to the full file)', async () => {
    const { tools, log } = fakeTools({ decodeFails: true });
    await expect(makeSmallPreview(new Blob(['x']), tools)).rejects.toThrow();
    expect(log.some((l) => l.startsWith('url'))).toBe(false);
  });

  it('a browser that ignores resizeWidth (full-size bitmap): refused, the bitmap is still closed', async () => {
    const { tools, log } = fakeTools({ width: 4000 });
    await expect(makeSmallPreview(new Blob(['x']), tools)).rejects.toThrow();
    expect(log).toEqual(['decode 240 low', 'close']);
  });

  it('no JPEG from the canvas: no preview URL', async () => {
    const { tools, log } = fakeTools({ noBlob: true });
    await expect(makeSmallPreview(new Blob(['x']), tools)).rejects.toThrow();
    expect(log.some((l) => l.startsWith('url'))).toBe(false);
  });
});

interface Gate {
  name: string;
  open: () => void;
  fail: () => void;
}

/** A queue whose previews and uploads finish only when the test says so. */
function setup() {
  const log: string[] = [];
  const gates: Gate[] = [];
  const revoked: string[] = [];
  const changes: { id: string; change: PhotoChange<string> }[] = [];
  let heavyNow = 0;
  let heavyMost = 0;
  const gate = (name: string) =>
    new Promise<void>((resolve, reject) => {
      gates.push({ name, open: resolve, fail: () => reject(new Error(`${name} failed`)) });
    });
  const heavyStep = async (name: string) => {
    heavyNow += 1;
    heavyMost = Math.max(heavyMost, heavyNow);
    log.push(`start ${name}`);
    try {
      await gate(name);
    } finally {
      heavyNow -= 1;
      log.push(`end ${name}`);
    }
  };
  const queue = new PhotoUploadQueue<string>({
    read: async (file) => new File([await file.arrayBuffer()], file.name, { type: file.type }),
    wait: async () => undefined,
    preview: async (file) => {
      await heavyStep(`preview ${file.name}`);
      return `blob:small-${file.name}`;
    },
    revoke: (url) => revoked.push(url),
    upload: async (file, heavy) => {
      await heavy(() => heavyStep(`resize ${file.name}`));
      log.push(`send ${file.name}`);
      return `stored-${file.name}`;
    },
    discard: () => undefined,
    onChange: (id, change) => changes.push({ id, change }),
  });
  const tick = async () => {
    for (let i = 0; i < 40; i += 1) await Promise.resolve();
  };
  /** Lets the step that is waiting finish. */
  const finish = async (name: string) => {
    await tick();
    const g = gates.find((x) => x.name === name);
    if (!g) throw new Error(`${name} is not running (running: ${gates.map((x) => x.name).join(', ')})`);
    gates.splice(gates.indexOf(g), 1);
    g.open();
    await tick();
  };
  const failStep = async (name: string) => {
    await tick();
    const g = gates.find((x) => x.name === name);
    if (!g) throw new Error(`${name} is not running`);
    gates.splice(gates.indexOf(g), 1);
    g.fail();
    await tick();
  };
  const previewOf = (id: string) => {
    const hit = [...changes].reverse().find((c) => c.id === id && c.change.state === 'preview');
    return hit && hit.change.state === 'preview' ? hit.change.url : undefined;
  };
  return { queue, log, revoked, changes, finish, failStep, tick, previewOf, running: () => gates.map((g) => g.name), heavyMost: () => heavyMost };
}

const photo = (name: string) => new File([`bytes of ${name}`], name, { type: 'image/jpeg' });

describe('Fix 156: previews in the photo queue', () => {
  it('one heavy step at a time, in the order picked; previews never run beside a resize', async () => {
    const t = setup();
    t.queue.add([
      { id: 'a', file: photo('a.jpg') },
      { id: 'b', file: photo('b.jpg') },
      { id: 'c', file: photo('c.jpg') },
    ]);
    await t.tick();
    expect(t.running()).toEqual(['preview a.jpg']);
    await t.finish('preview a.jpg');
    expect(t.running()).toEqual(['resize a.jpg']);
    await t.finish('resize a.jpg');
    await t.finish('preview b.jpg');
    await t.finish('preview c.jpg');
    await t.finish('resize b.jpg');
    await t.finish('resize c.jpg');
    expect(t.heavyMost()).toBe(1);
    expect(t.log.filter((l) => l.startsWith('start'))).toEqual([
      'start preview a.jpg',
      'start resize a.jpg',
      'start preview b.jpg',
      'start preview c.jpg',
      'start resize b.jpg',
      'start resize c.jpg',
    ]);
    // Every step ended before the next began.
    const steps = t.log.filter((l) => l.startsWith('start') || l.startsWith('end'));
    for (let i = 0; i < steps.length; i += 2) {
      expect(steps[i + 1]).toBe(steps[i].replace('start', 'end'));
    }
    expect(t.previewOf('a')).toBe('blob:small-a.jpg');
  });

  it('the preview URL is revoked when the upload is done (the uploaded small copy takes over)', async () => {
    const t = setup();
    t.queue.add([{ id: 'a', file: photo('a.jpg') }]);
    await t.finish('preview a.jpg');
    expect(t.revoked).toEqual([]);
    await t.finish('resize a.jpg');
    expect(t.changes.some((c) => c.id === 'a' && c.change.state === 'done')).toBe(true);
    expect(t.revoked).toEqual(['blob:small-a.jpg']);
  });

  it('the preview URL is revoked when the photo is removed, and a preview finished after removal is revoked at once', async () => {
    const t = setup();
    t.queue.add([
      { id: 'a', file: photo('a.jpg') },
      { id: 'b', file: photo('b.jpg') },
    ]);
    await t.finish('preview a.jpg');
    t.queue.remove('a');
    expect(t.revoked).toEqual(['blob:small-a.jpg']);
    // b's preview is running while b is removed: its URL is freed, never shown.
    await t.finish('resize a.jpg');
    await t.tick();
    expect(t.running()).toEqual(['preview b.jpg']);
    t.queue.remove('b');
    await t.finish('preview b.jpg');
    expect(t.revoked).toEqual(['blob:small-a.jpg', 'blob:small-b.jpg']);
    expect(t.previewOf('b')).toBeUndefined();
  });

  it('closing the form revokes every preview still held', async () => {
    const t = setup();
    t.queue.add([
      { id: 'a', file: photo('a.jpg') },
      { id: 'b', file: photo('b.jpg') },
    ]);
    await t.finish('preview a.jpg');
    t.queue.stop();
    expect(t.revoked).toEqual(['blob:small-a.jpg']);
    await t.finish('resize a.jpg');
    expect(t.revoked).toEqual(['blob:small-a.jpg']);
  });

  it('a preview that fails reports null (the tile keeps the neutral block), and the upload still goes on', async () => {
    const t = setup();
    t.queue.add([{ id: 'a', file: photo('a.jpg') }]);
    await t.failStep('preview a.jpg');
    expect(t.previewOf('a')).toBeNull();
    await t.finish('resize a.jpg');
    expect(t.log).toContain('send a.jpg');
    expect(t.changes.some((c) => c.id === 'a' && c.change.state === 'done')).toBe(true);
    expect(t.revoked).toEqual([]);
  });

  it('a failed resize does not block the next heavy step', async () => {
    const t = setup();
    t.queue.add([
      { id: 'a', file: photo('a.jpg') },
      { id: 'b', file: photo('b.jpg') },
    ]);
    await t.finish('preview a.jpg');
    await t.failStep('resize a.jpg');
    await t.tick();
    expect(t.running()).toEqual(['preview b.jpg']);
  });
});
