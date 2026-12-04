import { useState } from 'react';
import { initialsOf } from '../../../lib/customerBalance';

/** Fix 74.1: the customer's Google photo when there is one, else initials.
 *  Google's picture host is not Supabase, so photos cost no Supabase bandwidth. */
export function CustomerAvatar({ name, photoUrl, size }: { name: string; photoUrl: string | null; size: number }) {
  const [broken, setBroken] = useState(false);
  const style = { width: size, height: size, fontSize: Math.round(size * 0.34) };
  if (photoUrl && !broken) {
    return (
      <img
        className="cx-avatar"
        style={style}
        src={photoUrl}
        alt=""
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
        data-testid="customer-avatar-photo"
      />
    );
  }
  return (
    <span className="cx-avatar cx-avatar--initials" style={style} aria-hidden="true" data-testid="customer-avatar-initials">
      {initialsOf(name)}
    </span>
  );
}
