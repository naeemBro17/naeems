import type { CSSProperties, ReactElement } from 'react';
import { TRACK_STATUS, TRACK_STEPS, type TrackStatus } from '../../lib/orderTracking';
import {
  ConfirmedIcon,
  DeliveredIcon,
  HandedToCourierIcon,
  InTransitIcon,
  OutForDeliveryIcon,
  PendingIcon,
} from './trackingIcons';

/* Fix 76.2 — one look per status on every screen: the approved icon and
   colour pair of the six tracking steps (Fix 76.1). The tracking card keeps
   its own copy of the same values (OrderTrackingCard.tsx, orderTracking.css);
   orderStatusStyle.test.ts checks the two never drift apart. Cancelled and
   Returned are not steps and keep their own look. */

/** The six steps (TRACK_STEPS). */
export type StepStatus = Exclude<TrackStatus, 'cancelled' | 'returned'>;

export interface StatusColours {
  /** Circle background / pill tint, light mode. */
  bgLight: string;
  /** Icon and label colour, light mode. */
  fgLight: string;
  bgDark: string;
  fgDark: string;
}

export const ORDER_STATUS_STYLE: Record<StepStatus, StatusColours> = {
  processing: { bgLight: '#FEF3C7', fgLight: '#B45309', bgDark: '#3A2A0A', fgDark: '#FBBF24' },
  confirmed: { bgLight: '#DBEAFE', fgLight: '#1D4ED8', bgDark: '#0E2240', fgDark: '#60A5FA' },
  booked: { bgLight: '#F3E8FF', fgLight: '#9333EA', bgDark: '#2A1645', fgDark: '#C084FC' },
  in_transit: { bgLight: '#FCE7F3', fgLight: '#DB2777', bgDark: '#3A1229', fgDark: '#F472B6' },
  out_for_delivery: { bgLight: '#CCFBF1', fgLight: '#0F766E', bgDark: '#0B2F2C', fgDark: '#2DD4BF' },
  delivered: { bgLight: '#DCFCE7', fgLight: '#15803D', bgDark: '#0F2E1A', fgDark: '#4ADE80' },
};

export function isStepStatus(status: TrackStatus): status is StepStatus {
  return (TRACK_STEPS as readonly TrackStatus[]).includes(status);
}

/** The step a saved order status stands for, where the list only has the
 *  saved status (no courier data): 'shipped' reads "In transit", as in
 *  SAVED_STATUS_NAME. Null for Cancelled / Returned. */
export function stepOfSavedStatus(status: string): StepStatus | null {
  switch (status) {
    case 'pending':
      return 'processing';
    case 'confirmed':
      return 'confirmed';
    case 'shipped':
      return 'in_transit';
    case 'delivered':
      return 'delivered';
    default:
      return null;
  }
}

/** The four colours as CSS variables; orderStatus.css picks the light or
 *  dark pair into --st-bg / --st-fg (class "st-tint"). */
export function statusStyleVars(status: StepStatus): CSSProperties {
  const c = ORDER_STATUS_STYLE[status];
  const vars: Record<string, string> = {
    '--st-bg-light': c.bgLight,
    '--st-fg-light': c.fgLight,
    '--st-bg-dark': c.bgDark,
    '--st-fg-dark': c.fgDark,
  };
  return vars as CSSProperties;
}

/** Class and style for a text status pill (.track-pill): a step gets its
 *  own tint, Cancelled / Returned keep their tone. */
export function trackPillProps(status: TrackStatus): { className: string; style?: CSSProperties } {
  if (isStepStatus(status)) return { className: 'track-pill st-tint', style: statusStyleVars(status) };
  return { className: `track-pill track-pill--${TRACK_STATUS[status].tone}` };
}

/** Each icon's size inside the tracking card's 42 px circle (Fix 76.1). */
const ICON_IN_42: Record<StepStatus, number> = {
  processing: 24,
  confirmed: 24,
  booked: 32,
  in_transit: 24,
  out_for_delivery: 27,
  delivered: 27,
};

function StepGlyph({ status, size }: { status: StepStatus; size: number }): ReactElement {
  switch (status) {
    case 'processing':
      return <PendingIcon size={size} />;
    case 'confirmed':
      return <ConfirmedIcon size={size} />;
    case 'booked':
      return <HandedToCourierIcon size={size} tint="var(--st-bg)" />;
    case 'in_transit':
      return <InTransitIcon size={size} />;
    case 'out_for_delivery':
      return <OutForDeliveryIcon size={size} />;
    case 'delivered':
      return <DeliveredIcon size={size} />;
  }
}

/** The step's icon in its round badge: the circle in the status's
 *  background with a thin ring and the icon in its colour, light and dark —
 *  the tracking card's circle, smaller. `size` is the badge's diameter. */
export function OrderStatusIcon({ status, size = 26 }: { status: StepStatus; size?: number }): ReactElement {
  const icon = Math.round((size * ICON_IN_42[status]) / 39);
  return (
    <span
      className="st-tint st-badge"
      style={{ ...statusStyleVars(status), width: size, height: size }}
      aria-hidden="true"
      data-status={status}
    >
      <StepGlyph status={status} size={icon} />
    </span>
  );
}

/** A small status dot (an <i>, sized by the list's own CSS) in the step's
 *  colour, for lists that only have the saved status. Cancelled / Returned
 *  keep the list's own dot colour. */
export function StatusDot({ status }: { status: string }): ReactElement {
  const step = stepOfSavedStatus(status);
  if (step === null) return <i aria-hidden="true" />;
  return <i className="st-dot st-tint" style={statusStyleVars(step)} aria-hidden="true" data-status={step} />;
}
