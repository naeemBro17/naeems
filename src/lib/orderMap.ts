// Fix 169: the map of Bangladesh on the admin Home ("Where your orders go").
// The numbers come from admin_order_map() (migration-102), all time, without
// cancelled and returned orders. A district chosen for a customer without an
// address is kept in order_map_places: no order is ever changed.
import { supabase } from './supabase';
import { matchDistrict } from './thanas';

export interface OrderMapCounts {
  districts: { district: string; orders: number }[];
  /** Orders that have no district yet. */
  missing: number;
}

export interface MissingCustomer {
  key: string;
  name: string;
  phone: string;
  orders: number;
  /** Up to three order numbers, newest first. */
  numbers: string[];
  /** The district of the same customer's other orders, if any. */
  guess: string | null;
}

/** One spelling per district: the site's own, else the name as it is. */
export function districtKey(name: string): string {
  return matchDistrict(name) ?? name.trim();
}

/** Orders per district under one spelling ("Comilla" + "Cumilla" = one). */
export function ordersByDistrict(rows: OrderMapCounts['districts']): Map<string, number> {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const key = districtKey(row.district);
    if (key !== '') totals.set(key, (totals.get(key) ?? 0) + row.orders);
  }
  return totals;
}

/** The district with the most orders (the first by name when two are equal). */
export function topDistrict(totals: ReadonlyMap<string, number>): string | null {
  let best: string | null = null;
  for (const [name, n] of totals) {
    const lead = best === null ? 0 : (totals.get(best) ?? 0);
    if (n > lead || (n === lead && best !== null && name < best)) best = name;
  }
  return best;
}

/** null: migration-102 has not been run (or it could not be read). */
export async function fetchOrderMap(): Promise<OrderMapCounts | null> {
  const { data, error } = await supabase.rpc('admin_order_map');
  if (error || !data) return null;
  const answer = data as Partial<OrderMapCounts>;
  return { districts: answer.districts ?? [], missing: answer.missing ?? 0 };
}

export async function fetchOrderMapMissing(): Promise<{ rows: MissingCustomer[]; error: string | null }> {
  const { data, error } = await supabase.rpc('admin_order_map_missing');
  if (error) return { rows: [], error: 'Could not load the list. Check your connection and try again.' };
  return { rows: (data ?? []) as MissingCustomer[], error: null };
}

export async function setOrderMapPlace(key: string, district: string): Promise<{ error: string | null }> {
  const { error } = await supabase.rpc('admin_set_order_map_place', { p_key: key, p_district: district });
  return { error: error ? 'Not saved. Check your connection and try again.' : null };
}
