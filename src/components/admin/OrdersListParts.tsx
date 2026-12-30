import { useEffect, useState, type ReactNode } from 'react';
import { formatTakaBd } from '../../lib/adminNav';
import { monthLabel } from '../../lib/orderMonth';
import type { TrackStatus } from '../../lib/orderTracking';
import { OrderStatusIcon, isStepStatus, statusStyleVars } from '../orders/orderStatusStyle';

/* Fix 72.4 — the admin Orders list: the month bar, the status pill with its
   own icon, and the Payment column's words (computer screens). */

type PillTone = 'grey' | 'red' | 'muted';
type PillIcon = 'x' | 'back' | 'dot';

/* Fix 76.2: the six steps draw the tracking card's icon and colours
   (orderStatusStyle.tsx); Cancelled and Returned keep their own look. */
const STATUS_ICONS: Record<PillIcon, ReactNode> = {
  x: <path d="M7 7l10 10M17 7L7 17" />,
  back: <><path d="M9 14l-4-4 4-4" /><path d="M5 10h9a5 5 0 010 10h-3" /></>,
  dot: <circle cx="12" cy="12" r="3" />,
};

const ENDED_PILL: Record<'cancelled' | 'returned', { tone: PillTone; icon: PillIcon }> = {
  cancelled: { tone: 'muted', icon: 'x' },
  returned: { tone: 'red', icon: 'back' },
};

export function StatusPill({ status, label }: { status: TrackStatus; label: string }) {
  if (isStepStatus(status)) {
    return (
      <span className="ol-st st-tint" style={statusStyleVars(status)} data-testid="order-status-pill" data-status={status}>
        <OrderStatusIcon status={status} />
        {label}
      </span>
    );
  }
  const { tone, icon } = ENDED_PILL[status] ?? { tone: 'grey', icon: 'dot' };
  return (
    <span className={`ol-st ol-st--${tone}`} data-testid="order-status-pill" data-status={status}>
      <span className="ol-st__dot" aria-hidden="true">
        <svg viewBox="0 0 24 24">{STATUS_ICONS[icon]}</svg>
      </span>
      {label}
    </span>
  );
}

/** Fix 167: the status as a round icon. Cancelled and Returned have no step
 *  icon, so they use the pill's own small drawings. */
export function StatusRound({ status, size }: { status: TrackStatus; size: number }) {
  if (isStepStatus(status)) return <OrderStatusIcon status={status} size={size} />;
  return (
    <span className={`n67-end n67-end--${status}`} style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 24 24">{STATUS_ICONS[ENDED_PILL[status]?.icon ?? 'dot']}</svg>
    </span>
  );
}

/** Fix 167: the small printer of a printed invoice. */
export function PrintedMark() {
  return (
    <span className="n67-printed" title="Printed" data-testid="order-printed-mark">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M7 9V4h10v5M7 17H4.5v-7h15v7H17M7 14h10v6H7z" />
      </svg>
      <span className="visually-hidden">Printed</span>
    </span>
  );
}

/** True on screens 900px and wider (the column list). */
export function useWideList(): boolean {
  const query = '(min-width: 900px)';
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const onChange = () => setWide(media.matches);
    onChange();
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return wide;
}

function Arrow({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

interface MonthRowProps {
  /** "YYYY-MM", or 'all' for All time. */
  month: string;
  currentMonth: string;
  earliestMonth: string;
  onMonth: (month: string) => void;
  onShift: (delta: number) => void;
}

/** Fix 167: the month with its two arrows, and All time. */
export function MonthRow({ month, currentMonth, earliestMonth, onMonth, onShift }: MonthRowProps) {
  const allTime = month === 'all';
  return (
    <div className="n67-mon" data-testid="orders-month-bar">
      <button
        type="button"
        className="n67-mon__arrow"
        aria-label="Previous month"
        disabled={allTime || month <= earliestMonth}
        onClick={() => onShift(-1)}
      >
        <Arrow d="M14.5 6l-6 6 6 6" />
      </button>
      <button
        type="button"
        className="n67-mon__name"
        onClick={() => {
          if (allTime) onMonth(currentMonth);
        }}
        aria-live="polite"
        data-testid="orders-month-name"
      >
        {allTime ? 'All time' : monthLabel(month)}
      </button>
      <button
        type="button"
        className="n67-mon__arrow"
        aria-label="Next month"
        disabled={allTime || month >= currentMonth}
        onClick={() => onShift(1)}
      >
        <Arrow d="M9.5 6l6 6-6 6" />
      </button>
      <button
        type="button"
        className="n67-mon__all"
        aria-pressed={allTime}
        onClick={() => onMonth(allTime ? currentMonth : 'all')}
        data-testid="orders-month-all"
      >
        All time
      </button>
    </div>
  );
}

interface MonthTilesProps {
  stats: { orders: number; sales: number; unpaid: number };
  /** Sales and Unpaid follow "See sales figures". */
  showMoney: boolean;
  /** Unpaid needs the payments list (null before migration-033). */
  paymentsReady: boolean;
}

/** Fix 167: Orders, Sales and Unpaid of the month as three tiles. */
export function MonthTiles({ stats, showMoney, paymentsReady }: MonthTilesProps) {
  return (
    <div className={`n67-sum${showMoney ? '' : ' n67-sum--one'}`} data-testid="orders-month-tiles">
      <p>
        <span>Orders</span>
        <b data-testid="orders-month-count">{stats.orders}</b>
      </p>
      {showMoney && (
        <>
          <p className="n67-sales">
            <span>Sales</span>
            <b data-testid="orders-month-sales">{formatTakaBd(stats.sales)}</b>
          </p>
          <p className="n67-unpaid">
            <span>Unpaid</span>
            <b data-testid="orders-month-unpaid">{paymentsReady ? formatTakaBd(stats.unpaid) : '—'}</b>
          </p>
        </>
      )}
    </div>
  );
}
