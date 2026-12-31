import { useEffect, useState } from 'react';
import { usePush } from '../../hooks/usePush';
import { useToast } from '../../hooks/useToast';
import { pushKey, turnOnProblem, turnOnPush } from '../../lib/push';
import { supabase } from '../../lib/supabase';
import { BellIcon } from './pushIcons';

/**
 * Fix 174: on a sold-out product, "Tell me when it's back": one message the
 * moment it can be bought again, for the size on the screen. Not shown where
 * the phone can't get notifications.
 */
export function BackInStockButton({ productId, variantId }: { productId: string; variantId: string | null }) {
  const { status } = usePush();
  const { showToast } = useToast();
  const [waiting, setWaiting] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setWaiting(false);
    const key = pushKey();
    if (status !== 'on' || !key) return undefined;
    let live = true;
    void supabase.rpc('push_wait', { p_key: key, p_product: productId, p_variant: variantId }).then(({ data }) => {
      if (live) setWaiting(data === true);
    });
    return () => {
      live = false;
    };
  }, [status, productId, variantId]);

  if (status !== 'on' && status !== 'off') return null;

  const tap = async () => {
    setBusy(true);
    if (status === 'off') {
      const result = await turnOnPush();
      if (result !== 'on') {
        setBusy(false);
        const problem = turnOnProblem(result);
        if (problem) showToast(problem, 'error');
        return;
      }
    }
    const next = !waiting;
    const { data, error } = await supabase.rpc('push_wait', { p_key: pushKey(), p_product: productId, p_variant: variantId, p_on: next });
    setBusy(false);
    if (error || (next && data !== true)) {
      showToast('That did not work. Please try again in a moment.', 'error');
      return;
    }
    setWaiting(next);
    if (next) showToast("Done. We'll tell you the moment it's back.");
  };

  return (
    <button type="button" className={`n174-back${waiting ? ' is-on' : ''}`} onClick={() => void tap()} disabled={busy} aria-pressed={waiting} data-testid="back-in-stock">
      <BellIcon size={18} />
      {waiting ? "We'll tell you when it's back" : "Tell me when it's back"}
    </button>
  );
}
