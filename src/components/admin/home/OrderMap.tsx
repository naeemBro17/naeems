import { useCallback, useEffect, useMemo, useState } from 'react';
import { BD_DISTRICTS } from '../../../data/bangladeshGeo';
import { BD_MAP, BD_MAP_VIEWBOX } from '../../../data/bdMap';
import { useToast } from '../../../hooks/useToast';
import {
  districtKey,
  fetchOrderMap,
  fetchOrderMapMissing,
  ordersByDistrict,
  setOrderMapPlace,
  topDistrict,
  type MissingCustomer,
  type OrderMapCounts,
} from '../../../lib/orderMap';
import { readSwr, writeSwr } from '../../../lib/swrCache';
import { BottomSheet } from '../../shared/BottomSheet';

/** The map's shapes with the site's own spelling as key. */
const SHAPES = BD_MAP.map(([name, path]) => ({ name, path, key: districtKey(name) }));
const MAP_NAME = new Map(SHAPES.map((s) => [s.key, s.name]));
const DISTRICT_NAMES = BD_DISTRICTS.map((d) => d.name).sort((a, b) => a.localeCompare(b));

const ordersWord = (n: number): string => `${n} order${n === 1 ? '' : 's'}`;

/**
 * Fix 169: "Where your orders go". Every district with an order has one calm
 * colour, the one with the most orders another. A tap on a district says how
 * many orders came from it. Only counts are kept in this browser, never a
 * name or a phone number.
 */
export default function OrderMap({ userId }: { userId: string | null }) {
  const swrKey = userId ? `home-order-map:${userId}` : null;
  const [counts, setCounts] = useState<OrderMapCounts | null>(() => (swrKey ? (readSwr<OrderMapCounts>(swrKey)?.data ?? null) : null));
  const [picked, setPicked] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);

  const load = useCallback(async () => {
    const next = await fetchOrderMap();
    if (!next) return;
    setCounts(next);
    if (swrKey) writeSwr<OrderMapCounts>(swrKey, next);
  }, [swrKey]);
  useEffect(() => {
    void load();
  }, [load]);

  const totals = useMemo(() => ordersByDistrict(counts?.districts ?? []), [counts]);
  const top = useMemo(() => topDistrict(totals), [totals]);
  // Nothing to show before migration-102, or while nothing was ever sold.
  if (!counts || (top === null && counts.missing === 0)) return null;

  const shown = picked ?? top;
  const shownOrders = shown === null ? 0 : (totals.get(shown) ?? 0);
  const lit = SHAPES.filter((s) => (totals.get(s.key) ?? 0) > 0).length;
  const toggle = (key: string) => setPicked((now) => (now === key ? null : key));

  return (
    <section className="n66-card m69" aria-labelledby="m69-title" data-testid="order-map">
      <div className="m69-top">
        <h2 id="m69-title">Where your orders go</h2>
        <span data-testid="order-map-lit">{lit} of 64 districts</span>
      </div>
      <svg viewBox={BD_MAP_VIEWBOX} role="group" aria-label="Map of Bangladesh" className={picked ? 'm69-has' : undefined}>
        {SHAPES.map((s) => {
          const n = totals.get(s.key) ?? 0;
          return (
            <path
              key={s.key}
              d={s.path}
              role="button"
              tabIndex={0}
              aria-label={`${s.name}, ${ordersWord(n)}`}
              aria-pressed={picked === s.key}
              className={`${s.key === top ? 'm69-first' : n > 0 ? 'm69-on' : ''}${picked === s.key ? ' m69-pick' : ''}`}
              onClick={() => toggle(s.key)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                toggle(s.key);
              }}
            />
          );
        })}
      </svg>
      {shown !== null && (
        <p className="m69-line" aria-live="polite" data-testid="order-map-line">
          <i className={shown === top ? 'm69-first' : shownOrders > 0 ? 'm69-on' : undefined} aria-hidden="true" />
          <b>{MAP_NAME.get(shown) ?? shown}</b>
          <span>{picked === null ? 'Most orders' : shownOrders > 0 ? ordersWord(shownOrders) : 'No orders yet'}</span>
        </p>
      )}
      {counts.missing > 0 && (
        <p className="m69-miss">
          {ordersWord(counts.missing)} {counts.missing === 1 ? 'has' : 'have'} no address.{' '}
          <button type="button" className="n66-lk" onClick={() => setListOpen(true)} data-testid="order-map-list">
            See the list
          </button>
        </p>
      )}
      <MissingSheet isOpen={listOpen} onClose={() => setListOpen(false)} onSaved={() => void load()} />
    </section>
  );
}

function MissingSheet({ isOpen, onClose, onSaved }: { isOpen: boolean; onClose: () => void; onSaved: () => void }) {
  const { showToast } = useToast();
  const [rows, setRows] = useState<MissingCustomer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    let alive = true;
    setRows(null);
    setError(null);
    void fetchOrderMapMissing().then((answer) => {
      if (!alive) return;
      setRows(answer.rows);
      setError(answer.error);
      setChoice(Object.fromEntries(answer.rows.map((r) => [r.key, r.guess ? districtKey(r.guess) : ''])));
    });
    return () => {
      alive = false;
    };
  }, [isOpen]);

  const copy = async (phone: string) => {
    try {
      await navigator.clipboard.writeText(phone);
      showToast('Number copied');
    } catch {
      showToast('Could not copy the number', 'error');
    }
  };

  const save = async (row: MissingCustomer) => {
    const district = choice[row.key] ?? '';
    if (district === '' || saving !== null) return;
    setSaving(row.key);
    const result = await setOrderMapPlace(row.key, district);
    setSaving(null);
    if (result.error) {
      showToast(result.error, 'error');
      return;
    }
    setRows((current) => (current ? current.filter((r) => r.key !== row.key) : current));
    onSaved();
  };

  return (
    <BottomSheet isOpen={isOpen} onClose={onClose} title="Orders with no address">
      <div className="n66 m69-sheet" data-own-save data-testid="order-map-missing">
        <p className="m69-hint">Pick the district once. It covers all of that customer&apos;s orders with no address, and only changes the map.</p>
        {error && (
          <p className="n66-error" role="alert">
            {error}
          </p>
        )}
        {rows === null && (
          <div className="m69-wait" role="status" aria-label="Loading">
            <span className="spinner" aria-hidden="true" />
          </div>
        )}
        {rows !== null && !error && rows.length === 0 && <p className="m69-done">All done. Every order is on the map.</p>}
        <ul>
          {(rows ?? []).map((row) => {
            const value = choice[row.key] ?? '';
            return (
              <li key={row.key} data-testid="order-map-missing-row">
                <div className="m69-who">
                  <b>{row.name || 'No name'}</b>
                  <small>
                    {ordersWord(row.orders)}: {row.numbers.join(', ')}
                    {row.orders > row.numbers.length ? ' and more' : ''}
                  </small>
                </div>
                {row.phone !== '' && (
                  <button type="button" className="m69-phone" onClick={() => void copy(row.phone)} aria-label={`Copy ${row.phone}`}>
                    {row.phone}
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M9 9h11v11H9z" />
                      <path d="M5 15H4V4h11v1" />
                    </svg>
                  </button>
                )}
                <select
                  className="n66-f"
                  aria-label={`District of ${row.name || row.phone}`}
                  value={value}
                  onChange={(e) => setChoice((c) => ({ ...c, [row.key]: e.target.value }))}
                >
                  <option value="">Choose district</option>
                  {DISTRICT_NAMES.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
                <button type="button" className="n66-btn" disabled={value === '' || saving !== null} onClick={() => void save(row)}>
                  {saving === row.key ? <span className="spinner" aria-hidden="true" /> : 'Save'}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </BottomSheet>
  );
}
