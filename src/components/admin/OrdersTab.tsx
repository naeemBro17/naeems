import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { adminPath, isNewTabClick, openInNewTab } from '../../lib/adminPages';
import { useUrlParam, useUrlParams } from '../../hooks/useUrlParams';
import { formatTaka } from '../../lib/format';
import { ORDER_SOURCE_LABELS, computeMonthlySummary, isKaarbarOrder } from '../../lib/manualOrders';
import {
  earliestListMonth,
  loadKaarbarOrders,
  kaarbarFirstOrderAt,
  mergeOrderLists,
  mergePaymentMaps,
  needsKaarbarOrders,
  type KaarbarLoad,
} from '../../lib/kaarbarOrders';
import { adminDeleteOrders, isEarlyStageOrder, refreshSteadfastStatus } from '../../lib/orders';
import { useProducts } from '../../contexts/ProductContext';
import { fetchAdminOrderDetail, fetchOrderNumberById } from '../../lib/adminData';
import { fetchAllPayments, summarizePayments, type OrderPayment } from '../../lib/payments';
import { formatTakaBd } from '../../lib/adminNav';
import { normalizeCollectMode } from '../../lib/paymentPlan';
import { TRACK_STATUS, fetchLatestSteps, savedTrack, type TrackStatus } from '../../lib/orderTracking';
import { phoneSearchCore } from '../../lib/phone';
import { useToast } from '../../hooks/useToast';
import { DeleteOrdersDialog } from './DeleteOrdersDialog';
import { InvoiceDialog } from './InvoiceDialog';
import { invoiceFromOrder } from '../../lib/invoice/invoiceData';
import { byOrderNumber, fetchInvoicePrints, fetchShippedToday, pickBookedToday } from '../../lib/invoice/invoicePrints';
import { useAuth } from '../../contexts/AuthContext';
import { useSafetyLock } from '../../contexts/SafetyLockContext';
import { AdminPageHeader, AdminSearch, BulkBar, ChipRow, EmptyState, type MenuItem } from './ui/AdminUi';
import { AdminIcon } from './ui/AdminIcon';
import type { Order, OrderStatus } from '../../types';
import { PAYMENT_METHOD_LABELS } from '../../lib/orderStatus';
import { dhakaMonthKey, isValidMonthKey, orderMonthStats, shiftMonth } from '../../lib/orderMonth';
import { MonthBar, PrinterIcon, StatusPill, paymentText, useWideList } from './OrdersListParts';
import { trackPillProps } from '../orders/orderStatusStyle';

// 'due' (Batch 30): orders with money still due, whatever their status.
type StatusFilter = OrderStatus | 'all' | 'due';
type SourceFilter = Order['source'] | 'all';
type PaymentFilter = Order['payment_method'] | 'all';

const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'pending', label: 'To confirm' },
  { value: 'confirmed', label: 'Confirmed' },
  { value: 'shipped', label: 'With courier' },
  { value: 'delivered', label: 'Delivered' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'returned', label: 'Returned' },
  { value: 'due', label: 'Due' },
];

const SOURCE_OPTIONS: { value: SourceFilter; label: string }[] = [
  { value: 'all', label: 'All sources' },
  { value: 'web', label: ORDER_SOURCE_LABELS.web },
  { value: 'facebook', label: ORDER_SOURCE_LABELS.facebook },
  { value: 'whatsapp', label: ORDER_SOURCE_LABELS.whatsapp },
  { value: 'phone', label: ORDER_SOURCE_LABELS.phone },
  { value: 'shop', label: ORDER_SOURCE_LABELS.shop },
  { value: 'family', label: ORDER_SOURCE_LABELS.family },
  { value: 'other', label: ORDER_SOURCE_LABELS.other },
  { value: 'kaarbar', label: ORDER_SOURCE_LABELS.kaarbar },
];

// Batch 48: how the order is paid (Nagad joins bKash).
const PAYMENT_OPTIONS: { value: PaymentFilter; label: string }[] = [
  { value: 'all', label: 'All payments' },
  { value: 'cod', label: 'Cash on Delivery' },
  { value: 'bkash', label: PAYMENT_METHOD_LABELS.bkash },
  { value: 'nagad', label: PAYMENT_METHOD_LABELS.nagad },
  { value: 'cash', label: PAYMENT_METHOD_LABELS.cash },
  { value: 'due', label: PAYMENT_METHOD_LABELS.due },
];

/** Batch 35 Part 4: the common filters as chips; every filter stays in
 *  the "All statuses" menu beside the search. */
const CHIP_FILTERS: StatusFilter[] = ['all', 'pending', 'shipped', 'due'];

function orderDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short' });
}

/** The small neutral money pill — only when something is still owed. */
function owedText(order: Order, due: number): string | null {
  if (order.status === 'cancelled' || order.status === 'returned' || due <= 0) return null;
  if (order.status === 'delivered') return `${formatTakaBd(due)} due`;
  if (normalizeCollectMode(order.collect_mode) === 'pay_later') return 'Due, pays later';
  return `COD ${formatTakaBd(due)}`;
}

const SCROLL_KEY = 'admin-orders-scroll';

interface OrdersTabProps {
  orders: Order[];
  /** Same list AdminPage already loaded for the "to confirm" badge —
   *  re-fetched by the parent after any change. */
  onReload: () => Promise<void> | void;
  /** Order id from the ?order= URL param (a Telegram notification link,
   *  or after New / Edit order) — Batch 35: replaced by the order's page. */
  initialOrderId?: string | null;
}

/**
 * Admin → Orders (Batch 25 Part 4): status chips (the "To confirm" count
 * matches the orange badge), then rows on a phone / a table on a computer:
 * order number, customer, items, total, status and Steadfast status.
 */
export function OrdersTab({ orders: websiteOrders, onReload, initialOrderId }: OrdersTabProps) {
  const { showToast } = useToast();
  const { isAdmin, can } = useAuth();
  const { openUntil } = useSafetyLock();
  const { refetch: refetchProducts } = useProducts();
  const canDeleteEarly = can('delete_early_orders');
  const canSeeSales = can('see_sales');
  // Batch 24: a checkbox only on orders this person may delete right now —
  // early-stage orders, or any order for the Super Admin while his Safety
  // Lock is off. The database checks the same rule again.
  const canDeleteNow = (order: Order): boolean =>
    // Batch 74: an old Kaarbar order is removed only by Undo merge.
    !isKaarbarOrder(order) && ((isAdmin && openUntil !== null) || (canDeleteEarly && isEarlyStageOrder(order)));
  // Filters live in the URL so leaving the admin panel and coming Back keeps
  // them (hooks/useUrlParams.ts); prefixed so they can't clash with the
  // Products tab's own.
  const [statusFilter, setStatusFilter] = useUrlParam<StatusFilter>(
    'ostatus',
    'all',
    STATUS_OPTIONS.map((opt) => opt.value)
  );
  const [sourceFilter, setSourceFilter] = useUrlParam<SourceFilter>(
    'osource',
    'all',
    SOURCE_OPTIONS.map((opt) => opt.value)
  );
  const [paymentFilter, setPaymentFilter] = useUrlParam<PaymentFilter>(
    'opay',
    'all',
    PAYMENT_OPTIONS.map((opt) => opt.value)
  );
  const [search, setSearch] = useUrlParam<string>('oq', '');
  // Fix 72.4: the month bar — ?month=YYYY-MM or ?month=all; missing, wrong
  // or a future month means this month (Bangladesh time).
  const [urlParams, updateUrl] = useUrlParams();
  const currentMonth = dhakaMonthKey(new Date());
  const rawMonth = urlParams.get('month');
  const month =
    rawMonth === 'all' ? 'all' : isValidMonthKey(rawMonth) && rawMonth <= currentMonth ? rawMonth : currentMonth;
  const setMonth = (next: string) =>
    updateUrl((params) => {
      if (next === currentMonth) params.delete('month');
      else params.set('month', next);
    });
  const isWide = useWideList();
  // Batch 74: old Kaarbar orders join the list only when it needs them
  // (a month before October 2026, All, a search or the Kaarbar filter).
  const [firstKaarbarMonth, setFirstKaarbarMonth] = useState<string | null>(null);
  const [kaarbar, setKaarbar] = useState<KaarbarLoad | null>(null);
  useEffect(() => {
    let alive = true;
    void kaarbarFirstOrderAt().then((at) => {
      if (alive) setFirstKaarbarMonth(at ? dhakaMonthKey(new Date(at)) : null);
    });
    return () => {
      alive = false;
    };
  }, []);
  const wantKaarbar = needsKaarbarOrders({
    month,
    searching: search.trim() !== '',
    sourceFilter,
    firstMonth: firstKaarbarMonth,
  });
  useEffect(() => {
    if (!wantKaarbar || kaarbar) return;
    let alive = true;
    void loadKaarbarOrders().then((got) => {
      if (alive && got) setKaarbar(got);
    });
    return () => {
      alive = false;
    };
  }, [wantKaarbar, kaarbar]);
  const orders = useMemo(() => mergeOrderLists(websiteOrders, kaarbar?.orders ?? null), [websiteOrders, kaarbar]);
  const [isBulkUpdating, setIsBulkUpdating] = useState(false);
  const [selectedForDelete, setSelectedForDelete] = useState<Set<string>>(new Set());
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const navigate = useNavigate();
  const [latestSteps, setLatestSteps] = useState<Map<string, TrackStatus>>(() => new Map());
  // Batch 30: every order's payments (null until migration-033 is run —
  // the Payment column then shows the old method · status text).
  const [payments, setPayments] = useState<Map<string, OrderPayment[]> | null>(null);
  // Batch 37: "Print invoices" — its own selection (any order can be
  // printed), when each invoice was last printed (null before
  // migration-039) and which orders were booked today.
  const [printMode, setPrintMode] = useState(false);
  const [selectedForPrint, setSelectedForPrint] = useState<Set<string>>(new Set());
  const [printedAt, setPrintedAt] = useState<Map<string, string> | null>(null);
  const [shippedToday, setShippedToday] = useState<Map<string, string>>(() => new Map());
  // The orders being printed, fixed when Print is tapped (lowest number first).
  const [printJob, setPrintJob] = useState<Order[] | null>(null);
  const printedJob = useRef(false);

  const loadPrints = useCallback(() => {
    void fetchInvoicePrints().then(setPrintedAt);
  }, []);

  useEffect(() => {
    loadPrints();
  }, [orders, loadPrints]);

  useEffect(() => {
    let alive = true;
    void fetchAllPayments().then((map) => {
      if (alive) setPayments(map);
    });
    return () => {
      alive = false;
    };
  }, [websiteOrders]);
  const allPayments = useMemo(() => mergePaymentMaps(payments, kaarbar?.payments ?? null), [payments, kaarbar]);

  const dueOf = useMemo(() => {
    const map = new Map<string, number>();
    if (!allPayments) return map;
    for (const o of orders) {
      if (o.status === 'cancelled' || o.status === 'returned') continue;
      const due = summarizePayments(o.total, allPayments.get(o.id) ?? []).due;
      if (due > 0) map.set(o.id, due);
    }
    return map;
  }, [orders, allPayments]);

  useEffect(() => {
    let alive = true;
    void fetchLatestSteps().then((steps) => {
      if (alive) setLatestSteps(steps);
    });
    return () => {
      alive = false;
    };
  }, [orders]);

  // An old ?order=<id> link opens that order's own page instead.
  useEffect(() => {
    if (!initialOrderId) return;
    let alive = true;
    const known = orders.find((o) => o.id === initialOrderId)?.order_number;
    void (known ? Promise.resolve(known) : fetchOrderNumberById(initialOrderId)).then((orderNumber) => {
      if (!alive) return;
      if (orderNumber) navigate(adminPath.order(orderNumber), { replace: true });
      else navigate('/admin?tab=orders', { replace: true });
    });
    return () => {
      alive = false;
    };
  }, [initialOrderId, orders, navigate]);

  // Back from an order keeps the list where it was (filters live in the
  // URL; the scroll is put back once the rows are there).
  const restoredScroll = useRef(false);
  useLayoutEffect(() => {
    if (restoredScroll.current || orders.length === 0) return;
    restoredScroll.current = true;
    try {
      const saved = window.sessionStorage.getItem(SCROLL_KEY);
      window.sessionStorage.removeItem(SCROLL_KEY);
      if (saved !== null) window.scrollTo(0, Number(saved));
    } catch {
      // Storage blocked: the list simply starts at the top.
    }
  }, [orders.length]);

  const rememberScroll = () => {
    try {
      window.sessionStorage.setItem(SCROLL_KEY, String(window.scrollY));
    } catch {
      // Storage blocked: Back starts at the top of the list.
    }
  };

  const openOrder = (order: Order) => {
    rememberScroll();
    navigate(adminPath.order(order.order_number), { state: { fromList: true } });
  };

  const monthlySummary = useMemo(() => computeMonthlySummary(orders), [orders]);

  const monthOf = useMemo(() => new Map(orders.map((o) => [o.id, dhakaMonthKey(o.created_at)])), [orders]);
  const earliestMonth = useMemo(() => {
    let earliest = currentMonth;
    for (const key of monthOf.values()) if (key < earliest) earliest = key;
    earliest = earliestListMonth(earliest, firstKaarbarMonth);
    return earliest;
  }, [monthOf, currentMonth, firstKaarbarMonth]);
  const monthOrders = useMemo(
    () => (month === 'all' ? orders : orders.filter((o) => monthOf.get(o.id) === month)),
    [orders, month, monthOf]
  );
  const monthStats = useMemo(() => orderMonthStats(monthOrders, dueOf), [monthOrders, dueOf]);

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = { all: monthOrders.length, due: 0 };
    for (const o of monthOrders) {
      counts[o.status] = (counts[o.status] ?? 0) + 1;
      if (dueOf.has(o.id)) counts.due += 1;
    }
    return counts;
  }, [monthOrders, dueOf]);

  const searching = search.trim() !== '';

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    // "+880 17…", "017…" and "17…" all find the same phone number.
    const digits = phoneSearchCore(term);
    // Fix 72.4: a search looks through every month, so an old order
    // number is always found.
    return (term === '' ? monthOrders : orders).filter((o) => {
      if (statusFilter === 'due') {
        if (!dueOf.has(o.id)) return false;
      } else if (statusFilter !== 'all' && o.status !== statusFilter) return false;
      if (sourceFilter !== 'all' && o.source !== sourceFilter) return false;
      if (paymentFilter !== 'all' && o.payment_method !== paymentFilter) return false;
      if (term === '') return true;
      return (
        o.order_number.toLowerCase().includes(term) ||
        o.customer_phone.toLowerCase().includes(term) ||
        (digits.length >= 3 && phoneSearchCore(o.customer_phone).includes(digits)) ||
        o.customer_name.toLowerCase().includes(term)
      );
    });
  }, [orders, monthOrders, statusFilter, sourceFilter, paymentFilter, search, dueOf]);

  // Batch 20: every shipped order that's actually been booked with
  // Steadfast (a shipped order without a consignment id was marked shipped
  // by hand, before this feature existed, or by a different courier).
  const shippedWithSteadfast = orders.filter((o) => o.status === 'shipped' && Boolean(o.steadfast_consignment_id));

  const handleBulkRefresh = async () => {
    setIsBulkUpdating(true);
    let delivered = 0;
    let failed = 0;
    for (const order of shippedWithSteadfast) {
      const result = await refreshSteadfastStatus(order.id);
      if (result.error) {
        failed += 1;
      } else if (result.markedDelivered) {
        delivered += 1;
      }
    }
    setIsBulkUpdating(false);
    await onReload();
    showToast(
      failed === 0
        ? `Updated ${shippedWithSteadfast.length} order${shippedWithSteadfast.length === 1 ? '' : 's'}: ${delivered} now delivered`
        : `Updated ${shippedWithSteadfast.length - failed} order(s), ${failed} failed. Try again for those.`,
      failed === 0 ? 'success' : 'error'
    );
  };

  const toggleSelected = (orderId: string) => {
    setSelectedForDelete((current) => {
      const next = new Set(current);
      if (next.has(orderId)) {
        next.delete(orderId);
      } else {
        next.add(orderId);
      }
      return next;
    });
  };

  const selectedOrders = orders.filter((o) => selectedForDelete.has(o.id) && canDeleteNow(o));

  const startPrinting = () => {
    setPrintMode(true);
    setSelectedForPrint(new Set());
    void fetchShippedToday().then(setShippedToday);
  };

  const stopPrinting = () => {
    setPrintMode(false);
    setSelectedForPrint(new Set());
  };

  const togglePrint = (orderId: string) => {
    setSelectedForPrint((current) => {
      const next = new Set(current);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
  };

  const bookedToday = pickBookedToday(orders, shippedToday, printedAt ?? new Map<string, string>(), new Date());

  // Reads today's bookings again first, so a quick tap never misses one.
  const selectBookedToday = async () => {
    const [shipped, printed] = await Promise.all([fetchShippedToday(), fetchInvoicePrints()]);
    setShippedToday(shipped);
    setPrintedAt(printed);
    const picked = pickBookedToday(orders, shipped, printed ?? new Map<string, string>(), new Date());
    if (picked.length === 0) {
      showToast('Nothing booked today is waiting to be printed.');
      return;
    }
    setSelectedForPrint(new Set(picked.map((o) => o.id)));
  };

  const openPrintJob = () => {
    printedJob.current = false;
    setPrintJob(orders.filter((o) => selectedForPrint.has(o.id)).sort(byOrderNumber));
  };

  const closePrintJob = () => {
    setPrintJob(null);
    if (printedJob.current) stopPrinting();
  };

  const buildInvoices = useCallback(async () => {
    const job = printJob ?? [];
    const details = await Promise.all(job.map((o) => fetchAdminOrderDetail(o.id)));
    const ready = details.filter((d): d is NonNullable<typeof d> => d !== null);
    if (ready.length < job.length) throw new Error('Some orders could not be loaded.');
    return {
      invoices: ready.map((d) => invoiceFromOrder(d, allPayments ? (allPayments.get(d.id) ?? []) : null)),
      orderIds: ready.map((d) => d.id),
    };
  }, [printJob, allPayments]);

  const handleDeleteSelected = async () => {
    const { results, error } = await adminDeleteOrders(selectedOrders.map((o) => o.id));
    setIsConfirmingDelete(false);
    if (error) {
      showToast(error, 'error');
      return;
    }
    const deletedCount = results.filter((r) => r.deleted).length;
    const failed = results.filter((r) => !r.deleted);
    setSelectedForDelete(new Set());
    // Batch 45: deleted orders give their stock back; refresh the numbers.
    await Promise.all([onReload(), refetchProducts()]);
    if (failed.length === 0) {
      showToast(`${deletedCount} order${deletedCount === 1 ? '' : 's'} deleted permanently`, 'success');
    } else {
      showToast(
        `Deleted ${deletedCount}, could not delete ${failed.length} (${failed[0].reason ?? 'unknown reason'})`,
        'error'
      );
    }
  };

  const menu: MenuItem[] = [];
  if (shippedWithSteadfast.length > 0 && (can('book_steadfast') || can('change_order_status'))) {
    menu.push({
      label: isBulkUpdating ? 'Updating shipped orders…' : `Update all shipped (${shippedWithSteadfast.length})`,
      icon: 'truck',
      disabled: isBulkUpdating,
      onSelect: () => void handleBulkRefresh(),
    });
  }

  if (!printMode && orders.length > 0) {
    menu.push({ label: 'Print invoices', icon: 'receipt', onSelect: startPrinting });
  }

  const anyDeletable = !printMode && filtered.some(canDeleteNow);
  const showChecks = printMode || anyDeletable;

  return (
    <section aria-label="Orders" className="adm-orders">
      <AdminPageHeader
        title="Orders"
        menu={menu}
        primary={
          can('create_orders') ? (
            <button
              type="button"
              className="adm-btn adm-btn--primary"
              onClick={() => navigate(adminPath.newOrder(), { state: { fromList: true } })}
            >
              <AdminIcon name="plus" />
              New order
            </button>
          ) : undefined
        }
      />

      <MonthBar
        month={month}
        currentMonth={currentMonth}
        earliestMonth={earliestMonth}
        onMonth={setMonth}
        onShift={(delta) => setMonth(shiftMonth(month === 'all' ? currentMonth : month, delta))}
        stats={monthStats}
        showMoney={canSeeSales}
        paymentsReady={payments !== null}
      />

      <div className="adm-filter-row">
        <AdminSearch
          value={search}
          onChange={setSearch}
          placeholder="Search order, name or phone"
          label="Search orders by order number, name or phone"
        />
        <select
          className="adm-select adm-orders__status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
          aria-label="Filter by status"
        >
          {STATUS_OPTIONS.filter((opt) => opt.value !== 'due' || payments !== null).map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.value === 'all' ? 'All statuses' : opt.label} ({statusCounts[opt.value] ?? 0})
            </option>
          ))}
        </select>
        <select
          className="adm-select adm-orders__source"
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value as SourceFilter)}
          aria-label="Filter by source"
        >
          {SOURCE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <select
          className="adm-select adm-orders__source"
          value={paymentFilter}
          onChange={(e) => setPaymentFilter(e.target.value as PaymentFilter)}
          aria-label="Filter by payment"
          data-testid="orders-payment-filter"
        >
          {PAYMENT_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      {printMode && (
        <div className="adm-orders__print-bar" data-testid="print-bar">
          <p>Tick the orders to print. Each order gets its own A4 page.</p>
          <button type="button" className="adm-btn adm-btn--sm" onClick={() => void selectBookedToday()} data-testid="print-booked-today">
            All booked today, not printed yet ({bookedToday.length})
          </button>
          <button type="button" className="adm-btn adm-btn--ghost adm-btn--sm" onClick={stopPrinting}>
            Cancel
          </button>
        </div>
      )}

      <ChipRow
        label="Common filters"
        active={statusFilter}
        onSelect={(id) => setStatusFilter(id as StatusFilter)}
        chips={STATUS_OPTIONS.filter((opt) => CHIP_FILTERS.includes(opt.value) && (opt.value !== 'due' || payments !== null)).map(
          (opt) => ({
            id: opt.value,
            label: opt.label,
            count: statusCounts[opt.value] ?? 0,
          })
        )}
      />

      {searching && orders.length > 0 && (
        <p className="ol-searchnote" data-testid="orders-search-note">
          Showing results from all months
        </p>
      )}

      {filtered.length === 0 ? (
        <EmptyState
          icon="orders"
          title={orders.length === 0 ? 'No orders yet' : 'No orders match'}
          hint={orders.length === 0 ? 'New orders from the shop appear here.' : 'Try another month, status or search.'}
        />
      ) : isWide ? (
        <div className="ol-list" role="list" aria-label="Orders" data-testid="orders-wide-list">
          <div className="ol-row ol-head" aria-hidden="true">
            <span />
            <span className="ol-cols">
              <span>Customer</span>
              <span>Status</span>
              <span>Payment</span>
              <span className="ol-head__total">Total</span>
            </span>
          </div>
          {filtered.map((order) => {
            const summary = allPayments ? summarizePayments(order.total, allPayments.get(order.id) ?? []) : null;
            const due = summary ? summary.due : order.payment_status === 'paid' ? 0 : order.total;
            const pay = paymentText(order, due);
            const status = savedTrack(order, { storedStep: latestSteps.get(order.id) ?? null }).status;
            return (
              <div
                key={order.id}
                role="listitem"
                className="ol-row ol-item"
                data-testid="order-row"
                onClick={(e) => {
                  if (isNewTabClick(e)) openInNewTab(adminPath.order(order.order_number));
                  else openOrder(order);
                }}
              >
                {/* Always there, so every name starts in the same place. */}
                <span className="ol-check" onClick={(e) => e.stopPropagation()}>
                  {printMode ? (
                    <input
                      type="checkbox"
                      className="adm-check"
                      checked={selectedForPrint.has(order.id)}
                      onChange={() => togglePrint(order.id)}
                      aria-label={`Select order ${order.order_number} to print`}
                      data-testid="print-check"
                    />
                  ) : (
                    anyDeletable &&
                    canDeleteNow(order) && (
                      <input
                        type="checkbox"
                        className="adm-check admin-order-row__select"
                        checked={selectedForDelete.has(order.id)}
                        onChange={() => toggleSelected(order.id)}
                        aria-label={`Select order ${order.order_number} for deletion`}
                      />
                    )
                  )}
                </span>
                <Link
                  to={adminPath.order(order.order_number)}
                  state={{ fromList: true }}
                  className="ol-cols ol-open"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!isNewTabClick(e)) rememberScroll();
                  }}
                  aria-label={`Open order ${order.order_number}`}
                  data-testid="order-row-link"
                >
                  <span className="ol-cell">
                    <span className="ol-name">{order.customer_name}</span>
                    <span className="ol-sub">
                      <b>{order.order_number}</b> · {orderDay(order.created_at)}
                      {isKaarbarOrder(order) ? ' ' : ` · ${ORDER_SOURCE_LABELS[order.source]}`}
                      {isKaarbarOrder(order) && (
                        <span className="status-badge status-badge--neutral" data-testid="order-kaarbar-tag">Kaarbar</span>
                      )}
                      {printedAt?.has(order.id) && (
                        <span className="ol-printed" data-testid="order-printed-mark">
                          <PrinterIcon />
                          Printed
                        </span>
                      )}
                    </span>
                  </span>
                  <span className="ol-cell">
                    <StatusPill status={status} label={TRACK_STATUS[status].admin} />
                  </span>
                  <span className="ol-cell" data-testid="order-payment">
                    <span className={`ol-pay${pay.due ? ' ol-pay--due' : ''}${pay.muted ? ' ol-pay--muted' : ''}`}>{pay.main}</span>
                    {pay.sub && <span className="ol-pay__sub">{pay.sub}</span>}
                  </span>
                  <span className="ol-total">{formatTakaBd(order.total)}</span>
                </Link>
              </div>
            );
          })}
        </div>
      ) : (
        <div className={`adm-list adm-olist2${showChecks ? ' adm-olist2--checks' : ''}`} role="list" aria-label="Orders">
          {filtered.map((order) => {
            // Batch 35 Part 4: one status pill, and a money pill only when
            // something is still owed.
            const summary = allPayments ? summarizePayments(order.total, allPayments.get(order.id) ?? []) : null;
            const due = summary ? summary.due : order.payment_status === 'paid' ? 0 : order.total;
            const owed = owedText(order, due);
            const trackStatus = savedTrack(order, { storedStep: latestSteps.get(order.id) ?? null }).status;
            const info = TRACK_STATUS[trackStatus];
            return (
              <div
                key={order.id}
                role="listitem"
                className="adm-lrow adm-orow2"
                data-testid="order-row"
                onClick={(e) => {
                  if (isNewTabClick(e)) openInNewTab(adminPath.order(order.order_number));
                  else openOrder(order);
                }}
              >
                {printMode && (
                  <span className="adm-orow2__check" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      className="adm-check"
                      checked={selectedForPrint.has(order.id)}
                      onChange={() => togglePrint(order.id)}
                      aria-label={`Select order ${order.order_number} to print`}
                      data-testid="print-check"
                    />
                  </span>
                )}
                {anyDeletable && (
                  <span className="adm-orow2__check" onClick={(e) => e.stopPropagation()}>
                    {canDeleteNow(order) && (
                      <input
                        type="checkbox"
                        className="adm-check admin-order-row__select"
                        checked={selectedForDelete.has(order.id)}
                        onChange={() => toggleSelected(order.id)}
                        aria-label={`Select order ${order.order_number} for deletion`}
                      />
                    )}
                  </span>
                )}
                {/* Batch 47: a real link, so Ctrl+click, middle click and a
                    long-press "Open in new tab" work. */}
                <Link
                  to={adminPath.order(order.order_number)}
                  state={{ fromList: true }}
                  className="adm-orow2__open"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!isNewTabClick(e)) rememberScroll();
                  }}
                  aria-label={`Open order ${order.order_number}`}
                  data-testid="order-row-link"
                >
                  <span className="adm-orow2__line">
                    <span className="adm-orow2__name">{order.customer_name}</span>
                    <span className="adm-orow2__total adm-price">{formatTakaBd(order.total)}</span>
                  </span>
                  <span className="adm-orow2__line">
                    <span className="adm-orow2__sub">
                      <span className="adm-orow__number">{order.order_number}</span>
                      {isKaarbarOrder(order) ? (
                        <>
                          {' '}
                          <span className="status-badge status-badge--neutral" data-testid="order-kaarbar-tag">Kaarbar</span>{' '}
                          {orderDay(order.created_at)}
                        </>
                      ) : (
                        `, ${orderDay(order.created_at)}, ${ORDER_SOURCE_LABELS[order.source]}`
                      )}
                    </span>
                    <span {...trackPillProps(trackStatus)} data-testid="order-status-pill" data-status={trackStatus}>
                      {info.admin}
                    </span>
                  </span>
                  {owed && (
                    <span className="adm-orow2__money" data-testid="order-money-pill">
                      {owed}
                    </span>
                  )}
                  {printedAt?.has(order.id) && (
                    <span className="adm-orow2__printed" data-testid="order-printed-mark">
                      Printed
                    </span>
                  )}
                </Link>
              </div>
            );
          })}
        </div>
      )}
      {filtered.length > 0 && (
        <p className="adm-list-foot">
          {filtered.length} of {orders.length} order{orders.length === 1 ? '' : 's'}
        </p>
      )}

      <div className="admin-panel order-monthly-summary adm-orders__month">
        <h3 className="admin-panel__title">This month</h3>
        <div className="checkout-summary-card__row">
          <span>Orders</span>
          <span>{monthlySummary.orderCount}</span>
        </div>
        {/* Batch 25: money totals follow "See sales figures". */}
        {canSeeSales && (
          <>
            <div className="checkout-summary-card__row">
              <span>Total sales</span>
              <span>{formatTaka(monthlySummary.totalSales)}</span>
            </div>
            <div className="checkout-summary-card__row">
              <span>Discount given</span>
              <span>{formatTaka(monthlySummary.totalDiscount)}</span>
            </div>
            <div className="checkout-summary-card__row">
              <span>Free items (list value)</span>
              <span>{formatTaka(monthlySummary.freeValue)}</span>
            </div>
          </>
        )}
        <div className="order-monthly-summary__sources">
          {SOURCE_OPTIONS.filter((opt) => opt.value !== 'all').map((opt) => {
            const count = monthlySummary.bySource[opt.value as Order['source']];
            if (count === 0) return null;
            return (
              <span key={opt.value} className="status-badge status-badge--neutral">
                {opt.label}: {count}
              </span>
            );
          })}
        </div>
      </div>

      {printMode && selectedForPrint.size > 0 && (
        <BulkBar count={selectedForPrint.size} onClear={() => setSelectedForPrint(new Set())}>
          <button type="button" className="adm-btn adm-btn--primary adm-btn--sm" onClick={openPrintJob} data-testid="print-selected">
            Print {selectedForPrint.size} invoice{selectedForPrint.size === 1 ? '' : 's'}
          </button>
        </BulkBar>
      )}

      <InvoiceDialog
        isOpen={printJob !== null}
        onClose={closePrintJob}
        title={`Print ${printJob?.length ?? 0} invoice${printJob?.length === 1 ? '' : 's'}`}
        fileName={`Invoices-${printJob?.length ?? 0}.pdf`}
        build={buildInvoices}
        onPrinted={() => {
          printedJob.current = true;
          loadPrints();
        }}
      />

      {!printMode && selectedOrders.length > 0 && (
        <BulkBar count={selectedOrders.length} onClear={() => setSelectedForDelete(new Set())}>
          <button type="button" className="adm-btn adm-btn--danger adm-btn--sm" onClick={() => setIsConfirmingDelete(true)}>
            Delete selected ({selectedOrders.length})
          </button>
        </BulkBar>
      )}

      <DeleteOrdersDialog
        isOpen={isConfirmingDelete}
        orders={selectedOrders}
        onConfirm={handleDeleteSelected}
        onClose={() => setIsConfirmingDelete(false)}
      />
    </section>
  );
}
