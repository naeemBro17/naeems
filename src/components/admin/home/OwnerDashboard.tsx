import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../../contexts/AuthContext';
import { adminPath } from '../../../lib/adminPages';
import { sectionPath, type AdminSection } from '../../../lib/adminNav';
import type { DashboardData as HomeCounts } from '../../../lib/adminData';
import type { DueSummary } from '../../../lib/homeStats';
import { moneyText, signedMoney } from '../../../lib/money/format';
import type { MoneyPosition, ProfitParts } from '../../../lib/money/types';
import { addDays, ALL_TIME_FROM, changePercent, changeText } from '../../../lib/reports/periods';
import type { DashboardData as MoneyDashboard } from '../../../lib/reports/types';
import {
  canGoBack,
  chartYear,
  customProblem,
  expenseRatio,
  HOME_QUICKS,
  moneyNowRows,
  perHundred,
  quickCustom,
  type HomeCustom,
  type HomePeriod,
  type HomeQuick,
  type HomeRanges,
} from '../../../lib/homeDash';
import { useMediaQuery } from '../../../hooks/useMediaQuery';
import { AdminThemeButton } from '../ui/AdminUi';
import '../../../styles/fix166.css';
import '../../../styles/fix167.css';
import '../../../styles/fix169.css';
import { ActionLink } from '../../shared/ActionLink';
import { AdminIcon } from '../ui/AdminIcon';
import type { AdminUiIconName } from '../ui/AdminIcon';
import { AdminUniversalSearch } from '../AdminUniversalSearch';
import { AddEntryMenu } from './AddEntryMenu';
import { YearChart } from './YearChart';
import { BestSellers } from './BestSellers';
import { RecentOrders } from './RecentOrders';

// Fix 169: the map's shapes are a file of their own, read after the rest.
const OrderMap = lazy(() => import('./OrderMap'));

type OpenFn = (section: AdminSection, params?: Record<string, string>) => void;

interface Props {
  today: string;
  period: HomePeriod;
  offset: number;
  ranges: HomeRanges;
  /** Fix 166: "Good evening, Naeem" and "Tuesday, 29 December". */
  greeting: string;
  dateLabel: string;
  custom: HomeCustom;
  onCustom: (c: HomeCustom) => void;
  onPeriod: (p: HomePeriod) => void;
  onOffset: (offset: number) => void;
  money: MoneyDashboard | null;
  moneyError: string | null;
  moneyFromCopy: boolean;
  counts: HomeCounts | null;
  due: DueSummary | null;
  shoppingCount: number;
  /** The "Needs attention" card (built by HomeTab). */
  attention: ReactNode;
  onOpen: OpenFn;
}

const PERIODS: readonly { id: HomePeriod; label: string }[] = [
  { id: 'week', label: 'Week' },
  { id: 'month', label: 'Month' },
  { id: 'year', label: 'Year' },
  { id: 'custom', label: 'Custom' },
];

/**
 * Batch 75 Part 1: Home for "View profit & costs" (Naeem). Every money
 * number is the Money page's own (money_dashboard / report_* functions);
 * this screen only shows them. Week / Month / Year with ‹ › to go back in
 * time; Today's work; Needs attention; the year month by month; best
 * sellers; recent orders; where the money is. Fix 166: the approved new
 * layout, and Custom dates (All time, Today, … or From / To).
 */
export function OwnerDashboard(props: Props) {
  const { today, period, offset, ranges, greeting, dateLabel, custom, onCustom, onPeriod, onOffset, money, moneyError, counts, due, shoppingCount, attention, onOpen } = props;
  const navigate = useNavigate();
  const { session, isAdmin, can } = useAuth();
  const userId = session?.user.id ?? null;
  const isWide = useMediaQuery('(min-width: 1024px)');
  const isWide3 = useMediaQuery('(min-width: 1360px)');
  const [panelOpen, setPanelOpen] = useState(false);
  const s = money?.summary;
  const p = s?.profit;
  const pos = s?.position;
  const customLink = { rp: 'custom', rf: ranges.current.from, rt: ranges.current.to };
  const bestTitle =
    period !== 'custom' ? (ranges.isCurrent ? ` this ${period}` : ` in ${ranges.label}`) : custom.allTime ? ' of all time' : `, ${ranges.label}`;

  const pickPeriod = (next: HomePeriod) => {
    if (next === 'custom') {
      setPanelOpen(true);
      return;
    }
    setPanelOpen(false);
    onPeriod(next);
  };

  const periodLine = (
    <div className="n66-per">
      <div className="n66-segm" role="group" aria-label="Show">
        {PERIODS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={item.id === period ? 'n66-on' : undefined}
            aria-pressed={item.id === period}
            aria-expanded={item.id === 'custom' ? panelOpen : undefined}
            onClick={() => pickPeriod(item.id)}
            data-testid={`home-period-${item.id}`}
          >
            {item.label}
          </button>
        ))}
      </div>
      {period === 'custom' ? (
        <button type="button" className="n66-arr n66-arr--label" onClick={() => setPanelOpen((v) => !v)} aria-expanded={panelOpen} data-testid="home-period-label">
          {ranges.label}
        </button>
      ) : (
        <div className="n66-arr">
          <button
            type="button"
            aria-label="Earlier"
            disabled={!canGoBack(period, offset, today)}
            onClick={() => onOffset(offset - 1)}
            data-testid="home-period-back"
          >
            <AdminIcon name="chevron-left" className="adm-icon--sm" />
          </button>
          <b data-testid="home-period-label">{ranges.label}</b>
          <button type="button" aria-label="Later" disabled={offset >= 0} onClick={() => onOffset(offset + 1)} data-testid="home-period-next">
            <AdminIcon name="chevron-right" className="adm-icon--sm" />
          </button>
        </div>
      )}
      {period !== 'custom' && !ranges.isCurrent && (
        <button type="button" className="n66-btn" onClick={() => onOffset(0)} data-testid="home-period-now">
          Back to now
        </button>
      )}
      <span className="n66-per__cmp">{ranges.compareText}</span>
      {isWide && (
        <span className="n66-per__end">
          <AdminThemeButton variant="ghost" />
          <Link to="/" target="_blank" rel="noopener" className="n66-btn">
            View site <AdminIcon name="external" className="adm-icon--sm" />
          </Link>
        </span>
      )}
      {panelOpen && (
        <CustomPanel
          today={today}
          custom={custom}
          onPick={(c) => {
            setPanelOpen(false);
            onCustom(c);
          }}
          onClose={() => setPanelOpen(false)}
        />
      )}
    </div>
  );

  const kpis = moneyError ? (
    <p className="inv-error" role="alert" data-testid="dash-error">
      {/date range/i.test(moneyError) ? `Sales figures are not available before ${ranges.label}. Try a more recent month.` : moneyError}
    </p>
  ) : !s || !p || !pos ? (
    <div className="n66-kp" role="status" aria-label="Loading">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="n66-k n66-k--loading" />
      ))}
    </div>
  ) : (
    <Kpis money={money} p={p} pos={pos} ranges={ranges} period={period} custom={customLink} today={today} onOpen={onOpen} />
  );

  const today3 = (
    <TodaysWork
      counts={counts}
      due={due}
      shoppingCount={shoppingCount}
      suppliersOwed={pos ? pos.to_give_suppliers : null}
      iMustPay={pos ? pos.to_give_investors + pos.to_give_suppliers : null}
      soldWithoutStock={money ? money.attention.sold_without_stock : null}
      onOpen={onOpen}
    />
  );
  const chart = <YearChart year={chartYear(ranges.current)} highlight={period === 'year' || period === 'custom' ? null : ranges.current.to.slice(0, 7)} today={today} userId={userId} />;
  const best = <BestSellers range={ranges.current} title={bestTitle} onOpen={onOpen} userId={userId} />;
  const recent = <RecentOrders onOpen={onOpen} />;
  const moneyCard = pos && p ? <MoneyCard pos={pos} p={p} confirmed={s?.confirmed ?? true} onOpen={onOpen} /> : <div className="n66-card n66-k--loading" />;

  const map = (
    <Suspense fallback={null}>
      <OrderMap userId={userId} />
    </Suspense>
  );

  return (
    <div className="hd n66 n66-home" data-testid="dashboard">
      <div className="n66-row1">
        <div className="n66-hi">
          <p className="n66-hi__name">{greeting}</p>
          <p className="n66-hi__date">{dateLabel}</p>
        </div>
        <div className="n66-row1__search">
          <AdminUniversalSearch />
        </div>
        <div className="n66-row1__add">
          <AddEntryMenu onOpen={onOpen} isAdmin={isAdmin} canSeeExpenses={can('view_profit_costs')} />
        </div>
        <ActionLink className="n66-btn n66-btn--pri n66-big1" to={adminPath.newOrder()} onOpen={() => navigate(adminPath.newOrder())} data-testid="home-new-order">
          <AdminIcon name="plus" className="adm-icon--sm" />
          New order
        </ActionLink>
      </div>

      {periodLine}
      {kpis}
      {today3}

      {isWide3 ? (
        <div className="n66-h3x">
          <div className="n66-col">
            {attention}
            {recent}
          </div>
          <div className="n66-col">
            {chart}
            {best}
          </div>
          <div className="n66-col">
            {moneyCard}
            {map}
          </div>
        </div>
      ) : isWide ? (
        <div className="n66-h2x">
          <div className="n66-col">
            {attention}
            {recent}
          </div>
          <div className="n66-col">
            {chart}
            {best}
            {moneyCard}
            {map}
          </div>
        </div>
      ) : (
        <div className="n66-col">
          {attention}
          {chart}
          {best}
          {recent}
          {moneyCard}
          {map}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------- Fix 166: Custom dates */

function CustomPanel({ today, custom, onPick, onClose }: { today: string; custom: HomeCustom; onPick: (c: HomeCustom) => void; onClose: () => void }) {
  const [from, setFrom] = useState(custom.allTime ? addDays(today, -29) : custom.from);
  const [to, setTo] = useState(custom.allTime ? today : custom.to);
  const [problem, setProblem] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (box.current && target && !box.current.contains(target) && !target.closest('[data-testid="home-period-custom"], [data-testid="home-period-label"]')) onClose();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [onClose]);
  const current = (id: HomeQuick) => {
    const q = quickCustom(id, today);
    return q.allTime === custom.allTime && q.from === custom.from && q.to === custom.to;
  };
  return (
    <div className="n66-cp" ref={box} role="dialog" aria-label="Custom dates" data-testid="home-custom-panel">
      <div className="n66-cp__q">
        {HOME_QUICKS.map((q) => (
          <button key={q.id} type="button" className={current(q.id) ? 'n66-on' : undefined} onClick={() => onPick(quickCustom(q.id, today))} data-testid={`home-quick-${q.id}`}>
            {q.label}
          </button>
        ))}
      </div>
      <div className="n66-g2 n66-cp__dates">
        <label>
          <span className="n66-lab">From</span>
          <input className="n66-f" type="date" value={from} min={ALL_TIME_FROM} max={today} onChange={(e) => setFrom(e.target.value)} data-testid="home-custom-from" />
        </label>
        <label>
          <span className="n66-lab">To</span>
          <input className="n66-f" type="date" value={to} min={ALL_TIME_FROM} max={today} onChange={(e) => setTo(e.target.value)} data-testid="home-custom-to" />
        </label>
      </div>
      {problem && (
        <p className="n66-error" role="alert" data-testid="home-custom-problem">
          {problem}
        </p>
      )}
      <button
        type="button"
        className="n66-cp__go"
        onClick={() => {
          const why = customProblem(from, to, today);
          setProblem(why);
          if (why === null) onPick({ from, to, allTime: false });
        }}
        data-testid="home-custom-show"
      >
        Show these dates
      </button>
    </div>
  );
}

/* ------------------------------------------------------------ KPI cards */

function Kpis({
  money,
  p,
  pos,
  ranges,
  period,
  custom,
  today,
  onOpen,
}: {
  money: MoneyDashboard;
  p: ProfitParts;
  pos: MoneyPosition;
  ranges: HomeRanges;
  period: HomePeriod;
  custom: Record<string, string>;
  today: string;
  onOpen: OpenFn;
}) {
  const change = money.previous && ranges.previous ? changePercent(p.your_profit, money.previous.your_profit) : null;
  // Fix 91: the same Sales as the Orders tab (delivery included). Before
  // migration-084 is run: the old figure, as before.
  const sales = money.sales ?? { sales: p.sales, orders: p.orders };
  const ratio = expenseRatio(p.expenses, sales.sales);
  const hundred = perHundred(p.expenses, sales.sales);
  const now = moneyNowRows(pos);
  const salesLink = { r: 'pnl', ...custom };
  // Fix 155: the Expenses card opens Money → Expenses on the month of the
  // period's last day (never later than this month).
  const expMonth = ranges.current.to.slice(0, 7) < today.slice(0, 7) ? ranges.current.to.slice(0, 7) : today.slice(0, 7);
  const expLink = { m: 'expenses', id: expMonth };
  const profitLink: Record<string, string> = period === 'month' ? { r: 'profit', pm: ranges.current.from.slice(0, 7) } : { r: 'pnl', ...custom };

  return (
    <div className="hd-kpis n66-kp">
      <ActionLink className="hd-kpi hd-kpi--sales n66-k n66-k1" to={sectionPath('reports', salesLink)} onOpen={() => onOpen('reports', salesLink)} data-testid="dash-sales">
        <KpiHead label="Sales" icon="orders" />
        <span className="hd-kpi__value" data-testid="dash-sales-value">
          {moneyText(sales.sales)}
        </span>
        <span className="hd-kpi__foot">
          {sales.orders} order{sales.orders === 1 ? '' : 's'}
        </span>
      </ActionLink>

      <ActionLink className="hd-kpi hd-kpi--exp n66-k n66-k2" to={sectionPath('money', expLink)} onOpen={() => onOpen('money', expLink)} data-testid="dash-expenses">
        <KpiHead label="Expenses" icon="receipt" />
        <span className="hd-kpi__value" data-testid="dash-expenses-value">
          {moneyText(p.expenses)}
        </span>
        <span className="hd-kpi__foot">
          <span className="hd-pill" data-testid="dash-expense-ratio">
            {ratio === null ? 'No sales yet' : `${ratio}% of sales`}
          </span>
          {hundred !== null && <span>৳{hundred} of every ৳100</span>}
        </span>
      </ActionLink>

      <ActionLink className="hd-kpi hd-kpi--profit n66-k n66-k3" to={sectionPath('reports', profitLink)} onOpen={() => onOpen('reports', profitLink)} data-testid="dash-profit">
        <KpiHead label="Your profit" icon="chart" />
        <span className={`hd-kpi__value${p.your_profit < 0 ? ' money-out' : ''}`} data-testid="dash-your-profit">
          {signedMoney(p.your_profit)}
        </span>
        <span className="hd-kpi__foot">
          {ranges.previous !== null && (
            <span className={`hd-pill${change !== null && change < 0 ? ' hd-pill--down' : change !== null && change > 0 ? ' hd-pill--up' : ''}`} data-testid="dash-change">
              {changeText(change)}
            </span>
          )}
          <span data-testid="dash-profit-note">
            {p.profit_share > 0 ? `after ${moneyText(p.profit_share)} profit share` : 'after expenses'}
          </span>
        </span>
      </ActionLink>

      <ActionLink className="hd-kpi hd-kpi--money n66-k n66-k4" to={sectionPath('money')} onOpen={() => onOpen('money')} data-testid="dash-money-now">
        <KpiHead label="Money now" icon="payouts" />
        <span className="hd-kpi__value" data-testid="dash-money-now-value">
          {moneyText(now.total)}
        </span>
        <span className="hd-kpi__foot">
          <BalanceBadge pos={pos} />
        </span>
      </ActionLink>
    </div>
  );
}

function KpiHead({ label, icon }: { label: string; icon: AdminUiIconName }) {
  return (
    <span className="hd-kpi__head">
      <span className="hd-kpi__label">{label}</span>
      <span className="hd-kpi__icon" aria-hidden="true">
        <AdminIcon name={icon} className="adm-icon--sm" />
      </span>
      <GoMark className="n66-k__go" />
    </span>
  );
}

function BalanceBadge({ pos }: { pos: MoneyPosition }) {
  if (pos.balanced === true) {
    return (
      <span className="hd-pill hd-pill--up" data-testid="dash-balance-ok">
        All figures match
      </span>
    );
  }
  if (pos.balanced === false) {
    return (
      <span className="hd-pill hd-pill--down" role="alert" data-testid="dash-balance-off">
        Mismatch {signedMoney(pos.difference ?? 0)}
      </span>
    );
  }
  return (
    <span className="hd-pill" data-testid="dash-balance-none">
      Not checked yet
    </span>
  );
}

/* ---------------------------------------------------------- Today's work */

/** Fix 167: the small number tiles (three in a row on a phone). */
const COUNT_TILES: readonly string[] = ['confirm', 'courier', 'buy'];

/** Fix 167: the "›" that says a card can be tapped. */
function GoMark({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 5.5l6.5 6.5L9 18.5" />
    </svg>
  );
}

function TodaysWork({
  counts,
  due,
  shoppingCount,
  suppliersOwed,
  iMustPay,
  soldWithoutStock,
  onOpen,
}: {
  counts: HomeCounts | null;
  due: DueSummary | null;
  shoppingCount: number;
  suppliersOwed: number | null;
  /** Batch 75 Part 2: owed to investors and suppliers together. */
  iMustPay: number | null;
  /** Fix 158: open "sold without stock" lines (the same number as Needs attention). */
  soldWithoutStock: number | null;
  onOpen: OpenFn;
}) {
  const { isAdmin } = useAuth();
  const tiles: { key: string; icon: AdminUiIconName; value: string; label: string; short?: string; red?: boolean; section: AdminSection; params?: Record<string, string>; testId: string; valueTestId?: string }[] = [];
  if (counts?.to_confirm !== undefined) {
    tiles.push({ key: 'confirm', icon: 'orders', value: String(counts.to_confirm), label: 'To confirm', section: 'orders', params: { ostatus: 'pending' }, testId: 'kpi-confirm', valueTestId: 'kpi-confirm-count' });
  }
  if (counts?.on_the_way !== undefined) {
    tiles.push({ key: 'courier', icon: 'truck', value: String(counts.on_the_way), label: 'With courier', section: 'orders', params: { ostatus: 'shipped' }, testId: 'kpi-way', valueTestId: 'kpi-way-count' });
  }
  tiles.push({ key: 'buy', icon: 'shopping', value: String(shoppingCount), label: 'To buy', section: 'shopping', testId: 'home-shopping' });
  if (due) {
    tiles.push({ key: 'due', icon: 'customers', value: moneyText(due.total), label: `${due.customers} customer${due.customers === 1 ? '' : 's'} owe${due.customers === 1 ? 's' : ''} you`, short: `${due.customers} owe${due.customers === 1 ? 's' : ''} you`, red: due.total > 0, section: 'customers', params: { cshow: 'due', csort: 'due' }, testId: 'home-due-tile' });
  }
  if (suppliersOwed !== null) {
    // Batch 77: opens the Suppliers tab (Super Admin only; else Money's list).
    tiles.push(isAdmin
      ? { key: 'suppliers', icon: 'inventory', value: moneyText(suppliersOwed), label: 'You owe suppliers', section: 'suppliers', testId: 'home-suppliers-tile' }
      : { key: 'suppliers', icon: 'inventory', value: moneyText(suppliersOwed), label: 'You owe suppliers', section: 'money', params: { m: 'people' }, testId: 'home-suppliers-tile' });
  }
  if (iMustPay !== null && iMustPay > 0) {
    tiles.push({ key: 'must-pay', icon: 'payouts', value: moneyText(iMustPay), label: 'I must pay', red: true, section: 'money', params: { m: 'people' }, testId: 'home-must-pay-tile' });
  }
  if (isAdmin && soldWithoutStock !== null && soldWithoutStock > 0) {
    tiles.push({ key: 'shortfalls', icon: 'alert', value: String(soldWithoutStock), label: 'Sold without stock', section: 'inventory', params: { inv: 'shortfalls' }, testId: 'home-shortfalls-tile', valueTestId: 'home-shortfalls-count' });
  }

  // Fix 167: on a phone the money tiles stand two in a row; the last one of
  // an odd number takes the whole row, so no gap is left.
  const wideTiles = tiles.filter((t) => !COUNT_TILES.includes(t.key));
  const loneTile = wideTiles.length % 2 === 1 ? wideTiles[wideTiles.length - 1].key : null;

  return (
    <section className="n66-card n66-tw" aria-label="Today's work">
      {tiles.map((t) => (
        <ActionLink key={t.key} className={`n66-tw__tile${COUNT_TILES.includes(t.key) ? ' n66-tw__tile--count' : t.key === loneTile ? ' n66-tw__tile--full' : ''}`} to={sectionPath(t.section, t.params)} onOpen={() => onOpen(t.section, t.params)} data-testid={t.testId}>
          <b className={t.red ? 'n66-red' : undefined} data-testid={t.valueTestId}>
            {t.value}
          </b>
          <span className={t.short ? 'n66-long' : undefined}>{t.label}</span>
          {t.short && <span className="n66-short">{t.short}</span>}
          <GoMark className="n66-tw__go" />
        </ActionLink>
      ))}
    </section>
  );
}

/* --------------------------------------------------- Where your money is */

const SHADES = ['hd-shade-1', 'hd-shade-2', 'hd-shade-3', 'hd-shade-4', 'hd-shade-5'];

function MoneyCard({ pos, p, confirmed, onOpen }: { pos: MoneyPosition; p: ProfitParts; confirmed: boolean; onOpen: OpenFn }) {
  const now = moneyNowRows(pos);
  const positive = now.rows.filter((r) => r.amount > 0);
  const share = (amount: number) => (now.total > 0 ? Math.round((amount / now.total) * 100) : 0);

  return (
    <div className="n66-card hd-money n66-money" data-testid="dash-money">
      <div className="n66-h">
        <i className="n66-mk n66-grn" aria-hidden="true" />
        <h2>Where your money is</h2>
        <span className="n66-h__end">
          <ActionLink className="n66-lk" to={sectionPath('money')} onOpen={() => onOpen('money')}>
            Open Money
          </ActionLink>
        </span>
      </div>
      <span className="hd-money__total">{moneyText(now.total)}</span>
      {positive.length > 0 && (
        <span className="hd-money__bar" aria-hidden="true">
          {positive.map((r, i) => (
            <span key={r.key} className={SHADES[i % SHADES.length]} style={{ flexGrow: Math.round(r.amount * 100) }} />
          ))}
        </span>
      )}
      <div className="hd-money__rows">
        {now.rows.map((r) => {
          const index = positive.findIndex((x) => x.key === r.key);
          return (
            <div key={r.key} className="hd-money__row" data-testid={r.key === 'steadfast' ? 'dash-steadfast' : undefined}>
              <i className={index >= 0 ? SHADES[index % SHADES.length] : 'hd-shade-none'} aria-hidden="true" />
              <span>{r.name}</span>
              <span className="hd-money__pct">{r.amount > 0 ? `${share(r.amount)}%` : ''}</span>
              <b>{moneyText(r.amount)}</b>
            </div>
          );
        })}
      </div>
      <div className="hd-money__more">
        <div className="hd-money__line">
          <span>To receive</span>
          <span data-testid="dash-receive">{moneyText(pos.to_receive + pos.previous_balances)}</span>
        </div>
        <div className="hd-money__line">
          <span>To give</span>
          <span data-testid="dash-give">{moneyText(pos.to_give - pos.to_give_investors)}</span>
        </div>
        <div className="hd-money__line">
          <span>Stock value</span>
          <span data-testid="dash-stock">{moneyText(pos.stock_value)}</span>
        </div>
        {pos.to_give_investors !== 0 && (
          <div className="hd-money__line">
            <span>Investors' money</span>
            <span data-testid="dash-investors">{moneyText(pos.to_give_investors)}</span>
          </div>
        )}
        <div className="hd-money__line hd-money__line--muted">
          <span>You took (these dates)</span>
          <span data-testid="dash-took">{moneyText(p.withdrawals)}</span>
        </div>
        <div className="hd-money__line hd-money__line--muted">
          <span>Left in the business</span>
          <span data-testid="dash-left">{moneyText(p.left_in_business)}</span>
        </div>
        {!confirmed && <p className="hd-empty">Opening balances not confirmed yet.</p>}
      </div>
      <div className="n66-money__badge">
        <BalanceBadge pos={pos} />
      </div>
    </div>
  );
}
