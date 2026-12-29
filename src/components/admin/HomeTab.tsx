import { sectionPath } from '../../lib/adminNav';
import { ActionLink } from '../shared/ActionLink';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isFresh, readSwr, writeSwr } from '../../lib/swrCache';
import { useNavigate } from 'react-router-dom';
import { adminPath } from '../../lib/adminPages';
import { fetchWaitingStoreWalletRequests, type WaitingStoreWalletRequest } from '../../lib/storeWallet';
import { useAuth } from '../../contexts/AuthContext';
import { fetchCustomersV3, fetchDashboard, type DashboardData } from '../../lib/adminData';
import { isTestCustomer, isTestViewer } from '../../lib/testData';
import { dueSummary, homeDateLabel, type DueSummary } from '../../lib/homeStats';
import { formatTakaBd, greeting, greetingName, type AdminSection } from '../../lib/adminNav';
import { EmptyState, ListGroup, ListRow } from './ui/AdminUi';
import { AdminIcon } from './ui/AdminIcon';
import { SalesChart } from './SalesChart';
import { fetchUnpaidOrders, overdueOrders, UNPAID_AFTER_DAYS } from '../../lib/payouts';
import { fetchDashboard as fetchMoneyDashboard } from '../../lib/reports/api';
import { customRanges, homeRanges, quickCustom, type HomeCustom, type HomePeriod } from '../../lib/homeDash';
import type { DashboardData as MoneyDashboard } from '../../lib/reports/types';
import { dhakaToday, fetchStockGaps } from '../../lib/inventory/api';
import { OwnerDashboard } from './home/OwnerDashboard';
import { AdminHomeHero } from './AdminHomeHero';
import { AdminUniversalSearch } from './AdminUniversalSearch';
import '../../styles/adminInventory.css';
import '../../styles/adminMoney.css';
import '../../styles/adminReports.css';

/** Fix 72.10: Money's Add money form, opened on Expense. */
const EXPENSE_FORM = { m: 'add', id: 'expense' };

/** Batch 62: Home's last good copy. */
interface HomeCopy {
  data: DashboardData | null;
  due: DueSummary | null;
  unpaidCount: number;
  walletWaiting: WaitingStoreWalletRequest[];
}

interface HomeTabProps {
  /** "NAEEM'S SUPER ADMIN" / "NAEEM'S <ROLE>". */
  title: string;
  onOpen: (section: AdminSection, params?: Record<string, string>) => void;
  /** Batch 51: items on the Shopping list (the tile shows when > 0). */
  shoppingCount?: number;
}

/**
 * Admin → Home (Batch 25 Part 2, mockup screen 3): what happened today and
 * what is waiting. Every number comes from one database call
 * (admin_dashboard); a card only shows when this person may see that
 * section, and money only with "See sales figures".
 */
export function HomeTab({ title, onOpen, shoppingCount = 0 }: HomeTabProps) {
  const { staff, profile, can, session, isAdmin } = useAuth();
  // Batch 62: the last copy of Home shows at once; fresh replaces it.
  const homeKey = session ? `admin-home:${session.user.id}` : null;
  const [homeCopy] = useState(() => (homeKey ? readSwr<HomeCopy>(homeKey)?.data ?? null : null));
  const [data, setData] = useState<DashboardData | null>(homeCopy?.data ?? null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(homeCopy === null);
  const homeFetchedAt = useRef(0);

  // Batch 32 Part 5: "৳X due from N customers" — the same numbers as the
  // Customers page's Due filter (hidden customers included: money owed is
  // still owed; the tests' own customers left out for real staff).
  const [due, setDue] = useState<DueSummary | null>(homeCopy?.due ?? null);
  const canSeeCustomers = can('view_customers');
  const hideTests = !isTestViewer(staff);
  // Batch 36 Part 1: Steadfast orders not paid after 7 days (only with
  // "View profit & costs"; the database answers nobody else).
  const canSeeCosts = can('view_profit_costs');
  // Fix 72.10: the same people who may open Money may add an expense.
  const canAddMoney = canSeeCosts || can('add_money_entries');
  const [unpaidCount, setUnpaidCount] = useState(homeCopy?.unpaidCount ?? 0);
  // Batch 60: "I sent money" wallet requests waiting for a Confirm.
  const [walletWaiting, setWalletWaiting] = useState<WaitingStoreWalletRequest[]>(homeCopy?.walletWaiting ?? []);
  const navigate = useNavigate();

  // Batch 42 Part 1: for "View profit & costs" Home is the Dashboard — the
  // Money page's own numbers (money_summary) and more "Needs attention"
  // lines. Everyone else keeps this Home. Batch 75 Part 1: Week / Month /
  // Year, and ‹ › to go back (offset 0 = now, -1 = the one before, …).
  const [period, setPeriod] = useState<HomePeriod>('month');
  const [offset, setOffset] = useState(0);
  const today = dhakaToday();
  // Fix 166: Custom dates (All time, Today, … or From / To).
  const [custom, setCustom] = useState<HomeCustom>(() => quickCustom('all', dhakaToday()));
  const ranges = useMemo(() => (period === 'custom' ? customRanges(custom) : homeRanges(period, offset, today)), [period, offset, today, custom]);
  const [money, setMoney] = useState<MoneyDashboard | null>(null);
  const [moneyError, setMoneyError] = useState<string | null>(null);
  // Batch 62: money numbers from the last copy say "Updating…" until fresh.
  const [moneyFromCopy, setMoneyFromCopy] = useState(false);
  const [moneyTick, setMoneyTick] = useState(0);
  const moneyFetchedAt = useRef(0);
  useEffect(() => {
    if (!canSeeCosts) return;
    let alive = true;
    const moneyKey = session ? `admin-home-money:${session.user.id}:${period}:${ranges.current.from}:${ranges.current.to}` : null;
    const copy = moneyKey ? readSwr<MoneyDashboard>(moneyKey) : null;
    setMoney(copy?.data ?? null);
    setMoneyFromCopy(copy !== null);
    setMoneyError(null);
    moneyFetchedAt.current = Date.now();
    void fetchMoneyDashboard(ranges.current, ranges.previous).then((answer) => {
      if (!alive) return;
      setMoneyFromCopy(false);
      if (answer.kind === 'ready') {
        setMoney(answer.data);
        if (moneyKey) writeSwr<MoneyDashboard>(moneyKey, answer.data);
      } else {
        setMoney(null);
        setMoneyError(answer.kind === 'error' ? answer.message : 'The Batch 42 database step has not been run.');
      }
    });
    return () => {
      alive = false;
    };
  }, [canSeeCosts, ranges, session, moneyTick]);

  // Fix 164: lines of Inventory → Stock check that a gap can hide behind
  // (sold units in no lot and not waiting; shop stock ≠ lots). Read only;
  // nothing shows until Naeem has run migration-099 or when it is empty.
  // Fix 165: it starts only after Home's own first load has finished, so it
  // never competes with the numbers Home is waiting for.
  const [stockGaps, setStockGaps] = useState(0);
  const [homeLoaded, setHomeLoaded] = useState(false);
  useEffect(() => {
    if (!canSeeCosts || !homeLoaded) return;
    let alive = true;
    void fetchStockGaps().then((answer) => {
      if (alive) setStockGaps(answer.kind === 'ready' ? answer.data.length : 0);
    });
    return () => {
      alive = false;
    };
  }, [canSeeCosts, moneyTick, homeLoaded]);

  const load = useCallback(async () => {
    const [result, customers, unpaid, waiting] = await Promise.all([
      fetchDashboard(),
      canSeeCustomers ? fetchCustomersV3() : Promise.resolve(null),
      canSeeCosts ? fetchUnpaidOrders() : Promise.resolve([]),
      canSeeCosts ? fetchWaitingStoreWalletRequests() : Promise.resolve([]),
    ]);
    const unpaidNow = overdueOrders(unpaid).length;
    const dueNow =
      customers && !customers.error
        ? dueSummary(customers.rows.filter((r) => !hideTests || !isTestCustomer({ name: r.full_name, email: r.email })))
        : null;
    setUnpaidCount(unpaidNow);
    setWalletWaiting(waiting);
    setData(result.data);
    setError(result.error);
    setDue(dueNow);
    setIsLoading(false);
    setHomeLoaded(true);
    if (homeKey && !result.error) writeSwr<HomeCopy>(homeKey, { data: result.data, due: dueNow, unpaidCount: unpaidNow, walletWaiting: waiting });
  }, [canSeeCustomers, canSeeCosts, hideTests, homeKey]);

  useEffect(() => {
    homeFetchedAt.current = Date.now();
    void load();
  }, [load]);

  // Batch 62: back in the app after more than 60 seconds: Home again, quietly.
  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState !== 'visible' || homeFetchedAt.current === 0 || isFresh(homeFetchedAt.current)) return;
      homeFetchedAt.current = Date.now();
      void load();
      if (moneyFetchedAt.current !== 0 && !isFresh(moneyFetchedAt.current)) setMoneyTick((n) => n + 1);
    };
    document.addEventListener('visibilitychange', onReturn);
    return () => document.removeEventListener('visibilitychange', onReturn);
  }, [load]);

  const name = greetingName(staff?.full_name || profile?.full_name, staff?.username);
  const sales = data?.can_see_sales === true;

  const attention: {
    key: string;
    icon: 'orders' | 'low-stock' | 'reviews' | 'wholesalers' | 'receipt' | 'payouts' | 'clock' | 'alert' | 'restock' | 'products' | 'customers';
    count?: number;
    text: string;
    /** Batch 52: the page address (a real link). */
    to: string;
    open: () => void;
  }[] = [];
  for (const w of walletWaiting) {
    const path = adminPath.customer(w.customerKey);
    attention.push({
      key: `wallet-${w.id}`,
      icon: 'payouts',
      text: `${formatTakaBd(w.amount)} wallet money from ${w.name || 'a customer'} to confirm`,
      to: path,
      open: () => navigate(path, { state: { fromList: true } }),
    });
  }
  if (data?.to_confirm !== undefined && data.to_confirm > 0) {
    attention.push({
      key: 'orders',
      icon: 'orders',
      count: data.to_confirm,
      text: `order${data.to_confirm === 1 ? '' : 's'} waiting to confirm`,
      to: sectionPath('orders', { ostatus: 'pending' }),
      open: () => onOpen('orders', { ostatus: 'pending' }),
    });
  }
  if (data?.low_stock !== undefined && data.low_stock > 0) {
    attention.push({
      key: 'stock',
      icon: 'low-stock',
      count: data.low_stock,
      text: `product${data.low_stock === 1 ? '' : 's'} low on stock`,
      to: sectionPath('products', { pstock: 'low' }),
      open: () => onOpen('products', { pstock: 'low' }),
    });
  }
  const att = money?.attention;
  if (att && att.expiring > 0) {
    attention.push({
      key: 'expiring',
      icon: 'clock',
      count: att.expiring,
      text: `product${att.expiring === 1 ? '' : 's'} expiring before ${att.expiring === 1 ? 'it sells' : 'they sell'}`,
      to: sectionPath('reports', { r: 'stock' }),
      open: () => onOpen('reports', { r: 'stock' }),
    });
  }
  if (att && att.sold_without_stock > 0) {
    attention.push({
      key: 'shortfalls',
      icon: 'alert',
      count: att.sold_without_stock,
      text: `sold without stock (still open)`,
      to: sectionPath('inventory', { inv: 'shortfalls' }),
      open: () => onOpen('inventory', { inv: 'shortfalls' }),
    });
  }
  if (stockGaps > 0) {
    attention.push({
      key: 'stockcheck',
      icon: 'restock',
      count: stockGaps,
      text: `Stock check line${stockGaps === 1 ? '' : 's'} to look at`,
      to: sectionPath('inventory', { inv: 'check' }),
      open: () => onOpen('inventory', { inv: 'check' }),
    });
  }
  if (att && att.dues_over_30 > 0) {
    attention.push({
      key: 'dues30',
      icon: 'customers',
      count: att.dues_over_30,
      text: `customer${att.dues_over_30 === 1 ? '' : 's'} owing for over 30 days (${formatTakaBd(att.dues_over_30_amount)})`,
      to: sectionPath('reports', { r: 'customers' }),
      open: () => onOpen('reports', { r: 'customers' }),
    });
  }
  if (att && att.no_buy_price > 0) {
    attention.push({
      key: 'nocost',
      icon: 'products',
      count: att.no_buy_price,
      text: `product${att.no_buy_price === 1 ? '' : 's'} with no buy price (in no lot yet)`,
      // Batch 45: straight to Set buying prices.
      to: sectionPath('inventory', { inv: 'prices' }),
      open: () => onOpen('inventory', { inv: 'prices' }),
    });
  }
  if (att && att.count_due) {
    attention.push({
      key: 'count',
      icon: 'restock',
      text:
        att.count_planned > 0
          ? `Monthly stock count: ${att.count_done} of ${att.count_planned} counted`
          : 'Monthly stock count is due',
      to: sectionPath('money', { m: 'stock-count' }),
      open: () => onOpen('money', { m: 'stock-count' }),
    });
  }
  if (due && due.customers > 0) {
    attention.push({
      key: 'due',
      icon: 'receipt',
      text: `${formatTakaBd(due.total)} due from ${due.customers} customer${due.customers === 1 ? '' : 's'}`,
      to: sectionPath('customers', { cshow: 'due', csort: 'due' }),
      open: () => onOpen('customers', { cshow: 'due', csort: 'due' }),
    });
  }
  if (unpaidCount > 0) {
    attention.push({
      key: 'payouts',
      icon: 'payouts',
      count: unpaidCount,
      text: `order${unpaidCount === 1 ? '' : 's'} not paid by Steadfast after ${UNPAID_AFTER_DAYS} days`,
      to: sectionPath('payouts'),
      open: () => onOpen('payouts'),
    });
  }
  if (data?.reviews_pending !== undefined && data.reviews_pending > 0) {
    attention.push({
      key: 'reviews',
      icon: 'reviews',
      count: data.reviews_pending,
      text: `new review${data.reviews_pending === 1 ? '' : 's'} to approve`,
      to: sectionPath('reviews'),
      open: () => onOpen('reviews'),
    });
  }
  if (data?.wholesalers_pending !== undefined && data.wholesalers_pending > 0) {
    attention.push({
      key: 'wholesalers',
      icon: 'wholesalers',
      count: data.wholesalers_pending,
      text: `wholesaler${data.wholesalers_pending === 1 ? '' : 's'} to approve`,
      to: sectionPath('wholesalers', { wstatus: 'pending' }),
      open: () => onOpen('wholesalers', { wstatus: 'pending' }),
    });
  }

  const attentionList = (
    <>
      <h2 className="adm-home__section-title">Needs attention</h2>
      <ListGroup>
        {attention.length === 0 ? (
          <p className="adm-caught-up" data-testid="home-nothing">
            <AdminIcon name="check" />
            Nothing needs attention
          </p>
        ) : (
          attention.map((row) => (
            <ListRow
              key={row.key}
              icon={row.icon}
              count={row.count}
              label={
                row.key === 'due' ? (
                  <span data-testid="home-due-row">{row.text}</span>
                ) : row.key === 'payouts' ? (
                  <span data-testid="home-unpaid-row">{row.text}</span>
                ) : row.key === 'stockcheck' ? (
                  <span data-testid="home-stockcheck-row">{row.text}</span>
                ) : row.key.startsWith('wallet-') ? (
                  <span data-testid="home-wallet-row">{row.text}</span>
                ) : (
                  row.text
                )
              }
              to={row.to}
              onClick={row.open}
            />
          ))
        )}
      </ListGroup>
    </>
  );

  const hasOrderCards = data?.today_orders !== undefined;

  // Fix 166: the owner's Home leaves out the two rows whose tile Today's
  // work already shows to this person (customers owing, sold without stock).
  const ownerAttention = attention.filter(
    (row) => !(row.key === 'due' && canSeeCustomers && due !== null) && !(row.key === 'shortfalls' && isAdmin && (att?.sold_without_stock ?? 0) > 0)
  );
  const ownerAttentionList = (
    <section className="n66-card n66-att" aria-label="Needs attention">
      <div className="n66-h">
        <i className="n66-mk n66-amb" aria-hidden="true" />
        <h2>Needs attention</h2>
      </div>
      {ownerAttention.length === 0 ? (
        <p className="n66-sb" data-testid="home-nothing">
          Nothing needs attention
        </p>
      ) : (
        ownerAttention.map((row) => (
          <ActionLink key={row.key} className="n66-at" to={row.to} onOpen={row.open}>
            {row.count !== undefined && <b>{row.count}</b>}
            <span
              className="n66-at__text"
              data-testid={
                row.key === 'due'
                  ? 'home-due-row'
                  : row.key === 'payouts'
                    ? 'home-unpaid-row'
                    : row.key === 'stockcheck'
                      ? 'home-stockcheck-row'
                      : row.key.startsWith('wallet-')
                        ? 'home-wallet-row'
                        : undefined
              }
            >
              {row.text}
            </span>
            <AdminIcon name="chevron-right" className="adm-icon--sm n66-at__go" />
          </ActionLink>
        ))
      )}
    </section>
  );

  if (canSeeCosts) {
    return (
      <section aria-label="Home" className="adm-home adm-home--dash">
        <h1 className="visually-hidden">{title}</h1>
        {!isLoading && error && (
          <EmptyState
            icon="alert"
            title={error}
            action={
              <button type="button" className="adm-btn adm-btn--ghost" onClick={() => void load()}>
                Try again
              </button>
            }
          />
        )}
        <OwnerDashboard
          today={today}
          period={period}
          offset={offset}
          ranges={ranges}
          greeting={`${greeting()}, ${name}`}
          dateLabel={homeDateLabel()}
          custom={custom}
          onCustom={(next) => {
            setCustom(next);
            setPeriod('custom');
            setOffset(0);
          }}
          onPeriod={(next) => {
            setPeriod(next);
            setOffset(0);
          }}
          onOffset={setOffset}
          money={money}
          moneyError={moneyError}
          moneyFromCopy={moneyFromCopy}
          counts={data}
          due={canSeeCustomers ? due : null}
          shoppingCount={shoppingCount}
          attention={ownerAttentionList}
          onOpen={onOpen}
        />
      </section>
    );
  }

  return (
    <section aria-label="Home" className="adm-home">
      <AdminHomeHero eyebrow={title} greeting={`${greeting()}, ${name}`} date={homeDateLabel()} />

      <AdminUniversalSearch />

      {shoppingCount > 0 && (
        <ActionLink className="adm-ocard adm-home__shop" to={sectionPath('shopping')} onOpen={() => onOpen('shopping')} data-testid="home-shopping">
          <span className="adm-home__shop-text">
            <span className="adm-home__shop-label">Shopping list</span>
            <span className="adm-home__shop-count">
              {shoppingCount} item{shoppingCount === 1 ? '' : 's'} to buy
            </span>
          </span>
          <AdminIcon name="chevron-right" />
        </ActionLink>
      )}

      {canAddMoney && (
        <div className="adm-home__quick" role="group" aria-label="Quick actions">
          <ActionLink
            className="adm-btn adm-home__quick-btn"
            to={sectionPath('money', EXPENSE_FORM)}
            onOpen={() => onOpen('money', EXPENSE_FORM)}
            data-testid="home-add-expense"
          >
            <AdminIcon name="receipt" className="adm-icon--sm" />
            Add expense
          </ActionLink>
        </div>
      )}

      {isLoading ? (
        <div className="adm-kpis" aria-label="Loading" role="status">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="adm-kpi adm-kpi--loading" />
          ))}
        </div>
      ) : error ? (
        <EmptyState
          icon="alert"
          title={error}
          action={
            <button type="button" className="adm-btn adm-btn--ghost" onClick={() => void load()}>
              Try again
            </button>
          }
        />
      ) : (
        <>
          {hasOrderCards && data && (
            <div className="adm-kpis">
              <ActionLink className="adm-kpi" to={sectionPath('orders')} onOpen={() => onOpen('orders')} data-testid="kpi-today">
                <span className="adm-kpi__label">Today</span>
                <span className="adm-kpi__value" data-testid="kpi-today-count">{data.today_orders}</span>
                <span className="adm-kpi__sub" data-testid="kpi-today-total">
                  {sales && data.today_total !== undefined
                    ? `order${data.today_orders === 1 ? '' : 's'} · ${formatTakaBd(data.today_total)}`
                    : `order${data.today_orders === 1 ? '' : 's'} placed`}
                </span>
              </ActionLink>
              <ActionLink
                className={`adm-kpi${data.to_confirm ? ' adm-kpi--attn' : ''}`}
                to={sectionPath('orders', { ostatus: 'pending' })} onOpen={() => onOpen('orders', { ostatus: 'pending' })}
                data-testid="kpi-confirm"
              >
                <span className="adm-kpi__label">To confirm</span>
                <span className="adm-kpi__value" data-testid="kpi-confirm-count">{data.to_confirm}</span>
                {data.to_confirm ? (
                  <span className="adm-kpi__sub">waiting for you</span>
                ) : (
                  <span className="adm-kpi__sub adm-kpi__sub--ok" data-testid="kpi-confirm-clear">
                    all clear
                  </span>
                )}
              </ActionLink>
              <ActionLink
                className="adm-kpi"
                to={sectionPath('orders', { ostatus: 'shipped' })} onOpen={() => onOpen('orders', { ostatus: 'shipped' })}
                data-testid="kpi-way"
              >
                <span className="adm-kpi__label">With courier</span>
                <span className="adm-kpi__value" data-testid="kpi-way-count">{data.on_the_way}</span>
                <span className="adm-kpi__sub">Steadfast</span>
              </ActionLink>
              <ActionLink className="adm-kpi" to={sectionPath('orders')} onOpen={() => onOpen('orders')} data-testid="kpi-month">
                <span className="adm-kpi__label">This month</span>
                {sales && data.month_total !== undefined ? (
                  <>
                    <span className="adm-kpi__value adm-kpi__value--money" data-testid="kpi-month-total">
                      {formatTakaBd(data.month_total)}
                    </span>
                    <span className="adm-kpi__sub" data-testid="kpi-month-count">
                      {data.month_orders} order{data.month_orders === 1 ? '' : 's'}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="adm-kpi__value" data-testid="kpi-month-count">{data.month_orders}</span>
                    <span className="adm-kpi__sub">orders</span>
                  </>
                )}
              </ActionLink>
            </div>
          )}

          {sales && <SalesChart />}

          {attentionList}
        </>
      )}
    </section>
  );
}
