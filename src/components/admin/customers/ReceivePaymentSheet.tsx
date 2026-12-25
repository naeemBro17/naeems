import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useToast } from '../../../hooks/useToast';
import { dhakaToday } from '../../../lib/inventory/api';
import { addDuePayment } from '../../../lib/money/api';
import { moneyText, parseAmount } from '../../../lib/money/format';
import { addOrderPayment, PAID_NOW_METHODS, PAYMENT_METHOD_NAMES, type PaymentMethodId } from '../../../lib/payments';
import type { CustomerPageOrder } from '../../../lib/customerProfileApi';
import { receiveCustomerPayment, SPREAD_NOT_READY } from '../../../lib/customerPayments';
import { chosenProblem, dueOrdersOldestFirst, planPaymentSpread, sumChosen, type DueOrder, type SpreadLine } from '../../../lib/paymentSpread';
import { BottomSheet } from '../../shared/BottomSheet';
import { usePayAccounts } from '../money/LotPayments';
import '../../../styles/fix150-payments.css';

type Target = 'orders' | 'previous';
type Mode = 'oldest' | 'chosen';

function shortDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric' });
}

const isVoided = (o: CustomerPageOrder) => o.status === 'cancelled' || o.status === 'returned';
const amountText = (n: number) => String(Math.round(n * 100) / 100);

/**
 * Fix 74.1 / Fix 150: the customer page's "Receive payment". One amount is
 * spread over the customer's due orders, oldest first (website and old
 * Kaarbar orders alike), or over the orders Naeem chooses; money above
 * everything due goes to the customer's wallet. The preview here uses the
 * same rule as the database (customer_receive_payment), which does the
 * real work. The previous balance stays a separate choice with its old
 * behaviour. Until migration-092 is run the sheet says so and offers the
 * old one-payment-on-one-order flow.
 */
export function ReceivePaymentSheet({
  isOpen,
  onClose,
  customerKey,
  phone,
  previous,
  orders,
  canPayPrevious,
  canPayOrders,
  spreadReady,
  onSaved,
}: {
  isOpen: boolean;
  onClose: () => void;
  customerKey: string;
  phone: string;
  previous: number;
  orders: readonly CustomerPageOrder[];
  canPayPrevious: boolean;
  canPayOrders: boolean;
  /** false = migration-092 is not run: the old one-order flow. */
  spreadReady: boolean;
  onSaved: () => void;
}) {
  const { showToast } = useToast();
  const accounts = usePayAccounts();
  const [missing, setMissing] = useState(false);
  const notReady = !spreadReady || missing;

  const dues = useMemo<(DueOrder & { order: CustomerPageOrder })[]>(
    () =>
      dueOrdersOldestFirst(
        orders
          .filter((o) => !isVoided(o) && (o.due ?? 0) > 0)
          .map((o) => ({ id: o.id, order_number: o.order_number, created_at: o.created_at, due: o.due ?? 0, kaarbar: o.source === 'kaarbar', order: o }))
      ),
    [orders]
  );
  const totalDue = useMemo(() => sumChosen(dues.map((d) => ({ id: d.id, amount: d.due }))), [dues]);
  const hasSiteOrder = orders.some((o) => !isVoided(o) && o.source !== 'kaarbar');
  // Old flow (fallback): website orders only, one at a time, as before Fix 150.
  const siteUnpaid = useMemo(() => dues.filter((d) => !d.kaarbar), [dues]);

  const showPrevious = canPayPrevious && previous > 0;
  const showOrders = canPayOrders && (notReady ? siteUnpaid.length > 0 : orders.some((o) => !isVoided(o)));

  const [picked, setPicked] = useState<Target | null>(null);
  const target: Target | null = picked ?? (showOrders ? 'orders' : showPrevious ? 'previous' : null);
  const [mode, setMode] = useState<Mode>('oldest');
  const [typed, setTyped] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Map<string, string>>(new Map());
  const [oldOrderId, setOldOrderId] = useState<string | null>(null);
  const [accountId, setAccountId] = useState('');
  const [method, setMethod] = useState<PaymentMethodId>('bkash');
  const [date, setDate] = useState(dhakaToday());
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!accountId && accounts.length > 0) setAccountId(accounts[0].id);
  }, [accounts, accountId]);

  const oldOrder = siteUnpaid.find((d) => d.id === oldOrderId) ?? siteUnpaid[0] ?? null;
  const prefill =
    target === 'previous' ? previous : notReady ? (oldOrder?.due ?? 0) : totalDue;
  const amountRaw = typed ?? (prefill > 0 ? amountText(prefill) : '');
  const typedValue = parseAmount(amountRaw);

  const chosenLines: SpreadLine[] = dues
    .filter((d) => chosen.has(d.id))
    .map((d) => ({ id: d.id, amount: parseAmount(chosen.get(d.id) ?? '') ?? 0 }));
  const chosenSum = sumChosen(chosenLines);
  const problem = mode === 'chosen' ? chosenProblem(dues, chosenLines) : null;
  const value = target === 'orders' && !notReady && mode === 'chosen' ? chosenSum : typedValue;
  const plan = planPaymentSpread(dues, mode === 'oldest' && typedValue !== null ? typedValue : 0);
  const walletWithoutHome = mode === 'oldest' && plan.toWallet > 0 && !hasSiteOrder;

  const close = () => {
    setPicked(null);
    setTyped(null);
    setChosen(new Map());
    setMode('oldest');
    setOldOrderId(null);
    setNote('');
    setDate(dhakaToday());
    onClose();
  };

  const pick = (t: Target) => {
    setPicked(t);
    setTyped(null);
  };

  const toggleChosen = (d: DueOrder) => {
    setChosen((prev) => {
      const next = new Map(prev);
      if (next.has(d.id)) next.delete(d.id);
      else next.set(d.id, amountText(d.due));
      return next;
    });
  };

  const paidAt = date === dhakaToday() ? null : `${date}T12:00:00+06:00`;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!target) return;
    if (value === null || value <= 0) {
      showToast('Type an amount above 0', 'error');
      return;
    }
    if (problem) {
      showToast(problem, 'error');
      return;
    }
    setSaving(true);
    if (target === 'previous') {
      const answer = await addDuePayment({ phone, amount: value, accountId, date, note });
      setSaving(false);
      if (!answer.ok) {
        showToast(answer.error ?? 'Could not save', 'error');
        return;
      }
      showToast(`Previous balance paid: ${moneyText(value)}`);
    } else if (notReady) {
      if (!oldOrder) {
        setSaving(false);
        return;
      }
      const { error } = await addOrderPayment(oldOrder.id, { amount: value, method, trxId: '', paidAt, note, kind: 'payment' });
      setSaving(false);
      if (error) {
        showToast(error, 'error');
        return;
      }
      showToast(`Payment of ${moneyText(value)} saved on ${oldOrder.order_number}`);
    } else {
      const answer = await receiveCustomerPayment({
        customerKey,
        amount: value,
        method,
        paidAt,
        note,
        allocations: mode === 'chosen' ? chosenLines : null,
      });
      setSaving(false);
      if (!answer.ok) {
        if (answer.missing) {
          setMissing(true);
          setTyped(null);
        }
        showToast(answer.error, 'error');
        return;
      }
      showToast(answer.number ? `Payment #${answer.number} saved` : 'Payment saved');
    }
    onSaved();
    close();
  };

  const orderLabel = (d: DueOrder & { order: CustomerPageOrder }) => (
    <span className="l__main">
      #{d.order_number}
      {d.kaarbar && <span className="cx-kb">Kaarbar</span>}
      <small>{shortDay(d.created_at)}</small>
    </span>
  );

  const canSave = value !== null && value > 0 && !problem && !walletWithoutHome && !saving;

  return (
    <BottomSheet isOpen={isOpen} onClose={close} title="Receive payment" panelClassName="km-sheet">
      <form className="cx-sheet-body" onSubmit={(e) => void save(e)} noValidate data-own-save data-testid="customer-receive-sheet">
        {!showPrevious && !showOrders && <p className="inv-muted">Nothing is due from this customer.</p>}

        {notReady && canPayOrders && (
          <p className="spread-note" role="status" data-testid="spread-not-ready">
            {SPREAD_NOT_READY}
          </p>
        )}

        {showPrevious && showOrders && (
          <div className="cx-sheet-orders">
            <button type="button" className="cx-sheet-order" aria-pressed={target === 'orders'} onClick={() => pick('orders')} data-testid="customer-pay-orders">
              <span>Orders</span>
              <b>{moneyText(notReady ? (oldOrder?.due ?? 0) : totalDue)} due</b>
            </button>
            <button type="button" className="cx-sheet-order" aria-pressed={target === 'previous'} onClick={() => pick('previous')} data-testid="customer-pay-previous">
              <span>Previous balance</span>
              <b>{moneyText(previous)}</b>
            </button>
          </div>
        )}
        {showPrevious && !showOrders && (
          <button type="button" className="cx-sheet-order" aria-pressed onClick={() => pick('previous')} data-testid="customer-pay-previous">
            <span>Previous balance</span>
            <b>{moneyText(previous)}</b>
          </button>
        )}

        {target === 'orders' && notReady && (
          <>
            <p className="cx-sheet-title">Unpaid orders, oldest first</p>
            <div className="cx-sheet-orders">
              {siteUnpaid.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className="cx-sheet-order"
                  aria-pressed={oldOrder?.id === d.id}
                  onClick={() => {
                    setOldOrderId(d.id);
                    setTyped(null);
                  }}
                  data-testid="customer-pay-order"
                >
                  <span>
                    Order #{d.order_number}
                    <span className="cx-sheet-sub">{shortDay(d.created_at)}</span>
                  </span>
                  <b>{moneyText(d.due)} due</b>
                </button>
              ))}
            </div>
          </>
        )}

        {target && (
          <>
            <label className="form-field spread-amount">
              <span className="form-label">Amount</span>
              <input
                className="form-input"
                inputMode="decimal"
                value={target === 'orders' && !notReady && mode === 'chosen' ? amountText(chosenSum) : amountRaw}
                readOnly={target === 'orders' && !notReady && mode === 'chosen'}
                onChange={(e) => setTyped(e.target.value)}
                aria-label="Amount received"
                data-testid="spread-amount"
              />
            </label>
            <div className="inv-fields">
              {target === 'previous' ? (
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
              <label className="form-field">
                <span className="form-label">Date</span>
                <input className="form-input" type="date" value={date} max={dhakaToday()} onChange={(e) => setDate(e.target.value)} aria-label="Date received" />
              </label>
            </div>
            <label className="form-field">
              <span className="form-label">Note</span>
              <input className="form-input" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Payment note" />
            </label>

            {target === 'orders' && !notReady && (
              <>
                <div className="spread-seg" role="group" aria-label="How to spread the payment">
                  <button type="button" aria-pressed={mode === 'oldest'} onClick={() => setMode('oldest')} data-testid="spread-oldest">
                    Oldest first
                  </button>
                  <button
                    type="button"
                    aria-pressed={mode === 'chosen'}
                    onClick={() => {
                      setMode('chosen');
                      if (chosen.size === 0) setChosen(new Map(dues.map((d) => [d.id, amountText(d.due)])));
                    }}
                    disabled={dues.length === 0}
                    data-testid="spread-chosen"
                  >
                    Choose orders
                  </button>
                </div>

                {mode === 'oldest' ? (
                  (plan.lines.length > 0 || plan.toWallet > 0) && (
                    <div className="spread-list" data-testid="spread-preview">
                      {plan.lines.map((line) => {
                        const d = dues.find((x) => x.id === line.id);
                        return d ? (
                          <div key={line.id} className="l" data-testid="spread-line">
                            {orderLabel(d)}
                            <b>{moneyText(line.amount)}</b>
                          </div>
                        ) : null;
                      })}
                      {plan.toWallet > 0 && (
                        <div className="l l--muted" data-testid="spread-wallet">
                          <span className="l__main">To wallet</span>
                          <b>{moneyText(plan.toWallet)}</b>
                        </div>
                      )}
                    </div>
                  )
                ) : (
                  <div className="spread-list" data-testid="spread-choose">
                    {dues.map((d) => (
                      <div key={d.id} className="l" data-testid="spread-choose-line">
                        <label className="l__pick">
                          <input type="checkbox" checked={chosen.has(d.id)} onChange={() => toggleChosen(d)} aria-label={`Pay order #${d.order_number}`} />
                          {orderLabel(d)}
                        </label>
                        <input
                          className="form-input"
                          inputMode="decimal"
                          value={chosen.get(d.id) ?? ''}
                          disabled={!chosen.has(d.id)}
                          placeholder={amountText(d.due)}
                          onChange={(e) => setChosen((prev) => new Map(prev).set(d.id, e.target.value))}
                          aria-label={`Amount for order #${d.order_number}`}
                        />
                      </div>
                    ))}
                  </div>
                )}
                {problem && chosen.size > 0 && <p className="spread-warn">{problem}</p>}
                {walletWithoutHome && (
                  <p className="spread-warn" data-testid="spread-no-wallet">
                    This customer has only old Kaarbar orders, so extra money can&apos;t go to the wallet. Type {moneyText(totalDue)} or less.
                  </p>
                )}
                <p className="spread-note">
                  Money is used on the oldest due order first. Extra goes to the wallet only after every due order is paid. A payment cannot be edited; delete it and add it
                  again.
                </p>
              </>
            )}

            <button type="submit" className="km-btn km-btn--orange" disabled={!canSave} data-testid="customer-receive-save">
              {saving ? (
                <span className="spinner" aria-hidden="true" />
              ) : target === 'orders' && !notReady ? (
                `Receive ${value !== null && value > 0 ? moneyText(value) : ''}`.trim()
              ) : (
                'Save payment'
              )}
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
