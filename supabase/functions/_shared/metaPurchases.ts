// Fix 168: tells Facebook (Meta Conversions API) about orders taken in chat
// or by phone, which the shop's own Pixel never sees. Plain TypeScript with
// no Deno imports, so vitest tests the same file.
//
// What leaves: order number, time, total, product ids, and the customer's
// phone number only as a SHA-256 hash. Never a name, address or note.
// Website orders are NOT sent here: the Pixel already counts them.

export const META_API_VERSION = 'v25.0';
/** Meta refuses anything older than 7 days; half a day is kept in hand. */
export const MAX_AGE_MS = 6.5 * 86_400_000;
export const MAX_ATTEMPTS = 8;

export type MetaActionSource = 'chat' | 'phone_call';

const ACTION_SOURCE: Readonly<Record<string, MetaActionSource>> = {
  facebook: 'chat',
  whatsapp: 'chat',
  phone: 'phone_call',
};
export const SENT_SOURCES: readonly string[] = Object.keys(ACTION_SOURCE);
export const SENT_STATUSES: readonly string[] = ['confirmed', 'shipped', 'delivered'];

export interface MetaOrder {
  id: string;
  order_number: string;
  source: string;
  status: string;
  customer_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  total: number;
  created_at: string;
  order_items: { product_id: string | null; quantity: number }[];
}

export interface MetaEvent {
  event_name: 'Purchase';
  event_time: number;
  event_id: string;
  action_source: MetaActionSource;
  user_data: { ph: string[]; country: string[] };
  custom_data: {
    currency: 'BDT';
    value: number;
    order_id: string;
    content_type: 'product';
    contents: { id: string; quantity: number }[];
  };
}

/** "+880 1712-345678", "01712345678" and "1712345678" become
 *  "8801712345678"; anything that is not a Bangladeshi mobile is null. */
export function metaPhone(raw: string | null): string | null {
  const digits = (raw ?? '').replace(/\D/g, '').replace(/^00/, '');
  const local = digits.replace(/^880/, '').replace(/^0/, '');
  return /^1[3-9]\d{8}$/.test(local) ? `880${local}` : null;
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The event for one order, or null when it must not be sent. */
export async function metaEventOf(order: MetaOrder, now: Date): Promise<MetaEvent | null> {
  const actionSource = ACTION_SOURCE[order.source];
  const phone = metaPhone(order.customer_phone);
  const at = Date.parse(order.created_at);
  const age = now.getTime() - at;
  const total = Number(order.total);
  if (!actionSource || !phone || !SENT_STATUSES.includes(order.status)) return null;
  if (!Number.isFinite(age) || age < 0 || age > MAX_AGE_MS || !(total > 0)) return null;
  return {
    event_name: 'Purchase',
    event_time: Math.floor(at / 1000),
    event_id: order.order_number,
    action_source: actionSource,
    user_data: { ph: [await sha256Hex(phone)], country: [await sha256Hex('bd')] },
    custom_data: {
      currency: 'BDT',
      value: total,
      order_id: order.order_number,
      content_type: 'product',
      contents: order.order_items
        .filter((i): i is { product_id: string; quantity: number } => i.product_id !== null)
        .map((i) => ({ id: i.product_id, quantity: i.quantity })),
    },
  };
}

export interface MetaStore {
  /** Orders young enough to send, without the ones already sent or given up. */
  waiting: (since: string) => Promise<{ order: MetaOrder; attempts: number }[]>;
  isTest: (order: MetaOrder) => boolean;
  record: (orderId: string, state: 'sent' | 'failed', attempts: number, detail: string) => Promise<void>;
}

export interface MetaConfig {
  pixelId: string;
  token: string;
  /** Only while testing: the code from Events Manager, Test events. */
  testCode?: string;
}

export interface MetaResult {
  sent: number;
  failed: number;
  stopped: string | null;
}

/** Token problems and limits are about the account, not about one order. */
const ACCOUNT_ERROR_CODES = [4, 17, 32, 102, 190, 200, 613];

/** One order per call: Meta refuses a whole batch for one bad event. */
export async function sendMetaPurchases(store: MetaStore, config: MetaConfig, now: Date, post: typeof fetch): Promise<MetaResult> {
  const result: MetaResult = { sent: 0, failed: 0, stopped: null };
  const since = new Date(now.getTime() - MAX_AGE_MS).toISOString();
  for (const { order, attempts } of await store.waiting(since)) {
    if (store.isTest(order)) continue;
    const event = await metaEventOf(order, now);
    if (!event) continue;
    let status = 0;
    let answer: { events_received?: number; error?: { code?: number; message?: string } } = {};
    try {
      const response = await post(`https://graph.facebook.com/${META_API_VERSION}/${encodeURIComponent(config.pixelId)}/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          data: [event],
          access_token: config.token,
          ...(config.testCode ? { test_event_code: config.testCode } : {}),
        }),
        signal: AbortSignal.timeout(10_000),
      });
      status = response.status;
      answer = await response.json();
    } catch {
      result.stopped = 'Facebook did not answer';
      return result;
    }
    if (status === 200 && answer.events_received === 1) {
      await store.record(order.id, 'sent', attempts + 1, '');
      result.sent += 1;
      continue;
    }
    const message = (answer.error?.message ?? `status ${status}`).slice(0, 200);
    if (status >= 500 || status === 429 || ACCOUNT_ERROR_CODES.includes(answer.error?.code ?? 0)) {
      result.stopped = message;
      return result;
    }
    await store.record(order.id, 'failed', attempts + 1, message);
    result.failed += 1;
  }
  return result;
}
