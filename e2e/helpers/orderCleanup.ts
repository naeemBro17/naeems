import { rpc, select } from './api';

/**
 * Fix 87: deleting test orders, with the answer checked.
 *
 * Fix 86 found 5 test orders left on the live shop: a spec's clean-up got
 * an HTTP 500 (a brief database slowdown) and never looked at the answer.
 * Every clean-up now goes through deleteTestOrders: it reads the answer of
 * admin_delete_orders (the same function the admin panel uses), tries again
 * up to 3 times, and then throws an error naming the orders it could not
 * delete, so the test run fails where a person sees it.
 */

export const DELETE_ATTEMPTS = 3;
const RETRY_WAIT_MS = 1500;
/** admin_delete_orders' reason for an id that no longer exists. */
const ALREADY_GONE = 'Order not found.';

export interface DeleteRow {
  order_id: string;
  order_number: string | null;
  deleted: boolean;
  reason: string | null;
}

export type DeleteAnswer = { ok: boolean; status: number; data: DeleteRow[] | null; error: string | null };

export interface DeleteTestOrdersOptions {
  /** Open the Super Admin's "delete at any stage" lock around the call (and
   *  close it again), as the specs that ship or book their orders do. */
  lock?: boolean;
  /** Overrides admin_delete_orders (only for the retry check in
   *  e2e/order-cleanup.spec.ts). */
  deleteCall?: (ids: string[]) => Promise<DeleteAnswer>;
  waitMs?: number;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Order numbers for ids (best effort: the ids are shown when it fails). */
async function orderNumbers(adminToken: string, ids: string[], known: Map<string, string>): Promise<string[]> {
  const missing = ids.filter((id) => !known.has(id));
  if (missing.length > 0) {
    const rows = await select<{ id: string; order_number: string }[]>(adminToken, `orders?select=id,order_number&id=in.(${missing.join(',')})`).catch(() => null);
    for (const row of rows?.data ?? []) known.set(row.id, row.order_number);
  }
  return ids.map((id) => known.get(id) ?? id);
}

/**
 * Deletes the given test orders and returns how many were deleted. An id
 * that is already gone counts as done. Throws after DELETE_ATTEMPTS tries
 * if any order is still there.
 */
export async function deleteTestOrders(adminToken: string, orderIds: string[], options: DeleteTestOrdersOptions = {}): Promise<number> {
  // An id is empty when the order was never made (its beforeAll failed).
  const remaining = new Set(orderIds.filter((id) => id));
  const numbers = new Map<string, string>();
  const send =
    options.deleteCall ?? ((ids: string[]) => rpc<DeleteRow[]>(adminToken, 'admin_delete_orders', { p_order_ids: ids }));
  let deleted = 0;
  let lastProblem = '';
  for (let attempt = 1; attempt <= DELETE_ATTEMPTS && remaining.size > 0; attempt += 1) {
    if (attempt > 1) await wait(options.waitMs ?? RETRY_WAIT_MS);
    if (options.lock) {
      const opened = await rpc(adminToken, 'admin_open_delete_lock', { p_seconds: 60 });
      if (!opened.ok) {
        lastProblem = `could not open the delete lock: HTTP ${opened.status} ${opened.error ?? ''}`.trim();
        continue;
      }
    }
    try {
      const res = await send([...remaining]);
      if (!res.ok || !Array.isArray(res.data)) {
        lastProblem = `admin_delete_orders answered HTTP ${res.status} ${res.error ?? ''}`.trim();
        continue;
      }
      const refused: string[] = [];
      for (const row of res.data) {
        if (row.order_number) numbers.set(row.order_id, row.order_number);
        if (row.deleted) {
          deleted += 1;
          remaining.delete(row.order_id);
        } else if (row.reason === ALREADY_GONE) {
          remaining.delete(row.order_id);
        } else {
          refused.push(`${row.order_number ?? row.order_id}: ${row.reason ?? 'refused'}`);
        }
      }
      if (refused.length > 0) lastProblem = `admin_delete_orders refused ${refused.join('; ')}`;
    } finally {
      // The lock closes by itself after 60 s if this call fails too.
      if (options.lock) await rpc(adminToken, 'admin_close_delete_lock');
    }
  }
  if (remaining.size > 0) {
    const left = await orderNumbers(adminToken, [...remaining], numbers);
    throw new Error(
      `TEST ORDERS LEFT ON THE LIVE SHOP: could not delete ${left.length} test order(s) after ${DELETE_ATTEMPTS} tries: ` +
        `${left.join(', ')}. Last answer: ${lastProblem}. Delete them by hand (Admin → Orders), or run npm run verify again.`
    );
  }
  return deleted;
}

/** deleteTestOrders for a clean-up that has more to undo afterwards: the
 *  error is returned (null when every order is gone), so the rest of the
 *  clean-up still runs and the caller throws it at the end. */
export async function tryDeleteTestOrders(adminToken: string, orderIds: string[], options: DeleteTestOrdersOptions = {}): Promise<Error | null> {
  try {
    await deleteTestOrders(adminToken, orderIds, options);
    return null;
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err));
  }
}
