import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useToast } from '../../../hooks/useToast';
import { dhakaToday } from '../../../lib/inventory/api';
import { addDuePayment } from '../../../lib/money/api';
import { moneyText, parseAmount } from '../../../lib/money/format';
import { addOrderPayment, PAID_NOW_METHODS, PAYMENT_METHOD_NAMES, type PaymentMethodId } from '../../../lib/payments';
import type { CustomerPageOrder } from '../../../lib/customerProfileApi';
import { BottomSheet } from '../../shared/BottomSheet';
import { usePayAccounts } from '../money/LotPayments';

type Target = { kind: 'previous' } | { kind: 'order'; orderId: string };

function shortDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * Fix 74.1: the customer page's "Receive payment". It offers what the due
 * card already did, in one place: a payment of the previous balance
 * (money_add_due_payment, as the due card's form) and a payment on one of
 * their unpaid website orders, oldest first (admin_add_order_payment, as
 * the order page). One payment goes to one place; nothing is split over
 * several orders. Old Kaarbar orders are paid through the previous balance,
 * as before.
 */
export function ReceivePaymentSheet({
  isOpen,
  onClose,
  phone,
  previous,
  orders,
  canPayPrevious,
  canPayOrders,
  onSaved,
}: {
  isOpen: boolean;
  onClose: () => void;
  phone: string;
  previous: number;
  orders: readonly CustomerPageOrder[];
  canPayPrevious: boolean;
  canPayOrders: boolean;
  onSaved: () => void;
}) {
  const { showToast } = useToast();
  const accounts = usePayAccounts();
  const unpaid = useMemo(
    () =>
      orders
        .filter((o) => o.source !== 'kaarbar' && o.status !== 'cancelled' && o.status !== 'returned' && (o.due ?? 0) > 0)
        .sort((a, b) => a.created_at.localeCompare(b.created_at)),
    [orders]
  );
  const showPrevious = canPayPrevious && previous > 0;
  const showOrders = canPayOrders && unpaid.length > 0;
  const firstTarget = (): Target | null =>
    showPrevious ? { kind: 'previous' } : showOrders ? { kind: 'order', orderId: unpaid[0].id } : null;

  // null = not picked yet: the first place, and the whole of what is due there.
  const [picked, setPicked] = useState<Target | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [accountId, setAccountId] = useState('');
  const [method, setMethod] = useState<PaymentMethodId>('bkash');
  const [date, setDate] = useState(dhakaToday());
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  const dueOf = (t: Target | null): number =>
    !t ? 0 : t.kind === 'previous' ? previous : (unpaid.find((o) => o.id === t.orderId)?.due ?? 0);

  const target = picked ?? firstTarget();
  const amount = typed ?? (target ? String(Math.round(dueOf(target) * 100) / 100) : '');
  const setAmount = (value: string) => setTyped(value);

  const pick = (t: Target) => {
    setPicked(t);
    setTyped(null);
  };

  const close = () => {
    setPicked(null);
    setTyped(null);
    setNote('');
    setDate(dhakaToday());
    onClose();
  };

  useEffect(() => {
    if (!accountId && accounts.length > 0) setAccountId(accounts[0].id);
  }, [accounts, accountId]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!target) return;
    const value = parseAmount(amount);
    if (value === null || value <= 0) {
      showToast('Type an amount above 0', 'error');
      return;
    }
    setSaving(true);
    if (target.kind === 'previous') {
      const answer = await addDuePayment({ phone, amount: value, accountId, date, note });
      setSaving(false);
      if (!answer.ok) {
        showToast(answer.error ?? 'Could not save', 'error');
        return;
      }
      showToast(`Previous balance paid: ${moneyText(value)}`);
    } else {
      const order = unpaid.find((o) => o.id === target.orderId);
      const { error } = await addOrderPayment(target.orderId, {
        amount: value,
        method,
        trxId: '',
        paidAt: date === dhakaToday() ? null : `${date}T12:00:00+06:00`,
        note,
        kind: 'payment',
      });
      setSaving(false);
      if (error) {
        showToast(error, 'error');
        return;
      }
      showToast(`Payment of ${moneyText(value)} saved on ${order?.order_number ?? 'the order'}`);
    }
    onSaved();
    close();
  };

  return (
    <BottomSheet isOpen={isOpen} onClose={close} title="Receive payment" panelClassName="km-sheet">
      <form className="cx-sheet-body" onSubmit={(e) => void save(e)} noValidate data-own-save data-testid="customer-receive-sheet">
        {!showPrevious && !showOrders && <p className="inv-muted">Nothing is due from this customer.</p>}

        {showPrevious && (
          <>
            <p className="cx-sheet-title">Previous balance</p>
            <button
              type="button"
              className="cx-sheet-order"
              aria-pressed={target?.kind === 'previous'}
              onClick={() => pick({ kind: 'previous' })}
              data-testid="customer-pay-previous"
            >
              <span>Previous balance</span>
              <b>{moneyText(previous)}</b>
            </button>
          </>
        )}

        {showOrders && (
          <>
            <p className="cx-sheet-title">Unpaid orders, oldest first</p>
            <div className="cx-sheet-orders">
              {unpaid.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  className="cx-sheet-order"
                  aria-pressed={target?.kind === 'order' && target.orderId === o.id}
                  onClick={() => pick({ kind: 'order', orderId: o.id })}
                  data-testid="customer-pay-order"
                >
                  <span>
                    Order #{o.order_number}
                    <span className="cx-sheet-sub">
                      {shortDay(o.created_at)}
                    </span>
                  </span>
                  <b>{moneyText(o.due ?? 0)} due</b>
                </button>
              ))}
            </div>
          </>
        )}

        {target && (
          <>
            <div className="inv-fields">
              <label className="form-field">
                <span className="form-label">Amount</span>
                <input className="form-input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount received" />
              </label>
              {target.kind === 'previous' ? (
                <label className="form-field">
                  <span className="form-label">Into</span>
                  <select className="form-input" value={accountId} onChange={(e) => setAccountId(e.target.value)} aria-label="Into account">
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <label className="form-field">
                  <span className="form-label">Paid by</span>
                  <select className="form-input" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethodId)} aria-label="Paid by">
                    {PAID_NOW_METHODS.map((m) => (
                      <option key={m} value={m}>
                        {PAYMENT_METHOD_NAMES[m]}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <div className="inv-fields">
              <label className="form-field">
                <span className="form-label">Date</span>
                <input className="form-input" type="date" value={date} max={dhakaToday()} onChange={(e) => setDate(e.target.value)} aria-label="Date received" />
              </label>
              <label className="form-field">
                <span className="form-label">Note</span>
                <input className="form-input" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Payment note" />
              </label>
            </div>
            <button type="submit" className="km-btn km-btn--dark" disabled={saving} data-testid="customer-receive-save">
              {saving ? <span className="spinner" aria-hidden="true" /> : 'Save payment'}
            </button>
          </>
        )}
        <button type="button" className="km-btn" onClick={close}>
          Cancel
        </button>
      </form>
    </BottomSheet>
  );
}
