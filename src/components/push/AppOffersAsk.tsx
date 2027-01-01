import { useEffect, useState, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router-dom';
import { useLiveCampaigns } from '../../contexts/CampaignContext';
import { usePush } from '../../hooks/usePush';
import { orderNoteGate, subscribeOrderNoteGate } from '../../lib/orderNotes';
import { appAskDue, appAskedRecord, rememberAppAsked } from '../../lib/push';
import { winterPopupSeen } from '../campaign/WinterPopup';
import { PushAskSheet } from './PushAskSheet';

/** Home is seen first, then the question. */
const ASK_AFTER_MS = 2500;

function installedApp(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/**
 * Fix 175: the installed app asks by itself, a moment after it opens, on Home
 * or Shop: twice at most, a week apart, and once to somebody who only gets
 * parcel news. Never on a visit in the browser, and never together with the
 * campaign pop-up or a note about an order (then on the next opening).
 */
export function AppOffersAsk() {
  const { status, offers } = usePush();
  const { pathname } = useLocation();
  const campaigns = useLiveCampaigns();
  const gate = useSyncExternalStore(subscribeOrderNoteGate, orderNoteGate);
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);

  const onShopPage = pathname === '/' || pathname === '/shop';
  const noteFree = gate === 'off' || gate === 'none';
  const popupComing = campaigns.some((c) => c.style === 'winter' && !winterPopupSeen(c.id));

  useEffect(() => {
    if (done || !onShopPage || !noteFree || popupComing || !installedApp()) return undefined;
    if (!appAskDue(status, offers, appAskedRecord(), Date.now())) return undefined;
    const id = window.setTimeout(() => {
      rememberAppAsked();
      setDone(true);
      setOpen(true);
    }, ASK_AFTER_MS);
    return () => window.clearTimeout(id);
  }, [done, onShopPage, noteFree, popupComing, status, offers]);

  return <PushAskSheet isOpen={open} onClose={() => setOpen(false)} onNotNow={keepCount} />;
}

/** Already counted when it opened. */
function keepCount(): void {
  return undefined;
}
