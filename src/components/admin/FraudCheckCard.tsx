import { useEffect, useState } from 'react';
import { fetchFraudCheck, fraudCheckPhone, fraudTone, type FraudAnswer } from '../../lib/fraudCheck';

interface FraudCheckCardProps {
  phone: string;
  /** Fix 166: New order's one-line version (the order page keeps the card). */
  compact?: boolean;
  /** Fix 167: the small version inside the order page's customer card. */
  inCustomer?: boolean;
}

/**
 * Batch 31 Part 2: Steadfast's courier history for a phone number — how
 * many parcels it has received across every Steadfast merchant and what
 * share was delivered or returned. Staff only (the function refuses anyone
 * else). Renders nothing until there is an answer, and nothing at all if
 * the check fails or isn't deployed.
 */
export function FraudCheckCard({ phone, compact = false, inCustomer = false }: FraudCheckCardProps) {
  const normalized = fraudCheckPhone(phone);
  const [answer, setAnswer] = useState<FraudAnswer | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  useEffect(() => {
    setAnswer(null);
    if (!normalized) return;
    let cancelled = false;
    void fetchFraudCheck(normalized).then((a) => {
      if (!cancelled) setAnswer(a);
    });
    return () => {
      cancelled = true;
    };
  }, [normalized]);

  if (!normalized || !answer) return null;

  const refresh = async () => {
    setIsRefreshing(true);
    const fresh = await fetchFraudCheck(normalized, { refresh: true });
    setIsRefreshing(false);
    if (fresh) setAnswer(fresh);
  };

  const { result } = answer;
  const tone = fraudTone(result);
  const checkedAt = new Date(answer.fetchedAt).toLocaleString('en-GB', {
    timeZone: 'Asia/Dhaka',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

  // Fix 167: small, inside the order page's customer card. Green for good,
  // red for risky, plain for the rest.
  if (inCustomer) {
    const box = tone === 'good' ? ' n67-cour--good' : tone === 'risk' ? ' n67-cour--risk' : '';
    const checkedDay = new Date(answer.fetchedAt).toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short' });
    return (
      <section className={`n67-cour${box}`} data-testid="fraud-card" data-tone={tone} aria-label="Courier history">
        <p className="n67-cour__line">
          {tone === 'none' ? (
            <span>No courier history yet</span>
          ) : (
            <>
              <span>
                <b data-testid="fraud-parcels">{result.volumeRange ?? '-'}</b> parcels
              </span>
              <span>
                <b className="n67-cour__ok" data-testid="fraud-success">
                  {result.deliveryRatio}%
                </b>{' '}
                delivered
              </span>
              <span>
                <b data-testid="fraud-returned">{result.cancellationRatio ?? 0}%</b> returned
              </span>
            </>
          )}
          <button type="button" className="n67-cour__refresh" onClick={refresh} disabled={isRefreshing} aria-label="Check again" title="Check again">
            {isRefreshing ? (
              <span className="spinner" aria-hidden="true" />
            ) : (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M20 11a8 8 0 1 0-.8 5" />
                <path d="M20 5v6h-6" />
              </svg>
            )}
          </button>
        </p>
        {tone === 'risk' && <p>High return risk: consider an advance payment</p>}
        {result.totalReports > 0 && (
          <p className="n67-cour__rep">
            Reported {result.totalReports} {result.totalReports === 1 ? 'time' : 'times'} by other merchants
          </p>
        )}
        <p className="n67-cour__src">All Steadfast merchants, checked {checkedDay}</p>
      </section>
    );
  }

  if (compact) {
    return (
      <section className={`n66-cour n66-cour--${tone}`} data-testid="fraud-card" data-tone={tone} aria-label="Courier history" title={`All Steadfast merchants · checked ${checkedAt}`}>
        <div className="n66-cour__line">
          <b className="n66-cour__title">Courier history</b>
          {tone === 'none' ? (
            <span>No courier history yet</span>
          ) : (
            <>
              <span>
                Parcels <b data-testid="fraud-parcels">{result.volumeRange ?? '-'}</b>
              </span>
              <span>
                Delivered <b data-testid="fraud-success">{result.deliveryRatio}%</b>
              </span>
              <span>
                Returned <b data-testid="fraud-returned">{result.cancellationRatio ?? 0}%</b>
              </span>
            </>
          )}
          <button type="button" className="n66-lk n66-cour__refresh" onClick={refresh} disabled={isRefreshing} aria-label="Refresh courier history">
            {isRefreshing ? <span className="spinner" aria-hidden="true" /> : 'Refresh'}
          </button>
        </div>
        {tone === 'risk' && <p className="n66-cour__hint">High return risk: consider an advance payment</p>}
        {result.totalReports > 0 && (
          <p className="n66-cour__note">
            Reported {result.totalReports} {result.totalReports === 1 ? 'time' : 'times'} by other merchants
          </p>
        )}
      </section>
    );
  }

  return (
    <section className={`fraud-card fraud-card--${tone}`} data-testid="fraud-card" data-tone={tone} aria-label="Courier history">
      <div className="fraud-card__head">
        <span className="fraud-card__title">Courier history</span>
        <button type="button" className="fraud-card__refresh" onClick={refresh} disabled={isRefreshing}>
          {isRefreshing ? <span className="spinner" aria-hidden="true" /> : 'Refresh'}
        </button>
      </div>
      {tone === 'none' ? (
        <p className="fraud-card__empty">No courier history yet</p>
      ) : (
        <>
          <div className="fraud-card__stats">
            <span className="fraud-card__stat">
              <span className="fraud-card__value" data-testid="fraud-parcels">
                {result.volumeRange ?? '—'}
              </span>
              <span className="fraud-card__label">Parcels</span>
            </span>
            <span className="fraud-card__stat fraud-card__stat--score">
              <span className="fraud-card__value" data-testid="fraud-success">
                {result.deliveryRatio}%
              </span>
              <span className="fraud-card__label">Delivered</span>
            </span>
            <span className="fraud-card__stat">
              <span className="fraud-card__value" data-testid="fraud-returned">
                {result.cancellationRatio ?? 0}%
              </span>
              <span className="fraud-card__label">Returned</span>
            </span>
          </div>
          {tone === 'risk' && <p className="fraud-card__hint">High return risk — consider an advance payment</p>}
        </>
      )}
      {result.totalReports > 0 && (
        <p className="fraud-card__note">
          Reported {result.totalReports} {result.totalReports === 1 ? 'time' : 'times'} by other merchants
        </p>
      )}
      <p className="fraud-card__note">All Steadfast merchants · checked {checkedAt}</p>
    </section>
  );
}
