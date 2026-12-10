// Batch 37: what one printed invoice says, worked out from a saved order
// (admin) or the checkout snapshot (the customer's "Download invoice").
// Pure code — the PDF drawing lives in renderInvoice.ts.
import type { OrderWithDetails } from '../../types';
import type { OrderSnapshot } from '../../features/checkout/types';
import { codAmountFor, normalizeCollectMode } from '../../../supabase/functions/_shared/cod';
import { PAYMENT_METHOD_NAMES, summarizePayments, type OrderPayment } from '../payments';
import { formatInvoicePhone } from './invoiceShop';
import { amountInWords } from './amountInWords';
import { lineNameWithUnits, orderItemCount, soldInUnits } from '../orderLines';
import { sendsByCourier } from '../manualOrders';
import { WALLET_NAMES, advanceLineLabel, isWalletMethod, orderDiscountParts } from '../advanceDiscount';
import { groupOrderLines } from '../cartBundles';

/** Steadfast parcels are booked as their standard home delivery. */
export const STEADFAST_DELIVERY_TYPE = 'Regular';

export interface InvoiceLine {
  name: string;
  /** The real price of one (list price). */
  unitPrice: number;
  quantity: number;
  /** Total taken off this line (0 when sold at list price). */
  discount: number;
  /** What the line costs — the order's own line total. */
  amount: number;
}

export interface InvoiceMoneyRow {
  label: string;
  amount: number;
  /** Printed with a minus sign. */
  minus: boolean;
}

export interface InvoiceData {
  /** 'customer' (the shopper's own copy) shows the order number where the
   *  admin copy shows the consignment, and never staff instructions. */
  audience: 'admin' | 'customer';
  orderNumber: string;
  invoiceNumber: string;
  /** "06 Oct 2026" (Dhaka time). */
  date: string;
  /** Pieces in the parcel. */
  itemCount: number;
  consignmentId: string | null;
  /** Batch 47: handed over in person (Shop/in person, hand delivered) —
   *  the label shows the order number, never "Book with Steadfast". */
  byHand?: boolean;
  trackingCode: string | null;
  deliveryType: string;
  customer: {
    name: string;
    phone: string;
    /** The street part of the address. */
    addressLine: string;
    /** "Thana, District" (blank parts left out). */
    area: string;
  };
  paymentLabel: string;
  lines: InvoiceLine[];
  subtotal: number;
  deliveryFee: number;
  /** The promo code's / hand-typed discount (not the advance part). */
  discount: number;
  /** Batch 48: the advance-payment discount (bKash / Nagad), its own row
   *  when more than 0, and that row's label. */
  advanceDiscount?: number;
  advanceLabel?: string;
  total: number;
  /** "Paid in advance" rows (one per method), refunds, courier. */
  paidRows: InvoiceMoneyRow[];
  /** The dark COD panel on the label. */
  cod: { amount: number; note: string };
  /** The last, bold totals row. */
  finalRow: { label: string; amount: number };
  amountInWords: string;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** ৳ amounts the Bangladeshi way: 1,20,450 — decimals only when there are any. */
export function invoiceMoney(amount: number): string {
  const negative = amount < 0;
  const abs = Math.abs(round2(amount));
  const whole = Math.floor(abs);
  const paisa = Math.round((abs - whole) * 100);
  const digits = String(whole);
  let grouped = digits;
  if (digits.length > 3) {
    let head = digits.slice(0, -3);
    const pairs: string[] = [];
    while (head.length > 2) {
      pairs.unshift(head.slice(-2));
      head = head.slice(0, -2);
    }
    if (head) pairs.unshift(head);
    grouped = `${pairs.join(',')},${digits.slice(-3)}`;
  }
  const text = paisa > 0 ? `${grouped}.${String(paisa).padStart(2, '0')}` : grouped;
  return `${negative ? '−' : ''}৳${text}`;
}

export function invoiceDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', {
    timeZone: 'Asia/Dhaka',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function areaOf(thana: string, district: string): string {
  return [thana, district].map((v) => (v ?? '').trim()).filter((v) => v !== '').join(', ');
}

/** The one address text both the label and "Billed to" print. */
export function fullAddress(customer: InvoiceData['customer']): string {
  return [customer.addressLine.trim(), customer.area].filter((v) => v !== '').join(', ');
}

function lineOf(name: string, variant: string | null | undefined, listPrice: number | undefined, unitPrice: number, quantity: number, amount: number): InvoiceLine {
  const list = listPrice !== undefined && listPrice > unitPrice ? listPrice : unitPrice;
  return {
    name: variant ? `${name} (${variant})` : name,
    unitPrice: list,
    quantity,
    discount: round2((list - unitPrice) * quantity),
    amount,
  };
}

/** Batch 81: a bundle prints as ONE line, "Hair Care Bundle (3 products):
 *  Shampoo, Conditioner, Hair Mask", at the bundle price; never its
 *  products with their split prices. */
function bundleLine(name: string, productNames: readonly string[], quantity: number, total: number): InvoiceLine {
  const q = Math.max(1, quantity);
  const count = productNames.length;
  return {
    name: `${name} (${count} ${count === 1 ? 'product' : 'products'}): ${productNames.join(', ')}`,
    unitPrice: round2(total / q),
    quantity: q,
    discount: 0,
    amount: round2(total),
  };
}

function codNote(due: number, payLater: boolean): string {
  if (due <= 0) return 'Paid, do not collect';
  if (payLater) return 'Customer pays later';
  return 'Cash on delivery';
}

/**
 * The admin invoice for a saved order. `payments` is null before
 * migration-033 (no payments table) — then "paid" follows the old
 * payment_status column, exactly like the COD rule does.
 */
export function invoiceFromOrder(order: OrderWithDetails, payments: OrderPayment[] | null): InvoiceData {
  const total = Number(order.total);
  const summary = payments ? summarizePayments(total, payments) : null;
  const due = summary ? summary.due : order.payment_status === 'paid' ? 0 : total;
  const payLater = normalizeCollectMode(order.collect_mode) === 'pay_later';
  const collect = codAmountFor(order, summary ? summary.due : null);

  const paidRows: InvoiceMoneyRow[] = [];
  const advanceMethods: string[] = [];
  if (payments) {
    const byMethod = new Map<string, number>();
    let courier = 0;
    let refunded = 0;
    let fromStore = 0;
    for (const p of payments) {
      // Batch 60: the wallet's own row (its money back on a cancelled or
      // edited order is not a refund).
      if (p.method === 'store_wallet') fromStore += p.kind === 'refund' ? -Number(p.amount) : Number(p.amount);
      else if (p.kind === 'refund') refunded += Number(p.amount);
      else if (p.method === 'cod_steadfast') courier += Number(p.amount);
      else {
        const name = PAYMENT_METHOD_NAMES[p.method] ?? 'Other';
        byMethod.set(name, (byMethod.get(name) ?? 0) + Number(p.amount));
      }
    }
    for (const [name, amount] of byMethod) {
      advanceMethods.push(name);
      paidRows.push({ label: `Paid in advance (${name})`, amount: round2(amount), minus: true });
    }
    if (byMethod.size === 0 && fromStore <= 0) paidRows.push({ label: 'Paid in advance', amount: 0, minus: false });
    if (fromStore > 0) {
      advanceMethods.push('Wallet');
      paidRows.push({ label: 'Paid from wallet', amount: round2(fromStore), minus: true });
    }
    if (courier > 0) paidRows.push({ label: 'Collected by courier', amount: round2(courier), minus: true });
    if (refunded > 0) paidRows.push({ label: 'Refunded', amount: round2(refunded), minus: false });
  } else if (order.payment_status === 'paid') {
    const name = isWalletMethod(order.payment_method) ? WALLET_NAMES[order.payment_method] : order.payment_method === 'cash' ? 'Cash' : 'Paid';
    advanceMethods.push(name);
    paidRows.push({ label: `Paid in advance (${name})`, amount: total, minus: true });
  } else {
    paidRows.push({ label: 'Paid in advance', amount: 0, minus: false });
  }

  const hasAdvance = paidRows.some((r) => r.minus && (r.label.startsWith('Paid in advance') || r.label === 'Paid from wallet'));
  let paymentLabel: string;
  if (due <= 0) paymentLabel = advanceMethods.length > 0 ? `Paid (${advanceMethods.join(', ')})` : 'Paid';
  else if (payLater) paymentLabel = hasAdvance ? 'Advance + pay later' : 'Pay later';
  else if (hasAdvance) paymentLabel = `${advanceMethods.join(', ')} advance + COD`;
  else paymentLabel = 'Cash on delivery';

  const finalRow =
    payLater && due > 0
      ? { label: 'Balance due (pay later)', amount: due }
      : { label: 'Amount to collect', amount: collect };

  return {
    audience: 'admin',
    orderNumber: order.order_number,
    invoiceNumber: `INV-${order.order_number}`,
    date: invoiceDate(order.created_at),
    itemCount: orderItemCount(order.items),
    consignmentId: order.steadfast_consignment_id ? String(order.steadfast_consignment_id).trim() : null,
    byHand: !sendsByCourier(order),
    trackingCode: order.steadfast_tracking_code,
    deliveryType: STEADFAST_DELIVERY_TYPE,
    customer: {
      name: order.customer_name.trim(),
      phone: formatInvoicePhone(order.customer_phone),
      addressLine: order.address_line.trim(),
      area: areaOf(order.thana, order.district),
    },
    paymentLabel,
    lines: groupOrderLines(order.items).map((row) => {
      if (row.kind === 'bundle') {
        return bundleLine(
          row.name,
          row.lines.map((l) => (l.variant_label ? `${l.product_name} (${l.variant_label})` : l.product_name)),
          row.quantity,
          row.total
        );
      }
      const item = row.line;
      // Batch 39: a line sold in loose units prints as one item,
      // "Fish Oil 1000mg — 150 pcs", 1 × the line total.
      return soldInUnits(item)
        ? lineOf(
            lineNameWithUnits(item.variant_label ? `${item.product_name} (${item.variant_label})` : item.product_name, item),
            null,
            round2(Number(item.list_price) * item.quantity),
            Number(item.line_total),
            1,
            Number(item.line_total)
          )
        : lineOf(item.product_name, item.variant_label, item.list_price, Number(item.unit_price), item.quantity, Number(item.line_total));
    }),
    subtotal: Number(order.subtotal),
    deliveryFee: Number(order.delivery_fee),
    discount: orderDiscountParts(order).other,
    advanceDiscount: orderDiscountParts(order).advance,
    advanceLabel: advanceLineLabel(order.advance_discount_type, order.advance_discount_value),
    total,
    paidRows,
    cod: { amount: collect, note: codNote(due, payLater) },
    finalRow,
    amountInWords: amountInWords(total),
  };
}

/** The customer's own copy from the checkout "Order placed" page. A
 *  website bKash / Nagad order is paid in full up front; anything else is
 *  COD. */
export function invoiceFromSnapshot(order: OrderSnapshot): InvoiceData {
  const total = Number(order.total);
  const wallet = isWalletMethod(order.paymentMethod) ? WALLET_NAMES[order.paymentMethod] : null;
  const paidByBkash = wallet !== null;
  // Batch 60: the part paid from the customer's wallet.
  const fromStore = Math.min(Math.max(0, Number(order.storeWallet ?? 0)), total);
  const rest = round2(total - fromStore);
  const due = paidByBkash ? 0 : rest;
  const paidRows: InvoiceMoneyRow[] = [];
  if (wallet && rest > 0) paidRows.push({ label: `Paid in advance (${wallet})`, amount: rest, minus: true });
  if (fromStore > 0) paidRows.push({ label: 'Paid from wallet', amount: fromStore, minus: true });
  if (paidRows.length === 0) paidRows.push({ label: 'Paid in advance', amount: 0, minus: false });
  const paymentLabel =
    fromStore > 0 && rest <= 0
      ? 'Paid (Wallet)'
      : fromStore > 0
        ? wallet
          ? `Paid (Wallet, ${wallet})`
          : 'Wallet + cash on delivery'
        : wallet
          ? `Paid (${wallet})`
          : 'Cash on delivery';
  return {
    audience: 'customer',
    orderNumber: order.orderNumber,
    invoiceNumber: `INV-${order.orderNumber}`,
    date: invoiceDate(order.placedAt),
    itemCount:
      order.items.reduce((n, item) => n + item.quantity, 0) +
      (order.bundles ?? []).reduce((n, b) => n + b.quantity * b.lines.length, 0),
    consignmentId: null,
    trackingCode: null,
    deliveryType: STEADFAST_DELIVERY_TYPE,
    customer: {
      name: order.address.fullName.trim(),
      phone: formatInvoicePhone(order.address.phone),
      addressLine: order.address.fullAddress.trim(),
      area: areaOf(order.address.thana, order.address.district),
    },
    paymentLabel,
    lines: [
      ...order.items.map((item) =>
        lineOf(item.product.name, item.variantLabel, item.listPrice, item.unitPrice, item.quantity, round2(item.unitPrice * item.quantity))
      ),
      ...(order.bundles ?? []).map((b) =>
        bundleLine(
          b.name,
          b.lines.map((l) => (l.label ? `${l.name} (${l.label})` : l.name)),
          b.quantity,
          b.priceAtAdd * b.quantity
        )
      ),
    ],
    subtotal: Number(order.subtotal),
    deliveryFee: Number(order.zone.fee),
    discount: Number(order.discount),
    advanceDiscount: Number(order.advanceDiscount ?? 0),
    advanceLabel: advanceLineLabel(order.advanceRule?.type, order.advanceRule?.value),
    total,
    paidRows,
    cod: { amount: due, note: codNote(due, false) },
    finalRow: { label: 'Amount to collect', amount: due },
    amountInWords: amountInWords(total),
  };
}
