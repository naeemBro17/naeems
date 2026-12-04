import { describe, expect, it } from 'vitest';
import { balanceView, initialsOf, prettyPhone, runningBalances, type BalanceOrder } from './customerBalance';
import { customerSince, hasRole, matchOrders, nameProblem, numberForRole } from './customerProfile';

describe('Fix 74.1 balanceView', () => {
  it('owes money: red, "to receive"', () => {
    expect(balanceView({ due: 1200, credit: 0, wallet: 0 })).toEqual({ tone: 'due', amount: 1200, word: 'to receive', walletAside: 0 });
  });

  it('owes and has wallet money: the wallet is a small line aside', () => {
    expect(balanceView({ due: 500, credit: 0, wallet: 300 })).toEqual({ tone: 'due', amount: 500, word: 'to receive', walletAside: 300 });
  });

  it('wallet only: green, "in advance"', () => {
    expect(balanceView({ due: 0, credit: 0, wallet: 3000 })).toEqual({ tone: 'advance', amount: 3000, word: 'in advance', walletAside: 0 });
  });

  it('credit only: green, "in advance"', () => {
    expect(balanceView({ due: 0, credit: 250.5, wallet: 0 })).toMatchObject({ tone: 'advance', amount: 250.5 });
  });

  it('nothing either way: grey, "settled"', () => {
    expect(balanceView({ due: 0, credit: 0, wallet: 0 })).toEqual({ tone: 'settled', amount: 0, word: 'settled', walletAside: 0 });
    expect(balanceView({ due: -5, credit: -1, wallet: 0 }).tone).toBe('settled');
  });
});

describe('Fix 74.1 runningBalances', () => {
  const orders: BalanceOrder[] = [
    { id: 'c', created_at: '2026-12-03T10:00:00Z', status: 'delivered', due: 300 },
    { id: 'a', created_at: '2026-12-01T10:00:00Z', status: 'delivered', due: 1000 },
    { id: 'b', created_at: '2026-12-02T10:00:00Z', status: 'cancelled', due: 700 },
  ];

  it('adds each order oldest first; a cancelled order adds nothing', () => {
    const bal = runningBalances(orders, 0);
    expect(bal.get('a')).toBe(1000);
    expect(bal.get('b')).toBe(1000);
    expect(bal.get('c')).toBe(1300);
  });

  it('starts from the previous balance', () => {
    const bal = runningBalances(orders, 450);
    expect(bal.get('a')).toBe(1450);
    expect(bal.get('c')).toBe(1750);
  });

  it("the newest order's Bal equals everything still due", () => {
    const totalDue = 450 + orders.filter((o) => o.status !== 'cancelled').reduce((s, o) => s + (o.due ?? 0), 0);
    expect(runningBalances(orders, 450).get('c')).toBe(totalDue);
  });
});

describe('Fix 74.1 initials and phone', () => {
  it('initials', () => {
    expect(initialsOf('Tayeba Tasnim Roza')).toBe('TT');
    expect(initialsOf('মেগবা')).toBe('ম');
    expect(initialsOf('')).toBe('?');
    expect(initialsOf('  farhana  ')).toBe('F');
  });

  it('prettyPhone', () => {
    expect(prettyPhone('01712345678')).toBe('01712-345678');
    expect(prettyPhone('+880 1712')).toBe('+880 1712');
  });
});

describe('Fix 74.1 number roles (delivery / WhatsApp / reminder number)', () => {
  const main = '01712345678';
  const numbers = ['01812345678', '01912345678'];

  it('no role picked: the main number', () => {
    expect(numberForRole({ delivery: null, whatsapp: null }, 'whatsapp', main, numbers)).toBe(main);
  });

  it('the reminder goes to the number picked for WhatsApp', () => {
    expect(numberForRole({ delivery: null, whatsapp: '01812345678' }, 'whatsapp', main, numbers)).toBe('01812345678');
  });

  it('a removed number gives its role back to the main number', () => {
    expect(numberForRole({ delivery: '01555555555', whatsapp: null }, 'delivery', main, numbers)).toBe(main);
  });

  it('one number may hold both roles; each role has exactly one number', () => {
    const roles = { delivery: '01912345678', whatsapp: '01912345678' };
    expect(hasRole(roles, 'delivery', '01912345678', main, numbers)).toBe(true);
    expect(hasRole(roles, 'whatsapp', '01912345678', main, numbers)).toBe(true);
    expect(hasRole(roles, 'delivery', main, main, numbers)).toBe(false);
    expect(hasRole({ delivery: null, whatsapp: null }, 'delivery', main, main, numbers)).toBe(true);
  });
});

describe('Fix 74.1 profile helpers', () => {
  it('name rule: 2 to 80 characters after trimming', () => {
    expect(nameProblem(' a ')).not.toBeNull();
    expect(nameProblem('Al')).toBeNull();
    expect(nameProblem('x'.repeat(81))).not.toBeNull();
  });

  it('customer since: the earlier of first order and joining', () => {
    expect(customerSince('2025-09-10T10:00:00Z', '2026-10-01T10:00:00Z')).toMatch(/^Sept? 2025$/);
    expect(customerSince(null, '2026-10-01T10:00:00Z')).toMatch(/^Oct 2026$/);
    expect(customerSince(null, null)).toBeNull();
  });

  it('order search: number, private note, product names', () => {
    const orders = [
      { id: '1', order_number: 'NM-8483', note: 'Paid by sister' },
      { id: '2', order_number: 'NM-9000', note: null },
    ];
    const names = new Map([['2', 'CeraVe Foaming Cleanser 236ml']]);
    expect(matchOrders(orders, '8483', names).map((o) => o.id)).toEqual(['1']);
    expect(matchOrders(orders, 'sister', names).map((o) => o.id)).toEqual(['1']);
    expect(matchOrders(orders, 'cerave', names).map((o) => o.id)).toEqual(['2']);
    expect(matchOrders(orders, ' ', names)).toHaveLength(2);
  });
});

describe('Fix 74.1 profile route', () => {
  it('parses /admin/customers/:key/profile and goes back to the customer page', async () => {
    const { parseAdminSubPage, subPageFallback, adminPath, canOpenSubPage } = await import('./adminPages');
    const page = parseAdminSubPage('/admin/customers/p%3Aabc/profile');
    expect(page).toEqual({ kind: 'customer-profile', customerKey: 'p:abc' });
    if (page && page !== 'unknown') {
      expect(subPageFallback(page)).toBe('/admin/customers/p%3Aabc');
      expect(canOpenSubPage(page, { isAdmin: false, can: (p) => p === 'view_customers' })).toBe(true);
    }
    expect(adminPath.customerProfile('ph:01712345678')).toBe('/admin/customers/ph%3A01712345678/profile');
    const url = new URL(adminPath.newOrderFor('p:abc', '01712345678', '01812345678'), 'https://x.test');
    expect(url.pathname).toBe('/admin/orders/new');
    expect(url.searchParams.get('customer')).toBe('p:abc');
    expect(url.searchParams.get('phone')).toBe('01812345678');
  });
});
