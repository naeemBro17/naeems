import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { dhakaToday } from '../../../lib/inventory/api';
import type { LoadState } from '../../../lib/payouts';
import { formatTakaBd, sectionPath } from '../../../lib/adminNav';
import { fetchMonthProfit } from '../../../lib/reports/api';
import { barWidth, isMonth, monthLabel, monthRange, shiftMonth, type MonthProfit, type MonthProfitLine } from '../../../lib/reports/monthProfit';
import { AdminPageHeader, EmptyState, SkeletonRows } from '../ui/AdminUi';
import { AdminIcon } from '../ui/AdminIcon';
import { ActionLink } from '../../shared/ActionLink';
import '../../../styles/adminProfit.css';

/**
 * Batch 73: Reports → Monthly profit. Sales, expenses, profit and due for
 * one month (?pm=2026-11) or All time (?pm=all); ?pv=expenses opens the
 * expense breakdown. An order counts in the month it was created
 * (profit_month in migration-069).
 */

function Lines({ lines, total, totalLabel }: { lines: MonthProfitLine[]; total: number; totalLabel: string }) {
  return (
    <div className="pf-list">
      {lines.map((l) => (
        <div className="pf-li" key={l.key} data-testid={`pf-line-${l.key}`}>
          <div className="pf-li__text">
            <span className="pf-li__label">{l.label}</span>
            {l.hint && <small className="pf-li__hint">{l.hint}</small>}
            <span className="pf-bar" aria-hidden="true">
              <i style={{ transform: `scaleX(${barWidth(l.amount, lines) / 100})` }} />
            </span>
          </div>
          <span className="pf-li__amt">{formatTakaBd(l.amount)}</span>
        </div>
      ))}
      <div className="pf-tot">
        <span>{totalLabel}</span>
        <span>{formatTakaBd(total)}</span>
      </div>
    </div>
  );
}

export function MonthProfitView({ onBack }: { onBack: () => void }) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const pricesPath = sectionPath('inventory', { inv: 'prices' });
  const today = dhakaToday();
  const thisMonth = today.slice(0, 7);
  const raw = params.get('pm');
  const allTime = raw === 'all';
  const month = isMonth(raw) ? raw : thisMonth;
  const showExpenses = params.get('pv') === 'expenses';
  const [state, setState] = useState<LoadState<MonthProfit> | null>(null);

  useEffect(() => {
    let alive = true;
    setState(null);
    const r = monthRange(month);
    fetchMonthProfit(allTime ? null : r.from, allTime ? null : r.to).then((s) => {
      if (alive) setState(s);
    });
    return () => {
      alive = false;
    };
  }, [month, allTime]);

  const setParam = (changes: Record<string, string | null>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v === null) p.delete(k);
      else p.set(k, v);
    }
    setParams(p, { replace: !('pv' in changes) });
  };

  const title = allTime ? 'All time' : monthLabel(month);

  if (showExpenses) {
    return (
      <section className="pf" aria-label="Expenses">
        <AdminPageHeader title={`Expenses · ${title}`} onBack={() => window.history.back()} />
        {state?.kind === 'ready' ? (
          <>
            <Lines lines={state.data.expense_lines} total={state.data.expenses} totalLabel="Total expenses" />
            <p className="pf-sec">Sales, for comparison</p>
            <Lines lines={state.data.sales_lines} total={state.data.sales} totalLabel="Total sales" />
          </>
        ) : (
          <SkeletonRows rows={6} thumb={false} />
        )}
      </section>
    );
  }

  return (
    <section className="pf" aria-label="Monthly profit">
      <AdminPageHeader title="Profit" onBack={onBack} />

      <div className="pf-month" data-testid="pf-month">
        {!allTime && (
          <button type="button" className="pf-arr" aria-label="Previous month" onClick={() => setParam({ pm: shiftMonth(month, -1) })}>
            <AdminIcon name="chevron-left" />
          </button>
        )}
        <span className="pf-month__name" data-testid="pf-month-name">{title}</span>
        {!allTime && (
          <button
            type="button"
            className="pf-arr"
            aria-label="Next month"
            disabled={month >= thisMonth}
            onClick={() => setParam({ pm: shiftMonth(month, 1) })}
          >
            <AdminIcon name="chevron-right" />
          </button>
        )}
      </div>

      <div className="pf-chips" role="tablist" aria-label="Period">
        <button type="button" role="tab" aria-selected={!allTime} className={`pf-chip${allTime ? '' : ' is-on'}`} onClick={() => setParam({ pm: month })}>
          Month
        </button>
        <button type="button" role="tab" aria-selected={allTime} className={`pf-chip${allTime ? ' is-on' : ''}`} onClick={() => setParam({ pm: 'all' })}>
          All time
        </button>
      </div>

      {state === null && <SkeletonRows rows={5} thumb={false} />}
      {state?.kind === 'no-db' && (
        <EmptyState icon="chart" title="Run the Batch 73 SQL" hint="This page needs the Batch 73 update in Supabase." />
      )}
      {state?.kind === 'error' && <EmptyState icon="chart" title="Could not load" hint={state.message} />}

      {state?.kind === 'ready' && (
        <>
          <div className="pf-hero" data-testid="pf-hero">
            <div className="pf-lab">
              Profit
              {state.data.estimated && <span className="pf-est">Estimated</span>}
            </div>
            <div className={`pf-big${state.data.profit < 0 ? ' is-neg' : ''}`} data-testid="pf-profit">
              {formatTakaBd(state.data.profit)}
            </div>
            {state.data.waiting_courier > 0 && (
              <p className="pf-sub">
                {state.data.waiting_courier === 1
                  ? "1 order still waiting for Steadfast's final numbers"
                  : `${state.data.waiting_courier} orders still waiting for Steadfast's final numbers`}
              </p>
            )}
            <div className="pf-eq">
              <span>Sales {formatTakaBd(state.data.sales)}</span>
              <span aria-hidden="true">−</span>
              <span>Expenses {formatTakaBd(state.data.expenses)}</span>
            </div>
          </div>

          <div className="pf-grid">
            <button type="button" className="pf-card" onClick={() => setParam({ pv: 'expenses' })} data-testid="pf-sales">
              <span className="pf-lab">Sales <AdminIcon name="chevron-right" className="pf-chev" /></span>
              <span className="pf-mid">{formatTakaBd(state.data.sales)}</span>
              <span className="pf-sub">{state.data.orders === 1 ? '1 order' : `${state.data.orders} orders`}</span>
            </button>
            <button type="button" className="pf-card" onClick={() => setParam({ pv: 'expenses' })} data-testid="pf-expenses">
              <span className="pf-lab">Expenses <AdminIcon name="chevron-right" className="pf-chev" /></span>
              <span className="pf-mid">{formatTakaBd(state.data.expenses)}</span>
              <span className="pf-sub">Tap to see where</span>
            </button>
            <div className="pf-card" data-testid="pf-due">
              <span className="pf-lab">Due</span>
              <span className="pf-mid">{formatTakaBd(state.data.due)}</span>
              <span className="pf-sub">
                {allTime ? 'Everything still owed today' : state.data.due_orders === 1 ? 'From 1 order' : `From ${state.data.due_orders} orders`}
              </span>
            </div>
            <div className="pf-card" data-testid="pf-cancelled">
              <span className="pf-lab">Cancelled / Returned</span>
              <span className="pf-mid">{state.data.cancelled_returned}</span>
              <span className="pf-sub">Not counted in sales</span>
            </div>
          </div>

          {state.data.missing_price_products > 0 && (
            <div className="pf-warn" data-testid="pf-missing">
              <div>
                <b>
                  {state.data.missing_price_products === 1
                    ? '1 product has no buying price'
                    : `${state.data.missing_price_products} products have no buying price`}
                </b>
                <p>Profit is short until you add them</p>
              </div>
              <ActionLink className="pf-btn" to={pricesPath} onOpen={() => navigate(pricesPath)}>
                Set prices
              </ActionLink>
            </div>
          )}
        </>
      )}
    </section>
  );
}
