import { useEffect } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { supabase } from '../../lib/supabase';
import { clearGuestClaims, readGuestClaims } from '../../lib/guestCheckout';

/** Fix 170: after a customer logs in, orders placed on this browser without
 *  login join the account. The database checks each order's secret key. */
export function GuestOrderClaim() {
  const { isCustomer } = useAuth();

  useEffect(() => {
    if (!isCustomer) return;
    const claims = readGuestClaims();
    if (claims.length === 0) return;
    void supabase.rpc('claim_guest_orders', { p_claims: claims }).then(({ error }) => {
      // On an error the keys stay, to try again on the next visit.
      if (!error) clearGuestClaims();
    });
  }, [isCustomer]);

  return null;
}
