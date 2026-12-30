import { PhotoStepError } from './imageResize';

/**
 * Fix 155: photos start uploading the moment they are picked (Add and Edit
 * product), one at a time, while Naeem types the name and price.
 *
 * Each picked file's bytes are read into memory at once, one file after the
 * other: an Android phone may close the site's access to picked photos a
 * little later, and the form used to read them only at Save ("This device
 * could not open the photo" on every tile). Only the small compressed
 * files are held; one photo at a time is opened and made smaller. A read
 * or open that fails is tried once more after a short pause. A photo
 * removed while it uploads never comes back: its files are handed to
 * `discard` to be deleted.
 *
 * Fix 156: after a photo is in memory its tile gets a small preview
 * (`preview`, 240 px), never the full-size picture. Previews and the
 * upload's "open the photo and make it smaller" step take turns through one
 * lock (`heavy`), in the order picked: two heavy image steps never run at
 * the same time. Each preview URL is revoked when its photo is removed,
 * when the form closes, and when its upload is done (the uploaded small
 * copy takes over).
 */

export type PhotoChange<R> =
  | { state: 'read'; file: File }
  /** The tile's small preview, or null when it could not be made. */
  | { state: 'preview'; url: string | null }
  | { state: 'uploading' }
  | { state: 'done'; value: R }
  | { state: 'failed'; error: unknown };

/** Runs one heavy image step at a time (they wait their turn in order). */
export type HeavyStep = <T>(work: () => Promise<T>) => Promise<T>;

export interface PhotoQueueHooks<R> {
  /** Makes the photo smaller and stores it (uploadProductPhoto). Its
   *  opening / resizing step goes through `heavy`. */
  upload: (file: File, heavy: HeavyStep, onShare: (share: number) => void) => Promise<R>;
  /** Deletes what an upload stored when nobody wants it any more. */
  discard: (value: R) => void;
  onChange: (id: string, change: PhotoChange<R>) => void;
  /** Fix 167: how much of a photo has gone up (0 to 1). */
  onShare?: (id: string, share: number) => void;
  /** Whether photos are still going, and "photo 3 of 9" of this run. */
  onBusy?: (busy: boolean, progress: { current: number; total: number } | null) => void;
  /** Reads a picked file into memory (default: its bytes in a new File). */
  read?: (file: File) => Promise<File>;
  wait?: (ms: number) => Promise<void>;
  /** Makes a photo's small tile preview, as an object URL (makeSmallPreview). */
  preview?: (file: File) => Promise<string>;
  /** Frees a preview URL (default URL.revokeObjectURL). */
  revoke?: (url: string) => void;
}

/** The pause before a second try at reading or opening a photo. */
export const PHOTO_RETRY_PAUSE_MS = 800;

type ReadResult = { ok: true; file: File } | { ok: false; error: unknown };

interface Job {
  file: File;
  bytes: Promise<ReadResult>;
}

export async function readIntoMemory(file: File): Promise<File> {
  const bytes = await file.arrayBuffer();
  return new File([bytes], file.name, { type: file.type, lastModified: file.lastModified });
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A photo that could not be opened or made smaller is worth one more try. */
function isWorthAnotherTry(error: unknown): boolean {
  return error instanceof PhotoStepError && (error.kind === 'decode' || error.kind === 'memory');
}

export class PhotoUploadQueue<R> {
  private readonly hooks: PhotoQueueHooks<R>;
  private readonly jobs = new Map<string, Job>();
  private order: string[] = [];
  private readonly removed = new Set<string>();
  private readChain: Promise<unknown> = Promise.resolve();
  private heavyChain: Promise<unknown> = Promise.resolve();
  private readonly previews = new Map<string, string>();
  private running = false;
  private stopped = false;
  private total = 0;
  private current = 0;
  private idleWaiters: (() => void)[] = [];

  constructor(hooks: PhotoQueueHooks<R>) {
    this.hooks = hooks;
  }

  /** One heavy image step at a time, in the order asked (previews and the
   *  upload's resizing share it). A failed step never blocks the next. */
  readonly heavy: HeavyStep = <T,>(work: () => Promise<T>): Promise<T> => {
    const run = this.heavyChain.then(() => work());
    this.heavyChain = run.catch(() => undefined);
    return run;
  };

  /** Photos still waiting or uploading. */
  get busy(): boolean {
    return this.running || this.order.length > 0;
  }

  /** Picked photos, in the order picked; they go after any already waiting. */
  add(items: readonly { id: string; file: File }[]): void {
    if (this.stopped) return;
    for (const item of items) {
      const job: Job = { file: item.file, bytes: this.readSoon(item.id, item.file) };
      this.jobs.set(item.id, job);
      this.order.push(item.id);
      this.total += 1;
    }
    void this.pump();
  }

  /** Try again: the photo goes to the end of the line. */
  retry(id: string): void {
    const job = this.jobs.get(id);
    if (!job || this.stopped || this.order.includes(id)) return;
    job.bytes = job.bytes.then((read) => (read.ok ? read : this.readSoon(id, job.file)));
    this.order.push(id);
    this.total += 1;
    void this.pump();
  }

  /** The photo was removed: it is never uploaded or shown again. */
  remove(id: string): void {
    this.removed.add(id);
    this.order = this.order.filter((x) => x !== id);
    this.jobs.delete(id);
    this.dropPreview(id);
  }

  /** The form was closed: nothing more is uploaded; what is still running is deleted when it ends. */
  stop(): void {
    this.stopped = true;
    for (const id of this.jobs.keys()) this.removed.add(id);
    this.order = [];
    this.jobs.clear();
    for (const id of [...this.previews.keys()]) this.dropPreview(id);
  }

  /** The form opened again (React may mount a form twice in development). */
  start(): void {
    this.stopped = false;
  }

  /** Resolves when no photo is waiting or uploading. */
  whenIdle(): Promise<void> {
    if (!this.busy) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private readSoon(id: string, file: File): Promise<ReadResult> {
    const read = this.hooks.read ?? readIntoMemory;
    const wait = this.hooks.wait ?? sleep;
    const attempt = async (): Promise<ReadResult> => {
      try {
        return { ok: true, file: await read(file) };
      } catch {
        await wait(PHOTO_RETRY_PAUSE_MS);
        try {
          return { ok: true, file: await read(file) };
        } catch (error: unknown) {
          const reason = error instanceof Error ? error.message : String(error);
          return { ok: false, error: new PhotoStepError(`Reading the picked file failed: ${reason}`, 'read') };
        }
      }
    };
    const result = this.readChain.then(attempt).then((answer) => {
      const job = this.jobs.get(id);
      if (answer.ok && job && !this.removed.has(id)) {
        // The original file is let go; the copy in memory is used from now on.
        job.file = answer.file;
        this.hooks.onChange(id, { state: 'read', file: answer.file });
        this.previewSoon(id, answer.file);
      }
      return answer;
    });
    this.readChain = result;
    return result;
  }

  private async uploadOnce(id: string, file: File): Promise<R> {
    const onShare = (share: number) => {
      if (!this.gone(id)) this.hooks.onShare?.(id, share);
    };
    onShare(0);
    try {
      return await this.hooks.upload(file, this.heavy, onShare);
    } catch (error: unknown) {
      if (!isWorthAnotherTry(error)) throw error;
      await (this.hooks.wait ?? sleep)(PHOTO_RETRY_PAUSE_MS);
      return this.hooks.upload(file, this.heavy, onShare);
    }
  }

  /** The small tile preview, made in its turn (after the photos before it). */
  private previewSoon(id: string, file: File): void {
    const make = this.hooks.preview;
    if (!make) return;
    const wanted = () => !this.gone(id) && this.jobs.has(id);
    void this.heavy(async () => {
      if (!wanted()) return;
      let url: string | null = null;
      try {
        url = await make(file);
      } catch {
        url = null;
      }
      if (url !== null && !wanted()) {
        this.freeUrl(url);
        return;
      }
      if (!wanted()) return;
      if (url !== null) {
        this.dropPreview(id);
        this.previews.set(id, url);
      }
      this.hooks.onChange(id, { state: 'preview', url });
    });
  }

  private freeUrl(url: string): void {
    (this.hooks.revoke ?? ((u: string) => URL.revokeObjectURL(u)))(url);
  }

  private dropPreview(id: string): void {
    const url = this.previews.get(id);
    if (url === undefined) return;
    this.previews.delete(id);
    this.freeUrl(url);
  }

  private gone(id: string): boolean {
    return this.stopped || this.removed.has(id);
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    while (this.order.length > 0 && !this.stopped) {
      const id = this.order.shift() as string;
      const job = this.jobs.get(id);
      if (!job || this.gone(id)) continue;
      this.current += 1;
      this.hooks.onBusy?.(true, { current: this.current, total: this.total });
      this.hooks.onChange(id, { state: 'uploading' });
      const read = await job.bytes;
      if (this.gone(id)) continue;
      if (!read.ok) {
        this.hooks.onChange(id, { state: 'failed', error: read.error });
        continue;
      }
      try {
        const value = await this.uploadOnce(id, read.file);
        if (this.gone(id)) {
          this.hooks.discard(value);
          continue;
        }
        this.jobs.delete(id);
        this.hooks.onChange(id, { state: 'done', value });
        // The uploaded small copy takes over the tile.
        this.dropPreview(id);
      } catch (error: unknown) {
        if (!this.gone(id)) this.hooks.onChange(id, { state: 'failed', error });
      }
    }
    this.running = false;
    this.total = 0;
    this.current = 0;
    this.hooks.onBusy?.(false, null);
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }
}
