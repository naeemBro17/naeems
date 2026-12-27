import { describe, expect, it } from 'vitest';
import { PhotoStepError } from './imageResize';
import { PhotoUploadQueue, type PhotoChange } from './photoUploadQueue';

// Fix 155: photos upload as soon as they are picked, one at a time.

interface Pending {
  name: string;
  resolve: (value: string) => void;
  reject: (error: unknown) => void;
}

/** A queue whose uploads finish only when the test says so. */
function setup(options: { read?: (file: File) => Promise<File> } = {}) {
  const log: string[] = [];
  const running: Pending[] = [];
  const discarded: string[] = [];
  const errors: unknown[] = [];
  const busy: boolean[] = [];
  const progress: string[] = [];
  let active = 0;
  let mostAtOnce = 0;
  const queue = new PhotoUploadQueue<string>({
    read: options.read ?? (async (file) => new File([await file.arrayBuffer()], file.name, { type: file.type })),
    wait: async () => undefined,
    upload: (file) => {
      active += 1;
      mostAtOnce = Math.max(mostAtOnce, active);
      log.push(`upload ${file.name}`);
      return new Promise<string>((resolve, reject) => {
        running.push({
          name: file.name,
          resolve: (v) => {
            active -= 1;
            resolve(v);
          },
          reject: (e) => {
            active -= 1;
            reject(e);
          },
        });
      });
    },
    discard: (value) => discarded.push(value),
    onChange: (id: string, change: PhotoChange<string>) => {
      if (change.state === 'done') log.push(`done ${id}=${change.value}`);
      else if (change.state === 'failed') {
        log.push(`failed ${id}`);
        errors.push(change.error);
      }
      else if (change.state === 'uploading') log.push(`uploading ${id}`);
    },
    onBusy: (b, p) => {
      busy.push(b);
      if (p) progress.push(`${p.current}/${p.total}`);
    },
  });
  /** Lets the queue's awaits run. */
  const tick = async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  };
  /** Finishes the upload that is running now. */
  const finish = async (value?: string) => {
    await tick();
    const job = running.shift();
    if (!job) throw new Error('nothing is uploading');
    job.resolve(value ?? `url-${job.name}`);
    await tick();
  };
  const fail = async (error: unknown) => {
    await tick();
    const job = running.shift();
    if (!job) throw new Error('nothing is uploading');
    job.reject(error);
    await tick();
  };
  return { queue, log, running, discarded, errors, busy, progress, tick, finish, fail, mostAtOnce: () => mostAtOnce };
}

const photo = (name: string) => new File([`bytes of ${name}`], name, { type: 'image/jpeg' });

describe('PhotoUploadQueue', () => {
  it('uploads in the order picked, one at a time', async () => {
    const t = setup();
    t.queue.add(['a', 'b', 'c'].map((id) => ({ id, file: photo(`${id}.jpg`) })));
    expect(t.queue.busy).toBe(true);
    await t.finish();
    await t.finish();
    await t.finish();
    expect(t.log.filter((l) => l.startsWith('done'))).toEqual(['done a=url-a.jpg', 'done b=url-b.jpg', 'done c=url-c.jpg']);
    expect(t.mostAtOnce()).toBe(1);
    expect(t.progress).toEqual(['1/3', '2/3', '3/3']);
    expect(t.queue.busy).toBe(false);
    expect(t.busy[t.busy.length - 1]).toBe(false);
  });

  it('a second batch picked while the first runs waits its turn (still one at a time)', async () => {
    const t = setup();
    t.queue.add([{ id: 'a', file: photo('a.jpg') }, { id: 'b', file: photo('b.jpg') }]);
    await t.tick();
    t.queue.add([{ id: 'c', file: photo('c.jpg') }]);
    await t.finish();
    await t.finish();
    await t.finish();
    expect(t.log.filter((l) => l.startsWith('upload '))).toEqual(['upload a.jpg', 'upload b.jpg', 'upload c.jpg']);
    expect(t.mostAtOnce()).toBe(1);
    expect(t.progress).toEqual(['1/2', '2/3', '3/3']);
  });

  it('reads every picked file at once, before its turn to upload', async () => {
    const read: string[] = [];
    const t = setup({
      read: async (file) => {
        read.push(file.name);
        return file;
      },
    });
    t.queue.add(['a', 'b', 'c'].map((id) => ({ id, file: photo(`${id}.jpg`) })));
    await t.tick();
    expect(read).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
    expect(t.running.map((r) => r.name)).toEqual(['a.jpg']);
  });

  it('a file that cannot be read is tried once more, then fails with "read"; the others go on', async () => {
    const tries: Record<string, number> = {};
    const t = setup({
      read: async (file) => {
        tries[file.name] = (tries[file.name] ?? 0) + 1;
        if (file.name === 'bad.jpg') throw new DOMException('A requested file could not be read', 'NotReadableError');
        if (file.name === 'flaky.jpg' && tries[file.name] === 1) throw new Error('busy');
        return file;
      },
    });
    t.queue.add(['bad', 'flaky', 'ok'].map((id) => ({ id, file: photo(`${id}.jpg`) })));
    await t.finish();
    await t.finish();
    expect(tries).toEqual({ 'bad.jpg': 2, 'flaky.jpg': 2, 'ok.jpg': 1 });
    expect(t.log).toContain('failed bad');
    expect(t.log).toContain('done flaky=url-flaky.jpg');
    expect(t.log).toContain('done ok=url-ok.jpg');
    expect(t.errors[0]).toBeInstanceOf(PhotoStepError);
    expect((t.errors[0] as PhotoStepError).kind).toBe('read');
  });

  it('a photo that cannot be opened is tried once more before it fails', async () => {
    const t = setup();
    t.queue.add([{ id: 'a', file: photo('a.jpg') }]);
    await t.fail(new PhotoStepError('Reading the photo failed', 'decode'));
    expect(t.log).not.toContain('failed a');
    await t.fail(new PhotoStepError('Reading the photo failed', 'decode'));
    expect(t.log).toContain('failed a');
    expect(t.log.filter((l) => l === 'upload a.jpg')).toHaveLength(2);
  });

  it('a network failure is not tried again here (the upload itself already retries)', async () => {
    const t = setup();
    t.queue.add([{ id: 'a', file: photo('a.jpg') }, { id: 'b', file: photo('b.jpg') }]);
    await t.fail(new Error('Failed to fetch'));
    expect(t.log).toContain('failed a');
    await t.finish();
    expect(t.log).toContain('done b=url-b.jpg');
  });

  it('Try again puts a failed photo back in line', async () => {
    const t = setup();
    t.queue.add([{ id: 'a', file: photo('a.jpg') }]);
    await t.fail(new Error('Failed to fetch'));
    t.queue.retry('a');
    expect(t.queue.busy).toBe(true);
    await t.finish('second');
    expect(t.log).toContain('done a=second');
  });

  it('removing a photo that is uploading: it never comes back, its files are deleted', async () => {
    const t = setup();
    t.queue.add([{ id: 'a', file: photo('a.jpg') }, { id: 'b', file: photo('b.jpg') }]);
    await t.tick();
    t.queue.remove('a');
    await t.finish('url-a');
    expect(t.log).not.toContain('done a=url-a');
    expect(t.discarded).toEqual(['url-a']);
    await t.finish();
    expect(t.log).toContain('done b=url-b.jpg');
  });

  it('removing a waiting photo skips it', async () => {
    const t = setup();
    t.queue.add(['a', 'b', 'c'].map((id) => ({ id, file: photo(`${id}.jpg`) })));
    t.queue.remove('b');
    await t.finish();
    await t.finish();
    expect(t.log.filter((l) => l.startsWith('upload '))).toEqual(['upload a.jpg', 'upload c.jpg']);
    expect(t.queue.busy).toBe(false);
  });

  it('Save waits: whenIdle resolves only after the last photo is done', async () => {
    const t = setup();
    // Nothing going: Save goes at once.
    expect(t.queue.busy).toBe(false);
    await t.queue.whenIdle();
    t.queue.add([{ id: 'a', file: photo('a.jpg') }, { id: 'b', file: photo('b.jpg') }]);
    let saved = false;
    void t.queue.whenIdle().then(() => {
      saved = true;
    });
    await t.finish();
    expect(saved).toBe(false);
    await t.finish();
    expect(saved).toBe(true);
  });

  it('closing the form stops the line; what was uploading is deleted', async () => {
    const t = setup();
    t.queue.add([{ id: 'a', file: photo('a.jpg') }, { id: 'b', file: photo('b.jpg') }]);
    await t.tick();
    t.queue.stop();
    await t.finish('url-a');
    expect(t.discarded).toEqual(['url-a']);
    expect(t.log.filter((l) => l.startsWith('upload '))).toEqual(['upload a.jpg']);
    t.queue.add([{ id: 'c', file: photo('c.jpg') }]);
    expect(t.queue.busy).toBe(false);
    t.queue.start();
    t.queue.add([{ id: 'd', file: photo('d.jpg') }]);
    await t.finish();
    expect(t.log).toContain('done d=url-d.jpg');
  });
});
