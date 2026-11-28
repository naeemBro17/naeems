import { describe, expect, it } from 'vitest';
import {
  findOrderFor,
  indexOrders,
  matchItems,
  matchKey,
  readPayoutItem,
  syncSteadfastPayouts,
  type CourierCostRow,
  type FetchAnswer,
  type OrderForMatch,
  type PayoutItem as SyncItem,
  type PayoutItemRow,
  type PayoutRow,
  type PayoutStore,
  type StoredPayout,
  type ZoneFees,
} from '../../supabase/functions/_shared/steadfastPayouts';
import { payoutCheck, payoutCheckLine, payoutPill, type PayoutItem } from './payouts';

// Fix 72.5: the 20 and 25 Nov 2026 payouts were saved with no lines — the
// sync stopped (app_settings could not be read) after saving the payout as
// "synced" and before saving its lines, and was never read again.

function order(over: Partial<OrderForMatch>): OrderForMatch {
  return {
    id: `id-${over.order_number ?? 'x'}`,
    order_number: 'NM-1',
    status: 'delivered',
    total: 7000,
    collect_mode: 'cod',
    steadfast_consignment_id: null,
    steadfast_tracking_code: null,
    steadfast_cod_amount: 7000,
    paid_before_courier: 0,
    delivery_zone: 'inside_dhaka',
    ...over,
  };
}

function parcel(raw: Record<string, unknown>): SyncItem {
  const item = readPayoutItem(raw);
  if (!item) throw new Error('not a parcel');
  return item;
}

const NM3893 = order({ order_number: 'NM-3893', steadfast_consignment_id: '322066276', steadfast_tracking_code: 'SFR261117STBA0E544BD' });

describe('Fix 72.5: which order a parcel belongs to', () => {
  it('compares as trimmed text: a number and a padded string are the same id', () => {
    expect(matchKey(322066276)).toBe('322066276');
    expect(matchKey(' 322066276 ')).toBe('322066276');
    expect(matchKey('sfr261117stba0e544bd')).toBe('SFR261117STBA0E544BD');
    expect(matchKey('  ')).toBeNull();
    expect(matchKey(null)).toBeNull();
  });

  it('consignment id as a number finds the order stored as text', () => {
    const index = indexOrders([order({ ...NM3893, steadfast_consignment_id: ' 322066276 ' })]);
    expect(findOrderFor(parcel({ consignment_id: 322066276, cod_amount: 7000 }), index)?.order_number).toBe('NM-3893');
  });

  it('tracking code when the consignment id is not on the order', () => {
    const index = indexOrders([order({ ...NM3893, steadfast_consignment_id: null })]);
    const p = parcel({ consignment_id: 999, tracking_code: 'SFR261117STBA0E544BD', cod_amount: 7000 });
    expect(p.trackingCode).toBe('SFR261117STBA0E544BD');
    expect(findOrderFor(p, index)?.order_number).toBe('NM-3893');
  });

  it('invoice (order number) last, case and spaces ignored', () => {
    const index = indexOrders([order({ order_number: 'NM-3893' })]);
    expect(findOrderFor(parcel({ consignment_id: 1, invoice: ' nm-3893 ', cod_amount: 7000 }), index)?.order_number).toBe('NM-3893');
  });

  it('consignment id wins over a different invoice', () => {
    const index = indexOrders([NM3893, order({ order_number: 'NM-1' })]);
    expect(findOrderFor(parcel({ consignment_id: 322066276, invoice: 'NM-1' }), index)?.order_number).toBe('NM-3893');
  });

  it('a consignment id two orders share is never used to link', () => {
    const a = order({ order_number: 'NM-10', steadfast_consignment_id: '55' });
    const b = order({ order_number: 'NM-11', steadfast_consignment_id: '55' });
    const index = indexOrders([a, b]);
    expect(findOrderFor(parcel({ consignment_id: 55 }), index)).toBeNull();
    expect(findOrderFor(parcel({ consignment_id: 55, invoice: 'NM-11' }), index)?.order_number).toBe('NM-11');
  });

  it('one order never gets two lines (second is "duplicate"), nor one already in another payout', () => {
    const items = [parcel({ consignment_id: 322066276, cod_amount: 7000 }), parcel({ consignment_id: 777, invoice: 'NM-3893', cod_amount: 7000 })];
    const m = matchItems(items, [NM3893], new Set());
    expect(m.map((x) => [x.orderNumber, x.status, x.reason])).toEqual([
      ['NM-3893', 'matched', null],
      ['NM-3893', 'to_check', 'duplicate'],
    ]);
    expect(matchItems(items.slice(0, 1), [NM3893], new Set([NM3893.id]))[0].reason).toBe('duplicate');
  });
});

/* ---------------- The sync, with a fake store ---------------- */

class Store implements PayoutStore {
  payouts = new Map<string, PayoutRow & { id: string }>();
  items = new Map<string, PayoutItemRow>();
  costs = new Map<string, CourierCostRow>();
  error: string | null = null;
  failItemsOnce = new Set<string>();
  feesFail = false;
  constructor(public orders: OrderForMatch[]) {}
  async storedPayouts(ids: string[]): Promise<Map<string, StoredPayout>> {
    const out = new Map<string, StoredPayout>();
    for (const id of ids) {
      const p = this.payouts.get(id);
      if (!p) continue;
      const lines = [...this.items.values()].filter((i) => i.payout_id === p.id).length;
      out.set(id, { id: p.id, itemsSynced: p.items_synced && lines >= p.parcel_count, hasToCheck: false, steadfastStatus: p.steadfast_status });
    }
    return out;
  }
  async upsertPayout(row: PayoutRow): Promise<string> {
    const id = this.payouts.get(row.steadfast_payment_id)?.id ?? `p-${row.steadfast_payment_id}`;
    this.payouts.set(row.steadfast_payment_id, { ...row, id });
    return id;
  }
  async touchPayout(): Promise<void> {}
  async findOrders(invoices: string[], cids: string[], tracking: string[] = []): Promise<OrderForMatch[]> {
    return this.orders.filter(
      (o) =>
        invoices.includes(o.order_number) ||
        cids.includes((o.steadfast_consignment_id ?? '').trim()) ||
        tracking.includes(o.steadfast_tracking_code ?? '')
    );
  }
  async zoneFees(): Promise<ZoneFees> {
    if (this.feesFail) throw new Error('Reading delivery fees: permission denied for table app_settings');
    return { inside: 70, outside: 130 };
  }
  async ordersInOtherPayouts(orderIds: string[], payoutId: string): Promise<Set<string>> {
    return new Set(
      [...this.items.values()]
        .filter((i) => i.payout_id !== payoutId && i.order_id && orderIds.includes(i.order_id))
        .map((i) => i.order_id as string)
    );
  }
  async upsertItems(rows: PayoutItemRow[]): Promise<void> {
    const payout = rows[0]?.payout_id ?? '';
    if (this.failItemsOnce.delete(payout)) throw new Error('Saving payout items: boom');
    for (const r of rows) this.items.set(`${r.payout_id}|${r.item_key}`, r);
  }
  async upsertCourierCosts(rows: CourierCostRow[]): Promise<void> {
    for (const r of rows) this.costs.set(r.order_id, r);
  }
  async saveBalance(_balance: number | null, error: string | null): Promise<void> {
    this.error = error;
  }
}

/** Steadfast's real answers for the 20 Nov payout (no count in the list,
 *  consignment id a number, fees only as payout totals). */
function steadfast(): (path: string) => Promise<FetchAnswer> {
  const answers: Record<string, unknown> = {
    '/get_balance': { status: 200, current_balance: 0 },
    '/payments': {
      data: [
        { payment_id: 'SFC-33372895', amount: 7000, charges: 69, due_bills: 95, paid_bills: 0, total: 6836, status_label: 'paid', created_at: '2026-11-20 01:37:10' },
        { payment_id: 'SFC-2', amount: 1000, charges: 10, due_bills: 70, paid_bills: 0, total: 920, status_label: 'paid', created_at: '2026-11-21 01:00:00' },
      ],
    },
    '/payments/SFC-33372895': {
      data: [{ consignment_id: 322066276, invoice: 'NM-3893', tracking_code: 'SFR261117STBA0E544BD', cod_amount: 7000, status: 'delivered' }],
    },
    '/payments/SFC-2': { data: [{ consignment_id: 2, invoice: 'NM-2', cod_amount: 1000, status: 'delivered' }] },
  };
  return async (path) => {
    const body = answers[path];
    return body === undefined ? { ok: false, status: 404, body: null } : { ok: true, status: 200, body };
  };
}

const ORDERS = [NM3893, order({ order_number: 'NM-2', steadfast_consignment_id: '2', total: 1000, steadfast_cod_amount: 1000 })];

describe('Fix 72.5: the sync saves every payout with its lines', () => {
  it('delivery fees that cannot be read no longer stop the sync: NM-3893 is linked, ৳6,836 to you', async () => {
    const store = new Store(ORDERS);
    store.feesFail = true;
    const result = await syncSteadfastPayouts(steadfast(), store);
    expect(result.ok).toBe(true);
    const line = store.items.get('p-SFC-33372895|c:322066276');
    expect(line).toMatchObject({ order_id: NM3893.id, cod_collected: 7000, net_paid: 6836, match_status: 'matched' });
    expect(store.payouts.get('SFC-33372895')?.items_synced).toBe(true);
    expect(store.costs.get(NM3893.id)).toMatchObject({ total_kept: 164, net_received: 6836 });
  });

  it('a payout whose lines fail to save stays "not synced", the error is kept, the next payout is still saved', async () => {
    const store = new Store(ORDERS);
    store.failItemsOnce.add('p-SFC-33372895');
    const first = await syncSteadfastPayouts(steadfast(), store);
    expect(first.ok).toBe(false);
    expect(store.error).toContain('SFC-33372895');
    expect(store.payouts.get('SFC-33372895')?.items_synced).toBe(false);
    expect(store.items.has('p-SFC-2|c:2')).toBe(true);

    const second = await syncSteadfastPayouts(steadfast(), store);
    expect(second.ok).toBe(true);
    expect(store.error).toBeNull();
    expect(store.payouts.get('SFC-33372895')?.items_synced).toBe(true);
    expect(store.items.get('p-SFC-33372895|c:322066276')?.order_id).toBe(NM3893.id);
  });

  it('a payout saved "synced" with no lines (the live state) is read again; running twice gives the same lines', async () => {
    const store = new Store(ORDERS);
    store.payouts.set('SFC-33372895', {
      id: 'p-SFC-33372895',
      steadfast_payment_id: 'SFC-33372895',
      paid_at: null,
      total_amount: 6836,
      parcel_count: 1,
      steadfast_status: 'paid',
      raw: {},
      items_synced: true,
      last_synced_at: '',
    });
    await syncSteadfastPayouts(steadfast(), store);
    await syncSteadfastPayouts(steadfast(), store);
    expect([...store.items.values()].filter((i) => i.payout_id === 'p-SFC-33372895')).toHaveLength(1);
    expect(store.items.size).toBe(2);
  });
});

/* ---------------- The label ---------------- */

function line(over: Partial<PayoutItem>): PayoutItem {
  return {
    id: 'i',
    payout_id: 'p',
    consignment_id: '322066276',
    invoice: 'NM-3893',
    order_id: 'o',
    cod_collected: 7000,
    delivery_charge: 95,
    cod_fee: 69,
    other_deduction: 0,
    net_paid: 6836,
    expected_cod: 7000,
    match_status: 'matched',
    match_reason: null,
    note: null,
    line_kind: 'order',
    ...over,
  };
}

describe('Fix 72.5: "Matched" only when the payout adds up', () => {
  it('every order linked and "You get" equals the payout: Matched', () => {
    expect(payoutPill({ items: [line({})], parcel_count: 1, total_amount: 6836 })).toEqual({ tone: 'green', text: 'Matched' });
    expect(payoutCheckLine({ items: [line({})], parcel_count: 1, total_amount: 6836 })).toBeNull();
  });

  it('no saved lines (20 Nov): Needs checking, says the lines are missing', () => {
    const p = { items: [], parcel_count: 1, total_amount: 6836 };
    expect(payoutPill(p)).toEqual({ tone: 'amber', text: 'Needs checking' });
    expect(payoutCheckLine(p)).toBe("1 order could not be linked: Steadfast's lines not saved yet, tap Refresh");
  });

  it('fewer lines than Steadfast counted (25 Nov had 4): Needs checking', () => {
    const p = { items: [line({})], parcel_count: 4, total_amount: 15642 };
    expect(payoutCheck(p).missingLines).toBe(3);
    expect(payoutPill(p).text).toBe('Needs checking');
  });

  it('a line linked to no order names its consignment id', () => {
    const lost = line({ id: 'x', order_id: null, consignment_id: '324659462', invoice: 'NM-5298' });
    const p = { items: [line({}), lost], parcel_count: 2, total_amount: 13672 };
    expect(payoutPill(p).text).toBe('Needs checking');
    expect(payoutCheckLine(p)).toBe('1 order could not be linked: consignment 324659462');
  });

  it('lines that do not add up to what Steadfast paid: Needs checking with both amounts', () => {
    const p = { items: [line({ net_paid: 6000 })], parcel_count: 1, total_amount: 6836 };
    expect(payoutPill(p).text).toBe('Needs checking');
    expect(payoutCheckLine(p)).toBe('Orders add up to ৳6,000, Steadfast paid ৳6,836');
  });

  it('settled and booked-on-Steadfast lines count as accounted for (older payouts keep their label)', () => {
    const settled = line({ id: 's', order_id: null, line_kind: 'courier_only', net_paid: -91.67 });
    const p = { items: [line({ net_paid: 11646.67 }), settled], parcel_count: 2, total_amount: 11555 };
    expect(payoutPill(p)).toEqual({ tone: 'green', text: 'Matched' });
    const outside = line({ id: 'b', order_id: null, invoice: null, match_status: 'to_check', match_reason: 'order_not_found', net_paid: 1327 });
    expect(payoutPill({ items: [outside], parcel_count: 1, total_amount: 1327 })).toEqual({ tone: 'grey', text: 'Booked on Steadfast' });
  });
});
