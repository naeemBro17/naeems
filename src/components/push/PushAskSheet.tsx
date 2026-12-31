import { useState } from 'react';
import { BottomSheet } from '../shared/BottomSheet';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../hooks/useToast';
import { followWithCode, rememberNotNow, turnOnPush, turnOnProblem } from '../../lib/push';

/**
 * Fix 174: our own question, asked after an order is placed (never on
 * arrival). Only "Yes, tell me" brings up the phone's own Allow question, so
 * a "Not now" never uses that one up.
 */
export function PushAskSheet({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { session } = useAuth();
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);

  const yes = async () => {
    setBusy(true);
    const result = await turnOnPush();
    if (result === 'on') await followWithCode();
    setBusy(false);
    onClose();
    if (result === 'on') showToast("Done. We'll keep you posted.");
    else {
      if (result === 'dismissed') rememberNotNow();
      const problem = turnOnProblem(result);
      if (problem) showToast(problem, 'error');
    }
  };

  const notNow = () => {
    if (busy) return;
    rememberNotNow();
    onClose();
  };

  return (
    <BottomSheet isOpen={isOpen} onClose={notNow} title="Want to know when your parcel moves?" panelClassName="n174-ask" hideClose swipeToClose>
      <div className="n174-ask__body" data-testid="push-ask">
        <div className="n174-ask__demo" aria-hidden="true">
          <img src="/icons/icon-192.png" alt="" width={40} height={40} />
          <div>
            <small>
              <span>NAEEM&apos;S</span>
              <span>now</span>
            </small>
            <b>Today is the day!</b>
            <p>Your parcel is on the way.</p>
          </div>
        </div>
        <h2 className="n174-ask__title">Want to know when your parcel moves?</h2>
        <p className="n174-ask__text">We&apos;ll send a short message at every big step. No need to keep checking.</p>
        <button type="button" className="button button--primary button--full" onClick={() => void yes()} disabled={busy} data-testid="push-ask-yes">
          {busy ? <span className="spinner" aria-hidden="true" /> : 'Yes, tell me'}
        </button>
        <button type="button" className="n174-ask__no" onClick={notNow} data-testid="push-ask-no">
          Not now
        </button>
        <p className="n174-ask__foot">{session ? 'Turn it off anytime in Account.' : 'Turn it off anytime from the bell on Home.'}</p>
      </div>
    </BottomSheet>
  );
}
