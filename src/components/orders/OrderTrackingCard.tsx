import { useState } from 'react';
import {
  TRACK_STATUS,
  TRACK_STEPS,
  expectedDelivery,
  formatDayRange,
  formatDhakaDateTime,
  formatDhakaDay,
  formatDhakaTime,
  stepStates,
  type FriendlyUpdate,
  type PaymentPill,
  type PaymentUpdate,
  type StepState,
  type TrackResult,
  type TrackStatus,
} from '../../lib/orderTracking';
import { telHref } from '../../lib/phone';
import { steadfastTrackingUrl } from '../../lib/steadfastLink';
import { LineIcon } from './TrackIcons';
import {
  ConfirmedIcon,
  DeliveredIcon,
  HandedToCourierIcon,
  InTransitIcon,
  OutForDeliveryIcon,
  PendingIcon,
} from './trackingIcons';

/** Visual config for each tracking step. The light colours are the approved
 *  ones (Fix 76.1); the CSS variables let dark mode soften them
 *  (orderTracking.css). */
const STEP_CONFIG: Record<
  TrackStatus,
  {
    /** Icon stroke and circle border. */
    color: string;
    /** Icon circle background. */
    bg: string;
    /** A done connector line. */
    connectorColor: string;
  }
> = {
  processing: { color: 'var(--ot-amber, #B45309)', bg: 'var(--ot-amber-bg, #FEF3C7)', connectorColor: 'var(--ot-amber-line, #F59E0B)' },
  confirmed: { color: 'var(--ot-blue, #1D4ED8)', bg: 'var(--ot-blue-bg, #DBEAFE)', connectorColor: 'var(--ot-blue-line, #3B82F6)' },
  booked: { color: 'var(--ot-purple, #9333EA)', bg: 'var(--ot-purple-bg, #F3E8FF)', connectorColor: 'var(--ot-purple-line, #A855F7)' },
  in_transit: { color: 'var(--ot-pink, #DB2777)', bg: 'var(--ot-pink-bg, #FCE7F3)', connectorColor: 'var(--ot-pink-line, #EC4899)' },
  out_for_delivery: { color: 'var(--ot-teal, #0F766E)', bg: 'var(--ot-teal-bg, #CCFBF1)', connectorColor: 'var(--ot-teal-line, #14B8A6)' },
  delivered: { color: 'var(--ot-green, #15803D)', bg: 'var(--ot-green-bg, #DCFCE7)', connectorColor: 'var(--ot-green, #15803D)' },
  cancelled: { color: 'var(--ot-ended, #9CA3AF)', bg: 'var(--ot-todo-bg, #F4F4F6)', connectorColor: 'var(--ot-todo-line, #E1E1E5)' },
  returned: { color: 'var(--ot-ended, #9CA3AF)', bg: 'var(--ot-todo-bg, #F4F4F6)', connectorColor: 'var(--ot-todo-line, #E1E1E5)' },
};

/** Colours for a step that has not been reached yet. */
const TODO_CONFIG = { color: 'var(--ot-todo, #B8BAC0)', bg: 'var(--ot-todo-bg, #F4F4F6)', border: 'var(--ot-todo-line, #E1E1E5)' };

/** The customer's name for each step (the same words as ORDER_STEPS). */
const STEP_LABELS: Record<TrackStatus, string> = {
  processing: 'Pending',
  confirmed: 'Confirmed',
  booked: 'Handed to Courier',
  in_transit: 'In Transit',
  out_for_delivery: 'Out for Delivery',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  returned: 'Returned',
};

/** One friendly sentence for the step the order is on now. */
function stepSentence(status: TrackStatus, reachedArea: boolean): string {
  switch (status) {
    case 'processing':
      return "We've received your order and will confirm it soon.";
    case 'confirmed':
      return 'Your order is confirmed and we are packing it.';
    case 'booked':
      return 'Your parcel has been collected by our courier partner.';
    case 'in_transit':
      return reachedArea ? 'Your parcel has reached your area. Almost there!' : 'Your parcel is on its way to your area.';
    case 'out_for_delivery':
      return 'A rider is bringing your parcel to you today.';
    case 'delivered':
      return 'Your parcel has arrived. Enjoy!';
    default:
      return '';
  }
}

const NOTE_TEXT: Record<NonNullable<TrackResult['note']>, string | null> = {
  on_hold: 'The courier has paused this delivery for now. We will contact you.',
  needs_attention: 'It is taking a little longer. We are checking with the courier.',
  partly_delivered: 'Part of this order was delivered.',
  awaiting_confirmation: null,
};

export interface CustomerTrackingView {
  orderNumber: string;
  track: TrackResult;
  zone: 'inside_dhaka' | 'outside_dhaka' | 'hand_delivered';
  createdAt: string;
  times: Partial<Record<TrackStatus, string>>;
  /** Courier updates, oldest first. */
  updates: FriendlyUpdate[];
  payments: PaymentUpdate[];
  pill: PaymentPill | null;
  trackingLink: string | null;
  booked: boolean;
  rider: { name: string; phone: string } | null;
}

/** The big line: "Expected delivery Fri 10 – Sat 11 Oct", "Today",
 *  "Delivered Thu, 10 Oct", or the cancelled / returned date. */
function headline(view: CustomerTrackingView): { label: string; value: string } {
  const { track, times } = view;
  if (track.status === 'delivered') {
    return { label: 'Delivered', value: times.delivered ? formatDhakaDay(times.delivered) : 'Delivered' };
  }
  if (track.status === 'cancelled' || track.status === 'returned') {
    const at = times[track.status];
    return { label: TRACK_STATUS[track.status].customer, value: at ? formatDhakaDay(at) : TRACK_STATUS[track.status].customer };
  }
  if (track.status === 'out_for_delivery') return { label: 'Expected delivery', value: 'Today' };
  const startAt = times.in_transit ?? times.confirmed ?? view.createdAt;
  return { label: 'Expected delivery', value: formatDayRange(expectedDelivery({ zone: view.zone, startAt })) };
}

/** The approved icon for each tracking step (Fix 76.1, trackingIcons.tsx).
 *  The box icon's giving hand is filled with the circle's own background. */
function StepIcon({ status, tint }: { status: TrackStatus; tint: string }) {
  switch (status) {
    case 'processing':
      return <PendingIcon />;
    case 'confirmed':
      return <ConfirmedIcon />;
    case 'booked':
      return <HandedToCourierIcon tint={tint} />;
    case 'in_transit':
      return <InTransitIcon />;
    case 'out_for_delivery':
      return <OutForDeliveryIcon />;
    case 'delivered':
      return <DeliveredIcon />;
    default:
      return (
        <svg viewBox="0 0 24 24" width={23} height={23} fill="none" strokeWidth={1.9} aria-hidden="true">
          <circle cx="12" cy="12" r="8" stroke="currentColor" />
        </svg>
      );
  }
}

function StepCircle({ status, state }: { status: TrackStatus; state: StepState }) {
  const isTodo = state === 'upcoming';
  const cfg = isTodo ? null : STEP_CONFIG[status];
  const color = cfg?.color ?? TODO_CONFIG.color;
  const bg = cfg?.bg ?? TODO_CONFIG.bg;
  const border = cfg?.color ?? TODO_CONFIG.border;
  // A finished order does not keep pinging.
  const ping = state === 'current' && status !== 'delivered';

  return (
    <span
      className={`ot-step__circle ot-step__circle--${state}${status === 'delivered' && !isTodo ? ' ot-step__circle--delivered' : ''}`}
      style={{
        backgroundColor: bg,
        border: `1.5px solid ${border}`,
        color,
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 42,
        height: 42,
        borderRadius: '50%',
        flexShrink: 0,
      }}
      aria-hidden="true"
    >
      <StepIcon status={status} tint={bg} />
      {ping && (
        <span
          className="ot-step__ping"
          style={{
            position: 'absolute',
            inset: -4,
            borderRadius: '50%',
            border: `2px solid ${color}`,
            opacity: 0,
            animation: 'ot-ping 1.4s ease-out infinite',
          }}
        />
      )}
    </span>
  );
}

/** The line down to the next step: the step's colour once done, filling
 *  top to bottom while the step is current, grey before that. */
function StepConnector({ fromState, fromStatus }: { fromState: StepState; fromStatus: TrackStatus }) {
  const isDone = fromState === 'done';
  const isCurrent = fromState === 'current';
  const color = isDone || isCurrent ? STEP_CONFIG[fromStatus].connectorColor : TODO_CONFIG.border;

  return (
    <span
      className="ot-connector"
      aria-hidden="true"
      style={{
        display: 'block',
        width: 3,
        minHeight: 32,
        flex: '1 1 auto',
        margin: '2px auto',
        background: isDone ? color : TODO_CONFIG.border,
        borderRadius: 2,
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      {isCurrent && (
        <span
          className="ot-connector__fill"
          style={{
            display: 'block',
            position: 'absolute',
            inset: 0,
            background: color,
            transformOrigin: 'top',
            animation: 'ot-fill 1.8s ease-in-out infinite',
          }}
        />
      )}
    </span>
  );
}

const BADGE_BASE = {
  display: 'inline-block',
  fontWeight: 800,
  letterSpacing: '0.08em',
  padding: '2px 7px',
  borderRadius: 4,
  verticalAlign: 'middle',
  marginLeft: 6,
} as const;

/** DELIVERED once the parcel has arrived; CURRENT on the step the order is on. */
function StepBadge({ state, status }: { state: StepState; status: TrackStatus }) {
  if (state === 'upcoming') return null;
  if (status === 'delivered') {
    return (
      <span
        className="ot-badge ot-badge--delivered"
        style={{ ...BADGE_BASE, fontSize: 10, background: 'var(--ot-green-bg, #DCFCE7)', color: 'var(--ot-green, #15803D)' }}
      >
        DELIVERED
      </span>
    );
  }
  if (state !== 'current') return null;
  return (
    <span
      className="ot-badge ot-badge--current"
      style={{
        ...BADGE_BASE,
        fontSize: 10.5,
        background: 'var(--ot-current-bg, #E3F1E7)',
        color: 'var(--ot-current, #1E6B3D)',
        animation: 'ot-pulse 1.4s ease-in-out infinite',
      }}
    >
      CURRENT
    </span>
  );
}

function OnHoldBadge() {
  return (
    <span
      className="ot-badge ot-badge--hold"
      data-testid="on-hold-badge"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        fontSize: 11,
        fontWeight: 700,
        padding: '3px 8px',
        borderRadius: 4,
        background: 'var(--ot-hold-bg, #FBF0D9)',
        color: 'var(--ot-hold, #8A5A0B)',
        marginTop: 4,
      }}
    >
      ON HOLD
    </span>
  );
}

/** Which main step an update belongs to: its own, or the step it came
 *  after (an update that proves nothing joins the step before it). */
function groupUpdates(updates: FriendlyUpdate[]): Map<TrackStatus, FriendlyUpdate[]> {
  const groups = new Map<TrackStatus, FriendlyUpdate[]>();
  let current: TrackStatus = 'in_transit';
  for (const u of updates) {
    // "Handed to Steadfast" belongs to Handed to Courier (its stored step
    // says In transit; the database rows are left as they are).
    if (u.kind === 'created') current = 'booked';
    else if (u.step && TRACK_STEPS.includes(u.step)) current = u.step;
    const list = groups.get(current) ?? [];
    list.push(u);
    groups.set(current, list);
  }
  return groups;
}

function newestFirst<T extends { at: string | null }>(list: T[]): T[] {
  return [...list].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
}

/** "See all updates": one soft card per main step (newest at top) and the
 *  payments as green cards. */
function AllUpdates({ view, states }: { view: CustomerTrackingView; states: StepState[] }) {
  const groups = groupUpdates(view.updates);
  const upcoming = TRACK_STEPS.filter((_, i) => states[i] === 'upcoming').reverse();
  const currentIndex = states.indexOf('current');
  const current = currentIndex >= 0 ? TRACK_STEPS[currentIndex] : null;
  type Card =
    | { kind: 'step'; status: TrackStatus; at: string | null }
    | { kind: 'payment'; payment: PaymentUpdate; at: string };
  const dated: Card[] = [
    ...TRACK_STEPS.filter((_, i) => states[i] === 'done').map((status) => ({ kind: 'step' as const, status, at: view.times[status] ?? null })),
    ...view.payments.map((payment) => ({ kind: 'payment' as const, payment, at: payment.at })),
  ];
  const sorted = newestFirst(dated);
  const currentUpdates = current ? newestFirst(groups.get(current) ?? []) : [];

  return (
    <ol className="ot-all" data-testid="all-updates">
      {upcoming.map((status) => (
        <li key={status} className="ot-all__item ot-all__item--upcoming" data-step={status}>
          <span className="ot-all__dot" aria-hidden="true" />
          <div className="ot-all__card ot-all__card--upcoming">
            <span className="ot-all__title">{TRACK_STATUS[status].customer}</span>
          </div>
        </li>
      ))}
      {current && (
        <li className="ot-all__item ot-all__item--current" data-step={current}>
          <span className="ot-all__dot ot-all__dot--current" aria-hidden="true" />
          <div className={`ot-all__card ot-all__card--current${current === 'delivered' ? ' ot-all__card--delivered' : ''}`}>
            <div className="ot-all__head">
              <span className="ot-all__title">{TRACK_STATUS[current].customer}</span>
              {view.times[current] && <span className="ot-all__time">{formatDhakaDateTime(view.times[current] ?? '')}</span>}
            </div>
            {currentUpdates.length > 0 ? (
              <ul className="ot-all__updates">
                {currentUpdates.map((u, i) => (
                  <li key={`${u.at ?? ''}-${i}`} className="ot-all__update" data-testid="courier-update">
                    <span className="ot-all__update-text">{u.text}</span>
                    {u.at && <span className="ot-all__update-time">{formatDhakaDateTime(u.at)}</span>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ot-all__line">{stepSentence(current, view.track.reachedArea)}</p>
            )}
          </div>
        </li>
      )}
      {sorted.map((card) =>
        card.kind === 'payment' ? (
          <li key={`pay-${card.at}-${card.payment.text}`} className="ot-all__item" data-testid="payment-update">
            <span className="ot-all__dot ot-all__dot--paid" aria-hidden="true" />
            <div className="ot-all__card ot-all__card--paid">
              <div className="ot-all__head">
                <span className="ot-all__title">{card.payment.title}</span>
                <span className="ot-all__time">{formatDhakaDateTime(card.payment.at)}</span>
              </div>
              <p className="ot-all__line">{card.payment.text}</p>
            </div>
          </li>
        ) : (
          <li key={card.status} className="ot-all__item ot-all__item--done" data-step={card.status}>
            <span className="ot-all__dot ot-all__dot--done" aria-hidden="true" />
            <div className="ot-all__card">
              <div className="ot-all__head">
                <span className="ot-all__title">{TRACK_STATUS[card.status].customer}</span>
                {card.at && <span className="ot-all__time">{formatDhakaDateTime(card.at)}</span>}
              </div>
              <p className="ot-all__line">
                {newestFirst(groups.get(card.status) ?? [])[0]?.text ?? stepSentence(card.status, false)}
              </p>
            </div>
          </li>
        )
      )}
    </ol>
  );
}

/**
 * Batch 35 Part 2: the customer's tracking card — the expected date (or
 * delivered date), the payment pill, the six steps with round icons, and
 * "See all updates" / "Track on Steadfast".
 */
export function OrderTrackingCard({ view }: { view: CustomerTrackingView }) {
  const [showAll, setShowAll] = useState(false);
  const { track } = view;
  const head = headline(view);
  const ended = track.status === 'cancelled' || track.status === 'returned';
  const states = stepStates(track);
  const latest = view.updates.length > 0 ? view.updates[view.updates.length - 1] : null;
  const note = track.note ? NOTE_TEXT[track.note] : null;

  return (
    <section className="ot-card ot-track" aria-label="Order tracking" data-testid="order-tracking">
      <p className="ot-track__label">{head.label}</p>
      <p className="ot-track__big" data-testid="tracking-headline">
        {head.value}
      </p>
      {view.pill && (
        <span className={`ot-pill ot-pill--${view.pill.tone}`} data-testid="payment-pill">
          {view.pill.text}
        </span>
      )}

      {ended ? (
        <div className="ot-ended" data-testid="order-ended">
          <span className="ot-ended__status" data-testid="delivery-status">
            {TRACK_STATUS[track.status].customer}
          </span>
          <p className="ot-ended__line">
            {track.status === 'cancelled'
              ? 'This order was cancelled. Questions? Chat with us.'
              : 'This parcel came back to us. Questions? Chat with us.'}
          </p>
        </div>
      ) : (
        <ol className="ot-steps order-steps" aria-label="Order progress" data-testid="order-steps">
          {TRACK_STEPS.map((status, index) => {
            const state = states[index];
            const time = view.times[status];
            const isCurrent = state === 'current';
            const isLast = index === TRACK_STEPS.length - 1;
            return (
              <li
                key={status}
                className={`ot-step ot-step--${state} order-steps__step order-steps__step--${state === 'upcoming' ? 'todo' : state}${
                  state === 'upcoming' ? '' : ' order-timeline__step--reached'
                }`}
                data-step={status}
                aria-current={isCurrent ? 'step' : undefined}
              >
                <span className="ot-step__rail">
                  <StepCircle status={status} state={state} />
                  {!isLast && <StepConnector fromState={state} fromStatus={status} />}
                </span>
                <div className={`ot-step__body${isCurrent ? ' ot-step__body--current' : ''}`}>
                  <div className="ot-step__head">
                    <span className="ot-step__title">
                      <span
                        className={`ot-step__name${isCurrent ? ' ot-step__name--current' : ''}`}
                        data-testid={isCurrent ? 'delivery-status' : undefined}
                      >
                        {STEP_LABELS[status]}
                      </span>
                      <StepBadge state={state} status={status} />
                    </span>
                    {state !== 'upcoming' && time && <span className="ot-step__time">{formatDhakaDateTime(time)}</span>}
                  </div>
                  {isCurrent && (
                    <>
                      <p className="ot-step__sentence">{stepSentence(status, track.reachedArea)}</p>
                      {track.note === 'on_hold' && <OnHoldBadge />}
                      {note && (
                        <p className="ot-step__note" data-testid="order-step-side">
                          {note}
                        </p>
                      )}
                      {latest && (status === 'in_transit' || status === 'out_for_delivery' || status === 'delivered') && (
                        <p className="ot-step__latest" data-testid="order-step-latest">
                          <span className="ot-step__latest-text">{latest.text}</span>
                          {latest.at && <span className="ot-step__latest-time">{formatDhakaTime(latest.at)}</span>}
                        </p>
                      )}
                      {status === 'out_for_delivery' && view.rider && (
                        <div className="ot-rider" data-testid="rider-row">
                          <span className="ot-rider__icon" aria-hidden="true">
                            <LineIcon name="bike" />
                          </span>
                          <span className="ot-rider__text">
                            <span className="ot-rider__name">Your rider: {view.rider.name}</span>
                            <span className="ot-rider__sub">Steadfast Courier</span>
                          </span>
                          <a className="ot-rider__call" href={telHref(view.rider.phone) ?? undefined}>
                            <LineIcon name="phone" />
                            Call
                          </a>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {showAll && <AllUpdates view={view} states={states} />}

      <div className="ot-track__footer">
        <button
          type="button"
          className="ot-link"
          onClick={() => setShowAll((v) => !v)}
          aria-expanded={showAll}
          data-testid="toggle-updates"
        >
          {showAll ? 'Hide updates' : 'See all updates'}
          <LineIcon name={showAll ? 'chevron-up' : 'chevron-down'} className="ot-link__icon" />
        </button>
        {view.booked && (
          <a
            className="ot-link order-detail__tracking-link"
            href={steadfastTrackingUrl(view.trackingLink)}
            target="_blank"
            rel="noopener noreferrer"
          >
            Track on Steadfast
            <LineIcon name="external" className="ot-link__icon" />
          </a>
        )}
      </div>
    </section>
  );
}
