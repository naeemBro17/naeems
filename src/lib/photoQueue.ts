/**
 * Fix 72.9: many photos picked at once are made smaller and uploaded one at
 * a time (all at once ran a phone out of memory). A photo that fails does
 * not stop the others: each one's own result comes back, in order.
 */

export type QueueResult<R> = { ok: true; value: R } | { ok: false; error: unknown };

export type QueueStep<R> =
  | { index: number; state: 'start' }
  | { index: number; state: 'done'; value: R }
  | { index: number; state: 'failed'; error: unknown };

export async function runOneAtATime<T, R>(
  items: readonly T[],
  work: (item: T, index: number) => Promise<R>,
  onStep?: (step: QueueStep<R>) => void
): Promise<QueueResult<R>[]> {
  const results: QueueResult<R>[] = [];
  for (let index = 0; index < items.length; index += 1) {
    onStep?.({ index, state: 'start' });
    try {
      const value = await work(items[index], index);
      results.push({ ok: true, value });
      onStep?.({ index, state: 'done', value });
    } catch (error: unknown) {
      results.push({ ok: false, error });
      onStep?.({ index, state: 'failed', error });
    }
  }
  return results;
}

/** "1 photo could not be added. Tap it to try again." */
export function photosFailedMessage(count: number): string {
  return count === 1
    ? '1 photo could not be added. Tap it to try again.'
    : `${count} photos could not be added. Tap each one to try again.`;
}

/** Thrown by a Save that stopped because some photos could not be added
 *  (each one is shown on its own tile). */
export class PhotosFailedError extends Error {
  count: number;

  constructor(count: number) {
    super(photosFailedMessage(count));
    this.name = 'PhotosFailedError';
    this.count = count;
  }
}
