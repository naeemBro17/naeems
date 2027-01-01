import { useEffect, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { fetchFirstOrderOffer, takaTight, type FirstOrderOffer } from '../../lib/firstOrder';
import { BottomSheet } from '../shared/BottomSheet';
import { GoogleSignInButton } from '../shared/GoogleSignInButton';

const TRIED_KEY = 'nph_login_tried';

function loginTried(): boolean {
  try {
    return sessionStorage.getItem(TRIED_KEY) === '1';
  } catch {
    return true;
  }
}

function markLoginTried(): void {
  try {
    sessionStorage.setItem(TRIED_KEY, '1');
  } catch {
    // Without storage "Order without login" is simply always there.
  }
}

/**
 * Fix 175: asks a visitor to log in, at Checkout and when an order came along
 * from Messenger. "Order without login" is not shown the first time; it is
 * there as soon as the sheet was closed once or a login did not work, so an
 * order is never lost.
 */
export function LoginInvite({
  isOpen,
  onClose,
  redirectTo,
  kind,
  onWithoutLogin,
}: {
  isOpen: boolean;
  onClose: () => void;
  redirectTo: string;
  /** 'checkout', or 'order': an order already placed joins the account. */
  kind: 'checkout' | 'order';
  onWithoutLogin?: () => void;
}) {
  const { signInWithGoogle } = useAuth();
  const [offer, setOffer] = useState<FirstOrderOffer | null>(null);
  const [starting, setStarting] = useState(false);
  const [tried, setTried] = useState(loginTried);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setTried(loginTried());
    setError(null);
    setStarting(false);
    if (kind === 'checkout') void fetchFirstOrderOffer().then(setOffer);
  }, [isOpen, kind]);

  const login = async () => {
    setStarting(true);
    setError(null);
    markLoginTried();
    const { error: problem } = await signInWithGoogle(redirectTo);
    if (problem) {
      setError(problem);
      setStarting(false);
      setTried(true);
    }
  };

  const close = () => {
    markLoginTried();
    onClose();
  };

  const title =
    kind === 'order' ? 'Log in to see your order' : offer ? 'Log in and get your coupon' : 'Log in to track your order';

  return (
    <BottomSheet isOpen={isOpen} onClose={close} title={title} panelClassName="f175-login" hideClose swipeToClose>
      <div className="f175-login__body" data-testid="login-invite">
        <img src="/icons/icon-192.png" alt="" width={54} height={54} />
        <h2>{title}</h2>
        {kind === 'checkout' && offer && (
          <p className="f175-login__terms" data-testid="login-invite-terms">
            {takaTight(offer.amount)} off your first order of {takaTight(offer.min)} or more, within {offer.days} days.
          </p>
        )}
        <p>{kind === 'order' ? 'It goes straight into your account. Track it anytime.' : 'Your order stays safe in your account. Track it anytime.'}</p>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <GoogleSignInButton label="Continue with Google" onClick={() => void login()} disabled={starting} />
        {tried && onWithoutLogin && (
          <button type="button" className="f175-login__skip" onClick={onWithoutLogin} data-testid="login-invite-skip">
            Order without login
          </button>
        )}
      </div>
    </BottomSheet>
  );
}
