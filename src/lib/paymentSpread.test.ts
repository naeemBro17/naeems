import { describe, expect, it } from 'vitest';
import { chosenProblem, dueOrdersOldestFirst, planPaymentSpread, sumChosen, type DueOrder } from './paymentSpread';

const order = (id: string, created_at: string, due: number, kaarbar = false): DueOrder => ({
  id,
  order_number: id,
  created_at,
  due,
  kaarbar,
});

// Out of order on purpose: the plan sorts them oldest first.
const dues: DueOrder[] = [
  order('NM-3320', '2026-12-20T10:00:00Z', 850),
  order('SS-0012', '2026-09-01T10:00:00Z', 650, true),
  order('NM-3314', '2026-12-10T10:00:00Z', 1490),
  order('NM-3310', '2026-11-30T10:00:00Z', 750),
];

describe('Fix 150: planPaymentSpread', () => {
  it('pays the oldest due order first, Kaarbar (SS) included, and sends only the extra to the wallet', () => {
    const plan = planPaymentSpread(dues, 5000);
    expect(plan.lines).toEqual([
      { id: 'SS-0012', amount: 650 },
      { id: 'NM-3310', amount: 750 },
      { id: 'NM-3314', amount: 1490 },
      { id: 'NM-3320', amount: 850 },
    ]);
    expect(plan.used).toBe(3740);
    expect(plan.toWallet).toBe(1260);
  });

  it('an exact fit leaves nothing for the wallet', () => {
    const plan = planPaymentSpread(dues, 3740);
    expect(plan.lines).toHaveLength(4);
    expect(plan.toWallet).toBe(0);
  });

  it('a smaller amount pays the oldest fully, the next partly and leaves the newer ones untouched', () => {
    const plan = planPaymentSpread(dues, 2000);
    expect(plan.lines).toEqual([
      { id: 'SS-0012', amount: 650 },
      { id: 'NM-3310', amount: 750 },
      { id: 'NM-3314', amount: 600 },
    ]);
    expect(plan.toWallet).toBe(0);
  });

  it('with nothing due everything goes to the wallet', () => {
    expect(planPaymentSpread([], 300)).toEqual({ lines: [], toWallet: 300, used: 0 });
    expect(planPaymentSpread([order('A', '2026-12-01T00:00:00Z', 0)], 300).toWallet).toBe(300);
  });

  it('zero or a negative amount pays nothing', () => {
    expect(planPaymentSpread(dues, 0)).toEqual({ lines: [], toWallet: 0, used: 0 });
    expect(planPaymentSpread(dues, -5)).toEqual({ lines: [], toWallet: 0, used: 0 });
  });

  it('counts to the paisa: no 0.01 drift', () => {
    const three = [
      order('A', '2026-12-01T00:00:00Z', 333.33),
      order('B', '2026-12-02T00:00:00Z', 333.33),
      order('C', '2026-12-03T00:00:00Z', 333.34),
    ];
    const plan = planPaymentSpread(three, 1000.01);
    expect(plan.lines.map((l) => l.amount)).toEqual([333.33, 333.33, 333.34]);
    expect(plan.used).toBe(1000);
    expect(plan.toWallet).toBe(0.01);
    expect(sumChosen(plan.lines) + plan.toWallet).toBe(1000.01);

    const partly = planPaymentSpread(three, 0.1 + 0.2);
    expect(partly.lines).toEqual([{ id: 'A', amount: 0.3 }]);
  });

  it('the same day sorts by order number', () => {
    const same = [order('NM-2', '2026-12-01T00:00:00Z', 10), order('NM-1', '2026-12-01T00:00:00Z', 10)];
    expect(dueOrdersOldestFirst(same).map((o) => o.id)).toEqual(['NM-1', 'NM-2']);
  });
});

describe('Fix 150: choose orders', () => {
  it('adds the picked amounts to the paisa', () => {
    expect(sumChosen([{ id: 'a', amount: 0.1 }, { id: 'b', amount: 0.2 }])).toBe(0.3);
    expect(sumChosen([{ id: 'NM-3314', amount: 1000 }, { id: 'NM-3320', amount: 850 }])).toBe(1850);
    expect(sumChosen([])).toBe(0);
  });

  it('refuses nothing picked, an empty amount, more than the due, or an order that is not due', () => {
    expect(chosenProblem(dues, [])).toBe('Pick at least one order.');
    expect(chosenProblem(dues, [{ id: 'NM-3320', amount: 0 }])).toBe('Type an amount for order #NM-3320.');
    expect(chosenProblem(dues, [{ id: 'NM-3320', amount: 850.01 }])).toBe('Order #NM-3320 has only ৳850 due.');
    expect(chosenProblem(dues, [{ id: 'NM-9999', amount: 10 }])).toBe('One of the chosen orders is not due.');
    expect(chosenProblem(dues, [{ id: 'NM-3320', amount: 850 }, { id: 'SS-0012', amount: 100 }])).toBeNull();
  });
});
