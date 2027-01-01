import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useCart } from '../../contexts/CartContext';
import { useCheckoutState } from '../../features/checkout/useCheckoutState';
import { showsBottomNav, useNavShown } from '../../lib/bottomNav';
import { useBuyBarState } from '../../lib/buyBarState';
import { openSideCart, useSideCart } from '../../lib/sideCart';
import { awayText, freeDeliveryProgress, overText, type FreeDeliveryRule } from '../../lib/freeDelivery';
import { playChime, playPop, playUnlock, setCampaignSoundOn, useCampaignSoundOn } from '../../lib/campaignSound';
import { prefersReducedMotion } from '../../lib/viewTransition';
import { bundlePieces } from '../../lib/cartBundles';

/* ------------------------------------------------------------ hop signal */

/** Every mascot on screen hops when this ticks (a product added, free
 *  delivery unlocked). */
let hops = 0;
const hopListeners = new Set<() => void>();

function bumpHop(): void {
  hops += 1;
  hopListeners.forEach((l) => l());
}

function subscribeHop(listener: () => void): () => void {
  hopListeners.add(listener);
  return () => {
    hopListeners.delete(listener);
  };
}

function hopSnapshot(): number {
  return hops;
}

/* ------------------------------------------------------------ mascot */

/**
 * Batch 78: Naeem's mascot, a glossy orange ball with two small dark eyes
 * (CSS only, 40 px). It blinks every few seconds, glances left and right
 * and wiggles now and then, hops on every add and when free delivery is
 * unlocked; then its eyes turn into happy curves. Reduced motion: it
 * stands still (batch78.css).
 */
export function Mascot({ happy }: { happy: boolean }) {
  const hop = useSyncExternalStore(subscribeHop, hopSnapshot, hopSnapshot);
  const ref = useRef<HTMLSpanElement>(null);
  const firstHop = useRef(hop);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || hop === firstHop.current) return;
    // Restarts the hop when two adds come close together.
    el.classList.remove('b78-mascot--hop');
    void el.offsetWidth;
    el.classList.add('b78-mascot--hop');
  }, [hop]);
  return (
    <span ref={ref} className={`b78-mascot${happy ? ' b78-mascot--happy' : ''}`} aria-hidden="true" data-testid="free-delivery-mascot">
      <span className="b78-mascot__body">
        <span className="b78-mascot__eyes">
          <i className="b78-mascot__eye" />
          <i className="b78-mascot__eye" />
        </span>
      </span>
    </span>
  );
}

function SpeakerIcon({ on }: { on: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
      {on ? (
        <>
          <path d="M15.5 9a4 4 0 0 1 0 6" />
          <path d="M18 6.5a7.5 7.5 0 0 1 0 11" />
        </>
      ) : (
        <path d="M16 9.5l5 5M21 9.5l-5 5" />
      )}
    </svg>
  );
}

/* ------------------------------------------------------------ the card */

interface CardProps {
  rule: FreeDeliveryRule;
  /** Products total after sale prices, before any coupon. */
  subtotal: number;
  /** 'float': the bar over every shop page (opens the cart, has the
   *  speaker); 'cart': the card at the top of the cart page / side cart. */
  variant: 'float' | 'cart';
}

/** Batch 78: "You are ৳X away from free delivery" with the mascot and the
 *  progress bar (scaleX, never width); green and full once unlocked. */
export function FreeDeliveryCard({ rule, subtotal, variant }: CardProps) {
  const { unlocked, left, ratio } = freeDeliveryProgress(subtotal, rule);
  const soundOn = useCampaignSoundOn();
  const title = unlocked ? 'Free delivery unlocked' : awayText(left);
  const line = unlocked ? 'Nothing to pay for delivery on this order' : overText(rule.from);
  return (
    <div className={`b78-fd b78-fd--${variant}${unlocked ? ' b78-fd--done' : ''}`} data-testid={variant === 'float' ? 'free-delivery-bar' : 'free-delivery-card'}>
      {variant === 'float' && (
        <button type="button" className="b78-fd__open" onClick={openSideCart} aria-label={`Open cart. ${title}`} data-testid="free-delivery-open" />
      )}
      <Mascot happy={unlocked} />
      <span className="b78-fd__text">
        <b data-testid="free-delivery-title">{title}</b>
        <small>{line}</small>
      </span>
      {variant === 'float' && (
        <button
          type="button"
          className="b78-fd__sound"
          onClick={() => setCampaignSoundOn(!soundOn)}
          aria-label={soundOn ? 'Turn sounds off' : 'Turn sounds on'}
          aria-pressed={soundOn}
          data-testid="free-delivery-sound"
        >
          <SpeakerIcon on={soundOn} />
        </button>
      )}
      <span className="b78-fd__track" aria-hidden="true">
        <i className="b78-fd__fill" style={{ transform: `scaleX(${ratio})` }} />
      </span>
    </div>
  );
}

/** The card at the top of the cart page and the side cart. */
export function CartFreeDeliveryCard() {
  const { freeDelivery, subtotal, isEmpty } = useCheckoutState();
  if (!freeDelivery || isEmpty) return null;
  return <FreeDeliveryCard rule={freeDelivery} subtotal={subtotal} variant="cart" />;
}

/* ------------------------------------------------------------ floating bar */

/** Pages with their own card, and the admin side: no floating bar. Fix 91:
 *  nor the signed-out Account page (the intro with its slide button, and
 *  the sign-in screen): the bar sat on top of the slide button. */
export function showsFreeDeliveryBar(pathname: string, signedOut = false): boolean {
  if (signedOut && /^\/account\/?$/.test(pathname)) return false;
  return !/^\/(cart|checkout|book|admin|admin-access|wholesaler-access)(\/|$)/.test(pathname);
}

/** A sheet, dialog or the side cart is open (they lock the page scroll). */
function useOverlayOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const body = document.body;
    const read = () => setOpen(body.style.overflow === 'hidden' || body.classList.contains('b70-open'));
    read();
    const observer = new MutationObserver(read);
    observer.observe(body, { attributes: true, attributeFilter: ['style', 'class'] });
    return () => observer.disconnect();
  }, []);
  return open;
}

const CHIME_KEY = 'naeems.freeDeliveryChime';
/** Must match .b78-fd-wrap--out's animation (batch78.css). */
const LEAVE_MS = 300;

function chimedThisVisit(): boolean {
  try {
    return window.sessionStorage.getItem(CHIME_KEY) === '1';
  } catch {
    return false;
  }
}

function markChimed(): void {
  try {
    window.sessionStorage.setItem(CHIME_KEY, '1');
  } catch {
    // Private mode: it may chime once more this visit.
  }
}

/**
 * Batch 78: the floating free delivery bar. While a campaign is live with
 * "Free delivery from" set and the cart holds at least one of its products,
 * it sits just above the bottom bar (and above the flame button), or above
 * the product page's buy bar, on every shop page. Not on the cart or
 * checkout (they have their own card) and hidden while the side cart or a
 * sheet is open. A tap opens the cart. Mounted once in the app shell; it
 * also plays the sounds and makes the mascots hop.
 */
export function FreeDeliveryFloat() {
  const { pathname } = useLocation();
  const { freeDelivery: rule, subtotal, items, isCatalogLoading } = useCheckoutState();
  const { items: cartLines, bundles: cartBundles } = useCart();
  const sideCart = useSideCart();
  const overlay = useOverlayOpen();
  const navShown = useNavShown();
  const buyBar = useBuyBarState();
  const { session } = useAuth();

  // Batch 81: a bundle is a campaign item too.
  const hasCampaignLine = items.some((i) => i.sale !== null) || cartBundles.length > 0;
  const want = rule !== null && hasCampaignLine && showsFreeDeliveryBar(pathname, !session) && !sideCart.open && !overlay;
  const [mounted, setMounted] = useState(want);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (want) {
      setMounted(true);
      setLeaving(false);
      return undefined;
    }
    if (!mounted) return undefined;
    if (prefersReducedMotion()) {
      setMounted(false);
      return undefined;
    }
    setLeaving(true);
    const t = window.setTimeout(() => {
      setMounted(false);
      setLeaving(false);
    }, LEAVE_MS);
    return () => window.clearTimeout(t);
  }, [want, mounted]);

  // Sounds and hops. Nothing fires for what was already there when the page
  // opened (the cart and the campaign loading are not the shopper's doing).
  const pieces = cartLines.reduce((sum, l) => sum + l.quantity, 0) + bundlePieces(cartBundles);
  const ready = !isCatalogLoading;
  const unlocked = rule !== null && freeDeliveryProgress(subtotal, rule).unlocked;
  const ruleKey = rule ? `${rule.campaignId}:${rule.from}` : '';
  const prevRef = useRef({ pieces, want, unlocked, ruleKey, ready });
  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { pieces, want, unlocked, ruleKey, ready };
    const added = pieces > prev.pieces;
    if (added) bumpHop();
    if (want && !prev.want) {
      if (!chimedThisVisit() && playChime()) markChimed();
    } else if (added && want && prev.want) {
      playPop();
    }
    if (ready && prev.ready && ruleKey === prev.ruleKey && unlocked && !prev.unlocked) {
      bumpHop();
      const cardOnScreen = want || pathname === '/cart' || sideCart.open;
      if (cardOnScreen) playUnlock();
    }
  }, [pieces, want, unlocked, ruleKey, ready, pathname, sideCart.open]);

  if (!mounted || !rule) return null;

  const lift =
    showsBottomNav(pathname) !== null && navShown
      ? 'nav'
      : pathname.startsWith('/product/') && buyBar === 'shown'
        ? 'buy'
        : 'low';
  return (
    <div className={`b78-fd-wrap b78-fd-wrap--${lift}`}>
      <div className={`b78-fd-anim${leaving ? ' b78-fd-anim--out' : ''}`}>
        <FreeDeliveryCard rule={rule} subtotal={subtotal} variant="float" />
      </div>
    </div>
  );
}
