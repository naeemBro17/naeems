// Batch 32 Part 1 — the payment section of New order and Edit order:
//   1. Paid now (৳, default 0) + "Full amount"; when more than 0, how it was
//      paid (bKash · Nagad · Cash · Bank) and an optional TrxID;
//   2. The rest ৳X — Collect on delivery (the courier collects it) or
//      Customer pays later (the courier collects ৳0, it stays due);
//   3. a live summary: Paid now · Courier collects (COD) · Due after delivery.
// The numbers come from lib/paymentPlan.ts; the COD rule itself is the one
// shared with the steadfast function (supabase/functions/_shared/cod.ts).
import { formatTaka } from '../../lib/format';
import { MoneyInput } from '../shared/MoneyInput';
import { PAID_NOW_METHODS, PAYMENT_METHOD_NAMES, type PaymentMethodId } from '../../lib/payments';
import { type CollectMode, type PaymentPlan } from '../../lib/paymentPlan';

/** Fix 166: the staff forms' shorter words (invoices keep COLLECT_MODE_LABELS). */
const SHORT_MODE_LABELS: Record<CollectMode, string> = { cod: 'On delivery', pay_later: 'Pay later' };

const MODES: CollectMode[] = ['cod', 'pay_later'];

interface PaymentSectionProps {
  idPrefix: string;
  total: number;
  plan: PaymentPlan;
  /** What earlier payments on the order add up to (Edit order only). */
  alreadyPaid?: number;
  /** Whether a payment can be typed here (Edit order needs "Change order
   *  status"; New order always can). */
  canAddPayment?: boolean;
  paidNowInput: string;
  onPaidNowInput: (value: string) => void;
  method: PaymentMethodId | null;
  onMethod: (method: PaymentMethodId) => void;
  trxId: string;
  onTrxId: (value: string) => void;
  mode: CollectMode;
  onMode: (mode: CollectMode) => void;
  /** False until migration-035 is live: "Customer pays later" is shown but
   *  can't be picked yet. */
  payLaterAvailable: boolean;
  /** Shown under the method chips when an amount is typed but no method. */
  methodMissing?: boolean;
  /** Batch 63: true = the Paid now / COD / Due summary is not drawn here
   *  (New order draws the same rows under its Total, PaymentSummaryRows). */
  summaryOutside?: boolean;
}

/**
 * Batch 63: the Paid now · Courier collects (COD) · Due after delivery rows,
 * drawn by PaymentSection (Edit order) and under New order's Total — one
 * piece, so the numbers can never differ between the two places.
 */
export function PaymentSummaryRows({
  plan,
  alreadyPaid = 0,
  rowClass,
  strongClass,
  courierLabel = 'Courier collects (COD)',
  hideZero = false,
}: {
  plan: PaymentPlan;
  alreadyPaid?: number;
  rowClass: string;
  strongClass: string;
  /** Fix 96: New order's summary says "Courier collects". */
  courierLabel?: string;
  /** Fix 169: Edit order leaves out "Paid now" and "Due after delivery"
   *  while they are ৳0. */
  hideZero?: boolean;
}) {
  return (
    <>
      {alreadyPaid > 0 && (
        <div className={rowClass}>
          <span>Paid before</span>
          <span>{formatTaka(alreadyPaid)}</span>
        </div>
      )}
      {(!hideZero || plan.paidNow > 0) && (
        <div className={rowClass}>
          <span>Paid now</span>
          <span data-testid="summary-paid-now">{formatTaka(plan.paidNow)}</span>
        </div>
      )}
      <div className={rowClass}>
        <span>{courierLabel}</span>
        <span data-testid="summary-courier">{formatTaka(plan.courierCollects)}</span>
      </div>
      {(!hideZero || plan.dueAfterDelivery > 0) && (
        <div className={`${rowClass} ${strongClass}`}>
          <span>Due after delivery</span>
          <span data-testid="summary-due">{formatTaka(plan.dueAfterDelivery)}</span>
        </div>
      )}
    </>
  );
}

export function PaymentSection({
  idPrefix,
  total,
  plan,
  alreadyPaid = 0,
  canAddPayment = true,
  paidNowInput,
  onPaidNowInput,
  method,
  onMethod,
  trxId,
  onTrxId,
  mode,
  onMode,
  payLaterAvailable,
  methodMissing = false,
  summaryOutside = false,
}: PaymentSectionProps) {
  const room = Math.max(0, Math.round((total - alreadyPaid) * 100) / 100);
  const paidLabel = alreadyPaid > 0 ? 'Add a payment now' : 'Paid now';

  return (
    <div className="pay-section" data-testid="payment-section">
      {canAddPayment && (
        <div className="form-field">
          <label className="form-label" htmlFor={`${idPrefix}-paid-now`}>
            {paidLabel} (৳)
          </label>
          <div className="pay-section__amount-row">
            <MoneyInput
              id={`${idPrefix}-paid-now`}
              min="0"
              step="any"
              className={`pay-section__amount${plan.error ? ' form-input--error' : ''}`}
              value={paidNowInput}
              placeholder="0"
              onChange={(e) => onPaidNowInput(e.target.value)}
              aria-invalid={plan.error ? true : undefined}
              aria-describedby={plan.error ? `${idPrefix}-paid-now-error` : undefined}
              data-testid="paid-now-input"
            />
            <button
              type="button"
              className="adm-btn adm-btn--ghost pay-section__full"
              onClick={() => onPaidNowInput(String(room))}
              disabled={room <= 0}
            >
              Full amount
            </button>
          </div>
          {plan.error && (
            <p className="form-error" id={`${idPrefix}-paid-now-error`} role="alert" data-testid="paid-now-error">
              {plan.error}
            </p>
          )}
        </div>
      )}

      {canAddPayment && plan.paidNow > 0 && (
        <>
          <div className="form-field">
            <span className="form-label">How was it paid?</span>
            <div className="chip-group" role="group" aria-label="How was it paid" id={`${idPrefix}-method`}>
              {PAID_NOW_METHODS.map((id) => (
                <button
                  key={id}
                  type="button"
                  className={`chip-select${method === id ? ' chip-select--on' : ''}`}
                  aria-pressed={method === id}
                  onClick={() => onMethod(id)}
                >
                  {PAYMENT_METHOD_NAMES[id]}
                </button>
              ))}
            </div>
            {methodMissing && (
              <p className="form-error" role="alert">
                Choose how it was paid.
              </p>
            )}
          </div>
          <div className="form-field">
            <label className="form-label" htmlFor={`${idPrefix}-trx`}>
              TrxID (optional)
            </label>
            <input
              id={`${idPrefix}-trx`}
              type="text"
              className="form-input"
              value={trxId}
              onChange={(e) => onTrxId(e.target.value)}
              autoComplete="off"
            />
          </div>
        </>
      )}

      {plan.remaining > 0 && (
        <div className="form-field">
          <span className="form-label" id={`${idPrefix}-remaining`}>
            The rest {formatTaka(plan.remaining)}
          </span>
          <div className="adm-segment pay-section__modes" role="radiogroup" aria-labelledby={`${idPrefix}-remaining`}>
            {MODES.map((m) => {
              const disabled = m === 'pay_later' && !payLaterAvailable && mode !== 'pay_later';
              return (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={mode === m}
                  disabled={disabled}
                  className={`adm-segment__item${mode === m ? ' adm-segment__item--on' : ''}`}
                  onClick={() => onMode(m)}
                >
                  {SHORT_MODE_LABELS[m]}
                </button>
              );
            })}
          </div>
          {!payLaterAvailable && (
            <p className="form-hint" data-testid="pay-later-unavailable">
              "Customer pays later" needs the Batch 32 database update. Until then the courier collects what is due.
            </p>
          )}
        </div>
      )}

      {!summaryOutside && (
        <div className="pay-section__summary" aria-live="polite" data-testid="payment-summary">
          <PaymentSummaryRows plan={plan} alreadyPaid={alreadyPaid} rowClass="pay-section__row" strongClass="pay-section__row--strong" />
        </div>
      )}
    </div>
  );
}
