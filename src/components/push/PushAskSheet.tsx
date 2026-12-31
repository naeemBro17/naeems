import { useCallback, useEffect, useRef, useState } from 'react';
import { useModalBackClose } from '../../hooks/useModalBackClose';
import { useToast } from '../../hooks/useToast';
import { followWithCode, rememberNotNow, turnOnAll, turnOnProblem } from '../../lib/push';

/**
 * Our own question, before the phone's (Fix 174). Only "Yes" brings up the
 * phone's own Allow question, so a "Not now" never uses that one up. Fix 175:
 * a small glass card in the middle; one "Yes" turns on both offers and parcel
 * news, and the card says so. A tap outside only draws the eye to the two
 * buttons: one of them (or the phone's Back) closes it.
 */
export function PushAskSheet({ isOpen, onClose, onNotNow = rememberNotNow }: { isOpen: boolean; onClose: () => void; onNotNow?: () => void }) {
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [nudge, setNudge] = useState(0);
  const cardRef = useRef<HTMLDivElement>(null);

  const yes = async () => {
    setBusy(true);
    const result = await turnOnAll();
    if (result === 'on') await followWithCode();
    setBusy(false);
    onClose();
    if (result === 'on') showToast("Done. We'll keep you posted.");
    else {
      if (result === 'dismissed') onNotNow();
      const problem = turnOnProblem(result);
      if (problem) showToast(problem, 'error');
    }
  };

  const notNow = useCallback(() => {
    if (busy) return;
    onNotNow();
    onClose();
  }, [busy, onNotNow, onClose]);
  useModalBackClose(isOpen, notNow);

  useEffect(() => {
    if (!isOpen) return undefined;
    setNudge(0);
    cardRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') notNow();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, notNow]);

  if (!isOpen) return null;
  return (
    <div className="f175-ask" data-testid="push-ask">
      <div className="f175-ask__dim" onClick={() => setNudge((n) => n + 1)} aria-hidden="true" />
      <div key={nudge} ref={cardRef} tabIndex={-1} className={`f175-ask__card${nudge > 0 ? ' f175-ask__card--nudge' : ''}`} role="dialog" aria-modal="true" aria-labelledby="f175-ask-title">
        <img src="/icons/icon-192.png" alt="" width={54} height={54} />
        <h2 id="f175-ask-title">Want offers and parcel news?</h2>
        <p>We&apos;ll tell you about new offers, and when your parcel moves.</p>
        <div className="f175-ask__row">
          <button type="button" className="f175-ask__no" onClick={notNow} disabled={busy} data-testid="push-ask-no">
            Not now
          </button>
          <button type="button" className="f175-ask__yes" onClick={() => void yes()} disabled={busy} data-testid="push-ask-yes">
            {busy ? <span className="spinner" aria-hidden="true" /> : 'Yes'}
          </button>
        </div>
      </div>
    </div>
  );
}
