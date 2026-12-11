import { removeTestProducts, select } from './helpers/api';
import { deleteTestOrders } from './helpers/orderCleanup';
import { TEST_IDENTITY, removeLeftoverTestOrders, testSessions } from './helpers/leftoverOrders';

/**
 * Runs once after the whole e2e suite (Batch 24): deletes every order the
 * test customer still has that may be deleted without the Safety Lock —
 * Pending, or Cancelled and never booked on Steadfast. That is every order
 * the suite leaves behind (checkout.spec.ts places one and cancels it).
 * Batch 61: then the made-up test products (helpers/api makeTestProduct).
 * Uses the test Super Admin account; skipped if it isn't set up.
 *
 * Fix 87: every delete's answer is checked and tried again (deleteTestOrders),
 * and test orders in ANY status (Confirmed, Shipped…) that a failed spec
 * clean-up left behind are deleted too, but only when the account, name,
 * phone and address all match the fixed test identity (helpers/
 * leftoverOrders). If anything could not be deleted the teardown fails with
 * the order numbers, and the test products are kept (deleting them under a
 * leftover order would leave its stock shortfall pointing at nothing).
 */
export default async function globalTeardown(): Promise<void> {
  const sessions = await testSessions();
  if (!sessions) return;
  const { admin, customer } = sessions;
  const problems: string[] = [];

  let early: string[] = [];
  try {
    const orders = await select<{ id: string; status: string; steadfast_consignment_id: string | null }[]>(
      admin.accessToken,
      `orders?select=id,status,steadfast_consignment_id&customer_id=eq.${customer.userId}` +
        `&customer_name=eq.${encodeURIComponent(TEST_IDENTITY.name)}&customer_phone=eq.${TEST_IDENTITY.phone}`
    );
    if (!orders.ok) throw new Error(`could not read the test customer's orders: HTTP ${orders.status} ${orders.error ?? ''}`.trim());
    early = (orders.data ?? [])
      .filter((o) => o.status === 'pending' || (o.status === 'cancelled' && !o.steadfast_consignment_id))
      .map((o) => o.id);
    if (early.length > 0) await deleteTestOrders(admin.accessToken, early);
  } catch (err) {
    problems.push(err instanceof Error ? err.message : String(err));
  }

  const left = await removeLeftoverTestOrders(admin, customer.userId);
  if (left.error) problems.push(left.error);
  if (left.keptBooked.length > 0) {
    problems.push(
      `TEST ORDERS LEFT ON THE LIVE SHOP: ${left.keptBooked.map((o) => o.order_number).join(', ')} ` +
        'have a Steadfast consignment id the tests never use, so they were NOT deleted. Check them by hand (Admin → Orders).'
    );
  }
  if (left.removed > 0) {
    console.log(`e2e clean-up: found ${left.found} leftover test order(s) in other statuses, removed ${left.removed}.`);
  } else if (problems.length === 0) {
    console.log('e2e clean-up: no leftover test orders.');
  }

  if (problems.length > 0) {
    console.error('e2e clean-up: the made-up test products were kept because test orders are left.');
    throw new Error(problems.join('\n'));
  }
  try {
    await removeTestProducts(admin.accessToken);
  } catch (err) {
    console.warn('e2e cleanup of test products skipped:', err instanceof Error ? err.message : err);
  }
}
