import { describe, expect, it, vi } from 'vitest';

vi.mock('./supabase', () => ({ supabase: { rpc: vi.fn() } }));

import { BD_DISTRICTS } from '../data/bangladeshGeo';
import { BD_MAP } from '../data/bdMap';
import { districtKey, fetchOrderMap, ordersByDistrict, topDistrict } from './orderMap';
import { supabase } from './supabase';

describe('Fix 169: the order map', () => {
  it('draws each of the 64 districts of the address list exactly once', () => {
    const drawn = BD_MAP.map(([name]) => districtKey(name)).sort();
    expect(drawn).toEqual(BD_DISTRICTS.map((d) => d.name).sort());
  });

  it('counts two spellings of one district together', () => {
    const totals = ordersByDistrict([
      { district: 'Comilla', orders: 3 },
      { district: 'Cumilla', orders: 2 },
      { district: ' ', orders: 9 },
    ]);
    expect([...totals.values()]).toEqual([5]);
  });

  it('picks one top district, the first by name when two are equal', () => {
    expect(topDistrict(new Map([['Sylhet', 4], ['Dhaka', 4], ['Feni', 1]]))).toBe('Dhaka');
    expect(topDistrict(new Map())).toBeNull();
  });

  it('shows nothing before migration-102 is run', async () => {
    vi.mocked(supabase.rpc).mockResolvedValueOnce({ data: null, error: { code: 'PGRST202' } } as never);
    expect(await fetchOrderMap()).toBeNull();
  });
});
