import { useState } from 'react';
import { BackButton } from '../components/shared/BackButton';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { usePush } from '../hooks/usePush';
import { useSunscreenReminder } from '../hooks/useSunscreenReminder';
import { useToast } from '../hooks/useToast';
import { savePushChoices, turnOnProblem, turnOnPush } from '../lib/push';
import { dailyWords } from '../lib/pushOwn';

/** On an iPhone only the shop on the Home Screen can get messages. */
const IS_IPHONE = /iPhone|iPad|iPod/i.test(navigator.userAgent);

function Row({ title, line, on, busy, onToggle, testId }: { title: string; line: string; on: boolean; busy: boolean; onToggle: () => void; testId: string }) {
  return (
    <div className="n174-set__row">
      <div>
        <b>{title}</b>
        <span>{line}</span>
      </div>
      <button type="button" className={`n174-switch${on ? ' is-on' : ''}`} role="switch" aria-checked={on} aria-label={title} onClick={onToggle} disabled={busy} data-testid={testId}>
        <i />
      </button>
    </div>
  );
}

/**
 * Fix 174: Account → Notifications. Also works without login (a visitor who
 * ordered as a guest opens it from the bell). While they are off, turning
 * either switch on asks the phone first.
 */
export function NotificationsPage() {
  useDocumentTitle("Notifications | NAEEM'S");
  const { status, orderUpdates, offers } = usePush();
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const sun = useSunscreenReminder();
  const isOn = status === 'on';

  const change = async (next: { orderUpdates?: boolean; offers?: boolean }) => {
    setBusy(true);
    let ok = true;
    if (!isOn) {
      const result = await turnOnPush();
      ok = result === 'on';
      const problem = turnOnProblem(result);
      if (problem) showToast(problem, 'error');
    }
    if (ok && !(await savePushChoices(next))) showToast('That did not work. Please try again in a moment.', 'error');
    setBusy(false);
  };

  return (
    <div className="viewer-shell detail-shell">
      <header className="detail-header">
        <BackButton />
        <h1 className="detail-header__title">Notifications</h1>
        <div className="detail-header__actions" />
      </header>
      <main className="detail-main n174-set" data-testid="notifications-page">
        {status === 'unsupported' ? (
          <p className="n174-set__note">
            {IS_IPHONE
              ? "On an iPhone, first put NAEEM'S on your Home Screen: open this page in Safari, tap Share, then Add to Home Screen. Open NAEEM'S from there and come back here."
              : "This browser can't show our messages. Open the shop in Chrome on your phone to turn them on."}{' '}
            Your parcel news is always behind the bell on Home.
          </p>
        ) : status === 'blocked' ? (
          <p className="n174-set__note">Your browser is blocking our messages. Allow notifications for this site in the browser&apos;s settings, then come back here.</p>
        ) : (
          <>
            <div className="n174-set__card">
              {sun && (
                <Row
                  title="Sunscreen reminder"
                  line={dailyWords(sun.reminder.minute)}
                  on={sun.reminder.on}
                  busy={busy || sun.busy || status === 'unknown'}
                  onToggle={() => void sun.toggle()}
                  testId="set-sunscreen"
                />
              )}
              <Row
                title="Order updates"
                line="Confirmed, with courier, on the way, delivered"
                on={isOn && orderUpdates}
                busy={busy || status === 'unknown'}
                onToggle={() => void change({ orderUpdates: !(isOn && orderUpdates) })}
                testId="set-order-updates"
              />
              <Row
                title="Offers and campaigns"
                line="2 a week at most"
                on={isOn && offers}
                busy={busy || status === 'unknown'}
                onToggle={() => void change({ offers: !(isOn && offers) })}
                testId="set-offers"
              />
            </div>
            <p className="n174-set__foot">These settings are for this phone only.</p>
          </>
        )}
      </main>
    </div>
  );
}
