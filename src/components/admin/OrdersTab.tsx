import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { adminPath, isNewTabClick, openInNewTab } from '../../lib/adminPages';
import { useUrlParam, useUrlParams } from '../../hooks/useUrlParams';
import { ORDER_SOURCE_LABELS, isKaarbarOrder } from '../../lib/manualOrders';
import {
  earliestListMonth,
  forgetKaarbarOrders,
  loadKaarbarOrders,
  mergeOrderLists,
  mergePaymentMaps,
  needsKaarbarOrders,
  oldOrderRange,
  type KaarbarLoad,
} from '../../lib/kaarbarOrders';
import { adminDeleteOrders, isEarlyStageOrder, refreshSteadfastStatus } from '../../lib/orders';
import { useProducts } from '../../contexts/ProductContext';
import { fetchAdminOrderDetail, fetchOrderNumberById } from '../../lib/adminData';
import { fetchAllPayments, summarizePayments, type OrderPayment } from '../../lib/payments';
import { formatTakaBd } from '../../lib/adminNav';
import { TRACK_STATUS, fetchLatestSteps, savedTrack, type TrackStatus } from '../../lib/orderTracking';
import { phoneSearchCore } from '../../lib/phone';
import { useToast } from '../../hooks/useToast';
import { DeleteOrdersDialog } from './DeleteOrdersDialog';
import { InvoiceDialog } from './InvoiceDialog';
import { invoiceFromOrder } from '../../lib/invoice/invoiceData';
import { byOrderNumber, fetchInvoicePrints, fetchShippedToday, pickBookedToday } from '../../lib/invoice/invoicePrints';
import { useAuth } from '../../contexts/AuthContext';
import { useSafetyLock } from '../../contexts/SafetyLockContext';
import { ADMIN_SEARCH_DELAY_MS, AdminSearch, AdminThemeButton, BulkBar, EmptyState, KebabMenu, type MenuItem } from './ui/AdminUi';
import { BottomSheet } from '../shared/BottomSheet';
import { AdminIcon } from './ui/AdminIcon';
import type { Order, OrderStatus } from '../../types';
import { PAYMENT_METHOD_LABELS } from '../../lib/orderStatus';
import { dhakaMonthKey, isValidMonthKey, orderMonthStats, shiftMonth } from '../../lib/orderMonth';
import { MonthRow, MonthTiles, PrintedMark, StatusPill, StatusRound, useWideList } from './OrdersListParts';
import { groupByDay, orderPayMark } from '../../lib/orderRows';
import '../../styles/fix166.css';
import '../../styles/fix167.css';
import '../../styles/fix171.css';
import { warmOrderCopies } from '../../lib/orderCopy';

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
const CHIP_FILTERS: StatusFilter[] = ['all', 'pending', 'confirmed', 'shipped', 'due'];

const SCROLL_KEY = 'admin-orders-scroll';

/** Fix 167: one group of choices in the phone's filter sheet. */
function SheetChips<T extends string>({
  label,
  options,
  value,
  onPick,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onPick: (value: T) => void;
}) {
  return (
    <div className="n67-sheet__wrap" role="group" aria-label={label}>
      {options.map((opt) => (
        <button key={opt.value} type="button" className="n67-chip" aria-pressed={value === opt.value} onClick={() => onPick(opt.value)}>
          {opt.label}
        </button>
      ))}
    </div>
  );
}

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
  const { isAdmin, can, session } = useAuth();
  const { openUntil } = useSafetyLock();
  const { refetch: refetchProducts } = useProducts();
  const canDeleteEarly = can('delete_early_orders');
  const canSeeSales = can('see_sales');
  // Batch 24: a checkbox only on orders this person may delete right now —
  // early-stage orders, or any order for the Super Admin while his Safety
  // Lock is off. The database checks the same rule again.
  const canDeleteNow = (order: Order): boolean =>
    (isAdmin && openUntil !== null) || (canDeleteEarly && isEarlyStageOrder(order));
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
  // Batch 74: the older orders join the list only when it needs them (a
  // month that can hold them, All or a search). Fix 179: one list, by date.
  const [firstKaarbarMonth, setFirstKaarbarMonth] = useState<string | null>(null);
  const [lastKaarbarMonth, setLastKaarbarMonth] = useState<string | null>(null);
  const [kaarbar, setKaarbar] = useState<KaarbarLoad | null>(null);
  useEffect(() => {
    let alive = true;
    void oldOrderRange().then((range) => {
      if (!alive) return;
      setFirstKaarbarMonth(range ? dhakaMonthKey(new Date(range.first)) : null);
      setLastKaarbarMonth(range ? dhakaMonthKey(new Date(range.last)) : null);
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
    lastMonth: lastKaarbarMonth,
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
  // Fix 167: "Select to delete" in the ⋮ menu shows the tick boxes.
  const [deleteMode, setDeleteMode] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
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

  // Fix 171: the newest orders are read ahead, so a tap opens them at once.
  const userId = session?.user.id ?? null;
  useEffect(() => {
    if (!userId || websiteOrders.length === 0) return;
    let stopped = false;
    const timer = window.setTimeout(() => {
      void warmOrderCopies(userId, websiteOrders, () => stopped);
    }, 800);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [userId, websiteOrders]);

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
    setDeleteMode(false);
    if (selectedOrders.some(isKaarbarOrder)) {
      forgetKaarbarOrders();
      setKaarbar(null);
    }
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

  const anyDeletable = filtered.some(canDeleteNow);
  const startDeleting = () => {
    setDeleteMode(true);
    setSelectedForDelete(new Set());
  };
  const stopDeleting = () => {
    setDeleteMode(false);
    setSelectedForDelete(new Set());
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

  if (!printMode && !deleteMode && orders.length > 0) {
    menu.push({ label: 'Print invoices', icon: 'receipt', onSelect: startPrinting });
  }
  menu.push({ label: 'View site', icon: 'external', onSelect: () => window.open('/', '_blank', 'noopener') });
  // Fix 167: the delete tick boxes show only in this mode.
  if (!printMode && !deleteMode && anyDeletable) {
    menu.push({ label: 'Select to delete', icon: 'trash', danger: true, onSelect: startDeleting });
  }

  const statusChoices = STATUS_OPTIONS.filter((opt) => opt.value !== 'due' || payments !== null);
  const activeFilters = [statusFilter, sourceFilter, paymentFilter].filter((v) => v !== 'all').length;

  const themeButton = <AdminThemeButton />;
  const kebab = <KebabMenu label="More actions for Orders" items={menu.filter((m) => !m.disabled)} />;
  const newOrderButton = can('create_orders') ? (
    <button
      type="button"
      className="adm-btn adm-btn--primary"
      onClick={() => navigate(adminPath.newOrder(), { state: { fromList: true } })}
    >
      <AdminIcon name="plus" />
      New order
    </button>
  ) : null;
  const monthRow = (
    <MonthRow
      month={month}
      currentMonth={currentMonth}
      earliestMonth={earliestMonth}
      onMonth={setMonth}
      onShift={(delta) => setMonth(shiftMonth(month === 'all' ? currentMonth : month, delta))}
    />
  );
  const tiles = <MonthTiles stats={monthStats} showMoney={canSeeSales} paymentsReady={payments !== null} />;
  const searchBox = (
    <AdminSearch
      value={search}
      onChange={setSearch}
      placeholder="Order, name or phone"
      label="Search orders by order number, name or phone"
      delayMs={ADMIN_SEARCH_DELAY_MS}
    />
  );
  const chips = (
    <div className="n67-chips" role="group" aria-label="Common filters">
      {statusChoices
        .filter((opt) => CHIP_FILTERS.includes(opt.value))
        .map((opt) => (
          <button
            key={opt.value}
            type="button"
            className="n67-chip"
            aria-pressed={statusFilter === opt.value}
            onClick={() => setStatusFilter(opt.value)}
          >
            {opt.label} <b>{statusCounts[opt.value] ?? 0}</b>
          </button>
        ))}
    </div>
  );

  const days = groupByDay(filtered);

  const rowCheck = (order: Order) => {
    if (printMode) {
      return (
        <span className="n67-row__check" onClick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            className="adm-check"
            checked={selectedForPrint.has(order.id)}
            onChange={() => togglePrint(order.id)}
            aria-label={`Select order ${order.order_number} to print`}
            data-testid="print-check"
          />
        </span>
      );
    }
    if (!deleteMode) return null;
    return (
      <span className="n67-row__check" onClick={(e) => e.stopPropagation()}>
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
    );
  };

  const renderRow = (order: Order) => {
    const summary = allPayments ? summarizePayments(order.total, allPayments.get(order.id) ?? []) : null;
    const due = summary ? summary.due : order.payment_status === 'paid' ? 0 : order.total;
    const mark = orderPayMark(order, due);
    const status = savedTrack(order, { storedStep: latestSteps.get(order.id) ?? null }).status;
    const label = TRACK_STATUS[status].admin;
    // The phone's money mark keeps its old test id while money is owed.
    const markEl = mark && (
      <span className={`n67-pay${mark.red ? ' n67-pay--due' : ''}`} data-testid={!isWide && due > 0 ? 'order-money-pill' : undefined}>
        {mark.text}
      </span>
    );
    const sub = (
      <>
        {order.order_number}
        {!isKaarbarOrder(order) && <span>{ORDER_SOURCE_LABELS[order.source]}</span>}
        {order.source === 'web' && !order.customer_id && (
          <span className="status-badge status-badge--neutral" data-testid="order-guest-tag">
            Guest
          </span>
        )}
        {printedAt?.has(order.id) && <PrintedMark />}
      </>
    );
    return (
      <div
        key={order.id}
        role="listitem"
        className="n67-row"
        data-testid="order-row"
        onClick={(e) => {
          if (isNewTabClick(e)) openInNewTab(adminPath.order(order.order_number));
          else openOrder(order);
        }}
      >
        {rowCheck(order)}
        {/* Batch 47: a real link, so Ctrl+click, middle click and a
            long-press "Open in new tab" work. */}
        <Link
          to={adminPath.order(order.order_number)}
          state={{ fromList: true }}
          className="n67-row__open"
          onClick={(e) => {
            e.stopPropagation();
            if (!isNewTabClick(e)) rememberScroll();
          }}
          aria-label={`Open order ${order.order_number}`}
          data-testid="order-row-link"
        >
          {isWide ? (
            <>
              <span className="n67-row__who">
                <span className="n67-row__name">{order.customer_name}</span>
                <span className="n67-row__sub">{sub}</span>
              </span>
              <span>
                <StatusPill status={status} label={label} />
              </span>
              <span data-testid="order-payment">{markEl}</span>
              <span className="n67-row__total">{formatTakaBd(order.total)}</span>
            </>
          ) : (
            <>
              <StatusRound status={status} size={36} />
              <span style={{ minWidth: 0 }}>
                <span className="n67-row__name">{order.customer_name}</span>
                <span className="n67-row__sub">
                  <span className="n67-row__st" data-testid="order-status-pill" data-status={status}>
                    {label}
                  </span>
                  {sub}
                </span>
              </span>
              <span className="n67-row__money">
                <span className="n67-row__total">{formatTakaBd(order.total)}</span>
                {markEl}
              </span>
            </>
          )}
        </Link>
      </div>
    );
  };

  return (
    <section aria-label="Orders" className={`adm-orders n67${isWide ? ' n67--wide' : ''}`}>
      {isWide ? (
        <>
          <header className="n67-bar1">
            <h1>Orders</h1>
            {monthRow}
            {tiles}
            {themeButton}
            {kebab}
            {newOrderButton}
          </header>
          <div className="n67-bar2">
            {chips}
            {searchBox}
            <select
              className="adm-select adm-orders__status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
              aria-label="Filter by status"
            >
              {statusChoices.map((opt) => (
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
        </>
      ) : (
        <>
          <header className="n67-top">
            <h1>Orders</h1>
            <div className="n67-top__end">
              {themeButton}
              {kebab}
              {newOrderButton}
            </div>
          </header>
          {monthRow}
          {tiles}
          <div className="n67-find">
            {searchBox}
            <button
              type="button"
              className="n67-fbtn"
              onClick={() => setFilterOpen(true)}
              aria-label={activeFilters > 0 ? `Filters, ${activeFilters} on` : 'Filters'}
              data-testid="orders-filter-button"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 7h16M7 12h10M10 17h4" />
              </svg>
              {activeFilters > 0 && <i aria-hidden="true">{activeFilters}</i>}
            </button>
          </div>
          {chips}
          <BottomSheet isOpen={filterOpen} onClose={() => setFilterOpen(false)} title="Filters">
            <div className="n67 n67-sheet" data-testid="orders-filter-sheet">
              <h3>Status</h3>
              <SheetChips label="Status" options={statusChoices} value={statusFilter} onPick={setStatusFilter} />
              <h3>Order from</h3>
              <SheetChips
                label="Order from"
                options={SOURCE_OPTIONS.map((o) => (o.value === 'all' ? { ...o, label: 'All' } : o))}
                value={sourceFilter}
                onPick={setSourceFilter}
              />
              <h3>Payment</h3>
              <SheetChips
                label="Payment"
                options={PAYMENT_OPTIONS.map((o) => (o.value === 'all' ? { ...o, label: 'All' } : o))}
                value={paymentFilter}
                onPick={setPaymentFilter}
              />
              <div className="n67-sheet__foot">
                <button
                  type="button"
                  onClick={() =>
                    updateUrl((params) => {
                      params.delete('ostatus');
                      params.delete('osource');
                      params.delete('opay');
                    })
                  }
                  data-testid="orders-filter-clear"
                >
                  Clear
                </button>
                <button type="button" onClick={() => setFilterOpen(false)} data-testid="orders-filter-show">
                  Show {filtered.length} order{filtered.length === 1 ? '' : 's'}
                </button>
              </div>
            </div>
          </BottomSheet>
        </>
      )}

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

      {deleteMode && (
        <div className="adm-orders__print-bar" data-testid="delete-bar">
          <p>Tick the orders to delete.</p>
          <button type="button" className="adm-btn adm-btn--ghost adm-btn--sm" onClick={stopDeleting}>
            Cancel
          </button>
        </div>
      )}

      {searching && orders.length > 0 && (
        <p className="n67-note" data-testid="orders-search-note">
          Showing results from all months
        </p>
      )}

      {filtered.length === 0 ? (
        <EmptyState
          icon="orders"
          title={orders.length === 0 ? 'No orders yet' : 'No orders match'}
          hint={orders.length === 0 ? 'New orders from the shop appear here.' : 'Try another month, status or search.'}
        />
      ) : (
        <div className="n67-days" data-testid={isWide ? 'orders-wide-list' : 'orders-list'}>
          {days.map((day) => (
            <section key={day.key} className="n67-day" data-testid="orders-day">
              <h2 className="n67-day__date">
                {day.label}
                {day.date && <small>{day.date}</small>}
              </h2>
              <div className="n67-box" role="list" aria-label={`Orders of ${day.date ?? day.label}`}>
                {day.orders.map(renderRow)}
              </div>
            </section>
          ))}
        </div>
      )}

      {filtered.length > 0 && (
        <p className="adm-list-foot">
          {filtered.length} of {orders.length} order{orders.length === 1 ? '' : 's'}
        </p>
      )}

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

      {deleteMode && selectedOrders.length > 0 && (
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
