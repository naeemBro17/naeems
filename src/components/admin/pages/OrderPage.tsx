import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AdminFormPage, type PagePrimaryAction } from '../AdminFormPage';
import { ConfirmDialog } from '../../shared/ConfirmDialog';
import { useToast } from '../../../hooks/useToast';
import {
  adminSetOrderStatus,
  adminUpdateOrder,
  bookSteadfastShipment,
  refreshSteadfastStatus,
  steadfastNeedsAttention,
  adminDeleteOrders,
  adminReopenOrder,
  adminMarkOrderReturned,
  isEarlyStageOrder,
} from '../../../lib/orders';
import { fetchOrderLineLots, type OrderLineLot } from '../../../lib/inventory/api';
import '../../../styles/fix96-admin.css';
import { OrderProfitBox } from '../inventory/OrderProfitBox';
import { useCourierCostsRefresh } from '../../../lib/inventory/courierLabel';
import { lineQuantityText, orderItemCount, soldInUnits } from '../../../lib/orderLines';
import { useAuth } from '../../../contexts/AuthContext';
import { useSafetyLock } from '../../../contexts/SafetyLockContext';
import { DeleteOrdersDialog } from '../DeleteOrdersDialog';
import { MoveOrderSheet } from '../MoveOrderSheet';
import { formatTakaBd } from '../../../lib/adminNav';
import { formatTaka } from '../../../lib/format';
import { invoiceFromOrder } from '../../../lib/invoice/invoiceData';
import { CarefulActionsCard, ConfirmSheet, OrderInvoiceCard, ReopenCard, orderDigits, type CarefulAction } from '../OrderActionCards';
import { copyToClipboard } from '../../../lib/clipboard';
import { PAYMENT_METHOD_LABELS, PAYMENT_STATUS_LABELS, PAYMENT_STATUS_TONE } from '../../../lib/orderStatus';
import { DISCOUNT_REASON_LABELS, ORDER_SOURCE_LABELS, isKaarbarOrder, sendsByCourier } from '../../../lib/manualOrders';
import { forgetKaarbarOrders } from '../../../lib/kaarbarOrders';
import { WALLET_NAMES, advanceLineLabel, isWalletMethod, orderDiscountParts } from '../../../lib/advanceDiscount';
import type { OrderStatus, OrderWithDetails } from '../../../types';
import { hasOwnTrackingLink, steadfastTrackingUrl } from '../../../lib/steadfastLink';
import { orderHistoryNote } from '../../../lib/orderHistoryNotes';
import { fetchAdminOrderDetail, fetchCustomersV3, fetchOrderIdByNumber } from '../../../lib/adminData';
import { OrderPaymentBlock } from '../OrderPaymentBlock';
import { screenTotalFor, screenTotalWarning } from '../../../lib/screenTotalCheck';
import { fetchOrderPayments, summarizePayments, type OrderPayment } from '../../../lib/payments';
import { adminEditOrder, markSteadfastUpdated, steadfastBanner, steadfastParcelUrl } from '../../../lib/orderEdit';
import { orderPayMark } from '../../../lib/orderRows';
import { StatusRound } from '../OrdersListParts';
import { NoteLine } from '../OrderNoteLines';
import steadfastLogo from '../../../assets/steadfast.png';
import '../../../styles/fix166.css';
import '../../../styles/fix167.css';
import '../../../styles/fix169.css';
import '../../../styles/fix171.css';
import { readCopy, writeCopy } from '../../../lib/screenCopy';
import { orderCopyKey, type OrderCopy } from '../../../lib/orderCopy';
import { fetchTracking, type TrackingAnswer } from '../../../lib/orderSteps';
import {
  SAVED_STATUS_NAME,
  TRACK_STATUS,
  formatDhakaDateTime,
  latestRider,
  savedTrack,
  translateCourierText,
} from '../../../lib/orderTracking';
import { CourierTimeline } from '../../orders/OrderSteps';
import { AdminIcon } from '../ui/AdminIcon';
import { FraudCheckCard } from '../FraudCheckCard';
import { bdPhoneKey, telHref, whatsAppChatUrl } from '../../../lib/phone';
import { fetchOrderWhatsAppPhone } from '../../../lib/customerProfileApi';
import { codAmountFor } from '../../../../supabase/functions/_shared/cod';
import { toPaisa } from '../../../../supabase/functions/_shared/steadfastPayouts';
import '../../../styles/adminPayouts.css';
import { fetchOrderPayout, shortDhakaDate, takaExact, takaWhole, type LoadState, type OrderPayoutInfo } from '../../../lib/payouts';
import { adminPath } from '../../../lib/adminPages';
import type { SubPageState } from './subPageBack';
import { useProducts } from '../../../contexts/ProductContext';
import { NoteToCustomerCard } from '../NoteToCustomerCard';
import { fetchOrderProfit } from '../../../lib/inventory/api';
import { cleanTakaInput, returnLoss, setReturnDeliveryPaid } from '../../../lib/orderNotes';
import { fetchCourierBillStatus, markReturnedDamaged } from '../../../lib/money/api';
import { courierBillLine } from '../../../lib/money/courierBill';
import type { CourierBillStatus } from '../../../lib/money/types';
import { CourierBillSheet } from '../money/CourierBillSheet';

interface OrderPageProps {
  orderNumber: string;
  onBack: () => void;
  /** Refreshes the Orders list (and its badge) after any change. */
  onChanged: () => void;
}

/** Fix 167: the words under "Careful actions" that name what is inside. */
const CAREFUL_WORD: Record<string, string> = {
  transit: 'mark in transit',
  deliver: 'mark delivered',
  return: 'return',
  cancel: 'cancel',
  move: 'move',
  delete: 'delete',
};

/** ["return", "move", "delete"] → "Return, move or delete". */
function sentenceList(words: string[]): string {
  const text = words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function addressText(order: OrderWithDetails): string {
  return `${order.customer_name}, ${order.customer_phone}\n${order.address_line}, ${order.thana}, ${order.district}, ${order.division}`;
}

/**
 * Batch 35 Part 3: /admin/orders/:orderNumber — the order as a page of its
 * own (it used to be a pop-up): status, customer, items and money,
 * Steadfast, history (folded), and ONE main action at the bottom
 * (Processing → Confirm order, Confirmed → Book with Steadfast).
 * Fix 1.38.1: the invoice has its own card near the top; the actions that
 * change the order sit in "Careful actions" at the very bottom and each
 * asks first (cancel and delete need the order number typed). A cancelled
 * order can be reopened. Every action is checked again by the database.
 */
export function OrderPage({ orderNumber, onBack, onChanged }: OrderPageProps) {
  const { showToast } = useToast();
  const navigate = useNavigate();
  const { isAdmin, can, session } = useAuth();
  const { openUntil } = useSafetyLock();
  const canChangeStatus = can('change_order_status');
  const canBook = can('book_steadfast');
  const canDeleteEarly = can('delete_early_orders');
  const canEditOrder = can('edit_orders');
  const canViewCustomers = can('view_customers');
  // Batch 36 Part 1: "Steadfast paid ৳X on 8 Oct" — only with View profit
  // & costs (the database refuses everyone else).
  const canSeeCosts = can('view_profit_costs');
  // Batch 45: stock changes when an order is cancelled, returned, reopened
  // or deleted; the admin screens get the new numbers right away.
  const { settings, refetch: refetchProducts } = useProducts();
  const canMarkDamaged = canSeeCosts && settings.inventory_mode === 'true';
  const [payoutInfo, setPayoutInfo] = useState<LoadState<OrderPayoutInfo | null> | null>(null);
  // Batch 73: items with no buying price (from the Profit card).
  const [noPriceItems, setNoPriceItems] = useState<string[]>([]);
  // Fix 74.6: which lot(s) each item came from ("View profit & costs" only).
  // Fix 96: with each lot's id and units (a link to the lot), and the lines
  // still waiting as "Sold without stock".
  const [itemLots, setItemLots] = useState<{ lots: Map<string, OrderLineLot[]>; waiting: Set<string> }>(() => ({ lots: new Map(), waiting: new Set() }));
  // Batch 53: read the payout again when the page comes back into view or
  // the Payouts page refreshes; a changed courier row re-reads the profit.
  const courierTick = useCourierCostsRefresh();

  // Fix 171: what this order showed last (or was read ahead from the list)
  // appears at once. Every action stays off until the fresh read arrives.
  const copyKey = orderCopyKey(session?.user.id, orderNumber);
  const [copy] = useState(() => readCopy<OrderCopy>(copyKey));
  const [isStale, setIsStale] = useState(copy !== null);
  const [orderId, setOrderId] = useState<string | null>(copy?.order.id ?? null);
  // Fix 165: back from Edit order the id is already known (no lookup).
  const location = useLocation();
  const [knownId] = useState(() => (location.state as SubPageState | null)?.orderId ?? null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing'>(copy ? 'ready' : 'loading');
  const [order, setOrder] = useState<OrderWithDetails | null>(copy?.order ?? null);
  const [payments, setPayments] = useState<OrderPayment[] | null>(copy?.payments ?? null);
  const [tracking, setTracking] = useState<TrackingAnswer | null>(null);
  const [isSavingField, setIsSavingField] = useState<'paid' | null>(null);
  const [isChangingStatus, setIsChangingStatus] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [steadfastConfirmOpen, setSteadfastConfirmOpen] = useState(false);
  const [isBookingSteadfast, setIsBookingSteadfast] = useState(false);
  const [isRefreshingSteadfast, setIsRefreshingSteadfast] = useState(false);
  const [isMarkingDone, setIsMarkingDone] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  // Fix 167: Profit is closed every time the page opens (never remembered).
  const [profitOpen, setProfitOpen] = useState(false);
  const [carefulOpen, setCarefulOpen] = useState(false);
  const [deliverOpen, setDeliverOpen] = useState(false);
  const [transitOpen, setTransitOpen] = useState(false);
  const [reopenOpen, setReopenOpen] = useState(false);
  const [returnOpen, setReturnOpen] = useState(false);
  // Batch 41 Part 5.2: items ticked "Damaged" (units per order line).
  const [damaged, setDamaged] = useState<Record<string, number>>({});
  // Batch 65: delivery charge the customer paid when the parcel came back
  // (typed on Mark returned, corrected later on a returned order), and the
  // courier cost the Profit card shows (null when not known).
  const [returnPaid, setReturnPaid] = useState('');
  const [courierCost, setCourierCost] = useState<number | null>(null);
  const [payEditOpen, setPayEditOpen] = useState(false);
  const [payEditValue, setPayEditValue] = useState('');
  const paidNum = Number(returnPaid || 0);

  useEffect(() => {
    let alive = true;
    if (!readCopy(copyKey)) setStatus('loading');
    void (async () => {
      const read = async (id: string | null) =>
        id ? Promise.all([fetchAdminOrderDetail(id), fetchOrderPayments(id)]) : ([null, null] as const);
      let id = knownId;
      let [data, pays] = await read(id);
      // The known id must be this very order; otherwise look it up as before.
      if (!data || data.order_number !== orderNumber) {
        id = await fetchOrderIdByNumber(orderNumber);
        [data, pays] = await read(id);
      }
      if (!alive) return;
      setOrderId(id);
      setOrder(data);
      setPayments(pays);
      setStatus(data ? 'ready' : 'missing');
      setIsStale(false);
      if (data) writeCopy<OrderCopy>(copyKey, { order: data, payments: pays });
      if (data?.steadfast_consignment_id) {
        void fetchTracking(data.id).then((answer) => {
          if (alive) setTracking(answer);
        });
        if (canSeeCosts) {
          void fetchOrderPayout(data.id).then((answer) => {
            if (alive) setPayoutInfo(answer);
          });
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [orderNumber, canSeeCosts, knownId, copyKey]);

  useEffect(() => {
    if (!canSeeCosts || !order?.id) return;
    let alive = true;
    void fetchOrderLineLots(order.id).then((answer) => {
      if (alive) setItemLots(answer);
    });
    return () => {
      alive = false;
    };
  }, [canSeeCosts, order?.id, order?.status]);

  const steadfastBooked = !!order?.steadfast_consignment_id;
  useEffect(() => {
    if (courierTick === 0 || !orderId || !canSeeCosts || !steadfastBooked) return;
    let alive = true;
    void fetchOrderPayout(orderId).then((answer) => {
      if (alive) setPayoutInfo(answer);
    });
    return () => {
      alive = false;
    };
  }, [courierTick, orderId, canSeeCosts, steadfastBooked]);
  const courierRow =
    payoutInfo?.kind === 'ready' && payoutInfo.data
      ? `${payoutInfo.data.payout_id ?? ''}:${payoutInfo.data.total_kept}:${payoutInfo.data.net_received}`
      : 'none';
  // Batch 53: "fees" on the Steadfast line = what came out of the payout;
  // a delivery bill paid outside it is named on its own.
  const paidSeparately = payoutInfo?.kind === 'ready' && payoutInfo.data ? toPaisa(payoutInfo.data.bill_paid_separately) : 0;
  const inPayoutKept =
    payoutInfo?.kind === 'ready' && payoutInfo.data ? toPaisa(payoutInfo.data.total_kept) - paidSeparately : 0;
  // Batch 58: is that bill still owed (not taken from any account yet), or
  // where was it paid from?
  const [billStatus, setBillStatus] = useState<CourierBillStatus | null>(null);
  // Fix 74.1: WhatsApp opens the number picked for WhatsApp on the
  // customer's profile (the order's phone until one is picked).
  const [whatsAppPhone, setWhatsAppPhone] = useState<string | null>(null);
  useEffect(() => {
    if (!orderId) return;
    let alive = true;
    void fetchOrderWhatsAppPhone(orderId).then((phone) => {
      if (alive) setWhatsAppPhone(phone);
    });
    return () => {
      alive = false;
    };
  }, [orderId]);
  const [billTick, setBillTick] = useState(0);
  const [recordingBill, setRecordingBill] = useState(false);
  useEffect(() => {
    if (!orderId || !canSeeCosts || paidSeparately <= 0) {
      setBillStatus(null);
      return;
    }
    let alive = true;
    void fetchCourierBillStatus(orderId).then((answer) => {
      if (alive) setBillStatus(answer);
    });
    return () => {
      alive = false;
    };
  }, [orderId, canSeeCosts, paidSeparately, billTick]);
  const billLine = courierBillLine(billStatus);
  const paidSeparatelyOwed = billLine?.kind === 'owed' ? billLine.amount : 0;

  const reload = useCallback(async () => {
    if (!orderId) return;
    const [data, pays] = await Promise.all([fetchAdminOrderDetail(orderId), fetchOrderPayments(orderId)]);
    // Batch 74: an old Kaarbar order changed: the Orders list reads them
    // again next time.
    if (data?.source === 'kaarbar') forgetKaarbarOrders();
    setOrder(data);
    setPayments(pays);
    if (data) writeCopy<OrderCopy>(copyKey, { order: data, payments: pays });
    onChanged();
  }, [orderId, onChanged, copyKey]);

  const openEditPage = () => {
    if (!order) return;
    navigate(adminPath.editOrder(order.order_number), { state: { returnTo: adminPath.order(order.order_number) } });
  };

  const openProfile = async () => {
    if (!order) return;
    const { rows } = await fetchCustomersV3();
    const linked = order.customer_id ?? order.admin_customer_id;
    const phone = bdPhoneKey(order.customer_phone);
    const found =
      (linked ? rows.find((r) => r.key === `p:${linked}`) : undefined) ??
      rows.find((r) => phone !== null && bdPhoneKey(r.phone) === phone);
    if (!found) {
      showToast('No customer profile found for this order.', 'error');
      return;
    }
    navigate(adminPath.customer(found.key), { state: { fromList: true } });
  };

  const handleSteadfastDone = async () => {
    if (!order) return;
    setIsMarkingDone(true);
    const { error } = await markSteadfastUpdated(order.id);
    setIsMarkingDone(false);
    if (error) {
      showToast(error, 'error');
      return;
    }
    showToast('Noted: Steadfast is up to date');
    await reload();
  };

  const handleStatusChange = async (next: OrderStatus) => {
    if (!order) return;
    setIsChangingStatus(true);
    const { error } = await adminSetOrderStatus(order.id, next);
    setIsChangingStatus(false);
    if (error) {
      showToast('Could not update status. Please try again.', 'error');
      return;
    }
    showToast(`Order marked ${SAVED_STATUS_NAME[next]}`);
    await Promise.all([reload(), next === 'cancelled' ? refetchProducts() : Promise.resolve()]);
  };

  const handleCancel = async () => {
    await handleStatusChange('cancelled');
    setCancelOpen(false);
  };

  const handleMarkDelivered = async () => {
    await handleStatusChange('delivered');
    setDeliverOpen(false);
  };

  const handleMarkInTransit = async () => {
    await handleStatusChange('shipped');
    setTransitOpen(false);
  };

  // Batch 65: each time Mark returned opens, the amount starts empty and the
  // courier cost is read the way the Profit card reads it.
  useEffect(() => {
    if (!returnOpen || !orderId) return;
    setReturnPaid('');
    setCourierCost(null);
    if (!canSeeCosts) return;
    let alive = true;
    void fetchOrderProfit(orderId).then((answer) => {
      if (!alive || answer.kind !== 'ready') return;
      const known = ['exact', 'share', 'expected', 'none'].includes(answer.data.courier_kind ?? '');
      setCourierCost(known ? answer.data.courier : null);
    });
    return () => {
      alive = false;
    };
  }, [returnOpen, orderId, canSeeCosts]);

  const handleMarkReturned = async () => {
    if (!order) return;
    const broken = Object.entries(damaged)
      .filter(([, n]) => n > 0)
      .map(([order_item_id, units]) => ({ order_item_id, units }));
    const { error } =
      broken.length > 0
        ? await markReturnedDamaged(order.id, null, broken, paidNum)
        : await adminMarkOrderReturned(order.id, null, paidNum);
    if (error) {
      showToast(error, 'error');
      return;
    }
    setReturnOpen(false);
    setDamaged({});
    showToast(broken.length > 0 ? 'Order marked Returned: damaged items written off, the rest back in stock' : 'Order marked Returned: its goods are back in stock');
    await Promise.all([reload(), refetchProducts()]);
  };

  const openPayEdit = () => {
    if (!order) return;
    setPayEditValue(order.return_delivery_paid > 0 ? String(Math.round(order.return_delivery_paid)) : '');
    setPayEditOpen(true);
  };

  const handleSavePayEdit = async () => {
    if (!order) return;
    const { error } = await setReturnDeliveryPaid(order.id, Number(payEditValue || 0));
    if (error) {
      showToast(error, 'error');
      return;
    }
    setPayEditOpen(false);
    showToast('Saved');
    await reload();
  };

  const handleReopen = async () => {
    if (!order) return;
    const { status: back, error } = await adminReopenOrder(order.id);
    if (error) {
      showToast(error, 'error');
      return;
    }
    setReopenOpen(false);
    showToast(`Order reopened: ${back ? SAVED_STATUS_NAME[back] : 'back'}`);
    await Promise.all([reload(), refetchProducts()]);
  };

  const handleMarkPaid = async () => {
    if (!order) return;
    setIsSavingField('paid');
    const { error } = await adminUpdateOrder(order.id, { payment_status: 'paid' });
    setIsSavingField(null);
    if (error) {
      showToast('Could not update payment status.', 'error');
      return;
    }
    showToast('Marked as paid');
    await reload();
  };

  const handleBookSteadfast = async () => {
    if (!order) return;
    setSteadfastConfirmOpen(false);
    setIsBookingSteadfast(true);
    const result = await bookSteadfastShipment(order.id);
    setIsBookingSteadfast(false);
    if (result.error) {
      showToast(result.error, 'error');
      return;
    }
    showToast('Booked with Steadfast');
    await reload();
    void fetchTracking(order.id).then(setTracking);
  };

  const handleRefreshSteadfastStatus = async () => {
    if (!order) return;
    setIsRefreshingSteadfast(true);
    const [result, answer] = await Promise.all([refreshSteadfastStatus(order.id), fetchTracking(order.id)]);
    if (answer) setTracking(answer);
    setIsRefreshingSteadfast(false);
    if (result.error) {
      showToast(result.error, 'error');
      return;
    }
    if (result.needsAttention) {
      showToast(`Needs your attention — courier status: ${result.courierStatus}`, 'error');
    } else {
      showToast(result.markedDelivered ? 'Marked delivered' : `Courier status: ${result.courierStatus}`);
    }
    await reload();
  };

  const handleDelete = async () => {
    if (!order) return;
    const { results, error } = await adminDeleteOrders([order.id]);
    setDeleteOpen(false);
    const result = results[0];
    if (error || !result?.deleted) {
      showToast(error ?? result?.reason ?? 'Could not delete this order.', 'error');
      return;
    }
    showToast(`Order ${order.order_number} deleted`);
    await refetchProducts();
    onChanged();
    onBack();
  };

  const handleCopyAddress = async () => {
    if (!order) return;
    const ok = await copyToClipboard(addressText(order));
    showToast(ok ? 'Address copied' : 'Could not copy', ok ? 'success' : 'error');
  };

  // Batch 37: the A4 fold-to-label invoice (Print / Download / Share).
  const buildInvoice = useCallback(() => {
    if (!order) throw new Error('The order is not loaded.');
    return invoiceFromOrder(order, payments);
  }, [order, payments]);

  // Batch 30/32: with payments recorded, COD = what is still due (the
  // steadfast function sends exactly this); null = blocked, an unverified
  // bKash payment.
  const summary = order && payments ? summarizePayments(order.total, payments) : null;
  const steadfastCodAmount = order
    ? isWalletMethod(order.payment_method) && order.payment_status !== 'paid' && (summary?.paid ?? 0) <= 0
      ? null
      : codAmountFor(order, summary ? summary.due : null)
    : null;
  const banner = order ? steadfastBanner(order, summary) : null;
  const track = order ? savedTrack(order, { events: tracking?.events, courierStatus: tracking?.courierStatus ?? null }) : null;
  const info = track ? TRACK_STATUS[track.status] : null;
  const latestUpdate = tracking && tracking.events.length > 0 ? tracking.events[tracking.events.length - 1] : null;
  const rider = tracking ? latestRider(tracking.events) : null;
  const due = summary ? summary.due : order?.payment_status === 'paid' ? 0 : (order?.total ?? 0);
  const payLater = order?.collect_mode === 'pay_later';

  // Batch 47: Shop/in person (and hand delivered) orders go by hand — no
  // Steadfast card and no "Book with Steadfast".
  const byCourier = order ? sendsByCourier(order) : true;
  // Batch 74: an old Kaarbar bill: stays Delivered, never booked, never seen
  // by the customer — only edit, payments, profit, print and the note.
  const oldBill = isKaarbarOrder(order);

  // The one main action (orange) for this status.
  let primary: PagePrimaryAction | undefined;
  if (order && canChangeStatus && order.status === 'pending') {
    primary = { label: 'Confirm order', onClick: () => void handleStatusChange('confirmed'), busy: isChangingStatus };
  } else if (order && byCourier && canBook && order.status === 'confirmed' && !order.steadfast_consignment_id && steadfastCodAmount !== null) {
    primary = { label: 'Book with Steadfast', onClick: () => setSteadfastConfirmOpen(true), busy: isBookingSteadfast };
  }

  const canDeleteNow = order ? (isAdmin && openUntil !== null) || (canDeleteEarly && isEarlyStageOrder(order)) : false;

  // Fix 1.38.1: only the actions the database allows for this status.
  // cancel_order() takes Processing and Confirmed orders only.
  const careful: CarefulAction[] = [];
  const addCareful = (action: CarefulAction) => {
    if (!oldBill) careful.push(action);
  };
  if (order && canChangeStatus && order.status === 'confirmed' && !order.steadfast_consignment_id) {
    addCareful({
      key: 'transit',
      title: 'Mark in transit (other courier)',
      explain: 'Only if you sent it without Steadfast.',
      button: 'Mark',
      onOpen: () => setTransitOpen(true),
    });
  }
  if (order && canChangeStatus && order.status === 'shipped') {
    addCareful({
      key: 'deliver',
      title: 'Mark delivered',
      explain: order.steadfast_consignment_id ? "Use only if Steadfast didn't update it." : 'When the customer has the parcel.',
      button: 'Mark',
      onOpen: () => setDeliverOpen(true),
    });
  }
  // Batch 39: a parcel that went out and came back (Steadfast "cancelled"
  // is a return) — its goods go back to stock.
  if (order && canChangeStatus && (order.status === 'shipped' || order.status === 'delivered')) {
    addCareful({
      key: 'return',
      title: 'Mark returned',
      explain: order.steadfast_status?.startsWith('cancelled')
        ? 'Steadfast says it is coming back. Goods go back to stock.'
        : 'The parcel came back to you. Goods go back to stock.',
      button: 'Returned',
      onOpen: () => setReturnOpen(true),
    });
  }
  if (order && canChangeStatus && (order.status === 'pending' || order.status === 'confirmed')) {
    addCareful({
      key: 'cancel',
      title: 'Cancel order',
      explain: order.steadfast_consignment_id ? 'Stock goes back. Booked with Steadfast — cancel there too.' : 'Stock goes back to the shop.',
      button: 'Cancel',
      onOpen: () => setCancelOpen(true),
    });
  }
  // Batch 47 Task 6b: an order in the wrong account (Super Admin only; the
  // database checks it too).
  if (order && isAdmin) {
    addCareful({
      key: 'move',
      title: order.customer_id ? 'Move order to another customer' : 'Add this order to an account',
      explain: order.customer_id
        ? 'For an order in the wrong account. Money, stock and Steadfast stay as they are.'
        : 'It was placed without login. Accounts with the same number are found for you.',
      button: order.customer_id ? 'Move' : 'Add',
      onOpen: () => setMoveOpen(true),
    });
  }
  if (order && (isAdmin || (canDeleteEarly && canDeleteNow))) {
    addCareful({
      key: 'delete',
      title: 'Delete order',
      explain: canDeleteNow
        ? isEarlyStageOrder(order)
          ? 'Removes it for good. Not booked, so no Safety Lock needed.'
          : 'Removes it for good. The Safety Lock is open.'
        : "Booked or sent orders need the Safety Lock ('Allow deleting orders at any stage').",
      button: 'Delete',
      disabled: !canDeleteNow,
      onOpen: () => setDeleteOpen(true),
    });
  }
  const units = order ? orderItemCount(order.items) : 0;
  const paidSoFar = summary?.paid ?? 0;
  const lastCancel = order ? [...order.history].reverse().find((h) => h.new_status === 'cancelled') ?? null : null;

  const totalWarning = order ? screenTotalWarning(order.total, screenTotalFor(order.id), formatTakaBd) : null;

  // Fix 167: what the summary says about money (red only for money owed).
  const payMark = order ? orderPayMark(order, due) : null;
  // Add payment is the one orange button only when nothing else is: the
  // order is delivered and money is still due.
  const addIsMain = order?.status === 'delivered' && due > 0;
  // The Note for the courier: Steadfast gets it when the parcel is booked.
  const courierNoteOpen =
    order !== null && byCourier && order.status !== 'cancelled' && order.status !== 'returned' && order.status !== 'delivered';
  const savedTracking = order?.tracking_number?.trim() ?? '';
  const showTracking =
    order !== null &&
    !oldBill &&
    (!order.steadfast_consignment_id ||
      (savedTracking !== '' && savedTracking !== order.steadfast_consignment_id && savedTracking !== (order.steadfast_tracking_code ?? '')));
  const carefulHint = careful
    .map((a) => CAREFUL_WORD[a.key] ?? a.title)
    .filter((word, i, all) => all.indexOf(word) === i);

  const saveOrderField = async (patch: { tracking_number?: string | null; admin_note?: string | null }, ok: string, fail: string) => {
    if (!order) return false;
    const { error } = await adminUpdateOrder(order.id, patch);
    if (error) {
      showToast(fail, 'error');
      return false;
    }
    showToast(ok);
    await reload();
    return true;
  };

  const saveCourierNote = async (text: string) => {
    if (!order) return false;
    const { error } = await adminEditOrder(order.id, { courier_note: text.trim() });
    if (error) {
      showToast(error, 'error');
      return false;
    }
    showToast('Courier note saved');
    await reload();
    return true;
  };

  const totalsRows = order ? (
    <>
      <div className="n67-money__row">
        <span>Subtotal</span>
        <span>{formatTakaBd(order.subtotal)}</span>
      </div>
      <div className="n67-money__row">
        <span>Delivery</span>
        <span>{formatTakaBd(order.delivery_fee)}</span>
      </div>
      {orderDiscountParts(order).other > 0 && (
        <div className="n67-money__row">
          <span>
            Discount
            {order.discount_reason ? ` (${DISCOUNT_REASON_LABELS[order.discount_reason]})` : order.promo_code ? ` (${order.promo_code})` : ''}
          </span>
          <span>&minus;{formatTakaBd(orderDiscountParts(order).other)}</span>
        </div>
      )}
      {/* Batch 48: the advance-payment discount (bKash / Nagad). */}
      {orderDiscountParts(order).advance > 0 && (
        <div className="n67-money__row" data-testid="admin-advance-discount">
          <span>{advanceLineLabel(order.advance_discount_type, order.advance_discount_value)}</span>
          <span>&minus;{formatTakaBd(orderDiscountParts(order).advance)}</span>
        </div>
      )}
      <div className="n67-money__row n67-money__row--total">
        <span>Total</span>
        <span>{formatTakaBd(order.total)}</span>
      </div>
    </>
  ) : null;

  const finalRow =
    order && order.status !== 'cancelled' && order.status !== 'returned' ? (
      <div
        className={`n67-money__row n67-money__due${order.status === 'delivered' && due > 0 ? ' n67-money__due--red' : ''}`}
        data-testid="courier-collects"
      >
        <span>{order.status === 'delivered' ? 'Still due' : payLater ? 'Courier collects, pays later' : 'Courier collects'}</span>
        <span>{formatTakaBd(payLater && order.status !== 'delivered' ? 0 : due)}</span>
      </div>
    ) : null;

  return (
    <AdminFormPage
      title={orderNumber}
      backLabel="Back to orders"
      onBack={onBack}
      testId="admin-order-page"
      guard={false}
      className="adm-opage n67-opage"
      primary={primary && isStale ? { ...primary, disabled: true } : primary}
      headerExtra={
        canEditOrder && order ? (
          <button type="button" className="sheet-icon-button adm-opage__pen" onClick={openEditPage} disabled={isStale} aria-label="Edit order" data-testid="edit-order">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4 12.5-12.5z" />
            </svg>
          </button>
        ) : null
      }
    >
      {status === 'loading' && (
        <div className="adm-fpage__notice" role="status" aria-label="Loading">
          <span className="spinner spinner--large" aria-hidden="true" />
        </div>
      )}
      {status === 'missing' && <p className="adm-fpage__notice">Order {orderNumber} was not found.</p>}
      {order && track && info && (
        <div className="n67 n67-order" {...(isStale ? { inert: '' } : {})} data-stale={isStale || undefined}>
          {isStale && (
            <span className="swr-updating" role="status" data-testid="order-updating">
              Updating…
            </span>
          )}
          {/* 1. Summary: status, date, total, money and the invoice */}
          <section className="n67-card n67-head" aria-label="Status">
            <div className="n67-head__line">
              <StatusRound status={track.status} size={46} />
              <div>
                <h2 className="n67-head__st" data-testid="order-step-label" data-status={track.status}>
                  {info.admin}
                </h2>
                <p className="n67-head__sub">
                  {formatDhakaDateTime(order.created_at)}
                  {'  '}
                  {oldBill ? (
                    <span className="status-badge status-badge--neutral" data-testid="order-kaarbar-tag">
                      Kaarbar
                    </span>
                  ) : (
                    ORDER_SOURCE_LABELS[order.source]
                  )}
                </p>
              </div>
              <div className="n67-head__sum">
                <b className="n67-head__total">{formatTakaBd(order.total)}</b>
                {payMark && (
                  <span className={`n67-tag${payMark.red ? ' n67-tag--due' : ''}`} data-testid="order-pay-mark">
                    {payMark.text}
                  </span>
                )}
              </div>
            </div>
            {order.status === 'cancelled' && (
              <ReopenCard
                cancelledAt={lastCancel?.changed_at ?? null}
                cancelledBy={lastCancel?.changed_by_username ?? null}
                canReopen={canChangeStatus}
                onReopen={() => setReopenOpen(true)}
              />
            )}
            <OrderInvoiceCard
              orderId={order.id}
              orderNumber={order.order_number}
              build={buildInvoice}
              printIsPrimary={false}
              onPrinted={() => void reload()}
              asLine
            />
          </section>

          {/* Fix 91: only right after admin "New order", in this tab. */}
          {totalWarning && (
            <p className="n67-card form-error" role="alert" data-testid="order-screen-total-warning">
              {totalWarning}
            </p>
          )}

          {banner && order.steadfast_consignment_id && (
            <div className="steadfast-banner" role="status" data-testid="steadfast-banner">
              <AdminIcon name="alert" className="steadfast-banner__icon" />
              <div className="steadfast-banner__body">
                {banner.fields.length > 0 && (
                  <p className="steadfast-banner__text">
                    Steadfast still has the old details: <strong>{banner.fields.join(', ')}</strong>. Update them on Steadfast.
                  </p>
                )}
                {banner.codShouldBe !== null && (
                  <p className="steadfast-banner__text" data-testid="steadfast-banner-cod">
                    COD on Steadfast should now be <strong>{formatTaka(banner.codShouldBe)}</strong>
                    {order.steadfast_cod_amount !== null ? ` (it has ${formatTaka(order.steadfast_cod_amount)})` : ''}.
                  </p>
                )}
                <div className="steadfast-banner__actions">
                  <a
                    className="button button--secondary button--small"
                    href={steadfastParcelUrl(order.steadfast_consignment_id)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open on Steadfast
                    <AdminIcon name="external" className="adm-icon--sm" />
                  </a>
                  <button type="button" className="button button--secondary button--small" onClick={handleSteadfastDone} disabled={isMarkingDone}>
                    {isMarkingDone ? <span className="spinner" aria-hidden="true" /> : 'Done, I updated Steadfast'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {track.note === 'awaiting_confirmation' && <p className="n67-card n67-head__sub">Delivered, waiting for Steadfast to confirm.</p>}

          {oldBill && (
            <p className="n67-card n67-head__sub" data-testid="order-kaarbar-line">
              Old Kaarbar bill
            </p>
          )}

          {order.status === 'returned' && (
            <p className="n67-card adm-rpay__row" data-testid="return-paid-row">
              {order.return_delivery_paid > 0 ? (
                <span>
                  Customer paid delivery charge <b>{formatTakaBd(order.return_delivery_paid)}</b>
                </span>
              ) : (
                <span>Customer paid no delivery charge</span>
              )}
              {canChangeStatus && (
                <button type="button" className="n67-link" onClick={openPayEdit} data-testid="return-paid-edit">
                  Edit
                </button>
              )}
            </p>
          )}

          <div className="n67-cols">
            <div className="n67-col">
              {/* 2. Items */}
              <section className="n67-card n67-c-items" aria-label="Items">
                <ul className="n67-items">
                  {order.items.map((item) => {
                    const lots = itemLots.lots.get(item.id) ?? [];
                    const noPrice = canSeeCosts && noPriceItems.includes(item.id);
                    const noLot = canSeeCosts && lots.length === 0 && itemLots.waiting.has(item.id);
                    return (
                      <li key={item.id} className="n67-item" data-testid="order-item">
                        <span className="n67-item__img">{item.image_url ? <img loading="lazy" src={item.image_url} alt="" width={52} height={52} /> : null}</span>
                        <div>
                          <p className="n67-item__name">{item.product_name}</p>
                          <p className="n67-item__sub">
                            {item.variant_label ? `${item.variant_label}  ` : ''}
                            {soldInUnits(item) ? `${lineQuantityText(item)} at ` : `${item.quantity} × `}
                            {formatTakaBd(item.unit_price)}
                            {soldInUnits(item) ? ` per ${item.sold_unit}` : ''}
                            {item.list_price !== item.unit_price && (
                              <>
                                <s>{formatTakaBd(item.list_price)}</s>
                                {item.unit_price === 0 ? ' Free' : ''}
                                {item.reason ? ` ${DISCOUNT_REASON_LABELS[item.reason]}` : ''}
                              </>
                            )}
                          </p>
                          {item.bundle_name && (
                            <p className="n67-item__sub" data-testid="order-item-bundle">
                              Bundle: {item.bundle_name}
                            </p>
                          )}
                          {(noPrice || (canSeeCosts && lots.length > 0) || noLot) && (
                            <div className="n67-item__tags">
                              {noPrice && (
                                <span className="n67-lot n67-lot--none" data-testid="order-item-no-price">
                                  No buying price yet
                                </span>
                              )}
                              {canSeeCosts && lots.length > 0 && (
                                <span className="n67-item__tags" data-testid="order-item-lot">
                                  {lots.map((l, _i, all) => (
                                    <Link
                                      key={l.lotId}
                                      className="n67-lot"
                                      to={`/admin?tab=inventory&inv=lot&lot=${encodeURIComponent(l.lotId)}`}
                                      state={{ fromList: true }}
                                      data-testid="order-item-lot-link"
                                    >
                                      {all.length === 1 ? `Lot ${l.code}` : `${l.code} x${l.units}`}
                                    </Link>
                                  ))}
                                </span>
                              )}
                              {noLot && (
                                <span className="n67-lot n67-lot--none" data-testid="order-item-no-lot">
                                  No lot yet
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                        <span className="n67-item__price">{formatTakaBd(item.line_total)}</span>
                      </li>
                    );
                  })}
                </ul>
                {/* Fix 164: a confirmed order waiting for other items already
                    took its other goods from lots, so they are still on the
                    shelf but no longer in the shop's stock. */}
                {canSeeCosts &&
                  order.status === 'confirmed' &&
                  itemLots.waiting.size > 0 &&
                  order.items.some((item) => (itemLots.lots.get(item.id)?.length ?? 0) > 0) && (
                    <p className="n67-item__sub" data-testid="order-set-aside">
                      Goods for this order are set aside
                    </p>
                  )}
              </section>

              {/* 6. Notes */}
              <section className="n67-card n67-lines n67-c-notes" aria-label="Notes" data-testid="order-notes">
                {!oldBill && (
                  <NoteToCustomerCard
                    key={`${order.id}:${order.note_to_customer_at ?? ''}`}
                    orderId={order.id}
                    note={order.note_to_customer}
                    noteAt={order.note_to_customer_at}
                    seenAt={order.note_to_customer_seen_at}
                    canEdit={canChangeStatus}
                    onSaved={reload}
                    asLine
                  />
                )}
                {!oldBill && (
                  <NoteLine
                    key={`courier:${order.courier_note ?? ''}`}
                    title="Note for the courier"
                    hint={order.steadfast_consignment_id ? 'Steadfast already has this parcel. Change it there too.' : 'Steadfast gets it when you book'}
                    value={order.courier_note}
                    canEdit={canEditOrder && courierNoteOpen}
                    placeholder="e.g. Call before delivery"
                    inputLabel="Note for the courier"
                    testId="order-courier-note"
                    textTestId="order-courier-note-text"
                    onSave={saveCourierNote}
                  />
                )}
                <NoteLine
                  key={`private:${order.admin_note ?? ''}`}
                  title="Private note"
                  hint="Only staff see this"
                  value={order.admin_note}
                  canEdit={canChangeStatus}
                  multiline
                  placeholder="Private note, customer never sees this"
                  inputLabel="Admin note"
                  testId="order-private-note-line"
                  textTestId="order-private-note-text"
                  inputTestId="order-private-note"
                  onSave={(text) => saveOrderField({ admin_note: text || null }, 'Note saved', 'Could not save the note.')}
                />
                {showTracking && (
                  <NoteLine
                    key={`tracking:${order.tracking_number ?? ''}`}
                    title="Tracking number"
                    value={order.tracking_number}
                    canEdit={canChangeStatus}
                    placeholder="Steadfast consignment ID"
                    inputLabel="Tracking number"
                    testId="order-tracking-line"
                    textTestId="order-tracking-text"
                    onSave={(text) =>
                      saveOrderField({ tracking_number: text || null }, 'Tracking number saved', 'Could not save the tracking number.')
                    }
                  />
                )}
              </section>
            </div>

            <div className="n67-col">
              {/* 3. Money: totals, each payment once, what is still due */}
              {payments && summary ? (
                <OrderPaymentBlock
                  order={order}
                  payments={payments}
                  summary={summary}
                  canRecord={canChangeStatus}
                  isAdmin={isAdmin}
                  onChanged={reload}
                  onConfirmBkash={handleMarkPaid}
                  isConfirmingBkash={isSavingField === 'paid'}
                  layout="n67"
                  totals={totalsRows}
                  finalRow={finalRow}
                  addIsMain={addIsMain}
                />
              ) : (
                <section className="n67-card n67-c-money" aria-label="Payment">
                  <div className="n67-money">
                    {totalsRows}
                    <div className="n67-money__row">
                      <span>{PAYMENT_METHOD_LABELS[order.payment_method]}</span>
                      <span className={`status-badge status-badge--${PAYMENT_STATUS_TONE[order.payment_status]}`}>
                        {PAYMENT_STATUS_LABELS[order.payment_status]}
                      </span>
                    </div>
                    {isWalletMethod(order.payment_method) && order.bkash_trx_id && (
                      <div className="n67-money__row">
                        <span>TrxID</span>
                        <span>{order.bkash_trx_id}</span>
                      </div>
                    )}
                    {isWalletMethod(order.payment_method) && order.bkash_sender && (
                      <div className="n67-money__row">
                        <span>Sender</span>
                        <span>{order.bkash_sender}</span>
                      </div>
                    )}
                    {finalRow}
                  </div>
                  {isWalletMethod(order.payment_method) && canChangeStatus && order.payment_status !== 'paid' && (
                    <div className="n67-two">
                      <button type="button" className="n67-btn n67-btn--line" onClick={handleMarkPaid} disabled={isSavingField === 'paid'}>
                        {isSavingField === 'paid' ? <span className="spinner" aria-hidden="true" /> : 'Mark as paid'}
                      </button>
                    </div>
                  )}
                </section>
              )}

              {/* 5. Profit: closed it says nothing at all (Naeem opens the
                  page in front of customers). It keeps loading while closed,
                  so "No buying price yet" still shows on the items. */}
              {canSeeCosts && (
                <section className="n67-card n67-c-profit">
                  <button
                    type="button"
                    className="n67-peek"
                    aria-expanded={profitOpen}
                    aria-label={profitOpen ? 'Less' : 'More'}
                    onClick={() => setProfitOpen((o) => !o)}
                    data-testid="order-profit-toggle"
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M6 9.5l6 6 6-6" />
                    </svg>
                  </button>
                  <div className="n67-peek__body" hidden={!profitOpen}>
                    <OrderProfitBox
                      orderId={order.id}
                      version={`${order.status}:${order.updated_at}:${courierRow}`}
                      onMissingItems={setNoPriceItems}
                    />
                  </div>
                </section>
              )}

              {/* 7. History and careful actions */}
              <section className="n67-card n67-lines n67-c-more" aria-label="History and updates">
                <div className="n67-line">
                  <button
                    type="button"
                    className="n67-line__head"
                    onClick={() => setHistoryOpen((v) => !v)}
                    aria-expanded={historyOpen}
                    data-testid="history-toggle"
                  >
                    <span>History and updates ({order.history.length + (tracking?.events.length ?? 0)})</span>
                    <span className="n67-line__end">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M6 9.5l6 6 6-6" />
                      </svg>
                    </span>
                  </button>
                  {historyOpen && (
                    <div className="n67-line__body">
                      {order.history.length > 0 && (
                        <ul className="order-admin-detail__history">
                          {[...order.history].reverse().map((row) => (
                            <li key={row.id}>
                              {row.old_status && row.old_status !== row.new_status
                                ? `${SAVED_STATUS_NAME[row.old_status]} → ${SAVED_STATUS_NAME[row.new_status]}`
                                : SAVED_STATUS_NAME[row.new_status]}
                              {'  '}
                              {formatDhakaDateTime(row.changed_at)}
                              {row.changed_by_username && <span className="order-admin-detail__history-by"> by {row.changed_by_username}</span>}
                              {row.note && <span className="order-admin-detail__history-note">{orderHistoryNote(row.note)}</span>}
                            </li>
                          ))}
                        </ul>
                      )}
                      {tracking && (
                        <>
                          <h3 className="adm-ocard__subtitle">Steadfast updates</h3>
                          <CourierTimeline events={tracking.events} />
                        </>
                      )}
                    </div>
                  )}
                </div>
                {careful.length > 0 && (
                  <div className="n67-line">
                    <button
                      type="button"
                      className="n67-line__head"
                      onClick={() => setCarefulOpen((v) => !v)}
                      aria-expanded={carefulOpen}
                      data-testid="careful-toggle"
                    >
                      <span>
                        Careful actions
                        <small>{sentenceList(carefulHint)}</small>
                      </span>
                      <span className="n67-line__end">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M6 9.5l6 6 6-6" />
                        </svg>
                      </span>
                    </button>
                    {carefulOpen && (
                      <div className="n67-line__body">
                        <CarefulActionsCard actions={careful} bare />
                      </div>
                    )}
                  </div>
                )}
              </section>
            </div>

            <div className="n67-col n67-col--c">
              {/* 2. Customer, with the courier history */}
              <section className="n67-card n67-c-cust" aria-label="Customer">
                <div className="n67-cust__top">
                  <h2 className="n67-cust__name">{order.customer_name}</h2>
                  {canViewCustomers && (
                    <button type="button" className="n67-link" onClick={() => void openProfile()}>
                      Profile
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M9.5 6l6 6-6 6" />
                      </svg>
                    </button>
                  )}
                </div>
                <div className="n67-cust__addr">
                  <p>
                    {order.customer_phone}
                    {/* Batch 74: an old Kaarbar bill often has no address. */}
                    {[order.address_line, order.thana, order.district, order.division].some((part) => part.trim() !== '') && (
                      <>
                        <br />
                        <span data-testid="order-address">
                          {[order.address_line, order.thana, order.district, order.division].filter((part) => part.trim() !== '').join(', ')}
                        </span>
                      </>
                    )}
                  </p>
                  <button type="button" className="n67-copy" onClick={handleCopyAddress} aria-label="Copy address" title="Copy address">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <rect x="9" y="9" width="11" height="11" rx="2" />
                      <path d="M5 15V5.5A1.5 1.5 0 0 1 6.5 4H15" />
                    </svg>
                  </button>
                </div>
                {order.customer_note && (
                  <p className="n67-cust__note" data-testid="order-customer-note">
                    {order.customer_note}
                  </p>
                )}
                <div className="n67-two">
                  <a className="n67-btn" href={telHref(order.customer_phone) ?? undefined}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M5 4h4l1.7 4.3-2.3 1.7a12 12 0 0 0 5.6 5.6l1.7-2.3L20 15v4a1.5 1.5 0 0 1-1.6 1.5A15.5 15.5 0 0 1 3.5 5.6 1.5 1.5 0 0 1 5 4z" />
                    </svg>
                    Call
                  </a>
                  <a className="n67-btn" href={whatsAppChatUrl(whatsAppPhone ?? order.customer_phone) ?? undefined} target="_blank" rel="noopener noreferrer">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M4 20l1.3-4A8 8 0 1 1 8.3 18.9z" />
                    </svg>
                    WhatsApp
                  </a>
                </div>
                {!oldBill && <FraudCheckCard phone={order.customer_phone} inCustomer />}
              </section>

              {/* 4. Steadfast */}
              {byCourier && (order.steadfast_consignment_id || order.status === 'confirmed') && (
                <section className="n67-card n67-c-sf" aria-label="Steadfast" data-testid="steadfast-card">
                  <div className="n67-sf__top">
                    <img src={steadfastLogo} alt="" width={44} height={44} />
                    <div>
                      <h2>Steadfast</h2>
                      {order.steadfast_consignment_id && (
                        <small>
                          ID <span className="adm-ocard__mono">{order.steadfast_consignment_id}</span>
                        </small>
                      )}
                      {order.steadfast_tracking_code && (
                        <small>
                          Tracking code <span className="adm-ocard__mono">{order.steadfast_tracking_code}</span>
                        </small>
                      )}
                    </div>
                  </div>
                  {order.steadfast_consignment_id ? (
                    <>
                      {latestUpdate && (
                        <p className="n67-sf__p" data-testid="admin-latest-update">
                          {translateCourierText(latestUpdate.text).friendly ?? latestUpdate.text}
                          {latestUpdate.at && <small>{formatDhakaDateTime(latestUpdate.at)}</small>}
                        </p>
                      )}
                      {order.steadfast_status && (
                        <p className="n67-sf__p">
                          <small>
                            Courier status: {order.steadfast_status}
                            {steadfastNeedsAttention(order.steadfast_status) && (
                              <span className="track-pill track-pill--red adm-ocard__inline-pill">Needs attention</span>
                            )}
                          </small>
                        </p>
                      )}
                      {rider && (
                        <p className="n67-sf__p">
                          Rider: {rider.name}
                          <small>{rider.phone}</small>
                        </p>
                      )}
                      {canSeeCosts && payoutInfo?.kind === 'ready' && (
                        payoutInfo.data ? (
                          <p className="n67-sf__p adm-payouts__paid" data-testid="order-steadfast-paid">
                            <small>
                              {toPaisa(payoutInfo.data.net_received) + inPayoutKept > 0 ? (
                                <>
                                  Steadfast paid{' '}
                                  <b title={takaExact(toPaisa(payoutInfo.data.net_received))}>{takaWhole(toPaisa(payoutInfo.data.net_received))}</b>
                                  {payoutInfo.data.paid_at ? ` on ${shortDhakaDate(payoutInfo.data.paid_at)}` : ''} (fees{' '}
                                  <span title={takaExact(inPayoutKept)}>{takaWhole(inPayoutKept)}</span>)
                                </>
                              ) : (
                                // Batch 46: prepaid or returned: nothing collected,
                                // Steadfast only kept its charge (never "paid −৳61").
                                <>
                                  Steadfast collected nothing and kept{' '}
                                  <b title={takaExact(inPayoutKept)}>{takaWhole(inPayoutKept)}</b> in fees
                                  {payoutInfo.data.paid_at ? ` on ${shortDhakaDate(payoutInfo.data.paid_at)}` : ''}
                                </>
                              )}
                              {paidSeparately > 0 && (
                                <>
                                  {'. '}Delivery bill <span title={takaExact(paidSeparately)}>{takaWhole(paidSeparately)}</span> paid outside this payout
                                </>
                              )}
                              {paidSeparatelyOwed > 0 && (
                                <span className="adm-payout-owed" data-testid="order-bill-owed">
                                  {'. '}
                                  <span className="inv-bad">Not taken from any account yet</span>{' '}
                                  <button type="button" className="n67-link" onClick={() => setRecordingBill(true)} data-testid="order-bill-record">
                                    Record payment
                                  </button>
                                </span>
                              )}
                              {billLine?.kind === 'paid' && <span data-testid="order-bill-paid">{`. ${billLine.text}`}</span>}
                              {payoutInfo.data.payout_id && (
                                <>
                                  {'  '}
                                  <button
                                    type="button"
                                    className="n67-link"
                                    onClick={() => navigate(adminPath.payout(payoutInfo.data?.payout_id ?? ''), { state: { fromList: true } })}
                                  >
                                    Payout{payoutInfo.data.payment_id ? ` #${payoutInfo.data.payment_id}` : ''}
                                  </button>
                                </>
                              )}
                            </small>
                          </p>
                        ) : (
                          <p className="n67-sf__p adm-payouts__paid--none" data-testid="order-steadfast-paid">
                            <small>Steadfast: not paid yet</small>
                          </p>
                        )
                      )}
                      <div className="n67-two">
                        <a
                          href={steadfastTrackingUrl(order.steadfast_tracking_link)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="n67-btn"
                          title={hasOwnTrackingLink(order.steadfast_tracking_link) ? 'Track on Steadfast' : 'Track on Steadfast (enter the tracking code there)'}
                          data-testid="steadfast-track"
                        >
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
                          </svg>
                          Track
                        </a>
                        {order.status === 'shipped' && (canBook || canChangeStatus) && (
                          <button
                            type="button"
                            className="n67-btn"
                            onClick={handleRefreshSteadfastStatus}
                            disabled={isRefreshingSteadfast}
                            data-testid="steadfast-check-status"
                          >
                            {isRefreshingSteadfast ? (
                              <span className="spinner" aria-hidden="true" />
                            ) : (
                              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M20 11a8 8 0 1 0-.8 5" />
                                <path d="M20 5v6h-6" />
                              </svg>
                            )}
                            Check status
                          </button>
                        )}
                      </div>
                    </>
                  ) : !canBook ? (
                    <p className="n67-sf__p">Not booked on Steadfast yet.</p>
                  ) : steadfastCodAmount === null ? (
                    <p className="n67-sf__p">
                      This {isWalletMethod(order.payment_method) ? WALLET_NAMES[order.payment_method] : 'bKash'} payment has not been verified yet. Mark it as paid
                      before booking with Steadfast.
                    </p>
                  ) : (
                    <p className="n67-sf__p">Not booked yet. Courier will collect {formatTakaBd(steadfastCodAmount)}.</p>
                  )}
                </section>
              )}
            </div>
          </div>
        </div>
      )}

      {order && (
        <DeleteOrdersDialog isOpen={deleteOpen} orders={[order]} onConfirm={handleDelete} onClose={() => setDeleteOpen(false)} />
      )}

      {orderId && (
        <CourierBillSheet
          isOpen={recordingBill}
          orderId={orderId}
          amount={paidSeparatelyOwed}
          onClose={() => setRecordingBill(false)}
          onSaved={() => {
            setRecordingBill(false);
            setBillTick((n) => n + 1);
          }}
        />
      )}
      {order && isAdmin && (
        <MoveOrderSheet
          isOpen={moveOpen}
          orderId={order.id}
          orderNumber={order.order_number}
          currentOwnerId={order.customer_id}
          phone={order.customer_phone}
          onClose={() => setMoveOpen(false)}
          onMoved={async (to) => {
            setMoveOpen(false);
            showToast(`${order.order_number} moved to ${to}`);
            await reload();
          }}
        />
      )}

      {order && (
        <>
          <ConfirmSheet
            isOpen={cancelOpen}
            title={`Cancel ${order.order_number}?`}
            warning={
              order.steadfast_consignment_id
                ? `This parcel is booked with Steadfast (${order.steadfast_consignment_id}). Cancelling here does not cancel it at Steadfast.`
                : null
            }
            typeToConfirm={orderDigits(order.order_number)}
            keepLabel="Keep order"
            confirmLabel="Cancel order"
            danger
            onConfirm={handleCancel}
            onClose={() => setCancelOpen(false)}
          >
            <p className="adm-csheet__text" data-testid="cancel-effects">
              {`${units} item${units === 1 ? '' : 's'} go${units === 1 ? 'es' : ''} back to stock.`}
              {due > 0 && ` The customer's due of ${formatTakaBd(due)} is removed.`}
              {paidSoFar > 0 && ` Payments already recorded (${formatTakaBd(paidSoFar)}) stay on the order — refund them separately if needed.`}
              {' '}You can reopen it later.
            </p>
          </ConfirmSheet>

          <ConfirmSheet
            isOpen={deliverOpen}
            title={`Mark ${order.order_number} delivered?`}
            keepLabel="Keep"
            confirmLabel="Mark delivered"
            onConfirm={handleMarkDelivered}
            onClose={() => setDeliverOpen(false)}
          >
            <p className="adm-csheet__text">
              {order.steadfast_consignment_id
                ? "Use this only if Steadfast hasn't updated the parcel itself."
                : 'The order moves to Delivered.'}
            </p>
          </ConfirmSheet>

          <ConfirmSheet
            isOpen={transitOpen}
            title={`Mark ${order.order_number} in transit?`}
            keepLabel="Keep"
            confirmLabel="Mark in transit"
            onConfirm={handleMarkInTransit}
            onClose={() => setTransitOpen(false)}
          >
            <p className="adm-csheet__text">Only if you sent this parcel with another courier (not Steadfast).</p>
          </ConfirmSheet>

          <ConfirmSheet
            isOpen={returnOpen}
            title={`Mark ${order.order_number} returned?`}
            warning={
              order.steadfast_consignment_id && !order.steadfast_status?.startsWith('cancelled')
                ? `Steadfast does not say this parcel is coming back (status: ${order.steadfast_status ?? 'not known'}). Mark it only if you have it back.`
                : null
            }
            typeToConfirm={orderDigits(order.order_number)}
            keepLabel="Keep"
            confirmLabel="Mark returned"
            danger
            onConfirm={handleMarkReturned}
            onClose={() => setReturnOpen(false)}
          >
            <p className="adm-csheet__text" data-testid="return-effects">
              {`${units} item${units === 1 ? '' : 's'} go${units === 1 ? 'es' : ''} back to stock.`} The order counts no sale.
            </p>
            <label className="adm-rpay" htmlFor={`rpay-${order.id}`}>
              <span className="adm-rpay__label">Customer paid delivery charge</span>
              <span className="adm-rpay__box">
                <span className="adm-rpay__cur" aria-hidden="true">
                  ৳
                </span>
                <input
                  id={`rpay-${order.id}`}
                  className="adm-rpay__input"
                  type="text"
                  inputMode="numeric"
                  value={returnPaid}
                  onChange={(e) => setReturnPaid(cleanTakaInput(e.target.value))}
                  placeholder="0"
                  data-testid="return-delivery-paid"
                />
              </span>
              <span className="adm-rpay__hint">Leave empty if the customer paid nothing.</span>
            </label>
            {courierCost !== null && (
              <div className="adm-rpay__math" data-testid="return-loss">
                <div className="adm-rpay__line">
                  <span>Courier charge</span>
                  <b>{formatTakaBd(courierCost)}</b>
                </div>
                <div className="adm-rpay__line">
                  <span>Customer paid</span>
                  <b>−{formatTakaBd(paidNum)}</b>
                </div>
                <div className="adm-rpay__line adm-rpay__line--total">
                  <span>{returnLoss(courierCost, paidNum).kind === 'loss' ? 'Loss on this return' : 'Gain on this return'}</span>
                  <b>{formatTakaBd(returnLoss(courierCost, paidNum).amount)}</b>
                </div>
              </div>
            )}
            {canMarkDamaged && (
              <div className="money-damaged" data-testid="return-damaged">
                {order.items.map((item) => (
                  <div key={item.id} className="money-damaged__row">
                    <label className="inv-check">
                      <input
                        type="checkbox"
                        checked={(damaged[item.id] ?? 0) > 0}
                        onChange={(e) => setDamaged((prev) => ({ ...prev, [item.id]: e.target.checked ? item.quantity : 0 }))}
                        data-testid="return-damaged-tick"
                      />{' '}
                      {item.product_name}
                      {item.variant_label ? ` (${item.variant_label})` : ''}: Damaged — do not put back in stock
                    </label>
                    {(damaged[item.id] ?? 0) > 0 && item.quantity > 1 && (
                      <label className="form-field">
                        <span className="form-label">How many damaged (of {item.quantity})</span>
                        <input
                          className="form-input"
                          inputMode="numeric"
                          value={String(damaged[item.id])}
                          onChange={(e) => {
                            const n = Math.max(0, Math.min(item.quantity, Math.floor(Number(e.target.value) || 0)));
                            setDamaged((prev) => ({ ...prev, [item.id]: n }));
                          }}
                          aria-label={`Damaged units of ${item.product_name}`}
                        />
                      </label>
                    )}
                  </div>
                ))}
                <p className="inv-muted">Ticked units are written off as damaged (a loss at their cost) instead of going back to stock.</p>
              </div>
            )}
          </ConfirmSheet>

          <ConfirmSheet
            isOpen={payEditOpen}
            title="Customer paid delivery charge"
            keepLabel="Cancel"
            confirmLabel="Save"
            onConfirm={handleSavePayEdit}
            onClose={() => setPayEditOpen(false)}
          >
            <label className="adm-rpay" htmlFor={`rpay-edit-${order.id}`}>
              <span className="adm-rpay__label">Amount</span>
              <span className="adm-rpay__box">
                <span className="adm-rpay__cur" aria-hidden="true">
                  ৳
                </span>
                <input
                  id={`rpay-edit-${order.id}`}
                  className="adm-rpay__input"
                  type="text"
                  inputMode="numeric"
                  value={payEditValue}
                  onChange={(e) => setPayEditValue(cleanTakaInput(e.target.value))}
                  placeholder="0"
                  data-testid="return-delivery-paid-edit"
                />
              </span>
              <span className="adm-rpay__hint">Leave empty if the customer paid nothing.</span>
            </label>
          </ConfirmSheet>

          <ConfirmSheet
            isOpen={reopenOpen}
            title={`Reopen ${order.order_number}?`}
            keepLabel="Keep cancelled"
            confirmLabel="Reopen order"
            onConfirm={handleReopen}
            onClose={() => setReopenOpen(false)}
          >
            <p className="adm-csheet__text" data-testid="reopen-effects">
              It goes back to {lastCancel?.old_status ? SAVED_STATUS_NAME[lastCancel.old_status] : 'Processing'} and takes{' '}
              {units} item{units === 1 ? '' : 's'} from stock again, like a new order. If any item is short, nothing changes.
            </p>
          </ConfirmSheet>
        </>
      )}

      <ConfirmDialog
        isOpen={steadfastConfirmOpen}
        title="Book with Steadfast?"
        message={
          order
            ? `${order.customer_name} · ${order.customer_phone} · ${order.address_line}, ${order.thana}, ${order.district} · COD amount: ${formatTaka(steadfastCodAmount ?? 0)}${
                order.collect_mode === 'pay_later' ? ` · Courier will collect ${formatTaka(0)} — customer pays later` : ''
              }`
            : ''
        }
        confirmLabel="Book parcel"
        cancelLabel="Cancel"
        onConfirm={handleBookSteadfast}
        onClose={() => setSteadfastConfirmOpen(false)}
      />
    </AdminFormPage>
  );
}
