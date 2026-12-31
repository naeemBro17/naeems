import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { usePush } from '../../hooks/usePush';
import { useToast } from '../../hooks/useToast';
import { badgeText, fetchNotices, markReadUpTo, mayHaveNotices, readUpTo, timeAgo, unreadCount, type Notice } from '../../lib/notices';
import { followWithCode, turnOnAll, turnOnProblem, waitingFollowCode } from '../../lib/push';
import { LoginInvite } from '../checkout/LoginInvite';
import { BottomSheet } from '../shared/BottomSheet';
import { BellIcon, GearIcon } from './pushIcons';
import { PushAskSheet } from './PushAskSheet';

/**
 * Fix 174: the bell on Home and the list behind it: parcel news of her own
 * orders and the messages for this phone, also for someone whose phone
 * can't get notifications (Messenger's browser, an iPhone). It asks the shop
 * only when there can be something (signed in, a guest order, or turned on).
 */
export function NoticeBell() {
  const { session, isLoading } = useAuth();
  const { status } = usePush();
  const { showToast } = useToast();
  const location = useLocation();
  const replace = useNavigate();
  const navigate = useAppNavigate();
  const [notices, setNotices] = useState<Notice[] | null>(null);
  const [upTo, setUpTo] = useState(readUpTo);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  // Fix 175: an order came along from Messenger and nobody is signed in.
  const [loginAsk, setLoginAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const signedIn = session !== null;

  const load = useCallback(async () => {
    const list = mayHaveNotices(signedIn) ? await fetchNotices() : [];
    setNotices(list);
    return list;
  }, [signedIn]);

  useEffect(() => {
    if (isLoading) return undefined;
    void load();
    const onReturn = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onReturn);
    return () => document.removeEventListener('visibilitychange', onReturn);
  }, [isLoading, load]);

  const show = useCallback(async () => {
    setOpen(true);
    markReadUpTo(await load());
  }, [load]);

  // A tapped notification (/?inbox=1), or "Open in Chrome" from Messenger,
  // which also carries the order to follow.
  const wanted = new URLSearchParams(location.search).get('inbox') === '1';
  useEffect(() => {
    if (!wanted || isLoading || status === 'unknown') return;
    replace('/', { replace: true });
    if (waitingFollowCode()) {
      if (!signedIn) {
        setLoginAsk(true);
        return;
      }
      if (status === 'off') {
        setAsking(true);
        return;
      }
      if (status === 'on') {
        void followWithCode().then(() => {
          showToast("Done. We'll keep you posted.");
          return show();
        });
        return;
      }
    }
    void show();
  }, [wanted, isLoading, signedIn, status, replace, show, showToast]);

  const close = () => {
    setOpen(false);
    setUpTo(readUpTo());
  };

  const turnOn = async () => {
    setBusy(true);
    const result = await turnOnAll();
    setBusy(false);
    const problem = turnOnProblem(result);
    if (result === 'on') showToast("Done. We'll keep you posted.");
    else if (problem) showToast(problem, 'error');
  };

  const openNotice = (n: Notice) => {
    if (n.url === '') return;
    if (/^https:\/\//.test(n.url)) {
      window.open(n.url, '_blank', 'noopener');
      return;
    }
    close();
    navigate(n.url);
  };

  const unread = notices ? unreadCount(notices, upTo) : 0;

  return (
    <>
      <button
        type="button"
        className="b71-icon-btn n174-bell"
        onClick={() => void show()}
        aria-label={unread > 0 ? `Notifications, ${unread} new` : 'Notifications'}
        data-testid="home-bell"
      >
        <BellIcon />
        {unread > 0 && (
          <span className="n174-bell__n" aria-hidden="true" data-testid="home-bell-count">
            {badgeText(unread)}
          </span>
        )}
      </button>

      <LoginInvite
        kind="order"
        isOpen={loginAsk}
        redirectTo={`${window.location.origin}/?inbox=1`}
        onClose={() => {
          setLoginAsk(false);
          // Once the sheet has slid away (one sheet in the history at a time).
          window.setTimeout(() => {
            if (status === 'off') setAsking(true);
            else void show();
          }, 400);
        }}
      />
      <PushAskSheet isOpen={asking} onClose={() => setAsking(false)} />

      <BottomSheet
        isOpen={open}
        onClose={close}
        title="Notifications"
        swipeToClose
        headerAction={
          status === 'on' ? (
            <button
              type="button"
              className="sheet-close"
              onClick={() => {
                close();
                navigate('/notifications');
              }}
              aria-label="Notification settings"
              data-testid="notices-settings"
            >
              <GearIcon size={18} />
            </button>
          ) : undefined
        }
      >
        <div className="n174-list" data-testid="notices">
          {status === 'off' && (
            <div className="n174-off">
              <div>
                <b>Phone alerts are off</b>
                <span>Turn on for offers and parcel news.</span>
              </div>
              <button type="button" onClick={() => void turnOn()} disabled={busy} data-testid="notices-turn-on">
                Turn on
              </button>
            </div>
          )}
          {notices === null ? (
            <div className="n174-wait" aria-label="Loading">
              <span className="spinner" aria-hidden="true" />
            </div>
          ) : notices.length === 0 ? (
            <p className="n174-empty">Nothing here yet. Your parcel news will show up here.</p>
          ) : (
            <ul>
              {notices.map((n) => (
                <li key={n.id} className={n.created_at > upTo ? 'is-new' : undefined}>
                  <button type="button" onClick={() => openNotice(n)} disabled={n.url === ''} data-testid="notice">
                    <i aria-hidden="true" />
                    <span>
                      <b>{n.title}</b>
                      <span>{n.body}</span>
                      <small>
                        {n.order_number ? `Order ${n.order_number}, ` : ''}
                        {n.order_number ? timeAgo(n.created_at).toLowerCase() : timeAgo(n.created_at)}
                      </small>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </BottomSheet>
    </>
  );
}
