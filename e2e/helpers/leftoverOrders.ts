import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, E2E_EMAIL, E2E_PASSWORD } from './env';
import { passwordSession, select, type TestSession } from './api';
import { deleteTestOrders } from './orderCleanup';

/**
 * Fix 87: finding (and removing) test orders the e2e suite left on the live
 * shop. Used by e2e/global-teardown.ts after every run, and by
 * scripts/leftover-test-orders.ts as the last step of `npm run verify`.
 *
 * An order counts as a test order only when ALL of these match the fixed
 * test identity (at least as strict as the Fix 86 clean-up SQL):
 *   - it belongs to the test customer account (.env.e2e E2E_TEST_EMAIL),
 *   - the name is exactly "E2E Test Customer",
 *   - the phone is exactly 01712345678,
 *   - the address is exactly one of the addresses the tests type.
 * A real customer can never match: the account is a dedicated test login.
 */
export const TEST_IDENTITY = {
  name: 'E2E Test Customer',
  phone: '01712345678',
  /** helpers/api placeTestOrder (and batch-30), and checkout.spec.ts. */
  addresses: ['123 Test Road (e2e)', '123 Test Road, near the test landmark'],
} as const;

export interface TestOrderRow {
  id: string;
  order_number: string;
  status: string;
  customer_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  address_line: string | null;
  steadfast_consignment_id: string | null;
  steadfast_tracking_code: string | null;
}

/** The tests only ever "book" with made-up ids written straight into our
 *  database (consignment "E2E-…", or tracking code "E2E…"); Steadfast is
 *  always mocked. Any other consignment id may be a real parcel. */
export function bookedForReal(order: Pick<TestOrderRow, 'steadfast_consignment_id' | 'steadfast_tracking_code'>): boolean {
  const consignment = order.steadfast_consignment_id?.trim() ?? '';
  if (consignment === '') return false;
  if (consignment.startsWith('E2E-')) return false;
  return !(order.steadfast_tracking_code ?? '').startsWith('E2E');
}

export function isTestIdentity(order: TestOrderRow, testAccountId: string): boolean {
  return (
    order.customer_id === testAccountId &&
    order.customer_name === TEST_IDENTITY.name &&
    order.customer_phone === TEST_IDENTITY.phone &&
    (TEST_IDENTITY.addresses as readonly string[]).includes(order.address_line ?? '')
  );
}

/** Every order of the test identity still on the shop, any status. */
export async function findTestOrders(adminToken: string, testAccountId: string): Promise<TestOrderRow[]> {
  const columns = 'id,order_number,status,customer_id,customer_name,customer_phone,address_line,steadfast_consignment_id,steadfast_tracking_code';
  const res = await select<TestOrderRow[]>(
    adminToken,
    `orders?select=${columns}&customer_id=eq.${testAccountId}` +
      `&customer_name=eq.${encodeURIComponent(TEST_IDENTITY.name)}&customer_phone=eq.${TEST_IDENTITY.phone}&order=created_at.asc`
  );
  if (!res.ok) throw new Error(`could not read the test customer's orders: HTTP ${res.status} ${res.error ?? ''}`.trim());
  // The address is checked here (the filter above already narrowed it to
  // the test account, name and phone); every row is checked again in full.
  return (res.data ?? []).filter((o) => isTestIdentity(o, testAccountId));
}

export interface LeftoverResult {
  /** Test orders found before deleting. */
  found: number;
  /** Deleted now. */
  removed: number;
  /** Booked with a consignment id that is not a test one: never deleted
   *  here, a person must look (they may be a real parcel). */
  keptBooked: TestOrderRow[];
  /** Could not be deleted (the error from deleteTestOrders), or null. */
  error: string | null;
}

/** Deletes every leftover test order (except ones that may be really
 *  booked), through admin_delete_orders with the delete lock open, with
 *  deleteTestOrders' retry. Never throws: the result says what happened. */
export async function removeLeftoverTestOrders(admin: TestSession, testAccountId: string): Promise<LeftoverResult> {
  let orders: TestOrderRow[];
  try {
    orders = await findTestOrders(admin.accessToken, testAccountId);
  } catch (err) {
    return { found: 0, removed: 0, keptBooked: [], error: err instanceof Error ? err.message : String(err) };
  }
  const keptBooked = orders.filter(bookedForReal);
  const toDelete = orders.filter((o) => !bookedForReal(o)).map((o) => o.id);
  if (toDelete.length === 0) return { found: orders.length, removed: 0, keptBooked, error: null };
  try {
    const removed = await deleteTestOrders(admin.accessToken, toDelete, { lock: true });
    return { found: orders.length, removed, keptBooked, error: null };
  } catch (err) {
    return { found: orders.length, removed: 0, keptBooked, error: err instanceof Error ? err.message : String(err) };
  }
}

/** The two test accounts, or null when .env.e2e does not set them up. */
export async function testSessions(): Promise<{ admin: TestSession; customer: TestSession } | null> {
  if (!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD || !E2E_EMAIL || !E2E_PASSWORD) return null;
  const customer = await passwordSession(E2E_EMAIL, E2E_PASSWORD);
  const admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
  return { admin, customer };
}
