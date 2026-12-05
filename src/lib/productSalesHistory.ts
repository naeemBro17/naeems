import { supabase } from './supabase';

export interface ProductSale {
  orderItemId: string;
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  createdAt: string;
  customerName: string;
  variantLabel: string | null;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  /** Null when this person may not see costs, or no lot is recorded. */
  lotCodes: string[] | null;
}

const FUNCTION_NOT_FOUND = 'PGRST202';

/** Fix 74.6: every sale of one product, newest first. Null = the Fix 74.6
 *  database update (migration-075) has not been run yet. */
export async function fetchProductSalesHistory(productId: string): Promise<ProductSale[] | null> {
  const { data, error } = await supabase.rpc('admin_product_sales_history', { p_product_id: productId });
  if (error) return error.code === FUNCTION_NOT_FOUND ? null : [];
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    orderItemId: r.order_item_id as string,
    orderId: r.order_id as string,
    orderNumber: (r.order_number as string) ?? '',
    orderStatus: (r.order_status as string) ?? 'pending',
    createdAt: r.created_at as string,
    customerName: (r.customer_name as string) ?? '',
    variantLabel: (r.variant_label as string | null) ?? null,
    quantity: Number(r.quantity ?? 0),
    unitPrice: Number(r.unit_price ?? 0),
    lineTotal: Number(r.line_total ?? 0),
    lotCodes: (r.lot_codes as string[] | null) ?? null,
  }));
}
