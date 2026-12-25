import { useState } from 'react';
import { useToast } from '../../../hooks/useToast';
import { moneyText } from '../../../lib/money/format';
import { PAYMENT_METHOD_NAMES } from '../../../lib/payments';
import { deleteCustomerPayment, type CustomerPayment } from '../../../lib/customerPayments';
import { ConfirmSheet } from '../OrderActionCards';

function shortDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * Fix 150: one customer payment in the customer page's list ("Payment #40
 * +৳5,000"). Collapsed to one line every time the page opens; the chevron
 * shows the date, the orders it paid, the wallet part and (Super Admin)
 * "Delete payment", which undoes the whole payment in one step.
 */
export function CustomerPaymentRow({
  payment,
  orderNumbers,
  open,
  onToggle,
  canDelete,
  onDeleted,
}: {
  payment: CustomerPayment;
  orderNumbers: ReadonlyMap<string, string>;
  open: boolean;
  onToggle: () => void;
  canDelete: boolean;
  onDeleted: () => void;
}) {
  const { showToast } = useToast();
  const [deleting, setDeleting] = useState(false);
  const bodyId = `cpay-body-${payment.id}`;
  const whole = String(Math.round(payment.amount));

  const remove = async () => {
    const { error } = await deleteCustomerPayment(payment.id);
    if (error) {
      showToast(error, 'error');
      return;
    }
    setDeleting(false);
    showToast(`Payment #${payment.number} deleted`);
    onDeleted();
  };

  return (
    <div className="cpay" id={`cpay-${payment.id}`} data-open={open} data-testid="customer-payment">
      <div className="cpay__top">
        <span className="cpay__title">Payment #{payment.number}</span>
        <span className="cpay__right">
          <span className="cpay__amt">+{moneyText(payment.amount)}</span>
          <button
            type="button"
            className="cpay__toggle"
            aria-expanded={open}
            aria-controls={bodyId}
            aria-label="Show or hide the orders this payment paid"
            onClick={onToggle}
            data-testid="customer-payment-toggle"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M6 9l6 6 6-6" />
            </svg>
          </button>
        </span>
      </div>
      <div className="cpay__body" id={bodyId} hidden={!open} data-testid="customer-payment-body">
        <div className="cpay__meta">
          {shortDay(payment.paid_at)} · Received in {PAYMENT_METHOD_NAMES[payment.method]}
          {payment.created_by_username ? ` · by ${payment.created_by_username}` : ''}
        </div>
        <span className="cpay__chip">{payment.toWallet > 0 ? `${moneyText(payment.toWallet)} to wallet` : 'All used'}</span>
        <div className="cpay__apply">
          {payment.parts.map((part) => (
            <div key={part.order_id}>
              <span>#{orderNumbers.get(part.order_id) ?? 'order'}</span>
              <b>{moneyText(part.amount)}</b>
            </div>
          ))}
          {payment.toWallet > 0 && (
            <div>
              <span>To wallet</span>
              <b>{moneyText(payment.toWallet)}</b>
            </div>
          )}
        </div>
        {payment.note && <p className="cpay__note">{payment.note}</p>}
        {canDelete && (
          <button type="button" className="cpay__del" onClick={() => setDeleting(true)} data-testid="customer-payment-delete">
            Delete payment
          </button>
        )}
      </div>
      {canDelete && (
        <ConfirmSheet
          isOpen={deleting}
          title={`Delete Payment #${payment.number} of ${moneyText(payment.amount)}?`}
          typeToConfirm={whole}
          keepLabel="Keep"
          confirmLabel="Delete payment"
          danger
          onConfirm={remove}
          onClose={() => setDeleting(false)}
        >
          <p className="adm-csheet__text">
            Every order it paid becomes due again
            {payment.toWallet > 0 ? ` and ${moneyText(payment.toWallet)} is taken back from the wallet` : ''}. A payment cannot be edited: to change it, delete it
            and add it again.
          </p>
        </ConfirmSheet>
      )}
    </div>
  );
}
