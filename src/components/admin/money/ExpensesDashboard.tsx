import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { canOpenSection } from '../../../lib/adminNav';
import { dhakaToday } from '../../../lib/inventory/api';
import { perHundred } from '../../../lib/homeDash';
import { addDays, isAhead } from '../../../lib/money/advance';
import { fetchAccounts, fetchCategories, fetchMovementsInParts } from '../../../lib/money/api';
import { categoryTotals, cutTips, fairPair, inMonth, shiftMonth, sumOf, yearBars, type ExpenseEntry } from '../../../lib/money/expenseInsights';
import { dayText, moneyText, monthText } from '../../../lib/money/format';
import type { MoneyMovement } from '../../../lib/money/types';
import { fetchOwnerUseEntries, type OwnerUseEntry } from '../../../lib/ownerUse';
import type { LoadState } from '../../../lib/payouts';
import { AdminIcon } from '../ui/AdminIcon';
import { AdminPageHeader, EmptyState, SkeletonRows } from '../ui/AdminUi';
import type { MoneyOpen } from './moneyNav';
import { fetchMonthSales } from './expenseSales';
import '../../../styles/adminExpenses.css';

const OWNER_USE = '__owner_use';
const OWNER_USE_NAME = 'Owner use (products)';
const TONES = 5;
const tone = (i: number) => `var(--exp-tone-${Math.min(i, TONES - 1)})`;
const isMonth = (v: string | null) => v !== null && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
const shortMonth = (m: string) => monthText(m).slice(0, 3);
const monthOnly = (m: string) => monthText(m).split(' ')[0];

interface Loaded {
  year: string;
  rows: LoadState<MoneyMovement[]>;
  ownerUse: OwnerUseEntry[];
}

/**
 * Fix 155: Money → Expenses, everything about the shop's spending on one
 * page: the month's total, every month of the year, where the money goes,
 * where it can be cut, and every entry (tap to change or delete it). The
 * month is in the address (&id=2026-12), so Back and refresh keep it.
 */
export function ExpensesView({ monthId, onBack, onOpen }: { monthId: string | null; onBack: () => void; onOpen: MoneyOpen }) {
  const today = dhakaToday();
  const thisMonth = today.slice(0, 7);
  const lastMonth = addDays(today, 60).slice(0, 7);
  const month = isMonth(monthId) && (monthId as string) <= lastMonth ? (monthId as string) : thisMonth;
  const year = month.slice(0, 4);
  const { can, isAdmin } = useAuth();
  const canOwnerUse = can('owner_use');
  const canUpload = canOpenSection('kaarbar', { isAdmin, can });

  const [names, setNames] = useState<{ categories: Map<string, string>; accounts: Map<string, string> }>({ categories: new Map(), accounts: new Map() });
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [sales, setSales] = useState<{ month: string; sales: number } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [span, setSpan] = useState<'month' | 'year'>('month');

  useEffect(() => {
    void Promise.all([fetchCategories(), fetchAccounts()]).then(([c, a]) =>
      setNames({
        categories: new Map(c.kind === 'ready' ? c.data.map((x) => [x.id, x.name]) : []),
        accounts: new Map(a.kind === 'ready' ? a.data.map((x) => [x.id, x.name]) : []),
      })
    );
  }, []);

  // One read for the whole year (from October before it, to compare January
  // fairly), so moving between months is instant.
  useEffect(() => {
    let alive = true;
    const from = `${Number(year) - 1}-10-01`;
    const yearEnd = `${year}-12-31`;
    const latest = addDays(today, 60);
    const to = year === today.slice(0, 4) && latest > yearEnd ? latest : yearEnd;
    void Promise.all([fetchMovementsInParts({ from, to, types: ['expense'] }), canOwnerUse ? fetchOwnerUseEntries({ from, to }) : Promise.resolve(null)]).then(
      ([rows, own]) => {
        if (alive) setLoaded({ year, rows, ownerUse: own ?? [] });
      }
    );
    return () => {
      alive = false;
    };
  }, [year, today, canOwnerUse]);

  useEffect(() => {
    let alive = true;
    if (month > thisMonth) return;
    void fetchMonthSales(month, today).then((value) => {
      if (alive && value !== null) setSales({ month, sales: value });
    });
    return () => {
      alive = false;
    };
  }, [month, thisMonth, today]);

  const entries = useMemo<ExpenseEntry[]>(() => {
    if (loaded?.rows.kind !== 'ready') return [];
    const money = loaded.rows.data.map((r) => ({
      key: r.id,
      movementId: r.id,
      date: r.entry_date,
      category: r.category_id ?? '',
      name: names.categories.get(r.category_id ?? '') ?? 'No category',
      amount: -r.amount,
      sub: [names.accounts.get(r.account_id) ?? '', r.note ?? ''].filter(Boolean).join(' · '),
      hasBill: Boolean(r.bill_path),
    }));
    const own = loaded.ownerUse.map((e) => ({
      key: e.entry_id,
      movementId: null,
      date: e.write_date,
      category: OWNER_USE,
      name: OWNER_USE_NAME,
      amount: e.total_cost,
      sub: ['No money moved', e.lines.map((l) => `${l.units} ${l.unit} ${l.label}`).join(', '), e.note ?? ''].filter(Boolean).join(' · '),
      hasBill: false,
    }));
    return [...money, ...own].sort((a, b) => b.date.localeCompare(a.date));
  }, [loaded, names]);

  const goTo = (next: string) => {
    setPicked(null);
    onOpen('expenses', next, { replace: true });
  };

  const prev = shiftMonth(month, -1);
  const rows = inMonth(entries, month);
  const total = sumOf(rows);
  const pair = fairPair(entries, month, today);
  const change = pair ? sumOf(pair.now) - sumOf(pair.before) : 0;
  const compareText = !pair
    ? 'Paid ahead of time'
    : pair.before.length === 0
      ? `Nothing to compare in ${monthOnly(prev)}`
      : change === 0
        ? `Same as ${monthOnly(prev)}`
        : `${moneyText(Math.abs(change))} ${change > 0 ? 'more' : 'less'} than ${pair.sameDays ? 'the same days of ' : ''}${monthOnly(prev)}`;
  const bars = yearBars(entries, year, today);
  const top = Math.max(1, ...bars.map((b) => b.amount));
  const shares = categoryTotals(span === 'month' ? rows : entries.filter((e) => e.date.slice(0, 4) === year));
  const tips = cutTips(entries, month, today, moneyText, monthOnly(prev));
  const hundred = sales?.month === month ? perHundred(pair ? sumOf(pair.now) : total, sales.sales) : null;
  const ahead = month === thisMonth ? sumOf(entries.filter((e) => isAhead(e.date, today))) : 0;
  const shown = picked ? rows.filter((e) => e.category === picked) : rows;
  const pickedName = picked ? entries.find((e) => e.category === picked)?.name ?? 'Entries' : 'All entries';
  const ready = loaded?.year === year && loaded.rows.kind === 'ready';

  let offset = 0;
  const arcs = shares.map((s, i) => {
    const size = shares[0] ? (s.amount / sumOf(shares)) * 100 : 0;
    const arc = { key: s.category, tone: tone(i), size: Math.max(size - 0.8, 0.4), offset: -offset };
    offset += size;
    return arc;
  });

  return (
    <section className="inv money exp" aria-label="Expenses">
      <AdminPageHeader
        title="Expenses"
        onBack={onBack}
        titleAside={
          <span className="exp-step">
            <button type="button" className="exp-step__btn" onClick={() => goTo(prev)} aria-label="Previous month">
              <AdminIcon name="chevron-left" className="adm-icon--sm" />
            </button>
            <button type="button" className="exp-step__btn exp-step__btn--next" onClick={() => goTo(shiftMonth(month, 1))} disabled={month >= lastMonth} aria-label="Next month">
              <AdminIcon name="chevron-left" className="adm-icon--sm" />
            </button>
            <b aria-live="polite" data-testid="exp-month">{monthText(month)}</b>
          </span>
        }
        primary={
          <span className="exp-acts">
            {canUpload && (
              <button type="button" className="adm-btn adm-btn--ghost" onClick={() => onOpen('upload-expenses')} data-testid="money-exp-upload">
                Upload PDF
              </button>
            )}
            <button type="button" className="adm-btn adm-btn--primary" onClick={() => onOpen('add', 'expense')} data-testid="money-exp-add">
              Add expense
            </button>
          </span>
        }
      />

      {loaded && loaded.rows.kind !== 'ready' ? (
        <EmptyState icon="alert" title="Could not load" hint={loaded.rows.kind === 'error' ? loaded.rows.message : 'The Batch 41 database step has not been run.'} />
      ) : !ready ? (
        <SkeletonRows rows={6} thumb={false} />
      ) : (
        <div className="exp-grid">
          <div className="exp-card exp-total" data-testid="money-expenses-total">
            <h2>Spent this month</h2>
            <p className="exp-total__big">{moneyText(total)}</p>
            <p className="exp-mut" data-testid="exp-compare">{compareText}</p>
            <dl className="exp-facts">
              {hundred !== null && (
                <div>
                  <dt>Out of every ৳100 sold</dt>
                  <dd>{moneyText(hundred)}</dd>
                </div>
              )}
              <div>
                <dt>Entries</dt>
                <dd>{rows.length}</dd>
              </div>
              {ahead > 0 && (
                <div>
                  <dt>Paid ahead of time</dt>
                  <dd>{moneyText(ahead)}</dd>
                </div>
              )}
            </dl>
          </div>

          <div className="exp-card exp-year">
            <div className="exp-top">
              <h2>Month by month</h2>
              <span className="exp-mut">
                {year}: {moneyText(sumOf(bars.filter((b) => b.month.startsWith(year))))}
              </span>
            </div>
            <div className="exp-bars" style={{ gridTemplateColumns: `repeat(${bars.length}, minmax(0, 1fr))` }} data-testid="exp-bars">
              {bars.map((b) => (
                <button
                  key={b.month}
                  type="button"
                  className={`exp-bar${b.month === month ? ' is-on' : ''}`}
                  onClick={() => goTo(b.month)}
                  disabled={b.month > lastMonth}
                  aria-pressed={b.month === month}
                  aria-label={`${monthText(b.month)}: ${moneyText(b.amount)}`}
                >
                  <span className="exp-bar__track">
                    {b.amount > 0 && <span className="exp-bar__fill" style={{ transform: `scaleY(${b.amount / top})` }} />}
                    {b.amount > 0 && (
                      <span className="exp-bar__amt" style={{ bottom: `calc(${(b.amount / top) * 100}% + 6px)` }}>
                        {moneyText(Math.round(b.amount))}
                      </span>
                    )}
                  </span>
                  <span>{shortMonth(b.month)}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="exp-card exp-list">
            <div className="exp-top">
              <h2>{pickedName}</h2>
              {picked && (
                <button type="button" className="exp-link" onClick={() => setPicked(null)}>
                  Show all
                </button>
              )}
            </div>
            {shown.length === 0 ? (
              <p className="exp-mut">No expenses in {monthText(month)}.</p>
            ) : (
              <div data-testid="money-expenses">
                {shown.map((e) => {
                  const body = (
                    <>
                      <span className="exp-mut">{dayText(e.date).split(' ').slice(0, 2).join(' ')}</span>
                      <span className="exp-row__main">
                        <b>
                          {e.name}
                          {e.hasBill && <span className="inv-badge inv-badge--grey">Bill</span>}
                        </b>
                        <small>
                          {e.sub}
                          {isAhead(e.date, today) && <span className="money-ahead"> dated ahead</span>}
                        </small>
                      </span>
                      <span className="exp-row__amt">{moneyText(e.amount)}</span>
                    </>
                  );
                  return e.movementId ? (
                    <button key={e.key} type="button" className="exp-row" onClick={() => onOpen('entry', e.movementId as string)}>
                      {body}
                    </button>
                  ) : (
                    <div key={e.key} className="exp-row" data-testid="money-expenses-owner-use">
                      {body}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="exp-side">
            <div className="exp-card">
              <div className="exp-top">
                <h2>Where the money goes</h2>
                <span className="exp-seg">
                  <button type="button" aria-pressed={span === 'month'} onClick={() => setSpan('month')}>
                    Month
                  </button>
                  <button type="button" aria-pressed={span === 'year'} onClick={() => setSpan('year')}>
                    Year
                  </button>
                </span>
              </div>
              {shares.length === 0 ? (
                <p className="exp-mut">Nothing spent yet.</p>
              ) : (
                <div className="exp-where">
                  <div className="exp-ring">
                    <svg viewBox="0 0 100 100" aria-hidden="true">
                      {arcs.map((a) => (
                        <circle key={a.key} cx="50" cy="50" r="41" fill="none" stroke={a.tone} strokeWidth="13" pathLength={100} strokeDasharray={`${a.size} 100`} strokeDashoffset={a.offset} />
                      ))}
                    </svg>
                    <div>
                      <b>{shares[0].percent}%</b>
                      <span className="exp-mut">{shares[0].name}</span>
                    </div>
                  </div>
                  <div data-testid="exp-shares">
                    {shares.map((s, i) => (
                      <button key={s.category} type="button" className="exp-cat" aria-pressed={picked === s.category} onClick={() => setPicked(picked === s.category ? null : s.category)}>
                        <i style={{ background: tone(i) }} aria-hidden="true" />
                        <span>{s.name}</span>
                        <b>{moneyText(s.amount)}</b>
                        <span className="exp-mut">{s.percent}%</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <div className="exp-card" data-testid="exp-tips">
              <div className="exp-top">
                <h2>Where you can cut</h2>
              </div>
              {tips.length === 0 ? (
                <p className="exp-mut">Nothing stands out in {monthText(month)}.</p>
              ) : (
                tips.map((t) => (
                  <div key={t.category} className="exp-tip">
                    <b>{t.name}</b>
                    <span className="exp-row__amt">{moneyText(t.amount)}</span>
                    <p>{t.text}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
