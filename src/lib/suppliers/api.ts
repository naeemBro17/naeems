import { supabase } from '../supabase';
import { isMissingSchema, type LoadState } from '../payouts';
import type { Answer } from '../money/api';
import type { PayAccount, SupplierLot, SupplierPayment, SupplierRow, SuppliersData } from './types';

/**
 * Batch 77: the Suppliers tab's database calls (migration-077). Every one
 * is a function the database refuses to anyone but the Super Admin.
 */

function message(error: { message?: string } | null): string {
  return error?.message?.trim() || 'Something went wrong. Please try again.';
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function text(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

type Raw = Record<string, unknown>;

function list(v: unknown): Raw[] {
  return Array.isArray(v) ? (v as Raw[]) : [];
}

/** The database answer as plain typed rows (numbers come back as text). */
export function toSuppliersData(raw: unknown): SuppliersData {
  const root = (raw ?? {}) as Raw;
  const unlinked = (root.unlinked ?? {}) as Raw;
  return {
    suppliers: list(root.suppliers).map(
      (s): SupplierRow => ({
        id: text(s.id),
        name: text(s.name),
        country: text(s.country),
        phone: typeof s.phone === 'string' && s.phone.trim() !== '' ? s.phone : null,
        opening: num(s.opening),
        lots: list(s.lots).map(
          (l): SupplierLot => ({ id: text(l.id), code: text(l.code), lot_date: text(l.lot_date), due: num(l.due), landed: num(l.landed) })
        ),
        payments: list(s.payments).map(
          (p): SupplierPayment => ({
            id: text(p.id),
            amount: num(p.amount),
            paid_on: text(p.paid_on),
            account_id: text(p.account_id),
            account: text(p.account),
            note: typeof p.note === 'string' && p.note.trim() !== '' ? p.note : null,
            created_at: text(p.created_at),
          })
        ),
      })
    ),
    unlinked: { owed: num(unlinked.owed), lots: num(unlinked.lots) },
  };
}

/** Everything the tab shows. 'no-db' until Naeem has run migration-077. */
export async function fetchSuppliersData(): Promise<LoadState<SuppliersData>> {
  const { data, error } = await supabase.rpc('suppliers_overview');
  if (error) return isMissingSchema(error) ? { kind: 'no-db' } : { kind: 'error', message: message(error) };
  return { kind: 'ready', data: toSuppliersData(data) };
}

/** Cash, bKash, Bank (and any other account money can be paid from) with
 *  the balance now; never "With Steadfast" or an archived account. */
export async function fetchPayAccounts(): Promise<LoadState<PayAccount[]>> {
  const { data, error } = await supabase.rpc('money_account_balances');
  if (error) return isMissingSchema(error) ? { kind: 'no-db' } : { kind: 'error', message: message(error) };
  return {
    kind: 'ready',
    data: ((data ?? []) as Raw[])
      .filter((r) => r.kind !== 'steadfast' && r.archived !== true)
      .map((r) => ({ id: text(r.account_id), name: text(r.name), balance: num(r.balance) })),
  };
}

export async function addSupplier(input: { name: string; country: string; phone: string }): Promise<Answer<string>> {
  const { data, error } = await supabase.rpc('supplier_add', {
    p_name: input.name.trim(),
    p_country: input.country,
    p_phone: input.phone.trim() || null,
  });
  if (error) return { ok: false, error: message(error) };
  return { ok: true, data: data as string };
}

export async function setSupplierDetails(input: { id: string; country: string; phone: string }): Promise<Answer<true>> {
  const { error } = await supabase.rpc('supplier_set_details', {
    p_id: input.id,
    p_country: input.country,
    p_phone: input.phone.trim() || null,
  });
  return error ? { ok: false, error: message(error) } : { ok: true, data: true };
}

export async function paySupplier(input: { supplierId: string; amount: number; accountId: string; date: string; note: string }): Promise<Answer<string>> {
  const { data, error } = await supabase.rpc('pay_supplier', {
    p_supplier: input.supplierId,
    p_amount: input.amount,
    p_paid_from: input.accountId,
    p_paid_on: input.date,
    p_note: input.note.trim() || null,
  });
  if (error) return { ok: false, error: message(error) };
  return { ok: true, data: data as string };
}

export async function deleteSupplierPayment(id: string, typedAmount: number): Promise<Answer<true>> {
  const { error } = await supabase.rpc('delete_supplier_payment', { p_id: id, p_confirm_amount: typedAmount });
  return error ? { ok: false, error: message(error) } : { ok: true, data: true };
}
