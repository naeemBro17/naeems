import { useEffect } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { supabase } from '../../lib/supabase';
import { clearGuestClaims, readGuestClaims } from '../../lib/guestCheckout';
import { fetchMyFirstOrderCoupon } from '../../lib/firstOrder';
import { claimWithCode } from '../../lib/push';

/** Fix 170: after a customer logs in, orders placed on this browser without
 *  login join the account. The database checks each order's secret key.
 *  Fix 175: also an order placed inside Messenger, when the link to Chrome
 *  brought its code along. And the first visit signed in starts the days of
 *  the first-order coupon (once per browser is enough). */
export function GuestOrderClaim() {
  const { isCustomer, session } = useAuth();
  const userId = session?.user.id ?? null;

  useEffect(() => {
    void claimWithCode().then(() => {
      if (!isCustomer) return;
      const claims = readGuestClaims();
      if (claims.length === 0) return;
      void supabase.rpc('claim_guest_orders', { p_claims: claims }).then(({ error }) => {
        // On an error the keys stay, to try again on the next visit.
        if (!error) clearGuestClaims();
      });
    });
  }, [isCustomer]);
  useEffect(() => {
    if (!isCustomer || userId === null || startedBefore(userId)) return;
    void fetchMyFirstOrderCoupon(null);
  }, [isCustomer, userId]);

  return null;
}

const STARTED = 'nph_first_order_started';

function startedBefore(userId: string): boolean {
  try {
    if (localStorage.getItem(STARTED) === userId) return true;
    localStorage.setItem(STARTED, userId);
  } catch {
    // Asked again next time; the database keeps the first date.
  }
  return false;
}
