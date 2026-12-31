import { useEffect, useState } from 'react';
import { usePush } from '../../hooks/usePush';
import { androidChromeIntentUrl, currentInApp, inAppAppName } from '../../lib/inAppBrowser';
import { readGuestClaims } from '../../lib/guestCheckout';
import { linkGuestOrders, MAX_NOT_NOW, notNowCount } from '../../lib/push';
import { supabase } from '../../lib/supabase';
import { ChromeIcon } from '../shared/ChromeIcon';
import { PushAskSheet } from './PushAskSheet';

/** After the van scene has played. */
const ASK_AFTER_MS = 4200;
const askedKey = (orderId: string) => `nph_push_asked.${orderId}`;

function askedBefore(orderId: string): boolean {
  try {
    if (sessionStorage.getItem(askedKey(orderId)) === '1') return true;
    sessionStorage.setItem(askedKey(orderId), '1');
  } catch {
    // Without storage it may ask again after a reload; harmless.
  }
  return false;
}

/**
 * Fix 174, on "Order Placed": asks once whether she wants parcel news. On a
 * phone that already said yes, the new order is simply followed too. Inside
 * Messenger / Facebook / Instagram on Android, where notifications never
 * arrive, a card offers to open Chrome and carry this order along. On an
 * iPhone nothing shows there: Safari only allows it for an installed app.
 */
export function ParcelNews({ orderId }: { orderId: string }) {
  const { status } = usePush();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (status === 'on') {
      void linkGuestOrders();
      return undefined;
    }
    if (status !== 'off' || notNowCount() >= MAX_NOT_NOW) return undefined;
    const id = window.setTimeout(() => {
      if (!askedBefore(orderId)) setOpen(true);
    }, ASK_AFTER_MS);
    return () => window.clearTimeout(id);
  }, [status, orderId]);

  const inApp = currentInApp();
  if (inApp.inApp) return inApp.platform === 'android' ? <ChromeCard orderId={orderId} /> : null;
  return <PushAskSheet isOpen={open} onClose={() => setOpen(false)} />;
}

function ChromeCard({ orderId }: { orderId: string }) {
  const [code, setCode] = useState<string | null>(null);

  // Ready before the tap: Chrome only opens straight from a tap.
  useEffect(() => {
    let live = true;
    const token = readGuestClaims().find((c) => c.order_id === orderId)?.token ?? null;
    void supabase.rpc('push_follow_code', { p_order_id: orderId, p_token: token }).then(({ data }) => {
      if (live && typeof data === 'string' && data !== '') setCode(data);
    });
    return () => {
      live = false;
    };
  }, [orderId]);

  if (!code) return null;
  return (
    <section className="n174-chrome" data-testid="parcel-chrome">
      <b>পার্সেলের খবর ফোনে পেতে চান? 📦</b>
      <p>{inAppAppName(navigator.userAgent)}-এর ভেতরে notification আসে না 😔</p>
      <div className="n174-chrome__row">
        <div>
          <strong>ক্রোমে খুলে &quot;Yes&quot; চাপুন 👉</strong>
          <span>প্রতিটা ধাপের খবর পাবেন 🔔</span>
        </div>
        <button
          type="button"
          onClick={() => {
            window.location.href = androidChromeIntentUrl(`${window.location.origin}/?inbox=1&follow=${code}`);
          }}
          data-testid="parcel-chrome-open"
        >
          <ChromeIcon />
          খুলুন
        </button>
      </div>
    </section>
  );
}
