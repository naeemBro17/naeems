import { describe, expect, it } from 'vitest';
import type { BannerShop } from './bannerSlides';
import { clockOf, dailyWords, dayAndMinute, isSleepingTime, nextLineId, quarterHours, sendAtIso, targetUrl, whenWords, type DailyLine } from './pushOwn';

const shop = {
  products: [],
  brands: [{ id: 'b1', name: 'Aveeno', slug: 'aveeno' }],
  categories: [{ id: 'c1', name: 'Sunscreen', slug: 'sunscreen' }],
  campaigns: [],
  variantsFor: () => [],
} as unknown as BannerShop;

describe('Fix 181: own messages and the sunscreen reminder', () => {
  it('puts times into words', () => {
    expect([0, 540, 720, 1110].map(clockOf)).toEqual(['12:00 am', '9:00 am', '12:00 pm', '6:30 pm']);
    expect([540, 555, 780, 1110].map(dailyWords)).toEqual(['Every morning at 9', 'Every morning at 9:15', 'Every afternoon at 1', 'Every evening at 6:30']);
    expect(quarterHours(360, 420)).toEqual([360, 375, 390, 405, 420]);
  });

  it('a picked time is Bangladesh time, there and back', () => {
    const iso = sendAtIso('2027-01-08', 19 * 60);
    expect(iso).toBe('2027-01-08T13:00:00.000Z');
    expect(dayAndMinute(iso)).toEqual({ day: '2027-01-08', minute: 1140 });
    expect(whenWords(iso)).toBe('Fri 8 Jan, 7:00 pm');
    // Just after midnight in Dhaka is still the day before in London.
    expect(dayAndMinute(sendAtIso('2027-01-08', 15))).toEqual({ day: '2027-01-08', minute: 15 });
  });

  it('knows when people sleep', () => {
    expect([7 * 60 + 45, 8 * 60, 20 * 60 + 45, 21 * 60].map(isSleepingTime)).toEqual([true, false, false, true]);
  });

  it('goes through the lines and starts again', () => {
    const lines = [3, 1, 7].map((sort): DailyLine => ({ id: `l${sort}`, sort, title: '', body: '' }));
    expect([0, 1, 2, 3, 7, 99].map((last) => nextLineId(lines, last))).toEqual(['l1', 'l3', 'l3', 'l7', 'l1', 'l1']);
    expect(nextLineId([], 0)).toBeNull();
  });

  it('a message opens only this shop, and only what exists', () => {
    expect(targetUrl('home', '', shop)).toBe('/');
    expect(targetUrl('shop', '', shop)).toBe('/shop');
    expect(targetUrl('category', 'c1', shop)).toBe('/shop?cat=sunscreen');
    expect(targetUrl('brand', 'b1', shop)).toBe('/brand/aveeno');
    expect(targetUrl('brand', '', shop)).toBeNull();
    expect(targetUrl('product', 'gone', shop)).toBeNull();
  });
});
