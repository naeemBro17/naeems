import { describe, expect, it } from 'vitest';
import { customerBalanceLink, DEFAULT_REMINDER_TEMPLATE, firstName, reminderMessage, reminderTemplate } from './money/format';
import { isAllPaid, readBalance } from './balanceLink';
import { BALANCE_PAID_MESSAGE } from '../pages/BalancePage';
import { COVERED_BY_OPENING_TEXT, payoutAmountText, payoutPill, type PayoutItem } from './payouts';

// Fix 94: the due reminder's wording and its link to the balance page
// (every unpaid order). The database side is e2e/sql/fix-94.sql.

const OLD_SAVED = "Hello {name},\nYou have Tk. {due} left to pay as on {date}.\nThank you!\n– Naeem's - SkinScience\nView your orders: {link}";

describe('Fix 94 — the reminder message', () => {
  const link = customerBalanceLink('https://naeems-all.vercel.app/', 'a'.repeat(64));

  it('the link is our own balance page', () => {
    expect(link).toBe(`https://naeems-all.vercel.app/balance/${'a'.repeat(64)}`);
  });

  it('the exact new wording, first name, ৳ amount, payment number', () => {
    expect(reminderMessage(DEFAULT_REMINDER_TEMPLATE, { name: 'Rahima Akter', due: 1250, date: '2026-12-15', link, number: '01778852350' })).toBe(
      `Hi Rahima, this is NAEEM'S. A friendly reminder that ৳1,250 is still due on your orders. You can see the details here: ${link}\n` +
        'You can pay by bKash or Nagad to 01778852350. Thank you for shopping with us.'
    );
  });

  it('Bangladeshi grouping for big amounts', () => {
    expect(reminderMessage(DEFAULT_REMINDER_TEMPLATE, { name: 'A', due: 125000, date: '2026-12-15', link, number: '0' })).toContain('৳1,25,000 is still due');
  });

  it('the old saved Kaarbar-style text is replaced by the new wording', () => {
    expect(reminderTemplate(OLD_SAVED)).toBe(DEFAULT_REMINDER_TEMPLATE);
    const text = reminderMessage(OLD_SAVED, { name: 'Rahima', due: 500, date: '2026-12-15', link, number: '01778852350' });
    expect(text).not.toContain('Tk.');
    expect(text).not.toContain('left to pay');
    expect(text.startsWith("Hi Rahima, this is NAEEM'S.")).toBe(true);
  });

  it('a new custom text is kept', () => {
    expect(reminderTemplate('Dear {name}, ৳{due} please. {link}')).toBe('Dear {name}, ৳{due} please. {link}');
  });

  it('no em dashes in the wording', () => {
    expect(DEFAULT_REMINDER_TEMPLATE).not.toMatch(/[—–]/);
    expect(BALANCE_PAID_MESSAGE).toBe('Hi, I have paid ৳ for my balance.');
  });

  it('first name: the first word, "there" when empty', () => {
    expect(firstName('  Nusrat Jahan Mim ')).toBe('Nusrat');
    expect(firstName('')).toBe('there');
  });

  it('no link (could not be made): only the "see the details" sentence goes, the amount stays', () => {
    expect(reminderMessage(DEFAULT_REMINDER_TEMPLATE, { name: 'Rahima', due: 500, date: '2026-12-15', link: null, number: '01778852350' })).toBe(
      "Hi Rahima, this is NAEEM'S. A friendly reminder that ৳500 is still due on your orders.\n" +
        'You can pay by bKash or Nagad to 01778852350. Thank you for shopping with us.'
    );
  });

  it('no payment number set: that line is left out instead of a blank number', () => {
    const text = reminderMessage(DEFAULT_REMINDER_TEMPLATE, { name: 'A', due: 5, date: '2026-12-15', link, number: '' });
    expect(text).not.toContain('bKash');
    expect(text).toContain(link);
  });
});

describe('Fix 94 — reading the balance page answer', () => {
  it('newest order first, only orders with money due', () => {
    const b = readBalance({
      total: 1890,
      earlier: 450,
      orders: [
        { order_number: 'NM-1', created_at: '2026-12-01T10:00:00Z', total: 1070, paid: 0, due: 1070 },
        { order_number: 'NM-3', created_at: '2026-12-10T10:00:00Z', total: 570, paid: 200, due: 370 },
        { order_number: 'NM-2', created_at: '2026-12-05T10:00:00Z', total: 500, paid: 500, due: 0 },
      ],
    });
    expect(b?.orders.map((o) => o.orderNumber)).toEqual(['NM-3', 'NM-1']);
    expect(b?.orders[0]).toEqual({ orderNumber: 'NM-3', createdAt: '2026-12-10T10:00:00Z', total: 570, paid: 200, due: 370 });
    expect(b?.earlier).toBe(450);
    expect(b?.total).toBe(1890);
    expect(b && isAllPaid(b)).toBe(false);
  });

  it('a wrong link (null answer) is not a balance', () => {
    expect(readBalance(null)).toBeNull();
  });

  it('nothing due = all paid up (a credit too)', () => {
    expect(isAllPaid({ total: 0, earlier: 0, orders: [] })).toBe(true);
    expect(isAllPaid({ total: -200, earlier: -200, orders: [] })).toBe(true);
    expect(isAllPaid({ total: 300, earlier: 300, orders: [] })).toBe(false);
  });
});

describe('Fix 94 — Steadfast payout labels (display only)', () => {
  const line = (id: string, over: Partial<PayoutItem> = {}): PayoutItem => ({
    id,
    payout_id: 'p',
    consignment_id: null,
    invoice: null,
    order_id: null,
    cod_collected: 500,
    delivery_charge: 60,
    cod_fee: 5,
    other_deduction: 0,
    net_paid: 435,
    expected_cod: null,
    match_status: 'to_check',
    match_reason: 'order_not_found',
    note: null,
    line_kind: 'order',
    ...over,
  });

  it('a Jul–Sep payout booked on Steadfast reads "Matched (before opening balance)"', () => {
    const july = { paid_at: '2026-07-12T05:25:04Z', items: [line('a'), line('b')], parcel_count: 2, total_amount: 870 };
    expect(payoutPill(july, '2026-11-13')).toEqual({ tone: 'green', text: 'Matched (before opening balance)' });
    expect(COVERED_BY_OPENING_TEXT).toBe('Matched (before opening balance)');
  });

  it('after the opening balance it stays "Booked on Steadfast"', () => {
    const dec = { paid_at: '2026-12-01T05:00:00Z', items: [line('a')], parcel_count: 1, total_amount: 435 };
    expect(payoutPill(dec, '2026-11-13')).toEqual({ tone: 'grey', text: 'Booked on Steadfast' });
  });

  it('a ৳0 payout says so plainly and is not flagged', () => {
    expect(payoutAmountText(0)).toBe('৳0 (bills equal collections)');
    expect(payoutAmountText(123400)).toBe('৳1,234');
    const site = line('s', { invoice: 'NM-1', order_id: 'o', match_status: 'matched', match_reason: null, cod_collected: 0, net_paid: 0 });
    expect(payoutPill({ paid_at: '2026-12-10T05:00:00Z', items: [site], parcel_count: 1, total_amount: 0 }, '2026-11-13')).toEqual({ tone: 'green', text: 'Matched' });
  });
});
