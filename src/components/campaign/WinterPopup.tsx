import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router-dom';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { useLiveCampaigns } from '../../contexts/CampaignContext';
import { useProducts } from '../../contexts/ProductContext';
import { campaignHeadline } from '../../lib/campaigns';
import { inviteOpen, subscribeInviteOpen } from '../../lib/inAppBrowser';
import { orderNoteGate, subscribeOrderNoteGate } from '../../lib/orderNotes';
import { splitWinterName } from '../../lib/winterName';
import { WINTER_GIRL, WinterSnow } from './WinterCard';

/** After the first screen has drawn. */
const SHOW_AFTER_MS = 1500;
/** Must match .wpop--out's animation (fix74-5.css). */
const LEAVE_MS = 260;

const seenKey = (id: string) => `naeems.winterPopSeen.${id}`;

function wasSeen(id: string): boolean {
  try {
    return window.localStorage.getItem(seenKey(id)) === '1';
  } catch {
    return false;
  }
}

/** Fix 175: this campaign's pop-up already had its turn here. */
export function winterPopupSeen(id: string): boolean {
  return wasSeen(id);
}

function markSeen(id: string): void {
  try {
    window.localStorage.setItem(seenKey(id), '1');
  } catch {
    // Storage blocked (private window): it may show again on the next visit.
  }
}

/**
 * Fix 74.5: the Winter campaign pop-up. Once per campaign per browser, on Home or Shop only, never together with the
 * order-note card (it waits until that card is not showing). Tapping the picture opens the campaign; x, outside or
 * Escape closes. Mounted once in the app shell.
 */
export function WinterPopup() {
  const campaigns = useLiveCampaigns();
  const { products, variantsFor } = useProducts();
  const gate = useSyncExternalStore(subscribeOrderNoteGate, orderNoteGate);
  // Fix 175: inside Messenger the invitation goes first.
  const invited = useSyncExternalStore(subscribeInviteOpen, inviteOpen);
  const { pathname } = useLocation();
  const navigate = useAppNavigate();
  const [ready, setReady] = useState(false);
  const [imgReady, setImgReady] = useState(false);
  const [closedId, setClosedId] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const mainRef = useRef<HTMLButtonElement>(null);

  const camp = campaigns.filter((c) => c.style === 'winter').sort((a, b) => a.ends_at.localeCompare(b.ends_at))[0] ?? null;
  const campId = camp?.id ?? null;

  useEffect(() => {
    const t = window.setTimeout(() => setReady(true), SHOW_AFTER_MS);
    return () => window.clearTimeout(t);
  }, []);

  // The picture is loaded before the pop-up shows, so it never appears without her.
  useEffect(() => {
    if (!campId || wasSeen(campId)) return;
    const img = new Image();
    img.onload = () => setImgReady(true);
    img.onerror = () => setImgReady(true);
    img.src = WINTER_GIRL;
  }, [campId]);

  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const onShopPage = path === '/' || path === '/shop';
  const noteFree = gate === 'off' || gate === 'none';
  const visible = camp !== null && ready && imgReady && onShopPage && noteFree && !invited && camp.id !== closedId && !wasSeen(camp.id);

  const close = (then?: () => void) => {
    if (!camp || leaving) return;
    markSeen(camp.id);
    setLeaving(true);
    window.setTimeout(() => {
      setClosedId(camp.id);
      setLeaving(false);
      then?.();
    }, LEAVE_MS);
  };

  useEffect(() => {
    if (!visible) return;
    mainRef.current?.focus({ preventScroll: true });
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!visible || !camp) return null;

  const { big, kicker } = splitWinterName(camp.name);
  const headline = campaignHeadline(camp, products, variantsFor);

  return (
    <div className={`wpop${leaving ? ' wpop--out' : ''}`} data-testid="winter-popup">
      <div className="wpop__dim" onClick={() => close()} aria-hidden="true" />
      <WinterSnow kind="pop" />
      <div className="wpop__stage" role="dialog" aria-modal="true" aria-label={headline ? `${camp.name}. ${headline}` : camp.name}>
        <button
          ref={mainRef}
          type="button"
          className="wpop__main"
          onClick={() => close(() => navigate(`/campaign/${camp.slug}`))}
          data-testid="winter-popup-open"
        >
          <img className="wpop__girl" src={WINTER_GIRL} alt="" width={560} height={520} decoding="async" />
          <span className="wpop__words">
            {kicker && <span className="wpop__kick">{kicker}</span>}
            <span className={big.length > 6 ? 'wpop__big wpop__big--long' : 'wpop__big'}>{big}</span>
            {headline && <span className="wpop__off">{headline}</span>}
          </span>
        </button>
      </div>
      <button type="button" className="wpop__x" onClick={() => close()} aria-label="Close" data-testid="winter-popup-close">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </div>
  );
}
