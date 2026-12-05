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

/** "booked" is not a customer step (TRACK_STEPS skips it) but the card
 *  keeps its look and words ready for when it is shown. */
type StepKey = TrackStatus | 'booked';

/** Visual config for each tracking step. The light colours are the approved
 *  ones; the CSS variables let dark mode soften them (orderTracking.css). */
const STEP_CONFIG: Record<
  StepKey,
  {
    /** Icon stroke and circle border. */
    color: string;
    /** Icon circle background. */
    bg: string;
    /** A done connector line. */
    connectorColor: string;
  }
> = {
  processing: { color: 'var(--ot-amber, #B45309)', bg: 'var(--ot-amber-bg, #FEF3C7)', connectorColor: 'var(--ot-amber, #B45309)' },
  confirmed: { color: 'var(--ot-sky, #0369A1)', bg: 'var(--ot-sky-bg, #E0F2FE)', connectorColor: 'var(--ot-sky, #0369A1)' },
  booked: { color: 'var(--ot-violet, #6D28D9)', bg: 'var(--ot-violet-bg, #EDE9FE)', connectorColor: 'var(--ot-violet, #6D28D9)' },
  in_transit: { color: 'var(--ot-fuchsia, #A21CAF)', bg: 'var(--ot-fuchsia-bg, #FAE8FF)', connectorColor: 'var(--ot-fuchsia, #A21CAF)' },
  out_for_delivery: { color: 'var(--ot-teal, #0F766E)', bg: 'var(--ot-teal-bg, #CCFBF1)', connectorColor: 'var(--ot-teal, #0F766E)' },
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
  in_transit: 'In Transit',
  out_for_delivery: 'Out for Delivery',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  returned: 'Returned',
};

/** One friendly sentence for the step the order is on now. */
function stepSentence(status: StepKey, reachedArea: boolean): string {
  switch (status) {
    case 'processing':
      return "We've received your order and will confirm it soon.";
    case 'confirmed':
      return 'Your order is confirmed and we are packing it.';
    case 'booked':
      return 'Your parcel is packed and booked with Steadfast.';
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

/** Inline SVG icons for each tracking step (23×23, stroke 1.9). */
function StepIcon({ status, done }: { status: StepKey; done: boolean }) {
  const size = 23;
  const s = { width: size, height: size, fill: 'none', strokeWidth: 1.9, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  switch (status) {
    case 'processing': // clock
      return (
        <svg viewBox="0 0 24 24" {...s}>
          <circle cx="12" cy="12" r="9" stroke="currentColor" />
          <polyline points="12,7 12,12 15,14" stroke="currentColor" />
        </svg>
      );
    case 'confirmed': // clipboard check
      return (
        <svg viewBox="0 0 24 24" {...s}>
          <rect x="8" y="2" width="8" height="4" rx="1" stroke="currentColor" />
          <path d="M8 2H6a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2h-2" stroke="currentColor" />
          <polyline points="9,12 11,14 15,10" stroke="currentColor" />
        </svg>
      );
    case 'booked': // package
      return (
        <svg viewBox="0 0 24 24" {...s}>
          <polyline points="21,8 21,21 3,21 3,8" stroke="currentColor" />
          <rect x="1" y="3" width="22" height="5" rx="1" stroke="currentColor" />
          <line x1="10" y1="12" x2="14" y2="12" stroke="currentColor" />
        </svg>
      );
    case 'in_transit': // truck with motion lines
      return (
        <svg viewBox="0 0 24 24" {...s}>
          <path d="M1 3h15v13H1z" stroke="currentColor" />
          <path d="M16 8h4l3 3v5h-7V8z" stroke="currentColor" />
          <circle cx="5.5" cy="18.5" r="2.5" stroke="currentColor" />
          <circle cx="18.5" cy="18.5" r="2.5" stroke="currentColor" />
          {done && <line x1="1" y1="7" x2="4" y2="7" stroke="currentColor" strokeDasharray="1 1.5" />}
        </svg>
      );
    case 'out_for_delivery': // scooter
      return (
        <svg viewBox="0 0 24 24" {...s}>
          <circle cx="5" cy="17" r="3" stroke="currentColor" />
          <circle cx="19" cy="17" r="3" stroke="currentColor" />
          <path d="M5 17H2V11l3-5h8l1 4h3l2 4" stroke="currentColor" />
          <path d="M13 6l1 4" stroke="currentColor" />
        </svg>
      );
    case 'delivered': // hand holding box
      return (
        <svg viewBox="0 0 24 24" {...s}>
          <path d="M18 8h2a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2H4" stroke="currentColor" />
          <path d="M4 14l-2-2 2-2" stroke="currentColor" />
          <rect x="6" y="4" width="8" height="8" rx="1" stroke="currentColor" />
          <line x1="10" y1="4" x2="10" y2="12" stroke="currentColor" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 24 24" {...s}>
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
      <StepIcon status={status} done={state === 'done'} />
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
    if (u.step && TRACK_STEPS.includes(u.step)) current = u.step;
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
 * delivered date), the payment pill, the five steps with round icons, and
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
