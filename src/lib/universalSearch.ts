import { supabase } from './supabase';
import { findCustomers, type CustomerSearchResult } from './customers';

export interface SearchProduct {
  id: string;
  name: string;
  imageUrl: string | null;
  retailPrice: number;
  stockQuantity: number | null;
  optionCount: number;
}

export interface SearchOrder {
  id: string;
  orderNumber: string;
  customerName: string;
  total: number;
  status: string;
  createdAt: string;
}

export interface SearchLot {
  id: string;
  code: string;
  lotDate: string;
  supplier: string;
  itemCount: number;
  unitsTotal: number;
  unitsSold: number;
}

export interface SearchResults {
  products: SearchProduct[];
  customers: CustomerSearchResult[];
  orders: SearchOrder[];
  lots: SearchLot[];
}

export const EMPTY_SEARCH: SearchResults = { products: [], customers: [], orders: [], lots: [] };

/**
 * Fix 74.6: one query, four groups. Each group has its own database
 * function, so a person without a permission just gets that group empty.
 * A group that fails counts as "nothing found" there, never as an error
 * for the whole search. Customers reuse the existing New order search.
 */
export async function searchEverything(query: string): Promise<SearchResults> {
  const q = query.trim();
  if (q.length < 2) return EMPTY_SEARCH;

  const [products, customers, orders, lots] = await Promise.all([
    supabase.rpc('admin_search_products', { p_query: q }),
    findCustomers(q),
    supabase.rpc('admin_search_orders', { p_query: q }),
    supabase.rpc('admin_search_lots', { p_query: q }),
  ]);

  const productRows = products.error ? [] : ((products.data ?? []) as Record<string, unknown>[]);
  const orderRows = orders.error ? [] : ((orders.data ?? []) as Record<string, unknown>[]);
  const lotRows = lots.error ? [] : ((lots.data ?? []) as Record<string, unknown>[]);

  return {
    products: productRows.map((r) => ({
      id: r.id as string,
      name: (r.name as string) ?? '',
      imageUrl: (r.image_url as string | null) ?? null,
      retailPrice: Number(r.retail_price ?? 0),
      stockQuantity: r.stock_quantity === null || r.stock_quantity === undefined ? null : Number(r.stock_quantity),
      optionCount: Number(r.option_count ?? 0),
    })),
    customers: (customers ?? []).slice(0, 6),
    orders: orderRows.map((r) => ({
      id: r.id as string,
      orderNumber: (r.order_number as string) ?? '',
      customerName: (r.customer_name as string) ?? '',
      total: Number(r.total ?? 0),
      status: (r.status as string) ?? 'pending',
      createdAt: r.created_at as string,
    })),
    lots: lotRows.map((r) => ({
      id: r.id as string,
      code: (r.code as string) ?? '',
      lotDate: r.lot_date as string,
      supplier: (r.supplier as string) ?? '',
      itemCount: Number(r.item_count ?? 0),
      unitsTotal: Number(r.units_total ?? 0),
      unitsSold: Number(r.units_sold ?? 0),
    })),
  };
}

export function searchResultCount(r: SearchResults): number {
  return r.products.length + r.customers.length + r.orders.length + r.lots.length;
}

/** The Inventory lot page (Inventory keeps its screen in the address). */
export function lotPath(lotId: string): string {
  return `/admin?tab=inventory&inv=lot&lot=${encodeURIComponent(lotId)}`;
}
