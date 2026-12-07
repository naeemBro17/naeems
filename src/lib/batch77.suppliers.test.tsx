import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '../contexts/ThemeContext';
import { OPENING_CODE, allocate, cleanAmountInput, parsePayAmount, previewPayment, sortLotsOldestFirst, type DueLot, type PaymentIn } from './suppliers/allocate';
import { summarise, supplierCountry, totalOwed, unpaidText } from './suppliers/summary';
import { toSuppliersData } from './suppliers/api';
import type { SupplierRow, SuppliersData } from './suppliers/types';
import { ReviewScreen, SupplierScreen, SuppliersListScreen, PayFormScreen, AddSupplierScreen } from '../components/admin/suppliers/SupplierScreens';

// Batch 77: Suppliers tab — owed figures, oldest-lot-first payments, screens.

const lot = (id: string, code: string, lot_date: string, due: number): DueLot => ({ id, code, lot_date, due });
const pay = (id: string, amount: number, paid_on = '2026-12-06', created_at = `2026-12-06T10:00:0${id.length}Z`): PaymentIn => ({ id, amount, paid_on, created_at });

const L3 = lot('l3', 'L-003', '2026-11-20', 3000);
const L4 = lot('l4', 'L-004', '2026-11-25', 10000);

describe('allocate: oldest lot first', () => {
  it('pays off exactly one lot', () => {
    const a = allocate(0, [L3, L4], [pay('p1', 3000)]);
    expect(a.lots.map((l) => [l.code, l.paid, l.left])).toEqual([
      ['L-003', 3000, 0],
      ['L-004', 0, 10000],
    ]);
    expect(a.shares.get('p1')).toEqual([{ id: 'l3', code: 'L-003', amount: 3000, due: 3000, paidAfter: 3000, leftAfter: 0 }]);
    expect(a.owed).toBe(10000);
    expect(a.credit).toBe(0);
  });

  it('splits one payment over two lots, oldest first', () => {
    const a = allocate(0, [L4, L3], [pay('p1', 5000)]);
    expect(a.shares.get('p1')?.map((s) => [s.code, s.amount, s.leftAfter])).toEqual([
      ['L-003', 3000, 0],
      ['L-004', 2000, 8000],
    ]);
    expect(a.owed).toBe(8000);
  });

  it('paying more than owed leaves a credit, used by the next lot', () => {
    const over = allocate(0, [L3], [pay('p1', 5000)]);
    expect(over.owed).toBe(-2000);
    expect(over.credit).toBe(2000);
    expect(over.lots[0].left).toBe(0);
    // A new lot arrives later: the credit pays part of it on its own.
    const later = allocate(0, [L3, lot('l9', 'L-009', '2026-12-10', 5000)], [pay('p1', 5000)]);
    expect(later.owed).toBe(3000);
    expect(later.credit).toBe(0);
    expect(later.lots[1]).toMatchObject({ code: 'L-009', paid: 2000, left: 3000 });
  });

  it('deleting a payment puts every lot back exactly as it was', () => {
    const start = allocate(0, [L3, L4], [pay('p1', 1000)]);
    const withSecond = allocate(0, [L3, L4], [pay('p1', 1000), pay('p22', 7000)]);
    expect(withSecond.owed).toBe(5000);
    const afterDelete = allocate(0, [L3, L4], [pay('p1', 1000)]);
    expect(afterDelete.lots).toEqual(start.lots);
    expect(afterDelete.owed).toBe(start.owed);
    expect(afterDelete.credit).toBe(start.credit);
  });

  it('a lot price edited after a payment is worked out again (no stale numbers)', () => {
    const before = allocate(0, [L3, L4], [pay('p1', 5000)]);
    expect(before.lots[0].left).toBe(0);
    // L-003 now costs 3,500: the same payment covers it and less of L-004.
    const edited = allocate(0, [{ ...L3, due: 3500 }, L4], [pay('p1', 5000)]);
    expect(edited.lots.map((l) => [l.code, l.paid, l.left])).toEqual([
      ['L-003', 3500, 0],
      ['L-004', 1500, 8500],
    ]);
    expect(edited.owed).toBe(8500);
  });

  it('two lots with the same date: the lot number decides', () => {
    const a = allocate(0, [lot('b', 'L-010', '2026-11-20', 100), lot('a', 'L-9', '2026-11-20', 100)], [pay('p1', 100)]);
    expect(a.shares.get('p1')?.map((s) => s.code)).toEqual(['L-9']);
    expect(sortLotsOldestFirst([lot('x', 'L-100', '2026-11-01', 1), lot('y', 'L-099', '2026-11-01', 1)]).map((l) => l.code)).toEqual(['L-099', 'L-100']);
  });

  it('decimals stay exact (৳1,250.50)', () => {
    const a = allocate(0, [lot('a', 'L-001', '2026-11-14', 1250.5), lot('b', 'L-002', '2026-11-15', 0.1)], [pay('p1', 1250.3), pay('p22', 0.3)]);
    expect(a.lots.map((l) => l.left)).toEqual([0, 0]);
    expect(a.owed).toBe(0);
    expect(a.credit).toBe(0);
    const b = allocate(0, [lot('a', 'L-001', '2026-11-14', 1250.5)], [pay('p1', 1000.25)]);
    expect(b.owed).toBe(250.25);
    expect(b.lots[0].left).toBe(250.25);
  });

  it('what was owed on the start date is paid first', () => {
    const a = allocate(400, [L3], [pay('p1', 1000)]);
    expect(a.shares.get('p1')?.map((s) => [s.code, s.amount])).toEqual([
      [OPENING_CODE, 400],
      ['L-003', 600],
    ]);
    expect(a.owed).toBe(2400);
  });

  it('payments pour in the order they were made, not the order given', () => {
    const a = allocate(0, [L3, L4], [pay('late', 1000, '2026-12-05'), pay('early', 3000, '2026-11-30')]);
    expect(a.shares.get('early')?.map((s) => s.code)).toEqual(['L-003']);
    expect(a.shares.get('late')?.map((s) => s.code)).toEqual(['L-004']);
  });

  it('a lot paid beyond its total on the lot gives credit to the next lot', () => {
    const a = allocate(0, [lot('a', 'L-001', '2026-11-14', -50), lot('b', 'L-002', '2026-11-15', 200)], []);
    expect(a.owed).toBe(150);
    expect(a.lots[1]).toMatchObject({ paid: 50, left: 150 });
  });
});

describe('amounts', () => {
  it('rejects zero, negative and more than 2 decimals', () => {
    expect(parsePayAmount('0')).toBeNull();
    expect(parsePayAmount('0.00')).toBeNull();
    expect(parsePayAmount('-5')).toBeNull();
    expect(parsePayAmount('12.345')).toBeNull();
    expect(parsePayAmount('abc')).toBeNull();
    expect(parsePayAmount('')).toBeNull();
  });
  it('reads taka with commas and decimals', () => {
    expect(parsePayAmount('1,250.50')).toBe(1250.5);
    expect(parsePayAmount('৳5000')).toBe(5000);
  });
  it('the field keeps only digits and one dot with 2 decimals', () => {
    expect(cleanAmountInput('12a3')).toBe('123');
    expect(cleanAmountInput('1.2.3')).toBe('1.23');
    expect(cleanAmountInput('5.678')).toBe('5.67');
    expect(cleanAmountInput('-50')).toBe('50');
    expect(cleanAmountInput('১২')).toBe('12');
  });
});

describe('previewPayment', () => {
  it('shows owed before / after and each lot touched', () => {
    const p = previewPayment(0, [L3, L4], [], { amount: 5000, paid_on: '2026-12-06' });
    expect(p.owedBefore).toBe(13000);
    expect(p.owedAfter).toBe(8000);
    expect(p.creditAfter).toBe(0);
    expect(p.shares.map((s) => [s.code, s.paidAfter, s.leftAfter])).toEqual([
      ['L-003', 3000, 0],
      ['L-004', 2000, 8000],
    ]);
  });
  it('a credit case', () => {
    const p = previewPayment(0, [L3], [], { amount: 3500, paid_on: '2026-12-06' });
    expect(p.owedAfter).toBe(-500);
    expect(p.creditAfter).toBe(500);
  });
  it('a backdated payment is poured in date order, as the supplier page will show it', () => {
    const p = previewPayment(0, [L3, L4], [pay('p1', 3000, '2026-12-06')], { amount: 1000, paid_on: '2026-11-01' });
    expect(p.shares.map((s) => s.code)).toEqual(['L-003']);
    expect(p.owedAfter).toBe(9000);
  });
});

/* ------------------------------------------------- made-up shop data */

const sydney: SupplierRow = {
  id: 's1',
  name: 'Sydney supplier',
  country: 'Australia',
  phone: null,
  opening: 0,
  lots: [
    { ...L3, landed: 3000 },
    { ...L4, landed: 10000 },
  ],
  payments: [{ id: 'pay1', amount: 5000, paid_on: '2026-12-06', account_id: 'cash', account: 'Cash', note: null, created_at: '2026-12-06T09:00:00Z' }],
};
const toronto: SupplierRow = { id: 's2', name: 'Toronto supplier', country: 'United States', phone: null, opening: 0, lots: [], payments: [] };
const oldSpelling: SupplierRow = { id: 's3', name: 'Local shop', country: 'Bngladesh', phone: null, opening: 0, lots: [{ id: 'x', code: 'L-020', lot_date: '2026-11-28', due: 500, landed: 500 }], payments: [] };
const data: SuppliersData = { suppliers: [sydney, toronto, oldSpelling], unlinked: { owed: 700, lots: 2 } };

describe('summaries', () => {
  it('owed, lots unpaid and the total (with lots with no supplier)', () => {
    const s = summarise(sydney);
    expect(s.owed).toBe(8000);
    expect(unpaidText(s)).toBe('1 lot unpaid');
    expect(unpaidText(summarise(toronto))).toBe('All paid');
    expect(totalOwed(data)).toBe(8000 + 0 + 500 + 700);
  });
  it('countries: chips, other spellings, and "Set country"', () => {
    expect(supplierCountry('United States')).toBe('USA');
    expect(supplierCountry('south korea')).toBe('Korea');
    expect(supplierCountry('Bangladesh')).toBe('Bangladesh');
    expect(supplierCountry('Bngladesh')).toBeNull();
    expect(supplierCountry('')).toBeNull();
  });
  it('reads the database answer (numbers come back as text)', () => {
    const parsed = toSuppliersData({
      suppliers: [{ id: 'a', name: 'A', country: 'India', phone: '', opening: '0', lots: [{ id: 'l', code: 'L-1', lot_date: '2026-11-14', due: '1250.50', landed: '1250.50' }], payments: [] }],
      unlinked: { owed: '10', lots: 1 },
    });
    expect(parsed.suppliers[0].lots[0].due).toBe(1250.5);
    expect(parsed.suppliers[0].phone).toBeNull();
    expect(parsed.unlinked).toEqual({ owed: 10, lots: 1 });
  });
});

describe('screens render from made-up data with no network call', () => {
  const noop = () => undefined;
  let fetchSpy: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchSpy = vi.fn(() => Promise.reject(new Error('no network in this test')));
    vi.stubGlobal('fetch', fetchSpy);
    // The admin theme switch asks the phone for its light / dark setting.
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const html = (node: JSX.Element) => renderToStaticMarkup(
      <ThemeProvider>
        <MemoryRouter>{node}</MemoryRouter>
      </ThemeProvider>
    );

  it('Suppliers list', () => {
    const out = html(<SuppliersListScreen summaries={data.suppliers.map(summarise)} total={totalOwed(data)} unlinked={data.unlinked} onOpenSupplier={noop} onAdd={noop} />);
    expect(out).toContain('Total owed');
    expect(out).toContain('৳9,200');
    expect(out).toContain('Sydney supplier');
    expect(out).toContain('1 lot unpaid');
    expect(out).toContain('USA');
    expect(out).toContain('Set country');
    expect(out).toContain('No supplier picked');
    expect(out.match(/adm-btn--primary/g)).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('Supplier page', () => {
    const out = html(<SupplierScreen summary={summarise(sydney)} onBack={noop} onPay={noop} onDelete={noop} onSetCountry={noop} />);
    expect(out).toContain('Still owed');
    expect(out).toContain('৳8,000');
    expect(out).toContain('6 Dec 2026, from Cash. L-003 paid, L-004 ৳2,000');
    expect(out).toContain('৳8,000 left');
    expect(out).toContain('>Paid<');
    expect(out.match(/adm-btn--primary/g)).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('Review screen, with a credit line when paying more than owed', () => {
    const preview = previewPayment(0, [L3, L4], [], { amount: 14000, paid_on: '2026-12-06' });
    const out = html(
      <ReviewScreen supplierName="Sydney supplier" amount={14000} account={{ id: 'c', name: 'Cash', balance: 64200 }} date="2026-12-06" preview={preview} onBack={noop} onSave={noop} saving={false} error={null} />
    );
    expect(out).toContain('Paying Sydney supplier');
    expect(out).toContain('Oldest lot first');
    expect(out).toContain('Fully paid');
    expect(out).toContain('Owed before');
    expect(out).toContain('৳13,000');
    expect(out).toContain('Credit with this supplier');
    expect(out).toContain('৳1,000');
    expect(out).toContain('Cash after');
    expect(out).toContain('৳50,200');
    expect(out.match(/adm-btn--primary/g)).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('Payment form and Add supplier', () => {
    const summaries = data.suppliers.map(summarise);
    const form = html(
      <PayFormScreen
        summaries={summaries}
        fixedSupplier
        draft={{ supplierId: 's1', amount: '5000', accountId: 'c', date: '2026-12-06', note: '' }}
        onChange={noop}
        accounts={[{ id: 'c', name: 'Cash', balance: 1 }, { id: 'b', name: 'bKash', balance: 1 }, { id: 'k', name: 'Bank', balance: 1 }]}
        today="2026-12-06"
        onBack={noop}
        onReview={noop}
        canReview
      />
    );
    expect(form).toContain('Owed ৳8,000');
    expect(form).toMatch(/inputmode="decimal"/i);
    expect(form).toContain('Paying more than owed?');
    const add = html(<AddSupplierScreen mode="add" draft={{ name: '', country: null, phone: '' }} onChange={noop} onBack={noop} onSave={noop} saving={false} error={null} />);
    expect(add).toContain('Every lot you buy from this supplier gets this country automatically. You never type it again.');
    expect(add.match(/role="radio"/g)).toHaveLength(8);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
