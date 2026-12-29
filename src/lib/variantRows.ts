import { supabase } from './supabase';
import { isMissingColumnError, VARIANT_SELECT, VARIANT_SELECT_B51, VARIANT_SELECT_B62, VARIANTS_VIEW } from './variants';
import type { ProductVariant } from '../types';

/**
 * Option rows from product_variants_view — every option, or one product's
 * (Fix 165: or a few products', a list of ids).
 * Batch 51: asks for keep_selling / in_hand too, and falls back to the
 * older column list until migration-052 has been run. Batch 62 adds
 * is_visible the same way (migration-061).
 */
export async function fetchVariantRows(productId: string | readonly string[] | null): Promise<{ rows: ProductVariant[]; error: string | null }> {
  const run = async (columns: string) => {
    const query = supabase.from(VARIANTS_VIEW).select(columns);
    if (productId === null) return query;
    return typeof productId === 'string' ? query.eq('product_id', productId) : query.in('product_id', [...productId]);
  };
  // Batch 62: is_visible too, until migration-061 is run the Batch 51 list.
  let { data, error } = await run(VARIANT_SELECT_B62);
  if (isMissingColumnError(error)) ({ data, error } = await run(VARIANT_SELECT_B51));
  if (isMissingColumnError(error)) ({ data, error } = await run(VARIANT_SELECT));
  if (error) return { rows: [], error: error.message };
  return { rows: (data ?? []) as unknown as ProductVariant[], error: null };
}
