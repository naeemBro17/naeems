import { describe, expect, it } from 'vitest';
import { parseCampaigns } from './campaigns';
import { splitWinterName } from './winterName';

describe('Fix 74.5 winter name', () => {
  it('a date at the end is the big text, the rest the small line', () => {
    expect(splitWinterName('Winter Fest 12.12')).toEqual({ big: '12.12', kicker: 'Winter Fest' });
  });
  it('a date at the start works the same', () => {
    expect(splitWinterName('12.12 Winter Fest')).toEqual({ big: '12.12', kicker: 'Winter Fest' });
  });
  it('no date: the whole name is big', () => {
    expect(splitWinterName('Winter Fest')).toEqual({ big: 'Winter Fest', kicker: '' });
  });
  it('only a date: no small line', () => {
    expect(splitWinterName('  11.11  ')).toEqual({ big: '11.11', kicker: '' });
  });
});

describe('Fix 74.5 campaign style', () => {
  const row = (style: string) => ({
    id: 'c',
    name: 'X',
    slug: 'x',
    style,
    discount_mode: 'percent',
    percent: 17,
    starts_at: 'a',
    ends_at: 'b',
    items: [],
  });
  it('keeps winter', () => {
    expect(parseCampaigns([row('winter')])[0].style).toBe('winter');
  });
  it('an unknown style is still plain', () => {
    expect(parseCampaigns([row('sparkly')])[0].style).toBe('plain');
  });
});
