import { useEffect, useState } from 'react';
import { supabase } from './supabase';
import { dhakaToday } from './inventory/api';

/**
 * Fix 72.9: the order date (back-dated orders) and "Taken for myself"
 * (owner use). Both come from migration-067; until it is run the database
 * does not know owner_use_can() and the app hides both parts.
 */

const FUNCTION_NOT_FOUND = 'PGRST202';

export interface OwnerUseAccess {
  /** migration-067 has been run. */
  ready: boolean;
  /** The Super Admin, or a team member with "Taken for myself". */
  canUse: boolean;
}

let accessCache: Promise<OwnerUseAccess> | null = null;
let accessCacheUser: string | null = null;

async function loadAccess(): Promise<OwnerUseAccess> {
  const { data, error } = await supabase.rpc('owner_use_can');
  if (error) return { ready: error.code !== FUNCTION_NOT_FOUND && error.code !== '404', canUse: false };
  return { ready: true, canUse: data === true };
}

/** Asked once per signed-in person (the answer depends on who it is). */
export function fetchOwnerUseAccess(userId: string | null): Promise<OwnerUseAccess> {
  if (!userId) return Promise.resolve({ ready: false, canUse: false });
  if (!accessCache || accessCacheUser !== userId) {
    accessCacheUser = userId;
    accessCache = loadAccess().catch(() => ({ ready: false, canUse: false }));
  }
  return accessCache;
}

/** Null while asking. */
export function useOwnerUseAccess(userId: string | null): OwnerUseAccess | null {
  const [access, setAccess] = useState<OwnerUseAccess | null>(null);
  useEffect(() => {
    let alive = true;
    void fetchOwnerUseAccess(userId).then((a) => {
      if (alive) setAccess(a);
    });
    return () => {
      alive = false;
    };
  }, [userId]);
  return access;
}

/* ------------------------------------------------------------ order date */

/** The order's date in Bangladesh ("2026-11-20"). */
export function orderDhakaDate(createdAt: string): string {
  return dhakaToday(new Date(createdAt));
}

/** The order date's own problem before asking the database (the month
 *  lock and the Money start date are checked there), or null. */
export function orderDateProblem(date: string, today: string = dhakaToday()): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'Pick the date.';
  if (date > today) return "The date can't be in the future.";
  return null;
}

/** "20 Nov 2026". */
export function orderDateText(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** Edit order → Order date (Super Admin). */
export async function setOrderDate(orderId: string, date: string): Promise<{ error: string | null }> {
  const { error } = await supabase.rpc('admin_set_order_date', { p_order_id: orderId, p_date: date });
  return { error: error ? error.message : null };
}

/* ------------------------------------------------------- Taken for myself */

export interface OwnerUseItem {
  productId: string;
  variantId: string | null;
  quantity: number;
  /** Loose units, or null = whole packs (as on an order line). */
  soldUnit: string | null;
}

export interface OwnerUseQuoteLine {
  /** 1-based, in the order the items were sent. */
  n: number;
  units: number;
  unit: string;
  cost: number;
  enough: boolean;
  available_units: number | null;
  missing_price: boolean;
  loose_needs_lots: boolean;
}

function itemsJson(items: OwnerUseItem[]) {
  return items.map((i) => ({ product_id: i.productId, variant_id: i.variantId, quantity: i.quantity, sold_unit: i.soldUnit }));
}

/** What each line costs and whether there is enough, before saving. */
export async function quoteOwnerUse(items: OwnerUseItem[]): Promise<{ lines: OwnerUseQuoteLine[] | null; error: string | null }> {
  if (items.length === 0) return { lines: [], error: null };
  const { data, error } = await supabase.rpc('owner_use_quote', { p_items: itemsJson(items) });
  if (error) return { lines: null, error: error.message };
  return { lines: (data ?? []) as OwnerUseQuoteLine[], error: null };
}

export async function saveOwnerUse(
  date: string,
  items: OwnerUseItem[],
  note: string
): Promise<{ totalCost: number | null; error: string | null }> {
  const { data, error } = await supabase.rpc('owner_use_save', { p_date: date, p_items: itemsJson(items), p_note: note.trim() || null });
  if (error) return { totalCost: null, error: error.message };
  return { totalCost: Number((data as { total_cost: number }).total_cost), error: null };
}

export interface OwnerUseEntryLine {
  label: string;
  units: number;
  unit: string;
  packs: number;
  cost: number;
}

export interface OwnerUseEntry {
  entry_id: string;
  write_date: string;
  created_at: string;
  note: string | null;
  total_cost: number;
  created_by_username: string | null;
  can_undo: boolean;
  lines: OwnerUseEntryLine[];
}

/** Past entries, newest first (the last 100, or those dated from..to).
 *  Null when they can't be read (no permission, or the SQL not run). */
export async function fetchOwnerUseEntries(range?: { from: string; to: string }): Promise<OwnerUseEntry[] | null> {
  const { data, error } = await supabase.rpc('owner_use_entries', { p_from: range?.from ?? null, p_to: range?.to ?? null });
  if (error) return null;
  return ((data ?? []) as OwnerUseEntry[]).map((e) => ({ ...e, total_cost: Number(e.total_cost) }));
}

export async function undoOwnerUse(entryId: string): Promise<{ error: string | null }> {
  const { error } = await supabase.rpc('owner_use_undo', { p_entry_id: entryId });
  return { error: error ? error.message : null };
}

/** "Total at cost: ৳1,245. Stock goes down. Cash does not change." */
export function ownerUseSummary(totalText: string): string {
  return `Total at cost: ${totalText}. Stock goes down. Cash does not change.`;
}

/** "2 pcs" for a past entry's line (units of its stock unit). */
export function ownerUseLineAmount(line: OwnerUseEntryLine): string {
  return `${line.units} ${line.unit}`;
}
