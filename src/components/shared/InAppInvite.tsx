import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useCart } from '../../contexts/CartContext';
import { useProducts } from '../../contexts/ProductContext';
import { useModalBackClose } from '../../hooks/useModalBackClose';
import { useToast } from '../../hooks/useToast';
import { packCart } from '../../lib/cartCarry';
import { fetchFirstOrderOffer, takaTight, type FirstOrderOffer } from '../../lib/firstOrder';
import { guestCheckoutOn, readGuestClaims } from '../../lib/guestCheckout';
import {
  androidAnyBrowserIntentUrl,
  androidChromeIntentUrl,
  carryUrl,
  currentInApp,
  inviteDueToday,
  markInvitedToday,
  markWayOutTried,
  onInAppHelpRequest,
  setInviteOpen,
  wayOutTried,
  type InviteReason,
} from '../../lib/inAppBrowser';
import { supabase } from '../../lib/supabase';

/** After the first screen has drawn. */
const SHOW_AFTER_MS = 1200;
/** Still here this long after the button: that browser did not open. */
const DID_NOT_OPEN_MS = 1600;
/** Pages the invitation never opens on by itself. */
const NOT_HERE = /^\/(admin|balance|book|checkout|wholesaler)/;

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Fix 175: inside Messenger / Facebook / Instagram's own browser, a pop-up
 * invites the visitor to open the shop in Chrome (Android) or Safari
 * (iPhone): once a day on arrival, at Checkout, and when Google login is
 * tapped. The cart and an order already placed here come along in the link.
 *
 * There is no x on purpose (the owner's decision). The first tap outside
 * only draws the eye to the button; a second one, or the phone's Back,
 * closes it. "Order here" appears once the way out was tried or refused, so
 * nobody who can't leave Messenger is ever stuck.
 *
 * The emoji are on purpose too (helper messages only).
 */
export function InAppInvite() {
  const [info] = useState(currentInApp);
  if (!info.inApp || info.platform === 'other') return null;
  return <Invite android={info.platform === 'android'} />;
}

function Invite({ android }: { android: boolean }) {
  const { session, isLoading } = useAuth();
  const { items } = useCart();
  const { settings } = useProducts();
  const { showToast } = useToast();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [reason, setReason] = useState<InviteReason | null>(null);
  const [offer, setOffer] = useState<FirstOrderOffer | null>(null);
  const [steps, setSteps] = useState(false);
  const [tried, setTried] = useState(wayOutTried);
  const [follow, setFollow] = useState<string | null>(null);
  const [nudge, setNudge] = useState(0);
  const timer = useRef<number | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const isOpen = reason !== null;
  const signedIn = session !== null;

  const show = useCallback(async (why: InviteReason) => {
    setOffer(await fetchFirstOrderOffer());
    setTried(wayOutTried());
    setSteps(false);
    setNudge(0);
    setReason(why);
  }, []);

  useEffect(() => onInAppHelpRequest((why) => void show(why)), [show]);

  // Arriving: once a day, a visitor without login, on a shop page.
  const here = !NOT_HERE.test(pathname);
  useEffect(() => {
    if (isLoading || signedIn || !here || !inviteDueToday()) return undefined;
    const id = window.setTimeout(() => {
      markInvitedToday();
      void show('arrival');
    }, SHOW_AFTER_MS);
    return () => window.clearTimeout(id);
  }, [isLoading, signedIn, here, show]);

  // An order already placed here comes along: its one-time code has to be
  // ready before the tap (Chrome only opens straight from a tap).
  useEffect(() => {
    if (!isOpen || follow !== null) return;
    const last = readGuestClaims().slice(-1)[0];
    if (!last) return;
    void supabase.rpc('push_follow_code', { p_order_id: last.order_id, p_token: last.token }).then(({ data }) => {
      if (typeof data === 'string' && data !== '') setFollow(data);
    });
  }, [isOpen, follow]);

  useEffect(() => {
    setInviteOpen(isOpen);
    if (!isOpen) return undefined;
    cardRef.current?.focus({ preventScroll: true });
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = before;
      setInviteOpen(false);
    };
  }, [isOpen]);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    []
  );

  const close = useCallback(() => {
    // Refused once: the next Checkout also offers "order here".
    markWayOutTried();
    setReason(null);
  }, []);
  useModalBackClose(isOpen, close);

  if (!isOpen) return null;

  const at = android ? 'Chrome-এ' : 'Safari-তে';
  const href = () => carryUrl({ path: reason === 'checkout' ? '/cart' : undefined, cart: packCart(items), follow });

  const leave = (any: boolean) => {
    markWayOutTried();
    window.location.href = any ? androidAnyBrowserIntentUrl(href()) : androidChromeIntentUrl(href());
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setTried(true);
      // Chrome came up: this page is behind it. Otherwise show the steps.
      if (document.visibilityState === 'visible') setSteps(true);
    }, DID_NOT_OPEN_MS);
  };

  const showSteps = () => {
    markWayOutTried();
    setTried(true);
    // "Open in browser" opens the address of this page: let it carry too.
    if (!android) window.history.replaceState(window.history.state, '', href());
    setSteps(true);
  };

  const copyLink = async () => {
    const ok = await copyText(href());
    showToast(ok ? `লিংক কপি হয়েছে। ${at} গিয়ে পেস্ট করুন` : 'লিংক কপি করা যায়নি');
  };

  const orderHere = () => {
    setReason(null);
    window.setTimeout(() => navigate('/checkout/delivery'), 0);
  };

  const outside = () => {
    if (nudge === 0) setNudge(1);
    else close();
  };

  const canOrderHere = tried && reason === 'checkout' && guestCheckoutOn(settings);

  return (
    <div className="f175-inv" data-testid="inapp-invite">
      <div className="f175-inv__dim" onClick={outside} aria-hidden="true" />
      <div ref={cardRef} tabIndex={-1} className="f175-inv__card" role="dialog" aria-modal="true" aria-label={`${at} খুলুন`} lang="bn">
        {steps ? (
          <div data-testid="inapp-steps">
            <p className="f175-inv__h">{at} খুলবেন যেভাবে</p>
            <ol className="f175-inv__steps">
              <li>উপরের ডানদিকের ••• চিহ্নে চাপুন</li>
              <li>&quot;Open in browser&quot; চাপুন</li>
            </ol>
            {android && (
              <button type="button" className="f175-inv__btn" onClick={() => leave(true)} data-testid="inapp-any-browser">
                ব্রাউজারে খুলুন
                <OutIcon />
              </button>
            )}
            <button
              type="button"
              className={android ? 'f175-inv__link' : 'f175-inv__btn'}
              onClick={() => void copyLink()}
              data-testid="inapp-copy"
            >
              লিংক কপি করুন
            </button>
          </div>
        ) : (
          <>
            {offer ? (
              <>
                <p className="f175-inv__k">প্রথম অর্ডারে</p>
                <p className="f175-inv__amt" data-testid="inapp-amount">
                  {takaTight(offer.amount)} ছাড় 🎁
                </p>
                <p className="f175-inv__s">
                  {at} লগইন করলেই পাবেন, {offer.days} দিনের জন্য
                  <br />
                  {takaTight(offer.min)} বা বেশি অর্ডারে
                </p>
              </>
            ) : (
              <>
                <p className="f175-inv__amt f175-inv__amt--words">{at} শপিং করুন</p>
                <p className="f175-inv__s">সব সুবিধা একসাথে পাবেন 🫰</p>
              </>
            )}
            <ul className="f175-inv__list">
              <li>
                <i aria-hidden="true">🔐</i>
                <span>
                  <b>সেফ লগইন</b>
                  Google দিয়ে এক ক্লিকে
                </span>
              </li>
              <li>
                <i aria-hidden="true">⚡</i>
                <span>
                  <b>ফাস্ট অর্ডার</b>
                  ঠিকানা একবার দিলেই হলো
                </span>
              </li>
              <li>
                <i aria-hidden="true">📦</i>
                <span>
                  <b>পার্সেল আপডেট</b>
                  কোথায় আছে, ফোনেই জানবেন
                </span>
              </li>
            </ul>
            <span className="f175-inv__hand" aria-hidden="true">
              👇
            </span>
            <button
              type="button"
              className={`f175-inv__btn${nudge > 0 ? ' f175-inv__btn--nudge' : ''}`}
              onClick={() => (android ? leave(false) : showSteps())}
              data-testid="inapp-open-invite"
            >
              {at} খুলুন
              <OutIcon />
            </button>
          </>
        )}
        {canOrderHere && (
          <button type="button" className="f175-inv__link" onClick={orderHere} data-testid="inapp-order-here">
            এখানেই অর্ডার করুন
          </button>
        )}
        {steps && !canOrderHere && (
          <button type="button" className="f175-inv__link" onClick={close} data-testid="inapp-stay">
            পরে করব
          </button>
        )}
      </div>
    </div>
  );
}

function OutIcon() {
  return (
    <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 17 17 7M9 7h8v8" />
    </svg>
  );
}
