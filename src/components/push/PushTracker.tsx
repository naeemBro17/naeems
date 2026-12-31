import { useEffect, useRef } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useCart } from '../../contexts/CartContext';
import { usePush } from '../../hooks/usePush';
import { pushKey, syncPush } from '../../lib/push';
import { supabase } from '../../lib/supabase';

/** After the last change to the cart. */
const CART_WAIT_MS = 4000;

/**
 * Fix 174: keeps this phone's notification record right. Looks once the
 * first screen is up, and again when somebody signs in or out (so a shared
 * phone never gets the last person's parcel news). Only for a phone that
 * switched "Offers" on, it tells the shop how many things are in the cart
 * (a number, never what), for the one cart reminder.
 */
export function PushTracker() {
  const { session, isLoading } = useAuth();
  const { itemCount } = useCart();
  const { status, offers } = usePush();
  const userId = session?.user.id ?? null;
  const told = useRef<number | null>(null);

  useEffect(() => {
    if (isLoading) return undefined;
    const id = window.setTimeout(() => void syncPush(userId), 1500);
    return () => window.clearTimeout(id);
  }, [isLoading, userId]);

  useEffect(() => {
    if (status !== 'on' || !offers) {
      told.current = null;
      if (status === 'on') saveTold(0);
      return undefined;
    }
    // The first look only counts when something is in the cart already; the
    // time starts again only when the cart really changes.
    if (told.current === null) {
      told.current = readTold();
    }
    if (told.current === itemCount) return undefined;
    const id = window.setTimeout(() => {
      const key = pushKey();
      if (!key) return;
      told.current = itemCount;
      saveTold(itemCount);
      void supabase.rpc('push_cart', { p_key: key, p_items: itemCount }).then(() => undefined);
    }, CART_WAIT_MS);
    return () => window.clearTimeout(id);
  }, [status, offers, itemCount]);

  return null;
}

const TOLD = 'nph_push_cart';

function readTold(): number {
  try {
    return Number(localStorage.getItem(TOLD) ?? 0) || 0;
  } catch {
    return 0;
  }
}

function saveTold(count: number): void {
  try {
    localStorage.setItem(TOLD, String(count));
  } catch {
    // It is told again next time; harmless.
  }
}
