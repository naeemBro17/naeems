import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../../contexts/AuthContext';
import { adminPath } from '../../../lib/adminPages';
import { sectionPath, type AdminSection } from '../../../lib/adminNav';
import type { DashboardData as HomeCounts } from '../../../lib/adminData';
import type { DueSummary } from '../../../lib/homeStats';
import { moneyText, signedMoney } from '../../../lib/money/format';
import type { MoneyPosition, ProfitParts } from '../../../lib/money/types';
import { changePercent, changeText } from '../../../lib/reports/periods';
import type { DashboardData as MoneyDashboard } from '../../../lib/reports/types';
import { canGoBack, chartYear, expenseRatio, moneyNowRows, perHundred, type HomePeriod, type HomeRanges } from '../../../lib/homeDash';
import { ActionLink } from '../../shared/ActionLink';
import { AdminIcon } from '../ui/AdminIcon';
import type { AdminUiIconName } from '../ui/AdminIcon';
import { AdminUniversalSearch } from '../AdminUniversalSearch';
import { AddEntryMenu } from './AddEntryMenu';
import { YearChart } from './YearChart';
import { BestSellers } from './BestSellers';
import { RecentOrders } from './RecentOrders';

type OpenFn = (section: AdminSection, params?: Record<string, string>) => void;

interface Props {
  today: string;
  period: HomePeriod;
  offset: number;
  ranges: HomeRanges;
  onPeriod: (p: HomePeriod) => void;
  onOffset: (offset: number) => void;
  money: MoneyDashboard | null;
  moneyError: string | null;
  moneyFromCopy: boolean;
  counts: HomeCounts | null;
  due: DueSummary | null;
  shoppingCount: number;
  /** The existing "Needs attention" list (built by HomeTab). */
  attention: ReactNode;
  onOpen: OpenFn;
}

const PERIODS: readonly { id: HomePeriod; label: string }[] = [
  { id: 'week', label: 'Week' },
  { id: 'month', label: 'Month' },
  { id: 'year', label: 'Year' },
];

/**
 * Batch 75 Part 1: Home for "View profit & costs" (Naeem). Every money
 * number is the Money page's own (money_dashboard / report_* functions);
 * this screen only shows them. Week / Month / Year with ‹ › to go back in
 * time; Today's work; Needs attention; the year month by month; best
 * sellers; recent orders; where the money is.
 */
export function OwnerDashboard(props: Props) {
  const { today, period, offset, ranges, onPeriod, onOffset, money, moneyError, counts, due, shoppingCount, attention, onOpen } = props;
  const navigate = useNavigate();
  const { session, isAdmin, can } = useAuth();
  const userId = session?.user.id ?? null;
  const s = money?.summary;
  const p = s?.profit;
  const pos = s?.position;
  const custom = { rp: 'custom', rf: ranges.current.from, rt: ranges.current.to };
  const bestTitle = ranges.isCurrent ? `this ${period}` : `in ${ranges.label}`;

  return (
    <div className="hd" data-testid="dashboard">
      <div className="hd-actions">
        <div className="hd-actions__search">
          <AdminUniversalSearch />
        </div>
        <div className="hd-actions__buttons">
          <AddEntryMenu onOpen={onOpen} isAdmin={isAdmin} canSeeExpenses={can('view_profit_costs')} />
          <ActionLink
            className="adm-btn adm-btn--primary hd-btn"
            to={adminPath.newOrder()}
            onOpen={() => navigate(adminPath.newOrder())}
            data-testid="home-new-order"
          >
            <AdminIcon name="plus" className="adm-icon--sm" />
            New order
          </ActionLink>
        </div>
      </div>

      <div className="hd-period">
        <div className="hd-seg" role="group" aria-label="Show">
          {PERIODS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`hd-seg__btn${item.id === period ? ' hd-seg__btn--on' : ''}`}
              aria-pressed={item.id === period}
              onClick={() => onPeriod(item.id)}
              data-testid={`home-period-${item.id}`}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="hd-nav">
          <button
            type="button"
            className="hd-nav__arrow"
            aria-label="Earlier"
            disabled={!canGoBack(period, offset, today)}
            onClick={() => onOffset(offset - 1)}
            data-testid="home-period-back"
          >
            <AdminIcon name="chevron-left" className="adm-icon--sm" />
          </button>
          <b className="hd-nav__label" data-testid="home-period-label">
            {ranges.label}
          </b>
          <button
            type="button"
            className="hd-nav__arrow"
            aria-label="Later"
            disabled={offset >= 0}
            onClick={() => onOffset(offset + 1)}
            data-testid="home-period-next"
          >
            <AdminIcon name="chevron-right" className="adm-icon--sm" />
          </button>
        </div>
        {!ranges.isCurrent && (
          <button type="button" className="adm-btn adm-btn--ghost adm-btn--sm" onClick={() => onOffset(0)} data-testid="home-period-now">
            Back to now
          </button>
        )}
        <span className="hd-period__compare">{ranges.compareText}</span>
      </div>

      {moneyError ? (
        <p className="inv-error" role="alert" data-testid="dash-error">
          {/date range/i.test(moneyError) ? `Sales figures are not available before ${ranges.label}. Try a more recent month.` : moneyError}
        </p>
      ) : !s || !p || !pos ? (
        <div className="hd-kpis" role="status" aria-label="Loading">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="hd-kpi hd-kpi--loading" />
          ))}
        </div>
      ) : (
        <Kpis money={money} p={p} pos={pos} ranges={ranges} period={period} custom={custom} today={today} onOpen={onOpen} />
      )}

      <TodaysWork counts={counts} due={due} shoppingCount={shoppingCount} suppliersOwed={pos ? pos.to_give_suppliers : null}
        iMustPay={pos ? pos.to_give_investors + pos.to_give_suppliers : null}
        soldWithoutStock={money ? money.attention.sold_without_stock : null}
        onOpen={onOpen} />

      <div className="hd-attention">{attention}</div>

      <div className="hd-two">
        <YearChart year={chartYear(ranges.current)} highlight={period === 'year' ? null : ranges.current.to.slice(0, 7)} today={today} userId={userId} />
        <BestSellers range={ranges.current} title={bestTitle} onOpen={onOpen} userId={userId} />
      </div>

      <div className="hd-two">
        <RecentOrders onOpen={onOpen} />
        {pos && p ? <MoneyCard pos={pos} p={p} confirmed={s?.confirmed ?? true} onOpen={onOpen} /> : <div className="adm-ocard hd-card hd-card--loading" />}
      </div>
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
  const change = money.previous ? changePercent(p.your_profit, money.previous.your_profit) : null;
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
    <div className="hd-kpis">
      <ActionLink className="hd-kpi hd-kpi--sales" to={sectionPath('reports', salesLink)} onOpen={() => onOpen('reports', salesLink)} data-testid="dash-sales">
        <KpiHead label="Sales" icon="orders" />
        <span className="hd-kpi__value" data-testid="dash-sales-value">
          {moneyText(sales.sales)}
        </span>
        <span className="hd-kpi__foot">
          {sales.orders} order{sales.orders === 1 ? '' : 's'}
        </span>
      </ActionLink>

      <ActionLink className="hd-kpi hd-kpi--exp" to={sectionPath('money', expLink)} onOpen={() => onOpen('money', expLink)} data-testid="dash-expenses">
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

      <ActionLink className="hd-kpi hd-kpi--profit" to={sectionPath('reports', profitLink)} onOpen={() => onOpen('reports', profitLink)} data-testid="dash-profit">
        <KpiHead label="Your profit" icon="chart" />
        <span className={`hd-kpi__value${p.your_profit < 0 ? ' money-out' : ''}`} data-testid="dash-your-profit">
          {signedMoney(p.your_profit)}
        </span>
        <span className="hd-kpi__foot">
          <span className={`hd-pill${change !== null && change < 0 ? ' hd-pill--down' : change !== null && change > 0 ? ' hd-pill--up' : ''}`} data-testid="dash-change">
            {changeText(change)}
          </span>
          <span data-testid="dash-profit-note">
            {p.profit_share > 0 ? `after ${moneyText(p.profit_share)} profit share` : 'after expenses'}
          </span>
        </span>
      </ActionLink>

      <ActionLink className="hd-kpi hd-kpi--money" to={sectionPath('money')} onOpen={() => onOpen('money')} data-testid="dash-money-now">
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
  const tiles: { key: string; icon: AdminUiIconName; value: string; label: string; red?: boolean; section: AdminSection; params?: Record<string, string>; testId: string; valueTestId?: string }[] = [];
  if (counts?.to_confirm !== undefined) {
    tiles.push({ key: 'confirm', icon: 'orders', value: String(counts.to_confirm), label: 'To confirm', section: 'orders', params: { ostatus: 'pending' }, testId: 'kpi-confirm', valueTestId: 'kpi-confirm-count' });
  }
  if (counts?.on_the_way !== undefined) {
    tiles.push({ key: 'courier', icon: 'truck', value: String(counts.on_the_way), label: 'With courier', section: 'orders', params: { ostatus: 'shipped' }, testId: 'kpi-way', valueTestId: 'kpi-way-count' });
  }
  tiles.push({ key: 'buy', icon: 'shopping', value: String(shoppingCount), label: 'To buy', section: 'shopping', testId: 'home-shopping' });
  if (due) {
    tiles.push({ key: 'due', icon: 'customers', value: moneyText(due.total), label: 'Customers owe you', red: due.total > 0, section: 'customers', params: { cshow: 'due', csort: 'due' }, testId: 'home-due-tile' });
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

  return (
    <section className="adm-ocard hd-today" aria-label="Today's work">
      <div className="hd-today__title">
        <b>Today's work</b>
        <span>Tap to open</span>
      </div>
      {tiles.map((t) => (
        <ActionLink key={t.key} className="hd-today__tile" to={sectionPath(t.section, t.params)} onOpen={() => onOpen(t.section, t.params)} data-testid={t.testId}>
          <span className="hd-today__icon" aria-hidden="true">
            <AdminIcon name={t.icon} className="adm-icon--sm" />
          </span>
          <span className="hd-today__text">
            <span className={`hd-today__value${t.red ? ' money-out' : ''}`} data-testid={t.valueTestId}>
              {t.value}
            </span>
            <span className="hd-today__label">{t.label}</span>
          </span>
          <AdminIcon name="chevron-right" className="adm-icon--sm hd-today__arrow" />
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
    <div className="adm-ocard hd-card hd-money" data-testid="dash-money">
      <div className="hd-card__head">
        <h2 className="hd-card__title">Where your money is</h2>
        <BalanceBadge pos={pos} />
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
      <ActionLink className="adm-btn adm-btn--ghost adm-btn--sm" to={sectionPath('money')} onOpen={() => onOpen('money')}>
        Open Money
      </ActionLink>
    </div>
  );
}
