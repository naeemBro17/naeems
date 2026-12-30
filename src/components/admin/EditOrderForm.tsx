// "Edit order" (Batch 30 Part 2): everything on an order, at any stage —
// customer, phone, alternative phone, address (with the full thana list),
// items (quantity, remove, add, price), delivery fee (0 allowed), order
// discount with a reason, and a note for the courier. Saved through
// admin_edit_order() (migration-033), which checks "Edit orders" in the
// database, keeps stock right and writes every change to History and the
// Activity Log. Prices and the discount are Super Admin only.
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLiveCampaigns } from '../../contexts/CampaignContext';
import { MoneyInput } from '../shared/MoneyInput';
import { AddressFormFields } from '../checkout/AddressFormFields';
import { useToast } from '../../hooks/useToast';
import { formatTaka } from '../../lib/format';
import { useSellableOptions } from '../../lib/sellable';
import { productSearchGroups, searchProductGroups, type SellableOption } from '../../lib/manualOrderSearch';
import { BottleIcon, ProductResults } from './ManualOptionPicker';
import { itemsWord } from '../../lib/newOrderLook';
import { useListKeyboard } from './useListKeyboard';
import {
  adminEditOrder,
  buildOrderChanges,
  draftFromOrder,
  draftTotals,
  EDITABLE_PAYMENT_METHODS,
  stockProblems,
  type EditDraft,
} from '../../lib/orderEdit';
import { PaymentSection, PaymentSummaryRows } from './PaymentSection';
import { AdminIcon } from './ui/AdminIcon';
import { advanceLineLabel } from '../../lib/advanceDiscount';
import { PAYMENT_METHOD_LABELS } from '../../lib/orderStatus';
import { planPayment, type CollectMode } from '../../lib/paymentPlan';
import { addOrderPayment, summarizePayments, type OrderPayment, type PaymentMethodId } from '../../lib/payments';
import { adminSetCollectMode, adminSetOrderPaymentMethod, adminSetOrderSource, isCollectModeReady } from '../../lib/orders';
import type { DeliveryAddress } from '../../features/checkout/types';
import type { OrderWithDetails } from '../../types';
import { useProducts } from '../../contexts/ProductContext';
import { fetchPackUnits, packKey, type PackUnit } from '../../lib/inventory/api';
import { PackStockLine, useStockUnitsMap } from './PackStockLine';
import { MANUAL_ORDER_SOURCES, ORDER_SOURCE_LABELS, isHandOverSource, isKaarbarOrder, type StockWarning } from '../../lib/manualOrders';
import type { OrderSource } from '../../types';
import { ConfirmDialog } from '../shared/ConfirmDialog';
import { useAuth } from '../../contexts/AuthContext';
import { belowCostText, type BelowCostInput } from '../../lib/smart/belowCost';
import { useBelowCost } from '../../lib/smart/useBelowCost';
import '../../styles/adminSmart.css';
import '../../styles/fix166.css';
import '../../styles/fix169.css';
import { Toggle } from './edit-sheets/SheetChrome';
import { applyStoreWalletToOrder, fetchOrderStoreWallet, type OrderStoreWallet } from '../../lib/storeWallet';
import { orderDateProblem, orderDhakaDate, setOrderDate, useOwnerUseAccess } from '../../lib/ownerUse';
import { OrderDateField } from './OwnerUseParts';

/** The sources Edit order offers: the manual ones, plus the order's own
 *  when it is not one of them (a web order). */
function sourceChoices(current: OrderSource): { id: OrderSource; label: string }[] {
  if (MANUAL_ORDER_SOURCES.some((o) => o.id === current)) return MANUAL_ORDER_SOURCES;
  return [{ id: current, label: ORDER_SOURCE_LABELS[current] }, ...MANUAL_ORDER_SOURCES];
}

/** What the page around the form shows (the buttons, the phone's bar). */
export interface EditOrderState {
  canSave: boolean;
  isSaving: boolean;
  total: number | null;
  items: number;
}

interface EditOrderFormProps {
  order: OrderWithDetails;
  isAdmin: boolean;
  /** The page's Save changes button submits this form by id. */
  formId: string;
  onState: (state: EditOrderState) => void;
  /** Fix 169: where the order date is drawn (the page's top bar). */
  dateSlot: HTMLElement | null;
  /** Batch 32: the order's payments (null before migration-033) and whether
   *  this person may record one ("Change order status"). */
  payments: OrderPayment[] | null;
  canAddPayment: boolean;
  /** Nothing changed: leave without saving. */
  onUnchanged: () => void;
  onSaved: () => Promise<void> | void;
}

const emptyErrors = {};

/**
 * Batch 32 Part 3: the form of the Edit order page
 * (/admin/orders/:orderNumber/edit) — the Batch 30 sheet's form, unchanged
 * inside; the page around it has the Back and Save changes buttons.
 */
export function EditOrderForm({ order, isAdmin, formId, onState, dateSlot, payments, canAddPayment, onUnchanged, onSaved }: EditOrderFormProps) {
  const { showToast } = useToast();
  const { stockFor } = useSellableOptions();
  const { settings, products, adminVariantsFor, refreshProducts } = useProducts();
  // Batch 39: while Inventory mode is On the database checks stock in lots
  // and asks "sell anyway?"; the shop's number is not the limit here.
  const inventoryOn = settings.inventory_mode === 'true';
  const [packs, setPacks] = useState<Map<string, PackUnit>>(new Map());
  // Batch 62: units in lots for the "Stock: 1 bottle (473 ml)" line.
  const stockUnits = useStockUnitsMap();
  const [pendingWarnings, setPendingWarnings] = useState<StockWarning[] | null>(null);
  useEffect(() => {
    let alive = true;
    void fetchPackUnits().then((map) => {
      if (alive) setPacks(map);
    });
    return () => {
      alive = false;
    };
  }, []);
  const [draft, setDraft] = useState<EditDraft | null>(null);
  // Batch 43 Part 3: "Below cost" under a line priced under the landed cost
  // of the lot that sells next. Taka only for "View profit & costs"; it
  // never blocks saving.
  const { can, session } = useAuth();
  const canSeeCost = can('view_profit_costs');
  const belowInputs = useMemo<BelowCostInput[]>(
    () =>
      (draft?.items ?? []).map((i) => ({
        key: i.key,
        product_id: i.productId,
        variant_id: i.variantId,
        sold_unit: i.soldUnit ?? null,
        price: i.unitPrice,
        quantity: i.quantity,
      })),
    [draft]
  );
  const belowCost = useBelowCost(belowInputs, true);
  const [query, setQuery] = useState('');
  // Fix 169: these two boxes open from a small link; one that already holds
  // something is always open.
  const [altOpen, setAltOpen] = useState(false);
  const [courierNoteOpen, setCourierNoteOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Fix 72.9: the order date (Super Admin, once migration-067 is run).
  const dateAccess = useOwnerUseAccess(session?.user.id ?? null);
  const showOrderDate = isAdmin && dateAccess?.ready === true;
  const savedDate = orderDhakaDate(order.created_at);
  const [orderDate, setOrderDateValue] = useState(savedDate);
  const [dateError, setDateError] = useState<string | null>(null);
  const dateChanged = showOrderDate && orderDate !== savedDate;
  const dateProblem = dateChanged ? orderDateProblem(orderDate) : null;
  // Batch 32 Part 1: the payment section.
  const [paidNowInput, setPaidNowInput] = useState('');
  const [paidMethod, setPaidMethod] = useState<PaymentMethodId | null>(null);
  const [paidTrxId, setPaidTrxId] = useState('');
  const [collectMode, setCollectMode] = useState<CollectMode>('cod');
  const [payLaterReady, setPayLaterReady] = useState(true);

  // A fresh draft for the order the page opened.
  useEffect(() => {
    setDraft(draftFromOrder(order, stockFor));
    setQuery('');
    setError(null);
    setPaidNowInput('');
    setPaidMethod(null);
    setPaidTrxId('');
    setCollectMode(order.collect_mode);
    void isCollectModeReady().then(setPayLaterReady);
    // stockFor changes identity with the product list; the draft is only
    // built when the page opens, never under Naeem's fingers.
  }, [order]);

  const holdsStock = order.status !== 'cancelled';
  const problems = useMemo(
    () => (draft && !inventoryOn ? stockProblems(draft, holdsStock) : new Map<string, number>()),
    [draft, holdsStock, inventoryOn]
  );
  const totals = draft ? draftTotals(draft) : null;
  // Batch 47: each product once; a product with sizes opens the same size
  // picker as New order (its own size first, like the shop).
  // Batch 66: sale prices (live campaigns) are the list prices offered.
  const liveCampaigns = useLiveCampaigns();
  const sellableProducts = useMemo(
    () => productSearchGroups(products, adminVariantsFor),
    [products, adminVariantsFor, liveCampaigns]
  );
  const results = useMemo(() => searchProductGroups(sellableProducts, query, 12), [query, sellableProducts]);
  // Batch 64: arrow keys and Enter in the results (taps work as before).
  const productKeys = useListKeyboard(results.length, true);

  const alreadyPaid = payments ? summarizePayments(order.total, payments).paid : 0;
  const plan = totals
    ? planPayment({ total: totals.total, paidNowInput, mode: collectMode, alreadyPaid, formatMoney: formatTaka })
    : null;
  const methodMissing = plan !== null && plan.paidNow > 0 && paidMethod === null;
  const paymentReady = payments !== null;

  // Batch 60: "Use wallet balance" — wallet money taken when Save is
  // pressed, up to what the order still owes after the money paid now.
  const [storeWallet, setStoreWallet] = useState<OrderStoreWallet | null>(null);
  const [useStore, setUseStore] = useState(false);
  useEffect(() => {
    let alive = true;
    setUseStore(false);
    void fetchOrderStoreWallet(order.id).then((w) => {
      if (alive) setStoreWallet(w);
    });
    return () => {
      alive = false;
    };
  }, [order.id]);

  const update = (patch: Partial<EditDraft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const updateItem = (key: string, patch: Partial<EditDraft['items'][number]>) =>
    setDraft((d) => (d ? { ...d, items: d.items.map((i) => (i.key === key ? { ...i, ...patch } : i)) } : d));
  const removeItem = (key: string) => setDraft((d) => (d ? { ...d, items: d.items.filter((i) => i.key !== key) } : d));

  const addItem = (opt: SellableOption, quantity = 1) => {
    setDraft((d) => {
      if (!d) return d;
      const existing = d.items.find((i) => i.productId === opt.productId && i.variantId === opt.variantId);
      if (existing) {
        return { ...d, items: d.items.map((i) => (i.key === existing.key ? { ...i, quantity: i.quantity + quantity } : i)) };
      }
      const pack = packs.get(packKey(opt.productId, opt.variantId));
      return {
        ...d,
        items: [
          ...d.items,
          {
            key: `new-${opt.key}-${Date.now()}`,
            id: null,
            productId: opt.productId,
            variantId: opt.variantId,
            productName: opt.productName,
            variantLabel: opt.variantLabel,
            imageUrl: opt.imageUrl,
            listPrice: opt.listPrice,
            unitPrice: opt.listPrice,
            quantity,
            originalQuantity: 0,
            originalUnitPrice: opt.listPrice,
            stockQuantity: opt.stockQuantity,
            packSize: pack?.pack_size ?? 1,
            stockUnit: pack?.stock_unit ?? 'pcs',
            packListPrice: opt.listPrice,
            soldUnit: null,
          },
        ],
      };
    });
    setQuery('');
  };

  /** Batch 39: a NEW line of a product with a pack size can be sold in
   *  loose units — price per unit = pack price ÷ pack size. */
  const setItemSoldUnit = (key: string, unit: 'pcs' | 'ml' | 'g' | 'tab' | null) =>
    setDraft((d) => {
      if (!d) return d;
      return {
        ...d,
        items: d.items.map((i) => {
          if (i.key !== key || i.id !== null) return i;
          const packPrice = i.packListPrice ?? i.listPrice;
          const listPrice = unit ? Math.round((packPrice / (i.packSize ?? 1)) * 100) / 100 : packPrice;
          return { ...i, soldUnit: unit, listPrice, unitPrice: listPrice, originalUnitPrice: listPrice, quantity: 1 };
        }),
      };
    });

  const address: DeliveryAddress = draft
    ? {
        fullName: draft.customerName,
        phone: draft.phone,
        division: draft.division,
        district: draft.district,
        thana: draft.thana,
        fullAddress: draft.addressLine,
      }
    : { fullName: '', phone: '', division: '', district: '', thana: '', fullAddress: '' };

  const canSave =
    draft !== null &&
    !isSaving &&
    draft.items.length > 0 &&
    problems.size === 0 &&
    draft.customerName.trim() !== '' &&
    draft.addressLine.trim() !== '' &&
    Number.isFinite(Number(draft.deliveryFee)) &&
    Number(draft.deliveryFee) >= 0 &&
    Number.isFinite(Number(draft.discount)) &&
    Number(draft.discount) >= 0 &&
    (plan === null || plan.error === null) &&
    !methodMissing &&
    dateProblem === null;

  /** What "Use wallet balance" takes (0 when off). */
  const storeToUse = (paidNow: number): number => {
    if (!useStore || !storeWallet || !totals || order.status === 'cancelled' || order.status === 'returned') return 0;
    const owed = Math.round((totals.total - alreadyPaid - paidNow) * 100) / 100;
    return Math.max(0, Math.min(storeWallet.balance, owed));
  };

  const save = async (allowShort = false) => {
    if (!draft || !canSave) return;
    const changes = buildOrderChanges(order, draft, isAdmin);
    if (allowShort) changes.allow_short = true;
    const modeChanged = collectMode !== order.collect_mode;
    const sourceChanged = draft.source !== order.source;
    const methodChanged = draft.paymentMethod !== order.payment_method;
    const paidNow = plan?.paidNow ?? 0;
    const fromStore = storeToUse(paidNow);
    if (Object.keys(changes).length === 0 && !modeChanged && !sourceChanged && !methodChanged && !dateChanged && paidNow <= 0 && fromStore <= 0) {
      showToast('Nothing changed');
      onUnchanged();
      return;
    }
    setIsSaving(true);
    setError(null);
    const fail = (message: string) => {
      setIsSaving(false);
      setError(message);
      showToast(message, 'error');
    };
    // Fix 72.9: first, so a refused date (locked month) changes nothing else.
    if (dateChanged) {
      const result = await setOrderDate(order.id, orderDate);
      if (result.error) {
        setDateError(result.error);
        return fail(result.error);
      }
    }
    if (sourceChanged) {
      const result = await adminSetOrderSource(order.id, draft.source);
      if (result.error) return fail(result.error);
    }
    // Batch 48: first, so the discount below is compared with what is saved.
    if (methodChanged && (draft.paymentMethod === 'cod' || draft.paymentMethod === 'bkash' || draft.paymentMethod === 'nagad')) {
      const result = await adminSetOrderPaymentMethod(order.id, draft.paymentMethod);
      if (result.error) return fail(result.error);
    }
    if (Object.keys(changes).length > 0) {
      const result = await adminEditOrder(order.id, changes);
      if (result.stockWarnings) {
        setIsSaving(false);
        setPendingWarnings(result.stockWarnings);
        return;
      }
      if (result.error) return fail(result.error);
    }
    if (modeChanged) {
      const result = await adminSetCollectMode(order.id, collectMode);
      if (result.error) return fail(result.error);
    }
    if (paidNow > 0 && paidMethod) {
      const result = await addOrderPayment(order.id, {
        amount: paidNow,
        method: paidMethod,
        trxId: paidTrxId,
        paidAt: null,
        note: '',
        kind: 'payment',
      });
      if (result.error) return fail(result.error);
    }
    if (fromStore > 0) {
      const used = await applyStoreWalletToOrder(order.id, fromStore);
      if (!used.ok) return fail(used.error ?? 'The wallet was not used.');
    }
    setIsSaving(false);
    showToast('Order updated');
    // Fix 165: only the stock of the products that were or are on this
    // order changed: those are read again, quietly (not the whole product
    // list, and the return to the order page does not wait for it).
    const touched = [...order.items.map((i) => i.product_id), ...draft.items.map((i) => i.productId)];
    void refreshProducts(touched.filter((id): id is string => typeof id === 'string'));
    await onSaved();
  };

  const shownTotal = totals ? totals.total : null;
  const lineCount = draft ? draft.items.length : 0;
  useEffect(() => {
    onState({ canSave, isSaving, total: shownTotal, items: lineCount });
  }, [canSave, isSaving, shownTotal, lineCount, onState]);

  const altShown = altOpen || (draft?.altPhone ?? '').trim() !== '' || (order.alt_phone ?? '').trim() !== '';
  const courierNoteShown = courierNoteOpen || (draft?.courierNote ?? '').trim() !== '' || (order.courier_note ?? '').trim() !== '';

  return (
    <>
      {dateSlot &&
        showOrderDate &&
        createPortal(
          <OrderDateField
            id="edit-order-date"
            value={orderDate}
            onChange={(next) => {
              setOrderDateValue(next);
              setDateError(null);
            }}
            error={dateError ?? dateProblem}
          />,
          dateSlot
        )}
      {draft && totals && (
        <form
          id={formId}
          className="form edit-order f96-no n66 n66-order e69"
          data-testid="edit-order-sheet"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {/* ------------------------------------------------ Customer */}
          <section className="f96-card n66-card e69-cust" aria-labelledby="edit-order-h-customer">
            <div className="n66-h">
              <i className="n66-mk n66-blue" aria-hidden="true" />
              <h2 id="edit-order-h-customer">Customer</h2>
            </div>
            {(['contact', 'address'] as const).map((part) => (
              <AddressFormFields
                key={part}
                part={part}
                form={address}
                errors={emptyErrors}
                idPrefix="edit-order"
                staffWords
                onChange={(patch) =>
                  update({
                    ...(patch.fullName !== undefined ? { customerName: patch.fullName } : {}),
                    ...(patch.phone !== undefined ? { phone: patch.phone } : {}),
                    ...(patch.division !== undefined ? { division: patch.division } : {}),
                    ...(patch.district !== undefined ? { district: patch.district } : {}),
                    ...(patch.thana !== undefined ? { thana: patch.thana } : {}),
                    ...(patch.fullAddress !== undefined ? { addressLine: patch.fullAddress } : {}),
                  })
                }
              />
            ))}
            {/* Batch 47: Shop/in person is handed over by hand — picking it
                sets the delivery fee to 0 (he can still type another). */}
            <div className="form-field">
              <span className="form-label">Order from</span>
              {isKaarbarOrder(order) ? (
                // Batch 74: an old Kaarbar bill stays a Kaarbar order.
                <p className="form-hint" data-testid="edit-order-source">
                  Kaarbar (old bill). This can&apos;t be changed.
                </p>
              ) : (
                <div className="chip-group e69-src" role="group" aria-label="Order source" data-testid="edit-order-source">
                  {sourceChoices(order.source).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`chip-select${draft.source === opt.id ? ' chip-select--on' : ''}`}
                      aria-pressed={draft.source === opt.id}
                      onClick={() => update({ source: opt.id, ...(isHandOverSource(opt.id) && opt.id !== draft.source ? { deliveryFee: '0' } : {}) })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {altShown && (
              <div className="form-field">
                <label className="form-label" htmlFor="edit-order-alt-phone">
                  Another phone (optional)
                </label>
                <input
                  id="edit-order-alt-phone"
                  type="tel"
                  inputMode="tel"
                  className="form-input"
                  value={draft.altPhone}
                  onChange={(e) => update({ altPhone: e.target.value })}
                  placeholder="Another number to call"
                  autoComplete="off"
                  autoFocus={altOpen && draft.altPhone === ''}
                />
              </div>
            )}
            {courierNoteShown && (
              <div className="form-field">
                <label className="form-label" htmlFor="edit-order-courier-note">
                  Note for the courier (optional)
                </label>
                <input
                  id="edit-order-courier-note"
                  type="text"
                  className="form-input"
                  placeholder="e.g. Call before delivery"
                  value={draft.courierNote}
                  onChange={(e) => update({ courierNote: e.target.value })}
                  autoFocus={courierNoteOpen && draft.courierNote === ''}
                />
              </div>
            )}
            {(!altShown || !courierNoteShown) && (
              <div className="n66-lks">
                {!altShown && (
                  <button type="button" className="n66-lk" onClick={() => setAltOpen(true)} data-testid="edit-order-add-phone">
                    + Another phone
                  </button>
                )}
                {!courierNoteShown && (
                  <button type="button" className="n66-lk" onClick={() => setCourierNoteOpen(true)} data-testid="edit-order-add-courier-note">
                    + Courier note
                  </button>
                )}
              </div>
            )}
          </section>

          {/* --------------------------------------------------- Items */}
          <section className="n66-items e69-items" aria-labelledby="edit-order-h-items">
            <div className="n66-ptitle">
              <h2 id="edit-order-h-items">Items</h2>
              <span className="n66-ptitle__m">{itemsWord(draft.items.length)}</span>
            </div>
            <div className="search-bar edit-order__search">
              <svg className="search-bar__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="11" cy="11" r="8" />
                <path d="M21 21l-4.35-4.35" />
              </svg>
              <input
                type="search"
                className="search-bar__input"
                placeholder="Add a product"
                aria-label="Add a product"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  productKeys.reset();
                }}
                autoComplete="off"
                {...productKeys.inputProps}
              />
            </div>
            <ProductResults results={results} onAdd={addItem} className="picker-sheet__list edit-order__results" photos keyboard={productKeys} />
            <ul className="edit-order__items n66-its">
              {draft.items.map((item) => {
                const limit = problems.get(item.key);
                const below = belowCostText(belowCost.get(item.key), canSeeCost);
                return (
                  <li key={item.key} className="n66-it" data-testid="edit-order-item">
                    <span className="nord-thumb nord-thumb--sm">
                      {item.imageUrl ? <img loading="lazy" src={item.imageUrl} alt="" width={44} height={44} decoding="async" /> : <BottleIcon />}
                    </span>
                    <div className="nord-line__mid">
                      <span className="nord-line__name">{item.productName}</span>
                      {item.variantLabel && <span className="checkout-cart__variant">{item.variantLabel}</span>}
                      <PackStockLine units={stockUnits} productId={item.productId} variantId={item.variantId} />
                      {item.id === null && (item.packSize ?? 1) > 1 && (
                        <div className="chip-group" role="group" aria-label={`Sell ${item.productName} in`} data-testid="edit-line-sold-unit">
                          <button
                            type="button"
                            className={`chip-select${!item.soldUnit ? ' chip-select--on' : ''}`}
                            aria-pressed={!item.soldUnit}
                            onClick={() => setItemSoldUnit(item.key, null)}
                          >
                            Packs ({item.packSize} {item.stockUnit})
                          </button>
                          <button
                            type="button"
                            className={`chip-select${item.soldUnit ? ' chip-select--on' : ''}`}
                            aria-pressed={Boolean(item.soldUnit)}
                            onClick={() => setItemSoldUnit(item.key, item.stockUnit ?? 'pcs')}
                          >
                            Loose {item.stockUnit}
                          </button>
                        </div>
                      )}
                      {item.soldUnit && <span className="checkout-cart__variant">Sold in loose {item.soldUnit}, price per {item.soldUnit}</span>}
                      {!isAdmin && <span className="checkout-cart__variant">{formatTaka(item.unitPrice)} each</span>}
                      {below && (
                        <span className="smart-below" role="status" data-testid="edit-line-below-cost">
                          {below}
                        </span>
                      )}
                      {limit !== undefined && (
                        <span className="edit-order__stock" role="alert">
                          Only {limit} in stock
                        </span>
                      )}
                    </div>
                    <div className="n66-it__qty">
                      {item.soldUnit ? (
                        <label className="manual-order-line__units">
                          <input
                            className="form-input"
                            type="number"
                            min="1"
                            step="1"
                            inputMode="numeric"
                            value={item.quantity}
                            onChange={(e) => updateItem(item.key, { quantity: Math.max(1, Math.floor(Number(e.target.value) || 1)) })}
                            aria-label={`Loose ${item.soldUnit} of ${item.productName}`}
                            data-testid="edit-order-units"
                          />
                          <span className="checkout-cart__variant">{item.soldUnit}</span>
                        </label>
                      ) : (
                        <div className="checkout-cart__stepper">
                          <button
                            type="button"
                            className="checkout-cart__step-btn"
                            aria-label={`Decrease quantity of ${item.productName}`}
                            onClick={() => updateItem(item.key, { quantity: Math.max(1, item.quantity - 1) })}
                          >
                            &minus;
                          </button>
                          <span className="checkout-cart__step-count" data-testid="edit-order-qty">
                            {item.quantity}
                          </span>
                          <button
                            type="button"
                            className="checkout-cart__step-btn"
                            aria-label={`Increase quantity of ${item.productName}`}
                            onClick={() => updateItem(item.key, { quantity: item.quantity + 1 })}
                          >
                            +
                          </button>
                        </div>
                      )}
                    </div>
                    <div className="n66-it__price">
                      {isAdmin && (
                        <MoneyInput
                          min="0"
                          className="manual-order-line__price-input"
                          value={item.unitPrice}
                          aria-label={`Price of ${item.productName}`}
                          onChange={(e) => {
                            const value = Number(e.target.value);
                            updateItem(item.key, { unitPrice: Number.isFinite(value) && value >= 0 ? value : 0 });
                          }}
                        />
                      )}
                    </div>
                    <span className="nord-line__total">{formatTaka(item.unitPrice * item.quantity)}</span>
                    <button
                      type="button"
                      className="nord-line__remove n66-x"
                      onClick={() => removeItem(item.key)}
                      disabled={draft.items.length === 1}
                      aria-label={`Remove ${item.productName}`}
                    >
                      <AdminIcon name="close" className="adm-icon--sm" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>

          {/* ------------------------------------ Delivery and payment */}
          <section className="f96-card n66-card n66-paycard e69-pay" aria-labelledby="edit-order-h-pay">
            <div className="n66-h">
              <i className="n66-mk n66-grn" aria-hidden="true" />
              <h2 id="edit-order-h-pay">Delivery and payment</h2>
            </div>
            <div className={isAdmin ? 'nord-pair nord-pair--keep' : undefined}>
              <div className="form-field">
                <label className="form-label" htmlFor="edit-order-fee">
                  Delivery fee
                </label>
                <MoneyInput id="edit-order-fee" min="0" value={draft.deliveryFee} onChange={(e) => update({ deliveryFee: e.target.value })} />
              </div>
              {isAdmin && (
                <div className="form-field">
                  <label className="form-label" htmlFor="edit-order-discount">
                    Discount
                  </label>
                  <MoneyInput id="edit-order-discount" min="0" value={draft.discount} onChange={(e) => update({ discount: e.target.value })} />
                </div>
              )}
            </div>
            {isAdmin && Number(draft.discount) > 0 && (
              <div className="form-field">
                <label className="form-label" htmlFor="edit-order-discount-note">
                  Reason for the discount (optional)
                </label>
                <input
                  id="edit-order-discount-note"
                  type="text"
                  className="form-input"
                  value={draft.discountNote}
                  onChange={(e) => update({ discountNote: e.target.value })}
                />
              </div>
            )}

            {EDITABLE_PAYMENT_METHODS.includes(order.payment_method) && (
              <div className="form-field">
                <span className="form-label" id="edit-order-method-label">
                  Payment method
                </span>
                <div className="chip-group e69-method" role="group" aria-labelledby="edit-order-method-label" data-testid="edit-order-method">
                  {EDITABLE_PAYMENT_METHODS.map((method) => (
                    <button
                      key={method}
                      type="button"
                      className={`chip-select${draft.paymentMethod === method ? ' chip-select--on' : ''}`}
                      aria-pressed={draft.paymentMethod === method}
                      onClick={() => update({ paymentMethod: method })}
                    >
                      {method === 'cod' ? 'Cash on Delivery' : PAYMENT_METHOD_LABELS[method]}
                    </button>
                  ))}
                </div>
                {draft.advanceDiscount > 0 && draft.paymentMethod === 'cod' && order.payment_method !== 'cod' && (
                  <p className="form-hint" role="status" data-testid="edit-order-advance-removed">
                    The advance payment discount ({formatTaka(draft.advanceDiscount)}) comes off. The total goes up by that much.
                  </p>
                )}
              </div>
            )}

            {paymentReady && plan && (
              <>
                <PaymentSection
                  idPrefix="edit-order"
                  total={totals.total}
                  plan={plan}
                  alreadyPaid={alreadyPaid}
                  canAddPayment={canAddPayment}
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
                {storeWallet && !isKaarbarOrder(order) && (storeWallet.onOrder > 0 || storeWallet.balance > 0) && (
                  <div className="form-field" data-testid="edit-order-use-wallet">
                    {storeWallet.onOrder > 0 && <p className="form-hint">Paid from wallet {formatTaka(storeWallet.onOrder)}</p>}
                    {storeWallet.balance > 0 && order.status !== 'cancelled' && order.status !== 'returned' && (
                      <>
                        <div className="order-admin-detail__field-row">
                          <span className="form-label" style={{ margin: 0 }}>
                            Use wallet balance ({formatTaka(storeWallet.balance)})
                          </span>
                          <Toggle checked={useStore} onChange={setUseStore} label="Use wallet balance" />
                        </div>
                        {useStore && <p className="form-hint">From wallet {formatTaka(storeToUse(plan.paidNow))} when you save</p>}
                      </>
                    )}
                  </div>
                )}
              </>
            )}

            <div className="nord-div" />
            <div className="nord-kv">
              <span>Subtotal</span>
              <b>{formatTaka(totals.subtotal)}</b>
            </div>
            <div className="nord-kv">
              <span>Delivery</span>
              <b>{formatTaka(totals.deliveryFee)}</b>
            </div>
            {totals.discount > 0 && (
              <div className="nord-kv">
                <span>Discount</span>
                <b>-{formatTaka(totals.discount)}</b>
              </div>
            )}
            {totals.advanceDiscount > 0 && (
              <div className="nord-kv" data-testid="edit-order-advance">
                <span>{advanceLineLabel(order.advance_discount_type, order.advance_discount_value)}</span>
                <b>-{formatTaka(totals.advanceDiscount)}</b>
              </div>
            )}
            <div className="nord-kv nord-kv--total">
              <span>New total</span>
              <b data-testid="edit-order-total">{formatTaka(totals.total)}</b>
            </div>
            {paymentReady && plan && (
              <div className="nord-cod" aria-live="polite" data-testid="payment-summary">
                <PaymentSummaryRows plan={plan} alreadyPaid={alreadyPaid} rowClass="nord-kv" strongClass="nord-kv--strong" courierLabel="Courier collects" hideZero />
              </div>
            )}
            {order.status === 'cancelled' && <p className="form-hint">This order is cancelled, so no stock moves.</p>}
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <span className="adm-only-desktop e69-save">
              <button type="submit" className="f96-go" disabled={!canSave} aria-busy={isSaving || undefined}>
                {isSaving ? <span className="spinner" aria-hidden="true" /> : 'Save changes'}
              </button>
            </span>
          </section>
        </form>
      )}
      <ConfirmDialog
        isOpen={pendingWarnings !== null}
        title="Not in stock. Sell anyway?"
        message={`${(pendingWarnings ?? [])
          .map((w) => {
            const unit = w.unit ? ` ${w.unit}` : '';
            return `${w.product_name}${w.variant_label ? ` (${w.variant_label})` : ''}: only ${w.available}${unit} in stock, ${w.requested}${unit} needed`;
          })
          .join('. ')}. The units that are there are taken; the missing ones are listed in Inventory → Sold without stock until the next lot arrives.`}
        confirmLabel="Sell anyway"
        cancelLabel="Go back"
        danger={false}
        onConfirm={async () => {
          setPendingWarnings(null);
          await save(true);
        }}
        onClose={() => setPendingWarnings(null)}
      />
    </>
  );
}
