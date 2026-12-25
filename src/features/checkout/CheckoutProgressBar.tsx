// Batch 48: the slim labelled stepper at the top of the three checkout
// screens (CartPage, DeliveryDetailsPage, OrderSummaryPage): Cart ->
// Delivery -> Payment. Done steps get a small filled circle with a tick,
// the current step a ring with a filled centre, upcoming ones a light ring.
// The Order placed page shows no stepper. Purely presentational.
// Fix 149: with deliveryProgress (only the Delivery page passes it) the
// steps are three bars instead; the Delivery bar fills as the form fills
// and a small van drives along it (styles in fix149-delivery.css).

import { Fragment, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import '../../styles/checkoutFinish.css';

const STEP_NAMES = ['Cart', 'Delivery', 'Payment'] as const;

interface CheckoutProgressBarProps {
  /** 1-3, the screen currently shown. */
  currentStep: 1 | 2 | 3;
  /** 0 to 1: how much of the delivery form is filled. */
  deliveryProgress?: number;
}

const VAN_WIDTH = 24;

export function CheckoutProgressBar({ currentStep, deliveryProgress }: CheckoutProgressBarProps) {
  const live = deliveryProgress !== undefined;
  const progress = live ? Math.min(1, Math.max(0, deliveryProgress)) : 0;
  const deliveryStep = useRef<HTMLSpanElement>(null);
  const [vanX, setVanX] = useState(0);

  useLayoutEffect(() => {
    if (!live) return;
    const measure = () => {
      const width = deliveryStep.current?.getBoundingClientRect().width ?? 0;
      setVanX(Math.max(0, progress * (width - VAN_WIDTH)));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [live, progress]);

  if (live) {
    return (
      <nav
        className="checkout-stepper checkout-stepper--live steps"
        aria-label={`Checkout, step ${currentStep} of 3`}
        data-testid="checkout-stepper"
      >
        {STEP_NAMES.map((name, index) => {
          const step = index + 1;
          const state = step < currentStep ? 'done' : step === currentStep ? 'on' : 'next';
          const fill = state === 'done' ? 1 : state === 'on' ? progress : 0;
          return (
            <span
              key={name}
              ref={step === 2 ? deliveryStep : undefined}
              className={`checkout-stepper__step checkout-stepper__step--${state}${state === 'on' ? ' now' : ''}`}
              aria-current={state === 'on' ? 'step' : undefined}
            >
              <s aria-hidden="true">
                <i style={{ ['--p' as string]: fill } as CSSProperties} />
              </s>
              {step === 2 && (
                <span className="van" style={{ transform: `translateX(${vanX}px)` }} aria-hidden="true" data-testid="checkout-van">
                  <svg width="24" height="15" viewBox="0 0 24 15" fill="currentColor" aria-hidden="true">
                    <path d="M1 2.5A1.5 1.5 0 0 1 2.5 1H13a1.5 1.5 0 0 1 1.5 1.5V10H1z" />
                    <path d="M15.5 4H19l3.6 3.4c.3.3.4.6.4 1V10h-7.5z" />
                    <circle cx="6" cy="11.5" r="2.5" stroke="var(--dd-bg)" strokeWidth="1.3" />
                    <circle cx="18" cy="11.5" r="2.5" stroke="var(--dd-bg)" strokeWidth="1.3" />
                  </svg>
                </span>
              )}
              {name}
            </span>
          );
        })}
      </nav>
    );
  }

  return (
    <nav className="checkout-stepper" aria-label={`Checkout, step ${currentStep} of 3`} data-testid="checkout-stepper">
      {STEP_NAMES.map((name, index) => {
        const step = index + 1;
        const state = step < currentStep ? 'done' : step === currentStep ? 'on' : 'next';
        return (
          <Fragment key={name}>
            {index > 0 && (
              <i className={`checkout-stepper__line${step <= currentStep ? '' : ' checkout-stepper__line--off'}`} aria-hidden="true" />
            )}
            <span
              className={`checkout-stepper__step checkout-stepper__step--${state}`}
              aria-current={state === 'on' ? 'step' : undefined}
            >
              <i className="checkout-stepper__dot" aria-hidden="true">
                {state === 'done' && (
                  <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M2.5 6.2l2.2 2.2L9.5 3.6" />
                  </svg>
                )}
              </i>
              {name}
            </span>
          </Fragment>
        );
      })}
    </nav>
  );
}
