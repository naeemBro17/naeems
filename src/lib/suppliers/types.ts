import type { DueLot } from './allocate';

/** Batch 77: the supplier countries (the chips on Add supplier). */
export const SUPPLIER_COUNTRIES = ['Australia', 'USA', 'Canada', 'Korea', 'Japan', 'India', 'UK', 'Bangladesh'] as const;
export type SupplierCountry = (typeof SUPPLIER_COUNTRIES)[number];

export interface SupplierLot extends DueLot {
  /** The lot's landed total (buy price + its other costs). */
  landed: number;
}

export interface SupplierPayment {
  id: string;
  amount: number;
  paid_on: string;
  account_id: string;
  account: string;
  note: string | null;
  created_at: string;
}

export interface SupplierRow {
  id: string;
  name: string;
  /** As saved; may be empty or an old spelling ("Set country"). */
  country: string;
  phone: string | null;
  /** Owed on the start date (Opening balances). */
  opening: number;
  lots: SupplierLot[];
  payments: SupplierPayment[];
}

export interface SuppliersData {
  suppliers: SupplierRow[];
  /** Lots with no supplier picked: still part of "Owed to suppliers". */
  unlinked: { owed: number; lots: number };
}

/** An account the money can come from, with its balance now. */
export interface PayAccount {
  id: string;
  name: string;
  balance: number;
}
