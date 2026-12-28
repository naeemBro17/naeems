import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrderPayment, PaymentSummary } from '../../lib/payments';
import type { OrderWithDetails } from '../../types';

// Fix 161: the "COD via Steadfast" line Steadfast collected keeps its
// method on the Edit payment sheet; every other line keeps its choices.

const update = vi.fn<(id: string, input: { method: string; amount: number }) => Promise<{ error: string | null }>>();

vi.mock('../../lib/supabase', () => ({ supabase: {} }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: () => undefined }) }));
vi.mock('../../lib/payments', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../lib/payments')>();
  return { ...real, updateOrderPayment: (id: string, input: { method: string; amount: number }) => update(id, input) };
});

const { OrderPaymentBlock } = await import('./OrderPaymentBlock');
const { isSteadfastCodLine, STEADFAST_COD_EDIT_HELP } = await import('../../lib/payments');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function payment(over: Partial<OrderPayment>): OrderPayment {
  return {
    id: 'p1',
    order_id: 'o1',
    kind: 'payment',
    amount: 910,
    method: 'cod_steadfast',
    trx_id: null,
    paid_at: '2026-12-01T06:00:00.000Z',
    note: 'Collected by Steadfast on delivery',
    source: 'steadfast_cod',
    created_by_username: null,
    updated_by_username: null,
    customer_payment_id: null,
    customer_payment_number: null,
    ...over,
  };
}

const order = {
  id: 'o1',
  status: 'delivered',
  source: 'website',
  collect_mode: 'cod',
  payment_method: 'cod',
  payment_status: 'paid',
  bkash_trx_id: null,
  steadfast_status: 'delivered',
} as unknown as OrderWithDetails;

const summary: PaymentSummary = { total: 1910, paid: 1910, refunded: 0, due: 0, overpaid: 0, state: 'paid' };

let container: HTMLDivElement;
let root: Root;

function render(payments: OrderPayment[]) {
  act(() =>
    root.render(
      <MemoryRouter>
        <OrderPaymentBlock
          order={order}
          payments={payments}
          summary={summary}
          canRecord
          isAdmin
          onChanged={async () => undefined}
          onConfirmBkash={() => undefined}
          isConfirmingBkash={false}
        />
      </MemoryRouter>
    )
  );
}

const editButton = () => document.querySelector('button[aria-label^="Edit payment"]') as HTMLButtonElement;
const methodGroup = () => document.querySelector('[role="group"][aria-label="How it was paid"]');

beforeEach(() => {
  update.mockReset();
  update.mockResolvedValue({ error: null });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
});

describe('Fix 161: isSteadfastCodLine', () => {
  it('is true only for the line the system records at delivery', () => {
    expect(isSteadfastCodLine({ source: 'steadfast_cod' })).toBe(true);
    for (const source of ['manual', 'mark_paid', 'status_paid', 'store_wallet', 'kaarbar_bill', 'previous_payment'] as const) {
      expect(isSteadfastCodLine({ source })).toBe(false);
    }
  });
});

describe('Fix 161: Edit payment sheet', () => {
  it('shows no method choice and the help text for the Steadfast COD line', () => {
    render([payment({})]);
    act(() => editButton().click());
    expect(methodGroup()).toBeNull();
    expect(document.querySelector('[data-testid="pay-method-fixed"]')?.textContent).toBe('COD via Steadfast');
    expect(document.querySelector('[data-testid="pay-cod-help"]')?.textContent).toBe(STEADFAST_COD_EDIT_HELP);
    expect(document.querySelector('#pay-amount')).not.toBeNull();
    expect(document.querySelector('#pay-date')).not.toBeNull();
  });

  it('saves the Steadfast COD line with its own method', async () => {
    render([payment({})]);
    act(() => editButton().click());
    const form = document.querySelector('form.order-pay__form') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][1].method).toBe('cod_steadfast');
  });

  it('an old Steadfast line already changed to bKash keeps bKash (no money moves between accounts)', async () => {
    render([payment({ method: 'bkash', amount: 1000 })]);
    act(() => editButton().click());
    expect(methodGroup()).toBeNull();
    expect(document.querySelector('[data-testid="pay-method-fixed"]')?.textContent).toBe('bKash');
    expect(document.querySelector('[data-testid="pay-cod-help"]')).toBeNull();
    const form = document.querySelector('form.order-pay__form') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][1].method).toBe('bkash');
    expect(update.mock.calls[0][1].amount).toBe(1000);
  });

  it('keeps the method choice for a manual payment line', () => {
    render([payment({ source: 'manual', method: 'bkash', note: null, amount: 1000 })]);
    act(() => editButton().click());
    expect(methodGroup()).not.toBeNull();
    expect(document.querySelector('[data-testid="pay-method-fixed"]')).toBeNull();
    expect(document.querySelector('[data-testid="pay-cod-help"]')).toBeNull();
  });

  it('keeps the method choice for Add payment', () => {
    render([payment({})]);
    const add = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Add payment') as HTMLButtonElement;
    act(() => add.click());
    expect(methodGroup()).not.toBeNull();
    expect(document.querySelector('[data-testid="pay-cod-help"]')).toBeNull();
  });
});
