import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { usePush } from '../../hooks/usePush';
import { useToast } from '../../hooks/useToast';
import { pushKey, turnOnProblem, turnOnPush } from '../../lib/push';
import { clockOf, fetchOwn, saveDaily, whenWords, type OwnMessage, type OwnOverview } from '../../lib/pushOwn';
import { supabase } from '../../lib/supabase';
import { MessagePage } from './push/MessagePage';
import { SunscreenPage } from './push/SunscreenPage';
import { AdminIcon } from './ui/AdminIcon';
import { AdminPageHeader } from './ui/AdminUi';

interface KindStats {
  on: boolean;
  sent: number;
  tapped: number;
}

interface Overview {
  /** The sender has run once and made its keys. */
  ready: boolean;
  phones: number;
  offer_phones: number;
  sent_week: number;
  kinds: Record<string, KindStats>;
}

const PARCEL: [string, string][] = [
  ['confirmed', 'Confirmed'],
  ['courier', 'Handed to Courier'],
  ['out_for_delivery', 'Out for Delivery'],
  ['delivered', 'Delivered'],
];
const OTHERS: [string, string][] = [
  ['cart', 'Cart reminder, after 3 hours'],
  ['back_in_stock', 'Back in stock, to those who asked'],
  ['campaign', 'Campaign starts'],
  ['away', '45 days away'],
];

function SunMark() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  );
}

/**
 * Fix 174: Admin → Notifications (Super Admin; the database refuses anyone
 * else). How many phones said yes, what was sent and tapped, a switch per
 * message, and a test to this phone. A switched-off parcel step still shows
 * behind the customer's bell; only the phone message stops.
 *
 * Fix 181: his own messages and the sunscreen reminder. Writing one and the
 * reminder are pages of their own (?nv=new, ?nv=<message>, ?nv=sunscreen),
 * so the phone's Back returns to this list.
 */
export function NotificationsTab() {
  const { status } = usePush();
  const { showToast } = useToast();
  const [data, setData] = useState<Overview | 'missing' | null>(null);
  const [busy, setBusy] = useState(false);
  const [own, setOwn] = useState<OwnOverview | 'missing' | null>(null);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const view = params.get('nv') ?? '';

  const load = useCallback(async () => {
    const { data: row, error } = await supabase.rpc('admin_push_overview');
    setData(error || !row ? 'missing' : (row as Overview));
  }, []);
  useEffect(() => void load(), [load]);

  const loadOwn = useCallback(async () => setOwn((await fetchOwn()) ?? 'missing'), []);
  useEffect(() => void loadOwn(), [loadOwn]);

  const open = (nv: string) => navigate({ search: `?tab=notifications&nv=${nv}` }, { state: { fromList: true } });
  const back = () => {
    if ((location.state as { fromList?: boolean } | null)?.fromList) navigate(-1);
    else navigate({ search: '?tab=notifications' }, { replace: true });
  };
  const done = () => {
    void loadOwn();
    void load();
    back();
  };

  const toggle = async (kind: string, on: boolean) => {
    if (!data || data === 'missing') return;
    setData({ ...data, kinds: { ...data.kinds, [kind]: { ...data.kinds[kind], on } } });
    const { error } = await supabase.rpc('admin_push_switch', { p_kind: kind, p_on: on });
    if (error) {
      showToast('Could not save. Please try again.', 'error');
      void load();
    }
  };

  const test = async () => {
    setBusy(true);
    if (status !== 'on') {
      const result = await turnOnPush();
      if (result !== 'on') {
        setBusy(false);
        showToast(turnOnProblem(result) ?? 'Tap Allow to get the test.', 'error');
        return;
      }
    }
    const { data: ok, error } = await supabase.rpc('admin_push_test', { p_key: pushKey() });
    setBusy(false);
    if (error || ok !== true) showToast('The test could not be sent. Please try again.', 'error');
    else showToast('Sent. It should arrive in a few seconds.');
    void load();
  };

  const rows = (list: [string, string][], overview: Overview) => (
    <div className="n174-adm__card">
      {list.map(([kind, label]) => {
        const k = overview.kinds[kind] ?? { on: false, sent: 0, tapped: 0 };
        return (
          <div key={kind} className="n174-set__row">
            <div>
              <b>{label}</b>
              <span>
                {k.sent} sent, {k.tapped} tapped
              </span>
            </div>
            <button
              type="button"
              className={`n174-switch${k.on ? ' is-on' : ''}`}
              role="switch"
              aria-checked={k.on}
              aria-label={label}
              onClick={() => void toggle(kind, !k.on)}
              data-testid={`push-switch-${kind}`}
            >
              <i />
            </button>
          </div>
        );
      })}
    </div>
  );

  if (view !== '' && own !== 'missing') {
    if (own === null) {
      return (
        <div className="n174-wait">
          <span className="spinner" aria-hidden="true" />
        </div>
      );
    }
    if (view === 'sunscreen') return <SunscreenPage data={own} onChanged={() => void loadOwn()} onBack={back} />;
    const from = own.messages.find((m) => m.id === view) ?? null;
    return <MessagePage key={view} from={from} canGet={own.can_get} onDone={done} onBack={back} />;
  }

  const messageLine = (m: OwnMessage): string =>
    m.state === 'waiting'
      ? `Goes out ${whenWords(m.send_at)}`
      : m.state === 'missed'
        ? 'Did not go out. Open it to send it again'
        : `Sent ${whenWords(m.sent_at ?? m.send_at)}. ${m.reached} ${m.reached === 1 ? 'phone' : 'phones'}, ${m.tapped} tapped`;

  const switchDaily = async (overview: OwnOverview) => {
    setOwn({ ...overview, daily: { ...overview.daily, on: !overview.daily.on } });
    if (!(await saveDaily({ on: !overview.daily.on }))) showToast('Could not save. Please try again.', 'error');
    void loadOwn();
  };

  return (
    <section aria-label="Notifications" className="n174-adm" data-testid="admin-notifications">
      <AdminPageHeader title="Notifications" />
      {data === null && (
        <div className="n174-wait">
          <span className="spinner" aria-hidden="true" />
        </div>
      )}
      {data === 'missing' && <p className="n174-set__note">Run the Fix 174 database update in Supabase first. Then this page comes alive.</p>}
      {data !== null && data !== 'missing' && (
        <>
          <div className="n174-adm__nums">
            <div>
              <b data-testid="push-phones">{data.phones}</b>
              <span>{data.phones === 1 ? 'phone' : 'phones'} allowed</span>
            </div>
            <div>
              <b>{data.offer_phones}</b>
              <span>said yes to offers</span>
            </div>
          </div>
          {!data.ready && (
            <p className="n174-set__note">The sender is not running yet, so nobody is asked. It starts by itself within 15 minutes once the push-send function is deployed.</p>
          )}
          {own !== null && own !== 'missing' && (
            <>
              <button type="button" className="button button--primary n181-new" onClick={() => open('new')} data-testid="push-new">
                <AdminIcon name="plus" />
                New message
              </button>
              <h2 className="n174-adm__h">Your messages</h2>
              <div className="n174-adm__card" data-testid="push-own-list">
                <div className="n174-set__row">
                  <button type="button" className="n181-link" onClick={() => open('sunscreen')} data-testid="push-open-sunscreen">
                    <i className="n181-ic">
                      <SunMark />
                    </i>
                    <div>
                      <b>Sunscreen reminder</b>
                      <span>
                        Every day at {clockOf(own.daily.minute)}. {own.daily.people === 1 ? '1 person' : `${own.daily.people} people`}
                      </span>
                    </div>
                  </button>
                  <button
                    type="button"
                    className={`n174-switch${own.daily.on ? ' is-on' : ''}`}
                    role="switch"
                    aria-checked={own.daily.on}
                    aria-label="Sunscreen reminder"
                    onClick={() => void switchDaily(own)}
                  >
                    <i />
                  </button>
                </div>
                {own.messages.map((m) => (
                  <button key={m.id} type="button" className="n174-set__row n181-row" onClick={() => open(m.id)} data-testid="push-own-message">
                    <i className="n181-ic">
                      <AdminIcon name={m.state === 'waiting' ? 'clock' : m.state === 'missed' ? 'alert' : 'check'} />
                    </i>
                    <div>
                      <b>{m.title}</b>
                      <span>{messageLine(m)}</span>
                    </div>
                    <AdminIcon name="chevron-right" />
                  </button>
                ))}
              </div>
            </>
          )}
          {own === 'missing' && <p className="n174-set__note">Run the Fix 181 database update in Supabase to write your own messages.</p>}
          <h2 className="n174-adm__h">Parcel news</h2>
          {rows(PARCEL, data)}
          <h2 className="n174-adm__h">Offers and reminders</h2>
          {rows(OTHERS, data)}
          <p className="n174-set__foot">
            {data.sent_week} sent this week. Nobody gets more than 2 offers a week, your own messages included. A campaign is told the moment it starts; the others wait until 10 am.
          </p>
          {data.ready && status !== 'unsupported' && (
            <button type="button" className="n174-adm__test" onClick={() => void test()} disabled={busy} data-testid="push-test">
              {busy ? <span className="spinner" aria-hidden="true" /> : 'Send a test to my phone'}
            </button>
          )}
        </>
      )}
    </section>
  );
}
