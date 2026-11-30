import { describe, expect, it, vi } from 'vitest';
import {
  IMAGE_ACCEPT,
  PhotoStepError,
  decodeImage,
  isAcceptedImageType,
  isHeicFile,
  withImageType,
  type DecodedImage,
  type ImageDecoder,
} from './imageResize';
import { describeUploadError } from './uploadError';
import { PhotosFailedError, photosFailedMessage, runOneAtATime, type QueueStep } from './photoQueue';
import { orderDateProblem, orderDateText, orderDhakaDate, ownerUseSummary } from './ownerUse';
import { pnlLines } from './reports/sheets';
import type { ProfitLossReport } from './reports/types';

function decoded(width = 10, height = 10): DecodedImage {
  return { source: {} as CanvasImageSource, width, height, release: vi.fn() };
}

describe('Fix 72.9 Part D: opening a photo — createImageBitmap first, then <img>', () => {
  it('createImageBitmap works: the <img> is never tried', async () => {
    const order: string[] = [];
    const bitmap: ImageDecoder = async () => {
      order.push('bitmap');
      return decoded(1200, 800);
    };
    const element: ImageDecoder = async () => {
      order.push('img');
      return decoded();
    };
    const out = await decodeImage(new Blob(['x'], { type: 'image/avif' }), [bitmap, element]);
    expect(order).toEqual(['bitmap']);
    expect(out.width).toBe(1200);
  });

  it('createImageBitmap fails: the <img> opens it', async () => {
    const order: string[] = [];
    const bitmap: ImageDecoder = async () => {
      order.push('bitmap');
      throw new Error('InvalidStateError');
    };
    const element: ImageDecoder = async () => {
      order.push('img');
      return decoded(640, 480);
    };
    const out = await decodeImage(new Blob(['x'], { type: 'image/avif' }), [bitmap, element]);
    expect(order).toEqual(['bitmap', 'img']);
    expect(out.height).toBe(480);
  });

  it('both fail: the photo is marked failed with a short reason', async () => {
    const fail: ImageDecoder = async () => {
      throw new Error('could not open');
    };
    const error = await decodeImage(new File(['x'], 'broken.jpg', { type: 'image/jpeg' }), [fail, fail]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PhotoStepError);
    expect((error as PhotoStepError).kind).toBe('decode');
    expect(describeUploadError(error)).toBe('This device could not open the photo.');
  });

  it('an iPhone HEIC photo the browser cannot open says so for that photo', async () => {
    const fail: ImageDecoder = async () => {
      throw new Error('could not open');
    };
    const heic = new File(['x'], 'IMG_0042.HEIC', { type: '' });
    expect(isHeicFile(heic)).toBe(true);
    const error = await decodeImage(heic, [fail, fail]).catch((e: unknown) => e);
    expect((error as PhotoStepError).kind).toBe('heic');
    expect(describeUploadError(error)).toBe('This photo is in iPhone HEIC format. Open it and share it as JPG, then add it again.');
  });

  it('AVIF, GIF and HEIC are let in; the picker offers them', () => {
    expect(isAcceptedImageType(new File(['x'], '71O25-v0y0L._AC_SL1500_.avif', { type: 'image/avif' }))).toBe(true);
    expect(isAcceptedImageType(new File(['x'], 'photo.avif', { type: '' }))).toBe(true);
    expect(isAcceptedImageType(new File(['x'], 'anim.gif', { type: 'image/gif' }))).toBe(true);
    expect(isAcceptedImageType(new File(['x'], 'IMG_1.heic', { type: 'image/heic' }))).toBe(true);
    expect(isAcceptedImageType(new File(['x'], 'doc.pdf', { type: 'application/pdf' }))).toBe(false);
    expect(withImageType(new File(['x'], 'photo.AVIF', { type: '' })).type).toBe('image/avif');
    expect(IMAGE_ACCEPT).toContain('image/avif');
    expect(IMAGE_ACCEPT).toContain('.avif');
  });
});

describe('Fix 72.9 Part D: many photos go up one at a time', () => {
  it('never two at once, in order, and a failed one does not stop the others', async () => {
    let running = 0;
    let most = 0;
    const steps: string[] = [];
    const results = await runOneAtATime(
      ['a', 'b', 'c', 'd'],
      async (item) => {
        running += 1;
        most = Math.max(most, running);
        await new Promise((r) => setTimeout(r, 2));
        running -= 1;
        if (item === 'b') throw new PhotoStepError('Reading the photo failed', 'decode');
        return item.toUpperCase();
      },
      (step: QueueStep<string>) => steps.push(`${step.index}:${step.state}`)
    );
    expect(most).toBe(1);
    expect(results.map((r) => (r.ok ? r.value : 'failed'))).toEqual(['A', 'failed', 'C', 'D']);
    expect(steps).toEqual(['0:start', '0:done', '1:start', '1:failed', '2:start', '2:done', '3:start', '3:done']);
  });

  it('the message under the photos', () => {
    expect(photosFailedMessage(1)).toBe('1 photo could not be added. Tap it to try again.');
    expect(photosFailedMessage(2)).toBe('2 photos could not be added. Tap each one to try again.');
    expect(new PhotosFailedError(1).message).toBe('1 photo could not be added. Tap it to try again.');
  });
});

describe('Fix 72.9 Part A: the order date', () => {
  it('no future date; today and earlier are fine (the database checks locked months)', () => {
    expect(orderDateProblem('2026-12-02', '2026-12-01')).toBe("The date can't be in the future.");
    expect(orderDateProblem('2026-12-01', '2026-12-01')).toBeNull();
    expect(orderDateProblem('2026-11-20', '2026-12-01')).toBeNull();
    expect(orderDateProblem('', '2026-12-01')).toBe('Pick the date.');
  });

  it('an order saved at 12:00 noon Dhaka keeps its day', () => {
    // 20 Nov 2026 12:00 in Dhaka is 06:00 UTC.
    expect(orderDhakaDate('2026-11-20T06:00:00+00:00')).toBe('2026-11-20');
    // Late evening in Dhaka is still the same day.
    expect(orderDhakaDate('2026-11-20T17:59:00+00:00')).toBe('2026-11-20');
    expect(orderDateText('2026-11-20')).toBe('20 Nov 2026');
  });
});

describe('Fix 72.9 Part B: Taken for myself', () => {
  it('the summary before saving', () => {
    expect(ownerUseSummary('৳1,245')).toBe('Total at cost: ৳1,245. Stock goes down. Cash does not change.');
  });

  function report(ownerUse: number | undefined): ProfitLossReport {
    const parts = {
      sales: 0,
      cost: 0,
      gross_profit: 0,
      delivery: 0,
      courier: 0,
      expenses: 0,
      write_offs: 1500,
      owner_use: ownerUse,
      cost_adjustments: 0,
      net_profit: -1500,
      profit_share: 0,
      your_profit: -1500,
      withdrawals: 0,
      left_in_business: -1500,
    };
    return { from: '2026-12-01', to: '2026-12-31', parts, months: [], expenses_by_category: [] } as unknown as ProfitLossReport;
  }

  it('Reports: "Owner use (products)" on its own line, counted once (the two lines add up to the write-offs)', () => {
    const r = report(1245);
    const lines = pnlLines(r);
    const value = (key: string) => lines.find((l) => l.key === key)?.value(r.parts, new Map()) ?? null;
    expect(value('owner_use')).toBe(-1245);
    expect(value('write_offs')).toBe(-255);
    expect(lines.findIndex((l) => l.key === 'owner_use')).toBeLessThan(lines.findIndex((l) => l.key === 'write_offs'));
  });

  it('Reports: no owner use (or before the SQL is run): no extra line, write-offs as before', () => {
    for (const r of [report(0), report(undefined)]) {
      const lines = pnlLines(r);
      expect(lines.some((l) => l.key === 'owner_use')).toBe(false);
      expect(lines.find((l) => l.key === 'write_offs')?.value(r.parts, new Map())).toBe(-1500);
    }
  });
});
