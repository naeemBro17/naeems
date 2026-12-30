import type { AppSettings } from '../types';

/**
 * Fix 170: ordering without login. Switched on by the database update
 * (app_settings 'guest_checkout' = 'on'); before it is run, or with the
 * value 'off', checkout asks for login as before.
 */
export function guestCheckoutOn(settings: Pick<AppSettings, 'guest_checkout'>): boolean {
  return settings.guest_checkout === 'on';
}

export interface GuestClaim {
  order_id: string;
  token: string;
}

const KEY = 'nph_guest_claims';

/** The orders placed on this browser without login, newest last. */
export function readGuestClaims(): GuestClaim[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (!Array.isArray(list)) return [];
    return list.filter(
      (c): c is GuestClaim =>
        typeof c === 'object' && c !== null && typeof (c as GuestClaim).order_id === 'string' && typeof (c as GuestClaim).token === 'string'
    );
  } catch {
    return [];
  }
}

export function saveGuestClaim(claim: GuestClaim): void {
  try {
    localStorage.setItem(KEY, JSON.stringify([...readGuestClaims(), claim].slice(-20)));
  } catch {
    // Storage refused: the order is placed all the same.
  }
}

export function clearGuestClaims(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing to do.
  }
}
