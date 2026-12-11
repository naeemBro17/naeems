import { test, expect } from '@playwright/test';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession } from './helpers/api';
import { DELETE_ATTEMPTS, deleteTestOrders, tryDeleteTestOrders, type DeleteAnswer as Answer } from './helpers/orderCleanup';
import { TEST_IDENTITY, bookedForReal, isTestIdentity, type TestOrderRow } from './helpers/leftoverOrders';

// Fix 87: the test clean-up checks its answer, tries again, and fails
// loudly. No browser, and nothing on the shop is changed: the first tests
// use a made-up delete call; the last sends the real admin_delete_orders an
// id that cannot be an order id, so the database refuses it every time.

const ORDER = '00000000-0000-4000-8000-000000000087';
const row = (deleted: boolean, reason: string | null) => ({ order_id: ORDER, order_number: 'NM-TEST-87', deleted, reason });

function fakeDelete(answers: Answer[]): { calls: string[][]; call: (ids: string[]) => Promise<Answer> } {
  const calls: string[][] = [];
  return {
    calls,
    call: async (ids) => {
      calls.push(ids);
      return answers[Math.min(calls.length, answers.length) - 1];
    },
  };
}

test('a failed delete (HTTP 500) is tried again and then succeeds', async () => {
  const fake = fakeDelete([
    { ok: false, status: 500, data: null, error: 'canceling statement due to statement timeout' },
    { ok: true, status: 200, data: [row(true, null)], error: null },
  ]);
  expect(await deleteTestOrders('token', [ORDER], { deleteCall: fake.call, waitMs: 10 })).toBe(1);
  expect(fake.calls).toEqual([[ORDER], [ORDER]]);
});

test(`still failing after ${DELETE_ATTEMPTS} tries: an error names the order number`, async () => {
  const fake = fakeDelete([{ ok: true, status: 200, data: [row(false, 'Locked: turn on "Allow deleting orders at any stage" in Safety Locks.')], error: null }]);
  const error = await tryDeleteTestOrders('token', [ORDER], { deleteCall: fake.call, waitMs: 10 });
  expect(fake.calls).toHaveLength(DELETE_ATTEMPTS);
  expect(error?.message).toContain('TEST ORDERS LEFT ON THE LIVE SHOP');
  expect(error?.message).toContain('NM-TEST-87');
  expect(error?.message).toContain('Locked');
  await expect(deleteTestOrders('token', [ORDER], { deleteCall: fake.call, waitMs: 10 })).rejects.toThrow('NM-TEST-87');
});

test('an order that is already gone counts as done; no ids means no call', async () => {
  const fake = fakeDelete([{ ok: true, status: 200, data: [row(false, 'Order not found.')], error: null }]);
  expect(await deleteTestOrders('token', [ORDER], { deleteCall: fake.call, waitMs: 10 })).toBe(0);
  expect(fake.calls).toHaveLength(1);
  expect(await deleteTestOrders('token', ['', ''], { deleteCall: fake.call, waitMs: 10 })).toBe(0);
  expect(fake.calls).toHaveLength(1);
});

test('only the exact test identity counts, and a real-looking booking is never deleted', () => {
  const account = '11111111-1111-4111-8111-111111111111';
  const order: TestOrderRow = {
    id: ORDER,
    order_number: 'NM-TEST-87',
    status: 'shipped',
    customer_id: account,
    customer_name: TEST_IDENTITY.name,
    customer_phone: TEST_IDENTITY.phone,
    address_line: TEST_IDENTITY.addresses[0],
    steadfast_consignment_id: 'E2E-B35-1796914871410',
    steadfast_tracking_code: 'E2EB35',
  };
  expect(isTestIdentity(order, account)).toBe(true);
  expect(isTestIdentity({ ...order, address_line: TEST_IDENTITY.addresses[1] }, account)).toBe(true);
  expect(isTestIdentity(order, '22222222-2222-4222-8222-222222222222')).toBe(false);
  expect(isTestIdentity({ ...order, customer_phone: '01700000087' }, account)).toBe(false);
  expect(isTestIdentity({ ...order, customer_name: 'E2E Test Customer ' }, account)).toBe(false);
  expect(isTestIdentity({ ...order, address_line: '123 Test Road' }, account)).toBe(false);

  expect(bookedForReal(order)).toBe(false);
  expect(bookedForReal({ steadfast_consignment_id: null, steadfast_tracking_code: null })).toBe(false);
  // batch-37 books with a made-up numeric id, always with an E2E tracking code.
  expect(bookedForReal({ steadfast_consignment_id: '9123456780', steadfast_tracking_code: 'E2EB37' })).toBe(false);
  expect(bookedForReal({ steadfast_consignment_id: '305263110', steadfast_tracking_code: 'SFR2610XYZ' })).toBe(true);
});

test('the real admin_delete_orders refusing every time: 3 tries, then a loud error (nothing is deleted)', async () => {
  test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD, 'Needs the test admin account in .env.e2e.');
  const admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
  const started = Date.now();
  const error = await tryDeleteTestOrders(admin.accessToken, ['not-an-order-id-fix-87'], { waitMs: 500 });
  expect(error?.message).toContain('not-an-order-id-fix-87');
  expect(error?.message).toMatch(/HTTP 4\d\d/);
  expect(error?.message).toContain(`after ${DELETE_ATTEMPTS} tries`);
  // Two waits between three tries.
  expect(Date.now() - started).toBeGreaterThanOrEqual(1000);
});
