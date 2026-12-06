import { useEffect, useState, type ReactNode } from 'react';
import { formatTakaBd } from '../../lib/adminNav';
import { monthLabel } from '../../lib/orderMonth';
import { normalizeCollectMode } from '../../lib/paymentPlan';
import type { TrackStatus } from '../../lib/orderTracking';
import type { Order } from '../../types';

/* Fix 72.4 — the admin Orders list: the month bar, the status pill with its
   own icon, and the Payment column's words (computer screens). */

type PillTone = 'grey' | 'blue' | 'amber' | 'purple' | 'green' | 'red' | 'muted';
type PillIcon = 'clock' | 'check' | 'box' | 'truck' | 'home' | 'x' | 'back' | 'dot';

const STATUS_ICONS: Record<PillIcon, ReactNode> = {
  clock: <><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></>,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  box: <><path d="M4 8l8-4 8 4v8l-8 4-8-4z" /><path d="M4 8l8 4 8-4M12 12v8" /></>,
  truck: <><path d="M3 7h11v9H3zM14 10h4l3 3v3h-7" /><circle cx="7" cy="17.5" r="1.6" /><circle cx="17" cy="17.5" r="1.6" /></>,
  home: <><path d="M4 11l8-7 8 7v9H4z" /><path d="M10 20v-5h4v5" /></>,
  x: <path d="M7 7l10 10M17 7L7 17" />,
  back: <><path d="M9 14l-4-4 4-4" /><path d="M5 10h9a5 5 0 010 10h-3" /></>,
  dot: <circle cx="12" cy="12" r="3" />,
};

/** Every status the list can show (orderTracking's TRACK_STATUS). "Processing"
 *  is the saved status 'pending' — the orders the "To confirm" chip counts —
 *  so it gets the To confirm clock. Out for delivery is still with the
 *  courier (saved status 'shipped'), so it shares In transit's truck. */
const PILL_OF: Record<TrackStatus, { tone: PillTone; icon: PillIcon }> = {
  processing: { tone: 'grey', icon: 'clock' },
  confirmed: { tone: 'blue', icon: 'check' },
  booked: { tone: 'purple', icon: 'box' },
  in_transit: { tone: 'purple', icon: 'truck' },
  out_for_delivery: { tone: 'purple', icon: 'truck' },
  delivered: { tone: 'green', icon: 'home' },
  cancelled: { tone: 'muted', icon: 'x' },
  returned: { tone: 'red', icon: 'back' },
};

export function StatusPill({ status, label }: { status: TrackStatus; label: string }) {
  const { tone, icon } = PILL_OF[status] ?? { tone: 'grey', icon: 'dot' };
  return (
    <span className={`ol-st ol-st--${tone}`} data-testid="order-status-pill">
      <span className="ol-st__dot" aria-hidden="true">
        <svg viewBox="0 0 24 24">{STATUS_ICONS[icon]}</svg>
      </span>
      {label}
    </span>
  );
}

export function PrinterIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 9V3h12v6M6 18H4v-7h16v7h-2M7 14h10v7H7z" />
    </svg>
  );
}

/** The Payment column: the same cases as the phone list's money pill. */
export function paymentText(order: Order, due: number): { main: string; sub: string | null; due: boolean; muted: boolean } {
  if (order.status === 'cancelled' || order.status === 'returned') return { main: '—', sub: null, due: false, muted: true };
  if (due <= 0) return { main: 'Paid', sub: null, due: false, muted: false };
  if (order.status === 'delivered') return { main: `${formatTakaBd(due)} due`, sub: null, due: true, muted: false };
  if (normalizeCollectMode(order.collect_mode) === 'pay_later') return { main: 'Due', sub: 'Pays later', due: true, muted: false };
  return { main: 'Cash on delivery', sub: `Collect ${formatTakaBd(due)}`, due: false, muted: false };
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

interface MonthBarProps {
  /** "YYYY-MM", or 'all' for All time. */
  month: string;
  currentMonth: string;
  earliestMonth: string;
  onMonth: (month: string) => void;
  onShift: (delta: number) => void;
  stats: { orders: number; sales: number; unpaid: number };
  /** Sales and Unpaid follow "See sales figures". */
  showMoney: boolean;
  /** Unpaid needs the payments list (null before migration-033). */
  paymentsReady: boolean;
}

export function MonthBar({ month, currentMonth, earliestMonth, onMonth, onShift, stats, showMoney, paymentsReady }: MonthBarProps) {
  const allTime = month === 'all';
  return (
    <div className="ol-month" data-testid="orders-month-bar">
      <div className="ol-month__step">
        <button
          type="button"
          className="ol-month__arrow"
          aria-label="Previous month"
          disabled={allTime || month <= earliestMonth}
          onClick={() => onShift(-1)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
        </button>
        <button
          type="button"
          className="ol-month__name"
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
          className="ol-month__arrow"
          aria-label="Next month"
          disabled={allTime || month >= currentMonth}
          onClick={() => onShift(1)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18l6-6-6-6" /></svg>
        </button>
      </div>
      <button
        type="button"
        className="ol-month__all"
        aria-pressed={allTime}
        onClick={() => onMonth(allTime ? currentMonth : 'all')}
        data-testid="orders-month-all"
      >
        All time
      </button>
      <div className="ol-stats">
        <div className="ol-stat">
          <span className="ol-stat__v" data-testid="orders-month-count">{stats.orders}</span>
          <span className="ol-stat__k">Orders</span>
        </div>
        {showMoney && (
          <>
            <div className="ol-stat">
              <span className="ol-stat__v" data-testid="orders-month-sales">{formatTakaBd(stats.sales)}</span>
              <span className="ol-stat__k">Sales</span>
            </div>
            <div className="ol-stat">
              <span className="ol-stat__v" data-testid="orders-month-unpaid">{paymentsReady ? formatTakaBd(stats.unpaid) : '—'}</span>
              <span className="ol-stat__k">Unpaid</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
