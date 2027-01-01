import { useState } from 'react';
import { barClosed, closeBar, currentInApp, inAppAppName, requestInAppHelp } from '../../lib/inAppBrowser';

/**
 * Fix 173: inside Facebook / Messenger / Instagram's own browser, a dark box
 * at the top says that some things are switched off there and how to fix it.
 * The page never jumps to Chrome by itself. Fix 175: its button opens the
 * invitation (InAppInvite), which has the reasons and the real button.
 * The x hides the box for the rest of the visit. Normal browsers never see
 * any of this.
 *
 * The emoji here are on purpose (the owner asked for them in these helper
 * messages only); everywhere else the shop uses SVG icons.
 */
export function InAppBrowserBar() {
  const [info] = useState(currentInApp);
  const [hidden, setHidden] = useState(barClosed);

  if (!info.inApp || hidden) return null;
  const at = info.platform === 'android' ? 'Chrome-এ' : 'Safari-তে';

  return (
    <div className="inapp-bar" role="region" aria-label="Open in your browser" data-testid="inapp-bar">
      <p className="inapp-bar__title">{inAppAppName(navigator.userAgent)}-এর ভেতরে কিছু সুবিধা বন্ধ থাকে 😭</p>
      <div className="inapp-bar__row">
        <div className="inapp-bar__copy">
          <p className="inapp-bar__ask">{at} খুলুন 👉</p>
          <p className="inapp-bar__sub">সব সুবিধা পাবেন 🫰</p>
        </div>
        <button type="button" className="inapp-bar__btn" onClick={() => requestInAppHelp('arrival')} data-testid="inapp-open">
          খুলুন
        </button>
      </div>
      <button
        type="button"
        className="inapp-bar__close"
        aria-label="Close"
        onClick={() => {
          closeBar();
          setHidden(true);
        }}
        data-testid="inapp-close"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </div>
  );
}
