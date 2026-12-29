/**
 * Fix 73.1: the rules of the shop-read cache (e2e/helpers/shopReadCache.ts),
 * kept free of Playwright so the unit tests can check them
 * (src/lib/fix73-1.test.ts).
 *
 * Only the SHOP-WIDE reads are cached — the same answer for every test in a
 * file unless something changes: the product list, the options, categories,
 * brands and settings. Everything else (orders, customers, money, reports,
 * rpc calls, every other admin read) always goes to Supabase.
 */

export const SHOP_READ_TABLES = ['products_view', 'product_variants_view', 'categories', 'brands', 'app_settings'] as const;

const SUPABASE_HOST = /^https:\/\/[a-z0-9-]+\.supabase\.co$/;

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** A GET of one of the shop-wide tables (any filter or column list). */
export function isShopRead(method: string, url: string): boolean {
  if (method !== 'GET') return false;
  const u = parse(url);
  if (!u || !SUPABASE_HOST.test(u.origin)) return false;
  const match = /^\/rest\/v1\/([^/]+)$/.exec(u.pathname);
  return match !== null && (SHOP_READ_TABLES as readonly string[]).includes(match[1]);
}

/**
 * Database functions that only READ. supabase-js sends every rpc call as a
 * POST, and the shop calls some on every page open (live_campaigns,
 * cart_cover, staff_my_role…): treating those as changes emptied the cache
 * on every page open (batch-70: 203 reads from live, 6 from cache). These
 * are the functions the app calls that Postgres has marked STABLE (it
 * refuses a write inside them), read from the live database on 3 Dec 2026:
 *   select proname from pg_proc where pronamespace = 'public'::regnamespace
 *     and provolatile in ('s', 'i');
 * Every other rpc call still empties the cache. Add a name here only when
 * the function is STABLE and only reads.
 */
export const READ_ONLY_RPCS: ReadonlySet<string> = new Set([
  'admin_activity_people',
  'admin_campaigns',
  'admin_customer_orders',
  'admin_customer_orders_v2',
  'admin_customers',
  'admin_customers_v2',
  'admin_customers_v3',
  'admin_dashboard',
  'admin_delete_lock_until',
  'admin_find_customers',
  'admin_find_customers_v2',
  'admin_list_profiles',
  'admin_merge_products_preview',
  'admin_order_item_counts',
  'admin_product_edit_info',
  'admin_role_list',
  'admin_sales_7d',
  'admin_shopping_list',
  'admin_team_list',
  'admin_team_members',
  'cart_cover',
  'customer_order_updates',
  'customer_previous_balance',
  'get_combo',
  'inventory_lot_delete_info',
  'inventory_missing_buying_prices',
  'inventory_mode_check',
  'inventory_pack_units',
  'inventory_shortfall_list',
  'inventory_stock_check',
  'inventory_stock_gaps',
  'inventory_stock_units',
  'kaarbar_customer_old_bills',
  'live_campaigns',
  'money_account_balances',
  'money_courier_bill_status',
  'money_customer_dues',
  'money_customer_history',
  'money_lot_payments',
  'money_opening_preview',
  'money_to_give_rows',
  'my_unseen_order_note',
  'order_latest_tracking_steps',
  'order_payment_summary',
  'order_profit',
  'owner_use_can',
  'owner_use_entries',
  'owner_use_quote',
  'smart_below_cost',
  'staff_my_role',
  'steadfast_unpaid_orders',
  'store_wallet_customer',
  'store_wallet_for_customer',
  'store_wallet_for_order',
  'store_wallet_my',
  'store_wallet_order_paid',
  'store_wallet_waiting',
]);

/**
 * Something that may change what the shop reads return: any write or rpc
 * call to the database (/rest/v1/) except the read-only functions above,
 * any sign-in, sign-out or account change (/auth/v1/). Reads (GET / HEAD)
 * and CORS checks (OPTIONS) do not.
 */
export function changesShopData(method: string, url: string): boolean {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  const u = parse(url);
  if (!u || !SUPABASE_HOST.test(u.origin)) return false;
  const rpc = /^\/rest\/v1\/rpc\/([^/]+)$/.exec(u.pathname);
  if (rpc && READ_ONLY_RPCS.has(rpc[1])) return false;
  return u.pathname.startsWith('/rest/v1/') || u.pathname.startsWith('/auth/v1/');
}

/** Request headers that change the answer, besides the address. */
const KEY_HEADERS = ['authorization', 'apikey', 'accept', 'prefer', 'range', 'accept-profile'] as const;

/**
 * The cache key: the full address plus who is asking (a signed-in admin or
 * customer sees other rows than an anonymous visitor) and how the answer is
 * shaped (one row or a list, a count, a range).
 */
export function shopReadKey(url: string, headers: Record<string, string>): string {
  const lower: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) lower[name.toLowerCase()] = value;
  return [url, ...KEY_HEADERS.map((name) => `${name}=${lower[name] ?? ''}`)].join('\n');
}

/** Only a plain 200 answer is kept (never an error, a redirect or a 206). */
export function isCacheableAnswer(status: number): boolean {
  return status === 200;
}

/** Answer headers not to copy into a kept answer (the body is stored
 *  unpacked, so its packing and length headers would be wrong). */
const DROP_HEADERS = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive']);

export function keptHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (!DROP_HEADERS.has(name.toLowerCase())) out[name] = value;
  }
  return out;
}

/** The environment switch that turns the cache off for a whole run. */
export function cacheSwitchedOff(env: Record<string, string | undefined>): boolean {
  return env.E2E_LIVE_SHOP_READS === '1';
}

/** One counter line, printed at the end of each test file. */
export function shopReadsLine(live: number, cached: number): string {
  return `Supabase shop reads: ${live} from live, ${cached} from cache`;
}


/**
 * The cache of one test file: kept answers, plus a generation number that
 * every change bumps, so an answer that was on its way while something
 * changed is never kept.
 */
export class ShopReadStore<T> {
  private entries = new Map<string, T>();
  private generation = 0;
  live = 0;
  cached = 0;

  get(key: string): T | undefined {
    return this.entries.get(key);
  }

  /** Call before a live read; pass the result to put(). */
  begin(): number {
    return this.generation;
  }

  put(key: string, value: T, startedAt: number): boolean {
    if (startedAt !== this.generation) return false;
    this.entries.set(key, value);
    return true;
  }

  clear(): void {
    this.generation += 1;
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}
