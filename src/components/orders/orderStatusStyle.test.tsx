import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { TRACK_STEPS } from '../../lib/orderTracking';
import { ORDER_STATUS_STYLE, OrderStatusIcon, StatusDot, isStepStatus, stepOfSavedStatus, trackPillProps } from './orderStatusStyle';

const HEX = /^#[0-9A-F]{6}$/;

const containers: HTMLDivElement[] = [];

afterEach(() => {
  for (const el of containers.splice(0)) document.body.removeChild(el);
});

function render(node: JSX.Element): HTMLDivElement {
  const container = document.createElement('div');
  containers.push(container);
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(node);
  });
  return container;
}

describe('Fix 76.2: one look per status', () => {
  it('every one of the six steps has both colour pairs and an icon', () => {
    expect(Object.keys(ORDER_STATUS_STYLE).sort()).toEqual([...TRACK_STEPS].sort());
    for (const step of TRACK_STEPS) {
      if (!isStepStatus(step)) throw new Error(`${step} is not a step`);
      const c = ORDER_STATUS_STYLE[step];
      for (const value of [c.bgLight, c.fgLight, c.bgDark, c.fgDark]) expect(value).toMatch(HEX);
      const el = render(<OrderStatusIcon status={step} />);
      const badge = el.querySelector('.st-badge');
      expect(badge?.getAttribute('data-status')).toBe(step);
      expect(badge?.querySelector('svg')).not.toBeNull();
    }
  });

  it('the approved light colours (Naeem, Fix 76.1)', () => {
    expect(ORDER_STATUS_STYLE.processing).toMatchObject({ bgLight: '#FEF3C7', fgLight: '#B45309' });
    expect(ORDER_STATUS_STYLE.confirmed).toMatchObject({ bgLight: '#DBEAFE', fgLight: '#1D4ED8' });
    expect(ORDER_STATUS_STYLE.booked).toMatchObject({ bgLight: '#F3E8FF', fgLight: '#9333EA' });
    expect(ORDER_STATUS_STYLE.in_transit).toMatchObject({ bgLight: '#FCE7F3', fgLight: '#DB2777' });
    expect(ORDER_STATUS_STYLE.out_for_delivery).toMatchObject({ bgLight: '#CCFBF1', fgLight: '#0F766E' });
    expect(ORDER_STATUS_STYLE.delivered).toMatchObject({ bgLight: '#DCFCE7', fgLight: '#15803D' });
  });

  it('matches the tracking card exactly, light and dark', () => {
    const card = readFileSync('src/components/orders/OrderTrackingCard.tsx', 'utf8');
    const css = readFileSync('src/styles/orderTracking.css', 'utf8');
    const ink: Record<string, string> = {
      processing: 'amber',
      confirmed: 'blue',
      booked: 'purple',
      in_transit: 'pink',
      out_for_delivery: 'teal',
      delivered: 'green',
    };
    for (const step of TRACK_STEPS) {
      if (!isStepStatus(step)) continue;
      const c = ORDER_STATUS_STYLE[step];
      const name = ink[step];
      expect(card).toContain(`var(--ot-${name}, ${c.fgLight})`);
      expect(card).toContain(`var(--ot-${name}-bg, ${c.bgLight})`);
      expect(css).toContain(`--ot-${name}: ${c.fgDark}; --ot-${name}-bg: ${c.bgDark};`);
    }
  });

  it('no status is orange', () => {
    for (const c of Object.values(ORDER_STATUS_STYLE)) {
      for (const value of [c.bgLight, c.fgLight, c.bgDark, c.fgDark]) expect(value.toUpperCase()).not.toBe('#FF7A45');
    }
  });

  it('Delivered keeps its even-odd fill (the tick) and Handed to Courier fills the hand with the circle colour', () => {
    const delivered = render(<OrderStatusIcon status="delivered" />).querySelector('svg');
    expect(delivered?.getAttribute('fill-rule')).toBe('evenodd');
    const handed = render(<OrderStatusIcon status="booked" />);
    expect(handed.querySelector('path[fill="var(--st-bg)"]')).not.toBeNull();
  });

  it('text pills: a step gets its tint, Cancelled and Returned keep their tone', () => {
    expect(trackPillProps('in_transit').className).toBe('track-pill st-tint');
    expect(trackPillProps('cancelled')).toEqual({ className: 'track-pill track-pill--red' });
    expect(trackPillProps('returned')).toEqual({ className: 'track-pill track-pill--grey' });
  });

  it('saved statuses map to their step; Cancelled / Returned keep the plain dot', () => {
    expect(stepOfSavedStatus('pending')).toBe('processing');
    expect(stepOfSavedStatus('shipped')).toBe('in_transit');
    expect(stepOfSavedStatus('cancelled')).toBeNull();
    expect(render(<StatusDot status="returned" />).querySelector('i')?.className).toBe('');
    expect(render(<StatusDot status="delivered" />).querySelector('i')?.getAttribute('data-status')).toBe('delivered');
  });
});
