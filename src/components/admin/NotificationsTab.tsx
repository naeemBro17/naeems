import { useCallback, useEffect, useState } from 'react';
import { usePush } from '../../hooks/usePush';
import { useToast } from '../../hooks/useToast';
import { pushKey, turnOnProblem, turnOnPush } from '../../lib/push';
import { supabase } from '../../lib/supabase';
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

/**
 * Fix 174: Admin → Notifications (Super Admin; the database refuses anyone
 * else). How many phones said yes, what was sent and tapped, a switch per
 * message, and a test to this phone. A switched-off parcel step still shows
 * behind the customer's bell; only the phone message stops.
 */
export function NotificationsTab() {
  const { status } = usePush();
  const { showToast } = useToast();
  const [data, setData] = useState<Overview | 'missing' | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const { data: row, error } = await supabase.rpc('admin_push_overview');
    setData(error || !row ? 'missing' : (row as Overview));
  }, []);
  useEffect(() => void load(), [load]);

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
              <b>{data.sent_week}</b>
              <span>sent this week</span>
            </div>
          </div>
          {!data.ready && (
            <p className="n174-set__note">The sender is not running yet, so nobody is asked. It starts by itself within 15 minutes once the push-send function is deployed.</p>
          )}
          <h2 className="n174-adm__h">Parcel news</h2>
          {rows(PARCEL, data)}
          <h2 className="n174-adm__h">Offers and reminders</h2>
          {rows(OTHERS, data)}
          <p className="n174-set__foot">
            {data.offer_phones} of {data.phones} {data.phones === 1 ? 'phone' : 'phones'} said yes to offers. Never more than 2 a week. A campaign is told the moment it starts; the others wait until 10 am.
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
