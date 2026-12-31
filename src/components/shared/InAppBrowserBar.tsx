import { useEffect, useRef, useState } from 'react';
import { BottomSheet } from './BottomSheet';
import { useToast } from '../../hooks/useToast';
import {
  barClosed,
  closeBar,
  currentInApp,
  inAppAppName,
  onInAppHelpRequest,
  reopenInChrome,
} from '../../lib/inAppBrowser';

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

type SheetKind = 'google' | 'how';

/** A plain outline of a browser wheel (round, with a small circle inside). */
function ChromeIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="3" />
      <path d="M12 9h8.4M14.6 13.5l-4.2 7.3M9.4 13.5l-4.2-7.3" />
    </svg>
  );
}

/**
 * Fix 173: inside Facebook / Messenger / Instagram's own browser, a dark box
 * at the top (it stands out from the page) says what is switched off there
 * and how to fix it: on Android a button opens Chrome, on iPhone "How?" shows
 * two steps for Safari. The page never jumps to Chrome by itself. The Google
 * login buttons open the same help (lib/inAppBrowser.ts). ✕ hides the box for
 * the rest of the visit. Normal browsers never see any of this.
 *
 * The emoji here are on purpose (the owner asked for them in these helper
 * messages only); everywhere else the shop uses SVG icons.
 */
export function InAppBrowserBar() {
  const [info] = useState(currentInApp);
  const [hidden, setHidden] = useState(barClosed);
  const [sheet, setSheet] = useState<SheetKind | null>(null);
  const { showToast } = useToast();
  const timer = useRef<number | null>(null);

  // The Google login buttons ask for the same help (lib/inAppBrowser.ts).
  useEffect(() => onInAppHelpRequest(() => setSheet('google')), []);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  if (!info.inApp) return null;
  const android = info.platform === 'android';
  const appName = inAppAppName(navigator.userAgent);
  const browserAt = android ? 'ক্রোমে' : 'সাফারিতে';
  const browserNeeds = android ? 'ক্রোম' : 'সাফারি';

  const openChrome = () => {
    reopenInChrome();
    // If Chrome did not come up, this page is still here: show the steps.
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setSheet('how'), 1500);
  };

  const copyLink = async () => {
    const ok = await copyText(window.location.href);
    showToast(ok ? `লিংক কপি হয়েছে। ${browserAt} খুলে পেস্ট করুন` : 'লিংক কপি করা যায়নি');
  };

  const steps = (
    <ol className="inapp-sheet__steps">
      <li>উপরের ডানদিকের ••• চিহ্নে চাপুন</li>
      <li>&quot;Open in browser&quot; চাপুন</li>
    </ol>
  );

  return (
    <>
      {!hidden && (
        <div className="inapp-bar" role="region" aria-label="Open in your browser" data-testid="inapp-bar">
          <p className="inapp-bar__title">{appName}-এর ভেতরে কিছু সুবিধা বন্ধ থাকে 😭</p>
          <div className="inapp-bar__row">
            <div className="inapp-bar__copy">
              <p className="inapp-bar__ask">{browserAt} খুলুন 👉</p>
              <p className="inapp-bar__sub">সব সুবিধা পাবেন 🫰</p>
            </div>
            {android ? (
              <button type="button" className="inapp-bar__btn" onClick={openChrome} data-testid="inapp-open">
                <ChromeIcon />
                খুলুন
              </button>
            ) : (
              <button type="button" className="inapp-bar__btn" onClick={() => setSheet('how')} data-testid="inapp-how">
                কীভাবে?
              </button>
            )}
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
      )}
      <BottomSheet
        isOpen={sheet !== null}
        onClose={() => setSheet(null)}
        panelClassName="inapp-panel"
        title={sheet === 'google' ? `Google দিয়ে লগইন করতে ${browserNeeds} লাগবে` : `${browserAt} খুলবেন যেভাবে`}
      >
        <div className="inapp-sheet" data-testid="inapp-sheet">
          {sheet === 'google' ? (
            <>
              <p className="inapp-sheet__text">{appName}-এর ভেতরের browser Google লগইন আটকে দেয় 😕</p>
              {android ? (
                <>
                  <p className="inapp-sheet__strong">ক্রোমে খুললে এক ট্যাপেই লগইন 👇</p>
                  <button type="button" className="inapp-sheet__btn" onClick={openChrome} data-testid="inapp-open-sheet">
                    <ChromeIcon />
                    ক্রোমে খুলুন
                  </button>
                  <button type="button" className="inapp-sheet__skip" onClick={() => setSheet(null)}>
                    এখন না
                  </button>
                </>
              ) : (
                <>
                  <p className="inapp-sheet__strong">সাফারিতে খুললে এক ট্যাপেই লগইন 👇</p>
                  {steps}
                  <button type="button" className="inapp-sheet__btn" onClick={() => setSheet(null)}>
                    বুঝেছি
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              {steps}
              {android && (
                <button type="button" className="inapp-sheet__btn" onClick={openChrome}>
                  <ChromeIcon />
                  আবার চেষ্টা করুন
                </button>
              )}
              <button
                type="button"
                className={`inapp-sheet__btn${android ? ' inapp-sheet__btn--line' : ''}`}
                onClick={() => void copyLink()}
                data-testid="inapp-copy"
              >
                লিংক কপি করুন
              </button>
            </>
          )}
        </div>
      </BottomSheet>
    </>
  );
}
