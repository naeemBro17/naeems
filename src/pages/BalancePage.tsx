// Fix 94: the customer's balance page (/balance/<secret>), opened from the
// due reminder Naeem's sends on WhatsApp. It lists EVERY website order of
// that one customer that still has money due (newest first) and, as ONE
// line, any earlier balance (old Kaarbar orders / opening due, never
// itemised). The secret is 64 random characters made by the admin's
// reminder; the database answers only for that customer (customer_balance,
// migration-088), so no login is needed and no other data is ever sent.
// One orange element: the WhatsApp button.
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { BackButton } from '../components/shared/BackButton';
import { LineIcon } from '../components/orders/TrackIcons';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useProducts } from '../contexts/ProductContext';
import { formatTakaBd } from '../lib/adminNav';
import { openExternal, shopWhatsAppMessageUrl } from '../lib/expertLinks';
import { fetchCustomerBalance, isAllPaid, type BalanceAnswer } from '../lib/balanceLink';

/** The WhatsApp text the customer starts with after paying. */
export const BALANCE_PAID_MESSAGE = 'Hi, I have paid ৳ for my balance.';

function orderDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric' });
}

function BalanceSkeleton() {
  return (
    <div className="ot-page" aria-hidden="true">
      <div className="skeleton order-detail__skeleton-block" />
      <div className="skeleton order-detail__skeleton-block" />
    </div>
  );
}

export function BalancePage() {
  useDocumentTitle("Your balance | NAEEM'S");
  const { token } = useParams<{ token: string }>();
  const { settings } = useProducts();
  const [answer, setAnswer] = useState<BalanceAnswer | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!token) {
      setAnswer({ state: 'invalid' });
      return;
    }
    setAnswer(null);
    void fetchCustomerBalance(token).then((a) => {
      if (!cancelled) setAnswer(a);
    });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const number = settings.shop_bkash_number.trim();
  const chatHref = shopWhatsAppMessageUrl(settings, BALANCE_PAID_MESSAGE);

  return (
    <div className="viewer-shell detail-shell">
      <header className="detail-header">
        <BackButton />
        <h1 className="detail-header__title">Your balance</h1>
        <div className="detail-header__actions" />
      </header>

      <main className="detail-main" data-testid="balance-page">
        {answer === null ? (
          <BalanceSkeleton />
        ) : answer.state !== 'ok' ? (
          <div className="empty-state" data-testid="balance-invalid">
            <p className="empty-state__message">
              {answer.state === 'invalid' ? 'This link is not valid any more.' : 'Could not load your balance. Please try again.'}
            </p>
            <p className="bal-note">Please message us on WhatsApp and we will send you a new one.</p>
            <Link to="/shop" className="button button--secondary">
              Go to the shop
            </Link>
          </div>
        ) : isAllPaid(answer.balance) ? (
          <div className="empty-state" data-testid="balance-paid-up">
            <div className="empty-state__icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" />
                <path d="M8 12.5l2.6 2.5L16 9.5" />
              </svg>
            </div>
            <p className="empty-state__message">You&apos;re all paid up. Thank you!</p>
            <Link to="/shop" className="button button--secondary">
              Go to the shop
            </Link>
          </div>
        ) : (
          <div className="ot-page">
            <section className="ot-card bal-total" aria-label="Your balance">
              <p className="bal-total__amount" data-testid="balance-total">
                {formatTakaBd(answer.balance.total)} still due
              </p>
            </section>

            <section className="ot-card" aria-label="Orders with an amount due">
              <h2 className="ot-card__title">Orders with an amount due</h2>
              <ul className="bal-list" data-testid="balance-orders">
                {answer.balance.orders.map((o) => (
                  <li key={o.orderNumber} className="bal-row" data-testid="balance-order">
                    <span className="bal-row__head">
                      {o.orderNumber} · {orderDate(o.createdAt)}
                    </span>
                    <span className="bal-row__money">
                      Total {formatTakaBd(o.total)} · Paid {formatTakaBd(o.paid)} · <b>Due {formatTakaBd(o.due)}</b>
                    </span>
                  </li>
                ))}
                {answer.balance.earlier !== 0 && (
                  <li className="bal-row bal-row--earlier" data-testid="balance-earlier">
                    <span className="bal-row__head">Earlier balance</span>
                    <b className="bal-row__amount">{formatTakaBd(answer.balance.earlier)}</b>
                  </li>
                )}
              </ul>
            </section>

            <section className="ot-card ot-help" aria-label="How to pay">
              <div className="ot-help__row">
                <span className="ot-help__icon">
                  <LineIcon name="chat" />
                </span>
                <span className="ot-help__text">
                  <span className="ot-help__title">How to pay</span>
                  <span className="ot-help__sub" data-testid="balance-how-to-pay">
                    {number
                      ? `Send by bKash or Nagad to ${number}, then message us so we can confirm.`
                      : 'Message us on WhatsApp and we will tell you how to pay.'}
                  </span>
                </span>
              </div>
              {chatHref && (
                <button
                  type="button"
                  className="button button--primary button--full ot-help__button"
                  onClick={() => openExternal(chatHref)}
                  data-testid="balance-whatsapp"
                  data-href={chatHref}
                >
                  Message us on WhatsApp
                </button>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
