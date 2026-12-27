import { supabase } from '../../supabase';
import type { RememberedMatch } from './matching';

/**
 * Fix 153: which shop product Naeem matched each supplier invoice line to
 * (table lot_pdf_aliases, migration-093, staff only). Before migration-093
 * is run the table is missing: reading gives nothing and saving is skipped,
 * so the PDF import still works, it just does not remember.
 */

function isMissing(error: { code?: string }): boolean {
  return ['42P01', 'PGRST205', 'PGRST202'].includes(error.code ?? '');
}

export type AliasesAnswer = { kind: 'ready'; map: Map<string, RememberedMatch> } | { kind: 'missing' } | { kind: 'error' };

export async function fetchAliases(supplierKey: string): Promise<AliasesAnswer> {
  const { data, error } = await supabase.from('lot_pdf_aliases').select('alias_key, product_id, variant_id').eq('supplier_key', supplierKey);
  if (error) return isMissing(error) ? { kind: 'missing' } : { kind: 'error' };
  const map = new Map<string, RememberedMatch>();
  for (const row of (data ?? []) as { alias_key: string; product_id: string; variant_id: string | null }[]) {
    map.set(row.alias_key, { productId: row.product_id, variantId: row.variant_id });
  }
  return { kind: 'ready', map };
}

export interface AliasRow {
  alias_key: string;
  product_id: string;
  variant_id: string | null;
}

export async function saveAliases(supplierKey: string, rows: readonly AliasRow[]): Promise<'saved' | 'missing' | 'error'> {
  if (rows.length === 0) return 'saved';
  const { error } = await supabase
    .from('lot_pdf_aliases')
    .upsert(
      rows.map((r) => ({ supplier_key: supplierKey, ...r })),
      { onConflict: 'supplier_key,alias_key' }
    );
  if (error) return isMissing(error) ? 'missing' : 'error';
  return 'saved';
}
