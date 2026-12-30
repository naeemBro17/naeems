// "New order" — Admin -> Orders (Batch 22). Most of Naeem's real
// orders arrive over Facebook/WhatsApp, not the website, so he types them in
// here himself: pick where it came from, find or type the customer, add
// items (with an optional cut price or "Free" and a reason), set delivery and
// payment, and save. Saved through admin_create_order() (migration-028) —
// every price/stock check happens in the database, never trusted from this
// form; this component only shapes the input and shows a live preview.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { useLiveCampaigns } from '../../contexts/CampaignContext';
import { freeDeliveryRule, qualifiesForFreeDelivery } from '../../lib/freeDelivery';
import '../../styles/batch78-admin.css';
import { MoneyInput } from '../shared/MoneyInput';
import { ConfirmDialog } from '../shared/ConfirmDialog';
import { productSearchGroups, searchProductGroups, type SellableOption, type SellableProduct } from '../../lib/manualOrderSearch';
import { BottleIcon, ProductResults } from './ManualOptionPicker';
import { Toggle } from './edit-sheets/SheetChrome';
import { type AddressFieldErrors } from '../checkout/AddressFormFields';
import { CustomerDetailsFields } from './CustomerDetailsFields';
import { useProducts } from '../../contexts/ProductContext';
import { useToast } from '../../hooks/useToast';
import { formatTaka } from '../../lib/format';
import { zoneForAddress } from '../../lib/deliveryZones';
import { adminCreateOrder, findCustomerMatches, type ManualOrderItemInput } from '../../lib/orders';
import { rememberScreenTotal } from '../../lib/screenTotalCheck';
import { fetchPackUnits, packKey, type PackUnit } from '../../lib/inventory/api';
import { PackStockLine, useStockUnitsMap } from './PackStockLine';
import type { StockUnitWord } from '../../lib/inventory/types';
import { useAuth } from '../../contexts/AuthContext';
import { belowCostText, type BelowCostInput } from '../../lib/smart/belowCost';
import { useBelowCost } from '../../lib/smart/useBelowCost';
import '../../styles/adminSmart.css';
import {
  MANUAL_ORDER_SOURCES,
  DISCOUNT_REASONS,
  computeManualOrderTotals,
  isHandOverSource,
  lineNeedsReason,
  type StockWarning,
} from '../../lib/manualOrders';
import { findCustomers, linkOrderCustomer, type CustomerSearchResult } from '../../lib/customers';
import { looksLikePhone } from '../../lib/phone';
import { FraudCheckCard } from './FraudCheckCard';
import { SmartPasteCard, placeFor, type SmartPastePatch } from './SmartPasteCard';
import { useListKeyboard } from './useListKeyboard';
import { useLeaveGuard } from './LeaveGuard';
import { adminEditOrder } from '../../lib/orderEdit';
import { clearDraft, loadDraft, restorableLines, restoredNote, saveDraft, type DraftLine, type NewOrderDraftData } from '../../lib/newOrderDraft';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { usePersistedState } from '../../hooks/useRememberPlace';
import { SearchSheet } from './newOrder/SearchSheet';
import '../../styles/fix95-lot.css';
import '../../styles/fix96-admin.css';
import '../../styles/fix166.css';
import { AdminIcon } from './ui/AdminIcon';
import type { ParsedOrderMessage, ThanaOption } from '../../lib/smartPaste';
import { bdPhoneKey } from '../../lib/phone';
import { isTestCustomer, isTestViewer } from '../../lib/testData';
import type { DeliveryAddress } from '../../features/checkout/types';
import { PaymentSection, PaymentSummaryRows } from './PaymentSection';
import { customerInitials, itemsWord } from '../../lib/newOrderLook';
import { legacyPaymentMethod, planPayment, type CollectMode } from '../../lib/paymentPlan';
import { isCollectModeReady } from '../../lib/orders';
import type { PaymentMethodId } from '../../lib/payments';
import { applyStoreWalletToOrder, fetchCustomerStoreWalletBalance } from '../../lib/storeWallet';
import type { DiscountReason, OrderSource } from '../../types';
import { dhakaToday } from '../../lib/inventory/api';
import { orderDateProblem, ownerUseSummary, saveOwnerUse, useOwnerUseAccess, type OwnerUseItem } from '../../lib/ownerUse';
import {
  OrderDateField,
  OrderModeSwitch,
  OwnerUseHistorySheet,
  ownerUseLineProblem,
  useOwnerUseQuote,
  useQuoteTotal,
  type OrderMode,
} from './OwnerUseParts';

interface NewOrderFormProps {
  /** The page's Create order button submits this form by id. */
  formId: string;
  /** Tells the page whether its Create order button can be pressed (and,
   *  Batch 63, the item count and total for the phone's bottom bar). */
  onState: (state: NewOrderFormState) => void;
  /** Called with the new order's id once saved — the page opens its detail
   *  immediately so Naeem lands right on the invoice/Steadfast button. */
  onCreated: (orderId: string) => void | Promise<void>;
  /** Fix 74.1: opened with a customer's New order button — that customer
   *  is picked at once and their delivery number goes in the phone field. */
  pickCustomer?: NewOrderPick | null;
  /** Fix 96: "Discard draft" — the page opens a fresh, empty form. */
  onReset?: () => void;
}

export interface NewOrderPick {
  key: string;
  /** What to search for (their main number, else their name). */
  query: string;
  /** The number picked for delivery (null = theirs as saved). */
  deliveryPhone: string | null;
  /** The name on their customer page (null = as the search has it). */
  name: string | null;
}

export interface NewOrderFormState {
  canSave: boolean;
  isSaving: boolean;
  itemCount: number;
  total: number;
  /** Fix 72.9: "Taken for myself" is chosen (total = the cost). */
  ownerUse: boolean;
}

type DeliveryZoneChoice = 'inside_dhaka' | 'outside_dhaka' | 'hand_delivered';

interface OrderLine {
  key: string;
  productId: string;
  variantId: string | null;
  productName: string;
  variantLabel: string | null;
  imageUrl: string | null;
  /** Batch 63: the small photo on the line (the full one only when the
   *  product has no small copy yet, as before). */
  thumbUrl: string | null;
  listPrice: number;
  soldPrice: number;
  soldPriceInput: string;
  quantity: number;
  reason: DiscountReason | null;
  reasonNote: string;
  stockQuantity: number | null;
  /** Batch 39: units in one pack, and the pack's own list price. */
  packSize: number;
  stockUnit: StockUnitWord;
  packListPrice: number;
  /** Sold in loose units (quantity = units, prices per unit), or null = packs. */
  soldUnit: StockUnitWord | null;
}


function emptyForm(): DeliveryAddress {
  return { fullName: '', phone: '', division: '', district: '', thana: '', fullAddress: '' };
}

const emptyErrors: AddressFieldErrors = {};

/**
 * Batch 63: a floating result list closes on Escape or a tap outside its
 * search box and list; typing in the box or tapping into it opens it again.
 */
function useFloatingList(ref: RefObject<HTMLElement | null>): {
  open: boolean;
  show: () => void;
  onKeyDown: (event: ReactKeyboardEvent) => void;
} {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && ref.current && !ref.current.contains(target)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open, ref]);
  return {
    open,
    show: () => setOpen(true),
    onKeyDown: (event) => {
      if (event.key === 'Escape' && open) {
        event.preventDefault();
        setOpen(false);
      }
    },
  };
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

/**
 * Batch 32 Part 3: the form of the New order page (/admin/orders/new) —
 * the Batch 22 sheet's form, unchanged inside; the page around it has the
 * Back button and the Create order button.
 */
export function NewOrderForm({ formId, onState, onCreated, pickCustomer = null, onReset }: NewOrderFormProps) {
  // Batch 24: custom prices, "Free" and order discounts are money changes —
  // Super Admin only. A moderator's manual order is always at the real
  // price (admin_create_order() refuses anything else from them).
  const { isAdmin, staff, can, session } = useAuth();
  const { markDirty, markClean, setOnDiscard } = useLeaveGuard();
  const canSeeCost = can('view_profit_costs');
  const hideTestCustomers = !isTestViewer(staff);
  const { products, adminVariantsFor, settings, refetch: refetchProducts } = useProducts();
  const { showToast } = useToast();

  const [source, setSource] = useState<OrderSource | null>(null);
  const [address, setAddress] = useState<DeliveryAddress>(emptyForm);
  // Batch 30 Part 4: the Customer field. Picking a registered customer
  // links the order to them in admin only (admin_link_order_customer) —
  // never through customer_id, so it never shows in their own My Orders.
  const [customerQuery, setCustomerQuery] = useState('');
  const [customerResults, setCustomerResults] = useState<CustomerSearchResult[]>([]);
  const [customerSearchReady, setCustomerSearchReady] = useState(true);
  const [pickedCustomer, setPickedCustomer] = useState<CustomerSearchResult | 'new' | null>(null);
  const [matches, setMatches] = useState<{
    fromProfile: Awaited<ReturnType<typeof findCustomerMatches>>['fromProfile'];
    fromOrder: Awaited<ReturnType<typeof findCustomerMatches>>['fromOrder'];
  } | null>(null);
  const [lookedUpPhone, setLookedUpPhone] = useState('');

  // Batch 32 Part 4: the same customer form as Add customer.
  const [altPhone, setAltPhone] = useState('');
  const [query, setQuery] = useState('');
  const [lines, setLines] = useState<OrderLine[]>([]);
  // Batch 43 Part 3: "Below cost" under a line whose price is under the
  // landed cost of the lot that sells next. It never blocks saving.
  const belowInputs = useMemo<BelowCostInput[]>(
    () =>
      lines.map((l) => ({
        key: l.key,
        product_id: l.productId,
        variant_id: l.variantId,
        sold_unit: l.soldUnit,
        price: l.soldPrice,
        quantity: l.quantity,
      })),
    [lines]
  );
  const belowCost = useBelowCost(belowInputs, true);

  const [zone, setZone] = useState<DeliveryZoneChoice>('inside_dhaka');
  const [feeInput, setFeeInput] = useState(() => settings.delivery_fee_inside_dhaka || '70');
  const [zoneTouched, setZoneTouched] = useState(false);
  /** Batch 78: Naeem typed the delivery fee himself (free delivery then
   *  never changes it). */
  const [feeTyped, setFeeTyped] = useState(false);

  const [orderDiscountInput, setOrderDiscountInput] = useState('0');
  const [discountReason, setDiscountReason] = useState<DiscountReason | null>(null);
  const [discountNote, setDiscountNote] = useState('');

  // Batch 32 Part 1: Paid now, then what happens to the rest.
  const [paidNowInput, setPaidNowInput] = useState('');
  const [paidMethod, setPaidMethod] = useState<PaymentMethodId | null>(null);
  const [paidTrxId, setPaidTrxId] = useState('');
  const [collectMode, setCollectMode] = useState<CollectMode>('cod');
  const [payLaterReady, setPayLaterReady] = useState(true);
  const [markDelivered, setMarkDelivered] = useState(false);
  const [adminNote, setAdminNote] = useState('');
  // Fix 167: goes to Steadfast when the parcel is booked.
  const [courierNote, setCourierNote] = useState('');

  // Batch 36 Part 3: Smart paste — what it filled, which fields were
  // guesses (orange outline), the form before it (Undo fill) and a saved
  // customer with the same phone.
  const [smart, setSmart] = useState<ParsedOrderMessage | null>(null);
  const [guesses, setGuesses] = useState<{ name: boolean; address: boolean; thana: boolean }>({ name: false, address: false, thana: false });
  const [beforeFill, setBeforeFill] = useState<{
    address: DeliveryAddress;
    altPhone: string;
    pickedCustomer: CustomerSearchResult | 'new' | null;
    customerQuery: string;
  } | null>(null);
  const [savedMatch, setSavedMatch] = useState<CustomerSearchResult | null>(null);

  const [isSaving, setIsSaving] = useState(false);
  const [pendingWarnings, setPendingWarnings] = useState<StockWarning[] | null>(null);

  // Fix 72.9: the order date (Super Admin) and "Taken for myself" (the
  // Super Admin, or "Taken for myself" in Team). Both hidden until
  // migration-067 is run.
  const ownerAccess = useOwnerUseAccess(session?.user.id ?? null);
  const canOwnerUse = ownerAccess?.ready === true && ownerAccess.canUse;
  const showOrderDate = ownerAccess?.ready === true && isAdmin;
  // Fix 96: "For a customer" / "Taken for myself" is remembered in this tab.
  const [mode, setMode] = usePersistedState<OrderMode>('newOrder.mode', 'customer');
  const ownerMode = canOwnerUse && mode === 'owner';
  const [orderDate, setOrderDate] = useState(dhakaToday);
  const [dateError, setDateError] = useState<string | null>(null);
  const [ownerNote, setOwnerNote] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);

  // Batch 39: stock unit and pack size (staff only). A product with a pack
  // size above 1 can be sold in whole packs or in loose units.
  const [packs, setPacks] = useState<Map<string, PackUnit>>(new Map());
  const [packsLoaded, setPacksLoaded] = useState(false);
  useEffect(() => {
    let alive = true;
    void fetchPackUnits().then((map) => {
      if (!alive) return;
      setPacks(map);
      setPacksLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, []);
  const inventoryOn = settings.inventory_mode === 'true';
  // Batch 62: units in lots for the "Stock: 1 bottle (473 ml)" line.
  const stockUnits = useStockUnitsMap();

  // A fresh form every time the page opens — a manual order is a one-shot
  // entry, not a draft worth remembering between sessions.
  useEffect(() => {
    // Is the Batch 30 customer search there yet? (Before migration-033 the
    // old phone lookup below takes over.)
    void findCustomers('').then((rows) => setCustomerSearchReady(rows !== null));
    void isCollectModeReady().then(setPayLaterReady);
  }, []);

  // The delivery fee follows the shop setting (it may arrive after the page
  // opens) until a zone is picked by hand.
  useEffect(() => {
    if (zoneTouched) return;
    setFeeInput(
      (zone === 'inside_dhaka' ? settings.delivery_fee_inside_dhaka : settings.delivery_fee_outside_dhaka) || '70'
    );
    // zone is read, not watched: picking a zone sets the fee itself.
  }, [settings.delivery_fee_inside_dhaka, settings.delivery_fee_outside_dhaka, zoneTouched]);

  // Customer search: phone (any prefix or spacing) or name.
  useEffect(() => {
    const term = customerQuery.trim();
    if (pickedCustomer !== null || term.length < 2) {
      setCustomerResults([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void findCustomers(term).then((rows) => {
        if (cancelled) return;
        setCustomerSearchReady(rows !== null);
        setCustomerResults(rows ?? []);
      });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [customerQuery, pickedCustomer]);

  // Phone lookup (before migration-033 only) — offers to fill in details
  // from a past order or an existing account, never applies anything
  // automatically. See findCustomerMatches's own header comment.
  useEffect(() => {
    const digits = address.phone.replace(/\D/g, '');
    if (customerSearchReady || digits.length < 10 || address.phone === lookedUpPhone) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void findCustomerMatches(address.phone).then((result) => {
        if (cancelled) return;
        setLookedUpPhone(address.phone);
        const hasMatch = result.fromProfile || result.fromOrder;
        setMatches(hasMatch ? result : null);
      });
    }, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [address.phone, lookedUpPhone, customerSearchReady]);

  // Batch 45 Part 4: each product once in the search. A product with
  // options opens a picker (its own size first, then each option with its
  // own price and stock).
  // Batch 66: sale prices (live campaigns) are the list prices offered.
  const liveCampaigns = useLiveCampaigns();
  // Batch 78: a live campaign's free delivery (the shop's rule: the products
  // total before the order discount, at or above the amount). Delivery is
  // set to 0 by itself; he can still type another amount.
  const freeRule = freeDeliveryRule(liveCampaigns);
  const linesTotal = lines.reduce((sum, l) => sum + Math.max(0, l.soldPrice) * Math.max(0, l.quantity), 0);
  const freeDeliveryOn = qualifiesForFreeDelivery(linesTotal, freeRule);
  const zoneFee = (z: DeliveryZoneChoice): string =>
    freeDeliveryOn ? '0' : z === 'inside_dhaka' ? settings.delivery_fee_inside_dhaka : settings.delivery_fee_outside_dhaka;
  const freeSeenRef = useRef(freeDeliveryOn);
  useEffect(() => {
    if (freeSeenRef.current === freeDeliveryOn) return;
    freeSeenRef.current = freeDeliveryOn;
    if (feeTyped || zone === 'hand_delivered') return;
    setFeeInput(freeDeliveryOn ? '0' : zone === 'inside_dhaka' ? settings.delivery_fee_inside_dhaka : settings.delivery_fee_outside_dhaka);
    // Only a change of free / not free moves the fee; zone and settings are read.
  }, [freeDeliveryOn, feeTyped]);
  const sellableProducts = useMemo<SellableProduct[]>(
    () => productSearchGroups(products, adminVariantsFor),
    [products, adminVariantsFor, liveCampaigns]
  );
  const searchResults = useMemo(() => searchProductGroups(sellableProducts, query), [query, sellableProducts]);

  const addLine = (option: SellableOption, quantity = 1) => {
    setLines((current) => {
      const existing = current.find((l) => l.key === option.key);
      if (existing) {
        return current.map((l) => (l.key === option.key ? { ...l, quantity: l.quantity + quantity } : l));
      }
      const pack = packs.get(packKey(option.productId, option.variantId));
      return [
        ...current,
        {
          key: option.key,
          productId: option.productId,
          variantId: option.variantId,
          productName: option.productName,
          variantLabel: option.variantLabel,
          imageUrl: option.imageUrl,
          thumbUrl: option.thumbUrl ?? option.imageUrl,
          listPrice: option.listPrice,
          soldPrice: option.listPrice,
          soldPriceInput: String(option.listPrice),
          quantity,
          reason: null,
          reasonNote: '',
          stockQuantity: option.stockQuantity,
          packSize: pack?.pack_size ?? 1,
          stockUnit: pack?.stock_unit ?? 'pcs',
          packListPrice: option.listPrice,
          soldUnit: null,
        },
      ];
    });
    setQuery('');
  };

  /** Batch 39: switch a line between whole packs and loose units. The list
   *  price follows (one unit = pack price ÷ pack size); the line starts
   *  again at that price and quantity 1. */
  const setLineSoldUnit = (key: string, unit: StockUnitWord | null) => {
    setLines((current) =>
      current.map((l) => {
        if (l.key !== key) return l;
        const listPrice = unit ? Math.round((l.packListPrice / l.packSize) * 100) / 100 : l.packListPrice;
        return { ...l, soldUnit: unit, listPrice, soldPrice: listPrice, soldPriceInput: String(listPrice), quantity: 1, reason: null };
      })
    );
  };

  const updateLine = (key: string, patch: Partial<OrderLine>) => {
    setLines((current) => current.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  const setLineQuantity = (key: string, quantity: number) => {
    updateLine(key, { quantity: Math.max(1, quantity) });
  };

  const setLineSoldPrice = (key: string, raw: string) => {
    const value = Number(raw);
    updateLine(key, {
      soldPriceInput: raw,
      soldPrice: Number.isFinite(value) && value >= 0 ? value : 0,
    });
  };

  const setLineFree = (key: string) => {
    updateLine(key, { soldPrice: 0, soldPriceInput: '0' });
  };

  const removeLine = (key: string) => {
    setLines((current) => current.filter((l) => l.key !== key));
  };

  const handleLocationChange = (district: string, thana: string) => {
    if (zoneTouched) return; // admin already picked a zone by hand — don't fight them
    const nextZone = zoneForAddress(district || null, thana || null);
    setZone(nextZone);
    setFeeTyped(false);
    setFeeInput(zoneFee(nextZone));
  };

  // Batch 47: Shop/in person is handed over by hand — no courier, so the
  // delivery becomes "No delivery (hand delivered)" at ৳0 (he can still
  // type another amount). Picking another source afterwards puts back the
  // zone the address gives, unless he had picked a zone himself.
  const [zoneFromSource, setZoneFromSource] = useState(false);
  const handlePickSource = (next: OrderSource) => {
    setSource(next);
    if (isHandOverSource(next)) {
      if (zone !== 'hand_delivered') {
        handlePickZone('hand_delivered');
        setZoneFromSource(true);
      }
      return;
    }
    if (zoneFromSource && zone === 'hand_delivered') {
      setZoneFromSource(false);
      setZoneTouched(false);
      const back = zoneForAddress(address.district || null, address.thana || null);
      setZone(back);
      setFeeTyped(false);
      setFeeInput(zoneFee(back));
    }
  };

  const handlePickZone = (next: DeliveryZoneChoice) => {
    setZoneTouched(true);
    setZoneFromSource(false);
    setZone(next);
    setFeeTyped(false);
    if (next === 'hand_delivered') {
      setFeeInput('0');
    } else {
      setFeeInput(zoneFee(next));
    }
  };

  const handleUseSuggestion = (matchKind: 'profile' | 'order') => {
    const match = matchKind === 'profile' ? matches?.fromProfile : matches?.fromOrder;
    if (!match) return;
    setAddress((current) => ({
      ...current,
      fullName: match.fullName || current.fullName,
      division: match.division || current.division,
      district: match.district || current.district,
      thana: match.thana || current.thana,
      fullAddress: match.addressLine || current.fullAddress,
    }));
    if (match.division || match.district) {
      handleLocationChange(match.district, match.thana);
    }
  };

  const handlePickCustomer = (customer: CustomerSearchResult) => {
    setPickedCustomer(customer);
    setAddress({
      fullName: customer.fullName,
      phone: customer.phone,
      division: customer.division,
      district: customer.district,
      thana: customer.thana,
      fullAddress: customer.addressLine,
    });
    setAltPhone(customer.altPhone ?? '');
    if (customer.district) handleLocationChange(customer.district, customer.thana);
  };

  // Fix 74.1: the customer the page was opened for (once).
  const pickedOnce = useRef(false);
  useEffect(() => {
    if (!pickCustomer || pickedOnce.current) return;
    pickedOnce.current = true;
    void findCustomers(pickCustomer.query).then((rows) => {
      const found = rows?.find((r) => r.key === pickCustomer.key);
      if (!found) return;
      handlePickCustomer({
        ...found,
        fullName: pickCustomer.name || found.fullName,
        phone: pickCustomer.deliveryPhone || found.phone,
      });
    });
    // handlePickCustomer is a plain function of this render; the pick runs once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickCustomer]);

  const handleSmartStart = () => {
    setBeforeFill({ address, altPhone, pickedCustomer, customerQuery });
    setSmart(null);
    setSavedMatch(null);
    setGuesses({ name: false, address: false, thana: false });
    setPickedCustomer('new');
  };

  const handleSmartPatch = (patch: SmartPastePatch) => {
    const { altPhone: alt, ...fields } = patch;
    setAddress((current) => ({ ...current, ...fields }));
    if (alt !== undefined) setAltPhone(alt);
  };

  const handleSmartFilled = (parsed: ParsedOrderMessage) => {
    setSmart(parsed);
    setGuesses({ name: parsed.name !== null, address: parsed.address !== '', thana: parsed.thana !== null });
    if (parsed.thana) {
      const place = placeFor(parsed.thana);
      handleLocationChange(place.district, place.thana);
    } else if (parsed.district) {
      handleLocationChange(parsed.district, '');
    }
    // A saved customer with this phone? Offer their details (never applied
    // by itself).
    const key = parsed.phone ? bdPhoneKey(parsed.phone) : null;
    if (key) {
      void findCustomers(parsed.phone ?? '').then((rows) => {
        const match = (rows ?? []).find((c) => bdPhoneKey(c.phone) === key) ?? null;
        setSavedMatch(match);
      });
    }
  };

  const handleSmartUndo = () => {
    if (beforeFill) {
      setAddress(beforeFill.address);
      setAltPhone(beforeFill.altPhone);
      setPickedCustomer(beforeFill.pickedCustomer);
      setCustomerQuery(beforeFill.customerQuery);
    }
    setBeforeFill(null);
    setSmart(null);
    setSavedMatch(null);
    setGuesses({ name: false, address: false, thana: false });
  };

  const handleUseSaved = () => {
    if (!savedMatch) return;
    handlePickCustomer(savedMatch);
    setGuesses({ name: false, address: false, thana: false });
    setSavedMatch(null);
  };

  const handlePickThanaChip = (option: ThanaOption) => {
    const place = placeFor(option);
    setAddress((current) => ({ ...current, ...place }));
    handleLocationChange(place.district, place.thana);
    setGuesses((g) => ({ ...g, thana: false }));
  };

  /** Typing in a guessed field (or picking a thana) confirms it. */
  const handleAddressEdit = (patch: Partial<DeliveryAddress>) => {
    setAddress((c) => ({ ...c, ...patch }));
    setGuesses((g) => ({
      name: g.name && patch.fullName === undefined,
      address: g.address && patch.fullAddress === undefined,
      thana: g.thana && patch.thana === undefined && patch.district === undefined && patch.division === undefined,
    }));
  };

  const handleNewCustomer = () => {
    const typed = customerQuery.trim();
    setPickedCustomer('new');
    setAddress({ ...emptyForm(), ...(looksLikePhone(typed) ? { phone: typed } : { fullName: typed }) });
  };

  const handleChangeCustomer = () => {
    setPickedCustomer(null);
    setCustomerResults([]);
  };

  const deliveryFee = Math.max(0, Number(feeInput) || 0);
  const orderDiscount = Math.max(0, Number(orderDiscountInput) || 0);

  const totals = useMemo(
    () =>
      computeManualOrderTotals(
        lines.map((l) => ({ listPrice: l.listPrice, soldPrice: l.soldPrice, quantity: l.quantity })),
        orderDiscount,
        deliveryFee
      ),
    [lines, orderDiscount, deliveryFee]
  );

  const plan = planPayment({ total: totals.total, paidNowInput, mode: collectMode, formatMoney: formatTaka });
  const methodMissing = plan.paidNow > 0 && paidMethod === null;
  // "Mark as delivered right away" only for a hand-delivered order paid in full.
  const isPaidNow = totals.total > 0 && plan.paidNow >= totals.total;

  // Batch 60: the customer's wallet (by their login, else their phone).
  // "Use wallet balance" takes it right after the order is saved, up to
  // what is still owed after the money paid now.
  const walletProfileId = pickedCustomer && pickedCustomer !== 'new' ? pickedCustomer.profileId : null;
  const walletPhone = address.phone.trim();
  const [storeBalance, setStoreBalance] = useState(0);
  const [useStore, setUseStore] = useState(false);
  useEffect(() => {
    let alive = true;
    if (!walletProfileId && !looksLikePhone(walletPhone)) {
      setStoreBalance(0);
      return;
    }
    const timer = window.setTimeout(() => {
      void fetchCustomerStoreWalletBalance(walletProfileId, walletPhone).then((balance) => {
        if (alive) setStoreBalance(balance);
      });
    }, 400);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [walletProfileId, walletPhone]);
  const fromStore = useStore ? Math.max(0, Math.min(storeBalance, Math.round((totals.total - plan.paidNow) * 100) / 100)) : 0;

  const canSave =
    plan.error === null &&
    !methodMissing &&
    source !== null &&
    lines.length > 0 &&
    address.fullName.trim() !== '' &&
    address.fullAddress.trim() !== '' &&
    !isSaving;

  const buildInput = (allowNegativeStock: boolean) => ({
    source: source as OrderSource,
    items: lines.map<ManualOrderItemInput>((l) => ({
      productId: l.productId,
      variantId: l.variantId,
      quantity: l.quantity,
      // Fix 91: the Super Admin's line is saved at exactly the price on the
      // screen (a live campaign's sale price included). Before, an unchanged
      // price was sent as "none" and the database used the regular price.
      // Anyone else sends none: the database uses its own price.
      soldPrice: isAdmin || l.soldPrice !== l.listPrice ? l.soldPrice : null,
      soldUnit: l.soldUnit,
      reason: l.reason,
      reasonNote: l.reasonNote.trim() || null,
    })),
    fullName: address.fullName.trim(),
    phone: address.phone.trim(),
    division: address.division,
    district: address.district,
    thana: address.thana,
    addressLine: address.fullAddress.trim(),
    deliveryZone: zone,
    deliveryFee,
    orderDiscount,
    discountReason: orderDiscount > 0 ? discountReason ?? 'other' : null,
    discountNote: discountNote.trim() || null,
    paymentMethod: legacyPaymentMethod({ total: totals.total, paidNow: plan.paidNow, method: paidMethod, mode: collectMode }),
    paidNow: plan.paidNow,
    paidMethod,
    paidTrxId: paidTrxId.trim() || null,
    collectMode: plan.remaining > 0 ? collectMode : 'cod',
    altPhone: altPhone.trim() || null,
    // Batch 47: a picked customer with an account owns the order, so it
    // shows in her My Orders (Batch 30 linked it in the admin only).
    linkedCustomerId: pickedCustomer && pickedCustomer !== 'new' ? pickedCustomer.profileId : null,
    markDelivered: zone === 'hand_delivered' && isPaidNow && markDelivered,
    adminNote: adminNote.trim() || null,
    allowNegativeStock,
  });

  // Fix 72.9: "Taken for myself" — the same lines, at cost.
  const ownerItems = useMemo<OwnerUseItem[]>(
    () => lines.map((l) => ({ productId: l.productId, variantId: l.variantId, quantity: l.quantity, soldUnit: l.soldUnit })),
    [lines]
  );
  const quote = useOwnerUseQuote(ownerItems, ownerMode && lines.length > 0);
  const costTotal = useQuoteTotal(quote.lines);
  const dateProblem = showOrderDate ? orderDateProblem(orderDate) : null;
  const ownerCanSave =
    ownerMode &&
    lines.length > 0 &&
    quote.lines !== null &&
    quote.lines.length === lines.length &&
    quote.lines.every((q) => ownerUseLineProblem(q) === null) &&
    dateProblem === null &&
    !isSaving;

  const clearDraftAfterSave = () => {
    if (draftUser) {
      draftDone.current = true;
      window.clearTimeout(draftTimer.current);
      clearDraft(draftUser);
    }
  };

  const handleOwnerSave = async () => {
    if (!ownerCanSave) return;
    setIsSaving(true);
    setDateError(null);
    const answer = await saveOwnerUse(showOrderDate ? orderDate : dhakaToday(), ownerItems, ownerNote);
    setIsSaving(false);
    if (answer.error || answer.totalCost === null) {
      const message = answer.error ?? 'Could not save.';
      if (/is locked|The date/.test(message)) setDateError(message);
      showToast(message, 'error');
      return;
    }
    showToast(`Saved: ${formatTaka(answer.totalCost)} at cost. Stock went down; Cash did not change.`, 'success');
    clearDraftAfterSave();
    setLines([]);
    void refetchProducts();
    setOwnerNote('');
    setQuery('');
  };

  const handleSave = async (allowNegativeStock: boolean) => {
    if (ownerMode) {
      await handleOwnerSave();
      return;
    }
    if (!canSave && !allowNegativeStock) return;
    if (dateProblem) {
      setDateError(dateProblem);
      return;
    }
    setIsSaving(true);
    setDateError(null);
    const result = await adminCreateOrder({ ...buildInput(allowNegativeStock), orderDate: showOrderDate ? orderDate : null });
    setIsSaving(false);

    if (result.stockWarnings) {
      // Batch 33: someone may have bought the last units since a line was
      // added — the line itself now says how many are really left (it stays
      // after "Go back"), next to the "continue anyway?" question.
      const warnings = result.stockWarnings;
      setLines((prev) =>
        prev.map((line) => {
          const sameName = warnings.filter((w) => w.product_name === line.productName);
          const match =
            sameName.find((w) => (w.variant_label ?? null) === (line.variantLabel ?? null)) ??
            (sameName.length === 1 ? sameName[0] : undefined);
          return match ? { ...line, stockQuantity: match.available } : line;
        })
      );
      setPendingWarnings(warnings);
      return;
    }
    if (result.error || !result.orderId) {
      if (result.error && /is locked|The date/.test(result.error)) setDateError(result.error);
      showToast(result.error ?? 'Could not save this order.', 'error');
      return;
    }
    if (pickedCustomer && pickedCustomer !== 'new' && pickedCustomer.profileId) {
      const link = await linkOrderCustomer(result.orderId, pickedCustomer.profileId);
      if (link.error) showToast(`Saved, but not linked to the customer: ${link.error}`, 'error');
    }
    if (fromStore > 0) {
      const used = await applyStoreWalletToOrder(result.orderId, fromStore);
      if (!used.ok) showToast(`Saved, but the wallet was not used: ${used.error ?? 'try again from Edit order'}`, 'error');
    }
    // Fix 167: the same save as Edit order's "Note for the courier", so the
    // order itself is created with exactly the arguments it always had.
    if (canNoteCourier && courierNote.trim() !== '') {
      const noted = await adminEditOrder(result.orderId, { courier_note: courierNote.trim() });
      if (noted.error) showToast('Saved, but the courier note was not. Add it on the order page.', 'error');
    }
    // Fix 91: the order page warns if the saved total is not this one.
    rememberScreenTotal(result.orderId, totals.total);
    showToast(`Order ${result.orderNumber} saved`, 'success');
    // Batch 64: saved, so the draft on this device goes.
    clearDraftAfterSave();
    await onCreated(result.orderId);
  };

  const shownCanSave = ownerMode ? ownerCanSave : canSave && dateProblem === null;
  const shownTotal = ownerMode ? costTotal ?? 0 : totals.total;
  useEffect(() => {
    onState({ canSave: shownCanSave, isSaving, itemCount: lines.length, total: shownTotal, ownerUse: ownerMode });
  }, [shownCanSave, isSaving, lines.length, shownTotal, ownerMode, onState]);

  const customerBox = useRef<HTMLDivElement>(null);
  const productBox = useRef<HTMLDivElement>(null);
  const customerList = useFloatingList(customerBox);
  const productList = useFloatingList(productBox);

  const warningMessage = pendingWarnings
    ? pendingWarnings
        .map((w) => {
          const unit = w.unit ? ` ${w.unit}` : '';
          return `${w.product_name}${w.variant_label ? ` (${w.variant_label})` : ''}: only ${w.available}${unit} left, ${w.requested}${unit} requested`;
        })
        .join('. ')
    : '';
  // Batch 39: while Inventory mode is On the database counts units in lots;
  // selling anyway records the missing units as "Sold without stock".
  const warningInUnits = pendingWarnings?.some((w) => w.unit) ?? false;

  const thanaChips =
    smart && smart.thanaChoices.length > 0 ? (
      <div className="smart-thana" data-testid="smart-thana">
        {smart.thanaMatchedText && <p className="smart-thana__matched">matched “{smart.thanaMatchedText}”</p>}
        <div className="smart-thana__chips" role="group" aria-label="Thana suggestions">
          {smart.thanaChoices.map((option) => {
            const on = address.thana === option.name && address.district === placeFor(option).district;
            return (
              <button
                key={`${option.name}|${option.district}`}
                type="button"
                className={`smart-thana__chip${on ? ' is-on' : ''}`}
                aria-pressed={on}
                onClick={() => handlePickThanaChip(option)}
              >
                {option.name}
                {smart.thanaChoices.some((o) => o !== option && o.name === option.name) ? `, ${option.district}` : ''}
              </button>
            );
          })}
        </div>
      </div>
    ) : null;

  const customerFieldProps = {
    idPrefix: 'manual-order',
    address,
    errors: emptyErrors,
    onAddressChange: handleAddressEdit,
    onLocationChange: handleLocationChange,
    altPhone,
    onAltPhoneChange: setAltPhone,
  };

  const shownCustomers = customerResults.filter((c) => !hideTestCustomers || !isTestCustomer({ name: c.fullName }));
  // Batch 64: arrow keys and Enter in both result lists. The customer list
  // is its rows plus "New customer" at the end.
  const customerKeys = useListKeyboard(
    shownCustomers.length + 1,
    customerList.open && customerQuery.trim().length >= 2,
    (index) => (index < shownCustomers.length ? handlePickCustomer(shownCustomers[index]) : handleNewCustomer())
  );
  const productKeys = useListKeyboard(searchResults.length, productList.open);

  // Batch 64 Part 6b: the form is kept on this device while he types, one
  // draft per staff login, and when the page is hidden. Fix 96 Part D2: a
  // draft found on opening is put back by itself, item by item through the
  // same addLine the search uses (today's price, campaign price and stock
  // rules), with no typed prices; a banner says so. Nothing is saved until
  // that check is done, so an empty form never wipes the draft first.
  const draftUser = session?.user.id ?? null;
  const draftDone = useRef(false);
  const [draftChecked, setDraftChecked] = useState(false);
  const [restoreNote, setRestoreNote] = useState<string | null>(null);
  const draftJson = JSON.stringify({
    source,
    address,
    altPhone,
    pickedCustomer,
    customerQuery,
    lines: lines.map(
      (l): DraftLine => ({
        productId: l.productId,
        variantId: l.variantId,
        quantity: l.quantity,
        soldUnit: l.soldUnit,
        hadCustomPrice: l.soldPrice !== l.listPrice,
      })
    ),
    zone,
    zoneTouched,
    zoneFromSource,
    feeInput,
    feeTyped,
    orderDiscountInput,
    discountReason,
    discountNote,
    paidNowInput,
    paidMethod,
    paidTrxId,
    collectMode,
    markDelivered,
    adminNote,
    courierNote,
  } satisfies NewOrderDraftData);
  const latestDraft = useRef(draftJson);
  latestDraft.current = draftJson;
  const draftTimer = useRef<number>();
  useEffect(() => {
    if (!draftUser || !draftChecked || draftDone.current) return;
    const flush = () => {
      window.clearTimeout(draftTimer.current);
      draftTimer.current = undefined;
      if (!draftDone.current) saveDraft(draftUser, JSON.parse(latestDraft.current) as NewOrderDraftData);
    };
    if (draftTimer.current === undefined) draftTimer.current = window.setTimeout(flush, 500);
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, [draftJson, draftUser, draftChecked]);
  useEffect(() => () => window.clearTimeout(draftTimer.current), []);
  useEffect(() => {
    if (!draftUser) return;
    setOnDiscard(() => {
      draftDone.current = true;
      clearDraft(draftUser);
    });
    return () => setOnDiscard(null);
  }, [draftUser, setOnDiscard]);

  const restoreDraft = (d: NewOrderDraftData) => {
    const options = sellableProducts.flatMap((g) => g.options);
    const { kept, dropped } = restorableLines(
      d.lines,
      (dl) => options.find((o) => o.productId === dl.productId && o.variantId === dl.variantId) ?? null
    );
    for (const { line: dl, option } of kept) {
      const quantity = Math.max(1, Math.floor(dl.quantity) || 1);
      const packSize = packs.get(packKey(option.productId, option.variantId))?.pack_size ?? 1;
      if (dl.soldUnit && packSize > 1) {
        addLine(option, 1);
        setLineSoldUnit(option.key, dl.soldUnit);
        setLineQuantity(option.key, quantity);
      } else {
        addLine(option, quantity);
      }
    }
    setSource(d.source);
    setAddress(d.address);
    setAltPhone(d.altPhone);
    setPickedCustomer(d.pickedCustomer);
    setCustomerQuery(d.customerQuery);
    setZone(d.zone);
    setZoneTouched(d.zoneTouched);
    setZoneFromSource(d.zoneFromSource);
    setFeeInput(d.feeInput);
    setFeeTyped(d.feeTyped === true);
    setOrderDiscountInput(d.orderDiscountInput);
    setDiscountReason(d.discountReason);
    setDiscountNote(d.discountNote);
    setPaidNowInput(d.paidNowInput);
    setPaidMethod(d.paidMethod);
    setPaidTrxId(d.paidTrxId);
    setCollectMode(d.collectMode);
    setMarkDelivered(d.markDelivered);
    setAdminNote(d.adminNote);
    setCourierNote(d.courierNote ?? '');
    markDirty();
    setRestoreNote(restoredNote(dropped, d.lines.some((l) => l.hadCustomPrice)));
  };

  // Once the products and pack sizes are there. Opened for one customer
  // (from their page) the draft is not put back over that customer.
  useEffect(() => {
    if (draftChecked || !draftUser || products.length === 0 || !packsLoaded) return;
    const found = pickCustomer ? null : loadDraft(draftUser);
    if (found) restoreDraft(found.data);
    setDraftChecked(true);
    // restoreDraft is a plain function of this render; this runs once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftChecked, draftUser, products.length, packsLoaded]);

  const handleDiscardDraft = () => {
    draftDone.current = true;
    window.clearTimeout(draftTimer.current);
    if (draftUser) clearDraft(draftUser);
    setRestoreNote(null);
    markClean();
    onReset?.();
  };

  // ------------------------------------------------------------ Fix 96
  // Layout only: the same fields, rules and save as before, in numbered
  // cards with a strip of shortcuts, a reason line under Create order and,
  // on a phone, a full-screen product search.
  const isWide = useMediaQuery('(min-width: 1024px)');
  const isPhone = useMediaQuery('(max-width: 767px)');
  const isWide3 = useMediaQuery('(min-width: 1360px)');
  const formRef = useRef<HTMLFormElement>(null);

  // What stops Create order today (the same checks as canSave), in page
  // order. Fix 166: each names the field that is scrolled to and marked.
  const missing: { id: string; field: string; text: string }[] = [];
  if (!ownerMode) {
    if (source === null) missing.push({ id: 'customer', field: 'n66-field-source', text: 'Order source is missing' });
    if (address.fullName.trim() === '') missing.push({ id: 'customer', field: 'manual-order-name', text: 'Customer name is missing' });
  }
  if (lines.length === 0) missing.push({ id: 'items', field: 'n66-field-items', text: 'Add at least 1 item' });
  if (!ownerMode) {
    if (address.fullAddress.trim() === '') missing.push({ id: 'address', field: 'manual-order-address', text: 'Address is missing' });
    if (methodMissing) missing.push({ id: 'payment', field: 'manual-order-method', text: 'Payment method is missing' });
    else if (plan.error !== null) missing.push({ id: 'payment', field: 'manual-order-paid-now', text: plan.error });
  }
  if (dateProblem) missing.push({ id: 'date', field: 'manual-order-date', text: dateProblem });
  const reason = shownCanSave || isSaving || missing.length === 0 ? null : `${missing[0].text}${missing.length > 1 ? ` (+${missing.length - 1} more)` : ''}`;

  // Fix 166: the field Create order pointed at stays marked until it is filled.
  const [marked, setMarked] = useState<string | null>(null);
  const missingFields = missing.map((m) => m.field).join('|');
  useEffect(() => {
    if (marked && !missingFields.split('|').includes(marked)) setMarked(null);
  }, [marked, missingFields]);
  useEffect(() => {
    if (!marked) return undefined;
    const el = document.getElementById(marked);
    el?.classList.add('n66-missing');
    return () => el?.classList.remove('n66-missing');
  }, [marked]);

  /** Create order (and the phone bar's button): saves when ready; else
   *  saves nothing, scrolls to the first missing field and marks it. */
  const tapCreate = () => {
    if (isSaving) return;
    if (ownerMode) {
      if (ownerCanSave) void handleSave(false);
      return;
    }
    if (shownCanSave) {
      void handleSave(false);
      return;
    }
    const first = missing[0];
    if (!first) return;
    const el = document.getElementById(first.field) ?? document.getElementById(`f96-sec-${first.id}`);
    if (el) {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
    }
    setMarked(first.field);
  };

  // Fix 166: Smart paste opens from its button beside the customer search;
  // the "+ Another phone" and "+ Staff note" boxes open from their links.
  const [smartOpen, setSmartOpen] = useState(false);
  const [altOpen, setAltOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [courierNoteOpen, setCourierNoteOpen] = useState(false);
  // Saved through admin_edit_order(), which needs "Edit orders". No courier:
  // handed over in person, already delivered, or taken for himself.
  const canNoteCourier = can('edit_orders') && zone !== 'hand_delivered' && !isHandOverSource(source) && !markDelivered && !ownerMode;
  const courierNoteShown = canNoteCourier && (courierNoteOpen || courierNote.trim() !== '');

  // The sticky strip sits under the page's own top bar.
  useLayoutEffect(() => {
    const bar = document.querySelector('.adm-fpage__bar');
    const form = formRef.current;
    if (!bar || !form) return undefined;
    const apply = () => form.style.setProperty('--f96-bar-h', `${Math.round(bar.getBoundingClientRect().height)}px`);
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);

  // Phone: the product search opens full screen (on a tap) and stays open
  // while products are added; Done or Close puts the page back where it was.
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheetScroll = useRef(0);
  const openSheet = () => {
    if (sheetOpen) return;
    sheetScroll.current = window.scrollY;
    setSheetOpen(true);
  };
  const closeSheet = () => {
    setSheetOpen(false);
    setQuery('');
    const y = sheetScroll.current;
    window.requestAnimationFrame(() => window.scrollTo(0, y));
  };
  const addFromSheet = (option: SellableOption, quantity: number) => {
    const keep = query;
    addLine(option, quantity);
    setQuery(keep);
  };
  const addedCount = (group: SellableProduct) => lines.filter((l) => l.productId === group.productId).reduce((n, l) => n + l.quantity, 0);

  const head = (mark: string, title: ReactNode, titleId: string, hint?: ReactNode) => (
    <div className="f96-card-head n66-h">
      <i className={`n66-mk ${mark}`} aria-hidden="true" />
      <h2 id={titleId}>{title}</h2>
      {hint}
    </div>
  );

  const topSection =
    canOwnerUse || showOrderDate ? (
      <div className="f96-modes n66-otop" data-testid="nord-card-top" id="f96-sec-date">
        {canOwnerUse && <OrderModeSwitch mode={mode} onMode={setMode} onOpenHistory={() => setHistoryOpen(true)} />}
        {showOrderDate && (
          <div className="f96-modeline">
            <OrderDateField
              id="manual-order-date"
              value={orderDate}
              onChange={(next) => {
                setOrderDate(next);
                setDateError(null);
              }}
              error={dateError ?? dateProblem}
              hint={ownerMode ? 'The products are taken on this day.' : 'The order is saved on this day (12:00 noon).'}
            />
          </div>
        )}
      </div>
    ) : null;

  const customerPick = (
              <div className="form-field customer-pick n66-srch__main">
                <label className="form-label visually-hidden" htmlFor="manual-order-customer">
                  Customer
                </label>
                {pickedCustomer ? (
                  <div className="nord-picked" data-testid="customer-picked">
                    {pickedCustomer === 'new' ? (
                      <span className="nord-av nord-av--new">
                        <PlusIcon />
                      </span>
                    ) : (
                      <span className="nord-av" aria-hidden="true">
                        {customerInitials(pickedCustomer.fullName, pickedCustomer.phone)}
                      </span>
                    )}
                    <span className="nord-picked__main">
                      <strong>{pickedCustomer === 'new' ? 'New customer' : pickedCustomer.fullName || pickedCustomer.phone}</strong>
                      <span className="nord-picked__sub">
                        {pickedCustomer === 'new'
                          ? 'Fill in the details below'
                          : `${pickedCustomer.phone}${pickedCustomer.orderCount > 0 ? ` · ${pickedCustomer.orderCount} order${pickedCustomer.orderCount === 1 ? '' : 's'}` : ''}${pickedCustomer.totalDue ? ` · ${formatTaka(pickedCustomer.totalDue)} due` : ''}`}
                      </span>
                    </span>
                    <button type="button" className="account-card__edit" onClick={handleChangeCustomer}>
                      Change
                    </button>
                  </div>
                ) : (
                  <div className="nord-search" ref={customerBox} onKeyDown={customerList.onKeyDown}>
                    <div className="search-bar">
                      <svg className="search-bar__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <circle cx="11" cy="11" r="8" />
                        <path d="M21 21l-4.35-4.35" />
                      </svg>
                      <input
                        id="manual-order-customer"
                        type="search"
                        className="search-bar__input"
                        placeholder="Phone number or name"
                        value={customerQuery}
                        onChange={(e) => {
                          setCustomerQuery(e.target.value);
                          customerList.show();
                          customerKeys.reset();
                        }}
                        onFocus={customerList.show}
                        onClick={customerList.show}
                        autoComplete="off"
                        {...customerKeys.inputProps}
                      />
                    </div>
                    {customerList.open && customerQuery.trim().length >= 2 && (
                      <ul className="nord-drop" data-testid="customer-results" id={customerKeys.listId} role="listbox" aria-label="Customers">
                        {shownCustomers.length > 0 && (
                          <li className="nord-drop__label" aria-hidden="true" role="presentation">
                            Customers
                          </li>
                        )}
                        {shownCustomers.map((c, index) => (
                          <li key={c.key} role="presentation">
                            <button
                              type="button"
                              className={`nord-res${customerKeys.active === index ? ' is-active' : ''}`}
                              onClick={() => handlePickCustomer(c)}
                              data-testid="customer-result"
                              id={customerKeys.optionId(index)}
                              role="option"
                              aria-selected={customerKeys.active === index}
                              tabIndex={-1}
                            >
                              <span className="nord-av" aria-hidden="true">
                                {customerInitials(c.fullName, c.phone)}
                              </span>
                              <span className="nord-res__main">
                                <span className="nord-res__name">
                                  {c.fullName || c.phone}
                                  {c.profileId && <span className="nord-tag">Account</span>}
                                </span>
                                <span className="nord-res__sub">
                                  {c.phone}
                                  {c.thana || c.district ? ` · ${[c.thana, c.district].filter(Boolean).join(', ')}` : ''}
                                  {c.orderCount > 0 ? ` · ${c.orderCount} order${c.orderCount === 1 ? '' : 's'}` : ''}
                                  {c.totalDue ? (
                                    <>
                                      {' · '}
                                      <span className="nord-due" data-testid="customer-result-due">
                                        {formatTaka(c.totalDue)} due
                                      </span>
                                    </>
                                  ) : null}
                                </span>
                              </span>
                            </button>
                          </li>
                        ))}
                        <li role="presentation">
                          <button
                            type="button"
                            className={`nord-res customer-pick__new${customerKeys.active === shownCustomers.length ? ' is-active' : ''}`}
                            onClick={handleNewCustomer}
                            data-testid="customer-new"
                            id={customerKeys.optionId(shownCustomers.length)}
                            role="option"
                            aria-selected={customerKeys.active === shownCustomers.length}
                            tabIndex={-1}
                          >
                            <span className="nord-av nord-av--new">
                              <PlusIcon />
                            </span>
                            <span className="nord-res__main">
                              <span className="nord-res__name">New customer</span>
                              <span className="nord-res__sub">
                                {looksLikePhone(customerQuery) ? `With phone ${customerQuery.trim()}` : `Named ${customerQuery.trim()}`}
                              </span>
                            </span>
                          </button>
                        </li>
                      </ul>
                    )}
                  </div>
                )}
              </div>
  );

  const customerSection = ownerMode ? null : (
    <section
      className="f96-card n66-card"
      id="f96-sec-customer"
      data-testid="nord-card-customer"
    >
      {head('n66-blue', 'Customer', 'nord-card-customer')}
              <div className="n66-srch">
                {customerPick}
                <button type="button" className="n66-paste" onClick={() => setSmartOpen(true)} aria-expanded={smartOpen} data-testid="smart-paste-open">
                  Smart paste
                </button>
              </div>
              {smartOpen && (
              <SmartPasteCard
                focusOnMount
                onStart={handleSmartStart}
                onPatch={handleSmartPatch}
                onFilled={handleSmartFilled}
                onUndo={handleSmartUndo}
                savedCustomer={
                  savedMatch
                    ? { name: savedMatch.fullName || savedMatch.phone, place: [savedMatch.thana, savedMatch.district].filter(Boolean).join(', ') }
                    : null
                }
                onUseSaved={handleUseSaved}
              />
              )}
              {smart && (smart.codHint || smart.productHint) && (
                <p className="smart-paste__hints" data-testid="smart-paste-hints">
                  In the message (not added):{' '}
                  {[smart.codHint ? `COD ${smart.codHint}` : null, smart.productHint ? `Product: ${smart.productHint}` : null]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              )}

              <div className="form-field n66-src">
                <span className="form-label">
                  Order from <span className="form-required" aria-hidden="true">*</span>
                </span>
                <div className="chip-group" role="group" aria-label="Order source" id="n66-field-source">
                  {MANUAL_ORDER_SOURCES.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`chip-select${source === opt.id ? ' chip-select--on' : ''}`}
                      aria-pressed={source === opt.id}
                      onClick={() => handlePickSource(opt.id)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <CustomerDetailsFields
                {...customerFieldProps}
                part="contact"
                noAltPhone
                afterPhone={
                  <>
                    <FraudCheckCard phone={address.phone} compact />
                    {matches && (
                      <div className="admin-panel manual-order-suggestion">
                        {matches.fromProfile && (
                          <>
                            <p className="admin-panel__description">Account found: {matches.fromProfile.fullName || address.phone}</p>
                            <div className="admin-section-header__actions">
                              <button type="button" className="button button--secondary button--small" onClick={() => handleUseSuggestion('profile')}>
                                Fill in details
                              </button>
                            </div>
                          </>
                        )}
                        {matches.fromOrder && !matches.fromProfile && (
                          <>
                            <p className="admin-panel__description">
                              Previous order found: {matches.fromOrder.fullName}, {matches.fromOrder.addressLine}
                            </p>
                            <button type="button" className="button button--secondary button--small" onClick={() => handleUseSuggestion('order')}>
                              Fill in details
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </>
                }
              />
              <div className="n66-addr" id="f96-sec-address" data-testid="nord-card-address">
                <CustomerDetailsFields {...customerFieldProps} part="address" thanaExtra={thanaChips} staffWords />
              </div>
              {(altOpen || altPhone.trim() !== '') && (
                <div className="form-field">
                  <label className="form-label" htmlFor="manual-order-alt-phone">
                    Another phone (optional)
                  </label>
                  <input
                    id="manual-order-alt-phone"
                    type="tel"
                    inputMode="tel"
                    className="form-input"
                    value={altPhone}
                    onChange={(e) => setAltPhone(e.target.value)}
                    placeholder="Another number to call"
                    autoComplete="off"
                    autoFocus={altOpen && altPhone === ''}
                  />
                </div>
              )}
              {(noteOpen || adminNote.trim() !== '') && (
                <div className="form-field" data-testid="nord-card-note">
                  <label className="form-label" htmlFor="manual-order-note">
                    Staff note (only staff see this)
                  </label>
                  <input
                    id="manual-order-note"
                    type="text"
                    className="form-input"
                    value={adminNote}
                    onChange={(e) => setAdminNote(e.target.value)}
                    placeholder="Anything to remember about this order"
                    autoFocus={noteOpen && adminNote === ''}
                  />
                </div>
              )}
              {courierNoteShown && (
                <div className="form-field" data-testid="nord-card-courier-note">
                  <label className="form-label" htmlFor="manual-order-courier-note">
                    Note for the courier
                  </label>
                  <input
                    id="manual-order-courier-note"
                    type="text"
                    className="form-input"
                    value={courierNote}
                    onChange={(e) => setCourierNote(e.target.value)}
                    placeholder="e.g. Call before delivery"
                    autoFocus={courierNoteOpen && courierNote === ''}
                  />
                </div>
              )}
              {(!(altOpen || altPhone.trim() !== '') || !(noteOpen || adminNote.trim() !== '') || (canNoteCourier && !courierNoteShown)) && (
                <div className="n66-lks">
                  {!(altOpen || altPhone.trim() !== '') && (
                    <button type="button" className="n66-lk" onClick={() => setAltOpen(true)} data-testid="f96-add-alt-phone">
                      + Another phone
                    </button>
                  )}
                  {!(noteOpen || adminNote.trim() !== '') && (
                    <button type="button" className="n66-lk" onClick={() => setNoteOpen(true)} data-testid="n66-add-note">
                      + Staff note
                    </button>
                  )}
                  {canNoteCourier && !courierNoteShown && (
                    <button type="button" className="n66-lk" onClick={() => setCourierNoteOpen(true)} data-testid="n67-add-courier-note">
                      + Courier note
                    </button>
                  )}
                </div>
              )}
    </section>
  );

  const itemsSection = (
    <section className="f96-card n66-card n66-items" id="f96-sec-items" data-testid="nord-card-items">
      {head(
        'n66-gry',
        'Items',
        'nord-card-items',
        lines.length > 0 ? (
          <span className="f96-hint" data-testid="nord-items-hint">
            {itemsWord(lines.length)}
          </span>
        ) : undefined
      )}
      <div className="nord-search" ref={productBox} onKeyDown={productList.onKeyDown}>
        <div className="search-bar">
          <svg className="search-bar__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="8" />
            <path d="M21 21l-4.35-4.35" />
          </svg>
          <input
            type="search"
            id="n66-field-items"
            className="search-bar__input"
            placeholder={sheetOpen ? undefined : 'Search product name'}
            aria-label="Search products"
            value={sheetOpen ? '' : query}
            onChange={(e) => {
              setQuery(e.target.value);
              productList.show();
              productKeys.reset();
            }}
            onFocus={productList.show}
            onClick={(e) => {
              if (isPhone) {
                e.currentTarget.blur();
                openSheet();
                return;
              }
              productList.show();
            }}
            autoComplete="off"
            {...productKeys.inputProps}
          />
        </div>
        {!sheetOpen && (
          <ProductResults
            results={productList.open ? searchResults : []}
            onAdd={addLine}
            className="nord-drop"
            photos
            f96
            label="Products"
            keyboard={productKeys}
            addedCount={addedCount}
          />
        )}
      </div>

              {lines.length > 0 && (
                <ul className="nord-lines manual-order-lines n66-its">
                  {lines.map((line, lineIndex) => {
                    const lineQuote = ownerMode ? quote.lines?.[lineIndex] : undefined;
                    const lineProblem = ownerMode ? ownerUseLineProblem(lineQuote) : null;
                    return (
                    <li key={line.key} className="nord-line n66-it" data-testid="new-order-line">
                      <span className="nord-thumb nord-thumb--sm">
                        {line.thumbUrl ? (
                          <img loading="lazy" src={line.thumbUrl} alt={line.productName} width={44} height={44} decoding="async" />
                        ) : (
                          <BottleIcon />
                        )}
                      </span>
                      <div className="nord-line__mid">
                        <span className="nord-line__name">{line.productName}</span>
                        {line.variantLabel && <span className="checkout-cart__variant">{line.variantLabel}</span>}
                        <PackStockLine units={stockUnits} productId={line.productId} variantId={line.variantId} />
                        {line.packSize > 1 && (
                          <div className="chip-group" role="group" aria-label={`Sell ${line.productName} in`} data-testid="line-sold-unit">
                            <button
                              type="button"
                              className={`chip-select${line.soldUnit === null ? ' chip-select--on' : ''}`}
                              aria-pressed={line.soldUnit === null}
                              onClick={() => setLineSoldUnit(line.key, null)}
                            >
                              Packs ({line.packSize} {line.stockUnit})
                            </button>
                            <button
                              type="button"
                              className={`chip-select${line.soldUnit !== null ? ' chip-select--on' : ''}`}
                              aria-pressed={line.soldUnit !== null}
                              onClick={() => setLineSoldUnit(line.key, line.stockUnit)}
                            >
                              Loose {line.stockUnit}
                            </button>
                          </div>
                        )}
                        {line.soldUnit !== null && !inventoryOn && !ownerMode && (
                          <span className="checkout-cart__variant" data-testid="line-units-note">
                            Loose {line.soldUnit} don&apos;t change the stock number while Inventory mode is Off.
                          </span>
                        )}
                        {ownerMode ? (
                          <>
                            <span className="checkout-cart__variant" data-testid="owner-line-cost">
                              {lineQuote
                                ? `Cost ${formatTaka(lineQuote.units > 0 ? lineQuote.cost / lineQuote.units : 0)} ${lineQuote.unit === 'pcs' ? 'each' : `per ${lineQuote.unit}`}`
                                : quote.error
                                  ? quote.error
                                  : 'Cost: working out…'}
                            </span>
                            {lineProblem && (
                              <span className="checkout-cart__variant own-line-problem" role="alert" data-testid="owner-line-problem">
                                {lineProblem}
                              </span>
                            )}
                          </>
                        ) : (
                          <>
                        {line.soldUnit === null && line.stockQuantity !== null && line.stockQuantity < line.quantity && (
                          <span
                            className="checkout-cart__variant"
                            style={{ color: 'var(--color-danger, #d33)' }}
                            role="alert"
                            data-testid="line-stock-error"
                          >
                            {line.stockQuantity <= 0 ? 'Sold out: none left in stock' : `Only ${line.stockQuantity} in stock`}
                          </span>
                        )}
                        {!isAdmin ? (
                          <span className="checkout-cart__variant">
                            {formatTaka(line.listPrice)} {line.soldUnit ? `per ${line.soldUnit}` : 'each'}
                          </span>
                        ) : (
                          <div className="n66-it__under">
                            {line.soldPrice !== line.listPrice && (
                              <span className="manual-order-line__list-price">{formatTaka(line.listPrice)}</span>
                            )}
                            <button type="button" className="n66-lk n66-it__free" onClick={() => setLineFree(line.key)}>
                              Free
                            </button>
                          </div>
                        )}
                        {belowCostText(belowCost.get(line.key), canSeeCost) && (
                          <span className="smart-below" role="status" data-testid="line-below-cost">
                            {belowCostText(belowCost.get(line.key), canSeeCost)}
                          </span>
                        )}
                        {isAdmin && lineNeedsReason(line.listPrice, line.soldPrice) && (
                          <div className="chip-group" role="group" aria-label="Reason for discount">
                            {DISCOUNT_REASONS.map((r) => (
                              <button
                                key={r.id}
                                type="button"
                                className={`chip-select${line.reason === r.id ? ' chip-select--on' : ''}`}
                                onClick={() => updateLine(line.key, { reason: r.id })}
                              >
                                {r.label}
                              </button>
                            ))}
                          </div>
                        )}
                          </>
                        )}
                      </div>
                      <div className="n66-it__qty">
                        {line.soldUnit ? (
                          <label className="manual-order-line__units">
                            <input
                              className="form-input"
                              type="number"
                              min="1"
                              step="1"
                              inputMode="numeric"
                              value={line.quantity}
                              onChange={(e) => setLineQuantity(line.key, Math.floor(Number(e.target.value) || 1))}
                              aria-label={`Loose ${line.soldUnit} of ${line.productName}`}
                              data-testid="line-units-input"
                            />
                            <span className="checkout-cart__variant">{line.soldUnit}</span>
                          </label>
                        ) : (
                          <div className="checkout-cart__stepper">
                            <button type="button" className="checkout-cart__step-btn" onClick={() => setLineQuantity(line.key, line.quantity - 1)} aria-label="Decrease quantity">
                              &minus;
                            </button>
                            <span className="checkout-cart__step-count">{line.quantity}</span>
                            <button type="button" className="checkout-cart__step-btn" onClick={() => setLineQuantity(line.key, line.quantity + 1)} aria-label="Increase quantity">
                              +
                            </button>
                          </div>
                        )}
                      </div>
                      <div className="n66-it__price">
                        {isAdmin && !ownerMode && (
                          <>
                            <MoneyInput
                              min="0"
                              className="manual-order-line__price-input"
                              value={line.soldPriceInput}
                              onChange={(e) => setLineSoldPrice(line.key, e.target.value)}
                              aria-label={line.soldUnit ? `Price per ${line.soldUnit}` : `Price of ${line.productName}`}
                            />
                            {line.soldUnit && <span className="checkout-cart__variant">per {line.soldUnit}</span>}
                          </>
                        )}
                      </div>
                      <span className="nord-line__total" data-testid="new-order-line-total">
                        {ownerMode ? (lineQuote ? formatTaka(lineQuote.cost) : '…') : formatTaka(line.soldPrice * line.quantity)}
                      </span>
                      <button type="button" className="nord-line__remove n66-x" onClick={() => removeLine(line.key)} aria-label="Remove">
                        <AdminIcon name="close" className="adm-icon--sm" />
                      </button>
                    </li>
                    );
                  })}
                </ul>
              )}
    </section>
  );

  const ownerSection = (
    <section className="f96-card n66-card" data-testid="nord-card-owner">
      <div className="f96-card-head">
        <h2 id="nord-card-owner">
          <label htmlFor="owner-use-note">Note (optional)</label>
        </h2>
      </div>
              <div className="form-field">
                <input
                  id="owner-use-note"
                  type="text"
                  className="form-input"
                  value={ownerNote}
                  onChange={(e) => setOwnerNote(e.target.value)}
                  placeholder="e.g. for my skin, a gift for family"
                  data-testid="owner-use-note"
                />
              </div>
              <div className="nord-div" />
              <div className="nord-kv nord-kv--total">
                <span>Total at cost</span>
                <b data-testid="owner-use-total">{costTotal === null ? '…' : formatTaka(costTotal)}</b>
              </div>
              <p className="own-summary" data-testid="owner-use-summary">
                {lines.length === 0
                  ? 'Add the products you are taking.'
                  : ownerUseSummary(costTotal === null ? '…' : formatTaka(costTotal))}
              </p>
              <div className="nord-create-wrap">
                <button
                  type="submit"
                  className="adm-btn adm-btn--primary nord-create"
                  disabled={!ownerCanSave || isSaving}
                  aria-busy={isSaving || undefined}
                  data-testid="owner-use-save"
                >
                  {isSaving ? <span className="spinner" aria-hidden="true" /> : 'Save'}
                </button>
                <p className="nord-fine">It is not a sale: no customer, no order, no money moves.</p>
              </div>
    </section>
  );

  const createButton = (testId: string) => (
    <button
      type="button"
      className="f96-go"
      aria-disabled={!(ownerMode ? ownerCanSave : shownCanSave) || isSaving ? true : undefined}
      aria-busy={isSaving || undefined}
      onClick={tapCreate}
      data-testid={testId}
    >
      {isSaving ? <span className="spinner" aria-hidden="true" /> : ownerMode ? 'Save' : 'Create order'}
    </button>
  );

  const totalsBlock = (
    <>
              <div data-testid="new-order-totals">
                <div className="nord-kv">
                  <span>Subtotal</span>
                  <b>{formatTaka(totals.subtotal)}</b>
                </div>
                {totals.lineDiscount > 0 && (
                  <div className="nord-kv">
                    <span>Item discounts</span>
                    <b>-{formatTaka(totals.lineDiscount)}</b>
                  </div>
                )}
                {totals.freeValue > 0 && (
                  <div className="nord-kv">
                    <span>Free items (list value)</span>
                    <b>{formatTaka(totals.freeValue)}</b>
                  </div>
                )}
                <div className="nord-kv">
                  <span>Delivery</span>
                  <b>{formatTaka(totals.deliveryFee)}</b>
                </div>
                {totals.orderDiscount > 0 && (
                  <div className="nord-kv">
                    <span>Order discount</span>
                    <b>-{formatTaka(totals.orderDiscount)}</b>
                  </div>
                )}
                <div className="nord-kv nord-kv--total">
                  <span>Total</span>
                  <b data-testid="new-order-total">{formatTaka(totals.total)}</b>
                </div>
              </div>

              <div className="nord-cod" aria-live="polite" data-testid="payment-summary">
                <PaymentSummaryRows plan={plan} rowClass="nord-kv" strongClass="nord-kv--strong" courierLabel="Courier collects" />
              </div>

    </>
  );

  const paymentSection = ownerMode ? null : (
    <section className="f96-card n66-card n66-paycard" id="f96-sec-payment" data-testid="nord-card-pay">
      {head('n66-grn', 'Delivery and payment', 'nord-card-pay')}
              <div className="form-field">
                <span className="form-label">Delivery</span>
                <div className="chip-group" role="group" aria-label="Delivery zone">
                  <button type="button" className={`chip-select${zone === 'inside_dhaka' ? ' chip-select--on' : ''}`} onClick={() => handlePickZone('inside_dhaka')}>
                    Inside Dhaka
                  </button>
                  <button type="button" className={`chip-select${zone === 'outside_dhaka' ? ' chip-select--on' : ''}`} onClick={() => handlePickZone('outside_dhaka')}>
                    Outside
                  </button>
                  <button type="button" className={`chip-select${zone === 'hand_delivered' ? ' chip-select--on' : ''}`} onClick={() => handlePickZone('hand_delivered')}>
                    By hand
                  </button>
                </div>
              </div>

              {/* Batch 47: shown for hand delivered too (৳0 by default, any
                  other amount may be typed). */}
              <div className={isAdmin ? 'nord-pair nord-pair--keep' : undefined}>
                <div className="form-field">
                  <label className="form-label" htmlFor="manual-order-fee">
                    Delivery fee
                  </label>
                  <MoneyInput
                    id="manual-order-fee"
                    min="0"
                    value={feeInput}
                    onChange={(e) => {
                      setFeeInput(e.target.value);
                      setFeeTyped(true);
                    }}
                    aria-label="Delivery fee"
                  />
                  {freeRule && freeDeliveryOn && zone !== 'hand_delivered' && deliveryFee === 0 && (
                    <span className="b78-free-note" data-testid="new-order-free-delivery">
                      Free delivery ({freeRule.campaignName})
                    </span>
                  )}
                </div>
                {isAdmin && (
                  <div className="form-field">
                    <label className="form-label" htmlFor="manual-order-discount">
                      Discount
                    </label>
                    <MoneyInput id="manual-order-discount" min="0" value={orderDiscountInput} onChange={(e) => setOrderDiscountInput(e.target.value)} />
                  </div>
                )}
              </div>
              {isAdmin && orderDiscount > 0 && (
                <>
                  <div className="form-field">
                    <span className="form-label">Reason for order discount</span>
                    <div className="chip-group" role="group" aria-label="Reason for order discount">
                      {DISCOUNT_REASONS.map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          className={`chip-select${discountReason === r.id ? ' chip-select--on' : ''}`}
                          onClick={() => setDiscountReason(r.id)}
                        >
                          {r.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="form-field">
                    <input
                      type="text"
                      className="form-input"
                      placeholder="Optional note"
                      value={discountNote}
                      onChange={(e) => setDiscountNote(e.target.value)}
                    />
                  </div>
                </>
              )}

              <div className="form-field">
                <span className="form-label">Payment</span>
                <PaymentSection
                  idPrefix="manual-order"
                  total={totals.total}
                  plan={plan}
                  paidNowInput={paidNowInput}
                  onPaidNowInput={setPaidNowInput}
                  method={paidMethod}
                  onMethod={setPaidMethod}
                  trxId={paidTrxId}
                  onTrxId={setPaidTrxId}
                  mode={collectMode}
                  onMode={setCollectMode}
                  payLaterAvailable={payLaterReady}
                  methodMissing={methodMissing}
                  summaryOutside
                />
              </div>

              {storeBalance > 0 && (
                <div className="form-field" data-testid="new-order-use-wallet">
                  <div className="order-admin-detail__field-row">
                    <span className="form-label" style={{ margin: 0 }}>
                      Use wallet balance ({formatTaka(storeBalance)})
                    </span>
                    <Toggle checked={useStore} onChange={setUseStore} label="Use wallet balance" />
                  </div>
                  {useStore && (
                    <p className="form-hint">
                      From wallet {formatTaka(fromStore)} · still to collect {formatTaka(Math.max(0, totals.total - plan.paidNow - fromStore))}
                    </p>
                  )}
                </div>
              )}

              {zone === 'hand_delivered' && isPaidNow && (
                <div className="form-field">
                  <div className="order-admin-detail__field-row">
                    <span className="form-label" style={{ margin: 0 }}>Mark as delivered right away</span>
                    <Toggle checked={markDelivered} onChange={setMarkDelivered} label="Mark as delivered right away" />
                  </div>
                </div>
              )}

      <div className="nord-div" />
      {isWide ? (
        <div className="n66-paysum" data-testid="f96-summary">
          {totalsBlock}
          <div className="f96-cta">
            <span className="f96-why" role="status" data-testid="f96-why">
              {reason}
            </span>
            {createButton('nord-create')}
          </div>
          <p className="nord-fine">Nothing is saved until you tap Create order</p>
        </div>
      ) : (
        <>
          {totalsBlock}
          <p className="nord-fine">Nothing is saved until you tap Create order</p>
        </>
      )}
    </section>
  );

  const phoneBar = (
    <div className="f96-bar" data-testid="f96-bar">
      <div className="f96-bar-lead" data-testid="nord-dock-lead">
        <span className="f96-bt">
          {ownerMode ? 'Total at cost' : 'Total'} · {itemsWord(lines.length)}
        </span>
        <b className="f96-bv">{formatTaka(shownTotal)}</b>
        {reason && (
          <span className="f96-why" role="status" data-testid="f96-bar-why">
            {reason}
          </span>
        )}
      </div>
      {createButton('f96-bar-create')}
    </div>
  );

  const draftBanner = restoreNote ? (
    <div className="f96-draft" role="status" data-testid="new-order-draft-bar">
      <span>{restoreNote}</span>
      <button type="button" className="f96-btn" onClick={handleDiscardDraft} data-own-save>
        Discard draft
      </button>
    </div>
  ) : null;

  return (
    <>
      <form
        id={formId}
        ref={formRef}
        className="form manual-order-form f95 f96-no smart-guess n66 n66-order"
        data-testid="new-order-form"
        data-guess-name={guesses.name ? '' : undefined}
        data-guess-address={guesses.address ? '' : undefined}
        data-guess-thana={guesses.thana ? '' : undefined}
        onSubmit={(e) => {
          e.preventDefault();
          void handleSave(false);
        }}
      >
        {topSection}
        {draftBanner}
        {isWide ? (
          ownerMode ? (
            <div className="n66-ogrid n66-ogrid--2">
              <div className="n66-col">{itemsSection}</div>
              <div className="n66-col n66-oside">{ownerSection}</div>
            </div>
          ) : isWide3 ? (
            <div className="n66-ogrid n66-ogrid--3">
              <div className="n66-col">{customerSection}</div>
              <div className="n66-col">{itemsSection}</div>
              <div className="n66-col n66-oside">{paymentSection}</div>
            </div>
          ) : (
            <div className="n66-ogrid n66-ogrid--2">
              <div className="n66-col">
                {customerSection}
                {itemsSection}
              </div>
              <div className="n66-col n66-oside">{paymentSection}</div>
            </div>
          )
        ) : (
          <div className="n66-col">
            {customerSection}
            {itemsSection}
            {ownerMode ? ownerSection : paymentSection}
          </div>
        )}
        {!isWide && phoneBar}
      </form>

      <SearchSheet open={sheetOpen} query={query} onQuery={setQuery} onClose={closeSheet} doneLabel={`Done (${itemsWord(lines.length)})`}>
        {query.trim() === '' ? (
          <p className="f96-empty">Type a product name.</p>
        ) : searchResults.length === 0 ? (
          <p className="f96-empty">No products found.</p>
        ) : (
          <ProductResults results={searchResults} onAdd={addFromSheet} className="f96-sheet-results" photos f96 addedCount={addedCount} />
        )}
      </SearchSheet>

      {canOwnerUse && (
        <OwnerUseHistorySheet isOpen={historyOpen} onClose={() => setHistoryOpen(false)} onUndone={() => void refetchProducts()} />
      )}

      <ConfirmDialog
        isOpen={pendingWarnings !== null}
        title={warningInUnits ? 'Not in stock. Sell anyway?' : 'Low stock'}
        message={
          warningInUnits
            ? `${warningMessage}. Sell anyway? The units that are there are taken; the missing ones are listed in Inventory → Sold without stock until the next lot arrives.`
            : `${warningMessage}. Continue anyway? Stock may go negative.`
        }
        confirmLabel={warningInUnits ? 'Sell anyway' : 'Continue anyway'}
        cancelLabel="Go back"
        danger={false}
        onConfirm={async () => {
          setPendingWarnings(null);
          await handleSave(true);
        }}
        onClose={() => setPendingWarnings(null)}
      />
    </>
  );
}
